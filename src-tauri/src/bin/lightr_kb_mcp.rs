//! `lightr-kb-mcp` — 伴生 stdio MCP server（知识库加工会话专用）。
//!
//! 只暴露检索与写页工具：`kb_write_page`（仅加工会话）/ `kb_read_source` /
//! `kb_read_page` / `kb_search` / `kb_filter_by_tags` / `kb_list_available_tags`。
//! 本进程只做透传：MCP 握手 + 回环 socket 往返，不依赖主 crate 类型（std-only）。
//!
//! 用法（由主进程注入 `session/new.mcpServers` 的 args）：
//!   lightr-kb-mcp --socket 127.0.0.1:<port> --token <secret> --conn-id <connId>

use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(args) => args,
        Err(error) => {
            eprintln!("lightr-kb-mcp: {error}");
            return ExitCode::FAILURE;
        }
    };

    let stdin = std::io::stdin();
    let reader = BufReader::new(stdin.lock());
    let mut stdout = std::io::stdout();

    for line in reader.lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(message) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if let Some(response) = handle_line(&message, &args) {
            if writeln!(stdout, "{response}").is_err() || stdout.flush().is_err() {
                break;
            }
        }
    }
    ExitCode::SUCCESS
}

struct Args {
    socket: String,
    token: String,
    conn_id: String,
    /// 普通会话只暴露只读检索工具；加工会话才暴露 kb_write_page。
    write_tools: bool,
}

fn parse_args() -> Result<Args, String> {
    let mut socket = None;
    let mut token = None;
    let mut conn_id = None;
    let mut write_tools = false;
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--socket" => socket = iter.next(),
            "--token" => token = iter.next(),
            "--conn-id" => conn_id = iter.next(),
            "--write-tools" => {
                write_tools = iter.next().is_some_and(|value| value == "true");
            }
            _ => {}
        }
    }
    Ok(Args {
        socket: socket.ok_or("missing --socket")?,
        token: token.ok_or("missing --token")?,
        conn_id: conn_id.ok_or("missing --conn-id")?,
        write_tools,
    })
}

fn handle_line(message: &serde_json::Value, args: &Args) -> Option<serde_json::Value> {
    let method = message.get("method").and_then(|value| value.as_str()).unwrap_or("");
    let id = message.get("id").cloned()?;

    match method {
        "initialize" => Some(ok(
            &id,
            serde_json::json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "lightr-kb", "version": env!("CARGO_PKG_VERSION") }
            }),
        )),
        "tools/list" => Some(ok(
            &id,
            serde_json::json!({ "tools": tool_defs(args.write_tools) }),
        )),
        "tools/call" => {
            let params = message.get("params").cloned().unwrap_or(serde_json::Value::Null);
            let name = params.get("name").and_then(|value| value.as_str()).unwrap_or("");
            let allowed = matches!(
                name,
                "kb_read_source"
                    | "kb_read_page"
                    | "kb_search"
                    | "kb_filter_by_tags"
                    | "kb_list_available_tags"
            ) || (args.write_tools && name == "kb_write_page");
            if !allowed {
                return Some(err(&id, -32602, &format!("unknown tool: {name}")));
            }
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| serde_json::json!({}));
            match call_via_socket(args, name, &arguments) {
                Ok(result) => Some(ok(&id, result)),
                Err(error) => Some(ok(
                    &id,
                    serde_json::json!({
                        "content": [{ "type": "text", "text": format!("知识库工具调用失败：{error}") }],
                        "isError": true
                    }),
                )),
            }
        }
        _ => Some(err(&id, -32601, &format!("method not found: {method}"))),
    }
}

fn call_via_socket(
    args: &Args,
    kind: &str,
    arguments: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut stream = TcpStream::connect(&args.socket)
        .map_err(|error| format!("连接主进程失败（{}）：{error}", args.socket))?;
    let request = serde_json::json!({
        "kind": kind,
        "token": args.token,
        "connId": args.conn_id,
        "arguments": arguments
    });
    let mut line = serde_json::to_string(&request).map_err(|error| error.to_string())?;
    line.push('\n');
    stream
        .write_all(line.as_bytes())
        .map_err(|error| format!("发送失败：{error}"))?;
    stream.flush().ok();

    let mut reader = BufReader::new(stream);
    let mut response_line = String::new();
    reader
        .read_line(&mut response_line)
        .map_err(|error| format!("读应答失败：{error}"))?;
    if response_line.trim().is_empty() {
        return Err("主进程未返回（连接关闭）".to_string());
    }
    let response: serde_json::Value = serde_json::from_str(response_line.trim())
        .map_err(|error| format!("应答解析失败：{error}"))?;

    let ok = response
        .get("ok")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    if !ok {
        return Err(response
            .get("error")
            .and_then(|value| value.as_str())
            .unwrap_or("unknown")
            .to_string());
    }
    Ok(response
        .get("result")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({})))
}

fn tool_defs(write_tools: bool) -> Vec<serde_json::Value> {
    let mut tools = Vec::new();
    if write_tools {
        tools.push(serde_json::json!({
            "name": "kb_write_page",
            "description": "Create or update a single wiki page in the local knowledge base. This is the ONLY way to write wiki pages: it enforces the closed frontmatter schema, assigns a stable page id, and upserts by id or by (source_hash, source_path). Do not hand-write wiki .md files with the generic write tool.\n\nProvide `id` to update an existing page in place (keeps id + created_at). Omit `id` to create a new page. `path` is relative to wiki/ and should be organized by topic/semantics, not by the raws layout. Cross-page links go in `body` as [[page-id]]. raw ↔ wiki is 1:1.",
            "inputSchema": {
                "type": "object",
                "required": ["path", "source", "source_path", "source_hash", "title", "body"],
                "properties": {
                    "path": { "type": "string", "description": "Target wiki page path relative to wiki/, e.g. \"产品/计费.md\". Organized by topic, not by raws layout." },
                    "source": { "type": "string", "description": "Source grouping name (the raws/<source>/ folder this page derives from)." },
                    "source_path": { "type": "string", "description": "Original raw file path relative to raws/, e.g. \"default_kb/手册/api.md\"." },
                    "source_hash": { "type": "string", "description": "Content hash of the source raw file (the page's primary identity)." },
                    "tags": { "type": "array", "items": { "type": "string" }, "maxItems": 5, "description": "Flat tags, at most 5. Reuse existing tags from kb_list_available_tags. Chinese for concepts/domains; keep only proper nouns/tech stack in original form. No version numbers, function names, or one-off proper nouns." },
                    "title": { "type": "string", "description": "Page title." },
                    "summary": { "type": "string", "description": "One-line summary surfaced in indexes navigation." },
                    "body": { "type": "string", "description": "Page body markdown (without frontmatter). Cross-page links go here as [[page-id]]." },
                    "id": { "type": "string", "description": "Existing page id to update in place (preserves id + created_at). Omit to create a new page." }
                }
            }
        }));
    }
    tools.push(serde_json::json!({
        "name": "kb_read_source",
        "description": "Read the text of an original source file from the knowledge base (relative to raws/). Use this for PDF and Office/OpenDocument/RTF/EPUB/CSV documents: the host extracts the PDF text layer or converts Office documents to Markdown server-side, so it works even when the model cannot accept those formats. Text is returned in character slices; use offset/length to continue. Scanned PDFs and images without a text layer return an error (no OCR in this version) — in that case create a metadata-only wiki page.",
        "inputSchema": {
            "type": "object",
            "required": ["source_path"],
            "properties": {
                "source_path": { "type": "string", "description": "Original file path relative to raws/, e.g. \"default_kb/手册.pdf\"." },
                "offset": { "type": "integer", "minimum": 0, "description": "Starting character offset (default 0)." },
                "length": { "type": "integer", "minimum": 1, "maximum": 50000, "description": "Maximum characters to return (default 20000, max 50000)." }
            }
        }
    }));
    tools.push(serde_json::json!({
        "name": "kb_read_page",
        "description": "Read one wiki page (path relative to wiki/, e.g. \"产品/计费.md\"), including its frontmatter. Text is returned in character slices; use offset/length to page through long pages instead of reading them whole. Check `has_more` before continuing.",
        "inputSchema": {
            "type": "object",
            "required": ["path"],
            "properties": {
                "path": { "type": "string", "description": "Wiki page path relative to wiki/, with .md extension." },
                "offset": { "type": "integer", "minimum": 0, "description": "Starting character offset (default 0)." },
                "length": { "type": "integer", "minimum": 1, "maximum": 50000, "description": "Maximum characters to return (default 20000, max 50000)." }
            }
        }
    }));
    tools.push(serde_json::json!({
        "name": "kb_search",
        "description": "Full-text search over wiki page content (case-insensitive by default). Returns `absolute-path:line — text` for each hit, paged with limit/offset. Use this when you know a keyword but not the tags, or when the knowledge base has many pages; then call kb_read_page to read the whole page.",
        "inputSchema": {
            "type": "object",
            "required": ["query"],
            "properties": {
                "query": { "type": "string", "description": "Substring to look for, e.g. \"refresh token\"." },
                "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "Maximum hits to return (default 20)." },
                "offset": { "type": "integer", "minimum": 0, "description": "Hits to skip, for paging (default 0)." },
                "case_sensitive": { "type": "boolean", "description": "Match case exactly (default false)." }
            }
        }
    }));
    tools.push(serde_json::json!({
        "name": "kb_filter_by_tags",
        "description": "Filter knowledge base wiki pages by tags using set algebra. all = must contain ALL (AND); any = must contain AT LEAST ONE (OR); none = must contain NONE (NOT). The three clauses combine with AND. Orphaned pages are excluded. Returns each matched page's id, absolute path, title and summary so you can read it directly; results are paged with limit/offset, and the total matched count is reported. This is a shortcut, not the only retrieval path: also use kb_search for full text, read indexes/INDEX.md, or follow [[page-id]] links.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "all": { "type": "array", "items": { "type": "string" }, "description": "Intersection: page must contain ALL of these tags." },
                "any": { "type": "array", "items": { "type": "string" }, "description": "Union: page must contain AT LEAST ONE of these tags." },
                "none": { "type": "array", "items": { "type": "string" }, "description": "Complement: page must contain NONE of these tags." },
                "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "Maximum pages to list (default 20)." },
                "offset": { "type": "integer", "minimum": 0, "description": "Pages to skip, for paging (default 0)." }
            }
        }
    }));
    tools.push(serde_json::json!({
        "name": "kb_list_available_tags",
        "description": "List all tags in the knowledge base with page counts, sorted by count descending. Call this before kb_filter_by_tags to learn the real tag vocabulary.",
        "inputSchema": { "type": "object", "properties": {} }
    }));
    tools
}

fn ok(id: &serde_json::Value, result: serde_json::Value) -> serde_json::Value {
    serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn err(id: &serde_json::Value, code: i64, message: &str) -> serde_json::Value {
    serde_json::json!({
        "jsonrpc": "2.0", "id": id,
        "error": { "code": code, "message": message }
    })
}
