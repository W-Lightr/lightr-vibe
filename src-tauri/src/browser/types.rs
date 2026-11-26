//! 浏览器 wire types：与 `src/types/browser.ts` 一一对应。
//!
//! 本模块只做数据与纯函数，不触碰 webview；命令与 surface 在后续模块。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TabKind {
    Page,
    Blank,
}

/// 子 webview 的逻辑像素矩形（CSS 像素），由前端占位元素测量得到。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// 授权类型的线上形状先固定，本批次恒为 `None`。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum GrantLevel {
    #[default]
    None,
    Read,
    Control,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListenerIdentity {
    pub program: Option<String>,
    pub workdir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentGrant {
    pub level: GrantLevel,
    pub origin: String,
    pub listener: Option<ListenerIdentity>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTabState {
    pub id: String,
    pub kind: TabKind,
    pub title: Option<String>,
    pub url: Option<String>,
    pub origin: Option<String>,
    pub loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    #[serde(default)]
    pub agent_grant: Option<AgentGrant>,
}

/// 设置文件形状：`<app namespace>/browser.json`。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSettings {
    pub enabled: bool,
}

impl Default for BrowserSettings {
    fn default() -> Self {
        Self { enabled: false }
    }
}

/// 命令错误：前端按 `slug` 映射文案，`message` 仅用于诊断与兜底展示。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCommandError {
    pub slug: &'static str,
    pub message: String,
}

impl BrowserCommandError {
    pub fn new(slug: &'static str, message: impl Into<String>) -> Self {
        Self {
            slug,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for BrowserCommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.slug, self.message)
    }
}

impl std::error::Error for BrowserCommandError {}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserStatePayload {
    pub tab: BrowserTabState,
}

/// 把逻辑像素按 DPI 取整到设备像素，宽高至少一个设备像素。
///
/// 保留逻辑像素单位返回：wry 的 `Rect` 接收逻辑像素，前端也以 CSS 像素测量；
/// 只有取整这一步需要经过设备像素，避免 125% / 150% 下的半像素抖动。
pub fn snap_bounds(b: Bounds, scale: f64) -> Bounds {
    let s = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    Bounds {
        x: (b.x * s).round() / s,
        y: (b.y * s).round() / s,
        width: ((b.width * s).round() / s).max(1.0 / s),
        height: ((b.height * s).round() / s).max(1.0 / s),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tab_state_serializes_camel_case() {
        let state = BrowserTabState {
            id: "tab-1".into(),
            kind: TabKind::Blank,
            title: None,
            url: Some("about:blank".into()),
            origin: None,
            loading: false,
            can_go_back: true,
            can_go_forward: false,
            agent_grant: None,
        };
        let v = serde_json::to_value(&state).unwrap();
        assert_eq!(v["canGoBack"], true);
        assert_eq!(v["canGoForward"], false);
        assert!(v.get("agentGrant").is_some());
        assert_eq!(v["agentGrant"], serde_json::Value::Null);
        assert_eq!(v["kind"], "blank");
    }

    #[test]
    fn settings_default_is_disabled() {
        assert!(!BrowserSettings::default().enabled);
    }

    #[test]
    fn grant_level_serializes_lowercase() {
        assert_eq!(serde_json::to_value(GrantLevel::Read).unwrap(), "read");
        assert_eq!(
            serde_json::to_value(GrantLevel::Control).unwrap(),
            "control"
        );
    }

    #[test]
    fn snap_bounds_rounds_to_device_pixels() {
        let b = Bounds {
            x: 10.3,
            y: 20.6,
            width: 100.4,
            height: 50.2,
        };
        // scale 1.25：10.3*1.25=12.875 → 13 → 10.4；20.6*1.25=25.75 → 26 → 20.8
        let snapped = snap_bounds(b, 1.25);
        assert!((snapped.x - 10.4).abs() < 1e-9, "{snapped:?}");
        assert!((snapped.y - 20.8).abs() < 1e-9, "{snapped:?}");
        // 100.4*1.25=125.5 → 126 → 100.8
        assert!((snapped.width - 100.8).abs() < 1e-9, "{snapped:?}");
    }

    #[test]
    fn snap_bounds_keeps_minimum_one_device_pixel() {
        let b = Bounds {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        };
        let snapped = snap_bounds(b, 2.0);
        assert!(snapped.width >= 0.5);
        assert!(snapped.height >= 0.5);
    }

    #[test]
    fn snap_bounds_tolerates_invalid_scale() {
        let b = Bounds {
            x: 1.2,
            y: 2.4,
            width: 10.0,
            height: 10.0,
        };
        // 非法 scale 一律回退到 1.0，但取整仍然发生（1.2→1、2.4→2）。
        let expected = Bounds {
            x: 1.0,
            y: 2.0,
            width: 10.0,
            height: 10.0,
        };
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(snap_bounds(b, scale), expected, "scale={scale}");
        }
    }
}
