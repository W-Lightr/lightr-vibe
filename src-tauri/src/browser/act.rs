//! Agent 动作执行：宿主完成授权与陈旧检查后，在隔离世界调用 `act`。
//!
//! 与读取路径一样，授权检查收敛在 [`read::prepare_control`]，这里不复制规则。
//! 宿主只负责「生成脚本 → 求值 → 把世界答案映射成 `ActionOutcome`」；ref 的
//! 解析、遮挡判断与事件合成全部在隔离世界（`browser-agent/src/act.ts`）。
//!
//! click / hover 在 Windows 且标签可见时先走受信指针（design §7）：隔离世界
//! `locate` 出视口坐标 → 复核 stale/授权 → CDP 投递真实鼠标事件。只有确信
//! 什么都没送到页面时才回退合成；部分送达或超时按失败返回，绝不重试。

use std::sync::mpsc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::activity;
use super::read::{self, BrowserReadError};
use super::registry::BrowserRegistry;
use super::surface::{BrowserSurface, PointerButton, PointerDelivery, PointerGesture};
use super::types::GrantLevel;

/// 合成动作的求值超时；与读取路径一致。超时说明动作可能已部分发生。
const ACT_TIMEOUT: Duration = Duration::from_secs(5);

/// 受信指针投递的超时。超时按「可能已部分送达」处理，不回退合成。
const POINTER_TIMEOUT: Duration = Duration::from_secs(5);

/// `browser_agent_act` 的 `action` 入参（camelCase，`kind` 判别）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ActionRequest {
    Click {
        #[serde(default)]
        button: Button,
        #[serde(default = "default_count")]
        count: u8,
    },
    Hover,
    Type {
        text: String,
        #[serde(default)]
        submit: bool,
    },
    Press {
        key: String,
    },
    Select {
        values: Vec<String>,
    },
}

fn default_count() -> u8 {
    1
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    #[default]
    Left,
    Right,
}

/// 本次动作实际走的路径：脚本合成事件，或宿主投递的真实指针（仅 Windows
/// 可见标签的 click / hover）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Fidelity {
    Synthetic,
    Trusted,
}

/// `browser_agent_act` 的返回形状（与父契约逐字段一致）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionOutcome {
    pub ok: bool,
    pub fidelity: Fidelity,
    /// 仅 `browser_*` slug；引擎 slug 以 `<slug>：` 前缀放在 `detail`。
    pub error: Option<String>,
    pub detail: Option<String>,
    pub note: Option<String>,
}

impl ActionOutcome {
    pub fn success(fidelity: Fidelity) -> Self {
        Self {
            ok: true,
            fidelity,
            error: None,
            detail: None,
            note: None,
        }
    }

    pub fn failure(error: impl Into<String>, detail: impl Into<String>, fidelity: Fidelity) -> Self {
        Self {
            ok: false,
            fidelity,
            error: Some(error.into()),
            detail: Some(detail.into()),
            note: None,
        }
    }

    fn from_error(error: BrowserReadError, fidelity: Fidelity) -> Self {
        let detail = match (&error.detail, &error.note) {
            (Some(detail), Some(note)) => format!("{detail}（{note}）"),
            (Some(detail), None) => detail.clone(),
            (None, Some(note)) => note.clone(),
            (None, None) => error.slug.to_string(),
        };
        Self::failure(error.slug, detail, fidelity)
    }
}

/// 世界层 `act` / `locate` 的答案；字段缺失由 serde 补齐，未知字段忽略。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorldAnswer {
    ok: bool,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    detail: Option<String>,
    #[serde(default)]
    note: Option<String>,
    /// 仅 `locate` 成功时出现：视口 CSS 像素坐标。
    #[serde(default)]
    x: Option<f64>,
    #[serde(default)]
    y: Option<f64>,
}

/// 活动记录的动作名：与 MCP 工具一一对应。
pub fn action_slug(action: &ActionRequest) -> &'static str {
    match action {
        ActionRequest::Click { .. } => "click",
        ActionRequest::Hover => "hover",
        ActionRequest::Type { .. } => "type",
        ActionRequest::Press { .. } => "press_key",
        ActionRequest::Select { .. } => "select_option",
    }
}

/// 动作是否需要 ref（`Press` 可以对当前焦点按键）。
pub fn ref_required(action: &ActionRequest) -> bool {
    !matches!(action, ActionRequest::Press { .. })
}

impl ActionRequest {
    /// 只有 click / hover 有受信指针路径；输入、按键、选择永远是合成事件。
    pub fn is_pointer(&self) -> bool {
        matches!(self, ActionRequest::Click { .. } | ActionRequest::Hover)
    }
}

/// 从 generation 的最后一个点后解析宿主 epoch。格式非法 → `None`。
pub fn epoch_from_generation(generation: &str) -> Option<u64> {
    let (_, epoch) = generation.rsplit_once('.')?;
    epoch.parse::<u64>().ok()
}

/// 构造世界调用脚本。generation / ref / action 都由 `serde_json` 转义后嵌入。
pub fn build_script(generation: &str, reference: Option<&str>, action: &ActionRequest) -> String {
    let generation = serde_json::to_string(generation).unwrap_or_else(|_| "\"\"".to_string());
    let reference = match reference {
        Some(value) => serde_json::to_string(value).unwrap_or_else(|_| "null".to_string()),
        None => "null".to_string(),
    };
    let action = serde_json::to_string(action).unwrap_or_else(|_| "{}".to_string());
    format!(
        "(() => {{ \
           const a = globalThis.__lightrAgent; \
           if (!a || typeof a.act !== 'function') return JSON.stringify({{ ok: false, code: 'engine-absent' }}); \
           try {{ \
             return JSON.stringify(a.act({generation}, {reference}, {action})); \
           }} catch (e) {{ \
             return JSON.stringify({{ ok: false, code: 'unsupported', detail: String(e && e.message || e) }}); \
           }} \
         }})()"
    )
}

/// 同步实现，供 Tauri 命令在 `spawn_blocking` 中调用。
pub fn agent_act_core(
    app: &AppHandle,
    tab_id: &str,
    generation: &str,
    reference: Option<&str>,
    action: ActionRequest,
) -> ActionOutcome {
    let slug = action_slug(&action);
    let settings = super::settings::load();

    // 1–4. 可用性 → 标签 → grant 覆盖 → Control。拒绝时 prepare 已发活动记录。
    let target = match read::prepare_control(app, tab_id, &settings, slug) {
        Ok(target) => target,
        Err(error) => return ActionOutcome::from_error(error, Fidelity::Synthetic),
    };

    // 5. 宿主层 stale：generation 的 epoch 段必须等于 registry 里当前 epoch。
    if epoch_from_generation(generation) != Some(target.epoch) {
        activity::emit(app, tab_id, slug, "failed");
        return ActionOutcome::failure(
            "browser_stale_ref",
            "stale：这个 ref 属于更早的快照，或页面已经导航。重新调用 browser_snapshot 并使用新快照里的 ref。",
            Fidelity::Synthetic,
        );
    }

    // 调用方直接调用命令时也要拒绝缺失的 ref；世界层同样会兜底。
    if ref_required(&action) && reference.map_or(true, str::is_empty) {
        activity::emit(app, tab_id, slug, "failed");
        return ActionOutcome::failure(
            "browser_action_failed",
            format!("unsupported：{slug} 需要 ref。"),
            Fidelity::Synthetic,
        );
    }

    let outcome = if trusted_eligible(
        target.handle.supports_trusted_input(),
        action.is_pointer(),
        app.state::<BrowserRegistry>().visible(tab_id) == Some(true),
    ) {
        match trusted_pointer(app, tab_id, &target, generation, reference.unwrap_or_default(), &action)
        {
            Trusted::Delivered => ActionOutcome::success(Fidelity::Trusted),
            Trusted::Rejected(outcome) => outcome,
            Trusted::Fallback => {
                // locate 花掉的时间足以让页面导航；合成事件落地前再确认一次。
                if let Err(outcome) =
                    ensure_current(app, tab_id, generation, &target.expected_origin)
                {
                    activity::emit(app, tab_id, slug, "failed");
                    return outcome;
                }
                synthetic(&target.handle, generation, reference, &action, true)
            }
        }
    } else {
        synthetic(&target.handle, generation, reference, &action, false)
    };
    activity::emit(
        app,
        tab_id,
        slug,
        if outcome.ok { "done" } else { "failed" },
    );
    outcome
}

/// 是否走受信指针：平台支持、动作是 click/hover、且标签当前可见。
///
/// 不可见的原生表面被移出窗口，CDP 坐标可能落到别处，所以只走合成。
pub fn trusted_eligible(supports_trusted_input: bool, is_pointer: bool, visible: bool) -> bool {
    supports_trusted_input && is_pointer && visible
}

/// 受信投递的三种结局。
enum Trusted {
    Delivered,
    /// 什么都没送到页面：可以安全地回退合成。
    Fallback,
    /// 世界层拒绝，或已部分送达：以失败结束，绝不重试。
    Rejected(ActionOutcome),
}

/// locate → 复核 → 投递。只有 click / hover 会到这里。
fn trusted_pointer(
    app: &AppHandle,
    tab_id: &str,
    target: &read::ReadTarget,
    generation: &str,
    reference: &str,
    action: &ActionRequest,
) -> Trusted {
    let located = match locate_world(&target.handle, generation, reference) {
        Ok(answer) => answer,
        Err(error) => {
            return Trusted::Rejected(ActionOutcome::from_error(error, Fidelity::Trusted))
        }
    };
    if !located.ok {
        // stale / obscured / disabled 等由世界层判定；回退合成本来也会得到同一拒绝。
        return Trusted::Rejected(map_world_answer(located, Fidelity::Trusted));
    }
    let (Some(x), Some(y)) = (located.x, located.y) else {
        // 世界说 ok 却没给坐标：宿主不认识这个版本，退回合成而不是硬投递。
        return Trusted::Fallback;
    };
    let gesture = match action {
        ActionRequest::Click { button, count } => PointerGesture::Click {
            x,
            y,
            button: match button {
                Button::Left => PointerButton::Left,
                Button::Right => PointerButton::Right,
            },
            count: (*count).clamp(1, 3),
        },
        ActionRequest::Hover => PointerGesture::Move { x, y },
        _ => return Trusted::Fallback,
    };
    // locate 的答案已经旧了几毫秒，指针即将真实落下：授权与文档必须仍是原来的。
    if let Err(outcome) = ensure_current(app, tab_id, generation, &target.expected_origin) {
        return Trusted::Rejected(outcome);
    }
    match dispatch_pointer_wait(&target.handle, gesture) {
        Ok(PointerDelivery::Delivered) => Trusted::Delivered,
        Ok(PointerDelivery::NotDelivered) => Trusted::Fallback,
        // 超时/半途失败：不知道页面收到了多少，合成会变成双事件。
        Ok(PointerDelivery::Partial) | Err(()) => Trusted::Rejected(ActionOutcome::failure(
            "browser_action_failed",
            "partial：指针只投递了一部分，页面可能已经收到按下；请重新快照确认实际状态，不要重试同一动作。",
            Fidelity::Trusted,
        )),
    }
}

/// 有界等待一次指针投递。超时按「可能已部分送达」返回 `Partial`。
fn dispatch_pointer_wait(
    handle: &BrowserSurface,
    gesture: PointerGesture,
) -> Result<PointerDelivery, ()> {
    let (tx, rx) = mpsc::channel();
    if handle
        .dispatch_pointer(gesture, move |delivery| {
            let _ = tx.send(delivery);
        })
        .is_err()
    {
        // 连主线程都没进去：什么都没发生，可以回退合成。
        return Ok(PointerDelivery::NotDelivered);
    }
    match rx.recv_timeout(POINTER_TIMEOUT) {
        Ok(delivery) => Ok(delivery),
        Err(_) => Ok(PointerDelivery::Partial),
    }
}

/// 合成路径；`fell_back` 时在 note 里如实说明受信投递失败。
fn synthetic(
    handle: &BrowserSurface,
    generation: &str,
    reference: Option<&str>,
    action: &ActionRequest,
    fell_back: bool,
) -> ActionOutcome {
    let script = build_script(generation, reference, action);
    let mut outcome = match eval_world_answer(handle, &script) {
        Ok(answer) => map_world_answer(answer, Fidelity::Synthetic),
        Err(error) => ActionOutcome::from_error(error, Fidelity::Synthetic),
    };
    if fell_back {
        let note = "受信输入投递失败，已回退为合成事件。";
        outcome.note = Some(match outcome.note.take() {
            Some(existing) => format!("{existing}{note}"),
            None => note.to_string(),
        });
    }
    outcome
}

/// 在动作/投递落地前复核宿主事实：标签还在、文档 epoch 未变、grant 仍是 Control。
fn ensure_current(
    app: &AppHandle,
    tab_id: &str,
    generation: &str,
    expected_origin: &str,
) -> Result<(), ActionOutcome> {
    let registry = app.state::<BrowserRegistry>();
    let Some(tab) = registry.get(tab_id) else {
        return Err(ActionOutcome::failure(
            "browser_no_such_tab",
            "标签已关闭。",
            Fidelity::Synthetic,
        ));
    };
    if epoch_from_generation(generation) != Some(tab.epoch) {
        return Err(ActionOutcome::failure(
            "browser_stale_ref",
            "stale：页面在动作期间发生了导航，旧 ref 已失效。重新调用 browser_snapshot。",
            Fidelity::Synthetic,
        ));
    }
    let control = tab.state.agent_grant.as_ref().is_some_and(|grant| {
        grant.level.allows(GrantLevel::Control) && grant.covers(expected_origin)
    });
    if !control {
        return Err(ActionOutcome::failure(
            "browser_grant_required",
            "共享已在动作期间被撤销；请让用户重新共享为「允许操作」。",
            Fidelity::Synthetic,
        ));
    }
    Ok(())
}

/// 构造世界层 `locate` 调用脚本（受信路径第一步）。
pub fn build_locate_script(generation: &str, reference: &str) -> String {
    let generation = serde_json::to_string(generation).unwrap_or_else(|_| "\"\"".to_string());
    let reference = serde_json::to_string(reference).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(() => {{ \
           const a = globalThis.__lightrAgent; \
           if (!a || typeof a.locate !== 'function') return JSON.stringify({{ ok: false, code: 'engine-absent' }}); \
           try {{ \
             return JSON.stringify(a.locate({generation}, {reference})); \
           }} catch (e) {{ \
             return JSON.stringify({{ ok: false, code: 'unsupported', detail: String(e && e.message || e) }}); \
           }} \
         }})()"
    )
}

/// 在隔离世界执行脚本并把世界答案解析出来。act 与 locate 共用同一信封。
fn eval_world_answer(
    handle: &BrowserSurface,
    script: &str,
) -> Result<WorldAnswer, BrowserReadError> {
    super::snapshot::ensure_agent(handle)?;
    let (tx, rx) = mpsc::channel();
    handle
        .eval_in_world(script, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|e| read::read_failed(e.to_string()))?;
    let envelope = rx
        .recv_timeout(ACT_TIMEOUT)
        .map_err(|_| {
            read::action_failed("动作执行超时（5s）；页面可能已部分发生变化，请重新快照确认。")
        })?
        .map_err(read::read_failed)?;

    let outer: Value = serde_json::from_str(&envelope)
        .map_err(|e| read::read_failed(format!("动作结果不可解析：{e}")))?;
    if outer["ok"].as_bool() != Some(true) {
        return Err(read::read_failed(
            outer["error"]
                .as_str()
                .unwrap_or("隔离世界执行动作失败")
                .to_string(),
        ));
    }
    let value = &outer["value"];
    // 世界脚本返回 JSON 字符串；外层信封把这层字符串原样带回来。
    let raw = value
        .as_str()
        .ok_or_else(|| read::read_failed("动作结果不是 JSON 对象"))?;
    serde_json::from_str::<WorldAnswer>(raw)
        .map_err(|e| read::read_failed(format!("动作结果不可解析：{e}")))
}

fn locate_world(
    handle: &BrowserSurface,
    generation: &str,
    reference: &str,
) -> Result<WorldAnswer, BrowserReadError> {
    eval_world_answer(handle, &build_locate_script(generation, reference))
}

/// 把世界答案映射为父契约结果。
///
/// - `ok` → 成功（`fidelity` 是本次实际尝试的路径）。
/// - `stale` → `browser_stale_ref`。
/// - `engine-absent` → `browser_stale_ref`，提示先快照。
/// - 其余引擎 slug → `browser_action_failed`，detail 带 `<slug>：` 前缀。
fn map_world_answer(answer: WorldAnswer, fidelity: Fidelity) -> ActionOutcome {
    if answer.ok {
        let mut outcome = ActionOutcome::success(fidelity);
        outcome.note = answer.note;
        return outcome;
    }
    let code = answer.code.as_deref().unwrap_or("unsupported");
    if code == "engine-absent" {
        return ActionOutcome::failure(
            "browser_stale_ref",
            "stale：该页面尚未安装 Agent 助手或尚未生成快照；先调用 browser_snapshot。",
            fidelity,
        );
    }
    let detail = match answer.detail {
        Some(detail) if !detail.is_empty() => format!("{code}：{detail}"),
        _ => format!("{code}：动作失败。"),
    };
    let slug = if code == "stale" {
        "browser_stale_ref"
    } else {
        "browser_action_failed"
    };
    let mut outcome = ActionOutcome::failure(slug, detail, fidelity);
    outcome.note = answer.note;
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    fn action(kind: &str) -> ActionRequest {
        serde_json::from_value(serde_json::json!({ "kind": kind })).unwrap()
    }

    #[test]
    fn click_defaults_to_left_once() {
        let ActionRequest::Click { button, count } = action("click") else {
            panic!("not a click");
        };
        assert_eq!(button, Button::Left);
        assert_eq!(count, 1);
    }

    #[test]
    fn action_request_round_trips_camel_case() {
        let parsed: ActionRequest =
            serde_json::from_value(serde_json::json!({ "kind": "click", "button": "right", "count": 2 }))
                .unwrap();
        let value = serde_json::to_value(&parsed).unwrap();
        assert_eq!(value["kind"], "click");
        assert_eq!(value["button"], "right");
        assert_eq!(value["count"], 2);

        let typed: ActionRequest = serde_json::from_value(
            serde_json::json!({ "kind": "type", "text": "hello", "submit": true }),
        )
        .unwrap();
        assert_eq!(
            typed,
            ActionRequest::Type {
                text: "hello".into(),
                submit: true
            }
        );
    }

    #[test]
    fn action_slug_matches_tool_names() {
        assert_eq!(action_slug(&action("click")), "click");
        assert_eq!(action_slug(&action("hover")), "hover");
        assert_eq!(
            action_slug(&ActionRequest::Press { key: "Enter".into() }),
            "press_key"
        );
    }

    #[test]
    fn epoch_is_read_from_the_last_dot() {
        assert_eq!(epoch_from_generation("tok.3.7"), Some(7));
        assert_eq!(epoch_from_generation("tok.7"), Some(7));
        assert_eq!(epoch_from_generation("tok"), None);
        assert_eq!(epoch_from_generation("tok.3.x"), None);
    }

    #[test]
    fn script_escapes_caller_strings() {
        let script = build_script(
            "gen\"1",
            Some("ref\"2"),
            &ActionRequest::Press {
                key: "Enter\"".into(),
            },
        );
        assert!(script.contains(r#""gen\"1""#), "{script}");
        assert!(script.contains(r#""ref\"2""#), "{script}");
        assert!(script.contains("engine-absent"), "{script}");
        assert!(script.contains(r#""kind":"press""#), "{script}");
    }

    #[test]
    fn world_failures_map_to_the_parent_slugs() {
        let stale = map_world_answer(
            WorldAnswer {
                ok: false,
                code: Some("stale".into()),
                detail: Some("页面变了".into()),
                note: None,
                ..Default::default()
            },
            Fidelity::Synthetic,
        );
        assert_eq!(stale.error.as_deref(), Some("browser_stale_ref"));
        assert_eq!(stale.detail.as_deref(), Some("stale：页面变了"));

        let obscured = map_world_answer(
            WorldAnswer {
                ok: false,
                code: Some("obscured".into()),
                detail: Some("dialog 在按钮之上".into()),
                ..Default::default()
            },
            Fidelity::Synthetic,
        );
        assert_eq!(obscured.error.as_deref(), Some("browser_action_failed"));
        assert_eq!(
            obscured.detail.as_deref(),
            Some("obscured：dialog 在按钮之上")
        );

        let absent = map_world_answer(
            WorldAnswer {
                ok: false,
                code: Some("engine-absent".into()),
                ..Default::default()
            },
            Fidelity::Synthetic,
        );
        assert_eq!(absent.error.as_deref(), Some("browser_stale_ref"));
    }

    #[test]
    fn world_success_keeps_the_note() {
        let outcome = map_world_answer(
            WorldAnswer {
                ok: true,
                note: Some("页面地址已变化".into()),
                ..Default::default()
            },
            Fidelity::Synthetic,
        );
        assert!(outcome.ok);
        assert_eq!(outcome.fidelity, Fidelity::Synthetic);
        assert_eq!(outcome.note.as_deref(), Some("页面地址已变化"));
    }

    #[test]
    fn trusted_path_is_only_for_supported_visible_pointer_actions() {
        assert!(trusted_eligible(true, true, true));
        assert!(!trusted_eligible(false, true, true));
        assert!(!trusted_eligible(true, false, true));
        assert!(!trusted_eligible(true, true, false));

        assert!(action("click").is_pointer());
        assert!(action("hover").is_pointer());
        assert!(!ActionRequest::Press { key: "Enter".into() }.is_pointer());
        assert!(!ActionRequest::Select { values: vec!["a".into()] }.is_pointer());
    }

    #[test]
    fn locate_script_escapes_caller_strings() {
        let script = build_locate_script("gen\"1", "ref\"2");
        assert!(script.contains(r#""gen\"1""#), "{script}");
        assert!(script.contains(r#""ref\"2""#), "{script}");
        assert!(script.contains("a.locate("), "{script}");
        assert!(script.contains("engine-absent"), "{script}");
    }
}
