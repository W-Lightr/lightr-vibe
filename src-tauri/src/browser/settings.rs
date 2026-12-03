//! `browser.json` 读写：与引擎设置、MCP 共享应用命名空间，但使用独立文件——
//! 绝不改写 `settings.json` 的 `defaultEngineId`。
//!
//! 读取宽进：文件缺失、损坏或 `version` 不是 1 时一律回落默认值，不阻断启动。
//! 写入严出：同目录临时文件 + rename，避免半写状态被下一次读取。

use std::path::{Path, PathBuf};

use super::types::{BrowserCommandError, BrowserSettings};

/// 设置文件路径：`<app namespace>/browser.json`。
pub fn path() -> Result<PathBuf, BrowserCommandError> {
    crate::engine::app_namespace_dir()
        .map(|dir| dir.join("browser.json"))
        .map_err(|e| BrowserCommandError::new("browser_open_failed", e))
}

/// 读取当前设置；任何失败都回落默认值（全部关闭）。
pub fn load() -> BrowserSettings {
    match path() {
        Ok(path) => read_at(&path),
        Err(_) => BrowserSettings::default(),
    }
}

/// 原子写入当前设置。
pub fn save(settings: &BrowserSettings) -> Result<(), String> {
    let path = path().map_err(|e| e.to_string())?;
    write_at(&path, settings)
}

/// 缺失或损坏 → 默认；可解析但 `version != 1` → 默认（不覆盖文件）。
pub fn read_at(path: &Path) -> BrowserSettings {
    let Ok(text) = std::fs::read_to_string(path) else {
        return BrowserSettings::default();
    };
    match serde_json::from_str::<BrowserSettings>(&text) {
        Ok(settings) if settings.version == 1 => settings,
        _ => BrowserSettings::default(),
    }
}

/// 原子写：先写同目录临时文件再 rename，避免半写状态被下一次读取。
pub fn write_at(path: &Path, settings: &BrowserSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建设置目录失败：{e}"))?;
    }
    let text = serde_json::to_string(settings).map_err(|e| format!("序列化设置失败：{e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入设置失败：{e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("重命名设置失败：{e}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::types::GrantLevel;

    fn temp_path(name: &str) -> PathBuf {
        let unique = format!(
            "lightr-browser-settings-{}-{}-{name}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        std::env::temp_dir().join(unique).join("browser.json")
    }

    #[test]
    fn missing_file_falls_back_to_defaults() {
        let path = temp_path("missing");
        let settings = read_at(&path);
        assert_eq!(settings, BrowserSettings::default());
        assert!(!settings.tools_enabled);
        assert_eq!(settings.default_agent_grant, GrantLevel::None);
        assert!(!settings.eval_enabled);
        assert_eq!(settings.snapshot_max_chars, 40000);
    }

    #[test]
    fn roundtrip_preserves_all_fields() {
        let path = temp_path("roundtrip");
        let written = BrowserSettings {
            version: 1,
            enabled: true,
            tools_enabled: true,
            default_agent_grant: GrantLevel::Read,
            eval_enabled: true,
            eval_approval_on: true,
            snapshot_max_chars: 20000,
        };
        write_at(&path, &written).unwrap();
        assert_eq!(read_at(&path), written);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn legacy_enabled_only_file_still_reads() {
        let path = temp_path("legacy");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{"enabled":true}"#).unwrap();
        let settings = read_at(&path);
        assert!(settings.enabled);
        assert!(!settings.tools_enabled);
        assert_eq!(settings.version, 1);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn unknown_version_and_corruption_fall_back() {
        let path = temp_path("version");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{"version":2,"enabled":true}"#).unwrap();
        assert_eq!(read_at(&path), BrowserSettings::default());

        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(read_at(&path), BrowserSettings::default());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
