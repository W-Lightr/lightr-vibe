//! 内置浏览器（Windows 第一版）。
//!
//! 一个浏览器标签是 Rust 直接持有的原生子 webview：通过 `tauri-runtime-wry`
//! 重导出的 `wry` 调用 `WebViewBuilder::build_as_child` 建到工作区窗口上，
//! 不走 Tauri 的 `add_child`——否则主窗口会失去 `WebviewWindow` 身份，
//! 所有接收 `WebviewWindow` 参数的命令都会失效。
//!
//! 页面本身没有任何 Tauri IPC：`browser-*` 标签有意不出现在任何 capability 中，
//! 页面脚本只能通过隔离世界里的 helper 与宿主通信。
//!
//! 模块地图：
//! - `types`         — 与 `src/types/browser.ts` 对应的 wire types
//! - `policy`        — 地址规范化、scheme 白名单、origin
//! - `profile`       — profile 目录与 id 合法性
//! - `registry`      — `tabId -> BrowserTab`，全模块唯一的锁
//! - `agent`         — 授权模型：级别比较、origin 判断、grant 应用与撤销
//! - `listener`      — loopback 监听探测（Windows TCP 表 + 进程路径）
//! - `mcp`           — 伴生 MCP 适配层：参数解析、core 路由与结果渲染
//! - `read`          — 读取公共前缀：唯一 grant 检查点与隔离世界求值桥
//! - `snapshot`      — 懒安装脚本包、aria 快照、宿主保护截断
//! - `act`           — Agent 动作：宿主陈旧检查 + 隔离世界 `act` / 受信指针
//! - `eval`          — `browser_eval`：双门禁、确认、主世界执行与结果扣留
//! - `confirm`       — eval 逐条确认的全局单槽（120 秒超时、15 秒冷却）
//! - `console`       — 每文档 200 行 console ring buffer
//! - `capture`       — 视口/元素截图、裁剪缩放与体积重试
//! - `activity`      — `browser://activity` 审计事件
//! - `settings`      — `browser.json` 读写
//! - `surface`       — `Send + Clone` 的表面句柄
//! - `surface_child` — 主线程原生子 webview、`run_on_main`、生命周期
//! - `shim`          — 平台能力（Windows / WebView2 的 CDP 隔离世界、主世界求值、真实指针）
//! - `hooks`         — 页面加载、标题、导航、console 的宿主侧处理
//! - `events`        — `state` / `activity` / `settings` / `eval-request` 事件扇出
//! - `commands`      — Tauri 命令

pub mod activity;
pub mod act;
pub mod agent;
pub mod capture;
pub mod commands;
pub mod confirm;
pub mod console;
pub mod eval;
pub mod events;
pub mod hooks;
pub mod listener;
pub mod mcp;
pub mod policy;
pub mod profile;
pub mod read;
pub mod registry;
pub mod settings;
pub mod shim;
pub mod snapshot;
pub mod surface;
pub mod surface_child;
pub mod types;

use std::sync::OnceLock;
use std::thread::ThreadId;

/// 隔离世界 helper：只建立通道与就绪 ping。完整的 `__lightrAgent` 脚本包由
/// 授权读取路径懒安装（`snapshot::ensure_agent`），不随本文注入。
pub const HELPER_JS: &str = include_str!("js/helper.js");

/// 每个浏览器标签 webview 的 label 前缀。该前缀永远不得出现在 capabilities 中。
pub const TAB_LABEL_PREFIX: &str = "browser-";

pub fn tab_label(tab_id: &str) -> String {
    format!("{TAB_LABEL_PREFIX}{tab_id}")
}

static MAIN_THREAD: OnceLock<ThreadId> = OnceLock::new();

/// 在 `tauri::Builder::setup` 中调用一次，记录主线程 id。
pub fn init_main_thread() {
    let _ = MAIN_THREAD.set(std::thread::current().id());
}

pub fn on_main_thread() -> bool {
    MAIN_THREAD.get() == Some(&std::thread::current().id())
}

/// 退出时释放全部原生表面。`RunEvent::Exit` 已在主线程，内联执行。
pub fn shutdown(app: &tauri::AppHandle) {
    surface_child::shutdown(app);
}

#[cfg(test)]
mod tests {
    use super::{tab_label, TAB_LABEL_PREFIX};

    /// 浏览器标签绝不能拥有 Tauri IPC：label 与弹窗前缀不得出现在任何 capability 的
    /// `windows` / `webviews` 中，也不能被裸通配符覆盖。
    #[test]
    fn browser_labels_are_absent_from_every_capability() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut checked = 0;
        for entry in std::fs::read_dir(&dir).expect("capabilities dir") {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let raw = std::fs::read_to_string(&path).unwrap();
            let json: serde_json::Value = serde_json::from_str(&raw).unwrap();
            for key in ["windows", "webviews"] {
                let scoped = json[key].as_array().cloned().unwrap_or_default();
                for pattern in scoped.iter().filter_map(|w| w.as_str()) {
                    assert_ne!(
                        pattern,
                        "*",
                        "{}: a bare wildcard in {key} covers browser tabs",
                        path.display()
                    );
                    assert_ne!(
                        pattern,
                        "**",
                        "{}: a bare wildcard in {key} covers browser tabs",
                        path.display()
                    );
                    for forbidden in [TAB_LABEL_PREFIX, "browser-popup-"] {
                        assert!(
                            !pattern.starts_with(forbidden),
                            "{}: capability {key} pattern {pattern:?} grants IPC to browser surfaces",
                            path.display()
                        );
                    }
                }
            }
            checked += 1;
        }
        assert!(checked >= 1, "no capability files found");
    }

    #[test]
    fn tab_labels_carry_the_prefix() {
        assert_eq!(tab_label("abc"), "browser-abc");
    }
}
