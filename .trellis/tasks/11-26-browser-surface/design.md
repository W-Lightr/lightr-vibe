# Design：内嵌浏览器表面

本文件是任务 `11-26-browser-surface` 的技术设计。共同技术基线是父任务 `11-26-builtin-browser-agent/design.md`；本文件只落定本子任务的边界、实现细节与扩展点。契约（类型、命令、事件、安全边界）与父基线一致，解释性差异集中写在 §2.3。

参考实现：`H:\AI\Light-vibe\codeg\src-tauri\src\browser\` 与 `src/components/browser/browser-surface-host.tsx`。事实摘录见本任务 `research/codeg-surface-notes.md`。

---

## 1. 任务边界

### 1.1 本任务交付

- Rust `src-tauri/src/browser/`：`mod.rs`、`types.rs`、`registry.rs`、`surface.rs`、`surface_child.rs`、`shim/mod.rs`、`shim/windows.rs`、`hooks.rs`、`events.rs`、`policy.rs`、`profile.rs`、`commands.rs`、`js/helper.js`。
- Windows 目标依赖与裸 wry 子 webview。
- 隔离世界安装、上下文表、world-scoped eval（JSON 信封）。
- 12 个表面命令 + 2 个设置命令 + 1 个仅调试构建生效的诊断命令。
- `browser://state` 事件。
- 右栏「浏览器」页签与四个前端组件、types/service/mock/store。
- `browser.enabled` 开关与设置页分区。
- capability 安全单测。

### 1.2 明确不做（留给后续子任务）

| 能力 | 归属 |
|---|---|
| aria 快照、console、截图、ref/generation | `11-26-browser-read-grant` |
| `GrantLevel` / `AgentGrant` / 监听进程身份 / 活动留痕 | `11-26-browser-read-grant` |
| 点击/输入/按键/选择、`browser_eval`、逐条确认 | `11-26-browser-act-eval` |
| 伴生 MCP 二进制、工具 schema、`mcp_servers_for` 注入 | read-grant / act-eval |
| `window.open` 接管为新标签 | 后续批次（本任务拒绝） |
| 标签持久化、favicon、下载、书签、扩展 | 不在父任务首版 |

### 1.3 平台

只编译 Windows。`shim/mod.rs` 在非 Windows 目标上不导出 `windows`，`browser` 模块本身用 `#[cfg(target_os = "windows")]` 在 `lib.rs` 中声明，保证 macOS/Linux 构建不引用 WebView2 类型。父设计要求的 `PlatformShim` trait 在 `shim/mod.rs` 中先以「函数集合 + `#[cfg]` 门控」体现；本任务不引入 trait 对象，避免为单一平台造抽象。后续平台实现时再收敛为 trait。

---

## 2. 契约

### 2.1 类型（Rust camelCase / TS 同名）

`src-tauri/src/browser/types.rs` 与 `src/types/browser.ts` 一一对应：

```rust
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TabKind { Page, Blank }

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Bounds { pub x: f64, pub y: f64, pub width: f64, pub height: f64 }

/// 授权类型的线上形状先固定，本批次恒为 None。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GrantLevel { None, Read, Control }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGrant {
    pub level: GrantLevel,
    pub origin: String,
    pub listener: Option<ListenerIdentity>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListenerIdentity { pub program: Option<String>, pub workdir: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTabState {
    pub id: String,
    pub kind: TabKind,
    pub title: Option<String>,
    pub url: Option<String>,
    pub origin: Option<String>,
    pub loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    #[serde(default)]
    pub agent_grant: Option<AgentGrant>,
}
```

约束：

- `id` 形如 `tab-1`，应用生命周期内单调递增，不复用。
- `title` / `url` 在未提交时分别为 `null` 与 `about:blank`；`origin` 对 `about:blank` 为 `null`。
- `agent_grant` 本批次永远序列化为 `null`；字段存在是为了 read-grant 不需要改前端类型。
- `BrowserSettings`：

```rust
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSettings { pub enabled: bool }

impl Default for BrowserSettings {
    fn default() -> Self { Self { enabled: false } }
}
```

- 命令错误：

```rust
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCommandError { pub slug: &'static str, pub message: String }

impl BrowserCommandError {
    pub fn new(slug: &'static str, message: impl Into<String>) -> Self {
        Self { slug, message: message.into() }
    }
}
```

slug 限定在父任务词表内，本任务只用：

| slug | 触发条件 |
|---|---|
| `browser_no_such_tab` | `get_state` / `navigate` / `reload` / `stop` / `go_back` / `go_forward` / `open_devtools` 找不到标签 |
| `browser_bad_address` | 地址为空、无法解析、scheme 不在白名单、`about:` 不是 `about:blank` |
| `browser_blocked` | 页面发起的导航被策略拒绝；调试命令在 release 构建被拒 |
| `browser_open_failed` | 子 webview 创建失败、世界安装失败、profile 非法、owner 不是主窗口 |
| `browser_read_failed` | 调试 world eval 失败或超时 |

不新增 slug。`browser_close` / `browser_set_bounds` / `browser_set_visible` 对不存在的标签幂等成功，避免关闭竞态刷错误。

### 2.2 命令表

全部命令在 `src-tauri/src/browser/commands.rs`，在 `lib.rs` 的 `invoke_handler` 注册。全部为 `pub async fn`（Tauri 会放到异步运行时执行），不阻塞主线程；内部通过 `run_on_main` 与主线程交互。

| 命令 | Rust 参数 | JS 参数 | 返回 |
|---|---|---|---|
| `browser_open_tab` | `app: AppHandle, window: WebviewWindow, url: Option<String>, profile_id: Option<String>, kind: Option<TabKind>` | `{ url?, profileId?, kind? }` | `BrowserTabState` |
| `browser_close` | `app, tab_id: String` | `{ tabId }` | `()` |
| `browser_set_bounds` | `app, window: WebviewWindow, tab_id: String, bounds: Bounds, zoom: Option<f64>` | `{ tabId, bounds, zoom }` | `()` |
| `browser_set_visible` | `app, tab_id: String, visible: bool` | `{ tabId, visible }` | `()` |
| `browser_navigate` | `app, tab_id: String, url: String` | `{ tabId, url }` | `BrowserTabState` |
| `browser_reload` / `browser_stop` / `browser_go_back` / `browser_go_forward` | `app, tab_id: String` | `{ tabId }` | `()` |
| `browser_list_tabs` | `app` | `{}` | `BrowserTabState[]` |
| `browser_get_state` | `app, tab_id: String` | `{ tabId }` | `BrowserTabState` |
| `browser_open_devtools` | `app, tab_id: String` | `{ tabId }` | `()` |
| `browser_settings_get` | 无 | `{}` | `BrowserSettings` |
| `browser_settings_set` | `settings: BrowserSettings` | `{ settings }` | `()` |
| `browser_debug_world_eval` | `app, tab_id: String, expression: String` | `{ tabId, expression }` | `serde_json::Value`，形如 `{ "ok": true, "value": ... }` |

`browser_open_tab` 规则：

- `window.label()` 必须是 `"main"`，否则 `browser_open_failed`。
- `profile_id` 只接受 `None` 或 `"default"`；其他值 `browser_open_failed`（错误信息说明本版只有一个 profile）。
- `kind`：`None` + `url: Some` → `Page`；`None` + `url: None` → `Blank`；`Some(Blank)` + `url: Some` 允许（预填地址但仍按 blank 建，导航后变 page 行为）；`Some(Page)` + `url: None` → `Blank`；`Document` 在本类型中不存在（TS 侧也不定义）。
- blank 标签不主动 `load_url`，初始文档就是 `about:blank`。
- 返回前完成世界安装；世界安装失败会销毁刚建的 webview、移除 registry 记录并返回 `browser_open_failed`。

`browser_get_state` 额外做一次刷新：通过 `ChildHandle::metrics()` 一次主线程往返取得 `current_url`、`can_go_back`、`can_go_forward`（`loading` 用 registry 中 hooks 维护的值），更新 registry 后返回；不发送 `browser://state`（读操作不产生事件）。

`browser_set_bounds` 额外接收注入的 `window: WebviewWindow`（不是 JS 参数），用 `window.scale_factor()` 调 `snap_bounds`。`browser_open_tab` 已经接收 owner window，不再重复注入。

`browser_debug_world_eval`：始终注册，但函数体首行 `if !cfg!(debug_assertions) { return Err(BrowserCommandError::new("browser_blocked", "...")); }`。它只用于开发构建验证隔离世界，不进入父契约，后续可删除；release 下不可用。

### 2.3 与父基线的对应与解释

契约层无差异。以下是父文档未展开、实现必须落定的解释点：

1. **title / url 的“未授权不下发”**：父基线 3.1 的注释针对 Agent 读取。本批次不存在 Agent 通道；`browser://state` 与 `browser_list_tabs` 只服务应用主窗口（人）。read-grant 实现 MCP 读取时，必须新增一个经过 grant 检查的投影，禁止直接把 `browser_list_tabs` 的结果交给 MCP。
2. **`agent_grant` 恒为 `null`**：字段保留，read-grant 填充，前端无需改类型。
3. **Windows 的 binding 消息**：父基线 4.4 第 5 步写的是 `ICoreWebView2::add_WebMessageReceived`；实际走 CDP 的 `Runtime.bindingCalled` 事件（codeg 同）。这是同一契约的实现路径，本任务按 `bindingCalled` 实现。
4. **弹窗**：父基线 4.5 要求 `window.open` 建新标签。本任务**不做**：v1 的 new-window handler 返回 `NewWindowResponse::Deny` 并记录 `[browser] popup denied: ...`。理由：弹窗要求在同一 WebView2 environment 中同步建 surface、安装世界并注册新标签，且涉及“页面脚本未经用户手势就创建可见表面”的安全决策；这些应与授权模型一起设计。扩展点见 §12。
5. **settings 文件**：不写 `settings.json`。`engine.rs` 的 `SettingsFile` 只有 `defaultEngineId` 且写入时会整体序列化，若浏览器与引擎共用文件会互相覆盖未知字段。改用 `~/.lightr-vibe/lightr-vibe/browser.json`，沿用 `delegation-settings.json` 的独立文件先例。目录仍由 `engine::app_namespace_dir()` 提供，满足“只写应用命名空间”的硬规则。
6. **前端测试**：父基线 §8 提到 vitest，本仓库没有测试运行器。本任务不新增测试依赖；bounds/地址/序列化等纯逻辑尽量放进 Rust 单测，前端用类型检查 + 手工矩阵。
7. **平台 shim**：父基线给出 `PlatformShim` trait。本任务只实现 Windows，`shim/mod.rs` 用模块函数 + `#[cfg]` 表达同一组能力，不引入未使用的 trait 对象。

---

## 3. 依赖

`src-tauri/Cargo.toml`：

```toml
[target.'cfg(windows)'.dependencies]
tauri-runtime-wry = { version = "2.12", default-features = false }
webview2-com = "0.39"
windows = { version = "0.62", features = [
  "Win32_Foundation",
  "Win32_System_Com",
  "Win32_UI_Shell",
  "Win32_UI_WindowsAndMessaging",
] }
```

理由：

- 版本与 `Cargo.lock` 中 tauri 已解析的版本一致（`tauri-runtime-wry 2.12.1`、`webview2-com 0.39.1`、`windows 0.62.2`、`wry 0.57.0`），避免第二份 crate 导致 `ICoreWebView2` / `HWND` 类型不互认。
- `tauri-runtime-wry` 只取 `tauri_runtime_wry::wry` 重导出，关闭默认特性，减少无关依赖。
- `Win32_UI_Shell` 用于 `SetWindowSubclass` 等 resize hook API；`Win32_UI_WindowsAndMessaging` 用于 `GetClientRect` / `SetWindowPos` / 窗口消息。

`tauri` 依赖增加 `devtools` 特性（release 下 `open_devtools` 才存在）：

```toml
tauri = { version = "2", features = ["devtools"] }
```

副作用是应用自己的主窗口在 release 也会获得检查器。`src-tauri/tauri.conf.json` 的主窗口增加 `"devtools": false` 关掉它；浏览器子 webview 不受影响（它由 `build_as_child` 的 `.with_devtools(true)` 单独控制）。开发期要检查应用 UI 时，临时把该值改回 `true` 或用 `--config` 覆盖。

---

## 4. 模块与职责

### 4.1 Rust

| 文件 | 内容 |
|---|---|
| `mod.rs` | `TAB_LABEL_PREFIX = "browser-"`、`tab_label(id)`、世界常量（`WORLD_NAME = "lightr"`、`BINDING_NAME = "__lightrSend"`）、`init_main_thread()`、`shutdown()`、capability 单测 |
| `types.rs` | 上述 wire types、`BrowserSettings`、`BrowserCommandError`、`BrowserStatePayload { tab }`、`snap_bounds()` |
| `registry.rs` | `BrowserRegistry { tabs: Mutex<HashMap<String, BrowserTab>>, seq: AtomicU64, owner: OnceLock<String> }`；`BrowserTab { state, surface: Option<BrowserSurface>, last_bounds, visible, ordinal, generation }`；只做 map 操作 |
| `surface.rs` | `enum BrowserSurface { Child(ChildHandle) }`，方法转发到 `ChildHandle`；保持 `Send + Clone` |
| `surface_child.rs` | `SURFACES: thread_local! HashMap<String, wry::WebView>`、`MAIN_THREAD: OnceLock<ThreadId>`、`run_on_main`、`ChildHandle`、`create`、`drop_surface`、resize hook 安装、导航/加载/标题 handler 接线 |
| `shim/mod.rs` | `#[cfg(target_os = "windows")] pub mod windows;` 与常量转发 |
| `shim/windows.rs` | `engine_webview`、`install_world`、`eval_in_world`（回调式）、上下文表、`create_isolated_world`、导航/历史/URL/加载查询、`open_devtools`、`hold_resize_hook`、窗口子类化 |
| `hooks.rs` | 页面加载开始/结束、标题变化、导航拦截 → registry + `events` |
| `events.rs` | `STATE_EVENT = "browser://state"`、`emit_state` |
| `policy.rs` | `normalize_address`、`navigation_allowed`、`subframe_navigation_allowed`、`origin_of`、纯测试（URL 相关判断只在这里实现一次） |
| `profile.rs` | `DEFAULT_PROFILE_ID = "default"`、`directory(id)`、`WEB_CONTEXTS` 的主线程缓存（或由 `surface_child` 持有，二者只选一处，避免双缓存） |
| `commands.rs` | 全部命令、settings 读写、`browser_debug_world_eval` |
| `js/helper.js` | 最小隔离世界脚本（`include_str!`） |

`profile.rs` 与 `surface_child.rs` 的边界：`profile.rs` 只负责路径与合法性（纯函数 + `create_dir_all`），`WebContext` 的实例缓存放 `surface_child.rs` 的主线程 `thread_local! WEB_CONTEXTS`，因为 `WebContext` 不是 `Send`，且必须与 `WebViewBuilder` 同线程使用。

`js/helper.js` 内容：

```js
(() => {
  if (globalThis.__lightrAgent) return;
  globalThis.__lightrAgent = Object.freeze({
    version: 1,
    marker: "lightr",
    ping: () => "pong",
  });
  try {
    globalThis.__lightrSend?.(
      JSON.stringify({ kind: "ready", href: location.href })
    );
  } catch (_) {}
})();
```

read-grant 会把构建产物 `js/agent.bundle.js` 接到同一注入位；本任务的 `helper.js` 只证明通道成立。

### 4.2 前端

| 文件 | 内容 |
|---|---|
| `src/types/browser.ts` | `TabKind`、`Bounds`、`GrantLevel`、`AgentGrant`、`ListenerIdentity`、`BrowserTabState`、`BrowserSettings`、`BrowserCommandError`、`BrowserStatePayload`、事件常量 |
| `src/services/browserService.ts` | 唯一 `invoke` 入口；`isTauri()` 分支；`onState` 订阅；浏览器模式委托 `browserMock.ts` |
| `src/services/browserMock.ts` | 内存标签表、导航模拟、设置模拟 |
| `src/stores/browser.ts` | Pinia setup store：enabled、tabs、activeTabId、lastError；单次初始化订阅 |
| `src/views/coding/components/browser/BrowserPanel.vue` | 页签容器：tab strip → toolbar → surface host → 错误行 |
| `.../BrowserToolbar.vue` | 地址栏、前进/后退/刷新/停止 |
| `.../BrowserTabStrip.vue` | 多标签、标题、关闭、新建 |
| `.../BrowserSurfaceHost.vue` | 占位元素、测量、`ResizeObserver`、bounds 同步、可见性 |
| `src/views/settings/components/BrowserSettingsView.vue` | 开关 + 风险说明 |
| `src/utils/browserError.ts` | slug → 中文错误文案（可选，若逻辑很小则并入 store） |

组件不直接 `invoke`，store 也不直接 `invoke`；只有 service 调 `invoke`（`tauri-bridge.md` §2）。

---

## 5. 线程模型与锁纪律

### 5.1 句柄

```rust
thread_local! {
    static SURFACES: RefCell<HashMap<String, wry::WebView>> = RefCell::new(HashMap::new());
}
static MAIN_THREAD: OnceLock<ThreadId> = OnceLock::new();

pub fn init_main_thread() {
    let _ = MAIN_THREAD.set(std::thread::current().id());
}

fn run_on_main<R: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce() -> R + Send + 'static,
) -> Result<R, ChildError> {
    if MAIN_THREAD.get() == Some(&std::thread::current().id()) {
        return Ok(f());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || { let _ = tx.send(f()); })
        .map_err(|e| ChildError::Dispatch(e.to_string()))?;
    rx.recv().map_err(|e| ChildError::Dispatch(e.to_string()))
}
```

`ChildHandle { tab_id: String, label: String, app: AppHandle }` 实现 `Clone + Send`。所有方法（`load_url`、`reload`、`set_bounds`、`set_visible`、`go_back`、`go_forward`、`stop`、`metrics`、`open_devtools`、`eval_in_world`、`drop_surface`）内部 `run_on_main`，并在地图里按 `tab_id` 取 `wry::WebView`。`metrics()` 一次返回 `{ url: Option<String>, can_go_back: bool, can_go_forward: bool }`，避免 `browser_get_state` 为三个值做三次主线程往返。

### 5.2 四条锁纪律（评审必查）

1. **锁内不调用 surface**：`registry` 的方法只读写 map；需要操作 surface 时先 `registry.surface(id)` clone 出 `BrowserSurface`，释放 guard，再调用。
2. **锁内不 emit**：先更新状态、clone 出 `BrowserTabState`、释放 guard，再 `events::emit_state`。
3. **hooks 不调用 surface 的阻塞方法**：hooks 在主线程被 wry 调用，可以内联执行，但不得在锁内；需要 `can_go_back` 等查询时，先更新状态、释放锁，再查 surface、二次更新。
4. **`install_world` 前释放所有借用**：它内部会泵消息循环；调用方必须已把 `ICoreWebView2` 从 map/借用中取出，且未持 registry 锁。

### 5.3 打开时序

```
1. 参数校验（owner label / profile / url）
2. registry.insert(record{surface:None, bounds:1x1, visible:false})   // 先注册，后建
3. run_on_main:
   a. 取/建 profile 的 WebContext
   b. WebViewBuilder ... .build_as_child(owner)
   c. 接线 navigation / page_load / title handler
   d. 首次开标签时 hold_resize_hook(owner)
   e. engine = WebViewExtWindows::webview(&webview)
   f. install_world(engine, helper)          // 阻塞泵消息，无锁
   g. SURFACES.insert(tab_id, webview)
4. 失败：SURFACES 清理 + registry.remove + 返回 browser_open_failed
5. registry.set_surface(tab_id, Child(handle))
6. 如有 url：handle.load_url(url)
7. emit_state
```

先注册后建 surface 的原因：建 surface 与装世界期间会泵消息循环，可能派发其他命令；registry 里已有记录但 `surface: None`，这些命令可以安全地只更新 `last_bounds` / `visible`，不会 panic。真正的 surface 就绪后由 `browser_set_bounds` 的下一帧或打开流程的默认 bounds 应用。

### 5.4 关闭时序

```
1. registry.take(tab_id)                   // 先移除，阻断新命令
2. handle.drop_surface()                   // run_on_main：SURFACES.remove + shim 清理
3. 返回
```

`drop_surface` 必须在主线程释放 `wry::WebView`，并清理 `shim::windows` 以 `ICoreWebView2` 指针为键的状态（事件接收器、上下文表），避免泄漏与回调悬垂。

### 5.5 应用退出

`lib.rs` 的 `run(|app, event| ... RunEvent::Exit ...)` 在 `acp::shutdown()` 后调用 `browser::shutdown(app)`：在主线程遍历 registry 并释放全部 surface。`RunEvent::Exit` 已在主线程，`run_on_main` 内联。

---

## 6. 隔离世界（Windows / WebView2）

### 6.1 安装序列（必须按序）

```rust
// shim/windows.rs
pub fn install_world(engine: ICoreWebView2, helper: &str) -> Result<WorldHandle, String> {
    // 1) 订阅：executionContextCreated / Destroyed / Cleared / bindingCalled / Page.frameNavigated
    // 2) Page.getFrameTree -> main_frame
    // 3) Runtime.enable -> Page.enable
    // 4) Runtime.addBinding { name: "__lightrSend", executionContextName: "lightr" }
    // 5) Page.addScriptToEvaluateOnNewDocument { source: helper, worldName: "lightr" }
    // 6) Page.createIsolatedWorld { frameId: main_frame, worldName: "lightr" }
    //    -> executionContextId 存为 main_world_context
    //    -> Runtime.evaluate { expression: helper, contextId } 立即执行 helper
}
```

每一步都用 `CallDevToolsProtocolMethodCompletedHandler::wait_for_async_operation` 等待完成；任一步失败即整体失败。不提供“退化到页面主世界”的分支。

### 6.2 上下文表

- 主线程 `thread_local! STATES: RefCell<HashMap<usize, SurfaceState>>`，键是 `ICoreWebView2::as_raw() as usize`。
- `SurfaceState { main_frame: Option<String>, contexts: HashMap<(String, i64), String>, main_world_context: Option<i64>, receivers: Vec<ICoreWebView2DevToolsProtocolEventReceiver> }`。
- `executionContextCreated`：
  - `context.name == "lightr" && context.auxData.isDefault == false` → 写入 `contexts[(session, id)] = frame`；同一 frame 先 `retain` 掉旧条目；若 `frame == main_frame`，同时更新 `main_world_context = Some(id)`。
  - 其他 `isDefault == false` 的世界不记录（不是我们的）。
  - 主世界（`isDefault == true`）本任务不需要 console，不记录。
- `executionContextDestroyed` / `executionContextsCleared` → 删除对应条目；若删的是主 frame，则 `main_world_context = None`。
- `Page.frameNavigated`：无 `parentId` 的 frame 是主 frame，更新 `main_frame`。

### 6.3 eval

```rust
pub fn eval_in_world(
    webview: &wry::WebView,
    expression: &str,
    done: impl FnOnce(Result<Value, String>) + Send + 'static,
) -> Result<(), String>
```

- 取 `main_world_context`，没有则 `Err("the page has no isolated world yet")`。
- 包装：

```js
(function () {
  try {
    return JSON.stringify({ ok: true, value: (function () { return (<expression>); })() });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String((e && e.stack) || e) });
  }
})()
```

- `Runtime.evaluate { expression, contextId, returnByValue: true }`。
- 完成回调先解析 CDP 外层 JSON，取 `result.value` 字符串，再解析成 `{ ok, value|error }`；`exceptionDetails` 视为失败。
- **不阻塞主线程等待求值**：`eval_in_world` 发起后立即返回，结果走回调。`browser_debug_world_eval` 用 `tokio::sync::oneshot` 等待，超时 5 秒；超时返回 `browser_read_failed`。
- 回调里访问的 `SurfaceState` 必须按指针重新查；surface 已关闭则丢弃结果。

### 6.4 导航与历史

`shim/windows.rs` 通过 `ICoreWebView2` 提供：

- `current_url` = `Source()`（未提交时可能为空 → `None`）
- `is_loading`：由 `hooks` 维护的 `loading` 状态，不额外查询（WebView2 没有只读的 IsLoading）
- `go_back` / `go_forward` / `stop` = `GoBack()` / `GoForward()` / `Stop()`
- `can_go_back` / `can_go_forward` = `CanGoBack()` / `CanGoForward()`
- `open_devtools` = `webview.open_devtools()`（`tauri` 的 `devtools` 特性保证 release 可用）

### 6.5 窗口 resize hook

首次为某个 owner 窗口打开标签时，调用 `hold_resize_hook(owner)`：

- `window.with_webview` 取主 webview 的 `ICoreWebView2Controller`，`SetWindowSubclass` 到父 HWND。
- `WM_SIZE`（非最小化）：把主 controller 与它的宿主 HWND 设成整个 client rect。
- `WM_SETFOCUS | WM_ENTERSIZEMOVE`：`MoveFocus(PROGRAMMATIC)`。
- `WM_MOVE | WM_MOVING`：`NotifyParentWindowPositionChanged()`。
- `WM_NCDESTROY`：移除子类并释放 controller 引用。

用 `thread_local! HOOKED: RefCell<HashSet<String>>` 记录已安装的窗口 label，避免重复子类化。安装失败只 `tracing::warn!`，不阻止开标签；评审时确认日志出现时仍能验证关标签后的主界面尺寸。

---

## 7. 地址与策略

`policy.rs` 是纯函数，单测覆盖：

```rust
pub fn normalize_address(input: &str) -> Result<Url, BrowserCommandError>
```

算法（顺序重要，避免 `localhost:1420` 被 `Url::parse` 识别为 scheme `localhost`）：

1. `trim()`；为空 → `browser_bad_address`。
2. 大小写不敏感地等于 `about:blank` → 返回 `about:blank`。
3. 以 `http://` 或 `https://` 开头 → `Url::parse`；失败 → `browser_bad_address`。
4. 以 `file:`、`javascript:`、`data:`、`blob:`、`vbscript:` 开头 → `browser_bad_address`。
5. 含 `://` → `Url::parse` 后交给 `navigation_allowed`；不允许则 `browser_bad_address`。
6. 其余按裸主机处理：取 host 部分（`localhost`、`127.0.0.1`、`[::1]`、`::1` 为 loopback），loopback 前补 `http://`，否则补 `https://`，再 `Url::parse`；失败 → `browser_bad_address`。

```rust
pub fn navigation_allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        || (url.scheme() == "about" && url.path() == "blank")
}
```

`subframe_navigation_allowed` 在本任务与 `navigation_allowed` 相同；iframe 的越界 scheme 也拒绝。`origin_of(url)` 返回 ASCII 序列化 origin，`about:blank` / opaque origin → `None`。

`hooks.rs` 的 navigation handler：`Url::parse` 失败 → false；`navigation_allowed` 失败 → false + `tracing::info!`。主 frame 被拒绝时本任务没有专门事件（父事件表未包含 `navigation-blocked`），只记日志；地址栏输入已在命令层校验，所以用户可感知的失败仍会以 `browser_bad_address` 返回。

---

## 8. 事件

`events.rs`：

```rust
pub const STATE_EVENT: &str = "browser://state";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BrowserStatePayload { pub tab: BrowserTabState }

pub fn emit_state(app: &AppHandle, state: &BrowserTabState) {
    let _ = app.emit(STATE_EVENT, BrowserStatePayload { tab: state.clone() });
}
```

触发点：

| 时机 | state 变化 |
|---|---|
| `browser_open_tab` 成功 | 新标签、`loading = url.is_some()` |
| `browser_navigate` | `url` 更新为目标地址、`loading = true`、`can_go_back/forward` 暂保留 |
| page load `Started` | `loading = true`、`url` 更新 |
| page load `Finished` | `loading = false`、`url` 刷新、`can_go_back/forward` 刷新 |
| title changed | `title` 更新 |
| `browser_go_back/forward/reload` 调用后 | `loading = true` |
| `browser_stop` 调用后 | `loading = false` |
| `browser_get_state` | **不 emit**（读不产生事件） |
| `browser_close` | **不 emit**（调用方移除标签；关闭竞态用幂等命令兜底） |

不使用 `browser://activity` / `browser://open-request`；它们在 read-grant / 弹窗批次加入。

---

## 9. 前端

### 9.1 数据流

```
BrowserPanel
  ├─ BrowserTabStrip   → store.openTab/activateTab/closeTab
  ├─ BrowserToolbar    → store.navigate/reload/stop/goBack/goForward
  └─ BrowserSurfaceHost → browserService.setBounds/setVisible
store.browser
  ├─ browserService (isTauri ? invoke/listen : browserMock)
  └─ applyState ← browser://state
```

`browserService` 方法：

```ts
openTab(args?: { url?: string; kind?: TabKind }): Promise<BrowserTabState>
close(tabId: string): Promise<void>
setBounds(tabId: string, bounds: Bounds, zoom: number | null): Promise<void>
setVisible(tabId: string, visible: boolean): Promise<void>
navigate(tabId: string, url: string): Promise<BrowserTabState>
reload/stop/goBack/goForward(tabId: string): Promise<void>
listTabs(): Promise<BrowserTabState[]>
getState(tabId: string): Promise<BrowserTabState>
openDevtools(tabId: string): Promise<void>
getSettings(): Promise<BrowserSettings>
setSettings(settings: BrowserSettings): Promise<void>
onState(handler: (tab: BrowserTabState) => void): Promise<() => void>
```

`onState` 在 Tauri 下 `listen<BrowserStatePayload>('browser://state', e => handler(e.payload.tab))`；mock 下注册到内存事件表并返回卸载函数。

### 9.2 store 状态机

```ts
const enabled = ref(false)
const tabs = ref<BrowserTabState[]>([])
const activeTabId = ref<string | null>(null)
const lastError = ref<BrowserCommandError | null>(null)
const initialized = ref(false)
```

- `initialize()`：模块级 `let initPromise: Promise<void> | null`；先 `onState(applyState)`，再并行 `getSettings()` 与 `listTabs()`；list 的结果只插入尚不存在的标签，避免覆盖已到达的更新。重复调用复用同一个 Promise。
- `activateTab(id)`：若 id 与当前不同，先 `void browserService.setVisible(current, false)`，再设置 `activeTabId`。保证同一时刻最多一个原生表面可见。
- `openTab(url?)`：`service.openTab` → 追加/替换 → `activateTab` → 失败写 `lastError`。
- `closeTab(id)`：`service.close`（幂等）→ 从数组移除 → 若关闭的是活动标签，选原索引位置的下一个，否则前一个；空则 `activeTabId = null`。
- `navigate(input)`：`service.navigate` → `applyState`；失败写 `lastError`（UI 显示一行，不弹 toast）。
- `reload/stop/goBack/goForward`：调用 service；`reload/goBack/goForward` 先把本地 `loading` 置 true（事件随后校正）。
- `setEnabled(value)`：`service.setSettings({ enabled: value })` 成功后再改本地；关闭时对所有标签 `setVisible(false)` 并保留标签数组（符合父 R9「整体隐藏」）。
- `applyState(tab)`：存在则替换，不存在则 push。`activeTabId` 为空时设为该标签。

### 9.3 bounds 同步算法

`BrowserSurfaceHost.vue`：

```ts
let frame = 0
let last: Bounds | null = null

function schedule() {
  if (frame) return
  frame = requestAnimationFrame(sync)
}

function sync() {
  frame = 0
  const el = slot.value
  const tabId = store.activeTabId
  if (!el || !tabId) return
  const r = el.getBoundingClientRect()
  if (r.width < 1 || r.height < 1) {
    void service.setVisible(tabId, false)
    return
  }
  const next = { x: r.left, y: r.top, width: r.width, height: r.height }
  if (last && Math.abs(last.x - next.x) < 0.5 && Math.abs(last.y - next.y) < 0.5 &&
      Math.abs(last.width - next.width) < 0.5 && Math.abs(last.height - next.height) < 0.5) {
    return
  }
  last = next
  void service.setBounds(tabId, next, null).then(() => service.setVisible(tabId, true))
}
```

接线：

- `onMounted`：`schedule()`。
- `onBeforeUnmount`：`void service.setVisible(tabId, false)`；断开 observer/listener。
- `ResizeObserver(slot)` → `schedule()`。
- `window.addEventListener('resize', schedule)`。
- `watch(() => store.activeTabId, () => { last = null; schedule() })`。
- `watch(() => workspace.rightWidth, schedule)`：覆盖拖拽与过渡。
- 占位元素的最近 `.col` 祖先上监听 `transitionend`（capture）→ `last = null; schedule()`，纠正过渡后的最终位置。
- 非 Tauri：不调用 service，渲染一个带当前标题/URL 的 mock 页面框，并标注「浏览器模式：原生表面不可用」。

坐标说明：主窗口 `decorations: false`，应用 webview 从 `(0,0)` 铺满客户区，子 webview 使用同一客户区坐标，所以 `getBoundingClientRect()` 的 CSS 像素可直接作为逻辑坐标。Rust 端 `snap_bounds` 按窗口 `scale_factor` 取整到设备像素：

```rust
pub fn snap_bounds(b: Bounds, scale: f64) -> Bounds {
    let s = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let snap = |v: f64| (v * s).round() / s;
    Bounds {
        x: snap(b.x),
        y: snap(b.y),
        width: snap(b.width).max(1.0),
        height: snap(b.height).max(1.0),
    }
}
```

然后包成 `dpi::Position::Logical(LogicalPosition::new(x, y))` / `dpi::Size::Logical(LogicalSize::new(w, h))`；物理像素换算由 wry 完成。

### 9.4 布局跟随的额外处理

- `CodingWorkspace.vue` 的右栏 `.col` 有 220ms 宽度过渡。浏览器页签激活时给根 div 加 `no-anim` 类，并在 `<style>` 中加 `.no-anim .col { transition: none; }`。这避免拖拽/开合过程中连续几十次 bounds 更新，也避免最终位置落后一帧。
- `browserActive = workspace.inspectorVisible && workspace.rightTab === 'browser' && browser.enabled`。
- 右栏折叠时列宽为 0、`overflow: hidden`，占位元素测得宽度 < 1，host 自动 `setVisible(false)`；展开时 ResizeObserver 触发恢复。

### 9.5 右栏与设置接入

- `workspace.ts`：`RightTab` 增加 `'browser'`。这是唯一改动既有共享类型的地方；回滚时删掉该成员与相关引用即可。
- `RightPanel.vue`：
  - `import { Globe } from 'lucide-vue-next'`、`import BrowserPanel from './browser/BrowserPanel.vue'`、`useBrowserStore`。
  - `tabs` computed 在 `browser.enabled` 时 push `{ key: 'browser', label: '浏览器', icon: Globe }`。
  - 现有 fallback watch 增加：`tab === 'browser' && !browser.enabled` → `'files'`。
  - 内容分支：`<BrowserPanel v-else-if="workspace.rightTab === 'browser' && browser.enabled" />`。
  - `onMounted(() => void browser.initialize())`：RightPanel 始终挂载（列宽为 0 时也在），所以设置会在应用启动时加载；若改为懒挂载，则需在 TopBar 展开右栏时初始化。
- 设置页：
  - `SettingsMenu.vue` 的 `browser` 条目 `enabled: true`，标签保持「浏览器操作」。
  - `SettingsView.vue` 增加 `<BrowserSettingsView v-else-if="activeSection === 'browser'" />`。
  - `BrowserSettingsView.vue` 用 `NSwitch` 绑定 `browser.enabled`，附风险说明：页面在独立 WebView2 配置目录中加载任意外部页面；页面无法调用应用命令；关闭后右栏页签消失。

### 9.6 标签 UI 细节

- 标题回退顺序：`title` → `url` 的 host → `新标签页`。
- favicon 本版降级为统一的 `Globe` 图标；read-grant 之后若 helper 上报 favicon URL 再加。
- 加载中：地址栏右侧显示旋转图标；`loading` 时刷新按钮变为停止按钮。
- 空状态：没有标签时显示「还没有标签」和「新建标签页」按钮；首次进入浏览器页签且 `tabs.length === 0` 时自动开一个 blank 标签。
- 关闭活动标签后由 store 选相邻标签；关闭最后一个标签后不再自动新建，显示空状态，避免“关了又开”的循环。

---

## 10. 设置契约

- 文件：`~/.lightr-vibe/lightr-vibe/browser.json`。
- 形状：`{ "enabled": false }`；未知字段读取时忽略，写入时只写本结构。
- 路径来源：`crate::engine::app_namespace_dir()`（`pub(crate)`），不重复实现 `USERPROFILE` 逻辑。
- 读：文件缺失、不可读、JSON 损坏 → `BrowserSettings::default()`，不报错。
- 写：`create_dir_all(parent)` → 写 `browser.json.tmp` → `rename`；失败返回 `BrowserCommandError { slug: "browser_open_failed", message }`。
- 单测注入路径：`read_settings_at(&Path)` / `write_settings_at(&Path, &BrowserSettings)`，用 `std::env::temp_dir()` 下的唯一子目录，测试后清理。
- 为什么不用 `settings.json`：`engine.rs` 的 `SettingsFile` 只声明 `defaultEngineId`，`write_settings` 会整体序列化；两个模块共写会互相抹掉字段。独立文件是 `delegation-settings.json` 已确立的先例。
- 为什么不用 localStorage：read-grant 的 MCP 注入必须由 Rust 读取同一开关；现在由 Rust 持有避免迁移。

---

## 11. 安全边界

1. **无 IPC**：子 webview 由裸 wry 创建，不注入 Tauri 初始化脚本，页面没有 `window.__TAURI_INTERNALS__`。capability 是纵深防御。
2. **capability 单测**：`mod.rs` 的 `browser_labels_are_absent_from_every_capability` 遍历 `src-tauri/capabilities/*.json`，对 `windows` 与 `webviews` 断言：
   - 不等于 `*` / `**`；
   - 不以 `browser-` / `browser-popup-` 开头；
   - 至少检查到一个文件。
   另有 `tab_labels_carry_the_prefix` 断言 `tab_label("tab-1") == "browser-tab-1"`。
3. **scheme 白名单**：`policy::navigation_allowed` 只放行 `http` / `https` / `about:blank`；`browser_navigate` 与 navigation handler 双重调用。
4. **独立 profile**：每个 profile 一个 `WebContext`，目录在应用命名空间；页面 cookie/localStorage 不进入主窗口数据目录。
5. **不信任页面**：origin 由宿主从 URL 计算，不用页面返回的地址；本任务没有 Agent 通道，但 read-grant 必须遵守。
6. **无 fallback**：世界安装失败即关闭标签，不在页面主世界执行 helper。
7. **弹窗拒绝**：`with_new_window_req_handler` 返回 `NewWindowResponse::Deny` 并记录 URL（截断到 200 字符），避免页面脚本凭空创建可见原生表面。

---

## 12. 扩展点（留给后续子任务）

| 扩展点 | 位置 | 后续用法 |
|---|---|---|
| `agent_grant` 字段 | `types.rs` / `browser.ts` | read-grant 填充授权投影 |
| `browser://activity` | `events.rs` | 增加常量与 `emit_activity` |
| world eval 通道 | `shim/windows.rs::eval_in_world` | snapshot/act 通过 `__lightrAgent.snapshot/act` 执行 |
| helper 注入位 | `mod.rs` 的 `include_str!("js/helper.js")` | 换成 `js/agent.bundle.js` |
| 弹窗 handler | `surface_child.rs` 的 new-window handler | 用 opener environment 建新 surface 并注册 |
| 命令增量 | `commands.rs` + `lib.rs` | `browser_agent_*` |
| 设置字段 | `BrowserSettings` | 按父基线 §3.5 增量添加 `toolsEnabled`、`defaultAgentGrant`、`snapshotMaxChars`、`evalEnabled`、`evalApprovalOn` |
| 原生视图遮挡 | 前端 | 统一的 `browserOcclusion` 计数，模态框打开时隐藏表面 |
| 平台 shim | `shim/mod.rs` | macOS/Linux 实现同一组函数 |

---

## 13. 测试策略

### 13.1 Rust 单测（`cargo test browser::`）

| 测试 | 断言 |
|---|---|
| `browser::tests::browser_labels_are_absent_from_every_capability` | capabilities 无 `browser-*`、无裸通配符 |
| `browser::tests::tab_labels_carry_the_prefix` | `tab_label("tab-1") == "browser-tab-1"` |
| `browser::policy::tests::normalize_localhost_uses_http` | `localhost:1420` → `http://localhost:1420/` |
| `browser::policy::tests::normalize_loopback_v6_uses_http` | `[::1]:3000` → `http://[::1]:3000/` |
| `browser::policy::tests::normalize_public_host_uses_https` | `example.com/a` → `https://example.com/a` |
| `browser::policy::tests::rejects_file_javascript_data` | 三类均 `browser_bad_address` |
| `browser::policy::tests::allows_only_http_https_about_blank` | 白名单正反例 |
| `browser::policy::tests::origin_is_none_for_about_blank` | opaque origin |
| `browser::types::tests::tab_state_serializes_camel_case` | `canGoBack`、`agentGrant` 等字段名 |
| `browser::types::tests::snap_bounds_to_device_pixels` | scale 1.25 / 1.5 取整，宽高下限 1 |
| `browser::registry::tests::insert_get_remove_roundtrip` | 无 surface 的 record 可增删查 |
| `browser::registry::tests::list_sorted_by_ordinal` | 列表顺序稳定 |
| `browser::commands::tests::settings_roundtrip_and_default` | 缺失 → false；写入后读回 true；损坏 JSON → false |

### 13.2 手工端到端（真实 WebView2）

1. `pnpm dev:tauri`，打开右栏「浏览器」，`http://localhost:<port>` 渲染、滚动、点击、输入。
2. 调宽 260 → 1200 → 260；切页签；折叠/展开右栏；最大化/还原；100% / 125% / 150% 缩放各看一次。
3. 三个标签导航不同地址，切换、关闭、关闭最后一个；确认原生表面消失、应用按钮可点。
4. 主窗口 DevTools 调用 `browser_debug_world_eval` 验证 JSON；再对子页面开 inspector，确认主世界 `typeof __lightrAgent === "undefined"`。
5. 非法地址与不存在标签的错误矩阵。
6. 退出应用，任务管理器确认无遗留 WebView2 子进程。

命令示例（主窗口 DevTools）：

```js
await window.__TAURI_INTERNALS__.invoke('browser_open_tab', { url: 'http://localhost:1420' })
await window.__TAURI_INTERNALS__.invoke('browser_debug_world_eval', {
  tabId: 'tab-1',
  expression: '({ marker: __lightrAgent.marker, ping: __lightrAgent.ping() })',
})
```

### 13.3 构建门禁

- `cd src-tauri && cargo check`
- `cd src-tauri && cargo test browser::`
- `pnpm build`
- `cargo tree -i webview2-com` 只有一个版本

---

## 14. 风险与对策

| 风险 | 表现 | 对策 |
|---|---|---|
| 主线程死锁 | 打开标签时整个应用卡死 | `MAIN_THREAD` 内联；锁内不调 surface；`install_world` 前释放借用；hooks 不持锁；async 命令不占主线程 |
| WebView2 版本差异 | `Runtime.addBinding` 或 `createIsolatedWorld` 返回错误；世界不出现 | 能力探测式安装，任一步失败即关闭标签并返回 `browser_open_failed`；不退化到主世界；上下文表兼容缺失的 destroyed 事件（按 frame 替换） |
| bounds 抖动 | 拖拽时页面边缘 1px 闪动、IPC 洪水 | rAF 合并；0.5px 阈值；设备像素取整；浏览器页签激活时禁用 220ms 过渡；宽高 < 1 时隐藏 |
| capability 误配 | 网页获得 Tauri IPC | 单测守护；禁止裸通配符；review gate 检查 `capabilities/*.json` 无 `browser-` |
| 重入与竞态 | 开标签期间收到 set_bounds/set_visible；关标签时命令仍在途 | 先注册后建 surface；`surface: None` + `last_bounds`；close 先 `take`；bounds/visible/close 幂等；`generation` 防旧回调 |
| 原生视图遮挡 | 应用模态框被页面盖住 | 页签不可见即隐藏；模态框遮挡列为已知限制，后续统一遮挡计数 |
| 关标签后主界面尺寸错乱 | 主 webview 停在旧尺寸 | `hold_resize_hook` 处理 `WM_SIZE`；安装失败记日志并在评审中确认 |
| profile 目录占用 | 第二个应用实例开标签失败 | 返回 `browser_open_failed` 并提示关闭其他实例；不引入单实例锁 |
| DPI 缩放 | 125%/150% 下偏移 | `snap_bounds` + 手工矩阵；坐标统一用 CSS 像素 |
| release devtools 暴露 | 主窗口出现检查器 | `tauri.conf.json` 主窗口 `devtools: false` |
| 退出残留进程 | WebView2 子进程不退出 | `RunEvent::Exit` 调 `browser::shutdown`；手工检查任务管理器 |
| eval 卡住 | 调试命令永不返回 | `oneshot` + 5s 超时；超时 `browser_read_failed` |

---

## 15. 回滚

- Rust：删除 `src-tauri/src/browser/`、`lib.rs` 的 `mod browser;` 与命令注册、`init_main_thread` / `manage` / `shutdown` 调用，移除 `Cargo.toml` 的目标依赖与 `devtools` 特性。
- 前端：删除 `src/views/coding/components/browser/`、`src/types/browser.ts`、`src/services/browserService.ts`、`src/services/browserMock.ts`、`src/stores/browser.ts`、`BrowserSettingsView.vue`；从 `RightPanel.vue` 移除页签分支；从 `workspace.ts` 的 `RightTab` 移除 `'browser'`；从 `CodingWorkspace.vue` 移除 `no-anim` 绑定。
- 设置文件 `browser.json` 可保留，读取方删除后不影响其他功能。
- 既有会话、文件、变更、子任务、MCP、Skills 的存储结构均未改动，回滚不涉及迁移。
