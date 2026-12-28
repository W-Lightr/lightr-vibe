// 内置 Lightr Agent（goose-acp）的专属设置与环境变量注入。
//
// 职责边界（design §2.3 / §4）：
// - provider/apiKey/baseUrl + **多模型列表**存在应用命名空间
//   `~/.lightr-vibe/lightr-vibe/lightr-agent.json`；
// - 启动前把 `GOOSE_PATH_ROOT` / `CONTEXT_FILE_NAMES` / provider 变量注入**该引擎**子进程；
// - 当前选中模型的上下文窗口 / 输出上限写入**每会话的运行时配置文件**（经
//   `GOOSE_ADDITIONAL_CONFIG_FILES` 注入），goose 每次读取配置都会重新加载该文件，
//   因此会话中途切模型/改设置后无需重启进程即可生效；
// - 其他引擎（OpenCode/Claude/Codex）完全不经过这里，环境保持不变。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::agent_type::AgentType;
use crate::engine;

/// 项目规则文件：lightr 自有规则 + 跨工具通用 AGENTS.md。
/// goose 会把该值当 JSON 数组反序列化（`CONTEXT_FILE_NAMES`，无 GOOSE_ 前缀）。
pub const CONTEXT_FILE_NAMES: &str = r#"[".lightvibe/RULES.md","AGENTS.md"]"#;

/// 单个模型的用户配置。`contextWindow` / `maxTokens` 留空表示不覆盖上游默认
/// （goose 自己解析；查不到时回退 `DEFAULT_CONTEXT_LIMIT = 128_000`）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightrModelSettings {
    /// 上游模型 id（OpenAI `/models` 返回的 id，也是 goose 的 `GOOSE_MODEL`）
    #[serde(default)]
    pub id: String,
    /// 上下文窗口（tokens）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    /// 单次最大输出（tokens）→ `GOOSE_MAX_TOKENS`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u64>,
    /// 该模型是否接受图片输入。
    /// `None` = 交给 goose 的模型目录判断；`Some(true)` = 应用显式声明支持，
    /// 让内置引擎对目录里没有的自定义网关模型也把图片发出去（而不是替换成占位符）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_vision: Option<bool>,
}

impl LightrModelSettings {
    /// 有效窗口（0 视为未设置）。
    pub fn context_window(&self) -> Option<u64> {
        self.context_window.filter(|v| *v > 0)
    }

    /// 有效输出上限（0 视为未设置）。
    pub fn max_tokens(&self) -> Option<u64> {
        self.max_tokens.filter(|v| *v > 0)
    }
}

/// 设置卡管理的字段（camelCase 与 TS 契约一致）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightrAgentSettings {
    #[serde(default)]
    pub provider: String,
    /// 当前选中模型（`models` 里的 id；也允许手工填写未登记的 id）
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub base_url: String,
    /// 用户添加的模型（可多个；旧的单模型配置自动兼容：`models` 为空）
    #[serde(default)]
    pub models: Vec<LightrModelSettings>,
}

impl LightrAgentSettings {
    /// 是否已具备发送一次请求的最小配置（provider + model）。
    pub fn is_configured(&self) -> bool {
        !self.provider.trim().is_empty() && !self.model.trim().is_empty()
    }

    /// 按模型 id 查找（去空白、大小写不敏感）。空 id → None。
    pub fn find_model(&self, id: &str) -> Option<&LightrModelSettings> {
        let id = id.trim();
        if id.is_empty() {
            return None;
        }
        self.models
            .iter()
            .find(|m| m.id.trim().eq_ignore_ascii_case(id))
    }

    /// 当前选中模型对应的配置。
    pub fn active_model(&self) -> Option<&LightrModelSettings> {
        self.find_model(&self.model)
    }

    /// 前端/启动期解析上下文窗口：`model` 为空时用当前选中模型。
    /// 未登记该模型 → None（不臆造，goose 保持自己的解析）。
    pub fn context_window_for(&self, model: &str) -> Option<u64> {
        let entry = if model.trim().is_empty() {
            self.active_model()
        } else {
            self.find_model(model)
        };
        entry.and_then(LightrModelSettings::context_window)
    }

    /// 指定模型的输出上限：`model` 为空时用当前选中模型。
    pub fn max_tokens_for(&self, model: &str) -> Option<u64> {
        let entry = if model.trim().is_empty() {
            self.active_model()
        } else {
            self.find_model(model)
        };
        entry.and_then(LightrModelSettings::max_tokens)
    }

    /// 保存前规整：去空白、去空模型、按 id 去重（大小写不敏感）、丢弃 0 值；
    /// 模型列表非空时保证 `model` 指向列表内的项。
    pub fn normalize(&mut self) {
        self.provider = self.provider.trim().to_string();
        self.model = self.model.trim().to_string();
        self.api_key = self.api_key.trim().to_string();
        self.base_url = self.base_url.trim().to_string();

        let mut seen = std::collections::HashSet::new();
        self.models.retain_mut(|model| {
            model.id = model.id.trim().to_string();
            model.context_window = model.context_window.filter(|v| *v > 0);
            model.max_tokens = model.max_tokens.filter(|v| *v > 0);
            !model.id.is_empty() && seen.insert(model.id.to_ascii_lowercase())
        });

        if !self.models.is_empty()
            && !self
                .models
                .iter()
                .any(|m| m.id.eq_ignore_ascii_case(&self.model))
        {
            self.model = self.models[0].id.clone();
        }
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

// ---------- 每会话运行时配置（窗口 / 输出上限） ----------

/// 运行时配置目录：`<GOOSE_PATH_ROOT>/config/lightr-runtime/`。
/// goose 只扫描 `config/` 下的已知项（config.yaml / skills / prompts），该子目录不会干扰。
const RUNTIME_DIR: &str = "lightr-runtime";
/// 会话 id 只含 `[A-Za-z0-9-_]`（`ses-xxxx`）；防御性地替换其他字符，避免路径穿越。
fn safe_conn_id(conn_id: &str) -> String {
    let mut out: String = conn_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if out.is_empty() {
        out.push_str("session");
    }
    out
}

/// 某连接的运行时配置文件路径。
pub fn runtime_config_path(root: &Path, conn_id: &str) -> PathBuf {
    root.join("config")
        .join(RUNTIME_DIR)
        .join(format!("{}.json", safe_conn_id(conn_id)))
}

/// 每会话运行时配置键：切换 UI 执行模式时同步给 goose。
/// `auto` → `auto`；`confirm` / `plan` → `approve`（前端负责进一步窄化 plan 放行范围）。
const RUNTIME_GOOSE_MODE_KEY: &str = "GOOSE_MODE";

/// 记录该会话当前选中的模型，便于设置变更时按同一模型重算限制（goose 忽略此键）。
const RUNTIME_MODEL_KEY: &str = "LIGHTR_MODEL";

/// UI 执行模式 → goose 权限模式（Context7 goose 权限文档：auto / approve）。
pub fn goose_mode_for_execution_mode(mode: &str) -> &'static str {
    match mode {
        "confirm" | "plan" => "approve",
        _ => "auto",
    }
}

/// Tauri command：把 UI 执行模式同步到所有活跃内置会话的运行时配置。
#[tauri::command]
pub fn lightr_set_approval_mode(mode: String) -> Result<(), String> {
    let mut error: Option<String> = None;
    for conn_id in crate::acp::lightr_agent_conn_ids() {
        if let Err(e) = set_approval_mode_for(&conn_id, &mode) {
            eprintln!("[lightr-agent] 同步执行模式失败 {conn_id}: {e}");
            error.get_or_insert(e);
        }
    }
    match error {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

/// Tauri command：同步指定会话（建连时连接尚未进入活跃列表，需按 connId 写）。
#[tauri::command]
pub fn lightr_set_approval_mode_for_session(
    conn_id: String,
    mode: String,
) -> Result<(), String> {
    set_approval_mode_for(&conn_id, &mode)
}

fn goose_mode_from_value(value: &serde_json::Value) -> Option<&str> {
    value
        .get(RUNTIME_GOOSE_MODE_KEY)
        .and_then(serde_json::Value::as_str)
}

fn write_runtime_config_parts(
    root: &Path,
    conn_id: &str,
    settings: &LightrAgentSettings,
    model: &str,
    goose_mode: &str,
) -> Result<PathBuf, String> {
    let path = runtime_config_path(root, conn_id);
    let model = model.trim();
    let mut value = serde_json::Map::new();
    if !model.is_empty() {
        value.insert(
            RUNTIME_MODEL_KEY.to_string(),
            serde_json::Value::String(model.to_string()),
        );
    }
    // goose 权限模式：经 GOOSE_ADDITIONAL_CONFIG_FILES 注入，每次读配置都会重载。
    value.insert(
        RUNTIME_GOOSE_MODE_KEY.to_string(),
        serde_json::Value::String(goose_mode.to_string()),
    );
    if let Some(limit) = settings.context_window_for(model) {
        value.insert(
            "GOOSE_CONTEXT_LIMIT".to_string(),
            serde_json::Value::from(limit),
        );
    }
    // goose 用 i32 解析，超出会直接丢弃；这里先截断，避免写出无效值。
    if let Some(tokens) = settings.max_tokens_for(model) {
        value.insert(
            "GOOSE_MAX_TOKENS".to_string(),
            serde_json::Value::from(tokens.min(i32::MAX as u64)),
        );
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建运行时配置目录失败: {}", e))?;
    }
    let text = serde_json::to_string_pretty(&serde_json::Value::Object(value))
        .map_err(|e| format!("序列化运行时配置失败: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入运行时配置失败: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("重命名运行时配置失败: {}", e)
    })?;
    Ok(path)
}

/// 写入某连接的运行时配置（原子写），返回文件路径。
///
/// 文件内容是 JSON（YAML 子集），goose 的 `Config::load()` 每次 `get_param` 都会
/// 重新读取 `GOOSE_ADDITIONAL_CONFIG_FILES` → 改写后下一 turn 即生效。
/// 未登记的模型不写限制键，保持 goose 自己的解析/默认值。
pub fn write_runtime_config(
    root: &Path,
    conn_id: &str,
    settings: &LightrAgentSettings,
    model: &str,
) -> Result<PathBuf, String> {
    write_runtime_config_parts(root, conn_id, settings, model, "auto")
}

/// 按当前设置 + 指定模型重写某连接的运行时配置（新会话/重连时调用）。
#[allow(dead_code)] // 保留给外部会话初始化入口，当前由 write_runtime_config_for_preserving_mode 覆盖
pub fn write_runtime_config_for(conn_id: &str, model: &str) -> Result<(), String> {
    let root = goose_root_dir()?;
    write_runtime_config(&root, conn_id, &read_settings(), model).map(|_| ())
}

/// 切模型时保留该会话已有权限模式，避免把 confirm 重置回 auto。
pub fn write_runtime_config_for_preserving_mode(
    conn_id: &str,
    model: &str,
) -> Result<(), String> {
    let root = goose_root_dir()?;
    let (_, goose_mode) = runtime_config_state(&root, conn_id);
    write_runtime_config_parts(
        &root,
        conn_id,
        &read_settings(),
        model,
        goose_mode.as_deref().unwrap_or("auto"),
    )
    .map(|_| ())
}

/// 读取已有运行时配置快照：模型 + goose 权限模式；文件缺失/损坏 → 空值。
fn runtime_config_state(root: &Path, conn_id: &str) -> (String, Option<String>) {
    let path = runtime_config_path(root, conn_id);
    let value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
    let Some(value) = value else {
        return (String::new(), None);
    };
    let model = value
        .get(RUNTIME_MODEL_KEY)
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string();
    (model, goose_mode_from_value(&value).map(str::to_string))
}

/// 按最新设置重写某连接的运行时配置；模型/权限模式沿用文件里记录的上次选择。
/// 供设置页保存后刷新“已打开的会话”使用（没有记录模型时只清空限制键）。
pub fn refresh_runtime_config(conn_id: &str) -> Result<(), String> {
    let root = goose_root_dir()?;
    let (model, goose_mode) = runtime_config_state(&root, conn_id);
    write_runtime_config_parts(
        &root,
        conn_id,
        &read_settings(),
        &model,
        goose_mode.as_deref().unwrap_or("auto"),
    )
    .map(|_| ())
}

/// 把 UI 执行模式同步到指定会话的运行时配置（goose 下次读配置即生效）。
pub fn set_approval_mode_for(conn_id: &str, execution_mode: &str) -> Result<(), String> {
    let root = goose_root_dir()?;
    let (model, _) = runtime_config_state(&root, conn_id);
    let goose_mode = goose_mode_for_execution_mode(execution_mode);
    write_runtime_config_parts(&root, conn_id, &read_settings(), &model, goose_mode)?;

    Ok(())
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

// ---------- 自定义 provider：把「支持图片」显式声明给 goose ----------
//
// goose 只按自带的 models.dev 目录判断模型是否接受图片；目录里没有的自定义网关
// 模型会被当成纯文本，把 image 块替换成 `[image omitted: model does not support vision]`。
// goose 支持在 `<GOOSE_PATH_ROOT>/config/custom_providers/*.json` 里声明 provider 的
// `models[].supports_vision`，因此用户在设置页勾选「支持图片」后，我们生成一个
// 自定义 provider 并用它启动内置引擎（未勾选时保持原 provider，行为不变）。

/// 自定义 provider 名（goose 要求：小写字母/数字/下划线/连字符）
const CUSTOM_PROVIDER_NAME: &str = "lightr_agent";
/// 自定义 provider 读取 API Key 的环境变量名（goose 的 get_secret 会先查同名环境变量）
const CUSTOM_PROVIDER_KEY_ENV: &str = "LIGHTR_AGENT_PROVIDER_KEY";

fn custom_provider_path(root: &Path) -> PathBuf {
    root.join("config")
        .join("custom_providers")
        .join(format!("{}.json", CUSTOM_PROVIDER_NAME))
}

/// 是否有模型被用户显式标记为「支持图片」——只有这时才切到自定义 provider。
fn needs_custom_provider(settings: &LightrAgentSettings) -> bool {
    settings
        .models
        .iter()
        .any(|m| m.supports_vision == Some(true))
}

/// provider → goose 的 declarative engine（只支持 openai / anthropic / ollama 三类）。
fn provider_engine(provider: &str) -> &'static str {
    match provider.trim().to_ascii_lowercase().as_str() {
        "anthropic" | "claude" => "anthropic",
        "ollama" => "ollama",
        _ => "openai",
    }
}

/// Base URL 留空时的默认地址；未知 provider 返回 None（此时无法切自定义 provider）。
fn default_base_url(provider: &str) -> Option<&'static str> {
    match provider.trim().to_ascii_lowercase().as_str() {
        "openai" => Some("https://api.openai.com"),
        "anthropic" | "claude" => Some("https://api.anthropic.com"),
        "ollama" => Some("http://127.0.0.1:11434"),
        "openrouter" => Some("https://openrouter.ai/api/v1"),
        "deepseek" => Some("https://api.deepseek.com"),
        "mistral" => Some("https://api.mistral.ai/v1"),
        "xai" => Some("https://api.x.ai/v1"),
        "google" | "gemini" => Some("https://generativelanguage.googleapis.com/v1beta/openai"),
        _ => None,
    }
}

/// 把原 provider 作为 catalog 身份交给 goose：未显式勾选的模型仍按目录判断能力。
fn catalog_provider_id(provider: &str) -> Option<String> {
    let p = provider.trim().to_ascii_lowercase();
    match p.as_str() {
        "" => None,
        "claude" => Some("anthropic".to_string()),
        "gemini" => Some("google".to_string()),
        _ => Some(p),
    }
}

/// 写入/删除自定义 provider 文件。
/// 返回 `true` 表示本次启动应使用自定义 provider（文件已写好）；`false` 表示沿用原 provider。
fn write_custom_provider(root: &Path, settings: &LightrAgentSettings) -> Result<bool, String> {
    let path = custom_provider_path(root);
    if !needs_custom_provider(settings) {
        // 关闭开关后清掉旧文件，避免下次启动仍生效
        let _ = std::fs::remove_file(&path);
        return Ok(false);
    }

    let base_url = match settings.base_url.trim() {
        "" => default_base_url(&settings.provider)
            .ok_or_else(|| {
                format!(
                    "provider {} 没有内置默认地址，请填写 Base URL 后再勾选「支持图片」",
                    settings.provider.trim()
                )
            })?
            .to_string(),
        url => url.to_string(),
    };

    // 模型清单：settings.models + 当前模型（允许手工填写的未登记 id）
    let mut entries: Vec<(&str, Option<u64>, Option<bool>)> = settings
        .models
        .iter()
        .filter(|m| !m.id.trim().is_empty())
        .map(|m| (m.id.trim(), m.context_window(), m.supports_vision))
        .collect();
    let active = settings.model.trim();
    if !active.is_empty() && !entries.iter().any(|(id, _, _)| id.eq_ignore_ascii_case(active)) {
        entries.push((active, None, None));
    }
    if entries.is_empty() {
        return Ok(false);
    }

    let models: Vec<Value> = entries
        .iter()
        .map(|(id, context_limit, supports_vision)| {
            json!({
                "name": id,
                "context_limit": context_limit,
                "input_token_cost": null,
                "output_token_cost": null,
                "currency": null,
                "supports_cache_control": null,
                "reasoning": false,
                "supports_vision": supports_vision,
            })
        })
        .collect();

    let api_key = settings.api_key.trim();
    let config = json!({
        "name": CUSTOM_PROVIDER_NAME,
        "engine": provider_engine(&settings.provider),
        "display_name": "Lightr Agent",
        "description": "Lightr Agent（模型能力由应用声明）",
        "api_key_env": if api_key.is_empty() { "" } else { CUSTOM_PROVIDER_KEY_ENV },
        "base_url": base_url,
        "models": models,
        "headers": null,
        "timeout_seconds": null,
        "supports_streaming": true,
        "requires_auth": !api_key.is_empty(),
        "catalog_provider_id": catalog_provider_id(&settings.provider),
        "dynamic_models": false,
        "preserves_thinking": true,
    });

    let dir = path.parent().ok_or_else(|| "自定义 provider 路径无效".to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| format!("创建自定义 provider 目录失败: {}", e))?;
    let text = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("序列化自定义 provider 失败: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入自定义 provider 失败: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("重命名自定义 provider 失败: {}", e)
    })?;
    Ok(true)
}

/// 品牌化的 system prompt 模板：只替换身份两行，其余 jinja 占位符原样保留。
/// 来源是 goose v1.60.2 的内置 `system.md`（版本固定，改版时同步更新本文件）。
const ORIGINAL_SYSTEM_PROMPT: &str = include_str!("../assets/lightr-system.md");
const BRANDED_SYSTEM_PROMPT: &str = concat!(
    include_str!("../assets/lightr-system.md"),
    "\n\n",
    include_str!("../assets/lightr-launch.md")
);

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
/// 仅迁移完整匹配旧版的默认模板，保留用户自定义内容。
pub fn ensure_branded_prompts(root: &Path) -> Result<(), String> {
    let dir = root.join("config").join("prompts");
    let path = dir.join("system.md");
    match std::fs::read_to_string(&path) {
        Ok(text) if text.replace("\r\n", "\n") != ORIGINAL_SYSTEM_PROMPT.replace("\r\n", "\n") => {
            return Ok(());
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("读取 system prompt 失败: {error}")),
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 prompts 目录失败: {}", e))?;
    std::fs::write(&path, BRANDED_SYSTEM_PROMPT)
        .map_err(|e| format!("写入品牌 system prompt 失败: {}", e))
}

/// 纯注入函数（便于单测）：只写非空值，避免空串覆盖 goose 的默认行为。
fn apply_env_from(
    cmd: &mut Command,
    root: &Path,
    settings: &LightrAgentSettings,
    conn_id: &str,
) {
    cmd.env("GOOSE_PATH_ROOT", root);
    if let Ok(exe) = std::env::current_exe() {
        let launcher = exe.with_file_name(format!("lightr-launch{}", std::env::consts::EXE_SUFFIX));
        if launcher.is_file() {
            cmd.env("LIGHTR_LAUNCH", launcher);
            cmd.env("LIGHTR_LAUNCH_LOGS", root.join("logs").join("launch"));
        }
    }
    cmd.env("CONTEXT_FILE_NAMES", CONTEXT_FILE_NAMES);
    // key 由本应用管理，禁用系统钥匙串，避免弹窗与双源冲突
    cmd.env("GOOSE_DISABLE_KEYRING", "1");

    // 有模型勾选「支持图片」时切到自定义 provider（显式声明 supports_vision）；
    // 未勾选 / 生成失败都沿用原 provider，行为与之前完全一致。
    let custom_provider = match write_custom_provider(root, settings) {
        Ok(active) => active,
        Err(error) => {
            eprintln!("[lightr-agent] {}；沿用原 provider", error);
            false
        }
    };
    let provider_name = if custom_provider {
        CUSTOM_PROVIDER_NAME
    } else {
        settings.provider.as_str()
    };

    for (key, value) in [
        ("GOOSE_PROVIDER", provider_name),
        ("GOOSE_MODEL", settings.model.as_str()),
        ("GOOSE_PROVIDER__API_KEY", settings.api_key.as_str()),
        ("GOOSE_PROVIDER__HOST", settings.base_url.as_str()),
    ] {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            cmd.env(key, trimmed);
        }
    }

    if custom_provider {
        let api_key = settings.api_key.trim();
        if !api_key.is_empty() {
            cmd.env(CUSTOM_PROVIDER_KEY_ENV, api_key);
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

    // 窗口 / 输出上限与 goose 权限模式不再走进程级环境变量，改走每会话运行时
    // 配置文件：goose 每次读取配置都会重新加载，会话中途切模型/执行模式也能即时生效。
    // 同时清掉可能从父进程继承的同名变量，保证文件是唯一来源。
    cmd.env_remove("GOOSE_CONTEXT_LIMIT");
    cmd.env_remove("GOOSE_MAX_TOKENS");
    match write_runtime_config(root, conn_id, settings, &settings.model) {
        Ok(path) => match std::env::join_paths([path.as_os_str()]) {
            Ok(joined) => {
                cmd.env("GOOSE_ADDITIONAL_CONFIG_FILES", joined);
            }
            Err(error) => eprintln!(
                "[lightr-agent] 组装运行时配置路径失败（沿用 goose 默认窗口/输出）: {}",
                error
            ),
        },
        Err(error) => eprintln!(
            "[lightr-agent] 写入运行时配置失败（沿用 goose 默认窗口/输出）: {}",
            error
        ),
    }
}

/// 为内置引擎子进程注入环境变量（仅 `EngineEnvProfile::LightrAgent` 调用）。
/// `conn_id` 是前端会话 id，同时用作每会话运行时配置文件名。
pub fn apply_env(cmd: &mut Command, conn_id: &str) -> Result<(), String> {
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
    apply_env_from(cmd, &root, &settings, conn_id);
    Ok(())
}

// ---------- Tauri commands ----------

#[tauri::command]
pub fn lightr_agent_settings_get() -> LightrAgentSettings {
    read_settings()
}

#[tauri::command]
pub fn lightr_agent_settings_set(mut settings: LightrAgentSettings) -> Result<(), String> {
    settings.normalize();
    write_settings(&settings)?;
    // 已打开的会话：按新限制重写运行时文件，下一 turn 即生效（无需重启引擎）。
    crate::acp::refresh_lightr_runtime_configs();
    // 「支持图片」开关：同步生成/删除自定义 provider 文件，下次启动引擎子进程生效。
    if let Ok(root) = goose_root_dir() {
        if let Err(error) = write_custom_provider(&root, &settings) {
            eprintln!("[lightr-agent] 写入自定义 provider 失败: {}", error);
        }
    }
    Ok(())
}

/// 返回（并确保存在）用户可见的短技能目录，供设置页展示/打开。
#[tauri::command]
pub fn lightr_agent_skills_dir() -> Result<String, String> {
    let dir = lightr_skills_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建技能目录失败: {}", e))?;
    Ok(dir.to_string_lossy().into_owned())
}

// ---------- 上游模型列表（OpenAI 兼容 /models） ----------

/// 从上游拉取到的模型（只取设置卡需要的字段）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightrRemoteModel {
    pub id: String,
    /// 上游若返回了窗口/输出信息就带上（多数 OpenAI 兼容网关没有）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u64>,
}

/// 规范化用户填的 Base URL：补 scheme / 去尾部 `/` / 去常见端点后缀 / 去 query。
/// 返回 None 表示空值。
fn normalize_api_base(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let mut base = if raw.contains("://") {
        raw.to_string()
    } else {
        // 与 goose 的 ensure_url_scheme 同义：本地地址用 http，其余 https
        let host = raw.split(['/', '?']).next().unwrap_or(raw);
        let bare = if let Some(rest) = host.strip_prefix('[') {
            rest.split(']').next().unwrap_or(rest)
        } else {
            host.split(':').next().unwrap_or(host)
        };
        let local = matches!(bare, "localhost" | "127.0.0.1" | "0.0.0.0" | "::1");
        format!("{}://{}", if local { "http" } else { "https" }, raw)
    };
    if let Some(cut) = base.find(['?', '#']) {
        base.truncate(cut);
    }
    // 先去尾部斜杠，再剥端点后缀：`.../v1/chat/completions/` 也要能被识别。
    while base.ends_with('/') {
        base.pop();
    }
    for suffix in ["/chat/completions", "/completions", "/models"] {
        if let Some(stripped) = base.strip_suffix(suffix) {
            base = stripped.to_string();
            break;
        }
    }
    while base.ends_with('/') {
        base.pop();
    }
    (!base.is_empty()).then_some(base)
}

/// URL 的 path 部分（无 path 返回空串）。用于判断 base 是否已带 `/v1` 等版本段。
fn url_path(url: &str) -> &str {
    let rest = url.split_once("://").map(|(_, rest)| rest).unwrap_or(url);
    match rest.find('/') {
        Some(index) => &rest[index..],
        None => "",
    }
}

/// 拼 `/models` 端点：`https://host` → `/v1/models`；`https://host/v1` →
/// `/v1/models`；`https://host/proxy` → `/proxy/models`（与 goose 的 base_path 推导一致）。
fn models_endpoint(base_url: &str) -> Result<String, String> {
    let base = normalize_api_base(base_url)
        .ok_or_else(|| "请先填写 Base URL（或使用默认 provider 地址）".to_string())?;
    if url_path(&base).is_empty() {
        Ok(format!("{}/v1/models", base))
    } else {
        Ok(format!("{}/models", base))
    }
}

/// 错误信息里展示的响应片段（截断到 200 字符，压成单行）。
fn body_snippet(body: &str) -> String {
    let trimmed = body.trim();
    let mut out: String = trimmed.chars().take(200).collect();
    if trimmed.chars().count() > 200 {
        out.push('…');
    }
    out.replace(['\n', '\r'], " ")
}

fn first_u64(object: &serde_json::Map<String, serde_json::Value>, keys: &[&str]) -> Option<u64> {
    keys.iter().find_map(|key| {
        let value = object.get(*key)?;
        value
            .as_u64()
            .or_else(|| value.as_f64().filter(|f| f.is_finite() && *f >= 1.0).map(|f| f as u64))
            .filter(|v| *v > 0)
    })
}

/// 解析 OpenAI 兼容 `/models` 响应：`{ data: [{ id, ... }] }`，也容忍顶层数组 /
/// `models` 字段 / 纯字符串。按 id 去重并排序。
fn parse_remote_models(value: &serde_json::Value) -> Vec<LightrRemoteModel> {
    use serde_json::Value;

    let entries: Vec<&Value> = match value {
        Value::Array(items) => items.iter().collect(),
        Value::Object(object) => object
            .get("data")
            .or_else(|| object.get("models"))
            .and_then(Value::as_array)
            .map(|items| items.iter().collect())
            .unwrap_or_default(),
        _ => Vec::new(),
    };

    let mut out: Vec<LightrRemoteModel> = Vec::new();
    for entry in entries {
        let parsed = match entry {
            Value::String(id) => Some(LightrRemoteModel {
                id: id.trim().to_string(),
                context_window: None,
                max_tokens: None,
            }),
            Value::Object(object) => {
                let id = object
                    .get("id")
                    .or_else(|| object.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if id.is_empty() {
                    continue;
                }
                let context_window = first_u64(
                    object,
                    &[
                        "context_window",
                        "context_length",
                        "max_context_length",
                        "max_model_len",
                        "max_input_tokens",
                    ],
                )
                .or_else(|| {
                    object
                        .get("meta")
                        .and_then(|meta| meta.get("n_ctx"))
                        .and_then(Value::as_u64)
                });
                let max_tokens = first_u64(
                    object,
                    &["max_output_tokens", "max_completion_tokens", "max_tokens"],
                );
                Some(LightrRemoteModel {
                    id,
                    context_window,
                    max_tokens,
                })
            }
            _ => None,
        };
        let Some(model) = parsed else { continue };
        if model.id.is_empty() || out.iter().any(|m| m.id == model.id) {
            continue;
        }
        out.push(model);
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// 拉取上游模型列表（OpenAI 兼容 `GET <base>/v1/models`）。
/// 认证用 `Authorization: Bearer <apiKey>`；apiKey 为空时不发认证头。
#[tauri::command]
pub async fn lightr_agent_models_fetch(
    base_url: String,
    api_key: String,
) -> Result<Vec<LightrRemoteModel>, String> {
    let endpoint = models_endpoint(&base_url)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;
    let mut request = client
        .get(&endpoint)
        .header(reqwest::header::ACCEPT, "application/json");
    let api_key = api_key.trim();
    if !api_key.is_empty() {
        request = request.bearer_auth(api_key);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("请求模型列表失败（{}）：{}", endpoint, e))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| format!("读取模型列表响应失败: {}", e))?;
    if !status.is_success() {
        return Err(format!(
            "上游返回 HTTP {}（{}）：{}",
            status.as_u16(),
            endpoint,
            body_snippet(&body)
        ));
    }
    let parsed: serde_json::Value = serde_json::from_str(&body)
        .map_err(|e| format!("上游返回的不是合法 JSON：{}（{}）", e, body_snippet(&body)))?;
    let models = parse_remote_models(&parsed);
    if models.is_empty() {
        return Err(format!(
            "上游没有返回任何模型（{}）：{}",
            endpoint,
            body_snippet(&body)
        ));
    }
    Ok(models)
}

// ---------- 一次性补全（Office「生成演示」用） ----------
//
// Office 的 DeckSpec 生成只需要「一次请求拿一段 JSON」，不需要 goose 的
// 会话/工具循环。这里复用设置卡里的 provider / apiKey / baseUrl，直接请求
// 上游补全接口；密钥不经过 WebView，浏览器端也不会拿到。

/// 一次性补全结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightrCompletion {
    pub text: String,
    pub model: String,
    pub provider: String,
}

/// 补全端点：base 没有版本段时补 `/v1`；Anthropic 走 `/messages`，其余走
/// OpenAI 兼容的 `/chat/completions`。
fn chat_endpoint(base_url: &str, provider: &str) -> Result<String, String> {
    let base = normalize_api_base(base_url)
        .ok_or_else(|| "请先在设置里填写 Base URL（或使用默认 provider 地址）".to_string())?;
    let anthropic = matches!(
        provider.trim().to_ascii_lowercase().as_str(),
        "anthropic" | "claude"
    );
    let target = if anthropic { "messages" } else { "chat/completions" };
    if url_path(&base).is_empty() {
        Ok(format!("{}/v1/{}", base, target))
    } else {
        Ok(format!("{}/{}", base, target))
    }
}

/// 把 Anthropic `content[]` 或 OpenAI `choices[0].message.content` 取成纯文本。
fn completion_text(parsed: &Value, anthropic: bool) -> Option<String> {
    if anthropic {
        let text = parsed
            .get("content")?
            .as_array()?
            .iter()
            .filter_map(|block| block.get("text").and_then(|text| text.as_str()))
            .collect::<Vec<_>>()
            .join("");
        return (!text.trim().is_empty()).then_some(text);
    }
    let content = parsed.pointer("/choices/0/message/content")?;
    if let Some(text) = content.as_str() {
        return (!text.trim().is_empty()).then_some(text.to_string());
    }
    // 少数网关按 array-of-parts 返回
    let text = content
        .as_array()?
        .iter()
        .filter_map(|part| part.get("text").and_then(|text| text.as_str()))
        .collect::<Vec<_>>()
        .join("");
    (!text.trim().is_empty()).then_some(text)
}

const MAX_VISION_IMAGES_PER_CALL: usize = 8;
const MAX_VISION_IMAGE_BYTES: usize = 2_000_000;

/// 截图外发硬门禁：必须调用方显式 allowImages=true 且当前选中模型在设置中 supportsVision=true。
fn vision_images_allowed(
    settings: &LightrAgentSettings,
    allow_images: Option<bool>,
) -> Result<(), String> {
    if allow_images != Some(true) {
        return Err("未授权向视觉模型发送截图（需要显式 allowImages=true）".into());
    }
    let supports = settings.active_model().and_then(|m| m.supports_vision);
    if supports != Some(true) {
        return Err("当前模型未在设置中声明支持图片（supportsVision=true），已拒绝外发截图".into());
    }
    Ok(())
}

/// 校验图片确为真实 PNG/JPEG 位图字节（拒绝外链 URL、SVG、脚本或非 base64 内容）。
fn validate_vision_images(images: &[String]) -> Result<(), String> {
    if images.len() > MAX_VISION_IMAGES_PER_CALL {
        return Err(format!("单次视觉审查图片最多 {MAX_VISION_IMAGES_PER_CALL} 张"));
    }
    use base64::Engine;
    for img in images {
        if img.len() > MAX_VISION_IMAGE_BYTES * 2 {
            return Err("单张截图体积超限".into());
        }
        let (mime, encoded) = img
            .split_once(',')
            .ok_or_else(|| "截图必须是带 MIME 前缀的 base64 dataURL".to_string())?;
        let expected_magic: &[u8] = match mime {
            "data:image/png;base64" => b"\x89PNG",
            "data:image/jpeg;base64" => b"\xff\xd8\xff",
            _ => return Err("截图只允许 PNG 或 JPEG（拒绝 SVG/HTML/外链）".into()),
        };
        if !encoded.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=') {
            return Err("截图 base64 含非法字符".into());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded.as_bytes())
            .map_err(|_| "截图 base64 解码失败".to_string())?;
        if bytes.len() > MAX_VISION_IMAGE_BYTES || !bytes.starts_with(expected_magic) {
            return Err("截图解码后不是有效的 PNG/JPEG 或超过大小上限".into());
        }
    }
    Ok(())
}

fn completion_user_content(prompt: &str, images: &[String], anthropic: bool) -> Value {
    if images.is_empty() {
        return Value::String(prompt.to_string());
    }
    if anthropic {
        let mut blocks = vec![json!({ "type": "text", "text": prompt })];
        for img in images {
            let (mime, data) = img.split_once(',').unwrap_or(("", ""));
            let media_type = if mime.starts_with("data:image/jpeg") { "image/jpeg" } else { "image/png" };
            blocks.push(json!({
                "type": "image",
                "source": { "type": "base64", "media_type": media_type, "data": data }
            }));
        }
        Value::Array(blocks)
    } else {
        let mut parts = vec![json!({ "type": "text", "text": prompt })];
        for img in images {
            parts.push(json!({ "type": "image_url", "image_url": { "url": img } }));
        }
        Value::Array(parts)
    }
}

fn completion_request_body(
    model: &str,
    max_tokens: u64,
    temperature: f64,
    system: &str,
    prompt: &str,
    images: &[String],
    anthropic: bool,
) -> Value {
    let user_content = completion_user_content(prompt, images, anthropic);
    if anthropic {
        json!({
            "model": model,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "system": system,
            "messages": [{ "role": "user", "content": user_content }],
        })
    } else {
        json!({
            "model": model,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user_content },
            ],
        })
    }
}

/// 一次性补全（非流式）。用于 Office 生成 DeckSpec / 大纲等「要一段结构化文本」
/// 或经显式授权的视觉模型截图审查；失败时返回可展示的错误，调用方负责回退本地模板。
#[tauri::command]
pub async fn lightr_agent_complete(
    system: String,
    prompt: String,
    max_tokens: Option<u64>,
    temperature: Option<f64>,
    images: Option<Vec<String>>,
    allow_images: Option<bool>,
) -> Result<LightrCompletion, String> {
    let settings = read_settings();
    if !settings.is_configured() {
        return Err("尚未配置 Lightr Agent：请先在设置里选择模型".to_string());
    }
    let images = images.unwrap_or_default();
    if !images.is_empty() {
        vision_images_allowed(&settings, allow_images)?;
        validate_vision_images(&images)?;
    }
    let provider = settings.provider.trim().to_string();
    let model = settings.model.trim().to_string();
    let base_url = if settings.base_url.trim().is_empty() {
        default_base_url(&provider)
            .ok_or_else(|| format!("provider {} 没有默认地址，请填写 Base URL", provider))?
            .to_string()
    } else {
        settings.base_url.clone()
    };
    let endpoint = chat_endpoint(&base_url, &provider)?;
    let anthropic = matches!(provider.to_ascii_lowercase().as_str(), "anthropic" | "claude");
    let max_tokens = max_tokens.unwrap_or(2048).clamp(64, 32_000);
    let temperature = temperature.unwrap_or(0.4);

    let body = completion_request_body(
        &model, max_tokens, temperature, &system, &prompt, &images, anthropic,
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;
    let mut request = client.post(&endpoint).json(&body);
    let api_key = settings.api_key.trim();
    if anthropic {
        if !api_key.is_empty() {
            request = request.header("x-api-key", api_key);
        }
        request = request.header("anthropic-version", "2023-06-01");
    } else if !api_key.is_empty() {
        request = request.bearer_auth(api_key);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("请求补全失败（{}）：{}", endpoint, e))?;
    let status = response.status();
    let raw = response
        .text()
        .await
        .map_err(|e| format!("读取补全响应失败: {}", e))?;
    if !status.is_success() {
        return Err(format!(
            "上游返回 HTTP {}（{}）：{}",
            status.as_u16(),
            endpoint,
            body_snippet(&raw)
        ));
    }
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("上游返回的不是合法 JSON：{}（{}）", e, body_snippet(&raw)))?;
    let text = completion_text(&parsed, anthropic)
        .ok_or_else(|| format!("上游没有返回文本内容：{}", body_snippet(&raw)))?;
    Ok(LightrCompletion {
        text,
        model,
        provider,
    })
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
    fn vision_review_images_gate_requires_consent_and_explicit_vision_model() {
        let mut settings = LightrAgentSettings {
            provider: "openai".into(),
            model: "custom-vl".into(),
            models: vec![LightrModelSettings {
                id: "custom-vl".into(),
                supports_vision: Some(true),
                ..Default::default()
            }],
            ..Default::default()
        };
        // 未显式 allowImages=true → 拒绝
        assert!(vision_images_allowed(&settings, None).is_err());
        assert!(vision_images_allowed(&settings, Some(false)).is_err());
        assert!(vision_images_allowed(&settings, Some(true)).is_ok());

        // 模型未勾选「支持图片」→ 即使 allowImages=true 也拒绝外发截图
        settings.models[0].supports_vision = Some(false);
        assert!(vision_images_allowed(&settings, Some(true)).is_err());
        settings.models[0].supports_vision = None;
        assert!(vision_images_allowed(&settings, Some(true)).is_err());
        // 未登记模型 → 同样拒绝
        settings.models.clear();
        assert!(vision_images_allowed(&settings, Some(true)).is_err());
    }

    #[test]
    fn vision_review_validates_bitmap_magic_and_builds_provider_blocks() {
        use base64::Engine;
        // 1×1 PNG 头（仅测试魔数与解码路径）
        let png_b64 = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\n0000");
        let jpg_b64 = base64::engine::general_purpose::STANDARD.encode(b"\xff\xd8\xff\xe0000");
        let png_url = format!("data:image/png;base64,{png_b64}");
        let jpg_url = format!("data:image/jpeg;base64,{jpg_b64}");
        assert!(validate_vision_images(&[png_url.clone(), jpg_url.clone()]).is_ok());
        assert!(validate_vision_images(&["https://evil.test/a.png".into()]).is_err());
        assert!(validate_vision_images(&["data:image/svg+xml;base64,PHN2Zz4=".into()]).is_err());
        // 声称 PNG 但魔数不符（伪造位图）拒绝
        let fake_png = base64::engine::general_purpose::STANDARD.encode(b"not-a-png-at-all");
        assert!(validate_vision_images(&[format!("data:image/png;base64,{fake_png}")]).is_err());
        // 超限数量拒绝
        assert!(validate_vision_images(&vec![png_url.clone(); 9]).is_err());

        // 无图片时保持旧字符串 content 形状不变
        let plain = completion_request_body("m", 100, 0.3, "sys", "hello", &[], false);
        assert_eq!(plain["messages"][1]["content"], json!("hello"));

        let openai = completion_request_body("m", 100, 0.3, "sys", "看截图", std::slice::from_ref(&png_url), false);
        assert_eq!(openai["messages"][1]["content"][0]["type"], "text");
        assert_eq!(openai["messages"][1]["content"][1]["image_url"]["url"], json!(png_url));

        let anth = completion_request_body("m", 100, 0.3, "sys", "看截图", std::slice::from_ref(&jpg_url), true);
        let block = &anth["messages"][0]["content"][1];
        assert_eq!(block["type"], "image");
        assert_eq!(block["source"]["media_type"], "image/jpeg");
        assert_eq!(block["source"]["data"], json!(jpg_b64));
    }

    #[test]
    fn goose_mode_maps_execution_modes() {
        assert_eq!(goose_mode_for_execution_mode("auto"), "auto");
        assert_eq!(goose_mode_for_execution_mode("confirm"), "approve");
        assert_eq!(goose_mode_for_execution_mode("plan"), "approve");
        assert_eq!(goose_mode_for_execution_mode("unknown"), "auto");
    }

    #[test]
    fn write_runtime_config_includes_goose_mode() {
        let root = std::env::temp_dir().join(format!(
            "lightr-vibe-mode-{}-{}",
            std::process::id(),
            line!()
        ));
        let settings = LightrAgentSettings {
            model: "coder390".into(),
            ..LightrAgentSettings::default()
        };
        let path =
            write_runtime_config_parts(&root, "ses-mode", &settings, "coder390", "approve").unwrap();
        let json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(json["GOOSE_MODE"], "approve");
        assert_eq!(json["LIGHTR_MODEL"], "coder390");

        let _ = std::fs::remove_dir_all(&root);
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
            models: vec![],
        };
        apply_env_from(&mut cmd, &root, &settings, "ses-env");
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

    /// 窗口/输出上限写进每会话运行时配置（而非进程级环境变量），这样会话中途切模型
    /// 才能通过改写文件即时生效。
    #[test]
    fn apply_env_writes_per_model_limits_to_runtime_config() {
        let root = std::env::temp_dir().join(format!(
            "lightr-vibe-runtime-{}-{}",
            std::process::id(),
            line!()
        ));
        let settings = LightrAgentSettings {
            provider: "openai".into(),
            model: "coder390".into(),
            api_key: "k".into(),
            base_url: "https://example.test".into(),
            models: vec![
                LightrModelSettings {
                    id: "coder390".into(),
                    context_window: Some(230_000),
                    max_tokens: Some(32_000),
                    supports_vision: None,
                },
                LightrModelSettings {
                    id: "other".into(),
                    context_window: Some(128_000),
                    max_tokens: Some(8_000),
                    supports_vision: None,
                },
            ],
        };
        let mut cmd = Command::new("stub");
        apply_env_from(&mut cmd, &root, &settings, "ses-limits");
        let env = env_map(&cmd);
        // 进程级变量不再注入，且显式清掉父进程继承值
        assert!(!env.contains_key("GOOSE_CONTEXT_LIMIT"));
        assert!(!env.contains_key("GOOSE_MAX_TOKENS"));
        let path = env
            .get("GOOSE_ADDITIONAL_CONFIG_FILES")
            .expect("应注入运行时配置路径");
        let json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(json["GOOSE_CONTEXT_LIMIT"], 230_000);
        assert_eq!(json["GOOSE_MAX_TOKENS"], 32_000);
        assert_eq!(json["LIGHTR_MODEL"], "coder390");

        // 未登记 / 0 值：只保留模型键，保持 goose 自己的默认解析
        let bare_root = root.join("bare");
        let mut bare = Command::new("stub");
        apply_env_from(
            &mut bare,
            &bare_root,
            &LightrAgentSettings {
                model: "unlisted".into(),
                models: vec![LightrModelSettings {
                    id: "unlisted".into(),
                    context_window: Some(0),
                    max_tokens: Some(0),
                    supports_vision: None,
                }],
                ..LightrAgentSettings::default()
            },
            "ses-bare",
        );
        let bare_env = env_map(&bare);
        let bare_path = bare_env
            .get("GOOSE_ADDITIONAL_CONFIG_FILES")
            .expect("应注入运行时配置路径");
        let bare_json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(bare_path).unwrap()).unwrap();
        assert!(bare_json.get("GOOSE_CONTEXT_LIMIT").is_none());
        assert!(bare_json.get("GOOSE_MAX_TOKENS").is_none());
        assert_eq!(bare_json["LIGHTR_MODEL"], "unlisted");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 会话中途切模型：重写同一份运行时文件，限制值按新模型更新。
    #[test]
    fn write_runtime_config_switches_model_limits() {
        let root = std::env::temp_dir().join(format!(
            "lightr-vibe-switch-{}-{}",
            std::process::id(),
            line!()
        ));
        let settings = LightrAgentSettings {
            provider: "openai".into(),
            model: "coder390".into(),
            models: vec![
                LightrModelSettings {
                    id: "coder390".into(),
                    context_window: Some(230_000),
                    max_tokens: Some(32_000),
                    supports_vision: None,
                },
                LightrModelSettings {
                    id: "glm-5".into(),
                    context_window: Some(200_000),
                    max_tokens: Some(16_000),
                    supports_vision: None,
                },
            ],
            ..LightrAgentSettings::default()
        };
        let path = write_runtime_config(&root, "ses-switch", &settings, "coder390").unwrap();
        let first: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(first["GOOSE_CONTEXT_LIMIT"], 230_000);

        let path = write_runtime_config(&root, "ses-switch", &settings, "glm-5").unwrap();
        let second: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(second["LIGHTR_MODEL"], "glm-5");
        assert_eq!(second["GOOSE_CONTEXT_LIMIT"], 200_000);
        assert_eq!(second["GOOSE_MAX_TOKENS"], 16_000);

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 勾选「支持图片」：内置引擎切到自定义 provider，并生成带 supports_vision 的声明文件。
    #[test]
    fn apply_env_declares_vision_via_custom_provider() {
        let root = std::env::temp_dir().join(format!(
            "lightr-vibe-vision-{}-{}",
            std::process::id(),
            line!()
        ));
        let settings = LightrAgentSettings {
            provider: "openai".into(),
            model: "opencode-zen-free/tinsel-alpha-free".into(),
            api_key: "sk-test".into(),
            base_url: "http://127.0.0.1:3425".into(),
            models: vec![
                LightrModelSettings {
                    id: "opencode-zen-free/tinsel-alpha-free".into(),
                    context_window: Some(1_000_000),
                    max_tokens: None,
                    supports_vision: Some(true),
                },
                LightrModelSettings {
                    id: "text-only".into(),
                    context_window: None,
                    max_tokens: None,
                    supports_vision: None,
                },
            ],
        };
        let mut cmd = Command::new("stub");
        apply_env_from(&mut cmd, &root, &settings, "ses-vision");
        let env = env_map(&cmd);
        assert_eq!(
            env.get("GOOSE_PROVIDER").map(String::as_str),
            Some(CUSTOM_PROVIDER_NAME)
        );
        assert_eq!(
            env.get("GOOSE_MODEL").map(String::as_str),
            Some("opencode-zen-free/tinsel-alpha-free")
        );
        assert_eq!(
            env.get(CUSTOM_PROVIDER_KEY_ENV).map(String::as_str),
            Some("sk-test")
        );

        let path = custom_provider_path(&root);
        let json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(json["name"], CUSTOM_PROVIDER_NAME);
        assert_eq!(json["engine"], "openai");
        assert_eq!(json["base_url"], "http://127.0.0.1:3425");
        assert_eq!(json["catalog_provider_id"], "openai");
        assert_eq!(json["dynamic_models"], false);
        assert_eq!(json["requires_auth"], true);
        assert_eq!(json["models"][0]["name"], "opencode-zen-free/tinsel-alpha-free");
        assert_eq!(json["models"][0]["context_limit"], 1_000_000);
        assert_eq!(json["models"][0]["supports_vision"], true);
        // 未勾选的模型保持 null（交给 goose 目录判断）
        assert_eq!(json["models"][1]["supports_vision"], serde_json::Value::Null);

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 取消勾选后：删掉声明文件并回到原 provider，避免旧配置继续生效。
    #[test]
    fn apply_env_removes_custom_provider_when_vision_disabled() {
        let root = std::env::temp_dir().join(format!(
            "lightr-vibe-vision-off-{}-{}",
            std::process::id(),
            line!()
        ));
        let enabled = LightrAgentSettings {
            provider: "openai".into(),
            model: "m".into(),
            api_key: "k".into(),
            base_url: "https://example.test".into(),
            models: vec![LightrModelSettings {
                id: "m".into(),
                context_window: None,
                max_tokens: None,
                supports_vision: Some(true),
            }],
        };
        let mut cmd = Command::new("stub");
        apply_env_from(&mut cmd, &root, &enabled, "ses-on");
        assert!(custom_provider_path(&root).exists());

        let disabled = LightrAgentSettings {
            models: vec![LightrModelSettings {
                id: "m".into(),
                context_window: None,
                max_tokens: None,
                supports_vision: None,
            }],
            ..enabled
        };
        let mut off = Command::new("stub");
        apply_env_from(&mut off, &root, &disabled, "ses-off");
        let env = env_map(&off);
        assert_eq!(env.get("GOOSE_PROVIDER").map(String::as_str), Some("openai"));
        assert!(!custom_provider_path(&root).exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// provider 没有默认地址且 Base URL 为空：无法生成自定义 provider，安全回退。
    #[test]
    fn apply_env_falls_back_when_vision_provider_has_no_base_url() {
        let root = std::env::temp_dir().join(format!(
            "lightr-vibe-vision-fallback-{}-{}",
            std::process::id(),
            line!()
        ));
        let settings = LightrAgentSettings {
            provider: "my-gateway".into(),
            model: "m".into(),
            api_key: "k".into(),
            base_url: String::new(),
            models: vec![LightrModelSettings {
                id: "m".into(),
                context_window: None,
                max_tokens: None,
                supports_vision: Some(true),
            }],
        };
        let mut cmd = Command::new("stub");
        apply_env_from(&mut cmd, &root, &settings, "ses-fallback");
        let env = env_map(&cmd);
        assert_eq!(
            env.get("GOOSE_PROVIDER").map(String::as_str),
            Some("my-gateway")
        );
        assert!(!custom_provider_path(&root).exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn find_model_is_case_insensitive_and_ignores_whitespace() {
        let settings = LightrAgentSettings {
            model: " Coder390 ".into(),
            models: vec![LightrModelSettings {
                id: "coder390".into(),
                context_window: Some(230_000),
                max_tokens: None,
                supports_vision: None,
            }],
            ..LightrAgentSettings::default()
        };
        assert_eq!(settings.context_window_for(""), Some(230_000));
        assert_eq!(settings.context_window_for("CODER390"), Some(230_000));
        assert_eq!(settings.context_window_for("missing"), None);
        assert_eq!(settings.max_tokens_for(""), None);
    }

    #[test]
    fn normalize_trims_dedupes_and_fixes_active_model() {
        let mut settings = LightrAgentSettings {
            provider: " openai ".into(),
            model: "  ".into(),
            api_key: " k ".into(),
            base_url: " https://x ".into(),
            models: vec![
                LightrModelSettings {
                    id: " Coder390 ".into(),
                    context_window: Some(0),
                    max_tokens: Some(32_000),
                    supports_vision: None,
                },
                LightrModelSettings {
                    id: "coder390".into(),
                    context_window: Some(128_000),
                    max_tokens: None,
                    supports_vision: None,
                },
                LightrModelSettings {
                    id: "  ".into(),
                    context_window: Some(1),
                    max_tokens: None,
                    supports_vision: None,
                },
            ],
        };
        settings.normalize();
        assert_eq!(settings.provider, "openai");
        assert_eq!(settings.api_key, "k");
        assert_eq!(settings.base_url, "https://x");
        assert_eq!(settings.models.len(), 1);
        assert_eq!(settings.models[0].id, "Coder390");
        assert_eq!(settings.models[0].context_window, None);
        assert_eq!(settings.models[0].max_tokens, Some(32_000));
        // 当前模型为空 → 指向列表第一项
        assert_eq!(settings.model, "Coder390");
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
            models: vec![],
        };
        apply_env_from(&mut cmd, &root, &settings, "ses-anthropic");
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
                models: vec![],
            },
            "ses-unknown",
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
                models: vec![],
            },
            "ses-ollama",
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
        apply_env_from(&mut cmd, &root, &LightrAgentSettings::default(), "ses-empty");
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
            models: vec![LightrModelSettings {
                id: "claude".into(),
                context_window: Some(200_000),
                max_tokens: Some(8_192),
                supports_vision: None,
            }],
        };
        let text = serde_json::to_string(&settings).unwrap();
        assert!(text.contains("\"apiKey\""));
        assert!(text.contains("\"baseUrl\""));
        assert!(text.contains("\"contextWindow\""));
        assert!(text.contains("\"maxTokens\""));
        let parsed: LightrAgentSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, LightrAgentSettings::default());
        // 旧配置（没有 models 字段）仍可读，且模型列表为空
        let legacy: LightrAgentSettings =
            serde_json::from_str(r#"{"provider":"openai","model":"coder390"}"#).unwrap();
        assert!(legacy.models.is_empty());
        assert_eq!(legacy.context_window_for("coder390"), None);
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
            models: vec![LightrModelSettings {
                id: "gpt-5".into(),
                context_window: Some(400_000),
                max_tokens: None,
                supports_vision: None,
            }],
        };
        write_settings_to(&path, &settings).unwrap();
        assert_eq!(read_settings_from(&path), settings);

        std::fs::write(&path, "{ not json").unwrap();
        assert_eq!(read_settings_from(&path), LightrAgentSettings::default());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn models_endpoint_normalizes_base_url() {
        assert_eq!(
            models_endpoint("https://api.lightr.cn").unwrap(),
            "https://api.lightr.cn/v1/models"
        );
        assert_eq!(
            models_endpoint("https://api.lightr.cn/").unwrap(),
            "https://api.lightr.cn/v1/models"
        );
        // 已带版本段：不重复拼 /v1（避免 /v1/v1）
        assert_eq!(
            models_endpoint("https://api.lightr.cn/v1").unwrap(),
            "https://api.lightr.cn/v1/models"
        );
        assert_eq!(
            models_endpoint("https://api.lightr.cn/v1/").unwrap(),
            "https://api.lightr.cn/v1/models"
        );
        // 用户粘贴完整端点
        assert_eq!(
            models_endpoint("https://api.lightr.cn/v1/chat/completions").unwrap(),
            "https://api.lightr.cn/v1/models"
        );
        // 端点后缀 + 尾部斜杠的顺序无关
        assert_eq!(
            models_endpoint("https://api.lightr.cn/v1/chat/completions/").unwrap(),
            "https://api.lightr.cn/v1/models"
        );
        assert_eq!(
            models_endpoint("https://api.lightr.cn/v1/models/").unwrap(),
            "https://api.lightr.cn/v1/models"
        );
        assert_eq!(
            models_endpoint("https://api.lightr.cn/v1/models").unwrap(),
            "https://api.lightr.cn/v1/models"
        );
        // 自定义反代路径：沿用路径，不追加 /v1（与 goose base_path 推导一致）
        assert_eq!(
            models_endpoint("https://host/proxy").unwrap(),
            "https://host/proxy/models"
        );
        // 无 scheme：本地地址补 http
        assert_eq!(
            models_endpoint("127.0.0.1:1234").unwrap(),
            "http://127.0.0.1:1234/v1/models"
        );
        assert!(models_endpoint("  ").is_err());
    }

    #[test]
    fn parse_remote_models_accepts_openai_shape_and_hints() {
        let payload = serde_json::json!({
            "object": "list",
            "data": [
                { "id": "coder390" },
                { "id": "coder390" },
                {
                    "id": "long-ctx",
                    "context_length": 256000,
                    "max_output_tokens": 32000
                },
                {
                    "id": "llama-local",
                    "meta": { "n_ctx": 8192 }
                },
                { "id": "" },
            ]
        });
        let models = parse_remote_models(&payload);
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["coder390", "llama-local", "long-ctx"]);
        let long = models.iter().find(|m| m.id == "long-ctx").unwrap();
        assert_eq!(long.context_window, Some(256_000));
        assert_eq!(long.max_tokens, Some(32_000));
        let local = models.iter().find(|m| m.id == "llama-local").unwrap();
        assert_eq!(local.context_window, Some(8_192));

        // 顶层数组 / 纯字符串也容忍
        let plain = serde_json::json!(["a", "b"]);
        let ids: Vec<String> = parse_remote_models(&plain).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec!["a", "b"]);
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
        assert!(text.contains("LIGHTR_LAUNCH"));
        assert!(!text.contains("called goose"));
        assert!(text.contains("{% if include_extensions"));
        assert!(text.contains("{% for extension in extensions %}"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn branded_prompt_upgrades_only_the_stock_template_once() {
        let root = std::env::temp_dir().join("lightr-vibe-prompt-upgrade");
        let path = root.join("config/prompts/system.md");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, ORIGINAL_SYSTEM_PROMPT.replace("\r\n", "\n")).unwrap();
        ensure_branded_prompts(&root).unwrap();
        ensure_branded_prompts(&root).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), BRANDED_SYSTEM_PROMPT);
        let _ = std::fs::remove_dir_all(root);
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
