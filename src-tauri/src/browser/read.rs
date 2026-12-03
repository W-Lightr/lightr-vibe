//! 读取路径的公共部分：错误类型、授权检查点与隔离世界求值桥。
//!
//! 三个读取 core（snapshot / console / capture）都先调用 `prepare_read`。它是
//! **唯一的 grant 检查点**：可用性 → 标签存在 → grant 存在且允许 Read →
//! loopback pin 复核。之后 core 在锁外做 world eval / 截图，绝不跨锁调用主线程。
//!
//! 活动审计：`prepare_read` 在「标签存在但授权/表面不满足」时发 `refused` /
//! `failed`；可用性关闭与标签不存在不发（无归属或工具组未开）。

use std::sync::mpsc;
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::activity;
use super::agent;
use super::events;
use super::listener;
use super::registry::BrowserRegistry;
use super::surface::BrowserSurface;
use super::types::GrantLevel;

pub const ACTION_READ: &str = "read";
pub const ACTION_CONSOLE: &str = "console";
pub const ACTION_CAPTURE: &str = "capture";

/// 单次读取的超时；world eval 5s，截图单独放宽到 15s。
const EVAL_TIMEOUT: Duration = Duration::from_secs(5);

/// 读取路径的错误。Tauri 命令序列化为 `"<slug>: <detail>"`，MCP 序列化为
/// 结构化结果（Phase 4）。
#[derive(Debug, Clone, PartialEq)]
pub struct BrowserReadError {
    pub slug: &'static str,
    pub detail: Option<String>,
    pub note: Option<String>,
}

impl BrowserReadError {
    pub fn new(slug: &'static str, detail: impl Into<String>) -> Self {
        Self {
            slug,
            detail: Some(detail.into()),
            note: None,
        }
    }

    pub fn with_note(mut self, note: impl Into<String>) -> Self {
        self.note = Some(note.into());
        self
    }
}

impl std::fmt::Display for BrowserReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match (&self.detail, &self.note) {
            (Some(detail), Some(note)) => write!(f, "{}: {detail}（{note}）", self.slug),
            (Some(detail), None) => write!(f, "{}: {detail}", self.slug),
            (None, Some(note)) => write!(f, "{}: {note}", self.slug),
            (None, None) => write!(f, "{}", self.slug),
        }
    }
}

impl std::error::Error for BrowserReadError {}

pub fn no_such_tab_error(tab_id: &str) -> BrowserReadError {
    BrowserReadError::new("browser_no_such_tab", format!("标签 {tab_id} 不存在"))
}

pub fn read_failed(detail: impl Into<String>) -> BrowserReadError {
    BrowserReadError::new("browser_read_failed", detail)
}

pub fn grant_required(detail: impl Into<String>) -> BrowserReadError {
    BrowserReadError::new("browser_grant_required", detail)
}

pub fn stale_ref(detail: impl Into<String>) -> BrowserReadError {
    BrowserReadError::new("browser_stale_ref", detail)
}

pub fn action_failed(detail: impl Into<String>) -> BrowserReadError {
    BrowserReadError::new("browser_action_failed", detail)
}

pub fn control_required(detail: impl Into<String>) -> BrowserReadError {
    BrowserReadError::new("browser_control_required", detail)
}

/// `prepare_read` 的产物：锁外读取所需的全部信息。
#[derive(Debug, Clone)]
pub struct ReadTarget {
    pub handle: BrowserSurface,
    pub expected_origin: String,
    pub epoch: u64,
}

/// 三个读取 core 的固定前缀（design §4.5 / §6.1）。
pub fn prepare_read(
    app: &AppHandle,
    tab_id: &str,
    settings: &super::types::BrowserSettings,
    action: &'static str,
) -> Result<ReadTarget, BrowserReadError> {
    prepare_agent(app, tab_id, settings, action, GrantLevel::Read)
}

/// 动作 core 的前缀：与读取相同，但要求 `Control`。
///
/// 授权检查仍是同一个实现，避免动作路径与读取路径出现两套规则。
pub fn prepare_control(
    app: &AppHandle,
    tab_id: &str,
    settings: &super::types::BrowserSettings,
    action: &'static str,
) -> Result<ReadTarget, BrowserReadError> {
    prepare_agent(app, tab_id, settings, action, GrantLevel::Control)
}

fn prepare_agent(
    app: &AppHandle,
    tab_id: &str,
    settings: &super::types::BrowserSettings,
    action: &'static str,
    need: GrantLevel,
) -> Result<ReadTarget, BrowserReadError> {
    // 1. 工具组可用性：关闭时既无广告也无读取，且不产生活动记录。
    if !settings.tools_enabled {
        return Err(BrowserReadError::new(
            "browser_unavailable",
            "浏览器工具组已关闭",
        ));
    }

    let registry = app.state::<BrowserRegistry>();
    // 2–4. 锁内一次性取出：origin / grant / 表面 / epoch。
    let (origin, grant, surface, epoch) = {
        let tabs = registry.lock();
        let Some(tab) = tabs.get(tab_id) else {
            return Err(no_such_tab_error(tab_id));
        };
        (
            tab.state.origin.clone(),
            tab.state.agent_grant.clone(),
            tab.surface.clone(),
            tab.epoch,
        )
    };
    let Some(origin) = origin.filter(|value| !value.is_empty()) else {
        return Err(refuse(app, tab_id, action, grant_required("页面没有可读取的来源")));
    };

    let covered = grant
        .as_ref()
        .is_some_and(|grant| grant.level.allows(GrantLevel::Read) && grant.covers(&origin));
    if !covered {
        // 防御性清空：正常情况下 `hooks::main_frame_commit` 已在锁内撤销。只有确实
        // 还挂着 grant 时才清空并 emit——无 grant 的未授权读取不该产生状态事件。
        if grant.is_some() {
            if let Some(state) = registry.update_state(tab_id, |state| state.agent_grant = None) {
                events::emit_state(app, state);
            }
        }
        return Err(refuse(
            app,
            tab_id,
            action,
            grant_required("请先在标签工具栏共享该标签"),
        ));
    }

    // 读取只需 Read；动作要求 Control。授权存在且覆盖 origin 但级别不够时，
    // 用 control_required 明确告诉 Agent 重试不会改变授权。
    let allowed = grant
        .as_ref()
        .is_some_and(|grant| grant.level.allows(need));
    if !allowed {
        return Err(refuse(
            app,
            tab_id,
            action,
            control_required("请先在标签工具栏把该标签共享为「允许操作」"),
        ));
    }

    let Some(handle) = surface else {
        return Err(fail(app, tab_id, action, read_failed("标签没有可读取的表面")));
    };

    // 5. loopback pin 复核：探测在锁外，复核在锁内。
    if let Some(port) = listener::loopback_port(&origin) {
        let probed = listener::probe(port);
        recheck_listener(app, tab_id, action, &origin, probed.as_ref())?;
    }

    Ok(ReadTarget {
        handle,
        expected_origin: origin,
        epoch,
    })
}

/// 锁内复核 origin/grant 未变后应用 pin 撤销；撤销时发 state + activity 并拒绝。
///
/// 所有 emit 都在释放 registry 锁之后进行（锁内只读写 map）。
fn recheck_listener(
    app: &AppHandle,
    tab_id: &str,
    action: &'static str,
    origin: &str,
    probed: Option<&listener::ProbedListener>,
) -> Result<(), BrowserReadError> {
    let registry = app.state::<BrowserRegistry>();
    let (still_ok, revoked, state) = {
        let mut tabs = registry.lock();
        let Some(tab) = tabs.get_mut(tab_id) else {
            return Err(no_such_tab_error(tab_id));
        };
        let still_ok = tab.state.origin.as_deref() == Some(origin)
            && tab
                .state
                .agent_grant
                .as_ref()
                .is_some_and(|grant| grant.covers(origin) && grant.level.allows(GrantLevel::Read));
        let revoked = still_ok
            && agent::revoke_if_listener_replaced(&mut tab.state.agent_grant, probed);
        (still_ok, revoked, tab.state.clone())
    };
    if !still_ok {
        return Err(refuse(
            app,
            tab_id,
            action,
            grant_required("授权已变化，请重试"),
        ));
    }
    if revoked {
        events::emit_state(app, state);
        return Err(refuse(
            app,
            tab_id,
            action,
            grant_required("监听该端口的程序已变化，请在标签工具栏重新共享"),
        ));
    }
    Ok(())
}

fn refuse(
    app: &AppHandle,
    tab_id: &str,
    action: &'static str,
    error: BrowserReadError,
) -> BrowserReadError {
    activity::emit(app, tab_id, action, "refused");
    error
}

fn fail(
    app: &AppHandle,
    tab_id: &str,
    action: &'static str,
    error: BrowserReadError,
) -> BrowserReadError {
    activity::emit(app, tab_id, action, "failed");
    error
}

// ---------------------------------------------------------------------------
// 隔离世界求值桥
// ---------------------------------------------------------------------------

/// 在隔离世界求值并解析 `{"ok":true,"value":…}` 信封。
pub fn eval_value(handle: &BrowserSurface, expression: &str) -> Result<Value, BrowserReadError> {
    let envelope = wait_eval(handle, expression)?;
    parse_envelope(&envelope)
}

/// 同 `eval_value`，但使用 `awaitPromise` 信封（元素截图脚本需要）。
pub fn eval_value_await(
    handle: &BrowserSurface,
    expression: &str,
) -> Result<Value, BrowserReadError> {
    let envelope = wait_eval_await(handle, expression)?;
    parse_envelope(&envelope)
}

fn parse_envelope(envelope: &str) -> Result<Value, BrowserReadError> {
    let value: Value =
        serde_json::from_str(envelope).map_err(|e| read_failed(format!("结果不可解析：{e}")))?;
    if value["ok"].as_bool() == Some(true) {
        Ok(value["value"].clone())
    } else {
        Err(read_failed(
            value["error"]
                .as_str()
                .unwrap_or("隔离世界求值失败")
                .to_string(),
        ))
    }
}

fn wait_eval(handle: &BrowserSurface, expression: &str) -> Result<String, BrowserReadError> {
    let (tx, rx) = mpsc::channel();
    handle
        .eval_in_world(expression, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|e| read_failed(e.to_string()))?;
    rx.recv_timeout(EVAL_TIMEOUT)
        .map_err(|_| read_failed("隔离世界求值超时（5s）"))?
        .map_err(read_failed)
}

fn wait_eval_await(handle: &BrowserSurface, expression: &str) -> Result<String, BrowserReadError> {
    let (tx, rx) = mpsc::channel();
    handle
        .eval_in_world_await(expression, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|e| read_failed(e.to_string()))?;
    rx.recv_timeout(EVAL_TIMEOUT)
        .map_err(|_| read_failed("隔离世界求值超时（5s）"))?
        .map_err(read_failed)
}

/// 直接求值（不套 JSON 信封），用于安装 `agent.bundle.js`。
pub fn eval_raw(handle: &BrowserSurface, expression: &str) -> Result<String, BrowserReadError> {
    let (tx, rx) = mpsc::channel();
    handle
        .eval_raw_in_world(expression, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|e| read_failed(e.to_string()))?;
    rx.recv_timeout(EVAL_TIMEOUT)
        .map_err(|_| read_failed("隔离世界求值超时（5s）"))?
        .map_err(read_failed)
}

/// 读取结果必须仍属于授权时的 origin；否则丢弃全部数据。
pub fn ensure_same_origin(url: &str, expected_origin: &str) -> Result<(), BrowserReadError> {
    let parsed = tauri::Url::parse(url).map_err(|_| read_failed("读取结果无法解析地址"))?;
    if super::policy::origin_of(&parsed).as_deref() != Some(expected_origin) {
        return Err(read_failed("页面已导航，读取结果已丢弃"));
    }
    Ok(())
}
