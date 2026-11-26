# 内嵌浏览器表面

## Goal

在 lightr-vibe 的编码工作区右栏增加一个**人能正常使用**的内嵌浏览器：页面由 Rust 直接持有的原生 WebView2 子 webview 渲染，位置与尺寸跟随右栏占位元素；同一子 webview 内安装一个隔离世界，宿主能在该世界执行脚本并拿到 JSON 结果，而页面主世界看不到宿主注入的对象。

本任务只交付「表面 + 导航 + 隔离世界通道 + 右栏 UI + 开关」。快照、授权、动作、任意代码执行（`browser_eval`）与 MCP 工具都不在本任务内。

## Confirmed Facts

- 应用为 Tauri 2.12 + Vue 3；`src-tauri/src/lib.rs` 以 `tauri::generate_handler!` 注册全部命令，`setup` 中已有 `automation::engine::boot_engine`。
- 编码工作区是三栏结构（`src/views/coding/CodingWorkspace.vue`）：右栏由 `workspace.inspectorVisible` 控制显隐，宽度 `workspace.rightWidth` 可在 260–1600px 之间拖拽；右栏列有 220ms 的宽度过渡。
- 右栏页签类型在 `src/stores/workspace.ts` 定义为 `RightTab = 'files' | 'changes' | 'detail' | 'subtasks'`，`RightPanel.vue` 按该类型渲染。
- `src-tauri/capabilities/` 只有 `default.json`（主窗口）与 `settings.json`（设置窗口），均不含浏览器相关标签。
- 本机 Windows 11，WebView2 Runtime 版本 143.0.3650.139；`Cargo.lock` 已有 `tauri-runtime-wry 2.12.1`、`wry 0.57.0`、`webview2-com 0.39.1`、`windows 0.62.2`（tauri 的传递依赖）。
- 参考实现 codeg 已确认：裸 wry `build_as_child` + 主线程 thread-local + `ChildHandle`；Windows 隔离世界走 CDP；capability 单测遍历 `windows`/`webviews`。
- 前端没有 vitest/jest 等测试运行器；现有验证手段是 `pnpm build`（`vue-tsc --noEmit && vite build`）加手工端到端。

## In Scope

1. `src-tauri/src/browser/` 模块骨架：`mod.rs`、`types.rs`、`registry.rs`、`surface.rs`、`surface_child.rs`、`shim/mod.rs`、`shim/windows.rs`、`hooks.rs`、`events.rs`、`policy.rs`、`profile.rs`、`commands.rs`，以及最小世界脚本 `js/helper.js`。
2. Windows 目标依赖：`tauri-runtime-wry`、`webview2-com`、`windows`，用 `WebViewBuilder::build_as_child` 构建子 webview；主线程句柄、`run_on_main`、`init_main_thread`。
3. 隔离世界：`Runtime.addBinding` + `Page.addScriptToEvaluateOnNewDocument { worldName: "lightr" }` + `Runtime.executionContextCreated` 上下文表 + `Runtime.evaluate { contextId }`，返回 JSON 结果。
4. Tauri 命令：`browser_open_tab`、`browser_close`、`browser_set_bounds`、`browser_set_visible`、`browser_navigate`、`browser_reload`、`browser_stop`、`browser_go_back`、`browser_go_forward`、`browser_list_tabs`、`browser_get_state`、`browser_open_devtools`，以及设置读写 `browser_settings_get` / `browser_settings_set`；事件 `browser://state`。
5. 前端：右栏新增「浏览器」页签；`BrowserPanel` / `BrowserToolbar` / `BrowserTabStrip` / `BrowserSurfaceHost`；`src/types/browser.ts`、`src/services/browserService.ts`、`src/services/browserMock.ts`、`src/stores/browser.ts`；`ResizeObserver` + `getBoundingClientRect()` 驱动 bounds。
6. 设置开关 `browser.enabled`：默认关闭，持久化到应用命名空间；设置页新增「浏览器」分区说明与开关。
7. Capability 安全单测：任何 capabilities 文件的 `windows`/`webviews` 都不得出现 `browser-` 前缀，也不得有裸通配符。

## Out of Scope

- aria 快照、console 读取、截图、元素 ref / generation —— 属于 `11-26-browser-read-grant`。
- 授权模型（`None/Read/Control`）、`browser_agent_*` 命令、活动留痕 —— 属于 `11-26-browser-read-grant` 与 `11-26-browser-act-eval`。
- 点击/输入/按键/选择等动作，`browser_eval`，逐条确认 —— 属于 `11-26-browser-act-eval`。
- 伴生 MCP、工具 schema、`mcp_servers_for` 注入 —— 属于后续子任务。
- `window.open` / `target=_blank` 接管为新标签：本任务统一拒绝并记日志，扩展点在 `surface_child.rs` 的 new-window handler 中保留。
- 标签与会话持久化、应用重启后恢复标签、favicon 抓取、下载管理、密码管理、书签、扩展。
- macOS / Linux 原生表面；本任务只在 `shim/` 边界留出位置，Windows 之外的平台不编译 `browser` 模块。
- 页面内覆盖层（如应用自己的模态框）与原生 webview 的遮挡治理。

## Requirements

### R1 — 原生子 webview 与布局跟随

页面由一个 Rust 持有的原生子 webview 渲染，不使用 iframe、不使用 Tauri `Window::add_child`。位置与尺寸由前端占位元素的 `getBoundingClientRect()` 决定，经 `ResizeObserver`、`window.resize` 与布局变化触发同步。右栏调宽、切换页签、折叠右栏、窗口缩放/最大化时不得出现持续错位；子 webview 在浏览器页签不可见时必须隐藏，不得覆盖应用 UI 或抢走键盘焦点。

### R2 — 多标签与基础导航

用户可以在浏览器页签内新建、切换、关闭多个标签；地址栏输入地址后按 Enter 导航；前进、后退、刷新、停止可用；标题随页面变化更新；加载中状态可见。每个标签拥有独立的页面历史。

### R3 — 隔离世界与 world-scoped eval

每个子 webview 在页面加载前安装名为 `lightr` 的隔离世界：注册绑定 `__lightrSend`，注入最小脚本 `__lightrAgent`。宿主能在主 frame 的 `lightr` 世界执行表达式并把结果解析为 JSON；页面主世界看不到 `__lightrAgent` 与 `__lightrSend`。世界安装失败时不得退化为在页面主世界执行脚本。

### R4 — 页面无宿主 IPC

子 webview 不是 Tauri webview：页面内 `window.__TAURI_INTERNALS__` 不存在，任何 Tauri 命令不可达。任何 capabilities 的 `windows`/`webviews` 不得包含 `browser-` / `browser-popup-` 前缀，也不得包含裸 `*` / `**`；该约束由 Rust 单测守护。

### R5 — 命令与事件契约

命令名、参数名（camelCase）、返回类型必须与 `design.md` 的命令表一致。所有列表/状态返回值使用 camelCase serde；错误返回结构化 `{ slug, message }`，slug 只使用父任务固定的拒绝词表。`browser://state` 在打开、页面加载开始/结束、标题变化、URL 变化时发送 `{ tab: BrowserTabState }`。

### R6 — 地址与 scheme 策略

只允许 `http:`、`https:`、`about:blank`。`file:`、`javascript:`、`data:`、`blob:` 等一律拒绝，返回 `browser_bad_address`；地址栏输入的裸主机名按规则补全 scheme：`localhost` / `127.0.0.1` / `[::1]` 补 `http://`，其余补 `https://`。导航处理器对页面发起的越界跳转同样拒绝。

### R7 — 独立 profile

每个浏览器标签使用独立于主窗口的 WebView2 User Data Folder，位于应用命名空间内（`~/.lightr-vibe/lightr-vibe/browser-profile/default/`），不共享主窗口 cookie 与应用存储。

### R8 — 可开关、可诊断、可移除

设置开关 `browser.enabled` 默认 `false`，关闭时右栏不显示「浏览器」页签；开启后无需重启即可使用。命令失败必须有可读的 slug + message，UI 显示一行错误而不是静默。删除 `src-tauri/src/browser/`、前端浏览器组件与 `RightTab` 的 `'browser'` 成员后，既有会话、文件、变更、子任务、MCP 功能不受影响。

## Acceptance Criteria

- [ ] `browser.enabled` 默认为 `false` 时，右栏没有「浏览器」页签；在设置中开启后，右栏出现「浏览器」页签，无需重启；关闭后页签消失，若当前停留在该页签则回落到「文件」。
- [ ] 打开 `http://localhost:<port>`（本地 dev server）后页面正常渲染、可滚动、可点击、可输入；地址栏显示最终 URL，标题更新，加载中状态先出现后消失。
- [ ] 连续新建 3 个标签，分别导航到不同地址，切换标签时页面内容与地址栏一致；关闭活动标签后活动标签切到相邻标签，页面消失；关闭最后一个标签后显示空状态且不残留原生表面。
- [ ] 右栏从 260px 拖到 1200px、再拖回、切换页签、折叠/展开右栏、最大化/还原窗口后，页面始终贴合占位区域；浏览器页签切走后子 webview 不再覆盖应用 UI，应用按钮可点击。
- [ ] 在开发构建中调用 `browser_debug_world_eval(tabId, "({ marker: __lightrAgent.marker, ping: __lightrAgent.ping() })")` 得到 `{ ok: true, value: { marker: "lightr", ping: "pong" } }`。
- [ ] 在同一页面的 DevTools 控制台执行 `typeof __lightrAgent`、`typeof __lightrSend`、`typeof window.__TAURI_INTERNALS__`，三者均为 `"undefined"`。
- [ ] `browser_navigate` 传入 `file:///C:/Windows/win.ini`、`javascript:alert(1)`、`data:text/html,<h1>x</h1>` 均返回 slug `browser_bad_address`，页面 URL 不变；传入 `localhost:1420` 会导航到 `http://localhost:1420`。
- [ ] 对不存在的 `tabId` 调用 `browser_navigate` / `browser_get_state` / `browser_open_devtools` 返回 slug `browser_no_such_tab`；`browser_close`、`browser_set_bounds`、`browser_set_visible` 对不存在的标签不报错（幂等），用于关闭竞态。
- [ ] `cargo test browser::` 通过，至少包含 capability 断言、地址补全/白名单、bounds 像素取整、settings 读写、`BrowserTabState` camelCase 序列化。
- [ ] `pnpm build` 与 `cd src-tauri && cargo check` 通过；既有会话、文件树、变更、子任务、MCP、Skills 页面无回归。
- [ ] 打开两个标签后退出应用，进程正常结束，任务管理器中无遗留的 `msedgewebview2.exe` 子进程（与本应用相关的进程组）。

## Risks

- **主线程死锁**：wry 句柄非 `Send`，registry 锁与主线程往返交叉会自锁。对策见 `design.md` §5 的锁纪律与 `implement.md` 的评审 gate。
- **WebView2 版本差异**：CDP 世界相关方法在不同 Runtime 版本上可用性不同。对策：启动时能力探测，失败即关闭标签并返回 `browser_open_failed`，绝不退化到主世界执行。
- **bounds 抖动**：右栏 220ms 过渡与亚像素变化会造成连续 IPC 和 1px 抖动。对策：rAF 合并、0.5px 阈值、设备像素取整、浏览器页签激活时禁用过渡。
- **capability 误配**：一次通配符就可能把 IPC 暴露给网页。对策：单测守护 + 评审 gate，禁止人工“看起来没问题”。
- **原生视图遮挡**：原生子 webview 永远绘制在 DOM 之上。对策：页签不可见即隐藏；应用模态框遮挡列为已知限制，后续用统一的遮挡计数治理。
- **profile 目录占用**：多实例启动可能争用同一 User Data Folder。对策：失败返回 `browser_open_failed` 并提示关闭其他实例；本任务不引入单实例锁。
- **测试工具缺口**：父设计提到前端 vitest，本仓库没有测试运行器。本任务不引入新依赖，前端以 `pnpm build` + 手工矩阵验收，纯逻辑尽量下沉到 Rust 单测。

## Notes

- 本任务的详细契约、线程/锁规则、CDP 序列与风险对策以 `design.md` 为准。
- 执行顺序与验证命令见 `implement.md`；实现前先读 `research/codeg-surface-notes.md`。
- 本任务不修改父任务文档，也不实现任何「明确不做」项。
