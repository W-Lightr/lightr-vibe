//! 伴生 MCP 回环桥（design §9.1 / §9.6 / §9.7）。
//!
//! 主进程侧唯一监听 `127.0.0.1:0`，accept 伴生进程（lightr-ask-mcp /
//! lightr-browser-mcp）的回连；每条连接读一行
//! `{kind, token, connId, arguments}`，做 **token / connId / kind** 鉴权后按工具名路由。
//!
//! 边界：本模块只做协议、鉴权与路由。**不做任何 grant / 授权判断**——浏览器授权
//! 只在 `browser::agent_*_core` 内检查；ask 的业务语义仍留在 `acp.rs`。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::{Mutex, OnceLock};
use tauri::AppHandle;

/// 伴生进程类型：token 按 `(connId, kind)` 隔离，Ask 与 Browser 互不通用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CompanionKind {
    Ask,
    Browser,
    /// 知识库加工/检索会话：`kb_write_page` / `kb_read_source` / `kb_read_page` /
    /// `kb_search` / `kb_filter_by_tags` / `kb_list_available_tags`。
    Knowledge,
    /// Office 文档：`office_get_document` / `office_apply_ops`。
    Office,
    Image,
}

impl CompanionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Browser => "browser",
            Self::Knowledge => "knowledge",
            Self::Office => "office",
            Self::Image => "image",
        }
    }
}

/// connId → 连接维度的一次性 token 表（会话结束/断连时清理）。
type TokenMap = HashMap<(String, CompanionKind), String>;

/// 每个请求行最多 16 MiB（与伴生进程侧一致）。
const MAX_REQUEST_BYTES: u64 = 16 * 1024 * 1024;

/// 全局监听地址（首次 `ensure_listener` 时绑定）。
static LISTENER: OnceLock<SocketAddr> = OnceLock::new();
/// 防止并发 `ensure_listener` 各绑一个端口（后者泄漏且地址不可达）。
static INIT_LOCK: Mutex<()> = Mutex::new(());
/// 全局 token 表；与监听地址解耦，登记不依赖 bind 是否成功。
static TOKENS: OnceLock<Mutex<TokenMap>> = OnceLock::new();

fn tokens() -> &'static Mutex<TokenMap> {
    TOKENS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 确保回环监听已启动，返回注入伴生进程的地址。
///
/// bind 失败**不 panic**：返回 `Err`，由调用方记录 stderr 并跳过注入。
pub fn ensure_listener(app: &AppHandle) -> Result<SocketAddr, String> {
    if let Some(addr) = LISTENER.get() {
        return Ok(*addr);
    }
    let _guard = INIT_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(addr) = LISTENER.get() {
        return Ok(*addr);
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("bind companion bridge 127.0.0.1:0: {error}"))?;
    let addr = listener
        .local_addr()
        .map_err(|error| format!("companion bridge local_addr: {error}"))?;

    let accept_app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            match stream {
                Ok(stream) => {
                    let app = accept_app.clone();
                    std::thread::spawn(move || handle_connection(stream, &app));
                }
                Err(_) => continue,
            }
        }
    });

    // INIT_LOCK 保证只有一个线程走到这里，set 失败仅意味着已被设置（保留先到者）。
    let _ = LISTENER.set(addr);
    Ok(LISTENER.get().copied().unwrap_or(addr))
}

/// 进程级随机盐（一次性）：token = 盐 + kind 前缀 + connId。
/// 仅本机可见，用于防串会话；不是强加密。
fn token_salt() -> &'static str {
    static SALT: OnceLock<String> = OnceLock::new();
    SALT.get_or_init(|| {
        // 用系统时间 + 静态地址熵做种子（stdlib 无 OS 随机源依赖）。
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let addr = &LISTENER as *const _ as usize;
        format!("{:x}{:x}", nanos, addr)
    })
}

fn make_token(salt: &str, kind: CompanionKind, conn_id: &str) -> String {
    format!("{}:{}:{}", salt, kind.as_str(), conn_id)
}

fn register_into(map: &mut TokenMap, conn_id: &str, salt: &str) {
    for kind in [
        CompanionKind::Ask,
        CompanionKind::Browser,
        CompanionKind::Knowledge,
        CompanionKind::Office,
    ] {
        // 同一 connId 重复登记覆盖旧值（重连场景）。
        map.insert((conn_id.to_string(), kind), make_token(salt, kind, conn_id));
    }
}

fn token_in(map: &TokenMap, conn_id: &str, kind: CompanionKind) -> Option<String> {
    map.get(&(conn_id.to_string(), kind)).cloned()
}

fn unregister_from(map: &mut TokenMap, conn_id: &str) {
    map.remove(&(conn_id.to_string(), CompanionKind::Image));
    map.remove(&(conn_id.to_string(), CompanionKind::Ask));
    map.remove(&(conn_id.to_string(), CompanionKind::Browser));
    map.remove(&(conn_id.to_string(), CompanionKind::Knowledge));
    map.remove(&(conn_id.to_string(), CompanionKind::Office));
}

fn revoke_images_from(map: &mut TokenMap) {
    map.retain(|(_, kind), _| *kind != CompanionKind::Image);
}

/// 只有交互式会话能够申请付费工具。重建会话时旧令牌失效。
pub fn register_image(conn_id: &str) -> String {
    let token = uuid::Uuid::new_v4().to_string();
    let mut map = tokens().lock().unwrap_or_else(|err| err.into_inner());
    map.insert((conn_id.to_string(), CompanionKind::Image), token.clone());
    token
}

/// 为会话登记 Ask 与 Browser 两个 token（spawn 时调用）。
pub fn register_tokens(conn_id: &str) {
    let mut map = tokens()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    register_into(&mut map, conn_id, token_salt());
}

/// 查询某会话某 kind 的 token（注入 args 时使用）。
pub fn token_for(conn_id: &str, kind: CompanionKind) -> Option<String> {
    let map = tokens()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    token_in(&map, conn_id, kind)
}

/// 会话结束/断连时移除两个 token。
pub fn unregister_tokens(conn_id: &str) {
    let mut map = tokens()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    unregister_from(&mut map, conn_id);
    drop(map);
    super::image_tools::revoke(conn_id);
}

pub fn revoke_images() {
    let mut map = tokens()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    revoke_images_from(&mut map);
}

/// 鉴权通过后的路由目标。
#[derive(Debug, PartialEq, Eq)]
enum Dispatch {
    /// ask 业务：传给 `acp::handle_ask_tool` 的规范 kind（ask/delegate/status/cancel）。
    Ask(&'static str),
    /// 浏览器工具：交给 `browser::mcp::call_tool` 分派（读/导航/动作/eval）。
    Browser,
    /// 知识库工具：交给 `knowledge::mcp::call_tool` 分派。
    Knowledge,
    /// Office 工具：交给 `office::call_tool` 分派。
    Office,
    Image,
}

#[derive(Debug, PartialEq, Eq)]
enum Rejection {
    Unauthorized,
    UnknownTool,
}

/// 线上 `kind`（伴生进程传来的工具名）→ (kind 归属, 路由)。
fn classify(wire_kind: &str) -> Option<(CompanionKind, Dispatch)> {
    match wire_kind {
        "image_generate" | "image_status" => Some((CompanionKind::Image, Dispatch::Image)),
        "ask" => Some((CompanionKind::Ask, Dispatch::Ask("ask"))),
        "delegate" | "delegate_to_agent" => Some((CompanionKind::Ask, Dispatch::Ask("delegate"))),
        "status" | "get_delegation_status" => Some((CompanionKind::Ask, Dispatch::Ask("status"))),
        "cancel" | "cancel_delegation" => Some((CompanionKind::Ask, Dispatch::Ask("cancel"))),
        "browser_list_tabs"
        | "browser_snapshot"
        | "browser_console_messages"
        | "browser_screenshot"
        | "browser_open_tab"
        | "browser_navigate"
        | "browser_close_tab"
        | "browser_click"
        | "browser_hover"
        | "browser_type"
        | "browser_press_key"
        | "browser_select_option"
        | "browser_eval" => Some((CompanionKind::Browser, Dispatch::Browser)),
        "kb_write_page"
        | "kb_read_source"
        | "kb_read_page"
        | "kb_search"
        | "kb_filter_by_tags"
        | "kb_list_available_tags" => Some((CompanionKind::Knowledge, Dispatch::Knowledge)),
        "office_get_document"
        | "office_apply_ops"
        | "slide_get"
        | "slide_apply_ops"
        | "slide_apply_pages"
        | "sheet_get_values"
        | "sheet_apply_cells" => Some((CompanionKind::Office, Dispatch::Office)),
        _ => None,
    }
}

/// 校验 token / connId / kind：connId 必须已登记，kind 必须与 token 的 kind 一致。
fn authorize(
    map: &TokenMap,
    conn_id: &str,
    wire_kind: &str,
    token: &str,
) -> Result<Dispatch, Rejection> {
    let Some((kind, dispatch)) = classify(wire_kind) else {
        return Err(Rejection::UnknownTool);
    };
    let Some(expected) = map.get(&(conn_id.to_string(), kind)) else {
        return Err(Rejection::Unauthorized);
    };
    if !constant_time_eq(expected.as_bytes(), token.as_bytes()) {
        return Err(Rejection::Unauthorized);
    }
    Ok(dispatch)
}

/// 常量时间字节比较（长度不同立即返回 false）。
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn rejection_payload(rejection: Rejection) -> Value {
    let error = match rejection {
        Rejection::Unauthorized => "unauthorized",
        Rejection::UnknownTool => "unknown_tool",
    };
    json!({ "ok": false, "error": error })
}

/// 浏览器工具路由：Windows 交给 `browser::mcp::call_tool`（参数错误走
/// `protocol`，其余策略性失败已在 result 里）。
///
/// 非 Windows 的 browser 模块不编译；这里仍写回与成功路径一致的 JSON 形状，
/// 让伴生进程把工具组视为不可用而不是传输故障。
#[cfg(target_os = "windows")]
fn browser_call(app: &AppHandle, tool: &str, arguments: &Value) -> Value {
    match crate::browser::mcp::call_tool(app, tool, arguments) {
        Ok(result) => json!({ "ok": true, "result": result }),
        Err(error) => json!({
            "ok": false,
            "protocol": { "code": error.code, "message": error.message }
        }),
    }
}

#[cfg(not(target_os = "windows"))]
fn browser_call(_app: &AppHandle, _tool: &str, _arguments: &Value) -> Value {
    json!({
        "ok": true,
        "result": {
            "content": [{ "type": "text", "text": "browser_unavailable: 浏览器工具组不可用" }],
            "isError": false,
            "structuredContent": { "error": "browser_unavailable" }
        }
    })
}

/// 读一行请求（含换行符），上限 16 MiB。
fn read_request_line(stream: &TcpStream) -> Result<String, String> {
    let mut reader = BufReader::new(stream);
    let mut buf = Vec::new();
    reader
        .by_ref()
        .take(MAX_REQUEST_BYTES + 1)
        .read_until(b'\n', &mut buf)
        .map_err(|error| format!("read companion request: {error}"))?;
    if buf.len() as u64 > MAX_REQUEST_BYTES {
        return Err("companion request too large".to_string());
    }
    if buf.is_empty() {
        return Err("empty companion request".to_string());
    }
    String::from_utf8(buf).map_err(|_| "companion request is not valid UTF-8".to_string())
}

fn write_line(mut stream: &TcpStream, value: &Value) {
    let mut line = value.to_string();
    line.push('\n');
    let _ = stream.write_all(line.as_bytes());
    let _ = stream.flush();
}

/// 处理一条伴生进程回连：读一行 → 鉴权 → 路由 → 写回一行并关闭。
pub fn handle_connection(stream: TcpStream, app: &AppHandle) {
    let request: Value = match read_request_line(&stream) {
        Ok(line) => match serde_json::from_str(line.trim()) {
            Ok(value) => value,
            Err(_) => {
                write_line(&stream, &json!({ "ok": false, "error": "bad_request" }));
                return;
            }
        },
        Err(_) => {
            write_line(&stream, &json!({ "ok": false, "error": "bad_request" }));
            return;
        }
    };

    let conn_id = request.get("connId").and_then(Value::as_str).unwrap_or("");
    let token = request.get("token").and_then(Value::as_str).unwrap_or("");
    let wire_kind = request.get("kind").and_then(Value::as_str).unwrap_or("");
    let arguments = request.get("arguments").cloned().unwrap_or(Value::Null);

    let authorized = {
        let map = tokens()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        authorize(&map, conn_id, wire_kind, token)
    };

    match authorized {
        Ok(Dispatch::Ask(kind)) => {
            // 业务语义（提问卡、阻塞等待、委派控制面）留在 acp.rs。
            let payload = super::handle_ask_tool(app, conn_id, kind, &arguments);
            write_line(&stream, &payload);
        }
        Ok(Dispatch::Browser) => {
            // 只做协议与路由：授权检查在 `browser::mcp::call_tool` → 各 core。
            let payload = browser_call(app, wire_kind, &arguments);
            write_line(&stream, &payload);
        }
        Ok(Dispatch::Knowledge) => {
            let result = crate::knowledge::mcp::call_tool(wire_kind, &arguments);
            write_line(&stream, &json!({ "ok": true, "result": result }));
        }
        Ok(Dispatch::Image) => {
            let result = super::image_tools::call(app, conn_id, token, wire_kind, arguments);
            write_line(&stream, &json!({ "ok": true, "result": result }));
        }
        Ok(Dispatch::Office) => {
            let result = crate::office::call_tool(app, conn_id, wire_kind, &arguments);
            write_line(&stream, &json!({ "ok": true, "result": result }));
        }
        Err(rejection) => write_line(&stream, &rejection_payload(rejection)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SALT: &str = "testsalt";

    fn token_map() -> TokenMap {
        let mut map = TokenMap::new();
        register_into(&mut map, "c1", SALT);
        map
    }

    #[test]
    fn image_requires_explicit_interactive_registration() {
        let mut map = token_map();
        let key = ("c1".to_string(), CompanionKind::Image);
        for tool in ["image_generate", "image_status"] {
            assert_eq!(
                authorize(&map, "c1", tool, "fresh"),
                Err(Rejection::Unauthorized)
            );
            map.insert(key.clone(), "fresh".into());
            assert_eq!(authorize(&map, "c1", tool, "fresh"), Ok(Dispatch::Image));
            assert_eq!(
                authorize(&map, "other", tool, "fresh"),
                Err(Rejection::Unauthorized)
            );
            map.insert(key.clone(), "replacement".into());
            assert_eq!(
                authorize(&map, "c1", tool, "fresh"),
                Err(Rejection::Unauthorized)
            );
            unregister_from(&mut map, "c1");
        }
    }

    #[test]
    fn constant_time_eq_compares_bytes() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
        assert!(!constant_time_eq(b"", b"a"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn register_tokens_creates_distinct_kind_tokens() {
        let map = token_map();
        let ask = token_in(&map, "c1", CompanionKind::Ask).expect("ask token");
        let browser = token_in(&map, "c1", CompanionKind::Browser).expect("browser token");
        let knowledge = token_in(&map, "c1", CompanionKind::Knowledge).expect("knowledge token");
        let office = token_in(&map, "c1", CompanionKind::Office).expect("office token");
        assert_ne!(ask, browser);
        assert_ne!(ask, knowledge);
        assert_ne!(ask, office);
        assert_eq!(ask, make_token(SALT, CompanionKind::Ask, "c1"));
        assert_eq!(browser, make_token(SALT, CompanionKind::Browser, "c1"));
        assert_eq!(knowledge, make_token(SALT, CompanionKind::Knowledge, "c1"));
        assert_eq!(office, make_token(SALT, CompanionKind::Office, "c1"));
        assert!(ask.contains(":ask:"));
        assert!(browser.contains(":browser:"));
        assert!(knowledge.contains(":knowledge:"));
        assert!(office.contains(":office:"));
        // 未登记的 connId 查不到
        assert_eq!(token_in(&map, "c2", CompanionKind::Ask), None);
    }

    #[test]
    fn unregister_tokens_removes_all_kinds() {
        let mut map = token_map();
        unregister_from(&mut map, "c1");
        assert_eq!(token_in(&map, "c1", CompanionKind::Ask), None);
        assert_eq!(token_in(&map, "c1", CompanionKind::Browser), None);
        assert_eq!(token_in(&map, "c1", CompanionKind::Knowledge), None);
        assert_eq!(token_in(&map, "c1", CompanionKind::Office), None);
        assert!(map.is_empty());

        // 重复注销幂等
        unregister_from(&mut map, "c1");
        assert!(map.is_empty());
    }

    #[test]
    fn revoke_images_keeps_non_paid_companions() {
        let mut map = token_map();
        for conn in ["c1", "c2"] {
            map.insert(
                (conn.to_string(), CompanionKind::Image),
                format!("image-{conn}"),
            );
        }
        revoke_images_from(&mut map);
        assert_eq!(token_in(&map, "c1", CompanionKind::Image), None);
        assert_eq!(token_in(&map, "c2", CompanionKind::Image), None);
        assert!(token_in(&map, "c1", CompanionKind::Ask).is_some());
        assert!(token_in(&map, "c1", CompanionKind::Browser).is_some());
    }

    #[test]
    fn register_tokens_overwrites_existing_entry() {
        let mut map = token_map();
        map.insert(
            ("c1".to_string(), CompanionKind::Ask),
            "stale-token".to_string(),
        );
        register_into(&mut map, "c1", SALT);
        assert_eq!(
            token_in(&map, "c1", CompanionKind::Ask).as_deref(),
            Some(make_token(SALT, CompanionKind::Ask, "c1").as_str())
        );
        assert_eq!(map.len(), 4);
    }

    #[test]
    fn authorize_rejects_wrong_token() {
        let map = token_map();
        assert_eq!(
            authorize(&map, "c1", "ask", "wrong"),
            Err(Rejection::Unauthorized)
        );
    }

    #[test]
    fn authorize_rejects_unknown_conn_id() {
        let map = token_map();
        let token = token_in(&map, "c1", CompanionKind::Ask).unwrap();
        assert_eq!(
            authorize(&map, "c2", "ask", &token),
            Err(Rejection::Unauthorized)
        );
    }

    #[test]
    fn authorize_routes_knowledge_tools_by_kind() {
        let map = token_map();
        let knowledge = token_in(&map, "c1", CompanionKind::Knowledge).unwrap();
        assert_eq!(
            authorize(&map, "c1", "kb_read_source", &knowledge),
            Ok(Dispatch::Knowledge)
        );
        assert_eq!(
            authorize(&map, "c1", "kb_write_page", &knowledge),
            Ok(Dispatch::Knowledge)
        );
        let ask = token_in(&map, "c1", CompanionKind::Ask).unwrap();
        assert_eq!(
            authorize(&map, "c1", "kb_read_source", &ask),
            Err(Rejection::Unauthorized)
        );
    }

    #[test]
    fn authorize_routes_office_tools_by_kind() {
        let map = token_map();
        let office = token_in(&map, "c1", CompanionKind::Office).unwrap();
        assert_eq!(
            authorize(&map, "c1", "office_get_document", &office),
            Ok(Dispatch::Office)
        );
        assert_eq!(
            authorize(&map, "c1", "office_apply_ops", &office),
            Ok(Dispatch::Office)
        );
        let knowledge = token_in(&map, "c1", CompanionKind::Knowledge).unwrap();
        assert_eq!(
            authorize(&map, "c1", "slide_apply_pages", &office),
            Ok(Dispatch::Office)
        );
        assert_eq!(
            authorize(&map, "c1", "slide_apply_pages", &knowledge),
            Err(Rejection::Unauthorized)
        );
        assert_eq!(
            authorize(&map, "c1", "office_get_document", &knowledge),
            Err(Rejection::Unauthorized)
        );
    }

    #[test]
    fn authorize_rejects_cross_kind_token_use() {
        let map = token_map();
        let ask = token_in(&map, "c1", CompanionKind::Ask).unwrap();
        let browser = token_in(&map, "c1", CompanionKind::Browser).unwrap();
        // Ask token 调浏览器工具
        assert_eq!(
            authorize(&map, "c1", "browser_snapshot", &ask),
            Err(Rejection::Unauthorized)
        );
        // Browser token 调 ask 工具
        assert_eq!(
            authorize(&map, "c1", "ask", &browser),
            Err(Rejection::Unauthorized)
        );
    }

    #[test]
    fn authorize_accepts_matching_tokens() {
        let map = token_map();
        let ask = token_in(&map, "c1", CompanionKind::Ask).unwrap();
        let browser = token_in(&map, "c1", CompanionKind::Browser).unwrap();
        assert_eq!(authorize(&map, "c1", "ask", &ask), Ok(Dispatch::Ask("ask")));
        assert_eq!(
            authorize(&map, "c1", "delegate_to_agent", &ask),
            Ok(Dispatch::Ask("delegate"))
        );
        assert_eq!(
            authorize(&map, "c1", "get_delegation_status", &ask),
            Ok(Dispatch::Ask("status"))
        );
        assert_eq!(
            authorize(&map, "c1", "cancel_delegation", &ask),
            Ok(Dispatch::Ask("cancel"))
        );
        assert_eq!(
            authorize(&map, "c1", "browser_console_messages", &browser),
            Ok(Dispatch::Browser)
        );
    }

    /// 回归：`classify` 的工具名清单必须与伴生进程暴露的 schema 完全一致。
    /// 曾经漏掉动作工具与 eval，导致 `tools/list` 有 13 个工具，但真正调用时
    /// 在鉴权阶段就被判成 `unknown_tool`。
    #[test]
    fn classify_covers_every_browser_schema_tool() {
        let schema: Value = serde_json::from_str(include_str!("browser_tools_schema.json"))
            .expect("browser_tools_schema.json is valid JSON");
        let tools = schema
            .get("tools")
            .and_then(Value::as_array)
            .expect("schema has tools array");
        assert_eq!(tools.len(), 13, "schema 工具数量与 MCP 约定一致");
        for tool in tools {
            let name = tool.get("name").and_then(Value::as_str).unwrap();
            assert_eq!(
                classify(name),
                Some((CompanionKind::Browser, Dispatch::Browser)),
                "{name} 必须被 companion_bridge 识别为浏览器工具"
            );
        }
    }

    #[test]
    fn authorize_reports_unknown_tool() {
        let map = token_map();
        let ask = token_in(&map, "c1", CompanionKind::Ask).unwrap();
        assert_eq!(
            authorize(&map, "c1", "not_a_tool", &ask),
            Err(Rejection::UnknownTool)
        );
        assert_eq!(
            rejection_payload(Rejection::UnknownTool)
                .get("error")
                .and_then(Value::as_str),
            Some("unknown_tool")
        );
        assert_eq!(
            rejection_payload(Rejection::Unauthorized)
                .get("error")
                .and_then(Value::as_str),
            Some("unauthorized")
        );
    }
}
