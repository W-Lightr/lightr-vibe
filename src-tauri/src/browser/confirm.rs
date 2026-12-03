//! `browser_eval` 的逐条确认与全局单槽。
//!
//! 这个模块只回答「现在能不能问」和「人怎么答的」：
//!
//! * **全应用同一时刻只问一个问题。** 同时出现两个对话框，用户无法确定刚
//!   按下的按钮属于哪段代码；第二个请求直接 `browser_eval_busy`，不排队。
//! * **拒绝换来安静。** 刚说过「不」的标签在 [`EVAL_DECLINE_COOLDOWN`] 内
//!   不再询问；否则 Agent 可以连问两百次，第二百次就是误点的那次。
//! * **沉默就是拒绝。** 无人应答、前端不在、答案永远不来，全部在
//!   [`EVAL_CONFIRM_TIMEOUT`] 后按拒绝处理，绝不按允许。
//!
//! 单槽与 `pending` 分开：即使关闭逐条确认，同一时刻也只允许一个脚本执行，
//! 避免两个同步死循环同时占住渲染进程无法区分。

use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// 对话框最长的等待时间；前端同步倒计时，这里是「窗口根本不在」的兜底。
pub const EVAL_CONFIRM_TIMEOUT: Duration = Duration::from_secs(120);

/// 被拒绝/超时后，该标签的安静期。
pub const EVAL_DECLINE_COOLDOWN: Duration = Duration::from_secs(15);

/// `browser://eval-request`：把这段代码放到用户面前。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalRequestPayload {
    /// 标识这一次询问，答案原样带回。
    pub request_id: String,
    pub tab_id: String,
    /// 本版本只有一个主窗口。
    pub owner_window: String,
    /// grant 绑定的 origin，也就是代码将运行的地方。
    pub origin: String,
    /// 页面自己的标题，方便区分同站多个标签。
    pub title: String,
    /// 代码原文，不摘要、不高亮：批准代码就是批准全部。
    pub code: String,
    /// Unix 毫秒；到点即视为拒绝。
    pub expires_at: i64,
}

/// 为什么没有把代码放到任何人面前。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AskRefused {
    /// 另一个脚本正在等待答案（或正在执行）。
    Busy,
    /// 这个标签刚拒绝过一次，还在安静期。
    CoolingDown,
}

struct Busy {
    request_id: String,
    #[allow(dead_code)]
    started_at: Instant,
}

struct Pending {
    request_id: String,
    tab_id: String,
    answer: Sender<bool>,
}

#[derive(Default)]
struct Inner {
    busy: Option<Busy>,
    pending: Option<Pending>,
    /// tabId → 安静期结束时刻。
    cooling: HashMap<String, Instant>,
}

/// 全局一个的单槽与待确认问题。
#[derive(Default)]
pub struct EvalGate {
    inner: Mutex<Inner>,
}

/// 占用单槽的 RAII 句柄；无论正常返回、拒绝还是 panic，Drop 都会释放。
pub struct BusyGuard<'a> {
    gate: &'a EvalGate,
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.gate.release();
    }
}

impl EvalGate {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 占用全局单槽。`None` 表示另一个脚本正在执行或等待确认。
    pub fn acquire(&self, _tab_id: &str, request_id: &str) -> Option<BusyGuard<'_>> {
        let now = Instant::now();
        let mut inner = self.lock();
        inner.cooling.retain(|_, until| *until > now);
        if inner.busy.is_some() || inner.pending.is_some() {
            return None;
        }
        inner.busy = Some(Busy {
            request_id: request_id.to_string(),
            started_at: now,
        });
        Some(BusyGuard { gate: self })
    }

    fn release(&self) {
        let mut inner = self.lock();
        inner.pending = None;
        inner.busy = None;
    }

    /// 该标签是否仍在拒绝后的安静期。
    pub fn is_cooling(&self, tab_id: &str) -> bool {
        self.is_cooling_at(tab_id, Instant::now())
    }

    pub fn is_cooling_at(&self, tab_id: &str, now: Instant) -> bool {
        let mut inner = self.lock();
        inner.cooling.retain(|_, until| *until > now);
        inner.cooling.contains_key(tab_id)
    }

    /// 为 `request_id` 挂上等待答案的槽。冷却 → `CoolingDown`；已有问题 →
    /// `Busy`。调用方应已通过 [`Self::acquire`] 占用单槽。
    pub fn arm(&self, tab_id: &str, request_id: &str) -> Result<Receiver<bool>, AskRefused> {
        self.arm_at(tab_id, request_id, Instant::now())
    }

    pub fn arm_at(
        &self,
        tab_id: &str,
        request_id: &str,
        now: Instant,
    ) -> Result<Receiver<bool>, AskRefused> {
        let mut inner = self.lock();
        inner.cooling.retain(|_, until| *until > now);
        if inner.cooling.contains_key(tab_id) {
            return Err(AskRefused::CoolingDown);
        }
        if inner.pending.is_some() {
            return Err(AskRefused::Busy);
        }
        // 防御性：单槽必须由同一个请求持有，否则问题会被挂到别人的执行上。
        let Some(busy) = inner.busy.as_ref() else {
            return Err(AskRefused::Busy);
        };
        if busy.request_id != request_id {
            return Err(AskRefused::Busy);
        }
        let (tx, rx) = mpsc::channel();
        inner.pending = Some(Pending {
            request_id: request_id.to_string(),
            tab_id: tab_id.to_string(),
            answer: tx,
        });
        Ok(rx)
    }

    /// 用户回答了。`false` 表示这个 id 没有对应的问题（已超时或来自旧请求）。
    pub fn decide(&self, request_id: &str, allow: bool) -> bool {
        self.decide_at(request_id, allow, Instant::now())
    }

    pub fn decide_at(&self, request_id: &str, allow: bool, now: Instant) -> bool {
        let mut inner = self.lock();
        let matches = inner
            .pending
            .as_ref()
            .is_some_and(|pending| pending.request_id == request_id);
        if !matches {
            return false;
        }
        let pending = inner.pending.take().expect("checked just above");
        if !allow {
            inner
                .cooling
                .insert(pending.tab_id.clone(), now + EVAL_DECLINE_COOLDOWN);
        }
        // 等待方可能已超时；答案无处可去，但安静期仍然成立。
        let _ = pending.answer.send(allow);
        true
    }

    /// 没人及时回答。释放问题槽并按拒绝写安静期。
    pub fn abandon(&self, request_id: &str) {
        self.abandon_at(request_id, Instant::now());
    }

    /// 标签关闭：属于它的等待中问题立即按拒绝收尾，不再等 120 秒。
    pub fn abandon_tab(&self, tab_id: &str) {
        self.abandon_tab_at(tab_id, Instant::now());
    }

    pub fn abandon_tab_at(&self, tab_id: &str, now: Instant) {
        let mut inner = self.lock();
        let matches = inner
            .pending
            .as_ref()
            .is_some_and(|pending| pending.tab_id == tab_id);
        if !matches {
            return;
        }
        if let Some(pending) = inner.pending.take() {
            inner
                .cooling
                .insert(pending.tab_id, now + EVAL_DECLINE_COOLDOWN);
        }
    }

    pub fn abandon_at(&self, request_id: &str, now: Instant) {
        let mut inner = self.lock();
        let matches = inner
            .pending
            .as_ref()
            .is_some_and(|pending| pending.request_id == request_id);
        if !matches {
            return;
        }
        if let Some(pending) = inner.pending.take() {
            inner
                .cooling
                .insert(pending.tab_id, now + EVAL_DECLINE_COOLDOWN);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_snippet_at_a_time_across_the_app() {
        let gate = EvalGate::new();
        let _first = gate.acquire("t1", "r1").expect("slot is free");
        assert!(gate.acquire("t2", "r2").is_none());
    }

    #[test]
    fn the_answer_reaches_the_asker() {
        let gate = EvalGate::new();
        let _busy = gate.acquire("t1", "r1").expect("slot");
        let rx = gate.arm("t1", "r1").expect("armed");
        assert!(gate.decide("r1", true));
        assert_eq!(rx.recv_timeout(Duration::from_secs(1)), Ok(true));
    }

    #[test]
    fn an_answer_to_the_wrong_question_is_ignored() {
        let gate = EvalGate::new();
        let _busy = gate.acquire("t1", "r1").expect("slot");
        let rx = gate.arm("t1", "r1").expect("armed");
        assert!(!gate.decide("r-other", true));
        assert_eq!(gate.arm("t1", "r2").err(), Some(AskRefused::Busy));
        assert!(gate.decide("r1", false));
        assert_eq!(rx.recv_timeout(Duration::from_secs(1)), Ok(false));
    }

    #[test]
    fn a_refusal_buys_quiet_on_that_tab_only() {
        let gate = EvalGate::new();
        let start = Instant::now();
        let _busy = gate.acquire("t1", "r1").expect("slot");
        let _rx = gate.arm_at("t1", "r1", start).expect("armed");
        assert!(gate.decide_at("r1", false, start));
        assert_eq!(
            gate.arm_at("t1", "r2", start).err(),
            Some(AskRefused::CoolingDown)
        );
        assert!(gate.is_cooling_at("t1", start));
        assert!(!gate.is_cooling_at("t2", start));

        let later = start + EVAL_DECLINE_COOLDOWN + Duration::from_millis(1);
        assert!(!gate.is_cooling_at("t1", later));
    }

    #[test]
    fn allowing_does_not_quiet_the_tab() {
        let gate = EvalGate::new();
        let start = Instant::now();
        let _busy = gate.acquire("t1", "r1").expect("slot");
        let _rx = gate.arm_at("t1", "r1", start).expect("armed");
        assert!(gate.decide_at("r1", true, start));
        assert!(!gate.is_cooling_at("t1", start));
    }

    #[test]
    fn silence_frees_the_slot_and_quiets_the_tab() {
        let gate = EvalGate::new();
        let start = Instant::now();
        let _busy = gate.acquire("t1", "r1").expect("slot");
        let rx = gate.arm_at("t1", "r1", start).expect("armed");
        gate.abandon_at("r1", start);
        assert!(rx.recv_timeout(Duration::from_millis(10)).is_err());
        assert!(gate.is_cooling_at("t1", start));
        assert!(!gate.is_cooling_at("t2", start));
    }

    #[test]
    fn abandoning_a_stale_id_leaves_the_live_question_alone() {
        let gate = EvalGate::new();
        let start = Instant::now();
        let _busy = gate.acquire("t1", "r1").expect("slot");
        let _first = gate.arm_at("t1", "r1", start).expect("armed");
        assert!(gate.decide_at("r1", true, start));

        // 第二个请求需要自己的单槽；先释放上一个。
        drop(_busy);
        let _busy2 = gate.acquire("t1", "r2").expect("slot");
        let rx = gate.arm_at("t1", "r2", start).expect("armed");
        gate.abandon_at("r1", start);
        assert!(gate.decide_at("r2", true, start));
        assert_eq!(rx.recv_timeout(Duration::from_secs(1)), Ok(true));
    }

    #[test]
    fn drop_releases_the_slot() {
        let gate = EvalGate::new();
        {
            let _busy = gate.acquire("t1", "r1").expect("slot");
        }
        assert!(gate.acquire("t1", "r2").is_some());
    }

    #[test]
    fn closing_a_tab_wakes_its_question_and_quiets_it() {
        let gate = EvalGate::new();
        let start = Instant::now();
        let _busy = gate.acquire("t1", "r1").expect("slot");
        let rx = gate.arm_at("t1", "r1", start).expect("armed");
        gate.abandon_tab_at("t1", start);
        // 发送端被丢弃，等待方立刻拿到 Disconnected，而不是站满 120 秒。
        assert!(rx.recv_timeout(Duration::from_millis(10)).is_err());
        assert!(gate.is_cooling_at("t1", start));
        assert!(!gate.is_cooling_at("t2", start));
    }

    #[test]
    fn closing_another_tab_leaves_the_question_alone() {
        let gate = EvalGate::new();
        let start = Instant::now();
        let _busy = gate.acquire("t1", "r1").expect("slot");
        let rx = gate.arm_at("t1", "r1", start).expect("armed");
        gate.abandon_tab_at("t2", start);
        assert!(gate.decide_at("r1", true, start));
        assert_eq!(rx.recv_timeout(Duration::from_secs(1)), Ok(true));
    }
}
