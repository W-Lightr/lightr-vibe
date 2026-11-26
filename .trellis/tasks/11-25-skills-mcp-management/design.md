# 技术设计：技能与 MCP 管理

## 1. 边界与原则

- 唯一事实源：`~/.lightr-vibe/lightr-vibe/`（`engine::app_namespace_dir()`）。
- 技能文件通过**链接**复用，不做内容复制；MCP 通过**会话注入**生效，不改第三方配置。
- 前端沿用「component → store → service（isTauri 双通道）→ invoke → Rust」单向链路。
- Rust 侧 std-only；不新增 crate。
- 所有写操作原子化并做路径归属校验；删除前校验链接指向。

## 2. 目录与数据模型

```
~/.lightr-vibe/lightr-vibe/
├── skills/
│   └── <dir>/
│       └── SKILL.md
├── skills.json
└── mcp.json
```

### 2.1 skills.json

```jsonc
{
  "version": 1,
  "skills": [
    {
      "id": "uuid",
      "dir": "md-report-summary",
      "name": "md-report-summary",
      "description": "生成高质量 Markdown 周报…",
      "agents": ["lightr_agent", "claude_code"],
      "enabled": true,
      "createdAt": 1760000000000,
      "updatedAt": 1760000000000
    }
  ]
}
```

- `dir` 是源目录名（文件系统真相），`name` 是显示名。
- 若注册表缺失某目录：扫描时自动登记（agents 为空），避免手工放入的技能不可见。
- 若注册表条目目录不存在：标记 `missing`，不自动删除记录。

### 2.2 mcp.json

```jsonc
{
  "version": 1,
  "servers": [
    {
      "id": "uuid",
      "name": "context7",
      "type": "http",
      "url": "https://mcp.context7.com/mcp",
      "headers": [{ "name": "Authorization", "value": "Bearer …" }],
      "command": null,
      "args": [],
      "env": [],
      "enabled": true,
      "agents": ["claude_code", "codex"],
      "createdAt": 1760000000000,
      "updatedAt": 1760000000000
    }
  ]
}
```

### 2.3 引擎技能目录映射

| 引擎 | 目录 | 说明 |
|---|---|---|
| `lightr_agent` | `<goose_root>/config/skills`，`goose_root = ~/.lightr-vibe/lightr-vibe/engines/lightr` | 替代现有复制同步 |
| `claude_code` | `~/.claude/skills` | Claude Code 用户级技能目录 |
| `open_code` | `~/.config/opencode/skills` | 已确认；本机该目录已有 Junction 在用 |
| `codex` | `~/.codex/skills` | 已确认；跳过 `.system` 与隐藏目录 |

映射集中在一个 `SkillTarget` 常量表中，前端通过 `skills_list` 获取 `supported` 与路径，不在 Vue 组件里硬编码。

## 3. Rust 模块划分

| 模块 | 职责 |
|---|---|
| `storage.rs`（新增） | `atomic_write` / `read_json` / `write_json` / `backup_file`，供 skills、mcp 复用；`fs.rs` 的私有实现可保留，不强制改造 |
| `skills.rs`（新增） | 注册表读写、目录扫描、frontmatter 解析、导入/删除、链接 reconcile、链接状态 |
| `links.rs`（新增，或 skills 子模块） | 跨平台目录链接创建/删除/识别，Windows symlink → junction 回退 |
| `mcp.rs`（新增） | MCP 注册表 CRUD、校验、按引擎生成 ACP server 数组 |
| `lightr_agent.rs`（修改） | `sync_skills` 改为调用链接 reconcile；复制逻辑保留为回退 |
| `acp.rs`（修改） | `mcp_servers_for` 增加 engine 参数，合并内置 `lightr-ask` 与用户 MCP |
| `lib.rs`（修改） | 注册 `skills_*` / `mcp_*` 命令 |

依赖方向：`acp` → `mcp`；`skills` → `links` / `storage` / `engine` / `lightr_agent`（仅取 goose 根路径）。`mcp` 不依赖 `acp`，避免循环。

## 4. 链接层设计

### 4.0 为什么技能不做协议注入

ACP `session/new` / `session/load` 的参数只有 `cwd`、`mcpServers` 与引擎私有 `_meta`，**没有 skills 字段**。技能是文件资产，由各引擎在会话初始化时扫描自己的技能目录并解析 `SKILL.md`，因此「把技能放进引擎的发现目录」就是技能的注入机制，软链接即为该机制的直接实现。

明确不采用：

- 用 `_meta.systemPrompt.append` 追加技能名/描述/路径：仅 `claude-agent-acp` 认该私有字段，属于"告知"而非注册，且占用上下文。
- 把 `SKILL.md` 正文拼进系统提示或首条消息：失去渐进式披露，技能多时不可行。

若 research 发现某引擎确实不扫描技能目录，则该引擎在 `supported=false` 下禁用分配并在界面说明，不做提示词降级。

### 4.1 创建

```rust
fn ensure_dir_link(src: &Path, dst: &Path) -> Result<LinkState, String>
```

1. `src` 必须是 app namespace 下已存在的目录，否则报 `invalid-source`。
2. `dst` 存在时：
   - 若 `dst` 是链接/junction 且 `dst.canonicalize() == src.canonicalize()` → `Linked`。
   - 否则 → `Conflict`（不删除、不覆盖）。
3. `dst` 不存在：确保父目录存在，创建链接。
4. Windows：
   - 先 `std::os::windows::fs::symlink_dir(src, dst)`；
   - 失败后执行 `cmd /C mklink /J "<dst>" "<src>"`，使用 `CREATE_NO_WINDOW`；
   - 仍失败返回带中文说明的错误（含开发者模式提示）。
5. Unix：`std::os::unix::fs::symlink(src, dst)`。

### 4.2 识别与删除

- 使用 `symlink_metadata` 判断重解析点；symlink 与 junction 的删除均调用 `remove_dir`（只移除链接本体）。
- 删除前必须满足其一：
  - `canonicalize(dst) == canonicalize(src)`；
  - 或 `skills.json` 记录该目标由本应用创建。
- 不满足则返回 `conflict`，交由用户确认（前端提供「强制移除链接」需再次确认，且仍校验不是真实目录）。

### 4.3 Reconcile

```text
for skill in registry:
  for engine in BUILTIN_AGENT_TYPES:
    target = target_dir(engine) / skill.dir
    if engine in skill.agents && skill.enabled:
      ensure_dir_link(skill_src, target)
    else if link_points_to(target, skill_src):
      remove_dir(target)
```

- 返回每个技能的 `Vec<SkillLinkState>`，前端据此显示徽章。
- 全部同步失败不影响其他技能：逐项收集结果，不中断。
- `lightr_agent` 的 reconcile 在应用启动/引擎 spawn 前执行（替代 `lightr_agent.rs::apply_env` 中的 `sync_skills`）。

## 5. MCP 注入设计

### 5.1 形状

按 ACP `McpServer` 构造，与现有 `lightr-ask` 一致：

```jsonc
// stdio：ACP schema 中 stdio 没有 type 字段；有 type:"stdio" 会被 claude-agent-acp 跳过
{ "name": "fetch", "command": "uvx", "args": ["mcp-server-fetch"], "env": [{ "name": "K", "value": "V" }] }
// http
{ "type": "http", "name": "context7", "url": "https://mcp.context7.com/mcp", "headers": [{ "name": "Authorization", "value": "Bearer …" }] }
// sse
{ "type": "sse", "name": "remote", "url": "https://…", "headers": [] }
```

> 已按本机 ACP SDK schema 与 `claude-agent-acp/dist/mcp-servers.js` 实测：stdio 必须省略 `type`；http/sse 必须带 `type`。`args`、`env`、`headers` 为必填数组（无值传 `[]`）。

### 5.2 改造点

`acp.rs`：

```rust
fn mcp_servers_for(app: &AppHandle, conn_id: &str, engine: AgentType) -> Value
```

- 先构造内置 `lightr-ask`（现有逻辑不变）。
- 再调用 `mcp::servers_for_engine(engine)` 追加。
- 名称冲突：跳过用户项并 `eprintln!` 记录，保证内置工具优先。
- 调用点：`acp_session_new`、`acp_session_load`、自动化 run 的 `session/new`，传入已有 `conn.engine` / `engine`。

### 5.3 生效时机

- `session/new` / `session/load` 时读取 `mcp.json`，因此修改后需新会话或重连。
- 不监听文件变化、不热重载已有会话，避免与 ACP 生命周期冲突。
- 前端在保存/分配后提示「新建或重连会话后生效」。

## 6. 命令契约（camelCase 与前端一致）

### skills

| 命令 | 入参 | 返回 |
|---|---|---|
| `skills_list` | — | `{ skills: SkillView[], engines: SkillEngineView[] }` |
| `skills_create` | `{ name, description?, content? }` | `SkillView` |
| `skills_import` | `{ sourceDir }` | `SkillView` |
| `skills_update` | `{ id, patch: { name?, description?, enabled? } }` | `SkillView` |
| `skills_delete` | `{ id }` | `void`（清理链接 + 源目录） |
| `skills_assign` | `{ id, agents: string[] }` | `{ skill: SkillView, links: SkillLinkState[] }` |
| `skills_sync` | `{ id? }` | `{ results: SkillLinkState[] }` |
| `skills_link_status` | — | `SkillLinkState[]` |
| `skills_open_dir` | `{ id? }` | `void` |

`SkillView`：`{ id, dir, name, description, enabled, agents, mtimeMs, state: 'ok'|'missing'|'conflict', links: [{ engine, path, state }] }`

### mcp

| 命令 | 入参 | 返回 |
|---|---|---|
| `mcp_list` | — | `McpServerView[]` |
| `mcp_create` | `{ server }` | `McpServerView` |
| `mcp_update` | `{ id, server }` | `McpServerView` |
| `mcp_delete` | `{ id }` | `void` |
| `mcp_set_enabled` | `{ id, enabled }` | `McpServerView` |
| `mcp_assign` | `{ id, agents: string[] }` | `McpServerView` |

校验错误码（作为 `Err` 文本前缀，前端映射中文）：

- `invalid-name`：空名、重名、`lightr-` 保留前缀。
- `invalid-url`：http/sse 缺 url 或协议非法。
- `invalid-command`：stdio 缺 command。
- `not-found`：id 不存在。
- `invalid-source` / `conflict` / `unsupported-engine`：技能路径相关。

## 7. 前端设计

### 7.1 类型

- `src/types/skills.ts`：`SkillView`、`SkillLinkState`、`SkillEngineView`。
- `src/types/mcp.ts`：`McpServerView`、`McpTransport`。

### 7.2 Service（唯一 invoke 入口）

- `src/services/skillsService.ts`：isTauri → invoke；浏览器 mock 内存数据。
- `src/services/mcpService.ts`：同上；mock 提供 2 条示例（http、stdio），与截图一致。
- mock 需覆盖所有字符串与状态，保证界面无 Tauri 也可演示。

### 7.3 Store

- `src/stores/skills.ts`：`skills / engines / loading / syncing`，动作 `load/create/import/update/delete/assign/syncAll`。
- `src/stores/mcp.ts`：`servers / loading`，动作 `load/create/update/remove/setEnabled/assign`。
- 保存成功后局部更新，不整页重载；失败保留原状态并抛中文错误。

### 7.4 组件

```
src/views/settings/components/
├── SkillsManageView.vue      # 页头 + 搜索 + 新建/导入/全部同步 + 卡片网格
├── SkillCard.vue             # 状态点/名称/描述/目录/时间/分配图标
├── SkillEditDialog.vue       # 新建（名称/描述/Markdown 正文）/编辑元信息
├── SkillImportDialog.vue     # 选择本地目录（plugin-dialog）
├── McpManageView.vue         # 页头 + 新建 + 卡片网格
├── McpCard.vue               # 状态点/名称/传输标签/URL/命令行/操作/分配图标
├── McpEditDialog.vue         # 类型切换 + env/headers 行编辑
├── AgentAssignPicker.vue     # 四个引擎图标多选（共用）
└── AssetSyncBadge.vue        # ok/missing/conflict/unsupported 徽章
```

- 分配图标复用 `engineIcons` 与 `BUILTIN_ENGINE_WIRES`；已分配彩色、未分配灰色，末尾 `+` 打开分配弹层。
- 卡片网格：`grid grid-cols-1 gap-3 md:grid-cols-2`，容器内滚动。
- 沿用 `ui-style.md`：白底、`border-neutral-200`、`rounded-md`、13px 正文。
- 对话框使用 naive-ui `NModal` / `NForm`，行编辑用简单列表 + 删除按钮。

### 7.5 设置接入

- `SettingsMenu.vue`：`mcp`、`skills` 的 `enabled` 改为 `true`。
- `SettingsView.vue`：`<SkillsManageView v-else-if="activeSection === 'skills'" />`、`<McpManageView v-else-if="activeSection === 'mcp'" />`。

## 8. 兼容与迁移

- 现有 `lightr_agent.rs::sync_skills` 的复制逻辑保留为「链接失败回退」；链接成功后不再复制。
- 旧 `config/skills` 中由复制产生的目录：首次 reconcile 时若与源目录内容一致，可保留；不做自动删除，避免误删用户手放内容。卡片可提示「存在旧副本」。
- `lightr-ask` 名称保留；用户 MCP 校验阶段直接拒绝 `lightr-` 前缀。
- 现有会话 wire、engine 注册表、委派注入均不变。

## 9. 测试策略

Rust 单测：

- registry 读写往返、缺目录自动登记、条目缺目录标记 missing。
- frontmatter 解析：有/无 description、CRLF、无 frontmatter。
- 链接：创建、重复创建幂等、冲突真实目录不覆盖、删除只删链接、指向错误不删。
- reconcile：分配集合变化后目标集合正确。
- MCP：名称校验、类型校验、`servers_for_engine` 过滤、ACP 形状（stdio/http/sse）。
- 注入合并：内置 `lightr-ask` 始终存在，重名用户项被跳过。

前端：

- `vue-tsc --noEmit`。
- mock 模式下手动走查列表/新建/编辑/分配。
- `pnpm build` 通过。

手动验收（Windows）：

- 普通权限账户下分配技能到 Claude，确认 `~/.claude/skills` 下为 junction 且可读取 `SKILL.md`。
- 启动 Lightr Agent / OpenCode 新会话，确认技能可见、MCP 工具出现在工具列表。

## 10. 风险与缓解

| 风险 | 缓解 |
|---|---|
| Codex/OpenCode 不扫描约定目录 | 已实测确认支持；Codex 的 junction 跟随按文件系统遍历预期透明，仍建议端到端手动验证 |
| Windows 链接权限 | symlink → junction 回退；错误文案给出开启开发者模式指引 |
| junction 识别/删除误伤 | 删除前 canonicalize 校验；真实目录一律不删 |
| ACP http/sse 形状差异 | 已按本机 schema 确认；转换集中在 `to_acp_server` 单点 |
| 明文凭据 | 界面掩码、日志脱敏；文件位于用户目录，Unix 侧尽量 0600 |
| 已有 goose 复制副本造成重复技能 | 不自动删除，UI 提示；后续任务再做迁移清理 |
| 删除源目录后悬空链接 | 删除技能前先 reconcile 清理链接；打开时显示 missing |

## 11. 实施顺序

1. Research：引擎技能目录、ACP schema、Windows 链接行为。
2. `storage.rs` + `skills.rs` + `links.rs` + 单测。
3. `skills_*` 命令注册 + 前端 service/store/types + Skills 界面。
4. `mcp.rs` + `mcp_*` 命令 + `acp.rs` 注入改造 + 单测。
5. MCP 界面 + 分配组件。
6. 设置菜单接入、端到端验收、spec 更新。
