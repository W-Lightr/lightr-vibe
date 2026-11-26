//! 页面加载、标题、导航的宿主侧处理：只更新 registry 与事件，不在这里做
//! 策略判断（导航白名单在 `policy.rs`，由 surface 的 navigation handler 调用）。
//!
//! 锁纪律：先更新状态并 clone，释放 guard 后再 emit 或调用 surface。

use tauri::{AppHandle, Manager, Url};

use super::{events, policy, registry::BrowserRegistry};

/// `started` 为 `true` 时是页面开始加载，`false` 是完成。
pub fn page_load(app: &AppHandle, tab_id: &str, url: &Url, started: bool) {
    let Some(registry) = app.try_state::<BrowserRegistry>() else {
        return;
    };
    let state = registry.update_state(tab_id, |state| {
        state.url = Some(url.to_string());
        state.origin = policy::origin_of(url);
        state.loading = started;
        if started {
            // 旧文档的标题不能贴在新文档上。
            state.title = None;
        }
    });
    let Some(state) = state else {
        return;
    };
    events::emit_state(app, state);
    if started {
        return;
    }
    // 历史标志只有提交后才可信；surface 查询必须在锁外。
    let Some(surface) = registry.surface(tab_id) else {
        return;
    };
    let Ok(metrics) = surface.metrics() else {
        return;
    };
    let updated = registry.update_state(tab_id, |state| {
        state.can_go_back = metrics.can_go_back;
        state.can_go_forward = metrics.can_go_forward;
        if let Some(url) = metrics.url {
            state.url = Some(url);
        }
    });
    if let Some(updated) = updated {
        events::emit_state(app, updated);
    }
}

pub fn title_changed(app: &AppHandle, tab_id: &str, title: String) {
    let Some(registry) = app.try_state::<BrowserRegistry>() else {
        return;
    };
    let state = registry.update_state(tab_id, |state| {
        // 空标题是「没有标题」，前端回退到地址或「新标签页」。
        state.title = (!title.trim().is_empty()).then_some(title);
    });
    if let Some(state) = state {
        events::emit_state(app, state);
    }
}
