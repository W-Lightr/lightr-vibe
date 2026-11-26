//! 表面句柄：`Send + Clone` 的枚举，调用方从 registry 里 clone 出来后在锁外
//! 操作。第一个平台只有原生子 webview 一种。

use std::fmt;

use super::surface_child::{ChildError, ChildHandle, SurfaceMetrics};
use super::types::Bounds;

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
