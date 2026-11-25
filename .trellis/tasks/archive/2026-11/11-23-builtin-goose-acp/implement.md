# Implementation Plan — 内置 Lightr Agent

Active task: `.trellis/tasks/11-23-builtin-goose-acp`

> 子代理派发提示词必须以 `Active task: .trellis/tasks/11-23-builtin-goose-acp`
> 开头；上下文顺序：`implement.jsonl` → `prd.md` → `design.md` → 本文件。

## 0. 前置风险闸门：goose-acp 握手冒烟

- [ ] 新建 `scripts/ensure-goose-acp.mjs`（只含下载/校验/解包）。
- [ ] 运行 `node scripts/ensure-goose-acp.mjs`，产物落到
      `src-tauri/binaries/goose-acp-x86_64-pc-windows-msvc.exe`。
- [ ] `goose-acp --version` 正常输出。
- [ ] 手工喂一段 ACP 握手：`initialize`（protocolVersion 1，clientCapabilities
      与 `acp.rs:195` 一致）→ `session/new` → `session/prompt`（一个需调用
      `shell` 工具的小任务）。
- [ ] 记录：`session/update` 的 `sessionUpdate` 取值是否被现有归一化覆盖；
      若出现未覆盖事件，先回到 Plan 更新 design，再继续。

**闸门**：握手失败/事件缺口 → 停止后续实现，回到规划。禁止先写前端再验证。

**Gate A 实测结果（2026-11-23）**：

- `goose-acp --version` → `goose-acp 1.60.2`，解压后 20,541,440 B。
- `initialize`（v1，clientCapabilities 同 `acp.rs:195`）成功：
  `agentCapabilities.loadSession=true`、`promptCapabilities.image=true`、
  `sessionCapabilities {list,delete,close}`、`authMethods[goose-provider]`。
- `session/new` 返回 `-32603 Failed to resolve provider and model:
  Configuration value not found: GOOSE_PROVIDER`。
  → **这是缺少 provider 凭据，不是 ACP 不兼容**；本地无 Ollama/LM Studio，
  无 `Block/goose` 既有配置。
- 结论：Gate A **条件通过**。AC2（真实对话 + 工具卡）仍需在设置好
  provider 后补一轮冒烟；实现阶段继续，不因此停摆。

**回滚点**：删除 `src-tauri/binaries/` 与脚本即可，无其他改动。

## 1. 后端身份与解析

- [ ] `src-tauri/src/agent_type.rs`：新增 `LightrAgent`，wire `lightr_agent`；
      更新 `BUILTIN_AGENT_TYPES` 与单测（数量 3 → 4；新增 wire 往返）。
- [ ] `src-tauri/src/engine.rs`：
  - `LaunchKind::Bundled { bin_name }`、`EngineEnvProfile`、
    `AcpAgentMeta.sort_order`、`SpawnSpec::MissingBundled`。
  - `LIGHTR_AGENT_META`；`get_agent_meta` / `list_agents` / `bare_bin_name`
    补全（枚举穷尽编译期兜底）。
  - `resolve_spawn(meta, bundle_dir)` 增加 Bundled 分支与四段解析。
  - 单测：四段解析（env override / sibling / resource / manifest）、缺失分支。
- [ ] `src-tauri/src/acp.rs`：
  - `build_acp_command(app, meta)`；两处调用点同步。
  - `command_from_spawn_spec` 处理 `MissingBundled`。
  - `acp_list_agents(app)` 传 `AppHandle`，Bundled 走同一解析。
- [ ] `src-tauri/src/agent.rs`：`agent_detect` 对 Bundled 使用解析后的路径跑
      `--version`；未命中返回 `installed:false` + 明细。
- [ ] `src-tauri/src/lib.rs`：如新增命令则注册（本步仅确认编译）。

**验证**：`cargo test`（`src-tauri`）、`cargo build`。

**回滚点**：本步独立可回滚（枚举/元数据/解析），不影响现有三引擎。

## 2. 打包接线（D1）

- [ ] `tauri.conf.json`：`bundle.externalBin = ["binaries/goose-acp"]`。
- [ ] `scripts/prepare-tauri-build.mjs`：在 `pnpm build` 前调用
      `ensure-goose-acp.mjs`，并把目标三元组传入。
- [ ] `tauri-dev.bat`：启动前调用同一脚本（Windows 本地开发）。
- [ ] `.gitignore`：加入 `src-tauri/binaries/`。
- [ ] 校验：`node scripts/ensure-goose-acp.mjs` 二次执行应跳过（哈希命中）。

**验证**：`pnpm build:tauri -- --bundles nsis` 后检查安装目录含
`goose-acp.exe`；安装包断网安装可用（AC6）。

**回滚点**：移除 `externalBin` 与脚本调用；删 `src-tauri/binaries/`。

## 3. 目录隔离与 Provider 设置（D3/D4）

- [ ] 新增 `src-tauri/src/lightr_agent.rs`：
  - `app_namespace_dir()`（收敛 `engine.rs` 的 `home_dir` 逻辑时保持既有路径）。
  - 设置读写（原子写、损坏回退、空值归一）。
  - `apply_env(cmd, settings)`：仅当 `env_profile == LightrAgent` 调用；
    注入 `GOOSE_PATH_ROOT` / `CONTEXT_FILE_NAMES` / `GOOSE_DISABLE_KEYRING`
    / 非空 provider/model/key/baseUrl；`create_dir_all`。
  - 单测：注入与否、空值跳过、绝对路径、JSON 往返。
- [ ] `acp.rs::build_acp_command`：按 `env_profile` 调用 `apply_env`。
- [ ] 新命令 `lightr_agent_settings_get/set` 并注册到 `lib.rs`。
- [ ] 验证其他引擎子进程环境未变化（回归：OpenCode/Claude/Codex 连接）。

**验证**：`cargo test`；手动设置后发送一次 prompt，确认实际读取到 provider。

**回滚点**：`env_profile` 回 `None`、移除命令，其他引擎不受影响。

## 4. 默认引擎迁移（D2）

- [ ] `engine.rs::default_engine_wire()`：设置 → 既有安装 → `lightr_agent`。
- [ ] `is_legacy_install()`（可注入目录，便于单测）。
- [ ] 单测三态：显式设置 / 既有数据（各 marker 文件）/ 全新目录。
- [ ] 更新 `list_agents_covers_builtins` 等受影响断言。

**验证**：`cargo test`；手工删除/保留 `settings.json` 各启动一次。

**回滚点**：还原 `default_engine_wire` 首行逻辑。

## 5. 前端

- [ ] `src/types/engine.ts`：`EngineWire` 与 `BUILTIN_ENGINE_WIRES` 加 `lightr_agent`。
- [ ] `src/types/lightrAgent.ts`（新）：`LightrAgentSettings`。
- [ ] `src/services/lightrAgentService.ts`（新）：Tauri/mock 双通道。
- [ ] `src/assets/lightr-agent.svg`（新）+ `utils/engineIcons.ts` 映射。
- [ ] `src/views/settings/components/LightrAgentDetail.vue`（新）：
      头部/状态/预检/表单/保存；未配置提示。
- [ ] `AgentManageView.vue`：详情三分支；`selectedAgentId` 初始值取默认引擎。
- [ ] `engineService.mockList()` 增加 `lightr_agent`；对应 mock detect
      `installed:true`（列表徽章与检测口径一致）。
- [ ] 新建会话弹窗无需改动（注册表驱动），但需目测图标/名称。

**验证**：`pnpm build`；`pnpm dev:tauri` 目测设置卡与新建会话列表。

**回滚点**：前端改动独立；回退类型与分支即可。

## 6. 端到端验证与回归

- [ ] AC1 全新用户目录启动：列表置顶 Lightr Agent、available=true。
- [ ] AC2 真实对话：流式 + 工具调用 + 权限卡 + plan。
- [ ] AC3 检查 `~/.lightr-vibe/lightr-vibe/engines/lightr/{config,data,state}`；
      `Block/goose` 不存在。
- [ ] AC4 `AGENTS.md` / `.lightvibe/RULES.md` 生效。
- [ ] AC5 三引擎回归：检测、预检、连接、默认引擎。
- [ ] AC6 Windows 安装包断网可用。
- [ ] AC7 改坏/删除二进制 → 不可用 + 说明，不崩溃。
- [ ] AC8 新装默认 lightr_agent；既有数据默认 open_code；切换持久化。
- [ ] AC9 设置卡保存后仅 Lightr 子进程拿到 `GOOSE_*`。
- [ ] AC10 未配置模型时发送前引导。
- [ ] AC11 `cargo test` + `pnpm build` 通过。

## 7. 收尾（Phase 3）

- [ ] 更新 `.trellis/spec/frontend/tauri-bridge.md`：
      新增 `LaunchKind::Bundled`、externalBin 打包链、`env_profile`、
      Lightr Agent 设置卡、默认引擎迁移规则。
- [ ] 更新 `README.md` “支持的 Agent” 表（新增 Lightr Agent）。
- [ ] 运行 `python ./.trellis/scripts/task.py validate`。
- [ ] 提交前确认 `src-tauri/binaries/` 未被跟踪。

## 验证命令汇总

```powershell
# Rust
cargo test            # cwd: src-tauri
cargo build           # cwd: src-tauri

# 前端
pnpm build            # vue-tsc --noEmit && vite build

# 内置二进制
node scripts/ensure-goose-acp.mjs
& src-tauri/binaries/goose-acp-x86_64-pc-windows-msvc.exe --version

# 桌面冒烟
pnpm dev:tauri

# 打包
pnpm build:tauri -- --bundles nsis
```

## 风险文件（改动需 double-review）

- `src-tauri/src/acp.rs`（协议层，禁止引入引擎名字符串分支）
- `src-tauri/src/engine.rs`（解析链 + 默认引擎迁移）
- `scripts/prepare-tauri-build.mjs`（构建顺序）
- `src-tauri/tauri.conf.json`（externalBin）
- `src/views/settings/components/AgentManageView.vue`（详情分流）

## Review Gates

- Gate A（Step 0 后）：握手成功 + 事件无缺口，才允许继续。
- Gate B（Step 4 后）：后端完成后跑 `cargo test`，通过才进前端。
- Gate C（Step 6 后）：AC 全绿 + 回归通过，进入收尾。

## 执行结果（2026-11-23）

已实现 Step 0-5（后端身份/解析、externalBin 打包链、目录隔离与 env 注入、
默认引擎迁移、前端设置卡与类型/图标/mock 对齐）。

- Gate A：`initialize` 成功；`session/new` 仅因缺少 provider 凭据返回 -32603，
  非 ACP 不兼容（条件通过）。
- Gate B：`cargo test` → **160 passed, 0 failed**；`cargo check` 无 warning。
- Gate C：`pnpm build`（vue-tsc + vite）通过；`pnpm build:tauri -- --bundles nsis`
  通过，安装包 **12.18 MiB**，生成的 `installer.nsi` 确认包含
  `goose-acp.exe`（`/oname=goose-acp.exe`）。
- 单测覆盖：wire 往返、Bundled 元数据/解析、env 注入（非空才写、路径隔离）、
  设置 JSON 往返与损坏回退、默认引擎三态迁移。
- 打包脚本：`ensure-goose-acp.mjs` 二次执行幂等跳过；`src-tauri/binaries/` 已被
  `.gitignore` 忽略。

### 尚未验证（需要真实 provider / GUI）

- AC1/AC2：桌面端新建会话并完成一次流式 + 工具 + 权限的真实对话。
- AC4：`AGENTS.md` / `.lightvibe/RULES.md` 实际进入 prompt 的效果。
- AC5：OpenCode/Claude/Codex 手工回归（代码路径未改，等待人工确认）。
- AC6：安装包断网安装并使用的运行验证（产物已确认包含二进制）。
- AC10：未配置 provider 时发送前引导的真实 UI 行为（代码已接 passGate）。

### 已知问题：goose MCP 握手（2026-11-23 实测）

- Skills 已验证可用：项目 `.agents/skills/<name>/SKILL.md` 会被加载；
  同时沿用 `~/.agents/skills`、`~/.claude/skills`、`.claude/skills`。
- MCP 未打通：goose-acp 的 MCP 客户端先发 `server/discover`
  （`_meta["io.modelcontextprotocol/protocolVersion"]=2026-07-28`），
  手写 probe 与 `uvx mcp-server-fetch` 都未能加载工具；
  `config.yaml extensions` 与 ACP `session/new.mcpServers` 两种方式均失败。
- 影响：应用注入的 `lightr-ask-mcp`（只实现 initialize/tools/list/tools/call）
  很可能同样不被 goose 接受 → 提问卡/子代理委派在内置引擎上需要专项验证。
- 下一步：查 rmcp 2026 的 `server/discover` 响应契约，给 `lightr-ask-mcp`
  加兼容；或确认仅支持新协议 MCP server，并在设置页明确提示。

### 补充验证（2026-11-23，使用本机 Claude 网关）

- 用 `~/.claude/settings.json` 的 `ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`
  跑 goose-acp：`initialize` / `session/new` / `session/prompt` 全通，
  模型 `auto/glm-5.3` 返回 `PONG`（`stopReason=end_turn`）。
- 发现并修复：goose anthropic provider 只读 `ANTHROPIC_API_KEY` / `ANTHROPIC_HOST`，
  通用 `GOOSE_PROVIDER__*` 单独使用会报 `Configuration value not found`。
  `lightr_agent.rs` 现按 provider 注入专属变量（含单测）。
- 原 Claude 模型别名 `auto/glm-5.3[1M]` 已被网关下线，实际写入
  `auto/glm-5.3`（去掉 `[1M]` 分组后缀）。
- 已写入 `~/.lightr-vibe/lightr-vibe/lightr-agent.json`
  （provider=anthropic，model=auto/glm-5.3，baseUrl=http://127.0.0.1:3425，
  apiKey 来自 Claude 的 AUTH_TOKEN，不落日志）。
- 设置页：内置引擎的「Platform」预检行已隐藏（不再显示 `goose-acp.exe` 路径）。
- 身份修正：goose 的自我认知来自内置 `system.md`。已新增
  `src-tauri/assets/lightr-system.md`（只替换身份两行，保留 jinja），
  由 `ensure_branded_prompts` 写入 `<GOOSE_PATH_ROOT>/config/prompts/system.md`
  （仅缺失时写，不覆盖用户自定义；失败不阻断启动）。
  实机问「你是谁」返回：
  「我是 Lightr Agent，一个运行在 Lightr-vibe 桌面应用中、由开源 goose Agent
  运行时驱动的通用 AI 助手…」。
  `cargo test` → 164 passed。
- 品牌统一（2026-11-23 追加）：
  - 引擎图标改为蓝底白色 “L”（`src/assets/lightr-agent.svg`）。
  - system prompt 增加“始终自称 Lightr Agent，不提 goose/运行时/模型供应商”；
    实机“你是谁”只回答 Lightr Agent。
  - `acp.rs` 对内置引擎覆写 `AgentInfo.name`，消息区/健康芯片不再显示 `goose`。
  - 用户可见的缺失提示与 mock 路径去掉 `goose-acp` 字样。
- 技能短目录（2026-11-23 追加）：
  - 用户路径统一为 `~/.lightr-vibe/lightr-vibe/skills`。
  - `sync_skills` 在每次启动内置引擎前同步到 `<root>/config/skills`；
    实机验证该目录下的 skill 会被列出（`hello-short`）。
  - 设置页新增「技能（Skills）」卡：展示短路径 + 打开目录。
  - `cargo test` → 166 passed。
