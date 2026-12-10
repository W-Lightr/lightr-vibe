// 知识库 MCP 工具（主进程侧实现）。
//
// 伴生进程 `lightr-kb-mcp` 只做 stdio ↔ 回环 socket 透传；参数解析、路径校验与
// 写盘都在这里完成。返回形状遵循 MCP tool result：`{content, isError}`。

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

use super::domain::{filter_by_tags, TagQuery};
use super::{extract, now_iso, root, store, writer};

/// 执行一个知识库工具；未知工具返回 isError。
pub(crate) fn call_tool(tool: &str, arguments: &Value) -> Value {
    let result = match tool {
        "kb_write_page" => write_page(arguments),
        "kb_read_source" => read_source(arguments),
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

    let listing = pages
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
    Ok(format!(
        "kb_filter_by_tags matched {} page(s):\n{listing}",
        pages.len()
    ))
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
}
