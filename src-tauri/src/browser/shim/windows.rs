//! Windows / WebView2 平台 shim。
//!
//! 隔离世界完全走 CDP：
//! `Page.addScriptToEvaluateOnNewDocument { worldName }` 把 helper 注入名为
//! `lightr` 的世界，`Runtime.addBinding { executionContextName }` 在该世界暴露
//! `__lightrSend`。它与页面主世界共享 DOM，但全局对象互相不可见。
//!
//! 所有函数都在主线程对活的 webview 调用。每个 webview 的状态放在以
//! `ICoreWebView2` 指针为键的 thread-local `STATES` 里；事件回调只捕获指针，
//! 不持有 `wry::WebView`，避免把 surface 活过它的标签。

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::OnceLock;

use serde_json::{json, Value};
use tauri::WebviewWindow;
use tauri_runtime_wry::wry::{self, WebViewExtWindows};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Controller, ICoreWebView2DevToolsProtocolEventReceivedEventArgs2,
    ICoreWebView2DevToolsProtocolEventReceiver, COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC,
};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler,
    DevToolsProtocolEventReceivedEventHandler,
};
use windows::core::{w, Interface, BOOL, HSTRING, PCSTR, PWSTR};
use windows::Win32::Foundation::{FARPROC, HMODULE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::Win32::UI::Shell::SUBCLASSPROC;
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, SetWindowPos, SIZE_MINIMIZED, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOZORDER,
    WM_ENTERSIZEMOVE, WM_MOVE, WM_MOVING, WM_NCDESTROY, WM_SETFOCUS, WM_SIZE,
};

use super::{BINDING_NAME, WORLD_NAME};
use crate::browser::console::{ConsoleEvent, ConsoleLevel, ConsoleSource};
use crate::browser::surface::{PointerButton, PointerDelivery, PointerGesture};

/// 一个 webview 的 CDP 状态。只在主线程访问。
#[derive(Default)]
struct SurfaceState {
    /// 顶层 frame 的 CDP id。`Page.frameNavigated` 无 `parentId` 时更新。
    main_frame: RefCell<Option<String>>,
    /// 主 frame 在 `lightr` 世界的执行上下文 id。
    main_world_context: Cell<Option<i64>>,
    /// `lightr` 世界的上下文表：`(session, contextId) -> frameId`。
    contexts: RefCell<HashMap<(String, i64), String>>,
    /// 主 frame 的**所有**执行上下文 id（含页面主世界与 lightr 世界），用于
    /// console 事件的顶层过滤。
    main_contexts: RefCell<HashSet<i64>>,
    /// helper 脚本，供补建世界时执行。
    helper: RefCell<Option<String>>,
    /// 世界已安装。重复调用直接返回。
    installed: Cell<bool>,
    /// console 行 sink；由 `surface_child` 注册，回调里不取 registry 锁。
    console_sink: RefCell<Option<Box<dyn Fn(ConsoleEvent)>>>,
    /// 主框架提交 sink（新文档 URL）。
    commit_sink: RefCell<Option<Box<dyn Fn(String)>>>,
    /// 保持订阅存活；drop 即退订。
    receivers: RefCell<Vec<ICoreWebView2DevToolsProtocolEventReceiver>>,
}

thread_local! {
    static STATES: RefCell<HashMap<usize, Rc<SurfaceState>>> = RefCell::new(HashMap::new());
}

fn state(key: usize) -> Option<Rc<SurfaceState>> {
    STATES.with(|states| states.borrow().get(&key).cloned())
}

fn state_of(key: usize) -> Rc<SurfaceState> {
    STATES.with(|states| states.borrow_mut().entry(key).or_default().clone())
}

fn core(webview: &wry::WebView) -> ICoreWebView2 {
    WebViewExtWindows::webview(webview)
}

/// 供调用方在释放 surface map 借用后使用（`install_world` 会泵消息循环）。
pub fn engine_webview(webview: &wry::WebView) -> ICoreWebView2 {
    core(webview)
}

/// webview 的稳定标识，与 CDP 事件的 key 相同。
pub fn webview_pointer(webview: &wry::WebView) -> usize {
    core(webview).as_raw() as usize
}

/// 丢弃一个 webview 的 CDP 状态。必须在主线程、webview 释放之前调用。
pub fn forget(webview: &wry::WebView) {
    let key = webview_pointer(webview);
    STATES.with(|states| {
        states.borrow_mut().remove(&key);
    });
}

pub fn open_devtools(webview: &wry::WebView) {
    webview.open_devtools();
}

/// 注册 console 行 sink。必须在 `install_world` 之前调用：安装后的首个文档就
/// 能收到 `Runtime.enable` 重放的事件。
pub fn set_console_sink(
    webview: &ICoreWebView2,
    sink: impl Fn(ConsoleEvent) + 'static,
) {
    let state = state_of(webview.as_raw() as usize);
    *state.console_sink.borrow_mut() = Some(Box::new(sink));
}

/// 注册主框架提交 sink（新文档 URL）。
pub fn set_commit_sink(webview: &ICoreWebView2, sink: impl Fn(String) + 'static) {
    let state = state_of(webview.as_raw() as usize);
    *state.commit_sink.borrow_mut() = Some(Box::new(sink));
}

fn pwstr_out(read: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> Option<String> {
    let mut value = PWSTR::null();
    read(&mut value).ok()?;
    Some(take_pwstr(value))
}

// ---------------------------------------------------------------------------
// 历史、停止、加载状态
// ---------------------------------------------------------------------------

pub fn go_back(webview: &wry::WebView) {
    // SAFETY: 主线程，webview 存活。
    let _ = unsafe { core(webview).GoBack() };
}

pub fn go_forward(webview: &wry::WebView) {
    // SAFETY: 同上。
    let _ = unsafe { core(webview).GoForward() };
}

pub fn can_go_back(webview: &wry::WebView) -> bool {
    let mut can = BOOL::from(false);
    // SAFETY: `can` 是有效出参。
    unsafe { core(webview).CanGoBack(&mut can) }.is_ok() && can.as_bool()
}

pub fn can_go_forward(webview: &wry::WebView) -> bool {
    let mut can = BOOL::from(false);
    // SAFETY: 同上。
    unsafe { core(webview).CanGoForward(&mut can) }.is_ok() && can.as_bool()
}

pub fn stop_loading(webview: &wry::WebView) {
    // SAFETY: 主线程，webview 存活。
    let _ = unsafe { core(webview).Stop() };
}

/// 已提交的地址；尚未提交时返回 `None`。
pub fn current_url(webview: &wry::WebView) -> Option<String> {
    // SAFETY: WebView2 返回自有字符串。
    pwstr_out(|out| unsafe { core(webview).Source(out) }).filter(|u| !u.is_empty())
}

// ---------------------------------------------------------------------------
// 隔离世界
// ---------------------------------------------------------------------------

/// 安装 helper 与发送绑定。每一步都等待完成，任一步失败即整体失败——不存在
/// 「退化到页面主世界」的分支。
///
/// 接收 `ICoreWebView2` 而不是 `wry::WebView`：等待完成会泵消息循环，泵期间
/// 可能派发别的命令，调用方必须已经释放 surface map 的借用。
pub fn install_world(webview: &ICoreWebView2, helper: &str) -> Result<(), String> {
    let key = webview.as_raw() as usize;
    let state = state_of(key);
    if state.installed.get() {
        return Ok(());
    }
    *state.helper.borrow_mut() = Some(helper.to_string());
    // 先订阅，`Runtime.enable` 之后才会有事件；Subscribe 本身不依赖 enable。
    for event in [
        "Runtime.executionContextCreated",
        "Runtime.executionContextDestroyed",
        "Runtime.executionContextsCleared",
        "Runtime.bindingCalled",
        "Page.frameNavigated",
        "Runtime.consoleAPICalled",
        "Runtime.exceptionThrown",
        "Log.entryAdded",
    ] {
        subscribe(webview, key, event)?;
    }
    // 主 frame id 必须在 `Runtime.enable` 之前取：enable 会重放已存在文档的
    // 上下文，早于基准的上下文无法归属。
    let tree = call_and_wait(webview, "Page.getFrameTree", "{}")?;
    if let Some(id) = serde_json::from_str::<Value>(&tree)
        .ok()
        .and_then(|v| v["frameTree"]["frame"]["id"].as_str().map(str::to_string))
    {
        *state.main_frame.borrow_mut() = Some(id);
    }
    call_and_wait(webview, "Runtime.enable", "{}")?;
    call_and_wait(webview, "Page.enable", "{}")?;
    // Log 域只影响 `Log.entryAdded`；个别 WebView2 版本可能不支持，退化为仅
    // console/exception 两类来源，不阻断整块表面。
    if let Err(err) = call_and_wait(webview, "Log.enable", "{}") {
        eprintln!("[browser] Log.enable unavailable: {err}");
    }
    // 绑定先于注入：binding 按世界名注册，不需要世界已存在；反过来会让消息
    // 泵期间提交的文档有 helper 却没有发送通道。
    call_and_wait(
        webview,
        "Runtime.addBinding",
        &json!({ "name": BINDING_NAME, "executionContextName": WORLD_NAME }).to_string(),
    )?;
    call_and_wait(
        webview,
        "Page.addScriptToEvaluateOnNewDocument",
        &json!({ "source": helper, "worldName": WORLD_NAME }).to_string(),
    )?;
    state.installed.set(true);
    // 注入只覆盖之后开始导航的文档。当前这份（初始 about:blank）必须补建世界。
    create_main_world(webview, key)?;
    Ok(())
}

fn create_main_world(webview: &ICoreWebView2, key: usize) -> Result<(), String> {
    let state = state(key).ok_or("surface state is gone")?;
    let frame = state
        .main_frame
        .borrow()
        .clone()
        .ok_or("the page has no main frame")?;
    let helper = state.helper.borrow().clone().unwrap_or_default();
    let params = json!({ "frameId": frame, "worldName": WORLD_NAME }).to_string();
    let answer = call_and_wait(webview, "Page.createIsolatedWorld", &params)?;
    let context = serde_json::from_str::<Value>(&answer)
        .ok()
        .and_then(|v| v["executionContextId"].as_i64())
        .ok_or("Page.createIsolatedWorld returned no context")?;
    state
        .contexts
        .borrow_mut()
        .insert((String::new(), context), frame);
    state.main_world_context.set(Some(context));
    let params = json!({ "expression": helper, "contextId": context }).to_string();
    call_and_wait(webview, "Runtime.evaluate", &params)?;
    Ok(())
}

/// 调一个 CDP 方法并泵消息循环到完成。任何错误原样返回，`install_world`
/// 因此不会报告一个没装好的世界。
fn call_and_wait(webview: &ICoreWebView2, method: &str, params: &str) -> Result<String, String> {
    let answer = Rc::new(RefCell::new(String::new()));
    let received = answer.clone();
    let webview = webview.clone();
    let name = HSTRING::from(method);
    let params = HSTRING::from(params);
    CallDevToolsProtocolMethodCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| {
            // SAFETY: 主线程，webview 存活；handler 活过本次调用。
            unsafe { webview.CallDevToolsProtocolMethod(&name, &params, &handler) }
                .map_err(Into::into)
        }),
        Box::new(move |result, json| {
            result?;
            *received.borrow_mut() = json;
            Ok(())
        }),
    )
    .map_err(|err| format!("{method} failed: {err:?}"))?;
    let answer = answer.borrow().clone();
    Ok(answer)
}

/// 发起即返回：结果交给 `done`。
fn call_async(
    webview: &ICoreWebView2,
    method: &str,
    params: &str,
    done: impl FnOnce(Result<String, String>) + 'static,
) -> Result<(), String> {
    let name = HSTRING::from(method);
    let params = HSTRING::from(params);
    let method = method.to_string();
    let handler =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
            match result {
                Ok(()) => done(Ok(json)),
                Err(err) => done(Err(format!("{method} failed: {err}"))),
            }
            Ok(())
        }));
    // SAFETY: 主线程；WebView2 持有 handler 直到回调完成。
    unsafe { webview.CallDevToolsProtocolMethod(&name, &params, &handler) }
        .map_err(|e| e.to_string())
}

fn subscribe(webview: &ICoreWebView2, key: usize, event: &str) -> Result<(), String> {
    let name = HSTRING::from(event);
    // SAFETY: 主线程，webview 存活。
    let receiver = unsafe { webview.GetDevToolsProtocolEventReceiver(&name) }
        .map_err(|e| format!("cannot subscribe to {event}: {e}"))?;
    let received = event.to_string();
    let mut token = 0i64;
    // SAFETY: handler 由 receiver 持有，receiver 由 STATES 保持到 surface 关闭。
    unsafe {
        receiver.add_DevToolsProtocolEventReceived(
            &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    if let (Some(session), Some(json)) = (
                        session_of(&args),
                        pwstr_out(|out| args.ParameterObjectAsJson(out)),
                    ) {
                        on_event(key, &received, &session, &json);
                    }
                }
                Ok(())
            })),
            &mut token,
        )
    }
    .map_err(|e| format!("cannot subscribe to {event}: {e}"))?;
    state_of(key).receivers.borrow_mut().push(receiver);
    Ok(())
}

/// 事件来自哪个 CDP session：页面自身是空字符串，其他 target（独立进程的
/// iframe）是它的 id。读不到时返回 `None`，事件按「不是主 frame」处理。
fn session_of(
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DevToolsProtocolEventReceivedEventArgs,
) -> Option<String> {
    match args.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>() {
        // SAFETY: 主线程；args 存活，出参有效。
        Ok(args) => pwstr_out(|out| unsafe { args.SessionId(out) }),
        Err(_) => Some(String::new()),
    }
}

fn on_event(key: usize, event: &str, session: &str, raw: &str) {
    let Some(state) = state(key) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    match event {
        "Runtime.executionContextCreated" => {
            let context = &value["context"];
            let id = context["id"].as_i64();
            let frame = context["auxData"]["frameId"].as_str();
            // 顶层过滤表：主 frame 的任何执行上下文（页面主世界 + lightr 世界）。
            if let (Some(id), Some(frame)) = (id, frame) {
                if state.main_frame.borrow().as_deref() == Some(frame) {
                    state.main_contexts.borrow_mut().insert(id);
                }
            }

            if context["name"].as_str() != Some(WORLD_NAME) {
                return;
            }
            let (Some(id), Some(frame)) = (id, frame) else {
                return;
            };
            let is_main = state.main_frame.borrow().as_deref() == Some(frame);
            let mut contexts = state.contexts.borrow_mut();
            // 一个 frame 同时只有一个 lightr 世界：旧条目属于被替换的文档。
            contexts.retain(|_, held| held.as_str() != frame);
            contexts.insert((session.to_string(), id), frame.to_string());
            drop(contexts);
            if is_main {
                state.main_world_context.set(Some(id));
            }
        }
        "Runtime.executionContextDestroyed" => {
            if let Some(id) = value["executionContextId"].as_i64() {
                state
                    .contexts
                    .borrow_mut()
                    .remove(&(session.to_string(), id));
                state.main_contexts.borrow_mut().remove(&id);
                if state.main_world_context.get() == Some(id) {
                    state.main_world_context.set(None);
                }
            }
        }
        "Runtime.executionContextsCleared" => {
            state
                .contexts
                .borrow_mut()
                .retain(|(held, _), _| held != session);
            if session.is_empty() {
                state.main_contexts.borrow_mut().clear();
                state.main_world_context.set(None);
            }
        }
        "Page.frameNavigated" => {
            let frame = &value["frame"];
            // 无 parentId 即顶层 frame。普通导航 id 不变，进程交换可能换新 id。
            if frame["parentId"].is_null() {
                if let Some(id) = frame["id"].as_str() {
                    let changed = state.main_frame.borrow().as_deref() != Some(id);
                    *state.main_frame.borrow_mut() = Some(id.to_string());
                    if changed {
                        // 新文档的 helper、上下文与 console 归属都还不存在。
                        state.main_world_context.set(None);
                        state.main_contexts.borrow_mut().clear();
                    }
                }
                // 同一 URL 的 reload 也是新文档，因此无条件通知宿主。
                if let Some(url) = frame["url"].as_str() {
                    fire_commit(&state, url.to_string());
                }
            }
        }
        "Runtime.consoleAPICalled" => {
            if !on_main_context(&state, &value) {
                return;
            }
            fire_console(&state, console_api_event(&value));
        }
        "Runtime.exceptionThrown" => {
            // 与 consoleAPICalled 不同，异常的 `executionContextId` 在
            // `exceptionDetails` 里，事件顶层没有该字段。
            if !in_main_context(
                &state,
                value["exceptionDetails"]["executionContextId"].as_i64(),
            ) {
                return;
            }
            if let Some(event) = exception_event(&value) {
                fire_console(&state, event);
            }
        }
        "Log.entryAdded" => {
            // 只接纳页面自身 target；子 frame 独立进程由 session 区分。
            if !session.is_empty() {
                return;
            }
            if let Some(event) = log_event(&value) {
                fire_console(&state, event);
            }
        }
        "Runtime.bindingCalled" => {
            if cfg!(debug_assertions) && value["name"].as_str() == Some(BINDING_NAME) {
                if let Some(payload) = value["payload"].as_str() {
                    let brief: String = payload.chars().take(120).collect();
                    eprintln!("[browser] world message: {brief}");
                }
            }
        }
        _ => {}
    }
}

fn fire_console(state: &SurfaceState, event: ConsoleEvent) {
    // 先取出 sink 再调用：回调会取 registry 锁，不能与 RefCell 借用重叠。
    let sink = state.console_sink.borrow_mut().take();
    if let Some(sink) = &sink {
        sink(event);
    }
    *state.console_sink.borrow_mut() = sink;
}

fn fire_commit(state: &SurfaceState, url: String) {
    let sink = state.commit_sink.borrow_mut().take();
    if let Some(sink) = &sink {
        sink(url);
    }
    *state.commit_sink.borrow_mut() = sink;
}

/// 事件是否来自主 frame 的某个执行上下文。
fn on_main_context(state: &SurfaceState, value: &Value) -> bool {
    in_main_context(state, value["executionContextId"].as_i64())
}

fn in_main_context(state: &SurfaceState, id: Option<i64>) -> bool {
    id.is_some_and(|id| state.main_contexts.borrow().contains(&id))
}

fn console_api_event(value: &Value) -> ConsoleEvent {
    let (url, line, column) = first_frame(value);
    ConsoleEvent {
        level: map_console_level(value["type"].as_str().unwrap_or("log")),
        source: ConsoleSource::Console,
        text: render_console_args(value["args"].as_array().map(Vec::as_slice).unwrap_or(&[])),
        url,
        line,
        column,
        at: Some(timestamp_ms(&value["timestamp"]).unwrap_or_else(now_millis)),
    }
}

fn exception_event(value: &Value) -> Option<ConsoleEvent> {
    let details = &value["exceptionDetails"];
    let text = details["exception"]["description"]
        .as_str()
        .or_else(|| details["text"].as_str())
        .unwrap_or("Uncaught exception");
    let line = details["lineNumber"].as_u64().map(|n| n as u32);
    let column = details["columnNumber"].as_u64().map(|n| n as u32);
    Some(ConsoleEvent {
        level: ConsoleLevel::Error,
        source: ConsoleSource::Exception,
        text: text.to_string(),
        url: details["url"].as_str().map(str::to_string),
        line,
        column,
        at: Some(timestamp_ms(&value["timestamp"]).unwrap_or_else(now_millis)),
    })
}

fn log_event(value: &Value) -> Option<ConsoleEvent> {
    let entry = &value["entry"];
    let text = entry["text"].as_str().unwrap_or_default();
    Some(ConsoleEvent {
        level: map_log_level(entry["level"].as_str().unwrap_or("info")),
        source: ConsoleSource::Log,
        text: text.to_string(),
        url: entry["url"].as_str().map(str::to_string),
        line: entry["lineNumber"].as_u64().map(|n| n as u32),
        column: None,
        // `Log.Entry.timestamp` 是**秒**（TimeSinceEpoch），与 Runtime 域的
        // 毫秒时间戳不同，必须换算。
        at: Some(
            entry["timestamp"]
                .as_f64()
                .map(|seconds| (seconds * 1000.0) as i64)
                .unwrap_or_else(now_millis),
        ),
    })
}

fn first_frame(value: &Value) -> (Option<String>, Option<u32>, Option<u32>) {
    let frame = &value["stackTrace"]["callFrames"][0];
    (
        frame["url"].as_str().map(str::to_string),
        frame["lineNumber"].as_u64().map(|n| n as u32),
        frame["columnNumber"].as_u64().map(|n| n as u32),
    )
}

fn timestamp_ms(value: &Value) -> Option<i64> {
    value
        .as_f64()
        .or_else(|| value.as_i64().map(|n| n as f64))
        .map(|ms| ms as i64)
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn map_console_level(kind: &str) -> ConsoleLevel {
    match kind {
        "debug" => ConsoleLevel::Debug,
        "info" => ConsoleLevel::Info,
        "warning" => ConsoleLevel::Warn,
        "error" | "assert" => ConsoleLevel::Error,
        _ => ConsoleLevel::Log,
    }
}

fn map_log_level(level: &str) -> ConsoleLevel {
    match level {
        "verbose" => ConsoleLevel::Debug,
        "info" => ConsoleLevel::Info,
        "warning" => ConsoleLevel::Warn,
        "error" => ConsoleLevel::Error,
        _ => ConsoleLevel::Log,
    }
}

/// 把 `Runtime.consoleAPICalled.args` 渲染成一行：字符串用原值，
/// `unserializableValue` / `description` 次之，其余序列化为 JSON。
fn render_console_args(args: &[Value]) -> String {
    args.iter()
        .map(|arg| {
            if arg["type"].as_str() == Some("string") {
                if let Some(text) = arg["value"].as_str() {
                    return text.to_string();
                }
            }
            if let Some(text) = arg["unserializableValue"].as_str() {
                return text.to_string();
            }
            if let Some(text) = arg["description"].as_str() {
                return text.to_string();
            }
            match &arg["value"] {
                Value::Null => "null".to_string(),
                value => serde_json::to_string(value).unwrap_or_default(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// 在主 frame 的 `lightr` 世界里求值。结果信封是
/// `{"ok":true,"value":…}` 或 `{"ok":false,"error":…}`。
///
/// 发起后立即返回，结果由回调送达；不在主线程上等待求值。
pub fn eval_in_world(
    webview: &wry::WebView,
    expression: &str,
    callback: impl Fn(Result<String, String>) + Send + 'static,
) -> Result<(), String> {
    let wrapped = format!(
        "(function(){{try{{return JSON.stringify({{ok:true,value:(function(){{return ({expression});}})()}})}}catch(e){{return JSON.stringify({{ok:false,error:String(e&&e.stack||e)}})}}}})()"
    );
    eval_expression(webview, &wrapped, false, callback)
}

/// 同 [`eval_in_world`]，但表达式是 async 且结果等待 Promise 落定。
pub fn eval_in_world_await(
    webview: &wry::WebView,
    expression: &str,
    callback: impl Fn(Result<String, String>) + Send + 'static,
) -> Result<(), String> {
    let wrapped = format!(
        "(async function(){{try{{return JSON.stringify({{ok:true,value:await ({expression})}})}}catch(e){{return JSON.stringify({{ok:false,error:String(e&&e.stack||e)}})}}}})()"
    );
    eval_expression(webview, &wrapped, true, callback)
}

/// 不套 JSON 信封，直接求值（安装 `agent.bundle.js`）。回调拿到结果值的字符串
/// 形式；宿主目前不消费内容。
pub fn eval_raw_in_world(
    webview: &wry::WebView,
    expression: &str,
    callback: impl Fn(Result<String, String>) + Send + 'static,
) -> Result<(), String> {
    let webview2 = core(webview);
    eval_expression_with(&webview2, expression, false, move |answer| {
        callback(answer.and_then(|json| {
            let value: Value =
                serde_json::from_str(&json).map_err(|e| format!("unreadable result: {e}"))?;
            if let Some(details) = value["exceptionDetails"].as_object() {
                return Err(details
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("evaluation failed")
                    .to_string());
            }
            Ok(match &value["result"]["value"] {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            })
        }));
    })
}

/// 在页面**默认主世界**求值：不带 `contextId` / `worldName`，因此页面自己的
/// 变量、框架状态与运行时都可见。只有 `browser_eval` 走这里。
///
/// 表达式必须返回字符串（wrapper 返回 JSON 文本）；页面主世界返回其它类型
/// 视为不可读。
pub fn eval_in_page(
    webview: &wry::WebView,
    expression: &str,
    callback: impl Fn(Result<String, String>) + Send + 'static,
) -> Result<(), String> {
    let webview2 = core(webview);
    let params = json!({
        "expression": expression,
        "returnByValue": true,
    })
    .to_string();
    call_async(&webview2, "Runtime.evaluate", &params, move |answer| {
        callback(answer.and_then(|json| {
            let value: Value =
                serde_json::from_str(&json).map_err(|e| format!("unreadable result: {e}"))?;
            if let Some(details) = value["exceptionDetails"].as_object() {
                return Err(details
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("evaluation failed")
                    .to_string());
            }
            value["result"]["value"]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| "non-string result".to_string())
        }));
    })
}

/// 通过 CDP `Input.dispatchMouseEvent` 投递真实指针事件。
///
/// 坐标是视口 CSS 像素——与隔离世界 `locate` 的返回值、协议本身同一单位，
/// 不做任何缩放。Click 是「移动 → 按下 → 抬起」；每一步等上一步完成后才
/// 发起，否则 press 可能落在指针移动之前。`count=2` 时两轮 clickCount 分别
/// 为 1 与 2。
///
/// 发不出去的步骤不会回调：调用方等超时并按「可能已部分送达」处理，
/// 这比误判成未送达再合成一次安全。
pub fn dispatch_pointer(
    webview: &wry::WebView,
    gesture: PointerGesture,
    done: impl FnOnce(PointerDelivery) + 'static,
) -> Result<(), String> {
    let webview2 = core(webview);
    let steps = match gesture {
        PointerGesture::Move { x, y } => vec![mouse_event("mouseMoved", x, y, "none", 0, 0)],
        PointerGesture::Click {
            x,
            y,
            button,
            count,
        } => {
            let (name, buttons) = match button {
                PointerButton::Left => ("left", 1),
                PointerButton::Right => ("right", 2),
            };
            let mut steps = vec![mouse_event("mouseMoved", x, y, "none", 0, 0)];
            for n in 1..=count.max(1).min(3) {
                steps.push(mouse_event("mousePressed", x, y, name, buttons, n));
                // 抬起时没有按键仍按住：buttons 归零。
                steps.push(mouse_event("mouseReleased", x, y, name, 0, n));
            }
            steps
        }
    };
    run_input_steps(webview2, steps.into_iter().enumerate(), Box::new(done));
    Ok(())
}

fn mouse_event(
    kind: &str,
    x: f64,
    y: f64,
    button: &str,
    buttons: u32,
    click_count: u8,
) -> String {
    json!({
        "type": kind,
        "x": x,
        "y": y,
        "button": button,
        "buttons": buttons,
        "clickCount": click_count,
    })
    .to_string()
}

fn run_input_steps(
    webview: ICoreWebView2,
    mut steps: std::iter::Enumerate<std::vec::IntoIter<String>>,
    done: Box<dyn FnOnce(PointerDelivery)>,
) {
    let Some((index, params)) = steps.next() else {
        done(PointerDelivery::Delivered);
        return;
    };
    let next = webview.clone();
    let issued = call_async(&webview, "Input.dispatchMouseEvent", &params, move |answer| {
        match answer {
            Ok(_) => run_input_steps(next, steps, done),
            Err(_) => done(if index > 0 {
                // 至少一个按键事件可能已经落到页面，不能再合成一次。
                PointerDelivery::Partial
            } else {
                PointerDelivery::NotDelivered
            }),
        }
    });
    if let Err(err) = issued {
        // handler 随失败一起被丢弃，`done` 不会回调；宿主按超时处理。
        eprintln!("[browser] Input.dispatchMouseEvent could not be issued: {err}");
    }
}

fn eval_expression(
    webview: &wry::WebView,
    expression: &str,
    await_promise: bool,
    callback: impl Fn(Result<String, String>) + Send + 'static,
) -> Result<(), String> {
    let webview2 = core(webview);
    eval_expression_with(&webview2, expression, await_promise, move |answer| {
        callback(answer.and_then(|json| {
            let value: Value =
                serde_json::from_str(&json).map_err(|e| format!("unreadable result: {e}"))?;
            if let Some(details) = value["exceptionDetails"].as_object() {
                return Err(details
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("evaluation failed")
                    .to_string());
            }
            value["result"]["value"]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| "non-string result".to_string())
        }));
    })
}

fn eval_expression_with(
    webview: &ICoreWebView2,
    expression: &str,
    await_promise: bool,
    done: impl FnOnce(Result<String, String>) + 'static,
) -> Result<(), String> {
    let key = webview.as_raw() as usize;
    let context = state(key)
        .and_then(|s| s.main_world_context.get())
        .ok_or("the page has no isolated world yet")?;
    let params = json!({
        "expression": expression,
        "contextId": context,
        "returnByValue": true,
        "awaitPromise": await_promise,
    })
    .to_string();
    call_async(webview, "Runtime.evaluate", &params, done)
}

/// 截当前可见视口（`captureBeyondViewport: false`），返回 base64 PNG。
pub fn capture_png(
    webview: &wry::WebView,
    callback: impl Fn(Result<String, String>) + Send + 'static,
) -> Result<(), String> {
    let webview2 = core(webview);
    let params = json!({
        "format": "png",
        "fromSurface": true,
        "captureBeyondViewport": false,
    })
    .to_string();
    call_async(&webview2, "Page.captureScreenshot", &params, move |answer| {
        callback(answer.and_then(|json| {
            let value: Value = serde_json::from_str(&json)
                .map_err(|e| format!("unreadable screenshot: {e}"))?;
            value["data"]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| "screenshot has no data".to_string())
        }));
    })
}

// ---------------------------------------------------------------------------
// 主窗口 resize hook
// ---------------------------------------------------------------------------

/// 子类化 id。子类由 (过程, id) 标识，过程只属于本文件。
const RESIZE_HOOK_ID: usize = 0xB0B0;

/// comctl32 的窗口子类 API。
///
/// 这些符号只在 v6 的 comctl32（side-by-side 激活上下文）里存在。Rust 测试
/// 二进制没有应用 manifest，静态导入会让整个 exe 在加载时报
/// `STATUS_ENTRYPOINT_NOT_FOUND`，所以运行时取地址：拿得到就启用，拿不到就
/// 退化成「不挂 hook」（见 `hold_resize_hook` 的警告）。
struct SubclassApi {
    set: unsafe extern "system" fn(HWND, SUBCLASSPROC, usize, usize) -> BOOL,
    get: unsafe extern "system" fn(HWND, SUBCLASSPROC, usize, *mut usize) -> BOOL,
    remove: unsafe extern "system" fn(HWND, SUBCLASSPROC, usize) -> BOOL,
    def: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
}

fn subclass_api() -> Option<&'static SubclassApi> {
    static API: OnceLock<Option<SubclassApi>> = OnceLock::new();
    API.get_or_init(|| {
        // SAFETY: 系统 DLL；句柄在进程生命周期内保持有效。
        let module = unsafe { LoadLibraryW(w!("comctl32.dll")) }.ok()?;
        Some(SubclassApi {
            // SAFETY: 模块名与函数名来自同一 DLL；签名由 Win32 头文件固定。
            set: unsafe { symbol(module, b"SetWindowSubclass\0") }?,
            get: unsafe { symbol(module, b"GetWindowSubclass\0") }?,
            remove: unsafe { symbol(module, b"RemoveWindowSubclass\0") }?,
            def: unsafe { symbol(module, b"DefSubclassProc\0") }?,
        })
    })
    .as_ref()
}

/// 从模块取一个导出函数的地址并按 `T`（调用方约定的函数指针类型）使用。
unsafe fn symbol<T: Copy>(module: HMODULE, name: &[u8]) -> Option<T> {
    // SAFETY: `name` 以 NUL 结尾；FARPROC 与函数指针同为指针宽度。
    let proc: FARPROC = unsafe { GetProcAddress(module, PCSTR::from_raw(name.as_ptr())) };
    let proc = proc?;
    Some(unsafe { std::mem::transmute_copy(&proc) })
}

/// 给窗口挂一个我们自己持有的 resize hook。
///
/// wry 给「就是窗口内容」的那个 webview 装了窗口子类：`WM_SIZE` 时把
/// controller 设成整个客户区。但任何以该窗口为父的 webview 被 drop 时，wry 都会
/// 把这个子类摘掉——子 webview 也不例外。浏览器标签正是子 webview，关一个标签
/// 就会让主界面停在旧尺寸。所以窗口需要第二个 hook，用 wry 摘不掉的 id 做同样
/// 的事。必须在第一个标签创建前安装。
///
/// 主线程调用，幂等：每个窗口一个。
pub fn hold_resize_hook(window: &WebviewWindow) -> Result<(), String> {
    let Some(api) = subclass_api() else {
        return Err("comctl32 has no SetWindowSubclass (v6 not active)".to_string());
    };
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let label = window.label().to_string();
    window
        .with_webview(move |platform| {
            let hwnd = HWND(hwnd as _);
            // SAFETY: 主线程，hwnd 属于该窗口。
            if unsafe {
                (api.get)(
                    hwnd,
                    Some(resize_hook_proc),
                    RESIZE_HOOK_ID,
                    std::ptr::null_mut(),
                )
            }
            .as_bool()
            {
                return;
            }
            let held = Box::into_raw(Box::new(platform.controller()));
            // SAFETY: `held` 是一个泄漏的 Box，生命周期与子类一致。
            let installed =
                unsafe { (api.set)(hwnd, Some(resize_hook_proc), RESIZE_HOOK_ID, held as usize) };
            if !installed.as_bool() {
                drop(unsafe { Box::from_raw(held) });
                eprintln!(
                    "[browser] window {label}: no resize hook of its own; closing a tab may \
                     leave the app's webview at its old size"
                );
            }
        })
        .map_err(|e| e.to_string())
}

unsafe extern "system" fn resize_hook_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    held: usize,
) -> LRESULT {
    // 安装成功才会走到这里，API 必然可用；万一拿不到就原样放行。
    let Some(api) = subclass_api() else {
        return LRESULT(0);
    };
    if held == 0 {
        return (api.def)(hwnd, msg, wparam, lparam);
    }
    let controller = held as *const ICoreWebView2Controller;
    match msg {
        WM_SIZE if wparam.0 != SIZE_MINIMIZED as usize => {
            let mut client = RECT::default();
            if GetClientRect(hwnd, &mut client).is_ok() {
                let width = client.right - client.left;
                let height = client.bottom - client.top;
                let _ = (*controller).SetBounds(RECT {
                    left: 0,
                    top: 0,
                    right: width,
                    bottom: height,
                });
                // `SetBounds` 决定引擎绘制多大；这里决定它画进哪个窗口。
                let mut host = HWND::default();
                if (*controller).ParentWindow(&mut host).is_ok() {
                    let _ = SetWindowPos(
                        host,
                        None,
                        0,
                        0,
                        width,
                        height,
                        SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOZORDER,
                    );
                }
            }
        }
        // 窗口自己拿到键盘：焦点应回到页面。
        WM_SETFOCUS | WM_ENTERSIZEMOVE => {
            let _ = (*controller).MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        }
        // 引擎按屏幕坐标摆放下拉框、输入法候选框，需要知道窗口动了。
        WM_MOVE | WM_MOVING => {
            let _ = (*controller).NotifyParentWindowPositionChanged();
        }
        WM_NCDESTROY => {
            let _ = (api.remove)(hwnd, Some(resize_hook_proc), RESIZE_HOOK_ID);
            drop(Box::from_raw(held as *mut ICoreWebView2Controller));
        }
        _ => {}
    }
    (api.def)(hwnd, msg, wparam, lparam)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::console::{ConsoleLevel, ConsoleSource};

    #[test]
    fn console_levels_map_from_cdp_types() {
        assert_eq!(map_console_level("debug"), ConsoleLevel::Debug);
        assert_eq!(map_console_level("info"), ConsoleLevel::Info);
        assert_eq!(map_console_level("warning"), ConsoleLevel::Warn);
        assert_eq!(map_console_level("error"), ConsoleLevel::Error);
        assert_eq!(map_console_level("assert"), ConsoleLevel::Error);
        // 未知类型退化为普通日志，不丢行。
        assert_eq!(map_console_level("trace"), ConsoleLevel::Log);
    }

    #[test]
    fn log_levels_map_from_log_domain() {
        assert_eq!(map_log_level("verbose"), ConsoleLevel::Debug);
        assert_eq!(map_log_level("info"), ConsoleLevel::Info);
        assert_eq!(map_log_level("warning"), ConsoleLevel::Warn);
        assert_eq!(map_log_level("error"), ConsoleLevel::Error);
        assert_eq!(map_log_level("other"), ConsoleLevel::Log);
    }

    #[test]
    fn console_args_render_like_devtools() {
        let args: Vec<Value> = serde_json::from_str(
            r#"[
                {"type":"string","value":"hello"},
                {"type":"number","value":42},
                {"type":"number","unserializableValue":"NaN"},
                {"type":"object","description":"Object"},
                {"type":"object","value":{"a":1}},
                {"type":"undefined"},
                {"type":"object","value":null,"subtype":"null"}
            ]"#,
        )
        .unwrap();
        assert_eq!(
            render_console_args(&args),
            r#"hello 42 NaN Object {"a":1} null null"#
        );
    }

    #[test]
    fn console_api_event_keeps_first_stack_frame() {
        let value: Value = serde_json::from_str(
            r#"{
                "type":"warning",
                "args":[{"type":"string","value":"careful"}],
                "timestamp": 1700000000123.5,
                "executionContextId": 7,
                "stackTrace":{"callFrames":[
                    {"url":"https://example.com/app.js","lineNumber":12,"columnNumber":3}
                ]}
            }"#,
        )
        .unwrap();
        let event = console_api_event(&value);
        assert_eq!(event.level, ConsoleLevel::Warn);
        assert_eq!(event.source, ConsoleSource::Console);
        assert_eq!(event.text, "careful");
        assert_eq!(event.url.as_deref(), Some("https://example.com/app.js"));
        assert_eq!(event.line, Some(12));
        assert_eq!(event.column, Some(3));
        assert_eq!(event.at, Some(1_700_000_000_123));
    }

    #[test]
    fn exception_event_prefers_description() {
        let value: Value = serde_json::from_str(
            r#"{
                "timestamp": 1700000000000,
                "exceptionDetails":{
                    "text":"Uncaught",
                    "lineNumber":4,
                    "columnNumber":9,
                    "url":"https://example.com/a.js",
                    "exception":{"description":"TypeError: boom"}
                }
            }"#,
        )
        .unwrap();
        let event = exception_event(&value).unwrap();
        assert_eq!(event.level, ConsoleLevel::Error);
        assert_eq!(event.source, ConsoleSource::Exception);
        assert_eq!(event.text, "TypeError: boom");
        assert_eq!(event.url.as_deref(), Some("https://example.com/a.js"));
        assert_eq!(event.line, Some(4));
        assert_eq!(event.column, Some(9));
    }

    #[test]
    fn exception_event_falls_back_to_details_text() {
        let value: Value = serde_json::from_str(
            r#"{"exceptionDetails":{"text":"Uncaught (in promise)"}}"#,
        )
        .unwrap();
        let event = exception_event(&value).unwrap();
        assert_eq!(event.text, "Uncaught (in promise)");
    }

    #[test]
    fn log_event_maps_entry() {
        let value: Value = serde_json::from_str(
            r#"{
                "entry":{
                    "level":"warning",
                    "text":"Mixed Content",
                    "url":"https://example.com/",
                    "lineNumber":2,
                    "timestamp":1700000000.5
                }
            }"#,
        )
        .unwrap();
        let event = log_event(&value).unwrap();
        assert_eq!(event.level, ConsoleLevel::Warn);
        assert_eq!(event.source, ConsoleSource::Log);
        assert_eq!(event.text, "Mixed Content");
        assert_eq!(event.line, Some(2));
        assert_eq!(event.column, None);
        // Log 域时间戳是秒，宿主统一换算成毫秒。
        assert_eq!(event.at, Some(1_700_000_000_500));
    }

    #[test]
    fn timestamps_accept_seconds_and_millis() {
        assert_eq!(timestamp_ms(&json!(12.9)), Some(12));
        assert_eq!(timestamp_ms(&json!(12)), Some(12));
        assert_eq!(timestamp_ms(&json!("nope")), None);
        assert_eq!(timestamp_ms(&Value::Null), None);
    }
}
