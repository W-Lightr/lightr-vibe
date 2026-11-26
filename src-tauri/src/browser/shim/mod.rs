//! 平台 shim：目前只实现 Windows / WebView2。
//!
//! 父设计给的是 `PlatformShim` trait，本任务只有单一平台，用「模块函数 +
//! `#[cfg]`」表达同一组能力，等第二个平台出现再收敛成 trait，避免造未使用的抽象。
//!
//! 隔离世界的名字与绑定名是宿主与页面 helper 之间的契约：
//! - world 名 `lightr` 通过 CDP 参数传递，页面无法命名/进入；
//! - 绑定名 `__lightrSend` 由 CDP 注入到该世界，是 helper 唯一的发送原语。

#[cfg(target_os = "windows")]
pub mod windows;

/// 隔离世界名。只作为 CDP 参数出现，不写进页面脚本。
pub const WORLD_NAME: &str = "lightr";

/// `Runtime.addBinding` 在隔离世界里暴露的函数名。
pub const BINDING_NAME: &str = "__lightrSend";
