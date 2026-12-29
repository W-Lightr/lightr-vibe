use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow,
};

#[derive(Default, Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Behavior {
    #[default]
    Ask,
    Tray,
    Exit,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    behavior: Behavior,
    tray_available: bool,
}

struct Desktop {
    tray_available: bool,
    hidden: AtomicBool,
}

pub fn in_tray(app: &AppHandle) -> bool {
    app.try_state::<Desktop>()
        .is_some_and(|s| s.hidden.load(Ordering::Acquire))
}

fn restore(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if main.show().is_ok() {
            app.state::<Desktop>()
                .hidden
                .store(false, Ordering::Release);
            let _ = main.unminimize();
            let _ = main.set_focus();
        }
    }
}

pub fn request(app: &AppHandle, explicit_exit: bool) {
    if explicit_exit {
        // 退出被未保存内容阻止时，主窗口必须可见。
        restore(app);
    }
    let _ = app.emit_to("main", "desktop-close-request", explicit_exit);
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show-main", "显示主窗口", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit-app", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &exit])?;
    let mut builder = TrayIconBuilder::with_id("lightr-main")
        .tooltip("Lightr Vibe")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show-main" => restore(app),
            "exit-app" => request(app, true),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

pub fn setup(app: &AppHandle) {
    let tray_available = app.default_window_icon().is_some() && create_tray(app).is_ok();
    app.manage(Desktop {
        tray_available,
        hidden: AtomicBool::new(false),
    });
}

fn preference_path(window: &WebviewWindow) -> Result<std::path::PathBuf, String> {
    if !matches!(window.label(), "main" | "settings-window") {
        return Err("当前窗口不能访问关闭偏好".into());
    }
    Ok(crate::engine::app_namespace_dir()?.join("close-behavior.json"))
}

fn effective(behavior: Behavior, available: bool) -> Behavior {
    if behavior == Behavior::Tray && !available {
        Behavior::Ask
    } else {
        behavior
    }
}

#[tauri::command]
pub fn close_settings(window: WebviewWindow) -> Result<Settings, String> {
    let path = preference_path(&window)?;
    let tray_available = window.state::<Desktop>().tray_available;
    let saved = crate::storage::read_json::<Behavior>(&path)
        .ok()
        .flatten()
        .unwrap_or_default();
    Ok(Settings {
        behavior: effective(saved, tray_available),
        tray_available,
    })
}

#[tauri::command]
pub fn set_close_behavior(window: WebviewWindow, behavior: Behavior) -> Result<(), String> {
    let path = preference_path(&window)?;
    if effective(behavior, window.state::<Desktop>().tray_available) != behavior {
        return Err("系统托盘不可用".into());
    }
    let json = serde_json::to_string(&behavior).map_err(|e| e.to_string())?;
    crate::storage::atomic_write(&path, &json)?;
    let _ = window
        .app_handle()
        .emit_to("settings-window", "close-behavior-changed", behavior);
    Ok(())
}

#[tauri::command]
pub async fn close_main(
    window: WebviewWindow,
    behavior: Behavior,
    remember: bool,
) -> Result<(), String> {
    if window.label() != "main" || behavior == Behavior::Ask {
        return Err("无效的关闭操作".into());
    }
    let app = window.app_handle();
    let state = app.state::<Desktop>();
    if behavior == Behavior::Tray {
        if !state.tray_available || app.tray_by_id("lightr-main").is_none() {
            return Err("系统托盘不可用，请选择退出软件".into());
        }
        if remember {
            set_close_behavior(window.clone(), behavior)?;
        }
        state.hidden.store(true, Ordering::Release);
        if let Err(error) = window.hide() {
            state.hidden.store(false, Ordering::Release);
            return Err(error.to_string());
        }
    } else {
        if crate::updater::installing(app)
            || crate::image_studio::generation_active()
            || (crate::automation::engine::engine().is_some()
                && !crate::automation::service::list_active_runs()?.is_empty())
        {
            return Err("正在安装更新、生图或执行自动化，请等待任务完成后再退出".into());
        }
        if remember {
            set_close_behavior(window.clone(), behavior)?;
        }
        app.exit(0);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tray_unavailable_reverts_to_ask() {
        assert_eq!(effective(Behavior::Tray, false), Behavior::Ask);
        assert_eq!(effective(Behavior::Tray, true), Behavior::Tray);
        assert_eq!(effective(Behavior::Exit, false), Behavior::Exit);
        for mode in [Behavior::Ask, Behavior::Exit, Behavior::Tray] {
            let json = serde_json::to_string(&mode).unwrap();
            assert_eq!(serde_json::from_str::<Behavior>(&json).unwrap(), mode);
        }
    }
}
