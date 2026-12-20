//! Office 文档注册表与结构化编辑 ops。
//!
//! 边界：
//! - 这里只保存当前打开的 Tiptap JSON 文档，不做 OOXML / docx 转换；
//! - 前端负责编辑器渲染与草稿；Agent 通过 lightr-office MCP 读写同一份 JSON；
//! - 文档 ops 按顶层块定位，表格作为单个可编辑块插入。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

/// 前端与 MCP 共享的文档快照（camelCase 直接对应 TS）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeDocumentState {
    pub doc_id: String,
    pub title: String,
    pub content: Value,
    pub updated_at: u64,
}

/// 幻灯片 deck 快照：slides 为前端 SlidePage[] 的 JSON。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideDeckState {
    pub deck_id: String,
    pub slides: Value,
    pub active_slide_id: String,
    pub updated_at: u64,
}

/// 活动工作表快照：values 为二维 JSON 数组。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetState {
    pub sheet_id: String,
    pub sheet_name: String,
    pub values: Value,
    pub updated_at: u64,
}

static DOCS: OnceLock<Mutex<HashMap<String, OfficeDocumentState>>> = OnceLock::new();
static ACTIVE_DOC: OnceLock<Mutex<Option<String>>> = OnceLock::new();
static SLIDES: OnceLock<Mutex<HashMap<String, SlideDeckState>>> = OnceLock::new();
static ACTIVE_SLIDES: OnceLock<Mutex<Option<String>>> = OnceLock::new();
static SHEETS: OnceLock<Mutex<HashMap<String, SheetState>>> = OnceLock::new();
static ACTIVE_SHEET: OnceLock<Mutex<Option<String>>> = OnceLock::new();
static HISTORY: OnceLock<Mutex<HashMap<String, Vec<Value>>>> = OnceLock::new();
const HISTORY_LIMIT: usize = 20;

fn docs() -> &'static Mutex<HashMap<String, OfficeDocumentState>> {
    DOCS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn active_doc() -> &'static Mutex<Option<String>> {
    ACTIVE_DOC.get_or_init(|| Mutex::new(None))
}

fn slide_decks() -> &'static Mutex<HashMap<String, SlideDeckState>> {
    SLIDES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn active_slide_deck() -> &'static Mutex<Option<String>> {
    ACTIVE_SLIDES.get_or_init(|| Mutex::new(None))
}

fn sheets() -> &'static Mutex<HashMap<String, SheetState>> {
    SHEETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn active_sheet() -> &'static Mutex<Option<String>> {
    ACTIVE_SHEET.get_or_init(|| Mutex::new(None))
}

fn history() -> &'static Mutex<HashMap<String, Vec<Value>>> {
    HISTORY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn history_key(kind: &str, id: &str) -> String {
    format!("{kind}:{id}")
}

fn push_history(key: String, value: Value) {
    let mut map = history()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let entry = map.entry(key).or_default();
    entry.push(value);
    if entry.len() > HISTORY_LIMIT {
        entry.remove(0);
    }
}

fn pop_history(key: &str) -> Option<Value> {
    let mut map = history()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    map.get_mut(key).and_then(Vec::pop)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn active_doc_id() -> Option<String> {
    active_doc()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

fn set_active_doc(doc_id: &str) {
    *active_doc()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(doc_id.to_string());
}

/// 是否有 Office 窗口注册了当前文档（用于决定是否给 Lightr Agent 注入 office MCP）。
pub fn has_active_document() -> bool {
    active_doc_id().is_some()
}

fn state_for(doc_id: &str) -> Option<OfficeDocumentState> {
    docs()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(doc_id)
        .cloned()
}

fn active_state() -> Option<OfficeDocumentState> {
    let doc_id = active_doc_id()?;
    state_for(&doc_id)
}

fn active_slide_deck_id() -> Option<String> {
    active_slide_deck()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

fn set_active_slide_deck(deck_id: &str) {
    *active_slide_deck()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(deck_id.to_string());
}

/// 是否有演示文稿注册（用于给 Lightr Agent 注入 office MCP）。
pub fn has_active_slide_deck() -> bool {
    active_slide_deck_id().is_some()
}

fn slide_state_for(deck_id: &str) -> Option<SlideDeckState> {
    slide_decks()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(deck_id)
        .cloned()
}

fn active_slide_state() -> Option<SlideDeckState> {
    let deck_id = active_slide_deck_id()?;
    slide_state_for(&deck_id)
}

fn slide_at_mut<'a>(state: &'a mut SlideDeckState, index: usize) -> Result<&'a mut Value, String> {
    state
        .slides
        .as_array_mut()
        .ok_or_else(|| "slides 必须是数组".to_string())?
        .get_mut(index)
        .ok_or_else(|| format!("slideIndex 越界：{index}"))
}

fn slide_id_at(state: &SlideDeckState, index: usize) -> Result<String, String> {
    state
        .slides
        .as_array()
        .and_then(|slides| slides.get(index))
        .and_then(|slide| slide.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("slideIndex 越界或缺少 id：{index}"))
}

fn apply_slide_ops(state: &mut SlideDeckState, ops: &[Value]) -> Result<Vec<String>, String> {
    let mut summaries = Vec::new();
    for op in ops {
        let kind = op
            .get("op")
            .and_then(Value::as_str)
            .ok_or_else(|| "slide op 缺少 op 字段".to_string())?;
        match kind {
            "set_active_slide" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_active_slide 缺少 index".to_string())?
                    as usize;
                state.active_slide_id = slide_id_at(state, index)?;
                summaries.push(format!("已切换到第 {index} 页"));
            }
            "set_slide_text" => {
                let slide_index = op
                    .get("slideIndex")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_slide_text 缺少 slideIndex".to_string())?
                    as usize;
                let element_index = op
                    .get("elementIndex")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_slide_text 缺少 elementIndex".to_string())?
                    as usize;
                let text = op
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "set_slide_text 缺少 text".to_string())?;
                let slide = slide_at_mut(state, slide_index)?;
                let element = slide
                    .get_mut("elements")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| "slide.elements 必须是数组".to_string())?
                    .get_mut(element_index)
                    .ok_or_else(|| format!("elementIndex 越界：{element_index}"))?;
                element["text"] = Value::String(text.to_string());
                summaries.push(format!(
                    "已修改第 {slide_index} 页第 {element_index} 个文本"
                ));
            }
            "set_slide_element" => {
                let slide_index = op
                    .get("slideIndex")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_slide_element 缺少 slideIndex".to_string())?
                    as usize;
                let element_index = op
                    .get("elementIndex")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_slide_element 缺少 elementIndex".to_string())?
                    as usize;
                let patch = op
                    .get("patch")
                    .and_then(Value::as_object)
                    .ok_or_else(|| "set_slide_element 缺少 patch".to_string())?;
                let slide = slide_at_mut(state, slide_index)?;
                let element = slide
                    .get_mut("elements")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| "slide.elements 必须是数组".to_string())?
                    .get_mut(element_index)
                    .ok_or_else(|| format!("elementIndex 越界：{element_index}"))?;
                for key in ["text", "fontSize", "fill", "x", "y", "width"] {
                    if let Some(value) = patch.get(key) {
                        element[key] = value.clone();
                    }
                }
                summaries.push(format!(
                    "已更新第 {slide_index} 页第 {element_index} 个元素"
                ));
            }
            "add_text" => {
                let slide_index = op
                    .get("slideIndex")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "add_text 缺少 slideIndex".to_string())?
                    as usize;
                let text = op
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "add_text 缺少 text".to_string())?;
                let slide = slide_at_mut(state, slide_index)?;
                let elements = slide
                    .get_mut("elements")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| "slide.elements 必须是数组".to_string())?;
                let id = format!("slide-text-{}-{}", now_ms(), elements.len());
                elements.push(json!({
                    "id": id,
                    "x": op.get("x").cloned().unwrap_or(json!(60)),
                    "y": op.get("y").cloned().unwrap_or(json!(140)),
                    "width": op.get("width").cloned().unwrap_or(json!(420)),
                    "text": text,
                    "fontSize": op.get("fontSize").cloned().unwrap_or(json!(20)),
                    "fill": op.get("fill").cloned().unwrap_or(json!("#171717"))
                }));
                summaries.push(format!("已添加文本到第 {slide_index} 页"));
            }
            "delete_text" => {
                let slide_index = op
                    .get("slideIndex")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "delete_text 缺少 slideIndex".to_string())?
                    as usize;
                let element_index = op
                    .get("elementIndex")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "delete_text 缺少 elementIndex".to_string())?
                    as usize;
                let slide = slide_at_mut(state, slide_index)?;
                let elements = slide
                    .get_mut("elements")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| "slide.elements 必须是数组".to_string())?;
                if element_index >= elements.len() {
                    return Err(format!("elementIndex 越界：{element_index}"));
                }
                elements.remove(element_index);
                summaries.push(format!(
                    "已删除第 {slide_index} 页第 {element_index} 个文本"
                ));
            }
            "add_slide" => {
                let title = op
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| "新幻灯片".to_string());
                let slides = state
                    .slides
                    .as_array_mut()
                    .ok_or_else(|| "slides 必须是数组".to_string())?;
                let id = format!("slide-{}-{}", now_ms(), slides.len());
                slides.push(json!({ "id": id, "title": title, "elements": [] }));
                state.active_slide_id = id;
                summaries.push("已新增幻灯片".to_string());
            }
            "delete_slide" => {
                let slide_index = op
                    .get("slideIndex")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "delete_slide 缺少 slideIndex".to_string())?
                    as usize;
                let slides = state
                    .slides
                    .as_array_mut()
                    .ok_or_else(|| "slides 必须是数组".to_string())?;
                if slides.len() <= 1 {
                    return Err("至少保留 1 页幻灯片".to_string());
                }
                if slide_index >= slides.len() {
                    return Err(format!("slideIndex 越界：{slide_index}"));
                }
                slides.remove(slide_index);
                let next_index = slide_index.min(slides.len() - 1);
                state.active_slide_id = slides[next_index]["id"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                summaries.push(format!("已删除第 {slide_index} 页"));
            }
            "replace_deck" => {
                let slides = op
                    .get("slides")
                    .cloned()
                    .ok_or_else(|| "replace_deck 缺少 slides".to_string())?;
                if !slides.is_array() {
                    return Err("replace_deck.slides 必须是数组".to_string());
                }
                state.slides = slides;
                state.active_slide_id = op
                    .get("activeSlideId")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| {
                        state
                            .slides
                            .as_array()
                            .and_then(|slides| slides.first())
                            .and_then(|slide| slide.get("id"))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    })
                    .unwrap_or_default();
                summaries.push("已替换整个 deck".to_string());
            }
            other => return Err(format!("不支持的 slide op：{other}")),
        }
    }
    state.updated_at = now_ms();
    Ok(summaries)
}

fn apply_slide_ops_and_emit(
    app: &AppHandle,
    deck_id: Option<String>,
    ops: &Value,
) -> Result<SlideDeckState, String> {
    let deck_id = deck_id
        .or_else(active_slide_deck_id)
        .ok_or_else(|| "没有打开的演示文稿".to_string())?;
    let ops = ops
        .as_array()
        .ok_or_else(|| "ops 必须是数组".to_string())?
        .clone();
    let mut state = slide_state_for(&deck_id).ok_or_else(|| format!("deck 不存在：{deck_id}"))?;
    let previous = state.clone();
    apply_slide_ops(&mut state, &ops)?;
    if let Ok(value) = serde_json::to_value(previous) {
        push_history(history_key("slide", &deck_id), value);
    }
    {
        let mut map = slide_decks()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(deck_id.clone(), state.clone());
    }
    set_active_slide_deck(&deck_id);
    let _ = app.emit("office://slides", &state);
    Ok(state)
}

// 只处理 AI 新写的顶层文本块。导入、恢复快照和列表/表格内部段落不走这里。
fn format_generated_block(node: &mut Value, first: bool) {
    let role = match node.get("type").and_then(Value::as_str) {
        Some("paragraph") => "body",
        Some("heading") => match node.pointer("/attrs/level").and_then(Value::as_u64) {
            Some(1)
                if first
                    && node.pointer("/attrs/academicRole").and_then(Value::as_str)
                        != Some("h1") =>
            {
                "title"
            }
            Some(1) => "h1",
            Some(2) => "h2",
            Some(3) => "h3",
            _ => return,
        },
        _ => return,
    };
    if node["attrs"].is_null() {
        node["attrs"] = json!({});
    }
    let Some(attrs) = node.get_mut("attrs").and_then(Value::as_object_mut) else {
        return;
    };
    attrs.insert("academicRole".into(), json!(role));
    let mut set_default = |key: &str, value: Value| {
        if attrs.get(key).is_none_or(Value::is_null) {
            attrs.insert(key.into(), value);
        }
    };
    if role == "body" {
        set_default("textAlign", json!("justify"));
        set_default("firstLineIndent", json!(2));
        set_default("lineHeight", json!("1.5"));
    } else if role == "title" {
        set_default("textAlign", json!("center"));
    }
}

fn paragraph_node(text: &str, level: Option<u64>) -> Value {
    let mut content = Vec::new();
    if !text.is_empty() {
        content.push(json!({ "type": "text", "text": text }));
    }
    match level {
        Some(level) => json!({
            "type": "heading",
            "attrs": { "level": level, "textAlign": null },
            "content": content
        }),
        None => json!({
            "type": "paragraph",
            "attrs": { "textAlign": null },
            "content": content
        }),
    }
}

fn table_node(op: &Value) -> Result<Value, String> {
    let headers = op["headers"]
        .as_array()
        .filter(|cells| !cells.is_empty())
        .ok_or("insert_table.headers 需要非空表头")?;
    let rows = op["rows"]
        .as_array()
        .filter(|rows| !rows.is_empty())
        .ok_or("insert_table.rows 需要至少一行数据")?;
    let mut content = Vec::with_capacity(rows.len() + 1);
    for (i, row) in std::iter::once(&op["headers"]).chain(rows).enumerate() {
        let values = row
            .as_array()
            .filter(|cells| cells.len() == headers.len())
            .ok_or_else(|| format!("insert_table 第 {i} 行列数与表头不一致"))?;
        let mut cells = Vec::with_capacity(values.len());
        for value in values {
            let text = value.as_str().ok_or("insert_table 单元格必须为字符串")?;
            if i == 0 && text.trim().is_empty() {
                return Err("insert_table 表头不能为空".into());
            }
            let mut paragraph = paragraph_node(text, None);
            paragraph["attrs"] = json!({
                "academicRole": "table", "lineHeight": "1.5",
                "textAlign": if i == 0 { "center" } else { "left" }
            });
            if i == 0 {
                paragraph["content"][0]["marks"] = json!([{"type":"bold"}]);
            }
            cells.push(json!({
                "type": if i == 0 { "tableHeader" } else { "tableCell" },
                "content": [paragraph]
            }));
        }
        content.push(json!({"type":"tableRow", "content": cells}));
    }
    Ok(json!({"type":"table", "content": content}))
}

/// 把块级格式同步到块内所有文本节点的 marks（导出 docx 依赖 run 级样式）。
fn apply_inline_style(
    node: &mut Value,
    font: Option<&str>,
    size: Option<&str>,
    bold: Option<bool>,
    color: Option<&str>,
) {
    if node.get("type").and_then(Value::as_str) == Some("text") {
        let marks = node
            .as_object_mut()
            .map(|object| object.entry("marks").or_insert_with(|| json!([])));
        if let Some(marks) = marks.and_then(Value::as_array_mut) {
            // textStyle 合并
            if font.is_some() || size.is_some() || color.is_some() {
                let position = marks.iter().position(|mark| {
                    mark.get("type").and_then(Value::as_str) == Some("textStyle")
                });
                let index = match position {
                    Some(index) => index,
                    None => {
                        marks.push(json!({ "type": "textStyle", "attrs": {} }));
                        marks.len() - 1
                    }
                };
                if let Some(attrs) = marks[index]
                    .get_mut("attrs")
                    .and_then(Value::as_object_mut)
                {
                    if let Some(font) = font {
                        attrs.insert("fontFamily".into(), Value::String(font.to_string()));
                    }
                    if let Some(size) = size {
                        attrs.insert("fontSize".into(), Value::String(size.to_string()));
                    }
                    if let Some(color) = color {
                        attrs.insert("color".into(), Value::String(color.to_string()));
                    }
                }
            }
            if let Some(bold) = bold {
                let position = marks
                    .iter()
                    .position(|mark| mark.get("type").and_then(Value::as_str) == Some("bold"));
                match (bold, position) {
                    (true, None) => marks.push(json!({ "type": "bold" })),
                    (false, Some(index)) => {
                        marks.remove(index);
                    }
                    _ => {}
                }
            }
        }
    }
    if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
        for child in children {
            apply_inline_style(child, font, size, bold, color);
        }
    }
}

fn replace_text_in_node(node: &mut Value, find: &str, replace: &str, all: bool, count: &mut usize) {
    if find.is_empty() {
        return;
    }
    if let Some(Value::String(text)) = node.get_mut("text") {
        if text.contains(find) {
            *text = text.replace(find, replace);
            *count += 1;
            if !all {
                return;
            }
        }
    }
    if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
        for child in children {
            replace_text_in_node(child, find, replace, all, count);
            if !all && *count > 0 {
                return;
            }
        }
    }
}

fn apply_ops(state: &mut OfficeDocumentState, ops: &[Value]) -> Result<Vec<String>, String> {
    let mut summaries = Vec::new();
    for op in ops {
        let kind = op
            .get("op")
            .and_then(Value::as_str)
            .ok_or_else(|| "op 缺少 op 字段".to_string())?;
        match kind {
            "set_title" => {
                let title = op
                    .get("title")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "set_title 缺少 title".to_string())?;
                state.title = title.to_string();
                summaries.push("已更新标题".to_string());
            }
            "replace_document" => {
                let mut content = op
                    .get("content")
                    .cloned()
                    .ok_or_else(|| "replace_document 缺少 content".to_string())?;
                if !content.is_object() {
                    return Err("replace_document.content 必须是 Tiptap JSON 对象".to_string());
                }
                if let Some(blocks) = content.get_mut("content").and_then(Value::as_array_mut) {
                    for (index, block) in blocks.iter_mut().enumerate() {
                        format_generated_block(block, index == 0);
                    }
                }
                state.content = content;
                summaries.push("已替换整篇文档".to_string());
            }
            "insert_table" => {
                let table = table_node(op)?;
                let blocks = state.content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let index = match op.get("index") {
                    None => blocks.len(),
                    Some(value) => value
                        .as_u64()
                        .filter(|i| *i <= blocks.len() as u64)
                        .ok_or("insert_table.index 超出文档范围")? as usize,
                };
                blocks.insert(index, table);
                summaries.push(format!("已插入表格（索引 {index}）"));
            }
            "append_paragraph" | "insert_paragraph" => {
                let text = op
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("{kind} 缺少 text"))?;
                let level = op.get("level").and_then(Value::as_u64);
                let mut node = paragraph_node(text, level);
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| "当前文档缺少 content 数组".to_string())?;
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .map(|value| value as usize)
                    .unwrap_or(children.len());
                let index = index.min(children.len());
                format_generated_block(&mut node, index == 0 && children.is_empty());
                children.insert(index, node);
                summaries.push(format!("已插入段落（索引 {index}）"));
            }
            "replace_paragraph" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "replace_paragraph 缺少 index".to_string())?
                    as usize;
                let text = op
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "replace_paragraph 缺少 text".to_string())?;
                let level = op.get("level").and_then(Value::as_u64);
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or_else(|| "当前文档缺少 content 数组".to_string())?;
                if index >= children.len() {
                    return Err(format!(
                        "replace_paragraph 索引越界：{index}（共 {} 个块）",
                        children.len()
                    ));
                }
                let previous = &children[index];
                let previous_level = previous.pointer("/attrs/level").and_then(Value::as_u64);
                let mut node = paragraph_node(text, level.or(previous_level));
                if previous["type"] == node["type"] && level.or(previous_level) == previous_level {
                    node["attrs"] = previous["attrs"].clone();
                }
                format_generated_block(&mut node, index == 0);
                children[index] = node;
                summaries.push(format!("已替换第 {index} 个块"));
            }
            "replace_text" => {
                let find = op
                    .get("find")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "replace_text 缺少 find".to_string())?;
                let replace = op
                    .get("replace")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "replace_text 缺少 replace".to_string())?;
                let all = op.get("all").and_then(Value::as_bool).unwrap_or(false);
                let mut count = 0;
                replace_text_in_node(&mut state.content, find, replace, all, &mut count);
                if count == 0 {
                    return Err(format!("未找到文本：{find}"));
                }
                summaries.push(format!("已替换 {count} 处文本"));
            }
            "set_table_style" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or("set_table_style 缺少 index（表格所在块下标）")? as usize;
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                if index >= blocks.len() {
                    return Err(format!(
                        "set_table_style 索引越界：{index}（共 {} 个块）",
                        blocks.len()
                    ));
                }
                let summary = apply_table_style(&mut blocks[index], op)?;
                summaries.push(summary);
            }
            "set_table_cell_style" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or("set_table_cell_style 缺少 index（表格所在块下标）")? as usize;
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                if index >= blocks.len() {
                    return Err(format!(
                        "set_table_cell_style 索引越界：{index}（共 {} 个块）",
                        blocks.len()
                    ));
                }
                let summary = apply_table_cell_style(&mut blocks[index], op)?;
                summaries.push(summary);
            }
            "set_block_format" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or("set_block_format 缺少 index")? as usize;
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                if index >= blocks.len() {
                    return Err(format!(
                        "set_block_format 索引越界：{index}（共 {} 个块）",
                        blocks.len()
                    ));
                }
                let block = &mut blocks[index];
                let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
                if block_type != "paragraph" && block_type != "heading" {
                    return Err(format!(
                        "set_block_format 只支持段落/标题（第 {index} 块是 {block_type}）"
                    ));
                }
                let font = op.get("fontFamily").and_then(Value::as_str);
                let size = op.get("fontSize").and_then(Value::as_str);
                let bold = op.get("bold").and_then(Value::as_bool);
                let color = op.get("color").and_then(Value::as_str);
                let align = op.get("textAlign").and_then(Value::as_str);
                if font.is_none()
                    && size.is_none()
                    && bold.is_none()
                    && color.is_none()
                    && align.is_none()
                {
                    return Err(
                        "set_block_format 至少需要 fontFamily/fontSize/bold/color/textAlign 之一"
                            .into(),
                    );
                }
                if let Some(attrs) = block.get_mut("attrs").and_then(Value::as_object_mut) {
                    if let Some(font) = font {
                        attrs.insert("fontFamily".into(), Value::String(font.to_string()));
                    }
                    if let Some(size) = size {
                        attrs.insert("fontSize".into(), Value::String(size.to_string()));
                    }
                    if let Some(align) = align {
                        attrs.insert("textAlign".into(), Value::String(align.to_string()));
                    }
                }
                // 同步 run 级样式，保证导出 docx 时字体/颜色落到 w:rFonts / w:color。
                apply_inline_style(block, font, size, bold, color);
                summaries.push(format!("已设置第 {index} 块格式"));
            }
            other => return Err(format!("不支持的 op：{other}")),
        }
    }
    state.updated_at = now_ms();
    Ok(summaries)
}

fn apply_ops_and_emit(
    app: &AppHandle,
    doc_id: Option<String>,
    ops: &Value,
) -> Result<(OfficeDocumentState, Vec<String>), String> {
    let doc_id = doc_id
        .or_else(active_doc_id)
        .ok_or_else(|| "没有打开的 Office 文档".to_string())?;
    let ops = ops
        .as_array()
        .ok_or_else(|| "ops 必须是数组".to_string())?
        .clone();
    let mut state = state_for(&doc_id).ok_or_else(|| format!("文档不存在：{doc_id}"))?;
    let previous = state.clone();
    let summaries = apply_ops(&mut state, &ops)?;
    if let Ok(value) = serde_json::to_value(previous) {
        push_history(history_key("doc", &doc_id), value);
    }
    {
        let mut map = docs()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(doc_id.clone(), state.clone());
    }
    set_active_doc(&doc_id);
    let _ = app.emit("office://document", &state);
    Ok((state, summaries))
}

#[tauri::command]
pub fn office_doc_register(
    doc_id: String,
    title: String,
    content: Value,
) -> Result<OfficeDocumentState, String> {
    if !content.is_object() {
        return Err("content 必须是 Tiptap JSON 对象".to_string());
    }
    let state = OfficeDocumentState {
        doc_id: doc_id.clone(),
        title,
        content,
        updated_at: now_ms(),
    };
    {
        let mut map = docs()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(doc_id.clone(), state.clone());
    }
    set_active_doc(&doc_id);
    Ok(state)
}

#[tauri::command]
pub fn office_doc_update(
    doc_id: String,
    title: String,
    content: Value,
) -> Result<OfficeDocumentState, String> {
    if !content.is_object() {
        return Err("content 必须是 Tiptap JSON 对象".to_string());
    }
    let state = OfficeDocumentState {
        doc_id: doc_id.clone(),
        title,
        content,
        updated_at: now_ms(),
    };
    {
        let mut map = docs()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(doc_id.clone(), state.clone());
    }
    set_active_doc(&doc_id);
    Ok(state)
}

#[tauri::command]
pub fn office_doc_active() -> Option<OfficeDocumentState> {
    active_state()
}

#[tauri::command]
pub fn office_doc_apply_ops(
    app: AppHandle,
    doc_id: Option<String>,
    ops: Value,
) -> Result<OfficeDocumentState, String> {
    apply_ops_and_emit(&app, doc_id, &ops).map(|(state, _)| state)
}

fn active_sheet_id() -> Option<String> {
    active_sheet()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

fn set_active_sheet(sheet_id: &str) {
    *active_sheet()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(sheet_id.to_string());
}

/// 是否有活动工作表注册（用于给 Lightr Agent 注入 office MCP）。
pub fn has_active_sheet() -> bool {
    active_sheet_id().is_some()
}

fn sheet_state_for(sheet_id: &str) -> Option<SheetState> {
    sheets()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(sheet_id)
        .cloned()
}

fn active_sheet_state() -> Option<SheetState> {
    let sheet_id = active_sheet_id()?;
    sheet_state_for(&sheet_id)
}

fn rows_from_value(value: &Value) -> Result<Vec<Vec<Value>>, String> {
    let rows = value
        .as_array()
        .ok_or_else(|| "values 必须是二维数组".to_string())?;
    rows.iter()
        .map(|row| {
            row.as_array()
                .cloned()
                .ok_or_else(|| "values 每行必须是数组".to_string())
        })
        .collect()
}

fn value_from_rows(rows: Vec<Vec<Value>>) -> Value {
    Value::Array(rows.into_iter().map(Value::Array).collect())
}

fn ensure_size(rows: &mut Vec<Vec<Value>>, row: usize, col: usize) {
    while rows.len() <= row {
        rows.push(Vec::new());
    }
    for current in rows.iter_mut() {
        while current.len() <= col {
            current.push(Value::Null);
        }
    }
}

fn apply_sheet_ops(state: &mut SheetState, ops: &[Value]) -> Result<Vec<String>, String> {
    let mut rows = rows_from_value(&state.values)?;
    let mut summaries = Vec::new();
    for op in ops {
        let kind = op
            .get("op")
            .and_then(Value::as_str)
            .ok_or_else(|| "sheet op 缺少 op 字段".to_string())?;
        match kind {
            "set_cell" => {
                let row = op
                    .get("row")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_cell 缺少 row".to_string())?
                    as usize;
                let col = op
                    .get("col")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_cell 缺少 col".to_string())?
                    as usize;
                let value = op.get("value").cloned().unwrap_or(Value::Null);
                ensure_size(&mut rows, row, col);
                rows[row][col] = value;
                summaries.push(format!("已设置单元格 ({row}, {col})"));
            }
            "set_range" => {
                let start_row = op
                    .get("startRow")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_range 缺少 startRow".to_string())?
                    as usize;
                let start_col = op
                    .get("startCol")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "set_range 缺少 startCol".to_string())?
                    as usize;
                let values = op
                    .get("values")
                    .ok_or_else(|| "set_range 缺少 values".to_string())
                    .and_then(rows_from_value)?;
                for (r, row_values) in values.iter().enumerate() {
                    for (c, value) in row_values.iter().enumerate() {
                        ensure_size(&mut rows, start_row + r, start_col + c);
                        rows[start_row + r][start_col + c] = value.clone();
                    }
                }
                summaries.push("已写入区域".to_string());
            }
            "append_row" => {
                let values = op
                    .get("values")
                    .and_then(Value::as_array)
                    .cloned()
                    .ok_or_else(|| "append_row 缺少 values".to_string())?;
                rows.push(values);
                summaries.push("已追加一行".to_string());
            }
            "replace_values" => {
                rows = op
                    .get("values")
                    .ok_or_else(|| "replace_values 缺少 values".to_string())
                    .and_then(rows_from_value)?;
                summaries.push("已替换整个工作表".to_string());
            }
            "clear_range" => {
                let start_row = op
                    .get("startRow")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "clear_range 缺少 startRow".to_string())?
                    as usize;
                let start_col = op
                    .get("startCol")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "clear_range 缺少 startCol".to_string())?
                    as usize;
                let end_row = op
                    .get("endRow")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "clear_range 缺少 endRow".to_string())?
                    as usize;
                let end_col = op
                    .get("endCol")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "clear_range 缺少 endCol".to_string())?
                    as usize;
                if end_row < start_row || end_col < start_col {
                    return Err("clear_range 范围非法".to_string());
                }
                for row in start_row..=end_row {
                    for col in start_col..=end_col {
                        ensure_size(&mut rows, row, col);
                        rows[row][col] = Value::Null;
                    }
                }
                summaries.push("已清空区域".to_string());
            }
            other => return Err(format!("不支持的 sheet op：{other}")),
        }
    }
    state.values = value_from_rows(rows);
    state.updated_at = now_ms();
    Ok(summaries)
}

fn apply_sheet_ops_and_emit(
    app: &AppHandle,
    sheet_id: Option<String>,
    ops: &Value,
) -> Result<SheetState, String> {
    let sheet_id = sheet_id
        .or_else(active_sheet_id)
        .ok_or_else(|| "没有打开的工作表".to_string())?;
    let ops = ops
        .as_array()
        .ok_or_else(|| "ops 必须是数组".to_string())?
        .clone();
    let mut state =
        sheet_state_for(&sheet_id).ok_or_else(|| format!("sheet 不存在：{sheet_id}"))?;
    let previous = state.clone();
    apply_sheet_ops(&mut state, &ops)?;
    if let Ok(value) = serde_json::to_value(previous) {
        push_history(history_key("sheet", &sheet_id), value);
    }
    {
        let mut map = sheets()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(sheet_id.clone(), state.clone());
    }
    set_active_sheet(&sheet_id);
    let _ = app.emit("office://sheet", &state);
    Ok(state)
}

#[tauri::command]
pub fn slide_deck_register(
    deck_id: String,
    slides: Value,
    active_slide_id: String,
) -> Result<SlideDeckState, String> {
    if !slides.is_array() {
        return Err("slides 必须是数组".to_string());
    }
    let state = SlideDeckState {
        deck_id: deck_id.clone(),
        slides,
        active_slide_id,
        updated_at: now_ms(),
    };
    {
        let mut map = slide_decks()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(deck_id.clone(), state.clone());
    }
    set_active_slide_deck(&deck_id);
    Ok(state)
}

#[tauri::command]
pub fn slide_deck_update(
    deck_id: String,
    slides: Value,
    active_slide_id: String,
) -> Result<SlideDeckState, String> {
    slide_deck_register(deck_id, slides, active_slide_id)
}

#[tauri::command]
pub fn slide_deck_active() -> Option<SlideDeckState> {
    active_slide_state()
}

#[tauri::command]
pub fn slide_deck_apply_ops(
    app: AppHandle,
    deck_id: Option<String>,
    ops: Value,
) -> Result<SlideDeckState, String> {
    apply_slide_ops_and_emit(&app, deck_id, &ops)
}

#[tauri::command]
pub fn sheet_sync_register(
    sheet_id: String,
    sheet_name: String,
    values: Value,
) -> Result<SheetState, String> {
    if !values.is_array() {
        return Err("values 必须是二维数组".to_string());
    }
    let state = SheetState {
        sheet_id: sheet_id.clone(),
        sheet_name,
        values,
        updated_at: now_ms(),
    };
    {
        let mut map = sheets()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(sheet_id.clone(), state.clone());
    }
    set_active_sheet(&sheet_id);
    Ok(state)
}

#[tauri::command]
pub fn sheet_sync_update(
    sheet_id: String,
    sheet_name: String,
    values: Value,
) -> Result<SheetState, String> {
    sheet_sync_register(sheet_id, sheet_name, values)
}

#[tauri::command]
pub fn sheet_sync_active() -> Option<SheetState> {
    active_sheet_state()
}

#[tauri::command]
pub fn sheet_apply_cells(
    app: AppHandle,
    sheet_id: Option<String>,
    ops: Value,
) -> Result<SheetState, String> {
    apply_sheet_ops_and_emit(&app, sheet_id, &ops)
}

#[tauri::command]
pub fn office_doc_undo(
    app: AppHandle,
    doc_id: Option<String>,
) -> Result<OfficeDocumentState, String> {
    let doc_id = doc_id
        .or_else(active_doc_id)
        .ok_or_else(|| "没有打开的 Office 文档".to_string())?;
    let value = pop_history(&history_key("doc", &doc_id))
        .ok_or_else(|| "没有可撤销的 AI 修改".to_string())?;
    let mut state: OfficeDocumentState =
        serde_json::from_value(value).map_err(|error| error.to_string())?;
    state.updated_at = now_ms();
    {
        let mut map = docs()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(doc_id.clone(), state.clone());
    }
    set_active_doc(&doc_id);
    let _ = app.emit("office://document", &state);
    Ok(state)
}

#[tauri::command]
pub fn slide_deck_undo(app: AppHandle, deck_id: Option<String>) -> Result<SlideDeckState, String> {
    let deck_id = deck_id
        .or_else(active_slide_deck_id)
        .ok_or_else(|| "没有打开的演示文稿".to_string())?;
    let value = pop_history(&history_key("slide", &deck_id))
        .ok_or_else(|| "没有可撤销的 AI 修改".to_string())?;
    let mut state: SlideDeckState =
        serde_json::from_value(value).map_err(|error| error.to_string())?;
    state.updated_at = now_ms();
    {
        let mut map = slide_decks()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(deck_id.clone(), state.clone());
    }
    set_active_slide_deck(&deck_id);
    let _ = app.emit("office://slides", &state);
    Ok(state)
}

#[tauri::command]
pub fn sheet_undo(app: AppHandle, sheet_id: Option<String>) -> Result<SheetState, String> {
    let sheet_id = sheet_id
        .or_else(active_sheet_id)
        .ok_or_else(|| "没有打开的工作表".to_string())?;
    let value = pop_history(&history_key("sheet", &sheet_id))
        .ok_or_else(|| "没有可撤销的 AI 修改".to_string())?;
    let mut state: SheetState = serde_json::from_value(value).map_err(|error| error.to_string())?;
    state.updated_at = now_ms();
    {
        let mut map = sheets()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(sheet_id.clone(), state.clone());
    }
    set_active_sheet(&sheet_id);
    let _ = app.emit("office://sheet", &state);
    Ok(state)
}

/// Office 标签通过连接标识绑定资源，不从模型提供的工具参数选择目标。
fn tab_target<'a>(conn_id: &'a str, tool: &str) -> Result<Option<&'a str>, String> {
    let Some(connection) = conn_id.strip_prefix("office-agent:") else {
        return Ok(None);
    };
    let resource = connection.split(':').next().unwrap_or_default();
    let prefix = match tool.split('_').next() {
        Some("slide") => "office-slide-",
        Some("sheet") => "office-sheet-",
        _ => "office-doc-",
    };
    if !resource.starts_with(prefix) {
        return Err("此工具不适用于当前文档标签".into());
    }
    Ok(Some(resource))
}

/// 从 Tiptap 节点里递归取纯文本（表格行用 “ | ”，块之间换行）。
fn json_text(node: &Value) -> String {
    if let Some(text) = node.get("text").and_then(Value::as_str) {
        return text.to_string();
    }
    let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
    let Some(children) = node.get("content").and_then(Value::as_array) else {
        return String::new();
    };
    let parts: Vec<String> = children
        .iter()
        .map(json_text)
        .filter(|part| !part.is_empty())
        .collect();
    match kind {
        "tableRow" => parts.join(" | "),
        "table" | "bulletList" | "orderedList" | "listItem" | "blockquote" | "tableCell"
        | "doc" => parts.join("\n"),
        _ => parts.concat(),
    }
}

/// 按字符截断，返回 (文本, 是否被截断)。
fn truncate_chars(text: &str, max: usize) -> (String, bool) {
    if text.chars().count() <= max {
        return (text.to_string(), false);
    }
    (text.chars().take(max).collect(), true)
}

fn compact_outline(blocks: &[Value]) -> Vec<Value> {
    let mut outline = Vec::new();
    for (index, node) in blocks.iter().enumerate() {
        let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
        if kind != "heading" {
            continue;
        }
        let level = node
            .get("attrs")
            .and_then(|attrs| attrs.get("level"))
            .and_then(Value::as_u64)
            .unwrap_or(1);
        let (text, _) = truncate_chars(&json_text(node), 40);
        outline.push(json!({ "index": index, "level": level, "text": text }));
        if outline.len() >= 30 {
            break;
        }
    }
    outline
}

fn doc_char_count(blocks: &[Value]) -> usize {
    blocks.iter().map(|node| json_text(node).chars().count()).sum()
}

/// 紧凑文档视图：只给块索引 + 文本片段，避免整篇 JSON 把上下文撑爆。
fn compact_document(
    state: &OfficeDocumentState,
    from: usize,
    count: usize,
    max_chars: usize,
) -> Value {
    let blocks = state
        .content
        .get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut budget = max_chars;
    let mut entries: Vec<Value> = Vec::new();
    let mut truncated = false;

    for (index, node) in blocks.iter().enumerate().skip(from).take(count) {
        if budget == 0 {
            truncated = true;
            break;
        }
        let kind = node.get("type").and_then(Value::as_str).unwrap_or("unknown");
        let raw = json_text(node);
        let (text, cut) = truncate_chars(&raw, budget.min(4000));
        budget = budget.saturating_sub(text.chars().count());
        if cut {
            truncated = true;
        }
        let mut entry = json!({ "index": index, "type": kind, "text": text });
        if kind == "heading" {
            if let Some(level) = node
                .get("attrs")
                .and_then(|attrs| attrs.get("level"))
                .and_then(Value::as_u64)
            {
                entry["level"] = json!(level);
            }
        }
        if kind == "table" {
            let rows = node
                .get("content")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let cols = rows
                .iter()
                .filter_map(|row| row.get("content").and_then(Value::as_array).map(Vec::len))
                .max()
                .unwrap_or(0);
            entry["rows"] = json!(rows.len());
            entry["cols"] = json!(cols);
            let mut fill_count = 0usize;
            let mut header_fill: Option<String> = None;
            for (row_index, row) in rows.iter().enumerate() {
                for cell in row.get("content").and_then(Value::as_array).into_iter().flatten() {
                    if let Some(fill) = cell
                        .get("attrs")
                        .and_then(|attrs| attrs.get("background"))
                        .and_then(Value::as_str)
                    {
                        fill_count += 1;
                        if row_index == 0 && header_fill.is_none() {
                            header_fill = Some(fill.to_string());
                        }
                    }
                }
            }
            entry["fillCount"] = json!(fill_count);
            if let Some(fill) = header_fill {
                entry["headerFill"] = json!(fill);
            }
        }
        entries.push(entry);
        if cut {
            break;
        }
    }

    let end = from + entries.len();
    json!({
        "docId": state.doc_id,
        "title": state.title,
        "blockCount": blocks.len(),
        "charCount": doc_char_count(&blocks),
        "range": { "from": from, "to": end },
        "blocks": entries,
        "outline": compact_outline(&blocks),
        "truncated": truncated || end < blocks.len(),
        "note": "只返回文档片段（默认 40 块 / 8000 字）。继续读用 {from,count}；写回用 office_apply_ops，index 就是这里的块索引。"
    })
}

/// apply_ops 的紧凑返回：摘要 + 大纲，不回传整篇 JSON。
fn compact_apply_result(state: &OfficeDocumentState, summaries: &[String]) -> Value {
    let blocks = state
        .content
        .get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    json!({
        "docId": state.doc_id,
        "title": state.title,
        "blockCount": blocks.len(),
        "charCount": doc_char_count(&blocks),
        "applied": summaries,
        "outline": compact_outline(&blocks),
        "note": "已应用。这里只返回摘要；需要正文请用 office_get_document（支持 from/count 分页）。"
    })
}

fn arg_usize(arguments: &Value, key: &str, default: usize, min: usize, max: usize) -> usize {
    arguments
        .get(key)
        .and_then(Value::as_u64)
        .map(|value| value as usize)
        .unwrap_or(default)
        .clamp(min, max)
}

/// 归一化颜色：`#F5F5F5` / `F5F5F5` / `#FFF`，非法返回错误。
fn hex_color(value: Option<&Value>) -> Result<Option<String>, String> {
    let Some(value) = value else { return Ok(None) };
    let Some(raw) = value.as_str() else {
        return Err("颜色必须是字符串".into());
    };
    let text = raw.trim().trim_start_matches('#').to_ascii_uppercase();
    if text.is_empty() {
        return Ok(None);
    }
    if !text.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err(format!("颜色必须是 RRGGBB（如 F5F5F5），收到 {raw}"));
    }
    match text.len() {
        3 => Ok(Some(
            text.chars()
                .flat_map(|ch| [ch, ch])
                .collect::<String>(),
        )),
        6 => Ok(Some(text)),
        _ => Err(format!("颜色必须是 3 位或 6 位十六进制，收到 {raw}")),
    }
}

fn set_cell_background(cell: &mut Value, fill: Option<&str>) {
    let type_name = cell.get("type").and_then(Value::as_str).unwrap_or("tableCell");
    if !cell.is_object() {
        *cell = json!({ "type": type_name, "content": [] });
    }
    match fill {
        Some(value) => {
            let attrs = cell
                .as_object_mut()
                .expect("cell is object")
                .entry("attrs")
                .or_insert_with(|| json!({}));
            if !attrs.is_object() {
                *attrs = json!({});
            }
            attrs
                .as_object_mut()
                .expect("attrs is object")
                .insert("background".into(), Value::String(format!("#{value}")));
        }
        None => {
            if let Some(attrs) = cell.get_mut("attrs").and_then(Value::as_object_mut) {
                attrs.remove("background");
            }
        }
    }
}

fn table_rows_mut(block: &mut Value) -> Result<&mut Vec<Value>, String> {
    block
        .get_mut("content")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "表格缺少 content 数组".to_string())
}

/// `set_table_style`：表头底纹 + 数据行斑马纹（第 2、4、6… 行）。
fn apply_table_style(block: &mut Value, op: &Value) -> Result<String, String> {
    let table_type = block.get("type").and_then(Value::as_str).unwrap_or("");
    if table_type != "table" {
        return Err(format!("set_table_style 只支持表格块（当前是 {table_type}）"));
    }
    let clear = op.get("clear").and_then(Value::as_bool).unwrap_or(false);
    let header_fill = hex_color(op.get("headerFill"))?;
    let fill = hex_color(op.get("fill"))?.unwrap_or_else(|| "F7F7F7".to_string());
    let zebra = op.get("zebra").and_then(Value::as_bool).unwrap_or(true);

    let rows = table_rows_mut(block)?;
    if rows.is_empty() {
        return Err("表格没有行".into());
    }
    let mut shaded = 0usize;
    for (row_index, row) in rows.iter_mut().enumerate() {
        let cells = row
            .get_mut("content")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| format!("第 {row_index} 行缺少单元格"))?;
        let is_header_row = row_index == 0;
        let use_header = !clear && is_header_row && header_fill.is_some();
        let body_ordinal = row_index.saturating_sub(1);
        let use_zebra = !clear && !is_header_row && zebra && body_ordinal % 2 == 1;
        for cell in cells.iter_mut() {
            if use_header {
                set_cell_background(cell, header_fill.as_deref());
                shaded += 1;
            } else if use_zebra {
                set_cell_background(cell, Some(fill.as_str()));
                shaded += 1;
            } else if clear {
                set_cell_background(cell, None);
            }
        }
    }
    if clear {
        return Ok("已清除表格底纹".to_string());
    }
    Ok(format!("已应用表格样式（底纹 {shaded} 个单元格）"))
}

fn apply_table_cell_style(block: &mut Value, op: &Value) -> Result<String, String> {
    let table_type = block.get("type").and_then(Value::as_str).unwrap_or("");
    if table_type != "table" {
        return Err(format!("set_table_cell_style 只支持表格块（当前是 {table_type}）"));
    }
    let row = op.get("row").and_then(Value::as_u64).ok_or("set_table_cell_style 缺少 row")? as usize;
    let col = op.get("col").and_then(Value::as_u64).ok_or("set_table_cell_style 缺少 col")? as usize;
    let fill = hex_color(op.get("fill"))?;
    let rows = table_rows_mut(block)?;
    let cell = rows
        .get_mut(row)
        .and_then(|row| row.get_mut("content"))
        .and_then(Value::as_array_mut)
        .and_then(|cells| cells.get_mut(col))
        .ok_or_else(|| format!("单元格越界：第 {row} 行第 {col} 列"))?;
    set_cell_background(cell, fill.as_deref());
    Ok(match fill {
        Some(value) => format!("已设置第 {row} 行第 {col} 列底纹 #{value}"),
        None => format!("已清除第 {row} 行第 {col} 列底纹"),
    })
}

pub fn call_tool(app: &AppHandle, conn_id: &str, tool: &str, arguments: &Value) -> Value {
    // Pin a tab's connection to its resource. Never fall back to a different tab on lookup failure.
    let result = tab_target(conn_id, tool).and_then(|target| {
        let target = target.map(str::to_owned);
        let result: Result<Value, String> = match tool {
            "office_get_document" => target
                .as_deref()
                .map_or_else(active_state, state_for)
                .ok_or_else(|| "没有打开的 Office 文档".to_string())
                .map(|state| {
                    let from = arg_usize(arguments, "from", 0, 0, 100_000);
                    let count = arg_usize(arguments, "count", 40, 1, 200);
                    let max_chars = arg_usize(arguments, "maxChars", 8_000, 200, 60_000);
                    compact_document(&state, from, count, max_chars)
                }),
            "office_apply_ops" => {
                let ops = arguments.get("ops").cloned().unwrap_or(Value::Null);
                apply_ops_and_emit(app, target, &ops)
                    .map(|(state, summaries)| compact_apply_result(&state, &summaries))
            }
            "slide_get" => target
                .as_deref()
                .map_or_else(active_slide_state, slide_state_for)
                .ok_or_else(|| "没有打开的演示文稿".to_string())
                .and_then(|state| serde_json::to_value(state).map_err(|error| error.to_string())),
            "slide_apply_ops" => {
                let ops = arguments.get("ops").cloned().unwrap_or(Value::Null);
                apply_slide_ops_and_emit(app, target, &ops).and_then(|state| {
                    serde_json::to_value(state).map_err(|error| error.to_string())
                })
            }
            "sheet_get_values" => target
                .as_deref()
                .map_or_else(active_sheet_state, sheet_state_for)
                .ok_or_else(|| "没有打开的工作表".to_string())
                .and_then(|state| serde_json::to_value(state).map_err(|error| error.to_string())),
            "sheet_apply_cells" => {
                let ops = arguments.get("ops").cloned().unwrap_or(Value::Null);
                apply_sheet_ops_and_emit(app, target, &ops).and_then(|state| {
                    serde_json::to_value(state).map_err(|error| error.to_string())
                })
            }
            other => Err(format!("unknown office tool: {other}")),
        };
        result
    });
    match result {
        Ok(value) => json!({
            "content": [{ "type": "text", "text": value.to_string() }],
            "structuredContent": value,
            "isError": false
        }),
        Err(error) => json!({
            "content": [{ "type": "text", "text": format!("Office 工具调用失败：{error}") }],
            "structuredContent": { "error": error },
            "isError": true
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn office_tab_does_not_fall_back_to_another_resource() {
        let conn = "office-agent:office-doc-abc:conn-1";
        assert_eq!(
            tab_target(conn, "office_apply_ops").unwrap(),
            Some("office-doc-abc")
        );
        assert!(tab_target(conn, "sheet_apply_cells").is_err());
        assert_eq!(tab_target("coding", "office_get_document").unwrap(), None);
    }

    fn sample_state() -> OfficeDocumentState {
        OfficeDocumentState {
            doc_id: "doc".into(),
            title: "标题".into(),
            content: json!({
                "type": "doc",
                "content": [
                    { "type": "paragraph", "attrs": { "textAlign": null }, "content": [{ "type": "text", "text": "第一段" }] },
                    { "type": "paragraph", "attrs": { "textAlign": null }, "content": [{ "type": "text", "text": "第二段" }] }
                ]
            }),
            updated_at: 0,
        }
    }

    #[test]
    fn compact_document_pages_and_budgets_chars() {
        let mut blocks = vec![json!({ "type": "heading", "attrs": { "level": 2 }, "content": [{ "type": "text", "text": "第一节" }] })];
        for index in 0..60 {
            blocks.push(json!({
                "type": "paragraph",
                "content": [{ "type": "text", "text": format!("第 {index} 段正文，{}", "内容".repeat(50)) }]
            }));
        }
        blocks.push(json!({
            "type": "table",
            "content": [
                { "type": "tableRow", "content": [
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "A" }] }] },
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "B" }] }] }
                ] }
            ]
        }));
        let state = OfficeDocumentState {
            doc_id: "doc".into(),
            title: "长文档".into(),
            content: json!({ "type": "doc", "content": blocks }),
            updated_at: 0,
        };

        let page = compact_document(&state, 0, 10, 2_000);
        assert_eq!(page["blockCount"], json!(62));
        assert_eq!(page["range"]["from"], json!(0));
        assert_eq!(page["range"]["to"], json!(10));
        assert_eq!(page["truncated"], json!(true));
        assert_eq!(page["outline"].as_array().unwrap().len(), 1);
        // 整页文字必须被预算压住（不会把整篇 JSON 塞回去）
        let text_size: usize = page["blocks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|block| block["text"].as_str().unwrap_or("").chars().count())
            .sum();
        assert!(text_size <= 2_000, "字符预算失效: {text_size}");

        let tail = compact_document(&state, 60, 40, 8_000);
        assert_eq!(tail["range"]["from"], json!(60));
        assert_eq!(tail["range"]["to"], json!(62));
        assert_eq!(tail["truncated"], json!(false));
        let table = &tail["blocks"][1];
        assert_eq!(table["type"], json!("table"));
        assert_eq!(table["rows"], json!(1));
        assert_eq!(table["cols"], json!(2));
        assert_eq!(table["text"], json!("A | B"));
    }

    #[test]
    fn compact_apply_result_stays_small() {
        let state = sample_state();
        let result = compact_apply_result(&state, &["已替换第 0 块".to_string()]);
        assert_eq!(result["blockCount"], json!(2));
        assert_eq!(result["applied"][0], json!("已替换第 0 块"));
        // 不再回传整篇 content
        assert!(result.get("content").is_none());
        assert!(result["note"].as_str().unwrap().contains("office_get_document"));
    }

    #[test]
    fn set_table_style_applies_zebra_and_clears() {
        let mut state = sample_state();
        state.content = json!({
            "type": "doc",
            "content": [
                { "type": "paragraph", "content": [{ "type": "text", "text": "前" }] },
                {
                    "type": "table",
                    "content": [
                        { "type": "tableRow", "content": [
                            { "type": "tableHeader", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "H1" }] }] },
                            { "type": "tableHeader", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "H2" }] }] }
                        ] },
                        { "type": "tableRow", "content": [
                            { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "A" }] }] },
                            { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "B" }] }] }
                        ] },
                        { "type": "tableRow", "content": [
                            { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "C" }] }] },
                            { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "D" }] }] }
                        ] },
                        { "type": "tableRow", "content": [
                            { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "E" }] }] },
                            { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "F" }] }] }
                        ] }
                    ]
                }
            ]
        });

        let op = json!({
            "op": "set_table_style",
            "index": 1,
            "zebra": true,
            "fill": "#F7F7F7",
            "headerFill": "EDEDED"
        });
        apply_ops(&mut state, &[op]).unwrap();
        fn fill_at(doc: &OfficeDocumentState, row: usize, col: usize) -> String {
            doc.content["content"][1]["content"][row]["content"][col]["attrs"]
                .get("background")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        }
        // 表头 + 第 2 个数据行（row 2）有底纹，第 1 个数据行（row 1）没有
        assert_eq!(fill_at(&state, 0, 0), "#EDEDED");
        assert_eq!(fill_at(&state, 1, 1), "");
        assert_eq!(fill_at(&state, 2, 0), "#F7F7F7");
        assert_eq!(fill_at(&state, 2, 1), "#F7F7F7");
        assert_eq!(fill_at(&state, 3, 0), "");

        // 单格底纹 + 清除
        let op = json!({ "op": "set_table_cell_style", "index": 1, "row": 1, "col": 1, "fill": "FFEEAA" });
        apply_ops(&mut state, &[op]).unwrap();
        assert_eq!(fill_at(&state, 1, 1), "#FFEEAA");
        let op = json!({ "op": "set_table_cell_style", "index": 1, "row": 1, "col": 1 });
        apply_ops(&mut state, &[op]).unwrap();
        assert_eq!(fill_at(&state, 1, 1), "");

        // clear 清掉所有底纹
        let op = json!({ "op": "set_table_style", "index": 1, "clear": true });
        apply_ops(&mut state, &[op]).unwrap();
        for row in 0..4 {
            for col in 0..2 {
                assert_eq!(fill_at(&state, row, col), "");
            }
        }

        // 非表格块 / 越界 / 非法颜色都拒绝
        for bad in [
            json!({ "op": "set_table_style", "index": 0, "zebra": true }),
            json!({ "op": "set_table_style", "index": 9, "zebra": true }),
            json!({ "op": "set_table_style", "index": 1, "fill": "red" }),
            json!({ "op": "set_table_cell_style", "index": 1, "row": 9, "col": 0, "fill": "F7F7F7" }),
        ] {
            assert!(apply_ops(&mut state, &[bad]).is_err(), "应当拒绝");
        }
    }

    #[test]
    fn set_block_format_writes_attrs_and_run_marks() {
        let mut state = sample_state();
        let op = json!({
            "op": "set_block_format",
            "index": 1,
            "fontFamily": "\"SimSun\", serif",
            "fontSize": "12pt",
            "color": "#333333"
        });
        apply_ops(&mut state, &[op]).unwrap();
        let block = &state.content["content"][1];
        assert_eq!(block["attrs"]["fontFamily"], "\"SimSun\", serif");
        assert_eq!(block["attrs"]["fontSize"], "12pt");
        let marks = &block["content"][0]["marks"];
        assert_eq!(marks[0]["type"], "textStyle");
        assert_eq!(marks[0]["attrs"]["fontFamily"], "\"SimSun\", serif");
        assert_eq!(marks[0]["attrs"]["fontSize"], "12pt");
        assert_eq!(marks[0]["attrs"]["color"], "#333333");
        // 越界与非段落块都拒绝
        assert!(apply_ops(&mut state, &[json!({"op":"set_block_format","index":9,"bold":true})]).is_err());
    }

    #[test]
    fn insert_table_keeps_adjacent_blocks_and_creates_native_cells() {
        let mut state = sample_state();
        let previous = state.content["content"][1].clone();
        let op = json!({"op":"insert_table","index":1,"headers":["模块","职责"],
            "rows":[["网关","路由"],["日志",""]]});
        let append = json!({"op":"insert_table","headers":["A"],"rows":[["B"]]});
        apply_ops(&mut state, &[op.clone(), append]).unwrap();
        let blocks = &state.content["content"];
        assert_eq!(blocks[2], previous);
        assert_eq!(blocks[3]["type"], "table");
        let rows = &blocks[1]["content"];
        assert_eq!(rows[0]["type"], "tableRow");
        assert_eq!(rows[0]["content"][0]["type"], "tableHeader");
        assert_eq!(rows[1]["content"][0]["type"], "tableCell");
        assert_eq!(
            rows[1]["content"][0]["content"][0]["content"][0]["text"],
            "网关"
        );
        assert_eq!(rows[2]["content"][1]["content"][0]["content"], json!([]));
        let before = state.content.clone();
        for (field, value) in [
            ("index", json!(99)),
            ("headers", json!([" ", "B"])),
            ("rows", json!([])),
            ("rows", json!([["缺少列"]])),
            ("rows", json!([["A", null]])),
        ] {
            let mut invalid = op.clone();
            invalid[field] = value;
            assert!(apply_ops(&mut state, &[invalid]).is_err());
            assert_eq!(state.content, before);
        }
    }

    #[test]
    fn academic_generation_formats_only_top_level_prose() {
        let mut state = sample_state();
        let list = json!({"type":"bulletList", "content":[{"type":"listItem",
            "content":[{"type":"paragraph"}]}]});
        let op = json!({"op":"replace_document","content":{"type":"doc","content":[
            {"type":"heading","attrs":{"level":1}},
            {"type":"heading","attrs":{"level":1}},
            {"type":"heading","attrs":{"level":2}},
            {"type":"heading","attrs":{"level":3}},
            {"type":"paragraph","attrs":{"textAlign":null}},
            {"type":"paragraph","attrs":{"firstLineIndent":0,"lineHeight":"2","textAlign":"right"}},
            list
        ]}});
        apply_ops(&mut state, &[op]).unwrap();
        let blocks = &state.content["content"];
        for (i, role) in ["title", "h1", "h2", "h3", "body"].iter().enumerate() {
            assert_eq!(blocks[i]["attrs"]["academicRole"], *role);
        }
        assert_eq!(blocks[0]["attrs"]["textAlign"], "center");
        assert!(blocks[1]["attrs"]["firstLineIndent"].is_null());
        assert_eq!(blocks[4]["attrs"]["textAlign"], "justify");
        assert_eq!(blocks[4]["attrs"]["lineHeight"], "1.5");
        assert_eq!(blocks[4]["attrs"]["firstLineIndent"], 2);
        assert_eq!(blocks[5]["attrs"]["firstLineIndent"], 0);
        assert_eq!(blocks[5]["attrs"]["lineHeight"], "2");
        assert_eq!(blocks[5]["attrs"]["textAlign"], "right");
        assert_eq!(blocks[6], list);
    }

    #[test]
    fn academic_insert_and_append_leave_existing_blocks_untouched() {
        let mut state = sample_state();
        let original = state.content["content"][0].clone();
        let ops = [
            json!({"op":"insert_paragraph","index":1,"level":2,"text":"章节"}),
            json!({"op":"append_paragraph","text":"正文"}),
            json!({"op":"replace_paragraph","index":1,"text":"章节二"}),
        ];
        apply_ops(&mut state, &ops).unwrap();
        let blocks = &state.content["content"];
        assert_eq!(blocks[0], original);
        assert_eq!(blocks[1]["attrs"]["academicRole"], "h2");
        assert_eq!(blocks[3]["attrs"]["firstLineIndent"], 2);
    }

    #[test]
    fn replace_paragraph_updates_only_target_block() {
        let mut state = sample_state();
        let ops = vec![json!({ "op": "replace_paragraph", "index": 1, "text": "新第二段" })];
        let summaries = apply_ops(&mut state, &ops).expect("apply");
        assert_eq!(summaries.len(), 1);
        assert_eq!(state.content["content"][0]["content"][0]["text"], "第一段");
        assert_eq!(
            state.content["content"][1]["content"][0]["text"],
            "新第二段"
        );
    }

    #[test]
    fn replace_text_can_replace_all_occurrences() {
        let mut state = sample_state();
        state.content["content"][0]["content"][0]["text"] = json!("重复 重复");
        let ops =
            vec![json!({ "op": "replace_text", "find": "重复", "replace": "改", "all": true })];
        apply_ops(&mut state, &ops).expect("apply");
        assert_eq!(state.content["content"][0]["content"][0]["text"], "改 改");
    }

    #[test]
    fn replace_paragraph_rejects_out_of_range() {
        let mut state = sample_state();
        let ops = vec![json!({ "op": "replace_paragraph", "index": 9, "text": "x" })];
        assert!(apply_ops(&mut state, &ops).is_err());
    }

    fn sample_slide_state() -> SlideDeckState {
        SlideDeckState {
            deck_id: "deck".into(),
            slides: json!([
                {
                    "id": "slide-1",
                    "title": "幻灯片 1",
                    "elements": [
                        { "id": "text-1", "x": 48, "y": 48, "width": 620, "text": "标题", "fontSize": 32, "fill": "#171717" }
                    ]
                }
            ]),
            active_slide_id: "slide-1".into(),
            updated_at: 0,
        }
    }

    #[test]
    fn slide_set_text_updates_only_target_element() {
        let mut state = sample_slide_state();
        let ops = vec![
            json!({ "op": "set_slide_text", "slideIndex": 0, "elementIndex": 0, "text": "新标题" }),
        ];
        apply_slide_ops(&mut state, &ops).expect("apply");
        assert_eq!(state.slides[0]["elements"][0]["text"], "新标题");
    }

    #[test]
    fn slide_add_and_delete_keep_at_least_one_slide() {
        let mut state = sample_slide_state();
        apply_slide_ops(
            &mut state,
            &[json!({ "op": "add_slide", "title": "第二页" })],
        )
        .expect("add");
        assert_eq!(state.slides.as_array().map(Vec::len), Some(2));
        assert_eq!(state.active_slide_id, state.slides[1]["id"]);
        apply_slide_ops(
            &mut state,
            &[json!({ "op": "delete_slide", "slideIndex": 1 })],
        )
        .expect("delete");
        assert_eq!(state.slides.as_array().map(Vec::len), Some(1));
        assert!(apply_slide_ops(
            &mut state,
            &[json!({ "op": "delete_slide", "slideIndex": 0 })]
        )
        .is_err());
    }

    fn sample_sheet_state() -> SheetState {
        SheetState {
            sheet_id: "sheet".into(),
            sheet_name: "Sheet1".into(),
            values: json!([["项目", "金额"], ["A", 100]]),
            updated_at: 0,
        }
    }

    #[test]
    fn sheet_set_cell_extends_and_updates() {
        let mut state = sample_sheet_state();
        apply_sheet_ops(
            &mut state,
            &[json!({ "op": "set_cell", "row": 2, "col": 1, "value": 200 })],
        )
        .expect("apply");
        assert_eq!(state.values[2][1], 200);
    }

    #[test]
    fn sheet_set_range_and_append_row() {
        let mut state = sample_sheet_state();
        apply_sheet_ops(
            &mut state,
            &[
                json!({ "op": "set_range", "startRow": 1, "startCol": 0, "values": [["B", 300]] }),
                json!({ "op": "append_row", "values": ["C", 400] }),
            ],
        )
        .expect("apply");
        // set_range replaces row 1; append_row creates row 2, not row 3.
        assert_eq!(state.values, json!([["项目", "金额"], ["B", 300], ["C", 400]]));
    }
}
