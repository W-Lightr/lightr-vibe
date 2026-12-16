use super::{git_stdout, require_absolute, run_git};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize, Debug)]
pub struct Change {
    status: String,
    path: String,
    previous: Option<String>,
}

fn parse_status(raw: &str) -> Result<Vec<Change>, String> {
    let mut fields = raw.split_terminator('\0');
    let mut changes = Vec::new();
    while let Some(row) = fields.next() {
        let status = row.get(..2).ok_or("Git 状态格式异常")?;
        let path = row.get(3..).ok_or("Git 文件路径缺失")?;
        // Porcelain v1 -z puts the destination first, then the source.
        let previous = if status.contains(['R', 'C']) {
            Some(fields.next().ok_or("Git 原路径缺失")?.to_owned())
        } else {
            None
        };
        changes.push(Change {
            status: status.into(),
            path: path.into(),
            previous,
        });
    }
    Ok(changes)
}

fn list(root: &str) -> Result<(PathBuf, Vec<Change>), String> {
    let cwd = require_absolute(root)?;
    let top = git_stdout(&cwd, &["rev-parse", "--show-toplevel"])?;
    let repo = require_absolute(&top)?;
    let out = run_git(
        &repo,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "-uall",
        ],
    )?;
    if !out.ok {
        return Err(out.tail().to_owned());
    }
    Ok((repo, parse_status(&out.stdout)?))
}

#[tauri::command]
pub async fn git_changes(root: String) -> Result<Vec<Change>, String> {
    tauri::async_runtime::spawn_blocking(move || list(&root).map(|(_, files)| files))
        .await
        .map_err(|e| e.to_string())?
}

const LIMIT: u64 = 2 * 1024 * 1024;

fn check_size(size: u64) -> Result<(), String> {
    if size > LIMIT {
        return Err("文件超过 2 MiB，无法预览".into());
    }
    Ok(())
}

fn current_text(repo: &Path, path: &str) -> Result<String, String> {
    let file = repo.join(path);
    let meta = match file.symlink_metadata() {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file()
        || !file
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(repo.canonicalize().map_err(|e| e.to_string())?)
    {
        return Err("仅支持仓库内的普通文件".into());
    }
    check_size(meta.len())?;
    std::fs::read_to_string(file).map_err(|e| format!("无法读取 UTF-8 文本：{e}"))
}

pub(super) fn compare(root: &str, path: &str) -> Result<(String, String), String> {
    let (repo, changes) = list(root)?;
    let change = changes
        .iter()
        .find(|c| c.path == path)
        .ok_or("变更已失效，请刷新列表")?;
    let original = if matches!(change.status.as_str(), "??" | "UA" | "DD" | "DU")
        || (change.status.starts_with('A') && change.status != "AU")
        || change.status == " A"
    {
        String::new()
    } else {
        let spec = format!("HEAD:{}", change.previous.as_deref().unwrap_or(path));
        let size = git_stdout(&repo, &["cat-file", "-s", &spec])?;
        check_size(size.parse().map_err(|_| "无法获取 Git 文件大小")?)?;
        let out = run_git(&repo, &["cat-file", "blob", &spec])?;
        if !out.ok {
            return Err(out.tail().to_owned());
        }
        out.stdout
    };
    let modified = current_text(&repo, path)?;
    if original.contains(['\0', '\u{fffd}']) || modified.contains('\0') {
        return Err("二进制或非 UTF-8 文件无法进行文本对比".into());
    }
    Ok((original, modified))
}

#[tauri::command]
pub async fn git_comparison(root: String, path: String) -> Result<(String, String), String> {
    tauri::async_runtime::spawn_blocking(move || compare(&root, &path))
        .await
        .map_err(|e| e.to_string())?
}

pub(super) fn save(root: &str, path: &str, expected: &str, text: String) -> Result<(), String> {
    let (repo, changes) = list(root)?;
    let change = changes
        .iter()
        .find(|c| c.path == path)
        .ok_or("变更已失效，请刷新列表")?;
    check_size(text.len() as u64)?;
    let file = repo.join(path);
    let root_path = repo.to_str().ok_or("无效仓库路径")?.to_owned();
    let target = file.to_str().ok_or("无效文件路径")?.to_owned();
    let conflict = "文件已在外部修改，请刷新后重试";
    if current_text(&repo, path)? != expected {
        return Err(conflict.into());
    }
    let mtime = if file.exists() {
        let read = crate::fs::fs_read_file(target.clone(), root_path.clone())?;
        if read.text != expected {
            return Err(conflict.into());
        }
        Some(read.mtime_ms)
    } else {
        if !change.status.contains('D')
            || !file.parent().is_some_and(|p| {
                p.canonicalize()
                    .ok()
                    .zip(repo.canonicalize().ok())
                    .is_some_and(|(dir, base)| dir.starts_with(base))
            })
        {
            return Err("无法安全恢复该路径，请检查父目录".into());
        }
        None
    };
    crate::fs::fs_write_file(target, text, mtime, root_path).map(|_| ())
}

#[tauri::command]
pub async fn git_save_comparison(
    root: String,
    path: String,
    expected: String,
    text: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save(&root, &path, &expected, text))
        .await
        .map_err(|e| e.to_string())?
}

#[test]
fn parses_renames_and_preserves_paths() {
    let files = parse_status("RM 新 文件\0old\0??  a\nb\0 M c\0").unwrap();
    assert_eq!(files[0].previous.as_deref(), Some("old"));
    assert_eq!(files[0].path, "新 文件");
    assert_eq!(files[1].path, " a\nb");
    assert_eq!(files[2].status, " M");
    assert!(parse_status("R  new\0").is_err());
}
