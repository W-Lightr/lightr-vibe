// Agent 检测与配置文件读写命令：仅用 std::process / std::fs，
// 不新增前端 capability、不引入新 crate（design D1）。
// 检测/配置/版本解析全部按 `AcpAgentMeta` 声明执行（引擎化）。
// why: 本机 opencode 是 version-fox 的 .cmd shim，CreateProcess 不能直接执行，
// 需要「直接 spawn → cmd /C」回退链（research/opencode-integration.md §1）。

use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::agent_type::AgentType;
use crate::engine::{self, AcpAgentMeta};
use tauri::Manager;
pub mod npm;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// 单条外部命令超时：5s（避免检测卡死设置页）
const CMD_TIMEOUT: Duration = Duration::from_secs(5);
/// 配置备份最多保留份数
const MAX_BACKUPS: usize = 5;
/// Windows CREATE_NO_WINDOW：探测命令不弹控制台窗口
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 引擎专属的运行时前置检查（如 ZCode 的 node:sqlite / 官方运行时目录）。
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCheck {
    pub id: String,
    pub label: &'static str,
    pub ok: bool,
    pub detail: String,
}

/// `agent_detect_opencode` 返回值（camelCase 与前端契约一致，design §2.1）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectResult {
    pub installed: bool,
    pub version: Option<String>,
    pub bin_path: Option<String>,
    pub platform: String,
    pub acp_ok: bool,
    pub config_path: String,
    pub config_exists: bool,
    /// 检测过程问题明细（超时/退出码异常等），供前端预检 detail 展示
    pub detail: Option<String>,
    /// 引擎专属运行时检查（无则空数组）；前端并入预检列表。
    pub runtime: Vec<RuntimeCheck>,
}

/// `agent_read_opencode_config` 返回值
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigReadResult {
    /// 文件不存在时为 None（前端据此显示引导）
    pub text: Option<String>,
    pub mtime_ms: Option<u64>,
    pub path: String,
}

/// `agent_write_opencode_config` 返回值：写后新 mtime（前端更新冲突校验基准）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigWriteResult {
    pub mtime_ms: u64,
}

/// `agent_read_env_file` 返回值
#[derive(Serialize)]
pub struct EnvFileResult {
    pub text: Option<String>,
    pub path: String,
}

// ---------- 路径解析 ----------

fn home_dir() -> Result<PathBuf, String> {
    // why: 不引入 dirs crate；Windows 用 USERPROFILE、类 Unix 用 HOME 足够
    #[cfg(target_os = "windows")]
    let key = "USERPROFILE";
    #[cfg(not(target_os = "windows"))]
    let key = "HOME";
    let value = std::env::var(key).map_err(|_| format!("环境变量 {} 缺失", key))?;
    Ok(PathBuf::from(value))
}

/// 引擎配置文件路径：按 `AcpAgentMeta.launch.config_path` 组合 home；
/// 无配置声明的引擎返回 None。
fn engine_config_path(meta: &AcpAgentMeta) -> Result<Option<PathBuf>, String> {
    match meta.launch.config_path {
        Some(parts) => {
            let mut path = home_dir()?;
            for part in parts {
                path = path.join(part);
            }
            Ok(Some(path))
        }
        None => Ok(None),
    }
}

fn env_file_path() -> Result<PathBuf, String> {
    Ok(home_dir()?.join(".lightr-vibe").join("agent-env.json"))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mtime_ms(path: &Path) -> Result<u64, String> {
    let meta = fs::metadata(path).map_err(|e| format!("读取文件元数据失败: {}", e))?;
    let modified = meta.modified().map_err(|e| format!("读取 mtime 失败: {}", e))?;
    Ok(modified
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64)
}

// ---------- 外部命令执行（超时 + .cmd shim 回退） ----------

struct CmdOutput {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

enum RunError {
    /// spawn 本身失败（Windows 下 .cmd shim 会走到这里，需要 cmd /C 回退）
    Spawn(String),
    Timeout,
    Other(String),
}

impl RunError {
    fn message(&self) -> String {
        match self {
            RunError::Spawn(m) => format!("启动失败: {}", m),
            RunError::Timeout => format!("执行超时（{}s）", CMD_TIMEOUT.as_secs()),
            RunError::Other(m) => m.clone(),
        }
    }
}

/// 带超时执行命令：独立线程读管道避免输出撑满管道死锁；超时 kill 子进程。
fn run_with_timeout(mut cmd: Command, timeout: Duration) -> Result<CmdOutput, RunError> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| RunError::Spawn(e.to_string()))?;

    let stdout_handle = child.stdout.take();
    let stderr_handle = child.stderr.take();
    let stdout_reader = std::thread::spawn(move || read_all(stdout_handle));
    let stderr_reader = std::thread::spawn(move || read_all(stderr_handle));

    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Ok(CmdOutput {
                    code: status.code(),
                    stdout: stdout_reader.join().unwrap_or_default(),
                    stderr: stderr_reader.join().unwrap_or_default(),
                });
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(RunError::Timeout);
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(RunError::Other(e.to_string()));
            }
        }
    }
}

fn read_all(mut handle: Option<impl Read>) -> String {
    let mut buf = String::new();
    if let Some(h) = handle.as_mut() {
        let _ = h.read_to_string(&mut buf);
    }
    buf
}

/// 执行引擎子命令（best-effort 版本/能力探测）：直接 spawn 失败（CreateProcess
/// 不能执行 .cmd shim）时回退 `cmd /C <bin> ...`（research §1 回退链）。
/// 超时不回退（避免叠加 2×5s）。
///
/// bin 优先用 `resolved_bin`——resolve_bin_for_detect 已把 PATH 与 npm 全局 bin 都纳入，
/// 外部适配器（claude/codex）常只装在 npm 全局 bin（不在 PATH），此时裸名 spawn 会失败并
/// 产生**虚假的**「--version 失败」误报；用解析到的绝对路径才能真正探到版本（D5：
/// 版本探测 best-effort，不因探测失败误报不可用）。未解析到（None）时退回裸名候选，
/// 保持 opencode 既有 PATH 语义不变。
fn run_engine(
    meta: &AcpAgentMeta,
    resolved_bin: Option<&str>,
    args: &[&str],
) -> Result<CmdOutput, RunError> {
    let bin = resolved_bin.unwrap_or(meta.launch.bin_candidates[0]);
    let mut direct = Command::new(bin);
    direct.args(args);
    match run_with_timeout(direct, CMD_TIMEOUT) {
        Ok(out) => Ok(out),
        Err(RunError::Spawn(msg)) => {
            #[cfg(windows)]
            {
                let mut wrapped = Command::new("cmd");
                wrapped.arg("/C").arg(bin).args(args);
                run_with_timeout(wrapped, CMD_TIMEOUT).map_err(|fallback| {
                    RunError::Other(format!(
                        "{}；cmd /C 回退亦失败: {}",
                        msg,
                        fallback.message()
                    ))
                })
            }
            #[cfg(not(windows))]
            Err(RunError::Spawn(msg))
        }
        Err(e) => Err(e),
    }
}

/// 从输出中提取第一个「数字.数字.数字」形态的 semver 子串（不引入 regex）
fn extract_version(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit() || chars[i] == '.' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                i += 1;
            }
            let token: String = chars[start..i].iter().collect();
            let parts: Vec<&str> = token.split('.').collect();
            if parts.len() >= 3
                && parts[..3]
                    .iter()
                    .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
            {
                return Some(parts[..3].join("."));
            }
        } else {
            i += 1;
        }
    }
    None
}

// ---------- 备份与原子写 ----------

/// 备份当前文件为 `<name>.bak-<ts>`，按名称排序清理只保留最近 MAX_BACKUPS 份
fn backup_file(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("配置文件名不合法")?;
    let dir = path.parent().ok_or("配置目录不合法")?;

    let bak = path.with_file_name(format!("{}.bak-{}", file_name, now_ms()));
    fs::copy(path, &bak).map_err(|e| format!("备份失败: {}", e))?;

    let prefix = format!("{}.bak-", file_name);
    let mut backups: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| format!("读取备份目录失败: {}", e))?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with(&prefix))
                .unwrap_or(false)
        })
        .collect();
    // 备份名内嵌毫秒时间戳，字典序即时间序
    backups.sort();
    while backups.len() > MAX_BACKUPS {
        if let Some(oldest) = backups.first() {
            let _ = fs::remove_file(oldest);
        }
        backups.remove(0);
    }
    Ok(())
}

/// 原子写：先写同目录临时文件再 rename，避免写一半崩溃留下损坏配置
fn atomic_write(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("目标文件名不合法")?;
    let tmp = path.with_file_name(format!("{}.tmp-{}", file_name, now_ms()));
    fs::write(&tmp, text).map_err(|e| format!("写入临时文件失败: {}", e))?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("重命名写入失败: {}", e)
    })
}

// ---------- Tauri commands ----------

/// 解析 wire engineId（缺省 opencode；未知报错）。
fn parse_engine(engine_id: Option<&str>) -> Result<AgentType, String> {
    match engine_id {
        Some(id) => AgentType::from_wire(id).ok_or_else(|| format!("未知引擎: {}", id)),
        None => Ok(AgentType::OpenCode),
    }
}

/// 检测引擎：PATH 解析 + --version + acp --help（仅探测不启动服务），规则来自 meta。
/// why async + spawn_blocking: 检测最多串行两条外部命令（各 5s 超时），
/// 不能阻塞主线程/async runtime。
#[tauri::command]
pub async fn agent_detect(app: tauri::AppHandle, engine_id: Option<String>) -> DetectResult {
    let engine = match parse_engine(engine_id.as_deref()) {
        Ok(e) => e,
        Err(msg) => {
            return DetectResult {
                installed: false,
                version: None,
                bin_path: None,
                platform: format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH),
                acp_ok: false,
                config_path: String::new(),
                config_exists: false,
                detail: Some(msg),
                runtime: Vec::new(),
            }
        }
    };
    let meta = engine::get_agent_meta(engine);
    let bundle_dir = app.path().resource_dir().ok();
    let detect_bundle_dir = bundle_dir.clone();
    match tauri::async_runtime::spawn_blocking(move || {
        detect_inner(&meta, detect_bundle_dir.as_deref())
    })
    .await
    {
        Ok(result) => result,
        Err(e) => DetectResult {
            installed: false,
            version: None,
            bin_path: engine::resolve_bin_for_detect(&meta, bundle_dir.as_deref()),
            platform: format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH),
            acp_ok: false,
            config_path: engine_config_path(&meta)
                .ok()
                .flatten()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
            config_exists: false,
            detail: Some(format!("检测任务执行失败: {}", e)),
            runtime: Vec::new(),
        },
    }
}

fn detect_inner(meta: &AcpAgentMeta, bundle_dir: Option<&Path>) -> DetectResult {
    let bin_path = engine::resolve_bin_for_detect(meta, bundle_dir);
    let platform = format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH);
    let (config_path, config_exists) = match engine_config_path(meta) {
        Ok(Some(p)) => {
            let exists = p.exists();
            (p.to_string_lossy().into_owned(), exists)
        }
        _ => (String::new(), false),
    };

    let mut problems: Vec<String> = Vec::new();
    let mut version: Option<String> = None;

    // 1) 版本探测（args 来自 meta.launch.detect_args；为空则跳过，不产生无意义超时）
    if meta.launch.detect_args.is_empty() {
        // 无声明检测参数：仅以 resolve 结果作为 installed 判据
    } else {
        match run_engine(meta, bin_path.as_deref(), meta.launch.detect_args) {
            Ok(out) if out.code == Some(0) => {
                version = extract_version(&out.stdout).or_else(|| extract_version(&out.stderr));
                if version.is_none() {
                    problems.push("--version 输出中未解析到版本号".into());
                }
            }
            Ok(out) => problems.push(format!("--version 退出码异常（{:?}）", out.code)),
            Err(e) => problems.push(format!("--version {}", e.message())),
        }
    }

    // 2) ACP 能力探测（退出码 0 = 可用；仅 --help，不启动服务；args 来自 meta）
    let acp_ok = if meta.launch.acp_probe_args.is_empty() {
        false
    } else {
        match run_engine(meta, bin_path.as_deref(), meta.launch.acp_probe_args) {
            Ok(out) => out.code == Some(0),
            Err(e) => {
                problems.push(format!("acp 能力探测 {}", e.message()));
                false
            }
        }
    };

    // 已安装 = resolve 到命令（PATH 或 npm 全局 bin），或版本命令跑通并解析出 semver
    let installed = bin_path.is_some() || version.is_some();

    // 未安装且声明了适配器安装指引 → detail 给出可读的 `npm i -g <package>` 指引（AC9）
    if !installed {
        if let Some(hint) = meta.launch.install_hint {
            problems.push(format!(
                "未检测到适配器命令，请运行 `npm i -g {}`（需要 Node.js）",
                hint
            ));
        } else if matches!(meta.launch.kind, engine::LaunchKind::ExternalAdapter) {
            problems.push(format!(
                "未检测到 {} 命令，请按官方文档安装其 CLI 后重试",
                meta.name
            ));
        }
        if matches!(meta.launch.kind, engine::LaunchKind::Bundled { .. }) {
            problems.push("内置引擎文件缺失，请重新安装应用".into());
        }
    }

    DetectResult {
        installed,
        version,
        bin_path,
        platform,
        acp_ok,
        config_path,
        config_exists,
        detail: if problems.is_empty() {
            None
        } else {
            Some(problems.join("；"))
        },
        runtime: runtime_checks(meta.agent_type),
    }
}

/// 引擎专属的运行时前置检查（目前只有 ZCode 需要）。
///
/// ZCode 的 npm 包只是 ACP 桥：真身是官方 ZCode 运行时，且要求 Node 带 `node:sqlite`。
/// 这两项失败时即使桥装好了，会话也起不来，所以在预检里单列。
fn runtime_checks(engine: AgentType) -> Vec<RuntimeCheck> {
    match engine {
        AgentType::ZCode => vec![zcode_node_sqlite(), zcode_official_runtime()],
        _ => Vec::new(),
    }
}

fn zcode_node_sqlite() -> RuntimeCheck {
    let mut command = Command::new("node");
    command.args(["-e", "require('node:sqlite')"]);
    match run_with_timeout(command, CMD_TIMEOUT) {
        Ok(out) if out.code == Some(0) => RuntimeCheck {
            id: "zcode-node-sqlite".into(),
            label: "ZCode 运行时（node:sqlite）",
            ok: true,
            detail: "当前 Node.js 可加载 node:sqlite".into(),
        },
        Ok(out) => RuntimeCheck {
            id: "zcode-node-sqlite".into(),
            label: "ZCode 运行时（node:sqlite）",
            ok: false,
            detail: format!(
                "node 无法加载 node:sqlite（退出码 {:?}）：请升级到 Node.js 22.5+ 并确认该版本带 SQLite 支持",
                out.code
            ),
        },
        Err(error) => RuntimeCheck {
            id: "zcode-node-sqlite".into(),
            label: "ZCode 运行时（node:sqlite）",
            ok: false,
            detail: format!("无法执行 node（{}）：请先安装 Node.js 22.5+", error.message()),
        },
    }
}

fn zcode_official_runtime() -> RuntimeCheck {
    let home = engine::home_dir().ok();
    let data_dir = home.as_ref().map(|home| home.join(".zcode"));
    let exists = data_dir.as_ref().map(|dir| dir.is_dir()).unwrap_or(false);
    RuntimeCheck {
        id: "zcode-official".into(),
        label: "ZCode 官方运行时",
        ok: exists,
        detail: match data_dir {
            Some(dir) if exists => format!("已找到 {}", dir.display()),
            Some(dir) => format!(
                "未找到 {}：请先安装官方 ZCode 并登录（桥只负责 ACP 翻译）",
                dir.display()
            ),
            None => "无法定位用户主目录，无法检查官方 ZCode".into(),
        },
    }
}

/// 读引擎配置文件原文 + mtime（前端负责 JSONC 解析与补丁生成，design D2）。
/// engine_id 缺省 opencode；引擎无配置声明 → text: null。
#[tauri::command]
pub fn agent_read_config(engine_id: Option<String>) -> Result<ConfigReadResult, String> {
    let engine = parse_engine(engine_id.as_deref())?;
    let meta = engine::get_agent_meta(engine);
    let Some(path) = engine_config_path(&meta)? else {
        return Ok(ConfigReadResult {
            text: None,
            mtime_ms: None,
            path: String::new(),
        });
    };
    let path_str = path.to_string_lossy().into_owned();
    if !path.exists() {
        return Ok(ConfigReadResult {
            text: None,
            mtime_ms: None,
            path: path_str,
        });
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("读取配置失败: {}", e))?;
    let mtime = mtime_ms(&path)?;
    Ok(ConfigReadResult {
        text: Some(text),
        mtime_ms: Some(mtime),
        path: path_str,
    })
}

/// 写回引擎配置文件：mtime 冲突校验 → .bak-<ts> 备份（保留 5 份）→ 原子写。
/// expected_mtime 为 None 表示读取时文件不存在；不一致统一返回 Err("conflict")，
/// 前端据此提示「配置已被外部修改」并重新加载（research §5）。
#[tauri::command]
pub fn agent_write_config(
    engine_id: Option<String>,
    text: String,
    expected_mtime: Option<u64>,
) -> Result<ConfigWriteResult, String> {
    let engine = parse_engine(engine_id.as_deref())?;
    let meta = engine::get_agent_meta(engine);
    let path = engine_config_path(&meta)?.ok_or("该引擎无独立配置文件")?;
    let exists = path.exists();
    match (expected_mtime, exists) {
        // 读时不存在、写时出现了 → 外部新建，视为冲突
        (None, true) => return Err("conflict".into()),
        // 读时存在、写时已被删除 → 状态漂移，视为冲突
        (Some(_), false) => return Err("conflict".into()),
        (Some(expected), true) => {
            let current = mtime_ms(&path)?;
            if current != expected {
                return Err("conflict".into());
            }
        }
        // (None, false)：首次创建，无需校验
        _ => {}
    }

    backup_file(&path)?;
    atomic_write(&path, &text)?;
    Ok(ConfigWriteResult {
        mtime_ms: mtime_ms(&path)?,
    })
}

/// 读应用级环境变量文件 ~/.lightr-vibe/agent-env.json（不存在返回 text: null）
#[tauri::command]
pub fn agent_read_env_file() -> Result<EnvFileResult, String> {
    let path = env_file_path()?;
    let path_str = path.to_string_lossy().into_owned();
    let text = if path.exists() {
        Some(fs::read_to_string(&path).map_err(|e| format!("读取环境变量文件失败: {}", e))?)
    } else {
        None
    };
    Ok(EnvFileResult { text, path: path_str })
}

/// 写应用级环境变量文件（目录不存在自动创建；纯 JSON 无注释问题，直接原子写）
#[tauri::command]
pub fn agent_write_env_file(text: String) -> Result<(), String> {
    let path = env_file_path()?;
    atomic_write(&path, &text)
}
