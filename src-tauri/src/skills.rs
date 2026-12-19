// 技能注册表与目录同步（design §2 / §4）。
//
// 事实源：`<namespace>/skills/<dir>/SKILL.md`；分配真相：`<namespace>/skills.json`。
// 分发方式：在各引擎的技能发现目录建立指向源目录的链接（links.rs），不做内容复制。

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::agent_type::AgentType;
use crate::engine;
use crate::lightr_agent;
use crate::links::{self, LinkState};
use crate::storage;

/// 技能识别文件（各引擎以该文件判定目录是否为技能）。
const SKILL_FILE: &str = "SKILL.md";
/// 注册表文件名（位于应用命名空间根）。
const REGISTRY_FILE: &str = "skills.json";
/// 技能源目录名。
const SOURCE_DIR_NAME: &str = "skills";

fn default_enabled() -> bool {
    true
}

fn default_version() -> u32 {
    1
}

/// skills.json 中的一条技能记录。
/// `dir` 是源目录名（文件系统真相），`name` 是可编辑的显示名。
/// `agents` 存引擎 wire 名；未知值在 reconcile 时忽略，保证手工编辑不崩。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillEntry {
    pub id: String,
    pub dir: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub agents: Vec<String>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

/// skills.json 顶层结构。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillsRegistry {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub skills: Vec<SkillEntry>,
}

/// 列表返回项：注册表字段 + 源目录是否缺失。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillSnapshot {
    pub id: String,
    pub dir: String,
    pub name: String,
    pub description: String,
    pub agents: Vec<String>,
    pub enabled: bool,
    pub created_at: u64,
    pub updated_at: u64,
    /// 源目录（或 SKILL.md）不存在 → true；记录保留，由用户决定移除或重新导入。
    pub missing: bool,
}

/// 单技能 / 单引擎的链接同步结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LinkOutcome {
    /// 已存在且指向正确
    Linked,
    /// 本次新建
    Created,
    /// 取消分配后删除了本应用创建的链接
    Removed,
    /// 已分配但源目录缺失
    Missing,
    /// 目标位置被真实目录/其他链接占据
    Conflict,
    /// 未分配且目标位置没有可清理的本应用链接
    Unassigned,
    /// 操作失败（message 带中文原因）
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillLinkState {
    pub skill_id: String,
    pub skill_dir: String,
    pub engine: String,
    pub path: String,
    pub state: LinkOutcome,
    pub message: Option<String>,
}

/// `SkillView.links` 的单项：某引擎上的链接现状快照（只读，不触发同步）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillLinkRef {
    pub engine: String,
    pub path: String,
    /// `linked` | `missing` | `conflict` | `unassigned`
    pub state: String,
}

/// 设置页技能卡片的下发形状（design §6）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillView {
    pub id: String,
    pub dir: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub agents: Vec<String>,
    /// `SKILL.md` 的修改时间（毫秒）；源文件缺失时回退到注册表 updatedAt。
    pub mtime_ms: u64,
    /// `ok` | `missing` | `conflict`
    pub state: String,
    pub links: Vec<SkillLinkRef>,
}

/// 引擎目标目录信息：前端据此显示分配入口与支持状态，不在组件里硬编码路径。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillEngineView {
    pub engine: String,
    pub label: String,
    pub path: String,
    pub supported: bool,
    pub link_count: usize,
    pub conflict_count: usize,
}

/// `skills_list` 返回：技能卡片 + 引擎目标表。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillsSnapshot {
    pub skills: Vec<SkillView>,
    pub engines: Vec<SkillEngineView>,
}

/// `skills_assign` 返回：更新后的卡片 + 本次链接同步结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssignResult {
    pub skill: SkillView,
    pub links: Vec<SkillLinkState>,
}

/// `skills_sync` 返回：逐项链接同步结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncResult {
    pub results: Vec<SkillLinkState>,
}

// ---------- 路径 ----------

/// 应用命名空间根：`~/.lightr-vibe/lightr-vibe/`。
pub(crate) fn app_root() -> Result<PathBuf, String> {
    engine::app_namespace_dir()
}

/// 技能源目录：`<namespace>/skills`。
pub(crate) fn source_dir(root: &Path) -> PathBuf {
    root.join(SOURCE_DIR_NAME)
}

/// 注册表路径：`<namespace>/skills.json`。
pub(crate) fn registry_path(root: &Path) -> PathBuf {
    root.join(REGISTRY_FILE)
}

/// 源技能目录路径：只接受安全单层目录名，任何路径穿越都拒绝。
pub(crate) fn skill_dir(root: &Path, dir: &str) -> Result<PathBuf, String> {
    if !storage::is_safe_segment(dir) {
        return Err(format!("invalid-source: 非法的技能目录名: {}", dir));
    }
    Ok(source_dir(root).join(dir))
}

/// 各引擎扫描技能的目录（design §2.3）。顺序固定，便于结果稳定。
pub(crate) fn engine_targets() -> Result<Vec<(AgentType, PathBuf)>, String> {
    let home = engine::home_dir()?;
    let goose = lightr_agent::goose_root_dir()?;
    Ok(vec![
        (
            AgentType::LightrAgent,
            goose.join("config").join("skills"),
        ),
        (AgentType::ClaudeCode, home.join(".claude").join("skills")),
        (
            AgentType::OpenCode,
            home.join(".config").join("opencode").join("skills"),
        ),
        (AgentType::Codex, home.join(".codex").join("skills")),
    ])
}

fn is_skill_present(root: &Path, dir: &str) -> bool {
    if !storage::is_safe_segment(dir) {
        return false;
    }
    let path = source_dir(root).join(dir);
    path.is_dir() && path.join(SKILL_FILE).is_file()
}

// ---------- SKILL.md frontmatter ----------

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct SkillMeta {
    pub name: Option<String>,
    pub description: Option<String>,
}

/// 行级 YAML frontmatter 解析（不引入 YAML crate）：
/// - 首个非空行必须是 `---`，否则整篇按正文处理；
/// - 只读取顶格的 `key: value` 简单标量，忽略缩进续行；
/// - description 缺省时取正文首段（跳过标题行）；
/// - 兼容 CRLF（`str::lines` 会去掉行尾 `\r`）。
pub(crate) fn parse_skill_md(text: &str) -> SkillMeta {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);

    let mut lines = text.lines();
    let first = loop {
        match lines.next() {
            Some(line) if line.trim().is_empty() => continue,
            Some(line) => break line,
            None => return SkillMeta::default(),
        }
    };
    if first.trim() != "---" {
        return SkillMeta {
            name: None,
            description: first_paragraph(text),
        };
    }

    let mut name = None;
    let mut description = None;
    let mut body: Vec<&str> = Vec::new();
    let mut closed = false;
    for line in lines {
        let trimmed = line.trim();
        if !closed {
            if trimmed == "---" || trimmed == "..." {
                closed = true;
                continue;
            }
            if let Some((key, value)) = split_frontmatter_line(line) {
                match key.as_str() {
                    "name" => name = Some(value),
                    "description" => description = Some(value),
                    _ => {}
                }
            }
        } else {
            body.push(line);
        }
    }

    // 未闭合 → 视为无 frontmatter（宽容处理，不报错）
    if !closed {
        return SkillMeta {
            name: None,
            description: first_paragraph(text),
        };
    }

    if description
        .as_deref()
        .map(|d| d.trim().is_empty())
        .unwrap_or(true)
    {
        description = first_paragraph(&body.join("\n")).or(description);
    }

    SkillMeta { name, description }
}

fn split_frontmatter_line(line: &str) -> Option<(String, String)> {
    // 缩进行是上一字段的续行，简单解析器直接忽略
    if line.starts_with(' ') || line.starts_with('\t') {
        return None;
    }
    let (key, value) = line.split_once(':')?;
    let key = key.trim().to_ascii_lowercase();
    if key.is_empty() {
        return None;
    }
    Some((key, unquote(value.trim())))
}

fn unquote(value: &str) -> String {
    let bytes = value.as_bytes();
    if bytes.len() >= 2 {
        let first = bytes[0];
        let last = bytes[bytes.len() - 1];
        if first == b'"' && last == b'"' {
            return value[1..value.len() - 1]
                .replace("\\\"", "\"")
                .replace("\\\\", "\\");
        }
        if first == b'\'' && last == b'\'' {
            return value[1..value.len() - 1].replace("''", "'");
        }
    }
    value.to_string()
}

fn first_paragraph(text: &str) -> Option<String> {
    let mut collected: Vec<&str> = Vec::new();
    let mut started = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if started {
                break;
            }
            continue;
        }
        if !started && trimmed.starts_with('#') {
            continue; // 跳过标题，取正文首段
        }
        started = true;
        collected.push(trimmed);
    }
    if collected.is_empty() {
        return None;
    }
    let joined = collected.join(" ");
    let trimmed = joined.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

// ---------- 注册表 IO ----------

/// 读取注册表；缺失/损坏不阻断启动。
/// 损坏时把原文备份到 `.bak`，按空表继续（用户手工编辑出错也不会让设置页崩掉）。
pub(crate) fn load_registry(root: &Path) -> SkillsRegistry {
    let path = registry_path(root);
    match storage::read_json::<SkillsRegistry>(&path) {
        Ok(Some(registry)) => registry,
        Ok(None) => SkillsRegistry::default(),
        Err(err) => {
            eprintln!("[skills] {}", err);
            if let Err(backup_err) = storage::backup_file(&path) {
                eprintln!("[skills] 备份损坏的 skills.json 失败: {}", backup_err);
            }
            SkillsRegistry::default()
        }
    }
}

pub(crate) fn save_registry(root: &Path, registry: &SkillsRegistry) -> Result<(), String> {
    storage::write_json(&registry_path(root), registry)
}

// ---------- 扫描 / 列表 ----------

struct ScannedSkill {
    dir: String,
    name: Option<String>,
    description: Option<String>,
}

/// 扫描源目录：自动识别含 SKILL.md 的目录，跳过隐藏目录与 `.system`。
fn scan_source(root: &Path) -> Vec<ScannedSkill> {
    scan_directory(&source_dir(root))
}

fn scan_directory(directory: &Path) -> Vec<ScannedSkill> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.file_name().to_string_lossy().into_owned();
        // 隐藏目录与 Codex 的 .system 均为内置/系统内容，不当作技能
        if dir.starts_with('.') {
            continue;
        }
        // metadata 跟随链接：用户手工放入的 junction 技能也应可见
        if !entry.path().is_dir() {
            continue;
        }
        let skill_md = entry.path().join(SKILL_FILE);
        if !skill_md.is_file() {
            continue;
        }
        let text = fs::read_to_string(&skill_md).unwrap_or_default();
        let meta = parse_skill_md(&text);
        out.push(ScannedSkill {
            dir,
            name: meta.name,
            description: meta.description,
        });
    }
    out.sort_by(|a, b| a.dir.to_lowercase().cmp(&b.dir.to_lowercase()));
    out
}

/// 读取注册表 + 扫描源目录：自动登记未记录的技能，返回带 missing 标记的视图。
/// 源目录是文件真相，注册表是分配真相（design §2.1）。
pub(crate) fn list_skills(root: &Path) -> Result<Vec<SkillSnapshot>, String> {
    let mut registry = load_registry(root);
    let scanned = scan_source(root);
    let mut changed = false;

    for item in &scanned {
        if registry.skills.iter().any(|entry| entry.dir == item.dir) {
            continue;
        }
        let now = storage::now_ms();
        registry.skills.push(SkillEntry {
            id: storage::new_id("skill"),
            dir: item.dir.clone(),
            name: item
                .name
                .clone()
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| item.dir.clone()),
            description: item.description.clone().unwrap_or_default(),
            agents: Vec::new(),
            enabled: true,
            created_at: now,
            updated_at: now,
        });
        changed = true;
    }

    if changed {
        save_registry(root, &registry)?;
    }

    Ok(registry
        .skills
        .iter()
        .map(|entry| snapshot(root, entry))
        .collect())
}

fn snapshot(root: &Path, entry: &SkillEntry) -> SkillSnapshot {
    SkillSnapshot {
        id: entry.id.clone(),
        dir: entry.dir.clone(),
        name: entry.name.clone(),
        description: entry.description.clone(),
        agents: entry.agents.clone(),
        enabled: entry.enabled,
        created_at: entry.created_at,
        updated_at: entry.updated_at,
        missing: !is_skill_present(root, &entry.dir),
    }
}

// ---------- 变更 ----------

/// 新建技能：生成 `skills/<dir>/SKILL.md`，frontmatter 的 name 等于目录名
/// （OpenCode 约束），description 必填（缺省时补一句占位描述）。
/// `content` 为用户输入的 Markdown 正文；为空时回退到「标题 + 描述」模板。
pub(crate) fn create_skill(
    root: &Path,
    name: &str,
    description: Option<&str>,
    content: Option<&str>,
) -> Result<SkillEntry, String> {
    let display = name.trim();
    if display.is_empty() {
        return Err("技能名称不能为空".into());
    }
    let dir = slugify(display)?;
    let source = source_dir(root);
    fs::create_dir_all(&source).map_err(|e| format!("创建技能源目录失败: {}", e))?;

    let target = source.join(&dir);
    if target.exists() {
        return Err(format!("已存在同名技能目录: {}", dir));
    }

    let description = description
        .map(sanitize_inline)
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| format!("{} 技能", display));

    // 正文优先用用户输入的 Markdown；空输入回退到最小模板，保证技能可被发现。
    let body = content
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("# {}\n\n{}", display, description));
    let content = format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n",
        dir,
        yaml_quote(&description),
        body
    );

    fs::create_dir_all(&target).map_err(|e| format!("创建技能目录失败: {}", e))?;
    if let Err(err) = fs::write(target.join(SKILL_FILE), content) {
        let _ = fs::remove_dir_all(&target);
        return Err(format!("写入 SKILL.md 失败: {}", err));
    }

    let now = storage::now_ms();
    let entry = SkillEntry {
        id: storage::new_id("skill"),
        dir,
        name: display.to_string(),
        description,
        agents: Vec::new(),
        enabled: true,
        created_at: now,
        updated_at: now,
    };

    let mut registry = load_registry(root);
    registry.skills.push(entry.clone());
    if let Err(err) = save_registry(root, &registry) {
        let _ = fs::remove_dir_all(&target);
        return Err(err);
    }
    Ok(entry)
}

/// 从本地目录导入技能：递归复制到源目录，保留目录名。
/// 只接受绝对路径的真实目录，且必须含 SKILL.md；禁止导入源目录自身或其子目录。
pub(crate) fn import_skill(root: &Path, source: &Path) -> Result<SkillEntry, String> {
    if !source.is_absolute() {
        return Err("invalid-source: 请提供绝对路径的技能目录".into());
    }
    let source_norm = storage::normalize(source);
    let dir_name = source_norm
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string)
        .ok_or_else(|| "invalid-source: 无法从所选路径解析技能目录名".to_string())?;
    if !storage::is_safe_segment(&dir_name) {
        return Err(format!("invalid-source: 技能目录名不合法: {}", dir_name));
    }

    let meta = fs::metadata(&source_norm)
        .map_err(|_| "invalid-source: 所选目录不存在或无法访问".to_string())?;
    if !meta.is_dir() {
        return Err("invalid-source: 所选路径不是目录".into());
    }

    let source_root = source_dir(root);
    fs::create_dir_all(&source_root).map_err(|e| format!("创建技能源目录失败: {}", e))?;

    // 禁止把源目录自身/内部目录导入到自身，避免自复制与递归
    if let (Ok(canon_src), Ok(canon_root)) = (
        fs::canonicalize(&source_norm),
        fs::canonicalize(&source_root),
    ) {
        if canon_src.starts_with(&canon_root) {
            return Err("invalid-source: 不能导入技能源目录内部的目录".into());
        }
    }

    if !source_norm.join(SKILL_FILE).is_file() {
        return Err("invalid-source: 所选目录缺少 SKILL.md，不是有效技能".into());
    }

    let target = source_root.join(&dir_name);
    if target.exists() {
        return Err(format!("已存在同名技能目录: {}", dir_name));
    }

    // 跟随所选目录本身的符号链接，但复制过程不跟随内部链接（避免环/越界）
    let source_real = fs::canonicalize(&source_norm)
        .map_err(|e| format!("invalid-source: 无法解析所选目录: {}", e))?;
    copy_dir_recursive(&source_real, &target).map_err(|err| {
        let _ = fs::remove_dir_all(&target);
        err
    })?;

    let text = fs::read_to_string(target.join(SKILL_FILE)).unwrap_or_default();
    let parsed = parse_skill_md(&text);
    let now = storage::now_ms();
    let name = parsed
        .name
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| dir_name.clone());
    let description = parsed.description.unwrap_or_default();

    let mut registry = load_registry(root);
    // 目录缺失但仍有注册表记录的技能：导入即“复活”，保留原 id 与创建时间
    if let Some(existing) = registry.skills.iter_mut().find(|entry| entry.dir == dir_name) {
        existing.name = name;
        existing.description = description;
        existing.updated_at = now;
        let updated = existing.clone();
        if let Err(err) = save_registry(root, &registry) {
            let _ = fs::remove_dir_all(&target);
            return Err(err);
        }
        return Ok(updated);
    }

    let entry = SkillEntry {
        id: storage::new_id("skill"),
        dir: dir_name,
        name,
        description,
        agents: Vec::new(),
        enabled: true,
        created_at: now,
        updated_at: now,
    };
    registry.skills.push(entry.clone());
    if let Err(err) = save_registry(root, &registry) {
        let _ = fs::remove_dir_all(&target);
        return Err(err);
    }
    Ok(entry)
}

/// 更新显示名 / 描述 / 启用状态（目录名与分配不在此处改）。
pub(crate) fn update_skill(
    root: &Path,
    id: &str,
    name: Option<&str>,
    description: Option<&str>,
    enabled: Option<bool>,
) -> Result<SkillEntry, String> {
    let mut registry = load_registry(root);
    let entry = registry
        .skills
        .iter_mut()
        .find(|entry| entry.id == id)
        .ok_or_else(|| "not-found: 技能不存在".to_string())?;

    if let Some(name) = name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("技能名称不能为空".into());
        }
        entry.name = trimmed.to_string();
    }
    if let Some(description) = description {
        entry.description = sanitize_inline(description);
    }
    if let Some(enabled) = enabled {
        entry.enabled = enabled;
    }
    entry.updated_at = storage::now_ms();

    let updated = entry.clone();
    save_registry(root, &registry)?;
    Ok(updated)
}

/// 设置技能分配的引擎集合（wire 名去重、顺序稳定）。
pub(crate) fn assign_skill(
    root: &Path,
    id: &str,
    agents: &[AgentType],
) -> Result<SkillEntry, String> {
    let mut registry = load_registry(root);
    let entry = registry
        .skills
        .iter_mut()
        .find(|entry| entry.id == id)
        .ok_or_else(|| "not-found: 技能不存在".to_string())?;

    let mut wires: Vec<String> = Vec::new();
    for agent in agents {
        let wire = agent.as_wire().to_string();
        if !wires.contains(&wire) {
            wires.push(wire);
        }
    }
    entry.agents = wires;
    entry.updated_at = storage::now_ms();

    let updated = entry.clone();
    save_registry(root, &registry)?;
    Ok(updated)
}

/// 删除技能：先清理所有引擎上的链接，再删除源目录，最后移除注册表记录。
pub(crate) fn delete_skill(root: &Path, id: &str) -> Result<(), String> {
    let targets = engine_targets()?;
    delete_skill_at(root, &targets, id)
}

/// 可注入目标表的删除实现（单测使用）。
pub(crate) fn delete_skill_at(
    root: &Path,
    targets: &[(AgentType, PathBuf)],
    id: &str,
) -> Result<(), String> {
    let mut registry = load_registry(root);
    let index = registry
        .skills
        .iter()
        .position(|entry| entry.id == id)
        .ok_or_else(|| "not-found: 技能不存在".to_string())?;
    let entry = registry.skills[index].clone();
    let src = skill_dir(root, &entry.dir)?;

    // 1) 先清理链接：即使当前未分配，也可能有历史链接
    for (engine, base) in targets {
        let target = base.join(&entry.dir);
        match links::remove_dir_link(&target, &src) {
            Ok(_) => {}
            Err(err) => eprintln!(
                "[skills] 清理 {} 的技能链接失败: {}",
                engine.as_wire(),
                err
            ),
        }
    }

    // 2) 再删除源目录：只允许源目录根下的单层真实目录
    match fs::symlink_metadata(&src) {
        Ok(_) => {
            let checked = storage::ensure_inside(&src, &source_dir(root))
                .map_err(|_| "invalid-source: 技能目录不在应用命名空间内".to_string())?;
            if checked.file_name().and_then(|name| name.to_str()) != Some(entry.dir.as_str()) {
                return Err("invalid-source: 技能目录校验失败".into());
            }
            if links::is_directory_link(&checked) {
                return Err(
                    "invalid-source: 技能源目录是链接，已取消删除以避免误删外部内容".into(),
                );
            }
            fs::remove_dir_all(&checked).map_err(|e| format!("删除技能目录失败: {}", e))?;
        }
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => return Err(format!("读取技能目录失败: {}", err)),
    }

    // 3) 移除注册表记录
    registry.skills.remove(index);
    save_registry(root, &registry)
}

// ---------- 链接同步 ----------

/// 生产 reconcile 入口（应用启动 / Lightr Agent spawn 前 / 命令层调用）。
/// `engine_filter` 可只处理单个引擎。
pub(crate) fn reconcile_at(
    engine_filter: Option<AgentType>,
) -> Result<Vec<SkillLinkState>, String> {
    let root = app_root()?;
    let targets = engine_targets()?;
    reconcile_targets(&root, &targets, engine_filter, None)
}

/// 可注入根目录与目标表的 reconcile（单测使用）。
///
/// 期望状态：`enabled && agents 包含该引擎` → 建链接；否则仅删除指向源目录的链接。
/// `skill_filter` 可只处理单个技能 id。逐项收集结果，单项失败不中断其他技能/引擎。
pub(crate) fn reconcile_targets(
    root: &Path,
    targets: &[(AgentType, PathBuf)],
    engine_filter: Option<AgentType>,
    skill_filter: Option<&str>,
) -> Result<Vec<SkillLinkState>, String> {
    let registry = load_registry(root);
    let mut results = Vec::new();

    for entry in &registry.skills {
        if skill_filter.map(|id| id != entry.id).unwrap_or(false) {
            continue;
        }
        let src = match skill_dir(root, &entry.dir) {
            Ok(path) => path,
            Err(err) => {
                results.push(SkillLinkState {
                    skill_id: entry.id.clone(),
                    skill_dir: entry.dir.clone(),
                    engine: String::new(),
                    path: String::new(),
                    state: LinkOutcome::Conflict,
                    message: Some(err),
                });
                continue;
            }
        };
        let present = is_skill_present(root, &entry.dir);

        for (engine, base) in targets {
            if engine_filter.map(|filter| filter != *engine).unwrap_or(false) {
                continue;
            }
            let assigned =
                entry.enabled && entry.agents.iter().any(|wire| wire == engine.as_wire());
            let target = base.join(&entry.dir);

            let (state, message) = if assigned {
                if !present {
                    (
                        LinkOutcome::Missing,
                        Some("技能源目录缺失".to_string()),
                    )
                } else {
                    match links::ensure_dir_link(&src, &target) {
                        Ok(LinkState::Linked) => (LinkOutcome::Linked, None),
                        Ok(LinkState::Created) => (LinkOutcome::Created, None),
                        Ok(LinkState::Conflict) => (
                            LinkOutcome::Conflict,
                            Some("目标位置已存在同名目录，未覆盖".to_string()),
                        ),
                        Ok(LinkState::Missing) => (LinkOutcome::Missing, None),
                        Err(err) => (LinkOutcome::Error, Some(err)),
                    }
                }
            } else {
                match links::remove_dir_link(&target, &src) {
                    Ok(true) => (LinkOutcome::Removed, None),
                    Ok(false) => (LinkOutcome::Unassigned, None),
                    Err(err) => (LinkOutcome::Error, Some(err)),
                }
            };

            results.push(SkillLinkState {
                skill_id: entry.id.clone(),
                skill_dir: entry.dir.clone(),
                engine: engine.as_wire().to_string(),
                path: target.to_string_lossy().into_owned(),
                state,
                message,
            });
        }
    }

    Ok(results)
}

/// 只读链接状态（`skills_link_status`）：不创建、不删除任何链接。
pub(crate) fn link_status_at(
    root: &Path,
    targets: &[(AgentType, PathBuf)],
) -> Result<Vec<SkillLinkState>, String> {
    let registry = load_registry(root);
    let mut results = Vec::new();

    for entry in &registry.skills {
        let src = match skill_dir(root, &entry.dir) {
            Ok(path) => path,
            Err(err) => {
                results.push(SkillLinkState {
                    skill_id: entry.id.clone(),
                    skill_dir: entry.dir.clone(),
                    engine: String::new(),
                    path: String::new(),
                    state: LinkOutcome::Conflict,
                    message: Some(err),
                });
                continue;
            }
        };
        let present = is_skill_present(root, &entry.dir);

        for (engine, base) in targets {
            let assigned =
                entry.enabled && entry.agents.iter().any(|wire| wire == engine.as_wire());
            let target = base.join(&entry.dir);

            let (state, message) = if assigned {
                if !present {
                    (
                        LinkOutcome::Missing,
                        Some("技能源目录缺失".to_string()),
                    )
                } else {
                    match links::link_state(&target, &src) {
                        LinkState::Linked => (LinkOutcome::Linked, None),
                        LinkState::Missing => (
                            LinkOutcome::Missing,
                            Some("目标链接缺失，等待同步".to_string()),
                        ),
                        LinkState::Conflict => (
                            LinkOutcome::Conflict,
                            Some("目标位置已存在同名目录或指向其他位置".to_string()),
                        ),
                        LinkState::Created => (LinkOutcome::Linked, None),
                    }
                }
            } else {
                match links::link_state(&target, &src) {
                    LinkState::Linked => (
                        LinkOutcome::Removed,
                        Some("存在未分配的旧链接，等待同步清理".to_string()),
                    ),
                    _ => (LinkOutcome::Unassigned, None),
                }
            };

            results.push(SkillLinkState {
                skill_id: entry.id.clone(),
                skill_dir: entry.dir.clone(),
                engine: engine.as_wire().to_string(),
                path: target.to_string_lossy().into_owned(),
                state,
                message,
            });
        }
    }

    Ok(results)
}

// ---------- 视图与命令层 ----------

fn engine_label(engine: AgentType) -> String {
    engine::get_agent_meta(engine).name.to_string()
}

/// 单技能的链接现状（只读）：未分配 → unassigned；源缺失 → missing；
/// 已分配且链接正确 → linked；其余 → conflict。
fn link_refs(
    root: &Path,
    entry: &SkillSnapshot,
    targets: &[(AgentType, PathBuf)],
) -> Vec<SkillLinkRef> {
    let src = skill_dir(root, &entry.dir).ok();
    let present = !entry.missing;

    targets
        .iter()
        .map(|(engine, base)| {
            let assigned = entry.enabled && entry.agents.iter().any(|wire| wire == engine.as_wire());
            let target = base.join(&entry.dir);
            let state = if !assigned {
                "unassigned"
            } else if !present {
                "missing"
            } else {
                let src = match &src {
                    Some(path) => path,
                    None => return SkillLinkRef {
                        engine: engine.as_wire().to_string(),
                        path: target.to_string_lossy().into_owned(),
                        state: "conflict".to_string(),
                    },
                };
                match links::link_state(&target, src) {
                    LinkState::Linked => "linked",
                    LinkState::Missing => "missing",
                    LinkState::Conflict | LinkState::Created => "conflict",
                }
            };
            SkillLinkRef {
                engine: engine.as_wire().to_string(),
                path: target.to_string_lossy().into_owned(),
                state: state.to_string(),
            }
        })
        .collect()
}

fn skill_mtime_ms(root: &Path, entry: &SkillSnapshot) -> u64 {
    let skill_md = source_dir(root).join(&entry.dir).join(SKILL_FILE);
    fs::metadata(&skill_md)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(entry.updated_at)
}

/// 卡片状态：源缺失优先，其次任一已分配链接冲突。
fn skill_state(entry: &SkillSnapshot, links: &[SkillLinkRef]) -> String {
    if entry.missing {
        return "missing".to_string();
    }
    if links.iter().any(|link| {
        link.state == "conflict" && entry.agents.iter().any(|wire| wire == &link.engine)
    }) {
        return "conflict".to_string();
    }
    "ok".to_string()
}

fn view_for(
    root: &Path,
    entry: &SkillSnapshot,
    targets: &[(AgentType, PathBuf)],
) -> SkillView {
    let links = link_refs(root, entry, targets);
    let state = skill_state(entry, &links);
    SkillView {
        id: entry.id.clone(),
        dir: entry.dir.clone(),
        name: entry.name.clone(),
        description: entry.description.clone(),
        enabled: entry.enabled,
        agents: entry.agents.clone(),
        mtime_ms: skill_mtime_ms(root, entry),
        state,
        links,
    }
}

fn engine_view(
    root: &Path,
    engine: AgentType,
    base: &Path,
    entries: &[SkillSnapshot],
) -> SkillEngineView {
    let wire = engine.as_wire();
    let mut link_count = 0usize;
    let mut conflict_count = 0usize;
    for entry in entries {
        let assigned = entry.enabled && entry.agents.iter().any(|value| value == wire);
        if !assigned || entry.missing {
            continue;
        }
        let Ok(src) = skill_dir(root, &entry.dir) else {
            continue;
        };
        match links::link_state(&base.join(&entry.dir), &src) {
            LinkState::Linked => link_count += 1,
            LinkState::Conflict => conflict_count += 1,
            LinkState::Missing | LinkState::Created => {}
        }
    }
    SkillEngineView {
        engine: wire.to_string(),
        label: engine_label(engine),
        path: base.to_string_lossy().into_owned(),
        // 四个内置引擎均扫描约定的技能目录（research 已确认）。
        supported: true,
        link_count,
        conflict_count,
    }
}

pub(crate) fn list_view_at(
    root: &Path,
    targets: &[(AgentType, PathBuf)],
) -> Result<SkillsSnapshot, String> {
    let entries = list_skills(root)?;
    let skills = entries
        .iter()
        .map(|entry| view_for(root, entry, targets))
        .collect();
    let engines = targets
        .iter()
        .map(|(engine, base)| engine_view(root, *engine, base, &entries))
        .collect();
    Ok(SkillsSnapshot { skills, engines })
}

/// 解析前端传来的引擎 wire 列表：只接受四个内置引擎，未知值给中文错误。
pub(crate) fn parse_agents(agents: &[String]) -> Result<Vec<AgentType>, String> {
    let mut out: Vec<AgentType> = Vec::new();
    for raw in agents {
        let wire = raw.trim();
        let agent = AgentType::from_wire(wire)
            .ok_or_else(|| format!("unsupported-engine: 不支持的引擎: {}", wire))?;
        if !out.contains(&agent) {
            out.push(agent);
        }
    }
    Ok(out)
}

fn ensure_skill_exists(root: &Path, id: &str) -> Result<(), String> {
    let registry = load_registry(root);
    if registry.skills.iter().any(|entry| entry.id == id) {
        Ok(())
    } else {
        Err("not-found: 技能不存在".to_string())
    }
}

pub(crate) fn assign_with_links_at(
    root: &Path,
    targets: &[(AgentType, PathBuf)],
    id: &str,
    agents: &[AgentType],
) -> Result<AssignResult, String> {
    let entry = assign_skill(root, id, agents)?;
    let links = reconcile_targets(root, targets, None, Some(id))?;
    let snapshot = snapshot(root, &entry);
    Ok(AssignResult {
        skill: view_for(root, &snapshot, targets),
        links,
    })
}

pub(crate) fn sync_at(
    root: &Path,
    targets: &[(AgentType, PathBuf)],
    id: Option<&str>,
) -> Result<SyncResult, String> {
    if let Some(id) = id {
        ensure_skill_exists(root, id)?;
    }
    let results = reconcile_targets(root, targets, None, id)?;
    Ok(SyncResult { results })
}

// ---------- Tauri commands ----------

#[derive(Serialize)]
pub struct AvailableSkill {
    name: String,
    description: String,
    path: String,
    source: String,
    project: bool,
}

// 只读取当前引擎可发现的目录，不触发技能管理页的登记和链接同步。
fn available_at(
    engine: AgentType,
    cwd: Option<&Path>,
    home: &Path,
    target: &Path,
) -> Vec<AvailableSkill> {
    let sources: &[(&str, &str)] = match engine {
        AgentType::OpenCode => &[
            (".opencode", "OpenCode"),
            (".agents", "Agents"),
            (".claude", "Claude Code"),
        ],
        AgentType::ClaudeCode => &[(".claude", "Claude Code")],
        AgentType::Codex => &[(".agents", "Agents")],
        AgentType::LightrAgent => &[],
        // 新接入的引擎（Gemini/Cline/Cursor/Hermes/CodeBuddy/Kimi/Pi/Grok）技能目录
        // 尚未逐个确认，暂不参与扫描；技能链接仍只提供给上表四个引擎。
        _ => &[],
    };
    let mut result = Vec::new();
    let mut add = |dir: &Path, source: &str, project: bool| {
        for skill in scan_directory(dir) {
            let path = dir.join(&skill.dir).join(SKILL_FILE);
            result.push(AvailableSkill {
                name: skill.name.unwrap_or(skill.dir),
                description: skill.description.unwrap_or_default(),
                path: path.to_string_lossy().into_owned(),
                source: source.to_owned(),
                project,
            });
        }
    };
    if let Some(root) = cwd.filter(|p| p.is_absolute() && *p != home) {
        for (folder, label) in sources {
            add(&root.join(folder).join("skills"), label, true);
        }
    }
    add(target, &engine_label(engine), false);
    if matches!(engine, AgentType::Codex | AgentType::OpenCode) {
        add(&home.join(".agents/skills"), "Agents", false);
    }
    if engine == AgentType::OpenCode {
        add(&home.join(".claude/skills"), "Claude Code", false);
    }
    result
}

#[tauri::command]
pub async fn skills_available(
    engine: AgentType,
    cwd: Option<PathBuf>,
) -> Result<Vec<AvailableSkill>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = engine::home_dir()?;
        let config = match engine {
            AgentType::OpenCode => crate::acp::opencode_config_dir(),
            AgentType::ClaudeCode => std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from),
            AgentType::Codex => std::env::var_os("CODEX_HOME").map(PathBuf::from),
            AgentType::LightrAgent => None,
            // 新引擎暂无已知的独立技能配置目录（与 engine_targets 一致）。
            _ => None,
        };
        let target = match config.filter(|dir| dir.is_absolute()) {
            Some(dir) => dir.join("skills"),
            None => engine_targets()?
                .into_iter()
                .find(|(id, _)| *id == engine)
                .ok_or("未找到引擎技能目录")?
                .1,
        };
        Ok(available_at(engine, cwd.as_deref(), &home, &target))
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn skills_list() -> Result<SkillsSnapshot, String> {
    let root = app_root()?;
    let targets = engine_targets()?;
    list_view_at(&root, &targets)
}

#[tauri::command]
pub fn skills_create(
    name: String,
    description: Option<String>,
    content: Option<String>,
) -> Result<SkillView, String> {
    let root = app_root()?;
    let targets = engine_targets()?;
    let entry = create_skill(&root, &name, description.as_deref(), content.as_deref())?;
    Ok(view_for(&root, &snapshot(&root, &entry), &targets))
}

#[tauri::command]
pub fn skills_import(source_dir: String) -> Result<SkillView, String> {
    let root = app_root()?;
    let targets = engine_targets()?;
    let entry = import_skill(&root, Path::new(&source_dir))?;
    Ok(view_for(&root, &snapshot(&root, &entry), &targets))
}

#[tauri::command]
pub fn skills_update(
    id: String,
    name: Option<String>,
    description: Option<String>,
    enabled: Option<bool>,
) -> Result<SkillView, String> {
    let root = app_root()?;
    let targets = engine_targets()?;
    let entry = update_skill(
        &root,
        &id,
        name.as_deref(),
        description.as_deref(),
        enabled,
    )?;
    Ok(view_for(&root, &snapshot(&root, &entry), &targets))
}

#[tauri::command]
pub fn skills_delete(id: String) -> Result<(), String> {
    let root = app_root()?;
    delete_skill(&root, &id)
}

#[tauri::command]
pub fn skills_assign(id: String, agents: Vec<String>) -> Result<AssignResult, String> {
    let agents = parse_agents(&agents)?;
    let root = app_root()?;
    let targets = engine_targets()?;
    assign_with_links_at(&root, &targets, &id, &agents)
}

#[tauri::command]
pub fn skills_sync(id: Option<String>) -> Result<SyncResult, String> {
    let root = app_root()?;
    let targets = engine_targets()?;
    sync_at(&root, &targets, id.as_deref())
}

#[tauri::command]
pub fn skills_link_status() -> Result<Vec<SkillLinkState>, String> {
    let root = app_root()?;
    let targets = engine_targets()?;
    link_status_at(&root, &targets)
}

/// 打开技能源目录；`id` 有值时打开该技能的源目录，否则打开技能根目录。
#[tauri::command]
pub fn skills_open_dir(id: Option<String>) -> Result<(), String> {
    let root = app_root()?;
    let path = match id {
        Some(id) => {
            let registry = load_registry(&root);
            let entry = registry
                .skills
                .iter()
                .find(|entry| entry.id == id)
                .ok_or_else(|| "not-found: 技能不存在".to_string())?;
            let dir = skill_dir(&root, &entry.dir)?;
            if !dir.is_dir() {
                return Err("技能源目录不存在".to_string());
            }
            dir
        }
        None => {
            let dir = source_dir(&root);
            fs::create_dir_all(&dir).map_err(|e| format!("创建技能源目录失败: {}", e))?;
            dir
        }
    };
    let target = path.to_string_lossy().into_owned();
    tauri_plugin_opener::open_path(target, None::<&str>)
        .map_err(|err| format!("打开技能目录失败: {}", err))
}

// ---------- 文本工具 ----------

/// 显示名 → 安全目录名：替换路径/空白字符，折叠连续 `-`，限制长度。
fn slugify(name: &str) -> Result<String, String> {
    let mut out = String::new();
    for ch in name.trim().chars() {
        let mapped = if ch.is_control() || ch.is_whitespace() || "<>:\"/\\|?*".contains(ch) {
            '-'
        } else {
            ch
        };
        if mapped == '-' && out.ends_with('-') {
            continue;
        }
        out.push(mapped);
    }
    let trimmed = out.trim_matches(|c| c == '-' || c == '.');
    if trimmed.is_empty() {
        return Err("技能名称无法转换为合法目录名".into());
    }
    let limited: String = trimmed.chars().take(64).collect();
    let limited = limited.trim_matches(|c| c == '-' || c == '.');
    if !storage::is_safe_segment(limited) {
        return Err("技能名称无法转换为合法目录名".into());
    }
    Ok(limited.to_string())
}

/// 描述压成单行（frontmatter 简单标量与界面卡片都不希望多行）。
fn sanitize_inline(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// YAML 双引号标量转义（`"` 与 `\`）。
fn yaml_quote(text: &str) -> String {
    format!(
        "\"{}\"",
        text.replace('\\', "\\\\").replace('"', "\\\"")
    )
}

/// 递归复制目录：不跟随内部符号链接（避免复制环与越界读取）。
fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(src)
        .map_err(|e| format!("读取目录失败 {}: {}", src.display(), e))?;
    if meta.file_type().is_symlink() {
        eprintln!("[skills] 跳过符号链接: {}", src.display());
        return Ok(());
    }
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败 {}: {}", dst.display(), e))?;

    let entries =
        fs::read_dir(src).map_err(|e| format!("读取目录失败 {}: {}", src.display(), e))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取目录条目失败: {}", e))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let file_type = entry
            .file_type()
            .map_err(|e| format!("读取条目类型失败: {}", e))?;
        if file_type.is_symlink() {
            eprintln!("[skills] 跳过符号链接: {}", from.display());
            continue;
        }
        if file_type.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if file_type.is_file() {
            fs::copy(&from, &to).map_err(|e| {
                format!(
                    "复制文件失败 {} -> {}: {}",
                    from.display(),
                    to.display(),
                    e
                )
            })?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp_root(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("lightr-skills-test-{}-{}", tag, stamp));
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        dir
    }

    fn write_skill(root: &Path, dir: &str, content: &str) -> PathBuf {
        let path = source_dir(root).join(dir);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join(SKILL_FILE), content).unwrap();
        path
    }

    #[test]
    fn available_skills_respect_engine_and_scope() {
        let root = tmp_root("available");
        let project = root.join("project");
        let home = root.join("home");
        let target = home.join(".config/opencode");
        for source in [".agents", ".opencode", ".claude"] {
            write_skill(&project.join(source), "same", "---\nname: shared\n---\n");
        }
        write_skill(&target, "global", "A global skill");
        let list = available_at(
            AgentType::OpenCode,
            Some(&project),
            &home,
            &source_dir(&target),
        );
        let shared = list.iter().filter(|s| s.project && s.name == "shared");
        assert_eq!(shared.count(), 3);
        assert_eq!(list.last().unwrap().name, "global");
        let claude = home.join(".claude/skills");
        let list = available_at(AgentType::ClaudeCode, Some(&project), &home, &claude);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].source, "Claude Code");
        assert!(available_at(AgentType::ClaudeCode, None, &home, &claude).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    fn find_engine<'a>(
        results: &'a [SkillLinkState],
        engine: AgentType,
    ) -> &'a SkillLinkState {
        results
            .iter()
            .find(|result| result.engine == engine.as_wire())
            .expect("缺少对应引擎的同步结果")
    }

    /// 环境不支持目录链接（无开发者模式 / 沙箱策略）时跳过链接用例，
    /// 复用 links 层的同一探测，避免把环境限制误报为功能失败。
    macro_rules! require_links {
        () => {
            // 与 links 层用例共用一把锁：链接创建/删除在并发下不稳定。
            let _guard = crate::links::tests::link_test_guard();
            if let Some(reason) = crate::links::tests::link_unsupported_reason() {
                eprintln!("skip: {}", reason);
                return;
            }
        };
    }

    #[test]
    fn registry_roundtrip_and_missing_marking() {
        let root = tmp_root("registry");
        let skill = write_skill(
            &root,
            "demo",
            "---\nname: demo\ndescription: 演示技能\n---\n\n正文\n",
        );

        let list = list_skills(&root).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].dir, "demo");
        assert_eq!(list[0].name, "demo");
        assert_eq!(list[0].description, "演示技能");
        assert!(!list[0].missing);
        assert!(list[0].agents.is_empty());

        // 注册表落盘
        let registry_file = registry_path(&root);
        assert!(registry_file.is_file());
        let text = fs::read_to_string(&registry_file).unwrap();
        assert!(text.contains("\"skills\""));
        assert!(text.contains("\"demo\""));

        // 二次读取不重复登记
        let again = list_skills(&root).unwrap();
        assert_eq!(again.len(), 1);
        assert_eq!(again[0].id, list[0].id);

        // 目录被外部删除 → missing 标记，记录保留
        fs::remove_dir_all(&skill).unwrap();
        let missing = list_skills(&root).unwrap();
        assert_eq!(missing.len(), 1);
        assert!(missing[0].missing);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_skips_hidden_system_and_non_skill_dirs() {
        let root = tmp_root("scan");
        write_skill(&root, "real", "---\nname: real\n---\n");
        write_skill(&root, ".system", "---\nname: system\n---\n");
        write_skill(&root, ".hidden", "---\nname: hidden\n---\n");
        // 没有 SKILL.md 的普通目录不登记
        fs::create_dir_all(source_dir(&root).join("no-skill")).unwrap();

        let list = list_skills(&root).unwrap();
        let dirs: Vec<&str> = list.iter().map(|item| item.dir.as_str()).collect();
        assert_eq!(dirs, vec!["real"]);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn frontmatter_parsing_covers_crlf_and_fallbacks() {
        // CRLF + description
        let meta = parse_skill_md("---\r\nname: demo\r\ndescription: 第一行\r\n---\r\n\r\n正文\r\n");
        assert_eq!(meta.name.as_deref(), Some("demo"));
        assert_eq!(meta.description.as_deref(), Some("第一行"));

        // 无 description → 正文首段（跳过标题）
        let meta = parse_skill_md("---\nname: demo\n---\n\n# 标题\n\n这是首段。\n\n第二段\n");
        assert_eq!(meta.name.as_deref(), Some("demo"));
        assert_eq!(meta.description.as_deref(), Some("这是首段。"));

        // 无 frontmatter → 正文首段
        let meta = parse_skill_md("# 标题\n\n第一段内容\n\n第二段");
        assert_eq!(meta.name, None);
        assert_eq!(meta.description.as_deref(), Some("第一段内容"));

        // 引号与转义
        let meta = parse_skill_md("---\nname: demo\ndescription: \"含: 冒号\"\n---\n");
        assert_eq!(meta.description.as_deref(), Some("含: 冒号"));

        // 空文件 / 只有标题
        assert_eq!(parse_skill_md(""), SkillMeta::default());
        assert_eq!(parse_skill_md("# 只有标题"), SkillMeta::default());
    }

    #[test]
    fn create_minimal_skill_has_valid_frontmatter() {
        let root = tmp_root("create");
        let entry = create_skill(&root, "周报 生成", Some("生成高质量周报"), None).unwrap();
        assert_eq!(entry.dir, "周报-生成");
        assert_eq!(entry.name, "周报 生成");
        assert_eq!(entry.description, "生成高质量周报");
        assert!(entry.agents.is_empty());

        let skill_md = source_dir(&root).join(&entry.dir).join(SKILL_FILE);
        let text = fs::read_to_string(&skill_md).unwrap();
        assert!(text.contains("name: 周报-生成"), "frontmatter name 必须等于目录名");
        let meta = parse_skill_md(&text);
        assert_eq!(meta.name.as_deref(), Some("周报-生成"));
        assert_eq!(meta.description.as_deref(), Some("生成高质量周报"));

        // 重名目录拒绝
        assert!(create_skill(&root, "周报 生成", None, None).is_err());
        // 空名称拒绝
        assert!(create_skill(&root, "   ", None, None).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn create_skill_uses_user_markdown_body() {
        let root = tmp_root("create-content");
        let body = "## 用法\n\n1. 收集数据\n2. 输出周报\n\n```bash\npnpm test\n```";
        let entry =
            create_skill(&root, "markdown 周报", Some("按模板生成周报"), Some(body)).unwrap();

        let text =
            fs::read_to_string(source_dir(&root).join(&entry.dir).join(SKILL_FILE)).unwrap();
        // 用户正文原样落入 SKILL.md（保留代码块与列表）
        assert!(text.contains(body), "用户输入的 Markdown 正文必须写入 SKILL.md");
        // frontmatter 仍由名称/描述生成且可解析
        let meta = parse_skill_md(&text);
        assert_eq!(meta.name.as_deref(), Some("markdown-周报"));
        assert_eq!(meta.description.as_deref(), Some("按模板生成周报"));
        // 空正文回退到模板，而不是写出空文件
        let entry = create_skill(&root, "empty", None, Some("   ")).unwrap();
        let fallback =
            fs::read_to_string(source_dir(&root).join(&entry.dir).join(SKILL_FILE)).unwrap();
        assert!(fallback.contains("# empty"), "空正文应回退到标题模板");
        assert!(fallback.contains("empty 技能"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn import_copies_tree_and_rejects_invalid_sources() {
        let base = tmp_root("import");
        let root = base.join("namespace");
        let incoming = base.join("incoming");
        fs::create_dir_all(incoming.join("templates")).unwrap();
        fs::write(
            incoming.join(SKILL_FILE),
            "---\nname: incoming\ndescription: 导入的技能\n---\n\n正文\n",
        )
        .unwrap();
        fs::write(incoming.join("templates").join("a.txt"), "a").unwrap();

        let entry = import_skill(&root, &incoming).unwrap();
        assert_eq!(entry.dir, "incoming");
        assert_eq!(entry.description, "导入的技能");
        let copied = source_dir(&root).join("incoming");
        assert!(copied.join(SKILL_FILE).is_file());
        assert_eq!(
            fs::read_to_string(copied.join("templates").join("a.txt")).unwrap(),
            "a"
        );
        assert_eq!(list_skills(&root).unwrap().len(), 1);

        // 重复导入同一个目录 → 同名拒绝
        assert!(import_skill(&root, &incoming).is_err());

        // 非目录
        let plain = base.join("plain.txt");
        fs::write(&plain, "x").unwrap();
        let err = import_skill(&root, &plain).unwrap_err();
        assert!(err.contains("不是目录"), "错误信息: {}", err);

        // 相对路径
        let err = import_skill(&root, Path::new("relative-skill")).unwrap_err();
        assert!(err.contains("绝对路径"), "错误信息: {}", err);

        // 缺少 SKILL.md
        let no_skill = base.join("no-skill");
        fs::create_dir_all(&no_skill).unwrap();
        let err = import_skill(&root, &no_skill).unwrap_err();
        assert!(err.contains("SKILL.md"), "错误信息: {}", err);

        // 路径穿越：导入技能源目录内部 → 拒绝
        write_skill(&root, "inner", "---\nname: inner\n---\n");
        let inner = source_dir(&root).join("inner");
        let err = import_skill(&root, &inner).unwrap_err();
        assert!(err.contains("技能源目录内部"), "错误信息: {}", err);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn reconcile_creates_and_removes_expected_links() {
        require_links!();
        let base = tmp_root("reconcile");
        let root = base.join("namespace");
        let claude_base = base.join("claude-skills");
        let codex_base = base.join("codex-skills");
        let targets = vec![
            (AgentType::ClaudeCode, claude_base.clone()),
            (AgentType::Codex, codex_base.clone()),
        ];

        let entry = create_skill(&root, "demo", Some("演示"), None).unwrap();
        assign_skill(&root, &entry.id, &[AgentType::ClaudeCode]).unwrap();

        let results = reconcile_targets(&root, &targets, None, None).unwrap();
        assert_eq!(find_engine(&results, AgentType::ClaudeCode).state, LinkOutcome::Created);
        assert_eq!(find_engine(&results, AgentType::Codex).state, LinkOutcome::Unassigned);
        let claude_link = claude_base.join("demo");
        assert!(claude_link.join(SKILL_FILE).is_file(), "Claude 链接未生效");
        assert!(!codex_base.join("demo").exists());

        // 幂等：再次 reconcile → Linked
        let results = reconcile_targets(&root, &targets, None, None).unwrap();
        assert_eq!(find_engine(&results, AgentType::ClaudeCode).state, LinkOutcome::Linked);

        // 按引擎过滤：只处理 Codex
        let filtered =
            reconcile_targets(&root, &targets, Some(AgentType::Codex), None).unwrap();
        assert!(!filtered.is_empty());
        assert!(filtered.iter().all(|result| result.engine == "codex"));

        // 取消分配 → 仅删除 Claude 链接，源目录保留
        assign_skill(&root, &entry.id, &[]).unwrap();
        let results = reconcile_targets(&root, &targets, None, None).unwrap();
        assert_eq!(find_engine(&results, AgentType::ClaudeCode).state, LinkOutcome::Removed);
        assert!(!claude_link.exists());
        assert!(source_dir(&root).join("demo").join(SKILL_FILE).is_file());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn reconcile_reports_conflict_and_missing() {
        let base = tmp_root("reconcile-edge");
        let root = base.join("namespace");
        let claude_base = base.join("claude-skills");
        let targets = vec![(AgentType::ClaudeCode, claude_base.clone())];

        let entry = create_skill(&root, "demo", Some("演示"), None).unwrap();
        assign_skill(&root, &entry.id, &[AgentType::ClaudeCode]).unwrap();

        // 目标位置存在同名真实目录 → Conflict，内容不动
        let occupied = claude_base.join("demo");
        fs::create_dir_all(&occupied).unwrap();
        fs::write(occupied.join("keep.txt"), "keep").unwrap();
        let results = reconcile_targets(&root, &targets, None, None).unwrap();
        assert_eq!(find_engine(&results, AgentType::ClaudeCode).state, LinkOutcome::Conflict);
        assert_eq!(fs::read_to_string(occupied.join("keep.txt")).unwrap(), "keep");

        // 源目录缺失 → Missing，不创建链接
        fs::remove_dir_all(source_dir(&root).join("demo")).unwrap();
        let results = reconcile_targets(&root, &targets, None, None).unwrap();
        assert_eq!(find_engine(&results, AgentType::ClaudeCode).state, LinkOutcome::Missing);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn delete_removes_links_then_source_dir() {
        require_links!();
        let base = tmp_root("delete");
        let root = base.join("namespace");
        let claude_base = base.join("claude-skills");
        let targets = vec![(AgentType::ClaudeCode, claude_base.clone())];

        let entry = create_skill(&root, "demo", None, None).unwrap();
        assign_skill(&root, &entry.id, &[AgentType::ClaudeCode]).unwrap();
        reconcile_targets(&root, &targets, None, None).unwrap();

        let source = source_dir(&root).join("demo");
        let link = claude_base.join("demo");
        assert!(link.join(SKILL_FILE).is_file());

        delete_skill_at(&root, &targets, &entry.id).unwrap();
        assert!(!source.exists(), "源目录未删除");
        assert!(!link.exists(), "目标链接未清理");
        assert!(list_skills(&root).unwrap().is_empty(), "注册表记录未移除");

        // 未知 id
        let err = delete_skill_at(&root, &targets, "skill-missing").unwrap_err();
        assert!(err.starts_with("not-found"), "错误信息: {}", err);

        let _ = fs::remove_dir_all(&base);
    }

    // ---------- Step 2：命令层契约 ----------

    /// Step 2 契约：三类视图结构一律 camelCase，前端 TS 接口逐字段对齐。
    #[test]
    fn command_payload_serde_uses_camel_case_keys() {
        let view = SkillView {
            id: "skill-1".into(),
            dir: "demo".into(),
            name: "Demo".into(),
            description: "演示".into(),
            enabled: true,
            agents: vec!["claude_code".into()],
            mtime_ms: 123,
            state: "ok".into(),
            links: vec![SkillLinkRef {
                engine: "claude_code".into(),
                path: "/tmp/x".into(),
                state: "linked".into(),
            }],
        };
        let value = serde_json::to_value(&view).unwrap();
        let obj = value.as_object().unwrap();
        for key in [
            "id", "dir", "name", "description", "enabled", "agents", "mtimeMs", "state",
            "links",
        ] {
            assert!(obj.contains_key(key), "SkillView 缺少字段: {}", key);
        }
        assert!(!obj.contains_key("mtime_ms"), "不得下发 snake_case 键");
        let link = obj["links"][0].as_object().unwrap();
        for key in ["engine", "path", "state"] {
            assert!(link.contains_key(key), "SkillLinkRef 缺少字段: {}", key);
        }

        let link_state = SkillLinkState {
            skill_id: "skill-1".into(),
            skill_dir: "demo".into(),
            engine: "codex".into(),
            path: "/tmp/y".into(),
            state: LinkOutcome::Created,
            message: None,
        };
        let value = serde_json::to_value(&link_state).unwrap();
        let obj = value.as_object().unwrap();
        assert_eq!(obj["skillId"], "skill-1");
        assert_eq!(obj["skillDir"], "demo");
        assert_eq!(obj["state"], "created");
        // message 始终下发（未填写为 null），前端无需区分字段是否存在
        assert!(obj.contains_key("message"));
        assert!(obj["message"].is_null());

        let engine_view = SkillEngineView {
            engine: "claude_code".into(),
            label: "Claude Code".into(),
            path: "/x".into(),
            supported: true,
            link_count: 2,
            conflict_count: 1,
        };
        let value = serde_json::to_value(&engine_view).unwrap();
        let obj = value.as_object().unwrap();
        assert_eq!(obj["linkCount"], 2);
        assert_eq!(obj["conflictCount"], 1);
        assert_eq!(obj["supported"], true);

        let snapshot = SkillsSnapshot {
            skills: vec![view],
            engines: vec![engine_view],
        };
        let value = serde_json::to_value(&snapshot).unwrap();
        assert!(value.get("skills").is_some());
        assert!(value.get("engines").is_some());
    }

    /// `skills_assign` 只接受四个内置 wire；未知引擎给中文错误、不静默忽略。
    #[test]
    fn assign_rejects_unknown_engine_with_chinese_error() {
        let parsed = parse_agents(&["claude_code".into(), "codex".into()]).unwrap();
        assert_eq!(parsed, vec![AgentType::ClaudeCode, AgentType::Codex]);

        // 去重且保持输入顺序
        let parsed =
            parse_agents(&["codex".into(), "codex".into(), "open_code".into()]).unwrap();
        assert_eq!(parsed, vec![AgentType::Codex, AgentType::OpenCode]);

        for bad in ["bogus", "claude", ""] {
            let err = parse_agents(&[bad.to_string()]).unwrap_err();
            assert!(err.contains("unsupported-engine"), "错误信息: {}", err);
            assert!(err.contains("不支持的引擎"), "错误信息必须中文: {}", err);
        }
    }

    /// 命令层装配后，reconcile 仍按引擎过滤，单技能同步只返回该技能的链接。
    #[test]
    fn command_layer_assign_and_sync_keep_engine_filter() {
        require_links!();
        let base = tmp_root("command-assign");
        let root = base.join("namespace");
        let claude_base = base.join("claude-skills");
        let codex_base = base.join("codex-skills");
        let targets = vec![
            (AgentType::ClaudeCode, claude_base.clone()),
            (AgentType::Codex, codex_base.clone()),
        ];

        let entry = create_skill(&root, "demo", Some("演示"), None).unwrap();
        let result =
            assign_with_links_at(&root, &targets, &entry.id, &[AgentType::ClaudeCode]).unwrap();
        // 分配后只处理本次技能的链接（所有引擎都会回报，未分配者为 unassigned）
        assert!(!result.links.is_empty());
        assert!(result.links.iter().all(|link| link.skill_id == entry.id));
        let claude = result
            .links
            .iter()
            .find(|link| link.engine == AgentType::ClaudeCode.as_wire())
            .expect("分配结果缺少 claude_code");
        assert_eq!(claude.state, LinkOutcome::Created);
        let codex = result
            .links
            .iter()
            .find(|link| link.engine == AgentType::Codex.as_wire())
            .expect("分配结果缺少 codex");
        assert_eq!(codex.state, LinkOutcome::Unassigned);
        assert_eq!(result.skill.state, "ok");
        assert!(claude_base.join("demo").join(SKILL_FILE).is_file());
        assert!(!codex_base.join("demo").exists());

        // 单技能同步：幂等，未分配引擎保持 unassigned
        let synced = sync_at(&root, &targets, Some(&entry.id)).unwrap();
        assert_eq!(synced.results.len(), 2);
        assert!(synced.results.iter().all(|r| r.skill_id == entry.id));
        assert!(synced
            .results
            .iter()
            .any(|r| r.engine == "codex" && r.state == LinkOutcome::Unassigned));

        // 未知 id 明确报 not-found
        let err = sync_at(&root, &targets, Some("skill-nope")).unwrap_err();
        assert!(err.starts_with("not-found"), "错误信息: {}", err);

        let _ = fs::remove_dir_all(&base);
    }

    /// 四个内置引擎的技能目标目录必须是绝对路径（前端直接使用，不做拼接）。
    #[test]
    fn engine_targets_are_absolute_for_all_builtin_engines() {
        let targets = engine_targets().unwrap();
        assert_eq!(targets.len(), 4);
        let wires: Vec<&str> = targets
            .iter()
            .map(|(engine, _)| engine.as_wire())
            .collect();
        assert_eq!(
            wires,
            vec!["lightr_agent", "claude_code", "open_code", "codex"]
        );
        for (engine, path) in &targets {
            assert!(
                path.is_absolute(),
                "{} 的目标目录不是绝对路径: {}",
                engine.as_wire(),
                path.display()
            );
            assert!(!path.as_os_str().is_empty());
        }
    }
}
