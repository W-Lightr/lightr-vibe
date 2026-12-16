// 侧栏终端：PTY 会话（portable-pty）+ 输出事件流。
//
// 边界：前端只通过 `terminal_*` 命令读写，不直接用 tauri-plugin-shell；
// 每个会话独占一个 shell 进程，输出经全局事件 `terminal-output` 推给 WebView。
// 进程生命周期由 WebView 侧持有（终端标签卸载时关闭），应用退出时统一清理。

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// 输出事件：`{ id, data }`，data 为 UTF-8 文本（含 ANSI 转义序列）。
pub(crate) const OUTPUT_EVENT: &str = "terminal-output";
/// 退出事件：`{ id, code }`；code 为 null 表示拿不到退出码。
pub(crate) const EXIT_EVENT: &str = "terminal-exit";

#[derive(Default)]
pub struct TerminalState {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

struct Session {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOpenResult {
    pub id: String,
    pub shell: String,
    pub cwd: String,
}

#[derive(Clone, Serialize)]
struct OutputPayload {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct ExitPayload {
    id: String,
    code: Option<u32>,
}

/// 解析默认工作目录：显式传入 → 用户主目录 → 进程当前目录。
fn resolve_cwd(cwd: Option<String>) -> PathBuf {
    if let Some(dir) = cwd.map(PathBuf::from) {
        if dir.is_dir() {
            return dir;
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let dir = PathBuf::from(home);
        if dir.is_dir() {
            return dir;
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// 默认 shell：Windows 用 COMSPEC（cmd.exe），其余用 $SHELL。
fn default_shell() -> String {
    if cfg!(target_os = "windows") {
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string())
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string())
    }
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.max(1),
        cols: cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// 打开一个 PTY 会话并启动输出读取线程。
///
/// `id` 由前端生成并在调用前登记：ConPTY 启动即可能推送 `CSI 6n`（等终端回报
/// 光标位置），前端必须先知道会话 id 才能接收并回复，否则 shell 会一直等待。
#[tauri::command]
pub fn terminal_open(
    app: AppHandle,
    state: tauri::State<'_, TerminalState>,
    id: String,
    cwd: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<TerminalOpenResult, String> {
    if id.trim().is_empty() {
        return Err("终端会话 id 不能为空".to_string());
    }
    let cwd = resolve_cwd(cwd);
    let shell = default_shell();
    let size = pty_size(cols.unwrap_or(80), rows.unwrap_or(24));

    let pty = native_pty_system();
    let pair = pty
        .openpty(size)
        .map_err(|err| format!("创建 PTY 失败: {err}"))?;

    let mut cmd = CommandBuilder::new(&shell);
    // Windows 下把控制台切到 UTF-8，避免中文输出乱码；/Q 关闭命令回显。
    #[cfg(target_os = "windows")]
    {
        cmd.arg("/Q");
        cmd.arg("/K");
        cmd.arg("chcp 65001>nul");
    }
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|err| format!("启动 shell 失败: {err}"))?;
    // slave 必须及时释放，否则读端永远等不到 EOF。
    drop(pair.slave);

    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|err| format!("读取终端输出失败: {err}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|err| format!("连接终端输入失败: {err}"))?;

    let master: Box<dyn MasterPty + Send> = pair.master;

    state
        .sessions
        .lock()
        .map_err(|_| "终端状态已损坏".to_string())?
        .insert(
            id.clone(),
            Session {
                writer,
                master,
                child,
            },
        );

    spawn_reader(
        app,
        id.clone(),
        state.sessions.clone(),
        reader,
    );

    Ok(TerminalOpenResult {
        id,
        shell,
        cwd: cwd.to_string_lossy().to_string(),
    })
}

/// 输出线程：持续读取 PTY，按 UTF-8 增量解码并广播。
fn spawn_reader(
    app: AppHandle,
    id: String,
    sessions: Arc<Mutex<HashMap<String, Session>>>,
    mut reader: Box<dyn Read + Send>,
) {
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = decode_utf8(&mut pending, &buf[..n]);
                    if !data.is_empty() {
                        let _ = app.emit(
                            OUTPUT_EVENT,
                            OutputPayload {
                                id: id.clone(),
                                data,
                            },
                        );
                    }
                }
                Err(err) => {
                    let _ = app.emit(
                        OUTPUT_EVENT,
                        OutputPayload {
                            id: id.clone(),
                            data: format!("\r\n[终端读取中断: {err}]\r\n"),
                        },
                    );
                    break;
                }
            }
        }

        if !pending.is_empty() {
            let data = String::from_utf8_lossy(&pending).to_string();
            let _ = app.emit(
                OUTPUT_EVENT,
                OutputPayload {
                    id: id.clone(),
                    data,
                },
            );
        }

        let session = sessions.lock().ok().and_then(|mut map| map.remove(&id));
        let code = session.map(|mut session| {
            let _ = session.child.kill();
            session
                .child
                .wait()
                .ok()
                .and_then(|status| u32::try_from(status.exit_code()).ok())
        });
        let _ = app.emit(EXIT_EVENT, ExitPayload { id, code: code.flatten() });
    });
}

/// 增量解码：保留被切断的多字节 UTF-8 尾巴，下一块继续拼接。
fn decode_utf8(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    pending.extend_from_slice(chunk);
    match std::str::from_utf8(pending) {
        Ok(_) => {
            let text = String::from_utf8_lossy(pending).to_string();
            pending.clear();
            text
        }
        Err(err) if err.error_len().is_none() => {
            let valid_up_to = err.valid_up_to();
            let text = String::from_utf8_lossy(&pending[..valid_up_to]).to_string();
            pending.drain(..valid_up_to);
            text
        }
        Err(_) => {
            // 真正的非法字节：整块容错输出，不留下永久卡住的尾巴。
            let text = String::from_utf8_lossy(pending).to_string();
            pending.clear();
            text
        }
    }
}

/// 写入按键/粘贴内容。
#[tauri::command]
pub fn terminal_write(
    state: tauri::State<'_, TerminalState>,
    id: String,
    data: String,
) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "终端状态已损坏".to_string())?;
    if let Some(session) = sessions.get_mut(&id) {
        session
            .writer
            .write_all(data.as_bytes())
            .map_err(|err| format!("写入终端失败: {err}"))?;
        let _ = session.writer.flush();
    }
    Ok(())
}

/// 尺寸变化：同步 PTY，保证 vim 等全屏程序排版正确。
#[tauri::command]
pub fn terminal_resize(
    state: tauri::State<'_, TerminalState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = state
        .sessions
        .lock()
        .map_err(|_| "终端状态已损坏".to_string())?;
    if let Some(session) = sessions.get(&id) {
        session
            .master
            .resize(pty_size(cols, rows))
            .map_err(|err| format!("调整终端尺寸失败: {err}"))?;
    }
    Ok(())
}

/// 主动关闭会话（前端标签卸载 / 重启终端）。
#[tauri::command]
pub fn terminal_close(
    state: tauri::State<'_, TerminalState>,
    id: String,
) -> Result<(), String> {
    let session = state
        .sessions
        .lock()
        .map_err(|_| "终端状态已损坏".to_string())?
        .remove(&id);
    if let Some(mut session) = session {
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
    Ok(())
}

/// 应用退出：结束所有仍在运行的 shell，避免残留进程。
pub(crate) fn shutdown(state: &TerminalState) {
    let sessions = match state.sessions.lock() {
        Ok(mut map) => std::mem::take(&mut *map),
        Err(_) => return,
    };
    for (_, mut session) in sessions {
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_split_utf8_tail_until_next_chunk() {
        // "中" = E4 B8 AD：第一次只给前两个字节，第二次补齐。
        let mut pending = Vec::new();
        assert_eq!(decode_utf8(&mut pending, &[0xE4, 0xB8]), "");
        assert_eq!(pending, vec![0xE4, 0xB8]);
        assert_eq!(decode_utf8(&mut pending, &[0xAD]), "中");
        assert!(pending.is_empty());
    }

    #[test]
    fn replaces_invalid_bytes_without_stalling() {
        let mut pending = Vec::new();
        assert_eq!(decode_utf8(&mut pending, &[0xFF, b'o', b'k']), "�ok");
        assert!(pending.is_empty());
    }

    #[test]
    fn clamps_pty_size_to_at_least_one() {
        let size = pty_size(0, 0);
        assert_eq!(size.cols, 1);
        assert_eq!(size.rows, 1);
    }

    /// 真实 ConPTY 冒烟：Windows 上必须能起 shell 并收到输出。
    #[cfg(target_os = "windows")]
    #[test]
    fn pty_runs_a_command_and_streams_output() {
        use std::sync::mpsc;
        use std::time::{Duration, Instant};

        let pty = native_pty_system();
        let pair = pty.openpty(pty_size(80, 24)).expect("openpty");
        let mut cmd = CommandBuilder::new("cmd.exe");
        cmd.args(["/C", "echo lightr-pty-ok"]);
        let mut child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().expect("reader");
        let mut writer = pair.master.take_writer().expect("writer");

        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        // ConPTY 开局会发 CSI 6n 等终端回报光标位置；真实 xterm 会
                        // 自动回 `ESC[1;1R`，测试里手动回复，否则 shell 不继续输出。
                        if buf[..n].windows(4).any(|w| w == b"\x1b[6n") {
                            let _ = writer.write_all(b"\x1b[1;1R");
                            let _ = writer.flush();
                        }
                        if tx.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        let mut collected = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            let left = deadline.saturating_duration_since(Instant::now());
            match rx.recv_timeout(left) {
                Ok(chunk) => {
                    collected.extend_from_slice(&chunk);
                    if String::from_utf8_lossy(&collected).contains("lightr-pty-ok") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();

        let text = String::from_utf8_lossy(&collected);
        assert!(text.contains("lightr-pty-ok"), "unexpected pty output: {text:?}");
    }
}
