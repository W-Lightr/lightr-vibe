# 设置中的技能与 MCP 管理

## Goal

在设置窗口新增 **Skills** 与 **MCP** 两个独立管理界面：以 `~/.lightr-vibe/lightr-vibe/` 为唯一事实源管理技能与 MCP，支持分配给四个内置 Agent；技能通过目录软链接分发到各引擎技能目录，MCP 在 ACP `session/new` / `session/load` 时按引擎过滤注入。

## 背景

- 当前设置菜单已预留 `skills` / `mcp` 两个分区，但为禁用占位。
- 技能只能手工放进 `~/.lightr-vibe/lightr-vibe/skills`，且 Lightr Agent 启动时以**复制**方式同步到 goose 的 `config/skills`；Claude / Codex / OpenCode 没有统一入口。
- MCP 目前只有内置 `lightr-ask` 通过 `session/new.mcpServers` 注入，用户无法添加、分配或停用自定义 MCP。
- 用户希望在一个地方管理技能与 MCP，并能分别分配给不同 Agent。

## Requirements

### R1 设置分区

- 启用设置左菜单中的「Skills」与「MCP」两项。
- 两个分区各自独立成页，互不干扰；沿用现有设置壳（左菜单 + 右内容区）。
- 未实现的分区仍保持禁用占位。

### R2 技能数据模型与源目录

- 技能源目录：`~/.lightr-vibe/lightr-vibe/skills/<dir>/SKILL.md`。
- 技能注册表：`~/.lightr-vibe/lightr-vibe/skills.json`，记录 `id / dir / name / description / agents / enabled / createdAt / updatedAt`。
- 注册表与源目录不一致时，以源目录为文件真相、注册表为分配真相；缺失目录的技能标记为「失效」。
- 描述优先取 `SKILL.md` frontmatter 的 `description`，其次取正文首段。

### R3 技能管理

- 支持新建技能：以 Markdown 方式输入名称、描述与具体内容（三栏表单），正文写入 `SKILL.md`，frontmatter 自动生成；内容为空时生成最小模板。也支持从本地目录导入（复制到源目录）、重命名显示名、编辑描述、删除。
- 删除技能需二次确认，先清理所有已分配链接，再删除源目录。
- 支持打开技能源目录。
- 技能列表一行三列；卡片只展示**已分配**引擎图标，点击图标即取消该引擎分配（新增分配走卡片上的 `+` 选择器）。
- 技能管理只展示应用技能库里的技能；不读取/展示各引擎目录里既有的第三方技能。

### R4 技能分配与软链接

- 每个技能可分配给 `lightr_agent` / `open_code` / `claude_code` / `codex` 的任意子集。
- 分配后在该引擎的技能目录创建**目录软链接**，指向源目录；取消分配只删除链接，不删除源。
- 目标路径：
  - Claude Code：`~/.claude/skills/<dir>`
  - OpenCode：`~/.config/opencode/skills/<dir>`（以 research 实测为准）
  - Codex：`~/.codex/skills/<dir>`（以 research 实测为准）
  - Lightr Agent：`<GOOSE_PATH_ROOT>/config/skills/<dir>`，替代现有复制同步
- Windows 下优先创建目录符号链接；失败（无开发者模式/权限）时自动回退 **junction**，保证普通用户可用。
- 同步为幂等 reconcile：缺链接补建、多链接删除、已正确链接保持不动。

### R5 冲突与失效处理

- 目标位置存在同名**真实目录**时不覆盖、不删除，卡片显示「冲突」并提供手动处理指引。
- 目标链接指向错误位置时标记「冲突」，不自动删除非本应用创建的链接，需用户确认。
- 源目录被外部删除时，卡片显示「失效」，允许移除记录或重新导入。

### R6 MCP 数据模型

- 注册表：`~/.lightr-vibe/lightr-vibe/mcp.json`。
- 每条记录包含：`id / name / type(stdio|http|sse) / command / args / env / url / headers / enabled / agents / createdAt / updatedAt`。
- `env`、`headers` 使用 `[{ name, value }]` 行结构，便于界面编辑与 ACP 映射。
- 凭据类值（env / headers）在界面默认掩码显示。

### R7 MCP 管理

- 支持新增、编辑、复制、删除、启用/停用 MCP。
- 按传输类型动态展示字段：`stdio` 显示 command/args/env；`http`/`sse` 显示 url/headers。
- 名称必填且唯一，不允许使用保留名 `lightr-ask`（含 `lightr-` 前缀保护）。
- 删除/停用后，新会话不再注入；已打开会话不受影响。
- 支持 JSON 导入：粘贴文本或选择 `.json` 文件；接受 `mcpServers` 映射、`servers` 数组、顶层数组、单个 server 对象；逐条创建，同名不覆盖；被跳过的条目必须留在弹窗内可见。
- 支持一键复制单条 MCP 的 JSON 配置（`mcpServers` 形状：stdio 输出 `command/args/env`，http/sse 输出 `type/url/headers`），便于粘贴到其他客户端；空数组 / 空表省略。

### R8 MCP 分配与会话注入

- 每个 MCP 可分配给四个内置 Agent 的任意子集。
- MCP 卡片与技能卡片一致：只展示**已分配**引擎图标，点击图标即取消该引擎分配；新增分配走 `+` 选择器。
- 在 ACP `session/new` / `session/load` 构造 `mcpServers` 时：
  - 保留内置 `lightr-ask`；
  - 追加 `enabled && agents 包含当前引擎` 的用户 MCP；
  - 按 ACP McpServer 形状转换（stdio / http / sse）。
- 不修改 `~/.claude.json`、`~/.codex/config.toml`、`opencode.jsonc`、goose `config.yaml` 等第三方配置。
- 分配变更在**新建或重连会话**后生效，界面需明确提示。

### R9 状态反馈

- 卡片显示启用状态、分配到的 Agent 图标、链接/注入同步状态（正常/缺失/冲突/不支持）。
- 提供「全部同步」与单卡片同步操作，并反馈成功/失败数量。
- 所有错误使用中文可读信息，不暴露原始堆栈。

### R10 浏览器 mock

- 两个界面在非 Tauri 环境走内存 mock，保证界面可开发、可预览。
- mock 数据与真实契约字段一致；页面显示浏览器模式提示条。

### R11 数据安全

- 只写 `~/.lightr-vibe/lightr-vibe/` 命名空间，不触碰根目录下其他应用的数据。
- JSON 写入采用原子写（临时文件 + rename），保留备份。
- 链接与删除操作必须校验路径归属，禁止路径穿越。
- 删除链接前校验其指向源目录，避免误删用户真实目录。

## Constraints

- 沿用现有 Tauri + Vue + Pinia 架构；组件不直接 `invoke`，所有调用经 service 层双通道。
- Rust 侧优先 std-only，不新增 crate；若确需新增，必须在 `design.md` 说明理由与替代方案。
- 不改变现有引擎 wire 名（`open_code` / `claude_code` / `codex` / `lightr_agent`）。
- 不破坏现有 `lightr-ask` 注入与委派能力。
- Windows 无管理员权限时技能同步仍须可用。
- 技能目录与 MCP 注册表均需可被用户直接查看/手工修而不崩溃。

## Out of Scope

- 「技能包（skill-packs）」市场、远程安装与版本管理。
- 将 MCP 写入各引擎原生配置文件（作为后续任务）。
- 技能内容在线编辑、预览与执行。
- 非内置引擎（Gemini / Cline / Cursor 等占位项）的技能/MCP 分配。
- MCP 连接测试与运行时健康监控（可在后续迭代补充）。
- 通过 `_meta.systemPrompt` 注入技能索引或 SKILL.md 正文：本期只使用各引擎原生的技能目录发现机制（软链接），近似注入方案不做。

## Acceptance Criteria

- [x] 设置左菜单「Skills」「MCP」可点击并进入对应页面，其他占位项行为不变。
- [x] 新建技能后，`~/.lightr-vibe/lightr-vibe/skills/<dir>/SKILL.md` 存在，卡片立即出现。
- [x] 新建技能支持名称 / 描述 / 具体内容（Markdown）三个输入框；正文写入 SKILL.md，frontmatter 由名称与描述生成；内容为空时生成最小模板。
- [x] 导入本地技能目录后，内容完整复制到源目录，卡片显示名称、描述与更新时间。
- [x] 为技能勾选 Claude/Codex/OpenCode/Lightr Agent 后，对应目标目录出现指向源目录的链接；Windows 普通权限下使用 junction 成功。
- [x] 取消某个 Agent 的分配后，仅该目标链接被删除，源目录与其余链接保持完好。
- [x] 目标目录存在同名真实目录时，该技能显示「冲突」，真实目录内容不被修改。
- [x] 删除技能时提示二次确认；确认后源目录与所有链接被清理，取消确认则不发生任何变更。
- [x] 新建 stdio MCP 并分配给某引擎后，该引擎新会话的 `session/new.mcpServers` 包含该 server，未分配引擎不包含。
- [x] 新建 http MCP 后，注入项包含 `type`、`name`、`url` 与 headers，形状符合 ACP schema。
- [x] 停用或删除 MCP 后，新会话不再注入；内置 `lightr-ask` 注入始终存在。
- [x] 尝试创建名为 `lightr-ask` 或 `lightr-*` 的 MCP 时被拒绝并给出中文提示。
- [x] 分配状态在新建/重连会话后生效的提示在界面上可见。
- [ ] 浏览器模式下列表、详情、分配交互均可用，且显示 mock 提示条。
- [x] `vue-tsc --noEmit` 与 `cargo test` 通过；新增 Rust 单测覆盖注册表往返、链接 reconcile、MCP 引擎过滤与注入形状。
- [ ] 技能页在默认设置窗口宽度下显示三列卡片；卡片只显示已分配引擎图标，点击图标仅移除该引擎分配。
- [ ] MCP「导入 JSON」可解析 `mcpServers` / `servers` / 数组 / 单对象，同名已存在时报错且不覆盖；粘贴与选择文件均可用。
- [x] 悬浮 MCP 卡片可复制单条 JSON 配置，形状为 `mcpServers` 映射；`env` / `headers` 为空时省略。


> 验收说明：以上条目已由 Rust 单测 + 前端类型/构建检查覆盖；真实链接创建、
> 各引擎新会话的工具列表仍需在桌面端手动验收（步骤见 `implement.md` Step 6）。

## Open Questions / Research Before Implementation

- Codex CLI 与 OpenCode 实际扫描的技能目录、是否跟随符号链接/junction。
- ACP `McpServer` 的 http/sse 字段与 env/headers 具体形状（含 v1/v2 差异）。
- Windows `symlink_dir` 失败后的 junction 创建方式与删除语义。
- goose 现有复制同步迁移到链接后，旧 `config/skills` 残留文件的处理策略。
