// MCP 注册表与会话注入（design §2.2 / §5）。
//
// 事实源：`<namespace>/mcp.json`（只写应用命名空间）。
// 注入时机：ACP `session/new` / `session/load` 读取，修改后需新建或重连会话才生效。
// 不写 `~/.claude.json`、`~/.codex/config.toml`、`opencode.jsonc`、goose `config.yaml`。
//
// 错误串沿用 `前缀: 中文` 约定（前端按前缀映射提示）：
// `invalid-name` / `invalid-transport` / `invalid-command` / `invalid-url` /
// `invalid-entry` / `not-found` / `unsupported-engine`。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

use crate::agent_type::AgentType;
use crate::engine;
use crate::storage;

/// 注册表文件名（位于应用命名空间根）。
const REGISTRY_FILE: &str = "mcp.json";

const TRANSPORT_STDIO: &str = "stdio";
const TRANSPORT_HTTP: &str = "http";
const TRANSPORT_SSE: &str = "sse";

fn default_enabled() -> bool {
    true
}

fn default_version() -> u32 {
    1
}

/// env / headers 的行结构：便于界面编辑与 ACP 映射。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KeyValue {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub value: String,
}

/// mcp.json 中的一条服务记录。
///
/// `transport` 在 JSON 中写作 `type`（ACP 与前端契约同名）；未知传输类型在注入时跳过，
/// 手工编辑错误不会让会话创建失败。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpEntry {
    /// 手工编辑漏写 id 时默认空串（读取层跳过），避免整表反序列化失败。
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(rename = "type", default)]
    pub transport: String,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: Vec<KeyValue>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: Vec<KeyValue>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub agents: Vec<String>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

/// mcp.json 顶层结构。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpRegistry {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub servers: Vec<McpEntry>,
}

/// 命令层下发形状：与注册表条目字段完全一致（前端 TS `McpServerView` 逐字段对齐）。
pub(crate) type McpServerView = McpEntry;

/// `mcp_create` / `mcp_update` 的输入结构（id 与时间戳由 Rust 生成）。
/// 缺省字段按空/None 处理：`mcp_update` 是整体替换，前端始终传全量。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpServerInput {
    #[serde(default)]
    pub name: String,
    #[serde(rename = "type", default)]
    pub transport: String,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: Vec<KeyValue>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: Vec<KeyValue>,
}

// ---------- 路径 ----------

/// 应用命名空间根：`~/.lightr-vibe/lightr-vibe/`。
pub(crate) fn app_root() -> Result<PathBuf, String> {
    engine::app_namespace_dir()
}

/// 注册表路径：`<namespace>/mcp.json`。
pub(crate) fn registry_path(root: &Path) -> PathBuf {
    root.join(REGISTRY_FILE)
}

// ---------- 校验 ----------

fn is_http_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// 校验输入：名称、传输类型、必填字段与 env/headers 行。
/// `exclude_id` 用于更新时跳过自身，避免“和自己重名”。
fn validate_input(
    registry: &McpRegistry,
    input: &McpServerInput,
    exclude_id: Option<&str>,
) -> Result<(), String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("invalid-name: 名称不能为空".into());
    }
    if name.to_ascii_lowercase().starts_with("lightr-") {
        return Err(
            "invalid-name: 名称不能以 lightr- 开头（lightr-ask 为内置保留名）".into(),
        );
    }
    if registry
        .servers
        .iter()
        .any(|entry| Some(entry.id.as_str()) != exclude_id && entry.name.eq_ignore_ascii_case(name))
    {
        return Err(format!("invalid-name: 已存在同名 MCP: {}", name));
    }

    let transport = input.transport.trim().to_ascii_lowercase();
    match transport.as_str() {
        TRANSPORT_STDIO => {
            let has_command = input
                .command
                .as_deref()
                .map(str::trim)
                .filter(|command| !command.is_empty())
                .is_some();
            if !has_command {
                return Err("invalid-command: stdio 类型必须提供 command".into());
            }
        }
        TRANSPORT_HTTP | TRANSPORT_SSE => {
            let url = input.url.as_deref().map(str::trim).unwrap_or("");
            if url.is_empty() {
                return Err("invalid-url: http/sse 类型必须提供 url".into());
            }
            if !is_http_url(url) {
                return Err(format!(
                    "invalid-url: url 必须以 http:// 或 https:// 开头: {}",
                    url
                ));
            }
        }
        _ => {
            return Err(format!(
                "invalid-transport: 不支持的传输类型: {}",
                input.transport.trim()
            ))
        }
    }

    if input.env.iter().any(|item| item.name.trim().is_empty()) {
        return Err("invalid-entry: env 中存在空名称".into());
    }
    if input.headers.iter().any(|item| item.name.trim().is_empty()) {
        return Err("invalid-entry: headers 中存在空名称".into());
    }
    Ok(())
}

// ---------- 注册表 IO ----------

/// 读取注册表；文件缺失 → 空表。损坏时备份原文后按空表继续，
/// 保证用户手工编辑出错不会让设置页/会话崩掉。
fn load_registry(root: &Path) -> Result<McpRegistry, String> {
    let path = registry_path(root);
    match storage::read_json::<McpRegistry>(&path) {
        Ok(Some(registry)) => Ok(registry),
        Ok(None) => Ok(McpRegistry::default()),
        Err(err) => {
            eprintln!("[mcp] {}", err);
            if let Err(backup_err) = storage::backup_file(&path) {
                eprintln!("[mcp] 备份损坏的 mcp.json 失败: {}", backup_err);
            }
            Ok(McpRegistry::default())
        }
    }
}

fn save_registry(root: &Path, registry: &McpRegistry) -> Result<(), String> {
    storage::write_json(&registry_path(root), registry)
}

// ---------- 输入规范化 ----------

struct NormalizedInput {
    name: String,
    transport: String,
    command: Option<String>,
    args: Vec<String>,
    env: Vec<KeyValue>,
    url: Option<String>,
    headers: Vec<KeyValue>,
}

fn normalize_kv(items: &[KeyValue]) -> Vec<KeyValue> {
    items
        .iter()
        .map(|item| KeyValue {
            name: item.name.trim().to_string(),
            value: item.value.clone(),
        })
        .collect()
}

fn non_empty_trimmed(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

/// 按传输类型归一化：stdio 只保留 command/args/env，http/sse 只保留 url/headers。
/// 切换类型后旧字段不会残留，避免 mcp.json 出现互相矛盾的字段。
fn normalize_input(input: &McpServerInput) -> NormalizedInput {
    let transport = input.transport.trim().to_ascii_lowercase();
    match transport.as_str() {
        TRANSPORT_STDIO => NormalizedInput {
            name: input.name.trim().to_string(),
            transport,
            command: non_empty_trimmed(input.command.as_deref()),
            args: input.args.clone(),
            env: normalize_kv(&input.env),
            url: None,
            headers: Vec::new(),
        },
        _ => NormalizedInput {
            name: input.name.trim().to_string(),
            transport,
            command: None,
            args: Vec::new(),
            env: Vec::new(),
            url: non_empty_trimmed(input.url.as_deref()),
            headers: normalize_kv(&input.headers),
        },
    }
}

// ---------- 命令层实现（_at 可注入根目录，便于单测） ----------

pub(crate) fn list_at(root: &Path) -> Result<Vec<McpServerView>, String> {
    // 缺 id 的记录无法被前端稳定标识（v-for key / 按 id 更新），读取层直接跳过；
    // 数据仍在 mcp.json 中，用户补上 id 即可恢复。
    Ok(load_registry(root)?
        .servers
        .into_iter()
        .filter(|entry| {
            if entry.id.trim().is_empty() {
                eprintln!("[mcp] 跳过缺少 id 的记录: {}", entry.name);
                false
            } else {
                true
            }
        })
        .collect())
}

pub(crate) fn create_at(
    root: &Path,
    input: &McpServerInput,
) -> Result<McpServerView, String> {
    let mut registry = load_registry(root)?;
    validate_input(&registry, input, None)?;
    let normalized = normalize_input(input);

    let now = storage::now_ms();
    let entry = McpEntry {
        id: storage::new_id("mcp"),
        name: normalized.name,
        transport: normalized.transport,
        command: normalized.command,
        args: normalized.args,
        env: normalized.env,
        url: normalized.url,
        headers: normalized.headers,
        enabled: true,
        agents: Vec::new(),
        created_at: now,
        updated_at: now,
    };
    registry.servers.push(entry.clone());
    if registry.version == 0 {
        registry.version = default_version();
    }
    save_registry(root, &registry)?;
    Ok(entry)
}

pub(crate) fn update_at(
    root: &Path,
    id: &str,
    input: &McpServerInput,
) -> Result<McpServerView, String> {
    let mut registry = load_registry(root)?;
    // 先定位再校验：未知 id 一律 not-found，不被名称校验结果掩盖
    let index = registry
        .servers
        .iter()
        .position(|entry| entry.id == id)
        .ok_or_else(|| "not-found: MCP 不存在".to_string())?;
    validate_input(&registry, input, Some(id))?;
    let entry = &mut registry.servers[index];
    let normalized = normalize_input(input);

    entry.name = normalized.name;
    entry.transport = normalized.transport;
    entry.command = normalized.command;
    entry.args = normalized.args;
    entry.env = normalized.env;
    entry.url = normalized.url;
    entry.headers = normalized.headers;
    // enabled / agents / created_at 不由整表替换，交给各自的命令维护
    entry.updated_at = storage::now_ms();

    let updated = entry.clone();
    save_registry(root, &registry)?;
    Ok(updated)
}

pub(crate) fn delete_at(root: &Path, id: &str) -> Result<(), String> {
    let mut registry = load_registry(root)?;
    let index = registry
        .servers
        .iter()
        .position(|entry| entry.id == id)
        .ok_or_else(|| "not-found: MCP 不存在".to_string())?;
    registry.servers.remove(index);
    save_registry(root, &registry)
}

pub(crate) fn set_enabled_at(
    root: &Path,
    id: &str,
    enabled: bool,
) -> Result<McpServerView, String> {
    let mut registry = load_registry(root)?;
    let entry = registry
        .servers
        .iter_mut()
        .find(|entry| entry.id == id)
        .ok_or_else(|| "not-found: MCP 不存在".to_string())?;
    entry.enabled = enabled;
    entry.updated_at = storage::now_ms();

    let updated = entry.clone();
    save_registry(root, &registry)?;
    Ok(updated)
}

/// 解析前端传来的引擎 wire 列表：只接受四个内置引擎，未知值给中文错误。
fn parse_agent_wires(agents: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for raw in agents {
        let wire = raw.trim();
        let agent = AgentType::from_wire(wire)
            .ok_or_else(|| format!("unsupported-engine: 不支持的引擎: {}", wire))?;
        let wire = agent.as_wire().to_string();
        if !out.contains(&wire) {
            out.push(wire);
        }
    }
    Ok(out)
}

pub(crate) fn assign_at(
    root: &Path,
    id: &str,
    agents: &[String],
) -> Result<McpServerView, String> {
    let wires = parse_agent_wires(agents)?;
    let mut registry = load_registry(root)?;
    let entry = registry
        .servers
        .iter_mut()
        .find(|entry| entry.id == id)
        .ok_or_else(|| "not-found: MCP 不存在".to_string())?;
    entry.agents = wires;
    entry.updated_at = storage::now_ms();

    let updated = entry.clone();
    save_registry(root, &registry)?;
    Ok(updated)
}

// ---------- 会话注入 ----------

fn kv_values(items: &[KeyValue]) -> Option<Vec<Value>> {
    // 手工编辑出现空名称时整条记录不注入（与 invalid-entry 校验保持一致），
    // 避免把畸形 server 塞进 ACP 参数拖垮会话。
    if items.iter().any(|item| item.name.trim().is_empty()) {
        return None;
    }
    Some(
        items
            .iter()
            .map(|item| json!({ "name": item.name.trim(), "value": item.value }))
            .collect(),
    )
}

/// 单条记录 → ACP `McpServer`（design §5.1，research §4）。
///
/// - stdio **不得带** `type`（`claude-agent-acp` 会跳过带 `type: "stdio"` 的项）；
/// - http/sse 必须带 `type`；
/// - `args` / `env` / `headers` 始终是数组。
///
/// 记录不合法（缺 command/url、传输类型未知、env/headers 空名称）→ None，由调用方跳过。
pub(crate) fn to_acp_server(entry: &McpEntry) -> Option<Value> {
    let name = entry.name.trim();
    if name.is_empty() {
        return None;
    }
    let transport = entry.transport.trim().to_ascii_lowercase();
    match transport.as_str() {
        TRANSPORT_STDIO => {
            let command = non_empty_trimmed(entry.command.as_deref())?;
            let env = kv_values(&entry.env)?;
            Some(json!({
                "name": name,
                "command": command,
                "args": entry.args,
                "env": env,
            }))
        }
        TRANSPORT_HTTP | TRANSPORT_SSE => {
            let url = non_empty_trimmed(entry.url.as_deref())?;
            if !is_http_url(&url) {
                return None;
            }
            let headers = kv_values(&entry.headers)?;
            Some(json!({
                "type": transport,
                "name": name,
                "url": url,
                "headers": headers,
            }))
        }
        _ => None,
    }
}

/// 可注入根目录的注入列表构造（单测使用）。
///
/// 读取/解析失败只记录日志并返回空列表：用户 MCP 是增强项，不能拖垮会话创建。
pub(crate) fn servers_for_engine_at(root: &Path, engine: AgentType) -> Vec<Value> {
    let path = registry_path(root);
    let registry = match storage::read_json::<McpRegistry>(&path) {
        Ok(Some(registry)) => registry,
        Ok(None) => return Vec::new(),
        Err(err) => {
            eprintln!(
                "[mcp] 读取 {} 失败，本次不注入用户 MCP: {}",
                path.display(),
                err
            );
            return Vec::new();
        }
    };

    let wire = engine.as_wire();
    let mut names: Vec<String> = Vec::new();
    let mut servers: Vec<Value> = Vec::new();
    for entry in registry.servers.iter().filter(|entry| {
        entry.enabled && entry.agents.iter().any(|agent| agent == wire)
    }) {
        let name = entry.name.trim().to_string();
        if entry.id.trim().is_empty() {
            eprintln!("[mcp] 跳过缺少 id 的记录: {}", name);
            continue;
        }
        // 写入时已拒绝 lightr- 前缀；这里再兜底一次——companion 缺席时内置项不存在，
        // 不能让手工写入的用户条目占用 lightr-* 的工具命名空间。
        if name.to_ascii_lowercase().starts_with("lightr-") {
            eprintln!("[mcp] 跳过保留名 MCP: {}", name);
            continue;
        }
        if !name.is_empty() && names.iter().any(|existing| existing == &name) {
            eprintln!("[mcp] 跳过重名 MCP: {}", name);
            continue;
        }
        match to_acp_server(entry) {
            Some(server) => {
                if !name.is_empty() {
                    names.push(name);
                }
                servers.push(server);
            }
            None => eprintln!("[mcp] 跳过无效的 MCP 记录: {} ({})", entry.name, entry.id),
        }
    }
    servers
}

/// 某引擎新建/重连会话时注入的用户 MCP 列表（供 `acp::mcp_servers_for` 合并）。
pub(crate) fn servers_for_engine(engine: AgentType) -> Vec<Value> {
    match app_root() {
        Ok(root) => servers_for_engine_at(&root, engine),
        Err(err) => {
            eprintln!("[mcp] 无法定位应用命名空间，本次不注入用户 MCP: {}", err);
            Vec::new()
        }
    }
}

// ---------- Tauri commands ----------

#[tauri::command]
pub fn mcp_list() -> Result<Vec<McpServerView>, String> {
    list_at(&app_root()?)
}

#[tauri::command]
pub fn mcp_create(server: McpServerInput) -> Result<McpServerView, String> {
    create_at(&app_root()?, &server)
}

#[tauri::command]
pub fn mcp_update(id: String, server: McpServerInput) -> Result<McpServerView, String> {
    update_at(&app_root()?, &id, &server)
}

#[tauri::command]
pub fn mcp_delete(id: String) -> Result<(), String> {
    delete_at(&app_root()?, &id)
}

#[tauri::command]
pub fn mcp_set_enabled(id: String, enabled: bool) -> Result<McpServerView, String> {
    set_enabled_at(&app_root()?, &id, enabled)
}

#[tauri::command]
pub fn mcp_assign(id: String, agents: Vec<String>) -> Result<McpServerView, String> {
    assign_at(&app_root()?, &id, &agents)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp_root(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("lightr-mcp-test-{}-{}", tag, stamp));
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        dir
    }

    fn stdio_input(name: &str) -> McpServerInput {
        McpServerInput {
            name: name.into(),
            transport: TRANSPORT_STDIO.into(),
            command: Some("npx".into()),
            args: vec!["-y".into(), "mcp-server".into()],
            env: vec![KeyValue {
                name: "K".into(),
                value: "V".into(),
            }],
            url: None,
            headers: Vec::new(),
        }
    }

    fn http_input(name: &str) -> McpServerInput {
        McpServerInput {
            name: name.into(),
            transport: TRANSPORT_HTTP.into(),
            command: None,
            args: Vec::new(),
            env: Vec::new(),
            url: Some("https://mcp.example.com/mcp".into()),
            headers: vec![KeyValue {
                name: "Authorization".into(),
                value: "Bearer token".into(),
            }],
        }
    }

    fn entry(transport: &str) -> McpEntry {
        McpEntry {
            id: "mcp-test".into(),
            name: "demo".into(),
            transport: transport.into(),
            command: None,
            args: Vec::new(),
            env: Vec::new(),
            url: None,
            headers: Vec::new(),
            enabled: true,
            agents: Vec::new(),
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn registry_roundtrip_uses_camel_case() {
        let root = tmp_root("roundtrip");
        let created = create_at(&root, &stdio_input("fetch")).unwrap();
        assert!(created.id.starts_with("mcp-"));
        assert!(created.enabled);
        assert!(created.agents.is_empty());
        assert!(created.created_at > 0);

        let text = fs::read_to_string(registry_path(&root)).unwrap();
        assert!(text.contains("\"servers\""));
        assert!(text.contains("\"createdAt\""));
        assert!(text.contains("\"updatedAt\""));
        assert!(text.contains("\"type\": \"stdio\""));
        assert!(!text.contains("created_at"), "不得写出 snake_case 键");
        assert!(!text.contains("transport"), "JSON 键必须是 type");

        let list = list_at(&root).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0], created);

        let value = serde_json::to_value(&list[0]).unwrap();
        assert_eq!(value["type"], "stdio");
        assert_eq!(value["name"], "fetch");
        assert!(value.get("createdAt").is_some());
        assert!(value.get("updatedAt").is_some());
        assert_eq!(value["args"], json!(["-y", "mcp-server"]));
        assert_eq!(value["env"], json!([{ "name": "K", "value": "V" }]));
        assert_eq!(value["headers"], json!([]));
        assert!(value["command"].is_string());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn create_validates_name() {
        let root = tmp_root("name");

        let err = create_at(&root, &stdio_input("   ")).unwrap_err();
        assert!(err.starts_with("invalid-name"), "错误信息: {}", err);

        for reserved in ["lightr-ask", "lightr-custom", "Lightr-Custom"] {
            let err = create_at(&root, &stdio_input(reserved)).unwrap_err();
            assert!(err.starts_with("invalid-name"), "{} 应被拒绝: {}", reserved, err);
            assert!(err.contains("lightr-"), "错误信息: {}", err);
        }

        create_at(&root, &stdio_input("fetch")).unwrap();
        // 重名（大小写不敏感）
        let err = create_at(&root, &stdio_input("FETCH")).unwrap_err();
        assert!(err.starts_with("invalid-name"), "错误信息: {}", err);
        assert_eq!(list_at(&root).unwrap().len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn create_validates_transport_and_required_fields() {
        let root = tmp_root("transport");

        let mut input = stdio_input("bad-transport");
        input.transport = "websocket".into();
        let err = create_at(&root, &input).unwrap_err();
        assert!(err.starts_with("invalid-transport"), "错误信息: {}", err);

        let mut input = stdio_input("no-command");
        input.command = None;
        let err = create_at(&root, &input).unwrap_err();
        assert!(err.starts_with("invalid-command"), "错误信息: {}", err);

        let mut input = stdio_input("blank-command");
        input.command = Some("   ".into());
        let err = create_at(&root, &input).unwrap_err();
        assert!(err.starts_with("invalid-command"), "错误信息: {}", err);

        let mut input = http_input("no-url");
        input.url = None;
        let err = create_at(&root, &input).unwrap_err();
        assert!(err.starts_with("invalid-url"), "错误信息: {}", err);

        let mut input = http_input("ftp-url");
        input.url = Some("ftp://example.com/mcp".into());
        let err = create_at(&root, &input).unwrap_err();
        assert!(err.starts_with("invalid-url"), "错误信息: {}", err);

        let mut input = http_input("blank-url");
        input.url = Some("   ".into());
        let err = create_at(&root, &input).unwrap_err();
        assert!(err.starts_with("invalid-url"), "错误信息: {}", err);

        let mut input = stdio_input("empty-env-name");
        input.env = vec![KeyValue {
            name: "  ".into(),
            value: "v".into(),
        }];
        let err = create_at(&root, &input).unwrap_err();
        assert!(err.starts_with("invalid-entry"), "错误信息: {}", err);
        assert!(err.contains("env"), "错误信息: {}", err);

        let mut input = http_input("empty-header-name");
        input.headers = vec![KeyValue {
            name: "".into(),
            value: "v".into(),
        }];
        let err = create_at(&root, &input).unwrap_err();
        assert!(err.starts_with("invalid-entry"), "错误信息: {}", err);
        assert!(err.contains("headers"), "错误信息: {}", err);

        // 失败创建不落盘
        assert!(list_at(&root).unwrap().is_empty());

        // 合法 http 可通过
        let created = create_at(&root, &http_input("ctx")).unwrap();
        assert_eq!(created.transport, TRANSPORT_HTTP);
        assert!(created.command.is_none());
        assert!(created.args.is_empty());
        assert_eq!(created.headers.len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn servers_for_engine_filters_enabled_and_agents() {
        let root = tmp_root("filter");

        let claude_only = create_at(&root, &stdio_input("claude-only")).unwrap();
        assign_at(&root, &claude_only.id, &["claude_code".into()]).unwrap();

        let codex_only = create_at(&root, &http_input("codex-only")).unwrap();
        assign_at(&root, &codex_only.id, &["codex".into()]).unwrap();

        let disabled = create_at(&root, &stdio_input("disabled")).unwrap();
        assign_at(&root, &disabled.id, &["claude_code".into()]).unwrap();
        set_enabled_at(&root, &disabled.id, false).unwrap();

        // 未分配任何引擎 → 谁都不注入
        create_at(&root, &stdio_input("unassigned")).unwrap();

        let claude = servers_for_engine_at(&root, AgentType::ClaudeCode);
        assert_eq!(claude.len(), 1, "disabled 不应注入");
        assert_eq!(claude[0]["name"], "claude-only");
        assert!(claude[0].get("type").is_none(), "stdio 注入不得带 type");

        let codex = servers_for_engine_at(&root, AgentType::Codex);
        assert_eq!(codex.len(), 1);
        assert_eq!(codex[0]["name"], "codex-only");
        assert_eq!(codex[0]["type"], "http");
        assert_eq!(codex[0]["headers"], json!([{ "name": "Authorization", "value": "Bearer token" }]));

        assert!(servers_for_engine_at(&root, AgentType::OpenCode).is_empty());
        assert!(servers_for_engine_at(&root, AgentType::LightrAgent).is_empty());

        // 注册表损坏 → 空列表（不 panic、不阻断会话）
        fs::write(registry_path(&root), "{ not json").unwrap();
        assert!(servers_for_engine_at(&root, AgentType::ClaudeCode).is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn to_acp_server_matches_acp_schema() {
        // stdio：无 type，数组字段始终存在
        let mut stdio = entry(TRANSPORT_STDIO);
        stdio.name = "fetch".into();
        stdio.command = Some("uvx".into());
        stdio.args = vec!["mcp-server-fetch".into()];
        stdio.env = vec![KeyValue {
            name: "K".into(),
            value: "V".into(),
        }];
        let value = to_acp_server(&stdio).unwrap();
        assert_eq!(value["name"], "fetch");
        assert_eq!(value["command"], "uvx");
        assert_eq!(value["args"], json!(["mcp-server-fetch"]));
        assert_eq!(value["env"], json!([{ "name": "K", "value": "V" }]));
        assert!(
            value.get("type").is_none(),
            "stdio 绝不能带 type（claude-agent-acp 会跳过）"
        );

        // 空 args/env → 空数组
        let mut empty_stdio = entry(TRANSPORT_STDIO);
        empty_stdio.command = Some("server".into());
        let value = to_acp_server(&empty_stdio).unwrap();
        assert_eq!(value["args"], json!([]));
        assert_eq!(value["env"], json!([]));

        // http
        let mut http = entry(TRANSPORT_HTTP);
        http.name = "context7".into();
        http.url = Some("https://mcp.context7.com/mcp".into());
        http.headers = vec![KeyValue {
            name: "Authorization".into(),
            value: "Bearer x".into(),
        }];
        let value = to_acp_server(&http).unwrap();
        assert_eq!(value["type"], "http");
        assert_eq!(value["name"], "context7");
        assert_eq!(value["url"], "https://mcp.context7.com/mcp");
        assert_eq!(value["headers"], json!([{ "name": "Authorization", "value": "Bearer x" }]));
        assert!(value.get("command").is_none());
        assert!(value.get("env").is_none());

        // sse（headers 为空也必须下发 []）
        let mut sse = entry(TRANSPORT_SSE);
        sse.url = Some("https://example.com/sse".into());
        let value = to_acp_server(&sse).unwrap();
        assert_eq!(value["type"], "sse");
        assert_eq!(value["headers"], json!([]));

        // 非法记录 → None
        assert!(to_acp_server(&entry("websocket")).is_none());
        assert!(to_acp_server(&entry(TRANSPORT_STDIO)).is_none());
        let mut bad_http = entry(TRANSPORT_HTTP);
        bad_http.url = Some("ftp://example.com".into());
        assert!(to_acp_server(&bad_http).is_none());
        let mut empty_env = entry(TRANSPORT_STDIO);
        empty_env.command = Some("server".into());
        empty_env.env = vec![KeyValue {
            name: String::new(),
            value: "v".into(),
        }];
        assert!(to_acp_server(&empty_env).is_none());
    }

    #[test]
    fn update_replaces_fields_and_keeps_identity() {
        let root = tmp_root("update");
        let created = create_at(&root, &stdio_input("fetch")).unwrap();

        let mut input = http_input("fetch-http");
        input.headers = vec![KeyValue {
            name: "X-Key".into(),
            value: "v".into(),
        }];
        let updated = update_at(&root, &created.id, &input).unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.created_at, created.created_at);
        assert_eq!(updated.name, "fetch-http");
        assert_eq!(updated.transport, TRANSPORT_HTTP);
        assert!(updated.command.is_none(), "切换 http 后旧 command 应清空");
        assert!(updated.args.is_empty());
        assert!(updated.env.is_empty());
        assert_eq!(updated.headers.len(), 1);
        assert!(updated.updated_at >= created.updated_at);

        // 与其它记录重名 → 拒绝
        create_at(&root, &stdio_input("other")).unwrap();
        let err = update_at(&root, &created.id, &stdio_input("OTHER")).unwrap_err();
        assert!(err.starts_with("invalid-name"), "错误信息: {}", err);

        // 改成自己的名字不算重名
        update_at(&root, &created.id, &stdio_input("fetch-http")).unwrap();

        // 未知 id
        let err = update_at(&root, "mcp-nope", &stdio_input("x")).unwrap_err();
        assert!(err.starts_with("not-found"), "错误信息: {}", err);

        // 删除
        delete_at(&root, &created.id).unwrap();
        assert_eq!(list_at(&root).unwrap().len(), 1);
        let err = delete_at(&root, &created.id).unwrap_err();
        assert!(err.starts_with("not-found"), "错误信息: {}", err);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn assign_rejects_unknown_engine_and_missing_id() {
        let root = tmp_root("assign");
        let created = create_at(&root, &stdio_input("fetch")).unwrap();

        let err = assign_at(&root, &created.id, &["bogus".into()]).unwrap_err();
        assert!(err.starts_with("unsupported-engine"), "错误信息: {}", err);
        assert!(err.contains("不支持的引擎"), "错误信息: {}", err);

        let err = assign_at(&root, "mcp-nope", &[]).unwrap_err();
        assert!(err.starts_with("not-found"), "错误信息: {}", err);

        // 去重且保持输入顺序
        let assigned = assign_at(
            &root,
            &created.id,
            &["codex".into(), "codex".into(), "claude_code".into()],
        )
        .unwrap();
        assert_eq!(assigned.agents, vec!["codex", "claude_code"]);

        let err = set_enabled_at(&root, "mcp-nope", true).unwrap_err();
        assert!(err.starts_with("not-found"), "错误信息: {}", err);

        let _ = fs::remove_dir_all(&root);
    }

    /// 手工编辑 mcp.json 的防御：缺 id 的记录不参与下发/注入，
    /// 保留前缀即使在文件里写着也不注入（内置 companion 缺席时尤其重要）。
    #[test]
    fn hand_edited_registry_is_skipped_defensively() {
        let root = tmp_root("hand-edit");
        let raw = json!({
            "version": 1,
            "servers": [
                {
                    "name": "no-id", "type": "stdio", "command": "npx",
                    "args": [], "env": [], "headers": [], "enabled": true,
                    "agents": ["claude_code"]
                },
                {
                    "id": "mcp-ok", "name": "ok", "type": "stdio", "command": "npx",
                    "args": [], "env": [], "headers": [], "enabled": true,
                    "agents": ["claude_code"]
                },
                {
                    "id": "mcp-reserved", "name": "lightr-evil", "type": "stdio",
                    "command": "npx", "args": [], "env": [], "headers": [],
                    "enabled": true, "agents": ["claude_code"]
                }
            ]
        });
        fs::write(registry_path(&root), raw.to_string()).unwrap();

        let list = list_at(&root).unwrap();
        assert_eq!(list.len(), 2, "缺 id 的记录不应下发");
        assert!(list.iter().all(|entry| !entry.id.trim().is_empty()));

        let injected = servers_for_engine_at(&root, AgentType::ClaudeCode);
        assert_eq!(injected.len(), 1, "保留前缀不应注入");
        assert_eq!(injected[0]["name"], "ok");

        let _ = fs::remove_dir_all(&root);
    }
}
