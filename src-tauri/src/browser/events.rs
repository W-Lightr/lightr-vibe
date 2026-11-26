//! 浏览器事件扇出：状态变化统一走 `browser://state`，Agent 读取活动走
//! `browser://activity`。

use tauri::{AppHandle, Emitter};

use super::activity::BrowserActivityPayload;
use super::types::{BrowserSettings, BrowserStatePayload, BrowserTabState};

pub const STATE_EVENT: &str = "browser://state";

/// Agent 读取活动（snapshot / console / capture 的每次尝试）。
pub const ACTIVITY_EVENT: &str = "browser://activity";

/// 开关变化。设置窗口与工作区是两个 webview、两个 Pinia 实例，必须由 Rust
/// 扇出，右栏页签才能与设置页保持同一状态源。
pub const SETTINGS_EVENT: &str = "browser://settings";

/// 发送一次状态快照。调用方必须已释放 registry 锁。
pub fn emit_state(app: &AppHandle, tab: BrowserTabState) {
    let _ = app.emit(STATE_EVENT, BrowserStatePayload { tab });
}

/// 发送一条 Agent 读取活动。
pub fn emit_activity(app: &AppHandle, payload: BrowserActivityPayload) {
    let _ = app.emit(ACTIVITY_EVENT, payload);
}

/// 广播当前开关；写入成功后调用。
pub fn emit_settings(app: &AppHandle, settings: BrowserSettings) {
    let _ = app.emit(SETTINGS_EVENT, settings);
}
