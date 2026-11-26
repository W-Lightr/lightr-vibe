//! 页面加载、标题、主框架提交与 console 的宿主侧处理：只更新 registry 与事件，
//! 不在这里做策略判断（导航白名单在 `policy.rs`，由 surface 的 navigation
//! handler 调用）。
//!
//! 锁纪律：先更新状态并 clone，释放 guard 后再 emit 或调用 surface。

use tauri::{AppHandle, Manager, Url};

use super::agent;
use super::console::ConsoleEvent;
use super::registry::{BrowserRegistry, OpenSource};
use super::types::GrantLevel;
use super::{events, listener, policy, settings};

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

/// 顶层 frame 的一条 console 行。不 emit；前端通过读取命令取得。
pub fn console_event(app: &AppHandle, tab_id: &str, event: ConsoleEvent) {
    let Some(registry) = app.try_state::<BrowserRegistry>() else {
        return;
    };
    let mut tabs = registry.lock();
    if let Some(tab) = tabs.get_mut(tab_id) {
        tab.console.push(event);
    }
}

/// 主框架导航提交（新文档）：epoch +1、console 清空、origin 变化撤销 grant，
/// 并按设置一次性套用默认授权。
///
/// `Page.frameNavigated` 对同一 URL 的 reload 也会触发，因此这里不比较 URL，
/// 一律当作新文档处理。
pub fn main_frame_commit(app: &AppHandle, tab_id: &str, url: &str) {
    let Some(registry) = app.try_state::<BrowserRegistry>() else {
        return;
    };
    // 设置读取是文件 IO，放在锁外。
    let settings = settings::load();
    let new_origin = Url::parse(url).ok().and_then(|parsed| policy::origin_of(&parsed));

    let mut pending_default: Option<(GrantLevel, String)> = None;

    let changed_state = {
        let mut tabs = registry.lock();
        let Some(tab) = tabs.get_mut(tab_id) else {
            return;
        };
        tab.epoch = tab.epoch.saturating_add(1);
        tab.console.clear();
        tab.state.url = Some(url.to_string());
        tab.state.origin = new_origin.clone();
        tab.state.title = None;

        // origin 变化：与读取路径共享同一把锁，读取不会看到「新 origin + 旧 grant」。
        if let Some(grant) = tab.state.agent_grant.as_ref() {
            if !grant.covers(new_origin.as_deref().unwrap_or("")) {
                tab.state.agent_grant = None;
            }
        }

        let grantable = new_origin.is_some();
        if default_grant_decision(
            settings.default_agent_grant,
            tab.open_source,
            tab.default_grant_applied,
            tab.state.agent_grant.is_some(),
            grantable,
        ) {
            tab.default_grant_applied = true;
            if let Some(origin) = new_origin.clone() {
                pending_default = Some((settings.default_agent_grant, origin));
            }
        }
        Some(tab.state.clone())
    };

    if let Some(state) = changed_state {
        events::emit_state(app, state);
    }

    // 默认授权：探测在锁外，写入前复核 origin/grant 未变。
    let Some((level, origin)) = pending_default else {
        return;
    };
    let probed = listener::loopback_port(&origin).and_then(listener::probe);
    let updated = {
        let mut tabs = registry.lock();
        let Some(tab) = tabs.get_mut(tab_id) else {
            return;
        };
        if tab.state.origin.as_deref() == Some(origin.as_str()) && tab.state.agent_grant.is_none() {
            let _ = agent::apply_grant(&mut tab.state, level, probed.as_ref());
            Some(tab.state.clone())
        } else {
            None
        }
    };
    if let Some(state) = updated {
        events::emit_state(app, state);
    }
}

/// 默认授权是否应在本轮提交套用（design §4.6）。
///
/// 只作用于用户主动打开的标签的**首次可授权 origin**：弹窗、Agent 经 MCP 打开的
/// 标签、后续导航、已有 grant、不可授权 origin 都不套用。`Agent` 来源永远返回
/// false——默认授权不能把 Agent 打开的标签自动共享（AC10）。
fn default_grant_decision(
    level: GrantLevel,
    source: OpenSource,
    already_applied: bool,
    has_grant: bool,
    origin_grantable: bool,
) -> bool {
    level != GrantLevel::None
        && source == OpenSource::User
        && !already_applied
        && !has_grant
        && origin_grantable
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_grant_applies_to_first_grantable_commit() {
        assert!(default_grant_decision(
            GrantLevel::Read,
            OpenSource::User,
            false,
            false,
            true
        ));
        assert!(default_grant_decision(
            GrantLevel::Control,
            OpenSource::User,
            false,
            false,
            true
        ));
    }

    #[test]
    fn default_grant_skips_agent_opened_tabs() {
        // Agent 经 MCP 打开的标签在任何默认级别下都不得自动共享。
        for level in [GrantLevel::Read, GrantLevel::Control] {
            assert!(!default_grant_decision(
                level,
                OpenSource::Agent,
                false,
                false,
                true
            ));
        }
    }

    #[test]
    fn default_grant_skips_popup_and_repeat() {
        // 弹窗不套用。
        assert!(!default_grant_decision(
            GrantLevel::Read,
            OpenSource::Popup,
            false,
            false,
            true
        ));
        // 已套用过（第二次导航）不套用。
        assert!(!default_grant_decision(
            GrantLevel::Read,
            OpenSource::User,
            true,
            false,
            true
        ));
    }

    #[test]
    fn default_grant_skips_existing_or_ungrantable() {
        // 已有 grant 不覆盖。
        assert!(!default_grant_decision(
            GrantLevel::Read,
            OpenSource::User,
            false,
            true,
            true
        ));
        // opaque / 未提交文档不套用。
        assert!(!default_grant_decision(
            GrantLevel::Read,
            OpenSource::User,
            false,
            false,
            false
        ));
        // 设置为 none。
        assert!(!default_grant_decision(
            GrantLevel::None,
            OpenSource::User,
            false,
            false,
            true
        ));
    }
}
