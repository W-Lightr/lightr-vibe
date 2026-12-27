//! Office 文档注册表与结构化编辑 ops。
//!
//! 边界：
//! - 这里只保存当前打开的 Tiptap JSON 文档，不做 OOXML / docx 转换；
//! - 前端负责编辑器渲染与草稿；Agent 通过 lightr-office MCP 读写同一份 JSON；
//! - 文档 ops 按顶层块定位，表格作为单个可编辑块插入。

use serde::{Deserialize, Deserializer, Serialize};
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
    /// 页面设置（页边距/纸张/方向）；由编辑器同步，Agent 可读写
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_setup: Option<Value>,
    /// 页眉/页脚文本（编辑器实时渲染，导出时写入 docx）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footer_text: Option<String>,
    /// 待应用的 docx 级补丁（脚注/批注/修订/页眉页脚 part），导出保真副本时统一应用
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_ops: Vec<Value>,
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
    /// 服务端单调递增的内容版本（不含纯 activeSlideId 切换），由服务端持有而非恢复旧快照值。
    #[serde(default)]
    pub revision: u64,
    /// 文稿级已确认视觉设计规范（主题、ppt-master 版本/溯源、素材偏好、显式约束）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub design: Option<Value>,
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
static REDO: OnceLock<Mutex<HashMap<String, Vec<Value>>>> = OnceLock::new();
/// 原子页面提交的幂等操作记录（每个 deck 有界 FIFO）。锁顺序：slide_decks → slide_applied_ops → history。
static SLIDE_APPLIED_OPS: OnceLock<Mutex<HashMap<String, Vec<AppliedSlideOp>>>> = OnceLock::new();
/// MCP 普通 add_slide 委派给创作流程的待处理请求队列。
static SLIDE_DESIGN_REQUESTS: OnceLock<Mutex<HashMap<String, Vec<Value>>>> = OnceLock::new();
const HISTORY_LIMIT: usize = 20;
const APPLIED_OPS_LIMIT: usize = 128;
const DESIGN_REQUEST_LIMIT: usize = 50;

#[derive(Clone, Debug)]
struct AppliedSlideOp {
    operation_id: String,
    fingerprint: Value,
}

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

fn slide_applied_ops() -> &'static Mutex<HashMap<String, Vec<AppliedSlideOp>>> {
    SLIDE_APPLIED_OPS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn slide_design_requests() -> &'static Mutex<HashMap<String, Vec<Value>>> {
    SLIDE_DESIGN_REQUESTS.get_or_init(|| Mutex::new(HashMap::new()))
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

fn redo_stack() -> &'static Mutex<HashMap<String, Vec<Value>>> {
    REDO.get_or_init(|| Mutex::new(HashMap::new()))
}

fn push_redo(key: String, value: Value) {
    let mut map = redo_stack()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let entry = map.entry(key).or_default();
    entry.push(value);
    if entry.len() > HISTORY_LIMIT {
        entry.remove(0);
    }
}

fn pop_redo(key: &str) -> Option<Value> {
    let mut map = redo_stack()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    map.get_mut(key).and_then(Vec::pop)
}

fn clear_redo(key: &str) {
    let mut map = redo_stack()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    map.remove(key);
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

fn slide_image_op(op: &Value) -> bool {
    matches!(
        op["op"].as_str(),
        Some("add_slide_image" | "replace_slide_image" | "delete_slide_image")
    )
}

/// MCP 只复用当前文稿中已有的图片。图库、网页、生成渠道由创作面板授权并解析。
fn edit_slide_image(state: &mut SlideDeckState, op: &Value) -> Result<String, String> {
    let index = op["slideIndex"].as_u64().ok_or("缺少 slideIndex")? as usize;
    let id = slide_id_at(state, index)?;
    if op["slideId"] != id || op["expectedUpdatedAt"] != state.updated_at {
        return Err("页面或版本已变化，请重新调用 slide_get".into());
    }
    let add = op["op"] == "add_slide_image";
    let delete = op["op"] == "delete_slide_image";
    let mut page = state.slides[index].clone();
    let mut images = page["images"].as_array().cloned().unwrap_or_default();
    let target = if add {
        images.len()
    } else {
        let target_id = op["imageId"].as_str().ok_or("缺少 imageId")?;
        images.iter().position(|image| image["id"] == target_id).ok_or("找不到目标图片")?
    };
    if delete {
        let removed = images.remove(target);
        if let Some(order) = page["layerOrder"].as_array_mut() {
            order.retain(|entry| *entry != removed["id"]);
        }
    } else {
        let source_id = op["sourceImageId"].as_str().ok_or("缺少 sourceImageId")?;
        let mut matches = state.slides.as_array().ok_or("缺少页面")?.iter()
            .filter_map(|slide| slide["images"].as_array())
            .flatten()
            .filter(|image| image["id"] == source_id);
        let source = matches.next().ok_or("找不到来源图片")?;
        if matches.next().is_some() {
            return Err("来源图片 ID 不唯一".into());
        }
        let src = source["src"].as_str().ok_or("来源图片无效")?;
        if !["png", "jpeg", "jpg", "webp", "gif", "bmp"].iter()
            .any(|kind| src.starts_with(&format!("data:image/{kind};base64,"))) {
            return Err("只允许复用文稿内嵌位图".into());
        }
        let bounds = if add { op } else { &images[target] };
        let x = bounds["x"].as_f64().ok_or("缺少 x")?;
        let y = bounds["y"].as_f64().ok_or("缺少 y")?;
        let w = bounds["width"].as_f64().ok_or("缺少 width")?;
        let h = bounds["height"].as_f64().ok_or("缺少 height")?;
        if x < 0. || y < 0. || w <= 0. || h <= 0. || x + w > 960. || y + h > 540. {
            return Err("目标图片必须在 960×540 画布内".into());
        }
        let ratio = source["width"].as_f64().unwrap_or_default()
            / source["height"].as_f64().unwrap_or_default();
        if !ratio.is_finite() || ratio <= 0. {
            return Err("来源图片比例无效".into());
        }
        let width = w.min(h * ratio);
        let height = width / ratio;
        if add {
            let image_id = format!("slide-image-{id}-{}-{target}", state.updated_at);
            if let Some(order) = page["layerOrder"].as_array_mut() {
                order.push(json!(image_id));
            }
            images.push(json!({ "id": image_id }));
        }
        let image = &mut images[target];
        image["src"] = source["src"].clone();
        image["credit"] = source["credit"].clone();
        image["width"] = json!(width);
        image["height"] = json!(height);
        image["x"] = json!(x + (w - width) / 2.);
        image["y"] = json!(y + (h - height) / 2.);
    }
    page["images"] = Value::Array(images);
    state.slides[index] = page;
    state.active_slide_id = id;
    Ok(format!("已更新第 {} 页图片", index + 1))
}

fn valid_finite_in(value: &Value, min: f64, max: f64) -> bool {
    value.as_f64().map(|v| v.is_finite() && v >= min && v <= max).unwrap_or(false)
}

/// 整批执行前的输入预校验：保证非法 op 不会导致 apply_slide_ops 部分修改后抛错。
fn validate_slide_ops_batch(ops: &[Value]) -> Result<(), String> {
    for op in ops {
        let kind = op.get("op").and_then(Value::as_str).ok_or_else(|| "slide op 缺少 op 字段".to_string())?;
        match kind {
            "set_active_slide" | "delete_slide" => {
                if op.get(if kind == "delete_slide" { "slideIndex" } else { "index" }).and_then(Value::as_u64).is_none() {
                    return Err(format!("{kind} 缺少有效整数下标"));
                }
            }
            "set_slide_text" => {
                if op["slideIndex"].as_u64().is_none() || op["elementIndex"].as_u64().is_none() || !op["text"].is_string() {
                    return Err("set_slide_text 参数类型无效".into());
                }
            }
            "set_slide_element" => {
                if op["slideIndex"].as_u64().is_none() || op["elementIndex"].as_u64().is_none() {
                    return Err("set_slide_element 缺少下标".into());
                }
                let patch = op.get("patch").and_then(Value::as_object).ok_or("set_slide_element 缺少 patch")?;
                for (k, v) in patch {
                    let ok = match k.as_str() {
                        "text" | "fill" => v.is_string(),
                        "fontSize" => valid_finite_in(v, 1.0, 300.0),
                        "x" | "y" => valid_finite_in(v, -100.0, 10_000.0),
                        "width" => valid_finite_in(v, 1.0, 9_600.0),
                        _ => true,
                    };
                    if !ok {
                        return Err(format!("set_slide_element.patch.{k} 数值或类型无效"));
                    }
                }
            }
            "add_text" => {
                if op["slideIndex"].as_u64().is_none() || !op["text"].is_string() {
                    return Err("add_text 缺少 slideIndex 或 text".into());
                }
                for k in ["x", "y", "width", "fontSize"] {
                    if let Some(v) = op.get(k) {
                        let range = if k == "fontSize" { (1.0, 300.0) } else if k == "width" { (1.0, 960.0) } else { (-100.0, 10_000.0) };
                        if !valid_finite_in(v, range.0, range.1) {
                            return Err(format!("add_text.{k} 数值无效"));
                        }
                    }
                }
            }
            "add_slide" => {
                if op.get("title").is_some_and(|t| !t.is_string()) {
                    return Err("add_slide.title 必须是字符串".into());
                }
            }
            "replace_deck" => {
                let slides = op.get("slides").and_then(Value::as_array).ok_or("replace_deck.slides 必须是数组")?;
                if slides.is_empty() || !slides.iter().all(|p| p.get("id").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) && p.get("elements").and_then(Value::as_array).is_some()) {
                    return Err("replace_deck.slides 至少包含一页且每页必须有非空 id 与 elements 数组".into());
                }
            }
            k if matches!(k, "add_slide_image" | "replace_slide_image" | "delete_slide_image") => {}
            other => return Err(format!("不支持的 slide op：{other}")),
        }
    }
    Ok(())
}

fn apply_slide_ops(state: &mut SlideDeckState, ops: &[Value]) -> Result<Vec<String>, String> {
    validate_slide_ops_batch(ops)?;
    if ops.iter().any(slide_image_op) {
        if ops.len() != 1 {
            return Err("图片操作需单独提交".into());
        }
        let summary = edit_slide_image(state, &ops[0])?;
        state.updated_at = now_ms().max(state.updated_at.saturating_add(1));
        return Ok(vec![summary]);
    }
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
                let id = format!("slide-{}", uuid::Uuid::new_v4().simple());
                let mut page = json!({ "id": id, "title": title, "elements": [] });
                if let Some(bg) = op.get("background").and_then(Value::as_str) {
                    if bg.starts_with('#') && bg.len() <= 9 {
                        page["background"] = json!(bg);
                    }
                }
                let pos = match op.get("index").and_then(Value::as_u64) {
                    Some(i) => {
                        let idx = usize::try_from(i).map_err(|_| "add_slide.index 越界")?;
                        if idx > slides.len() {
                            return Err(format!("slideIndex 越界：{idx}"));
                        }
                        idx
                    }
                    None => slides.len(),
                };
                slides.insert(pos, page);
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
    state.updated_at = now_ms().max(state.updated_at.saturating_add(1));
    Ok(summaries)
}

fn slide_ids_map(slides: &Value) -> HashMap<String, (usize, Value)> {
    let mut out = HashMap::new();
    if let Some(arr) = slides.as_array() {
        for (i, page) in arr.iter().enumerate() {
            if let Some(id) = page.get("id").and_then(Value::as_str) {
                out.entry(id.to_string()).or_insert((i, page.clone()));
            }
        }
    }
    out
}

/// 计算一次 MCP ops 的按页差异撤销描述：只记录新增/删除/原地变更的页面 ID，撤销时不动其他页的手工修改。
fn slide_diff_undo_scope(before: &Value, after: &Value) -> Value {
    let old_map = slide_ids_map(before);
    let new_map = slide_ids_map(after);
    let mut changes = Vec::new();
    let mut inserted = Vec::new();
    let mut removed = Vec::new();
    if let Some(arr) = after.as_array() {
        for page in arr {
            let id = page["id"].as_str().unwrap_or_default().to_string();
            match old_map.get(&id) {
                Some((_, old_page)) if old_page != page => changes.push(json!({ "id": id, "before": old_page, "after": page })),
                None => inserted.push(json!({ "id": id, "page": page })),
                _ => {}
            }
        }
    }
    if let Some(arr) = before.as_array() {
        for (idx, page) in arr.iter().enumerate() {
            let id = page["id"].as_str().unwrap_or_default().to_string();
            if !new_map.contains_key(&id) {
                removed.push(json!({ "id": id, "page": page, "index": idx }));
            }
        }
    }
    json!({ "undoMode": "diff", "changes": changes, "inserted": inserted, "removed": removed })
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
    let slides_changed = state.slides != previous.slides;
    {
        let mut map = slide_decks()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let current = map.get(&deck_id).ok_or("演示文稿已关闭")?;
        if current.updated_at != previous.updated_at || current.slides != previous.slides {
            return Err("文稿已变化，请重新调用 slide_get".into());
        }
        state.revision = if slides_changed { previous.revision.saturating_add(1) } else { previous.revision };
        if slides_changed {
            let mut undo = serde_json::to_value(&previous).map_err(|err| err.to_string())?;
            undo["undoKind"] = json!("slidePagesV1");
            undo["undoScope"] = slide_diff_undo_scope(&previous.slides, &state.slides);
            push_history(history_key("slide", &deck_id), undo);
            clear_redo(&history_key("slide", &deck_id));
        }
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

#[derive(Default, Clone)]
struct InlineStyle {
    font: Option<String>,
    size: Option<String>,
    color: Option<String>,
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
    strike: Option<bool>,
    /// 空字符串 = 去掉高亮；其它值作为高亮颜色
    highlight: Option<String>,
    superscript: Option<bool>,
    subscript: Option<bool>,
}

impl InlineStyle {
    fn is_empty(&self) -> bool {
        self.font.is_none()
            && self.size.is_none()
            && self.color.is_none()
            && self.bold.is_none()
            && self.italic.is_none()
            && self.underline.is_none()
            && self.strike.is_none()
            && self.highlight.is_none()
            && self.superscript.is_none()
            && self.subscript.is_none()
    }
}

fn mark_index(marks: &[Value], kind: &str) -> Option<usize> {
    marks
        .iter()
        .position(|mark| mark.get("type").and_then(Value::as_str) == Some(kind))
}

fn set_mark(node: &mut Value, kind: &str, present: bool, attrs: Option<Value>) {
    let Some(object) = node.as_object_mut() else { return };
    let marks = object
        .entry("marks")
        .or_insert_with(|| json!([]));
    if !marks.is_array() {
        *marks = json!([]);
    }
    let Some(marks) = marks.as_array_mut() else { return };
    match (present, mark_index(marks, kind)) {
        (true, None) => {
            let mut mark = json!({ "type": kind });
            if let Some(attrs) = attrs {
                mark["attrs"] = attrs;
            }
            marks.push(mark);
        }
        (true, Some(index)) => {
            if let Some(attrs) = attrs {
                marks[index]["attrs"] = attrs;
            }
        }
        (false, Some(index)) => {
            marks.remove(index);
        }
        (false, None) => {}
    }
}

fn apply_inline_style(node: &mut Value, style: &InlineStyle) {
    if node.get("type").and_then(Value::as_str) == Some("text") {
        if style.font.is_some() || style.size.is_some() || style.color.is_some() {
            let Some(object) = node.as_object_mut() else { return };
            let marks = object.entry("marks").or_insert_with(|| json!([]));
            if !marks.is_array() {
                *marks = json!([]);
            }
            let Some(marks) = marks.as_array_mut() else { return };
            let index = match mark_index(marks, "textStyle") {
                Some(index) => index,
                None => {
                    marks.push(json!({ "type": "textStyle", "attrs": {} }));
                    marks.len() - 1
                }
            };
            if !marks[index].get("attrs").is_some_and(Value::is_object) {
                marks[index]["attrs"] = json!({});
            }
            if let Some(attrs) = marks[index].get_mut("attrs").and_then(Value::as_object_mut) {
                if let Some(font) = &style.font {
                    attrs.insert("fontFamily".into(), Value::String(font.clone()));
                }
                if let Some(size) = &style.size {
                    attrs.insert("fontSize".into(), Value::String(size.clone()));
                }
                if let Some(color) = &style.color {
                    attrs.insert("color".into(), Value::String(color.clone()));
                }
            }
        }
        for (key, value) in [
            ("bold", style.bold),
            ("italic", style.italic),
            ("underline", style.underline),
            ("strike", style.strike),
        ] {
            if let Some(present) = value {
                set_mark(node, key, present, None);
            }
        }
        // 高亮在编辑器里是 textStyle.backgroundColor（功能区 setBackgroundColor）。
        if let Some(highlight) = &style.highlight {
            let Some(object) = node.as_object_mut() else { return };
            let marks = object.entry("marks").or_insert_with(|| json!([]));
            if !marks.is_array() {
                *marks = json!([]);
            }
            let Some(marks) = marks.as_array_mut() else { return };
            let existing = mark_index(marks, "textStyle");
            let index = match (existing, highlight.trim().is_empty()) {
                (Some(index), _) => Some(index),
                (None, true) => None,
                (None, false) => {
                    marks.push(json!({ "type": "textStyle", "attrs": {} }));
                    Some(marks.len() - 1)
                }
            };
            if let Some(index) = index {
                if !marks[index].get("attrs").is_some_and(Value::is_object) {
                    marks[index]["attrs"] = json!({});
                }
                if let Some(attrs) = marks[index].get_mut("attrs").and_then(Value::as_object_mut) {
                    if highlight.trim().is_empty() {
                        attrs.remove("backgroundColor");
                    } else {
                        attrs.insert("backgroundColor".into(), Value::String(highlight.clone()));
                    }
                }
            }
        }
        // 上下标互斥：打开一个就关掉另一个
        if style.superscript == Some(true) {
            set_mark(node, "subscript", false, None);
            set_mark(node, "superscript", true, None);
        } else if style.subscript == Some(true) {
            set_mark(node, "superscript", false, None);
            set_mark(node, "subscript", true, None);
        } else {
            if let Some(present) = style.superscript {
                set_mark(node, "superscript", present, None);
            }
            if let Some(present) = style.subscript {
                set_mark(node, "subscript", present, None);
            }
        }
    }
    if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
        for child in children {
            apply_inline_style(child, style);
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
            "set_part_text" | "set_note_text" | "accept_revisions" | "reject_revisions" => {
                let label = queue_source_op(state, op)?;
                summaries.push(format!("已加入待写入队列：{label}"));
            }
            "clear_source_ops" => {
                let count = state.source_ops.len();
                state.source_ops.clear();
                summaries.push(format!("已清空 {count} 项待写入的 docx 补丁"));
            }
            "set_header_text" | "set_footer_text" => {
                let text = op
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("{kind} 需要 text"))?;
                let text: String = text.trim_end().chars().take(2000).collect();
                let value = if text.trim().is_empty() { None } else { Some(text) };
                if kind == "set_header_text" {
                    state.header_text = value;
                } else {
                    state.footer_text = value;
                }
                summaries.push(if kind == "set_header_text" {
                    "已更新页眉".to_string()
                } else {
                    "已更新页脚".to_string()
                });
            }
            "set_page_setup" => {
                let mut setup = state.page_setup.clone().unwrap_or_else(|| json!({}));
                if !setup.is_object() {
                    setup = json!({});
                }
                let mut changed = 0usize;
                for key in [
                    "widthTwips",
                    "heightTwips",
                    "marginTop",
                    "marginRight",
                    "marginBottom",
                    "marginLeft",
                ] {
                    if let Some(value) = op.get(key) {
                        let Some(number) = value.as_u64() else {
                            return Err(format!("{key} 必须是正整数（twips）"));
                        };
                        setup[key] = json!(number.clamp(1, 100_000));
                        changed += 1;
                    }
                }
                if let Some(orientation) = op.get("orientation").and_then(Value::as_str) {
                    if orientation != "portrait" && orientation != "landscape" {
                        return Err(format!(
                            "orientation 只能是 portrait 或 landscape（收到 {orientation}）"
                        ));
                    }
                    setup["orientation"] = json!(orientation);
                    changed += 1;
                }
                if changed == 0 {
                    return Err("set_page_setup 至少需要 widthTwips/heightTwips/页边距/orientation 之一".into());
                }
                state.page_setup = Some(setup);
                summaries.push("已更新页面设置".to_string());
            }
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
                let content = paragraph_op_content(op)?;
                let level = op.get("level").and_then(Value::as_u64);
                let mut node = paragraph_with_content(content, level);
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
                let content = paragraph_op_content(op)?;
                let level = op.get("level").and_then(Value::as_u64);
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                if index >= children.len() {
                    return Err(format!(
                        "replace_paragraph 索引越界：{index}（共 {} 个块）",
                        children.len()
                    ));
                }
                let previous = &children[index];
                let previous_level = previous.pointer("/attrs/level").and_then(Value::as_u64);
                let mut node = paragraph_with_content(content, level.or(previous_level));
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
            "delete_block" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or("delete_block 缺少 index")? as usize;
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                if blocks.len() <= 1 {
                    return Err("文档只剩一个块，不能删除".into());
                }
                if index >= blocks.len() {
                    return Err(format!(
                        "delete_block 索引越界：{index}（共 {} 个块）",
                        blocks.len()
                    ));
                }
                blocks.remove(index);
                summaries.push(format!("已删除第 {index} 块"));
            }
            "move_block" => {
                let from = op
                    .get("from")
                    .and_then(Value::as_u64)
                    .ok_or("move_block 缺少 from")? as usize;
                let to = op
                    .get("to")
                    .and_then(Value::as_u64)
                    .ok_or("move_block 缺少 to")? as usize;
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                if from >= blocks.len() {
                    return Err(format!("move_block.from 越界：{from}（共 {} 个块）", blocks.len()));
                }
                if to > blocks.len() {
                    return Err(format!("move_block.to 越界：{to}（共 {} 个块）", blocks.len()));
                }
                let block = blocks.remove(from);
                let target = to.min(blocks.len());
                blocks.insert(target, block);
                summaries.push(format!("已把第 {from} 块移动到第 {target} 位"));
            }
            "insert_image" => {
                let image = op.get("image").cloned().unwrap_or(Value::Null);
                let src = image
                    .get("src")
                    .or_else(|| image.get("dataUrl"))
                    .and_then(Value::as_str)
                    .or_else(|| op.get("src").and_then(Value::as_str))
                    .ok_or("insert_image 缺少 image.src / image.dataUrl")?;
                let mut attrs = serde_json::Map::new();
                attrs.insert("src".into(), json!(src));
                for key in ["alt", "title"] {
                    if let Some(value) = image.get(key).and_then(Value::as_str) {
                        attrs.insert(key.into(), json!(value));
                    }
                }
                for key in ["width", "height"] {
                    if let Some(value) = image.get(key).and_then(Value::as_u64) {
                        attrs.insert(key.into(), json!(value));
                    }
                }
                if let Some(align) = image.get("align").and_then(Value::as_str) {
                    if !matches!(align, "left" | "center" | "right") {
                        return Err("image.align 只能是 left/center/right".into());
                    }
                    attrs.insert("align".into(), json!(align));
                }
                if let Some(wrap) = image.get("wrap").and_then(Value::as_str) {
                    if !matches!(wrap, "none" | "left" | "right") {
                        return Err("image.wrap 只能是 none/left/right".into());
                    }
                    if wrap != "none" {
                        attrs.insert("wrap".into(), json!(wrap));
                    }
                }
                let node = json!({ "type": "image", "attrs": Value::Object(attrs) });
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .map(|value| value as usize)
                    .unwrap_or(children.len())
                    .min(children.len());
                children.insert(index, node);
                summaries.push(format!("已插入图片（索引 {index}）"));
            }
            "delete_image" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or("delete_image 缺少 index")? as usize;
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let kind = children
                    .get(index)
                    .and_then(|block| block.get("type"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("块索引越界：{index}"))?;
                if kind != "image" {
                    return Err(format!("delete_image 只支持图片块（第 {index} 块是 {kind}）"));
                }
                children.remove(index);
                if children.is_empty() {
                    children.push(json!({ "type": "paragraph" }));
                }
                summaries.push(format!("已删除第 {index} 张图片"));
            }
            "resize_image" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or("resize_image 缺少 index")? as usize;
                let width = op.get("width").and_then(Value::as_u64);
                let height = op.get("height").and_then(Value::as_u64);
                if width.is_none() && height.is_none() {
                    return Err("resize_image 需要 width 或 height".into());
                }
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let block = children
                    .get_mut(index)
                    .ok_or_else(|| format!("块索引越界：{index}"))?;
                if block.get("type").and_then(Value::as_str) != Some("image") {
                    return Err(format!("resize_image 只支持图片块（第 {index} 块不是图片）"));
                }
                if !block.get("attrs").is_some_and(Value::is_object) {
                    block["attrs"] = json!({});
                }
                let attrs = block["attrs"].as_object_mut().unwrap();
                if let Some(width) = width {
                    attrs.insert("width".into(), json!(width.max(16)));
                }
                if let Some(height) = height {
                    attrs.insert("height".into(), json!(height.max(16)));
                }
                summaries.push(format!("已调整第 {index} 张图片尺寸"));
            }
            "set_link" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or("set_link 缺少 index")? as usize;
                let find = op
                    .get("find")
                    .and_then(Value::as_str)
                    .filter(|text| !text.is_empty())
                    .ok_or("set_link 缺少 find（要加链接的文字）")?;
                let href = op
                    .get("href")
                    .and_then(Value::as_str)
                    .filter(|href| !href.trim().is_empty())
                    .ok_or("set_link 缺少 href")?;
                let all = op.get("all").and_then(Value::as_bool).unwrap_or(false);
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let block = children
                    .get_mut(index)
                    .ok_or_else(|| format!("块索引越界：{index}"))?;
                let mut count = 0usize;
                if let Some(content) = block.get_mut("content").and_then(Value::as_array_mut) {
                    apply_link_in_content(content, find, Some(href), all, &mut count);
                }
                if count == 0 {
                    return Err(format!("第 {index} 块里找不到文字：{find}"));
                }
                summaries.push(format!("已为第 {index} 块 {count} 处文字添加链接"));
            }
            "remove_link" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or("remove_link 缺少 index")? as usize;
                let find = op.get("find").and_then(Value::as_str).unwrap_or("");
                let all = op.get("all").and_then(Value::as_bool).unwrap_or(true);
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let block = children
                    .get_mut(index)
                    .ok_or_else(|| format!("块索引越界：{index}"))?;
                let mut count = 0usize;
                if let Some(content) = block.get_mut("content").and_then(Value::as_array_mut) {
                    apply_link_in_content(content, find, None, all, &mut count);
                }
                if !find.is_empty() && count == 0 {
                    return Err(format!("第 {index} 块里找不到带链接的文字：{find}"));
                }
                summaries.push(format!("已移除第 {index} 块 {count} 处链接"));
            }
            "set_list" => {
                let from = op
                    .get("from")
                    .or_else(|| op.get("index"))
                    .and_then(Value::as_u64)
                    .ok_or("set_list 缺少 from（或 index）")? as usize;
                let to = op.get("to").and_then(Value::as_u64).map(|value| value as usize).unwrap_or(from);
                let list_type = op.get("type").and_then(Value::as_str).unwrap_or("bullet");
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                if from > to || to >= blocks.len() {
                    return Err(format!(
                        "set_list 范围越界：{from}..{to}（共 {} 个块）",
                        blocks.len()
                    ));
                }
                match list_type {
                    "none" => {
                        let block = &blocks[from];
                        let kind = block.get("type").and_then(Value::as_str).unwrap_or("");
                        if kind != "bulletList" && kind != "orderedList" {
                            return Err(format!("第 {from} 块不是列表（是 {kind}），不能取消列表"));
                        }
                        let mut unwrapped: Vec<Value> = Vec::new();
                        for item in block.get("content").and_then(Value::as_array).into_iter().flatten() {
                            for child in item.get("content").and_then(Value::as_array).into_iter().flatten() {
                                unwrapped.push(child.clone());
                            }
                        }
                        if unwrapped.is_empty() {
                            unwrapped.push(json!({ "type": "paragraph" }));
                        }
                        blocks.splice(from..=from, unwrapped);
                        summaries.push(format!("已取消第 {from} 块的列表"));
                    }
                    "bullet" | "ordered" => {
                        let selected = blocks[from..=to].to_vec();
                        let mut items_out: Vec<Value> = Vec::new();
                        for node in selected {
                            let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
                            if kind != "paragraph" && kind != "heading" {
                                return Err(format!("set_list 只支持把段落/标题转成列表（遇到 {kind}）"));
                            }
                            let content = node.get("content").cloned().unwrap_or(json!([]));
                            let mut paragraph = json!({ "type": "paragraph", "content": content });
                            if let Some(attrs) = node.get("attrs").and_then(Value::as_object) {
                                let mut attrs = attrs.clone();
                                attrs.remove("level");
                                attrs.remove("academicRole");
                                attrs.remove("styleId");
                                if !attrs.is_empty() {
                                    paragraph["attrs"] = Value::Object(attrs);
                                }
                            }
                            items_out.push(json!({ "type": "listItem", "content": [paragraph] }));
                        }
                        let list = json!({
                            "type": if list_type == "ordered" { "orderedList" } else { "bulletList" },
                            "content": items_out
                        });
                        blocks.splice(from..=to, std::iter::once(list));
                        summaries.push(format!("已把第 {from}..{to} 块转成列表"));
                    }
                    other => return Err(format!("set_list.type 只能是 bullet/ordered/none（收到 {other}）")),
                }
            }
            "insert_page_break" => {
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .map(|value| value as usize)
                    .unwrap_or(children.len())
                    .min(children.len());
                children.insert(index, json!({ "type": "pageBreak" }));
                summaries.push(format!("已在索引 {index} 插入分页符"));
            }
            "set_image_align" | "set_image_wrap" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| format!("{kind} 缺少 index"))? as usize;
                let children = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let block = children
                    .get_mut(index)
                    .ok_or_else(|| format!("块索引越界：{index}"))?;
                if block.get("type").and_then(Value::as_str) != Some("image") {
                    return Err(format!("{kind} 只支持图片块（第 {index} 块不是图片）"));
                }
                if !block.get("attrs").is_some_and(Value::is_object) {
                    block["attrs"] = json!({});
                }
                if kind == "set_image_align" {
                    let align = op.get("align").and_then(Value::as_str).unwrap_or("left");
                    if !matches!(align, "left" | "center" | "right") {
                        return Err("align 只能是 left/center/right".into());
                    }
                    block["attrs"]["align"] = json!(align);
                    summaries.push(format!("已设置第 {index} 张图片对齐 → {align}"));
                } else {
                    let wrap = op.get("wrap").and_then(Value::as_str).unwrap_or("none");
                    if !matches!(wrap, "none" | "left" | "right") {
                        return Err("wrap 只能是 none/left/right".into());
                    }
                    if wrap == "none" {
                        if let Some(attrs) = block.get_mut("attrs").and_then(Value::as_object_mut) {
                            attrs.remove("wrap");
                        }
                    } else {
                        block["attrs"]["wrap"] = json!(wrap);
                    }
                    summaries.push(format!("已设置第 {index} 张图片环绕 → {wrap}"));
                }
            }
            "insert_table_row" | "delete_table_row" | "insert_table_column"
            | "delete_table_column" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| format!("{kind} 缺少 index（表格所在块下标）"))? as usize;
                let position = op.get("position").and_then(Value::as_str);
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let block = table_block_mut(blocks, index, kind)?;
                let summary = match kind {
                    "insert_table_row" => {
                        let row = op
                            .get("row")
                            .and_then(Value::as_u64)
                            .ok_or("insert_table_row 缺少 row")? as usize;
                        insert_table_row(block, row, position)?
                    }
                    "delete_table_row" => {
                        let row = op
                            .get("row")
                            .and_then(Value::as_u64)
                            .ok_or("delete_table_row 缺少 row")? as usize;
                        delete_table_row(block, row)?
                    }
                    "insert_table_column" => {
                        let col = op
                            .get("col")
                            .and_then(Value::as_u64)
                            .ok_or("insert_table_column 缺少 col")? as usize;
                        insert_table_column(block, col, position)?
                    }
                    _ => {
                        let col = op
                            .get("col")
                            .and_then(Value::as_u64)
                            .ok_or("delete_table_column 缺少 col")? as usize;
                        delete_table_column(block, col)?
                    }
                };
                summaries.push(format!("表格 {index}：{summary}"));
            }
            "merge_table_cells" | "split_table_cell" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| format!("{kind} 缺少 index（表格所在块下标）"))? as usize;
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let block = table_block_mut(blocks, index, kind)?;
                let summary = if kind == "merge_table_cells" {
                    let row = op
                        .get("row")
                        .and_then(Value::as_u64)
                        .ok_or("merge_table_cells 缺少 row")? as usize;
                    let col = op
                        .get("col")
                        .and_then(Value::as_u64)
                        .ok_or("merge_table_cells 缺少 col")? as usize;
                    let rows = op
                        .get("rows")
                        .and_then(Value::as_u64)
                        .ok_or("merge_table_cells 缺少 rows")? as usize;
                    let cols = op
                        .get("cols")
                        .and_then(Value::as_u64)
                        .ok_or("merge_table_cells 缺少 cols")? as usize;
                    merge_table_cells_json(block, row, col, rows, cols)?
                } else {
                    let row = op
                        .get("row")
                        .and_then(Value::as_u64)
                        .ok_or("split_table_cell 缺少 row")? as usize;
                    let col = op
                        .get("col")
                        .and_then(Value::as_u64)
                        .ok_or("split_table_cell 缺少 col")? as usize;
                    split_table_cell_json(block, row, col)?
                };
                summaries.push(format!("表格 {index}：{summary}"));
            }
            "set_table_cell_align" | "set_table_column_widths" | "set_table_header_row" => {
                let index = op
                    .get("index")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| format!("{kind} 缺少 index（表格所在块下标）"))? as usize;
                let blocks = state
                    .content
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("当前文档缺少 content 数组")?;
                let block = table_block_mut(blocks, index, kind)?;
                let summary = match kind {
                    "set_table_cell_align" => set_table_cell_align(block, op)?,
                    "set_table_column_widths" => set_table_column_widths(block, op)?,
                    _ => {
                        let enabled = op.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                        set_table_header_row(block, enabled)?
                    }
                };
                summaries.push(format!("表格 {index}：{summary}"));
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
                let italic = op.get("italic").and_then(Value::as_bool);
                let underline = op.get("underline").and_then(Value::as_bool);
                let strike = op.get("strike").and_then(Value::as_bool);
                let highlight = op.get("highlight").and_then(|value| match value {
                    Value::String(text) => Some(text.clone()),
                    Value::Bool(true) => Some("FFFF00".to_string()),
                    Value::Bool(false) => Some(String::new()),
                    _ => None,
                });
                let superscript = op.get("superscript").and_then(Value::as_bool);
                let subscript = op.get("subscript").and_then(Value::as_bool);
                let line_height = op.get("lineHeight").and_then(Value::as_str);
                let indent = op.get("indent").and_then(Value::as_u64);
                let first_line_indent = op
                    .get("firstLineIndent")
                    .and_then(Value::as_f64)
                    .filter(|value| *value >= 0.0);

                let style = InlineStyle {
                    font: font.map(str::to_string),
                    size: size.map(str::to_string),
                    color: color.map(str::to_string),
                    bold,
                    italic,
                    underline,
                    strike,
                    highlight,
                    superscript,
                    subscript,
                };
                if style.is_empty()
                    && align.is_none()
                    && line_height.is_none()
                    && indent.is_none()
                    && first_line_indent.is_none()
                {
                    return Err(
                        "set_block_format 至少需要 fontFamily/fontSize/bold/italic/underline/strike/\
highlight/superscript/subscript/color/textAlign/lineHeight/indent/firstLineIndent 之一"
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
                    if let Some(line_height) = line_height {
                        attrs.insert("lineHeight".into(), Value::String(line_height.to_string()));
                    }
                    if let Some(indent) = indent {
                        attrs.insert("indent".into(), json!(indent.min(8)));
                    }
                    if let Some(first_line_indent) = first_line_indent {
                        attrs.insert("firstLineIndent".into(), json!(first_line_indent));
                    }
                }
                // 同步 run 级样式，保证导出 docx 时字体/颜色/斜体等落到 w:rPr。
                apply_inline_style(block, &style);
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
    clear_redo(&history_key("doc", &doc_id));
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
    page_setup: Option<Value>,
    header_text: Option<String>,
    footer_text: Option<String>,
    source_ops: Option<Vec<Value>>,
) -> Result<OfficeDocumentState, String> {
    if !content.is_object() {
        return Err("content 必须是 Tiptap JSON 对象".to_string());
    }
    let state = OfficeDocumentState {
        doc_id: doc_id.clone(),
        title,
        content,
        page_setup,
        header_text,
        footer_text,
        source_ops: source_ops.unwrap_or_default(),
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
    page_setup: Option<Value>,
    header_text: Option<String>,
    footer_text: Option<String>,
    source_ops: Option<Vec<Value>>,
) -> Result<OfficeDocumentState, String> {
    if !content.is_object() {
        return Err("content 必须是 Tiptap JSON 对象".to_string());
    }
    let state = OfficeDocumentState {
        doc_id: doc_id.clone(),
        title,
        content,
        page_setup,
        header_text,
        footer_text,
        source_ops: source_ops.unwrap_or_default(),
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
    let state = {
        let mut map = slide_decks()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(existing) = map.get_mut(&deck_id) {
            // 内容未变化的同步（如收到远端事件后的防抖回写）只同步激活页，不刷 revision/updatedAt，也不抢占其他可见标签的 ACTIVE_SLIDES。
            if existing.slides == slides {
                if !active_slide_id.is_empty() {
                    existing.active_slide_id = active_slide_id;
                }
                return Ok(existing.clone());
            }
            existing.slides = slides;
            existing.active_slide_id = active_slide_id;
            existing.revision = existing.revision.saturating_add(1);
            existing.updated_at = now_ms().max(existing.updated_at.saturating_add(1));
            return Ok(existing.clone());
        }
        let created = SlideDeckState {
            deck_id: deck_id.clone(),
            slides,
            active_slide_id,
            updated_at: now_ms(),
            revision: 1,
            design: None,
        };
        map.insert(deck_id.clone(), created.clone());
        created
    };
    set_active_slide_deck(&deck_id);
    Ok(state)
}

#[tauri::command]
pub fn slide_deck_update(
    deck_id: String,
    slides: Value,
    active_slide_id: String,
    expected_slides: Option<Value>,
) -> Result<SlideDeckState, String> {
    let Some(expected) = expected_slides else {
        return slide_deck_register(deck_id, slides, active_slide_id);
    };
    // 逐页创作与普通同步分开。版本比较、入撤销栈与换页在同一把锁内完成。
    let mut map = slide_decks()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = map.get_mut(&deck_id).ok_or("演示文稿已关闭")?;
    if slides == state.slides {
        return Ok(state.clone());
    }
    if state.slides != expected {
        return Err("画布已变更，请核对后重试".into());
    }
    let pages = slides.as_array().ok_or("页面格式错误")?;
    let index = pages
        .iter()
        .position(|page| page["id"] == active_slide_id)
        .ok_or("缺少生成页")?;
    let before = expected.as_array().ok_or("缺少原始页面")?;
    let append = index == before.len() && pages.len() == index + 1 && &pages[..index] == before;
    let replace = pages.len() == before.len()
        && before[index]["id"] == active_slide_id
        && pages[..index] == before[..index]
        && pages[index + 1..] == before[index + 1..];
    if !(append || replace || pages.len() == 1) || !pages[index]["elements"].is_array() {
        return Err("每次只能提交一张生成页".into());
    }
    let mut undo = serde_json::to_value(&*state).map_err(|error| error.to_string())?;
    undo["generatedPage"] = pages[index].clone();
    push_history(history_key("slide", &deck_id), undo);
    state.slides = slides;
    state.active_slide_id = active_slide_id;
    state.revision = state.revision.saturating_add(1);
    state.updated_at = now_ms().max(state.updated_at.saturating_add(1));
    Ok(state.clone())
}

#[tauri::command]
pub fn slide_deck_active() -> Option<SlideDeckState> {
    active_slide_state()
}

// ---------- 统一原子页面契约：append / insert / replace / replace_placeholder ----------

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlidePagesRequest {
    pub operation_id: String,
    pub mode: String,
    pub pages: Vec<Value>,
    #[serde(default)]
    pub target_slide_id: Option<String>,
    /// None = 未指定该校验；Some(None) = JSON 显式 null 断言边界（无前一页/后一页）；Some(Some(id)) = 指定邻接页 ID。
    /// 必须用自定义 deserialize_with：serde 默认 Option 会把 JSON null 也吞成外层 None。
    #[serde(default, deserialize_with = "deserialize_double_option_string")]
    pub before_slide_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option_string")]
    pub after_slide_id: Option<Option<String>>,
    #[serde(default)]
    pub expected_revision: Option<u64>,
    #[serde(default)]
    pub expected_page: Option<Value>,
    #[serde(default)]
    pub expected_slide_ids: Option<Vec<String>>,
    #[serde(default)]
    pub design: Option<Value>,
    #[serde(default)]
    pub activate: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideMutationOutcome {
    pub state: SlideDeckState,
    pub applied: bool,
    pub operation_id: String,
    pub revision: u64,
    pub affected_slide_ids: Vec<String>,
}

fn deserialize_double_option_string<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    if value.is_null() {
        Ok(Some(None))
    } else if let Some(s) = value.as_str() {
        Ok(Some(Some(s.to_string())))
    } else {
        Err(serde::de::Error::custom("邻接页 ID 必须是字符串或 null"))
    }
}

fn neighbor_matches(rule: &Option<Option<String>>, actual: &Option<String>) -> bool {
    match rule {
        None => true,
        Some(None) => actual.is_none(),
        Some(Some(expected)) => actual.as_deref() == Some(expected.as_str()),
    }
}

fn unique_page_index(pages: &[Value], id: &str, label: &str) -> Result<usize, String> {
    let matches: Vec<usize> = pages
        .iter()
        .enumerate()
        .filter(|(_, p)| p.get("id").and_then(Value::as_str) == Some(id))
        .map(|(i, _)| i)
        .collect();
    if matches.is_empty() {
        return Err(format!("conflict:{label}_missing:找不到指定页面 {id}"));
    }
    if matches.len() > 1 {
        return Err(format!("conflict:duplicate_id:页面 ID 不唯一 {id}"));
    }
    Ok(matches[0])
}

fn validate_new_slide_pages(pages: &[Value]) -> Result<(), String> {
    if pages.is_empty() || pages.len() > 50 {
        return Err("pages 必须包含 1–50 页".into());
    }
    for page in pages {
        let obj = page.as_object().ok_or("页面必须是对象")?;
        let id = obj.get("id").and_then(Value::as_str).unwrap_or("");
        if id.is_empty() || id.len() > 128 {
            return Err("页面缺少有效 id".into());
        }
        if !obj.get("title").is_some_and(Value::is_string) {
            return Err("页面 title 必须是字符串".into());
        }
        let elements = obj.get("elements").and_then(Value::as_array).ok_or("页面 elements 必须是数组")?;
        for el in elements {
            let eo = el.as_object().ok_or("文本元素必须是对象")?;
            if !eo.get("text").is_some_and(Value::is_string) || !valid_finite_in(&eo.get("fontSize").cloned().unwrap_or(Value::Null), 1.0, 300.0) {
                return Err("页面包含非法文本内容或字号".into());
            }
            for k in ["x", "y", "width"] {
                if !valid_finite_in(&eo.get(k).cloned().unwrap_or(Value::Null), -100.0, 10_000.0) {
                    return Err(format!("页面文本元素 {k} 坐标非法"));
                }
            }
        }
        for key in ["shapes", "images", "tables", "charts", "smartarts"] {
            if let Some(v) = obj.get(key) {
                if !v.is_null() && !v.is_array() {
                    return Err(format!("页面 {key} 必须是数组"));
                }
            }
        }
        if let Some(images) = obj.get("images").and_then(Value::as_array) {
            for im in images {
                let src = im.get("src").and_then(Value::as_str).unwrap_or("");
                if !src.starts_with("data:image/") {
                    return Err("页面图片必须是内嵌 data:image 数据，不允许外部 URL".into());
                }
            }
        }
    }
    Ok(())
}

fn resolve_insert_pos(pages: &[Value], req: &SlidePagesRequest) -> Result<usize, String> {
    match &req.before_slide_id {
        Some(None) => {
            if let Some(after) = &req.after_slide_id {
                match after {
                    None => {
                        if !pages.is_empty() {
                            return Err("conflict:anchor:起始位置断言失败".into());
                        }
                    }
                    Some(aid) => {
                        let first_id = pages.first().and_then(|p| p.get("id")).and_then(Value::as_str);
                        if first_id != Some(aid.as_str()) {
                            return Err("conflict:anchor:起始页已变化，请重新确认插入位置".into());
                        }
                    }
                }
            }
            Ok(0)
        }
        Some(Some(bid)) => {
            let bi = unique_page_index(pages, bid, "anchor")?;
            let pos = bi + 1;
            match &req.after_slide_id {
                None => Ok(pos),
                Some(None) => {
                    if pos != pages.len() {
                        return Err("conflict:anchor:插入位置不在末尾，前后锚点不一致".into());
                    }
                    Ok(pos)
                }
                Some(Some(aid)) => {
                    let actual_after = pages.get(pos).and_then(|p| p.get("id")).and_then(Value::as_str);
                    if actual_after != Some(aid.as_str()) {
                        return Err("conflict:anchor:前后页锚点不再相邻，请重新确认插入位置".into());
                    }
                    Ok(pos)
                }
            }
        }
        None => {
            if let Some(after) = &req.after_slide_id {
                if let Some(aid) = after {
                    return unique_page_index(pages, aid, "anchor");
                }
            }
            Ok(pages.len())
        }
    }
}

/// 纯状态迁移核心：在同一临界区内由外层完成加锁、入撤销栈与持久化。
fn apply_pages_to_state(
    state: &mut SlideDeckState,
    req: &SlidePagesRequest,
    applied_ops: &mut Vec<AppliedSlideOp>,
) -> Result<(bool, Vec<String>, Value), String> {
    if req.operation_id.trim().is_empty() || req.operation_id.len() > 128 {
        return Err("operationId 无效".into());
    }
    let fingerprint = json!({
        "mode": req.mode,
        "pages": req.pages,
        "targetSlideId": req.target_slide_id,
        "beforeSlideId": req.before_slide_id,
        "afterSlideId": req.after_slide_id,
    });
    // 幂等检查必须先于版本与锚点检查：重试时 revision 已推进是正常情况。
    if let Some(record) = applied_ops.iter().find(|r| r.operation_id == req.operation_id) {
        if record.fingerprint != fingerprint {
            return Err("conflict:operation_id:操作 ID 已用于不同的页面内容".into());
        }
        let ids = match req.mode.as_str() {
            "replace" => req.target_slide_id.clone().into_iter().collect(),
            _ => req.pages.iter().filter_map(|p| p.get("id").and_then(Value::as_str).map(str::to_string)).collect(),
        };
        return Ok((false, ids, Value::Null));
    }

    validate_new_slide_pages(&req.pages)?;
    if let Some(expected_rev) = req.expected_revision {
        if state.revision != expected_rev {
            return Err(format!("conflict:revision:expected={expected_rev},actual={}，请核对后重试", state.revision));
        }
    }

    let current_pages = state.slides.as_array().cloned().ok_or("页面格式错误")?;
    let current_ids: Vec<String> = current_pages
        .iter()
        .filter_map(|p| p.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    let before_active = state.active_slide_id.clone();
    let mut next_pages = current_pages.clone();
    let affected_ids: Vec<String>;
    let scope: Value;

    match req.mode.as_str() {
        "append" => {
            for p in &req.pages {
                let id = p["id"].as_str().unwrap_or_default();
                if current_ids.iter().any(|cid| cid == id) {
                    return Err(format!("conflict:duplicate_id:生成页 ID 已存在 {id}"));
                }
            }
            let pos = if req.before_slide_id.is_none() && req.after_slide_id.is_none() {
                next_pages.len()
            } else {
                resolve_insert_pos(&next_pages, req)?
            };
            for (offset, p) in req.pages.iter().enumerate() {
                next_pages.insert(pos + offset, p.clone());
            }
            affected_ids = req.pages.iter().filter_map(|p| p["id"].as_str().map(str::to_string)).collect();
            scope = json!({ "undoMode": "insert", "insertedIds": affected_ids, "insertedPages": req.pages });
        }
        "insert" => {
            if req.pages.len() != 1 {
                return Err("insert 模式每次提交 1 页".into());
            }
            let id = req.pages[0]["id"].as_str().unwrap_or_default();
            if current_ids.iter().any(|cid| cid == id) {
                return Err(format!("conflict:duplicate_id:生成页 ID 已存在 {id}"));
            }
            let pos = resolve_insert_pos(&next_pages, req)?;
            next_pages.insert(pos, req.pages[0].clone());
            affected_ids = vec![id.to_string()];
            scope = json!({ "undoMode": "insert", "insertedIds": affected_ids, "insertedPages": req.pages });
        }
        "replace" => {
            if req.pages.len() != 1 {
                return Err("replace 模式每次只替换 1 页".into());
            }
            let target = req.target_slide_id.as_deref().ok_or("replace 缺少 targetSlideId")?;
            if req.pages[0]["id"].as_str() != Some(target) {
                return Err("replace 必须保留目标页稳定 ID".into());
            }
            let idx = unique_page_index(&next_pages, target, "target")?;
            if let Some(expected) = &req.expected_page {
                if &next_pages[idx] != expected {
                    return Err("conflict:target_modified:目标页已被手工修改，未覆盖原修改".into());
                }
            }
            let left_id = if idx == 0 { None } else { next_pages[idx - 1].get("id").and_then(Value::as_str).map(str::to_string) };
            let right_id = if idx + 1 >= next_pages.len() { None } else { next_pages[idx + 1].get("id").and_then(Value::as_str).map(str::to_string) };
            if !neighbor_matches(&req.before_slide_id, &left_id) || !neighbor_matches(&req.after_slide_id, &right_id) {
                return Err("conflict:anchor:目标页邻接页已变化，请核对后重试".into());
            }
            let before_page = next_pages[idx].clone();
            next_pages[idx] = req.pages[0].clone();
            affected_ids = vec![target.to_string()];
            scope = json!({ "undoMode": "replace", "targetSlideId": target, "beforePage": before_page, "afterPage": req.pages[0] });
        }
        "replace_placeholder" => {
            if req.pages.len() != 1 {
                return Err("replace_placeholder 每次替换 1 页".into());
            }
            let expected_ids = req.expected_slide_ids.as_ref().ok_or("replace_placeholder 需要 expectedSlideIds 基线校验")?;
            if *expected_ids != current_ids {
                return Err("conflict:baseline_ids:文稿页面结构已变化，未替换原稿".into());
            }
            for p in &req.pages {
                let id = p["id"].as_str().unwrap_or_default();
                if current_ids.iter().any(|cid| cid == id) {
                    return Err(format!("conflict:duplicate_id:生成页 ID 与原稿冲突 {id}"));
                }
            }
            next_pages = vec![req.pages[0].clone()];
            affected_ids = vec![req.pages[0]["id"].as_str().unwrap_or_default().to_string()];
            scope = json!({ "undoMode": "replace_placeholder", "beforeSlides": current_pages, "afterPages": req.pages });
        }
        other => return Err(format!("不支持的页面提交模式：{other}")),
    }

    // 全局 ID 唯一与至少一页约束
    let final_ids: Vec<&str> = next_pages.iter().filter_map(|p| p.get("id").and_then(Value::as_str)).collect();
    let unique_set: std::collections::HashSet<&str> = final_ids.iter().copied().collect();
    if next_pages.is_empty() || unique_set.len() != final_ids.len() {
        return Err("提交后页面为空或存在重复 ID".into());
    }

    state.slides = Value::Array(next_pages.clone());
    if let Some(design) = &req.design {
        if design.is_object() {
            state.design = Some(design.clone());
        }
    }
    let new_active = if req.activate == Some(false) && final_ids.contains(&state.active_slide_id.as_str()) {
        state.active_slide_id.clone()
    } else {
        affected_ids.first().cloned().unwrap_or(before_active)
    };
    state.active_slide_id = if final_ids.contains(&new_active.as_str()) {
        new_active
    } else {
        final_ids[0].to_string()
    };
    state.revision = state.revision.saturating_add(1);
    state.updated_at = now_ms().max(state.updated_at.saturating_add(1));

    applied_ops.push(AppliedSlideOp {
        operation_id: req.operation_id.clone(),
        fingerprint,
    });
    if applied_ops.len() > APPLIED_OPS_LIMIT {
        applied_ops.remove(0);
    }

    Ok((true, affected_ids, scope))
}

fn commit_slide_pages_core(
    deck_id: &str,
    req: &SlidePagesRequest,
) -> Result<SlideMutationOutcome, String> {
    let mut map = slide_decks()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = map.get_mut(deck_id).ok_or("演示文稿已关闭")?;
    let mut ops_map = slide_applied_ops()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let ops_vec = ops_map.entry(deck_id.to_string()).or_default();
    let previous = state.clone();
    let (applied, affected_ids, scope) = apply_pages_to_state(state, req, ops_vec)?;
    if applied {
        let mut undo = serde_json::to_value(&previous).map_err(|e| e.to_string())?;
        undo["undoKind"] = json!("slidePagesV1");
        undo["undoScope"] = scope;
        undo["generatedPage"] = req.pages[0].clone();
        undo["operationId"] = json!(req.operation_id);
        push_history(history_key("slide", deck_id), undo);
        clear_redo(&history_key("slide", deck_id));
    }
    let result = SlideMutationOutcome {
        state: state.clone(),
        applied,
        operation_id: req.operation_id.clone(),
        revision: state.revision,
        affected_slide_ids: affected_ids,
    };
    Ok(result)
}

fn pending_requests_for(deck_id: &str) -> Vec<Value> {
    let map = slide_design_requests()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    map.get(deck_id)
        .map(|list| {
            list.iter()
                .filter(|r| r.get("status").and_then(Value::as_str) == Some("pending"))
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

fn is_nonblank_add_slide(op: &Value) -> bool {
    op.get("op").and_then(Value::as_str) == Some("add_slide")
        && op.get("blank").and_then(Value::as_bool) != Some(true)
        && op.get("explicitBlank").and_then(Value::as_bool) != Some(true)
}

enum SlideOpRouting {
    Direct,
    Delegate,
    RejectMixed,
}

fn route_slide_ops(ops: &[Value]) -> SlideOpRouting {
    let nonblank_count = ops.iter().filter(|op| is_nonblank_add_slide(op)).count();
    if nonblank_count == 0 {
        SlideOpRouting::Direct
    } else if nonblank_count == ops.len() {
        SlideOpRouting::Delegate
    } else {
        SlideOpRouting::RejectMixed
    }
}

/// MCP / apply_ops 统一入口：非空白 add_slide 委派到创作大纲流程；显式 blank:true 保留直接空白页。
fn handle_slide_apply(
    app: &AppHandle,
    deck_id: Option<String>,
    ops: &Value,
) -> Result<Value, String> {
    let ops_arr = ops.as_array().ok_or_else(|| "ops 必须是数组".to_string())?;
    if ops_arr.is_empty() {
        return Err("ops 不能为空数组".into());
    }
    let resolved_deck = deck_id
        .or_else(active_slide_deck_id)
        .ok_or_else(|| "没有打开的演示文稿".to_string())?;
    match route_slide_ops(ops_arr) {
        SlideOpRouting::RejectMixed => Err(
            "add_slide 默认接入创作大纲流程，不能与 add_text 等其他 op 混在同一批次；只有用户明确要求空白页时才给 add_slide 传 blank: true".into(),
        ),
        SlideOpRouting::Delegate => {
            let (summaries, new_events) = queue_slide_design_requests(&resolved_deck, ops_arr)?;
            for ev in &new_events {
                let _ = app.emit("office://slide-design-request", ev);
            }
            let current = slide_state_for(&resolved_deck).ok_or_else(|| format!("deck 不存在：{resolved_deck}"))?;
            let mut value = serde_json::to_value(&current).map_err(|e| e.to_string())?;
            value["delegated"] = json!(true);
            value["status"] = json!("awaiting_outline_confirmation");
            value["requests"] = Value::Array(summaries);
            value["note"] = json!("新增页已交给演示创作流程：对话卡片将展示新增大纲并复用文稿已确认风格与素材偏好，用户确认后生成写入。当前尚未新增页面，请勿重复调用 add_slide 或对未生成页调用 add_text。");
            Ok(value)
        }
        SlideOpRouting::Direct => {
            let state = apply_slide_ops_and_emit(app, Some(resolved_deck), ops)?;
            serde_json::to_value(state).map_err(|e| e.to_string())
        }
    }
}

fn queue_slide_design_requests(
    resolved_deck: &str,
    ops_arr: &[Value],
) -> Result<(Vec<Value>, Vec<Value>), String> {
    let current = slide_state_for(resolved_deck).ok_or_else(|| format!("deck 不存在：{resolved_deck}"))?;
    let mut new_events: Vec<Value> = Vec::new();
    let mut summaries: Vec<Value> = Vec::new();
    {
        let mut all_reqs = slide_design_requests()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let list = all_reqs.entry(resolved_deck.to_string()).or_default();
        for (idx, op) in ops_arr.iter().enumerate() {
            let title = op.get("title").and_then(Value::as_str).unwrap_or("新增页面").to_string();
            let instruction = op.get("instruction").or_else(|| op.get("prompt")).and_then(Value::as_str).unwrap_or(&title).to_string();
            let index_val = op.get("index").and_then(Value::as_u64);
            let after_id = op.get("afterSlideId").and_then(Value::as_str).map(str::to_string);
            let fingerprint = format!("{resolved_deck}|{title}|{instruction}|{index_val:?}|{after_id:?}|rev:{}", current.revision);
            let explicit_op_id = op.get("operationId").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 128).map(str::to_string);

            let existing = list.iter().find(|r| {
                let same_op = explicit_op_id.as_ref().is_some_and(|id| r.get("operationId").and_then(Value::as_str) == Some(id.as_str()));
                let same_fp = r.get("fingerprint").and_then(Value::as_str) == Some(fingerprint.as_str()) && r.get("status").and_then(Value::as_str) != Some("completed");
                same_op || same_fp
            }).cloned();

            let entry = if let Some(found) = existing {
                found
            } else {
                let request_id = format!("sreq-{}", uuid::Uuid::new_v4().simple());
                let operation_id = explicit_op_id.unwrap_or_else(|| format!("sop-{}", uuid::Uuid::new_v4().simple()));
                let kind = if index_val.is_some() || after_id.is_some() { "insert" } else { "continue" };
                let created = json!({
                    "requestId": request_id,
                    "operationId": operation_id,
                    "deckId": resolved_deck,
                    "kind": kind,
                    "title": title,
                    "instruction": instruction,
                    "index": index_val,
                    "afterPageId": after_id,
                    "expectedUpdatedAt": current.updated_at,
                    "revision": current.revision,
                    "status": "pending",
                    "createdAt": now_ms(),
                    "fingerprint": fingerprint,
                });
                list.push(created.clone());
                while list.len() > DESIGN_REQUEST_LIMIT {
                    if let Some(pos) = list.iter().position(|r| r.get("status").and_then(Value::as_str) == Some("completed")) {
                        list.remove(pos);
                    } else {
                        list.remove(0);
                    }
                }
                new_events.push(created.clone());
                created
            };
            summaries.push(json!({
                "requestId": entry.get("requestId"),
                "operationId": entry.get("operationId"),
                "title": entry.get("title"),
                "status": entry.get("status"),
                "order": idx,
            }));
        }
    }
    Ok((summaries, new_events))
}

#[tauri::command]
pub fn slide_deck_apply_ops(
    app: AppHandle,
    deck_id: Option<String>,
    ops: Value,
) -> Result<Value, String> {
    handle_slide_apply(&app, deck_id, &ops)
}

#[tauri::command]
pub fn slide_deck_apply_pages(
    app: AppHandle,
    deck_id: String,
    request: SlidePagesRequest,
) -> Result<SlideMutationOutcome, String> {
    let outcome = commit_slide_pages_core(&deck_id, &request)?;
    if outcome.applied {
        let _ = app.emit("office://slides", &outcome.state);
    }
    Ok(outcome)
}

#[tauri::command]
pub fn slide_deck_get(deck_id: String) -> Option<SlideDeckState> {
    slide_state_for(&deck_id)
}

#[tauri::command]
pub fn slide_deck_save_design(deck_id: String, design: Value) -> Result<(), String> {
    if !design.is_object() {
        return Err("design 必须是对象".into());
    }
    let mut map = slide_decks()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = map.get_mut(&deck_id).ok_or("演示文稿未注册")?;
    state.design = Some(design);
    Ok(())
}

#[tauri::command]
pub fn slide_deck_activate(deck_id: String) -> Result<(), String> {
    if slide_state_for(&deck_id).is_none() {
        return Err(format!("deck 不存在：{deck_id}"));
    }
    set_active_slide_deck(&deck_id);
    Ok(())
}

#[tauri::command]
pub fn slide_design_pending(deck_id: Option<String>) -> Vec<Value> {
    match deck_id {
        Some(id) => pending_requests_for(&id),
        None => {
            let map = slide_design_requests()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            map.values()
                .flat_map(|list| list.iter())
                .filter(|r| r.get("status").and_then(Value::as_str) == Some("pending"))
                .cloned()
                .collect()
        }
    }
}

#[tauri::command]
pub fn slide_design_ack(deck_id: String, request_ids: Vec<String>) -> Result<(), String> {
    let mut map = slide_design_requests()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(list) = map.get_mut(&deck_id) {
        for item in list.iter_mut() {
            let id_match = item.get("requestId").and_then(Value::as_str).is_some_and(|id| request_ids.contains(&id.to_string()));
            if id_match {
                item["status"] = json!("accepted");
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn slide_design_complete(deck_id: String, operation_ids: Vec<String>) -> Result<(), String> {
    let mut map = slide_design_requests()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(list) = map.get_mut(&deck_id) {
        for item in list.iter_mut() {
            let op_match = item.get("operationId").and_then(Value::as_str).is_some_and(|id| operation_ids.contains(&id.to_string()));
            if op_match {
                item["status"] = json!("completed");
            }
        }
    }
    Ok(())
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
    // 当前状态压入 redo 栈，支持多级撤销/重做
    if let Some(current) = state_for(&doc_id) {
        if let Ok(value) = serde_json::to_value(current) {
            push_redo(history_key("doc", &doc_id), value);
        }
    }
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
pub fn office_doc_redo(
    app: AppHandle,
    doc_id: Option<String>,
) -> Result<OfficeDocumentState, String> {
    let doc_id = doc_id
        .or_else(active_doc_id)
        .ok_or_else(|| "没有打开的 Office 文档".to_string())?;
    let value = pop_redo(&history_key("doc", &doc_id))
        .ok_or_else(|| "没有可重做的 AI 修改".to_string())?;
    let mut state: OfficeDocumentState =
        serde_json::from_value(value).map_err(|error| error.to_string())?;
    if let Some(current) = state_for(&doc_id) {
        if let Ok(value) = serde_json::to_value(current) {
            push_history(history_key("doc", &doc_id), value);
        }
    }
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
    let state = undo_slide_state(deck_id)?;
    let _ = app.emit("office://slides", &state);
    Ok(state)
}

const UNDO_CONFLICT_MSG: &str = "生成页已被修改或移动，未撤销以保留手工编辑";

fn array_of<'a>(value: &'a Value, key: &str) -> Result<&'a Vec<Value>, String> {
    value.get(key).and_then(Value::as_array).ok_or_else(|| format!("撤销记录缺少 {key}"))
}

/// 计算 slidePagesV1 逆操作后的新页面数组（只计算不改共享状态；任一步冲突立即返回 Err）。
fn compute_scoped_undo(scope: &Value, current_pages: &[Value]) -> Result<Vec<Value>, String> {
    let mode = scope.get("undoMode").and_then(Value::as_str).unwrap_or("");
    let mut next = current_pages.to_vec();
    match mode {
        "insert" => {
            let ids: Vec<&str> = array_of(scope, "insertedIds")?.iter().filter_map(Value::as_str).collect();
            let pages = array_of(scope, "insertedPages")?;
            if ids.len() != pages.len() || ids.is_empty() {
                return Err("撤销记录 insertedIds 与 insertedPages 不匹配".into());
            }
            for (id, expected) in ids.iter().zip(pages.iter()) {
                let idx = unique_page_index(&next, id, "undo").map_err(|_| UNDO_CONFLICT_MSG.to_string())?;
                if &next[idx] != expected {
                    return Err(UNDO_CONFLICT_MSG.into());
                }
            }
            next.retain(|p| !p.get("id").and_then(Value::as_str).is_some_and(|id| ids.contains(&id)));
        }
        "replace" => {
            let target = scope.get("targetSlideId").and_then(Value::as_str).ok_or("撤销记录缺少 targetSlideId")?;
            let before = scope.get("beforePage").ok_or("撤销记录缺少 beforePage")?;
            let after = scope.get("afterPage").ok_or("撤销记录缺少 afterPage")?;
            let idx = unique_page_index(&next, target, "undo").map_err(|_| UNDO_CONFLICT_MSG.to_string())?;
            if &next[idx] != after {
                return Err(UNDO_CONFLICT_MSG.into());
            }
            next[idx] = before.clone();
        }
        "replace_placeholder" => {
            let before_slides = array_of(scope, "beforeSlides")?;
            let after_pages = array_of(scope, "afterPages")?;
            if before_slides.is_empty() || after_pages.is_empty() {
                return Err("撤销记录 replace_placeholder 为空".into());
            }
            let mut positions: Vec<usize> = Vec::new();
            for expected in after_pages {
                let id = expected.get("id").and_then(Value::as_str).unwrap_or("");
                let idx = unique_page_index(&next, id, "undo").map_err(|_| UNDO_CONFLICT_MSG.to_string())?;
                if &next[idx] != expected {
                    return Err(UNDO_CONFLICT_MSG.into());
                }
                positions.push(idx);
            }
            positions.sort_unstable();
            let insert_at = positions[0];
            let remove_ids: Vec<String> = positions.iter().map(|i| next[*i]["id"].as_str().unwrap_or("").to_string()).collect();
            next.retain(|p| !p.get("id").and_then(Value::as_str).is_some_and(|id| remove_ids.iter().any(|r| r == id)));
            let clamped = insert_at.min(next.len());
            for (off, p) in before_slides.iter().enumerate() {
                next.insert(clamped + off, p.clone());
            }
        }
        "diff" => {
            for change in array_of(scope, "changes")? {
                let id = change.get("id").and_then(Value::as_str).unwrap_or("");
                let before = change.get("before").ok_or("diff change 缺少 before")?;
                let after = change.get("after").ok_or("diff change 缺少 after")?;
                let idx = unique_page_index(&next, id, "undo").map_err(|_| UNDO_CONFLICT_MSG.to_string())?;
                if &next[idx] != after {
                    return Err(UNDO_CONFLICT_MSG.into());
                }
                next[idx] = before.clone();
            }
            for ins in array_of(scope, "inserted")? {
                let id = ins.get("id").and_then(Value::as_str).unwrap_or("");
                let page = ins.get("page").ok_or("diff inserted 缺少 page")?;
                let idx = unique_page_index(&next, id, "undo").map_err(|_| UNDO_CONFLICT_MSG.to_string())?;
                if &next[idx] != page {
                    return Err(UNDO_CONFLICT_MSG.into());
                }
                next.remove(idx);
            }
            for rem in array_of(scope, "removed")? {
                let id = rem.get("id").and_then(Value::as_str).unwrap_or("");
                if next.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(id)) {
                    return Err(UNDO_CONFLICT_MSG.into());
                }
                let page = rem.get("page").ok_or("diff removed 缺少 page")?;
                let orig_idx = rem.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                next.insert(orig_idx.min(next.len()), page.clone());
            }
        }
        _ => return Err("不支持的撤销记录类型".into()),
    }
    if next.is_empty() {
        return Err("撤销后将没有任何幻灯片，已保留当前文稿".into());
    }
    Ok(next)
}

fn undo_slide_state(deck_id: String) -> Result<SlideDeckState, String> {
    let state = {
        let mut map = slide_decks()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let current = map.get(&deck_id).cloned().ok_or("演示文稿已关闭")?;
        let key = history_key("slide", &deck_id);
        let mut hmap = history()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let stack = hmap.get_mut(&key).ok_or("没有可撤销的 AI 修改")?;
        let value = stack.last().cloned().ok_or("没有可撤销的 AI 修改")?;
        let previous_state: SlideDeckState =
            serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;

        let (next_slides, before_active_fallback) = if value.get("undoKind").and_then(Value::as_str) == Some("slidePagesV1") {
            let scope = value.get("undoScope").ok_or("撤销记录缺少 undoScope")?;
            let pages = current.slides.as_array().ok_or("页面格式错误")?;
            (compute_scoped_undo(scope, pages)?, scope.get("beforeActiveSlideId").and_then(Value::as_str).map(str::to_string))
        } else if let Some(generated) = value.get("generatedPage") {
            let pages = current.slides.as_array().ok_or("页面格式错误")?;
            let old = previous_state.slides.as_array().ok_or("缺少原始页面")?;
            let replace = old.iter().position(|page| page["id"] == generated["id"]);
            let index = replace.unwrap_or_else(|| if pages.len() == 1 { 0 } else { old.len() });
            if pages.get(index) != Some(generated)
                || (replace.is_none() && pages.len() != index + 1)
            {
                return Err(UNDO_CONFLICT_MSG.into());
            }
            // 仅撤销本页，保留用户在其他页面的手工编辑。
            if replace.is_some() {
                let mut restored = pages.clone();
                restored[index] = old[index].clone();
                (restored, Some(previous_state.active_slide_id.clone()))
            } else if index > 0 {
                (pages[..index].to_vec(), Some(previous_state.active_slide_id.clone()))
            } else {
                (old.clone(), Some(previous_state.active_slide_id.clone()))
            }
        } else {
            (previous_state.slides.as_array().ok_or("缺少原始页面")?.clone(), Some(previous_state.active_slide_id.clone()))
        };

        let ids_now: Vec<&str> = next_slides.iter().filter_map(|p| p.get("id").and_then(Value::as_str)).collect();
        let next_active = if ids_now.contains(&current.active_slide_id.as_str()) {
            current.active_slide_id.clone()
        } else if let Some(fb) = before_active_fallback.filter(|id| ids_now.contains(&id.as_str())) {
            fb
        } else {
            ids_now.first().map(|s| s.to_string()).unwrap_or_default()
        };

        stack.pop();
        let mut next_state = current.clone();
        next_state.slides = Value::Array(next_slides);
        next_state.active_slide_id = next_active;
        next_state.revision = current.revision.saturating_add(1);
        next_state.updated_at = now_ms().max(current.updated_at.saturating_add(1));
        map.insert(deck_id.clone(), next_state.clone());
        next_state
    };
    set_active_slide_deck(&deck_id);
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

const MARK_KEYS: [&str; 6] = [
    "bold",
    "italic",
    "underline",
    "strike",
    "superscript",
    "subscript",
];

fn text_background(node: &Value) -> Option<String> {
    node.get("marks")
        .and_then(Value::as_array)?
        .iter()
        .find(|mark| mark.get("type").and_then(Value::as_str) == Some("textStyle"))
        .and_then(|mark| mark.get("attrs"))
        .and_then(|attrs| attrs.get("backgroundColor"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// 统计文字节点里各 mark 的出现次数（用于判断“整段都是加粗”等）。
fn collect_mark_stats(
    node: &Value,
    counts: &mut [usize; MARK_KEYS.len()],
    total: &mut usize,
    highlighted: &mut usize,
) {
    if node.get("type").and_then(Value::as_str) == Some("text") {
        *total += 1;
        let marks = node.get("marks").and_then(Value::as_array);
        for (index, key) in MARK_KEYS.iter().enumerate() {
            let has = marks
                .map(|marks| {
                    marks
                        .iter()
                        .any(|mark| mark.get("type").and_then(Value::as_str) == Some(*key))
                })
                .unwrap_or(false);
            if has {
                counts[index] += 1;
            }
        }
        if text_background(node).is_some() {
            *highlighted += 1;
        }
        return;
    }
    if let Some(children) = node.get("content").and_then(Value::as_array) {
        for child in children {
            collect_mark_stats(child, counts, total, highlighted);
        }
    }
}

/// 块级格式摘要：给 Agent “先看再改”用。
fn block_format_json(node: &Value) -> Value {
    let mut out = serde_json::Map::new();
    let attrs = node.get("attrs");
    for key in [
        "fontFamily",
        "fontSize",
        "textAlign",
        "lineHeight",
        "firstLineIndent",
        "academicRole",
        "styleId",
    ] {
        if let Some(value) = attrs.and_then(|attrs| attrs.get(key)) {
            if !value.is_null() {
                let out_key = if key == "textAlign" { "align" } else { key };
                out.insert(out_key.to_string(), value.clone());
            }
        }
    }
    if let Some(indent) = attrs.and_then(|attrs| attrs.get("indent")).and_then(Value::as_u64) {
        if indent > 0 {
            out.insert("indent".into(), json!(indent));
        }
    }
    let mut counts = [0usize; MARK_KEYS.len()];
    let mut total = 0usize;
    let mut highlighted = 0usize;
    collect_mark_stats(node, &mut counts, &mut total, &mut highlighted);
    if total > 0 {
        for (index, key) in MARK_KEYS.iter().enumerate() {
            out.insert(key.to_string(), json!(counts[index] == total));
        }
        out.insert("highlight".into(), json!(highlighted == total));
    }
    Value::Object(out)
}

/// 紧凑文档视图：只给块索引 + 文本片段，避免整篇 JSON 把上下文撑爆。
fn compact_document(
    state: &OfficeDocumentState,
    from: usize,
    count: usize,
    max_chars: usize,
    query: Option<&str>,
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

    let needle = query.map(|value| value.trim().to_lowercase()).filter(|value| !value.is_empty());
    let matched_total = needle
        .as_ref()
        .map(|needle| {
            blocks
                .iter()
                .filter(|node| json_text(node).to_lowercase().contains(needle))
                .count()
        })
        .unwrap_or(0);
    let indices: Vec<usize> = match &needle {
        Some(needle) => blocks
            .iter()
            .enumerate()
            .filter(|(_, node)| json_text(node).to_lowercase().contains(needle))
            .map(|(index, _)| index)
            .skip(from)
            .take(count)
            .collect(),
        None => (from..blocks.len().min(from.saturating_add(count))).collect(),
    };

    for index in indices.iter().copied() {
        let node = &blocks[index];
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
        if kind == "paragraph" || kind == "heading" || kind == "blockquote" {
            entry["format"] = block_format_json(node);
        }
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
            // 列宽（第一行各格 colwidth 的第一个值）与单元格对齐
            let mut widths: Vec<Value> = Vec::new();
            if let Some(first_row) = rows.first() {
                for cell in first_row
                    .get("content")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    let width = cell
                        .get("attrs")
                        .and_then(|attrs| attrs.get("colwidth"))
                        .and_then(Value::as_array)
                        .and_then(|items| items.first())
                        .cloned()
                        .unwrap_or(Value::Null);
                    widths.push(width);
                }
            }
            entry["colWidths"] = Value::Array(widths);
            let mut aligns: Vec<String> = Vec::new();
            for row in &rows {
                for cell in row.get("content").and_then(Value::as_array).into_iter().flatten() {
                    let align = cell
                        .get("attrs")
                        .and_then(|attrs| attrs.get("align"))
                        .and_then(Value::as_str)
                        .unwrap_or("left");
                    if !aligns.contains(&align.to_string()) {
                        aligns.push(align.to_string());
                    }
                }
            }
            entry["cellAlign"] = match aligns.len() {
                0 => json!(null),
                1 => json!(aligns[0]),
                _ => json!("mixed"),
            };
            entry["headerRow"] = json!(
                rows.first()
                    .and_then(|row| row.get("content"))
                    .and_then(Value::as_array)
                    .and_then(|cells| cells.first())
                    .map(|cell| cell.get("type").and_then(Value::as_str) == Some("tableHeader"))
                    .unwrap_or(false)
            );
        }
        entries.push(entry);
        if cut {
            break;
        }
    }

    let end = indices.last().map(|index| index + 1).unwrap_or(from);
    let more = match &needle {
        Some(_) => indices.len() < matched_total.saturating_sub(from),
        None => end < blocks.len(),
    };
    json!({
        "docId": state.doc_id,
        "title": state.title,
        "blockCount": blocks.len(),
        "charCount": doc_char_count(&blocks),
        "range": { "from": from, "to": end },
        "blocks": entries,
        "outline": compact_outline(&blocks),
        "pageSetup": state.page_setup,
        "headerText": state.header_text,
        "footerText": state.footer_text,
        "pendingDocxOps": state.source_ops.len(),
        "pendingDocxOpLabels": state
            .source_ops
            .iter()
            .take(10)
            .map(source_op_label)
            .collect::<Vec<_>>(),
        "truncated": truncated || more,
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

fn text_node(text: &str, marks: Vec<Value>) -> Value {
    let mut node = json!({ "type": "text", "text": text });
    if !marks.is_empty() {
        node["marks"] = Value::Array(marks);
    }
    node
}

/// `runs: [{text, bold?, italic?, underline?, strike?, color?, highlight?, href?}]`
fn runs_content(op: &Value) -> Result<Option<Vec<Value>>, String> {
    let Some(runs) = op.get("runs") else {
        return Ok(None);
    };
    let runs = runs.as_array().ok_or("runs 必须是数组")?;
    let mut content = Vec::new();
    for run in runs {
        let text = run
            .get("text")
            .and_then(Value::as_str)
            .ok_or("runs[].text 必须是字符串")?;
        if text.is_empty() {
            continue;
        }
        let mut marks = Vec::new();
        for (key, kind) in [
            ("bold", "bold"),
            ("italic", "italic"),
            ("underline", "underline"),
            ("strike", "strike"),
        ] {
            if run.get(key).and_then(Value::as_bool).unwrap_or(false) {
                marks.push(json!({ "type": kind }));
            }
        }
        let color = run.get("color").and_then(Value::as_str);
        let highlight = run.get("highlight").and_then(Value::as_str);
        if color.is_some() || highlight.is_some() {
            let mut attrs = serde_json::Map::new();
            if let Some(color) = color {
                attrs.insert("color".into(), json!(color));
            }
            if let Some(highlight) = highlight {
                attrs.insert("backgroundColor".into(), json!(highlight));
            }
            marks.push(json!({ "type": "textStyle", "attrs": Value::Object(attrs) }));
        }
        if let Some(href) = run.get("href").and_then(Value::as_str) {
            marks.push(json!({ "type": "link", "attrs": { "href": href } }));
        }
        content.push(text_node(text, marks));
    }
    Ok(Some(content))
}

fn paragraph_op_content(op: &Value) -> Result<Vec<Value>, String> {
    if let Some(content) = runs_content(op)? {
        return Ok(content);
    }
    let text = op
        .get("text")
        .and_then(Value::as_str)
        .ok_or("需要 text 或 runs")?;
    Ok(if text.is_empty() {
        Vec::new()
    } else {
        vec![json!({ "type": "text", "text": text })]
    })
}

fn paragraph_with_content(content: Vec<Value>, level: Option<u64>) -> Value {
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

/// 给 `content` 里包含 `find` 的文本节点加/去 link mark；返回命中次数。
fn apply_link_in_content(
    content: &mut Vec<Value>,
    find: &str,
    href: Option<&str>,
    all: bool,
    count: &mut usize,
) {
    let mut index = 0usize;
    while index < content.len() {
        let Some(text) = content[index].get("text").and_then(Value::as_str).map(str::to_string) else {
            if let Some(children) = content[index].get_mut("content").and_then(Value::as_array_mut) {
                apply_link_in_content(children, find, href, all, count);
                if !all && *count > 0 {
                    return;
                }
            }
            index += 1;
            continue;
        };
        let some_match = if find.is_empty() { 0 } else { match text.find(find) { Some(pos) => pos, None => { index += 1; continue } } };
        let length = if find.is_empty() { text.len() } else { find.len() };
        let mut marks: Vec<Value> = content[index]
            .get("marks")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        marks.retain(|mark| mark.get("type").and_then(Value::as_str) != Some("link"));
        if let Some(href) = href {
            marks.push(json!({ "type": "link", "attrs": { "href": href } }));
        }
        let before = &text[..some_match];
        let matched = &text[some_match..some_match + length];
        let after = &text[some_match + length..];
        let mut replacement: Vec<Value> = Vec::new();
        if !before.is_empty() {
            let mut plain = content[index].clone();
            plain["text"] = json!(before);
            if let Some(array) = plain.get("marks").and_then(Value::as_array) {
                let mut filtered = array.clone();
                filtered.retain(|mark| mark.get("type").and_then(Value::as_str) != Some("link"));
                if filtered.is_empty() {
                    plain.as_object_mut().map(|object| object.remove("marks"));
                } else {
                    plain["marks"] = Value::Array(filtered);
                }
            }
            replacement.push(plain);
        }
        replacement.push(text_node(matched, marks.clone()));
        if !after.is_empty() {
            let mut plain = content[index].clone();
            plain["text"] = json!(after);
            replacement.push(plain);
        }
        let replacement_len = replacement.len();
        content.splice(index..=index, replacement);
        *count += 1;
        index += replacement_len;
        if !all {
            return;
        }
    }
}
fn clear_node_text(node: &mut Value) {
    let Some(object) = node.as_object_mut() else { return };
    object.remove("content");
    let kind = object
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("paragraph")
        .to_string();
    if kind == "table" {
        // 表格块没有内容时给一个空行，避免非法结构
        object.insert("content".into(), json!([]));
    } else {
        object.insert("content".into(), json!([]));
    }
}

fn table_block_mut<'a>(
    blocks: &'a mut Vec<Value>,
    index: usize,
    op_name: &str,
) -> Result<&'a mut Value, String> {
    let len = blocks.len();
    let block = blocks
        .get_mut(index)
        .ok_or_else(|| format!("{op_name} 索引越界：{index}（共 {len} 个块）"))?;
    let kind = block.get("type").and_then(Value::as_str).unwrap_or("");
    if kind != "table" {
        return Err(format!("{op_name} 只支持表格块（第 {index} 块是 {kind}）"));
    }
    Ok(block)
}


fn table_column_count(block: &Value) -> usize {
    block
        .get("content")
        .and_then(Value::as_array)
        .and_then(|rows| rows.first())
        .and_then(|row| row.get("content"))
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0)
}

fn table_row_cells_mut(row: &mut Value) -> Result<&mut Vec<Value>, String> {
    row.get_mut("content")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "表格行缺少单元格".to_string())
}

fn position_after(position: Option<&str>) -> Result<bool, String> {
    match position.unwrap_or("after") {
        "after" => Ok(true),
        "before" => Ok(false),
        other => Err(format!("position 只能是 before 或 after（收到 {other}）")),
    }
}

fn insert_table_row(block: &mut Value, row: usize, position: Option<&str>) -> Result<String, String> {
    let after = position_after(position)?;
    let rows = table_rows_mut(block)?;
    let count = rows.len();
    if count == 0 {
        return Err("表格没有行".into());
    }
    if row >= count {
        return Err(format!("行号越界：{row}（共 {count} 行）"));
    }
    let mut cloned = rows[row].clone();
    if let Some(cells) = cloned.get_mut("content").and_then(Value::as_array_mut) {
        for cell in cells.iter_mut() {
            clear_node_text(cell);
            if let Some(inner) = cell.get_mut("content").and_then(Value::as_array_mut) {
                inner.push(json!({ "type": "paragraph" }));
            }
        }
    }
    let at = if after { row + 1 } else { row };
    rows.insert(at, cloned);
    Ok(format!("已插入第 {} 行", at))
}

fn delete_table_row(block: &mut Value, row: usize) -> Result<String, String> {
    let rows = table_rows_mut(block)?;
    if rows.len() <= 1 {
        return Err("表格只剩一行，不能删除".into());
    }
    if row >= rows.len() {
        return Err(format!("行号越界：{row}（共 {} 行）", rows.len()));
    }
    rows.remove(row);
    Ok(format!("已删除第 {row} 行"))
}

fn insert_table_column(
    block: &mut Value,
    col: usize,
    position: Option<&str>,
) -> Result<String, String> {
    let after = position_after(position)?;
    let widths: Vec<usize> = {
        let rows = block
            .get("content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        rows.iter()
            .map(|row| row.get("content").and_then(Value::as_array).map(Vec::len).unwrap_or(0))
            .collect()
    };
    let first = widths.first().copied().unwrap_or(0);
    if first == 0 {
        return Err("表格没有单元格".into());
    }
    if widths.iter().any(|width| *width != first) {
        return Err("各行单元格数不一致，暂不支持插入列".into());
    }
    if col >= first {
        return Err(format!("列号越界：{col}（共 {first} 列）"));
    }
    let at = if after { col + 1 } else { col };
    let rows = table_rows_mut(block)?;
    for row in rows.iter_mut() {
        let cells = table_row_cells_mut(row)?;
        let mut cloned = cells[col].clone();
        clear_node_text(&mut cloned);
        if let Some(inner) = cloned.get_mut("content").and_then(Value::as_array_mut) {
            inner.push(json!({ "type": "paragraph" }));
        }
        cells.insert(at, cloned);
    }
    Ok(format!("已插入第 {at} 列"))
}

fn delete_table_column(block: &mut Value, col: usize) -> Result<String, String> {
    let count = table_column_count(block);
    if count <= 1 {
        return Err("表格只剩一列，不能删除".into());
    }
    if col >= count {
        return Err(format!("列号越界：{col}（共 {count} 列）"));
    }
    let rows = table_rows_mut(block)?;
    for row in rows.iter_mut() {
        let cells = table_row_cells_mut(row)?;
        if col < cells.len() {
            cells.remove(col);
        }
    }
    Ok(format!("已删除第 {col} 列"))
}

fn set_table_cell_align(block: &mut Value, op: &Value) -> Result<String, String> {
    let row = op.get("row").and_then(Value::as_u64).ok_or("set_table_cell_align 缺少 row")? as usize;
    let col = op.get("col").and_then(Value::as_u64).ok_or("set_table_cell_align 缺少 col")? as usize;
    let align = op.get("align").and_then(Value::as_str).unwrap_or("left");
    if !matches!(align, "left" | "center" | "right" | "justify") {
        return Err(format!("align 只能是 left/center/right/justify（收到 {align}）"));
    }
    let cell = block
        .get_mut("content")
        .and_then(Value::as_array_mut)
        .and_then(|rows| rows.get_mut(row))
        .and_then(|row| row.get_mut("content"))
        .and_then(Value::as_array_mut)
        .and_then(|cells| cells.get_mut(col))
        .ok_or_else(|| format!("单元格越界：第 {row} 行第 {col} 列"))?;
    cell["attrs"]["align"] = json!(align);
    Ok(format!("已设置第 {row} 行第 {col} 列对齐 → {align}"))
}

fn set_table_column_widths(block: &mut Value, op: &Value) -> Result<String, String> {
    let Some(widths) = op.get("widths").and_then(Value::as_array) else {
        return Err("set_table_column_widths 缺少 widths 数组".into());
    };
    if widths.is_empty() {
        return Err("widths 不能为空".into());
    }
    let parsed: Vec<Option<u32>> = widths
        .iter()
        .map(|value| match value {
            Value::Null => Ok(None),
            Value::Number(number) => number
                .as_u64()
                .filter(|width| *width > 0)
                .map(|width| Some(width.min(20_000) as u32))
                .map(Ok)
                .unwrap_or_else(|| Err("列宽必须是正整数（px）".to_string())),
            _ => Err("列宽必须是正整数（px）".to_string()),
        })
        .collect::<Result<Vec<_>, _>>()?;
    let rows = table_rows_mut(block)?;
    let mut applied = 0usize;
    for row in rows.iter_mut() {
        let cells = table_row_cells_mut(row)?;
        for (col, cell) in cells.iter_mut().enumerate() {
            let Some(width) = parsed.get(col).copied().flatten() else {
                continue;
            };
            let span = cell
                .get("attrs")
                .and_then(|attrs| attrs.get("colspan"))
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .max(1) as usize;
            cell["attrs"]["colwidth"] = Value::Array((0..span).map(|_| json!(width)).collect());
            applied += 1;
        }
    }
    Ok(format!("已设置列宽（{applied} 个单元格）"))
}

fn set_table_header_row(block: &mut Value, enabled: bool) -> Result<String, String> {
    let rows = table_rows_mut(block)?;
    let Some(row) = rows.first_mut() else {
        return Err("表格没有行".into());
    };
    let cells = table_row_cells_mut(row)?;
    for cell in cells.iter_mut() {
        cell["type"] = json!(if enabled { "tableHeader" } else { "tableCell" });
    }
    Ok(if enabled {
        "已把首行设为表头".to_string()
    } else {
        "已取消首行表头".to_string()
    })
}

fn cell_span(cell: &Value) -> (usize, usize) {
    let colspan = cell
        .get("attrs")
        .and_then(|attrs| attrs.get("colspan"))
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1) as usize;
    let rowspan = cell
        .get("attrs")
        .and_then(|attrs| attrs.get("rowspan"))
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1) as usize;
    (colspan, rowspan)
}

fn empty_cell() -> Value {
    json!({ "type": "tableCell", "content": [{ "type": "paragraph" }] })
}

fn merge_table_cells_json(
    block: &mut Value,
    row: usize,
    col: usize,
    rows: usize,
    cols: usize,
) -> Result<String, String> {
    if rows == 0 || cols == 0 {
        return Err("合并行数/列数必须大于 0".into());
    }
    if rows == 1 && cols == 1 {
        return Err("合并区域至少要有 2 个单元格".into());
    }
    let all_rows = block
        .get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if row + rows > all_rows.len() {
        return Err(format!(
            "行越界：从第 {row} 行开始合并 {rows} 行（共 {} 行）",
            all_rows.len()
        ));
    }
    let width = all_rows
        .first()
        .and_then(|row| row.get("content"))
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    if width == 0 || all_rows.iter().any(|row| row.get("content").and_then(Value::as_array).map(Vec::len) != Some(width)) {
        return Err("各行单元格数不一致，暂不支持合并（请改用「导出 Word」）".into());
    }
    if col + cols > width {
        return Err(format!("列越界：从第 {col} 列开始合并 {cols} 列（共 {width} 列）"));
    }
    for r in row..row + rows {
        let cells = all_rows[r]["content"].as_array().unwrap();
        for c in col..col + cols {
            let (cs, rs) = cell_span(&cells[c]);
            if cs > 1 || rs > 1 {
                return Err(format!(
                    "合并区域包含已合并的单元格（第 {r} 行第 {c} 列），请先拆分"
                ));
            }
        }
    }

    let rows_mut = table_rows_mut(block)?;
    {
        let cell = &mut rows_mut[row]["content"][col];
        if !cell.get("attrs").is_some_and(Value::is_object) {
            cell["attrs"] = json!({});
        }
        cell["attrs"]["colspan"] = json!(cols);
        cell["attrs"]["rowspan"] = json!(rows);
    }
    for r in (row..row + rows).rev() {
        let cells = rows_mut[r]
            .get_mut("content")
            .and_then(Value::as_array_mut)
            .ok_or("表格行缺少单元格")?;
        for c in (col + 1..col + cols).rev() {
            if c < cells.len() {
                cells.remove(c);
            }
        }
    }
    Ok(format!("已合并第 {row} 行第 {col} 列起的 {rows}×{cols} 区域"))
}

fn split_table_cell_json(block: &mut Value, row: usize, col: usize) -> Result<String, String> {
    let all_rows = block
        .get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if row >= all_rows.len() {
        return Err(format!("行越界：{row}（共 {} 行）", all_rows.len()));
    }
    let width = all_rows[row]
        .get("content")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    if col >= width {
        return Err(format!("列越界：{col}（第 {row} 行共 {width} 列）"));
    }
    let target = &all_rows[row]["content"][col];
    let (colspan, rowspan) = cell_span(target);
    if colspan <= 1 && rowspan <= 1 {
        return Err(format!("第 {row} 行第 {col} 列的单元格没有合并，无需拆分"));
    }

    let rows_mut = table_rows_mut(block)?;
    // 先把目标格恢复成 1×1
    {
        let cell = &mut rows_mut[row]["content"][col];
        if let Some(attrs) = cell.get_mut("attrs").and_then(Value::as_object_mut) {
            attrs.remove("colspan");
            attrs.remove("rowspan");
        }
    }
    let fillers = colspan.saturating_sub(1);
    for r in row..row + rowspan {
        if r >= rows_mut.len() {
            break;
        }
        let cells = rows_mut[r]
            .get_mut("content")
            .and_then(Value::as_array_mut)
            .ok_or("表格行缺少单元格")?;
        let at = if r == row {
            col + 1
        } else {
            col.min(cells.len())
        };
        for offset in 0..fillers {
            cells.insert(at + offset, empty_cell());
        }
    }
    Ok(format!("已拆分第 {row} 行第 {col} 列的合并单元格"))
}

const SOURCE_OP_LIMIT: usize = 200;

fn source_op_label(op: &Value) -> String {
    let kind = op.get("op").and_then(Value::as_str).unwrap_or("?");
    let index = op.get("index").and_then(Value::as_u64).unwrap_or(0);
    match kind {
        "set_part_text" => format!(
            "{} 第 {} 段文本",
            op.get("part").and_then(Value::as_str).unwrap_or("part"),
            index
        ),
        "set_note_text" => format!(
            "{} {} 第 {} 段文本",
            op.get("noteKind").and_then(Value::as_str).unwrap_or("note"),
            op.get("noteId").and_then(Value::as_str).unwrap_or(""),
            index
        ),
        "accept_revisions" => "接受全部修订".to_string(),
        "reject_revisions" => "拒绝全部修订".to_string(),
        other => other.to_string(),
    }
}

/// docx 级补丁（页眉页脚/脚注/批注/修订）只入队，导出保真副本时统一应用。
fn queue_source_op(state: &mut OfficeDocumentState, op: &Value) -> Result<String, String> {
    let kind = op
        .get("op")
        .and_then(Value::as_str)
        .ok_or("docx op 缺少 op 字段")?;
    match kind {
        "set_part_text" => {
            let part = op
                .get("part")
                .and_then(Value::as_str)
                .ok_or("set_part_text 需要 part")?;
            if !(part.starts_with("word/header") || part.starts_with("word/footer"))
                || !part.ends_with(".xml")
            {
                return Err(format!(
                    "set_part_text 只支持页眉/页脚 part（收到 {part}）"
                ));
            }
            op.get("index")
                .and_then(Value::as_u64)
                .ok_or("set_part_text 需要 index")?;
            op.get("text")
                .and_then(Value::as_str)
                .ok_or("set_part_text 需要 text")?;
        }
        "set_note_text" => {
            let note_kind = op
                .get("noteKind")
                .and_then(Value::as_str)
                .ok_or("set_note_text 需要 noteKind")?;
            if !matches!(note_kind, "footnote" | "endnote" | "comment") {
                return Err("noteKind 只能是 footnote/endnote/comment".into());
            }
            op.get("noteId")
                .and_then(Value::as_str)
                .ok_or("set_note_text 需要 noteId")?;
            op.get("index")
                .and_then(Value::as_u64)
                .ok_or("set_note_text 需要 index")?;
            op.get("text")
                .and_then(Value::as_str)
                .ok_or("set_note_text 需要 text")?;
        }
        "accept_revisions" | "reject_revisions" => {}
        other => return Err(format!("不支持的 docx op：{other}")),
    }
    if state.source_ops.len() >= SOURCE_OP_LIMIT {
        return Err("待写入的 docx 补丁过多，请先导出保真副本".into());
    }
    state.source_ops.push(op.clone());
    Ok(source_op_label(op))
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
                    let query = arguments.get("query").and_then(Value::as_str);
                    compact_document(&state, from, count, max_chars, query)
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
                .and_then(|state| {
                    let pending = pending_requests_for(&state.deck_id).iter().map(|r| json!({
                        "requestId": r.get("requestId"),
                        "title": r.get("title"),
                        "kind": r.get("kind"),
                        "status": r.get("status"),
                    })).collect::<Vec<_>>();
                    let mut value = serde_json::to_value(&state).map_err(|error| error.to_string())?;
                    value["pendingDesignRequests"] = Value::Array(pending);
                    Ok(value)
                }),
            "slide_apply_ops" => {
                let ops = arguments.get("ops").cloned().unwrap_or(Value::Null);
                handle_slide_apply(app, target, &ops)
            }
            "slide_apply_pages" => {
                let parsed = serde_json::from_value::<SlidePagesRequest>(arguments.clone())
                    .map_err(|e| format!("slide_apply_pages 参数格式错误：{e}"));
                parsed.and_then(|req| {
                    let deck_id = target.clone().or_else(active_slide_deck_id).ok_or_else(|| "没有打开的演示文稿".to_string())?;
                    let outcome = commit_slide_pages_core(&deck_id, &req)?;
                    if outcome.applied {
                        let _ = app.emit("office://slides", &outcome.state);
                    }
                    Ok(json!({
                        "deckId": deck_id,
                        "operationId": outcome.operation_id,
                        "applied": outcome.applied,
                        "revision": outcome.revision,
                        "activeSlideId": outcome.state.active_slide_id,
                        "slideCount": outcome.state.slides.as_array().map(Vec::len).unwrap_or(0),
                        "affectedSlideIds": outcome.affected_slide_ids,
                    }))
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
            page_setup: None,
            header_text: None,
            footer_text: None,
            source_ops: Vec::new(),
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
            page_setup: None,
            header_text: None,
            footer_text: None,
            source_ops: Vec::new(),
            updated_at: 0,
        };

        let page = compact_document(&state, 0, 10, 2_000, None);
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

        let tail = compact_document(&state, 60, 40, 8_000, None);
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
    fn delete_and_move_block_reorder_document() {
        let mut state = sample_state();
        state.content = json!({
            "type": "doc",
            "content": [
                { "type": "paragraph", "content": [{ "type": "text", "text": "A" }] },
                { "type": "paragraph", "content": [{ "type": "text", "text": "B" }] },
                { "type": "paragraph", "content": [{ "type": "text", "text": "C" }] }
            ]
        });
        apply_ops(&mut state, &[json!({ "op": "move_block", "from": 0, "to": 2 })]).unwrap();
        let texts: Vec<&str> = state.content["content"]
            .as_array()
            .unwrap()
            .iter()
            .map(|block| block["content"][0]["text"].as_str().unwrap())
            .collect();
        assert_eq!(texts, vec!["B", "C", "A"]);

        apply_ops(&mut state, &[json!({ "op": "delete_block", "index": 1 })]).unwrap();
        let texts: Vec<&str> = state.content["content"]
            .as_array()
            .unwrap()
            .iter()
            .map(|block| block["content"][0]["text"].as_str().unwrap())
            .collect();
        assert_eq!(texts, vec!["B", "A"]);

        // 只剩一个块时不能删；越界拒绝
        let mut single = sample_state();
        single.content = json!({ "type": "doc", "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "唯一" }] }
        ] });
        assert!(apply_ops(&mut single, &[json!({ "op": "delete_block", "index": 0 })]).is_err());
        assert!(apply_ops(&mut state, &[json!({ "op": "move_block", "from": 9, "to": 0 })]).is_err());
    }

    #[test]
    fn table_row_and_column_operations() {
        let mut state = sample_state();
        state.content = json!({ "type": "doc", "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "前" }] },
            { "type": "table", "content": [
                { "type": "tableRow", "content": [
                    { "type": "tableHeader", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "H1" }] }] },
                    { "type": "tableHeader", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "H2" }] }] }
                ] },
                { "type": "tableRow", "content": [
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "A" }] }] },
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "B" }] }] }
                ] }
            ] }
        ] });

        apply_ops(&mut state, &[json!({ "op": "insert_table_row", "index": 1, "row": 1 })]).unwrap();
        let table = &state.content["content"][1];
        assert_eq!(table["content"].as_array().unwrap().len(), 3, "插行后应有 3 行");
        // 克隆行文字被清空
        assert_eq!(json_text(&table["content"][2]), "");

        apply_ops(&mut state, &[json!({ "op": "insert_table_column", "index": 1, "col": 0, "position": "before" })]).unwrap();
        let table = &state.content["content"][1];
        for row in table["content"].as_array().unwrap() {
            assert_eq!(row["content"].as_array().unwrap().len(), 3, "每行应有 3 列");
        }

        apply_ops(&mut state, &[
            json!({ "op": "delete_table_column", "index": 1, "col": 1 }),
            json!({ "op": "delete_table_row", "index": 1, "row": 2 }),
        ]).unwrap();
        let table = &state.content["content"][1];
        assert_eq!(table["content"].as_array().unwrap().len(), 2);
        assert_eq!(table["content"][0]["content"].as_array().unwrap().len(), 2);

        // 对齐 / 列宽 / 表头
        apply_ops(&mut state, &[
            json!({ "op": "set_table_cell_align", "index": 1, "row": 0, "col": 0, "align": "center" }),
            json!({ "op": "set_table_column_widths", "index": 1, "widths": [120, 240] }),
            json!({ "op": "set_table_header_row", "index": 1, "enabled": false }),
        ]).unwrap();
        let table = &state.content["content"][1];
        assert_eq!(table["content"][0]["content"][0]["attrs"]["align"], json!("center"));
        assert_eq!(table["content"][0]["content"][0]["attrs"]["colwidth"], json!([120]));
        assert_eq!(table["content"][0]["content"][1]["attrs"]["colwidth"], json!([240]));
        assert_eq!(table["content"][0]["content"][0]["type"], json!("tableCell"));

        for bad in [
            json!({ "op": "insert_table_row", "index": 0, "row": 0 }),
            json!({ "op": "insert_table_column", "index": 1, "col": 9 }),
            json!({ "op": "set_table_cell_align", "index": 1, "row": 0, "col": 0, "align": "middle" }),
            json!({ "op": "set_table_column_widths", "index": 1, "widths": [0] }),
        ] {
            assert!(apply_ops(&mut state, &[bad]).is_err(), "应当拒绝");
        }
    }

    #[test]
    fn set_block_format_supports_inline_marks_and_spacing() {
        let mut state = sample_state();
        let op = json!({
            "op": "set_block_format",
            "index": 0,
            "italic": true,
            "underline": true,
            "highlight": "FFFF00",
            "lineHeight": "1.75",
            "indent": 2,
            "firstLineIndent": 2
        });
        apply_ops(&mut state, &[op]).unwrap();
        let block = &state.content["content"][0];
        assert_eq!(block["attrs"]["lineHeight"], json!("1.75"));
        assert_eq!(block["attrs"]["indent"], json!(2));
        assert_eq!(block["attrs"]["firstLineIndent"], json!(2.0));
        let marks = block["content"][0]["marks"].as_array().unwrap();
        assert!(marks.iter().any(|mark| mark["type"] == json!("italic")));
        assert!(marks.iter().any(|mark| mark["type"] == json!("underline")));
        let style = marks
            .iter()
            .find(|mark| mark["type"] == json!("textStyle"))
            .expect("应有 textStyle");
        assert_eq!(style["attrs"]["backgroundColor"], json!("FFFF00"));

        // 高亮用空字符串清除（backgroundColor 移除）
        apply_ops(&mut state, &[json!({ "op": "set_block_format", "index": 0, "highlight": "" })]).unwrap();
        let marks = state.content["content"][0]["content"][0]["marks"].as_array().unwrap();
        assert!(!marks.iter().any(|mark| mark["type"] == json!("textStyle")
            && mark["attrs"].get("backgroundColor").is_some()));

        // 上下标互斥
        apply_ops(&mut state, &[
            json!({ "op": "set_block_format", "index": 0, "superscript": true }),
            json!({ "op": "set_block_format", "index": 0, "subscript": true })
        ]).unwrap();
        let marks = state.content["content"][0]["content"][0]["marks"].as_array().unwrap();
        assert!(!marks.iter().any(|mark| mark["type"] == json!("superscript")));
        assert!(marks.iter().any(|mark| mark["type"] == json!("subscript")));

        // 没有任何字段
        assert!(apply_ops(&mut state, &[json!({ "op": "set_block_format", "index": 0 })]).is_err());
    }

    #[test]
    fn compact_document_reports_block_format_and_table_layout() {
        let mut state = sample_state();
        state.content = json!({ "type": "doc", "content": [
            { "type": "heading", "attrs": { "level": 2, "textAlign": "center", "lineHeight": "1.5" },
              "content": [{ "type": "text", "text": "标题", "marks": [{ "type": "bold" }] }] },
            { "type": "paragraph", "attrs": { "indent": 1, "firstLineIndent": 2 },
              "content": [{ "type": "text", "text": "正文", "marks": [{ "type": "italic" }] }] },
            { "type": "table", "content": [
                { "type": "tableRow", "content": [
                    { "type": "tableHeader", "attrs": { "colwidth": [120], "align": "center" }, "content": [{ "type": "paragraph" }] },
                    { "type": "tableHeader", "attrs": { "colwidth": [240], "align": "center" }, "content": [{ "type": "paragraph" }] }
                ] }
            ] }
        ] });
        let doc = compact_document(&state, 0, 10, 8000, None);
        let first = &doc["blocks"][0];
        assert_eq!(first["format"]["align"], json!("center"));
        assert_eq!(first["format"]["lineHeight"], json!("1.5"));
        assert_eq!(first["format"]["bold"], json!(true));
        assert_eq!(first["format"]["italic"], json!(false));
        let second = &doc["blocks"][1];
        assert_eq!(second["format"]["indent"], json!(1));
        assert_eq!(second["format"]["firstLineIndent"], json!(2));
        assert_eq!(second["format"]["italic"], json!(true));
        let table = &doc["blocks"][2];
        assert_eq!(table["colWidths"], json!([120, 240]));
        assert_eq!(table["cellAlign"], json!("center"));
        assert_eq!(table["headerRow"], json!(true));
    }

    #[test]
    fn rich_runs_links_images_lists_and_page_breaks() {
        let mut state = sample_state();
        state.content = json!({ "type": "doc", "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "第一段" }] }
        ] });

        // rich runs：局部加粗 + 颜色 + 链接
        let op = json!({
            "op": "append_paragraph",
            "runs": [
                { "text": "普通 " },
                { "text": "重点", "bold": true, "color": "#C00000" },
                { "text": "官网", "href": "https://lightr.cn" }
            ]
        });
        apply_ops(&mut state, &[op]).unwrap();
        let block = &state.content["content"][1];
        assert_eq!(block["content"][1]["text"], json!("重点"));
        assert!(block["content"][1]["marks"].as_array().unwrap().iter().any(|m| m["type"] == json!("bold")));
        assert!(block["content"][2]["marks"].as_array().unwrap().iter().any(|m| m["type"] == json!("link")));

        // set_link：拆分文本并加链接
        apply_ops(&mut state, &[
            json!({ "op": "set_link", "index": 0, "find": "第一", "href": "https://example.com" })
        ]).unwrap();
        let block = &state.content["content"][0];
        let texts: Vec<&str> = block["content"].as_array().unwrap().iter().map(|n| n["text"].as_str().unwrap()).collect();
        assert_eq!(texts, vec!["第一", "段"]);
        let link = block["content"][0]["marks"].as_array().unwrap().iter()
            .find(|m| m["type"] == json!("link")).unwrap();
        assert_eq!(link["attrs"]["href"], json!("https://example.com"));

        // remove_link
        apply_ops(&mut state, &[json!({ "op": "remove_link", "index": 0, "find": "第一" })]).unwrap();
        let block = &state.content["content"][0];
        let has_link = block["content"][0]
            .get("marks")
            .and_then(Value::as_array)
            .map(|marks| marks.iter().any(|mark| mark["type"] == json!("link")))
            .unwrap_or(false);
        assert!(!has_link);

        // 图片：插入 / 调整 / 删除
        apply_ops(&mut state, &[
            json!({ "op": "insert_image", "image": { "dataUrl": "data:image/png;base64,AAA", "width": 320, "height": 200 } })
        ]).unwrap();
        let last = state.content["content"].as_array().unwrap().last().unwrap().clone();
        assert_eq!(last["type"], json!("image"));
        assert_eq!(last["attrs"]["width"], json!(320));
        let image_index = state.content["content"].as_array().unwrap().len() - 1;
        apply_ops(&mut state, &[json!({ "op": "resize_image", "index": image_index, "width": 480 })]).unwrap();
        assert_eq!(state.content["content"][image_index]["attrs"]["width"], json!(480));
        apply_ops(&mut state, &[json!({ "op": "delete_image", "index": image_index })]).unwrap();
        assert!(!state.content["content"].as_array().unwrap().iter().any(|b| b["type"] == json!("image")));

        // 列表：两段转成有序列表，再取消
        apply_ops(&mut state, &[json!({ "op": "set_list", "from": 0, "to": 1, "type": "ordered" })]).unwrap();
        let blocks = state.content["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["type"], json!("orderedList"));
        assert_eq!(blocks[0]["content"].as_array().unwrap().len(), 2);
        apply_ops(&mut state, &[json!({ "op": "set_list", "from": 0, "type": "none" })]).unwrap();
        assert_eq!(state.content["content"].as_array().unwrap().len(), 2);

        // 分页符
        apply_ops(&mut state, &[json!({ "op": "insert_page_break", "index": 1 })]).unwrap();
        assert_eq!(state.content["content"][1]["type"], json!("pageBreak"));

        for bad in [
            json!({ "op": "insert_image", "image": {} }),
            json!({ "op": "resize_image", "index": 0 }),
            json!({ "op": "delete_image", "index": 0 }),
            json!({ "op": "set_link", "index": 0, "find": "不存在", "href": "https://x" }),
            json!({ "op": "set_list", "from": 0, "type": "wat" }),
        ] {
            assert!(apply_ops(&mut state, &[bad]).is_err(), "应当拒绝");
        }
    }

    #[test]
    fn set_page_setup_updates_state_and_is_readable() {
        let mut state = sample_state();
        apply_ops(&mut state, &[
            json!({ "op": "set_page_setup", "widthTwips": 11906, "heightTwips": 16838, "marginLeft": 1440, "orientation": "landscape" })
        ]).unwrap();
        let setup = state.page_setup.as_ref().expect("page_setup 应写入");
        assert_eq!(setup["widthTwips"], json!(11906));
        assert_eq!(setup["marginLeft"], json!(1440));
        assert_eq!(setup["orientation"], json!("landscape"));
        let doc = compact_document(&state, 0, 10, 8000, None);
        assert_eq!(doc["pageSetup"]["orientation"], json!("landscape"));

        for bad in [
            json!({ "op": "set_page_setup" }),
            json!({ "op": "set_page_setup", "orientation": "diagonal" }),
            json!({ "op": "set_page_setup", "widthTwips": -5 }),
        ] {
            assert!(apply_ops(&mut state, &[bad]).is_err(), "应当拒绝");
        }
    }

    #[test]
    fn image_align_table_merge_split_and_query() {
        let mut state = sample_state();
        state.content = json!({ "type": "doc", "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "关键字：报价单" }] },
            { "type": "table", "content": [
                { "type": "tableRow", "content": [
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "A" }] }] },
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "B" }] }] }
                ] },
                { "type": "tableRow", "content": [
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "C" }] }] },
                    { "type": "tableCell", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "D" }] }] }
                ] }
            ] }
        ] });

        // 图片对齐
        apply_ops(&mut state, &[json!({ "op": "insert_image", "image": { "src": "data:image/png;base64,AAA", "align": "center" } })]).unwrap();
        let image_index = state.content["content"].as_array().unwrap().len() - 1;
        assert_eq!(state.content["content"][image_index]["attrs"]["align"], json!("center"));
        apply_ops(&mut state, &[json!({ "op": "set_image_align", "index": image_index, "align": "right" })]).unwrap();
        assert_eq!(state.content["content"][image_index]["attrs"]["align"], json!("right"));
        apply_ops(&mut state, &[json!({ "op": "set_image_wrap", "index": image_index, "wrap": "left" })]).unwrap();
        assert_eq!(state.content["content"][image_index]["attrs"]["wrap"], json!("left"));
        apply_ops(&mut state, &[json!({ "op": "set_image_wrap", "index": image_index, "wrap": "none" })]).unwrap();
        assert!(state.content["content"][image_index]["attrs"].get("wrap").is_none());

        // 合并 1×2，再拆分
        apply_ops(&mut state, &[json!({ "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 1, "cols": 2 })]).unwrap();
        let table = &state.content["content"][1];
        let row0 = table["content"][0]["content"].as_array().unwrap();
        assert_eq!(row0.len(), 1);
        assert_eq!(row0[0]["attrs"]["colspan"], json!(2));
        apply_ops(&mut state, &[json!({ "op": "split_table_cell", "index": 1, "row": 0, "col": 0 })]).unwrap();
        let table = &state.content["content"][1];
        assert_eq!(table["content"][0]["content"].as_array().unwrap().len(), 2);

        // 纵向合并 2×1，再拆分
        apply_ops(&mut state, &[json!({ "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 2, "cols": 1 })]).unwrap();
        let table = &state.content["content"][1];
        assert_eq!(table["content"][0]["content"][0]["attrs"]["rowspan"], json!(2));
        apply_ops(&mut state, &[json!({ "op": "split_table_cell", "index": 1, "row": 0, "col": 0 })]).unwrap();
        let table = &state.content["content"][1];
        assert_eq!(table["content"][1]["content"].as_array().unwrap().len(), 2);

        // 查询定位：只返回包含关键字的块
        let found = compact_document(&state, 0, 10, 8000, Some("报价单"));
        let blocks = found["blocks"].as_array().unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["index"], json!(0));
        assert_eq!(found["truncated"], json!(false));

        for bad in [
            json!({ "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 1, "cols": 1 }),
            json!({ "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 9, "cols": 1 }),
            json!({ "op": "split_table_cell", "index": 1, "row": 1, "col": 1 }),
            json!({ "op": "set_image_align", "index": 0, "align": "middle" }),
        ] {
            assert!(apply_ops(&mut state, &[bad]).is_err(), "应当拒绝");
        }
    }

    #[test]
    fn set_header_and_footer_text_updates_state() {
        let mut state = sample_state();
        apply_ops(&mut state, &[
            json!({ "op": "set_header_text", "text": "项目周报" }),
            json!({ "op": "set_footer_text", "text": "内部资料" })
        ]).unwrap();
        assert_eq!(state.header_text.as_deref(), Some("项目周报"));
        assert_eq!(state.footer_text.as_deref(), Some("内部资料"));
        let doc = compact_document(&state, 0, 10, 8000, None);
        assert_eq!(doc["headerText"], json!("项目周报"));
        assert_eq!(doc["footerText"], json!("内部资料"));

        // 空字符串清除
        apply_ops(&mut state, &[json!({ "op": "set_header_text", "text": "  " })]).unwrap();
        assert!(state.header_text.is_none());
    }

    #[test]
    fn docx_ops_queue_until_export() {
        let mut state = sample_state();
        apply_ops(&mut state, &[
            json!({ "op": "set_part_text", "part": "word/header1.xml", "index": 0, "text": "新页眉" }),
            json!({ "op": "set_note_text", "noteKind": "comment", "noteId": "1", "index": 0, "text": "改批注" }),
            json!({ "op": "accept_revisions" })
        ]).unwrap();
        assert_eq!(state.source_ops.len(), 3);
        let doc = compact_document(&state, 0, 10, 8000, None);
        assert_eq!(doc["pendingDocxOps"], json!(3));
        assert_eq!(doc["pendingDocxOpLabels"].as_array().unwrap().len(), 3);

        for bad in [
            json!({ "op": "set_part_text", "part": "word/document.xml", "index": 0, "text": "x" }),
            json!({ "op": "set_part_text", "part": "word/header1.xml", "text": "x" }),
            json!({ "op": "set_note_text", "noteKind": "unknown", "noteId": "1", "index": 0, "text": "x" }),
            json!({ "op": "unknown_docx_op" }),
        ] {
            assert!(apply_ops(&mut state, &[bad]).is_err(), "应当拒绝");
        }
        apply_ops(&mut state, &[json!({ "op": "clear_source_ops" })]).unwrap();
        assert!(state.source_ops.is_empty());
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
            revision: 1,
            design: None,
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
    fn slide_image_undo_preserves_edits_on_other_pages() {
        let deck = "image-undo-test".to_string();
        let before = json!([
            {"id":"a", "elements":[]},
            {"id":"b", "elements":[], "images":[]}
        ]);
        slide_deck_register(deck.clone(), before.clone(), "a".into()).unwrap();
        let mut after = before.clone();
        after[1]["images"] = json!([{"id":"picture", "src":"data:image/png;base64,AA=="}]);
        slide_deck_update(deck.clone(), after.clone(), "b".into(), Some(before.clone())).unwrap();
        after[0]["notes"] = json!("保留手工修改");
        slide_deck_update(deck.clone(), after.clone(), "a".into(), None).unwrap();
        let mut conflict = after.clone();
        conflict[1]["notes"] = json!("本页已手改");
        slide_deck_update(deck.clone(), conflict, "b".into(), None).unwrap();
        assert!(undo_slide_state(deck.clone()).is_err());
        slide_deck_update(deck.clone(), after, "b".into(), None).unwrap();
        let restored = undo_slide_state(deck).unwrap();
        assert_eq!(restored.slides[0]["notes"], "保留手工修改");
        assert_eq!(restored.slides[1], before[1]);
    }

    #[test]
    fn slide_image_ops_preserve_scope_geometry_and_revision() {
        let mut state = SlideDeckState {
            deck_id: "deck".into(),
            active_slide_id: "a".into(),
            updated_at: 1,
            revision: 1,
            design: None,
            slides: json!([
                {"id":"a","images":[{"id":"photo","width":160,"height":80,
                    "src":"data:image/png;base64,AA==","credit":"作者"}]},
                {"id":"b","notes":"备注","elements":[{"text":"正文"}],"layerOrder":["shape"]}
            ]),
        };
        let before = state.slides.clone();
        let add = json!({"op":"add_slide_image","slideIndex":1,"slideId":"b","expectedUpdatedAt":1,
            "sourceImageId":"photo","x":600,"y":100,"width":300,"height":300});
        for (field, invalid) in [
            ("expectedUpdatedAt", json!(0)),
            ("slideId", json!("a")),
            ("width", json!(400)),
            ("sourceImageId", json!("unknown")),
        ] {
            let mut op = add.clone();
            op[field] = invalid;
            assert!(apply_slide_ops(&mut state, &[op]).is_err());
            assert_eq!(state.slides, before);
        }
        assert!(apply_slide_ops(&mut state, &[add.clone(), add.clone()]).is_err());
        apply_slide_ops(&mut state, std::slice::from_ref(&add)).unwrap();
        assert!(apply_slide_ops(&mut state, &[add]).is_err());
        let photo = &state.slides[1]["images"][0];
        assert_eq!(photo["height"], 150.);
        assert_eq!(photo["y"], 175.);
        assert_eq!(photo["credit"], "作者");
        let id = photo["id"].clone();
        assert_eq!(state.slides[1]["layerOrder"], json!(["shape", id]));
        let replace = json!({"op":"replace_slide_image","slideIndex":1,"slideId":"b",
            "expectedUpdatedAt":state.updated_at,"imageId":id,"sourceImageId":"photo"});
        apply_slide_ops(&mut state, &[replace]).unwrap();
        assert_eq!(state.slides[1]["images"][0]["id"], id);
        let delete = json!({"op":"delete_slide_image","slideIndex":1,"slideId":"b",
            "expectedUpdatedAt":state.updated_at,"imageId":id});
        apply_slide_ops(&mut state, &[delete]).unwrap();
        assert_eq!(state.slides[1]["images"], json!([]));
        assert_eq!(state.slides[1]["layerOrder"], json!(["shape"]));
        assert_eq!(state.slides[1]["notes"], "备注");
        assert_eq!(state.slides[1]["elements"], before[1]["elements"]);
        assert_eq!(state.slides[0], before[0]);
    }

    #[test]
    fn slide_generation_checks_snapshot_and_deduplicates_history() {
        let id = "test-slide-generation".to_owned();
        let old = json!([{ "id": "old", "elements": [] }]);
        let first = json!([{ "id": "new", "elements": [] }]);
        slide_deck_register(id.clone(), old.clone(), "old".into()).unwrap();
        for _ in 0..2 {
            slide_deck_update(id.clone(), first.clone(), "new".into(), Some(old.clone())).unwrap();
        }
        assert!(slide_deck_update(id.clone(), old.clone(), "old".into(), Some(old.clone())).is_err());
        let key = history_key("slide", &id);
        assert_eq!(pop_history(&key).unwrap()["slides"], old);
        assert!(pop_history(&key).is_none());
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

    fn slide_page_fixture(id: &str, text: &str) -> Value {
        json!({
            "id": id,
            "title": text,
            "background": "#0F172A",
            "elements": [
                { "id": format!("{id}-t"), "x": 64, "y": 60, "width": 600, "text": text, "fontSize": 32, "fill": "#FFFFFF" }
            ],
            "shapes": [{ "id": format!("{id}-s"), "kind": "rect", "x": 0, "y": 0, "width": 960, "height": 540, "fill": "#0F172A" }]
        })
    }

    fn page_req(op_id: &str, mode: &str, page: Value) -> SlidePagesRequest {
        SlidePagesRequest {
            operation_id: op_id.into(),
            mode: mode.into(),
            pages: vec![page],
            target_slide_id: None,
            before_slide_id: None,
            after_slide_id: None,
            expected_revision: None,
            expected_page: None,
            expected_slide_ids: None,
            design: None,
            activate: None,
        }
    }

    fn cleanup_slide_test_deck(deck_id: &str) {
        slide_decks().lock().unwrap_or_else(|p| p.into_inner()).remove(deck_id);
        history().lock().unwrap_or_else(|p| p.into_inner()).remove(&history_key("slide", deck_id));
        slide_applied_ops().lock().unwrap_or_else(|p| p.into_inner()).remove(deck_id);
        slide_design_requests().lock().unwrap_or_else(|p| p.into_inner()).remove(deck_id);
    }

    #[test]
    fn slide_atomic_insert_append_replace_are_versioned_and_idempotent() {
        let mut state = SlideDeckState {
            deck_id: "pure".into(),
            slides: json!([slide_page_fixture("a", "A"), slide_page_fixture("b", "B")]),
            active_slide_id: "a".into(),
            updated_at: 100,
            revision: 10,
            design: None,
        };
        let mut ops: Vec<AppliedSlideOp> = Vec::new();

        // 三态反序列化验证：缺省 → None；显式 null → Some(None)；字符串 → Some(Some(id))
        let missing: SlidePagesRequest = serde_json::from_value(json!({"operationId":"x1","mode":"insert","pages":[slide_page_fixture("n","n")]})).unwrap();
        assert_eq!(missing.before_slide_id, None);
        let explicit_null: SlidePagesRequest = serde_json::from_value(json!({"operationId":"x2","mode":"insert","pages":[slide_page_fixture("n","n")],"beforeSlideId":null})).unwrap();
        assert_eq!(explicit_null.before_slide_id, Some(None));
        let named: SlidePagesRequest = serde_json::from_value(json!({"operationId":"x3","mode":"insert","pages":[slide_page_fixture("n","n")],"beforeSlideId":"a"})).unwrap();
        assert_eq!(named.before_slide_id, Some(Some("a".to_string())));

        let mut ins = page_req("op-ins-1", "insert", slide_page_fixture("x", "插入页"));
        ins.before_slide_id = Some(Some("a".into()));
        ins.after_slide_id = Some(Some("b".into()));
        ins.expected_revision = Some(10);
        let (applied, affected, _) = apply_pages_to_state(&mut state, &ins, &mut ops).unwrap();
        assert!(applied);
        assert_eq!(affected, vec!["x"]);
        assert_eq!(state.revision, 11);
        assert!(state.updated_at >= 101);
        assert_eq!(state.slides.as_array().unwrap().len(), 3);

        // 同一 operationId + 相同内容重试：即使 expectedRevision 已是旧值也幂等返回，不重复插页。
        let before_retry = state.clone();
        let (applied_again, _, _) = apply_pages_to_state(&mut state, &ins, &mut ops).unwrap();
        assert!(!applied_again);
        assert_eq!(state.slides, before_retry.slides);
        assert_eq!(state.revision, 11);

        // 同 operationId 不同内容拒绝
        let mut mismatch = ins.clone();
        mismatch.pages = vec![slide_page_fixture("other", "别的内容")];
        assert!(apply_pages_to_state(&mut state, &mismatch, &mut ops).is_err());
        assert_eq!(state.slides, before_retry.slides);

        // 前后锚点已不相邻 → 冲突拒绝
        let mut non_adj = page_req("op-ins-nonadj", "insert", slide_page_fixture("y", "Y"));
        non_adj.before_slide_id = Some(Some("a".into()));
        non_adj.after_slide_id = Some(Some("b".into()));
        assert!(apply_pages_to_state(&mut state, &non_adj, &mut ops).is_err());

        // 开头插入 beforeSlideId: null, afterSlideId: "a"
        let mut start_ins = page_req("op-ins-start", "insert", slide_page_fixture("z", "首页前插"));
        start_ins.before_slide_id = Some(None);
        start_ins.after_slide_id = Some(Some("a".into()));
        apply_pages_to_state(&mut state, &start_ins, &mut ops).unwrap();
        assert_eq!(state.slides[0]["id"], "z");

        // 替换保留稳定 ID 与 expectedPage 检查；保留其他页内容与邻接 ID
        let mut rep = page_req("op-rep-1", "replace", slide_page_fixture("x", "重设后的 X"));
        rep.target_slide_id = Some("x".into());
        rep.expected_page = Some(slide_page_fixture("x", "插入页"));
        rep.before_slide_id = Some(Some("a".into()));
        rep.after_slide_id = Some(Some("b".into()));
        rep.design = Some(json!({ "provenance": { "version": "8.0.2" } }));
        apply_pages_to_state(&mut state, &rep, &mut ops).unwrap();
        let pos_x = state.slides.as_array().unwrap().iter().position(|p| p["id"] == "x").unwrap();
        assert_eq!(state.slides[pos_x]["title"], "重设后的 X");
        assert_eq!(state.design.as_ref().unwrap()["provenance"]["version"], "8.0.2");

        let mut bad_rep = page_req("op-rep-bad", "replace", slide_page_fixture("x", "覆盖手工"));
        bad_rep.target_slide_id = Some("x".into());
        bad_rep.expected_page = Some(slide_page_fixture("x", "旧内容"));
        let snapshot = state.slides.clone();
        assert!(apply_pages_to_state(&mut state, &bad_rep, &mut ops).is_err());
        assert_eq!(state.slides, snapshot);

        // 外部 URL 图片或非法字号拒绝，状态不变
        let mut evil = slide_page_fixture("evil", "外链图");
        evil["images"] = json!([{ "id": "i", "src": "https://evil.test/a.png" }]);
        assert!(apply_pages_to_state(&mut state, &page_req("op-evil", "append", evil), &mut ops).is_err());
        assert_eq!(state.slides, snapshot);

        let mut append = page_req("op-app-1", "append", slide_page_fixture("end", "结尾"));
        append.expected_revision = Some(999);
        assert!(apply_pages_to_state(&mut state, &append, &mut ops).is_err());
        append.expected_revision = Some(state.revision);
        apply_pages_to_state(&mut state, &append, &mut ops).unwrap();
        assert_eq!(state.slides.as_array().unwrap().last().unwrap()["id"], "end");
    }

    #[test]
    fn slide_scoped_undo_preserves_other_page_manual_edits_and_appended_slides() {
        let deck = format!("slide-scoped-undo-{}", uuid::Uuid::new_v4().simple());
        cleanup_slide_test_deck(&deck);
        slide_deck_register(deck.clone(), json!([slide_page_fixture("a", "A"), slide_page_fixture("b", "B")]), "a".into()).unwrap();

        let req = page_req("commit-ins-1", "insert", slide_page_fixture("mid", "AI 中间插页"));
        let mut req = req;
        req.before_slide_id = Some(Some("a".into()));
        req.after_slide_id = Some(Some("b".into()));
        req.expected_revision = Some(1);
        let out = commit_slide_pages_core(&deck, &req).unwrap();
        assert!(out.applied && out.revision == 2);
        // 幂等重试不新增撤销记录、不改 revision
        let out_dup = commit_slide_pages_core(&deck, &req).unwrap();
        assert!(!out_dup.applied && out_dup.state.revision == 2);
        let key = history_key("slide", &deck);
        assert_eq!(history().lock().unwrap().get(&key).map(Vec::len), Some(1));

        // 用户在生成后又手工改了 a，并在后面手动追加了一页（mid 不在末尾了）
        let mut manual_slides = out.state.slides.clone();
        manual_slides[0]["notes"] = json!("用户手工备注");
        manual_slides.as_array_mut().unwrap().push(slide_page_fixture("manual-tail", "用户后加页"));
        slide_deck_register(deck.clone(), manual_slides, "manual-tail".into()).unwrap();

        let undone = undo_slide_state(deck.clone()).unwrap();
        let ids: Vec<&str> = undone.slides.as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["a", "b", "manual-tail"]);
        assert_eq!(undone.slides[0]["notes"], "用户手工备注");
        assert_eq!(undone.active_slide_id, "manual-tail");

        // 替换页被用户再次手工修改后：撤销拒绝且历史栈保留；恢复后撤销只还原该页
        let cur = slide_state_for(&deck).unwrap();
        let target_b = cur.slides.as_array().unwrap().iter().find(|p| p["id"] == "b").unwrap().clone();
        let mut rrep = page_req("commit-rep-b", "replace", slide_page_fixture("b", "AI 重设 B"));
        rrep.target_slide_id = Some("b".into());
        rrep.expected_page = Some(target_b.clone());
        rrep.expected_revision = Some(cur.revision);
        let out_rep = commit_slide_pages_core(&deck, &rrep).unwrap();
        assert!(out_rep.applied);

        let mut edited_b = out_rep.state.slides.clone();
        for p in edited_b.as_array_mut().unwrap() {
            if p["id"] == "b" {
                p["title"] = json!("用户又手改了 B");
            }
        }
        slide_deck_register(deck.clone(), edited_b, "a".into()).unwrap();
        let hist_before = history().lock().unwrap().get(&key).map(Vec::len).unwrap_or(0);
        assert!(undo_slide_state(deck.clone()).is_err());
        assert_eq!(history().lock().unwrap().get(&key).map(Vec::len).unwrap_or(0), hist_before, "冲突撤销不得弹出历史");

        cleanup_slide_test_deck(&deck);
    }

    #[test]
    fn slide_atomic_concurrent_same_revision_only_one_wins() {
        let deck = format!("slide-concurrent-{}", uuid::Uuid::new_v4().simple());
        cleanup_slide_test_deck(&deck);
        slide_deck_register(deck.clone(), json!([slide_page_fixture("a", "A"), slide_page_fixture("b", "B")]), "a".into()).unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let mut handles = Vec::new();
        for (op_id, pid) in [("conc-op-1", "c1"), ("conc-op-2", "c2")] {
            let d = deck.clone();
            let b = barrier.clone();
            handles.push(std::thread::spawn(move || {
                let mut req = page_req(op_id, "append", slide_page_fixture(pid, pid));
                req.expected_revision = Some(1);
                b.wait();
                commit_slide_pages_core(&d, &req)
            }));
        }
        let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(results.iter().filter(|r| r.is_err()).count(), 1);
        let final_state = slide_state_for(&deck).unwrap();
        assert_eq!(final_state.slides.as_array().unwrap().len(), 3);
        assert_eq!(final_state.revision, 2);
        cleanup_slide_test_deck(&deck);
    }

    #[test]
    fn slide_mcp_add_slide_routes_to_creation_unless_explicit_blank_and_queues_deduped() {
        let normal = json!([{ "op": "add_slide", "title": "增长分析" }]);
        assert!(matches!(route_slide_ops(normal.as_array().unwrap()), SlideOpRouting::Delegate));
        let blank = json!([{ "op": "add_slide", "title": "空白", "blank": true }]);
        assert!(matches!(route_slide_ops(blank.as_array().unwrap()), SlideOpRouting::Direct));
        let explicit_blank = json!([{ "op": "add_slide", "explicitBlank": true }]);
        assert!(matches!(route_slide_ops(explicit_blank.as_array().unwrap()), SlideOpRouting::Direct));
        let mixed = json!([{ "op": "add_slide", "title": "增长" }, { "op": "add_text", "slideIndex": 0, "text": "文字" }]);
        assert!(matches!(route_slide_ops(mixed.as_array().unwrap()), SlideOpRouting::RejectMixed));
        let text_only = json!([{ "op": "set_slide_text", "slideIndex": 0, "elementIndex": 0, "text": "改标题" }]);
        assert!(matches!(route_slide_ops(text_only.as_array().unwrap()), SlideOpRouting::Direct));
        assert_eq!(tab_target("office-agent:office-slide-1:c", "slide_apply_pages").unwrap(), Some("office-slide-1"));
        assert!(tab_target("office-agent:office-doc-1:c", "slide_apply_pages").is_err());

        let deck = format!("slide-mcp-delegate-{}", uuid::Uuid::new_v4().simple());
        cleanup_slide_test_deck(&deck);
        let initial = json!([slide_page_fixture("orig", "已有设计页")]);
        slide_deck_register(deck.clone(), initial.clone(), "orig".into()).unwrap();

        let ops = json!([{ "op": "add_slide", "title": "市场增长", "instruction": "继续生成市场增长分析" }]);
        let arr = ops.as_array().unwrap();
        let (s1, ev1) = queue_slide_design_requests(&deck, arr).unwrap();
        assert_eq!(ev1.len(), 1);
        assert_eq!(s1.len(), 1);
        // 没有立即写入空白页
        assert_eq!(slide_state_for(&deck).unwrap().slides, initial);
        assert_eq!(pending_requests_for(&deck).len(), 1);

        // 相同重试入队幂等，不重复创建请求
        let (s2, ev2) = queue_slide_design_requests(&deck, arr).unwrap();
        assert_eq!(ev2.len(), 0);
        assert_eq!(s1[0]["requestId"], s2[0]["requestId"]);
        assert_eq!(pending_requests_for(&deck).len(), 1);

        slide_design_ack(deck.clone(), vec![s1[0]["requestId"].as_str().unwrap().to_string()]).unwrap();
        assert_eq!(pending_requests_for(&deck).len(), 0);

        // 显式 blank:true 走直接路径创建空白页，支持 index 插入位置且 ID 唯一
        let mut st = sample_slide_state();
        let two_blanks = json!([
            { "op": "add_slide", "title": "空1", "blank": true, "index": 0 },
            { "op": "add_slide", "title": "空2", "blank": true }
        ]);
        apply_slide_ops(&mut st, two_blanks.as_array().unwrap()).unwrap();
        assert_eq!(st.slides.as_array().unwrap().len(), 3);
        assert_ne!(st.slides[0]["id"], st.slides[2]["id"]);
        assert_eq!(st.slides[0]["title"], "空1");
        assert_eq!(st.slides[0]["elements"], json!([]));

        cleanup_slide_test_deck(&deck);
    }

    #[test]
    fn slide_ops_batch_validation_is_all_or_nothing() {
        let mut st = sample_slide_state();
        let before = st.slides.clone();
        let batch = json!([
            { "op": "set_slide_text", "slideIndex": 0, "elementIndex": 0, "text": "先改第一页" },
            { "op": "set_slide_element", "slideIndex": 0, "elementIndex": 0, "patch": { "fontSize": -50, "width": -10 } }
        ]);
        assert!(apply_slide_ops(&mut st, batch.as_array().unwrap()).is_err());
        assert_eq!(st.slides, before, "非法批次不得部分写入");

        let bad_deck = json!([{ "op": "replace_deck", "slides": [] }]);
        assert!(apply_slide_ops(&mut st, bad_deck.as_array().unwrap()).is_err());
        assert_eq!(st.slides, before);
    }
}
