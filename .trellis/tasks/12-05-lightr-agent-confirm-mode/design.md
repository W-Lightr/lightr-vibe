# Design — 内置 Lightr Agent 支持需确认模式

## 目标与边界

- 目标：让内置 Lightr Agent（goose-acp）在 UI 执行模式为 `confirm` / `plan` 时，通过标准 ACP `session/request_permission` 弹出已有的 `PermissionCard`；`auto` 时保持现有自动放行。
- 边界：仅改本项目 Rust/TypeScript 代码和每会话 goose 运行时配置；不修改随包 goose-acp 二进制；不改其他引擎审批语义；不引入新审批 UI。

## 已确认事实（来自 goose 上游源码 + 随包二进制）

- 前提：goose-acp 自身会在 `GOOSE_MODE=approve` 时对工具调用发送 ACP `session/request_permission`，四个选项为 `allow_always` / `allow_once` / `reject_once` / `reject_always`（Context7 /aaif-goose/goose：goose ACP 权限模式文档）；选项与本项目 `useAcpPermission.ts` 的解析完全兼容。本任务通过实机验收确认这一前提。
2. goose 的审批策略由 `GOOSE_MODE` 决定：`auto` = 全放行；`approve` = 所有工具要求批准；`smart_approve` = 只读工具自动放行、写类工具走 LLM 判定或批准（Context7 /websites/goose-docs_ai：goose-permissions / developer-mcp 文档）。
3. `GOOSE_MODE` 可通过 `GOOSE_ADDITIONAL_CONFIG_FILES` 指向的 YAML 配置提供（Context7 /websites/goose-docs_ai：config.yaml 中 GOOSE_MODE 配置示例），且随包 goose-acp 二进制中包含 `GOOSE_MODE` 与 `permission.yaml` 相关字符串。实机发现：goose 会在 `session/new` / `session/load` 的 ACP 会话配置里报告当前 `mode`，该项目原先把 ACP `mode` 写进 `Session.mode` 展示，但**没有把它同步到 UI 执行模式**。
4. 本项目已为每个内置引擎会话写一份独立配置并在 spawn 时注入：`src-tauri/src/lightr_agent.rs:223-263, 409-412`；每次读参数都会重新加载该文件（goose `Config::load()` 语义），因此**运行中切换模式即时生效**。
5. 前端 `workspace.executionMode` 有 `auto` / `confirm` / `plan`（`src/stores/workspace.ts:14-18`），但只在 ACP 权限事件到达时消费（`src/composables/useAcpPermission.ts:62-78`），当前没有下发给引擎。

## 架构与数据流

```
用户切换执行模式 (MessageComposer.vue)
        │
        ▼
workspace.executionMode (Pinia store)
        │
        ├── 原有路径：autoRespond 决定怎样答复 ACP 权限事件（不变）
        │
        └── 新增：监听 mode 变化 → invoke('lightr_set_approval_mode', { mode })
                                      │
                                      ▼
                        Rust: lightr_agent::set_approval_mode(mode)
                                      │
                                      ▼
                改写所有活跃内置会话的 <GOOSE_PATH_ROOT>/config/lightr-runtime/<connId>.json
                                GOOSE_MODE: auto | approve | approve
                                      │
                                      ▼
        goose 下一轮 tool call 读取新配置 → 需要批准时发 session/request_permission
                                      │
                                      ▼
        acp.rs emit acp://permission → useAcpPermission 入队 → PermissionCard
                                      │
                                      ▼
        用户点按钮 → respondPermission → goose 收到 allow_once/always/reject → 工具执行/拒绝
```

## 契约与接口

### TypeScript → Rust（新增 Tauri command）

- Commands: `lightr_set_approval_mode`（全局活跃会话）与 `lightr_set_approval_mode_for_session`（新建/重连时按 connId 同步）
- 参数：`{ mode: 'auto' | 'confirm' | 'plan' }`
- 行为：把 mode 映射为 goose mode：
  - `auto` → `auto`
  - `confirm` → `approve`
  - `plan` → `approve`；权限由前端 plan 策略拦截（只读工具放行，其余拒绝）
- 返回：`Result<(), String>`；写文件失败返回错误，但不阻断 UI 切换（前端 toast 或静默，沿用现有错误处理风格）。
- 作用范围：所有**活跃的**内置引擎会话；非内置会话不受影响；新会话 spawn 时按当前 mode 初始化。

### 运行时配置文件

- 路径：`<GOOSE_PATH_ROOT>/config/lightr-runtime/<connId>.json`，文件名沿用现有 `safe_conn_id`。
- 内容追加键：`"GOOSE_MODE": "auto" | "approve"`（YAML 是 JSON 子集，现有文件已按 JSON 写）。
- 保留现有键：`LIGHTR_MODEL` / `GOOSE_CONTEXT_LIMIT` / `GOOSE_MAX_TOKENS`。
- 兼容：旧文件没有 `GOOSE_MODE` 时沿用 goose 默认 `auto`，与现状一致。

### 前端触发点

- 在 `MessageComposer.vue` 中 `workspace.executionMode` 变化时调用新 service 方法；首次进入会话时也调用一次（保证从持久化/默认值恢复后同步）。
- 在 `useConversation.ensureAcpSession` 里每次 `acpService.connect` 成功后调用同步（新连接/重连也能覆盖）。

## 关键取舍

1. **复用现有权限卡，而不是在 Rust 侧拦截工具调用**：goose 已经支持标准 ACP 权限请求，改动最小、语义最完整（allow_once / allow_always / reject_once / reject_always 天然支持）。
2. **`plan` 模式映射到 goose `approve`**：前端 `useAcpPermission` 会按 `READONLY_TOOL_HINTS` / `READONLY_KINDS` 自动放行只读工具、自动拒绝其余工具；goose 侧仍需 `approve` 才会发权限请求。
3. **按连接改写配置而不是进程级环境变量**：goose 的 `Config::load()` 每次读参数重新加载附加配置文件，运行中改文件即可生效；无需重启会话。
4. **自动化会话不受影响**：`acp.rs:884-903` 已对 `ConnOwner::Automation` 自动放行；即使配置变成 `approve`，自动化仍不弹卡、不挂起。
5. **`GOOSE_MODE` 选择 `approve` 而非 `smart_approve`**：`approve` 更可预测，避免 LLM 判定不确定性；前端 `plan` 已经实现只读放行。

## 风险与缓解

- **已发现缺陷与修复**：会话建连后 `session/new` / `session/load` 的模型同步会重写运行时配置，原先写成 `auto`，把刚同步的 `approve` 覆盖掉；现已改为保留已有 `GOOSE_MODE`，并在每次模型相关操作（建连、session/new/load、对话框切模型）后重新按 UI 执行模式对齐。
- **风险**：goose 可能在启动时缓存 `GOOSE_MODE`。缓解：上游源码表明 `Config::get_param_strict` 每次走 `load()`/`load_strict()`；本实现仍在验收 AC4 用实机切换验证。如果验证失败，退路是重启当前内置会话（断开重连）后生效。
- **风险**：`permission.yaml` 中的用户级 `always_allow` 可能覆盖 `GOOSE_MODE=approve`（Context7 /websites/goose-docs_ai：Tool Permissions 分层说明）。缓解：本项目 goose 根目录是应用专属目录（`~/.lightr-vibe/...`），初始没有用户写过的 `permission.yaml`；如后续发现常驻白名单干扰，在运行时配置写入同时清空 `permission.yaml` 的 `user.always_allow`。
- **风险**：非内置引擎收到 `lightr_set_approval_mode` 无意义。缓解：命令内部过滤 `AgentType::LightrAgent` 连接，其他引擎直接 no-op。
- **风险**：模式切换与工具调用并发时，goose 可能已经基于旧模式决定不请求权限。缓解：这是语义边界（切换只对“下一次工具审批检查”生效），与 UI 即时切换预期一致；不做正在执行的工具回滚。

## 回滚

- 代码层：删除新增 command / service 调用 / 配置键即可；旧配置文件无 `GOOSE_MODE` 时 goose 回退 `auto`。
- 运行层：把 `GOOSE_MODE` 写回 `auto` 或删除该键，下一轮工具调用恢复自动放行。

## 实测阻塞（2026-12-06）

截图显示 UI 已选「需确认」，但 shell 工具 `echo "Auth test"` 直接显示「已完成」且无权限卡。检查运行时配置曾出现 `GOOSE_MODE=approve` 被写回 `auto`；已修复模型同步覆盖路径，并在建连/load/new/切模型后重新对齐。但当前仍不能声称验收通过：GUI 实测未能可靠自动化，且 goose ACP 会话级 `mode` 与 `GOOSE_MODE` 的双层状态尚未通过运行日志确认。

下一步必须在真实 Tauri 应用中：新建内置引擎会话 → 选需确认 → 发送工具调用 → 同时观察 `acp://permission` 日志与 `<connId>.json`，确认 goose 是否真的发出 `session/request_permission`。若配置文件保持 approve 但仍无权限事件，则问题在 goose-acp 未根据动态配置切换会话模式，需要改为通过 ACP `session/set_config_option(mode=approve)` 或重建会话时注入 `GOOSE_MODE=approve`，而不是继续尝试静态文件写入。

## 实现方向修正（2026-12-06）

已按用户要求把实现从“写 GOOSE_MODE 配置文件”改为“ACP 会话级 mode”：

- `syncLightrAcpMode(sessionId, acpSessionId, mode)` 通过 `acpService.setConfig(..., 'mode', 'approve'|'auto')` 同步 goose 当前会话模式。
- `session/load` / `session/new` 成功后立即同步。
- 内置引擎 `setConfig('model', ...)` 成功后再次同步 mode（防止切模型回包重置）。
- 用户切换执行模式时，在 `MessageComposer.vue` 里对当前内置会话调用 `setConfigOption('mode', ...)`。
- 旧的文件写入与保留逻辑保留为启动期兜底，但不再作为让用户确认生效的主路径。

## 全引擎 ACP mode 同步（用户实测 Claude/OpenCode 不生效后）

用户实测 Claude / OpenCode 选择“需确认”后工具仍直接执行。根因：ACP mode 同步只限 `lightr_agent`，其他引擎未收到 `session/set_config_option(mode)`，自身保持自动权限模式，不发 `session/request_permission`。

修正：
- `syncAcpMode` 改为全引擎通用；通过 `configOptions.mode.options` 自适应选择 mode 值。
- `auto` 优先 `auto/bypassPermissions/agent-full-access/full...`；`confirm/plan` 优先 `approve/default/read-only/agent/...`，排除自动放行类值。
- `session/new` / `session/load` / 切模型后同步；UI 执行模式切换时对当前已建连会话同步。
- 找不到合适 mode 值时不盲发，保留前端对已到达权限请求的处理。
