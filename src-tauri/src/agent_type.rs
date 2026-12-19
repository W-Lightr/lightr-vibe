// 引擎身份层：编译期枚举 AgentType + wire 持久化契约（照 codeg `models/agent.rs` 裁剪）。
// wire 名写入 sessions-index.json 的 engineId，**一旦落盘不可变**（改名会孤立已存会话），
// 由 `builtin_wire_names_are_unchanged` 单测锁死。
// 本期内置 `OpenCode` / `ClaudeCode` / `Codex` / `LightrAgent` 四个变体；不含 codeg 的
// `Custom` 变体（自定义引擎 Out of Scope）。`LightrAgent` 由随安装包分发的
// `goose-acp` 二进制承担（对用户展示为 “Lightr Agent”，wire 名 `lightr_agent`）。

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;

/// 会话/连接背后的引擎。新增引擎 = 加一个变体（编译器会强制补全所有 match 臂）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AgentType {
    OpenCode,
    /// Anthropic Claude Code（经官方 ACP 适配器 `claude-agent-acp` 桥接，用户自装）。
    ClaudeCode,
    /// OpenAI Codex（经官方 ACP 适配器 `codex-acp` 桥接，用户自装）。
    Codex,
    /// 内置 “Lightr Agent”：随安装包分发的 `goose-acp`（无需用户安装任何外部 CLI）。
    LightrAgent,
    /// Google Gemini CLI（原生 ACP：`gemini --acp --skip-trust`）。
    Gemini,
    /// Cline 自主编码 Agent（原生 ACP：`cline --acp`）。
    Cline,
    /// Cursor Agent CLI（原生 ACP：`cursor-agent acp`）。
    Cursor,
    /// Nous Research Hermes Agent（原生 ACP：`hermes acp`）。
    Hermes,
    /// 腾讯云 CodeBuddy（原生 ACP：`codebuddy --acp`）。
    CodeBuddy,
    /// Moonshot Kimi Code（原生 ACP：`kimi acp`）。
    KimiCode,
    /// Pi 编码 Agent（`pi-acp` 适配器）。
    Pi,
    /// xAI Grok（原生 ACP：`grok agent stdio`）。
    Grok,
    /// OpenClaw 自托管助手（原生 ACP：`openclaw acp`；不接受 session MCP）。
    OpenClaw,
    /// Alibaba Qoder（原生 ACP：`qoder --acp`）。
    Qoder,
    /// DeepSeek Harness（`deepseek-acp` 适配器）。
    DeepSeek,
    /// Command Code（原生 ACP：`command-code acp`）。
    CommandCode,
    /// ZCode（社区 ACP 桥：`zcode-acp-server server`，需官方 ZCode）。
    ZCode,
    /// Amazon Kiro CLI（厂商 CLI：`kiro-cli acp`）。
    Kiro,
    /// ByteDance TRAE CLI（厂商 CLI：`traecli acp serve`）。
    Trae,
    /// MiniMax Code（厂商 CLI：`mcode acp`）。
    MiniMaxCode,
}

/// 所有内置变体（供单测遍历穷尽性）。
pub const BUILTIN_AGENT_TYPES: &[AgentType] = &[
    AgentType::OpenCode,
    AgentType::ClaudeCode,
    AgentType::Codex,
    AgentType::LightrAgent,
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
];

impl AgentType {
    /// 稳定的 wire/持久化表示（写入 sessions-index.json 的 engineId）。
    /// 内置 wire 名是持久化契约，不可变（`claude_code` / `codex` 照 codeg
    /// `models/agent.rs:95,96` 的既有字符串，保证语义一致、将来数据互通无歧义）。
    pub fn as_wire(&self) -> &'static str {
        match self {
            AgentType::OpenCode => "open_code",
            AgentType::ClaudeCode => "claude_code",
            AgentType::Codex => "codex",
            AgentType::LightrAgent => "lightr_agent",
            AgentType::Gemini => "gemini",
            AgentType::Cline => "cline",
            AgentType::Cursor => "cursor",
            AgentType::Hermes => "hermes",
            AgentType::CodeBuddy => "code_buddy",
            AgentType::KimiCode => "kimi_code",
            AgentType::Pi => "pi",
            AgentType::Grok => "grok",
            AgentType::OpenClaw => "open_claw",
            AgentType::Qoder => "qoder",
            AgentType::DeepSeek => "deepseek",
            AgentType::CommandCode => "command_code",
            AgentType::ZCode => "zcode",
            AgentType::Kiro => "kiro",
            AgentType::Trae => "trae",
            AgentType::MiniMaxCode => "minimax_code",
        }
    }

    /// 解析 as_wire 的输出。未知 wire → None（上层报明确错误）。
    pub fn from_wire(s: &str) -> Option<Self> {
        match s {
            "open_code" => Some(AgentType::OpenCode),
            "claude_code" => Some(AgentType::ClaudeCode),
            "codex" => Some(AgentType::Codex),
            "lightr_agent" => Some(AgentType::LightrAgent),
            "gemini" => Some(AgentType::Gemini),
            "cline" => Some(AgentType::Cline),
            "cursor" => Some(AgentType::Cursor),
            "hermes" => Some(AgentType::Hermes),
            "code_buddy" => Some(AgentType::CodeBuddy),
            "kimi_code" => Some(AgentType::KimiCode),
            "pi" => Some(AgentType::Pi),
            "grok" => Some(AgentType::Grok),
            "open_claw" => Some(AgentType::OpenClaw),
            "qoder" => Some(AgentType::Qoder),
            "deepseek" => Some(AgentType::DeepSeek),
            "command_code" => Some(AgentType::CommandCode),
            "zcode" => Some(AgentType::ZCode),
            "kiro" => Some(AgentType::Kiro),
            "trae" => Some(AgentType::Trae),
            "minimax_code" => Some(AgentType::MiniMaxCode),
            _ => None,
        }
    }
}

impl fmt::Display for AgentType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_wire())
    }
}

impl Serialize for AgentType {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_wire())
    }
}

impl<'de> Deserialize<'de> for AgentType {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        AgentType::from_wire(&s).ok_or_else(|| {
            serde::de::Error::custom(format!("unknown agent type wire name: {}", s))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// wire 名不可变（照 codeg `builtin_wire_names_are_unchanged`）：
    /// 改名会静默孤立已持久化的 sessions-index.json 行。
    #[test]
    fn builtin_wire_names_are_unchanged() {
        assert_eq!(AgentType::OpenCode.as_wire(), "open_code");
        assert_eq!(AgentType::ClaudeCode.as_wire(), "claude_code");
        assert_eq!(AgentType::Codex.as_wire(), "codex");
        // 新增内置引擎不得复写既有 wire 名；`lightr_agent` 一旦落盘即不可变。
        assert_eq!(AgentType::LightrAgent.as_wire(), "lightr_agent");
    }

    /// as_wire ↔ from_wire 往返；BUILTIN 覆盖所有变体。
    #[test]
    fn wire_roundtrip_for_all_builtins() {
        for at in BUILTIN_AGENT_TYPES {
            assert_eq!(AgentType::from_wire(at.as_wire()), Some(*at));
        }
    }

    /// BUILTIN 枚举全部变体（新增变体忘补 BUILTIN 时此测失败）。
    #[test]
    fn builtin_covers_all_variants() {
        assert_eq!(BUILTIN_AGENT_TYPES.len(), 20);
        for agent in [
            AgentType::OpenCode,
            AgentType::ClaudeCode,
            AgentType::Codex,
            AgentType::LightrAgent,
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
            assert!(BUILTIN_AGENT_TYPES.contains(&agent), "missing {agent}");
        }
    }

    /// 新增内置引擎的 wire 名与 codeg 保持一致（数据互通无歧义）。
    #[test]
    fn replicated_engine_wires_match_codeg() {
        assert_eq!(AgentType::Gemini.as_wire(), "gemini");
        assert_eq!(AgentType::Cline.as_wire(), "cline");
        assert_eq!(AgentType::Cursor.as_wire(), "cursor");
        assert_eq!(AgentType::Hermes.as_wire(), "hermes");
        assert_eq!(AgentType::CodeBuddy.as_wire(), "code_buddy");
        assert_eq!(AgentType::KimiCode.as_wire(), "kimi_code");
        assert_eq!(AgentType::Pi.as_wire(), "pi");
        assert_eq!(AgentType::Grok.as_wire(), "grok");
        assert_eq!(AgentType::OpenClaw.as_wire(), "open_claw");
        assert_eq!(AgentType::Qoder.as_wire(), "qoder");
        assert_eq!(AgentType::DeepSeek.as_wire(), "deepseek");
        assert_eq!(AgentType::CommandCode.as_wire(), "command_code");
        assert_eq!(AgentType::ZCode.as_wire(), "zcode");
        assert_eq!(AgentType::Kiro.as_wire(), "kiro");
        assert_eq!(AgentType::Trae.as_wire(), "trae");
        assert_eq!(AgentType::MiniMaxCode.as_wire(), "minimax_code");
    }

    /// 内置引擎的 wire 往返（新增 `lightr_agent` 必须可稳定落盘/读回）。
    #[test]
    fn lightr_agent_wire_roundtrip() {
        assert_eq!(AgentType::LightrAgent.as_wire(), "lightr_agent");
        assert_eq!(
            AgentType::from_wire("lightr_agent"),
            Some(AgentType::LightrAgent)
        );
        assert_eq!(
            serde_json::to_string(&AgentType::LightrAgent).unwrap(),
            "\"lightr_agent\""
        );
        assert_eq!(
            serde_json::from_str::<AgentType>("\"lightr_agent\"").unwrap(),
            AgentType::LightrAgent
        );
    }

    /// 未知 wire 名拒绝解析（不静默回退）。
    #[test]
    fn unknown_wire_is_rejected() {
        assert_eq!(AgentType::from_wire("claude"), None);
        assert_eq!(AgentType::from_wire("claude_code_x"), None);
        assert_eq!(AgentType::from_wire("codex_acp"), None);
        assert_eq!(AgentType::from_wire("lightr"), None);
        assert_eq!(AgentType::from_wire("lightr-agent"), None);
        assert_eq!(AgentType::from_wire(""), None);
        assert_eq!(AgentType::from_wire("OpenCode"), None);
    }

    /// serde 走 wire：序列化为 wire 名，未知报错。
    #[test]
    fn serde_uses_wire_contract() {
        assert_eq!(serde_json::to_string(&AgentType::OpenCode).unwrap(), "\"open_code\"");
        assert_eq!(
            serde_json::from_str::<AgentType>("\"open_code\"").unwrap(),
            AgentType::OpenCode
        );
        assert_eq!(
            serde_json::to_string(&AgentType::ClaudeCode).unwrap(),
            "\"claude_code\""
        );
        assert_eq!(
            serde_json::to_string(&AgentType::Codex).unwrap(),
            "\"codex\""
        );
        assert!(serde_json::from_str::<AgentType>("\"bogus\"").is_err());
    }
}
