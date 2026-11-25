# Research — goose / goose-acp 事实核查

日期：2026-11-23。仓库：`aaif-goose/goose`（原 `block/goose`），许可证 Apache-2.0。

## 1. 关键结论

- goose 自 2.0 起以 ACP 作为唯一客户端接口；官方提供 **lean ACP 二进制**
  `goose-acp`，用 `--no-default-features --features rustls-tls,system-keyring,
  online-model-meta,live-voice --profile lean` 编译（`.github/workflows/build-acp.yml`）。
- 体积（v1.60.2 发布产物，压缩包）：
  - Windows x64 `goose-acp-x86_64-pc-windows-msvc.zip` 9,832,133 B
  - macOS arm64 `goose-acp-aarch64-apple-darwin.tar.gz` 9,273,787 B
  - macOS x64 `goose-acp-x86_64-apple-darwin.tar.gz` 9,892,504 B
  - Linux x64 `goose-acp-x86_64-unknown-linux-gnu.tar.gz` 10,911,646 B
  - Linux arm64 `goose-acp-aarch64-unknown-linux-gnu.tar.gz` 10,343,714 B
- 支持矩阵：Windows x64（无 arm64）、macOS 12+、Linux glibc 2.28。
- 自带 `developer` 扩展工具：`tree` / `shell` / `write` / `edit` / `image`
  （`crates/goose/src/agents/platform_extensions/developer/`），不依赖客户端
  `fs/*`、`terminal/*` 能力。

## 2. 校验值（sha256，用于构建期固定）

```
x86_64-pc-windows-msvc
  536c65404f4a4c0d27cb3dd085d6389e1d2038bb9c2a4c8ee850f62da00c2f95
aarch64-apple-darwin
  dc4e24dd5e5b32e806da498d47c35f4fc47932ae5140dc897e8a2bc397e3c234
x86_64-apple-darwin
  5bdc762a526e92d64d0e9dadd8651ac797158ae182d0cae3ed2054e68113840b
x86_64-unknown-linux-gnu
  75cc280071d08c2963ab2e9fd3a6adaa8dd3a7a318f1ba5acffbb06cb0c6a261
aarch64-unknown-linux-gnu
  fb219b5c3d073ad86e8d86c041c4c33e55e94f89576029faa6b10188ccb997c3
```

下载基址：
`https://github.com/aaif-goose/goose/releases/download/v1.60.2/<asset>`

来源：GitHub Releases API `repos/aaif-goose/goose/releases/tags/v1.60.2`
（`assets[].digest`）。

## 3. 目录与规则文件

- 路径解析（`crates/goose/src/config/paths.rs`）：
  - `GOOSE_PATH_ROOT`（必须是绝对路径）→ `<root>/config|data|state`、
    `<root>/.agents/{agents,plugins}`。
  - 未设置时用 `Block/goose`（Windows `%APPDATA%\Block\goose\...`），
    注释明确说明为兼容旧安装而保留。
- Hint 文件（`crates/goose/src/hints/load_hints.rs`）：
  - 默认 `CONTEXT_FILE_NAMES = [".goosehints","AGENTS.md"]`。
  - `dir.join(filename)` 后 `is_file()`，因此 **子路径可用**（如
    `.lightvibe/RULES.md`）。
  - 全局 hint 位于 `<config_dir>/<filename>`；`AGENTS.md` 额外尝试
    `<root>/.agents/AGENTS.md`。
  - 工具访问子目录时自动加载子目录 hint；支持 `@file` 引用。
- 不支持 `.claude/`、`.opencode/` 的目录级 agents/skills/commands 机制。

## 4. Provider 配置

- 环境变量（`documentation/docs/guides/environment-variables.md`）：
  `GOOSE_PROVIDER`、`GOOSE_MODEL`、`GOOSE_PROVIDER__TYPE`、
  `GOOSE_PROVIDER__HOST`、`GOOSE_PROVIDER__API_KEY`、
  `GOOSE_MAX_TURNS`、`GOOSE_AUTO_COMPACT_THRESHOLD` 等。
- `CONTEXT_FILE_NAMES` 不在 `GOOSE_` 前缀下（`Config::get_param` 直接
  `key.to_uppercase()` 查环境变量）。
- ACP server 支持会话级 provider/model/mode 配置
  （`crates/goose/src/acp/response_builder.rs` 的 `build_provider_options` /
  `session_setup_config`），但 MVP 采用环境变量，避免额外协议交互。

## 5. 与 lightr-vibe 现有约束的契合

- 客户端 `fs/terminal` 能力为 false（`src-tauri/src/acp.rs:195`、`acp.rs:915`），
  goose 自带工具，契合。
- UI 依赖的 `session/update` 事件（agent_message_chunk / agent_thought_chunk /
  tool_call(_update) / plan / usage_update）由 goose ACP server 发出
  （`crates/goose/src/acp/server.rs` 基于官方 `agent_client_protocol` crate），
  可被现有归一化逻辑消费。

## 6. 其他候选（对比依据）

- opencode：Windows zip 78.1MB（GitHub Releases v1.19.6）。
- codex：Windows exe 388.5MB（GitHub Releases rust-v0.171.0）。
- gemini-cli：npm unpacked 93.9MB + Node。
- qwen-code：npm unpacked 155.3MB + Node。
- mistral-vibe（`vibe-acp`）：Windows zip 91.2MB。
- crush：29MB，但无 ACP。
- claude/codex/amp/pi 的 ACP 包是适配器（0.2–3MB），仍依赖外部厂商 CLI。

## 7. 未验证 / 风险

- `goose-acp` 与本项目 ACP 客户端（v1）的完整能力交集尚未实机握手验证；
  `implement.md` 将握手冒烟列为第一步。
- macOS 外部二进制的签名/公证由 Tauri 打包流程处理，需在 release 验证。
- `GOOSE_PROVIDER__API_KEY` 走环境变量时的日志泄漏风险：现有 spawn 不打印 env，
  保持不打印。
