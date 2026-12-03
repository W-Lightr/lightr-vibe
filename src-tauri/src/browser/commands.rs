//! 浏览器表面命令。全部 `async`：Tauri 放到异步运行时执行，内部通过
//! `run_on_main` 与主线程交互，不阻塞 UI 线程。

use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};

use super::act::{self, ActionOutcome, ActionRequest};
use super::agent;
use super::capture::{self, CaptureOptions, CaptureOutcome, CaptureTarget};
use super::confirm::EvalGate;
use super::console::{self, ConsoleOptions, ConsoleReadout};
use super::eval::{self, EvalOutcome};
use super::events;
use super::listener;
use super::policy;
use super::profile::DEFAULT_PROFILE_ID;
use super::registry::{BrowserRegistry, BrowserTab, OpenSource};
use super::settings;
use super::snapshot::{self, PageSnapshot};
use super::surface::BrowserSurface;
use super::surface_child;
use super::tab_label;
use super::types::{
    snap_bounds, Bounds, BrowserCommandError, BrowserSettings, BrowserTabState, GrantLevel, TabKind,
};

fn no_such_tab(tab_id: &str) -> BrowserCommandError {
    BrowserCommandError::new("browser_no_such_tab", format!("标签 {tab_id} 不存在"))
}

fn open_failed(message: impl Into<String>) -> BrowserCommandError {
    BrowserCommandError::new("browser_open_failed", message)
}

fn read_failed(message: impl Into<String>) -> BrowserCommandError {
    BrowserCommandError::new("browser_read_failed", message)
}

/// 打开一个标签。时序见 design §5.3：先注册记录（surface 为 `None`），再在
/// 主线程建表面；建表面失败时移除记录。
#[tauri::command]
pub async fn browser_open_tab(
    app: AppHandle,
    window: WebviewWindow,
    url: Option<String>,
    profile_id: Option<String>,
    kind: Option<TabKind>,
) -> Result<BrowserTabState, BrowserCommandError> {
    // 人类从 UI 打开的标签套用默认授权（design §4.6）。
    open_tab_in_window(&app, &window, url, profile_id, kind, OpenSource::User)
}

/// `browser_open_tab` 的可复用核心：owner 取工作区主窗口。
///
/// 供 MCP 伴生工具直接调用，不经前端 `invoke`。建表面会泵主线程消息循环，本
/// 函数必须在**非主线程**调用——Tauri 命令在异步运行时执行，bridge 在独立线程
/// 处理，两者都满足；内部 `surface_child::create` 通过 `run_on_main` 回到主线程
/// 并等待，绝不阻塞 UI 线程。
pub fn open_tab_core(
    app: &AppHandle,
    url: Option<String>,
    profile_id: Option<String>,
    kind: Option<TabKind>,
    open_source: OpenSource,
) -> Result<BrowserTabState, BrowserCommandError> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| open_failed("找不到工作区主窗口，无法打开浏览器标签"))?;
    open_tab_in_window(app, &window, url, profile_id, kind, open_source)
}

fn open_tab_in_window(
    app: &AppHandle,
    window: &WebviewWindow,
    url: Option<String>,
    profile_id: Option<String>,
    kind: Option<TabKind>,
    open_source: OpenSource,
) -> Result<BrowserTabState, BrowserCommandError> {
    if window.label() != "main" {
        return Err(open_failed(format!(
            "浏览器只能在工作区主窗口打开（当前窗口 {}）",
            window.label()
        )));
    }
    match profile_id.as_deref() {
        None | Some(DEFAULT_PROFILE_ID) => {}
        Some(other) => {
            return Err(open_failed(format!(
                "本版本只有一个浏览器 profile（default），收到 {other:?}"
            )))
        }
    }
    let registry = app.state::<BrowserRegistry>();
    let normalized = url.as_deref().map(policy::normalize_address).transpose()?;
    let kind = match (kind, normalized.is_some()) {
        (Some(TabKind::Blank), _) => TabKind::Blank,
        (_, true) => TabKind::Page,
        _ => TabKind::Blank,
    };
    let (tab_id, ordinal) = registry.allocate();
    let label = tab_label(&tab_id);
    if !registry.set_owner(window.label().to_string()) && registry.owner() != Some(window.label()) {
        return Err(open_failed("浏览器标签属于另一个窗口"));
    }
    let initial_url = normalized
        .as_ref()
        .map(|url| url.as_str().to_string())
        .unwrap_or_else(|| "about:blank".to_string());
    let origin = normalized.as_ref().and_then(policy::origin_of);
    let state = BrowserTabState {
        id: tab_id.clone(),
        kind,
        title: None,
        url: Some(initial_url),
        origin,
        loading: normalized.is_some(),
        can_go_back: false,
        can_go_forward: false,
        agent_grant: None,
    };
    registry.insert(BrowserTab {
        state: state.clone(),
        surface: None,
        last_bounds: Some(Bounds {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        }),
        visible: false,
        ordinal,
        open_source,
        default_grant_applied: false,
        epoch: 0,
        console: super::console::ConsoleRing::new(cfg!(windows)),
    });
    let created = surface_child::create(
        app,
        window,
        &tab_id,
        &label,
        Bounds {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        },
        false,
        DEFAULT_PROFILE_ID,
    );
    match created {
        Ok(handle) => {
            // 建表面会泵消息循环，期间可能收到 `browser_close`（记录已被移除）。
            // 此时不能把无主 surface 留在 `SURFACES` 里到进程退出。
            if registry.get(&tab_id).is_none() {
                let _ = handle.drop_surface();
                return Err(no_such_tab(&tab_id));
            }
            registry.set_surface(&tab_id, BrowserSurface::Child(handle));
        }
        Err(err) => {
            registry.remove(&tab_id);
            return Err(open_failed(format!("创建浏览器表面失败：{err}")));
        }
    }
    // Agent 打开立即共享：默认授权为 read/control 时在导航启动前套用，使返回
    // 响应就是已共享投影，也避免主框架提交恰好插在导航与返回之间。用户（UI）
    // 打开仍等首次主框架提交再套用。只取最终 state、只 emit 一次。
    if open_source == OpenSource::Agent {
        let _ = super::hooks::apply_default_grant_now(app, &tab_id);
    }
    if let (Some(url), Some(surface)) = (normalized, registry.surface(&tab_id)) {
        if let Err(err) = surface.navigate(url.as_str()) {
            registry.remove(&tab_id);
            let _ = surface.close();
            return Err(open_failed(format!("导航失败：{err}")));
        }
    }
    let state = registry.state(&tab_id).unwrap_or(state);
    events::emit_state(app, state.clone());
    Ok(state)
}

/// 关闭标签。对不存在的标签幂等成功，避免关闭竞态刷错误。
#[tauri::command]
pub async fn browser_close(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    close_core(&app, &tab_id)
}

/// `browser_close` 的可复用核心。幂等：标签不存在也返回成功。
pub fn close_core(app: &AppHandle, tab_id: &str) -> Result<(), BrowserCommandError> {
    // 关闭标签时让挂在它上面的 eval 确认立刻按拒绝收尾（design §12）：
    // 否则等待线程要站满 120 秒，期间还占着全局单槽。
    if let Some(gate) = app.try_state::<EvalGate>() {
        gate.abandon_tab(tab_id);
    }
    let registry = app.state::<BrowserRegistry>();
    if let Some(tab) = registry.take(tab_id) {
        if let Some(surface) = tab.surface {
            let _ = surface.close();
        }
    }
    Ok(())
}

/// 逻辑像素边界，按窗口 DPI 取整到设备像素后应用。标签或表面尚不存在时只记
/// 录，幂等成功。
#[tauri::command]
pub async fn browser_set_bounds(
    app: AppHandle,
    window: WebviewWindow,
    tab_id: String,
    bounds: Bounds,
    zoom: Option<f64>,
) -> Result<(), BrowserCommandError> {
    // 页面缩放不属于本批次；参数保留给前端后续扩展。
    let _ = zoom;
    let scale = window.scale_factor().unwrap_or(1.0);
    let snapped = snap_bounds(bounds, scale);
    let registry = app.state::<BrowserRegistry>();
    if registry.get(&tab_id).is_none() {
        return Ok(());
    }
    registry.set_last_bounds(&tab_id, snapped);
    if registry.visible(&tab_id) == Some(true) {
        if let Some(surface) = registry.surface(&tab_id) {
            let _ = surface.set_bounds(snapped);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_set_visible(
    app: AppHandle,
    tab_id: String,
    visible: bool,
) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    if registry.get(&tab_id).is_none() {
        return Ok(());
    }
    registry.set_visible(&tab_id, visible);
    if let Some(surface) = registry.surface(&tab_id) {
        if let Err(err) = surface.set_visible(visible) {
            eprintln!("[browser] tab {tab_id}: set_visible({visible}) failed: {err}");
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_navigate(
    app: AppHandle,
    tab_id: String,
    url: String,
) -> Result<BrowserTabState, BrowserCommandError> {
    navigate_core(&app, &tab_id, &url)
}

/// `browser_navigate` 的可复用核心：地址白名单只经 `policy::normalize_address`。
///
/// 锁纪律：`registry.surface` / `update_state` 各自取放锁，返回后不再持锁；
/// 真正导航在主线程之外发生。导航到不同 origin 后的授权撤销由
/// `hooks::main_frame_commit` 在主框架提交时完成。
pub fn navigate_core(
    app: &AppHandle,
    tab_id: &str,
    url: &str,
) -> Result<BrowserTabState, BrowserCommandError> {
    let normalized = policy::normalize_address(url)?;
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(tab_id)
        .ok_or_else(|| no_such_tab(tab_id))?;
    let state = registry.update_state(tab_id, |state| {
        state.url = Some(normalized.as_str().to_string());
        state.origin = policy::origin_of(&normalized);
        state.loading = true;
    });
    let Some(state) = state else {
        return Err(no_such_tab(tab_id));
    };
    events::emit_state(app, state.clone());
    surface
        .navigate(normalized.as_str())
        .map_err(|err| open_failed(format!("导航失败：{err}")))?;
    Ok(state)
}

#[tauri::command]
pub async fn browser_reload(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface.reload().map_err(|e| open_failed(e.to_string()))?;
    refresh_loading(&app, &registry, &tab_id, true);
    Ok(())
}

#[tauri::command]
pub async fn browser_stop(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface.stop().map_err(|e| open_failed(e.to_string()))?;
    refresh_loading(&app, &registry, &tab_id, false);
    Ok(())
}

#[tauri::command]
pub async fn browser_go_back(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface.go_back().map_err(|e| open_failed(e.to_string()))?;
    refresh_loading(&app, &registry, &tab_id, true);
    Ok(())
}

#[tauri::command]
pub async fn browser_go_forward(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface
        .go_forward()
        .map_err(|e| open_failed(e.to_string()))?;
    refresh_loading(&app, &registry, &tab_id, true);
    Ok(())
}

fn refresh_loading(app: &AppHandle, registry: &BrowserRegistry, tab_id: &str, loading: bool) {
    if let Some(state) = registry.update_state(tab_id, |state| state.loading = loading) {
        events::emit_state(app, state);
    }
}

#[tauri::command]
pub async fn browser_list_tabs(
    app: AppHandle,
) -> Result<Vec<BrowserTabState>, BrowserCommandError> {
    Ok(app.state::<BrowserRegistry>().states())
}

/// 读操作：刷新地址与历史标志，但不发 `browser://state`。
#[tauri::command]
pub async fn browser_get_state(
    app: AppHandle,
    tab_id: String,
) -> Result<BrowserTabState, BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    let metrics = surface.metrics().map_err(|e| read_failed(e.to_string()))?;
    registry
        .update_state(&tab_id, |state| {
            if let Some(url) = metrics.url {
                state.url = Some(url);
            }
            state.can_go_back = metrics.can_go_back;
            state.can_go_forward = metrics.can_go_forward;
        })
        .ok_or_else(|| no_such_tab(&tab_id))
}

#[tauri::command]
pub async fn browser_open_devtools(
    app: AppHandle,
    tab_id: String,
) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface
        .open_devtools()
        .map_err(|e| open_failed(e.to_string()))
}

/// 开发构建专用：在主 frame 的隔离世界里求值，用来验证世界安装与 JSON 信封。
/// release 构建直接拒绝，不进入父契约。
#[tauri::command]
pub async fn browser_debug_world_eval(
    app: AppHandle,
    tab_id: String,
    expression: String,
) -> Result<Value, BrowserCommandError> {
    if !cfg!(debug_assertions) {
        return Err(BrowserCommandError::new(
            "browser_blocked",
            "browser_debug_world_eval 只在开发构建可用",
        ));
    }
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    let (tx, rx) = std::sync::mpsc::channel();
    surface
        .eval_in_world(&expression, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|e| read_failed(e.to_string()))?;
    let received =
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(5)))
            .await
            .map_err(|e| read_failed(format!("求值任务失败：{e}")))?;
    let envelope = match received {
        Ok(Ok(json)) => json,
        Ok(Err(err)) => return Err(read_failed(err)),
        Err(_) => return Err(read_failed("隔离世界求值超时（5s）")),
    };
    let value: Value =
        serde_json::from_str(&envelope).map_err(|e| read_failed(format!("结果不可解析：{e}")))?;
    if value["ok"].as_bool() == Some(true) {
        Ok(json!({ "ok": true, "value": value["value"].clone() }))
    } else {
        Ok(json!({
            "ok": false,
            "error": value["error"].as_str().unwrap_or("evaluation failed"),
        }))
    }
}

// ---------------------------------------------------------------------------
// Agent 授权与读取命令
// ---------------------------------------------------------------------------

/// 授权/撤销共享级别。只能由前端 UI 调用；MCP 拌生进程没有该工具。
///
/// 流程（design §4.2）：锁内取 origin/loading；`None` 幂等清空；可授权 origin；
/// 锁外探测 loopback 监听；锁内复核 origin 后写入。
#[tauri::command]
pub async fn browser_agent_grant(
    app: AppHandle,
    tab_id: String,
    level: GrantLevel,
) -> Result<BrowserTabState, String> {
    tauri::async_runtime::spawn_blocking(move || grant_sync(&app, &tab_id, level))
        .await
        .map_err(|e| format!("browser_read_failed: 授权任务失败：{e}"))?
        .map_err(|e| e.to_string())
}

fn grant_sync(
    app: &AppHandle,
    tab_id: &str,
    level: GrantLevel,
) -> Result<BrowserTabState, BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let (origin, loading) = {
        let tabs = registry.lock();
        let tab = tabs.get(tab_id).ok_or_else(|| no_such_tab(tab_id))?;
        (tab.state.origin.clone(), tab.state.loading)
    };

    if level == GrantLevel::None {
        let state = registry
            .update_state(tab_id, |state| state.agent_grant = None)
            .ok_or_else(|| no_such_tab(tab_id))?;
        events::emit_state(app, state.clone());
        // 撤销后清掉隔离世界里的脚本包，满足「未共享标签不存在 __lightrAgent」。
        // 锁外、best-effort：世界可能尚未安装或页面正在销毁，失败不改变结果。
        if let Some(handle) = registry.surface(tab_id) {
            let _ = super::read::eval_raw(&handle, "delete globalThis.__lightrAgent");
        }
        return Ok(state);
    }

    if loading {
        return Err(BrowserCommandError::new(
            "browser_grant_required",
            "页面仍在加载",
        ));
    }
    let Some(origin) = agent::grantable_origin(origin.as_deref()) else {
        return Err(BrowserCommandError::new(
            "browser_grant_required",
            "当前页面不可授权",
        ));
    };

    // 探测在锁外；loopback 端口才可能有监听 pin。
    let probed = listener::loopback_port(&origin).and_then(listener::probe);

    let state = {
        let mut tabs = registry.lock();
        let tab = tabs.get_mut(tab_id).ok_or_else(|| no_such_tab(tab_id))?;
        // 探测期间用户可能导航；origin 变了必须拒绝，避免把旧授权贴到新页面。
        if tab.state.origin.as_deref() != Some(origin.as_str()) {
            return Err(BrowserCommandError::new(
                "browser_grant_required",
                "页面已变化，请重试",
            ));
        }
        agent::apply_grant(&mut tab.state, level, probed.as_ref())?;
        tab.state.clone()
    };
    events::emit_state(app, state.clone());
    Ok(state)
}

/// 对当前页面的一个 ref 执行动作（click / hover / type / press / select）。
///
/// 返回 `ActionOutcome` 而不是 `Result`：授权、stale、引擎失败都是业务结果，
/// 由 MCP 层放进 `result` 内，前端可直接读字段。
#[tauri::command]
pub async fn browser_agent_act(
    app: AppHandle,
    tab_id: String,
    generation: String,
    r#ref: Option<String>,
    action: ActionRequest,
) -> ActionOutcome {
    tauri::async_runtime::spawn_blocking(move || {
        act::agent_act_core(&app, &tab_id, &generation, r#ref.as_deref(), action)
    })
    .await
    .unwrap_or_else(|e| {
        ActionOutcome::failure(
            "browser_action_failed",
            format!("动作任务失败：{e}"),
            act::Fidelity::Synthetic,
        )
    })
}

/// 在页面主世界执行一段函数体代码。
///
/// 返回 `EvalOutcome` 而不是 `Result`：门禁、超时、确认、地址扣留都是业务
/// 结果，由前端/MCP 直接读字段。
#[tauri::command]
pub async fn browser_agent_eval(app: AppHandle, tab_id: String, code: String) -> EvalOutcome {
    tauri::async_runtime::spawn_blocking(move || eval::agent_eval_core(&app, &tab_id, &code))
        .await
        .unwrap_or_else(|e| {
            EvalOutcome::failure("browser_action_failed", format!("脚本任务失败：{e}"), None)
        })
}

/// 前端回答一次 eval 确认。未知/已超时的 requestId 静默成功。
#[tauri::command]
pub fn browser_eval_decide(app: AppHandle, request_id: String, accept: bool) {
    let gate = app.state::<EvalGate>();
    gate.decide(&request_id, accept);
}

/// 读取当前页面 aria 快照（YAML）。
#[tauri::command]
pub async fn browser_agent_snapshot(
    app: AppHandle,
    tab_id: String,
    max_chars: Option<usize>,
) -> Result<PageSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        snapshot::agent_snapshot_core(&app, &tab_id, max_chars)
    })
    .await
    .map_err(|e| format!("browser_read_failed: 读取任务失败：{e}"))?
    .map_err(|e| e.to_string())
}

/// 读取当前文档的 console 缓冲。
#[tauri::command]
pub async fn browser_agent_console(
    app: AppHandle,
    tab_id: String,
    since: Option<u64>,
) -> Result<ConsoleReadout, String> {
    tauri::async_runtime::spawn_blocking(move || {
        console::agent_console_core(&app, &tab_id, since, ConsoleOptions::default())
    })
    .await
    .map_err(|e| format!("browser_read_failed: 读取任务失败：{e}"))?
    .map_err(|e| e.to_string())
}

/// 截图：不带 ref 截当前视口；带 `generation` + `ref` 截元素。
#[tauri::command]
pub async fn browser_agent_capture(
    app: AppHandle,
    tab_id: String,
    r#ref: Option<String>,
    generation: Option<String>,
) -> Result<CaptureOutcome, String> {
    let target = match (r#ref, generation) {
        (Some(reference), Some(generation)) => CaptureTarget::Element {
            generation,
            ref_: reference,
        },
        (None, None) => CaptureTarget::Viewport,
        _ => {
            return Err(
                super::read::stale_ref("ref 与 generation 必须同时出现或同时缺省").to_string(),
            )
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        capture::agent_capture_core(&app, &tab_id, target, CaptureOptions::default())
    })
    .await
    .map_err(|e| format!("browser_read_failed: 截图任务失败：{e}"))?
    .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// 设置（`browser.json`）
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn browser_settings_get() -> Result<BrowserSettings, BrowserCommandError> {
    Ok(settings::load())
}

#[tauri::command]
pub async fn browser_settings_set(
    app: AppHandle,
    settings: BrowserSettings,
) -> Result<(), BrowserCommandError> {
    super::settings::save(&settings).map_err(open_failed)?;
    // 设置窗口与工作区各自持有 store 实例，靠事件同步开关。
    events::emit_settings(&app, settings);
    Ok(())
}
