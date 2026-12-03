//! 原生子 webview：直接通过 `tauri-runtime-wry` 重导出的 wry 调
//! `build_as_child` 建到工作区窗口上。
//!
//! 不走 Tauri 的 `add_child`：那会让工作区窗口不再是普通 `WebviewWindow`，
//! 本仓库大量接收 `WebviewWindow` 参数的命令会全部失效。
//!
//! `wry::WebView` 不是 `Send`，实例只存在于主线程 thread-local。对外暴露的
//! `ChildHandle` 是 `Send + Clone`：每个操作 `run_on_main`，已在主线程时内联。
//! **永远不要在持有 registry 锁时调用 `ChildHandle`**——主线程可能为了完成这次
//! 调用去拿同一把锁。

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::mpsc;

use tauri::{AppHandle, Url, WebviewWindow};
#[cfg(target_os = "windows")]
use tauri_runtime_wry::wry::WebContext;
use tauri_runtime_wry::wry::{self, dpi, NewWindowResponse, PageLoadEvent, Rect, WebViewBuilder};

use super::shim::windows as shim;
use super::surface::{PointerDelivery, PointerGesture};
use super::{hooks, policy, profile};

thread_local! {
    /// 主线程持有的活 webview：`tabId -> WebView`。
    static SURFACES: RefCell<HashMap<String, wry::WebView>> = RefCell::new(HashMap::new());
    /// 每个 profile 一个 `WebContext`；它不是 `Send`，必须与 builder 同线程。
    static WEB_CONTEXTS: RefCell<HashMap<String, WebContext>> = RefCell::new(HashMap::new());
    /// 已挂过 resize hook 的窗口 label。
    static HOOKED: RefCell<HashSet<String>> = RefCell::new(HashSet::new());
}

/// 主线程 id 由 `browser::init_main_thread()` 统一记录，这里只读。

#[derive(Debug, Clone)]
pub enum ChildError {
    Gone(String),
    Dispatch(String),
    Op(String),
}

impl std::fmt::Display for ChildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ChildError::Gone(id) => write!(f, "browser surface {id} is gone"),
            ChildError::Dispatch(msg) => write!(f, "main-thread dispatch failed: {msg}"),
            ChildError::Op(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for ChildError {}

fn run_on_main<R: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce() -> R + Send + 'static,
) -> Result<R, ChildError> {
    if super::on_main_thread() {
        return Ok(f());
    }
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| ChildError::Dispatch(e.to_string()))?;
    rx.recv().map_err(|e| ChildError::Dispatch(e.to_string()))
}

fn rect(bounds: super::types::Bounds) -> Rect {
    Rect {
        position: dpi::Position::Logical(dpi::LogicalPosition::new(bounds.x, bounds.y)),
        size: dpi::Size::Logical(dpi::LogicalSize::new(bounds.width, bounds.height)),
    }
}

/// 主线程：安装窗口 resize hook（每个窗口一次）。
fn hold_hook(owner: &WebviewWindow) {
    let label = owner.label().to_string();
    let already = HOOKED.with(|hooked| hooked.borrow().contains(&label));
    if already {
        return;
    }
    match shim::hold_resize_hook(owner) {
        Ok(()) => {
            HOOKED.with(|hooked| {
                hooked.borrow_mut().insert(label);
            });
        }
        Err(err) => eprintln!(
            "[browser] window {}: resize hook not held ({err}); the app's webview may keep its \
             old size once a tab closes",
            owner.label()
        ),
    }
}

/// 主线程：构建一个标签的 webview，装好隔离世界后放进 `SURFACES`。
///
/// `install_world` 会泵消息循环，所以此时 webview 只是局部变量，`SURFACES`
/// 没有它的借用；泵期间派发的命令只会看到 registry 里 `surface: None` 的记录。
fn build(
    app: &AppHandle,
    owner: &WebviewWindow,
    tab_id: &str,
    label: &str,
    bounds: super::types::Bounds,
    visible: bool,
    profile_id: &str,
) -> Result<(), String> {
    hold_hook(owner);
    let helper = super::HELPER_JS;
    let nav_id = tab_id.to_string();
    let load_app = app.clone();
    let load_id = tab_id.to_string();
    let title_app = app.clone();
    let title_id = tab_id.to_string();
    let data_dir = profile::directory(profile_id).map_err(|e| e.to_string())?;
    // 先把 `WebContext` 从 thread-local 里取出来，构建完再放回。
    // `build_as_child` 会泵消息循环，期间 Tauri 可能派发另一个 `browser_open_tab`；
    // 若把 `RefCell` 的借用跨过这次泵，嵌套 build 会在 `borrow_mut` 上 panic。
    // Windows 的 `WebContext` 只保存数据目录、不缓存环境，暂时移出不丢状态。
    let mut context = WEB_CONTEXTS
        .with(|contexts| contexts.borrow_mut().remove(profile_id))
        .unwrap_or_else(|| WebContext::new(Some(data_dir)));
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_id(label)
        .with_bounds(rect(bounds))
        .with_visible(visible)
        .with_focused(false)
        .with_devtools(true)
        .with_hotkeys_zoom(true)
        .with_navigation_handler(move |url| {
            let Ok(parsed) = Url::parse(&url) else {
                eprintln!("[browser] tab {nav_id}: blocked unparsable navigation");
                return false;
            };
            if policy::navigation_allowed(&parsed) {
                true
            } else {
                eprintln!(
                    "[browser] tab {nav_id}: blocked navigation to {}",
                    truncate(&url)
                );
                false
            }
        })
        .with_on_page_load_handler(move |event, url| {
            if let Ok(url) = Url::parse(&url) {
                hooks::page_load(
                    &load_app,
                    &load_id,
                    &url,
                    matches!(event, PageLoadEvent::Started),
                );
            }
        })
        .with_document_title_changed_handler(move |title| {
            hooks::title_changed(&title_app, &title_id, title);
        })
        .with_new_window_req_handler(move |url, _features| {
            // 第一版不接管弹窗：页面脚本未经用户手势就能创建可见原生表面，
            // 属于与授权模型一起设计的决策。扩展点见 design §12。
            eprintln!("[browser] popup denied: {}", truncate(&url));
            NewWindowResponse::Deny
        })
        .build_as_child(owner)
        .map_err(|e| e.to_string());
    WEB_CONTEXTS.with(|contexts| {
        contexts
            .borrow_mut()
            .insert(profile_id.to_string(), context);
    });
    let webview = webview?;

    let engine = shim::engine_webview(&webview);
    // sink 必须在 `install_world` 之前注册：`Runtime.enable` 会重放当前文档已
    // 产生的 console 行，早于注册就会丢首屏日志。回调里只碰 registry，不碰
    // webview，不会与主线程消息泵嵌套。
    let console_app = app.clone();
    let console_id = tab_id.to_string();
    shim::set_console_sink(&engine, move |event| {
        hooks::console_event(&console_app, &console_id, event);
    });
    let commit_app = app.clone();
    let commit_id = tab_id.to_string();
    shim::set_commit_sink(&engine, move |url| {
        hooks::main_frame_commit(&commit_app, &commit_id, &url);
    });
    if let Err(err) = shim::install_world(&engine, helper) {
        // 世界安装失败时 webview 会被丢弃，但 `STATES` 以 `ICoreWebView2` 指针为键；
        // 不清理的话指针被复用时新表面会继承旧状态并跳过世界安装。
        shim::forget(&webview);
        return Err(err);
    }
    SURFACES.with(|surfaces| {
        surfaces.borrow_mut().insert(tab_id.to_string(), webview);
    });
    Ok(())
}

fn truncate(url: &str) -> String {
    url.chars().take(200).collect()
}

#[derive(Clone, Debug)]
pub struct ChildHandle {
    tab_id: String,
    /// 标签 webview 的 label（`browser-<tabId>`），保留给诊断与后续 read-grant。
    #[allow(dead_code)]
    label: String,
    app: AppHandle,
}

impl ChildHandle {
    /// 在主线程对活 webview 执行 `f`。
    fn with<R: Send + 'static>(
        &self,
        f: impl FnOnce(&wry::WebView) -> R + Send + 'static,
    ) -> Result<R, ChildError> {
        let id = self.tab_id.clone();
        run_on_main(&self.app, move || {
            SURFACES.with(|surfaces| surfaces.borrow().get(&id).map(f))
        })?
        .ok_or_else(|| ChildError::Gone(self.tab_id.clone()))
    }

    fn op(
        &self,
        f: impl FnOnce(&wry::WebView) -> wry::Result<()> + Send + 'static,
    ) -> Result<(), ChildError> {
        self.with(move |wv| f(wv).map_err(|e| e.to_string()))?
            .map_err(ChildError::Op)
    }

    pub fn load_url(&self, url: &str) -> Result<(), ChildError> {
        let url = url.to_string();
        self.op(move |wv| wv.load_url(&url))
    }

    pub fn reload(&self) -> Result<(), ChildError> {
        self.op(|wv| wv.reload())
    }

    pub fn set_bounds(&self, bounds: super::types::Bounds) -> Result<(), ChildError> {
        self.op(move |wv| wv.set_bounds(rect(bounds)))
    }

    pub fn set_visible(&self, visible: bool) -> Result<(), ChildError> {
        self.op(move |wv| wv.set_visible(visible))
    }

    pub fn go_back(&self) -> Result<(), ChildError> {
        self.with(shim::go_back)
    }

    pub fn go_forward(&self) -> Result<(), ChildError> {
        self.with(shim::go_forward)
    }

    pub fn stop(&self) -> Result<(), ChildError> {
        self.with(shim::stop_loading)
    }

    pub fn open_devtools(&self) -> Result<(), ChildError> {
        self.with(shim::open_devtools)
    }

    /// 一次主线程往返取得地址与历史标志。
    pub fn metrics(&self) -> Result<SurfaceMetrics, ChildError> {
        self.with(|wv| SurfaceMetrics {
            url: shim::current_url(wv),
            can_go_back: shim::can_go_back(wv),
            can_go_forward: shim::can_go_forward(wv),
        })
    }

    pub fn eval_in_world(
        &self,
        expression: &str,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), ChildError> {
        let expression = expression.to_string();
        self.with(move |wv| shim::eval_in_world(wv, &expression, callback))?
            .map_err(ChildError::Op)
    }

    /// 同 [`ChildHandle::eval_in_world`]，但等待表达式返回的 Promise。
    pub fn eval_in_world_await(
        &self,
        expression: &str,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), ChildError> {
        let expression = expression.to_string();
        self.with(move |wv| shim::eval_in_world_await(wv, &expression, callback))?
            .map_err(ChildError::Op)
    }

    /// 在页面默认主世界求值（`browser_eval`）。不经过隔离世界。
    pub fn eval_in_page(
        &self,
        expression: &str,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), ChildError> {
        let expression = expression.to_string();
        self.with(move |wv| shim::eval_in_page(wv, &expression, callback))?
            .map_err(ChildError::Op)
    }

    /// 不套 JSON 信封，直接求值（安装脚本包）。
    pub fn eval_raw_in_world(
        &self,
        expression: &str,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), ChildError> {
        let expression = expression.to_string();
        self.with(move |wv| shim::eval_raw_in_world(wv, &expression, callback))?
            .map_err(ChildError::Op)
    }

    /// 投递真实指针事件（`browser_agent_act` 的受信路径）。
    pub fn dispatch_pointer(
        &self,
        gesture: PointerGesture,
        done: impl FnOnce(PointerDelivery) + Send + 'static,
    ) -> Result<(), ChildError> {
        self.with(move |wv| shim::dispatch_pointer(wv, gesture, done))?
            .map_err(ChildError::Op)
    }

    /// 截当前可见视口，回调送达 base64 PNG。
    pub fn capture_png(
        &self,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), ChildError> {
        self.with(move |wv| shim::capture_png(wv, callback))?
            .map_err(ChildError::Op)
    }

    /// 主线程释放 webview；wry 在 drop 时把原生 view 从窗口摘掉。
    pub fn drop_surface(&self) -> Result<(), ChildError> {
        let id = self.tab_id.clone();
        let removed = run_on_main(&self.app, move || {
            SURFACES.with(|surfaces| {
                let removed = surfaces.borrow_mut().remove(&id);
                if let Some(webview) = &removed {
                    shim::forget(webview);
                }
                removed.is_some()
            })
        })?;
        if removed {
            Ok(())
        } else {
            Err(ChildError::Gone(self.tab_id.clone()))
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SurfaceMetrics {
    pub url: Option<String>,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

/// 建一个标签的表面。调用方必须先向 registry 插入记录；本函数不碰 registry。
pub fn create(
    app: &AppHandle,
    owner: &WebviewWindow,
    tab_id: &str,
    label: &str,
    bounds: super::types::Bounds,
    visible: bool,
    profile_id: &str,
) -> Result<ChildHandle, ChildError> {
    let handle = ChildHandle {
        tab_id: tab_id.to_string(),
        label: label.to_string(),
        app: app.clone(),
    };
    let app = app.clone();
    let main_app = app.clone();
    let owner = owner.clone();
    let id = tab_id.to_string();
    let label = label.to_string();
    let profile_id = profile_id.to_string();
    run_on_main(&app, move || {
        build(&main_app, &owner, &id, &label, bounds, visible, &profile_id)
    })?
    .map_err(ChildError::Op)?;
    Ok(handle)
}

/// 退出时在主线程释放全部 surface。`RunEvent::Exit` 已在主线程，内联执行。
///
/// 先把 webview / context 移出 thread-local，再在无借用的情况下 drop：
/// drop 可能同步发出窗口与 COM 消息，回调里再借 `SURFACES` / `STATES` 时
/// 不能和这里的外层可变借用重叠。
pub fn shutdown(_app: &AppHandle) {
    let webviews: Vec<wry::WebView> = SURFACES.with(|surfaces| {
        surfaces
            .borrow_mut()
            .drain()
            .map(|(_, view)| view)
            .collect()
    });
    for webview in &webviews {
        shim::forget(webview);
    }
    drop(webviews);
    let contexts: Vec<WebContext> =
        WEB_CONTEXTS.with(|contexts| contexts.borrow_mut().drain().map(|(_, ctx)| ctx).collect());
    drop(contexts);
}
