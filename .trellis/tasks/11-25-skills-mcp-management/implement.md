# 执行计划：技能与 MCP 管理

## 前置约定

- 只写 `~/.lightr-vibe/lightr-vibe/`。
- 组件不直接 `invoke`；所有调用经 `src/services/*Service.ts` 双通道。
- 每步结束运行对应验证命令，失败不进入下一步。
- 不自动 commit；每步完成由用户确认后再进入下一步。

## Step 0：Research（实现前必做）

- [x] 实测 Claude Code 用户级技能目录（预期 `~/.claude/skills`）是否被扫描、是否跟随 symlink/junction。
- [x] 实测 OpenCode 技能目录（候选：`~/.config/opencode/skills`、`~/.config/opencode/skill`、项目 `.opencode/skills`）与 MCP 配置位置。
- [x] 实测 Codex CLI 是否支持 `~/.codex/skills` 及扫描规则；不支持则记录 `supported=false`。
- [x] 确认 ACP `McpServer` 的 stdio/http/sse 字段与 `env` / `headers` 形状（对照现有 `lightr-ask` 注入与适配器源码）。
- [x] 验证 Windows 普通权限下 `symlink_dir` 失败与 `mklink /J` 成功、`remove_dir` 删除 junction 不删源。
- [x] 检查现有 `~/.lightr-vibe/lightr-vibe/engines/lightr/config/skills` 残留副本情况与 goose 扫描行为。
- [x] 结论写入 `.trellis/tasks/11-25-skills-mcp-management/research/`。

**Gate**：引擎支持矩阵与 ACP 形状确定后，才进入 Step 1。

## Step 1：Rust 存储与链接底座

- [x] 新增 `src-tauri/src/storage.rs`：`atomic_write`、`read_json`、`write_json`、`backup_file`、路径规范化与归属校验。
- [x] 新增 `src-tauri/src/links.rs`：
  - `ensure_dir_link`、`remove_dir_link`、`link_state`；
  - Windows symlink → junction 回退（`cmd /C mklink /J`，无窗口）；
  - 删除前 canonicalize 校验。
- [x] 新增 `src-tauri/src/skills.rs`：
  - `skills.json` 读写、缺目录自动登记、missing 标记；
  - `SKILL.md` frontmatter 解析；
  - 导入复制、新建（名称 / 描述 / Markdown 正文 → SKILL.md）、删除（先清链接）；
  - `reconcile` 按引擎目标表创建/删除链接。
- [x] 在 `lib.rs` 声明模块（命令可下一步注册）。
- [x] 单测：注册表往返、frontmatter、链接创建/幂等/冲突/删除、reconcile。

**验证**

```powershell
cd src-tauri
cargo test skills
cargo test links
cargo test storage
cargo check
```

**Rollback point**：本步只新增模块，可整体删除文件回退。

## Step 2：skills 命令与引擎目标表

- [x] `skills.rs` 暴露 `skills_list / skills_create / skills_import / skills_update / skills_delete / skills_assign / skills_sync / skills_link_status / skills_open_dir`。
- [x] 引擎目标表：`lightr_agent` → `<goose_root>/config/skills`，`claude_code` → `~/.claude/skills`，`open_code` / `codex` 按 Step 0 结论。
- [x] `skills_open_dir` 复用 `open_folder`。
- [x] `lib.rs` 注册命令。
- [x] `lightr_agent.rs::sync_skills` 改为「链接优先、复制回退」，保留原函数与单测。

**验证**

```powershell
cd src-tauri
cargo test
cargo check
```

**Gate**：命令可从 dev 工具手动 invoke 成功（列表、创建、分配、同步）。

## Step 3：Skills 前端

- [x] 新增 `src/types/skills.ts`。
- [x] 新增 `src/services/skillsService.ts`（Tauri / mock 双通道，mock 至少 4 条示例，含冲突与 missing 状态）。
- [x] 新增 `src/stores/skills.ts`。
- [x] 新增组件：`SkillsManageView.vue`、`SkillCard.vue`、`SkillEditDialog.vue`、`SkillImportDialog.vue`、`AgentAssignPicker.vue`、`AssetSyncBadge.vue`。
- [x] `SettingsMenu.vue` 启用 `skills`；`SettingsView.vue` 接入分区。
- [x] 卡片交互：分配、编辑、删除二次确认、打开目录、单卡/全部同步。
- [x] 浏览器 mock 走查。

**验证**

```powershell
pnpm exec vue-tsc --noEmit
pnpm build
pnpm dev
```

**Gate**：`pnpm dev` 下 Skills 页可完成新建 → 分配 → 取消分配全流程（mock）。

## Step 4：MCP 后端与会话注入

- [x] 新增 `src-tauri/src/mcp.rs`：
  - `mcp.json` 读写与校验（名称、类型、必填字段、保留前缀）；
  - `servers_for_engine(engine) -> Vec<Value>`；
  - `to_acp_server` 单点转换 stdio/http/sse。
- [x] 修改 `acp.rs::mcp_servers_for` 增加 `engine` 参数，合并内置 `lightr-ask` 与用户 MCP，重名跳过并记录日志。
- [x] 更新三处调用点：`acp_session_new`、`acp_session_load`、自动化 run 的 `session/new`。
- [x] `mcp_*` 命令注册（list/create/update/delete/set_enabled/assign）。
- [x] 单测：校验错误、引擎过滤、ACP 形状、与 `lightr-ask` 合并。

**验证**

```powershell
cd src-tauri
cargo test mcp
cargo test acp
cargo check
```

**Gate**：单测证明分配过滤与注入形状正确；内置 `lightr-ask` 不丢失。

## Step 5：MCP 前端

- [x] 新增 `src/types/mcp.ts`。
- [x] 新增 `src/services/mcpService.ts`（双通道 + mock：1 条 http、1 条 stdio）。
- [x] 新增 `src/stores/mcp.ts`。
- [x] 新增组件：`McpManageView.vue`、`McpCard.vue`、`McpEditDialog.vue`；复用 `AgentAssignPicker.vue`。
- [x] `SettingsMenu.vue` 启用 `mcp`；`SettingsView.vue` 接入分区。
- [x] 卡片操作：复制、编辑、启用/停用、删除、分配；传输类型标签与 URL/命令行展示。
- [x] 保存后提示「新建或重连会话后生效」。

**验证**

```powershell
pnpm exec vue-tsc --noEmit
pnpm build
pnpm dev
```

**Gate**：mock 下可完成新增 http MCP → 分配 → 编辑 → 停用全流程。

## Step 6：集成与收尾

- [ ] 两端同时运行：Skills 与 MCP 分区切换、设置窗口关闭/重开、浏览器回退路由正常。
- [ ] 桌面端手动验收：
  - [ ] 新建技能 → 分配 Claude/OpenCode/Lightr → 检查目标目录链接与 `SKILL.md` 可读。
  - [ ] 取消分配 → 仅链接删除。
  - [ ] 同名真实目录 → 冲突且未被覆盖。
  - [ ] 新建 MCP → 启动对应引擎新会话 → 工具列表包含该 MCP；未分配引擎不包含。
- [x] 更新 `.trellis/spec/frontend/tauri-bridge.md`：新增命令边界与数据文件说明。
- [x] 更新 `.trellis/spec/frontend/state-management.md` 或 `component-guidelines.md`（如新增 store/service 模式）。
- [x] 检查 `README.md` 设置功能描述是否需要同步。
- [x] 运行最终验证：

```powershell
pnpm exec vue-tsc --noEmit
pnpm build
cd src-tauri; cargo test; cargo check
```

## 验收对照

- PRD 全部 Acceptance Criteria 逐条勾选。
- 浏览器 mock 与桌面端行为一致（除真实文件/进程副作用）。
- 无新增 crate；如临时引入，需回退或在 design 补充说明。

## 回滚策略

- Step 1–2：删除新增模块与 `lib.rs` 注册行；`lightr_agent.rs` 恢复原 `sync_skills` 调用。
- Step 3：移除两个分区渲染与菜单启用；删除新增前端文件。
- Step 4：`mcp_servers_for` 恢复单参数并在三处调用点回退；删除 `mcp.rs`。
- Step 5：同 Step 3。
- 数据文件 `skills.json` / `mcp.json` 保留不影响旧版本启动（旧版本不读取）。
