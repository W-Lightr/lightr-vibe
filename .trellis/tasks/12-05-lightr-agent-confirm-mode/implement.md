# Implement — 内置 Lightr Agent 支持需确认模式

## 执行顺序

1. **Rust：配置层**

   - 文件：`src-tauri/src/lightr_agent.rs`
   - 将 `write_runtime_config` 扩展为可接收 approval mode（或从全局读取），往每会话 JSON 写 `"GOOSE_MODE": "auto" | "approve"`。
   - 新增纯函数：`fn goose_mode_for_execution_mode(mode: &str) -> &'static str`（`auto`→`auto`；`confirm`/`plan`→`approve`），带单元测试。
   - 修改所有调用点：`write_runtime_config_for`、`refresh_runtime_config`、`apply_runtime_env` 中 spawn 前的写入；保持现有模型/限制逻辑不变。
   - 新增 `pub fn set_approval_mode(mode: &str) -> Result<(), String>`：遍历活跃内置会话的连接 id，按当前记录模型重写其运行时配置。

2. **Rust：连接发现与命令**

   - 文件：`src-tauri/src/acp.rs`
   - 提供按引擎过滤的连接 id 列表访问函数（复用 `conns()`）：筛选 `conn.engine == AgentType::LightrAgent && !dead`，供 `lightr_agent::set_approval_mode` 使用，避免两个模块互相耦合。
   - 文件：`src-tauri/src/lib.rs`
   - 注册新命令 `lightr_set_approval_mode(mode: String)`（活跃内置会话）与 `lightr_set_approval_mode_for_session(conn_id: String, mode: String)`（建连完成后按 connId 写配置）。

3. **TypeScript：service / store 联动**

   - 文件：`src/services/acpService.ts`（或现有 settings/engine service，选最贴近 invoke 封装的位置）
   - 新增 `setApprovalMode(mode)` 与 `setApprovalModeForSession(connId, mode)`；Tauri 环境分别调用对应 invoke，非 Tauri 环境 no-op。
   - 文件：`src/views/coding/components/MessageComposer.vue`
   - `watch(() => workspace.executionMode, (mode) => void setLightrApprovalMode(mode), { immediate: true })`；失败静默或 toast，不阻断模式切换（与现有 setConfig 风格一致）。
   - 文件：`src/composables/useConversation.ts`
   - `ensureAcpSessionInner` 内每次 connect 成功后，对内置会话调用 `setApprovalModeForSession`，覆盖新会话/重连/从其他页面进入的场景。

4. **测试与验收**

   - Rust 单元测试：`goose_mode_for_execution_mode` 映射正确；写出的运行时配置包含 `GOOSE_MODE`；`refresh_runtime_config` 保留模式键；`set_approval_mode` 只改内置会话（可用临时目录/模拟连接测试，若连接不可构造则至少覆盖配置层纯函数）。
   - 前端类型检查：`pnpm exec vue-tsc --noEmit`（若项目脚本名不同按 `package.json` 调整）。
   - 构建：`cargo test --manifest-path src-tauri/Cargo.toml`；`pnpm build`（或等价脚本）。
   - **实机验收（必须）**：启动应用，选择内置引擎（coder390），发送会写文件/执行命令的 prompt，依次验证 AC1–AC6（见 prd.md）。若无真实模型可用，至少用 mock/诊断日志确认 goose-acp 收到 GOOSE_MODE=approve 并发回 `session/request_permission`。

## 关键文件

- `src-tauri/src/lightr_agent.rs` — 运行时配置与模式映射
- `src-tauri/src/acp.rs` — 活跃内置连接列表
- `src-tauri/src/lib.rs` — 命令注册
- `src/services/acpService.ts` 或 `src/services/engineService.ts` — invoke 封装
- `src/views/coding/components/MessageComposer.vue` — 模式切换监听
- `src/composables/useConversation.ts` — 新会话/重连同步

## 回滚点

- 若 goose 不按运行时配置文件重载，回退方案：改为 spawn 时通过 `cmd.env("GOOSE_MODE", ...)` 设置（仅新会话生效），并在 UI 提示"下个会话起生效"；这需要产品决策确认。
- 若 approve 模式触发过多无关权限请求，将 `plan` 改为 `smart_approve`，`confirm` 保持 `approve`。
- 完全回滚：移除 `GOOSE_MODE` 键与命令/监听，goose 默认 auto，行为恢复现状。

### Gotcha: model sync must preserve GOOSE_MODE

- **Symptom**: `confirm` mode writes `GOOSE_MODE=approve`, then `session/new` / `session/load` model sync rewrites the runtime config with `auto`; tools execute without approval.
- **Cause**: `sync_lightr_runtime_model` and `acp_set_config` called `write_runtime_config_for`, whose legacy wrapper hardcodes `GOOSE_MODE=auto`.
- **Fix**: all model-sync paths must use `write_runtime_config_for_preserving_mode`, which reads the existing mode from `<connId>.json` before rewriting.
- **Test**: set runtime config to `approve`, sync a new model, assert `GOOSE_MODE` remains `approve`.

### Gotcha: ACP `mode` currentValue must not silently override UI execution mode

- **Symptom**: dialog model dropdown changes no effect / mode seems ignored; `GOOSE_MODE` observed back to `auto` after connection initialization.
- **Cause**: goose returns `mode` in `configOptions.currentValue`. Existing code copies it into `Session.mode` only, but goose also uses this per-session mode. If it is `auto`, UI `confirm` state is out of sync unless execution mode is explicitly synchronized after `session/new` / `session/load`.
- **Fix**: after `session/new` / `session/load`, re-sync `workspace.executionMode` to built-in sessions using `setApprovalModeForSession` after model replay; do not derive UI execution mode from ACP response. Keep ACP `mode` as display-only metadata.
- **Test**: connect a built-in session in `confirm` mode, force `session/new`, assert runtime config remains `GOOSE_MODE=approve`.
