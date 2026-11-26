//! 地址规范化与导航策略：URL 相关判断只在这里实现一次。
//!
//! 白名单只有 `http` / `https` / `about:blank`。`file:`、`javascript:`、`data:`、
//! `blob:` 等一律拒绝——浏览器的目标是本地 dev server 与普通网站，不是任意协议处理器。

use tauri::Url;

use super::types::BrowserCommandError;

pub const SCHEME_HTTP: &str = "http";
pub const SCHEME_HTTPS: &str = "https";
pub const ABOUT_BLANK: &str = "about:blank";

fn bad_address(message: impl Into<String>) -> BrowserCommandError {
    BrowserCommandError::new("browser_bad_address", message)
}

/// 不允许出现在地址里的 scheme（`http` / `https` / `about:blank` 之外）。
const REJECTED_SCHEMES: [&str; 5] = ["file:", "javascript:", "data:", "blob:", "vbscript:"];

/// 把用户输入规范成可加载的 URL。
///
/// 规则（顺序与 design §7 一致）：
/// - 空串拒绝；
/// - `about:blank` 是唯一允许的 `about:`；
/// - 已带 `scheme://` 的按原样解析，scheme 不在白名单则拒绝；
/// - 裸 `host[:port][/path]`：loopback 补 `http://`，其余补 `https://`；
/// - 其它形如 `javascript:...` 的输入拒绝，不做「补 scheme」猜测。
pub fn normalize_address(input: &str) -> Result<Url, BrowserCommandError> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err(bad_address("地址为空"));
    }

    let lower = raw.to_ascii_lowercase();
    if raw.eq_ignore_ascii_case(ABOUT_BLANK) {
        return Url::parse(ABOUT_BLANK)
            .map_err(|e| bad_address(format!("无法解析 about:blank：{e}")));
    }
    if lower.starts_with("about:") {
        return Err(bad_address("只允许 about:blank"));
    }
    if let Some(scheme) = REJECTED_SCHEMES.iter().find(|s| lower.starts_with(*s)) {
        return Err(bad_address(format!("不允许的协议：{scheme}")));
    }

    let candidate = if raw.contains("://") {
        raw.to_string()
    } else if is_bare_host_port(raw) {
        let scheme = if is_loopback(raw) {
            SCHEME_HTTP
        } else {
            SCHEME_HTTPS
        };
        // 裸 `::1` 在 URL 里必须写成 `[::1]`。
        let authority = match raw.strip_prefix("::1") {
            Some(rest) => format!("[::1]{rest}"),
            None => raw.to_string(),
        };
        format!("{scheme}://{authority}")
    } else {
        return Err(bad_address(format!("不支持这个地址：{raw}")));
    };

    let url = Url::parse(&candidate).map_err(|e| bad_address(format!("无法解析地址：{e}")))?;
    if !navigation_allowed(&url) {
        return Err(bad_address(format!("不允许的 scheme：{}", url.scheme())));
    }
    Ok(url)
}

/// host 是否属于 loopback：`localhost`、`127.0.0.1`、`[::1]`、`::1`。
///
/// 取 host 时先去掉 path / query / fragment；IPv6 只认同 `[::1]` 这类带方括号
/// 的写法（裸 `::1` 仅在没有端口时成立），因为 `::1:3000` 无法与 IPv6 地址本身
/// 区分。
fn is_loopback(raw: &str) -> bool {
    let authority = raw.split(['/', '?', '#']).next().unwrap_or(raw);
    let host = if let Some(rest) = authority.strip_prefix('[') {
        match rest.split_once(']') {
            Some((host, _)) => format!("[{host}]"),
            None => authority.to_string(),
        }
    } else if authority == "::1" {
        authority.to_string()
    } else {
        authority.split(':').next().unwrap_or(authority).to_string()
    };
    matches!(
        host.to_ascii_lowercase().as_str(),
        "localhost" | "127.0.0.1" | "[::1]" | "::1"
    )
}

/// 没写 scheme 的输入是否是 `host[:port][/path]`。
///
/// 关键是把 `localhost:1420` 与 `javascript:alert(1)` 区分开：只有冒号后到第一个
/// `/` 之间全是数字，才按端口处理；否则视为一个未知 scheme 并拒绝。带方括号的
/// IPv6（`[::1]:3000`）单独处理，冒号属于地址本身。
fn is_bare_host_port(raw: &str) -> bool {
    // 裸 IPv6 loopback：`::1` 或 `::1/path`（带端口时无法与地址本身区分，要求方括号）。
    if raw == "::1" || raw.starts_with("::1/") || raw.starts_with("::1?") || raw.starts_with("::1#")
    {
        return true;
    }
    let rest = if let Some(after) = raw.strip_prefix('[') {
        let Some((_, rest)) = after.split_once(']') else {
            return false;
        };
        rest
    } else {
        let Some(colon) = raw.find(':') else {
            return true;
        };
        if raw[..colon].contains('/') {
            return true;
        }
        return valid_port(&raw[colon + 1..]);
    };
    if rest.is_empty() || rest.starts_with(['/', '?', '#']) {
        return true;
    }
    rest.strip_prefix(':').is_some_and(valid_port)
}

/// 端口部分（到第一个 path/query/fragment 为止）是否全为数字且非空。
fn valid_port(after: &str) -> bool {
    let port = after.split(['/', '?', '#']).next().unwrap_or_default();
    !port.is_empty() && port.chars().all(|c| c.is_ascii_digit())
}

/// 允许加载/跳转的地址。
pub fn navigation_allowed(url: &Url) -> bool {
    match url.scheme() {
        SCHEME_HTTP | SCHEME_HTTPS => true,
        "about" => url.as_str().eq_ignore_ascii_case(ABOUT_BLANK),
        _ => false,
    }
}

/// iframe 等子框架的导航策略：本版本与主框架一致。
/// Windows 的 navigation handler 只对主 frame 触发，子框架策略在后续平台实现
/// 或显式 frame 过滤时使用。
#[allow(dead_code)]
pub fn subframe_navigation_allowed(url: &Url) -> bool {
    navigation_allowed(url)
}

/// ASCII 序列化的 origin；`about:blank` / opaque origin 返回 `None`。
pub fn origin_of(url: &Url) -> Option<String> {
    match url.scheme() {
        SCHEME_HTTP | SCHEME_HTTPS => {
            let origin = url.origin();
            if origin.is_tuple() {
                Some(origin.ascii_serialization())
            } else {
                None
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(input: &str) -> Url {
        normalize_address(input).expect("should parse")
    }

    #[test]
    fn normalize_localhost_uses_http() {
        assert_eq!(parsed("localhost:1420").as_str(), "http://localhost:1420/");
        assert_eq!(
            parsed("127.0.0.1:3000/path").as_str(),
            "http://127.0.0.1:3000/path"
        );
        assert_eq!(parsed("localhost").as_str(), "http://localhost/");
    }

    #[test]
    fn normalize_loopback_v6_uses_http() {
        assert_eq!(parsed("[::1]:3000").as_str(), "http://[::1]:3000/");
        assert_eq!(parsed("[::1]").as_str(), "http://[::1]/");
        assert_eq!(parsed("::1").as_str(), "http://[::1]/");
    }

    #[test]
    fn normalize_public_host_uses_https() {
        assert_eq!(parsed("example.com/a").as_str(), "https://example.com/a");
        assert_eq!(parsed("example.com").as_str(), "https://example.com/");
        assert_eq!(
            parsed("example.com:8080/x").as_str(),
            "https://example.com:8080/x"
        );
    }

    #[test]
    fn existing_scheme_is_kept() {
        assert_eq!(
            parsed("https://example.com/a?b=1").as_str(),
            "https://example.com/a?b=1"
        );
    }

    #[test]
    fn about_blank_is_allowed_but_not_other_about_pages() {
        assert_eq!(parsed("about:blank").as_str(), "about:blank");
        assert!(normalize_address("about:config").is_err());
    }

    #[test]
    fn dangerous_schemes_are_rejected_without_guessing() {
        for input in [
            "javascript:alert(1)",
            "javascript:80",
            "file:///C:/Windows/win.ini",
            "data:text/html,<h1>x</h1>",
            "data:80",
            "blob:https://example.com/x",
            "vbscript:msgbox(1)",
            "mailto:a@b.c",
            "C:\\Windows\\win.ini",
            "   ",
        ] {
            let err = normalize_address(input).expect_err(input);
            assert_eq!(err.slug, "browser_bad_address", "{input}");
        }
    }

    #[test]
    fn origin_skips_opaque_pages() {
        assert_eq!(
            origin_of(&parsed("https://example.com/a")).as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of(&parsed("http://localhost:1420/x")).as_deref(),
            Some("http://localhost:1420")
        );
        assert_eq!(origin_of(&parsed("about:blank")), None);
    }

    #[test]
    fn navigation_policy_matches_whitelist() {
        assert!(navigation_allowed(&parsed("http://localhost:1420")));
        assert!(navigation_allowed(&parsed("https://example.com")));
        assert!(navigation_allowed(&parsed("about:blank")));
    }
}
