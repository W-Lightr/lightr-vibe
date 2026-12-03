//! Agent 读取活动审计：每次 snapshot / console / capture 尝试留一条
//! `browser://activity`。载荷严格四字段（父契约固定），失败原因放在命令返回值
//! 或 MCP 结果里，不塞进事件。
//!
//! Rust 侧不持久化；前端按 tab 聚合且最多 50 条。

use serde::Serialize;
use tauri::AppHandle;

use super::events;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserActivityPayload {
    pub tab_id: String,
    /// `read`（快照）/ `console` / `capture`（读工具）、`open_tab` / `navigate` /
    /// `close_tab`（导航工具）、`click` / `hover` / `type` / `press_key` /
    /// `select_option` / `eval`（动作与脚本）。
    pub action: &'static str,
    /// `done` / `refused` / `failed`。
    pub outcome: &'static str,
    /// 宿主 Unix 毫秒。
    pub at: i64,
}

/// 发一次活动记录。调用方必须已释放 registry 锁。
pub fn emit(app: &AppHandle, tab_id: &str, action: &'static str, outcome: &'static str) {
    events::emit_activity(
        app,
        BrowserActivityPayload {
            tab_id: tab_id.to_string(),
            action,
            outcome,
            at: epoch_millis(),
        },
    );
}

fn epoch_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_is_camel_case_with_four_fields() {
        let payload = BrowserActivityPayload {
            tab_id: "tab-1".into(),
            action: "read",
            outcome: "done",
            at: 1_700_000_000_000,
        };
        let value = serde_json::to_value(&payload).unwrap();
        let object = value.as_object().expect("object");
        assert_eq!(object.len(), 4);
        assert_eq!(value["tabId"], "tab-1");
        assert_eq!(value["action"], "read");
        assert_eq!(value["outcome"], "done");
        assert_eq!(value["at"], 1_700_000_000_000i64);
    }
}
