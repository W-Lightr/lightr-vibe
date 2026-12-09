// 知识库 Tauri 命令边界。
//
// 所有路径都经 `store::resolve_in_kb` / `resolve_in_wiki` 校验，禁止越出知识库根。

use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

use crate::storage;

use super::domain::{quarantined_paths, FailuresRecord, DEFAULT_KB};
use super::settings::KnowledgeSettings;
use super::service::RoundResult;
use super::{ingest, now_iso, poller, service, settings, store, writer, CHANGED_EVENT};

fn kb_root() -> Result<PathBuf, String> {
    let root = super::root()?;
    store::ensure_dirs(&root)?;
    Ok(root)
}

fn emit_changed(app: &AppHandle, reason: &str) {
    let _ = app.emit(CHANGED_EVENT, serde_json::json!({ "reason": reason }));
}

// ---------- 库 / 目录 ----------

#[tauri::command]
pub(crate) fn kb_list_bases() -> Result<Vec<store::KnowledgeBaseDto>, String> {
    Ok(store::list_bases(&kb_root()?))
}

#[tauri::command]
pub(crate) fn kb_list_dir(
    kb_id: String,
    rel_path: String,
) -> Result<Vec<store::KnowledgeNodeDto>, String> {
    store::list_dir(&kb_root()?, &kb_id, &rel_path)
}

#[tauri::command]
pub(crate) fn kb_create_base(name: String, app: AppHandle) -> Result<(), String> {
    let root = kb_root()?;
    let name = name.trim().to_string();
    if !storage::is_safe_segment(&name) {
        return Err(format!("非法知识库名: {name}"));
    }
    let dir = store::raws_dir(&root).join(&name);
    if dir.exists() {
        return Err(format!("知识库已存在: {name}"));
    }
    fs::create_dir_all(&dir).map_err(|e| format!("创建知识库失败: {e}"))?;
    emit_changed(&app, "base-created");
    Ok(())
}

#[tauri::command]
pub(crate) fn kb_rename_base(
    old_name: String,
    new_name: String,
    app: AppHandle,
) -> Result<(), String> {
    let root = kb_root()?;
    if old_name == DEFAULT_KB {
        return Err("默认知识库不可重命名".to_string());
    }
    let new_name = new_name.trim().to_string();
    if !storage::is_safe_segment(&new_name) {
        return Err(format!("非法知识库名: {new_name}"));
    }
    let from = store::raws_dir(&root).join(&old_name);
    let to = store::raws_dir(&root).join(&new_name);
    if to.exists() {
        return Err(format!("目标已存在: {new_name}"));
    }
    fs::rename(&from, &to).map_err(|e| format!("重命名知识库失败: {e}"))?;
    // raws 路径变了：wiki 页的 source/source_path 由下一轮 moved 逻辑修正。
    writer::reset_writer(&root);
    emit_changed(&app, "base-renamed");
    Ok(())
}

#[tauri::command]
pub(crate) fn kb_delete_base(name: String, app: AppHandle) -> Result<(), String> {
    let root = kb_root()?;
    if name == DEFAULT_KB {
        return Err("默认知识库不可删除".to_string());
    }
    let dir = store::raws_dir(&root).join(&name);
    if !dir.exists() {
        return Ok(());
    }
    fs::remove_dir_all(&dir).map_err(|e| format!("删除知识库失败: {e}"))?;
    writer::reset_writer(&root);
    let _ = ingest::rebuild_all_caches(&root);
    emit_changed(&app, "base-deleted");
    Ok(())
}

// ---------- 原始文件 ----------

fn unique_destination(base: &Path, name: &str) -> PathBuf {
    let candidate = base.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(name);
    let ext = path.extension().and_then(|value| value.to_str());
    for index in 1.. {
        let candidate_name = match ext {
            Some(ext) => format!("{stem}-{index}.{ext}"),
            None => format!("{stem}-{index}"),
        };
        let candidate = base.join(candidate_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

fn copy_recursively(from: &Path, to: &Path) -> Result<(), String> {
    if fs::symlink_metadata(from)
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err(format!("不支持导入符号链接: {}", from.display()));
    }
    if from.is_dir() {
        fs::create_dir_all(to).map_err(|e| format!("创建目录失败: {e}"))?;
        for entry in fs::read_dir(from).map_err(|e| format!("读取目录失败: {e}"))?.flatten() {
            let name = entry.file_name();
            copy_recursively(&entry.path(), &to.join(name))?;
        }
    } else {
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        fs::copy(from, to).map_err(|e| format!("复制文件失败: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn kb_add_files(
    kb_id: String,
    paths: Vec<String>,
    move_files: bool,
    app: AppHandle,
) -> Result<(), String> {
    let root = kb_root()?;
    let base = store::resolve_in_kb(&root, &kb_id, "")?;
    fs::create_dir_all(&base).map_err(|e| format!("创建知识库目录失败: {e}"))?;

    for raw_path in paths {
        let source = PathBuf::from(&raw_path);
        if !source.exists() {
            return Err(format!("路径不存在: {raw_path}"));
        }
        let name = source
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or_else(|| format!("非法文件名: {raw_path}"))?;
        let destination = unique_destination(&base, name);
        copy_recursively(&source, &destination)?;
        if move_files {
            if source.is_dir() {
                fs::remove_dir_all(&source).map_err(|e| format!("移除源目录失败: {e}"))?;
            } else {
                fs::remove_file(&source).map_err(|e| format!("移除源文件失败: {e}"))?;
            }
        }
    }
    writer::reset_writer(&root);
    emit_changed(&app, "files-added");
    // 导入即开始整理：有加工模型时后台触发一轮，不阻塞导入返回。
    if settings::load(&root).has_model() {
        service::request_round(&app, "import");
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn kb_delete_entry(
    kb_id: String,
    rel_path: String,
    app: AppHandle,
) -> Result<(), String> {
    let root = kb_root()?;
    if rel_path.trim().is_empty() {
        return Err("不能删除知识库根目录".to_string());
    }
    let target = store::resolve_in_kb(&root, &kb_id, &rel_path)?;
    if target.is_dir() {
        fs::remove_dir_all(&target).map_err(|e| format!("删除目录失败: {e}"))?;
    } else if target.exists() {
        fs::remove_file(&target).map_err(|e| format!("删除文件失败: {e}"))?;
    }
    writer::reset_writer(&root);
    emit_changed(&app, "entry-deleted");
    Ok(())
}

#[tauri::command]
pub(crate) fn kb_rename_entry(
    kb_id: String,
    rel_path: String,
    new_name: String,
    app: AppHandle,
) -> Result<(), String> {
    let root = kb_root()?;
    let new_name = new_name.trim().to_string();
    if !storage::is_safe_segment(&new_name) {
        return Err(format!("非法名称: {new_name}"));
    }
    let from = store::resolve_in_kb(&root, &kb_id, &rel_path)?;
    let parent = from
        .parent()
        .ok_or_else(|| "无法定位父目录".to_string())?;
    let to = parent.join(&new_name);
    if to.exists() {
        return Err(format!("目标已存在: {new_name}"));
    }
    fs::rename(&from, &to).map_err(|e| format!("重命名失败: {e}"))?;
    writer::reset_writer(&root);
    emit_changed(&app, "entry-renamed");
    Ok(())
}

// ---------- 状态 ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KnowledgeFileStatus {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wiki_path: Option<String>,
    /// 上次只生成了元信息占位页（解析失败），可点「重新解析」。
    pub needs_reparse: bool,
}

#[tauri::command]
pub(crate) fn kb_file_statuses() -> Result<HashMap<String, KnowledgeFileStatus>, String> {
    let root = kb_root()?;
    let manifest = store::read_manifest(&root);
    let raws = store::scan_raws(&root);
    let failures = store::read_failures(&root);
    let current: HashMap<String, String> = raws
        .iter()
        .map(|raw| (raw.source_path.clone(), raw.source_hash.clone()))
        .collect();
    let quarantined = quarantined_paths(&failures, &current);

    let mut live: HashMap<String, (String, String)> = HashMap::new();
    for entry in &manifest.pages {
        if entry.orphaned_at.is_some() {
            continue;
        }
        let wiki_path = store::resolve_in_wiki(&root, &entry.path)
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_else(|_| entry.path.clone());
        live.insert(
            entry.source_path.clone(),
            (entry.source_hash.clone(), wiki_path),
        );
    }

    let mut out = HashMap::new();
    for raw in raws {
        let entry = live.get(&raw.source_path);
        let needs_reparse = entry
            .and_then(|(_, path)| std::fs::read_to_string(path).ok())
            .is_some_and(|text| {
                text.contains("元信息占位页")
                    || text.contains("无法解析")
                    || text.contains("没有可提取的文本层")
            });
        let (status, wiki_path) = if quarantined.contains(&raw.source_path) {
            ("failed", entry.map(|(_, path)| path.clone()))
        } else if let Some((hash, path)) = entry {
            if needs_reparse || hash != &raw.source_hash {
                ("stale", Some(path.clone()))
            } else {
                ("processed", Some(path.clone()))
            }
        } else {
            ("unprocessed", None)
        };
        out.insert(
            raw.source_path,
            KnowledgeFileStatus {
                status: status.to_string(),
                wiki_path,
                needs_reparse,
            },
        );
    }
    Ok(out)
}

// ---------- 设置 / 加工 ----------

#[tauri::command]
pub(crate) fn kb_settings_get() -> Result<KnowledgeSettings, String> {
    Ok(settings::load(&kb_root()?))
}

#[tauri::command]
pub(crate) fn kb_settings_set(
    settings: KnowledgeSettings,
    app: AppHandle,
) -> Result<KnowledgeSettings, String> {
    let root = kb_root()?;
    let saved = settings::save(&root, &settings)?;
    poller::notify_settings_changed();
    emit_changed(&app, "settings-changed");
    Ok(saved)
}

#[tauri::command]
pub(crate) async fn kb_scan_now(app: AppHandle) -> Result<RoundResult, String> {
    tauri::async_runtime::spawn_blocking(move || service::run_round(&app, "manual"))
        .await
        .map_err(|e| format!("加工任务执行失败: {e}"))?
}

#[tauri::command]
pub(crate) async fn kb_retry_failed(app: AppHandle) -> Result<RoundResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = kb_root()?;
        store::write_failures(&root, &FailuresRecord::default())?;
        writer::reset_writer(&root);
        service::run_round(&app, "retry")
    })
    .await
    .map_err(|e| format!("加工任务执行失败: {e}"))?
}

/// 强制重新解析一个原始文件：删掉它的旧 wiki 页并在后台触发一轮。
/// 用于「上次解析失败/占位页」在修复解析能力后重新生成。
#[tauri::command]
pub(crate) fn kb_reprocess_source(
    kb_id: String,
    rel_path: String,
    app: AppHandle,
) -> Result<(), String> {
    let root = kb_root()?;
    // 没配模型时不要删旧页：否则用户点一下「重新解析」会先丢内容再跳过。
    if !settings::load(&root).has_model() {
        return Err("未配置加工模型，请到「设置 → 知识库」选择模型".to_string());
    }
    let source_path = format!("{}/{}", kb_id, rel_path.trim_start_matches('/'));
    let scan = store::scan_wiki_pages(&root);
    for page in scan.pages {
        if page.frontmatter.source_path == source_path {
            store::delete_wiki_page(&root, &page.path)?;
        }
    }
    writer::reset_writer(&root);
    ingest::rebuild_all_caches(&root)?;
    emit_changed(&app, "reprocess");
    service::request_round(&app, "reprocess");
    Ok(())
}

#[tauri::command]
pub(crate) fn kb_processing_status() -> bool {
    service::is_processing()
}

// ---------- 维护 ----------

#[tauri::command]
pub(crate) fn kb_clear_wiki(app: AppHandle) -> Result<(), String> {
    if service::is_processing() {
        return Err("知识库正在整理中，请稍后再试".to_string());
    }
    let root = kb_root()?;
    let wiki = store::wiki_dir(&root);
    if wiki.exists() {
        fs::remove_dir_all(&wiki).map_err(|e| format!("清空 wiki 失败: {e}"))?;
    }
    fs::create_dir_all(&wiki).map_err(|e| format!("重建 wiki 失败: {e}"))?;
    writer::reset_writer(&root);
    ingest::rebuild_all_caches(&root)?;
    emit_changed(&app, "wiki-cleared");
    Ok(())
}

#[tauri::command]
pub(crate) fn kb_delete_wiki(
    kb_id: String,
    rel_paths: Vec<String>,
    app: AppHandle,
) -> Result<(), String> {
    if service::is_processing() {
        return Err("知识库正在整理中，请稍后再试".to_string());
    }
    let root = kb_root()?;
    let prefixes: Vec<String> = rel_paths
        .iter()
        .map(|rel| format!("{}/{}", kb_id, rel.trim_end_matches('/')))
        .collect();
    let scan = store::scan_wiki_pages(&root);
    for page in scan.pages {
        let source = &page.frontmatter.source_path;
        if prefixes
            .iter()
            .any(|prefix| source == prefix || source.starts_with(&format!("{prefix}/")))
        {
            store::delete_wiki_page(&root, &page.path)?;
        }
    }
    store::prune_empty_wiki_dirs(&root)?;
    writer::reset_writer(&root);
    ingest::rebuild_all_caches(&root)?;
    emit_changed(&app, "wiki-deleted");
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WikiPageContent {
    pub path: String,
    pub content: String,
}

#[tauri::command]
pub(crate) fn kb_read_wiki_page(
    kb_id: String,
    rel_path: String,
) -> Result<Option<WikiPageContent>, String> {
    let root = kb_root()?;
    let source_path = format!("{}/{}", kb_id, rel_path.trim_start_matches('/'));
    let Some((path, content)) = store::wiki_page_for_source(&root, &source_path) else {
        return Ok(None);
    };
    Ok(Some(WikiPageContent { path, content }))
}

/// 给前端一个稳定的「今天」时间戳（便于调试/展示加工时间）。
#[tauri::command]
pub(crate) fn kb_now_iso() -> String {
    now_iso()
}
