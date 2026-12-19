// 引擎静态元数据注册表（照 codeg `acp/registry.rs` 裁剪）。
// 新增引擎 = 加一个 `AgentType` 变体 + 一条 `get_agent_meta` match 臂；所有
// spawn/检测/配置路径/context-window 规则都从 `AcpAgentMeta` 数据取出，避免代码分支膨胀。
// 现有 opencode / claude_code / codex / lightr_agent 四条；
// 后两者分别为 ExternalAdapter（用户自装适配器）与 Bundled（随包 goose-acp）。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

use crate::agent_type::{AgentType, BUILTIN_AGENT_TYPES};

/// context-window 的来源策略（各引擎元数据存放位置不同）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContextWindowSource {
    /// opencode：用户配置（config.json/opencode.json/opencode.jsonc）→ models.dev 缓存目录
    OpenCodeConfigAndCatalog,
    /// 内置 Lightr Agent：读 lightr-agent.json 里每个模型自己配置的 `contextWindow`
    LightrAgentSettings,
    /// 无已知来源：返回 None（前端保持既有分母，不臆造）。claude/codex 当前使用。
    None,
}

/// 引擎专属的启动期环境变量注入策略（只有内置 Agent 需要，其他引擎完全不动环境）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineEnvProfile {
    /// 不注入任何额外变量（既有三引擎语义，行为不变）。
    None,
    /// 内置 Lightr Agent：注入 `GOOSE_*` 目录隔离 + provider 凭据（见 lightr_agent.rs）。
    LightrAgent,
}

/// 一个引擎的静态 launch 元数据。
#[derive(Debug, Clone, Copy)]
pub struct AcpAgentMeta {
    /// 该 meta 对应的引擎；`get_agent_meta` 保证与查表键一致（单测校验）。
    /// 生产代码从查表键即可推知，字段供测试与将来按 meta 反查用。
    #[allow(dead_code)]
    pub agent_type: AgentType,
    /// 显示名（UI 文案）
    pub name: &'static str,
    pub description: &'static str,
    /// 是否向 session/new 注入 MCP 服务器。OpenClaw 会拒绝任何服务器条目，
    /// 置 false 时整组不转发（含内置伴生 MCP 与用户 MCP）。
    pub supports_mcp: bool,
    /// UI 排序权重（小的在前；前端按 sortOrder + name 排序）。既有引擎恒 0，
    /// 内置 Lightr Agent 用 -1 置顶。
    pub sort_order: i32,
    pub launch: LaunchSpec,
}

/// 引擎的分发形态（照 codeg AgentDistribution 裁剪，保留三种 launch 必需形态）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchKind {
    /// 直接启动 PATH 上的可执行/子命令（opencode：`opencode acp`）。
    /// 语义同现状：resolve_spawn 走 bin_candidates + shim 回退。
    DirectCommand,
    /// 外部适配器命令（用户自装）：命令真身在 PATH 或 npm 全局 bin。
    /// spawn 时：PATH 命令 → npm 全局 bin 命令；全未命中 → 报「未安装适配器」。
    ExternalAdapter,
    /// 随应用分发的内置二进制（如 `goose-acp`）：按 bundle/exe 同级目录解析，
    /// 不走 PATH 扫描，也不下载。`bin_name` 为打包后的文件名（不含 `.exe`）。
    Bundled { bin_name: &'static str },
}

/// 引擎专属的启动/检测/配置声明式规则。
#[derive(Debug, Clone, Copy)]
pub struct LaunchSpec {
    /// resolve_bin 候选（含 .exe/.cmd/.bat；Windows 下按此顺序在 PATH 中查找）
    pub bin_candidates: &'static [&'static str],
    /// ACP 启动参数（spawn 时依次追加到 bin 后，如 `opencode acp`、
    /// `gemini --acp --skip-trust`）；ExternalAdapter 通常为空。
    pub acp_args: &'static [&'static str],
    /// spawn 时注入的环境变量（如 Pi 的 `PI_ACP_ENABLE_EMBEDDED_CONTEXT`）。
    pub extra_env: &'static [(&'static str, &'static str)],
    /// spawn 时移除的环境变量（泄漏会让子进程上游鉴权失败）
    pub env_strip: &'static [&'static str],
    /// 版本检测命令参数（如 `--version`）
    pub detect_args: &'static [&'static str],
    /// ACP 能力检测命令参数（如 `acp --help`；退出码 0 = 可用）
    pub acp_probe_args: &'static [&'static str],
    /// 配置文件路径规则（相对 home 的片段）；None = 无独立配置文件
    pub config_path: Option<&'static [&'static str]>,
    /// context-window 查找策略
    pub context_window: ContextWindowSource,
    /// 分发形态（DirectCommand = 现状；ExternalAdapter = 用户自装适配器）
    pub kind: LaunchKind,
    /// ExternalAdapter 专用：npm 包规格（如 `@agentclientprotocol/claude-agent-acp`），
    /// **仅用于错误提示里的安装命令指引**（`npm i -g <package>`），不触发任何下载。
    /// DirectCommand 时为 None。
    pub install_hint: Option<&'static str>,
    /// 启动期环境变量注入策略（`None` = 完全不改环境；内置引擎走 LightrAgent）。
    pub env_profile: EngineEnvProfile,
}

/// opencode 声明（承载 acp.rs:133-206、agent.rs:76/103/193/201、acp.rs:943-1079 的常量）。
const OPENCODE_META: AcpAgentMeta = AcpAgentMeta {
    agent_type: AgentType::OpenCode,
    name: "OpenCode",
    description: "支持 ACP（Agent Client Protocol）的开源编码 Agent",
    supports_mcp: true,
    sort_order: 0,
    launch: LaunchSpec {
        // Windows 需覆盖 version-fox 的 .cmd/.bat shim；类 Unix 只有裸名
        bin_candidates: if cfg!(windows) {
            &["opencode.exe", "opencode.cmd", "opencode.bat", "opencode"]
        } else {
            &["opencode"]
        },
        acp_args: &["acp"],
        extra_env: &[],
        // 父进程可能从另一个运行中的 opencode 实例继承 server 凭据，泄漏给子进程会让
        // Zen 免费通道上游鉴权失败（-32603 Invalid credential）
        env_strip: &["OPENCODE_SERVER_USERNAME", "OPENCODE_SERVER_PASSWORD"],
        detect_args: &["--version"],
        acp_probe_args: &["acp", "--help"],
        config_path: Some(&[".config", "opencode", "opencode.jsonc"]),
        context_window: ContextWindowSource::OpenCodeConfigAndCatalog,
        kind: LaunchKind::DirectCommand,
        install_hint: None,
        env_profile: EngineEnvProfile::None,
    },
};

/// Claude Code 声明：原生 CLI 不说 ACP，经官方适配器 `claude-agent-acp`（用户自装）桥接。
/// 分发形态 = ExternalAdapter：命令真身在 PATH 或 npm 全局 bin，我们只解析、不打包、不下载。
/// 字段值来自 Step 0 实测（research §7）：支持 `--version`；`--help` 不可靠故不用；
/// 无独立可编辑配置文件（凭据由厂商 CLI 托管于 ~/.claude）。
const CLAUDE_CODE_META: AcpAgentMeta = AcpAgentMeta {
    agent_type: AgentType::ClaudeCode,
    name: "Claude Code",
    description: "Anthropic Claude 的 ACP 适配器（claude-agent-acp）",
    supports_mcp: true,
    sort_order: 0,
    launch: LaunchSpec {
        // npm 全局装的适配器命令在 Windows 上是 .cmd/.ps1 shim（无裸名/无 .exe）
        bin_candidates: if cfg!(windows) {
            &[
                "claude-agent-acp.cmd",
                "claude-agent-acp.exe",
                "claude-agent-acp.bat",
                "claude-agent-acp",
            ]
        } else {
            &["claude-agent-acp"]
        },
        acp_args: &[], // 适配器命令即 ACP 入口
        extra_env: &[],
        env_strip: &[],     // 实测：无已知需清洗变量
        detect_args: &["--version"],
        acp_probe_args: &["--version"], // 实测：--help 无输出，用 --version 当探针
        config_path: None,              // 无独立可编辑配置文件（D-cfg）
        context_window: ContextWindowSource::None,
        kind: LaunchKind::ExternalAdapter,
        install_hint: Some("@agentclientprotocol/claude-agent-acp"),
        env_profile: EngineEnvProfile::None,
    },
};

/// Codex 声明：同 Claude，经官方适配器 `codex-acp`（用户自装）桥接。
/// 字段值来自 Step 0 实测（research §7）：支持 `--version`；`--help` 会崩溃故不用。
const CODEX_META: AcpAgentMeta = AcpAgentMeta {
    agent_type: AgentType::Codex,
    name: "Codex CLI",
    description: "OpenAI Codex 的 ACP 适配器（codex-acp）",
    supports_mcp: true,
    sort_order: 0,
    launch: LaunchSpec {
        bin_candidates: if cfg!(windows) {
            &[
                "codex-acp.cmd",
                "codex-acp.exe",
                "codex-acp.bat",
                "codex-acp",
            ]
        } else {
            &["codex-acp"]
        },
        acp_args: &[],
        extra_env: &[],
        env_strip: &[],
        detect_args: &["--version"],
        acp_probe_args: &["--version"],
        config_path: None,
        context_window: ContextWindowSource::None,
        kind: LaunchKind::ExternalAdapter,
        install_hint: Some("@agentclientprotocol/codex-acp"),
        env_profile: EngineEnvProfile::None,
    },
};

/// 内置 Lightr Agent：随安装包分发的 goose-acp（LaunchKind::Bundled）。
/// 不走 PATH / npm，不下载；由 `resolve_bundled` 在 bundle 目录或可执行文件同级解析。
/// 用户目录与 provider 由 `lightr_agent.rs` 通过环境变量注入（env_profile）。
const LIGHTR_AGENT_META: AcpAgentMeta = AcpAgentMeta {
    agent_type: AgentType::LightrAgent,
    name: "Lightr Agent",
    description: "内置编码 Agent，无需安装",
    supports_mcp: true,
    sort_order: -1, // UI 列表置顶
    launch: LaunchSpec {
        // Bundled 不使用 PATH 扫描；保留裸名供 `bare_bin_name` / 诊断文案复用
        bin_candidates: if cfg!(windows) {
            &["goose-acp.exe", "goose-acp"]
        } else {
            &["goose-acp"]
        },
        acp_args: &[],
        extra_env: &[],
        env_strip: &[],
        detect_args: &["--version"],
        acp_probe_args: &["--version"],
        config_path: None, // 专属设置卡（lightr-agent.json），不用通用配置编辑器
        // 窗口来自 lightr-agent.json 的逐模型配置（由设置卡管理，不读外部引擎配置）
        context_window: ContextWindowSource::LightrAgentSettings,
        kind: LaunchKind::Bundled {
            bin_name: "goose-acp",
        },
        install_hint: None,
        env_profile: EngineEnvProfile::LightrAgent,
    },
};

/// 构造常见的外部 ACP 引擎声明：npm/厂商 CLI 已在 PATH 或 npm 全局 bin，
/// 我们只解析、不下载（与 Claude/Codex 同一语义）。
/// `windows` 候选覆盖 .cmd/.exe/.bat shim（npm 全局安装形态）。
macro_rules! external_acp_meta {
    ($variant:ident, $name:literal, $desc:literal, $bin:literal, $args:expr, $hint:expr, $env:expr) => {
        AcpAgentMeta {
            agent_type: AgentType::$variant,
            name: $name,
            description: $desc,
            supports_mcp: true,
            sort_order: 0,
            launch: LaunchSpec {
                bin_candidates: if cfg!(windows) {
                    &[
                        concat!($bin, ".cmd"),
                        concat!($bin, ".exe"),
                        concat!($bin, ".bat"),
                        $bin,
                    ]
                } else {
                    &[$bin]
                },
                acp_args: $args,
                extra_env: $env,
                env_strip: &[],
                detect_args: &["--version"],
                acp_probe_args: &["--version"],
                config_path: None,
                context_window: ContextWindowSource::None,
                kind: LaunchKind::ExternalAdapter,
                install_hint: $hint,
                env_profile: EngineEnvProfile::None,
            },
        }
    };
}

/// Gemini CLI：原生 ACP（`gemini --acp --skip-trust`）。
const GEMINI_META: AcpAgentMeta = external_acp_meta!(
    Gemini,
    "Gemini CLI",
    "Google 官方 Gemini CLI（原生 ACP）",
    "gemini",
    &["--acp", "--skip-trust"],
    Some("@google/gemini-cli"),
    &[]
);

/// Cline：自主编码 Agent（`cline --acp`）。
const CLINE_META: AcpAgentMeta = external_acp_meta!(
    Cline,
    "Cline",
    "Cline 自主编码 Agent（原生 ACP）",
    "cline",
    &["--acp"],
    Some("cline"),
    &[]
);

/// Cursor：厂商 CLI（`cursor-agent acp`），不通过 npm 分发。
const CURSOR_META: AcpAgentMeta = external_acp_meta!(
    Cursor,
    "Cursor",
    "Cursor 编码 Agent（cursor-agent acp）",
    "cursor-agent",
    &["acp"],
    None,
    &[]
);

/// Hermes Agent：Nous Research（`hermes acp`）。
const HERMES_META: AcpAgentMeta = external_acp_meta!(
    Hermes,
    "Hermes Agent",
    "Nous Research 的自我改进型 Agent（原生 ACP）",
    "hermes",
    &["acp"],
    Some("hermes-agent"),
    &[]
);

/// CodeBuddy：腾讯云（`codebuddy --acp`）。
const CODEBUDDY_META: AcpAgentMeta = external_acp_meta!(
    CodeBuddy,
    "CodeBuddy",
    "腾讯云 CodeBuddy AI 编码助手（原生 ACP）",
    "codebuddy",
    &["--acp"],
    Some("@tencent-ai/codebuddy-code"),
    &[]
);

/// Kimi Code：Moonshot（`kimi acp`）。
const KIMI_CODE_META: AcpAgentMeta = external_acp_meta!(
    KimiCode,
    "Kimi Code",
    "Moonshot AI 的 CLI 编码助手（原生 ACP）",
    "kimi",
    &["acp"],
    Some("@moonshot-ai/kimi-code"),
    &[]
);

/// Pi：通过 `pi-acp` 适配器；需要打开内嵌上下文开关。
const PI_META: AcpAgentMeta = external_acp_meta!(
    Pi,
    "Pi",
    "可自我扩展的编码 Agent（pi-acp 适配器）",
    "pi-acp",
    &[],
    Some("pi-acp"),
    &[("PI_ACP_ENABLE_EMBEDDED_CONTEXT", "true")]
);

/// Grok：xAI（`grok agent stdio`）。
const GROK_META: AcpAgentMeta = external_acp_meta!(
    Grok,
    "Grok",
    "xAI 的编码 Agent 与 CLI（原生 ACP）",
    "grok",
    &["agent", "stdio"],
    Some("@xai-official/grok"),
    &[]
);

/// OpenClaw：接受 ACP 但拒绝 session 级 MCP，故 supports_mcp=false。
const OPENCLAW_META: AcpAgentMeta = AcpAgentMeta {
    agent_type: AgentType::OpenClaw,
    name: "OpenClaw",
    description: "自托管个人 AI 助手（原生 ACP；不接受会话级 MCP）",
    supports_mcp: false,
    sort_order: 11,
    launch: LaunchSpec {
        bin_candidates: if cfg!(windows) {
            &["openclaw.cmd", "openclaw.exe", "openclaw.bat", "openclaw"]
        } else {
            &["openclaw"]
        },
        acp_args: &["acp"],
        extra_env: &[],
        env_strip: &[],
        detect_args: &["--version"],
        acp_probe_args: &["--version"],
        config_path: None,
        context_window: ContextWindowSource::None,
        kind: LaunchKind::ExternalAdapter,
        install_hint: Some("openclaw"),
        env_profile: EngineEnvProfile::None,
    },
};

/// Qoder：原生 ACP；暴露 token 用量，跨会话子代理交给前台会话。
const QODER_META: AcpAgentMeta = external_acp_meta!(
    Qoder,
    "Qoder",
    "阿里 Qoder 编码 Agent（原生 ACP）",
    "qoder",
    &["--acp"],
    Some("@qoder-ai/qodercli"),
    &[
        ("QODER_EXPOSE_TOKEN_USAGE", "1"),
        ("QODER_ENABLE_AGENT_SESSIONS", "0"),
    ]
);

/// DeepSeek Harness：通过 `deepseek-acp` 适配器。
const DEEPSEEK_META: AcpAgentMeta = external_acp_meta!(
    DeepSeek,
    "DeepSeek Harness",
    "DeepSeek Harness（deepseek-acp 适配器）",
    "deepseek-acp",
    &[],
    Some("deepseek-acp"),
    &[]
);

/// Command Code：原生 ACP。
const COMMAND_CODE_META: AcpAgentMeta = external_acp_meta!(
    CommandCode,
    "Command Code",
    "Command Code 终端编码 Agent（原生 ACP）",
    "command-code",
    &["acp"],
    Some("command-code"),
    &[]
);

/// ZCode：npm 包只是桥，需要另装官方 ZCode（Node 22+ 且带 node:sqlite）。
const ZCODE_META: AcpAgentMeta = external_acp_meta!(
    ZCode,
    "ZCode",
    "Z.ai ZCode（zcode-acp-server 桥，需先装官方 ZCode）",
    "zcode-acp-server",
    &["server"],
    Some("zcode-acp-server"),
    &[]
);

/// Kiro CLI：厂商安装器提供的 CLI（不走 npm）。
const KIRO_META: AcpAgentMeta = external_acp_meta!(
    Kiro,
    "Kiro CLI",
    "Amazon Kiro CLI（原生 ACP）",
    "kiro-cli",
    &["acp"],
    None,
    &[]
);

/// TRAE CLI：厂商安装器提供的 CLI（不走 npm）。
const TRAE_META: AcpAgentMeta = external_acp_meta!(
    Trae,
    "TRAE CLI",
    "字节 TRAE CLI（原生 ACP）",
    "traecli",
    &["acp", "serve"],
    None,
    &[]
);

/// MiniMax Code：厂商安装器提供的 CLI（不走 npm）。
const MINIMAX_CODE_META: AcpAgentMeta = external_acp_meta!(
    MiniMaxCode,
    "MiniMax Code",
    "MiniMax Code 终端 Agent（原生 ACP）",
    "mcode",
    &["acp"],
    None,
    &[]
);

/// 静态查表（infallible；枚举穷尽 match）。
pub fn get_agent_meta(agent_type: AgentType) -> AcpAgentMeta {
    match agent_type {
        AgentType::OpenCode => OPENCODE_META,
        AgentType::ClaudeCode => CLAUDE_CODE_META,
        AgentType::Codex => CODEX_META,
        AgentType::LightrAgent => LIGHTR_AGENT_META,
        AgentType::Gemini => GEMINI_META,
        AgentType::Cline => CLINE_META,
        AgentType::Cursor => CURSOR_META,
        AgentType::Hermes => HERMES_META,
        AgentType::CodeBuddy => CODEBUDDY_META,
        AgentType::KimiCode => KIMI_CODE_META,
        AgentType::Pi => PI_META,
        AgentType::Grok => GROK_META,
        AgentType::OpenClaw => OPENCLAW_META,
        AgentType::Qoder => QODER_META,
        AgentType::DeepSeek => DEEPSEEK_META,
        AgentType::CommandCode => COMMAND_CODE_META,
        AgentType::ZCode => ZCODE_META,
        AgentType::Kiro => KIRO_META,
        AgentType::Trae => TRAE_META,
        AgentType::MiniMaxCode => MINIMAX_CODE_META,
    }
}

/// 列表下发形状（照 codeg AcpAgentInfo 裁剪；camelCase 与前端契约一致）。
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AcpAgentInfo {
    /// wire 序列化（AgentType 自带 Serialize → as_wire）
    pub agent_type: AgentType,
    pub name: String,
    pub description: String,
    /// 是否启用（预留；本期恒 true）
    pub enabled: bool,
    /// 排序权重（预留；本期恒 0，前端按 sortOrder + name 排序）
    pub sort_order: i32,
    /// 是否检测通过（PATH 解析到可执行文件）
    pub available: bool,
    pub installed_version: Option<String>,
}

/// 列出所有内置引擎；available/installed_version 由实机检测填充。
/// `available` 与 `agent_detect` 口径一致（PATH **或** npm 全局 bin 可解析，D5）：
/// 仅装在 npm 全局 bin 的外部适配器（claude/codex）不会在新建弹窗里被误标「未安装」。
/// `bundle_dir` 仅 Bundled 引擎使用（Tauri resource dir）；其他引擎忽略。
pub fn list_agents(bundle_dir: Option<&Path>) -> Vec<AcpAgentInfo> {
    BUILTIN_AGENT_TYPES
        .iter()
        .map(|&agent_type| {
            let meta = get_agent_meta(agent_type);
            let available = resolve_bin_for_detect(&meta, bundle_dir).is_some();
            AcpAgentInfo {
                agent_type,
                name: meta.name.to_string(),
                description: meta.description.to_string(),
                enabled: true,
                sort_order: meta.sort_order,
                available,
                installed_version: None,
            }
        })
        .collect()
}

// ---------- 引擎化的 bin 解析（收敛 acp.rs / agent.rs 两处重复实现） ----------

/// 裸可执行名（去掉 .exe/.cmd/.bat 扩展）：供 `cmd /C` 回退交给 cmd 走 PATHEXT 解析。
/// 取 bin_candidates 首个（Windows 下如 "opencode.exe" → "opencode"）。
/// 候选名均为 'static 字面量，strip_suffix 保持 'static 生命周期。
pub fn bare_bin_name(meta: &AcpAgentMeta) -> &'static str {
    let first = meta.launch.bin_candidates.first().copied().unwrap_or("");
    first
        .strip_suffix(".exe")
        .or_else(|| first.strip_suffix(".cmd"))
        .or_else(|| first.strip_suffix(".bat"))
        .unwrap_or(first)
}

/// which 语义解析引擎可执行路径：按 meta.bin_candidates 顺序扫描 PATH。
pub fn resolve_bin(meta: &AcpAgentMeta) -> Option<String> {
    let path_var = std::env::var("PATH").ok()?;
    for dir in std::env::split_paths(&path_var) {
        for name in meta.launch.bin_candidates {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    None
}

/// 从 Windows .cmd shim 文本提取真身 exe 路径（version-fox 形态：
/// `"%dp0%\node_modules\opencode-ai\bin\opencode.exe" %*`，probe §0）。
/// 支持 `%dp0%` 与 `%~dp0` 两种占位符；替换后统一为单个路径分隔符。
///
/// **不提取 `node`/`node.exe` 解释器**（npm 形态 shim：`"%_prog%" "…\dist\index.js" %*`
/// 或 `"%dp0%\node.exe" "…\index.js"`）：那种 shim 的真身是 `node <脚本>`，脚本在
/// **另一个参数**里，只取 node.exe 会丢掉脚本 → spawn 裸 node，收到 JSON-RPC 行当作 JS
/// 抛 SyntaxError、initialize 永不响应（表现为 `timeout:10s initialize`）。此时返回
/// `None` → 上层走 `cmd /C` 回退（由 cmd 正确执行 shim，实测 ~1.8s 完成握手）。
pub fn extract_exe_from_shim(shim_text: &str, shim_dir: &str) -> Option<String> {
    let dir = shim_dir.trim_end_matches(['\\', '/']);
    let with_sep = format!("{}\\", dir);
    let mut in_quote = false;
    let mut token = String::new();
    for ch in shim_text.chars() {
        if ch == '"' {
            if in_quote {
                if token.to_ascii_lowercase().ends_with(".exe") {
                    let resolved = token
                        .replace("%~dp0\\", &with_sep)
                        .replace("%~dp0", &with_sep)
                        .replace("%dp0%\\", &with_sep)
                        .replace("%dp0%", &with_sep);
                    // node 解释器：真身在脚本参数里，不能只取解释器（见文档注释）。
                    if is_node_interpreter(&resolved) {
                        return None;
                    }
                    return Some(resolved);
                }
                token.clear();
            }
            in_quote = !in_quote;
        } else if in_quote {
            token.push(ch);
        }
    }
    None
}

/// 该路径是否为 node/node.exe 解释器（按文件名判定，忽略大小写）。
/// 出现即说明 shim 是「解释器 + 脚本」两段式，不能只取解释器。
fn is_node_interpreter(path: &str) -> bool {
    let name = path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(path)
        .to_ascii_lowercase();
    name == "node" || name == "node.exe"
}

/// 引擎 spawn 解析结果。
pub enum SpawnSpec {
    /// 直接 spawn 真身 exe（probe §0 路线 1：长驻双向 stdio 进程最干净）
    Exe(PathBuf),
    /// 末选回退：`cmd /C <bin> <subcommand>`（tauri-bridge Gotcha：.cmd 无法 CreateProcess）
    CmdFallback,
    /// ExternalAdapter 全未命中：适配器未安装，携带安装指引，spawn 时报错（不 spawn 进程）。
    NotInstalled { hint: String },
    /// Bundled 全未命中：内置二进制缺失/架构不支持，spawn 前报错并给出修复指引。
    MissingBundled { detail: String },
}

/// npm 全局 bin 目录形态：Windows 下即 `<prefix>`，类 Unix 下为 `<prefix>/bin`。
/// 独立纯函数以便单测（不真跑 npm）。
fn npm_bin_dir_from_prefix(prefix: &str, windows: bool) -> PathBuf {
    let base = PathBuf::from(prefix);
    if windows {
        base
    } else {
        base.join("bin")
    }
}

// 启动探测只查询一次，设置页重新检测 Node 或完成安装后主动刷新。
static NPM_BIN_DIR: Mutex<Option<Option<PathBuf>>> = Mutex::new(None);

pub(crate) fn refresh_npm_bin(prefix: &str) {
    let mut cached = NPM_BIN_DIR.lock().unwrap_or_else(|e| e.into_inner());
    *cached = Some(Some(npm_bin_dir_from_prefix(prefix, cfg!(windows))));
}

fn resolve_npm_global_bin_dir() -> Option<PathBuf> {
    let mut cached = NPM_BIN_DIR.lock().unwrap_or_else(|e| e.into_inner());
    cached
        .get_or_insert_with(|| {
            crate::agent::npm::global_prefix()
                .ok()
                .map(|prefix| npm_bin_dir_from_prefix(&prefix, cfg!(windows)))
        })
        .clone()
}

/// 在给定目录按 bin_candidates 顺序找命令真身（is_file 判据）。
fn candidate_in_dir(dir: &Path, bin_candidates: &[&str]) -> Option<String> {
    for name in bin_candidates {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    None
}

/// 在 npm 全局 bin 目录按 bin_candidates 找适配器命令真身（.cmd/.exe/裸名）。
fn resolve_bin_in_npm_dir(meta: &AcpAgentMeta) -> Option<String> {
    let dir = resolve_npm_global_bin_dir()?;
    candidate_in_dir(&dir, meta.launch.bin_candidates)
}

/// 检测用 resolve：Bundled 只查 bundle/exe 同级；其余 PATH 命中优先，
/// 未命中时再查询 npm 全局 bin。
pub fn resolve_bin_for_detect(meta: &AcpAgentMeta, bundle_dir: Option<&Path>) -> Option<String> {
    match meta.launch.kind {
        LaunchKind::Bundled { .. } => {
            resolve_bundled(meta, bundle_dir).map(|p| p.to_string_lossy().into_owned())
        }
        LaunchKind::DirectCommand | LaunchKind::ExternalAdapter => {
            resolve_bin(meta).or_else(|| resolve_bin_in_npm_dir(meta))
        }
    }
}

/// 内置二进制的目标三元组（仅 debug 态用于从 `src-tauri/binaries/` 定位产物）。
#[cfg(debug_assertions)]
fn host_target_triple() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some("x86_64-pc-windows-msvc"),
        ("windows", "aarch64") => Some("aarch64-pc-windows-msvc"),
        ("macos", "x86_64") => Some("x86_64-apple-darwin"),
        ("macos", "aarch64") => Some("aarch64-apple-darwin"),
        ("linux", "x86_64") => Some("x86_64-unknown-linux-gnu"),
        ("linux", "aarch64") => Some("aarch64-unknown-linux-gnu"),
        _ => None,
    }
}

/// 打包后内置二进制的文件名（`bin_name` + 平台后缀）。
pub fn bundled_bin_file_name(meta: &AcpAgentMeta) -> String {
    let base = match meta.launch.kind {
        LaunchKind::Bundled { bin_name } => bin_name,
        _ => bare_bin_name(meta),
    };
    if cfg!(windows) {
        format!("{}.exe", base)
    } else {
        base.to_string()
    }
}

/// 解析随包分发的内置二进制（纯路径判断，不 spawn、不下载）：
/// 1) 环境变量 `LIGHTR_GOOSE_ACP`（开发/排障覆盖）
/// 2) 主程序同级（安装包：Tauri 把 externalBin 放在这）
/// 3) Tauri resource dir（历史/资源打包回退）
/// 4) debug 态 `CARGO_MANIFEST_DIR/binaries/goose-acp-<triple>[.exe]`
pub fn resolve_bundled(meta: &AcpAgentMeta, bundle_dir: Option<&Path>) -> Option<PathBuf> {
    let LaunchKind::Bundled { bin_name } = meta.launch.kind else {
        return None;
    };
    let file_name = bundled_bin_file_name(meta);
    // release 构建没有 debug 产物回退，bin_name 只在 debug 分支使用
    #[cfg(not(debug_assertions))]
    let _ = bin_name;

    // 1) 显式覆盖（测试/排障）
    if let Ok(value) = std::env::var("LIGHTR_GOOSE_ACP") {
        let candidate = PathBuf::from(value);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    // 2) 主程序同级（安装包 / `cargo run` 均可）
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join(&file_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    // 3) resource 目录
    if let Some(dir) = bundle_dir {
        let candidate = dir.join(&file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    // 4) 开发态源码树内的构建产物
    #[cfg(debug_assertions)]
    {
        if let Some(triple) = host_target_triple() {
            let suffix = if cfg!(windows) { ".exe" } else { "" };
            let candidate = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("binaries")
                .join(format!("{}-{}{}", bin_name, triple, suffix));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

/// 把已解析到的路径转成 SpawnSpec：.cmd/.bat shim 尝试提取真身 exe，裸 exe 直接 spawn，
/// 提取失败/未知扩展 → `cmd /C` 回退（DirectCommand 语义）。供 PATH 与 npm 两处复用。
fn spawn_spec_from_path(bin: &str) -> SpawnSpec {
    let path = Path::new(bin);
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase());
    match ext.as_deref() {
        Some("cmd") | Some("bat") => {
            if let Ok(text) = std::fs::read_to_string(path) {
                let dir = path
                    .parent()
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default();
                if let Some(exe) = extract_exe_from_shim(&text, &dir) {
                    if Path::new(&exe).is_file() {
                        return SpawnSpec::Exe(PathBuf::from(exe));
                    }
                }
            }
            // shim 未解析出真身：交给 cmd /C 回退（DirectCommand 场景）
            SpawnSpec::CmdFallback
        }
        _ => {
            if path.is_file() {
                SpawnSpec::Exe(path.to_path_buf())
            } else {
                SpawnSpec::CmdFallback
            }
        }
    }
}

/// spawn 解析链（按 meta.launch.kind 分派，**不引用任何引擎名**）：
/// - DirectCommand：PATH bin_candidates → shim 提取真身 → cmd /C 末选（现状不变）。
/// - ExternalAdapter：PATH → npm 全局 bin → 全未命中 NotInstalled（携带安装指引）。
/// - Bundled：bundle/exe 同级 → resource → debug 产物 → 全未命中 MissingBundled。
pub fn resolve_spawn(meta: &AcpAgentMeta, bundle_dir: Option<&Path>) -> SpawnSpec {
    match meta.launch.kind {
        LaunchKind::DirectCommand => {
            if let Some(bin) = resolve_bin_for_detect(meta, bundle_dir) {
                return spawn_spec_from_path(&bin);
            }
            SpawnSpec::CmdFallback
        }
        LaunchKind::ExternalAdapter => {
            // 1) PATH 上已装的适配器命令
            if let Some(bin) = resolve_bin(meta) {
                return spawn_spec_from_path(&bin);
            }
            // 2) npm 全局 bin 下已装的适配器命令
            if let Some(bin) = resolve_bin_in_npm_dir(meta) {
                return spawn_spec_from_path(&bin);
            }
            // 3) 全未命中：适配器未安装，携带 `npm i -g <package>` 指引（不下载）
            let hint = meta
                .launch
                .install_hint
                .map(|p| p.to_string())
                .unwrap_or_else(|| meta.name.to_string());
            SpawnSpec::NotInstalled { hint }
        }
        LaunchKind::Bundled { .. } => match resolve_bundled(meta, bundle_dir) {
            Some(path) => SpawnSpec::Exe(path),
            None => SpawnSpec::MissingBundled {
                detail: "内置引擎文件缺失，请重新安装应用。".to_string(),
            },
        },
    }
}

// ---------- 全局设置（默认引擎）持久化 ----------
//
// 命名空间硬规则（tauri-bridge spec）：仅写 ~/.lightr-vibe/lightr-vibe/settings.json，
// 不触碰根下其他应用的既有数据。默认引擎存 wire 值（如 "open_code"）。

/// settings.json 形状：`{ "defaultEngineId": "open_code" }`
#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SettingsFile {
    default_engine_id: Option<String>,
}

pub(crate) fn home_dir() -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    let key = "USERPROFILE";
    #[cfg(not(target_os = "windows"))]
    let key = "HOME";
    let value = std::env::var(key).map_err(|_| format!("环境变量 {} 缺失", key))?;
    Ok(PathBuf::from(value))
}

/// 本应用命名空间：`~/.lightr-vibe/lightr-vibe/`（命名空间硬规则，只写这里）。
/// 内置 Agent 的设置与 goose 数据目录都从这里派生，避免碰 `Block/goose`。
pub(crate) fn app_namespace_dir() -> Result<PathBuf, String> {
    Ok(home_dir()?.join(".lightr-vibe").join("lightr-vibe"))
}

/// 全局设置文件路径：~/.lightr-vibe/lightr-vibe/settings.json
fn settings_path() -> Result<PathBuf, String> {
    Ok(app_namespace_dir()?.join("settings.json"))
}

/// 读取全局设置；文件缺失/损坏 → 默认值（不报错）。
fn read_settings() -> SettingsFile {
    settings_path()
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|text| serde_json::from_str::<SettingsFile>(&text).ok())
        .unwrap_or_default()
}

/// 写全局设置（目录自动创建；纯 JSON 原子写）。
fn write_settings(settings: &SettingsFile) -> Result<(), String> {
    let path = settings_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建设置目录失败: {}", e))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| format!("序列化设置失败: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入设置失败: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("重命名设置失败: {}", e)
    })
}

/// 判断一个应用命名空间目录是否已有“老用户”数据。
/// 任一 marker 存在即视为升级安装（保持既有默认引擎，不突然切到内置引擎）。
fn has_legacy_app_data(ns_dir: &Path) -> bool {
    const MARKERS: &[&str] = &[
        "projects.json",
        "sessions-index.json",
        "tasks.json",
        "settings.json",
        "agent-env.json",
    ];
    MARKERS.iter().any(|name| ns_dir.join(name).exists())
}

/// 默认引擎决策（可注入命名空间目录，便于单测）：
/// 1) settings 里显式且合法 → 原样使用；
/// 2) 有既有应用数据 → `open_code`（老用户不变）；
/// 3) 全新安装 → `lightr_agent`（开箱即用）。
fn default_engine_for(ns_dir: Option<&Path>, settings: &SettingsFile) -> String {
    if let Some(id) = settings
        .default_engine_id
        .as_deref()
        .filter(|id| AgentType::from_wire(id).is_some())
    {
        return id.to_string();
    }
    match ns_dir {
        Some(dir) if !has_legacy_app_data(dir) => AgentType::LightrAgent.as_wire().to_string(),
        _ => AgentType::OpenCode.as_wire().to_string(),
    }
}

/// 读取默认引擎 wire 值；未设置时按“新装 / 老用户”分流（见 `default_engine_for`）。
pub fn default_engine_wire() -> String {
    let settings = read_settings();
    let ns_dir = app_namespace_dir().ok();
    default_engine_for(ns_dir.as_deref(), &settings)
}

/// 写默认引擎（校验为合法 wire 名，否则报错）。
pub fn set_default_engine_wire(wire: &str) -> Result<(), String> {
    if AgentType::from_wire(wire).is_none() {
        return Err(format!("未知引擎: {}", wire));
    }
    let mut settings = read_settings();
    settings.default_engine_id = Some(wire.to_string());
    write_settings(&settings)
}

// ---------- Tauri commands ----------

/// 列出所有内置引擎（含实机可用性）。
/// Bundled 引擎用 Tauri resource dir 作为额外解析位置（安装包布局）。
#[tauri::command]
pub fn acp_list_agents(app: tauri::AppHandle) -> Vec<AcpAgentInfo> {
    let bundle_dir = app.path().resource_dir().ok();
    list_agents(bundle_dir.as_deref())
}

/// 读取默认引擎（wire 值）。
#[tauri::command]
pub fn engine_default_get() -> String {
    default_engine_wire()
}

/// 写默认引擎（wire 值；非法报错）。
#[tauri::command]
pub fn engine_default_set(engine_id: String) -> Result<(), String> {
    set_default_engine_wire(&engine_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每个内置变体都能取到一致的 agent_type（照 codeg get_agent_meta 测试风格）。
    #[test]
    fn meta_matches_builtin_variants() {
        for &at in BUILTIN_AGENT_TYPES {
            let meta = get_agent_meta(at);
            assert_eq!(meta.agent_type, at);
            assert!(!meta.name.is_empty());
        }
    }

    /// opencode 关键声明字段承载了原硬编码常量。
    #[test]
    fn opencode_meta_carries_launch_constants() {
        let meta = get_agent_meta(AgentType::OpenCode);
        assert_eq!(meta.launch.acp_args, ["acp"]);
        assert!(meta.launch.env_strip.contains(&"OPENCODE_SERVER_USERNAME"));
        assert!(meta.launch.env_strip.contains(&"OPENCODE_SERVER_PASSWORD"));
        assert_eq!(meta.launch.detect_args, &["--version"]);
        assert_eq!(meta.launch.acp_probe_args, &["acp", "--help"]);
        assert_eq!(
            meta.launch.config_path,
            Some(&[".config", "opencode", "opencode.jsonc"][..])
        );
        // 回归：opencode 保持 DirectCommand 形态，无安装指引
        assert_eq!(meta.launch.kind, LaunchKind::DirectCommand);
        assert_eq!(meta.launch.install_hint, None);
    }

    /// Claude/Codex 为 ExternalAdapter 形态，字段与 Step 0 实测一致。
    #[test]
    fn adapter_metas_declare_external_adapter() {
        let claude = get_agent_meta(AgentType::ClaudeCode);
        assert_eq!(claude.launch.kind, LaunchKind::ExternalAdapter);
        assert!(claude.launch.acp_args.is_empty());
        assert_eq!(claude.launch.env_strip, &[] as &[&str]);
        assert_eq!(claude.launch.detect_args, &["--version"]);
        assert_eq!(claude.launch.acp_probe_args, &["--version"]);
        assert_eq!(claude.launch.config_path, None);
        assert_eq!(claude.launch.context_window, ContextWindowSource::None);
        assert_eq!(
            claude.launch.install_hint,
            Some("@agentclientprotocol/claude-agent-acp")
        );
        assert!(
            claude
                .launch
                .bin_candidates
                .iter()
                .any(|c| c.starts_with("claude-agent-acp")),
            "bin_candidates 应含 claude-agent-acp*"
        );

        let codex = get_agent_meta(AgentType::Codex);
        assert_eq!(codex.launch.kind, LaunchKind::ExternalAdapter);
        assert!(codex.launch.acp_args.is_empty());
        assert_eq!(codex.launch.env_strip, &[] as &[&str]);
        assert_eq!(codex.launch.detect_args, &["--version"]);
        assert_eq!(codex.launch.acp_probe_args, &["--version"]);
        assert_eq!(codex.launch.config_path, None);
        assert_eq!(codex.launch.context_window, ContextWindowSource::None);
        assert_eq!(
            codex.launch.install_hint,
            Some("@agentclientprotocol/codex-acp")
        );
        assert!(
            codex
                .launch
                .bin_candidates
                .iter()
                .any(|c| c.starts_with("codex-acp")),
            "bin_candidates 应含 codex-acp*"
        );
    }

    /// npm 全局 bin 目录形态：Windows 即前缀，类 Unix 加 /bin。
    #[test]
    fn npm_bin_dir_from_prefix_shape() {
        assert_eq!(
            npm_bin_dir_from_prefix("C:\\npm-global", true),
            PathBuf::from("C:\\npm-global")
        );
        assert_eq!(
            npm_bin_dir_from_prefix("/usr/local", false),
            PathBuf::from("/usr/local").join("bin")
        );
    }

    /// candidate_in_dir 按候选顺序找真身；无命中返回 None。
    #[test]
    fn candidate_in_dir_matches_in_order() {
        let dir = std::env::temp_dir().join("lightr-vibe-engine-test");
        let _ = std::fs::create_dir_all(&dir);
        let exe = dir.join("codex-acp.cmd");
        let _ = std::fs::write(&exe, "@echo off\r\n");

        let found = candidate_in_dir(&dir, &["codex-acp.cmd", "codex-acp.exe"]);
        assert_eq!(found, Some(exe.to_string_lossy().into_owned()));
        assert_eq!(candidate_in_dir(&dir, &["nope-acp.exe"]), None);

        let _ = std::fs::remove_file(&exe);
    }

    /// 新接入引擎的启动参数与 codeg registry 一致（改错会让握手失败）。
    #[test]
    fn replicated_engines_have_acp_launch_specs() {
        // 与 codeg registry 对齐的启动参数（改错会让引擎握手失败）。
        let gemini = get_agent_meta(AgentType::Gemini);
        assert_eq!(gemini.launch.acp_args, ["--acp", "--skip-trust"]);
        assert_eq!(gemini.launch.install_hint, Some("@google/gemini-cli"));

        let cline = get_agent_meta(AgentType::Cline);
        assert_eq!(cline.launch.acp_args, ["--acp"]);

        let cursor = get_agent_meta(AgentType::Cursor);
        assert_eq!(cursor.launch.bin_candidates[0], "cursor-agent.cmd");
        assert_eq!(cursor.launch.acp_args, ["acp"]);
        assert!(cursor.launch.install_hint.is_none());

        let grok = get_agent_meta(AgentType::Grok);
        assert_eq!(grok.launch.acp_args, ["agent", "stdio"]);

        let pi = get_agent_meta(AgentType::Pi);
        assert_eq!(
            pi.launch.extra_env,
            [("PI_ACP_ENABLE_EMBEDDED_CONTEXT", "true")]
        );

        // 所有新引擎都声明了可执行候选与 ACP 探测参数。
        for agent in [
            AgentType::Gemini,
            AgentType::Cline,
            AgentType::Cursor,
            AgentType::Hermes,
            AgentType::CodeBuddy,
            AgentType::KimiCode,
            AgentType::Pi,
            AgentType::Grok,
            AgentType::OpenClaw,
            AgentType::Qoder,
            AgentType::DeepSeek,
            AgentType::CommandCode,
            AgentType::ZCode,
            AgentType::Kiro,
            AgentType::Trae,
            AgentType::MiniMaxCode,
        ] {
            let meta = get_agent_meta(agent);
            assert!(!meta.launch.bin_candidates.is_empty(), "{agent}");
            assert!(!meta.launch.acp_probe_args.is_empty(), "{agent}");
            assert_eq!(meta.launch.kind, LaunchKind::ExternalAdapter, "{agent}");
        }
    }

    /// 第二批引擎的特例：OpenClaw 拒收 MCP、Qoder 注入用量变量、厂商 CLI 无 npm 指引。
    #[test]
    fn second_batch_engine_specials() {
        assert!(!get_agent_meta(AgentType::OpenClaw).supports_mcp);
        assert_eq!(
            get_agent_meta(AgentType::Qoder).launch.extra_env,
            [
                ("QODER_EXPOSE_TOKEN_USAGE", "1"),
                ("QODER_ENABLE_AGENT_SESSIONS", "0")
            ]
        );
        assert_eq!(
            get_agent_meta(AgentType::DeepSeek).launch.install_hint,
            Some("deepseek-acp")
        );
        assert_eq!(
            get_agent_meta(AgentType::ZCode).launch.acp_args,
            ["server"]
        );
        for agent in [AgentType::Kiro, AgentType::Trae, AgentType::MiniMaxCode] {
            let meta = get_agent_meta(agent);
            assert!(meta.launch.install_hint.is_none(), "{agent}");
            assert!(meta.supports_mcp, "{agent}");
        }
    }

    /// list_agents 覆盖所有内置变体。
    #[test]
    fn list_agents_covers_builtins() {
        let agents = list_agents(None);
        assert_eq!(agents.len(), BUILTIN_AGENT_TYPES.len());
        assert_eq!(agents[0].agent_type.as_wire(), "open_code");
        assert!(agents.iter().any(|a| a.agent_type.as_wire() == "claude_code"));
        assert!(agents.iter().any(|a| a.agent_type.as_wire() == "codex"));
        assert!(agents.iter().any(|a| a.agent_type.as_wire() == "gemini"));
        assert!(agents.iter().any(|a| a.agent_type.as_wire() == "grok"));
        let lightr = agents
            .iter()
            .find(|a| a.agent_type.as_wire() == "lightr_agent")
            .expect("list_agents 应包含内置 Lightr Agent");
        assert_eq!(lightr.name, "Lightr Agent");
        assert_eq!(lightr.sort_order, -1);
    }

    /// 内置引擎声明：Bundled + 专属 env profile + 无数值安装指引。
    #[test]
    fn lightr_meta_declares_bundled() {
        let meta = get_agent_meta(AgentType::LightrAgent);
        assert_eq!(
            meta.launch.kind,
            LaunchKind::Bundled {
                bin_name: "goose-acp"
            }
        );
        assert_eq!(meta.launch.env_profile, EngineEnvProfile::LightrAgent);
        assert_eq!(meta.launch.config_path, None);
        // 逐模型窗口来自内置引擎自己的设置文件
        assert_eq!(
            meta.launch.context_window,
            ContextWindowSource::LightrAgentSettings
        );
        assert_eq!(meta.launch.install_hint, None);
        assert_eq!(meta.launch.detect_args, &["--version"]);
        assert_eq!(meta.launch.acp_probe_args, &["--version"]);
        assert_eq!(meta.sort_order, -1);
        assert_eq!(bare_bin_name(&meta), "goose-acp");
    }

    /// Bundled 优先从给定 bundle 目录解析（安装包布局）。
    #[test]
    fn bundled_resolves_from_bundle_dir() {
        let dir = std::env::temp_dir().join("lightr-vibe-bundled-test");
        let _ = std::fs::create_dir_all(&dir);
        let meta = get_agent_meta(AgentType::LightrAgent);
        let file = dir.join(bundled_bin_file_name(&meta));
        std::fs::write(&file, b"stub").unwrap();

        let found = resolve_bundled(&meta, Some(&dir));
        assert_eq!(found, Some(file));

        let _ = std::fs::remove_file(&dir.join(bundled_bin_file_name(&meta)));
        let _ = std::fs::remove_dir(&dir);
    }

    /// 非 Bundled 引擎完全忽略 bundle 目录。
    #[test]
    fn non_bundled_ignores_bundle_dir() {
        let dir = std::env::temp_dir();
        let meta = get_agent_meta(AgentType::OpenCode);
        assert_eq!(resolve_bundled(&meta, Some(&dir)), None);
    }

    /// 默认引擎：全新安装 → 内置 Lightr Agent。
    #[test]
    fn default_engine_new_install_is_lightr() {
        let dir = std::env::temp_dir().join("lightr-vibe-default-new");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let settings = SettingsFile::default();
        assert_eq!(
            default_engine_for(Some(&dir), &settings),
            "lightr_agent"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 默认引擎：检测到既有应用数据 → 保持 open_code（老用户不变）。
    #[test]
    fn default_engine_legacy_install_stays_opencode() {
        let dir = std::env::temp_dir().join("lightr-vibe-default-legacy");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("sessions-index.json"), "[]").unwrap();
        let settings = SettingsFile::default();
        assert_eq!(default_engine_for(Some(&dir), &settings), "open_code");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 默认引擎：显式设置优先于新装/老用户分流，非法值被忽略。
    #[test]
    fn default_engine_explicit_setting_wins() {
        let dir = std::env::temp_dir().join("lightr-vibe-default-explicit");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let settings = SettingsFile {
            default_engine_id: Some("claude_code".into()),
        };
        assert_eq!(default_engine_for(Some(&dir), &settings), "claude_code");
        let invalid = SettingsFile {
            default_engine_id: Some("bogus".into()),
        };
        assert_eq!(default_engine_for(Some(&dir), &invalid), "lightr_agent");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 裸名去扩展（cmd /C 回退用）。
    #[test]
    fn bare_bin_name_strips_executable_ext() {
        let meta = get_agent_meta(AgentType::OpenCode);
        assert_eq!(bare_bin_name(&meta), "opencode");
    }

    /// shim 提取（回归 acp.rs 既有测试：version-fox 形态）。
    #[test]
    fn shim_exe_extraction_version_fox() {
        let shim = "@echo off\r\n\"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe\" %*\r\n";
        assert_eq!(
            extract_exe_from_shim(shim, "C:\\Users\\u\\.version-fox\\sdks\\nodejs\\"),
            Some(
                "C:\\Users\\u\\.version-fox\\sdks\\nodejs\\node_modules\\opencode-ai\\bin\\opencode.exe"
                    .to_string()
            )
        );
        assert_eq!(extract_exe_from_shim("echo hello", "C:\\d"), None);
    }

    /// npm 形态 shim（claude-agent-acp）：真身是 `node <脚本>`，只取 node.exe 会丢脚本。
    /// 必须返回 None（→ cmd /C 回退），否则 spawn 裸 node 导致 initialize 永不响应。
    #[test]
    fn shim_exe_extraction_rejects_bare_node_interpreter() {
        // npm 直接形态：%dp0%\node.exe + 另一参数里的 index.js
        let npm_shim = "@echo off\r\nIF EXIST \"%dp0%\\node.exe\" (\r\n  SET \"_prog=%dp0%\\node.exe\"\r\n) ELSE (\r\n  SET \"_prog=node\"\r\n)\r\n\"%_prog%\" \"%dp0%\\node_modules\\@agentclientprotocol\\claude-agent-acp\\dist\\index.js\" %*\r\n";
        assert_eq!(
            extract_exe_from_shim(npm_shim, "C:\\Users\\u\\AppData\\Roaming\\npm\\"),
            None
        );
        // 裸 node 词元也不提取
        let bare = "\"node\" \"C:\\x\\index.js\" %*\r\n";
        assert_eq!(extract_exe_from_shim(bare, "C:\\d"), None);
    }

    #[test]
    fn node_interpreter_detection() {
        assert!(is_node_interpreter("C:\\a\\node.exe"));
        assert!(is_node_interpreter("node"));
        assert!(is_node_interpreter("C:\\x\\NODE.EXE"));
        assert!(!is_node_interpreter("C:\\a\\opencode.exe"));
        assert!(!is_node_interpreter("C:\\a\\nodejs\\claude-agent-acp.cmd"));
    }
}
