//! Image MCP operations. Admission happens at the last possible moment, after the
//! channel resolves the model. All modes (including auto) pass through the owning
//! chat window so missing UI state never defaults to a paid request.
use super::{companion_bridge, require_conn, ConnOwner};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{mpsc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub(super) fn server(app: &AppHandle, conn_id: &str) -> Option<Value> {
    let name = format!("lightr-image-mcp{}", std::env::consts::EXE_SUFFIX);
    let bin = std::env::current_exe()
        .ok()
        .and_then(|exe| Some(exe.parent()?.join(&name)))
        .filter(|path| path.is_file())
        .or_else(|| {
            app.path()
                .resource_dir()
                .ok()
                .map(|dir| dir.join(&name))
                .filter(|path| path.is_file())
        })?;
    let addr = companion_bridge::ensure_listener(app).ok()?;
    revoke(conn_id);
    let token = companion_bridge::register_image(conn_id);
    Some(json!({
        "type":"stdio","name":"lightr-image","command":bin.to_string_lossy(),
        "args":["--socket",addr.to_string(),"--token",token,"--conn-id",conn_id],"env":[]
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    prompt: String,
    size: Option<String>,
    n: Option<u32>,
}

fn validate(args: Value) -> Result<Input, String> {
    let input: Input =
        serde_json::from_value(args).map_err(|_| "请仅传入 prompt 和可选的 size、n。")?;
    if input.prompt.trim().is_empty() || input.prompt.chars().count() > 32000 {
        return Err("提示词应为 1–32000 个字符。".into());
    }
    if input
        .size
        .as_deref()
        .is_some_and(|size| !crate::image_studio::image_size_is_valid(size))
        || !(1..=8).contains(&input.n.unwrap_or(1))
    {
        return Err("请检查尺寸和张数，每次最多生成 8 张。".into());
    }
    Ok(input)
}

enum Phase {
    Starting(Value),
    Waiting(mpsc::Sender<bool>),
    Submitted,
    Finished(Value),
}
struct Task {
    app: AppHandle,
    conn_id: String,
    token: String,
    created: Instant,
    phase: Phase,
}
static TASKS: LazyLock<Mutex<HashMap<String, Task>>> = LazyLock::new(Default::default);
const EXPIRED: &str = "生图请求已取消、已过期或不属于当前会话。";

pub(super) fn revoke(conn_id: &str) {
    TASKS
        .lock()
        .unwrap()
        .retain(|_, task| task.conn_id != conn_id);
}

pub(super) fn revoke_all() {
    TASKS.lock().unwrap().clear();
}

pub(super) fn respond(conn_id: &str, id: &str, option: Option<&str>) -> Result<(), String> {
    let mut tasks = TASKS.lock().unwrap();
    let task = tasks
        .get_mut(id)
        .filter(|t| t.conn_id == conn_id)
        .ok_or(EXPIRED)?;
    let Phase::Waiting(tx) = &task.phase else {
        return Err(EXPIRED.into());
    };
    tx.send(option == Some("allow")).map_err(|_| EXPIRED)?;
    task.phase = Phase::Submitted;
    Ok(())
}

fn check_connection(conn_id: &str, token: &str) -> Result<(), String> {
    if require_conn(conn_id)?.owner != ConnOwner::User
        || companion_bridge::token_for(conn_id, companion_bridge::CompanionKind::Image).as_deref()
            != Some(token)
    {
        return Err(EXPIRED.into());
    }
    Ok(())
}

/// Called from spawn_blocking by the common generation service. The opaque id
/// never comes from MCP input. A cancelled connection drops the response sender.
pub(crate) fn check_image_permission(permit: &str, model: &str) -> Result<String, String> {
    let (tx, rx) = mpsc::channel();
    let (conn_id, token, app, args) = {
        let mut tasks = TASKS.lock().unwrap();
        let task = tasks.get_mut(permit).ok_or(EXPIRED)?;
        let Phase::Starting(args) = &task.phase else {
            return Err(EXPIRED.into());
        };
        let args = args.clone();
        task.phase = Phase::Waiting(tx);
        (
            task.conn_id.clone(),
            task.token.clone(),
            task.app.clone(),
            args,
        )
    };
    check_connection(&conn_id, &token)?;
    let prompt = args["prompt"].as_str().unwrap_or_default();
    let n = args["n"].as_u64().unwrap_or(1);
    app.emit_to("main","acp://permission",json!({
        "connId":conn_id,"sessionId":conn_id,"requestId":permit,
        "toolCall":{"toolCallId":permit,"title":format!("{model} · {n} 张"),"rawInput":args},
        "meta":{"permission":{"version":1,"title":"AI 生图（可能计费）","description":prompt,"defaultToNo":true}},
        "options":[{"kind":"allow_once","optionId":"allow","name":"允许一次"},{"kind":"reject_once","optionId":"reject","name":"拒绝"}]
    })).map_err(|_|"无法联系当前会话，请重连后重试。")?;
    if !rx.recv_timeout(Duration::from_secs(120)).unwrap_or(false) {
        return Err("当前会话未授权生图，请检查执行模式或审批结果。".into());
    }
    check_connection(&conn_id, &token)?;
    if !TASKS.lock().unwrap().contains_key(permit) {
        return Err(EXPIRED.into());
    }
    Ok(conn_id)
}

fn failure(text: &str) -> Value {
    json!({"isError":true,"content":[{"type":"text","text":text}]})
}
fn response(data: Value, failed: bool) -> Value {
    json!({"isError":failed,"content":[{"type":"text","text":data.to_string()}],"structuredContent":data})
}
fn receipt(id: &str, result: Result<Value, String>) -> Value {
    match result {
        Err(error) => failure(&error),
        Ok(job) => {
            let images: Vec<_> = job["images"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|img| json!({"id":img["id"],"path":img["path"]}))
                .collect();
            response(
                json!({"taskId":id,"jobId":job["id"],"status":job["status"],"model":job["model"],
                "images":images,"error":job["error"]}),
                images.is_empty(),
            )
        }
    }
}

fn status(conn_id: &str, token: &str, id: &str) -> Value {
    let tasks = TASKS.lock().unwrap();
    let Some(task) = tasks
        .get(id)
        .filter(|t| t.conn_id == conn_id && t.token == token)
    else {
        return failure(EXPIRED);
    };
    match &task.phase {
        Phase::Finished(result) => result.clone(),
        _ => response(
            json!({"taskId":id,"status":"pending","message":"请稍后用 image_status 查询，勿重复提交。"}),
            false,
        ),
    }
}

pub(super) fn call(app: &AppHandle, conn_id: &str, token: &str, name: &str, args: Value) -> Value {
    if !crate::image_studio::agent_tools_enabled() {
        return failure("Agent 生图工具已在设置中关闭。");
    }
    if let Err(error) = check_connection(conn_id, token) {
        return failure(&error);
    }
    TASKS
        .lock()
        .unwrap()
        .retain(|_, t| t.created.elapsed() < Duration::from_secs(1800));
    if name == "image_status" {
        if args.as_object().map(|o| o.len()) != Some(1) {
            return failure("请仅传入 taskId。");
        }
        return status(conn_id, token, args["taskId"].as_str().unwrap_or_default());
    }
    let input = match validate(args.clone()) {
        Ok(input) => input,
        Err(error) => return failure(&error),
    };
    let id = format!("image:{}", uuid::Uuid::new_v4());
    TASKS.lock().unwrap().insert(
        id.clone(),
        Task {
            app: app.clone(),
            conn_id: conn_id.into(),
            token: token.into(),
            created: Instant::now(),
            phase: Phase::Starting(args),
        },
    );
    let app = app.clone();
    let permit = id.clone();
    let (tx, rx) = mpsc::channel();
    tauri::async_runtime::spawn(async move {
        let result = crate::image_studio::generate_for_agent(
            app,
            &permit,
            input.prompt,
            input.size,
            input.n.unwrap_or(1),
        )
        .await;
        if let Some(task) = TASKS.lock().unwrap().get_mut(&permit) {
            task.phase = Phase::Finished(receipt(&permit, result));
        }
        let _ = tx.send(());
    });
    // Release the tool transport before the engine's tool timeout. Polls only
    // observe this task, never resubmit a paid request.
    let _ = rx.recv_timeout(Duration::from_secs(12));
    status(conn_id, token, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn generation_rejects_untrusted_parameters() {
        assert!(validate(json!({"prompt":"海边日出","size":"1536x1024","n":2})).is_ok());
        assert!(validate(json!({"prompt":"海边日出","size":"2K","n":1})).is_ok());
        assert!(validate(json!({"prompt":"海边日出","size":"4K","n":1})).is_ok());
        assert!(validate(json!({"prompt":"海边日出","size":"2400x1600","n":1})).is_ok());
        assert!(validate(json!({"prompt":"海边日出","n":8})).is_ok());
        for args in [
            json!({"prompt":" "}),
            json!({"prompt":"x","n":9}),
            json!({"prompt":"x","size":"123"}),
            json!({"prompt":"x","size":"9000x9000"}),
            json!({"prompt":"x","path":"a"}),
            json!({"prompt":"x","apiKey":"123"}),
            json!({"prompt":"x","url":"https://test"}),
        ] {
            assert!(validate(args).is_err());
        }
    }
    #[test]
    fn receipts_expose_only_image_references() {
        let reply = receipt(
            "task",
            Ok(
                json!({"id":"job","model":"test","images":[{"id":"i","path":"a.png","data":"secret"}],"status":"succeeded","apiKey":"secret"}),
            ),
        );
        assert_eq!(reply["structuredContent"]["images"][0]["path"], "a.png");
        assert!(!reply.to_string().contains("secret"));
        assert!(check_image_permission("unknown", "model").is_err());
    }
}
