# 调研：codeg 原生浏览器表面

> 供任务 `11-26-browser-surface` 的实现与评审使用。只记录本子任务需要的事实，不复制 codeg 的授权、快照、动作与 MCP 部分。
> 参考仓库：`H:\AI\Light-vibe\codeg`（只读）。

## 1. 结论摘要

- 内嵌页面必须是 **裸 wry 子 webview**（`build_as_child`），不能走 Tauri 的 `Window::add_child`。后者会让工作区窗口不再被 Tauri 视为普通 `WebviewWindow`，`get_webview_window("main")` 失效，进而破坏本仓库大量接收 `tauri::WebviewWindow` 参数的命令。
- 顶层窗口的 `WebviewWindow` 仍是 Tauri 窗口，只把子 webview 交给 wry；子 webview 不安装任何 Tauri 初始化脚本，因此页面没有 `__TAURI_INTERNALS__`、没有任何 IPC。
- 子 webview 只能在主线程创建与操作。codeg 的做法是：主线程 `thread_local!` 保存实例，对外只暴露 `Send + Clone` 的 `ChildHandle`，每次操作 `run_on_main`。
- Windows 的隔离世界完全走 CDP：`Runtime.addBinding` + `Page.addScriptToEvaluateOnNewDocument { worldName }`，宿主用 `Runtime.evaluate { contextId }` 在 `lightr` 世界执行，结果用 JSON 字符串信封回传。

## 2. 本机与版本事实

- 本机：Windows 11 Pro for Workstations（10.0.26300）。
- 已安装 WebView2 Runtime：`143.0.3650.139`（注册表 `HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}` 的 `pv`）。这是开发机基线，不写成硬性最低版本；实现用能力探测。
- `lightr-vibe/src-tauri/Cargo.lock` 已有（tauri 传递依赖）：
  - `tauri 2.12.1`
  - `tauri-runtime-wry 2.12.1`
  - `wry 0.57.0`
  - `webview2-com 0.39.1`
  - `windows 0.62.2`
- 因此本任务新增的 `[target.'cfg(windows)'.dependencies]` 必须声明为 `tauri-runtime-wry = "2.12"`、`webview2-com = "0.39"`、`windows = "0.62"`，让 Cargo 复用锁文件里的同一份 crate。出现第二份 `webview2-com` 或 `windows` 时，`ICoreWebView2` 等类型会被视为不同类型，编译错误通常出现在 `webview2_com::...` 与 `wry` 的交接处。
- codeg 的 `Cargo.toml` 注释确认：`tauri-runtime-wry` 只用来取它的 `wry` 重导出（`tauri_runtime_wry::wry`），并关闭默认特性。
- codeg 为 release 构建的 devtools 添加了 `tauri = { features = ["devtools"] }`；副作用是应用自己的窗口在 release 也会出现检查器，因此需要用窗口配置项 `devtools` 关掉。本仓库 `tauri.conf.json` 的主窗口没有设置该字段。

## 3. 参考文件地图

| codeg 文件 | 本任务对应的关注点 |
|---|---|
| `src-tauri/src/browser/mod.rs` | 标签前缀常量、capability 单测 |
| `src-tauri/src/browser/surface_child.rs` | thread-local、`ChildHandle`、`run_on_main`、`build_as_child`、窗口 resize hook 调用 |
| `src-tauri/src/browser/shim/windows.rs` | CDP 世界安装、上下文表、world eval、导航/历史、devtools |
| `src-tauri/src/browser/registry.rs` | `tabId -> BrowserTab` 唯一锁、`last_bounds`、`visible`、`generation` |
| `src-tauri/src/browser/hooks.rs` | 页面加载/标题 → registry + `browser://state` |
| `src-tauri/src/browser/events.rs` | 事件扇出 |
| `src/components/browser/browser-surface-host.tsx` | 占位元素测量、`ResizeObserver`、可见性 |
| `src-tauri/src/commands/browser.rs` | 命令的 async 形态与参数风格 |

## 4. 线程模型（必须照搬的约束）

`surface_child.rs` 顶部注释与实现给出四条硬约束：

1. `wry::WebView` 不是 `Send`，实例只能放主线程 `thread_local! HashMap<String, wry::WebView>`。
2. `MAIN_THREAD: OnceLock<ThreadId>` 由 `init_main_thread()` 在 Tauri `setup` 中记录；`run_on_main` 判断当前线程，已在主线程则内联执行，否则 `app.run_on_main_thread(...)` + `std::sync::mpsc` 等待。
3. `ChildHandle { tab_id, label, app }` 是 `Send + Clone`；所有方法内部 `run_on_main`。
4. **禁止在持有 registry mutex 时调用 `ChildHandle`**：主线程可能为了完成这次调用去拿同一把锁，形成自锁。正确做法是锁内只做 map 操作、复制出需要的数据，释放后再调用 surface。

`surface.rs` 的注释补充：`BrowserSurface` 是 `Send + Clone` 的句柄枚举，调用方从 registry 里 clone 出来后无锁操作。

## 5. 建 child webview 的关键点

`surface_child.rs::build_child` 的 Windows 分支：

- 每个 profile 一个 `wry::WebContext`，缓存在主线程 `thread_local! WEB_CONTEXTS`：
  `WebContext::new(Some(profile::directory(profile)))`，并以该 context 建 `WebViewBuilder::new_with_web_context(&mut context)`。
- 配置：`.with_id(label)`、`.with_bounds(rect(bounds))`、`.with_visible(...)`、`.with_focused(false)`、`.with_devtools(...)`、`.with_hotkeys_zoom(true)`。
- 窗口事件：`.with_navigation_handler(...)`、`.with_on_page_load_handler(...)`、`.with_document_title_changed_handler(...)`、`.with_new_window_req_handler(...)`。
- 最终 `.build_as_child(owner)`，`owner` 是 Tauri 的 `WebviewWindow`。
- 坐标用 `dpi::Position::Logical(LogicalPosition::new(x, y))` / `dpi::Size::Logical(LogicalSize::new(w, h))`；由 wry 按窗口缩放因子换算物理像素。

## 6. Windows CDP 隔离世界序列

`shim/windows.rs::install_world` 的顺序是经过踩坑后的结论，必须保持：

1. 先订阅 CDP 事件：
   - `Runtime.executionContextCreated`
   - `Runtime.executionContextDestroyed`
   - `Runtime.executionContextsCleared`
   - `Runtime.bindingCalled`
   - `Page.frameNavigated`
2. `Page.getFrameTree` → 记录主 frame id（在 `Runtime.enable` 之前）。
3. `Runtime.enable`、`Page.enable`。
4. `Runtime.addBinding { name: "__lightrSend", executionContextName: "lightr" }`（先绑定）。
5. `Page.addScriptToEvaluateOnNewDocument { source: helper, worldName: "lightr" }`（后注入）。
6. 对已经存在的文档补建世界：`Page.createIsolatedWorld { frameId, worldName }` → 用返回的 `executionContextId` 执行 helper。

顺序理由（codeg 注释）：
- 绑定先于注入：binding 按世界名注册，不需要世界已存在；反过来会让“在消息泵期间提交的文档”有 helper 却没有发送通道。
- 注入只覆盖“之后开始导航”的文档，所以 `about:blank` 初始文档或引擎已接管的文档必须用 `createIsolatedWorld` 补一次。
- 所有 CDP 调用都用 `CallDevToolsProtocolMethodCompletedHandler::wait_for_async_operation` 等待完成（会泵消息循环）；因此调用前必须已经释放 registry 锁与 surface map 的借用。

`install_world` 特意接收 `ICoreWebView2` 而不是 `wry::WebView`：等待完成会泵消息循环，泵期间可能派发关闭标签、打开标签等事件，这些路径会重新访问 surface map；调用方必须先把 webview 从 map 里取出来/释放借用，再进入等待。

## 7. 上下文表与 world eval

- 事件 `executionContextCreated` 中，`context.name === "lightr" && context.auxData.isDefault === false` 的条目进入上下文表：`(session_id, context_id) -> frame_id`。
- 主 frame 的 world 上下文 = `session_id` 为空（页面自身 session）且 `frame_id == main_frame`。
- 同一 frame 只保留一个上下文：插入前 `retain(|_, frame| frame != 当前 frame)`，防止旧文档的 id 复活后指向错误 frame。
- `Runtime.evaluate` 的表达式外面包一层 JSON 信封：

```js
(function () {
  try {
    return JSON.stringify({ ok: true, value: (function () { return (<expression>); })() });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String((e && e.stack) || e) });
  }
})()
```

参数：`{ expression: wrapped, contextId, returnByValue: true }`。
- 返回解析：先取 `result.value`（字符串），再 `serde_json::from_str` 成 `{ ok, value | error }`；`exceptionDetails` 也算失败。
- `eval_in_world` 是**回调式**的：调用方发起 CDP 后立即返回，结果由完成回调送回；不要在主线程上阻塞等待求值结果。

## 8. 主窗口 resize hook（Windows 特有）

`shim/windows.rs::hold_resize_hook` 用 `SetWindowSubclass` 挂到父窗口 HWND，保存**主 webview 的** `ICoreWebView2Controller`，处理：

- `WM_SIZE`（非最小化）：把主 controller 的 bounds 设成整个 client rect，并 `SetWindowPos` 主 webview 的宿主 HWND。作用：关闭浏览器标签后，应用自己的 webview 不会停留在旧尺寸。
- `WM_SETFOCUS | WM_ENTERSIZEMOVE`：把焦点交给主 controller。
- `WM_MOVE | WM_MOVING`：`NotifyParentWindowPositionChanged()`，让 `<select>` 下拉、输入法候选框按新位置摆放。
- `WM_NCDESTROY`：`RemoveWindowSubclass` 并释放保存的 controller 引用。

本任务需要这个 hook：多标签开关是核心功能，关标签后的主界面尺寸错乱属于阻塞级缺陷。安装失败只记日志、不阻止开标签，但要在评审中记录。

## 9. capability 单测

`mod.rs` 的 `#[test] fn browser_labels_are_absent_from_every_capability()`：

- 遍历 `src-tauri/capabilities/*.json`。
- 对每个文件的 `windows` 与 `webviews` 数组：
  - 断言不是裸 `*` / `**`；
  - 断言没有以 `browser-`、`browser-popup-`、`codeg-doc-` 开头的模式。
- 断言至少检查到一个文件，避免目录移动后测试空转。

本任务只需要 `browser-`、`browser-popup-`（为后续弹窗预留）。`webviews` 键必须一起检查：codeg 的独立窗口表面是真实 `WebviewWindow`，它同时带 window label 与 webview label。

## 10. 前端 surface host 的 bounds 同步

`browser-surface-host.tsx` 的可复用结论：

- 占位元素只负责测量，不渲染页面。
- `measure(el)` = `el.getBoundingClientRect()` 取 `{ left, top, width, height }`。
- `sameBounds` 用 `0.5px` 阈值，避免亚像素变化触发 IPC。
- `ResizeObserver` 观察占位元素；`window.resize` 也触发；用 `requestAnimationFrame` 合并同一帧的多次测量（`schedule()`）。codeg 另有 500ms 轮询兜底；本任务不需要轮询，改为 `transitionend` 与显式布局 key。
- 占位元素不可见（宽或高 < 1）时不推 bounds，改为 `set_visible(false)`。
- 卸载时 `set_visible(false)`，把键盘焦点还给应用。

本仓库的右栏有 220ms 宽度过渡（`CodingWorkspace.vue` 的 `.col`）。codeg 没有这种过渡；本任务需要在浏览器页签激活时禁用该过渡（复用/新增 `no-anim` 类），否则过渡期间会连续推几十次 bounds，且最后可能落后一帧。

## 11. 复制与不复制清单

复制（本任务范围内）：

- 线程模型与 `ChildHandle` 结构。
- `build_as_child` + 独立 `WebContext` 的建法。
- CDP 世界安装顺序、上下文表、world eval 信封。
- resize hook。
- capability 单测。
- 前端测量/合并/阈值算法。

不复制（属于后续子任务）：

- `agent.rs` 的 `GrantLevel` / `AgentGrant` / 监听进程身份。
- `snapshot.rs` / `console.rs` / `capture.rs`，以及 vendored Playwright。
- `act.rs` / `eval.rs` / `confirm.rs`。
- `browser-agent/` esbuild 包与 `agent.bundle.js`。
- MCP 工具 schema、伴生二进制、`mcp_servers_for` 注入。
- 弹窗（`window.open`）接管：本任务统一 `NewWindowResponse::Deny` 并记日志，扩展点保留。

## 12. 实现期需要盯的日志与命令

- `cargo tree -i webview2-com`：应只有一个 `0.39.x`。
- `cargo check` 时关注 `tauri-runtime-wry` 与 `webview2-com` 的 trait/type 不匹配错误。
- 运行时日志前缀建议 `[browser]`：
  - `world installed: tab=... context=...`
  - `world install failed: ...`
  - `resize hook not held: ...`
  - `world eval timed out: tab=...`
- 手工验证 CDP：在主窗口 DevTools 里对子页面开 inspector，控制台确认主世界 `typeof __lightrAgent === 'undefined'`。
