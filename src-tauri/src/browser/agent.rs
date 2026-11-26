//! 授权模型：级别比较、origin 可授权判断、grant 写入与撤销。
//!
//! 纯逻辑，不触碰 webview，也不获取注册表锁；命令层负责加锁、emit 与
//! `loading` 判断（design §4.2 / §4.6 的时序留给 Phase 3）。

// Phase 2 只提供纯逻辑与单测；命令层/读取路径在 Phase 3 接入前没有调用方。
#![allow(dead_code)]

use tauri::Url;

use super::listener::{self, same_path, ProbedListener};
use super::policy;
use super::types::{
    AgentGrant, BrowserCommandError, BrowserTabState, GrantLevel, ListenerIdentity,
};

fn rank(level: GrantLevel) -> u8 {
    match level {
        GrantLevel::None => 0,
        GrantLevel::Read => 1,
        GrantLevel::Control => 2,
    }
}

impl GrantLevel {
    /// 当前级别是否满足 `need`：`Control` 自动满足 `Read`。
    pub fn allows(self, need: GrantLevel) -> bool {
        rank(self) >= rank(need)
    }
}

impl AgentGrant {
    /// origin 必须精确相等，不做后缀、端口或子域匹配（不变量 I2）。
    pub fn covers(&self, origin: &str) -> bool {
        self.origin == origin
    }
}

/// 判断宿主给出的 origin 字符串是否可授权。
///
/// `None`、空串、`"null"`（opaque origin）以及非 `http(s)` 一律返回 `None`；
/// 通过解析 + `policy::origin_of` 得到 ASCII 序列化 origin（无尾斜杠）。
pub fn grantable_origin(origin: Option<&str>) -> Option<String> {
    let raw = origin?.trim();
    if raw.is_empty() || raw.eq_ignore_ascii_case("null") {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    policy::origin_of(&url)
}

/// origin 是否指向 loopback 监听；与 `listener` 共用同一套主机判定。
pub fn is_loopback_origin(origin: &str) -> bool {
    listener::loopback_port(origin).is_some()
}

/// 写入或清空授权。
///
/// - `level == None`：清空，幂等。
/// - 不可授权的 origin：`browser_grant_required`，state 不变。
/// - loopback origin：仅当探测结果存在时挂上监听 pin；非 loopback 即使传了
///   探测结果也不挂。
pub fn apply_grant(
    state: &mut BrowserTabState,
    level: GrantLevel,
    probed: Option<&ProbedListener>,
) -> Result<(), BrowserCommandError> {
    if level == GrantLevel::None {
        state.agent_grant = None;
        return Ok(());
    }

    let origin = grantable_origin(state.origin.as_deref())
        .ok_or_else(|| BrowserCommandError::new("browser_grant_required", "当前页面不可授权"))?;

    let listener = if is_loopback_origin(&origin) {
        probed.map(|probed| ListenerIdentity {
            program: probed.program.clone(),
            workdir: probed.workdir.clone(),
        })
    } else {
        None
    };

    state.agent_grant = Some(AgentGrant {
        level,
        origin,
        listener,
    });
    Ok(())
}

/// 监听程序的 pin 是否已失效；失效时清空 grant 并返回 `true`（design §4.4）。
///
/// 保守规则：只有 pin 与探测双方都有 program 且路径不同，或双方都有 workdir
/// 且不同时才撤销。探测失败、pin 没有 program、任一方缺 workdir 都保留授权。
pub fn revoke_if_listener_replaced(
    grant: &mut Option<AgentGrant>,
    probed: Option<&ProbedListener>,
) -> bool {
    let Some(probed) = probed else {
        return false;
    };
    let Some(current) = grant.as_ref() else {
        return false;
    };
    let Some(pinned) = current.listener.as_ref() else {
        return false;
    };
    let (Some(pinned_program), Some(probed_program)) = (&pinned.program, &probed.program) else {
        return false;
    };

    let program_changed = !same_path(pinned_program, probed_program);
    let workdir_changed = match (&pinned.workdir, &probed.workdir) {
        (Some(a), Some(b)) => !same_path(a, b),
        _ => false,
    };

    if program_changed || workdir_changed {
        *grant = None;
        true
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::types::TabKind;

    fn state(origin: Option<&str>) -> BrowserTabState {
        BrowserTabState {
            id: "tab-1".into(),
            kind: TabKind::Page,
            title: None,
            url: origin.map(|o| format!("{o}/")),
            origin: origin.map(str::to_string),
            loading: false,
            can_go_back: false,
            can_go_forward: false,
            agent_grant: None,
        }
    }

    fn probed(program: Option<&str>, workdir: Option<&str>) -> ProbedListener {
        ProbedListener {
            program: program.map(str::to_string),
            workdir: workdir.map(str::to_string),
        }
    }

    fn pinned_grant(program: Option<&str>, workdir: Option<&str>) -> Option<AgentGrant> {
        Some(AgentGrant {
            level: GrantLevel::Read,
            origin: "http://localhost:5173".into(),
            listener: Some(ListenerIdentity {
                program: program.map(str::to_string),
                workdir: workdir.map(str::to_string),
            }),
        })
    }

    #[test]
    fn allows_matrix() {
        use GrantLevel::{Control, None as No, Read};
        for from in [No, Read, Control] {
            for need in [No, Read, Control] {
                assert_eq!(
                    from.allows(need),
                    rank(from) >= rank(need),
                    "{from:?}->{need:?}"
                );
            }
        }
        assert!(No.allows(No));
        assert!(!No.allows(Read));
        assert!(!No.allows(Control));
        assert!(Read.allows(Read));
        assert!(!Read.allows(Control));
        assert!(Control.allows(Read));
        assert!(Control.allows(Control));
    }

    #[test]
    fn covers_is_exact() {
        let grant = AgentGrant {
            level: GrantLevel::Read,
            origin: "https://example.com".into(),
            listener: None,
        };
        assert!(grant.covers("https://example.com"));
        assert!(!grant.covers("https://example.com:8443"));
        assert!(!grant.covers("http://example.com"));
        assert!(!grant.covers("https://app.example.com"));
        assert!(!grant.covers("null"));
        // 精确比较：大小写不同的字符串不视为同一 origin。
        assert!(!grant.covers("HTTPS://EXAMPLE.COM"));
    }

    #[test]
    fn grantable_origin_accepts_http_and_https() {
        assert_eq!(
            grantable_origin(Some("http://localhost:5173")),
            Some("http://localhost:5173".to_string())
        );
        assert_eq!(
            grantable_origin(Some("https://example.com")),
            Some("https://example.com".to_string())
        );
        // 输入带 path/query 时归一为 origin。
        assert_eq!(
            grantable_origin(Some("http://localhost:5173/app?x=1")),
            Some("http://localhost:5173".to_string())
        );
        // 主机大小写归一。
        assert_eq!(
            grantable_origin(Some("https://Example.COM/a")),
            Some("https://example.com".to_string())
        );
    }

    #[test]
    fn grantable_origin_rejects_opaque_and_non_http() {
        for bad in [
            "about:blank",
            "data:text/html,x",
            "file:///C:/Windows/win.ini",
            "blob:https://example.com/x",
            "null",
            "",
            "   ",
        ] {
            assert_eq!(grantable_origin(Some(bad)), None, "{bad}");
        }
        assert_eq!(grantable_origin(None), None);
    }

    #[test]
    fn is_loopback_origin_matches_listener_hosts() {
        assert!(is_loopback_origin("http://localhost:5173"));
        assert!(is_loopback_origin("http://127.0.0.1:5173"));
        assert!(is_loopback_origin("http://[::1]:5173"));
        assert!(!is_loopback_origin("https://example.com"));
        assert!(!is_loopback_origin("http://127.0.0.1.nip.io:5173"));
    }

    #[test]
    fn apply_grant_none_clears() {
        let mut state = state(Some("https://example.com"));
        state.agent_grant = Some(AgentGrant {
            level: GrantLevel::Read,
            origin: "https://example.com".into(),
            listener: None,
        });
        apply_grant(&mut state, GrantLevel::None, None).expect("clear");
        assert!(state.agent_grant.is_none());
    }

    #[test]
    fn apply_grant_rejects_ungrantable_origin() {
        for origin in [None, Some("about:blank"), Some("null")] {
            let mut state = state(origin);
            let err = apply_grant(&mut state, GrantLevel::Read, None).expect_err("must reject");
            assert_eq!(err.slug, "browser_grant_required");
            assert!(state.agent_grant.is_none());
        }
    }

    #[test]
    fn apply_grant_writes_level_and_origin() {
        let mut state = state(Some("https://example.com/page"));
        apply_grant(&mut state, GrantLevel::Control, None).expect("grant");
        let grant = state.agent_grant.expect("grant");
        assert_eq!(grant.level, GrantLevel::Control);
        assert_eq!(grant.origin, "https://example.com");
        assert!(grant.listener.is_none());
    }

    #[test]
    fn apply_grant_pins_listener_only_for_loopback() {
        let probed = probed(Some("C:\\tools\\node.exe"), None);

        let mut local = state(Some("http://localhost:5173"));
        apply_grant(&mut local, GrantLevel::Read, Some(&probed)).expect("grant");
        let listener = local.agent_grant.expect("grant").listener.expect("pin");
        assert_eq!(listener.program.as_deref(), Some("C:\\tools\\node.exe"));
        assert!(listener.workdir.is_none());

        // 非 loopback origin 即使带了探测结果也不挂 pin。
        let mut remote = state(Some("https://example.com"));
        apply_grant(&mut remote, GrantLevel::Read, Some(&probed)).expect("grant");
        assert!(remote.agent_grant.expect("grant").listener.is_none());

        // loopback 但没有探测结果：授权成立，pin 为空。
        let mut unpinned = state(Some("http://127.0.0.1:5173"));
        apply_grant(&mut unpinned, GrantLevel::Read, None).expect("grant");
        assert!(unpinned.agent_grant.expect("grant").listener.is_none());
    }

    #[test]
    fn revoke_keeps_same_program() {
        let mut grant = pinned_grant(Some("C:\\tools\\node.exe"), None);
        let probed = probed(Some("C:\\tools\\node.exe"), None);
        assert!(!revoke_if_listener_replaced(&mut grant, Some(&probed)));
        assert!(grant.is_some());
    }

    #[test]
    fn revoke_clears_changed_program() {
        let mut grant = pinned_grant(Some("C:\\tools\\node.exe"), None);
        let probed = probed(Some("C:\\tools\\python.exe"), None);
        assert!(revoke_if_listener_replaced(&mut grant, Some(&probed)));
        assert!(grant.is_none());
    }

    #[test]
    fn revoke_keeps_when_probe_missing_or_pin_absent() {
        // 探测失败：保留。
        let mut grant = pinned_grant(Some("C:\\tools\\node.exe"), None);
        assert!(!revoke_if_listener_replaced(&mut grant, None));
        assert!(grant.is_some());

        // pin 没有 program：保留。
        let mut grant = pinned_grant(None, None);
        let probe_result = probed(Some("C:\\tools\\node.exe"), None);
        assert!(!revoke_if_listener_replaced(
            &mut grant,
            Some(&probe_result)
        ));
        assert!(grant.is_some());

        // 探测没有 program：保留。
        let mut grant = pinned_grant(Some("C:\\tools\\node.exe"), None);
        let probe_result = probed(None, None);
        assert!(!revoke_if_listener_replaced(
            &mut grant,
            Some(&probe_result)
        ));
        assert!(grant.is_some());

        // 没有 listener pin：保留。
        let mut grant = Some(AgentGrant {
            level: GrantLevel::Read,
            origin: "https://example.com".into(),
            listener: None,
        });
        assert!(!revoke_if_listener_replaced(
            &mut grant,
            Some(&probe_result)
        ));
        assert!(grant.is_some());
    }

    #[test]
    fn revoke_workdir_requires_both_sides() {
        // 只有一方有 workdir：保留。
        let mut grant = pinned_grant(Some("node"), Some("/proj/a"));
        let probe_result = probed(Some("node"), None);
        assert!(!revoke_if_listener_replaced(
            &mut grant,
            Some(&probe_result)
        ));
        assert!(grant.is_some());

        // 双方都有且不同：撤销。
        let probe_result = probed(Some("node"), Some("/proj/b"));
        assert!(revoke_if_listener_replaced(&mut grant, Some(&probe_result)));
        assert!(grant.is_none());

        // 双方都有且相同：保留。
        let mut grant = pinned_grant(Some("node"), Some("/proj/a"));
        let probe_result = probed(Some("node"), Some("/proj/a"));
        assert!(!revoke_if_listener_replaced(
            &mut grant,
            Some(&probe_result)
        ));
        assert!(grant.is_some());
    }
}
