//! 标签注册表：`tabId -> BrowserTab`，全模块唯一的锁。
//!
//! 锁纪律（评审必查）：
//! 1. 锁内只读写 map，不调用 surface；
//! 2. 锁内不 emit 事件——先 clone 出 `BrowserTabState`，释放 guard 再发；
//! 3. 需要 surface 时先 clone 句柄，释放 guard 后操作。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};

use super::console::ConsoleRing;
use super::surface::BrowserSurface;
use super::types::{Bounds, BrowserTabState};

/// 标签的来源。默认授权对用户与 Agent 主动打开的标签生效，弹窗不生效
/// （design §4.6）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OpenSource {
    #[default]
    User,
    /// 弹窗创建的标签；Phase 3 的默认授权与事件接入后才会构造。弹窗不套用默认授权。
    #[allow(dead_code)]
    Popup,
    /// Agent 经 MCP `browser_open_tab` 打开的标签。`defaultAgentGrant` 为
    /// `read` / `control` 时，打开返回前即套用默认授权（不消耗标记），首次主框架
    /// 提交再消耗一次标记；`none` 时保持未共享。
    Agent,
}

/// 单个标签的宿主状态。
#[derive(Debug, Clone)]
pub struct BrowserTab {
    pub state: BrowserTabState,
    /// 原生表面。打开流程中先插入 `None`，建好后再 `set_surface`；关闭时先
    /// `take` 出记录、释放锁，再关表面。
    pub surface: Option<BrowserSurface>,
    pub last_bounds: Option<Bounds>,
    pub visible: bool,
    /// 创建顺序，用于 `list_tabs` 稳定排序。
    pub ordinal: u64,
    /// 标签的来源：用户从 UI 打开、弹窗创建，或 Agent 经 MCP 打开。默认授权对
    /// 用户与 Agent 生效，弹窗不生效。
    pub open_source: OpenSource,
    /// `defaultAgentGrant` 是否已在首次可授权主框架提交时消耗过；每个标签最多
    /// 一次。Agent 打开时的立即套用不设置此标记。
    pub default_grant_applied: bool,
    /// 宿主侧导航 epoch，由 hooks 在每次主框架提交时 +1；read-grant 的
    /// `generation = <token>.<epoch>` 会用到。
    pub epoch: u64,
    /// 每个文档一个的 console ring；导航提交时清空但保留 `seq`。
    pub console: ConsoleRing,
}

#[derive(Default)]
pub struct BrowserRegistry {
    tabs: Mutex<HashMap<String, BrowserTab>>,
    seq: AtomicU64,
    owner: OnceLock<String>,
}

impl BrowserRegistry {
    /// 全模块唯一的锁。调用方必须遵守模块头的锁纪律——尤其不得在持锁期间调用
    /// `ChildHandle`（会跨到主线程）。
    pub(crate) fn lock(&self) -> MutexGuard<'_, HashMap<String, BrowserTab>> {
        // 中毒时继续使用内部数据：注册表只存纯数据，没有需要回滚的不变量。
        self.tabs.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 单调递增的标签 id：`tab-1`、`tab-2`……生命周期内不复用。
    #[allow(dead_code)]
    pub fn next_id(&self) -> String {
        self.allocate().0
    }

    /// 同时给出 id 与创建序号，避免为了同一件事再取一次原子计数。
    pub fn allocate(&self) -> (String, u64) {
        let n = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        (format!("tab-{n}"), n)
    }

    pub fn insert(&self, tab: BrowserTab) {
        self.lock().insert(tab.state.id.clone(), tab);
    }

    pub fn remove(&self, tab_id: &str) -> Option<BrowserTab> {
        self.lock().remove(tab_id)
    }

    pub fn get(&self, tab_id: &str) -> Option<BrowserTab> {
        self.lock().get(tab_id).cloned()
    }

    pub fn state(&self, tab_id: &str) -> Option<BrowserTabState> {
        self.lock().get(tab_id).map(|t| t.state.clone())
    }

    /// 取出表面句柄（clone），供调用方在锁外操作。
    pub fn surface(&self, tab_id: &str) -> Option<BrowserSurface> {
        self.lock().get(tab_id).and_then(|t| t.surface.clone())
    }

    pub fn set_surface(&self, tab_id: &str, surface: BrowserSurface) {
        if let Some(tab) = self.lock().get_mut(tab_id) {
            tab.surface = Some(surface);
        }
    }

    /// 移除整个记录。关闭流程的第一步，用于阻断后续命令。
    pub fn take(&self, tab_id: &str) -> Option<BrowserTab> {
        self.lock().remove(tab_id)
    }

    /// 按创建顺序返回所有标签状态。
    pub fn states(&self) -> Vec<BrowserTabState> {
        let mut tabs: Vec<_> = self.lock().values().cloned().collect();
        tabs.sort_by_key(|t| t.ordinal);
        tabs.into_iter().map(|t| t.state).collect()
    }

    /// 在锁内更新状态，返回更新后的快照；标签不存在时返回 `None`。
    pub fn update_state(
        &self,
        tab_id: &str,
        f: impl FnOnce(&mut BrowserTabState),
    ) -> Option<BrowserTabState> {
        let mut tabs = self.lock();
        let tab = tabs.get_mut(tab_id)?;
        f(&mut tab.state);
        Some(tab.state.clone())
    }

    #[allow(dead_code)]
    pub fn last_bounds(&self, tab_id: &str) -> Option<Bounds> {
        self.lock().get(tab_id).and_then(|t| t.last_bounds)
    }

    pub fn set_last_bounds(&self, tab_id: &str, bounds: Bounds) {
        if let Some(tab) = self.lock().get_mut(tab_id) {
            tab.last_bounds = Some(bounds);
        }
    }

    pub fn set_visible(&self, tab_id: &str, visible: bool) {
        if let Some(tab) = self.lock().get_mut(tab_id) {
            tab.visible = visible;
        }
    }

    pub fn visible(&self, tab_id: &str) -> Option<bool> {
        self.lock().get(tab_id).map(|t| t.visible)
    }

    /// 第一次打开标签时记录 owner 窗口 label；后续不一致由命令层拒绝。
    pub fn set_owner(&self, label: String) -> bool {
        self.owner.set(label).is_ok()
    }

    pub fn owner(&self) -> Option<&str> {
        self.owner.get().map(String::as_str)
    }

    /// 宿主侧导航 epoch +1，返回新值；标签不存在时返回 `None`。
    #[allow(dead_code)]
    pub fn bump_epoch(&self, tab_id: &str) -> Option<u64> {
        let mut tabs = self.lock();
        let tab = tabs.get_mut(tab_id)?;
        tab.epoch = tab.epoch.saturating_add(1);
        Some(tab.epoch)
    }

    #[allow(dead_code)]
    pub fn epoch(&self, tab_id: &str) -> Option<u64> {
        self.lock().get(tab_id).map(|t| t.epoch)
    }

    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::types::TabKind;

    fn blank(id: &str, ordinal: u64) -> BrowserTab {
        BrowserTab {
            state: BrowserTabState {
                id: id.into(),
                kind: TabKind::Blank,
                title: None,
                url: Some("about:blank".into()),
                origin: None,
                loading: false,
                can_go_back: false,
                can_go_forward: false,
                agent_grant: None,
            },
            surface: None,
            last_bounds: None,
            visible: false,
            ordinal,
            open_source: OpenSource::User,
            default_grant_applied: false,
            epoch: 0,
            console: ConsoleRing::new(false),
        }
    }

    #[test]
    fn ids_are_monotonic_and_not_reused() {
        let r = BrowserRegistry::default();
        assert_eq!(r.next_id(), "tab-1");
        assert_eq!(r.next_id(), "tab-2");
    }

    #[test]
    fn states_are_sorted_by_creation_order() {
        let r = BrowserRegistry::default();
        r.insert(blank("tab-2", 2));
        r.insert(blank("tab-1", 1));
        let ids: Vec<_> = r.states().into_iter().map(|s| s.id).collect();
        assert_eq!(ids, vec!["tab-1", "tab-2"]);
    }

    #[test]
    fn update_and_remove_round_trip() {
        let r = BrowserRegistry::default();
        r.insert(blank("tab-1", 1));
        let updated = r
            .update_state("tab-1", |s| s.title = Some("Hi".into()))
            .unwrap();
        assert_eq!(updated.title.as_deref(), Some("Hi"));
        assert!(r.get("tab-1").is_some());
        assert!(r.remove("tab-1").is_some());
        assert!(r.get("tab-1").is_none());
        assert!(r.update_state("tab-1", |_| {}).is_none());
    }

    #[test]
    fn owner_is_set_once() {
        let r = BrowserRegistry::default();
        assert!(r.set_owner("main".into()));
        assert!(!r.set_owner("other".into()));
        assert_eq!(r.owner(), Some("main"));
    }

    #[test]
    fn epoch_bumps() {
        let r = BrowserRegistry::default();
        r.insert(blank("tab-1", 1));
        assert_eq!(r.bump_epoch("tab-1"), Some(1));
        assert_eq!(r.bump_epoch("tab-1"), Some(2));
        assert_eq!(r.epoch("tab-1"), Some(2));
        assert_eq!(r.bump_epoch("missing"), None);
    }
}
