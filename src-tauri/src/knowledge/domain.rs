// 知识库领域层：纯逻辑，不触 IO。
//
// 移植自 open-vetta `packages/runtime-knowledge/src/domain/*`：
// - 封闭 frontmatter schema（10 字段）
// - 四态 diff + 孤儿 n+1
// - upsert 决策（id → source_hash+source_path 复合键 → 新建）
// - 派生缓存重建（manifest / tags / INDEX.md）
// - 标签交并补过滤
// - 加工失败计数与隔离

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

use yaml_rust2::{Yaml, YamlEmitter, YamlLoader};

// ---------- 目录约定 ----------

pub(crate) const RAWS_DIR: &str = "raws";
pub(crate) const WIKI_DIR: &str = "wiki";
pub(crate) const INDEXES_DIR: &str = "indexes";
pub(crate) const INDEX_MAP_FILE: &str = "INDEX.md";
pub(crate) const TAGS_FILE: &str = "tags.json";
pub(crate) const MANIFEST_FILE: &str = "manifest.json";
pub(crate) const FAILURES_FILE: &str = "failures.json";
pub(crate) const PROCESSING_RECORDS_DIR: &str = "processing_records";
pub(crate) const SETTINGS_FILE: &str = "settings.json";
pub(crate) const DEFAULT_KB: &str = "default_kb";

/// 加工失败达到该次数即隔离，不再自动重加工。
pub(crate) const MAX_PROCESSING_ATTEMPTS: u32 = 3;

// ---------- frontmatter ----------

/// wiki 页 frontmatter —— 封闭 schema，有且仅有这 10 个字段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct WikiFrontmatter {
    /// 稳定、与路径解耦、不可变。
    pub id: String,
    /// 来源分组名（对应 raws/<source>/）。
    pub source: String,
    /// 原始文件相对 raws/ 的路径。
    pub source_path: String,
    /// 原始文件内容 hash（sha256），原始文件的主身份。
    pub source_hash: String,
    /// 扁平字符串标签。
    pub tags: Vec<String>,
    pub title: String,
    /// 一句话摘要，供 INDEX 导航。
    pub summary: String,
    pub created_at: String,
    pub updated_at: String,
    /// 孤儿标记；正常为 None。
    pub orphaned_at: Option<String>,
}

/// 固定字段顺序：序列化必须稳定，缓存/检索/迁移都依赖固定形状。
pub(crate) const WIKI_FRONTMATTER_FIELDS: [&str; 10] = [
    "id",
    "source",
    "source_path",
    "source_hash",
    "tags",
    "title",
    "summary",
    "created_at",
    "updated_at",
    "orphaned_at",
];

/// 校验并归一化 frontmatter。未知字段、缺失必填、类型不符均报错。
pub(crate) fn validate_frontmatter(input: &Yaml) -> Result<WikiFrontmatter, String> {
    let hash = match input {
        Yaml::Hash(hash) => hash,
        _ => return Err("frontmatter 必须是对象".to_string()),
    };

    let mut unknown = Vec::new();
    for key in hash.keys() {
        let key = key
            .as_str()
            .ok_or_else(|| "frontmatter 字段名必须是字符串".to_string())?;
        if !WIKI_FRONTMATTER_FIELDS.contains(&key) {
            unknown.push(key.to_string());
        }
    }
    if !unknown.is_empty() {
        return Err(format!("封闭 schema 不允许的字段: {}", unknown.join(", ")));
    }

    let require_string = |key: &str| -> Result<String, String> {
        let value = hash
            .get(&Yaml::String(key.to_string()))
            .ok_or_else(|| format!("字段 {key} 缺失"))?;
        match value {
            Yaml::String(s) if !s.is_empty() => Ok(s.clone()),
            _ => Err(format!("字段 {key} 必须是非空字符串")),
        }
    };

    let tags = match hash.get(&Yaml::String("tags".to_string())) {
        Some(Yaml::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    Yaml::String(s) => out.push(s.clone()),
                    _ => return Err("字段 tags 必须是字符串数组".to_string()),
                }
            }
            out
        }
        Some(Yaml::Null) | None => Vec::new(),
        _ => return Err("字段 tags 必须是字符串数组".to_string()),
    };

    let orphaned_at = match hash.get(&Yaml::String("orphaned_at".to_string())) {
        None | Some(Yaml::Null) => None,
        Some(Yaml::String(s)) => Some(s.clone()),
        _ => return Err("字段 orphaned_at 必须是字符串或 null".to_string()),
    };

    Ok(WikiFrontmatter {
        id: require_string("id")?,
        source: require_string("source")?,
        source_path: require_string("source_path")?,
        source_hash: require_string("source_hash")?,
        tags,
        title: require_string("title")?,
        summary: hash
            .get(&Yaml::String("summary".to_string()))
            .and_then(Yaml::as_str)
            .unwrap_or("")
            .to_string(),
        created_at: require_string("created_at")?,
        updated_at: require_string("updated_at")?,
        orphaned_at,
    })
}

/// 序列化为带 frontmatter 的完整 markdown 文档。
pub(crate) fn serialize_page(frontmatter: &WikiFrontmatter, body: &str) -> Result<String, String> {
    let mut hash = yaml_rust2::yaml::Hash::new();
    hash.insert(
        Yaml::String("id".into()),
        Yaml::String(frontmatter.id.clone()),
    );
    hash.insert(
        Yaml::String("source".into()),
        Yaml::String(frontmatter.source.clone()),
    );
    hash.insert(
        Yaml::String("source_path".into()),
        Yaml::String(frontmatter.source_path.clone()),
    );
    hash.insert(
        Yaml::String("source_hash".into()),
        Yaml::String(frontmatter.source_hash.clone()),
    );
    hash.insert(
        Yaml::String("tags".into()),
        Yaml::Array(
            frontmatter
                .tags
                .iter()
                .map(|tag| Yaml::String(tag.clone()))
                .collect(),
        ),
    );
    hash.insert(
        Yaml::String("title".into()),
        Yaml::String(frontmatter.title.clone()),
    );
    hash.insert(
        Yaml::String("summary".into()),
        Yaml::String(frontmatter.summary.clone()),
    );
    hash.insert(
        Yaml::String("created_at".into()),
        Yaml::String(frontmatter.created_at.clone()),
    );
    hash.insert(
        Yaml::String("updated_at".into()),
        Yaml::String(frontmatter.updated_at.clone()),
    );
    hash.insert(
        Yaml::String("orphaned_at".into()),
        match &frontmatter.orphaned_at {
            Some(value) => Yaml::String(value.clone()),
            None => Yaml::Null,
        },
    );

    let mut yaml_text = String::new();
    let mut emitter = YamlEmitter::new(&mut yaml_text);
    emitter
        .dump(&Yaml::Hash(hash))
        .map_err(|e| format!("序列化 frontmatter 失败: {e}"))?;
    // YamlEmitter 默认可能带文档头；统一裁掉，由本函数自己拼 `---`。
    let yaml_text = yaml_text
        .trim_start_matches("---\n")
        .trim_start_matches("---\r\n")
        .trim_end()
        .to_string();

    let body = body.replace("\r\n", "\n").replace('\r', "\n");
    Ok(format!("---\n{yaml_text}\n---\n\n{}\n", body.trim()))
}

/// 解析带 frontmatter 的 markdown。
pub(crate) fn parse_page(content: &str) -> Result<(WikiFrontmatter, String), String> {
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    let rest = normalized
        .strip_prefix("---\n")
        .ok_or_else(|| "wiki 页缺少 frontmatter".to_string())?;
    let end = rest
        .find("\n---")
        .ok_or_else(|| "wiki 页 frontmatter 未闭合".to_string())?;
    let yaml_text = &rest[..end];
    let body = rest[end + 4..].trim().to_string();
    let docs = YamlLoader::load_from_str(yaml_text)
        .map_err(|e| format!("解析 frontmatter YAML 失败: {e}"))?;
    let doc = docs
        .first()
        .ok_or_else(|| "frontmatter 为空".to_string())?;
    Ok((validate_frontmatter(doc)?, body))
}

// ---------- 原始文件与缓存 ----------

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawFile {
    /// 来源分组名（raws 下第一段目录）。
    pub source: String,
    /// 相对 raws/ 的 posix 路径。
    pub source_path: String,
    pub source_hash: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManifestEntry {
    pub id: String,
    /// 相对 wiki/ 的 posix 路径。
    pub path: String,
    pub source_path: String,
    pub source_hash: String,
    pub orphaned_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Manifest {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub pages: Vec<ManifestEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TagsIndex {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub tags: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FailureEntry {
    pub source_hash: String,
    pub source_path: String,
    pub attempts: u32,
    pub first_failed_at: String,
    pub last_failed_at: String,
    pub quarantined: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FailuresRecord {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub entries: BTreeMap<String, FailureEntry>,
}

fn default_version() -> u32 {
    1
}

impl Default for Manifest {
    fn default() -> Self {
        Self {
            version: 1,
            pages: Vec::new(),
        }
    }
}

impl Default for TagsIndex {
    fn default() -> Self {
        Self {
            version: 1,
            tags: BTreeMap::new(),
        }
    }
}

impl Default for FailuresRecord {
    fn default() -> Self {
        Self {
            version: 1,
            entries: BTreeMap::new(),
        }
    }
}

// ---------- 四态 diff ----------

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AddedChange {
    pub raw: RawFile,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MovedChange {
    pub id: String,
    pub from: String,
    pub to: String,
    pub source: String,
    pub source_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ChangedChange {
    pub id: String,
    pub source_path: String,
    pub old_hash: String,
    pub new_hash: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DeletedChange {
    pub id: String,
    pub source_path: String,
    pub source_hash: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct RawsDiff {
    pub added: Vec<AddedChange>,
    pub moved: Vec<MovedChange>,
    pub changed: Vec<ChangedChange>,
    pub deleted: Vec<DeletedChange>,
}

impl RawsDiff {
    pub fn is_empty(&self) -> bool {
        self.added.is_empty()
            && self.moved.is_empty()
            && self.changed.is_empty()
            && self.deleted.is_empty()
    }

    /// 只有 added/changed 需要读原文 → 写 wiki 页（LLM）。
    pub fn needs_processing(&self) -> bool {
        !self.added.is_empty() || !self.changed.is_empty()
    }

    /// 本轮实际尝试加工的文件（added 用 raw hash，changed 用 new hash）。
    pub fn attempted_files(&self) -> Vec<AttemptedFile> {
        let mut out = Vec::new();
        for item in &self.added {
            out.push(AttemptedFile {
                source_hash: item.raw.source_hash.clone(),
                source_path: item.raw.source_path.clone(),
            });
        }
        for item in &self.changed {
            out.push(AttemptedFile {
                source_hash: item.new_hash.clone(),
                source_path: item.source_path.clone(),
            });
        }
        out
    }
}

/// 从剩余未匹配的 prior 页中取出第一个满足条件的条目。
fn take_match<'a>(
    remaining: &mut [Option<&'a ManifestEntry>],
    predicate: impl Fn(&ManifestEntry) -> bool,
) -> Option<&'a ManifestEntry> {
    let index = remaining
        .iter()
        .position(|slot| slot.as_ref().is_some_and(|entry| predicate(entry)))?;
    remaining[index].take()
}

/// 计算 raws 变更 diff。判定顺序：exact → moved → changed → added → deleted。
pub(crate) fn diff_rews(prior: &[ManifestEntry], current: &[RawFile]) -> RawsDiff {
    // 只有非孤儿页代表"当前应存在的原始文件"，参与匹配。
    let mut remaining: Vec<Option<&ManifestEntry>> = prior
        .iter()
        .filter(|entry| entry.orphaned_at.is_none())
        .map(Some)
        .collect();
    let mut matched = vec![false; current.len()];
    let mut diff = RawsDiff::default();

    // Pass 1: exact（同 path 同 hash）
    for (index, raw) in current.iter().enumerate() {
        if take_match(&mut remaining, |entry| {
            entry.source_path == raw.source_path && entry.source_hash == raw.source_hash
        })
        .is_some()
        {
            matched[index] = true;
        }
    }

    // Pass 2: moved（同 hash 换 path）
    for (index, raw) in current.iter().enumerate() {
        if matched[index] {
            continue;
        }
        if let Some(entry) = take_match(&mut remaining, |entry| entry.source_hash == raw.source_hash) {
            matched[index] = true;
            diff.moved.push(MovedChange {
                id: entry.id.clone(),
                from: entry.source_path.clone(),
                to: raw.source_path.clone(),
                source: raw.source.clone(),
                source_hash: raw.source_hash.clone(),
            });
        }
    }

    // Pass 3: changed（同 path 换 hash）
    for (index, raw) in current.iter().enumerate() {
        if matched[index] {
            continue;
        }
        if let Some(entry) = take_match(&mut remaining, |entry| entry.source_path == raw.source_path) {
            matched[index] = true;
            diff.changed.push(ChangedChange {
                id: entry.id.clone(),
                source_path: raw.source_path.clone(),
                old_hash: entry.source_hash.clone(),
                new_hash: raw.source_hash.clone(),
                source: raw.source.clone(),
            });
        }
    }

    // Pass 4: 剩余 current → added
    for (index, raw) in current.iter().enumerate() {
        if !matched[index] {
            diff.added.push(AddedChange { raw: raw.clone() });
        }
    }

    // Pass 5: 剩余 live prior → deleted（标孤儿）
    for entry in remaining.into_iter().flatten() {
        diff.deleted.push(DeletedChange {
            id: entry.id.clone(),
            source_path: entry.source_path.clone(),
            source_hash: entry.source_hash.clone(),
        });
    }

    diff
}

pub(crate) struct OrphanPlan {
    /// 已在此轮之前标记的孤儿 → 本轮（agent 复判后）物理删除。
    pub to_reap: Vec<ManifestEntry>,
    /// 本轮新检测到的删除 → 设置 orphaned_at。
    pub to_mark: Vec<DeletedChange>,
}

/// n+1 孤儿回收：`orphaned_at < round_started_at` 视为上一轮或更早的孤儿。
pub(crate) fn plan_orphans(
    manifest: &Manifest,
    diff: &RawsDiff,
    round_started_at: &str,
) -> OrphanPlan {
    OrphanPlan {
        to_reap: manifest
            .pages
            .iter()
            .filter(|entry| {
                entry
                    .orphaned_at
                    .as_deref()
                    .is_some_and(|at| at < round_started_at)
            })
            .cloned()
            .collect(),
        to_mark: diff.deleted.clone(),
    }
}

// ---------- upsert ----------

/// 标签确定性归一：trim → 小写 → 折叠内部空格 → 去空 → 保序去重。
pub(crate) fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in tags {
        let tag = raw
            .trim()
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if tag.is_empty() || !seen.insert(tag.clone()) {
            continue;
        }
        out.push(tag);
    }
    out
}

#[derive(Debug, Clone)]
pub(crate) struct UpsertInput {
    /// 内容变更场景由轮询器解析出的旧页 id。
    pub id: Option<String>,
    pub source: String,
    pub source_path: String,
    pub source_hash: String,
    pub tags: Vec<String>,
    pub title: String,
    pub summary: String,
}

#[derive(Debug, Clone)]
pub(crate) enum UpsertDecision {
    Create(WikiFrontmatter),
    Update {
        id: String,
        frontmatter: WikiFrontmatter,
    },
}

/// 键判定顺序：传入 id 且存在 → 就地更新；否则 source_hash + source_path 命中 → 更新；
/// 否则新建。更新一律清除 orphaned_at（写入即复活）。
pub(crate) fn resolve_upsert(
    input: &UpsertInput,
    by_id: &HashMap<String, WikiFrontmatter>,
    by_source: &HashMap<(String, String), WikiFrontmatter>,
    now: &str,
    gen_id: impl FnOnce() -> String,
) -> UpsertDecision {
    let existing = input
        .id
        .as_ref()
        .and_then(|id| by_id.get(id))
        .or_else(|| {
            by_source.get(&(input.source_hash.clone(), input.source_path.clone()))
        });

    match existing {
        Some(existing) => {
            let frontmatter = WikiFrontmatter {
                id: existing.id.clone(),
                source: input.source.clone(),
                source_path: input.source_path.clone(),
                source_hash: input.source_hash.clone(),
                tags: normalize_tags(&input.tags),
                title: input.title.clone(),
                summary: input.summary.clone(),
                created_at: existing.created_at.clone(),
                updated_at: now.to_string(),
                orphaned_at: None,
            };
            UpsertDecision::Update {
                id: existing.id.clone(),
                frontmatter,
            }
        }
        None => UpsertDecision::Create(WikiFrontmatter {
            id: gen_id(),
            source: input.source.clone(),
            source_path: input.source_path.clone(),
            source_hash: input.source_hash.clone(),
            tags: input.tags.clone(),
            title: input.title.clone(),
            summary: input.summary.clone(),
            created_at: now.to_string(),
            updated_at: now.to_string(),
            orphaned_at: None,
        }),
    }
}

// ---------- 派生缓存 ----------

#[derive(Debug, Clone)]
pub(crate) struct WikiPageRef {
    pub frontmatter: WikiFrontmatter,
    /// 相对 wiki/ 的 posix 路径。
    pub path: String,
}

/// 重建 manifest（含孤儿，按 id 排序保证确定性）。
pub(crate) fn rebuild_manifest(pages: &[WikiPageRef]) -> Manifest {
    let mut entries: Vec<ManifestEntry> = pages
        .iter()
        .map(|page| ManifestEntry {
            id: page.frontmatter.id.clone(),
            path: page.path.clone(),
            source_path: page.frontmatter.source_path.clone(),
            source_hash: page.frontmatter.source_hash.clone(),
            orphaned_at: page.frontmatter.orphaned_at.clone(),
        })
        .collect();
    entries.sort_by(|a, b| a.id.cmp(&b.id));
    Manifest {
        version: 1,
        pages: entries,
    }
}

/// 重建 tags.json：tag → 排序去重的 id 列表，排除孤儿页。
pub(crate) fn rebuild_tags_index(pages: &[WikiPageRef]) -> TagsIndex {
    let mut map: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for page in pages {
        if page.frontmatter.orphaned_at.is_some() {
            continue;
        }
        for tag in &page.frontmatter.tags {
            map.entry(tag.clone()).or_default().push(page.frontmatter.id.clone());
        }
    }
    for ids in map.values_mut() {
        ids.sort();
        ids.dedup();
    }
    TagsIndex { version: 1, tags: map }
}

/// 生成 indexes/INDEX.md：镜像 wiki 树 + title/summary/[[id]]。
pub(crate) fn build_index_map(pages: &[WikiPageRef]) -> String {
    #[derive(Default)]
    struct Node {
        folders: BTreeMap<String, Node>,
        pages: Vec<(String, String, String)>, // title, summary, id
    }

    let mut root = Node::default();
    for page in pages {
        if page.frontmatter.orphaned_at.is_some() {
            continue;
        }
        let segments: Vec<&str> = page.path.split('/').collect();
        let mut node = &mut root;
        for folder in &segments[..segments.len().saturating_sub(1)] {
            node = node.folders.entry((*folder).to_string()).or_default();
        }
        node.pages.push((
            page.frontmatter.title.clone(),
            page.frontmatter.summary.trim().to_string(),
            page.frontmatter.id.clone(),
        ));
    }

    fn render(node: &Node, depth: usize, lines: &mut Vec<String>) {
        let indent = "  ".repeat(depth);
        for (name, child) in &node.folders {
            lines.push(format!("{indent}- **{name}/**"));
            render(child, depth + 1, lines);
        }
        let mut leaves = node.pages.clone();
        leaves.sort_by(|a, b| a.0.cmp(&b.0).then(a.2.cmp(&b.2)));
        for (title, summary, id) in leaves {
            if summary.is_empty() {
                lines.push(format!("{indent}- **{title}** `[[{id}]]`"));
            } else {
                lines.push(format!("{indent}- **{title}** — {summary} `[[{id}]]`"));
            }
        }
    }

    let mut lines = Vec::new();
    render(&root, 0, &mut lines);
    let body = if lines.is_empty() {
        "_（暂无页面）_".to_string()
    } else {
        lines.join("\n")
    };
    format!(
        "# 知识库目录\n\n> 自动生成（镜像 wiki 树 + frontmatter）。请勿手改：每轮加工后据 frontmatter 重建。\n\n{body}\n"
    )
}

// ---------- 标签过滤 ----------

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct TagQuery {
    #[serde(default)]
    pub all: Vec<String>,
    #[serde(default)]
    pub any: Vec<String>,
    #[serde(default)]
    pub none: Vec<String>,
}

/// all=交、any=并、none=补；三者同时生效取交集。空查询返回全部。
pub(crate) fn filter_by_tags(pages: &[(String, Vec<String>)], query: &TagQuery) -> Vec<String> {
    let all: HashSet<&String> = query.all.iter().collect();
    let any: HashSet<&String> = query.any.iter().collect();
    let none: HashSet<&String> = query.none.iter().collect();
    pages
        .iter()
        .filter(|(_, tags)| {
            let tag_set: HashSet<&String> = tags.iter().collect();
            if !all.is_empty() && !all.is_subset(&tag_set) {
                return false;
            }
            if !any.is_empty() && any.is_disjoint(&tag_set) {
                return false;
            }
            if !none.is_empty() && !none.is_disjoint(&tag_set) {
                return false;
            }
            true
        })
        .map(|(id, _)| id.clone())
        .collect()
}

// ---------- 失败隔离 ----------

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AttemptedFile {
    pub source_hash: String,
    pub source_path: String,
}

/// 当前仍生效的隔离 source_path：记录已隔离，且该路径当前内容与隔离时一致。
pub(crate) fn quarantined_paths(
    failures: &FailuresRecord,
    current_rews: &HashMap<String, String>,
) -> HashSet<String> {
    failures
        .entries
        .iter()
        .filter(|(path, entry)| {
            entry.quarantined && current_rews.get(path.as_str()) == Some(&entry.source_hash)
        })
        .map(|(path, _)| path.clone())
        .collect()
}

/// 从 diff 剔除已隔离的 added/changed；moved/deleted 不受影响。
pub(crate) fn apply_quarantine(diff: &RawsDiff, quarantined: &HashSet<String>) -> RawsDiff {
    if quarantined.is_empty() {
        return diff.clone();
    }
    RawsDiff {
        added: diff
            .added
            .iter()
            .filter(|item| !quarantined.contains(&item.raw.source_path))
            .cloned()
            .collect(),
        changed: diff
            .changed
            .iter()
            .filter(|item| !quarantined.contains(&item.source_path))
            .cloned()
            .collect(),
        moved: diff.moved.clone(),
        deleted: diff.deleted.clone(),
    }
}

/// 据本轮结果对账失败记录（纯函数）。
pub(crate) fn reconcile_failures(
    failures: &FailuresRecord,
    attempted: &[AttemptedFile],
    present_by_path: &HashMap<String, String>,
    current_rews: &HashMap<String, String>,
    now: &str,
    threshold: u32,
) -> FailuresRecord {
    let mut entries = failures.entries.clone();

    for file in attempted {
        if present_by_path.get(&file.source_path) == Some(&file.source_hash) {
            entries.remove(&file.source_path);
            continue;
        }
        let prev = entries.get(&file.source_path);
        let attempts = prev.map(|entry| entry.attempts).unwrap_or(0) + 1;
        entries.insert(
            file.source_path.clone(),
            FailureEntry {
                source_hash: file.source_hash.clone(),
                source_path: file.source_path.clone(),
                attempts,
                first_failed_at: prev
                    .map(|entry| entry.first_failed_at.clone())
                    .unwrap_or_else(|| now.to_string()),
                last_failed_at: now.to_string(),
                quarantined: attempts >= threshold,
            },
        );
    }

    // 剪枝：路径已删或内容已变的旧记录直接丢弃。
    entries.retain(|path, entry| current_rews.get(path) == Some(&entry.source_hash));
    FailuresRecord { version: 1, entries }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, path: &str, hash: &str) -> ManifestEntry {
        ManifestEntry {
            id: id.into(),
            path: format!("{path}.md"),
            source_path: path.into(),
            source_hash: hash.into(),
            orphaned_at: None,
        }
    }

    fn raw(path: &str, hash: &str) -> RawFile {
        RawFile {
            source: "default_kb".into(),
            source_path: path.into(),
            source_hash: hash.into(),
            size: 10,
        }
    }

    #[test]
    fn diff_classifies_four_states() {
        let prior = vec![
            entry("a", "a.md", "h1"),
            entry("b", "b.md", "h2"),
            entry("c", "c.md", "h3"),
        ];
        let current = vec![
            raw("a.md", "h1"),      // exact
            raw("b-new.md", "h2"),  // moved
            raw("c.md", "h3-new"),  // changed
            raw("d.md", "h4"),      // added
        ];
        let diff = diff_rews(&prior, &current);
        assert_eq!(diff.moved.len(), 1);
        assert_eq!(diff.moved[0].id, "b");
        assert_eq!(diff.moved[0].to, "b-new.md");
        assert_eq!(diff.changed.len(), 1);
        assert_eq!(diff.changed[0].id, "c");
        assert_eq!(diff.added.len(), 1);
        assert_eq!(diff.added[0].raw.source_path, "d.md");
        assert!(diff.deleted.is_empty());
        assert!(diff.needs_processing());
    }

    #[test]
    fn diff_marks_deleted_and_renamed_content_as_add_delete() {
        let prior = vec![entry("a", "a.md", "h1")];
        let current = vec![raw("b.md", "h2")];
        let diff = diff_rews(&prior, &current);
        assert_eq!(diff.added.len(), 1);
        assert_eq!(diff.deleted.len(), 1);
        assert_eq!(diff.deleted[0].id, "a");
        assert!(diff.moved.is_empty());
        assert!(diff.changed.is_empty());
    }

    #[test]
    fn orphan_n_plus_one_plans_previous_round_only() {
        let mut previous = entry("old", "old.md", "h1");
        previous.orphaned_at = Some("2026-01-01T00:00:00.000Z".into());
        let manifest = Manifest {
            version: 1,
            pages: vec![previous, entry("live", "live.md", "h2")],
        };
        let diff = RawsDiff {
            deleted: vec![DeletedChange {
                id: "live".into(),
                source_path: "live.md".into(),
                source_hash: "h2".into(),
            }],
            ..Default::default()
        };
        let plan = plan_orphans(&manifest, &diff, "2026-01-02T00:00:00.000Z");
        assert_eq!(plan.to_reap.len(), 1);
        assert_eq!(plan.to_reap[0].id, "old");
        assert_eq!(plan.to_mark.len(), 1);
        assert_eq!(plan.to_mark[0].id, "live");
    }

    #[test]
    fn upsert_updates_by_id_and_keeps_created_at() {
        let existing = WikiFrontmatter {
            id: "p1".into(),
            source: "default_kb".into(),
            source_path: "a.md".into(),
            source_hash: "h1".into(),
            tags: vec!["旧".into()],
            title: "旧标题".into(),
            summary: "旧".into(),
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
            orphaned_at: Some("2026-01-02T00:00:00.000Z".into()),
        };
        let mut by_id = HashMap::new();
        by_id.insert("p1".to_string(), existing.clone());
        let by_source = HashMap::new();
        let decision = resolve_upsert(
            &UpsertInput {
                id: Some("p1".into()),
                source: "default_kb".into(),
                source_path: "a.md".into(),
                source_hash: "h2".into(),
                tags: vec![" API ".into(), "api".into(), "计费".into()],
                title: "新标题".into(),
                summary: "新".into(),
            },
            &by_id,
            &by_source,
            "2026-02-01T00:00:00.000Z",
            || "new".into(),
        );
        match decision {
            UpsertDecision::Update { id, frontmatter } => {
                assert_eq!(id, "p1");
                assert_eq!(frontmatter.created_at, existing.created_at);
                assert_eq!(frontmatter.updated_at, "2026-02-01T00:00:00.000Z");
                assert!(frontmatter.orphaned_at.is_none());
                assert_eq!(frontmatter.tags, vec!["api", "计费"]);
            }
            _ => panic!("expected update"),
        }
    }

    #[test]
    fn upsert_uses_composite_source_key() {
        let existing = WikiFrontmatter {
            id: "p1".into(),
            source: "default_kb".into(),
            source_path: "copy-a.md".into(),
            source_hash: "same".into(),
            tags: vec![],
            title: "A".into(),
            summary: String::new(),
            created_at: "t0".into(),
            updated_at: "t0".into(),
            orphaned_at: None,
        };
        let by_id = HashMap::new();
        let mut by_source = HashMap::new();
        by_source.insert(("same".to_string(), "copy-a.md".to_string()), existing);
        // 同 hash、不同 path → 不命中，新建（副本各自成页）。
        let decision = resolve_upsert(
            &UpsertInput {
                id: None,
                source: "default_kb".into(),
                source_path: "copy-b.md".into(),
                source_hash: "same".into(),
                tags: vec![],
                title: "B".into(),
                summary: String::new(),
            },
            &by_id,
            &by_source,
            "t1",
            || "p2".into(),
        );
        assert!(matches!(decision, UpsertDecision::Create(fm) if fm.id == "p2"));
    }

    #[test]
    fn frontmatter_roundtrip_is_stable_and_rejects_unknown_fields() {
        let fm = WikiFrontmatter {
            id: "p1".into(),
            source: "default_kb".into(),
            source_path: "手册/api.md".into(),
            source_hash: "abc".into(),
            tags: vec!["接口".into(), "鉴权".into()],
            title: "接口: 鉴权".into(),
            summary: "一句话 # 摘要".into(),
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-02T00:00:00.000Z".into(),
            orphaned_at: None,
        };
        let text = serialize_page(&fm, "正文\n第二行").unwrap();
        assert!(text.starts_with("---\n"));
        assert!(text.contains("source_path:"));
        let (parsed, body) = parse_page(&text).unwrap();
        assert_eq!(parsed, fm);
        assert_eq!(body, "正文\n第二行");

        let bad = "---\nid: x\nsource: s\nsource_path: p\nsource_hash: h\ntags: []\ntitle: t\nsummary: ''\ncreated_at: c\nupdated_at: u\norphaned_at: ~\nextra: nope\n---\nbody";
        assert!(parse_page(bad).is_err());
    }

    #[test]
    fn tags_filter_supports_all_any_none() {
        let pages = vec![
            ("p1".to_string(), vec!["api".to_string(), "计费".to_string()]),
            ("p2".to_string(), vec!["api".to_string()]),
            ("p3".to_string(), vec!["部署".to_string()]),
        ];
        let all = filter_by_tags(
            &pages,
            &TagQuery {
                all: vec!["api".into()],
                any: vec![],
                none: vec![],
            },
        );
        assert_eq!(all, vec!["p1".to_string(), "p2".to_string()]);

        let any = filter_by_tags(
            &pages,
            &TagQuery {
                all: vec![],
                any: vec!["部署".into(), "计费".into()],
                none: vec![],
            },
        );
        assert_eq!(any, vec!["p1".to_string(), "p3".to_string()]);

        let none = filter_by_tags(
            &pages,
            &TagQuery {
                all: vec!["api".into()],
                any: vec![],
                none: vec!["计费".into()],
            },
        );
        assert_eq!(none, vec!["p2".to_string()]);
    }

    #[test]
    fn index_map_excludes_orphans_and_mirrors_tree() {
        let pages = vec![
            WikiPageRef {
                frontmatter: WikiFrontmatter {
                    id: "p1".into(),
                    source: "default_kb".into(),
                    source_path: "a.md".into(),
                    source_hash: "h".into(),
                    tags: vec![],
                    title: "甲".into(),
                    summary: "摘要".into(),
                    created_at: "t".into(),
                    updated_at: "t".into(),
                    orphaned_at: None,
                },
                path: "产品/计费.md".into(),
            },
            WikiPageRef {
                frontmatter: WikiFrontmatter {
                    id: "p2".into(),
                    source: "default_kb".into(),
                    source_path: "b.md".into(),
                    source_hash: "h".into(),
                    tags: vec![],
                    title: "乙".into(),
                    summary: String::new(),
                    created_at: "t".into(),
                    updated_at: "t".into(),
                    orphaned_at: Some("t".into()),
                },
                path: "产品/孤儿.md".into(),
            },
        ];
        let map = build_index_map(&pages);
        assert!(map.contains("**产品/**"));
        assert!(map.contains("**甲** — 摘要 `[[p1]]`"));
        assert!(!map.contains("p2"));
    }

    #[test]
    fn failures_quarantine_after_threshold_and_clear_on_content_change() {
        let mut current = HashMap::new();
        current.insert("a.md".to_string(), "h1".to_string());
        let mut failures = FailuresRecord::default();
        let attempted = vec![AttemptedFile {
            source_hash: "h1".into(),
            source_path: "a.md".into(),
        }];
        let present = HashMap::new();
        for _ in 0..MAX_PROCESSING_ATTEMPTS {
            failures = reconcile_failures(&failures, &attempted, &present, &current, "t", 3);
        }
        assert!(failures.entries["a.md"].quarantined);
        assert_eq!(quarantined_paths(&failures, &current).len(), 1);

        // 内容变化 → 旧记录剪枝，自动解封。
        current.insert("a.md".to_string(), "h2".to_string());
        let failures = reconcile_failures(&failures, &[], &present, &current, "t2", 3);
        assert!(failures.entries.is_empty());
    }

    #[test]
    fn normalize_tags_lowercases_and_dedups() {
        let tags = vec![
            " API ".to_string(),
            "api".to_string(),
            "计费".to_string(),
            "计费".to_string(),
        ];
        assert_eq!(normalize_tags(&tags), vec!["api", "计费"]);
    }
}
