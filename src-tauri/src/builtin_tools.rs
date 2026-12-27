//! 内置技能（随应用发布的内置 MCP 工具组）开关。
//!
//! 存储：`<app namespace>/builtin-tools.json`，与引擎/MCP/浏览器设置同级，
//! 但不改写 `settings.json`。
//!
//! 只记录**被关闭**的组：新版本新增的内置工具默认启用，升级后不会悄悄消失。
//! 读取宽进：文件缺失、损坏或 `version` 不是 1 时回落「全开」。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// 设置文件名。
const FILE_NAME: &str = "builtin-tools.json";

pub(crate) const ID_ASK: &str = "ask";
pub(crate) const ID_BROWSER: &str = "browser";
pub(crate) const ID_IMAGE: &str = "image";
pub(crate) const ID_KNOWLEDGE: &str = "knowledge";
pub(crate) const ID_OFFICE: &str = "office";

/// 内置工具组的静态目录（顺序即界面顺序）。
struct CatalogEntry {
    id: &'static str,
    name: &'static str,
    description: &'static str,
    tools: &'static [&'static str],
    /// 开关之外仍生效的前置条件；None 表示开箱可用。
    requirement: Option<&'static str>,
}

const CATALOG: &[CatalogEntry] = &[
    CatalogEntry {
        id: ID_ASK,
        name: "提问与子代理委派",
        description: "Agent 向你提问、把子任务派给子代理并查询/取消委派。",
        tools: &[
            "ask_user_question",
            "delegate_to_agent",
            "get_delegation_status",
            "cancel_delegation",
        ],
        requirement: Some("子代理委派还需在「Agent 管理」中开启委派"),
    },
    CatalogEntry {
        id: ID_BROWSER,
        name: "浏览器操作",
        description: "在共享标签页里读取快照、截图、点击、输入与执行脚本。",
        tools: &[
            "browser_list_tabs",
            "browser_snapshot",
            "browser_screenshot",
            "browser_navigate",
            "browser_click",
            "browser_type",
            "browser_eval",
        ],
        requirement: Some("还需在「浏览器操作」中开启工具组"),
    },
    CatalogEntry {
        id: ID_IMAGE,
        name: "生图",
        description: "调用已配置的生图渠道生成图片，并查询生成任务状态。",
        tools: &["image_generate", "image_status"],
        requirement: Some("还需在「生图渠道」中配置至少一个渠道"),
    },
    CatalogEntry {
        id: ID_KNOWLEDGE,
        name: "知识库检索",
        description: "检索本地知识库 wiki：按标签筛选、全文搜索、分段读页。",
        tools: &[
            "kb_list_available_tags",
            "kb_filter_by_tags",
            "kb_search",
            "kb_read_page",
        ],
        requirement: Some("还需在「知识库」中启用且已有 wiki 页"),
    },
    CatalogEntry {
        id: ID_OFFICE,
        name: "Office 文档操作",
        description: "读取并修改当前打开的 Word / 幻灯片 / 表格内容。",
        tools: &[
            "office_get_document",
            "office_apply_ops",
            "slide_get",
            "slide_apply_ops",
            "slide_apply_pages",
            "sheet_get_values",
            "sheet_apply_cells",
        ],
        requirement: Some("仅在打开了 Office 文档的窗口生效"),
    },
];

/// `builtin-tools.json` 的磁盘形状。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct BuiltinToolsSettings {
    #[serde(default = "default_version")]
    pub version: u32,
    /// 已关闭的工具组 id；不在列表里的组视为启用。
    #[serde(default)]
    pub disabled: Vec<String>,
}

fn default_version() -> u32 {
    1
}

impl Default for BuiltinToolsSettings {
    fn default() -> Self {
        Self {
            version: 1,
            disabled: Vec::new(),
        }
    }
}

/// 前端展示用的工具组视图（camelCase，与 TS 类型逐字段对应）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BuiltinToolView {
    pub id: String,
    pub name: String,
    pub description: String,
    pub tools: Vec<String>,
    pub enabled: bool,
    pub requirement: Option<String>,
}

/// 设置文件路径：`<app namespace>/builtin-tools.json`。
pub(crate) fn path() -> Result<PathBuf, String> {
    crate::engine::app_namespace_dir().map(|dir| dir.join(FILE_NAME))
}

/// 读取当前设置；任何失败都回落默认值（全开）。
pub(crate) fn load() -> BuiltinToolsSettings {
    match path() {
        Ok(path) => read_at(&path),
        Err(_) => BuiltinToolsSettings::default(),
    }
}

/// 某个内置工具组是否启用（默认启用）。
pub(crate) fn is_enabled(id: &str) -> bool {
    !load().disabled.iter().any(|item| item == id)
}

/// 读取设置：缺失/损坏/版本不符 → 默认值（不覆盖文件）。
fn read_at(path: &Path) -> BuiltinToolsSettings {
    let Ok(text) = std::fs::read_to_string(path) else {
        return BuiltinToolsSettings::default();
    };
    match serde_json::from_str::<BuiltinToolsSettings>(&text) {
        Ok(settings) if settings.version == 1 => settings,
        _ => BuiltinToolsSettings::default(),
    }
}

/// 原子写：同目录临时文件 + rename，避免半写状态被下一次读取。
fn write_at(path: &Path, settings: &BuiltinToolsSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| format!("序列化设置失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入设置失败: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("保存设置失败: {e}")
    })
}

fn view(settings: &BuiltinToolsSettings, entry: &CatalogEntry) -> BuiltinToolView {
    BuiltinToolView {
        id: entry.id.to_string(),
        name: entry.name.to_string(),
        description: entry.description.to_string(),
        tools: entry.tools.iter().map(|tool| tool.to_string()).collect(),
        enabled: !settings.disabled.iter().any(|item| item == entry.id),
        requirement: entry.requirement.map(|text| text.to_string()),
    }
}

fn list_with(settings: &BuiltinToolsSettings) -> Vec<BuiltinToolView> {
    CATALOG.iter().map(|entry| view(settings, entry)).collect()
}

/// 列出全部内置工具组及开关状态。
#[tauri::command]
pub(crate) fn builtin_tools_list() -> Vec<BuiltinToolView> {
    list_with(&load())
}

/// 打开/关闭一个内置工具组；返回更新后的完整列表。
#[tauri::command]
pub(crate) fn builtin_tools_set_enabled(
    id: String,
    enabled: bool,
) -> Result<Vec<BuiltinToolView>, String> {
    if !CATALOG.iter().any(|entry| entry.id == id) {
        return Err(format!("未知的内置工具组: {id}"));
    }
    let path = path()?;
    let mut settings = read_at(&path);
    settings.version = 1;
    settings.disabled.retain(|item| item != &id);
    if !enabled {
        settings.disabled.push(id);
    }
    write_at(&path, &settings)?;
    Ok(list_with(&settings))
}

/// 「关于 → 调试」用的运行时信息。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppDebugInfo {
    pub version: String,
    pub identifier: String,
    pub platform: String,
    pub arch: String,
    pub data_dir: String,
}

/// 开发者模式（隐藏「调试」分区）只活在内存里：关闭应用即失效，
/// 下次需要重新在关于页连点版本号 5 次解锁。
static DEVELOPER_MODE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub(crate) fn app_debug_mode_get() -> bool {
    DEVELOPER_MODE.load(std::sync::atomic::Ordering::Relaxed)
}

#[tauri::command]
pub(crate) fn app_debug_mode_set(enabled: bool) -> bool {
    DEVELOPER_MODE.store(enabled, std::sync::atomic::Ordering::Relaxed);
    enabled
}

#[tauri::command]
pub(crate) fn app_debug_info(app: tauri::AppHandle) -> AppDebugInfo {
    AppDebugInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        identifier: app.config().identifier.clone(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        data_dir: path()
            .ok()
            .and_then(|path| path.parent().map(|dir| dir.to_string_lossy().to_string()))
            .unwrap_or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_file(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir()
            .join(format!("lightr-builtin-tools-{tag}-{nanos}"))
            .join(FILE_NAME)
    }

    #[test]
    fn missing_file_is_all_enabled() {
        let path = tmp_file("missing");
        assert_eq!(read_at(&path), BuiltinToolsSettings::default());
        assert!(read_at(&path).disabled.is_empty());
    }

    #[test]
    fn roundtrip_keeps_disabled_ids() {
        let path = tmp_file("roundtrip");
        let written = BuiltinToolsSettings {
            version: 1,
            disabled: vec![ID_BROWSER.to_string(), ID_IMAGE.to_string()],
        };
        write_at(&path, &written).unwrap();
        assert_eq!(read_at(&path), written);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn unknown_version_and_corruption_fall_back() {
        let path = tmp_file("version");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{"version":2,"disabled":["browser"]}"#).unwrap();
        assert_eq!(read_at(&path), BuiltinToolsSettings::default());
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(read_at(&path), BuiltinToolsSettings::default());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn unknown_ids_are_still_listed_and_default_enabled() {
        let settings = BuiltinToolsSettings {
            version: 1,
            disabled: vec!["retired".into()],
        };
        let list = list_with(&settings);
        assert_eq!(list.len(), CATALOG.len());
        assert!(list.iter().all(|item| item.enabled));
    }
}
