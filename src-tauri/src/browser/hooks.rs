//! 页面加载、标题、主框架提交与 console 的宿主侧处理：只更新 registry 与事件，
//! 不在这里做策略判断（导航白名单在 `policy.rs`，由 surface 的 navigation
//! handler 调用）。
//!
//! 锁纪律：先更新状态并 clone，释放 guard 后再 emit 或调用 surface。

use tauri::{AppHandle, Manager, Url};

use super::agent;
use super::console::ConsoleEvent;
use super::registry::{BrowserRegistry, OpenSource};
use super::types::{BrowserTabState, GrantLevel};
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
        if default_grant_should_consume(
            settings.default_agent_grant,
            tab.open_source,
            tab.default_grant_applied,
            grantable,
        ) {
            // 「消耗」与「是否已有 grant」解耦：Agent 打开时已由
            // `apply_default_grant_now` 立即共享、但标记未置位；这里统一把标记
            // 置位，避免后续导航再次自动共享。
            tab.default_grant_applied = true;
            // 已有 grant（例如 Agent 打开时立即套用的默认授权，或重定向后仍
            // 覆盖当前 origin）不覆盖；只有在当前 origin 尚无 grant 时才改授。
            if tab.state.agent_grant.is_none() {
                if let Some(origin) = new_origin.clone() {
                    pending_default = Some((settings.default_agent_grant, origin));
                }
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

/// Agent 经 MCP 打开标签后立即套用默认授权，使 `browser_open_tab` 的返回即为
/// 共享投影。只处理 `OpenSource::Agent`；不消耗 `default_grant_applied`（首次
/// 提交仍会消耗，并可在重定向改变 origin 时改授到最终 origin）。
pub(crate) fn apply_default_grant_now(
    app: &AppHandle,
    tab_id: &str,
) -> Option<BrowserTabState> {
    let registry = app.try_state::<BrowserRegistry>()?;
    let settings = settings::load();
    let origin = {
        let tabs = registry.lock();
        let tab = tabs.get(tab_id)?;
        if tab.open_source != OpenSource::Agent
            || tab.default_grant_applied
            || tab.state.agent_grant.is_some()
        {
            return None;
        }
        tab.state.origin.clone()?
    };
    if settings.default_agent_grant == GrantLevel::None {
        return None;
    }
    let probed = listener::loopback_port(&origin).and_then(listener::probe);
    let mut tabs = registry.lock();
    let tab = tabs.get_mut(tab_id)?;
    if tab.state.origin.as_deref() != Some(origin.as_str()) || tab.state.agent_grant.is_some() {
        return None;
    }
    agent::apply_grant(&mut tab.state, settings.default_agent_grant, probed.as_ref()).ok()?;
    Some(tab.state.clone())
}

/// 默认授权是否应在本轮提交「消耗」一次（design §4.6）。
///
/// 用户主动打开（`OpenSource::User`）与 Agent 经 MCP 打开（`OpenSource::Agent`）
/// 的标签都套用：每个标签只在**首次可授权 origin** 消耗一次。弹窗
/// （`OpenSource::Popup`）、后续导航（`already_applied`）、不可授权 origin 不套用。
///
/// 「消耗」与「是否已有 grant」解耦：Agent 打开时可能已经由
/// [`apply_default_grant_now`] 立即套用了默认授权，但标记仍必须在这里消耗，否则
/// 后续跨 origin 导航撤销后会被再次自动共享。是否改写 grant 由调用方另行判断。
fn default_grant_should_consume(
    level: GrantLevel,
    source: OpenSource,
    already_applied: bool,
    origin_grantable: bool,
) -> bool {
    level != GrantLevel::None
        && source != OpenSource::Popup
        && !already_applied
        && origin_grantable
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_grant_applies_to_first_grantable_commit() {
        assert!(default_grant_should_consume(
            GrantLevel::Read,
            OpenSource::User,
            false,
            true
        ));
        assert!(default_grant_should_consume(
            GrantLevel::Control,
            OpenSource::User,
            false,
            true
        ));
    }

    #[test]
    fn default_grant_applies_to_agent_opened_tabs() {
        // Agent 经 MCP 打开的标签同样在首次可授权提交时套用默认授权。
        for level in [GrantLevel::Read, GrantLevel::Control] {
            assert!(default_grant_should_consume(
                level,
                OpenSource::Agent,
                false,
                true
            ));
        }
    }

    #[test]
    fn default_grant_skips_popup_and_repeat() {
        // 弹窗不套用。
        assert!(!default_grant_should_consume(
            GrantLevel::Read,
            OpenSource::Popup,
            false,
            true
        ));
        // 已套用过（第二次导航）不套用。
        assert!(!default_grant_should_consume(
            GrantLevel::Read,
            OpenSource::User,
            true,
            true
        ));
    }

    #[test]
    fn default_grant_skips_ungrantable_and_none() {
        // opaque / 未提交文档不套用。
        assert!(!default_grant_should_consume(
            GrantLevel::Read,
            OpenSource::User,
            false,
            false
        ));
        // 设置为 none。
        assert!(!default_grant_should_consume(
            GrantLevel::None,
            OpenSource::User,
            false,
            true
        ));
        // 「消耗」与「是否已有 grant」解耦：即使当前 origin 已有 grant（例如
        // Agent 打开时已立即套用），首次提交仍要消耗标记，避免后续导航再次
        // 自动共享。
        assert!(default_grant_should_consume(
            GrantLevel::Read,
            OpenSource::Agent,
            false,
            true
        ));
    }
}
