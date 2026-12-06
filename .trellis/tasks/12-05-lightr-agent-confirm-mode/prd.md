# 内置 Lightr Agent 支持需确认模式

## Goal

让内置 Lightr Agent（goose / goose-acp）在对话区执行模式选择「需确认」时，工具调用先弹出审批卡，用户允许后才执行；保持与其他引擎一致的审批体验。

## Background / 已确认事实

- 输入框左下角的「需确认」绑定全局 `workspace.executionMode`（`src/stores/workspace.ts:44`），权限策略在 `src/composables/useAcpPermission.ts:62-78` 决定：`confirm` 模式下把 `session/request_permission` 事件入队，由输入框上方的 `PermissionCard`（`src/views/coding/components/MessageComposer.vue:544-555`）等待用户点按钮后答复。
- Rust 侧只在收到 ACP `session/request_permission` 时 emit `acp://permission`（`src-tauri/src/acp.rs:882-937`）；自动化无头会话强制自动放行（`:884-903`）。
- 内置引擎使用随包分发的 goose-acp（`src-tauri/src/engine.rs:182-205`，二进制 `src-tauri/binaries/goose-acp-x86_64-pc-windows-msvc.exe`），启动前由 `src-tauri/src/lightr_agent.rs:223-263` 写每会话运行时配置并注入 `GOOSE_ADDITIONAL_CONFIG_FILES`（`:409-412`）；目前该配置只写模型与上下文/输出限制，没有 approval 配置。
- 现状：内置引擎选择「需确认」后工具调用未弹审批卡，原因是 goose 默认 `GOOSE_MODE=auto`，自动批准、未向客户端发权限请求（Context7 /websites/goose-docs_ai：goose 权限模式文档）。

## Requirements

- R1：内置 Lightr Agent 会话在 `confirm` 模式下，每次需要审批的工具调用都显示审批卡；用户允许/拒绝前不得实际执行该工具调用。
- R2：`auto` / `plan` 模式对内置引擎的行为与其他引擎一致（自动放行 / 只读放行、其余拒绝）；切换模式即时生效。
- R3：审批卡沿用现有 ACP 权限 UI（标题、目标、详情、允许一次 / 本会话总是允许 / 拒绝），不引入第二套审批界面。
- R4：不破坏内置引擎现有能力：模型切换、上下文/输出限制、自动化会话自动放行、子任务委派、浏览器 MCP 工具。
- R5：方案只改本项目代码与运行时配置，不修改/重编译随包 goose-acp 二进制；若必须改二进制则本报告须显式升级为风险决策。

## Acceptance Criteria

- [ ] AC1：选择内置引擎 + 「需确认」，让 Agent 执行写文件或命令类工具，工具执行前出现审批卡；点「拒绝」后工具未执行。
- [ ] AC2：同一场景点「允许一次」，工具执行且只放行该次；下一次同类调用在 confirm 模式下再次弹卡。
- [ ] AC3：点「本会话总是允许」后，同一会话同类工具调用不再弹卡；新会话仍按 confirm 模式弹卡。
- [ ] AC4：切换到「自动」后同类工具调用不弹卡；切回「需确认」后即时恢复弹卡。
- [ ] AC5：OpenCode / Claude Code / Codex 的现有审批行为无回归；自动化会话仍自动放行。
- [ ] AC6：内置引擎的模型切换与运行时限制配置仍生效。
- [ ] AC7：`cargo test` / 前端类型检查与构建通过。

## Out of Scope

- 为内置引擎设计全新审批 UI 或产品交互。
- 修改其他引擎的审批语义。
- 浏览器 MCP 工具自身的授权模型（已有独立机制）。

## Open Questions

- 无阻塞性产品决策；技术方案待调研结果确定后写入 `design.md`。
