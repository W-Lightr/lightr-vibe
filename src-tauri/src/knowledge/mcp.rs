// 知识库 MCP 工具（主进程侧实现）。
//
// 伴生进程 `lightr-kb-mcp` 只做 stdio ↔ 回环 socket 透传；参数解析、路径校验与
// 写盘都在这里完成。返回形状遵循 MCP tool result：`{content, isError}`。

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

use super::domain::{filter_by_tags, TagQuery};
use super::{extract, now_iso, root, store, writer};

/// 执行一个知识库工具；未知工具返回 isError。
pub(crate) fn call_tool(tool: &str, arguments: &Value) -> Value {
    let result = match tool {
        "kb_write_page" => write_page(arguments),
        "kb_read_source" => read_source(arguments),
        "kb_read_page" => read_page(arguments),
        "kb_search" => search(arguments),
        "kb_filter_by_tags" => filter_by_tags_tool(arguments),
        "kb_list_available_tags" => list_tags(),
        other => Err(format!("unknown tool: {other}")),
    };
    match result {
        Ok(text) => json!({
            "content": [{ "type": "text", "text": text }],
            "isError": false
        }),
        Err(error) => json!({
            "content": [{ "type": "text", "text": error }],
            "isError": true
        }),
    }
}

fn write_page(arguments: &Value) -> Result<String, String> {
    let root = root()?;
    store::ensure_dirs(&root)?;
    let request: writer::WritePageRequest = serde_json::from_value(arguments.clone())
        .map_err(|e| format!("kb_write_page 参数不合法: {e}"))?;
    validate_write_request(&request)?;

    let result = writer::write_page(&root, &request, &now_iso())?;
    serde_json::to_string(&result).map_err(|e| format!("序列化写入结果失败: {e}"))
}

fn validate_write_request(request: &writer::WritePageRequest) -> Result<(), String> {
    if !crate::storage::is_safe_segment(&request.source) {
        return Err(format!("source 不是合法分段: {}", request.source));
    }
    if !request
        .source_path
        .starts_with(&format!("{}/", request.source))
    {
        return Err(format!(
            "source_path 必须以 `{}/` 开头（相对 raws/）",
            request.source
        ));
    }
    if request.tags.len() > 5 {
        return Err("tags 最多 5 个".to_string());
    }
    if request.title.trim().is_empty() {
        return Err("title 不能为空".to_string());
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct ReadSourceArgs {
    source_path: String,
    #[serde(default)]
    offset: usize,
    length: Option<usize>,
}

/// 由宿主提取原始文件文本（PDF 文本层 / 纯文本），按字符分段返回。
fn read_source(arguments: &Value) -> Result<String, String> {
    let root = root()?;
    let args: ReadSourceArgs = serde_json::from_value(arguments.clone())
        .map_err(|e| format!("kb_read_source 参数不合法: {e}"))?;
    let extracted = extract::extract_text(&root, &args.source_path)?;
    let length = args.length.unwrap_or(20_000).clamp(1, 50_000);
    let (chunk, total, has_more) = extract::slice(&extracted.text, args.offset, length);
    let start = args.offset.min(total);
    let end = start + chunk.chars().count();
    let pages = extracted
        .pages
        .map(|count| count.to_string())
        .unwrap_or_else(|| "-".to_string());
    let mut output = format!(
        "[source: {} | 页数: {} | 共 {} 字符 | 本段 {}-{} | has_more: {}]\n\n{}",
        args.source_path, pages, total, start, end, has_more, chunk
    );
    if has_more {
        output.push_str(&format!("\n\n[下一段 offset={end}]"));
    }
    Ok(output)
}

fn filter_by_tags_tool(arguments: &Value) -> Result<String, String> {
    let root = root()?;
    let mut query: TagQuery = serde_json::from_value(arguments.clone())
        .map_err(|e| format!("kb_filter_by_tags 参数不合法: {e}"))?;
    let (limit, offset) = page_window(arguments);
    // 与写入侧保持同一归一化（trim/lower/折叠空格），避免 API vs api 查不到。
    query.all = super::domain::normalize_tags(&query.all);
    query.any = super::domain::normalize_tags(&query.any);
    query.none = super::domain::normalize_tags(&query.none);

    let scan = store::scan_wiki_pages(&root);
    let live: Vec<&super::domain::WikiPageRef> = scan
        .pages
        .iter()
        .filter(|page| page.frontmatter.orphaned_at.is_none())
        .collect();
    let tagged: Vec<(String, Vec<String>)> = live
        .iter()
        .map(|page| (page.frontmatter.id.clone(), page.frontmatter.tags.clone()))
        .collect();
    let matched: std::collections::HashSet<String> =
        filter_by_tags(&tagged, &query).into_iter().collect();

    let mut pages: Vec<Value> = live
        .iter()
        .filter(|page| matched.contains(&page.frontmatter.id))
        .map(|page| {
            let absolute = store::resolve_in_wiki(&root, &page.path)
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_else(|_| page.path.clone());
            json!({
                "id": page.frontmatter.id,
                "path": absolute,
                "title": page.frontmatter.title,
                "summary": page.frontmatter.summary,
                "tags": page.frontmatter.tags,
            })
        })
        .collect();
    pages.sort_by(|a, b| {
        a.get("path")
            .and_then(Value::as_str)
            .cmp(&b.get("path").and_then(Value::as_str))
    });

    let total = pages.len();
    let window = pages.iter().skip(offset).take(limit).collect::<Vec<_>>();
    let listing = window
        .iter()
        .filter_map(|page| {
            let id = page.get("id")?.as_str()?;
            let path = page.get("path")?.as_str()?;
            let title = page.get("title")?.as_str()?;
            let summary = page.get("summary")?.as_str().unwrap_or("");
            Some(format!("- [{id}] {path} — {title}: {summary}"))
        })
        .collect::<Vec<_>>()
        .join("\n");

    if pages.is_empty() {
        return Ok(format!(
            "kb_filter_by_tags matched 0 pages. Tags are only a shortcut — read indexes/INDEX.md, grep wiki/ full text, or follow [[page-id]] links before concluding the knowledge base lacks the answer."
        ));
    }
    if window.is_empty() {
        return Ok(format!(
            "kb_filter_by_tags matched {total} page(s), but offset={offset} 超出范围；把 offset 调小，或用更宽的标签条件。"
        ));
    }

    let start = offset + 1;
    let end = offset + window.len();
    let mut output = format!(
        "kb_filter_by_tags matched {total} page(s), showing {start}-{end}:\n{listing}"
    );
    if end < total {
        output.push_str(&format!(
            "\n\n[还有 {} 页未显示：用 offset={end} 继续翻页，或收窄标签；按正文内容找页请用 kb_search 全文检索]",
            total - end
        ));
    }
    Ok(output)
}

/// 读取一页 wiki 页（相对 wiki/ 路径），按字符分段返回；含 frontmatter。
#[derive(Debug, Deserialize)]
struct ReadPageArgs {
    path: String,
    #[serde(default)]
    offset: usize,
    length: Option<usize>,
}

fn read_page(arguments: &Value) -> Result<String, String> {
    read_page_in(&root()?, arguments)
}

fn read_page_in(root: &Path, arguments: &Value) -> Result<String, String> {
    let args: ReadPageArgs = serde_json::from_value(arguments.clone())
        .map_err(|e| format!("kb_read_page 参数不合法: {e}"))?;
    if !args.path.to_lowercase().ends_with(".md") {
        return Err(format!(
            "kb_read_page 需要 wiki 内的 .md 相对路径（收到 {}）",
            args.path
        ));
    }
    let text = store::read_wiki_page(root, &args.path)?;
    let length = args.length.unwrap_or(20_000).clamp(1, 50_000);
    let (chunk, total, has_more) = extract::slice(&text, args.offset, length);
    let start = args.offset.min(total);
    let end = start + chunk.chars().count();
    let mut output = format!(
        "[page: {} | 共 {} 字符 | 本段 {}-{} | has_more: {}]\n\n{}",
        args.path, total, start, end, has_more, chunk
    );
    if has_more {
        output.push_str(&format!("\n\n[下一段 offset={end}]"));
    }
    Ok(output)
}

/// 全文检索 wiki 正文（含 frontmatter 行），返回绝对路径 + 行号 + 命中行。
/// `limit` / `offset` 由 `page_window` 从原始参数读取。
#[derive(Debug, Deserialize)]
struct SearchArgs {
    query: String,
    case_sensitive: Option<bool>,
}

fn search(arguments: &Value) -> Result<String, String> {
    search_in(&root()?, arguments)
}

fn search_in(root: &Path, arguments: &Value) -> Result<String, String> {
    let args: SearchArgs = serde_json::from_value(arguments.clone())
        .map_err(|e| format!("kb_search 参数不合法: {e}"))?;
    let query = args.query.trim();
    if query.is_empty() {
        return Err("kb_search 的 query 不能为空".to_string());
    }
    let (limit, offset) = page_window(arguments);
    let found = store::search_wiki(
        root,
        query,
        limit,
        offset,
        args.case_sensitive.unwrap_or(false),
    );

    if found.total == 0 {
        return Ok(format!(
            "kb_search `{query}` 命中 0 行（扫描 {} 页）。换个关键词或同义词再试；也可以用 kb_list_available_tags + kb_filter_by_tags 先缩小范围，或读 indexes/INDEX.md 看目录。",
            found.files
        ));
    }
    if found.hits.is_empty() {
        return Ok(format!(
            "kb_search `{query}` 命中 {} 行（扫描 {} 页），但 offset={offset} 超出范围；把 offset 调小。",
            found.total, found.files
        ));
    }

    let listing = found
        .hits
        .iter()
        .map(|hit| {
            let absolute = store::resolve_in_wiki(root, &hit.path)
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_else(|_| hit.path.clone());
            format!("- {absolute}:{} — {}", hit.line, hit.text)
        })
        .collect::<Vec<_>>()
        .join("\n");

    let start = offset + 1;
    let end = offset + found.hits.len();
    let total = if found.partial {
        format!(">={}", found.total)
    } else {
        found.total.to_string()
    };
    let mut output = format!(
        "kb_search `{query}` 命中 {total} 行（扫描 {} 页），showing {start}-{end}:\n{listing}",
        found.files
    );
    if found.partial || end < found.total {
        output.push_str(&format!(
            "\n\n[还有更多命中：用 offset={end} 翻页，或换更具体的关键词]"
        ));
    }
    output.push_str("\n\n[拿到路径后用 kb_read_page 读整页（支持 offset/length 分段）]");
    Ok(output)
}

/// 解析 `limit` / `offset`：默认 20 条、上限 200 条。
fn page_window(arguments: &Value) -> (usize, usize) {
    const DEFAULT_LIMIT: usize = 20;
    const MAX_LIMIT: usize = 200;
    let limit = arguments
        .get("limit")
        .and_then(Value::as_u64)
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT);
    let offset = arguments
        .get("offset")
        .and_then(Value::as_u64)
        .map(|value| value as usize)
        .unwrap_or(0);
    (limit, offset)
}

fn list_tags() -> Result<String, String> {
    let root = root()?;
    let scan = store::scan_wiki_pages(&root);
    let mut counts: BTreeMap<String, u32> = BTreeMap::new();
    for page in &scan.pages {
        if page.frontmatter.orphaned_at.is_some() {
            continue;
        }
        for tag in &page.frontmatter.tags {
            *counts.entry(tag.clone()).or_default() += 1;
        }
    }
    let mut items: Vec<(String, u32)> = counts.into_iter().collect();
    items.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let listing = items
        .iter()
        .map(|(tag, count)| format!("- {tag} ({count})"))
        .collect::<Vec<_>>()
        .join("\n");
    if listing.is_empty() {
        Ok("知识库还没有任何标签。".to_string())
    } else {
        Ok(format!("知识库标签（按页数降序）：\n{listing}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_tool_is_error() {
        let result = call_tool("nope", &json!({}));
        assert_eq!(result["isError"], true);
    }

    #[test]
    fn write_page_rejects_bad_source_path() {
        let request = writer::WritePageRequest {
            path: "a.md".into(),
            source: "default_kb".into(),
            source_path: "other/a.md".into(),
            source_hash: "h".into(),
            tags: vec![],
            title: "t".into(),
            summary: String::new(),
            body: "b".into(),
            id: None,
        };
        let error = validate_write_request(&request).unwrap_err();
        assert!(error.contains("source_path"), "actual: {error}");
    }

    #[test]
    fn page_window_defaults_and_clamps() {
        assert_eq!(page_window(&json!({})), (20, 0));
        assert_eq!(page_window(&json!({ "limit": 5, "offset": 10 })), (5, 10));
        assert_eq!(page_window(&json!({ "limit": 0 })), (1, 0));
        assert_eq!(page_window(&json!({ "limit": 9999 })), (200, 0));
    }

    #[test]
    fn read_page_rejects_non_markdown_path() {
        let error = read_page(&json!({ "path": "raws/default_kb/a.pdf" })).unwrap_err();
        assert!(error.contains("kb_read_page"), "actual: {error}");
    }

    #[test]
    fn search_rejects_empty_query() {
        let error = search(&json!({ "query": "   " })).unwrap_err();
        assert!(error.contains("query"), "actual: {error}");
    }

    fn tmp_root(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("lightr-kb-mcp-{tag}-{nanos}"));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn page(id: &str) -> crate::knowledge::domain::WikiFrontmatter {
        crate::knowledge::domain::WikiFrontmatter {
            id: id.into(),
            source: "default_kb".into(),
            source_path: format!("default_kb/{id}.md"),
            source_hash: "h".into(),
            tags: vec!["认证".into()],
            title: "JWT 刷新".into(),
            summary: "令牌刷新流程".into(),
            created_at: "t0".into(),
            updated_at: "t0".into(),
            orphaned_at: None,
        }
    }

    #[test]
    fn read_page_pages_through_body() {
        let root = tmp_root("read-page");
        store::write_wiki_page(&root, "认证/JWT.md", &page("p1"), "令牌刷新流程正文").unwrap();
        let output = read_page_in(&root, &json!({ "path": "认证/JWT.md", "length": 20 })).unwrap();
        assert!(output.contains("[page: 认证/JWT.md |"), "actual: {output}");
        assert!(output.contains("has_more: true"), "actual: {output}");
        assert!(output.contains("下一段 offset="), "actual: {output}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn search_returns_absolute_path_with_line() {
        let root = tmp_root("search-in");
        store::write_wiki_page(&root, "认证/JWT.md", &page("p1"), "会话过期后用它换新令牌")
            .unwrap();
        let output = search_in(&root, &json!({ "query": "换新令牌" })).unwrap();
        assert!(output.contains("命中 1 行"), "actual: {output}");
        assert!(output.contains("JWT.md:"), "actual: {output}");
        assert!(output.contains("换新令牌"), "actual: {output}");
        let missing = search_in(&root, &json!({ "query": "不存在的词" })).unwrap();
        assert!(missing.contains("命中 0 行"), "actual: {missing}");
        let _ = std::fs::remove_dir_all(&root);
    }
}
