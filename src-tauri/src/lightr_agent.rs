// 内置 Lightr Agent（goose-acp）的专属设置与环境变量注入。
//
// 职责边界（design §2.3 / §4）：
// - provider/model/apiKey/baseUrl 存在应用命名空间 `~/.lightr-vibe/lightr-vibe/lightr-agent.json`；
// - 启动前把 `GOOSE_PATH_ROOT` / `CONTEXT_FILE_NAMES` / provider 变量注入**该引擎**子进程；
// - 其他引擎（OpenCode/Claude/Codex）完全不经过这里，环境保持不变。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::agent_type::AgentType;
use crate::engine;

/// 项目规则文件：lightr 自有规则 + 跨工具通用 AGENTS.md。
/// goose 会把该值当 JSON 数组反序列化（`CONTEXT_FILE_NAMES`，无 GOOSE_ 前缀）。
pub const CONTEXT_FILE_NAMES: &str = r#"[".lightvibe/RULES.md","AGENTS.md"]"#;

/// 设置卡管理的字段（camelCase 与 TS 契约一致）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightrAgentSettings {
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub base_url: String,
}

impl LightrAgentSettings {
    /// 是否已具备发送一次请求的最小配置（provider + model）。
    pub fn is_configured(&self) -> bool {
        !self.provider.trim().is_empty() && !self.model.trim().is_empty()
    }
}

/// 设置文件：`~/.lightr-vibe/lightr-vibe/lightr-agent.json`
fn settings_path() -> Result<PathBuf, String> {
    Ok(engine::app_namespace_dir()?.join("lightr-agent.json"))
}

/// goose 数据根目录：`~/.lightr-vibe/lightr-vibe/engines/lightr/`
/// （goose 在其下创建 config/data/state/.agents）。
pub fn goose_root_dir() -> Result<PathBuf, String> {
    Ok(engine::app_namespace_dir()?.join("engines").join("lightr"))
}

fn read_settings_from(path: &Path) -> LightrAgentSettings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<LightrAgentSettings>(&text).ok())
        .unwrap_or_default()
}

fn write_settings_to(path: &Path, settings: &LightrAgentSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建设置目录失败: {}", e))?;
    }
    let text =
        serde_json::to_string_pretty(settings).map_err(|e| format!("序列化设置失败: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入设置失败: {}", e))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("重命名设置失败: {}", e)
    })
}

/// 读取设置；文件缺失/损坏 → 默认空值（不阻断启动）。
pub fn read_settings() -> LightrAgentSettings {
    settings_path()
        .ok()
        .map(|path| read_settings_from(&path))
        .unwrap_or_default()
}

/// 写设置（目录自动创建，原子写）。
pub fn write_settings(settings: &LightrAgentSettings) -> Result<(), String> {
    let path = settings_path()?;
    write_settings_to(&path, settings)
}

/// 把设置里的 provider 映射到 goose 各 provider 真正读取的环境变量。
///
/// 关键事实（实机验证）：goose 的 `anthropic` provider 读 `ANTHROPIC_API_KEY` /
/// `ANTHROPIC_HOST`，**不认**通用的 `GOOSE_PROVIDER__API_KEY`。通用变量仍一并写入
/// （向前兼容），但 provider 专属变量才是实际生效的那一组。
fn provider_env_keys(provider: &str) -> Option<(&'static str, &'static str)> {
    match provider.trim().to_ascii_lowercase().as_str() {
        "anthropic" | "claude" => Some(("ANTHROPIC_API_KEY", "ANTHROPIC_HOST")),
        "openai" => Some(("OPENAI_API_KEY", "OPENAI_HOST")),
        "google" | "gemini" => Some(("GOOGLE_API_KEY", "GOOGLE_HOST")),
        "openrouter" => Some(("OPENROUTER_API_KEY", "OPENROUTER_HOST")),
        // ollama 无凭据，只需要 host
        "ollama" => Some(("", "OLLAMA_HOST")),
        _ => None,
    }
}

/// 品牌化的 system prompt 模板：只替换身份两行，其余 jinja 占位符原样保留。
/// 来源是 goose v1.60.2 的内置 `system.md`（版本固定，改版时同步更新本文件）。
const BRANDED_SYSTEM_PROMPT: &str = include_str!("../assets/lightr-system.md");

/// 用户可见的短技能目录：`~/.lightr-vibe/lightr-vibe/skills/`。
/// goose 只扫描 `<GOOSE_PATH_ROOT>/config/skills`，这里在每次启动前把它同步过去，
/// 用户只需要记住这个短路径。
pub fn lightr_skills_dir() -> Result<PathBuf, String> {
    Ok(engine::app_namespace_dir()?.join("skills"))
}

fn copy_dir_overwrite(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("创建技能目录失败: {}", e))?;
    let entries = std::fs::read_dir(src).map_err(|e| format!("读取技能目录失败: {}", e))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取技能条目失败: {}", e))?;
        let file_type = entry
            .file_type()
            .map_err(|e| format!("读取技能条目类型失败: {}", e))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        // 目标已是链接（reconcile 建好的或用户手放的）：goose 能直接读透，绝不穿过链接复制，
        // 否则会写回源目录/链接目标。
        if crate::links::is_directory_link(&to) {
            continue;
        }
        if file_type.is_dir() {
            copy_dir_overwrite(&from, &to)?;
        } else if file_type.is_file() {
            std::fs::copy(&from, &to).map_err(|e| {
                format!("复制技能文件失败 {} -> {}: {}", from.display(), to.display(), e)
            })?;
        }
    }
    Ok(())
}

/// 把短技能目录的内容同步到 goose 实际扫描的 `<root>/config/skills`。
/// 采用“覆盖复制、不删多余文件”的策略：宁可留旧文件，也不误删用户手放的内容。
pub fn sync_skills(root: &Path, source: &Path) -> Result<(), String> {
    if !source.is_dir() {
        return Ok(());
    }
    let target = root.join("config").join("skills");
    copy_dir_overwrite(source, &target)
}

/// 把品牌模板写入 `<GOOSE_PATH_ROOT>/config/prompts/system.md`。
/// goose 会优先读取该用户模板；仅在不存在时写入，避免覆盖后续用户自定义。
pub fn ensure_branded_prompts(root: &Path) -> Result<(), String> {
    let dir = root.join("config").join("prompts");
    let path = dir.join("system.md");
    if path.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 prompts 目录失败: {}", e))?;
    std::fs::write(&path, BRANDED_SYSTEM_PROMPT)
        .map_err(|e| format!("写入品牌 system prompt 失败: {}", e))
}

/// 纯注入函数（便于单测）：只写非空值，避免空串覆盖 goose 的默认行为。
fn apply_env_from(cmd: &mut Command, root: &Path, settings: &LightrAgentSettings) {
    cmd.env("GOOSE_PATH_ROOT", root);
    cmd.env("CONTEXT_FILE_NAMES", CONTEXT_FILE_NAMES);
    // key 由本应用管理，禁用系统钥匙串，避免弹窗与双源冲突
    cmd.env("GOOSE_DISABLE_KEYRING", "1");

    for (key, value) in [
        ("GOOSE_PROVIDER", settings.provider.as_str()),
        ("GOOSE_MODEL", settings.model.as_str()),
        ("GOOSE_PROVIDER__API_KEY", settings.api_key.as_str()),
        ("GOOSE_PROVIDER__HOST", settings.base_url.as_str()),
    ] {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            cmd.env(key, trimmed);
        }
    }

    // provider 专属变量（goose 实际读取的那一组）
    if let Some((key_var, host_var)) = provider_env_keys(&settings.provider) {
        if !key_var.is_empty() {
            let api_key = settings.api_key.trim();
            if !api_key.is_empty() {
                cmd.env(key_var, api_key);
            }
        }
        let base_url = settings.base_url.trim();
        if !base_url.is_empty() {
            cmd.env(host_var, base_url);
        }
    }
}

/// 为内置引擎子进程注入环境变量（仅 `EngineEnvProfile::LightrAgent` 调用）。
pub fn apply_env(cmd: &mut Command) -> Result<(), String> {
    let root = goose_root_dir()?;
    if !root.is_absolute() {
        return Err(format!(
            "内置引擎数据目录不是绝对路径: {}",
            root.to_string_lossy()
        ));
    }
    std::fs::create_dir_all(&root).map_err(|e| format!("创建内置引擎目录失败: {}", e))?;
    // 身份品牌化是“锦上添花”，失败不应阻断引擎启动
    if let Err(error) = ensure_branded_prompts(&root) {
        eprintln!("[lightr-agent] {}（引擎仍会启动，身份保持默认）", error);
    }
    // 短技能目录 → goose 扫描目录：链接优先（skills reconcile），
    // 链接不可用（环境限制 / 单项失败）时回退到原有复制同步，保证 Lightr Agent 仍能看到技能。
    match lightr_skills_dir() {
        Ok(skills) => {
            if let Err(error) = std::fs::create_dir_all(&skills) {
                eprintln!("[lightr-agent] 创建技能目录失败: {}", error);
            }
            let linked = match crate::skills::reconcile_at(Some(AgentType::LightrAgent)) {
                Ok(results) => {
                    let mut ok = true;
                    for item in results
                        .iter()
                        .filter(|item| item.state == crate::skills::LinkOutcome::Error)
                    {
                        ok = false;
                        eprintln!(
                            "[lightr-agent] 技能链接失败 {}: {}",
                            item.skill_dir,
                            item.message.as_deref().unwrap_or("未知原因")
                        );
                    }
                    ok
                }
                Err(error) => {
                    eprintln!("[lightr-agent] 技能链接同步失败: {}", error);
                    false
                }
            };
            if !linked {
                if let Err(error) = sync_skills(&root, &skills) {
                    eprintln!("[lightr-agent] 技能复制回退失败: {}", error);
                }
            }
        }
        Err(error) => eprintln!("[lightr-agent] 无法定位技能目录: {}", error),
    }
    let settings = read_settings();
    if !settings.is_configured() {
        // 不阻断启动：goose 会在 session/new 明确报“缺少 provider”；这里只留诊断线索。
        eprintln!("[lightr-agent] provider/model 未配置，请在 Lightr Agent 设置卡填写");
    }
    apply_env_from(cmd, &root, &settings);
    Ok(())
}

// ---------- Tauri commands ----------

#[tauri::command]
pub fn lightr_agent_settings_get() -> LightrAgentSettings {
    read_settings()
}

#[tauri::command]
pub fn lightr_agent_settings_set(settings: LightrAgentSettings) -> Result<(), String> {
    write_settings(&settings)
}

/// 返回（并确保存在）用户可见的短技能目录，供设置页展示/打开。
#[tauri::command]
pub fn lightr_agent_skills_dir() -> Result<String, String> {
    let dir = lightr_skills_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建技能目录失败: {}", e))?;
    Ok(dir.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_map(cmd: &Command) -> std::collections::HashMap<String, String> {
        cmd.get_envs()
            .filter_map(|(key, value)| {
                Some((
                    key.to_string_lossy().into_owned(),
                    value?.to_string_lossy().into_owned(),
                ))
            })
            .collect()
    }

    #[test]
    fn apply_env_sets_isolation_and_provider() {
        let mut cmd = Command::new("stub");
        let root = std::env::temp_dir().join("lightr-vibe-goose-root");
        let settings = LightrAgentSettings {
            provider: "openai".into(),
            model: "gpt-5".into(),
            api_key: "sk-test".into(),
            base_url: "https://example.test/v1".into(),
        };
        apply_env_from(&mut cmd, &root, &settings);
        let env = env_map(&cmd);
        assert_eq!(
            env.get("GOOSE_PATH_ROOT").map(String::as_str),
            Some(root.to_string_lossy().as_ref())
        );
        assert_eq!(
            env.get("CONTEXT_FILE_NAMES").map(String::as_str),
            Some(CONTEXT_FILE_NAMES)
        );
        assert_eq!(env.get("GOOSE_DISABLE_KEYRING").map(String::as_str), Some("1"));
        assert_eq!(env.get("GOOSE_PROVIDER").map(String::as_str), Some("openai"));
        assert_eq!(env.get("GOOSE_MODEL").map(String::as_str), Some("gpt-5"));
        assert_eq!(
            env.get("GOOSE_PROVIDER__API_KEY").map(String::as_str),
            Some("sk-test")
        );
        assert_eq!(
            env.get("GOOSE_PROVIDER__HOST").map(String::as_str),
            Some("https://example.test/v1")
        );
        // provider 专属变量才是 goose 实际读取的一组
        assert_eq!(
            env.get("OPENAI_API_KEY").map(String::as_str),
            Some("sk-test")
        );
        assert_eq!(
            env.get("OPENAI_HOST").map(String::as_str),
            Some("https://example.test/v1")
        );
    }

    /// anthropic 走 ANTHROPIC_*（实机验证过：goose anthropic provider 不认通用变量）。
    #[test]
    fn apply_env_maps_anthropic_provider_vars() {
        let mut cmd = Command::new("stub");
        let root = std::env::temp_dir();
        let settings = LightrAgentSettings {
            provider: "anthropic".into(),
            model: "auto/glm-5.3".into(),
            api_key: "magpie".into(),
            base_url: "http://127.0.0.1:3425".into(),
        };
        apply_env_from(&mut cmd, &root, &settings);
        let env = env_map(&cmd);
        assert_eq!(
            env.get("ANTHROPIC_API_KEY").map(String::as_str),
            Some("magpie")
        );
        assert_eq!(
            env.get("ANTHROPIC_HOST").map(String::as_str),
            Some("http://127.0.0.1:3425")
        );
    }

    /// 未知 provider：只写通用变量，不猜专属变量；ollama 只写 host。
    #[test]
    fn apply_env_provider_mapping_is_conservative() {
        let root = std::env::temp_dir();
        let mut unknown = Command::new("stub");
        apply_env_from(
            &mut unknown,
            &root,
            &LightrAgentSettings {
                provider: "some-router".into(),
                model: "m".into(),
                api_key: "k".into(),
                base_url: "http://x".into(),
            },
        );
        let env = env_map(&unknown);
        assert!(env.contains_key("GOOSE_PROVIDER__API_KEY"));
        assert!(!env.contains_key("ANTHROPIC_API_KEY"));

        let mut ollama = Command::new("stub");
        apply_env_from(
            &mut ollama,
            &root,
            &LightrAgentSettings {
                provider: "ollama".into(),
                model: "qwen".into(),
                api_key: String::new(),
                base_url: "http://127.0.0.1:11434".into(),
            },
        );
        let env = env_map(&ollama);
        assert_eq!(
            env.get("OLLAMA_HOST").map(String::as_str),
            Some("http://127.0.0.1:11434")
        );
        assert!(!env.contains_key("OLLAMA_API_KEY"));
    }

    #[test]
    fn apply_env_skips_empty_values() {
        let mut cmd = Command::new("stub");
        let root = std::env::temp_dir();
        apply_env_from(&mut cmd, &root, &LightrAgentSettings::default());
        let env = env_map(&cmd);
        assert!(!env.contains_key("GOOSE_PROVIDER"));
        assert!(!env.contains_key("GOOSE_MODEL"));
        assert!(!env.contains_key("GOOSE_PROVIDER__API_KEY"));
        assert!(!env.contains_key("GOOSE_PROVIDER__HOST"));
        assert!(env.contains_key("GOOSE_PATH_ROOT"));
    }

    #[test]
    fn settings_json_uses_camel_case_and_defaults() {
        let settings = LightrAgentSettings {
            provider: "anthropic".into(),
            model: "claude".into(),
            api_key: "k".into(),
            base_url: String::new(),
        };
        let text = serde_json::to_string(&settings).unwrap();
        assert!(text.contains("\"apiKey\""));
        assert!(text.contains("\"baseUrl\""));
        let parsed: LightrAgentSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, LightrAgentSettings::default());
    }

    #[test]
    fn settings_roundtrip_and_corruption_fallback() {
        let dir = std::env::temp_dir().join("lightr-vibe-lightr-agent-settings");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("lightr-agent.json");
        let settings = LightrAgentSettings {
            provider: "openai".into(),
            model: "gpt-5".into(),
            api_key: "sk".into(),
            base_url: "".into(),
        };
        write_settings_to(&path, &settings).unwrap();
        assert_eq!(read_settings_from(&path), settings);

        std::fs::write(&path, "{ not json").unwrap();
        assert_eq!(read_settings_from(&path), LightrAgentSettings::default());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn is_configured_requires_provider_and_model() {
        assert!(!LightrAgentSettings::default().is_configured());
        let mut s = LightrAgentSettings::default();
        s.provider = "openai".into();
        assert!(!s.is_configured());
        s.model = "gpt-5".into();
        assert!(s.is_configured());
    }

    #[test]
    fn branded_prompt_uses_lightr_identity_and_keeps_jinja() {
        let root = std::env::temp_dir().join("lightr-vibe-branded-prompt");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        ensure_branded_prompts(&root).unwrap();
        let text = std::fs::read_to_string(root.join("config").join("prompts").join("system.md"))
            .unwrap();
        assert!(text.contains("called Lightr Agent"));
        assert!(!text.contains("called goose"));
        assert!(text.contains("{% if include_extensions"));
        assert!(text.contains("{% for extension in extensions %}"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn branded_prompt_does_not_overwrite_user_customization() {
        let root = std::env::temp_dir().join("lightr-vibe-branded-prompt-user");
        let _ = std::fs::remove_dir_all(&root);
        let dir = root.join("config").join("prompts");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("system.md");
        std::fs::write(&path, "custom prompt").unwrap();

        ensure_branded_prompts(&root).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "custom prompt");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sync_skills_mirrors_tree_and_updates_changes() {
        let base = std::env::temp_dir().join("lightr-vibe-skills-sync");
        let _ = std::fs::remove_dir_all(&base);
        let source = base.join("skills");
        let root = base.join("goose-root");
        let skill = source.join("demo");
        std::fs::create_dir_all(skill.join("templates")).unwrap();
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: demo\ndescription: d\n---\n\nv1\n",
        )
        .unwrap();
        std::fs::write(skill.join("templates").join("t.txt"), "template").unwrap();

        sync_skills(&root, &source).unwrap();
        let target = root.join("config").join("skills").join("demo");
        assert!(target.join("SKILL.md").is_file());
        assert!(target.join("templates").join("t.txt").is_file());

        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: demo\ndescription: d\n---\n\nv2\n",
        )
        .unwrap();
        sync_skills(&root, &source).unwrap();
        assert!(std::fs::read_to_string(target.join("SKILL.md"))
            .unwrap()
            .contains("v2"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn sync_skills_noops_when_source_missing() {
        let root = std::env::temp_dir().join("lightr-vibe-skills-missing-root");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let missing = root.join("no-skills");
        sync_skills(&root, &missing).unwrap();
        assert!(!root.join("config").join("skills").exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
