//! Console 缓冲：每个标签、每个文档一个 200 行 ring buffer。
//!
//! 写入来自 shim 的 CDP 事件（`Runtime.consoleAPICalled` / `Runtime.exceptionThrown`
//! / `Log.entryAdded`），读取来自 `browser_agent_console`。这里只处理纯数据：
//! 速率窗口、容量淘汰、`seq` 单调与按需过滤，不触碰 webview，也不获取 registry
//! 锁（调用方在锁内调用，但本模块只做内存操作）。

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::read::{self, BrowserReadError};

pub const RING_CAPACITY: usize = 200;
pub const RATE_LIMIT_PER_SEC: u32 = 200;
pub const ENTRY_TEXT_CAP: usize = 4000;
/// MCP 读取的默认条数（design §6.3）；Tauri 命令显式传 `limit = None`。
pub const DEFAULT_LIMIT: usize = 100;

/// 单条日志级别；`serde` 输出 `debug` / `log` / `info` / `warn` / `error`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConsoleLevel {
    Debug,
    Log,
    Info,
    Warn,
    Error,
}

impl ConsoleLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            ConsoleLevel::Debug => "debug",
            ConsoleLevel::Log => "log",
            ConsoleLevel::Info => "info",
            ConsoleLevel::Warn => "warn",
            ConsoleLevel::Error => "error",
        }
    }
}

/// 行来源：console API / 未捕获异常 / Log 域。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConsoleSource {
    Console,
    Exception,
    Log,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleEntry {
    pub seq: u64,
    /// 宿主 Unix 毫秒。
    pub at: i64,
    pub level: ConsoleLevel,
    pub source: ConsoleSource,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    /// 始终为 `true`：v1 只接纳顶层 frame 的行。
    pub top: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleReadout {
    pub url: String,
    pub entries: Vec<ConsoleEntry>,
    pub dropped: u64,
    pub next_since: u64,
    pub more: bool,
}

/// 一次读取的过滤/预算选项。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ConsoleOptions {
    /// `None` = 不限条数。
    pub limit: Option<usize>,
    /// 只返回不低于该级别的行。
    pub min_level: Option<ConsoleLevel>,
    /// `0` = 不额外按文本预算截断。
    pub text_budget: usize,
}

/// shim 解析 CDP 事件后交给宿主的原始行。
#[derive(Debug, Clone, PartialEq)]
pub struct ConsoleEvent {
    pub level: ConsoleLevel,
    pub source: ConsoleSource,
    pub text: String,
    pub url: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
    /// 宿主 Unix 毫秒；缺失时由 `push` 补当前时间。
    pub at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct ConsoleRing {
    entries: VecDeque<ConsoleEntry>,
    next_seq: u64,
    dropped: u64,
    window_start: Instant,
    window_count: u32,
    available: bool,
}

impl ConsoleRing {
    pub fn new(available: bool) -> Self {
        Self {
            entries: VecDeque::new(),
            next_seq: 1,
            dropped: 0,
            window_start: Instant::now(),
            window_count: 0,
            available,
        }
    }

    /// WebView2 是否订阅到了 console 事件；false 时读取必须报错而不是返回空列表。
    pub fn available(&self) -> bool {
        self.available
    }

    pub fn dropped(&self) -> u64 {
        self.dropped
    }

    /// 当前 ring 内的行数（不含已淘汰的行）。
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// 写入一行；`now` 由调用方给出，测试可注入时钟。
    pub fn push_at(&mut self, event: ConsoleEvent, now: Instant) {
        if !self.available {
            return;
        }
        // 速率窗口：同一秒内最多 RATE_LIMIT_PER_SEC 行，其余计入 dropped。
        if now.duration_since(self.window_start) >= Duration::from_secs(1) {
            self.window_start = now;
            self.window_count = 0;
        }
        if self.window_count >= RATE_LIMIT_PER_SEC {
            self.dropped += 1;
            return;
        }
        self.window_count += 1;

        let entry = ConsoleEntry {
            seq: self.next_seq,
            at: event.at.unwrap_or_else(epoch_millis),
            level: event.level,
            source: event.source,
            text: truncate_text(&event.text),
            url: event.url,
            line: event.line,
            column: event.column,
            top: true,
        };
        self.next_seq += 1;
        self.entries.push_back(entry);
        if self.entries.len() > RING_CAPACITY {
            self.entries.pop_front();
            self.dropped += 1;
        }
    }

    /// 用当前时间写入一行。
    pub fn push(&mut self, event: ConsoleEvent) {
        self.push_at(event, Instant::now());
    }

    /// 新文档开始：清空 entries、dropped 与速率窗口，但**保留** `next_seq`，
    /// 这样调用方上一轮的 `since` 仍表示「我已看到的位置」。
    pub fn clear(&mut self) {
        self.entries.clear();
        self.dropped = 0;
        self.window_start = Instant::now();
        self.window_count = 0;
    }

    /// 按 `since` / `min_level` / `limit` / 文本预算过滤。返回 `(旧到新的行, more)`。
    pub fn read(&self, since: Option<u64>, opts: &ConsoleOptions) -> (Vec<ConsoleEntry>, bool) {
        let since = since.unwrap_or(0);
        let matching: Vec<&ConsoleEntry> = self
            .entries
            .iter()
            .filter(|entry| entry.seq >= since)
            .filter(|entry| match opts.min_level {
                Some(min) => entry.level >= min,
                None => true,
            })
            .collect();
        let total = matching.len();

        let mut out = Vec::new();
        let mut used = 0usize;
        let mut over_budget = false;
        for entry in matching {
            if let Some(limit) = opts.limit {
                if out.len() >= limit {
                    break;
                }
            }
            if opts.text_budget > 0 {
                let line_len = format!("[{}] {}\n", entry.level.as_str(), entry.text)
                    .chars()
                    .count();
                if used + line_len > opts.text_budget {
                    over_budget = true;
                    break;
                }
                used += line_len;
            }
            out.push(entry.clone());
        }
        let more = over_budget || total > out.len();
        (out, more)
    }
}

/// 下一次读取应传的 `since`：最后一条 +1；没有返回时沿用旧值。
pub fn next_since(entries: &[ConsoleEntry], since: Option<u64>) -> u64 {
    entries
        .last()
        .map(|entry| entry.seq + 1)
        .unwrap_or_else(|| since.unwrap_or(0))
}

fn truncate_text(text: &str) -> String {
    if text.chars().count() <= ENTRY_TEXT_CAP {
        return text.to_string();
    }
    let mut kept: String = text.chars().take(ENTRY_TEXT_CAP - 1).collect();
    kept.push('…');
    kept
}

fn epoch_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 读取 core：唯一授权检查点是 `read::prepare_read`；这里只做 ring 读取与
/// origin 复核。每次尝试都发 `browser://activity`。
///
/// `opts` 由调用方给出：Tauri 命令用 `ConsoleOptions::default()`（全量、不额外
/// 按预算截断），MCP 用 `limit = 100`、`text_budget = 40000`（design §6.3）。
pub fn agent_console_core(
    app: &tauri::AppHandle,
    tab_id: &str,
    since: Option<u64>,
    opts: ConsoleOptions,
) -> Result<ConsoleReadout, BrowserReadError> {
    let settings = super::settings::load();
    let target = read::prepare_read(app, tab_id, &settings, read::ACTION_CONSOLE)?;

    let result = read_console(app, tab_id, since, opts, &target);
    let outcome = if result.is_ok() { "done" } else { "failed" };
    super::activity::emit(app, tab_id, read::ACTION_CONSOLE, outcome);
    result
}

fn read_console(
    app: &tauri::AppHandle,
    tab_id: &str,
    since: Option<u64>,
    opts: ConsoleOptions,
    target: &read::ReadTarget,
) -> Result<ConsoleReadout, BrowserReadError> {
    use tauri::Manager;

    let registry = app.state::<super::registry::BrowserRegistry>();
    let tabs = registry.lock();
    let Some(tab) = tabs.get(tab_id) else {
        return Err(read::no_such_tab_error(tab_id));
    };
    if !tab.console.available() {
        return Err(read::read_failed("当前 WebView2 不支持 console 订阅"));
    }
    let Some(url) = tab.state.url.clone() else {
        return Err(read::read_failed("标签没有已提交的地址"));
    };
    // 读取结果必须仍属于授权时的 origin；期间导航就丢弃。
    if tab.state.origin.as_deref() != Some(target.expected_origin.as_str()) {
        return Err(read::read_failed("页面已导航，日志结果已丢弃"));
    }
    let (entries, more) = tab.console.read(since, &opts);
    let next = next_since(&entries, since);
    let dropped = tab.console.dropped();
    drop(tabs);

    Ok(ConsoleReadout {
        url,
        entries,
        dropped,
        next_since: next,
        more,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(level: ConsoleLevel, text: &str) -> ConsoleEvent {
        ConsoleEvent {
            level,
            source: ConsoleSource::Console,
            text: text.to_string(),
            url: None,
            line: None,
            column: None,
            at: Some(1_700_000_000_000),
        }
    }

    fn push_many(ring: &mut ConsoleRing, count: usize, now: Instant) {
        for i in 0..count {
            ring.push_at(event(ConsoleLevel::Log, &format!("line {i}")), now);
        }
    }

    #[test]
    fn seq_starts_at_one_and_is_monotonic() {
        let mut ring = ConsoleRing::new(true);
        let now = Instant::now();
        push_many(&mut ring, 3, now);
        let (entries, more) = ring.read(None, &ConsoleOptions::default());
        assert!(!more);
        let seqs: Vec<u64> = entries.iter().map(|e| e.seq).collect();
        assert_eq!(seqs, vec![1, 2, 3]);
    }

    #[test]
    fn capacity_keeps_newest_and_counts_dropped() {
        let mut ring = ConsoleRing::new(true);
        let now = Instant::now();
        // 第一秒 200 行（速率上限），第二秒再 50 行 → 容量淘汰 50 行。
        push_many(&mut ring, 200, now);
        push_many(&mut ring, 50, now + Duration::from_secs(1));
        assert_eq!(ring.len(), RING_CAPACITY);
        assert_eq!(ring.dropped(), 50);
        let (entries, _) = ring.read(None, &ConsoleOptions::default());
        assert_eq!(entries.first().unwrap().seq, 51);
        assert_eq!(entries.last().unwrap().seq, 250);
    }

    #[test]
    fn clear_keeps_next_seq() {
        let mut ring = ConsoleRing::new(true);
        let now = Instant::now();
        push_many(&mut ring, 5, now);
        ring.clear();
        assert_eq!(ring.len(), 0);
        assert_eq!(ring.dropped(), 0);
        ring.push_at(event(ConsoleLevel::Log, "after"), now);
        let (entries, _) = ring.read(None, &ConsoleOptions::default());
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].seq, 6);
    }

    #[test]
    fn since_filters_from_that_seq() {
        let mut ring = ConsoleRing::new(true);
        let now = Instant::now();
        push_many(&mut ring, 5, now);
        let (entries, more) = ring.read(Some(3), &ConsoleOptions::default());
        assert!(!more);
        let seqs: Vec<u64> = entries.iter().map(|e| e.seq).collect();
        assert_eq!(seqs, vec![3, 4, 5]);
        // since = 0 等于「本文档内全部」。
        let (all, _) = ring.read(Some(0), &ConsoleOptions::default());
        assert_eq!(all.len(), 5);
    }

    #[test]
    fn limit_and_more() {
        let mut ring = ConsoleRing::new(true);
        let now = Instant::now();
        push_many(&mut ring, 10, now);
        let opts = ConsoleOptions {
            limit: Some(3),
            ..ConsoleOptions::default()
        };
        let (entries, more) = ring.read(None, &opts);
        assert_eq!(entries.len(), 3);
        assert!(more);
    }

    #[test]
    fn min_level_filters() {
        let mut ring = ConsoleRing::new(true);
        let now = Instant::now();
        for level in [
            ConsoleLevel::Debug,
            ConsoleLevel::Log,
            ConsoleLevel::Info,
            ConsoleLevel::Warn,
            ConsoleLevel::Error,
        ] {
            ring.push_at(event(level, "x"), now);
        }
        let opts = ConsoleOptions {
            min_level: Some(ConsoleLevel::Warn),
            ..ConsoleOptions::default()
        };
        let (entries, more) = ring.read(None, &opts);
        assert!(!more);
        let levels: Vec<ConsoleLevel> = entries.iter().map(|e| e.level).collect();
        assert_eq!(levels, vec![ConsoleLevel::Warn, ConsoleLevel::Error]);
    }

    #[test]
    fn rate_window_drops_excess_within_one_second() {
        let mut ring = ConsoleRing::new(true);
        let now = Instant::now();
        push_many(&mut ring, 250, now);
        // 速率上限 200 行/秒：其余 50 行直接计入 dropped。
        assert_eq!(ring.len(), RING_CAPACITY);
        assert_eq!(ring.dropped(), 50);
        // 下一秒恢复。
        ring.push_at(event(ConsoleLevel::Log, "next"), now + Duration::from_secs(1));
        assert_eq!(ring.len(), RING_CAPACITY);
    }

    #[test]
    fn unavailable_drops_everything() {
        let mut ring = ConsoleRing::new(false);
        assert!(!ring.available());
        push_many(&mut ring, 5, Instant::now());
        assert_eq!(ring.len(), 0);
        assert_eq!(ring.dropped(), 0);
    }

    #[test]
    fn long_text_is_truncated_with_ellipsis() {
        let mut ring = ConsoleRing::new(true);
        ring.push(event(ConsoleLevel::Log, &"a".repeat(ENTRY_TEXT_CAP + 100)));
        let (entries, _) = ring.read(None, &ConsoleOptions::default());
        let text = &entries[0].text;
        assert_eq!(text.chars().count(), ENTRY_TEXT_CAP);
        assert!(text.ends_with('…'));
    }

    #[test]
    fn text_budget_stops_and_marks_more() {
        let mut ring = ConsoleRing::new(true);
        let now = Instant::now();
        for _ in 0..5 {
            ring.push_at(event(ConsoleLevel::Log, "abcd"), now);
        }
        let opts = ConsoleOptions {
            text_budget: 15,
            ..ConsoleOptions::default()
        };
        // 每行渲染为 "[log] abcd\n" = 11 字符；预算 15 只能容纳第一行。
        let (entries, more) = ring.read(None, &opts);
        assert!(more);
        assert_eq!(entries.len(), 1);
    }

    #[test]
    fn next_since_advances_or_keeps() {
        let entries = vec![ConsoleEntry {
            seq: 7,
            at: 0,
            level: ConsoleLevel::Log,
            source: ConsoleSource::Console,
            text: "x".into(),
            url: None,
            line: None,
            column: None,
            top: true,
        }];
        assert_eq!(next_since(&entries, None), 8);
        assert_eq!(next_since(&[], Some(4)), 4);
        assert_eq!(next_since(&[], None), 0);
    }
}
