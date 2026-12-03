# 验收记录（browser-act-eval）

日期：2026-12-02
分支：`feat/skills-mcp-management`（HEAD `338d80d` + 本任务未提交改动）

本文件记录 Gate G8 的自动化证据、逐条 AC 结论，以及仍需在真实 WebView2 上人工复核的项。
「自动」表示由单测 / probe / smoke / 构建覆盖；「人工」表示必须在 `pnpm dev:tauri` 里操作界面。

---

## 1. 自动化门禁结果

| 门禁 | 结果 | 证据摘要 |
|---|---|---|
| `pnpm browser:agent:check` | 通过 | `browser:agent check ok (41629 bytes, sha256 5d26066d…, 9 vendor files)` |
| `pnpm browser:agent:probe` | 通过 | `__lightrAgent` 四方法、generation 失效、截断、`actions, failure vocabulary and staleness` 全部 ok |
| `pnpm build` | 通过 | `vue-tsc --noEmit` + vite `built in ~6s` |
| `cargo check --all-targets` | 通过 | `Finished dev`（无 error / unused warning） |
| `cargo test` | 通过 | 主程序 `349 passed; 0 failed`；`lightr-browser-mcp` `17 passed; 0 failed` |
| `pnpm smoke:browser-mcp` | 通过 | `tools-list enabled(13)`、`disabled(0)`、unknown/unpaired/nav/action params `-32602`、bridge failure `isError` |
| `pnpm smoke:ask-mcp` | 通过 | 4 个提问/委派工具齐全 |

### 新增/关键单测（本次任务）

- `browser::act::*`（10）：epoch 从最后一个点解析、脚本转义、世界失败 → 父 slug、受信路径准入（平台 / 指针 / 可见）、locate 脚本转义。
- `browser::eval::*`（9）：代码 4000/4001、原始应答 256 KiB 边界、值截断、JSON/纯文本、异常、wrapper 转义、`origin_of_url` 与 grant 同源。
- `browser::confirm::*`（10）：全局单槽、跨标签 busy、答案匹配、拒绝冷却 15s、批准不冷却、沉默、迟到 id、drop 释放、关标签唤醒并冷却、关别的标签不影响。
- `browser::mcp::*`（17）：13 工具 schema、参数矩阵 `-32602`、渲染、导航投影、错误映射。
- `browser::activity::payload_is_camel_case_with_four_fields`：载荷只有 `tabId/action/outcome/at`，结构上不可能带 text/values/code。

---

## 2. PRD AC 逐条结论

> PRD 的 AC1–AC14 与 `implement.md` Phase 8 的编号不同（后者沿用父任务编号）。此处以 **PRD** 为准。

| AC | 结论 | 证据 / 待办 |
|---|---|---|
| AC1 闭环 | **人工** | 引擎层 click/type/press/snapshot 由 probe 覆盖；完整 `open_tab → snapshot → click → type → Enter → snapshot` 需在 dev 应用用 `http://localhost:1420/browser-agent/e2e.html` 复核（计数 0→1、`已提交 = Lightr`、活动条逐条出现）。 |
| AC2 陈旧 | **自动 + 人工** | probe 已断言：错误 generation、快照 A→B 后旧 ref、`pushState` 后旧 ref 均 `stale`；宿主 epoch 单测覆盖。真实导航 + 旧 ref 的 UI 路径人工复核。 |
| AC3 授权 | **人工** | 未共享/仅 Read/Control 与跨站撤销是 UI 授权渐变，需在 dev 应用点击共享菜单验证 slug。授权模型（`agent.rs`）与 Control 前缀（`prepare_control`）已有单测。 |
| AC4 失败分类 | **自动 + 人工** | probe 覆盖隐藏/抹除/文档外/视口外/覆盖层/禁用/只读/`no-option`/未知键的 detail 与「无副作用」断言；MCP 文本呈现人工抽查。 |
| AC5 eval 门禁 | **自动 + 人工** | 工具组关闭时 smoke `disabled(0)`；`agent_eval_core` 步 1/2 先于标签检查（代码评审）；`browser_eval_disabled` / `browser_control_required` / `return 1+1` / `throw` 需 dev 应用实测。 |
| AC6 eval 限制 | **自动** | 4000/4001、5000→`truncated + 4000`、循环引用/DOM → `unrenderable` 由 `eval.rs` 纯函数与 `eval-render.js` 覆盖（渲染器在页面内执行，probe 未注入，列为残留项）。 |
| AC7 逐条确认 | **自动（状态机）+ 人工（UI）** | `confirm.rs` 10 项单测覆盖拒绝/超时/冷却/busy/关标签；开卡显示代码与 origin/title、页面隐藏与恢复需 dev 应用复核。 |
| AC8 地址独立 | **自动（解析）+ 人工（运行时）** | `origin_of_url` 单测；执行前后两次隔离世界读地址、离开 origin 扣留结果在 `agent_eval_core` 实现，需 dev 应用用 e2e 页面伪造 `location.href` 复核。 |
| AC9 保真度 | **自动（准入）+ 人工（isTrusted）** | `trusted_eligible` 单测；Windows `isTrusted` 与「一次点击只加 1」必须在真实 WebView2 用 e2e 页面状态面板复核（Gate G7）。 |
| AC10 导航工具 | **自动 + 人工** | `navigation_tool_parameters`、`nav_address_scheme_errors_map_to_blocked`、`nav_projection_key_sets_follow_grant`；smoke nav params `-32602`。真实打开/关闭与默认授权投影人工复核。 |
| AC11 活动审计 | **自动（结构）** | 载荷固定四字段；`eval`/`type` 不携带代码或文本。活动条展示人工抽查。 |
| AC12 回归 | **自动** | `smoke:ask-mcp` 通过；`browser::tests::browser_labels_are_absent_from_every_capability` 通过；无新增 capability 文件。 |
| AC13 构建 | **自动** | 见第 1 节全部绿。 |
| AC14 契约 | **自动 + 评审** | 见第 3 节逐项核对；MCP schema 单测断言 13 个工具与必填字段；命令/事件/slug/存储路径对照父 `design.md` 无差异。 |

人工复核统一入口：`pnpm dev:tauri` → 右栏浏览器 → 打开
`http://localhost:1420/browser-agent/e2e.html`（本任务新建，右侧状态面板显示计数、右键/双击、悬停、提交值、焦点、选中值、滚动 Y、最近事件与 `isTrusted`）。

---

## 3. design §10 父契约 13 项核对

| # | 契约项 | 结论 | 说明 |
|---|---|---|---|
| 1 | `browser_agent_act { tabId, generation, ref, action }` | 一致 | `ref` 对 `press` 可空；其余动作缺失即失败。 |
| 2 | `ActionOutcome { ok, fidelity, error, detail, note }` | 一致 | 引擎 slug 只放 `detail` 前缀，`error` 仅 `browser_*`。 |
| 3 | `browser_agent_eval { tabId, code }` / `browser_eval_decide { requestId, accept }` | 一致 | 命令已注册。 |
| 4 | `browser://activity { tabId, action, outcome, at }` | 一致 | 单测锁定四字段。 |
| 5 | `browser://eval-request` | 细化（非冲突） | 父只给事件名，本任务定义 payload（见 #611-614）。 |
| 6 | 拒绝 slug 集合 | 一致 | 无新增 slug；`browser_control_required` 等全部沿用。 |
| 7 | 门禁顺序 工具组 → eval → Control | 一致 | tab 检查在 eval 开关之后（`agent_eval_core` 步 1–5）。 |
| 8 | 4000/4000 字符、主世界、地址独立读取 | 一致 | `validate_code`、`eval-render.js`、执行前后 `read_page_address`。 |
| 9 | `browser_settings_get/set` 增量 | 一致（追加） | 新增 `evalApprovalOn`，启用既有 `evalEnabled`；仍写 `browser.json`。 |
| 10 | MCP 工具名与 schema 位置 | 一致 | 13 工具（4 读 + 9 本任务），单文件 `browser_tools_schema.json`。 |
| 11 | `supports_trusted_input` / `dispatch_pointer` | 一致 | `PointerGesture`/`PointerDelivery` 按 §7.1；Windows 子表面 true。 |
| 12 | 存储路径 / 命名空间 | 一致 | 复用 read-grant 的浏览器设置文件，不升版本。 |
| 13 | 视觉/交互契约（确认卡隐藏原生表面） | 一致 | `surfaceSuspended` 驱动 `BrowserSurfaceHost` 隐藏，回答/超时/关标签后恢复。 |

**结论：无契约差异。** 仅有的定义性补充（`EvalOutcome` 字段、eval-request payload、引擎 slug 前缀、确认超时 → `eval_declined`、单槽 busy、`evalApprovalOn` 默认 false、`eval_in_page` shim）均已在 design §10 事先列出。

---

## 4. 已知残留与后续

1. **受信指针真机验证（G7）**：需要 Windows 实机确认 `isTrusted === true` 且单次点击只 +1；失败时 `fidelity` 与 `note` 如实回退。单测覆盖了「非 Windows / 非指针 / 隐藏标签 → 合成」与 `is_pointer`；`Delivered / NotDelivered / Partial` 三分支依赖真实表面，未注入假 shim（加 trait 会改动整个 surface 层），按代码评审 + 真机核对。
2. **e2e 运行时项**：AC3/AC5/AC7/AC8/AC9 的界面路径尚未在本次会话中人工点击，代码与单测已就绪。
3. **`scrolled` 未进入父契约**：引擎答案包含滚动报告，但 PRD/父 `design.md` 的 `ActionOutcome` 不含该字段，宿主有意忽略；probe 以 `ok` + 页面副作用验证 PageDown。
4. **`eval-render.js` 未进 probe**：渲染器目前由 `eval.rs` 单测与代码评审覆盖，未在真实 Chromium 里跑循环引用/DOM 用例。
5. **既有非阻塞项**：navigate 事件时序、`set_visible(true)` 未重放 `last_bounds`、goose-acp（Lightr Agent）不加载伴生 MCP。
6. **与 implement.md 措辞的有意偏差**：面板卸载时**不**清空 `pendingEvalRequest`（计划写的是「面板关闭时清空并恢复可见」）。切走右栏页签再回来仍能看到同一张确认卡；面板不在时原生表面保持隐藏，Rust 120 秒超时兜底。这样避免「页面已恢复可见但 eval 仍在等确认」的空窗。

---

## 5. 清理确认

- 无新增 Cargo / npm 依赖（`Cargo.toml`、`package.json` 未改；`pnpm-workspace.yaml` 的 `allowBuilds` 是本任务之外的既有改动，未触碰）。
- 无临时调试按钮、无调小的超时、无 `console.log` 残留。
- `git diff` 仅包含本任务文件（browser-agent、browser 模块、MCP schema/bin、前端浏览器组件/设置/类型/store、e2e fixture、smoke）。

---

## 6. 手工验收暴露并修复的问题

### 6.1 动作工具返回 `unknown_tool`

- 症状：`browser_snapshot` 正常，`browser_click` / `hover` / `type` / `press_key` / `select_option` / `eval` 全部 `unknown_tool`。
- 根因：`acp/companion_bridge.rs::classify` 的白名单只列了 7 个读/导航工具，新增的 6 个在**鉴权阶段**就被判成未知工具，请求没进入 `browser::mcp::call_tool`。
- 修复：补齐 6 个工具名；新增 `classify_covers_every_browser_schema_tool`，直接以 `browser_tools_schema.json` 为准断言 13 个工具全部可路由，防止两份清单再次漂移。

### 6.2 「共享给 Agent」下拉被原生表面遮住

- 症状：点开工具栏「共享给 Agent」后，下拉里的「可读 / 允许操作」看不到或点不到，无法切换授权级别。
- 根因：页面是 `build_as_child` 的独立 HWND，始终盖在主 webview 的 HTML 之上；下拉从工具栏向下展开，区域正好落在页面占位上，被原生窗口遮挡并接走点击。
- 修复：`shareMenuOpen` 并入 `surfaceSuspended`。菜单打开时隐藏原生表面；选中、关闭、切换标签、页面进入加载、组件卸载都会复位，之后由 `BrowserSurfaceHost` 重新测量并恢复。与 eval 确认卡共用同一机制。
- 影响：菜单打开期间页面区域短暂露出面板底色（与确认卡一致），换取菜单完整可见、可点。

---

## 7. 最终人工验收（2026-12-03）

真实 WebView2 会话中按 A–G 顺序走完全部核心路径：**全部通过，无阻断性缺陷**。

用户复核后提出一处交互调整并已实施：

- **确认卡改为居中弹层**：原实现在 eval 请求期间用卡片顶替工具栏与原生表面（整片面板），现改为保留工具栏、在表面区上浮一张居中的确认卡（BrowserEvalConfirm 固定最大宽度 / 白底圆角 + 代码区限高滚动）。原生表面仍按 surfaceSuspended 隐藏——HTML 弹层无法盖住子 webview，这是前提。确认、拒绝、超时、busy、关闭标签等状态机不受影响。

配套修复（人工验收期间发现，详见 §6）：

1. companion_bridge::classify 白名单漏掉 6 个动作 / eval 工具 → unknown_tool。
2. 「共享给 Agent」菜单被原生表面遮挡 → shareMenuOpen 纳入 surfaceSuspended。

结论：AC1–AC14 均有自动化或人工证据，Gate G8 通过，任务可收尾提交。
