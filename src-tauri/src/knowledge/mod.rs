// 知识库（LLM Wiki）模块入口。
//
// 设计对齐 open-vetta `runtime-knowledge`：raws 不可变 → 后台 agent 逐文件加工成
// wiki 页 → frontmatter 为唯一真相源，manifest/tags/INDEX 为可重建缓存。
//
// 与上游的差异：
// - 写入工具通过伴生 MCP（lightr-kb-mcp）暴露，四个引擎统一；
// - 不移植 POSIX chmod 锁（Windows 无效），改为工具路径白名单；
// - 加工轮询复用 `acp` 的无头会话能力。

pub(crate) mod commands;
pub(crate) mod domain;
pub(crate) mod extract;
pub(crate) mod ingest;
pub(crate) mod mcp;
pub(crate) mod poller;
pub(crate) mod service;
pub(crate) mod settings;
pub(crate) mod store;
pub(crate) mod writer;

use std::path::PathBuf;

/// 知识库根目录名（位于应用命名空间下）。
pub(crate) const KNOWLEDGES_DIR: &str = "knowledges";
/// 前端监听：库/文件/状态发生变化。
pub(crate) const CHANGED_EVENT: &str = "knowledge://changed";
/// 前端监听：加工轮开始/结束。
pub(crate) const PROCESSING_EVENT: &str = "knowledge://processing";

/// `~/.lightr-vibe/lightr-vibe/knowledges/`
pub(crate) fn root() -> Result<PathBuf, String> {
    if let Ok(dir) = std::env::var("LIGHTR_KNOWLEDGE_DIR") {
        if !dir.trim().is_empty() {
            return Ok(PathBuf::from(dir));
        }
    }
    Ok(crate::engine::app_namespace_dir()?.join(KNOWLEDGES_DIR))
}

/// 当前 UTC 时间的 ISO-8601 字符串（毫秒精度）。
pub(crate) fn now_iso() -> String {
    iso_from_ms(crate::storage::now_ms())
}

/// 普通会话是否应注入只读知识库工具：知识库已启用且至少有一页 wiki。
pub(crate) fn read_tools_enabled() -> bool {
    let Ok(root) = root() else {
        return false;
    };
    settings::load(&root).enabled && store::wiki_has_pages(&root)
}

/// 毫秒时间戳 → `YYYY-MM-DDTHH:MM:SS.mmmZ`。
///
/// 不引入 chrono：frontmatter 只要求可读、可排序的 ISO 字符串。
pub(crate) fn iso_from_ms(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year,
        month,
        day,
        hour,
        minute,
        second,
        ms % 1000
    )
}

/// Howard Hinnant 的 civil_from_days：1970-01-01 起的天数 → 公历年月日。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { y + 1 } else { y }, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_epoch_is_1970() {
        assert_eq!(iso_from_ms(0), "1970-01-01T00:00:00.000Z");
    }

    #[test]
    fn iso_rounds_known_timestamp() {
        // 2026-12-08T09:41:05.123Z
        assert_eq!(iso_from_ms(1_796_722_865_123), "2026-12-08T09:41:05.123Z");
    }
}
