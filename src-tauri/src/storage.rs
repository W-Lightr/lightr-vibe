// 应用自有数据的存储底座：原子写 / JSON 读写 / 备份 / 路径规范化与归属校验。
// 命名空间硬规则（tauri-bridge spec）：只写 `~/.lightr-vibe/lightr-vibe/`。
// 只用 std + serde_json，不引入新 crate；供 skills.rs（以及后续 mcp.rs）复用。

use serde::de::DeserializeOwned;
use serde::Serialize;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// 原子写临时文件标记（与 fs.rs / task.rs 一致，便于排查残留）。
const TMP_MARKER: &str = "lightr-tmp";

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 生成本地唯一 id：`<prefix>-xxxxxxxx`（与 task.rs / automation store 同形状）。
pub(crate) fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    // 进程内计数器保证同一时刻多次创建不撞号
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mixed = (nanos as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
        ^ seq.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    format!("{}-{:08x}", prefix, (mixed & 0xFFFF_FFFF) as u32)
}

/// 词法规范化：折叠 `.` 与可回退的 `..` 组件。
/// 不触文件系统，因此对尚不存在的路径也可用；`..` 到达根后直接忽略，
/// 保证结果不会越过原始盘符/根目录。
pub(crate) fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                // pop 失败（已在根）时忽略该 `..`，防止逃出根目录
                let _ = out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// 单层目录名是否安全：拒绝空串、`.`/`..`、路径分隔符、盘符冒号、
/// 控制字符以及 Windows 会静默裁掉的结尾 `.`/空格。
/// 供导入与注册表条目使用，禁止路径穿越进入命名空间之外的位置。
pub(crate) fn is_safe_segment(name: &str) -> bool {
    if name.is_empty() || name == "." || name == ".." {
        return false;
    }
    if name
        .chars()
        .any(|c| c.is_control() || c == '/' || c == '\\' || c == ':')
    {
        return false;
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return false;
    }
    let mut comps = Path::new(name).components();
    matches!(
        (comps.next(), comps.next()),
        (Some(Component::Normal(_)), None)
    )
}

/// 归属校验：规范化后的 target 必须位于 root 内（含 root 自身）。
/// 按路径组件比较，`/rootEvil` 不会匹配 `/root`。
pub(crate) fn ensure_inside(target: &Path, root: &Path) -> Result<PathBuf, String> {
    let root = normalize(root);
    let target = normalize(target);
    if target == root || target.starts_with(&root) {
        Ok(target)
    } else {
        Err("outside-app-dir".into())
    }
}

/// 原子写：先写同目录临时文件再 rename（Windows 下 rename 覆盖既有文件），
/// 失败时清理临时文件，避免留下半截文件。
pub(crate) fn atomic_write(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
        }
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("目标文件名不合法")?;
    let tmp = path.with_file_name(format!(".{}.{}-{}", file_name, TMP_MARKER, now_ms()));
    fs::write(&tmp, text).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("写入临时文件失败: {}", e)
    })?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("重命名写入失败: {}", e)
    })
}

/// 把已存在的文件复制为 `<name>.bak`（覆盖旧备份）。文件不存在 → Ok(None)。
pub(crate) fn backup_file(path: &Path) -> Result<Option<PathBuf>, String> {
    if !path.is_file() {
        return Ok(None);
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("备份目标文件名不合法")?;
    let bak = path.with_file_name(format!("{}.bak", file_name));
    fs::copy(path, &bak).map_err(|e| format!("备份文件失败: {}", e))?;
    Ok(Some(bak))
}

/// 读取 JSON：文件缺失或内容为空 → Ok(None)；解析失败 → Err（调用方决定降级策略）。
pub(crate) fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    match fs::read_to_string(path) {
        Ok(text) => {
            if text.trim().is_empty() {
                return Ok(None);
            }
            serde_json::from_str(&text)
                .map(Some)
                .map_err(|e| format!("解析 {} 失败: {}", path.display(), e))
        }
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("读取 {} 失败: {}", path.display(), err)),
    }
}

/// 写 JSON：覆盖前先备份旧文件（备份失败只记日志、不阻断写入），再原子写。
pub(crate) fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text =
        serde_json::to_string_pretty(value).map_err(|e| format!("序列化数据失败: {}", e))?;
    if let Err(err) = backup_file(path) {
        eprintln!("[storage] 备份失败 {}: {}", path.display(), err);
    }
    atomic_write(path, &text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    fn tmp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "lightr-storage-test-{}-{}",
            tag, stamp
        ));
        fs::create_dir_all(&dir).expect("创建测试目录失败");
        dir
    }

    #[derive(Debug, PartialEq, Serialize, Deserialize)]
    struct Sample {
        version: u32,
        skills: Vec<String>,
    }

    #[test]
    fn normalize_collapses_dot_and_dotdot() {
        assert_eq!(
            normalize(Path::new("/a/b/../c/./d")),
            PathBuf::from("/a/c/d")
        );
        // `..` 越过根后被忽略，不会逃出盘符根
        let escaped = normalize(Path::new("/a/../../../Windows"));
        assert!(!escaped.to_string_lossy().contains(".."));
    }

    #[test]
    fn containment_rejects_escape_and_similar_prefix() {
        let root = tmp_dir("contain");
        let inside = root.join("skills").join("demo");
        assert_eq!(ensure_inside(&inside, &root).unwrap(), inside);
        assert!(ensure_inside(&root, &root).is_ok());

        // `..` 逃出 root
        assert!(ensure_inside(&root.join("..").join("evil"), &root).is_err());
        // 前缀相似但不是子路径（rootEvil vs root）
        let sibling = PathBuf::from(format!("{}Evil", root.display())).join("x");
        assert_eq!(
            ensure_inside(&sibling, &root),
            Err("outside-app-dir".to_string())
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn safe_segment_rejects_traversal_names() {
        assert!(is_safe_segment("demo"));
        assert!(is_safe_segment("周报-生成"));
        for bad in [
            "",
            ".",
            "..",
            "a/b",
            "a\\b",
            "C:demo",
            "demo.",
            "demo ",
            "a\u{0}b",
        ] {
            assert!(!is_safe_segment(bad), "应拒绝: {:?}", bad);
        }
    }

    #[test]
    fn json_roundtrip_backup_and_corruption() {
        let root = tmp_dir("json");
        let path = root.join("nested").join("skills.json");
        assert_eq!(read_json::<Sample>(&path).unwrap(), None);

        let first = Sample {
            version: 1,
            skills: vec!["a".into()],
        };
        write_json(&path, &first).unwrap();
        assert_eq!(
            read_json::<Sample>(&path).unwrap(),
            Some(Sample {
                version: 1,
                skills: vec!["a".into()]
            })
        );
        // 首次写入不产生备份
        assert!(!path.with_file_name("skills.json.bak").exists());

        // 第二次写入：旧内容被备份到 .bak（备份发生在覆盖之前）
        let second = Sample {
            version: 1,
            skills: vec!["b".into()],
        };
        write_json(&path, &second).unwrap();
        let bak = fs::read_to_string(path.with_file_name("skills.json.bak")).unwrap();
        assert!(bak.contains("\"a\""));

        // 原子写不残留临时文件
        let leftovers: Vec<String> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.contains(TMP_MARKER))
            .collect();
        assert!(leftovers.is_empty(), "残留临时文件: {:?}", leftovers);

        // 损坏 → Err（调用方负责备份并降级）
        fs::write(&path, "{ not json").unwrap();
        assert!(read_json::<Sample>(&path).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn new_id_is_unique_and_prefixed() {
        let a = new_id("skill");
        let b = new_id("skill");
        assert!(a.starts_with("skill-"));
        assert_ne!(a, b);
    }
}
