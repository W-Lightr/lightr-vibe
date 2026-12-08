// 知识库写入器：upsert 决策 + 磁盘写入 + 进程内索引。
//
// frontmatter 是唯一真相源；本模块只负责写单页，不重建全局缓存——缓存由加工轮
// 收尾统一重建（见 `ingest::rebuild_all_caches`）。
//
// 并发：所有写入经全局 `Mutex` 串行化。加工轮内多个批次共享同一个 writer，
// 避免「每写一页全库扫描」的 O(N²)。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::storage;

use super::domain::{
    resolve_upsert, UpsertDecision, UpsertInput, WikiFrontmatter,
};
use super::store;

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct WritePageRequest {
    /// 目标 wiki 页相对 wiki/ 的路径（由 agent 按语义决定）。
    pub path: String,
    pub source: String,
    pub source_path: String,
    pub source_hash: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    pub body: String,
    /// 已存在的页 id：内容变更时就地更新（保留 id + created_at）。
    pub id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WritePageResult {
    pub action: String,
    pub id: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moved_from: Option<String>,
}

/// 一轮加工期间的共享写入会话（内存 PageIndex + 串行提交）。
pub(crate) struct KnowledgePageWriter {
    by_id: HashMap<String, WikiFrontmatter>,
    /// 复合身份：source_hash + source_path。
    by_source: HashMap<(String, String), WikiFrontmatter>,
    id_to_path: HashMap<String, String>,
    path_to_id: HashMap<String, String>,
}

impl KnowledgePageWriter {
    pub fn create(root: &Path) -> Result<Self, String> {
        let scan = store::scan_wiki_pages(root);
        let mut writer = Self {
            by_id: HashMap::new(),
            by_source: HashMap::new(),
            id_to_path: HashMap::new(),
            path_to_id: HashMap::new(),
        };
        for page in scan.pages {
            writer.index(page.frontmatter, page.path);
        }
        Ok(writer)
    }

    fn index(&mut self, frontmatter: WikiFrontmatter, path: String) {
        self.by_id.insert(frontmatter.id.clone(), frontmatter.clone());
        self.by_source.insert(
            (
                frontmatter.source_hash.clone(),
                frontmatter.source_path.clone(),
            ),
            frontmatter.clone(),
        );
        self.id_to_path.insert(frontmatter.id.clone(), path.clone());
        self.path_to_id.insert(path, frontmatter.id);
    }

    fn is_free(&self, path: &str, id: &str) -> bool {
        match self.path_to_id.get(path) {
            None => true,
            Some(owner) => owner == id,
        }
    }

    fn resolve_free_path(&self, desired: &str, id: &str) -> String {
        if self.is_free(desired, id) {
            return desired.to_string();
        }
        let suffix = &id[id.len().saturating_sub(8)..];
        let base = with_suffix(desired, suffix);
        if self.is_free(&base, id) {
            return base;
        }
        for n in 2.. {
            let candidate = with_suffix(desired, &format!("{suffix}-{n}"));
            if self.is_free(&candidate, id) {
                return candidate;
            }
        }
        unreachable!()
    }

    pub fn write(
        &mut self,
        root: &Path,
        request: &WritePageRequest,
        now: &str,
    ) -> Result<WritePageResult, String> {
        let desired = normalize_wiki_path(&request.path)?;
        let input = UpsertInput {
            id: request.id.clone(),
            source: request.source.clone(),
            source_path: request.source_path.clone(),
            source_hash: request.source_hash.clone(),
            tags: request.tags.clone(),
            title: request.title.clone(),
            summary: request.summary.clone(),
        };
        let decision = resolve_upsert(
            &input,
            &self.by_id,
            &self.by_source,
            now,
            || storage::new_id("kbpage"),
        );

        let (frontmatter, old_path) = match &decision {
            UpsertDecision::Create(frontmatter) => (frontmatter.clone(), None),
            UpsertDecision::Update { id, frontmatter } => {
                (frontmatter.clone(), self.id_to_path.get(id).cloned())
            }
        };

        let target_path = self.resolve_free_path(&desired, &frontmatter.id);
        store::write_wiki_page(root, &target_path, &frontmatter, &request.body)?;

        let mut moved_from = None;
        if let Some(old_path) = old_path {
            if old_path != target_path {
                store::delete_wiki_page(root, &old_path)?;
                self.path_to_id.remove(&old_path);
                moved_from = Some(old_path);
            }
        }

        // 清理旧复合键（内容变更时 hash 会变）。
        if let Some(previous) = self.by_id.get(&frontmatter.id) {
            self.by_source
                .remove(&(previous.source_hash.clone(), previous.source_path.clone()));
        }
        self.index(frontmatter.clone(), target_path.clone());

        Ok(WritePageResult {
            action: match decision {
                UpsertDecision::Create(_) => "create".to_string(),
                UpsertDecision::Update { .. } => "update".to_string(),
            },
            id: frontmatter.id,
            path: target_path,
            moved_from,
        })
    }
}

fn with_suffix(path: &str, suffix: &str) -> String {
    let stem = path.strip_suffix(".md").unwrap_or(path);
    format!("{stem}-{suffix}.md")
}

/// 归一化 wiki 相对路径：`\` → `/`、去前导 `/`、补 `.md`，并拒绝路径穿越。
fn normalize_wiki_path(raw: &str) -> Result<String, String> {
    let mut path = raw.replace('\\', "/");
    while let Some(stripped) = path.strip_prefix('/') {
        path = stripped.to_string();
    }
    let mut segments = Vec::new();
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if !storage::is_safe_segment(segment) {
            return Err(format!("非法 wiki 路径: {raw}"));
        }
        segments.push(segment);
    }
    if segments.is_empty() {
        return Err("wiki 路径不能为空".to_string());
    }
    let mut path = segments.join("/");
    if !path.ends_with(".md") {
        path.push_str(".md");
    }
    Ok(path)
}

// ---------- 全局写入会话 ----------

type WriterMap = HashMap<PathBuf, KnowledgePageWriter>;

static WRITERS: OnceLock<Mutex<WriterMap>> = OnceLock::new();

fn writers() -> &'static Mutex<WriterMap> {
    WRITERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_global_writer<T>(
    root: &Path,
    action: impl FnOnce(&mut KnowledgePageWriter) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = writers()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !guard.contains_key(root) {
        let writer = KnowledgePageWriter::create(root)?;
        guard.insert(root.to_path_buf(), writer);
    }
    let writer = guard
        .get_mut(root)
        .ok_or_else(|| "知识库写入器不可用".to_string())?;
    action(writer)
}

/// 写一页（供 MCP / UI 调用；内部串行）。
pub(crate) fn write_page(
    root: &Path,
    request: &WritePageRequest,
    now: &str,
) -> Result<WritePageResult, String> {
    with_global_writer(root, |writer| writer.write(root, request, now))
}

/// 使某知识库的写入会话失效（轮开始/外部改动后调用）。
pub(crate) fn reset_writer(root: &Path) {
    let mut guard = writers()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.remove(root);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge::domain::DEFAULT_KB;
    use std::fs;

    fn tmp_root(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("lightr-kb-writer-{tag}-{nanos}"));
        fs::create_dir_all(&root).unwrap();
        store::ensure_dirs(&root).unwrap();
        root
    }

    fn request(path: &str, hash: &str, id: Option<&str>) -> WritePageRequest {
        WritePageRequest {
            path: path.into(),
            source: DEFAULT_KB.into(),
            source_path: "default_kb/a.md".into(),
            source_hash: hash.into(),
            tags: vec!["测试".into()],
            title: "标题".into(),
            summary: "摘要".into(),
            body: "正文".into(),
            id: id.map(str::to_string),
        }
    }

    #[test]
    fn create_then_update_by_id_keeps_created_at() {
        let root = tmp_root("upsert");
        let mut writer = KnowledgePageWriter::create(&root).unwrap();
        let created = writer.write(&root, &request("产品/甲.md", "h1", None), "t1").unwrap();
        assert_eq!(created.action, "create");

        let updated = writer
            .write(&root, &request("产品/甲.md", "h2", Some(&created.id)), "t2")
            .unwrap();
        assert_eq!(updated.action, "update");
        assert_eq!(updated.id, created.id);

        let (fm, _) = super::super::domain::parse_page(
            &fs::read_to_string(store::wiki_dir(&root).join("产品/甲.md")).unwrap(),
        )
        .unwrap();
        assert_eq!(fm.created_at, "t1");
        assert_eq!(fm.updated_at, "t2");
        assert_eq!(fm.source_hash, "h2");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn same_source_key_updates_instead_of_duplicating() {
        let root = tmp_root("source-key");
        let mut writer = KnowledgePageWriter::create(&root).unwrap();
        let first = writer.write(&root, &request("a.md", "h1", None), "t1").unwrap();
        let second = writer.write(&root, &request("b.md", "h1", None), "t2").unwrap();
        assert_eq!(first.id, second.id);
        assert_eq!(second.action, "update");
        // 旧路径被删除，新路径写入。
        assert!(!store::wiki_dir(&root).join("a.md").exists());
        assert!(store::wiki_dir(&root).join("b.md").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn path_collision_gets_id_suffix() {
        let root = tmp_root("collision");
        let mut writer = KnowledgePageWriter::create(&root).unwrap();
        let first = writer.write(&root, &request("同名.md", "h1", None), "t1").unwrap();
        // 不同 source_path 才能创建第二页；复用同一 source_path 会走 upsert。
        let mut second_req = request("同名.md", "h2", None);
        second_req.source_path = "default_kb/b.md".into();
        let second = writer.write(&root, &second_req, "t2").unwrap();
        assert_eq!(second.action, "create");
        assert_ne!(first.path, second.path);
        assert!(second.path.contains(&second.id[second.id.len() - 8..]));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_traversal_path() {
        let root = tmp_root("traversal");
        let mut writer = KnowledgePageWriter::create(&root).unwrap();
        assert!(writer.write(&root, &request("../evil.md", "h1", None), "t1").is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
