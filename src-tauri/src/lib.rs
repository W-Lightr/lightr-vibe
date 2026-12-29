// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod acp;
mod acp_question;
mod agent;
mod updater;
mod agent_type;
mod automation;
#[cfg(target_os = "windows")]
mod browser;
mod builtin_tools;
mod delegation;
mod desktop_close;
mod engine;
mod fonts;
mod fs;
mod image_search;
mod image_studio;
mod knowledge;
mod lightr_agent;
mod links;
mod mcp;
mod office;
mod ooxml;
mod skills;
mod slide_cache;
mod storage;
mod task;
mod terminal;
mod worktree;

const STANDALONE_WINDOW_LABELS: [&str; 4] = [
    "office-window",
    "knowledge-window",
    "settings-window",
    "image-window",
];

fn is_standalone_window(label: &str) -> bool {
    STANDALONE_WINDOW_LABELS.contains(&label)
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

/// 用系统文件管理器打开目录（右键「打开文件资源」）。
/// 直接走 Rust 调 opener，避开插件 open_path 对路径 scope 的要求。
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|err| err.to_string())
}

/// Windows 11 无边框窗口由 DWM 单独控制圆角和描边。
#[cfg(target_os = "windows")]
fn apply_rounded_window(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };

    // Tao 的无边框阴影会在客户区上方保留 1 个逻辑像素，露出浅色顶边。
    // 先让客户区覆盖整个窗口，再设置圆角，避免依赖阴影提供圆角。
    if let Err(error) = window.set_shadow(false) {
        eprintln!("无法关闭窗口阴影: {error}");
    }

    let Ok(raw) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw.0 as _);

    unsafe {
        let corner = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&corner) as u32,
        );

        // 显式禁用 DWM 描边，避免系统默认边框在深色背景上形成亮线。
        let border = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &border as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&border) as u32,
        );
    }
}

/// 设置窗口由前端 `new WebviewWindow` 创建，创建完成后回传 label 应用圆角。
#[tauri::command]
fn window_apply_rounded(app: tauri::AppHandle, label: String) {
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window(&label) {
            apply_rounded_window(&window);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, label);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::Updates::default())
        .plugin(tauri_plugin_shell::init())
        // 目录选择对话框（design D1：前端 @tauri-apps/plugin-dialog open() 调用，
        // capabilities 仅授权 dialog:allow-open）
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            desktop_close::close_settings,
            desktop_close::set_close_behavior,
            desktop_close::close_main,
            updater::update_status,
            updater::update_check,
            updater::update_download,
            updater::update_defer,
            updater::update_install,
            greet,
            open_folder,
            fonts::system_list_fonts,
            window_apply_rounded,
            agent::agent_detect,
            agent::npm::agent_npm_status,
            agent::npm::agent_npm_install,
            agent::agent_read_config,
            agent::agent_write_config,
            agent::agent_read_env_file,
            agent::agent_write_env_file,
            engine::acp_list_agents,
            engine::engine_default_get,
            engine::engine_default_set,
            // 内置 Lightr Agent（goose-acp）：provider 设置读写 + 上游模型列表
            lightr_agent::lightr_agent_settings_get,
            lightr_agent::lightr_agent_settings_set,
            lightr_agent::lightr_set_approval_mode,
            lightr_agent::lightr_set_approval_mode_for_session,
            lightr_agent::lightr_agent_skills_dir,
            lightr_agent::lightr_agent_models_fetch,
            lightr_agent::lightr_agent_complete,
            image_search::image_search,
            image_search::image_fetch,
            image_studio::image_channels,
            image_studio::image_save_channel,
            image_studio::image_delete_channel,
            image_studio::image_history,
            image_studio::image_generate,
            image_studio::image_cancel,
            image_studio::image_favorite,
            image_studio::image_delete,
            image_studio::image_read,
            image_studio::image_read_reference,
            image_studio::image_export,
            image_studio::image_settings_get,
            image_studio::image_settings_set,
            // 技能管理（task 11-25-skills-mcp-management Step 2）
            skills::skills_list,
            skills::skills_available,
            skills::skills_create,
            skills::skills_import,
            skills::skills_update,
            skills::skills_delete,
            skills::skills_assign,
            skills::skills_sync,
            skills::skills_link_status,
            skills::skills_open_dir,
            // MCP 管理（task 11-25-skills-mcp-management Step 4）
            mcp::mcp_list,
            mcp::mcp_create,
            mcp::mcp_update,
            mcp::mcp_delete,
            mcp::mcp_set_enabled,
            mcp::mcp_assign,
            // Office 文档注册表 + Lightr Agent 结构化编辑（task 12-11-office-agent-poc）
            office::office_doc_register,
            office::office_doc_update,
            office::office_doc_active,
            office::office_doc_apply_ops,
            office::slide_deck_register,
            office::slide_deck_update,
            office::slide_deck_active,
            office::slide_deck_apply_ops,
            office::slide_deck_apply_pages,
            office::slide_deck_get,
            office::slide_deck_save_design,
            office::slide_deck_activate,
            office::slide_design_pending,
            office::slide_design_ack,
            office::slide_design_complete,
            office::sheet_sync_register,
            office::sheet_sync_update,
            office::sheet_sync_active,
            office::sheet_apply_cells,
            office::office_doc_undo,
            office::office_doc_redo,
            office::slide_deck_undo,
            office::sheet_undo,
            slide_cache::slide_cache_write,
            slide_cache::slide_cache_read,
            slide_cache::slide_cache_remove,
            fs::fs_list_dir,
            worktree::changes::git_changes,
            worktree::changes::git_comparison,
            worktree::changes::git_save_comparison,
            fs::fs_read_file,
            fs::fs_write_file,
            fs::fs_read_text,
            fs::fs_write_text,
            fs::fs_read_binary,
            fs::office_extract_text,
            fs::fs_write_binary,
            task::task_list,
            task::task_create,
            task::task_update,
            task::task_delete,
            task::task_transition,
            task::task_reorder,
            task::task_attach_session,
            task::task_archive,
            task::task_events,
            task::task_settle_turn,
            task::task_detach_session,
            task::task_duplicate,
            task::task_attach_worktree,
            task::task_clear_worktree,
            task::task_worktree_issue,
            // 知识库（task 12-08-knowledge-base）
            knowledge::commands::kb_list_bases,
            knowledge::commands::kb_list_dir,
            knowledge::commands::kb_create_base,
            knowledge::commands::kb_rename_base,
            knowledge::commands::kb_delete_base,
            knowledge::commands::kb_add_files,
            knowledge::commands::kb_delete_entry,
            knowledge::commands::kb_rename_entry,
            knowledge::commands::kb_file_statuses,
            knowledge::commands::kb_settings_get,
            knowledge::commands::kb_settings_set,
            knowledge::commands::kb_scan_now,
            knowledge::commands::kb_retry_failed,
            knowledge::commands::kb_reprocess_source,
            knowledge::commands::kb_processing_status,
            knowledge::commands::kb_clear_wiki,
            knowledge::commands::kb_delete_wiki,
            knowledge::commands::kb_read_wiki_page,
            knowledge::commands::kb_now_iso,
            // git worktree 隔离（task 10-26-worktree-backend）：全仓唯一调用 git 的模块
            worktree::worktree_repo_info,
            worktree::worktree_create,
            worktree::worktree_commit_all,
            worktree::worktree_remove,
            // 侧栏终端（PTY）：打开/输入/调尺寸/关闭
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            acp::acp_connect,
            acp::acp_disconnect,
            acp::acp_status,
            acp::acp_probe_options,
            acp::agent_model_context_window,
            acp::acp_session_new,
            acp::acp_session_load,
            acp::acp_prompt,
            acp::acp_cancel,
            acp::acp_session_close,
            acp::acp_set_config,
            acp::acp_respond_permission,
            acp::acp_answer_elicitation,
            delegation::delegation_get_settings,
            delegation::delegation_set_settings,
            delegation::delegation_list,
            // 内置技能（内置 MCP 工具组）开关 + 关于页调试信息
            builtin_tools::builtin_tools_list,
            builtin_tools::builtin_tools_set_enabled,
            builtin_tools::app_debug_info,
            builtin_tools::app_debug_mode_get,
            builtin_tools::app_debug_mode_set,
            // 完整 OOXML 模型（第一阶段）：包检查 + 字体补丁
            ooxml::ooxml_inspect,
            ooxml::ooxml_inspect_bytes,
            ooxml::ooxml_patch_format,
            ooxml::ooxml_patch_bytes,
            // 自动化（task 10-26-automation-scheduler）：CRUD + 调度引擎
            automation::automation_list,
            automation::automation_get,
            automation::automation_create,
            automation::automation_update,
            automation::automation_set_enabled,
            automation::automation_delete,
            automation::automation_mark_seen,
            automation::automation_compute_next_run,
            automation::automation_runs,
            automation::automation_run_status,
            automation::automation_run_now,
            automation::automation_cancel_run,
            automation::automation_run_status_values,
            // 内置浏览器表面（task 11-26-browser-surface）。属性会透传到生成的
            // match 分支，非 Windows 目标不会解析这些路径。
            #[cfg(target_os = "windows")]
            browser::commands::browser_open_tab,
            #[cfg(target_os = "windows")]
            browser::commands::browser_close,
            #[cfg(target_os = "windows")]
            browser::commands::browser_set_bounds,
            #[cfg(target_os = "windows")]
            browser::commands::browser_set_visible,
            #[cfg(target_os = "windows")]
            browser::commands::browser_navigate,
            #[cfg(target_os = "windows")]
            browser::commands::browser_reload,
            #[cfg(target_os = "windows")]
            browser::commands::browser_stop,
            #[cfg(target_os = "windows")]
            browser::commands::browser_go_back,
            #[cfg(target_os = "windows")]
            browser::commands::browser_go_forward,
            #[cfg(target_os = "windows")]
            browser::commands::browser_list_tabs,
            #[cfg(target_os = "windows")]
            browser::commands::browser_get_state,
            #[cfg(target_os = "windows")]
            browser::commands::browser_open_devtools,
            #[cfg(target_os = "windows")]
            browser::commands::browser_debug_world_eval,
            #[cfg(target_os = "windows")]
            browser::commands::browser_agent_grant,
            #[cfg(target_os = "windows")]
            browser::commands::browser_agent_act,
            #[cfg(target_os = "windows")]
            browser::commands::browser_agent_eval,
            #[cfg(target_os = "windows")]
            browser::commands::browser_eval_decide,
            #[cfg(target_os = "windows")]
            browser::commands::browser_agent_snapshot,
            #[cfg(target_os = "windows")]
            browser::commands::browser_agent_console,
            #[cfg(target_os = "windows")]
            browser::commands::browser_agent_capture,
            #[cfg(target_os = "windows")]
            browser::commands::browser_settings_get,
            #[cfg(target_os = "windows")]
            browser::commands::browser_settings_set
        ])
        .on_window_event(|window, event| {
            use tauri::{Manager, WindowEvent};
            match (window.label(), event) {
                ("main", WindowEvent::CloseRequested { api, .. }) => {
                    api.prevent_close();
                    desktop_close::request(window.app_handle(), false);
                }
                (label, WindowEvent::Destroyed) if is_standalone_window(label) => {
                    if window.label() == "office-window" {
                        acp::close_office_connections(window.app_handle());
                    }
                    // 关掉设置或知识库不要打断仍在 Office 编辑的用户。
                    if window.label() != "office-window"
                        && window.get_webview_window("office-window").is_some()
                    {
                        return;
                    }
                    if desktop_close::in_tray(window.app_handle()) {
                        return;
                    }
                    if let Some(main) = window.get_webview_window("main") {
                        if matches!(main.is_visible(), Ok(false)) {
                            let _ = main.show();
                            let _ = main.unminimize();
                            let _ = main.set_focus();
                        }
                    }
                }
                _ => {}
            }
        })
        .setup(|app| {
            use tauri::Manager;
            desktop_close::setup(app.handle());
            // 内置浏览器：记录主线程 id（wry WebView 只能在主线程创建/操作），
            // 并把标签注册表托管到 Tauri state。命令在 Phase 1 注册。
            #[cfg(target_os = "windows")]
            {
                use tauri::Manager;
                // 主窗口在 tauri.conf.json 中创建：启动时设置 DWM 圆角并隐藏描边。
                if let Some(window) = app.get_webview_window("main") {
                    apply_rounded_window(&window);
                }
                browser::init_main_thread();
                app.manage(browser::registry::BrowserRegistry::default());
                app.manage(browser::confirm::EvalGate::new());
            }
            // 自动化调度引擎：拿独占锁 -> boot 恢复 -> spawn 主循环。
            // 拿不到锁时不驱动（CRUD 仍可用），见 design 5.1/5.2。
            automation::engine::boot_engine(app.handle().clone());
            // 知识库后台轮询器：启动时自愈缓存，之后按设置间隔惰性加工。
            knowledge::poller::start(app.handle().clone());
            // 侧栏终端的 PTY 会话表（进程生命周期由前端标签驱动）。
            app.manage(terminal::TerminalState::default());
            Ok(())
        })
        // ACP 长驻子进程清理：App.vue onBeforeUnmount 不可靠 → Rust 侧退出钩子
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            use tauri::Manager;
            if let tauri::RunEvent::Exit = event {
                acp::shutdown();
                // 结束侧栏终端仍存活的 shell 进程。
                if let Some(state) = app.try_state::<terminal::TerminalState>() {
                    terminal::shutdown(&state);
                }
                // 必须在主线程释放子 webview；Exit 已在主线程。
                #[cfg(target_os = "windows")]
                browser::shutdown(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::is_standalone_window;

    #[test]
    fn standalone_window_guard_includes_every_window_owner() {
        for label in [
            "office-window",
            "knowledge-window",
            "settings-window",
            "image-window",
        ] {
            assert!(is_standalone_window(label), "{label} must keep main hidden");
        }
        assert!(!is_standalone_window("main"));
    }
}
