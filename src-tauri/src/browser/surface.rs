//! 表面句柄：`Send + Clone` 的枚举，调用方从 registry 里 clone 出来后在锁外
//! 操作。第一个平台只有原生子 webview 一种。

use std::fmt;

use super::surface_child::{ChildError, ChildHandle, SurfaceMetrics};
use super::types::Bounds;

/// 受信指针的鼠标键；与 `act::Button` 有意分开，surface 不依赖动作语义。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerButton {
    Left,
    Right,
}

/// 在视口 CSS 像素坐标上投递的一次真实指针手势（design §7.1）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PointerGesture {
    Move { x: f64, y: f64 },
    Click {
        x: f64,
        y: f64,
        button: PointerButton,
        /// 1 = 单击，2 = 双击（最多 3）。
        count: u8,
    },
}

/// `NotDelivered` 才允许调用方回退合成；`Partial` 表示页面可能已经看到部分
/// 事件，再合成一次会变成双事件。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerDelivery {
    Delivered,
    NotDelivered,
    Partial,
}

#[derive(Debug, Clone)]
pub struct SurfaceError(pub String);

impl fmt::Display for SurfaceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for SurfaceError {}

impl From<ChildError> for SurfaceError {
    fn from(err: ChildError) -> Self {
        SurfaceError(err.to_string())
    }
}

#[derive(Clone, Debug)]
pub enum BrowserSurface {
    Child(ChildHandle),
}

impl BrowserSurface {
    pub fn navigate(&self, url: &str) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.load_url(url)?),
        }
    }

    pub fn reload(&self) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.reload()?),
        }
    }

    pub fn set_bounds(&self, bounds: Bounds) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.set_bounds(bounds)?),
        }
    }

    pub fn set_visible(&self, visible: bool) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.set_visible(visible)?),
        }
    }

    pub fn go_back(&self) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.go_back()?),
        }
    }

    pub fn go_forward(&self) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.go_forward()?),
        }
    }

    pub fn stop(&self) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.stop()?),
        }
    }

    /// 一次主线程往返取得地址与历史标志。
    pub fn metrics(&self) -> Result<SurfaceMetrics, SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.metrics()?),
        }
    }

    pub fn open_devtools(&self) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.open_devtools()?),
        }
    }

    pub fn eval_in_world(
        &self,
        expression: &str,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.eval_in_world(expression, callback)?),
        }
    }

    pub fn eval_in_world_await(
        &self,
        expression: &str,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => {
                Ok(handle.eval_in_world_await(expression, callback)?)
            }
        }
    }

    pub fn eval_raw_in_world(
        &self,
        expression: &str,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.eval_raw_in_world(expression, callback)?),
        }
    }

    /// 在页面默认主世界求值；只有 `browser_eval` 使用。
    pub fn eval_in_page(
        &self,
        expression: &str,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.eval_in_page(expression, callback)?),
        }
    }

    /// 当前平台是否有真实的指针投递通道。只有 Windows 子 webview 有；
    /// 关闭时动作一律走脚本合成。
    pub fn supports_trusted_input(&self) -> bool {
        match self {
            BrowserSurface::Child(_) => cfg!(target_os = "windows"),
        }
    }

    /// 投递真实指针；`done` 听到最终结果。
    pub fn dispatch_pointer(
        &self,
        gesture: PointerGesture,
        done: impl FnOnce(PointerDelivery) + Send + 'static,
    ) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.dispatch_pointer(gesture, done)?),
        }
    }

    pub fn capture_png(
        &self,
        callback: impl Fn(Result<String, String>) + Send + 'static,
    ) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.capture_png(callback)?),
        }
    }

    /// 关闭并从窗口上摘掉原生视图。
    pub fn close(&self) -> Result<(), SurfaceError> {
        match self {
            BrowserSurface::Child(handle) => Ok(handle.drop_surface()?),
        }
    }
}
