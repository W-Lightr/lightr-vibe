// 知识库文件系统层：路径解析、扫描、原子读写、派生缓存。
//
// 所有函数显式接收 root，便于测试用临时目录；纯逻辑在 `domain`，本模块只做 IO。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

use crate::storage;

use super::domain::{
    parse_page, serialize_page, FailuresRecord, Manifest, ManifestEntry, RawFile, TagsIndex,
    WikiFrontmatter, WikiPageRef, DEFAULT_KB, FAILURES_FILE, INDEXES_DIR, INDEX_MAP_FILE,
    MANIFEST_FILE, PROCESSING_RECORDS_DIR, RAWS_DIR, TAGS_FILE, WIKI_DIR,
};

// ---------- 路径 ----------

pub(crate) fn raws_dir(root: &Path) -> PathBuf {
    root.join(RAWS_DIR)
}

pub(crate) fn wiki_dir(root: &Path) -> PathBuf {
    root.join(WIKI_DIR)
}

pub(crate) fn indexes_dir(root: &Path) -> PathBuf {
    root.join(INDEXES_DIR)
}

pub(crate) fn index_map_path(root: &Path) -> PathBuf {
    indexes_dir(root).join(INDEX_MAP_FILE)
}

pub(crate) fn tags_path(root: &Path) -> PathBuf {
    root.join(TAGS_FILE)
}

pub(crate) fn manifest_path(root: &Path) -> PathBuf {
    root.join(MANIFEST_FILE)
}

pub(crate) fn failures_path(root: &Path) -> PathBuf {
    root.join(FAILURES_FILE)
}

pub(crate) fn processing_records_dir(root: &Path) -> PathBuf {
    root.join(PROCESSING_RECORDS_DIR)
}

/// 确保知识库基本目录存在（含默认库）。
pub(crate) fn ensure_dirs(root: &Path) -> Result<(), String> {
    for dir in [
        raws_dir(root).join(DEFAULT_KB),
        wiki_dir(root),
        indexes_dir(root),
        processing_records_dir(root),
    ] {
        fs::create_dir_all(&dir).map_err(|e| format!("创建目录 {} 失败: {e}", dir.display()))?;
    }
    Ok(())
}

/// 把 `raws/<kb>/<rel>` 解析成绝对路径，并保证不越出库目录。
pub(crate) fn resolve_in_kb(root: &Path, kb_id: &str, rel: &str) -> Result<PathBuf, String> {
    if !storage::is_safe_segment(kb_id) {
        return Err(format!("非法知识库名: {kb_id}"));
    }
    let base = raws_dir(root).join(kb_id);
    let joined = if rel.is_empty() {
        base.clone()
    } else {
        base.join(rel)
    };
    storage::ensure_inside(&joined, &base)
}

/// 把 `wiki/<rel>` 解析成绝对路径，并保证不越出 wiki 目录。
pub(crate) fn resolve_in_wiki(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let base = wiki_dir(root);
    let joined = base.join(rel);
    storage::ensure_inside(&joined, &base)
}

/// 把 `raws/<source_path>` 解析成绝对路径，并保证不越出 raws 目录。
pub(crate) fn resolve_in_raws(root: &Path, source_path: &str) -> Result<PathBuf, String> {
    let base = raws_dir(root);
    let joined = base.join(source_path);
    storage::ensure_inside(&joined, &base)
}

// ---------- 扫描 ----------

fn walk_files(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return files;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // 不跟随符号链接：避免通过链接把知识库外的内容纳入索引。
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            files.extend(walk_files(&path));
        } else if file_type.is_file() {
            files.push(path);
        }
    }
    files
}

fn to_posix(path: &Path) -> String {
    path.components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

pub(crate) fn hash_content(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// 扫描 `raws/<kb>/**`，对每个文件算内容 hash。
pub(crate) fn scan_raws(root: &Path) -> Vec<RawFile> {
    let base = raws_dir(root);
    let mut out = Vec::new();
    for file in walk_files(&base) {
        let Ok(relative) = file.strip_prefix(&base) else {
            continue;
        };
        let source_path = to_posix(relative);
        let source = source_path
            .split('/')
            .next()
            .unwrap_or(DEFAULT_KB)
            .to_string();
        let Ok(bytes) = fs::read(&file) else {
            continue;
        };
        out.push(RawFile {
            source,
            source_path,
            source_hash: hash_content(&bytes),
            size: bytes.len() as u64,
        });
    }
    out.sort_by(|a, b| a.source_path.cmp(&b.source_path));
    out
}

#[derive(Debug, Default)]
pub(crate) struct WikiScanResult {
    pub pages: Vec<WikiPageRef>,
    /// 解析失败、未进缓存的 wiki 页（相对 wiki/ 路径 + 原因）。
    pub errors: Vec<(String, String)>,
}

/// wiki/ 下是否至少有一个 markdown 页（用于决定是否给普通会话注入检索工具）。
pub(crate) fn wiki_has_pages(root: &Path) -> bool {
    fn find(dir: &Path) -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return false;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                if find(&entry.path()) {
                    return true;
                }
            } else if entry.path().extension().and_then(|ext| ext.to_str()) == Some("md") {
                return true;
            }
        }
        false
    }
    find(&wiki_dir(root))
}

/// 扫描 `wiki/**/*.md`，解析并校验 frontmatter。
pub(crate) fn scan_wiki_pages(root: &Path) -> WikiScanResult {    let base = wiki_dir(root);
    let mut result = WikiScanResult::default();
    for file in walk_files(&base) {
        if file.extension().and_then(|ext| ext.to_str()) != Some("md") {
            continue;
        }
        let Ok(relative) = file.strip_prefix(&base) else {
            continue;
        };
        let path = to_posix(relative);
        match fs::read_to_string(&file) {
            Ok(content) => match parse_page(&content) {
                Ok((frontmatter, _)) => result.pages.push(WikiPageRef { frontmatter, path }),
                Err(error) => result.errors.push((path, error)),
            },
            Err(error) => result.errors.push((path, format!("读取失败: {error}"))),
        }
    }
    result
}

/// wiki 全文检索的一行命中。
#[derive(Debug, Clone)]
pub(crate) struct WikiSearchHit {
    /// 相对 wiki/ 的路径（posix 分隔）。
    pub path: String,
    /// 1 起始的行号（按文件原样计数，含 frontmatter 行）。
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Default)]
pub(crate) struct WikiSearch {
    pub hits: Vec<WikiSearchHit>,
    /// 已统计到的命中行数；`partial` 为 true 时只是下界。
    pub total: usize,
    /// 命中足够后提前结束扫描（页数很多时避免每次检索都读完整库）。
    pub partial: bool,
    /// 实际参与检索的页数（已排除 orphan 与读取失败）。
    pub files: usize,
}

/// 单条命中展示的最大字符数。
const HIT_TEXT_CHARS: usize = 240;

/// 在 `wiki/**/*.md` 里按子串检索（默认忽略大小写）。
///
/// 只返回从 `offset` 开始的 `limit` 条命中，`total` 是命中行数；凑够
/// `offset + limit + 1` 条后停止扫描并把 `total` 标成下界（`partial`）。
pub(crate) fn search_wiki(
    root: &Path,
    query: &str,
    limit: usize,
    offset: usize,
    case_sensitive: bool,
) -> WikiSearch {
    let base = wiki_dir(root);
    let needle = if case_sensitive {
        query.to_string()
    } else {
        query.to_lowercase()
    };
    let mut result = WikiSearch::default();
    'files: for file in walk_files(&base) {
        if file.extension().and_then(|ext| ext.to_str()) != Some("md") {
            continue;
        }
        let Ok(relative) = file.strip_prefix(&base) else {
            continue;
        };
        let path = to_posix(relative);
        let Ok(content) = fs::read_to_string(&file) else {
            continue;
        };
        // orphan 页不参与检索（与 kb_filter_by_tags 保持一致）。
        if let Ok((frontmatter, _)) = parse_page(&content) {
            if frontmatter.orphaned_at.is_some() {
                continue;
            }
        }
        result.files += 1;
        for (index, line) in content.lines().enumerate() {
            let matched = if case_sensitive {
                line.contains(&needle)
            } else {
                line.to_lowercase().contains(&needle)
            };
            if !matched {
                continue;
            }
            result.total += 1;
            if result.total > offset && result.hits.len() < limit {
                result.hits.push(WikiSearchHit {
                    path: path.clone(),
                    line: index + 1,
                    text: truncate_chars(line.trim(), HIT_TEXT_CHARS),
                });
            }
            if result.hits.len() >= limit && result.total > offset + limit {
                result.partial = true;
                break 'files;
            }
        }
    }
    result
}

/// 截到 `max` 个字符（超出补省略号）。
fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

// ---------- wiki 写删 ----------

pub(crate) fn write_wiki_page(
    root: &Path,
    rel_path: &str,
    frontmatter: &WikiFrontmatter,
    body: &str,
) -> Result<(), String> {
    let path = resolve_in_wiki(root, rel_path)?;
    let text = serialize_page(frontmatter, body)?;
    storage::atomic_write(&path, &text)
}

pub(crate) fn delete_wiki_page(root: &Path, rel_path: &str) -> Result<(), String> {
    let path = resolve_in_wiki(root, rel_path)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("删除 wiki 页失败: {error}")),
    }
}

/// 删除 wiki/ 下所有空目录（自底向上），不删 wiki 根。
pub(crate) fn prune_empty_wiki_dirs(root: &Path) -> Result<usize, String> {
    fn visit(dir: &Path, removed: &mut usize) -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return false;
        };
        let mut remaining = 0;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if visit(&path, removed) {
                    if fs::remove_dir(&path).is_ok() {
                        *removed += 1;
                    } else {
                        remaining += 1;
                    }
                } else {
                    remaining += 1;
                }
            } else {
                remaining += 1;
            }
        }
        remaining == 0
    }

    let mut removed = 0;
    let _ = visit(&wiki_dir(root), &mut removed);
    Ok(removed)
}

// ---------- 派生缓存 ----------

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> T
where
    T: Default,
{
    storage::read_json::<T>(path).ok().flatten().unwrap_or_default()
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text =
        serde_json::to_string_pretty(value).map_err(|e| format!("序列化缓存失败: {e}"))?;
    storage::atomic_write(path, &text)
}

pub(crate) fn read_manifest(root: &Path) -> Manifest {
    read_json(&manifest_path(root))
}

pub(crate) fn write_manifest(root: &Path, manifest: &Manifest) -> Result<(), String> {
    write_json(&manifest_path(root), manifest)
}

#[allow(dead_code)]
pub(crate) fn read_tags_index(root: &Path) -> TagsIndex {
    read_json(&tags_path(root))
}

pub(crate) fn write_tags_index(root: &Path, index: &TagsIndex) -> Result<(), String> {
    write_json(&tags_path(root), index)
}

pub(crate) fn read_failures(root: &Path) -> FailuresRecord {
    read_json(&failures_path(root))
}

pub(crate) fn write_failures(root: &Path, failures: &FailuresRecord) -> Result<(), String> {
    write_json(&failures_path(root), failures)
}

pub(crate) fn write_index_map(root: &Path, content: &str) -> Result<(), String> {
    storage::atomic_write(&index_map_path(root), content)
}

// ---------- 库/目录浏览 ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KnowledgeBaseDto {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    /// 目录 mtime（毫秒）。
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KnowledgeNodeDto {
    /// 相对 raws/<kb>/ 的 posix 路径。
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub node_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub child_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
}

pub(crate) fn list_bases(root: &Path) -> Vec<KnowledgeBaseDto> {
    let base = raws_dir(root);
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(&base) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let updated_at = fs::metadata(&path)
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            out.push(KnowledgeBaseDto {
                id: name.clone(),
                name: if name == DEFAULT_KB {
                    "个人知识库".to_string()
                } else {
                    name.clone()
                },
                is_default: name == DEFAULT_KB,
                updated_at,
            });
        }
    }
    if !out.iter().any(|item| item.is_default) {
        out.push(KnowledgeBaseDto {
            id: DEFAULT_KB.to_string(),
            name: "个人知识库".to_string(),
            is_default: true,
            updated_at: 0,
        });
    }
    out.sort_by(|a, b| b.is_default.cmp(&a.is_default).then(a.name.cmp(&b.name)));
    out
}

/// 单层目录列表（不递归）。
pub(crate) fn list_dir(root: &Path, kb_id: &str, rel_path: &str) -> Result<Vec<KnowledgeNodeDto>, String> {
    let dir = resolve_in_kb(root, kb_id, rel_path)?;
    let mut out = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| format!("读取目录失败: {e}"))?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // 不跟随符号链接：列表/删除/重命名都不得越过知识库根。
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        let id = if rel_path.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", rel_path.trim_end_matches('/'), name)
        };
        if file_type.is_dir() {
            let child_count = fs::read_dir(&path)
                .map(|iter| {
                    iter.flatten()
                        .filter(|child| !child.file_name().to_string_lossy().starts_with('.'))
                        .count() as u64
                })
                .unwrap_or(0);
            out.push(KnowledgeNodeDto {
                id,
                name,
                node_type: "directory".into(),
                child_count: Some(child_count),
                size: None,
                source_path: None,
            });
        } else if path.is_file() {
            let size = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            out.push(KnowledgeNodeDto {
                id,
                name,
                node_type: "file".into(),
                child_count: None,
                size: Some(size),
                source_path: Some(path.to_string_lossy().to_string()),
            });
        }
    }
    out.sort_by(|a, b| {
        b.node_type
            .cmp(&a.node_type)
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

/// 读取某个原始文件对应的 wiki 页（按 source_path 反查 manifest）。
pub(crate) fn wiki_page_for_source(
    root: &Path,
    source_path: &str,
) -> Option<(String, String)> {
    let manifest = read_manifest(root);
    let entry = manifest
        .pages
        .iter()
        .find(|entry| entry.source_path == source_path && entry.orphaned_at.is_none())?;
    let path = resolve_in_wiki(root, &entry.path).ok()?;
    let content = fs::read_to_string(path).ok()?;
    Some((entry.path.clone(), content))
}

/// 直接读取 wiki 页正文（UI 预览用）。
pub(crate) fn read_wiki_page(root: &Path, rel_path: &str) -> Result<String, String> {
    let path = resolve_in_wiki(root, rel_path)?;
    fs::read_to_string(&path).map_err(|e| format!("读取 wiki 页失败: {e}"))
}

/// 把 manifest 条目转成 `ManifestEntry`（供外部构造，测试用）。
#[allow(dead_code)]
pub(crate) fn manifest_entry_from(page: &WikiPageRef) -> ManifestEntry {
    ManifestEntry {
        id: page.frontmatter.id.clone(),
        path: page.path.clone(),
        source_path: page.frontmatter.source_path.clone(),
        source_hash: page.frontmatter.source_hash.clone(),
        orphaned_at: page.frontmatter.orphaned_at.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge::domain::{WikiFrontmatter, WikiPageRef};

    fn tmp_root(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("lightr-kb-{tag}-{nanos}"));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn fm(id: &str, source_path: &str) -> WikiFrontmatter {
        WikiFrontmatter {
            id: id.into(),
            source: DEFAULT_KB.into(),
            source_path: source_path.into(),
            source_hash: "h".into(),
            tags: vec!["测试".into()],
            title: "标题".into(),
            summary: "摘要".into(),
            created_at: "t0".into(),
            updated_at: "t0".into(),
            orphaned_at: None,
        }
    }

    #[test]
    fn scan_raws_hashes_and_sorts() {
        let root = tmp_root("scan");
        ensure_dirs(&root).unwrap();
        fs::write(raws_dir(&root).join(DEFAULT_KB).join("b.md"), b"bee").unwrap();
        fs::write(raws_dir(&root).join(DEFAULT_KB).join("a.md"), b"a").unwrap();
        let raws = scan_raws(&root);
        assert_eq!(raws.len(), 2);
        assert_eq!(raws[0].source_path, "default_kb/a.md");
        assert_eq!(raws[1].source_path, "default_kb/b.md");
        assert_eq!(raws[0].source, DEFAULT_KB);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn wiki_page_roundtrip_and_scan() {
        let root = tmp_root("wiki");
        ensure_dirs(&root).unwrap();
        write_wiki_page(&root, "产品/计费.md", &fm("p1", "default_kb/a.md"), "正文").unwrap();
        let scan = scan_wiki_pages(&root);
        assert_eq!(scan.pages.len(), 1);
        assert_eq!(scan.pages[0].path, "产品/计费.md");
        assert!(scan.errors.is_empty());
        let text = read_wiki_page(&root, "产品/计费.md").unwrap();
        assert!(text.contains("正文"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn wiki_scan_reports_damaged_pages() {
        let root = tmp_root("damaged");
        ensure_dirs(&root).unwrap();
        fs::write(wiki_dir(&root).join("bad.md"), "no frontmatter").unwrap();
        let scan = scan_wiki_pages(&root);
        assert!(scan.pages.is_empty());
        assert_eq!(scan.errors.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn search_wiki_matches_lines_and_skips_orphans() {
        let root = tmp_root("search");
        ensure_dirs(&root).unwrap();
        let body = "第一行\nJWT 刷新令牌\n第三行";
        write_wiki_page(&root, "认证/JWT.md", &fm("p1", "default_kb/a.md"), body).unwrap();
        write_wiki_page(
            &root,
            "归档/旧页.md",
            &fm("p2", "default_kb/b.md"),
            "普通内容",
        )
        .unwrap();
        let mut orphan = fm("p3", "default_kb/c.md");
        orphan.orphaned_at = Some("t1".into());
        write_wiki_page(&root, "归档/孤立.md", &orphan, "jwt 孤立页").unwrap();

        let found = search_wiki(&root, "jwt", 20, 0, false);
        assert_eq!(found.total, 1, "orphan page must be skipped");
        assert_eq!(found.files, 2);
        assert!(!found.partial);
        assert_eq!(found.hits[0].path, "认证/JWT.md");
        let content = read_wiki_page(&root, "认证/JWT.md").unwrap();
        let expected_line = content
            .lines()
            .position(|line| line.contains("JWT 刷新令牌"))
            .unwrap()
            + 1;
        assert_eq!(found.hits[0].line, expected_line);
        assert!(found.hits[0].text.contains("刷新令牌"));

        // 大小写敏感时不命中大写 JWT。
        assert_eq!(search_wiki(&root, "jwt", 20, 0, true).total, 0);
        assert_eq!(search_wiki(&root, "JWT", 20, 0, true).total, 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn search_wiki_pages_hits_and_reports_partial_total() {
        let root = tmp_root("search-window");
        ensure_dirs(&root).unwrap();
        let body = (1..=5)
            .map(|n| format!("命中 line {n}"))
            .collect::<Vec<_>>()
            .join("\n");
        write_wiki_page(&root, "a.md", &fm("p1", "default_kb/a.md"), &body).unwrap();

        let page = search_wiki(&root, "命中", 2, 1, false);
        assert_eq!(page.hits.len(), 2);
        assert_eq!(page.hits[0].text, "命中 line 2");
        assert!(page.partial, "more hits exist beyond the window");
        assert_eq!(page.total, 4);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_rejects_traversal() {
        let root = tmp_root("escape");
        assert!(resolve_in_kb(&root, DEFAULT_KB, "../evil").is_err());
        assert!(resolve_in_kb(&root, "..", "x").is_err());
        assert!(resolve_in_wiki(&root, "../../evil.md").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_removes_empty_dirs_but_keeps_wiki_root() {
        let root = tmp_root("prune");
        ensure_dirs(&root).unwrap();
        let nested = wiki_dir(&root).join("a").join("b");
        fs::create_dir_all(&nested).unwrap();
        let removed = prune_empty_wiki_dirs(&root).unwrap();
        assert!(removed >= 2);
        assert!(wiki_dir(&root).is_dir());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn manifest_roundtrip() {
        let root = tmp_root("manifest");
        ensure_dirs(&root).unwrap();
        let pages = vec![WikiPageRef {
            frontmatter: fm("p1", "default_kb/a.md"),
            path: "a.md".into(),
        }];
        let manifest = super::super::domain::rebuild_manifest(&pages);
        write_manifest(&root, &manifest).unwrap();
        assert_eq!(read_manifest(&root), manifest);
        let _ = fs::remove_dir_all(&root);
    }
}
