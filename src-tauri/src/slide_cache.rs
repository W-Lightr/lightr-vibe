// 幻灯片草稿本地缓存：把 localStorage 中的 JSON 草稿（图片 data URL 很多）落到应用自有目录。
//
// 目录：`<app_namespace_dir>/slide-cache/<sha256(key)[0..2]>/<sha256(key)[2..4]>/<sha256(key)>/`
//   - `manifest.json`：原子写的清单，保存不含图片数据的 JSON 正文（图片位置是占位字符串）和图片元数据。
//   - `images/<sha256(bytes)[0..2]>/<sha256(bytes)>`：按图片内容哈希去重的二进制文件（SVG 原文/解码后的 base64）。
//
// 安全与契约：
//   - 只接受 `lightr.office.slideDraft.v2.<id>` 或
//     `office:slide-creation:v1:office-slide-<id>` 两类 key；key 只参与 SHA-256，绝不直接拼路径。
//   - 只替换 JSON **字符串值**中完整的图片 data URL（base64 图片、raw/base64 SVG、缩略图）；
//     普通文本（即使包含 data:image 子串）保持原样，不按全文正则/字符串替换误伤用户内容。
//   - 读取时原样还原 JSON 文本；文件缺失返回 None，清单/图片损坏返回带操作建议的中文错误。
//   - 所有读写删命令通过 spawn_blocking 在线程池执行，并由全局互斥锁串行化，避免占用主线程。
//   - 写入顺序：先写按内容哈希的图片文件 -> 原子写清单 -> 成功后清理该 key 未被清单引用的图片。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

const CACHE_DIR_NAME: &str = "slide-cache";
const MANIFEST_FILE: &str = "manifest.json";
const IMAGES_DIR: &str = "images";
const MANIFEST_VERSION: u32 = 1;
const KEY_PREFIXES: [&str; 2] = [
    "lightr.office.slideDraft.v2.",
    "office:slide-creation:v1:office-slide-",
];
const MAX_KEY_BYTES: usize = 2048;

static CACHE_IO_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Manifest {
    version: u32,
    key: String,
    body: String,
    #[serde(default)]
    images: Vec<ManifestImage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ManifestImage {
    placeholder: String,
    hash: String,
    header: String,
    encoding: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum ImageEncoding {
    Base64,
    Raw,
}

impl ImageEncoding {
    fn as_str(self) -> &'static str {
        match self {
            ImageEncoding::Base64 => "base64",
            ImageEncoding::Raw => "raw",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "base64" => Some(ImageEncoding::Base64),
            "raw" => Some(ImageEncoding::Raw),
            _ => None,
        }
    }
}

struct DataUrlPayload {
    header: String,
    encoding: ImageEncoding,
    bytes: Vec<u8>,
}

struct ExtractedImage {
    start: usize,
    end: usize,
    payload: DataUrlPayload,
}

fn lock_io() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    CACHE_IO_LOCK
        .lock()
        .map_err(|_| "幻灯片缓存锁异常，请重启应用后重试。".to_string())
}

fn cache_root() -> Result<PathBuf, String> {
    Ok(crate::engine::app_namespace_dir()?.join(CACHE_DIR_NAME))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// key 是调用方给的 localStorage key；目录名只使用其 SHA-256，避免路径穿越。
fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty() {
        return Err("幻灯片缓存 key 不能为空。".into());
    }
    if key.len() > MAX_KEY_BYTES {
        return Err(format!(
            "幻灯片缓存 key 过长（最多 {MAX_KEY_BYTES} 字节）。"
        ));
    }
    if key.chars().any(|c| c.is_control()) {
        return Err("幻灯片缓存 key 含有非法控制字符。".into());
    }
    let Some(prefix) = KEY_PREFIXES.iter().find(|prefix| key.starts_with(**prefix)) else {
        return Err(format!(
            "不支持的幻灯片缓存 key：仅允许以 {} 或 {} 开头。",
            KEY_PREFIXES[0], KEY_PREFIXES[1]
        ));
    };
    let suffix = &key[prefix.len()..];
    if suffix.is_empty() {
        return Err("幻灯片缓存 key 缺少草稿 id。".into());
    }
    if suffix == "." || suffix == ".." || suffix.contains('/') || suffix.contains('\\') {
        return Err("幻灯片缓存 key 含有非法路径字符。".into());
    }
    Ok(())
}

fn key_dir_for(root: &Path, key_hash: &str) -> PathBuf {
    // key_hash 永远是内部生成的 64 位十六进制字符串，这里切片是安全的。
    root.join(&key_hash[..2])
        .join(&key_hash[2..4])
        .join(key_hash)
}

fn image_path(images_dir: &Path, hash: &str) -> PathBuf {
    images_dir.join(&hash[..2]).join(hash)
}

fn corrupted(detail: &str) -> String {
    format!("幻灯片缓存已损坏（{detail}）。请删除该草稿缓存后重新保存。")
}

fn skip_ws(bytes: &[u8], i: &mut usize) {
    while matches!(bytes.get(*i), Some(b' ' | b'\n' | b'\r' | b'\t')) {
        *i += 1;
    }
}

fn scan_string_token(bytes: &[u8], start: usize) -> Result<usize, String> {
    if bytes.get(start) != Some(&b'"') {
        return Err("JSON 字符串开头错误".into());
    }
    let mut i = start + 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    return Err("JSON 字符串转义不完整".into());
                }
                if bytes[i] == b'u' {
                    i += 1;
                    if i + 4 > bytes.len() {
                        return Err("JSON Unicode 转义不完整".into());
                    }
                    i += 4;
                } else {
                    i += 1;
                }
            }
            b'"' => return Ok(i + 1),
            _ => i += 1,
        }
    }
    Err("JSON 字符串未闭合".into())
}

fn expect_literal(bytes: &[u8], i: &mut usize, literal: &[u8]) -> Result<(), String> {
    if bytes.get(*i..*i + literal.len()) == Some(literal) {
        *i += literal.len();
        Ok(())
    } else {
        Err("JSON 字面量格式错误".into())
    }
}

fn scan_number(bytes: &[u8], i: &mut usize) -> Result<(), String> {
    let start = *i;
    while let Some(&b) = bytes.get(*i) {
        if b.is_ascii_digit() || matches!(b, b'-' | b'+' | b'.' | b'e' | b'E') {
            *i += 1;
        } else {
            break;
        }
    }
    if *i == start {
        Err("JSON 数字格式错误".into())
    } else {
        Ok(())
    }
}

/// 轻量 JSON 扫描器：只在字符串**值**位置回调 (start, end, decoded)，
/// 对象键、数字、字面量仅跳过；用于保持原始 JSON 排版与未改动字段字节不变。
fn scan_value(
    text: &str,
    bytes: &[u8],
    i: &mut usize,
    depth: usize,
    on_string_value: &mut dyn FnMut(usize, usize, &str) -> Result<(), String>,
) -> Result<(), String> {
    if depth > 512 {
        return Err("JSON 嵌套层级过深".into());
    }
    skip_ws(bytes, i);
    let b = *bytes.get(*i).ok_or_else(|| "JSON 内容不完整".to_string())?;
    match b {
        b'"' => {
            let start = *i;
            let end = scan_string_token(bytes, *i)?;
            let raw = &text[start..end];
            let decoded: String =
                serde_json::from_str(raw).map_err(|e| format!("解析 JSON 字符串失败：{e}"))?;
            *i = end;
            on_string_value(start, end, &decoded)?;
        }
        b'{' => {
            *i += 1;
            skip_ws(bytes, i);
            if bytes.get(*i) == Some(&b'}') {
                *i += 1;
                return Ok(());
            }
            loop {
                skip_ws(bytes, i);
                if bytes.get(*i) != Some(&b'"') {
                    return Err("JSON 对象的键必须是字符串".into());
                }
                *i = scan_string_token(bytes, *i)?;
                skip_ws(bytes, i);
                if bytes.get(*i) != Some(&b':') {
                    return Err("JSON 对象缺少冒号".into());
                }
                *i += 1;
                scan_value(text, bytes, i, depth + 1, on_string_value)?;
                skip_ws(bytes, i);
                match bytes.get(*i) {
                    Some(b',') => {
                        *i += 1;
                    }
                    Some(b'}') => {
                        *i += 1;
                        break;
                    }
                    _ => return Err("JSON 对象缺少逗号或右花括号".into()),
                }
            }
        }
        b'[' => {
            *i += 1;
            skip_ws(bytes, i);
            if bytes.get(*i) == Some(&b']') {
                *i += 1;
                return Ok(());
            }
            loop {
                scan_value(text, bytes, i, depth + 1, on_string_value)?;
                skip_ws(bytes, i);
                match bytes.get(*i) {
                    Some(b',') => {
                        *i += 1;
                    }
                    Some(b']') => {
                        *i += 1;
                        break;
                    }
                    _ => return Err("JSON 数组缺少逗号或右方括号".into()),
                }
            }
        }
        b't' => expect_literal(bytes, i, b"true")?,
        b'f' => expect_literal(bytes, i, b"false")?,
        b'n' => expect_literal(bytes, i, b"null")?,
        b'-' | b'0'..=b'9' => scan_number(bytes, i)?,
        _ => return Err("JSON 包含非法值".into()),
    }
    Ok(())
}

fn scan_document(
    text: &str,
    on_string_value: &mut dyn FnMut(usize, usize, &str) -> Result<(), String>,
) -> Result<(), String> {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    scan_value(text, bytes, &mut i, 0, on_string_value)?;
    skip_ws(bytes, &mut i);
    if i != bytes.len() {
        return Err("JSON 末尾存在多余内容".into());
    }
    Ok(())
}

/// 只识别“整个字符串值就是一个 data:image/... data URL”的情况。
/// 无效 base64、普通文本、段落中夹带的 data:image 一律返回 None，交给用户文本原样保存。
fn parse_image_data_url(text: &str) -> Option<DataUrlPayload> {
    let scheme = text.get(..5)?;
    if !scheme.eq_ignore_ascii_case("data:") {
        return None;
    }
    let comma = text.find(',')?;
    if comma <= 5 {
        return None;
    }
    let meta = &text[5..comma];
    let mut parts = meta.split(';');
    let mime = parts.next()?;
    let mime_lower = mime.to_ascii_lowercase();
    let subtype = mime_lower.strip_prefix("image/")?;
    if subtype.is_empty()
        || !mime_lower
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'+' | b'-' | b'_'))
    {
        return None;
    }
    let is_base64 = parts.any(|part| part.trim().eq_ignore_ascii_case("base64"));
    let payload = &text[comma + 1..];
    if payload.is_empty() {
        return None;
    }
    let header = text[..comma].to_string();
    if is_base64 {
        let bytes = STANDARD.decode(payload.as_bytes()).ok()?;
        if bytes.is_empty() {
            return None;
        }
        Some(DataUrlPayload {
            header,
            encoding: ImageEncoding::Base64,
            bytes,
        })
    } else {
        // 非 base64 只接受 SVG（本地插图常用 data:image/svg+xml;charset=utf-8,%3Csvg...）。
        if mime_lower != "image/svg+xml" {
            return None;
        }
        let head: String = payload.chars().take(64).collect::<String>().to_ascii_lowercase();
        let head_trimmed = head.trim_start();
        let looks_svg = head_trimmed.starts_with('<')
            || head_trimmed.starts_with("%3c")
            || head.contains("%3csvg")
            || head.contains("<svg");
        if !looks_svg {
            return None;
        }
        Some(DataUrlPayload {
            header,
            encoding: ImageEncoding::Raw,
            bytes: payload.as_bytes().to_vec(),
        })
    }
}

fn is_valid_image_header(header: &str) -> bool {
    let lower = header.to_ascii_lowercase();
    header.len() <= 512
        && !header.contains(',')
        && !header.chars().any(|c| c.is_control())
        && lower.starts_with("data:image/")
        && lower.len() > "data:image/".len()
}

fn atomic_write_file(path: &Path, bytes: &[u8], label: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("{label}路径无效，请检查应用数据目录。"))?;
    fs::create_dir_all(parent)
        .map_err(|err| format!("创建{label}目录失败：{err}。请检查磁盘权限后重试。"))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| format!("{label}文件名无效。"))?;
    let tmp = parent.join(format!(".{name}.{}.tmp", Uuid::new_v4().simple()));
    if let Err(err) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "写入{label}临时文件失败：{err}。请检查磁盘空间和权限后重试。"
        ));
    }
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "保存{label}失败：{err}。请检查磁盘空间和权限后重试。"
        ));
    }
    Ok(())
}

fn cleanup_unreferenced_images(
    images_dir: &Path,
    referenced: &HashSet<String>,
) -> Result<(), String> {
    let entries = match fs::read_dir(images_dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(format!("读取缓存图片目录失败：{err}")),
    };
    for entry in entries {
        let entry = entry.map_err(|err| format!("遍历缓存图片目录失败：{err}"))?;
        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|err| format!("读取缓存图片类型失败：{err}"))?;
        if !file_type.is_dir() {
            // 图片目录第一层只应有哈希前缀目录；残留临时文件/杂项直接清理。
            let _ = fs::remove_file(&path);
            continue;
        }
        let prefix = entry.file_name().to_string_lossy().into_owned();
        let sub_entries = fs::read_dir(&path)
            .map_err(|err| format!("读取缓存图片子目录失败：{err}"))?;
        for sub in sub_entries {
            let sub = sub.map_err(|err| format!("遍历缓存图片子目录失败：{err}"))?;
            let sub_path = sub.path();
            let sub_type = sub
                .file_type()
                .map_err(|err| format!("读取缓存图片类型失败：{err}"))?;
            if sub_type.is_dir() {
                let _ = fs::remove_dir_all(&sub_path);
                continue;
            }
            let name = sub.file_name().to_string_lossy().into_owned();
            let keep = is_sha256_hex(&name)
                && prefix.as_str() == &name[..2]
                && referenced.contains(&name);
            if !keep {
                let _ = fs::remove_file(&sub_path);
            }
        }
        let empty = fs::read_dir(&path)
            .map(|mut iter| iter.next().is_none())
            .unwrap_or(false);
        if empty {
            let _ = fs::remove_dir(&path);
        }
    }
    Ok(())
}

fn write_locked(root: &Path, key: &str, value: &str) -> Result<(), String> {
    serde_json::from_str::<serde::de::IgnoredAny>(value).map_err(|err| {
        format!("幻灯片草稿内容不是有效的 JSON，无法写入本地缓存：{err}。请修复草稿数据后重试。")
    })?;

    let mut seen_non_images: HashSet<String> = HashSet::new();
    let mut extracted: Vec<ExtractedImage> = Vec::new();
    {
        let mut on_value = |start: usize, end: usize, decoded: &str| -> Result<(), String> {
            if let Some(payload) = parse_image_data_url(decoded) {
                extracted.push(ExtractedImage {
                    start,
                    end,
                    payload,
                });
            } else {
                seen_non_images.insert(decoded.to_string());
            }
            Ok(())
        };
        scan_document(value, &mut on_value)
            .map_err(|err| format!("解析幻灯片草稿 JSON 失败：{err}。"))?;
    }

    let key_hash = sha256_hex(key.as_bytes());
    let key_dir = key_dir_for(root, &key_hash);
    let images_dir = key_dir.join(IMAGES_DIR);

    let mut manifest_images: Vec<ManifestImage> = Vec::new();
    let mut files_to_write: HashMap<String, Vec<u8>> = HashMap::new();
    let mut identities: HashMap<(String, String, ImageEncoding), String> = HashMap::new();
    let mut body = String::new();
    let mut cursor = 0usize;

    for edit in extracted {
        body.push_str(&value[cursor..edit.start]);
        let payload = edit.payload;
        let hash = sha256_hex(&payload.bytes);
        let identity = (hash.clone(), payload.header.clone(), payload.encoding);
        let placeholder = if let Some(existing) = identities.get(&identity).cloned() {
            existing
        } else {
            let mut ordinal = 0usize;
            let candidate = loop {
                let candidate = format!(
                    "__lightr_slide_cache_{}_{}_{}__",
                    &hash[..16],
                    manifest_images.len(),
                    ordinal
                );
                if !seen_non_images.contains(&candidate) {
                    break candidate;
                }
                ordinal += 1;
            };
            identities.insert(identity, candidate.clone());
            manifest_images.push(ManifestImage {
                placeholder: candidate.clone(),
                hash: hash.clone(),
                header: payload.header,
                encoding: payload.encoding.as_str().to_string(),
            });
            files_to_write.entry(hash).or_insert(payload.bytes);
            candidate
        };
        let placeholder_json = serde_json::to_string(&placeholder)
            .map_err(|err| format!("生成缓存占位符失败：{err}。"))?;
        body.push_str(&placeholder_json);
        cursor = edit.end;
    }
    body.push_str(&value[cursor..]);

    // 先写内容寻址的图片文件（写失败不会改动旧清单）。
    for (hash, bytes) in &files_to_write {
        let path = image_path(&images_dir, hash);
        let needs_write = match fs::read(&path) {
            Ok(existing) => existing.as_slice() != bytes.as_slice(),
            Err(err) if err.kind() == ErrorKind::NotFound => true,
            Err(err) => {
                return Err(format!(
                    "读取已有幻灯片缓存图片失败：{err}。请检查磁盘权限后重试。"
                ));
            }
        };
        if needs_write {
            atomic_write_file(&path, bytes, "幻灯片缓存图片")?;
        }
    }

    let manifest = Manifest {
        version: MANIFEST_VERSION,
        key: key.to_string(),
        body,
        images: manifest_images,
    };
    let manifest_json = serde_json::to_string(&manifest)
        .map_err(|err| format!("序列化幻灯片缓存清单失败：{err}。"))?;
    // 清单最后原子写；旧清单在新清单替换成功前保持有效。
    atomic_write_file(&key_dir.join(MANIFEST_FILE), manifest_json.as_bytes(), "幻灯片缓存清单")?;

    let referenced: HashSet<String> = manifest
        .images
        .iter()
        .map(|image| image.hash.clone())
        .collect();
    if let Err(err) = cleanup_unreferenced_images(&images_dir, &referenced) {
        eprintln!(
            "[slide-cache] 清理未引用图片失败 {}: {}",
            images_dir.display(),
            err
        );
    }
    Ok(())
}

fn validate_manifest(manifest: &Manifest, expected_key: &str) -> Result<(), String> {
    if manifest.version != MANIFEST_VERSION {
        return Err(corrupted(&format!(
            "不支持的清单版本 {}",
            manifest.version
        )));
    }
    if manifest.key != expected_key {
        return Err(corrupted("清单 key 与请求 key 不一致"));
    }
    let mut placeholders: HashSet<&str> = HashSet::new();
    for image in &manifest.images {
        if !is_sha256_hex(&image.hash) {
            return Err(corrupted("图片哈希格式非法"));
        }
        if image.placeholder.is_empty() || image.placeholder.len() > 256 {
            return Err(corrupted("图片占位符格式非法"));
        }
        if !placeholders.insert(image.placeholder.as_str()) {
            return Err(corrupted("图片占位符重复"));
        }
        if !is_valid_image_header(&image.header) {
            return Err(corrupted("图片 data URL 头格式非法"));
        }
        let Some(encoding) = ImageEncoding::parse(&image.encoding) else {
            return Err(corrupted("图片编码方式未知"));
        };
        if encoding == ImageEncoding::Raw
            && !image
                .header
                .to_ascii_lowercase()
                .starts_with("data:image/svg+xml")
        {
            return Err(corrupted("非 base64 图片类型非法"));
        }
    }
    Ok(())
}

fn restore_body(
    body: &str,
    placeholders: &HashMap<String, String>,
) -> Result<String, String> {
    let mut restored = String::new();
    let mut cursor = 0usize;
    let mut seen: HashSet<String> = HashSet::new();
    {
        let mut on_value = |start: usize, end: usize, decoded: &str| -> Result<(), String> {
            if let Some(data_url) = placeholders.get(decoded) {
                restored.push_str(&body[cursor..start]);
                let token = serde_json::to_string(data_url)
                    .map_err(|err| format!("还原图片 data URL 失败：{err}"))?;
                restored.push_str(&token);
                cursor = end;
                seen.insert(decoded.to_string());
            }
            Ok(())
        };
        scan_document(body, &mut on_value)?;
    }
    restored.push_str(&body[cursor..]);
    if seen.len() != placeholders.len() {
        return Err("图片占位符缺失".into());
    }
    Ok(restored)
}

fn read_locked(root: &Path, key: &str) -> Result<Option<String>, String> {
    let key_hash = sha256_hex(key.as_bytes());
    let key_dir = key_dir_for(root, &key_hash);
    let manifest_path = key_dir.join(MANIFEST_FILE);
    let raw_manifest = match fs::read(&manifest_path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(format!(
                "读取幻灯片缓存清单失败：{err}。请检查磁盘权限，或删除该草稿缓存后重试。"
            ));
        }
    };
    let text = String::from_utf8(raw_manifest)
        .map_err(|_| corrupted("清单文件不是有效 UTF-8"))?;
    let manifest: Manifest = serde_json::from_str(&text)
        .map_err(|err| corrupted(&format!("清单 JSON 无法解析：{err}")))?;
    validate_manifest(&manifest, key)?;
    serde_json::from_str::<serde::de::IgnoredAny>(&manifest.body)
        .map_err(|err| corrupted(&format!("清单正文 JSON 无法解析：{err}")))?;

    let images_dir = key_dir.join(IMAGES_DIR);
    let mut placeholders: HashMap<String, String> = HashMap::new();
    for image in &manifest.images {
        let encoding = ImageEncoding::parse(&image.encoding)
            .ok_or_else(|| corrupted("图片编码方式未知"))?;
        let path = image_path(&images_dir, &image.hash);
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                return Err(corrupted("缺少图片文件"));
            }
            Err(err) => {
                return Err(format!(
                    "读取幻灯片缓存图片失败：{err}。请检查磁盘权限后重试。"
                ));
            }
        };
        if sha256_hex(&bytes) != image.hash {
            return Err(corrupted("图片文件校验值不匹配"));
        }
        let data_url = match encoding {
            ImageEncoding::Base64 => format!("{},{}", image.header, STANDARD.encode(&bytes)),
            ImageEncoding::Raw => {
                let payload = std::str::from_utf8(&bytes)
                    .map_err(|_| corrupted("SVG 图片内容不是有效 UTF-8"))?;
                format!("{},{}", image.header, payload)
            }
        };
        placeholders.insert(image.placeholder.clone(), data_url);
    }
    let restored = restore_body(&manifest.body, &placeholders)
        .map_err(|err| corrupted(&format!("还原正文失败：{err}")))?;
    Ok(Some(restored))
}

fn remove_locked(root: &Path, key: &str) -> Result<(), String> {
    let key_hash = sha256_hex(key.as_bytes());
    let key_dir = key_dir_for(root, &key_hash);
    match fs::remove_dir_all(&key_dir) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!(
            "删除幻灯片缓存失败：{err}。请关闭占用该缓存文件的程序或检查磁盘权限后重试。"
        )),
    }
}

fn write_at(root: &Path, key: &str, value: &str) -> Result<(), String> {
    validate_key(key)?;
    let _guard = lock_io()?;
    write_locked(root, key, value)
}

fn read_at(root: &Path, key: &str) -> Result<Option<String>, String> {
    validate_key(key)?;
    let _guard = lock_io()?;
    read_locked(root, key)
}

fn remove_at(root: &Path, key: &str) -> Result<(), String> {
    validate_key(key)?;
    let _guard = lock_io()?;
    remove_locked(root, key)
}

/// 写入/覆盖一条幻灯片草稿缓存；value 为 JSON 字符串。返回成功即清单已原子落盘。
#[tauri::command]
pub async fn slide_cache_write(key: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = cache_root()?;
        write_at(&root, &key, &value)
    })
    .await
    .map_err(|_| "幻灯片缓存写入任务异常中止，请重试。".to_string())?
}

/// 读取一条幻灯片草稿缓存；不存在返回 null，清单/图片损坏返回中文错误。
#[tauri::command]
pub async fn slide_cache_read(key: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = cache_root()?;
        read_at(&root, &key)
    })
    .await
    .map_err(|_| "幻灯片缓存读取任务异常中止，请重试。".to_string())?
}

/// 删除一条幻灯片草稿缓存（包括清单与图片）；不存在时幂等成功。
#[tauri::command]
pub async fn slide_cache_remove(key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = cache_root()?;
        remove_at(&root, &key)
    })
    .await
    .map_err(|_| "幻灯片缓存删除任务异常中止，请重试。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct TestRoot {
        path: PathBuf,
    }

    impl TestRoot {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "lightr-slide-cache-test-{tag}-{}",
                Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&path).expect("创建隔离测试目录失败");
            Self { path }
        }
    }

    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    const DRAFT_KEY: &str = "lightr.office.slideDraft.v2.doc-1";
    const CREATE_KEY: &str = "office:slide-creation:v1:office-slide-doc-1";

    fn png_data_url() -> (String, Vec<u8>) {
        let bytes = vec![137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5, 6, 7, 8];
        let url = format!("data:image/png;base64,{}", STANDARD.encode(&bytes));
        (url, bytes)
    }

    fn raw_svg_data_url() -> (&'static str, &'static str) {
        let url = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E";
        let payload = "%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E";
        (url, payload)
    }

    fn base64_svg_data_url() -> (String, Vec<u8>) {
        let bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"1\" height=\"1\"/></svg>".to_vec();
        let url = format!("data:image/svg+xml;base64,{}", STANDARD.encode(&bytes));
        (url, bytes)
    }

    fn collect_files(dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_dir() {
                collect_files(&path, out);
            } else if file_type.is_file() {
                out.push(path);
            }
        }
    }

    fn image_files(root: &Path, key: &str) -> Vec<PathBuf> {
        let dir = key_dir_for(root, &sha256_hex(key.as_bytes())).join(IMAGES_DIR);
        let mut out = Vec::new();
        collect_files(&dir, &mut out);
        out.sort();
        out
    }

    fn read_manifest(root: &Path, key: &str) -> Manifest {
        let path = key_dir_for(root, &sha256_hex(key.as_bytes())).join(MANIFEST_FILE);
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn rejects_invalid_keys_and_hashes_key_directories() {
        let root = TestRoot::new("keys");
        for bad in [
            "",
            "lightr.office.docDraft.v2.x",
            "lightr.office.slideDraft.v2.",
            "office:slide-creation:v1:",
            "lightr.office.slideDraft.v2.../../escape",
            "lightr.office.slideDraft.v2.a\\b",
            "office:slide-creation:v1:office-slide-a/b",
            "lightr.office.slideDraft.v2.bad\u{0}key",
        ] {
            assert!(validate_key(bad).is_err(), "应拒绝 key: {bad:?}");
            assert!(write_at(&root.path, bad, "{}").is_err());
            assert!(read_at(&root.path, bad).is_err());
            assert!(remove_at(&root.path, bad).is_err());
        }

        validate_key(DRAFT_KEY).unwrap();
        validate_key(CREATE_KEY).unwrap();
        write_at(&root.path, DRAFT_KEY, "{\"slides\":[]}").unwrap();

        let key_hash = sha256_hex(DRAFT_KEY.as_bytes());
        let key_dir = key_dir_for(&root.path, &key_hash);
        assert!(key_dir.join(MANIFEST_FILE).is_file());
        let relative = key_dir.strip_prefix(&root.path).unwrap();
        for component in relative.components() {
            let name = component.as_os_str().to_string_lossy();
            assert!(name.bytes().all(|b| b.is_ascii_hexdigit()));
            assert!(!name.contains("slideDraft"));
        }
        assert_eq!(
            read_at(&root.path, DRAFT_KEY).unwrap().as_deref(),
            Some("{\"slides\":[]}")
        );

        write_at(&root.path, CREATE_KEY, "null").unwrap();
        assert_eq!(
            read_at(&root.path, CREATE_KEY).unwrap().as_deref(),
            Some("null")
        );
    }

    #[test]
    fn roundtrip_splits_data_urls_dedupes_and_preserves_user_text() {
        let root = TestRoot::new("roundtrip");
        let (png, png_bytes) = png_data_url();
        let (svg_raw, svg_payload) = raw_svg_data_url();
        let (svg_b64, svg_b64_bytes) = base64_svg_data_url();
        let user_prose = format!("这里只是说明文字，提到 {png} 但不在图片字段里。");
        let invalid_like = "data:image/png;base64,这不是有效的 base64 内容";
        let value = format!(
            "{{\n  \"slides\": [\n    {{\"image\":\"{png}\",\"thumbnail\":\"{png}\"}},\n    {{\"svg\":\"{svg_raw}\",\"notes\":{notes}}},\n    {{\"text\":{text},\"inline\":{inline}}}\n  ],\n  \"meta\":{{\"title\":\"测试草稿\"}}\n}}",
            notes = serde_json::to_string(&user_prose).unwrap(),
            text = serde_json::to_string(invalid_like).unwrap(),
            inline = serde_json::to_string(&svg_b64).unwrap(),
        );

        write_at(&root.path, DRAFT_KEY, &value).unwrap();
        let restored = read_at(&root.path, DRAFT_KEY).unwrap().unwrap();
        assert_eq!(restored, value, "读取必须逐字节还原原始 JSON");

        let manifest = read_manifest(&root.path, DRAFT_KEY);
        assert_eq!(manifest.key, DRAFT_KEY);
        assert_eq!(manifest.images.len(), 3, "重复 PNG 只保留一条引用记录");
        let png_payload = png.split_once(',').unwrap().1;
        assert_eq!(
            manifest.body.matches(png_payload).count(),
            1,
            "PNG payload 只应作为 notes 用户文本出现恰好一次"
        );
        assert!(
            manifest.body.contains(&user_prose),
            "notes 用户文本必须完整保留"
        );
        let body_json: serde_json::Value = serde_json::from_str(&manifest.body).unwrap();
        let first_slide = &body_json["slides"][0];
        assert!(!first_slide["image"]
            .as_str()
            .unwrap()
            .contains(png_payload));
        assert!(!first_slide["thumbnail"]
            .as_str()
            .unwrap()
            .contains(png_payload));
        assert!(!manifest.body.contains(svg_payload));
        assert!(!manifest.body.contains(svg_b64.split_once(',').unwrap().1));
        assert!(manifest.body.contains("测试草稿"));
        assert!(manifest.body.contains("这里只是说明文字"));
        assert!(manifest.body.contains("这不是有效的 base64 内容"));

        let files = image_files(&root.path, DRAFT_KEY);
        assert_eq!(files.len(), 3, "内容相同只存一个图片文件");
        let mut found_png = false;
        let mut found_raw_svg = false;
        let mut found_b64_svg = false;
        for file in files {
            let content = fs::read(file).unwrap();
            if content == png_bytes {
                found_png = true;
            } else if content == svg_payload.as_bytes() {
                found_raw_svg = true;
            } else if content == svg_b64_bytes {
                found_b64_svg = true;
            }
        }
        assert!(found_png && found_raw_svg && found_b64_svg);

        // 无图片的纯文本草稿也能正常往返。
        let plain = json!({"slides": [{"title": "纯文本"}], "design": null}).to_string();
        write_at(&root.path, CREATE_KEY, &plain).unwrap();
        assert_eq!(
            read_at(&root.path, CREATE_KEY).unwrap().as_deref(),
            Some(plain.as_str())
        );
    }

    #[test]
    fn large_image_over_5mb_persists_to_disk_and_reopens() {
        let root = TestRoot::new("large-image");
        let mut big_bytes = vec![137, 80, 78, 71, 13, 10, 26, 10];
        big_bytes.extend((0..5 * 1024 * 1024 + 4096).map(|i| (i % 251) as u8));
        assert!(big_bytes.len() > 5 * 1024 * 1024);

        let big_url = format!("data:image/png;base64,{}", STANDARD.encode(&big_bytes));
        let big_payload = big_url.split_once(',').unwrap().1;
        let value = format!("{{\"image\":\"{big_url}\",\"notes\":\"大图持久化验证\"}}");

        write_at(&root.path, DRAFT_KEY, &value).unwrap();

        let manifest = read_manifest(&root.path, DRAFT_KEY);
        assert_eq!(manifest.images.len(), 1);
        assert!(
            !manifest.body.contains(big_payload),
            "超过 5MB 的图片 payload 不得写入清单正文"
        );
        assert_eq!(manifest.images[0].hash, sha256_hex(&big_bytes));

        let files = image_files(&root.path, DRAFT_KEY);
        assert_eq!(files.len(), 1);
        let on_disk = fs::metadata(&files[0]).unwrap();
        assert!(on_disk.len() > 5 * 1024 * 1024);
        assert_eq!(fs::read(&files[0]).unwrap(), big_bytes);

        // 重新从磁盘读取清单与图片，逐字节还原原始草稿。
        let reopened_manifest = read_manifest(&root.path, DRAFT_KEY);
        assert_eq!(reopened_manifest.images.len(), 1);
        assert_eq!(
            read_at(&root.path, DRAFT_KEY).unwrap().as_deref(),
            Some(value.as_str())
        );
    }

    #[test]
    fn write_cleans_unreferenced_images_and_failed_write_keeps_previous_cache() {
        let root = TestRoot::new("cleanup");
        let (png, png_bytes) = png_data_url();
        let (svg_raw, _) = raw_svg_data_url();

        let first = format!("{{\"a\":\"{png}\",\"b\":\"{svg_raw}\"}}");
        write_at(&root.path, DRAFT_KEY, &first).unwrap();
        assert_eq!(image_files(&root.path, DRAFT_KEY).len(), 2);

        // 注入一个无引用的孤儿图片文件，成功写入后应被清理。
        let key_dir = key_dir_for(&root.path, &sha256_hex(DRAFT_KEY.as_bytes()));
        let images_dir = key_dir.join(IMAGES_DIR);
        let orphan = images_dir.join("00").join("0".repeat(64));
        fs::create_dir_all(orphan.parent().unwrap()).unwrap();
        fs::write(&orphan, b"orphan").unwrap();
        assert!(orphan.is_file());

        let second = format!("{{\"a\":\"{png}\"}}");
        write_at(&root.path, DRAFT_KEY, &second).unwrap();
        let files = image_files(&root.path, DRAFT_KEY);
        assert_eq!(files.len(), 1);
        assert!(!orphan.exists());
        let manifest = read_manifest(&root.path, DRAFT_KEY);
        assert_eq!(manifest.images.len(), 1);
        assert_eq!(manifest.images[0].hash, sha256_hex(&png_bytes));
        assert_eq!(fs::read(&files[0]).unwrap(), png_bytes);

        // 坏 JSON 写入失败，不得破坏上一版清单和图片。
        assert!(write_at(&root.path, DRAFT_KEY, "{ broken").is_err());
        assert_eq!(
            read_at(&root.path, DRAFT_KEY).unwrap().as_deref(),
            Some(second.as_str())
        );
        assert_eq!(image_files(&root.path, DRAFT_KEY).len(), 1);
        assert_eq!(read_manifest(&root.path, DRAFT_KEY).images.len(), 1);

        // 写入成功后不应残留临时文件。
        let mut all_files = Vec::new();
        collect_files(&key_dir, &mut all_files);
        assert!(
            all_files
                .iter()
                .all(|path| !path.to_string_lossy().contains(".tmp")),
            "残留临时文件: {all_files:?}"
        );
    }

    #[test]
    fn read_distinguishes_missing_from_corrupted_and_remove_is_idempotent() {
        let root = TestRoot::new("errors");
        assert_eq!(read_at(&root.path, DRAFT_KEY).unwrap(), None);

        let (png, _) = png_data_url();
        let value = format!("{{\"image\":\"{png}\"}}");
        write_at(&root.path, DRAFT_KEY, &value).unwrap();
        write_at(&root.path, CREATE_KEY, "{\"other\":true}").unwrap();

        let key_dir = key_dir_for(&root.path, &sha256_hex(DRAFT_KEY.as_bytes()));
        let manifest_path = key_dir.join(MANIFEST_FILE);
        let original_manifest = fs::read_to_string(&manifest_path).unwrap();

        fs::write(&manifest_path, "{ not json").unwrap();
        let err = read_at(&root.path, DRAFT_KEY).unwrap_err();
        assert!(err.contains("损坏"), "{err}");
        assert!(err.contains("重新保存"), "{err}");

        fs::write(&manifest_path, &original_manifest).unwrap();
        let files = image_files(&root.path, DRAFT_KEY);
        assert_eq!(files.len(), 1);
        let image_path = files[0].clone();
        let image_bytes = fs::read(&image_path).unwrap();
        fs::remove_file(&image_path).unwrap();
        let err = read_at(&root.path, DRAFT_KEY).unwrap_err();
        assert!(err.contains("缺少图片文件"), "{err}");
        assert!(err.contains("重新保存"), "{err}");

        fs::write(&image_path, b"corrupted bytes").unwrap();
        let err = read_at(&root.path, DRAFT_KEY).unwrap_err();
        assert!(err.contains("校验值不匹配"), "{err}");
        assert!(err.contains("重新保存"), "{err}");

        fs::write(&image_path, &image_bytes).unwrap();
        assert_eq!(
            read_at(&root.path, DRAFT_KEY).unwrap().as_deref(),
            Some(value.as_str())
        );

        remove_at(&root.path, DRAFT_KEY).unwrap();
        assert_eq!(read_at(&root.path, DRAFT_KEY).unwrap(), None);
        remove_at(&root.path, DRAFT_KEY).unwrap();
        assert!(!key_dir.exists());
        // 删除一个 key 不影响另一个 key。
        assert_eq!(
            read_at(&root.path, CREATE_KEY).unwrap().as_deref(),
            Some("{\"other\":true}")
        );
    }
}
