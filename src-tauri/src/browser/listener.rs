//! loopback 监听探测：识别本地 dev server 的监听程序，作为授权的 pin。
//!
//! Windows 下通过 TCP 监听表（IPv4 + IPv6）找到端口唯一属主进程，再取其可执行
//! 文件路径。`unsafe` 只出现在本文件的 `win` 子模块；上层只拿到纯数据。
//!
//! Windows 上工作目录不可得（`WORKDIR_AVAILABLE = false`），pin 粒度是可执行
//! 文件路径（design §4.4）。

use std::collections::BTreeSet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbedListener {
    pub program: Option<String>,
    pub workdir: Option<String>,
}

/// Windows 上无法可靠取得监听进程的工作目录。MCP 端会在结果里据此说明 pin
/// 粒度（Phase 4）；宿主侧当前只读 `ProbedListener::workdir == None`。
#[allow(dead_code)]
pub const WORKDIR_AVAILABLE: bool = false;

/// URL 是否指向 loopback 地址；返回其实际监听端口。
///
/// 只有 `localhost`、`127.0.0.0/8`、`::1`（含 `[::1]`）被认作 loopback。
/// 端口缺省时按 scheme 取默认端口（http 80 / https 443），因为那仍是真实的
/// 监听端口；未知 scheme 或无法解析时返回 `None`。
pub fn loopback_port(url: &str) -> Option<u16> {
    let url = tauri::Url::parse(url).ok()?;
    // `host_str()` 对 IPv6 可能是 `[::1]` 或 `::1`，两种都接受。
    let host = url
        .host_str()?
        .trim_start_matches('[')
        .trim_end_matches(']');
    let is_loopback = host.eq_ignore_ascii_case("localhost")
        || host == "::1"
        || host
            .parse::<std::net::Ipv4Addr>()
            .map(|ip| ip.octets()[0] == 127)
            .unwrap_or(false);
    if !is_loopback {
        return None;
    }
    // 默认端口（http 80 / https 443）也是真实监听端口；`port()` 会返回 None，
    // 导致 loopback 授权漏掉 pin。
    url.port_or_known_default()
}

/// 探测监听该端口的程序。
///
/// 非 Windows 平台没有实现，恒为 `None`；`loopback_port` 与 `same_path` 仍可用。
#[cfg(windows)]
pub fn probe(port: u16) -> Option<ProbedListener> {
    win::probe(port)
}

#[cfg(not(windows))]
pub fn probe(_port: u16) -> Option<ProbedListener> {
    None
}

/// 路径比较：Windows 大小写不敏感并统一 `/` 与 `\`；其他平台按字节比较。
pub fn same_path(a: &str, b: &str) -> bool {
    #[cfg(windows)]
    {
        fn norm(s: &str) -> String {
            s.replace('/', "\\").to_lowercase()
        }
        norm(a) == norm(b)
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

/// 端口属主 pid 去重后必须**恰好一个**才返回。
#[cfg(any(windows, test))]
fn select_pid(pids: impl IntoIterator<Item = u32>) -> Option<u32> {
    let set: BTreeSet<u32> = pids.into_iter().collect();
    if set.len() == 1 {
        set.into_iter().next()
    } else {
        None
    }
}

#[cfg(windows)]
mod win {
    use std::collections::BTreeSet;

    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6TABLE_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
        TCP_TABLE_OWNER_PID_LISTENER,
    };
    use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    use super::{select_pid, ProbedListener};

    pub(super) fn probe(port: u16) -> Option<ProbedListener> {
        let mut pids = BTreeSet::new();
        collect_v4(port, &mut pids);
        collect_v6(port, &mut pids);
        let pid = select_pid(pids)?;
        let program = program_path(pid)?;
        Some(ProbedListener {
            program: Some(program),
            workdir: None,
        })
    }

    /// 查 IPv4 监听表；本地地址接受 loopback 与 unspecified（dev server 常 bind
    /// `0.0.0.0`）。
    fn collect_v4(port: u16, pids: &mut BTreeSet<u32>) {
        let mut size = 0u32;
        // SAFETY: 只写 `size`；`GetExtendedTcpTable` 在缓冲区不足时返回所需长度。
        unsafe {
            let _ = GetExtendedTcpTable(
                None,
                &mut size,
                false,
                AF_INET.0 as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            );
        }
        if size == 0 {
            return;
        }

        let mut buf = vec![0u32; (size as usize + 3) / 4];
        let mut capacity = (buf.len() * 4) as u32;
        // SAFETY: 缓冲区按 4 字节对齐且长度不小于上一次查询给出的字节数。
        let status = unsafe {
            GetExtendedTcpTable(
                Some(buf.as_mut_ptr().cast()),
                &mut capacity,
                false,
                AF_INET.0 as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if status != 0 {
            return;
        }

        // SAFETY: 成功返回后缓冲区里是 `MIB_TCPTABLE_OWNER_PID`；对齐满足（全为
        // u32），条目数来自系统写入的 `dwNumEntries`。
        unsafe {
            let table = &*(buf.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
            let rows =
                std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);
            for row in rows {
                let local_port = u16::from_be((row.dwLocalPort & 0xffff) as u16);
                if local_port != port {
                    continue;
                }
                let ip = u32::from_be(row.dwLocalAddr);
                let loopback = (ip >> 24) == 127;
                let unspecified = ip == 0;
                if loopback || unspecified {
                    pids.insert(row.dwOwningPid);
                }
            }
        }
    }

    /// 查 IPv6 监听表；本地地址接受 `::1` 与 `::`。
    fn collect_v6(port: u16, pids: &mut BTreeSet<u32>) {
        let mut size = 0u32;
        // SAFETY: 同 `collect_v4`，先取所需长度。
        unsafe {
            let _ = GetExtendedTcpTable(
                None,
                &mut size,
                false,
                AF_INET6.0 as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            );
        }
        if size == 0 {
            return;
        }

        let mut buf = vec![0u32; (size as usize + 3) / 4];
        let mut capacity = (buf.len() * 4) as u32;
        // SAFETY: 同 `collect_v4`。
        let status = unsafe {
            GetExtendedTcpTable(
                Some(buf.as_mut_ptr().cast()),
                &mut capacity,
                false,
                AF_INET6.0 as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if status != 0 {
            return;
        }

        // SAFETY: 成功返回后缓冲区里是 `MIB_TCP6TABLE_OWNER_PID`；对齐最高为 4。
        unsafe {
            let table = &*(buf.as_ptr() as *const MIB_TCP6TABLE_OWNER_PID);
            let rows =
                std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);
            for row in rows {
                let local_port = u16::from_be((row.dwLocalPort & 0xffff) as u16);
                if local_port != port {
                    continue;
                }
                let addr = &row.ucLocalAddr;
                let loopback = addr[..15].iter().all(|b| *b == 0) && addr[15] == 1;
                let unspecified = addr.iter().all(|b| *b == 0);
                if loopback || unspecified {
                    pids.insert(row.dwOwningPid);
                }
            }
        }
    }

    fn program_path(pid: u32) -> Option<String> {
        // SAFETY: 句柄只在成功打开后使用，并在返回前关闭；缓冲区长度以字符数
        // 传入，成功时 `len` 被改写为实际字符数。
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = vec![0u16; 32 * 1024];
            let mut len = buf.len() as u32;
            let result = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            );
            let _ = CloseHandle(handle);
            result.ok()?;
            if len == 0 {
                return None;
            }
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_port_accepts_local_hosts() {
        assert_eq!(loopback_port("http://localhost:5173/"), Some(5173));
        assert_eq!(loopback_port("http://127.0.0.1:3000/"), Some(3000));
        assert_eq!(loopback_port("http://127.5.5.5:8080/"), Some(8080));
        assert_eq!(loopback_port("http://[::1]:1420/"), Some(1420));
        assert_eq!(loopback_port("https://localhost:8443/"), Some(8443));
        // 默认端口也要返回端口，否则 loopback 授权不会挂监听 pin。
        assert_eq!(loopback_port("http://localhost/"), Some(80));
        assert_eq!(loopback_port("http://[::1]/"), Some(80));
        assert_eq!(loopback_port("http://127.0.0.1/"), Some(80));
        assert_eq!(loopback_port("https://localhost/"), Some(443));
    }

    #[test]
    fn loopback_port_rejects_non_local_or_invalid() {
        assert_eq!(loopback_port("http://example.com:5000/"), None);
        assert_eq!(loopback_port("https://example.com/"), None);
        assert_eq!(loopback_port("about:blank"), None);
        assert_eq!(loopback_port("not a url"), None);
    }

    #[test]
    fn select_pid_requires_exactly_one() {
        assert_eq!(select_pid(Vec::<u32>::new()), None);
        assert_eq!(select_pid([42]), Some(42));
        assert_eq!(select_pid([42, 42]), Some(42));
        assert_eq!(select_pid([42, 43]), None);
    }

    /// 真实探测自身进程：验证 TCP 表解析、端口字节序、pid 唯一化与进程路径。
    ///
    /// 测试进程自己持有监听 socket，因此监听表里该端口的属主必然只有一个 pid。
    #[cfg(windows)]
    #[test]
    fn probe_finds_own_listener() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let probed = probe(port).expect("probe should find the test listener");
        let program = probed.program.expect("program path");
        assert!(
            program.to_ascii_lowercase().ends_with(".exe"),
            "unexpected program path: {program}"
        );
        assert!(probed.workdir.is_none());
        drop(listener);
        // 端口释放后不再有唯一属主（可能为 0 个，也可能被系统立刻复用给别的
        // 进程；两种情况都不保证返回 Some，但不得 panic）。
        let _ = probe(port);
    }

    #[test]
    fn same_path_normalizes_per_platform() {
        if cfg!(windows) {
            assert!(same_path("C:\\Tools\\node.exe", "c:/tools/NODE.EXE"));
            assert!(!same_path("C:\\tools\\node.exe", "C:\\tools\\python.exe"));
        } else {
            assert!(same_path("/usr/bin/node", "/usr/bin/node"));
            assert!(!same_path("/usr/bin/node", "/USR/bin/node"));
        }
    }
}
