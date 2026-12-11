//! Office 文档注册表与结构化编辑 ops。
//!
//! 边界：
//! - 这里只保存当前打开的 Tiptap JSON 文档，不做 OOXML / docx 转换；
//! - 前端负责编辑器渲染与草稿；Agent 通过 lightr-office MCP 读写同一份 JSON；
//! - ops 只支持 POC 所需的标题、段落、文本替换，后续再扩展格式/表格。

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

/// 前端与 MCP 共享的文档快照（camelCase 直接对应 TS）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeDocumentState {
    pub doc_id: String,
    pub title: String,
    pub content: Value,
    pub updated_at: u64,
}

static DOCS: OnceLock<Mutex<HashMap<String, OfficeDocumentState>>> = OnceLock::new();
static ACTIVE_DOC: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn docs() -> &'static Mutex<HashMap<String, OfficeDocumentState>> {
    DOCS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn active_doc() -> &'static Mutex<Option<String>> {
    ACTIVE_DOC.get_or_init(|| Mutex::new(None))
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
                let content = op
                    .get("content")
                    .cloned()
                    .ok_or_else(|| "replace_document 缺少 content".to_string())?;
                if !content.is_object() {
                    return Err("replace_document.content 必须是 Tiptap JSON 对象".to_string());
                }
                state.content = content;
                summaries.push("已替换整篇文档".to_string());
            }
            "append_paragraph" | "insert_paragraph" => {
                let text = op
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("{kind} 缺少 text"))?;
                let level = op.get("level").and_then(Value::as_u64);
                let node = paragraph_node(text, level);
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
                children[index] = paragraph_node(text, level);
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
) -> Result<OfficeDocumentState, String> {
    let doc_id = doc_id
        .or_else(active_doc_id)
        .ok_or_else(|| "没有打开的 Office 文档".to_string())?;
    let ops = ops
        .as_array()
        .ok_or_else(|| "ops 必须是数组".to_string())?
        .clone();
    let mut state = state_for(&doc_id).ok_or_else(|| format!("文档不存在：{doc_id}"))?;
    apply_ops(&mut state, &ops)?;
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
    apply_ops_and_emit(&app, doc_id, &ops)
}

/// lightr-office 伴生 MCP 的工具实现。返回 MCP tool result 形状。
pub fn call_tool(app: &AppHandle, tool: &str, arguments: &Value) -> Value {
    let result = match tool {
        "office_get_document" => active_state().ok_or_else(|| "没有打开的 Office 文档".to_string()),
        "office_apply_ops" => {
            let ops = arguments.get("ops").cloned().unwrap_or(Value::Null);
            apply_ops_and_emit(app, None, &ops)
        }
        other => Err(format!("unknown office tool: {other}")),
    };
    match result {
        Ok(state) => json!({
            "content": [{ "type": "text", "text": serde_json::to_string(&state).unwrap_or_default() }],
            "structuredContent": state,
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
    fn replace_paragraph_updates_only_target_block() {
        let mut state = sample_state();
        let ops = vec![json!({ "op": "replace_paragraph", "index": 1, "text": "新第二段" })];
        let summaries = apply_ops(&mut state, &ops).expect("apply");
        assert_eq!(summaries.len(), 1);
        assert_eq!(state.content["content"][0]["content"][0]["text"], "第一段");
        assert_eq!(state.content["content"][1]["content"][0]["text"], "新第二段");
    }

    #[test]
    fn replace_text_can_replace_all_occurrences() {
        let mut state = sample_state();
        state.content["content"][0]["content"][0]["text"] = json!("重复 重复");
        let ops = vec![json!({ "op": "replace_text", "find": "重复", "replace": "改", "all": true })];
        apply_ops(&mut state, &ops).expect("apply");
        assert_eq!(state.content["content"][0]["content"][0]["text"], "改 改");
    }

    #[test]
    fn replace_paragraph_rejects_out_of_range() {
        let mut state = sample_state();
        let ops = vec![json!({ "op": "replace_paragraph", "index": 9, "text": "x" })];
        assert!(apply_ops(&mut state, &ops).is_err());
    }
}
