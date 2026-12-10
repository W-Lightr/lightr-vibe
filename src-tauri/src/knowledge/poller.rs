// 知识库后台惰性加工轮询器。
//
// 每 30 秒检查一次是否到期（间隔来自 settings），到期且已启用/已配模型时跑一轮。
// 不做实时文件监听：攒批加工，避免频繁调用模型。

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::AppHandle;

use crate::storage;

use super::{ingest, service, settings, store};

/// 轮询器自检周期（秒）。
const TICK_SECONDS: u64 = 30;

/// 上一次触发自动加工的时刻（UTC 毫秒）。
static LAST_RUN_MS: AtomicU64 = AtomicU64::new(0);

/// 启动后台轮询线程（进程生命周期内常驻）。
pub(crate) fn start(app: AppHandle) {
    std::thread::spawn(move || {
        self_heal_once();
        loop {
            std::thread::sleep(Duration::from_secs(TICK_SECONDS));
            tick(&app);
        }
    });
}

/// 设置变化后调用：把计时重置为「现在」，避免刚改间隔就立刻跑一轮。
pub(crate) fn notify_settings_changed() {
    LAST_RUN_MS.store(storage::now_ms(), Ordering::SeqCst);
}

fn self_heal_once() {
    let Ok(root) = super::root() else {
        return;
    };
    if let Err(error) = store::ensure_dirs(&root) {
        eprintln!("[kb] ensure dirs failed: {error}");
        return;
    }
    // 启动时据 frontmatter 重建缓存：覆盖缓存缺失/损坏/手改场景。
    if let Err(error) = ingest::rebuild_all_caches(&root) {
        eprintln!("[kb] self-heal rebuild failed: {error}");
    }
}

fn tick(app: &AppHandle) {
    let Ok(root) = super::root() else {
        return;
    };
    let settings = settings::load(&root);
    if !settings.enabled || settings.poll_interval_minutes == 0 || !settings.has_model() {
        return;
    }
    let interval_ms = u64::from(settings.poll_interval_minutes) * 60_000;
    let now = storage::now_ms();
    let last = LAST_RUN_MS.load(Ordering::SeqCst);
    if last != 0 && now.saturating_sub(last) < interval_ms {
        return;
    }
    LAST_RUN_MS.store(now, Ordering::SeqCst);
    if let Err(error) = service::run_round(app, "auto") {
        eprintln!("[kb] auto round failed: {error}");
    }
}
