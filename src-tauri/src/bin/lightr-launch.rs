//! 通过已授权的 shell 启动常驻程序，隔离标准流，避免工具等待子进程关闭管道。
use std::fs::{self, File};
use std::io;
use std::process::{Command, ExitCode, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn main() -> io::Result<ExitCode> {
    let mut args = std::env::args_os().skip(1);
    let Some(program) = args.next() else {
        eprintln!("Usage: lightr-launch PROGRAM [ARG ...]");
        return Ok(ExitCode::FAILURE);
    };
    let dir = std::env::var_os("LIGHTR_LAUNCH_LOGS")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    fs::create_dir_all(&dir)?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let path = dir.join(format!(
        "launch-{}-{}.log",
        std::process::id(),
        stamp.as_nanos()
    ));
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let log = options.open(&path)?;
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use std::os::windows::process::CommandExt;
        use windows::Win32::Foundation::{
            SetHandleInformation, HANDLE, HANDLE_FLAGS, HANDLE_FLAG_INHERIT,
        };
        // 重定向子进程标准流后，原始管道仍可能作为可继承的额外句柄传下去。
        for raw in [
            io::stdin().as_raw_handle(),
            io::stdout().as_raw_handle(),
            io::stderr().as_raw_handle(),
        ] {
            let handle = HANDLE(raw);
            if !handle.is_invalid() {
                // SAFETY: 仅修改本进程持有的标准句柄的继承位，不关闭句柄。
                unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAGS(0)) }
                    .map_err(io::Error::other)?;
            }
        }
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().inspect_err(|_| {
        let _ = fs::remove_file(&path);
    })?;
    // 只探测启动阶段。仍在运行不等于端口已就绪。
    for _ in 0..20 {
        std::thread::sleep(Duration::from_millis(50));
        if let Some(status) = child.try_wait()? {
            println!("exited {status} log={}", path.display());
            return Ok(if status.success() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            });
        }
    }
    println!("running pid={} log={}", child.id(), path.display());
    Ok(ExitCode::SUCCESS)
}
