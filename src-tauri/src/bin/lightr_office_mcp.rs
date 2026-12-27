//! `lightr-office-mcp` — 伴生 stdio MCP server（Office 文档工具）。
//!
//! 只暴露两个 POC 工具：`office_get_document` / `office_apply_ops`。
//! 本进程只做 MCP 握手 + 回环 socket 透传，不依赖主 crate 类型（std-only）。
//!
//! 用法（由主进程注入 `session/new.mcpServers` 的 args）：
//!   lightr-office-mcp --socket 127.0.0.1:<port> --token <secret> --conn-id <connId>

// `office_apply_ops` 的 JSON schema 已经很大，默认递归上限不够宏展开。
#![recursion_limit = "512"]

use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(args) => args,
        Err(error) => {
            eprintln!("lightr-office-mcp: {error}");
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
}

fn parse_args() -> Result<Args, String> {
    let mut socket = None;
    let mut token = None;
    let mut conn_id = None;
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--socket" => socket = iter.next(),
            "--token" => token = iter.next(),
            "--conn-id" => conn_id = iter.next(),
            _ => {}
        }
    }
    Ok(Args {
        socket: socket.ok_or("missing --socket")?,
        token: token.ok_or("missing --token")?,
        conn_id: conn_id.ok_or("missing --conn-id")?,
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
                "serverInfo": { "name": "lightr-office", "version": env!("CARGO_PKG_VERSION") }
            }),
        )),
        "tools/list" => Some(ok(&id, serde_json::json!({ "tools": tool_defs() }))),
        "tools/call" => {
            let params = message.get("params").cloned().unwrap_or(serde_json::Value::Null);
            let name = params.get("name").and_then(|value| value.as_str()).unwrap_or("");
            if !matches!(
                name,
                "office_get_document"
                    | "office_apply_ops"
                    | "slide_get"
                    | "slide_apply_ops"
                    | "slide_apply_pages"
                    | "sheet_get_values"
                    | "sheet_apply_cells"
            ) {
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
                        "content": [{ "type": "text", "text": format!("Office 工具调用失败：{error}") }],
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

fn tool_defs() -> Vec<serde_json::Value> {
    vec![
        serde_json::json!({
            "name": "office_get_document",
            "description": "Read the open Office document in compact form: { docId, title, blockCount, charCount, range, blocks: [{index,type,text,level?,rows?,cols?}], outline, truncated }. Call this before editing so you know block indexes and existing text. Returns at most 40 blocks / 8000 chars by default; pass {from,count} to page through longer documents. Use office_apply_ops to write back (index = block index here).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "from": { "type": "integer", "minimum": 0, "description": "Start block index (default 0)." },
                    "count": { "type": "integer", "minimum": 1, "maximum": 200, "description": "Max blocks to return (default 40)." },
                    "maxChars": { "type": "integer", "minimum": 200, "maximum": 60000, "description": "Char budget for block text (default 8000)." },
                    "query": { "type": "string", "description": "Only return blocks whose text contains this string (case-insensitive)." }
                }
            }
        }),
        serde_json::json!({
            "name": "office_apply_ops",
            "description": "Apply structured edit operations to the currently open Office document. Use block indexes from office_get_document (blocks carry a `format` summary). Paragraphs: replace_paragraph/insert_paragraph/append_paragraph accept text or runs [{text,bold?,italic?,underline?,strike?,color?,highlight?,href?}]; delete_block {index}; move_block {from,to}; insert_page_break {index?}; set_list {from,to,type:bullet|ordered|none}. Formatting: set_block_format {index,fontFamily?,fontSize?,bold?,italic?,underline?,strike?,highlight?,superscript?,subscript?,color?,textAlign?,lineHeight?,indent?,firstLineIndent?}. Links: set_link {index,find,href,all?}, remove_link {index,find?}. Images: insert_image {image:{src|dataUrl,alt?,width?,height?},index?}, delete_image {index}, resize_image {index,width?,height?}. Tables: insert_table, set_table_style, set_table_cell_style, insert/delete row/column, set_table_cell_align, set_table_column_widths, set_table_header_row. Also replace_text, replace_document, set_title. Returns a compact summary.",
            "inputSchema": {
                "type": "object",
                "required": ["ops"],
                "properties": {
                    "ops": {
                        "type": "array",
                        "description": "Ordered list of edit operations.",
                        "items": {
                            "type": "object",
                            "required": ["op"],
                            "properties": {
                                "op": { "type": "string", "enum": ["replace_paragraph", "insert_paragraph", "append_paragraph", "insert_table", "replace_text", "replace_document", "set_title", "set_block_format", "set_table_style", "set_table_cell_style", "delete_block", "move_block", "insert_table_row", "delete_table_row", "insert_table_column", "delete_table_column", "set_table_cell_align", "set_table_column_widths", "set_table_header_row", "merge_table_cells", "split_table_cell", "insert_image", "delete_image", "resize_image", "set_image_align", "set_image_wrap", "set_link", "remove_link", "set_list", "insert_page_break", "set_page_setup", "set_header_text", "set_footer_text", "set_part_text", "set_note_text", "accept_revisions", "reject_revisions", "clear_source_ops"] },
                                "headers": { "type": "array", "minItems": 1, "items": { "type": "string" }, "description": "Required for insert_table. Non-empty column names." },
                                "rows": { "type": "array", "minItems": 1, "items": { "type": "array", "items": { "type": "string" } }, "description": "Required for insert_table. Data rows only, one string per column." },
                                "index": { "type": "integer", "minimum": 0 },
                                "text": { "type": "string" },
                                "level": { "type": "integer", "minimum": 1, "maximum": 3 },
                                "find": { "type": "string" },
                                "replace": { "type": "string" },
                                "all": { "type": "boolean" },
                                "title": { "type": "string" },
                                "content": { "type": "object" },
                                "row": { "type": "integer", "minimum": 0 },
                                "col": { "type": "integer", "minimum": 0 },
                                "from": { "type": "integer", "minimum": 0, "description": "move_block: source block index." },
                                "to": { "type": "integer", "minimum": 0, "description": "move_block: target block index after removal." },
                                "position": { "type": "string", "enum": ["before", "after"], "description": "Row/column insert position (default after)." },
                                "align": { "type": "string", "enum": ["left", "center", "right", "justify"], "description": "set_table_cell_align: cell alignment; also accepted as textAlign for set_block_format." },
                                "widths": { "type": "array", "items": { "type": ["integer", "null"] }, "description": "set_table_column_widths: pixel widths per column (null keeps)." },
                                "enabled": { "type": "boolean", "description": "set_table_header_row: true converts the first row to header cells." },
                                "zebra": { "type": "boolean", "description": "set_table_style: stripe every other data row (default true)." },
                                "fill": { "type": "string", "description": "set_table_style / set_table_cell_style: RRGGBB background (omit or empty to clear)." },
                                "headerFill": { "type": "string", "description": "set_table_style: RRGGBB background for the header row." },
                                "clear": { "type": "boolean", "description": "set_table_style: true removes all cell fills." },
                                "wrap": { "type": "string", "enum": ["none", "left", "right"], "description": "set_image_wrap: float the image so text wraps around it." },
                                "italic": { "type": "boolean" },
                                "underline": { "type": "boolean" },
                                "strike": { "type": "boolean" },
                                "highlight": { "type": "string", "description": "Highlight color (RRGGBB); empty string removes highlight." },
                                "superscript": { "type": "boolean" },
                                "subscript": { "type": "boolean" },
                                "lineHeight": { "type": "string", "description": "e.g. \"1.5\" or \"18pt\"." },
                                "indent": { "type": "integer", "minimum": 0, "maximum": 8, "description": "Paragraph indent level (2em each)." },
                                "firstLineIndent": { "type": "number", "minimum": 0, "description": "First-line indent in em." },
                                "runs": { "type": "array", "description": "insert/replace_paragraph: rich text runs.", "items": { "type": "object", "required": ["text"], "properties": { "text": { "type": "string" }, "bold": { "type": "boolean" }, "italic": { "type": "boolean" }, "underline": { "type": "boolean" }, "strike": { "type": "boolean" }, "color": { "type": "string" }, "highlight": { "type": "string" }, "href": { "type": "string" } } } },
                                "image": { "type": "object", "description": "insert_image: {src|dataUrl, alt?, width?, height?, align?, wrap?}.", "properties": { "src": { "type": "string" }, "dataUrl": { "type": "string" }, "alt": { "type": "string" }, "width": { "type": "integer" }, "height": { "type": "integer" }, "align": { "type": "string", "enum": ["left", "center", "right"] }, "wrap": { "type": "string", "enum": ["none", "left", "right"] } } },
                                "src": { "type": "string" },
                                "href": { "type": "string", "description": "set_link: target URL." },
                                "type": { "type": "string", "enum": ["bullet", "ordered", "none"], "description": "set_list: list type (none unwraps an existing list)." },
                                "widthTwips": { "type": "integer", "description": "set_page_setup: page width in twips (A4 = 11906)." },
                                "heightTwips": { "type": "integer", "description": "set_page_setup: page height in twips (A4 = 16838)." },
                                "marginTop": { "type": "integer", "description": "set_page_setup: margins in twips." },
                                "marginRight": { "type": "integer" },
                                "marginBottom": { "type": "integer" },
                                "marginLeft": { "type": "integer" },
                                "orientation": { "type": "string", "enum": ["portrait", "landscape"] },
                                "part": { "type": "string", "description": "set_part_text: word/headerN.xml or word/footerN.xml." },
                                "noteKind": { "type": "string", "enum": ["footnote", "endnote", "comment"], "description": "set_note_text: which docx note part to patch." },
                                "noteId": { "type": "string", "description": "set_note_text: Word note/comment id." }
                            }
                        }
                    }
                }
            }
        }),
        serde_json::json!({
            "name": "slide_get",
            "description": "Read the current slide deck JSON: { deckId, slides: [{ id, title, elements, design? }], activeSlideId, updatedAt, revision, design?, pendingDesignRequests? }. Call this before editing so you know slideIndex, stable slide id, elementIndex, revision and updatedAt.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        serde_json::json!({
            "name": "slide_apply_ops",
            "description": "Apply structured edit operations to the current slide deck. Use slideIndex/elementIndex from slide_get (0-based). Ops: set_active_slide {index}, set_slide_text {slideIndex,elementIndex,text}, set_slide_element {slideIndex,elementIndex,patch:{text?,fontSize?,fill?,x?,y?,width?}}, add_text {slideIndex,text,x?,y?,width?,fontSize?,fill?}, delete_text {slideIndex,elementIndex}, add_slide {title?,instruction?,index?,operationId?}, delete_slide {slideIndex}, replace_deck {slides,activeSlideId?}. add_slide WITHOUT blank:true delegates to the visual creation outline flow (does NOT create a page immediately; returns delegated:true with status awaiting_outline_confirmation — never repeat add_slide or add_text for those uncreated pages). Pass blank:true ONLY when the user explicitly asks for a blank slide. Do not mix non-blank add_slide with other ops. Precise text edits use set_slide_text/set_slide_element directly. Image ops require a single op per call with slideIndex, slideId, expectedUpdatedAt from slide_get.updatedAt. Only reuse sourceImageId from the same deck. add_slide_image {sourceImageId,x,y,width,height} fits into a box on a 960x540 canvas, replace_slide_image {imageId,sourceImageId}, delete_slide_image {imageId}. Never use replace_deck for image or single-page edits. Returns updated deck JSON or delegation status.",
            "inputSchema": {
                "type": "object",
                "required": ["ops"],
                "properties": {
                    "ops": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["op"],
                            "properties": {
                                "op": { "type": "string", "enum": ["set_active_slide", "set_slide_text", "set_slide_element", "add_text", "delete_text", "add_slide", "delete_slide", "replace_deck", "add_slide_image", "replace_slide_image", "delete_slide_image"] },
                                "slideId": { "type": "string" },
                                "expectedUpdatedAt": { "type": "integer" },
                                "imageId": { "type": "string" },
                                "sourceImageId": { "type": "string" },
                                "height": { "type": "number" },
                                "index": { "type": "integer", "minimum": 0 },
                                "slideIndex": { "type": "integer", "minimum": 0 },
                                "elementIndex": { "type": "integer", "minimum": 0 },
                                "text": { "type": "string" },
                                "title": { "type": "string" },
                                "instruction": { "type": "string", "description": "add_slide: what the new page should communicate (passed to creation outline planner)." },
                                "operationId": { "type": "string", "description": "Stable idempotency key for retries (full UUID recommended)." },
                                "blank": { "type": "boolean", "description": "Set true ONLY when the user explicitly requests an empty blank slide." },
                                "explicitBlank": { "type": "boolean" },
                                "afterSlideId": { "type": "string", "description": "add_slide: optional anchor page ID after which the new page should be inserted." },
                                "x": { "type": "number" },
                                "y": { "type": "number" },
                                "width": { "type": "number" },
                                "fontSize": { "type": "integer" },
                                "fill": { "type": "string" },
                                "patch": { "type": "object" },
                                "slides": { "type": "array" },
                                "activeSlideId": { "type": "string" }
                            }
                        }
                    }
                }
            }
        }),
        serde_json::json!({
            "name": "slide_apply_pages",
            "description": "Atomically append, insert or replace fully-authored slide pages with operationId idempotency, expectedRevision version check, stable neighbor IDs and conflict-preserving undo. Modes: append {mode:'append',pages,operationId,expectedRevision?,beforeSlideId?}, insert {mode:'insert',pages:[onePage],operationId,beforeSlideId?:string|null,afterSlideId?:string|null} (beforeSlideId=null means start of deck; explicit null boundary is checked), replace {mode:'replace',pages:[pageWithSameIdAsTarget],targetSlideId,operationId,expectedPage?}. Non-target pages and manual edits on them are preserved. Prefer delegating new-page creation via slide_apply_ops add_slide so the panel plans visual design.",
            "inputSchema": {
                "type": "object",
                "required": ["mode", "operationId", "pages"],
                "properties": {
                    "mode": { "type": "string", "enum": ["append", "insert", "replace"] },
                    "operationId": { "type": "string", "minLength": 1, "maxLength": 128 },
                    "pages": { "type": "array", "minItems": 1, "maxItems": 20, "items": { "type": "object" } },
                    "targetSlideId": { "type": "string" },
                    "beforeSlideId": { "type": ["string", "null"] },
                    "afterSlideId": { "type": ["string", "null"] },
                    "expectedRevision": { "type": "integer", "minimum": 0 },
                    "expectedPage": { "type": "object" },
                    "activate": { "type": "boolean" }
                }
            }
        }),
        serde_json::json!({
            "name": "sheet_get_values",
            "description": "Read the current worksheet JSON: { sheetId, sheetName, values: [[...]] } where row/col are 0-based. Call this before editing so you know cell positions.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        serde_json::json!({
            "name": "sheet_apply_cells",
            "description": "Apply structured cell operations to the current worksheet. Ops: set_cell {row,col,value}, set_range {startRow,startCol,values}, append_row {values}, replace_values {values}, clear_range {startRow,startCol,endRow,endCol}. Returns the updated sheet JSON.",
            "inputSchema": {
                "type": "object",
                "required": ["ops"],
                "properties": {
                    "ops": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["op"],
                            "properties": {
                                "op": { "type": "string", "enum": ["set_cell", "set_range", "append_row", "replace_values", "clear_range"] },
                                "row": { "type": "integer", "minimum": 0 },
                                "col": { "type": "integer", "minimum": 0 },
                                "value": {},
                                "startRow": { "type": "integer", "minimum": 0 },
                                "startCol": { "type": "integer", "minimum": 0 },
                                "endRow": { "type": "integer", "minimum": 0 },
                                "endCol": { "type": "integer", "minimum": 0 },
                                "values": { "type": "array" }
                            }
                        }
                    }
                }
            }
        }),
    ]
}

fn ok(id: &serde_json::Value, result: serde_json::Value) -> serde_json::Value {
    serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn err(id: &serde_json::Value, code: i64, message: &str) -> serde_json::Value {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    })
}
