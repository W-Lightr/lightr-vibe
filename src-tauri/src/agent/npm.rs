//! 设置页的 npm 安装入口。前端只能指定引擎，包名和参数均由注册表决定。
use super::{run_with_timeout, RunError, CMD_TIMEOUT};
use crate::{agent_type::AgentType, engine};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;
use tauri::Emitter;

static INSTALL: Mutex<()> = Mutex::new(());
const INSTALL_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Serialize)]
struct Package {
    name: &'static str,
    version: Option<String>,
}

#[derive(Serialize)]
pub struct NpmStatus {
    node: Option<String>,
    npm: Option<String>,
    packages: Vec<Package>,
    problem: Option<String>,
}

fn executable(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| {
            names
                .iter()
                .map(|name| dir.join(name))
                .find(|p| p.is_file())
        })
}

fn node() -> Result<Command, String> {
    executable(&[if cfg!(windows) { "node.exe" } else { "node" }])
        .map(Command::new)
        .ok_or_else(|| "未找到 Node.js，请安装 Node.js LTS 并重启应用。".into())
}

fn npm() -> Result<Command, String> {
    let names: &[&str] = if cfg!(windows) {
        &["npm.cmd", "npm.exe"]
    } else {
        &["npm"]
    };
    let path = executable(names).ok_or("未找到 npm，请检查 Node.js 安装和 PATH。")?;
    // Windows 官方 npm.cmd 会额外启动 cmd.exe，优先直接运行同目录的 npm CLI。
    #[cfg(windows)]
    if let Some(dir) = path.parent() {
        let cli = dir.join("node_modules/npm/bin/npm-cli.js");
        if cli.is_file() {
            let mut cmd = node()?;
            cmd.arg(cli);
            return Ok(cmd);
        }
    }
    Ok(Command::new(path))
}

fn failure(stderr: &str) -> String {
    // 不向界面转发可能包含仓库凭据、代理地址的 npm 原始日志。
    let reason = match stderr {
        s if s.contains("EBADENGINE") => "Node.js 或 npm 版本不兼容，请升级到当前 LTS 版本",
        s if s.contains("EACCES") || s.contains("EPERM") || s.contains("EBUSY") => {
            "没有写入权限或文件正被使用，请关闭相关 Agent 并检查 npm 全局目录权限"
        }
        s if s.contains("EEXIST") => "同名命令已存在，请检查其他安装方式留下的命令",
        s if s.contains("E404") || s.contains("ETARGET") => {
            "当前 npm 源未提供目标包，请检查 registry"
        }
        s if s.contains("ENOTFOUND") || s.contains("ETIMEDOUT") || s.contains("ECONN") => {
            "无法连接 npm 源，请检查网络和代理"
        }
        _ => "命令执行失败，请检查 npm 日志",
    };
    format!("npm：{reason}")
}

fn run(mut cmd: Command, timeout: Duration) -> Result<String, String> {
    cmd.current_dir(engine::home_dir()?);
    let output = run_with_timeout(cmd, timeout).map_err(|err| match err {
        RunError::Timeout => format!("命令执行超时（{} 秒），请检查网络后重试", timeout.as_secs()),
        other => other.message(),
    })?;
    if output.code != Some(0) {
        return Err(failure(&output.stderr));
    }
    Ok(output.stdout.trim().to_string())
}

fn version(mut cmd: Command) -> Result<String, String> {
    cmd.arg("--version");
    let version = run(cmd, CMD_TIMEOUT)?;
    if major(&version).is_none() {
        return Err("无法识别命令版本，请检查 PATH".into());
    }
    Ok(version)
}

fn major(version: &str) -> Option<u32> {
    version
        .trim_start_matches('v')
        .split('.')
        .next()?
        .parse()
        .ok()
}

pub(crate) fn global_prefix() -> Result<String, String> {
    let mut cmd = npm()?;
    cmd.args(["prefix", "-g"]);
    let prefix = run(cmd, CMD_TIMEOUT)?;
    if !Path::new(&prefix).is_absolute() {
        return Err("无法定位 npm 全局目录".into());
    }
    Ok(prefix)
}

fn package(root: &Path, name: &'static str) -> Package {
    #[derive(serde::Deserialize)]
    struct Manifest {
        version: String,
    }
    let version = std::fs::read(root.join(name).join("package.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Manifest>(&bytes).ok())
        .map(|manifest| manifest.version);
    Package { name, version }
}

fn packages(engine: AgentType, root: &Path) -> Result<Vec<Package>, String> {
    let cli = match engine {
        AgentType::OpenCode => {
            // 两个发行线都提供 opencode，避免覆盖用户现有的 v1 命令。
            let current = package(root, "@opencode/cli");
            let legacy = package(root, "opencode-ai");
            return Ok(vec![
                if legacy.version.is_some() && current.version.is_none() {
                    legacy
                } else {
                    current
                },
            ]);
        }
        AgentType::ClaudeCode => "@anthropic-ai/claude-code",
        AgentType::Codex => "@openai/codex",
        AgentType::LightrAgent => return Err("内置引擎不使用 npm 安装".into()),
        _ => {
            // 其余引擎：包名即 meta 的安装提示（只有一个 npm 包）。
            let hint = engine::get_agent_meta(engine)
                .launch
                .install_hint
                .ok_or("该引擎不使用 npm 安装")?;
            return Ok(vec![package(root, hint)]);
        }
    };
    let adapter = engine::get_agent_meta(engine)
        .launch
        .install_hint
        .ok_or("缺少 ACP 适配器配置")?;
    Ok(vec![package(root, cli), package(root, adapter)])
}

fn inspect(engine: AgentType) -> Result<NpmStatus, String> {
    if engine == AgentType::LightrAgent {
        return Err("内置引擎不使用 npm 安装".into());
    }
    // 厂商自带 CLI（Cursor）不需要 Node/npm：不显示误导性的「未找到 node」。
    if engine != AgentType::OpenCode
        && engine::get_agent_meta(engine).launch.install_hint.is_none()
    {
        return Ok(NpmStatus {
            node: None,
            npm: None,
            packages: vec![],
            problem: None,
        });
    }
    let mut state = NpmStatus {
        node: None,
        npm: None,
        packages: vec![],
        problem: None,
    };
    let mut check = || -> Result<(), String> {
        let v = version(node()?)?;
        let node_major = major(&v).unwrap_or_default();
        state.node = Some(v);
        state.npm = Some(version(npm()?)?);
        let prefix = global_prefix()?;
        engine::refresh_npm_bin(&prefix);
        let root = Path::new(&prefix).join(if cfg!(windows) {
            "node_modules"
        } else {
            "lib/node_modules"
        });
        state.packages = packages(engine, &root)?;
        let minimum = match engine {
            AgentType::ClaudeCode => 22,
            AgentType::Codex => 16,
            _ => 0,
        };
        if node_major < minimum {
            return Err(format!(
                "当前引擎需要 Node.js {minimum} 或更高版本，请升级后重新检测。"
            ));
        }
        Ok(())
    };
    state.problem = check().err();
    Ok(state)
}

#[tauri::command]
pub async fn agent_npm_status(engine_id: AgentType) -> Result<NpmStatus, String> {
    tauri::async_runtime::spawn_blocking(move || inspect(engine_id))
        .await
        .map_err(|e| e.to_string())?
}

fn install(engine: AgentType) -> Result<NpmStatus, String> {
    let _guard = INSTALL
        .try_lock()
        .map_err(|_| "已有安装任务正在运行，请稍后再试")?;
    let state = inspect(engine)?;
    if let Some(problem) = state.problem {
        return Err(problem);
    }
    let mut cmd = npm()?;
    cmd.args([
        "install",
        "--global",
        "--engine-strict",
        "--no-fund",
        "--no-audit",
        "--no-progress",
    ]);
    for package in state.packages {
        cmd.arg(format!("{}@latest", package.name));
    }
    run(cmd, INSTALL_TIMEOUT)?;
    let updated = inspect(engine)?;
    if let Some(problem) = updated.problem {
        return Err(problem);
    }
    if updated.packages.iter().any(|pkg| pkg.version.is_none()) {
        return Err("npm 已退出，但全局目录中未找到全部组件，请重新检测。".into());
    }
    Ok(updated)
}

#[tauri::command]
pub async fn agent_npm_install(
    app: tauri::AppHandle,
    engine_id: AgentType,
) -> Result<NpmStatus, String> {
    let result = tauri::async_runtime::spawn_blocking(move || install(engine_id))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("agent://installed", engine_id);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_include_cli_and_adapter_and_exclude_bundled() {
        let root = std::env::temp_dir().join(format!("lightr-npm-{}", std::process::id()));
        let names = |engine| {
            packages(engine, &root)
                .unwrap()
                .into_iter()
                .map(|p| p.name)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            names(AgentType::Codex),
            ["@openai/codex", "@agentclientprotocol/codex-acp"]
        );
        assert_eq!(
            names(AgentType::ClaudeCode),
            [
                "@anthropic-ai/claude-code",
                "@agentclientprotocol/claude-agent-acp"
            ]
        );
        assert_eq!(names(AgentType::OpenCode), ["@opencode/cli"]);
        assert!(packages(AgentType::LightrAgent, &root).is_err());
        let dir = root.join("opencode-ai");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("package.json"), r#"{"version":"1.19.6"}"#).unwrap();
        assert_eq!(names(AgentType::OpenCode), ["opencode-ai"]);
        std::fs::remove_file(dir.join("package.json")).unwrap();
        std::fs::remove_dir(dir).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn versions_and_errors() {
        assert_eq!(major("v22.1.0"), Some(22));
        assert_eq!(major("11.1.0"), Some(11));
        assert_eq!(major("unknown"), None);
        assert!(failure("npm error code EACCES").contains("权限"));
        assert!(!failure("token=secret").contains("secret"));
    }

    #[test]
    #[ignore = "requires local Node.js and npm"]
    fn inspect_local_runtime() {
        for engine in [AgentType::OpenCode, AgentType::ClaudeCode, AgentType::Codex] {
            let state = inspect(engine).unwrap();
            assert!(state.problem.is_none(), "{:?}", state.problem);
            println!("{}", serde_json::to_string(&state).unwrap());
        }
    }
}
