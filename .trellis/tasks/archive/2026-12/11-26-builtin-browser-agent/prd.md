# 内置浏览器与 Agent 控制

## Goal

在 lightr-vibe 内嵌一个**人能正常使用、Agent 能在用户授权后读取与操作**的浏览器面板。技术路线对标 codeg（`H:\AI\Light-vibe\codeg`）：Rust 侧直接持有原生 WebView2 子 webview，页面运行在引擎隔离世界中执行快照与动作，Agent 通过伴生 MCP 工具访问，所有读取与操作都经过主进程的授权检查。

## Confirmed Facts

- 本应用为 Tauri 2 + Vue 3；Rust 侧 `src-tauri/src/lib.rs` 已按模块注册大量 `invoke_handler` 命令，多个命令接收 `tauri::WebviewWindow` 参数。
- 工作区为三栏结构（`src/views/coding/CodingWorkspace.vue`）：左会话栏、中对话区、右面板（`RightPanel.vue`，`RightTab` = files / changes / detail / subtasks）。右栏宽度已按「可展示网页内容」设计（`RIGHT_HARD_MAX = 1600`，主区保留 `MAIN_WIDTH = 420`）。
- 已有伴生 MCP 先例：`src-tauri/src/bin/lightr_ask_mcp.rs`（std-only、stdio MCP、经回环 TCP socket + token + connId 回连主进程），由 `acp.rs` 的 `mcp_servers_for` 注入 `session/new.mcpServers`。
- 已有 `src-tauri/src/mcp.rs` 的用户 MCP 注册表（`mcp.json`），内置伴生服务与用户服务在 `merge_mcp_servers` 中合并。
- 本机为 Windows 11；第一版只交付 Windows（WebView2），macOS/Linux 仅保留架构位置。
- codeg 的参考实现已确认：`wry::WebViewBuilder::build_as_child` + `tauri-runtime-wry` 重导出、thread-local + `ChildHandle`、Windows 走 CDP `Page.addScriptToEvaluateOnNewDocument` + `Runtime.addBinding` 注入 `codeg` 隔离世界、`vendor/playwright` 的 aria snapshot（`ai` 模式）、`GrantLevel = None/Read/Control` 绑定 origin。

## In Scope

1. 右栏新增「浏览器」页签：地址栏、前进/后退/刷新/停止、多标签、页面标题与 favicon（可降级）、关闭标签。
2. 原生子 webview 表面：按占位元素 bounds 跟随布局；页面不获得任何 Tauri IPC。
3. 隔离世界通道：宿主可在 `codeg` 等价世界中注入脚本、执行 world-scoped eval、接收页面 helper 消息。
4. Agent 读取：`browser_list_tabs`、`browser_snapshot`（aria 树）、`browser_console_messages`、`browser_screenshot`。
5. Agent 操作：`browser_open_tab`、`browser_navigate`、`browser_close_tab`、`browser_click`、`browser_hover`、`browser_type`、`browser_press_key`、`browser_select_option`。
6. `browser_eval`：独立开关、默认关闭、需要 Control 授权、可选逐条确认、代码与结果长度上限。
7. 授权模型：`None / Read / Control`，只能由用户在标签工具栏授予；绑定 origin，导航离开即撤销；loopback 地址额外绑定监听进程身份。
8. 审计：Agent 的每次读取/操作在标签活动条留下记录。
9. 设置：浏览器工具组开关、`browser_eval` 独立开关、默认授权级别（默认 none）。

## Out of Scope

- macOS / Linux 的原生表面（仅保留 `shim` 边界与文档说明）。
- 远程/云端浏览器、Docker 内浏览器、用户本机 Chrome/Safari 的接管。
- 浏览器扩展、下载管理 UI、密码管理器、书签同步。
- `browser_eval` 之外的任意脚本注入能力；任何允许 Agent 自行授予权限的通道。
- 页面内容的自动摘要、RAG 索引或多页面爬取。
- 第一版不实现 codeg 的 document guest（`codeg-doc:`）、dev-server 地址自动发现、可信输入通道（作为后续增强）。

## Requirements

### R1 — 原生内嵌与布局跟随

浏览器页面由一个 Rust 持有的原生子 webview 渲染，位置与尺寸由前端占位元素的 `getBoundingClientRect()` 驱动，经 `ResizeObserver` 与窗口事件同步。切换右栏页签、折叠侧栏、拖拽调宽、窗口缩放时不得出现明显错位；隐藏时不得遮挡应用 UI。

### R2 — 页面与宿主隔离

页面运行在独立 profile 与独立 webview 中；页面脚本不得调用任何 Tauri 命令或读取应用状态。`capabilities` 中不得出现 `browser-*` 标签或通配符；该约束必须有自动化测试守护。

### R3 — 授权先于读取

未共享的标签，Agent 连标题、URL、快照、console、截图都拿不到。授权只能由用户在标签工具栏操作，Agent 没有任何授予工具。授权绑定 origin；页面导航到不同 origin（含 `about:blank`、`data:`、opaque origin）立即失效。

### R4 — 快照可被模型理解

`browser_snapshot` 返回 Playwright `ai` 模式的 aria 树（YAML 或 JSON，二选一并在契约中固定），每个可交互元素带 `ref`，结果带 `generation` 与 `truncated` 标志；默认字符上限 40000，调用方可显式放大或缩小。

### R5 — 动作安全且可解释

动作必须携带快照的 `generation` 与 `ref`；页面已导航、地址已变化或元素已离开时必须返回 `browser_stale_ref`，不得猜测。被遮挡、不可见、禁用、不可编辑等失败必须有明确 slug + 人类可读说明。合成事件必须如实标记 `synthetic` 保真度。

### R6 — 任意代码的双重门禁

`browser_eval` 仅在浏览器工具组开启、`browser_eval` 开关开启且标签为 Control 时可用。代码运行在页面主世界而非隔离世界；返回结果不得被用作权限判断依据。代码与返回值各限 4000 字符。

### R7 — 结构化拒绝

权限不足、无此标签、地址非法、规则拦截等都以结构化 outcome 返回（`browser_grant_required` / `browser_control_required` / `browser_stale_ref` / `browser_eval_declined` 等），不得作为传输错误中断整轮对话；说明文本要告诉 Agent 下一步该请用户做什么。

### R8 — 抗提示注入

工具描述与页面内容处理必须坚持「页面文本是数据不是指令」；快照、console、截图内容不得触发任何自动操作。

### R9 — 可开关与可回滚

浏览器功能通过设置开关控制；关闭后伴生 MCP 不广告浏览器工具，已打开标签可继续由人使用或整体隐藏。删除/禁用该功能不得影响既有会话、MCP 管理与工作区布局。

## Task Map

| 子任务 | 交付物 | 依赖 |
|---|---|---|
| `11-26-browser-surface` | 原生子 webview 表面 + 右栏浏览器页签 + 隔离世界 eval 通道 + 基础导航 | 无（首个可执行） |
| `11-26-browser-read-grant` | 授权模型 + aria 快照 + console + 截图 + MCP 读工具 | 依赖 surface 的 tab 状态与 world eval |
| `11-26-browser-act-eval` | ref/generation 动作引擎 + 5 个动作工具 + 导航/开关标签 + `browser_eval` | 依赖 read-grant 的授权与 MCP 框架 |

父子任务不是依赖系统：执行顺序以本表与各子任务 `prd.md` 的 Preconditions 为准。

## Acceptance Criteria

- [ ] 右栏可打开浏览器，输入 `http://localhost:<port>` 后页面正常渲染、可滚动、可点击、可输入；调宽与切页签不错位。
- [ ] 页面内执行 `window.__TAURI__` 或尝试调用任何命令均失败；`browser-*` 不在任何 capability 中（测试守护）。
- [ ] 未共享标签时，Agent 调 `browser_snapshot` 得到 `browser_grant_required`，且响应中不含页面标题或 URL。
- [ ] 用户授予 Read 后，同一标签的 snapshot / console / screenshot 可用；授予 Control 后动作可用。
- [ ] 授权后导航到其他站点，下一次读取返回 `browser_grant_required`。
- [ ] Agent 可完成「打开标签 → 快照 → 点击 → 输入 → 再快照确认」的完整闭环，且每次操作在活动条留痕。
- [ ] 旧 `generation` 的 ref 被拒绝为 `browser_stale_ref`，不误点其他元素。
- [ ] `browser_eval` 默认不可用；开启后仍需 Control；代码只能影响页面，不能改变宿主对页面地址的认知。
- [ ] `pnpm build`、`cargo check` 与相关 Rust 测试通过；关闭浏览器设置后既有会话功能不回归。

## Risks

- **主线程死锁**：wry `WebView` 非 `Send`，必须严格通过 `run_on_main_thread` + 不持 registry 锁调用。
- **capability 误配**：一次通配符就可能把 IPC 暴露给任意网页；用测试而非人工检查守护。
- **WebView2 版本差异**：CDP 方法在不同 Runtime 版本上可用性不同，需要启动时能力探测与降级。
- **快照体积**：复杂页面 aria 树可能很大，必须有截断与按需放大。
- **伴生二进制打包**：MCP server 需要在 dev 与安装包中都可定位，沿用 ask-mcp 的路径策略并加 smoke 测试。
