//! `browser_eval`：在页面**主世界**执行调用方给的代码，结果只当页面数据报告。
//!
//! 三重门禁（工具组 → eval 开关 → Control 授权）之外，本模块还负责长度、超时、
//! 全局单槽、逐条确认，以及「地址独立读取 + 结果扣留」：
//!
//! * 代码被原样内联进 wrapper 的函数体，因此返回值可以被代码/页面任意伪造；
//!   宿主**从不**用返回值做地址、origin、授权或路由判断。
//! * 执行前后各在隔离世界读一次 `location.href`，执行后再与 grant 比较；页面
//!   离开授权范围时丢弃结果。这是 AC8。
//! * 渲染器（`js/eval-render.js`）只负责把值描述成有界、可解析的文本；它整体
//!   包在 try/catch 里，页面篡改全局最多让结果变差，不影响宿主决策。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Url};

use super::activity;
use super::confirm::{self, AskRefused, EvalGate, EvalRequestPayload};
use super::read::{self, BrowserReadError};
use super::registry::BrowserRegistry;
use super::snapshot::PageAddress;
use super::surface::BrowserSurface;
use super::types::GrantLevel;

/// 活动记录里的动作名。
pub const ACTION_EVAL: &str = "eval";

/// 一次调用能送来的最多代码字符数。上限约束的是「人能否读完」，不是成本。
pub const MAX_EVAL_CODE_CHARS: usize = 4000;

/// 结果返回给模型的最多字符数。
pub const MAX_EVAL_VALUE_CHARS: usize = 4000;

/// 宿主愿意解析的页面原始应答上限；这是对不诚实页面的兜底。
pub const MAX_EVAL_ANSWER_BYTES: usize = 256 * 1024;

/// 页面主世界的执行上限；同步死循环无法抢占，超时后仍需用户刷新页面。
pub const EVAL_EXEC_TIMEOUT: Duration = Duration::from_secs(10);

/// `kind` 超过这个长度就不再像类型名。
const MAX_KIND_CHARS: usize = 32;

/// 渲染器源码。它不进 `agent.bundle.js`：那是隔离世界，而 eval 必须进页面主世界。
const EVAL_RENDER_JS: &str = include_str!("js/eval-render.js");

/// `browser_eval` 的返回形状（design §2.3）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalOutcome {
    pub ok: bool,
    /// `value` / `string` / `json` / `undefined` / `function` / `exception` /
    /// `unrenderable`；被拒绝时为空串。
    pub kind: String,
    /// ≤ [`MAX_EVAL_VALUE_CHARS`]；异常时是错误消息。
    pub value: String,
    pub truncated: bool,
    /// 只在已获授权且地址读取成功时出现，且只来自隔离世界。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl EvalOutcome {
    fn success(answer: Answer, url: String, note: Option<String>) -> Self {
        Self {
            ok: true,
            kind: answer.kind,
            value: answer.value,
            truncated: answer.truncated,
            url: Some(url),
            error: None,
            detail: None,
            note,
        }
    }

    /// 业务失败：`ok:false`、`kind`/`value` 为空，slug 放在 `error`。
    pub fn failure(error: impl Into<String>, detail: impl Into<String>, url: Option<String>) -> Self {
        Self {
            ok: false,
            kind: String::new(),
            value: String::new(),
            truncated: false,
            url,
            error: Some(error.into()),
            detail: Some(detail.into()),
            note: None,
        }
    }

    fn from_error(error: BrowserReadError) -> Self {
        let detail = match (&error.detail, &error.note) {
            (Some(detail), Some(note)) => format!("{detail}（{note}）"),
            (Some(detail), None) => detail.clone(),
            (None, Some(note)) => note.clone(),
            (None, None) => error.slug.to_string(),
        };
        Self::failure(error.slug, detail, None)
    }
}

/// 代码还没被放到任何人面前的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BadCode {
    Empty,
    TooLong,
}

impl BadCode {
    pub fn message(self) -> String {
        match self {
            BadCode::Empty => {
                "browser_eval 需要 `code`：一段作为函数体在页面上运行的代码，用 return 返回结果。"
                    .to_string()
            }
            BadCode::TooLong => format!(
                "browser_eval 最多接受 {MAX_EVAL_CODE_CHARS} 个字符的代码。用户需要读完并批准每一段代码，请发送能回答问题的最小片段。"
            ),
        }
    }
}

/// 长度按 Unicode 标量计：它代表「有多少要读」，而不是字节数。
pub fn validate_code(code: &str) -> Result<(), BadCode> {
    if code.trim().is_empty() {
        return Err(BadCode::Empty);
    }
    if code.chars().count() > MAX_EVAL_CODE_CHARS {
        return Err(BadCode::TooLong);
    }
    Ok(())
}

/// 页面渲染器交回的答案。
#[derive(Debug, Clone, PartialEq)]
struct Answer {
    kind: String,
    value: String,
    truncated: bool,
}

impl Answer {
    fn plain(text: &str) -> Self {
        let (value, truncated) = clip(text, MAX_EVAL_VALUE_CHARS);
        Self {
            kind: "string".to_string(),
            value,
            truncated,
        }
    }
}

/// 构造页面主世界求值的表达式。
///
/// `code` 原样嵌进函数体，前后各留一个换行：以 `//` 结尾的片段才不会吞掉
/// wrapper。渲染器也放在同一个函数里，求值不会在页面全局留下名字。
pub fn build_page_eval_script(code: &str) -> String {
    format!(
        "(function(){{\n{EVAL_RENDER_JS}\ntry {{\nvar __lightrEvalValue = (function () {{\n{code}\n}})();\nreturn __lightrEvalRender(__lightrEvalValue);\n}} catch (e) {{\nreturn __lightrEvalError(e);\n}}\n}})()"
    )
}

/// `text` 截到 `limit` 个字符，以及是否发生截断。按 Rust 字符边界切。
fn clip(text: &str, limit: usize) -> (String, bool) {
    match text.char_indices().nth(limit) {
        None => (text.to_string(), false),
        Some((end, _)) => (text[..end].to_string(), true),
    }
}

fn normalize_kind(kind: Option<&str>) -> String {
    match kind {
        Some(kind) if !kind.is_empty() && kind.chars().count() <= MAX_KIND_CHARS => {
            kind.to_string()
        }
        _ => "unknown".to_string(),
    }
}

/// 解析页面交给宿主的原始应答。
///
/// 嵌套两层 JSON：外层是引擎对「表达式结果」的编码（wrapper 返回字符串），
/// 内层是渲染器构造的 `{ kind, value, truncated }`。任何解析失败都按纯文本
/// 处理（kind `string`），因为代码可以跳出 wrapper 返回任意东西。
fn parse_eval_answer(raw: &str) -> Result<Answer, BrowserReadError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return Err(read::read_failed(
            "页面没有返回结果：代码可能未能解析，或没有用 return 交出值。",
        ));
    }
    if raw.len() > MAX_EVAL_ANSWER_BYTES {
        return Err(read::read_failed(format!(
            "页面应答超过宿主读取上限（{} KiB）；请用 return 返回摘要，而不是整个文档。",
            MAX_EVAL_ANSWER_BYTES / 1024
        )));
    }
    let parsed: Value = match serde_json::from_str(trimmed) {
        Ok(value) => value,
        Err(_) => return Ok(Answer::plain(trimmed)),
    };
    match parsed {
        Value::Object(map) => {
            let kind = map.get("kind").and_then(Value::as_str);
            let value = map.get("value").and_then(Value::as_str);
            if kind.is_none() && value.is_none() {
                return Ok(Answer::plain(trimmed));
            }
            let truncated = map
                .get("truncated")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let (value, clipped) = clip(value.unwrap_or_default(), MAX_EVAL_VALUE_CHARS);
            Ok(Answer {
                kind: normalize_kind(kind),
                value,
                truncated: truncated || clipped,
            })
        }
        Value::String(text) => Ok(Answer::plain(&text)),
        _ => Ok(Answer::plain(trimmed)),
    }
}

fn origin_of_url(url: &str) -> Option<String> {
    Url::parse(url)
        .ok()
        .and_then(|parsed| super::policy::origin_of(&parsed))
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

static REQUEST_SEQ: AtomicU64 = AtomicU64::new(0);

fn next_request_id() -> String {
    let seq = REQUEST_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    format!("eval-{}-{seq}", now_millis())
}

/// 在页面主世界执行 `script` 并等最多 `timeout`。
fn eval_in_page_wait(
    handle: &BrowserSurface,
    script: &str,
    timeout: Duration,
) -> Result<String, BrowserReadError> {
    let (tx, rx) = mpsc::channel();
    handle
        .eval_in_page(script, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|e| read::read_failed(e.to_string()))?;
    rx.recv_timeout(timeout)
        .map_err(|_| {
            read::action_failed(
                "脚本未在时限内完成；页面可能仍在执行。刷新或关闭该标签可以停止它。",
            )
        })?
        .map_err(read::read_failed)
}

/// 执行后读取地址：最多两次、间隔 100ms；仍失败则扣留结果。
fn read_address_after(handle: &BrowserSurface) -> Result<PageAddress, BrowserReadError> {
    let mut last = super::snapshot::read_page_address(handle);
    if last.is_ok() {
        return last;
    }
    std::thread::sleep(Duration::from_millis(100));
    last = super::snapshot::read_page_address(handle);
    last
}

fn grant_covers_read(app: &AppHandle, tab_id: &str, origin: Option<&str>) -> bool {
    let Some(origin) = origin else {
        return false;
    };
    let registry = app.state::<BrowserRegistry>();
    registry.state(tab_id).is_some_and(|state| {
        state
            .agent_grant
            .as_ref()
            .is_some_and(|grant| grant.level.allows(GrantLevel::Read) && grant.covers(origin))
    })
}

fn refused(app: &AppHandle, tab_id: &str, outcome: EvalOutcome) -> EvalOutcome {
    activity::emit(app, tab_id, ACTION_EVAL, "refused");
    outcome
}

fn failed(app: &AppHandle, tab_id: &str, outcome: EvalOutcome) -> EvalOutcome {
    activity::emit(app, tab_id, ACTION_EVAL, "failed");
    outcome
}

/// 同步实现，供 `browser_agent_eval` 在 `spawn_blocking` 中调用。
///
/// 门禁顺序是安全契约：步 1、2 必须先于标签/授权检查，关闭的 eval 不泄露标签
/// 是否存在（design §6.1）。
pub fn agent_eval_core(app: &AppHandle, tab_id: &str, code: &str) -> EvalOutcome {
    let settings = super::settings::load();

    // 1. 工具组开关。
    if !settings.tools_enabled {
        return EvalOutcome::failure(
            "browser_unavailable",
            "浏览器工具组已关闭；请让用户在设置中开启。",
            None,
        );
    }

    // 2. eval 开关：先于标签检查，关闭时不泄露标签存在与否。
    if !settings.eval_enabled {
        return EvalOutcome::failure(
            "browser_eval_disabled",
            "浏览器脚本执行未开启（eval 默认关闭）；请让用户阅读风险说明后开启。",
            None,
        );
    }

    // 3–5. 标签存在 → grant 覆盖 origin → Control。拒绝时 prepare 已发活动记录。
    let target = match read::prepare_control(app, tab_id, &settings, ACTION_EVAL) {
        Ok(target) => target,
        Err(error) => return EvalOutcome::from_error(error),
    };

    // 4b. 执行前地址以隔离世界为准，并再次确认它仍在 grant 的 origin 上。
    let before = match super::snapshot::read_page_address(&target.handle) {
        Ok(address) => address,
        Err(error) => return failed(app, tab_id, EvalOutcome::from_error(error)),
    };
    if origin_of_url(&before.url).as_deref() != Some(target.expected_origin.as_str()) {
        return refused(
            app,
            tab_id,
            EvalOutcome::failure(
                "browser_grant_required",
                "页面已离开授权范围；请让用户重新共享该标签。",
                None,
            ),
        );
    }

    // 6. 代码校验在占槽之前；非法代码不占用全局槽。
    if let Err(bad) = validate_code(code) {
        return failed(
            app,
            tab_id,
            EvalOutcome::failure("browser_action_failed", bad.message(), None),
        );
    }

    // 7. 全局单槽：整个执行（含等待确认）期间只允许一个脚本。
    let request_id = next_request_id();
    let gate = app.state::<EvalGate>();
    let Some(_guard) = gate.acquire(tab_id, &request_id) else {
        return refused(
            app,
            tab_id,
            EvalOutcome::failure(
                "browser_eval_busy",
                "另一个脚本正在执行或等待用户确认；请稍后再试。",
                None,
            ),
        );
    };

    // 8. 逐条确认开启时，刚被拒绝的标签处于安静期。
    if settings.eval_approval_on && gate.is_cooling(tab_id) {
        return refused(
            app,
            tab_id,
            EvalOutcome::failure(
                "browser_eval_declined",
                "该标签刚拒绝过脚本，仍在冷却期；请等待冷却结束后再试。",
                None,
            ),
        );
    }

    // 9. 逐条确认：把问题交给前端，沉默按拒绝处理。
    let before_exec = if settings.eval_approval_on {
        let title = app
            .state::<BrowserRegistry>()
            .state(tab_id)
            .and_then(|state| state.title)
            .unwrap_or_default();
        let rx = match gate.arm(tab_id, &request_id) {
            Ok(rx) => rx,
            Err(AskRefused::CoolingDown) => {
                return refused(
                    app,
                    tab_id,
                    EvalOutcome::failure(
                        "browser_eval_declined",
                        "该标签刚拒绝过脚本，仍在冷却期。",
                        None,
                    ),
                )
            }
            Err(AskRefused::Busy) => {
                return refused(
                    app,
                    tab_id,
                    EvalOutcome::failure(
                        "browser_eval_busy",
                        "另一个脚本正在等待用户确认。",
                        None,
                    ),
                )
            }
        };
        super::events::emit_eval_request(
            app,
            &EvalRequestPayload {
                request_id: request_id.clone(),
                tab_id: tab_id.to_string(),
                owner_window: "main".to_string(),
                origin: target.expected_origin.clone(),
                title,
                code: code.to_string(),
                expires_at: now_millis() + confirm::EVAL_CONFIRM_TIMEOUT.as_millis() as i64,
            },
        );
        match rx.recv_timeout(confirm::EVAL_CONFIRM_TIMEOUT) {
            Ok(true) => {}
            Ok(false) => {
                return refused(
                    app,
                    tab_id,
                    EvalOutcome::failure(
                        "browser_eval_declined",
                        "用户拒绝了本次脚本执行。",
                        None,
                    ),
                )
            }
            Err(RecvTimeoutError::Timeout) => {
                gate.abandon(&request_id);
                return refused(
                    app,
                    tab_id,
                    EvalOutcome::failure(
                        "browser_eval_declined",
                        "用户在 2 分钟内没有确认，本次执行视为拒绝。",
                        None,
                    ),
                );
            }
            Err(RecvTimeoutError::Disconnected) => {
                return refused(
                    app,
                    tab_id,
                    EvalOutcome::failure(
                        "browser_eval_declined",
                        "确认请求已失效，本次执行视为拒绝。",
                        None,
                    ),
                )
            }
        }

        // 对话框可能站立了人读一页代码的时间：执行前重新读取地址并复核授权。
        let after_dialog = match super::snapshot::read_page_address(&target.handle) {
            Ok(address) => address,
            Err(error) => return failed(app, tab_id, EvalOutcome::from_error(error)),
        };
        if origin_of_url(&after_dialog.url).as_deref() != Some(target.expected_origin.as_str()) {
            return refused(
                app,
                tab_id,
                EvalOutcome::failure(
                    "browser_grant_required",
                    "页面在确认期间离开了授权范围；代码未执行。",
                    None,
                ),
            );
        }
        after_dialog
    } else {
        before
    };

    // 10. 页面主世界执行。
    let script = build_page_eval_script(code);
    let raw = match eval_in_page_wait(&target.handle, &script, EVAL_EXEC_TIMEOUT) {
        Ok(raw) => raw,
        Err(error) => return failed(app, tab_id, EvalOutcome::from_error(error)),
    };
    let answer = match parse_eval_answer(&raw) {
        Ok(answer) => answer,
        Err(error) => return failed(app, tab_id, EvalOutcome::from_error(error)),
    };

    // 11. 执行后地址独立读取；失败两次则扣留结果。
    if app.state::<BrowserRegistry>().get(tab_id).is_none() {
        return failed(
            app,
            tab_id,
            EvalOutcome::failure(
                "browser_no_such_tab",
                "代码已执行，但标签在执行期间被关闭，结果被扣留。",
                None,
            ),
        );
    }
    let after = match read_address_after(&target.handle) {
        Ok(address) => address,
        Err(error) => {
            return failed(
                app,
                tab_id,
                EvalOutcome::failure(
                    "browser_read_failed",
                    "代码已执行，但执行后无法读取页面地址，结果被扣留；请让用户刷新页面。",
                    None,
                )
                .with_original(error),
            )
        }
    };

    // 12. 执行后 origin 仍须被 grant 覆盖；否则丢弃 value。
    let after_origin = origin_of_url(&after.url);
    if !grant_covers_read(app, tab_id, after_origin.as_deref()) {
        return failed(
            app,
            tab_id,
            EvalOutcome::failure(
                "browser_grant_required",
                "代码已执行，但页面已离开授权范围，结果被扣留；请让用户重新共享。",
                None,
            ),
        );
    }

    let note = if after.url != before_exec.url {
        Some("脚本执行期间页面发生了导航。".to_string())
    } else {
        None
    };
    activity::emit(app, tab_id, ACTION_EVAL, "done");
    EvalOutcome::success(answer, after.url, note)
}

impl EvalOutcome {
    /// 在保持主线 slug 的同时把底层读取错误写进 detail 末尾，便于诊断。
    fn with_original(mut self, error: BrowserReadError) -> Self {
        let extra = match (error.detail, error.note) {
            (Some(detail), Some(note)) => format!("（{detail}；{note}）"),
            (Some(detail), None) => format!("（{detail}）"),
            (None, Some(note)) => format!("（{note}）"),
            (None, None) => String::new(),
        };
        if let Some(detail) = self.detail.as_mut() {
            detail.push_str(&extra);
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_or_long_code_is_refused_before_anyone_is_asked() {
        assert_eq!(validate_code("  "), Err(BadCode::Empty));
        assert_eq!(validate_code(""), Err(BadCode::Empty));
        assert!(validate_code("return 1 + 1").is_ok());

        let long = "a".repeat(MAX_EVAL_CODE_CHARS);
        assert!(validate_code(&long).is_ok());
        assert_eq!(validate_code(&format!("{long}a")), Err(BadCode::TooLong));

        let wide = "字".repeat(MAX_EVAL_CODE_CHARS);
        assert!(wide.len() > MAX_EVAL_CODE_CHARS);
        assert!(validate_code(&wide).is_ok());
    }

    #[test]
    fn a_trailing_line_comment_cannot_eat_the_wrapper() {
        let js = build_page_eval_script("return 1 // done");
        assert!(js.contains("return 1 // done\n"));
        let after = js.split("return 1 // done").nth(1).unwrap();
        assert!(after.starts_with('\n'));
        assert!(after.contains("__lightrEvalRender"));
    }

    #[test]
    fn wrapper_embeds_hostile_code_verbatim() {
        let code = "return `a${1}` + '</script>' + '\\n中'";
        let js = build_page_eval_script(code);
        assert!(js.contains(code));
        // wrapper 自身仍是成对的括号：代码里的引号/反引号不改变结构。
        assert!(js.starts_with("(function(){\n"));
        assert!(js.ends_with("})()"));
    }

    #[test]
    fn origin_of_url_is_the_same_as_the_grant_key() {
        assert_eq!(
            origin_of_url("https://example.com/a/b?c=d#e").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of_url("http://localhost:1420/browser-agent/e2e.html").as_deref(),
            Some("http://localhost:1420")
        );
        // 不透明来源（about:blank / data:）没有可比较的 origin：扣留结果。
        assert_eq!(origin_of_url("about:blank"), None);
        assert_eq!(origin_of_url("data:text/html,hi"), None);
        assert_eq!(origin_of_url("not a url"), None);
    }

    #[test]
    fn plain_text_answer_is_a_string() {
        let answer = parse_eval_answer("hello\nworld").unwrap();
        assert_eq!(answer.kind, "string");
        assert_eq!(answer.value, "hello\nworld");
        assert!(!answer.truncated);
    }

    #[test]
    fn json_answer_fields_are_read_and_normalized() {
        let answer =
            parse_eval_answer(r#"{"ok":true,"kind":"json","value":"{\"a\":1}","truncated":false}"#)
                .unwrap();
        assert_eq!(answer.kind, "json");
        assert_eq!(answer.value, r#"{"a":1}"#);

        let blank = parse_eval_answer(r#"{"ok":true,"kind":"","value":"x"}"#).unwrap();
        assert_eq!(blank.kind, "unknown");

        let long = parse_eval_answer(&format!(
            r#"{{"ok":true,"kind":"{}","value":"x"}}"#,
            "k".repeat(64)
        ))
        .unwrap();
        assert_eq!(long.kind, "unknown");
    }

    #[test]
    fn oversized_value_is_clipped_by_the_host_too() {
        let value = "v".repeat(MAX_EVAL_VALUE_CHARS + 10);
        let answer = parse_eval_answer(&format!(r#"{{"ok":true,"kind":"string","value":"{value}"}}"#))
            .unwrap();
        assert_eq!(answer.value.chars().count(), MAX_EVAL_VALUE_CHARS);
        assert!(answer.truncated);
    }

    #[test]
    fn empty_or_oversized_raw_answer_is_refused() {
        assert!(parse_eval_answer("   ").unwrap_err().slug == "browser_read_failed");
        assert!(parse_eval_answer("null").unwrap_err().slug == "browser_read_failed");
        let huge = "x".repeat(MAX_EVAL_ANSWER_BYTES + 1);
        assert!(parse_eval_answer(&huge).unwrap_err().slug == "browser_read_failed");
    }

    #[test]
    fn outcome_serializes_camel_case_without_empty_optionals() {
        let value = serde_json::to_value(EvalOutcome::success(
            Answer {
                kind: "string".into(),
                value: "hi".into(),
                truncated: false,
            },
            "http://localhost:1420/".into(),
            None,
        ))
        .unwrap();
        assert_eq!(value["ok"], true);
        assert_eq!(value["kind"], "string");
        assert_eq!(value["value"], "hi");
        assert_eq!(value["truncated"], false);
        assert_eq!(value["url"], "http://localhost:1420/");
        assert!(value.get("error").is_none());
        assert!(value.get("detail").is_none());
        assert!(value.get("note").is_none());
    }
}
