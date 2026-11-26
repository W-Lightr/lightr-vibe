# Implementation Plan：内嵌浏览器表面

## Preconditions

- 本计划在用户批准前保持 `planning`；批准后按 Phase 0 → Phase 4 顺序执行。
- 只在 Windows 上交付并验证；macOS/Linux 不编译 `browser` 模块。
- 不修改父任务 `11-26-builtin-browser-agent` 的任何文档。
- 不新增 npm 运行时依赖；Rust 只新增 `Cargo.toml` 中列出的三个 Windows 目标依赖，并复用 `Cargo.lock` 已解析的版本。
- 不动既有会话、文件、变更、子任务、MCP、Skills 的数据结构与命令签名；`RightTab` 只增加成员。
- 工作从干净或已保存的 worktree 开始；不得回滚用户未提交的改动。
- 实现前先读：`research/codeg-surface-notes.md`、`design.md`、`.trellis/spec/frontend/tauri-bridge.md`。

---

## Phase 0 — 依赖、模块骨架与契约守护

### 工作

1. `src-tauri/Cargo.toml`
   - `tauri = { version = "2", features = ["devtools"] }`。
   - 新增 `[target.'cfg(windows)'.dependencies]`：`tauri-runtime-wry = { version = "2.12", default-features = false }`、`webview2-com = "0.39"`、`windows = { version = "0.62", features = [...] }`（见 `design.md` §3）。
2. `src-tauri/tauri.conf.json`：主窗口增加 `"devtools": false`。
3. `src-tauri/src/browser/mod.rs`
   - `TAB_LABEL_PREFIX`、`tab_label()`。
   - `init_main_thread()`（记录主线程 id）。
   - `#[cfg(test)] mod tests`：capability 断言与标签前缀断言。
   - `WORLD_NAME` / `BINDING_NAME` 在 Phase 1 与 `shim/windows.rs` 一起加入，避免本阶段出现未使用常量。
4. `types.rs`：`TabKind`、`Bounds`、`GrantLevel`、`AgentGrant`、`ListenerIdentity`、`BrowserTabState`、`BrowserSettings`、`BrowserCommandError`、`BrowserStatePayload`、`snap_bounds()`、`origin_of()` 与单测。
5. `policy.rs`：`normalize_address()`、`navigation_allowed()`、`subframe_navigation_allowed()` 与单测。
6. `profile.rs`：`DEFAULT_PROFILE_ID`、`directory(id)`（`create_dir_all`）、profile 合法性校验；单测只测路径拼接与非法 id 拒绝，不碰真实目录。
7. `registry.rs`：`BrowserRegistry`、`BrowserTab { state, last_bounds, visible, ordinal, generation }` 与 map 级方法。`surface: Option<BrowserSurface>` 字段在 Phase 1 随 `surface.rs` 一起加入，本阶段不引用 `BrowserSurface`，保证每个阶段都能独立编译。
8. `events.rs`：`STATE_EVENT`、`BrowserStatePayload`、`emit_state`。
9. `src-tauri/src/lib.rs`
   - `#[cfg(target_os = "windows")] mod browser;`
   - `.setup` 中 `browser::init_main_thread()` 与 `app.manage(browser::registry::BrowserRegistry::default())`。
   - `shutdown()` 与 `RunEvent::Exit` 的接线在 Phase 1 加入（此时还没有 surface 可清理）。
10. 本阶段不创建 `surface.rs`、`surface_child.rs`、`shim/`、`hooks.rs`、`commands.rs`；它们与 `ChildHandle` / CDP / 命令一起在 Phase 1 创建，避免出现不可编译或未使用的半成品。

### 验证

```powershell
cd src-tauri
cargo check
cargo test browser:: -- --nocapture
cargo tree -i webview2-com
cargo tree -i windows
cd ..
pnpm build
```

- `cargo tree -i webview2-com` 与 `cargo tree -i windows` 各只应出现一个版本（0.39.x / 0.62.x）。
- `pnpm build` 此时不应有任何前端改动带来的失败。

### Review Gate 0

- capability 单测确实读到 `capabilities/default.json` 与 `settings.json`（断言 `checked >= 1`）。
- `BrowserTabState` 序列化测试输出 `canGoBack`、`canGoForward`、`agentGrant`。
- `normalize_address("localhost:1420")` 得到 `http://localhost:1420/`，没有被当成 scheme。
- `Cargo.toml` 的版本与 `Cargo.lock` 一致，没有引入第二份 `webview2-com` / `windows`。

### 回滚点

删掉 `src-tauri/src/browser/`、`lib.rs` 的模块与 setup 两行、`Cargo.toml` 的目标依赖与 `devtools` 特性、`tauri.conf.json` 的 `devtools` 字段。Phase 0 不改前端。

---

## Phase 1 — 原生表面、CDP 隔离世界与命令

### 工作

1. `surface_child.rs`
   - `SURFACES` thread-local、`MAIN_THREAD`、`run_on_main`、`ChildError`。
   - `WEB_CONTEXTS` thread-local：`HashMap<String, tauri_runtime_wry::wry::WebContext>`。
   - `ChildHandle` 与全部方法（`load_url`、`reload`、`set_bounds`、`set_visible`、`go_back`、`go_forward`、`stop`、`current_url`、`can_go_back`、`can_go_forward`、`open_devtools`、`eval_in_world`、`drop_surface`）。
   - `create()`：`WebViewBuilder::new_with_web_context` + `.with_id(label)` + `.with_bounds` + `.with_visible(false)` + `.with_focused(false)` + `.with_devtools(true)` + `.with_hotkeys_zoom(true)` + 三个 handler + `.build_as_child(owner)`。
   - `HOOKED` thread-local + 首次开标签调用 `shim::windows::hold_resize_hook(owner)`。
   - `shutdown()`：主线程遍历 registry，逐个 `drop_surface`；在 `lib.rs` 的 `RunEvent::Exit` 中接在 `acp::shutdown()` 之后。
2. `shim/mod.rs`、`shim/windows.rs`
   - `engine_webview`、`install_world`、`eval_in_world`（回调式）、`STATES`（指针键）、上下文事件处理、`Page.getFrameTree` / `Runtime.enable` / `Page.enable` / `Runtime.addBinding` / `Page.addScriptToEvaluateOnNewDocument` / `Page.createIsolatedWorld`。
   - 历史与 URL：`Source`、`GoBack`、`GoForward`、`Stop`、`CanGoBack`、`CanGoForward`。
   - `open_devtools`。
   - `hold_resize_hook` 与子类化过程（`WM_SIZE`、`WM_SETFOCUS`、`WM_ENTERSIZEMOVE`、`WM_MOVE`、`WM_MOVING`、`WM_NCDESTROY`）。
   - `call_and_wait` / `call_async` / `subscribe` 三个 CDP 辅助函数。
3. `js/helper.js`：最小 `__lightrAgent`，`include_str!` 进 `mod.rs` 或 `surface_child.rs`（只选一处）。
4. `surface.rs`：`enum BrowserSurface { Child(ChildHandle) }`，方法转发；`From<ChildError>`。
5. `registry.rs`：补 `surface: Option<BrowserSurface>`、`set_surface`、`clear_surface`、`take`。
6. `hooks.rs`
   - navigation handler：`policy::navigation_allowed` 拒绝并记录。
   - page load handler：Started/Finished 更新 `loading`、`url`，释放锁后刷新 `can_go_back/forward`，emit。
   - title handler：更新 title，emit。
7. `commands.rs`
   - 实现 `browser_open_tab`、`browser_close`、`browser_set_bounds`、`browser_set_visible`、`browser_navigate`、`browser_reload`、`browser_stop`、`browser_go_back`、`browser_go_forward`、`browser_list_tabs`、`browser_get_state`、`browser_open_devtools`、`browser_debug_world_eval`。
   - 打开流程严格按 `design.md` §5.3；关闭流程按 §5.4。
   - `browser_set_bounds` 额外接收注入的 `window: WebviewWindow`，用 `window.scale_factor()` 调 `snap_bounds`，再 `run_on_main` 应用；surface 尚不存在时只更新 `last_bounds`。
8. `lib.rs` 注册 13 个命令（含 debug eval；settings 命令在 Phase 3）。
9. 测试基础设施（计划外、Windows 必需）：wry 静态导入 comctl32 v6 的
   `SetWindowSubclass` 等符号，lib 单元测试的 exe 没有 App manifest 会在加载
   阶段报 `STATUS_ENTRYPOINT_NOT_FOUND`。Cargo 没有给 lib 单测单独传链接参数的
   指令，全局 `/MANIFEST:EMBED` 会与 bin 的 `resource.lib` 冲突（CVT1100），
   因此加外部 manifest 方案：
   - `src-tauri/tests.manifest`：Common-Controls v6 依赖（与 tauri-build 默认
     manifest 内容一致）。
   - `src-tauri/scripts/cargo-test-runner.ps1`：Cargo runner，运行前给
     `target/<profile>/deps` 下的测试 exe 写 `<exe>.manifest`（加载器等价读取）。
   - 仓库根 `.cargo/config.toml`：`[env]` 用 `relative = true` 给出脚本绝对路径，
     `runner` 在根目录与 `src-tauri` 目录运行 cargo 时都生效。

### 验证

```powershell
cd src-tauri
cargo check
cargo test browser:: -- --nocapture
cd ..
pnpm dev:tauri
```

主窗口 DevTools（`Ctrl+Shift+I`，开发构建可用）手工验证：

```js
const tab = await window.__TAURI_INTERNALS__.invoke('browser_open_tab', { url: 'http://localhost:1420' })
await window.__TAURI_INTERNALS__.invoke('browser_set_bounds', { tabId: tab.id, bounds: { x: 900, y: 80, width: 500, height: 700 }, zoom: null })
await window.__TAURI_INTERNALS__.invoke('browser_set_visible', { tabId: tab.id, visible: true })
const s = await window.__TAURI_INTERNALS__.invoke('browser_get_state', { tabId: tab.id })
await window.__TAURI_INTERNALS__.invoke('browser_debug_world_eval', {
  tabId: tab.id,
  expression: '({ marker: __lightrAgent.marker, ping: __lightrAgent.ping() })',
})
await window.__TAURI_INTERNALS__.invoke('browser_open_devtools', { tabId: tab.id })
```

- 子页面 inspector 控制台：`typeof __lightrAgent`、`typeof __lightrSend`、`typeof window.__TAURI_INTERNALS__` 均为 `"undefined"`。
- 打开后 `browser_set_bounds` 的位置与主窗口 DOM 对齐；关闭标签后主界面不出现尺寸错乱。
- 用 `file:` / `javascript:` / `data:` 地址调用 `browser_navigate`，返回 `browser_bad_address`。

实现记录：以上命令已通过主 webview 的 CDP 端点自动化跑通（dev 运行时设置
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`）。结果：
`browser_open_tab` 返回 `tab-1`（kind=page、url/origin 正确）；`set_bounds` /
`set_visible` 成功；`get_state` 得到 `title = "Lightr Vibe"`、`loading = false`；
隔离世界里 `__lightrAgent.marker = "lightr"`、`ping` 返回 `"pong"`、`typeof
__lightrSend === "function"`、`typeof window.__TAURI_INTERNALS__ === "undefined"`；
`javascript:` 地址返回 `browser_bad_address`；`open_devtools` 成功；`browser_close`
两次调用都幂等成功，`browser_list_tabs` 变空，随后 `get_state` 返回
`browser_no_such_tab`。`cargo test --lib` 全量 222 个测试通过。

### Review Gate 1

- 全仓搜索 `registry` 的 `.lock()` 调用，确认每个锁 guard 在调用 `surface` / `run_on_main` / `emit_state` 前已释放。
- `install_world` 的调用点没有持锁，且签名接收 `ICoreWebView2` 而不是 `wry::WebView`。
- `eval_in_world` 不在主线程上阻塞等待结果；`browser_debug_world_eval` 有 5s 超时。
- `drop_surface` 同时清理 `SURFACES` 与 `shim::windows::STATES`。
- 世界安装失败路径会移除 registry 记录并返回 `browser_open_failed`。
- `window.open` 被拒绝且日志有 URL 截断。

### 回滚点

删除 `surface_child.rs`、`surface.rs`、`shim/`、`hooks.rs`、`commands.rs`、`js/helper.js`，回退 `registry.rs` 的 surface 字段与 `lib.rs` 的命令注册。Phase 0 的类型与测试保留。

---

## Phase 2 — 前端右栏浏览器页签

### 工作

1. `src/types/browser.ts`：与 `types.rs` 逐字段对应；事件常量 `BROWSER_STATE_EVENT = 'browser://state'`。
2. `src/services/browserMock.ts`
   - 内存 `tabs`、单调 id、`open/close/navigate/reload/stop/back/forward/list/get`。
   - `navigate` 后异步 emit 一个 `loading: false` 的状态；不做真实网络。
   - `getSettings/setSettings` 用模块变量。
3. `src/services/browserService.ts`：唯一 `invoke` 入口；`isTauri()` 分支；`onState` 用 `listen` 返回卸载函数；mock 分支调用 `browserMock`。
4. `src/stores/browser.ts`：按 `design.md` §9.2 实现；模块级 `initPromise` 防重复订阅。
5. 组件：
   - `browser/BrowserTabStrip.vue`：标签、标题回退、关闭、新建。
   - `browser/BrowserToolbar.vue`：后退/前进/刷新/停止、地址栏；输入框在聚焦期间不被事件回写覆盖。
   - `browser/BrowserSurfaceHost.vue`：占位、rAF 合并、0.5px 阈值、`ResizeObserver`、`window.resize`、`rightWidth` watch、`transitionend`、卸载隐藏、mock 分支。
   - `browser/BrowserPanel.vue`：组合三者；首次进入自动开 blank 标签；错误行。
6. `workspace.ts`：`RightTab` 增加 `'browser'`。
7. `RightPanel.vue`：浏览器页签、`initialize()`、fallback。
8. `CodingWorkspace.vue`：`browserActive` + `no-anim` 类；`<style>` 增加 `.no-anim .col { transition: none; }`。

### 验证

```powershell
pnpm build
pnpm dev:tauri
```

手工矩阵：

| 场景 | 期望 |
|---|---|
| 首次进入浏览器页签 | 自动出现一个 blank 标签，地址栏为空，页面区域空白 |
| 输入 `localhost:1420` 回车 | 导航到 `http://localhost:1420/`，标题/加载状态更新 |
| 多标签 | 3 个标签独立历史；切换时地址栏与页面一致 |
| 调整右栏宽度 | 页面跟随；松手后无 1px 偏移 |
| 切换页签/折叠右栏 | 原生表面隐藏；应用按钮可点击；键盘回到应用 |
| 重新打开浏览器页签 | 原标签仍在，页面重新显示，不重新加载 |
| 浏览器模式（`pnpm dev`） | 显示 mock 页面框与提示，不调用 invoke |

实现记录：前端文件与 `design.md` §9 的偏差已在代码注释中说明——
`browser_set_bounds` 只在标签已可见时应用边界，因此 host 的顺序改为
`set_visible(true) → set_bounds`；右栏折叠期间占位元素仍保持满宽，host 额外
监听 `inspectorVisible` / `leftWidth` / `sidebarVisible` 显式隐藏与重测。
`pnpm build`（`vue-tsc --noEmit && vite build`）通过。

### Review Gate 2

- 组件与 store 不出现 `invoke(`；只有 `browserService.ts` 调用。
- `onState` 只订阅一次；HMR 重挂不会叠加监听。
- 切换标签时先隐藏旧标签，再设置新活动标签。
- 占位元素宽/高 < 1 时不推 bounds。
- 右栏过渡在浏览器激活时被禁用。
- `BrowserPanel` 卸载后无残留 `ResizeObserver` / `resize` 监听。

### 回滚点

删除 `src/views/coding/components/browser/`、`src/types/browser.ts`、两个 service、`src/stores/browser.ts`；回退 `RightPanel.vue`、`workspace.ts`、`CodingWorkspace.vue`。后端命令保留不影响构建。

---

## Phase 3 — 设置开关与设置页

### 工作

1. `commands.rs`
   - `read_settings_at` / `write_settings_at` / `browser_settings_get` / `browser_settings_set`。
   - 路径用 `crate::engine::app_namespace_dir()?.join("browser.json")`；原子写（tmp + rename）。
   - 单测：缺失 → `enabled: false`；写入 `true` 后读回；损坏 JSON → 默认值。
2. `lib.rs` 注册两个设置命令。
3. `SettingsMenu.vue`：`browser` 条目 `enabled: true`。
4. `SettingsView.vue`：`<BrowserSettingsView v-else-if="activeSection === 'browser'" />`。
5. `BrowserSettingsView.vue`：`NSwitch` + 风险说明 + 当前状态；调用 `browserStore.initialize()` / `setEnabled()`。
6. `RightPanel.vue`：页签显隐与 fallback 使用 `browser.enabled`；`BrowserPanel` 渲染条件双保险。
7. `browserStore.setEnabled(false)`：对所有标签 `setVisible(false)`，保留标签与 `activeTabId`（整体隐藏）。

### 验证

```powershell
cd src-tauri
cargo test browser::commands::tests::settings_roundtrip_and_default
cargo check
cd ..
pnpm build
pnpm dev:tauri
```

手工：

- 全新启动：设置 → 浏览器，开关为关；右栏无浏览器页签。
- 打开开关：右栏出现「浏览器」，无需重启。
- 关闭开关：右栏页签消失；若停在浏览器页签，回落到「文件」；再次开启，原标签仍在。
- 检查 `%USERPROFILE%\.lightr-vibe\lightr-vibe\browser.json` 内容为 `{"enabled": true}`，且 `settings.json` 的 `defaultEngineId` 未被改写。
- 手动写入损坏 JSON 后启动：开关为关，应用不崩溃。

实现记录：设置窗口与工作区是两个 webview、两个 Pinia 实例，只写文件不足以让
右栏即时响应。因此 `browser_settings_set` 写盘后由 Rust 广播
`browser://settings`，前端 store 在模块级 `initialize()` 中与 `browser://state`
一起只订阅一次。实测：设置页开启后右栏「浏览器」页签立即出现；关闭后页签消失、
当前页签回落「文件」；再次开启原标签仍在且未重新加载；`browser.json` 为
`{"enabled": true}`，`settings.json` 的 `defaultEngineId` 保持 `open_code`。
损坏 JSON 的回落由 `settings_roundtrip_and_default` 单测覆盖。

### Review Gate 3

- 默认关闭；读取失败不 panic。
- 设置写入不触碰 `settings.json`，`delegation-settings.json`、`mcp.json` 不受影响。
- 关闭开关不会销毁标签，也不会让页面继续覆盖 UI。
- 设置页的开关与右栏页签显隐是同一状态源（store），没有双份布尔。

### 回滚点

删除设置命令与 `BrowserSettingsView.vue`，回退 `SettingsMenu.vue` / `SettingsView.vue` / `RightPanel.vue` 的 gating。`browser.json` 保留无副作用。

---

## Phase 4 — 加固、验收与文档

### 工作

1. 错误矩阵补齐：不存在的标签、非法地址、被拦截导航、世界安装失败、profile 非法、owner 非主窗口。
2. 幂等矩阵：`browser_close` / `browser_set_bounds` / `browser_set_visible` 对不存在标签成功。
3. DPI 与布局：100% / 125% / 150%；最大化/还原；多显示器（若可用）。
4. 退出清理：打开两个标签后退出，任务管理器确认无 `msedgewebview2.exe` 残留。
5. 回归：会话、文件、变更、子任务、MCP、Skills 页面各走一遍。
6. 文档：在本任务 `task.json` 的 `notes` 记录实测 WebView2 版本、DPI 结果、遗留限制（弹窗、favicon、模态框遮挡）。

### 验证

```powershell
cd src-tauri
cargo test browser:: -- --nocapture
cargo check
cargo tree -i webview2-com
cd ..
pnpm build
```

手工端到端按 `design.md` §13.2 的 6 组场景执行，并在任务记录中勾选 PRD 的全部 Acceptance Criteria。

实现记录（通过主窗口 CDP 驱动真实 UI，WebView2 143.0.3650.139）：

- 开关：默认关闭无页签 → 设置页开启后立即出现 → 关闭后消失并回落「文件」→
  再次开启原标签仍在、未重新加载。设置窗口读到持久化的开启状态。
- 多标签：连续 3 个标签、活动标签切换后地址栏与页面一致；逐个关闭活动标签后
  活动标签切到相邻项；最后一个关闭显示「还没有标签」空状态且工具栏/表面宿主卸载。
- 布局：DPI 125%（`devicePixelRatio=1.25`）。右栏 260px → 759px → 260px 拖拽，
  折叠（列宽 0）与展开、最大化 1536x816 / 还原 1440x882，占位矩形均满足
  `x + width = innerWidth`；折叠时 `x` 移到窗口外，由 `inspectorVisible` 监听隐藏表面。
- 退出：3 个标签 + 主窗口 + 设置窗口正常关闭后，本应用相关
  `msedgewebview2.exe` 由 14 个降为 0，`lightr-vibe.exe` 为 0。
- 回归：变更页签（Monaco diff）、文件树（真实文件夹 30+ 条目）、详情页签、
  设置页 MCP 与 Skills 均正常渲染。
- 地址策略修复后的回归（check 后复测）：`localhost:1420` 仍补 `http://` 并加载；
  `example.com` 补 `https://` 且渲染出 Example Domain；`javascript:alert(1)` 被拒绝，
  错误行显示「地址无效或不被允许」，地址栏回写原 URL。
- 未自动化并留待人工确认：子页面主世界无 `__lightrAgent` / `__lightrSend` /
  `__TAURI_INTERNALS__`（子 webview 独立 WebContext，不挂在主窗口 9222 上），
  以及切走页签后原生表面不再遮挡应用按钮（物理点击被其他前台窗口阻挡）。
  100% / 150% DPI 未实机切换，取整由 `snap_bounds` 单测覆盖。

### Review Gate 4（最终门禁）

- [x] PRD 的 11 条 Acceptance Criteria 全部有实测记录（2 条留人工确认，见上方实现记录）。
- [x] `cargo test browser::` 全绿（25 passed）。
- [x] `pnpm build`、`cargo check` 通过（exit 0）。
- [x] `cargo tree -i webview2-com` 只有一个版本（0.39.1）；`windows` 只有 0.62.2。
- [x] `rg "browser-|browser-popup-" src-tauri/capabilities/` 无命中。
- [ ] 页面主世界 `__lightrAgent` / `__lightrSend` / `__TAURI_INTERNALS__` 均不存在（需子页面 DevTools 人工确认；注入只发生在 `worldName: "lightr"`）。
- [x] 关标签后主界面尺寸正确，退出无残留 WebView2 进程（14 → 0）。
- [x] 关闭 `browser.enabled` 后既有功能无回归（变更、文件树、详情、MCP、Skills）。

### 非阻断遗留（移交给后续子任务）

check 复审确认不影响本批验收，未在本轮修改：

- `browser_navigate` 先发状态事件再导航；导航失败时 UI 会短暂显示目标 URL 后回写。
- 导航之外的表面操作失败复用 `browser_open_failed` slug，错误文案区分度不足。
- `browser_set_visible(true)` 不重新应用 `last_bounds`，依赖前端先 visible 再 bounds 的顺序。
- 设置写盘失败也返回 `browser_open_failed`，设置页文案不够精确。

### 回滚点

功能级回滚：按 Phase 0–3 的回滚点逐层删除。由于没有数据迁移，回滚不需要恢复步骤；`browser.json` 与 `browser-profile/` 可保留或手动删除。

---

## 风险检查点

| 检查点 | 风险 | 停止条件 |
|---|---|---|
| Phase 0 | 版本不一致导致类型冲突 | `cargo tree` 出现第二份 `webview2-com` / `windows` 时停止，调整版本后再继续 |
| Phase 1 | 主线程死锁 | 打开标签后应用卡死超过 5s，或 `install_world` 调用点被发现持锁，立即停止并复查锁纪律 |
| Phase 1 | 世界安装失败无降级 | 不允许“先在主世界跑起来”的临时方案；必须修好或关闭标签 |
| Phase 2 | 原生表面遮挡/残留 | 切换页签后应用按钮不可点，或关闭后表面仍可见，停止并修可见性时序 |
| Phase 2 | bounds 抖动 | 拖拽或过渡后偏移 > 1 设备像素，停止并调整取整/过渡策略 |
| Phase 3 | settings 写坏引擎设置 | 发现 `settings.json` 的 `defaultEngineId` 被改写，立即回退为独立文件写法并补测试 |
| Phase 4 | 退出残留进程 | 关闭应用后仍有本应用相关 `msedgewebview2.exe`，停止并补 `shutdown` |

---

## Final Quality Gate

- [x] `pnpm build`
- [x] `cd src-tauri && cargo check`
- [x] `cd src-tauri && cargo test browser::`
- [x] `cargo tree -i webview2-com` 单版本
- [x] `rg "browser-|browser-popup-" src-tauri/capabilities/` 无命中
- [x] 右栏调宽/切页签/折叠/窗口缩放手工矩阵通过（125% DPI）
- [x] 隔离世界 JSON eval 验证通过；主世界不可见性待子页面 DevTools 人工确认
- [x] 开关开/关双向验证通过，既有功能无回归
- [x] 退出无残留 WebView2 进程
