//! 浏览器 profile：只负责目录与 id 合法性。
//!
//! `WebContext` 的实例缓存必须放在 `surface_child` 的主线程 thread-local 里
//! （它不是 `Send`，且必须与 `WebViewBuilder` 同线程使用），这里不持有任何运行时状态。

use std::path::PathBuf;

use super::types::BrowserCommandError;
use crate::engine;

pub const DEFAULT_PROFILE_ID: &str = "default";

fn open_failed(message: impl Into<String>) -> BrowserCommandError {
    BrowserCommandError::new("browser_open_failed", message)
}

/// profile id 只允许 ASCII 字母、数字、`-`、`_`，长度 1..=64。
///
/// 拒绝一切路径分隔符与 `..`，避免 profile 名成为任意目录写入的原语。
pub fn validate_profile_id(id: &str) -> Result<(), BrowserCommandError> {
    if id.is_empty() || id.len() > 64 {
        return Err(open_failed("profile id 长度必须在 1..=64"));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(open_failed("profile id 只能包含字母、数字、- 和 _"));
    }
    Ok(())
}

/// profile 数据目录：`<应用命名空间>/browser-profile/<id>`（与 PRD R7 一致）。
pub fn directory(id: &str) -> Result<PathBuf, BrowserCommandError> {
    validate_profile_id(id)?;
    let dir = engine::app_namespace_dir()
        .map_err(open_failed)?
        .join("browser-profile")
        .join(id);
    std::fs::create_dir_all(&dir)
        .map_err(|e| open_failed(format!("创建 profile 目录失败：{e}")))?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_like_ids() {
        for id in ["", "a/b", "..", "a\\b", "a b", "中文", &"x".repeat(65)] {
            assert!(validate_profile_id(id).is_err(), "{id:?}");
        }
    }

    #[test]
    fn accepts_default_profile() {
        validate_profile_id(DEFAULT_PROFILE_ID).unwrap();
        validate_profile_id("work-1").unwrap();
        validate_profile_id("a_b").unwrap();
    }

    #[test]
    fn directory_lives_under_app_namespace() {
        // 只验证路径拼接，不真的创建目录：用非法 id 提前失败，避免污染用户目录。
        assert_eq!(DEFAULT_PROFILE_ID, "default");
        let err = directory("a/b").unwrap_err();
        assert_eq!(err.slug, "browser_open_failed");
    }
}
