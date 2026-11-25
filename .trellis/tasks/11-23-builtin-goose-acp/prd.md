# 内置 Lightr Agent（基于 goose ACP）

## Goal

让 lightr-vibe 开箱即可用一个内置 Agent（goose 的瘦身 ACP 二进制 `goose-acp`），
用户无需安装任何外部 CLI；以 “Lightr Agent” 品牌呈现，数据目录隔离，复用项目规则
文件，并提供专属的 provider 设置入口。

## Background / 已确认事实

### 现有架构

- Tauri 2 + Vue 3；三种外部引擎全部通过 ACP over stdio 驱动（`src-tauri/src/acp.rs`）。
- 客户端**不提供**文件/终端能力：`client_capabilities_for` 声明
  `fs.readTextFile/writeTextFile = false`（`acp.rs:195`），并在 `acp.rs:915`
  拒绝 `fs/*`、`terminal/*`。因此内置 agent 必须自带文件与命令工具。
- 引擎注册数据驱动：新增引擎 = `AgentType` 变体（`agent_type.rs:12`）+
  `AcpAgentMeta`（`engine.rs:23`）+ `LaunchKind`。
- 现有 `LaunchKind` 仅 `DirectCommand`（PATH）与 `ExternalAdapter`
  （PATH → npm 全局 bin）（`engine.rs:36-43`）。
- 同包伴生进程 `lightr-ask-mcp` 由 Tauri 自动打包到主程序同目录
  （证据：`src-tauri/target/release/nsis/x64/installer.nsi:644`），运行时按
  `current_exe` 同级解析（`acp.rs:1578` `ask_bin_path`）。但 goose-acp 是独立
  预编译产物，不能作为本 crate 的 `[[bin]]`。
- 默认引擎持久化于 `~/.lightr-vibe/lightr-vibe/settings.json`
  （`engine.rs:487-502`）；wire 名落盘不可变（`agent_type.rs:75`）。
- 前端需同步：`src/types/engine.ts:5`、`src/utils/engineIcons.ts:18`、
  `AgentManageView.vue`（详情分流）。

### goose 侧事实

- 官方 lean ACP 产物（v1.60.2）覆盖：Windows x64、macOS arm64/x64、
  Linux x64/arm64(gnu)；Windows zip 约 9.8MB。macOS 最低 12.0，Linux glibc 2.28。
- 自带 `developer` 工具：tree / shell / write / edit / image，满足 fs/terminal=false。
- 用户目录由 `GOOSE_PATH_ROOT`（绝对路径）重定向为
  `<root>/{config,data,state,.agents}`；否则落 `Block/goose`。
- 项目规则由 `CONTEXT_FILE_NAMES`（JSON 数组）控制，默认
  `[".goosehints","AGENTS.md"]`；支持子路径（按目录 `join` 后 `is_file()`），
  不支持 `.claude/`、`.opencode/` 目录机制。
- Provider 通过 `GOOSE_PROVIDER` / `GOOSE_MODEL` / `GOOSE_PROVIDER__API_KEY`
  / `GOOSE_PROVIDER__HOST` 环境变量或 `config.yaml` 配置。
- 详细证据与 sha256 见 `research/goose-acp-research.md`。

## Key Decisions

- D1 分发：**随安装包内置**。构建期下载固定版本并按 sha256 校验，运行时零联网。
- D2 默认引擎：**新装默认 Lightr Agent；已有安装保持原默认（open_code）**。
- D3 配置入口：**新建 Lightr Agent 专属设置卡**，不改造既有 EnvVarsCard。
- D4 项目规则：`CONTEXT_FILE_NAMES = [".lightvibe/RULES.md", "AGENTS.md"]`。
- D5 展示名：**Lightr Agent**；wire 名固定 `lightr_agent`（内部二进制仍叫
  `goose-acp`，不做 fork 改名）。

## Requirements

- R1 **开箱可用**：未安装任何外部 CLI/Node 时，引擎列表显示 “Lightr Agent” 且
  `available = true`，可新建会话。
- R2 **ACP 打通**：initialize / session/new / session/prompt / cancel /
  set_config 走现有 `acp.rs` 通路；流式文本、思考、工具调用、权限卡、计划、
  用量正常渲染。
- R3 **目录隔离**：goose 的 config/data/state 全部位于
  `~/.lightr-vibe/lightr-vibe/engines/lightr/`，不读写 `Block/goose`。
- R4 **规则复用**：项目根及子目录的 `AGENTS.md` 与 `.lightvibe/RULES.md` 被加载进
  system prompt。
- R5 **品牌呈现**：UI 显示 “Lightr Agent”，描述体现“内置、无需安装”；
  二进制名不出现给用户。
- R6 **零回归**：OpenCode / Claude Code / Codex 的检测、连接、配置、
  默认引擎行为不变。
- R7 **内置分发**：Windows/macOS/Linux 产物包含对应平台 `goose-acp`；构建期校验
  版本与 sha256；开发态无需手工放置也能运行。
- R8 **缺件可诊断**：二进制缺失/架构不支持时 `available = false` 且给出可执行说明，
  不崩溃。
- R9 **契约稳定**：wire 名 `lightr_agent` 一旦落盘不得再改。
- R10 **默认迁移**：`settings.json` 无 `defaultEngineId` 时，新安装默认
  `lightr_agent`；检测到既有应用数据（projects.json / sessions-index.json /
  tasks.json / settings.json 任一存在）则保持 `open_code`。
- R11 **Provider 配置**：专属设置卡支持 provider / model / API Key / Base URL，
  保存到应用命名空间；仅注入 Lightr Agent 子进程，不影响其他引擎。
- R12 **未配置引导**：provider/model 为空时，引擎可连接但 UI 明确提示“未配置模型”，
  首次发送前引导去设置，不伪装为可用。
- R13 **权限与隔离边界**：内置引擎的文件/命令操作仍由 ACP 权限请求驱动，
  复用现有权限卡，不绕过。

## Acceptance Criteria

> 代码/单测/构建的验证结果见 `implement.md` 的「执行结果」；含 GUI/provider 的
> 条目仍需人工冒烟。

- [ ] AC1 干净环境启动，引擎列表出现 “Lightr Agent” 且 `available = true`；
      无 `Block/goose` 目录出现。
- [ ] AC2 完成一次真实对话：流式文本 + 至少一次工具调用 + 一次权限确认，
      前端卡片全部正常。
- [ ] AC3 `GOOSE_PATH_ROOT` 指向 lightr 应用数据目录；`config/data/state` 落在其下。
- [ ] AC4 放置 `AGENTS.md` 与 `.lightvibe/RULES.md`，内容进入 system prompt 并影响回答。
- [ ] AC5 三种既有引擎检测/连接/默认行为与改动前一致（回归清单逐项通过）。
- [ ] AC6 Windows 安装包断网安装后可直接使用 Lightr Agent。
- [ ] AC7 删除/改坏内置二进制 → 显示不可用 + 说明，应用不崩溃。
- [ ] AC8 默认引擎：新装为 `lightr_agent`；有既有数据的老安装仍为 `open_code`；
      切换后重启保持；wire 往返测试通过。
- [ ] AC9 专属设置卡保存后，子进程拿到对应 `GOOSE_*` 环境变量；其他引擎子进程
      环境无变化。
- [ ] AC10 未配置 provider 时，发送前出现明确引导，不产生静默失败。
- [ ] AC11 `cargo test`（src-tauri）与 `pnpm build`（含 vue-tsc）通过；
      新增解析/元数据/迁移逻辑有单测。

## Out of Scope

- 自研 Rust Agent，或替换 OpenCode 作为唯一引擎。
- goose fork / 白标改名 / 内部二进制名修改。
- 项目级 `.lightvibe/` 目录中的 skills/commands/agents 机制（仅用其承载 RULES.md）。
- goose 的自动升级；版本升级通过应用发版完成。
- 完整多 provider 图形化目录（MVP 仅 provider/model/key/baseUrl 四项）。
- `.claude/`、`.opencode/` 目录内容的解析与转换。

## Risks / Deferred

- goose 2.0 仍处 beta，上游接口可能漂移 → 固定版本 `v1.60.2`，升级单独评估。
- 安装包增大约 10–40MB（压缩/解压差异）；macOS 需签名/公证外部二进制。
- API Key 以明文保存在应用命名空间（与现有 `agent-env.json` 同级别），
  后续可迁移到系统钥匙串。
- Windows 仅 x64；无 arm64 产物时该架构显示不可用。
