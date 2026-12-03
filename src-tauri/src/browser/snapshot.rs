//! 页面快照：懒安装隔离世界脚本包、构造 / 执行 snapshot 脚本、宿主侧保护截断。
//!
//! `agent_snapshot_core` 是 Tauri 命令与后续 MCP 的共同实现；授权检查全部收敛在
//! `read::prepare_read`，这里只负责「装脚本 → 求值 → 复核 origin → 截断」。

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::read::{self, BrowserReadError};
use super::surface::BrowserSurface;

/// 隔离世界脚本包（`browser-agent` 的 esbuild 产物，提交到仓库）。
pub const AGENT_BUNDLE: &str = include_str!("js/agent.bundle.js");

/// `browser_snapshot` 的返回形状。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSnapshot {
    pub tab_id: String,
    /// `<world token>.<host epoch>`；后续动作/截图带回校验。
    pub generation: String,
    pub tree: String,
    pub truncated: bool,
    /// 快照当时由隔离世界读取的 `location.href`（宿主不采用调用方传入的地址）。
    pub url: String,
}

/// 宿主允许的最大 `maxChars`，防止调用方恶意放大。
pub const MAX_CHARS_LIMIT: usize = 1_000_000;

/// 页面地址与标题：只在隔离世界读取，页面脚本无法伪造。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageAddress {
    pub url: String,
    pub title: String,
}

/// 在隔离世界读取当前文档地址与标题。
///
/// `browser_eval` 用它做执行前后的授权基线：返回值与页面主世界完全隔离，
/// 页面里的 `location` / `document` 钩子改不到这里。
pub fn read_page_address(handle: &BrowserSurface) -> Result<PageAddress, BrowserReadError> {
    let value = read::eval_value(
        handle,
        "({ url: location.href, title: document.title })",
    )?;
    let url = value["url"]
        .as_str()
        .ok_or_else(|| read::read_failed("无法读取页面地址"))?;
    let title = value["title"].as_str().unwrap_or_default();
    Ok(PageAddress {
        url: url.to_string(),
        title: title.to_string(),
    })
}

/// 懒安装：只在授权读取时注入 bundle；同一文档内重复读取不重复注入。
pub fn ensure_agent(handle: &BrowserSurface) -> Result<(), BrowserReadError> {
    let probe = read::eval_value(
        handle,
        "typeof globalThis.__lightrAgent?.snapshot === 'function'",
    )?;
    if probe.as_bool() == Some(true) {
        return Ok(());
    }
    // helper.js 不再定义 `__lightrAgent`，因此这里能干净地覆盖安装。
    read::eval_raw(handle, AGENT_BUNDLE)?;
    let check = read::eval_value(
        handle,
        "typeof globalThis.__lightrAgent?.snapshot === 'function'",
    )?;
    if check.as_bool() == Some(true) {
        Ok(())
    } else {
        Err(read::read_failed("隔离世界不可用").with_note("脚本包未能安装"))
    }
}

/// 构造 snapshot 脚本。`None` 不传 `maxChars`（world 用 40000），`Some(0)` 表示
/// 不截断，其余值原样传给 world。
pub fn build_script(max_chars: Option<usize>, epoch: u64) -> String {
    let options = match max_chars {
        Some(value) => format!("{{ maxChars: {value}, epoch: {epoch} }}"),
        None => format!("{{ epoch: {epoch} }}"),
    };
    format!(
        "(() => {{ \
           const a = globalThis.__lightrAgent; \
           if (!a) return {{ error: \"not-installed\" }}; \
           const r = a.snapshot({options}); \
           return {{ tree: r.tree, generation: r.generation, truncated: r.truncated, url: location.href }}; \
         }})()"
    )
}

/// 宿主保护上限：与 world `truncateByLine` 相同的按整行截断规则。
///
/// `max_chars == 0` 不截断；首行就超过上限返回空串且 `truncated = true`。
pub fn truncate_tree(tree: &str, max_chars: usize) -> (String, bool) {
    if max_chars == 0 || tree.chars().count() <= max_chars {
        return (tree.to_string(), false);
    }
    let mut kept = String::new();
    let mut kept_len = 0usize;
    for (index, line) in tree.split('\n').enumerate() {
        let line_len = line.chars().count();
        let next = if index == 0 {
            line_len
        } else {
            kept_len + 1 + line_len
        };
        if next > max_chars {
            return (kept, true);
        }
        if index > 0 {
            kept.push('\n');
        }
        kept.push_str(line);
        kept_len = next;
    }
    (kept, false)
}

/// 同步实现，供 Tauri 命令在 `spawn_blocking` 中调用。
pub fn agent_snapshot_core(
    app: &AppHandle,
    tab_id: &str,
    max_chars: Option<usize>,
) -> Result<PageSnapshot, BrowserReadError> {
    let settings = super::settings::load();
    let target = read::prepare_read(app, tab_id, &settings, read::ACTION_READ)?;
    let result = read_snapshot(tab_id, &target, max_chars, &settings);
    let outcome = if result.is_ok() { "done" } else { "failed" };
    super::activity::emit(app, tab_id, read::ACTION_READ, outcome);
    result
}

fn read_snapshot(
    tab_id: &str,
    target: &read::ReadTarget,
    max_chars: Option<usize>,
    settings: &super::types::BrowserSettings,
) -> Result<PageSnapshot, BrowserReadError> {
    let effective = max_chars
        .unwrap_or(settings.snapshot_max_chars)
        .min(MAX_CHARS_LIMIT);
    ensure_agent(&target.handle)?;
    let script = build_script(Some(effective), target.epoch);
    let value = read::eval_value(&target.handle, &script)?;
    if let Some(error) = value["error"].as_str() {
        return Err(read::read_failed(format!("快照失败：{error}")));
    }
    let url = value["url"].as_str().unwrap_or_default().to_string();
    read::ensure_same_origin(&url, &target.expected_origin)?;
    let tree = value["tree"].as_str().unwrap_or_default();
    let (tree, host_truncated) = truncate_tree(tree, effective);
    Ok(PageSnapshot {
        tab_id: tab_id.to_string(),
        generation: value["generation"].as_str().unwrap_or_default().to_string(),
        tree,
        truncated: value["truncated"].as_bool().unwrap_or(false) || host_truncated,
        url,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_zero_disables_truncation() {
        let text = "a\nb\nc";
        assert_eq!(truncate_tree(text, 0), (text.to_string(), false));
    }

    #[test]
    fn truncate_keeps_whole_lines() {
        let text = "line-one\nline-two\nline-three";
        // "line-one" = 8；加 "\nline-two" 共 17；预算 10 只能保留第一行。
        assert_eq!(truncate_tree(text, 10), ("line-one".to_string(), true));
        // 预算 17 恰好容纳两行。
        assert_eq!(
            truncate_tree(text, 17),
            ("line-one\nline-two".to_string(), true)
        );
        // 足够大则不截断。
        assert_eq!(truncate_tree(text, 100), (text.to_string(), false));
    }

    #[test]
    fn truncate_drops_overlong_first_line() {
        let text = "x".repeat(50) + "\nshort";
        assert_eq!(truncate_tree(&text, 10), (String::new(), true));
    }

    #[test]
    fn build_script_omits_or_embeds_max_chars() {
        let default = build_script(None, 3);
        assert!(default.contains("a.snapshot({ epoch: 3 })"), "{default}");
        assert!(!default.contains("maxChars"), "{default}");

        let unlimited = build_script(Some(0), 0);
        assert!(unlimited.contains("maxChars: 0"), "{unlimited}");

        let limited = build_script(Some(5000), 7);
        assert!(limited.contains("maxChars: 5000"), "{limited}");
        assert!(limited.contains("epoch: 7"), "{limited}");
        assert!(limited.contains("url: location.href"), "{limited}");
    }
}
