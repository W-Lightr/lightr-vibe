//! 浏览器事件扇出：状态变化统一走 `browser://state`，Agent 活动走
//! `browser://activity`，eval 逐条确认走 `browser://eval-request`。

use tauri::{AppHandle, Emitter};

use super::activity::BrowserActivityPayload;
use super::types::{BrowserSettings, BrowserStatePayload, BrowserTabState};

pub const STATE_EVENT: &str = "browser://state";

/// Agent 活动（读工具、导航工具、动作与 eval 的每次尝试）。
pub const ACTIVITY_EVENT: &str = "browser://activity";

/// 开关变化。设置窗口与工作区是两个 webview、两个 Pinia 实例，必须由 Rust
/// 扇出，右栏页签才能与设置页保持同一状态源。
pub const SETTINGS_EVENT: &str = "browser://settings";

/// `browser_eval` 的逐条确认请求；前端把原生表面隐藏后展示确认卡。
pub const EVAL_REQUEST_EVENT: &str = "browser://eval-request";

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

/// 把一次待确认的 eval 请求交给前端。
pub fn emit_eval_request(app: &AppHandle, payload: &super::confirm::EvalRequestPayload) {
    let _ = app.emit(EVAL_REQUEST_EVENT, payload);
}
