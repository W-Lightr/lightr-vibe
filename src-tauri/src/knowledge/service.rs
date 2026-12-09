// 知识库加工轮编排：diff → 批次 → 无头 ACP 会话 → 收尾。
//
// 与 open-vetta 的差异：没有进程内 coding-agent runtime，改用 `acp::run_knowledge_turn`
// 起无头会话，工具通过 `lightr-kb-mcp` 注入。

use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter};

use crate::acp;

use super::domain::RawsDiff;
use super::{ingest, now_iso, settings, store, writer, CHANGED_EVENT, PROCESSING_EVENT};

/// 每批最多文件数 / 字节数（对齐 open-vetta）。
const MAX_FILES_PER_BATCH: usize = 20;
const MAX_BYTES_PER_BATCH: u64 = 8 * 1024 * 1024;

/// 同一时刻只跑一轮加工。
static ROUND_ACTIVE: AtomicBool = AtomicBool::new(false);
/// 加工轮进行中又收到新请求（如导入文件）：当前轮结束后再补跑一轮。
static ROUND_PENDING: AtomicBool = AtomicBool::new(false);
static PROCESSING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoundResult {
    pub skipped: bool,
    pub reason: Option<String>,
    pub added: usize,
    pub changed: usize,
    pub moved: usize,
    pub deleted: usize,
    pub batches: usize,
}

impl RoundResult {
    pub(crate) fn skipped(reason: &str) -> Self {
        Self {
            skipped: true,
            reason: Some(reason.to_string()),
            added: 0,
            changed: 0,
            moved: 0,
            deleted: 0,
            batches: 0,
        }
    }
}

pub(crate) fn is_processing() -> bool {
    PROCESSING.load(Ordering::SeqCst)
}

/// 跑一轮加工。`reason` 仅用于日志/事件（manual / auto / retry / import）。
pub(crate) fn run_round(app: &AppHandle, reason: &str) -> Result<RoundResult, String> {
    if ROUND_ACTIVE
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        // 已有轮在跑：记一个待跑标记，由当前轮收尾后补跑，避免导入的文件漏掉。
        ROUND_PENDING.store(true, Ordering::SeqCst);
        return Ok(RoundResult::skipped("busy"));
    }

    let mut last = run_round_inner(app, reason);
    ROUND_ACTIVE.store(false, Ordering::SeqCst);

    // 补跑：只在本线程成功让出后仍有待跑请求时继续。
    while ROUND_PENDING.swap(false, Ordering::SeqCst) {
        if ROUND_ACTIVE
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            ROUND_PENDING.store(true, Ordering::SeqCst);
            break;
        }
        last = run_round_inner(app, reason);
        ROUND_ACTIVE.store(false, Ordering::SeqCst);
    }
    last
}

/// 后台请求一轮加工（导入文件后自动触发；不阻塞调用方）。
pub(crate) fn request_round(app: &AppHandle, reason: &str) {
    let app = app.clone();
    let reason = reason.to_string();
    std::thread::spawn(move || {
        if let Err(error) = run_round(&app, &reason) {
            eprintln!("[kb] requested round failed: {error}");
        }
    });
}

fn run_round_inner(app: &AppHandle, reason: &str) -> Result<RoundResult, String> {
    let root = super::root()?;
    store::ensure_dirs(&root)?;
    let settings = settings::load(&root);
    if !settings.has_model() {
        return Ok(RoundResult::skipped("no-model"));
    }

    let _processing = ProcessingGuard::new(app);
    writer::reset_writer(&root);

    let now = now_iso();
    let prepared = ingest::prepare_round(&root, &now)?;

    if prepared.diff.is_empty() && prepared.to_reap.is_empty() {
        // 无变更也刷新一次缓存：覆盖缓存损坏/手改场景。
        ingest::rebuild_all_caches(&root)?;
        return Ok(RoundResult::skipped("no-changes"));
    }

    let batches = if prepared.diff.needs_processing() {
        ingest::plan_batches(
            &prepared.diff,
            &root,
            MAX_FILES_PER_BATCH,
            MAX_BYTES_PER_BATCH,
        )
    } else {
        Vec::new()
    };
    let batch_count = batches.len();

    let tmp_dir = std::env::temp_dir().join(format!(
        "lightr-kb-{}",
        crate::storage::now_ms()
    ));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建加工临时目录失败: {e}"))?;
    let tmp_text = tmp_dir.to_string_lossy().to_string();
    let cwd = store::processing_records_dir(&root);
    std::fs::create_dir_all(&cwd).map_err(|e| format!("创建加工会话目录失败: {e}"))?;

    let concurrency = settings.agent_concurrency.clamp(1, 8) as usize;
    // 加工统一使用应用默认引擎（设置页只选模型，不再单独选引擎）。
    let engine = crate::agent_type::AgentType::from_wire(&crate::engine::default_engine_wire())
        .unwrap_or(crate::agent_type::AgentType::LightrAgent);
    let model = settings.processing_model_key.clone();
    let stamp = crate::storage::now_ms();

    for (chunk_index, chunk) in batches.chunks(concurrency).enumerate() {
        run_batch_chunk(
            app,
            &root,
            &cwd,
            &tmp_text,
            engine,
            model.clone(),
            stamp,
            chunk_index,
            chunk,
        );
        // 每批结束后刷新缓存，UI 能尽快看到新页。
        if let Ok(rebuilt) = ingest::rebuild_all_caches(&root) {
            report_damaged(&rebuilt);
        }
    }

    ingest::finalize_round(&root, &prepared.to_reap)?;
    ingest::reconcile_round_failures(&root, &prepared.diff.attempted_files(), &now)?;

    let _ = std::fs::remove_dir_all(&tmp_dir);
    let _ = app.emit(
        CHANGED_EVENT,
        serde_json::json!({ "reason": reason, "batches": batch_count }),
    );

    Ok(RoundResult {
        skipped: false,
        reason: None,
        added: prepared.diff.added.len(),
        changed: prepared.diff.changed.len(),
        moved: prepared.diff.moved.len(),
        deleted: prepared.diff.deleted.len(),
        batches: batch_count,
    })
}

#[allow(clippy::too_many_arguments)]
fn run_batch_chunk(
    app: &AppHandle,
    root: &Path,
    cwd: &Path,
    tmp_dir: &str,
    engine: crate::agent_type::AgentType,
    model: Option<String>,
    stamp: u64,
    chunk_index: usize,
    chunk: &[RawsDiff],
) {
    std::thread::scope(|scope| {
        for (offset, batch) in chunk.iter().enumerate() {
            let app = app.clone();
            let conn_id = format!("kb-{stamp}-{chunk_index}-{offset}");
            let prompt = format!(
                "{}\n\n{}",
                ingest::PROCESSING_GUIDE,
                ingest::build_processing_prompt(batch, root, Some(tmp_dir))
            );
            let model = model.clone();
            let cwd = cwd.to_path_buf();
            let conn_for_shutdown = conn_id.clone();
            scope.spawn(move || {
                let outcome = acp::run_knowledge_turn(
                    app.clone(),
                    conn_id,
                    engine,
                    cwd.to_string_lossy().to_string(),
                    model,
                    prompt,
                );
                acp::shutdown_automation_conn(&app, &conn_for_shutdown);
                if let Err(error) = outcome {
                    eprintln!("[kb] processing batch failed: {error}");
                }
            });
        }
    });
}

fn report_damaged(result: &ingest::RebuildResult) {
    for (path, message) in &result.damaged {
        eprintln!("[kb] 损坏 wiki 页 {path}: {message}");
    }
}

/// 加工态守卫：无论成功/失败/提前返回都复位并广播。
struct ProcessingGuard {
    app: AppHandle,
}

impl ProcessingGuard {
    fn new(app: &AppHandle) -> Self {
        PROCESSING.store(true, Ordering::SeqCst);
        let _ = app.emit(PROCESSING_EVENT, true);
        Self { app: app.clone() }
    }
}

impl Drop for ProcessingGuard {
    fn drop(&mut self) {
        PROCESSING.store(false, Ordering::SeqCst);
        let _ = self.app.emit(PROCESSING_EVENT, false);
    }
}
