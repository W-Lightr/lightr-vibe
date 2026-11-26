// 跨平台目录链接层（design §4）：Windows 先试 symlink_dir，失败回退 junction
// （`cmd /C mklink /J`，CREATE_NO_WINDOW）；Unix 用 symlink。
//
// 删除规则（不可放松）：只删除「指向预期源目录」的链接本体；
// 真实目录、指向别处的链接、悬空链接一律不动（不确定时不删）。
// 删除 source 目录本身永远不经过本模块。
//
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// 目录链接状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LinkState {
    /// 目标已是正确链接（幂等命中）
    Linked,
    /// 本次新建了链接
    Created,
    /// 目标存在但不是指向源目录的链接（真实目录 / 他人链接 / 悬空链接）
    Conflict,
    /// 目标不存在（仅 link_state 返回；ensure_dir_link 不会返回）
    Missing,
}

/// 目标存在时：只有「链接/junction 且 canonicalize 等于源目录」才算指向源。
fn points_to(path: &Path, src_canon: &Path) -> bool {
    if !is_directory_link(path) {
        return false;
    }
    match fs::canonicalize(path) {
        Ok(target) => same_path(&target, src_canon),
        Err(_) => false,
    }
}

/// Windows 路径大小写不敏感；canonicalize 通常已统一大小写，这里再兜底一次。
fn same_path(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

/// 是否为链接/junction。使用 symlink_metadata（不跟随重解析点）：
/// Windows 的 symlink 有 is_symlink 标志，junction 没有，靠 REPARSE_POINT 属性识别。
pub(crate) fn is_directory_link(path: &Path) -> bool {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(_) => return false,
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
        return meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 确保 `dst` 是指向 `src` 的目录链接。
/// - 已正确链接 → `Linked`
/// - 本次新建 → `Created`
/// - 目标存在但不指向 src（含真实目录）→ `Conflict`，不覆盖、不删除
pub(crate) fn ensure_dir_link(src: &Path, dst: &Path) -> Result<LinkState, String> {
    let src_meta = fs::metadata(src)
        .map_err(|_| format!("invalid-source: 源目录不存在: {}", src.display()))?;
    if !src_meta.is_dir() {
        return Err(format!("invalid-source: 源路径不是目录: {}", src.display()));
    }
    let src_canon = fs::canonicalize(src)
        .map_err(|e| format!("invalid-source: 无法解析源目录: {}", e))?;

    // symlink_metadata 不跟随重解析点，能识别悬空链接（否则 exists() 会误判为不存在）
    match fs::symlink_metadata(dst) {
        Ok(_) => {
            return Ok(if points_to(dst, &src_canon) {
                LinkState::Linked
            } else {
                LinkState::Conflict
            });
        }
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => return Err(format!("读取目标路径失败: {}", err)),
    }

    if let Some(parent) = dst.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {}", e))?;
        }
    }
    create_dir_link(&src_canon, dst)?;
    Ok(LinkState::Created)
}

/// 只读查询（reconcile 用）：目标不存在 → Missing；其余判定同 ensure。
pub(crate) fn link_state(path: &Path, expected_src: &Path) -> LinkState {
    match fs::symlink_metadata(path) {
        Err(err) if err.kind() == ErrorKind::NotFound => LinkState::Missing,
        Err(_) => LinkState::Conflict,
        Ok(_) => {
            let src_canon = match fs::canonicalize(expected_src) {
                Ok(path) => path,
                Err(_) => return LinkState::Conflict,
            };
            if points_to(path, &src_canon) {
                LinkState::Linked
            } else {
                LinkState::Conflict
            }
        }
    }
}

/// 仅当 `path` 是指向 `expected_src` 的链接/junction 时删除它。
/// 返回 Ok(true)=已删除；Ok(false)=不是可安全删除的链接（真实目录 / 指向别处 /
/// 悬空 / 不存在），调用方不得再尝试删除。
pub(crate) fn remove_dir_link(path: &Path, expected_src: &Path) -> Result<bool, String> {
    if !is_directory_link(path) {
        return Ok(false);
    }
    let src_canon = match fs::canonicalize(expected_src) {
        Ok(path) => path,
        // 源不可解析 → 无法确认链接指向，按「不确定不删」处理
        Err(_) => return Ok(false),
    };

    // path 就是源目录本身（调用方路径复用）时绝不删除
    if let Some(entry) = entry_real_path(path) {
        if same_path(&entry, &src_canon) {
            return Ok(false);
        }
    }

    // 悬空链接 canonicalize 失败 → 不删
    let target_canon = match fs::canonicalize(path) {
        Ok(path) => path,
        Err(_) => return Ok(false),
    };
    if !same_path(&target_canon, &src_canon) {
        return Ok(false);
    }

    remove_link(path)?;
    Ok(true)
}

/// 链接条目在父目录中的真实路径（父目录 canonicalize + 原名），
/// 用于区分「链接本身」与「源目录路径」。
fn entry_real_path(path: &Path) -> Option<PathBuf> {
    let parent = path.parent()?;
    let name = path.file_name()?;
    let parent_canon = fs::canonicalize(parent).ok()?;
    Some(parent_canon.join(name))
}

// ---------- 平台实现 ----------

#[cfg(windows)]
fn create_dir_link(src: &Path, dst: &Path) -> Result<(), String> {
    match std::os::windows::fs::symlink_dir(src, dst) {
        Ok(()) => Ok(()),
        // 无开发者模式/权限时回退 junction，保证普通用户可用
        Err(symlink_err) => create_junction(src, dst).map_err(|junction_err| {
            format!(
                "创建目录链接失败（符号链接: {}；junction: {}）。可开启 Windows 开发者模式后重试。",
                symlink_err, junction_err
            )
        }),
    }
}

#[cfg(unix)]
fn create_dir_link(src: &Path, dst: &Path) -> Result<(), String> {
    std::os::unix::fs::symlink(src, dst).map_err(|e| format!("创建目录链接失败: {}", e))
}

#[cfg(not(any(windows, unix)))]
fn create_dir_link(_src: &Path, _dst: &Path) -> Result<(), String> {
    Err("当前平台不支持目录链接".to_string())
}

#[cfg(windows)]
fn remove_link(path: &Path) -> Result<(), String> {
    // Windows：RemoveDirectory 只移除链接/junction 本体，不递归目标
    fs::remove_dir(path).map_err(|e| format!("删除目录链接失败: {}", e))
}

#[cfg(unix)]
fn remove_link(path: &Path) -> Result<(), String> {
    // Unix：目录链接是符号链接，remove_dir 会 ENOTDIR，必须 remove_file
    fs::remove_file(path).map_err(|e| format!("删除目录链接失败: {}", e))
}

#[cfg(not(any(windows, unix)))]
fn remove_link(_path: &Path) -> Result<(), String> {
    Err("当前平台不支持目录链接".to_string())
}

#[cfg(windows)]
fn create_junction(src: &Path, dst: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let command_line = format!(
        "mklink /J \"{}\" \"{}\"",
        plain_path(dst),
        plain_path(src)
    );
    let mut cmd = Command::new("cmd");
    cmd.arg("/C");
    // raw_arg：命令行原样交给 cmd.exe，避免 Rust 的 MSVC 引号转义与 cmd 规则冲突
    cmd.raw_arg(&command_line);
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("启动 mklink 失败: {}", e))?;
    if output.status.success() && fs::symlink_metadata(dst).is_ok() {
        return Ok(());
    }
    // 诊断信息只进日志：cmd 的 stderr 是 OEM 代码页，不适合直接回传给界面
    eprintln!(
        "[links] mklink 失败（退出码 {:?}）: cmd /C {} | {}",
        output.status.code(),
        command_line,
        String::from_utf8_lossy(&output.stderr).trim()
    );
    let code = output
        .status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "未知".to_string());
    Err(format!(
        "mklink 退出码 {}（可开启 Windows 开发者模式后重试）",
        code
    ))
}

/// 去掉 canonicalize 产生的 `\\?\` 扩展前缀，mklink 不接受该前缀。
#[cfg(windows)]
fn plain_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text.into_owned()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::OnceLock;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("lightr-links-test-{}-{}", tag, stamp));
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        dir
    }

    fn make_source(base: &Path, name: &str) -> PathBuf {
        let src = base.join(name);
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("SKILL.md"), "---\nname: demo\n---\n").unwrap();
        src
    }

    /// 探测当前环境能否创建目录链接（Windows 开发者模式 / 沙箱策略可能拒绝）。
    /// 结果进程内缓存；不可用时链接相关用例显式跳过（打印原因），不视为失败。
    pub(crate) fn link_unsupported_reason() -> Option<String> {
        static REASON: OnceLock<Option<String>> = OnceLock::new();
        REASON
            .get_or_init(|| {
                let base = tmp_dir("capability");
                let src = make_source(&base, "src");
                let dst = base.join("targets").join("demo");
                let reason = ensure_dir_link(&src, &dst)
                    .err()
                    .map(|err| format!("当前环境不允许创建目录链接，跳过链接断言: {}", err));
                let _ = fs::remove_dir_all(&base);
                reason
            })
            .clone()
    }

    /// 链接用例串行执行：并发创建重解析点 / 生成 mklink 子进程在部分环境下会互相干扰，
    /// 表现为间歇性 Access Denied，串行后结果稳定。
    pub(crate) fn link_test_guard() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        LOCK.lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 环境不支持链接时打印原因并提前返回（其余逻辑用例不受影响）。
    macro_rules! require_links {
        () => {
            let _guard = link_test_guard();
            if let Some(reason) = link_unsupported_reason() {
                eprintln!("skip: {}", reason);
                return;
            }
        };
    }

    #[test]
    fn create_is_idempotent_and_remove_only_removes_link() {
        require_links!();
        let base = tmp_dir("create");
        let src = make_source(&base, "src");
        let dst = base.join("targets").join("demo");

        assert_eq!(ensure_dir_link(&src, &dst).unwrap(), LinkState::Created);
        assert!(dst.join("SKILL.md").is_file(), "链接读透失败");
        assert_eq!(link_state(&dst, &src), LinkState::Linked);
        assert_eq!(ensure_dir_link(&src, &dst).unwrap(), LinkState::Linked);
        // 幂等创建不产生第二个条目
        assert_eq!(fs::read_dir(dst.parent().unwrap()).unwrap().count(), 1);

        assert!(remove_dir_link(&dst, &src).unwrap());
        assert!(!dst.exists());
        assert!(src.join("SKILL.md").is_file(), "源目录被误删");
        // 再删一次：不存在 → false，不报错
        assert!(!remove_dir_link(&dst, &src).unwrap());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn real_directory_is_never_overwritten_or_deleted() {
        let base = tmp_dir("real-dir");
        let src = make_source(&base, "src");
        let dst = base.join("targets").join("demo");
        fs::create_dir_all(&dst).unwrap();
        fs::write(dst.join("keep.txt"), "keep").unwrap();

        assert_eq!(ensure_dir_link(&src, &dst).unwrap(), LinkState::Conflict);
        assert_eq!(link_state(&dst, &src), LinkState::Conflict);
        assert!(!remove_dir_link(&dst, &src).unwrap());
        assert_eq!(fs::read_to_string(dst.join("keep.txt")).unwrap(), "keep");
        assert!(!dst.join("SKILL.md").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn link_to_other_source_is_conflict_and_not_removed() {
        require_links!();
        let base = tmp_dir("foreign");
        let src = make_source(&base, "src");
        let other = make_source(&base, "other");
        let dst = base.join("targets").join("demo");
        assert_eq!(ensure_dir_link(&other, &dst).unwrap(), LinkState::Created);

        assert_eq!(ensure_dir_link(&src, &dst).unwrap(), LinkState::Conflict);
        assert!(!remove_dir_link(&dst, &src).unwrap());
        assert!(dst.join("SKILL.md").is_file(), "指向别处的链接被误删");
        // 用正确的源可以删掉
        assert!(remove_dir_link(&dst, &other).unwrap());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn never_removes_the_source_path_itself() {
        let base = tmp_dir("self");
        let src = make_source(&base, "src");
        assert!(!remove_dir_link(&src, &src).unwrap());
        assert!(src.join("SKILL.md").is_file());
        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn junction_is_recognized_and_removed_without_touching_source() {
        require_links!();
        let base = tmp_dir("junction");
        let src = make_source(&base, "src");
        let dst = base.join("targets").join("demo");
        fs::create_dir_all(dst.parent().unwrap()).unwrap();

        create_junction(&src, &dst).expect("junction 创建失败");
        assert!(dst.join("SKILL.md").is_file(), "junction 读透失败");
        assert!(is_directory_link(&dst));
        assert_eq!(link_state(&dst, &src), LinkState::Linked);

        assert!(remove_dir_link(&dst, &src).unwrap());
        assert!(!dst.exists());
        assert!(src.join("SKILL.md").is_file(), "源目录被误删");

        let _ = fs::remove_dir_all(&base);
    }
}
