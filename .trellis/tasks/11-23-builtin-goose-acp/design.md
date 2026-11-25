# Design — 内置 Lightr Agent（goose ACP）

## 1. 架构与边界

```
Vue settings card ──invoke──> lightr_agent_settings_get/set ──> lightr-agent.json
                                                                    │
新建会话/发送 ──invoke──> acp::build_acp_command ──env_profile──────┘
                                   │
                                   └─ spawn <bundle>/goose-acp ── ACP stdio ──> 现有 acp.rs 事件归一化
```

- 复用现有 `acp.rs` 协议层、事件归一化、权限卡、计划与用量渲染，**不改协议代码**。
- 新增边界：
  - `engine.rs`：新增 `AgentType::LightrAgent` 的元数据与 `LaunchKind::Bundled` 解析。
  - `lightr_agent.rs`（新）：provider 设置读写 + 环境变量注入。
  - `scripts/ensure-goose-acp.mjs`（新）：构建/开发期拉取并校验 `goose-acp`。
  - 前端：类型/图标/详情卡/服务层。
- 不引入“引擎名字符串”分支：`acp.rs` 只看 `LaunchSpec` 的数据字段。

## 2. 契约

### 2.1 身份与元数据

```rust
// agent_type.rs
pub enum AgentType { OpenCode, ClaudeCode, Codex, LightrAgent }
// as_wire: "lightr_agent"（落盘不可变；单测锁死）
```

```rust
// engine.rs
pub enum LaunchKind {
    DirectCommand,
    ExternalAdapter,
    Bundled { bin_name: &'static str },   // 新增；'static 保持 Copy
}

pub enum EngineEnvProfile { None, LightrAgent }

pub struct LaunchSpec {
    // ...既有字段
    pub env_profile: EngineEnvProfile,
}

const LIGHTR_AGENT_META: AcpAgentMeta = AcpAgentMeta {
    agent_type: AgentType::LightrAgent,
    name: "Lightr Agent",
    description: "内置编码 Agent，无需安装",
    sort_order: -1,                       // UI 列表置顶
    launch: LaunchSpec {
        bin_candidates: &["goose-acp"],   // Bundled 不走 PATH 扫描
        acp_subcommand: "",
        env_strip: &[],
        detect_args: &["--version"],
        acp_probe_args: &["--version"],
        config_path: None,                // 专属设置卡，不用通用配置编辑器
        context_window: ContextWindowSource::None,
        kind: LaunchKind::Bundled { bin_name: "goose-acp" },
        install_hint: None,
        env_profile: EngineEnvProfile::LightrAgent,
    },
};
```

`AcpAgentMeta` 增加 `sort_order: i32`，`list_agents` 不再恒写 0。

### 2.2 解析与 spawn

```rust
pub enum SpawnSpec {
    Exe(PathBuf),
    CmdFallback,
    NotInstalled { hint: String },
    MissingBundled { detail: String },    // 新增
}

pub fn resolve_spawn(meta: &AcpAgentMeta, bundle_dir: Option<&Path>) -> SpawnSpec
```

Bundled 解析顺序（纯函数，便于单测）：

1. 环境变量 `LIGHTR_GOOSE_ACP`（开发/排障覆盖）。
2. `current_exe().parent()/goose-acp(.exe)`（安装包：Tauri 把 externalBin 放主程序同目录）。
3. `resource_dir()/goose-acp(.exe)`（历史/资源打包回退）。
4. `#[cfg(debug_assertions)]`：`CARGO_MANIFEST_DIR/binaries/goose-acp-<triple>(.exe)`。
5. 全未命中 → `MissingBundled { detail }`。

`build_acp_command` 改为 `build_acp_command(app: &AppHandle, meta)`，把
`bundle_dir = app.path().resource_dir().ok()` 传入；`command_from_spawn_spec`
增加 `MissingBundled` → `Err("内置引擎文件缺失…")`。

`acp_list_agents` 改为接收 `AppHandle`，Bundled 用同一解析；不可用时
`available=false` 并把原因写进 `description`/`installedVersion` 之外的诊断文本
（不新增 wire 字段，前端用检测明细展示）。

### 2.3 Provider 设置

存储：`~/.lightr-vibe/lightr-vibe/lightr-agent.json`

```json
{ "provider": "openai", "model": "gpt-5", "apiKey": "sk-...", "baseUrl": "" }
```

- 命令：`lightr_agent_settings_get() -> LightrAgentSettings`、
  `lightr_agent_settings_set(settings) -> Result<(), String>`（目录自动创建，
  原子写，空字符串视为未设置）。
- 读取失败/文件损坏 → 返回默认空值，不阻断应用启动。
- 仅 `EngineEnvProfile::LightrAgent` 分支注入，其他引擎完全不受影响。

### 2.4 前端契约

```ts
// types/engine.ts
export type EngineWire = 'open_code' | 'claude_code' | 'codex' | 'lightr_agent'
```

```ts
// types/lightrAgent.ts（新）
export interface LightrAgentSettings {
  provider: string
  model: string
  apiKey: string
  baseUrl: string
}
```

- `services/lightrAgentService.ts`：`isTauri()` 双通道，浏览器 mock 为内存态。
- `utils/engineIcons.ts`：新增 `lightr_agent` key，图标用本地
  `src/assets/lightr-agent.svg?raw`（不引新依赖）。

## 3. 分发流水线（D1）

### 3.1 固定版本表（v1.60.2）

| target triple | 产物 | sha256 |
|---|---|---|
| `x86_64-pc-windows-msvc` | `goose-acp-x86_64-pc-windows-msvc.zip` | `536c6540…2f95` |
| `aarch64-apple-darwin` | `goose-acp-aarch64-apple-darwin.tar.gz` | `dc4e24dd…c234` |
| `x86_64-apple-darwin` | `goose-acp-x86_64-apple-darwin.tar.gz` | `5bdc762a…840b` |
| `x86_64-unknown-linux-gnu` | `goose-acp-x86_64-unknown-linux-gnu.tar.gz` | `75cc2800…a261` |
| `aarch64-unknown-linux-gnu` | `goose-acp-aarch64-unknown-linux-gnu.tar.gz` | `fb219b5c…97c3` |

完整校验值见 `research/goose-acp-research.md`。

### 3.2 新增 `scripts/ensure-goose-acp.mjs`

- 目标三元组：`LIGHTR_TARGET_TRIPLE` → `TAURI_ENV_TARGET_TRIPLE` → `rustc -vV` host。
- 已存在且哈希匹配 → 跳过；否则下载到内存/临时文件，校验 sha256 后解包。
- 产物路径：`src-tauri/binaries/goose-acp-<triple>[.exe]`。
- 解包优先 `tar -xf`（Windows 10+ / macOS / Linux 均自带 bsdtar，支持 zip 与 tar.gz）。
- 失败时打印目标 triple、URL、期望/实际哈希并退出非 0。

### 3.3 接线

- `tauri.conf.json`：`bundle.externalBin = ["binaries/goose-acp"]`。
- `scripts/prepare-tauri-build.mjs`：在 `pnpm build` 之前调用
  `ensure-goose-acp.mjs`（Tauri 校验 externalBin 前完成放置）。
- `tauri-dev.bat`：启动前调用同一脚本（开发态 `cargo run` 也能解析）。
- `.gitignore`：忽略 `src-tauri/binaries/`（二进制不入库）。

## 4. 目录隔离与环境变量（D4）

`GOOSE_PATH_ROOT=<real home>/.lightr-vibe/lightr-vibe/engines/lightr`
（必须是绝对路径，启动前 `create_dir_all`）。goose 会在其下创建
`config/ data/ state/ .agents/`。

仅当 `env_profile == LightrAgent` 时追加：

```
GOOSE_PATH_ROOT=<abs>
CONTEXT_FILE_NAMES=[".lightvibe/RULES.md","AGENTS.md"]
GOOSE_DISABLE_KEYRING=1
GOOSE_PROVIDER=<provider>            # 非空才写
GOOSE_MODEL=<model>
GOOSE_PROVIDER__API_KEY=<apiKey>
GOOSE_PROVIDER__HOST=<baseUrl>       # 非空才写
```

**provider 专属变量（实机验证后新增）**：goose 的 `anthropic` provider 实际读
`ANTHROPIC_API_KEY` / `ANTHROPIC_HOST`，**不认** `GOOSE_PROVIDER__API_KEY`
（通用变量只作前向兼容）。因此按 provider 额外注入：

| provider | key 变量 | host 变量 |
|---|---|---|
| anthropic / claude | `ANTHROPIC_API_KEY` | `ANTHROPIC_HOST` |
| openai | `OPENAI_API_KEY` | `OPENAI_HOST` |
| google / gemini | `GOOGLE_API_KEY` | `GOOGLE_HOST` |
| openrouter | `OPENROUTER_API_KEY` | `OPENROUTER_HOST` |
| ollama | — | `OLLAMA_HOST` |

未知 provider 只写通用变量，不猜专属变量。

### 4.1 身份品牌化（system prompt 模板）

goose 的身份写在编译进二进制的 `crates/goose/src/prompts/system.md`：
`You are a general-purpose AI agent called goose, ...`。ACP 的 `session/new`
没有客户端 systemPrompt 字段，但 goose 支持**用户模板覆盖**：
`prompt_template::render_template` 优先读取 `<config_dir>/prompts/<name>`。

因此由应用负责写入品牌模板：

- 资源：`src-tauri/assets/lightr-system.md`（基于 goose v1.60.2 的 system.md，
  只替换身份两行，**保留全部 jinja 占位符**）。
- 路径：`<GOOSE_PATH_ROOT>/config/prompts/system.md`。
- 策略：仅在文件不存在时写入（`ensure_branded_prompts`），避免覆盖用户自定义；
  写入失败只记日志，不阻断引擎启动。
- 模板内容额外要求模型：始终自称 Lightr Agent，不提底层运行时/SDK/模型供应商
  （除非用户明确问实现细节）。
- 协议层 `agentInfo.name` 仍是上游 `goose`；`acp.rs` 对 `LaunchKind::Bundled`
  用注册表显示名覆写 `AgentInfo.name`，避免 UI 透出 vendor 名。
- 版本固定：goose 升级时需同步更新该模板，否则会丢失上游新增的提示段。

### 4.2 技能目录（短路径）

goose 只扫描 `<GOOSE_PATH_ROOT>/config/skills`（以及 `~/.agents/skills`、
`<project>/.agents/skills`、`.goose/skills`、`.claude/skills`）。隔离后长路径
`~/.lightr-vibe/lightr-vibe/engines/lightr/config/skills` 对用户不友好。

方案：用户只使用短目录 `~/.lightr-vibe/lightr-vibe/skills`；
`apply_env` 在每次启动内置引擎前，把它**覆盖复制**到
`<GOOSE_PATH_ROOT>/config/skills`（`sync_skills`）。

- 复制策略：递归覆盖文件、不删除目标目录里多余的内容（避免误删用户手放文件）。
- 技能格式：`<name>/SKILL.md`（YAML frontmatter: name/description）。
- 设置页展示该短路径 + 「打开目录」；`lightr_agent_skills_dir` 负责创建并返回。
- 复用：`~/.claude/skills` 与项目 `.agents/skills` 仍由 goose 直接读取。
- 生效时机：新建/重连会话（启动时同步一次）。

`GOOSE_DISABLE_KEYRING=1`：key 由本应用设置卡管理，避免系统钥匙串弹窗与二源冲突。
`CONTEXT_FILE_NAMES` 以 JSON 数组字符串传递（goose 的 env 解析会按 JSON 反序列化）。

## 5. 默认引擎迁移（D2）

`default_engine_wire()`：

1. `settings.json.defaultEngineId` 合法 → 原样返回。
2. 否则检测“既有安装”：`~/.lightr-vibe/lightr-vibe/` 下任一存在
   `projects.json` / `sessions-index.json` / `tasks.json` / `settings.json` / `sessions/`
   → 返回 `open_code`（老用户不变）。
3. 否则 → `lightr_agent`（新装开箱即用）。

不写回、不迁移数据；结果确定且可单测（注入临时目录）。

## 6. 前端改动

- `AgentManageView.vue`：详情三分支
  `open_code → OpencodeDetail`、`lightr_agent → LightrAgentDetail`、其余 → `EngineDetail`。
- `LightrAgentDetail.vue`（新）：
  - 头部：图标、`Lightr Agent`、`内置` 徽章、版本。
  - 状态：内置文件可用性 + 预检面板（复用 `PrecheckPanel`）。
  - 表单：provider（输入/常用预设）、model、API Key（password）、Base URL；
    保存/重置；保存成功 toast。
  - 未配置 provider/model 时顶部提示“未配置模型”，并给“去填写”锚点。
- `engineService.mockList()` 增加 `lightr_agent`（`available:true`）；
  对应 mock detect 返回 `installed:true`，保持列表与检测口径一致。
- 新建会话弹窗与消息输入框无需改动：引擎列表来自注册表。

## 7. 错误与降级

| 场景 | 行为 |
|---|---|
| 内置二进制缺失/架构不支持 | `available=false`；详情页显示“内置引擎文件缺失，请重新安装应用”；spawn 前返回明确 Err |
| 未配置 provider/model | 连接可用，但界面提示“未配置模型”；发送前引导到设置卡 |
| 设置文件损坏 | 读默认空值，不崩；保存时原子覆盖 |
| 上游 ACP 握手失败 | 沿用现有超时/错误卡（`acp.rs` 既有逻辑） |
| 浏览器 dev | 走 mock 双通道，显示既有 mock 提示条 |

## 8. 兼容与回滚

- 不回改任何既有 wire 名；`lightr_agent` 是新增值。
- 回滚：移除 `BUILTIN_AGENT_TYPES` 中的变体与 `externalBin` 配置即可；
  `default_engine_wire()` 对未知值已有回退；已落盘的 `lightr_agent` 会话在回滚后
  不可连接（仅影响回滚开发分支，正式版不再回滚）。
- `src-tauri/binaries/` 不入库，回滚无残留。

## 9. 测试策略

- Rust 单测（`cargo test`，src-tauri）：
  - `AgentType` wire 往返 + 既有 wire 不变 + 变体数量更新。
  - `resolve_spawn(Bundled)` 四段解析（临时目录 + env override）。
  - `apply_lightr_env`：仅 LightrAgent 注入；空值不注入；路径为绝对路径。
  - `default_engine_wire` 三种分支（设置存在 / 既有数据 / 全新）。
  - 设置 JSON 读写往返与损坏回退。
- 前端：`pnpm build`（vue-tsc）必须通过；无测试框架，按 spec 手动验证。
- 手工冒烟（`pnpm dev:tauri`）：
  - AC1/AC2/AC3/AC4/AC6/AC7/AC8/AC9/AC10 逐条。
  - 回归：OpenCode/Claude/Codex 检测与连接。
- 打包验证：`pnpm build:tauri` 产出的安装包内含 `goose-acp.exe`（Windows）。

## 10. 依赖变化

- 前端：0 新依赖（图标用本地 SVG）。
- Rust：0 新依赖（复用现有 std / tauri / serde / serde_json）。
- 构建脚本：0 新 npm 依赖（Node 内置 `https`/`crypto`/`child_process`）。
