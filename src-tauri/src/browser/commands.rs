//! 浏览器表面命令。全部 `async`：Tauri 放到异步运行时执行，内部通过
//! `run_on_main` 与主线程交互，不阻塞 UI 线程。

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};

use super::events;
use super::policy;
use super::profile::DEFAULT_PROFILE_ID;
use super::registry::{BrowserRegistry, BrowserTab, OpenSource};
use super::surface::BrowserSurface;
use super::surface_child;
use super::tab_label;
use super::types::{
    snap_bounds, Bounds, BrowserCommandError, BrowserSettings, BrowserTabState, TabKind,
};

fn no_such_tab(tab_id: &str) -> BrowserCommandError {
    BrowserCommandError::new("browser_no_such_tab", format!("标签 {tab_id} 不存在"))
}

fn open_failed(message: impl Into<String>) -> BrowserCommandError {
    BrowserCommandError::new("browser_open_failed", message)
}

fn read_failed(message: impl Into<String>) -> BrowserCommandError {
    BrowserCommandError::new("browser_read_failed", message)
}

/// 打开一个标签。时序见 design §5.3：先注册记录（surface 为 `None`），再在
/// 主线程建表面；建表面失败时移除记录。
#[tauri::command]
pub async fn browser_open_tab(
    app: AppHandle,
    window: WebviewWindow,
    url: Option<String>,
    profile_id: Option<String>,
    kind: Option<TabKind>,
) -> Result<BrowserTabState, BrowserCommandError> {
    if window.label() != "main" {
        return Err(open_failed(format!(
            "浏览器只能在工作区主窗口打开（当前窗口 {}）",
            window.label()
        )));
    }
    match profile_id.as_deref() {
        None | Some(DEFAULT_PROFILE_ID) => {}
        Some(other) => {
            return Err(open_failed(format!(
                "本版本只有一个浏览器 profile（default），收到 {other:?}"
            )))
        }
    }
    let registry = app.state::<BrowserRegistry>();
    let normalized = url.as_deref().map(policy::normalize_address).transpose()?;
    let kind = match (kind, normalized.is_some()) {
        (Some(TabKind::Blank), _) => TabKind::Blank,
        (_, true) => TabKind::Page,
        _ => TabKind::Blank,
    };
    let (tab_id, ordinal) = registry.allocate();
    let label = tab_label(&tab_id);
    if !registry.set_owner(window.label().to_string()) && registry.owner() != Some(window.label()) {
        return Err(open_failed("浏览器标签属于另一个窗口"));
    }
    let initial_url = normalized
        .as_ref()
        .map(|url| url.as_str().to_string())
        .unwrap_or_else(|| "about:blank".to_string());
    let origin = normalized.as_ref().and_then(policy::origin_of);
    let state = BrowserTabState {
        id: tab_id.clone(),
        kind,
        title: None,
        url: Some(initial_url),
        origin,
        loading: normalized.is_some(),
        can_go_back: false,
        can_go_forward: false,
        agent_grant: None,
    };
    registry.insert(BrowserTab {
        state: state.clone(),
        surface: None,
        last_bounds: Some(Bounds {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        }),
        visible: false,
        ordinal,
        open_source: OpenSource::User,
        default_grant_applied: false,
        epoch: 0,
    });
    let created = surface_child::create(
        &app,
        &window,
        &tab_id,
        &label,
        Bounds {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        },
        false,
        DEFAULT_PROFILE_ID,
    );
    match created {
        Ok(handle) => {
            // 建表面会泵消息循环，期间可能收到 `browser_close`（记录已被移除）。
            // 此时不能把无主 surface 留在 `SURFACES` 里到进程退出。
            if registry.get(&tab_id).is_none() {
                let _ = handle.drop_surface();
                return Err(no_such_tab(&tab_id));
            }
            registry.set_surface(&tab_id, BrowserSurface::Child(handle));
        }
        Err(err) => {
            registry.remove(&tab_id);
            return Err(open_failed(format!("创建浏览器表面失败：{err}")));
        }
    }
    if let (Some(url), Some(surface)) = (normalized, registry.surface(&tab_id)) {
        if let Err(err) = surface.navigate(url.as_str()) {
            registry.remove(&tab_id);
            let _ = surface.close();
            return Err(open_failed(format!("导航失败：{err}")));
        }
    }
    let state = registry.state(&tab_id).unwrap_or(state);
    events::emit_state(&app, state.clone());
    Ok(state)
}

/// 关闭标签。对不存在的标签幂等成功，避免关闭竞态刷错误。
#[tauri::command]
pub async fn browser_close(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    if let Some(tab) = registry.take(&tab_id) {
        if let Some(surface) = tab.surface {
            let _ = surface.close();
        }
    }
    Ok(())
}

/// 逻辑像素边界，按窗口 DPI 取整到设备像素后应用。标签或表面尚不存在时只记
/// 录，幂等成功。
#[tauri::command]
pub async fn browser_set_bounds(
    app: AppHandle,
    window: WebviewWindow,
    tab_id: String,
    bounds: Bounds,
    zoom: Option<f64>,
) -> Result<(), BrowserCommandError> {
    // 页面缩放不属于本批次；参数保留给前端后续扩展。
    let _ = zoom;
    let scale = window.scale_factor().unwrap_or(1.0);
    let snapped = snap_bounds(bounds, scale);
    let registry = app.state::<BrowserRegistry>();
    if registry.get(&tab_id).is_none() {
        return Ok(());
    }
    registry.set_last_bounds(&tab_id, snapped);
    if registry.visible(&tab_id) == Some(true) {
        if let Some(surface) = registry.surface(&tab_id) {
            let _ = surface.set_bounds(snapped);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_set_visible(
    app: AppHandle,
    tab_id: String,
    visible: bool,
) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    if registry.get(&tab_id).is_none() {
        return Ok(());
    }
    registry.set_visible(&tab_id, visible);
    if let Some(surface) = registry.surface(&tab_id) {
        if let Err(err) = surface.set_visible(visible) {
            eprintln!("[browser] tab {tab_id}: set_visible({visible}) failed: {err}");
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_navigate(
    app: AppHandle,
    tab_id: String,
    url: String,
) -> Result<BrowserTabState, BrowserCommandError> {
    let normalized = policy::normalize_address(&url)?;
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    let state = registry.update_state(&tab_id, |state| {
        state.url = Some(normalized.as_str().to_string());
        state.origin = policy::origin_of(&normalized);
        state.loading = true;
    });
    let Some(state) = state else {
        return Err(no_such_tab(&tab_id));
    };
    events::emit_state(&app, state.clone());
    surface
        .navigate(normalized.as_str())
        .map_err(|err| open_failed(format!("导航失败：{err}")))?;
    Ok(state)
}

#[tauri::command]
pub async fn browser_reload(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface.reload().map_err(|e| open_failed(e.to_string()))?;
    refresh_loading(&app, &registry, &tab_id, true);
    Ok(())
}

#[tauri::command]
pub async fn browser_stop(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface.stop().map_err(|e| open_failed(e.to_string()))?;
    refresh_loading(&app, &registry, &tab_id, false);
    Ok(())
}

#[tauri::command]
pub async fn browser_go_back(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface.go_back().map_err(|e| open_failed(e.to_string()))?;
    refresh_loading(&app, &registry, &tab_id, true);
    Ok(())
}

#[tauri::command]
pub async fn browser_go_forward(app: AppHandle, tab_id: String) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface
        .go_forward()
        .map_err(|e| open_failed(e.to_string()))?;
    refresh_loading(&app, &registry, &tab_id, true);
    Ok(())
}

fn refresh_loading(app: &AppHandle, registry: &BrowserRegistry, tab_id: &str, loading: bool) {
    if let Some(state) = registry.update_state(tab_id, |state| state.loading = loading) {
        events::emit_state(app, state);
    }
}

#[tauri::command]
pub async fn browser_list_tabs(
    app: AppHandle,
) -> Result<Vec<BrowserTabState>, BrowserCommandError> {
    Ok(app.state::<BrowserRegistry>().states())
}

/// 读操作：刷新地址与历史标志，但不发 `browser://state`。
#[tauri::command]
pub async fn browser_get_state(
    app: AppHandle,
    tab_id: String,
) -> Result<BrowserTabState, BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    let metrics = surface.metrics().map_err(|e| read_failed(e.to_string()))?;
    registry
        .update_state(&tab_id, |state| {
            if let Some(url) = metrics.url {
                state.url = Some(url);
            }
            state.can_go_back = metrics.can_go_back;
            state.can_go_forward = metrics.can_go_forward;
        })
        .ok_or_else(|| no_such_tab(&tab_id))
}

#[tauri::command]
pub async fn browser_open_devtools(
    app: AppHandle,
    tab_id: String,
) -> Result<(), BrowserCommandError> {
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    surface
        .open_devtools()
        .map_err(|e| open_failed(e.to_string()))
}

/// 开发构建专用：在主 frame 的隔离世界里求值，用来验证世界安装与 JSON 信封。
/// release 构建直接拒绝，不进入父契约。
#[tauri::command]
pub async fn browser_debug_world_eval(
    app: AppHandle,
    tab_id: String,
    expression: String,
) -> Result<Value, BrowserCommandError> {
    if !cfg!(debug_assertions) {
        return Err(BrowserCommandError::new(
            "browser_blocked",
            "browser_debug_world_eval 只在开发构建可用",
        ));
    }
    let registry = app.state::<BrowserRegistry>();
    let surface = registry
        .surface(&tab_id)
        .ok_or_else(|| no_such_tab(&tab_id))?;
    let (tx, rx) = std::sync::mpsc::channel();
    surface
        .eval_in_world(&expression, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|e| read_failed(e.to_string()))?;
    let received =
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(5)))
            .await
            .map_err(|e| read_failed(format!("求值任务失败：{e}")))?;
    let envelope = match received {
        Ok(Ok(json)) => json,
        Ok(Err(err)) => return Err(read_failed(err)),
        Err(_) => return Err(read_failed("隔离世界求值超时（5s）")),
    };
    let value: Value =
        serde_json::from_str(&envelope).map_err(|e| read_failed(format!("结果不可解析：{e}")))?;
    if value["ok"].as_bool() == Some(true) {
        Ok(json!({ "ok": true, "value": value["value"].clone() }))
    } else {
        Ok(json!({
            "ok": false,
            "error": value["error"].as_str().unwrap_or("evaluation failed"),
        }))
    }
}

// ---------------------------------------------------------------------------
// 设置（`browser.json`）
// ---------------------------------------------------------------------------

/// 与引擎设置、MCP 等共享应用命名空间，但使用独立文件——绝不改写
/// `settings.json` 的 `defaultEngineId`。
fn settings_path() -> Result<std::path::PathBuf, BrowserCommandError> {
    crate::engine::app_namespace_dir()
        .map(|dir| dir.join("browser.json"))
        .map_err(open_failed)
}

/// 缺失或损坏 → 默认关闭，不阻断启动。
fn read_settings_at(path: &Path) -> BrowserSettings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<BrowserSettings>(&text).ok())
        .unwrap_or_default()
}

/// 原子写：先写同目录临时文件再 rename，避免半写状态被下一次读取。
fn write_settings_at(path: &Path, settings: &BrowserSettings) -> Result<(), String> {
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

#[tauri::command]
pub async fn browser_settings_get() -> Result<BrowserSettings, BrowserCommandError> {
    Ok(read_settings_at(&settings_path()?))
}

#[tauri::command]
pub async fn browser_settings_set(
    app: AppHandle,
    settings: BrowserSettings,
) -> Result<(), BrowserCommandError> {
    write_settings_at(&settings_path()?, &settings).map_err(open_failed)?;
    // 设置窗口与工作区各自持有 store 实例，靠事件同步开关。
    events::emit_settings(&app, settings);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> std::path::PathBuf {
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
    fn settings_roundtrip_and_default() {
        let path = temp_path("roundtrip");
        // 文件缺失：默认关闭。
        assert_eq!(read_settings_at(&path), BrowserSettings::default());
        assert!(!read_settings_at(&path).enabled);

        write_settings_at(&path, &BrowserSettings { enabled: true }).unwrap();
        assert!(read_settings_at(&path).enabled);

        // 损坏 JSON：回落默认值，不 panic。
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(read_settings_at(&path), BrowserSettings::default());

        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
