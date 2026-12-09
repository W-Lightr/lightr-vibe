// 原始文件文本提取：PDF（文本层）与纯文本。
//
// 背景：不少模型不支持 PDF 输入（read 会报 `this model does not support pdf input`）。
// 加工会话通过 `kb_read_source` 调到这里，由宿主提取文本，模型只读文本。
// 扫描件/图片没有文本层，当前不内置 OCR，明确返回错误让 agent 建元信息页。

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use super::store;

#[derive(Debug, Clone)]
pub(crate) struct ExtractedText {
    pub text: String,
    pub pages: usize,
}

struct Cached {
    mtime_ms: u64,
    text: String,
    pages: usize,
}

static CACHE: OnceLock<Mutex<HashMap<PathBuf, Cached>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<PathBuf, Cached>> {
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn mtime_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// 提取 `raws/<source_path>` 的文本。PDF 走文本层；纯文本直接读。
pub(crate) fn extract_text(root: &Path, source_path: &str) -> Result<ExtractedText, String> {
    let path = store::resolve_in_raws(root, source_path)?;
    if !path.is_file() {
        return Err(format!("原始文件不存在: {source_path}"));
    }
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if extension == "pdf" {
        return extract_pdf(&path);
    }
    if matches!(extension.as_str(), "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx") {
        return Err(format!(
            "暂不支持 Office 文本提取（{source_path}）；请建一页只记录元信息的 wiki 页，或先转换为 PDF/文本"
        ));
    }
    if matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp" | "tif" | "tiff" | "heic"
    ) {
        return Err(format!(
            "图片/扫描件需要 OCR，当前版本不支持（{source_path}）；请建一页只记录元信息的 wiki 页"
        ));
    }

    match fs::read_to_string(&path) {
        Ok(text) => {
            let pages = 1;
            Ok(ExtractedText { text, pages })
        }
        Err(error) => Err(format!(
            "无法按文本读取 {source_path}: {error}；若为二进制格式，请建元信息页"
        )),
    }
}

fn extract_pdf(path: &Path) -> Result<ExtractedText, String> {
    let mtime = mtime_ms(path);
    {
        let guard = cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(cached) = guard.get(path) {
            if cached.mtime_ms == mtime {
                return Ok(ExtractedText {
                    text: cached.text.clone(),
                    pages: cached.pages,
                });
            }
        }
    }

    // pdf-extract 对损坏文件可能 panic；隔离掉，避免拖垮整个加工会话。
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        pdf_extract::extract_text_by_pages(path)
    }));
    let pages = match result {
        Ok(Ok(pages)) => pages,
        Ok(Err(error)) => {
            return Err(format!(
                "PDF 解析失败（{}）: {error}；请建一页只记录元信息的 wiki 页",
                path.display()
            ))
        }
        Err(_) => {
            return Err(format!(
                "PDF 解析崩溃（{}）；请建一页只记录元信息的 wiki 页",
                path.display()
            ))
        }
    };

    let page_count = pages.len();
    let non_empty = pages.iter().any(|page| !page.trim().is_empty());
    if !non_empty {
        return Err(format!(
            "PDF 没有可提取的文本层（可能是扫描件）: {}；当前版本不支持 OCR，请建一页只记录元信息的 wiki 页",
            path.display()
        ));
    }

    let text = if page_count <= 1 {
        pages.first().cloned().unwrap_or_default()
    } else {
        pages
            .iter()
            .enumerate()
            .map(|(index, page)| format!("\n\n--- 第 {} 页 ---\n\n{}", index + 1, page.trim()))
            .collect::<String>()
    };

    let mut guard = cache().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.insert(
        path.to_path_buf(),
        Cached {
            mtime_ms: mtime,
            text: text.clone(),
            pages: page_count,
        },
    );
    Ok(ExtractedText {
        text,
        pages: page_count,
    })
}

/// 按字符切一段文本；返回 `(片段, 总字符数, 是否有更多)`。
pub(crate) fn slice(text: &str, offset: usize, length: usize) -> (String, usize, bool) {
    let total = text.chars().count();
    let start = offset.min(total);
    let take = length.max(1);
    let chunk: String = text.chars().skip(start).take(take).collect();
    let next = start + chunk.chars().count();
    (chunk, total, next < total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge::domain::DEFAULT_KB;

    fn tmp_root(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("lightr-kb-extract-{tag}-{nanos}"));
        fs::create_dir_all(store::raws_dir(&root).join(DEFAULT_KB)).unwrap();
        root
    }

    #[test]
    fn reads_plain_text_inside_raws() {
        let root = tmp_root("text");
        let path = store::raws_dir(&root).join(DEFAULT_KB).join("a.md");
        fs::write(&path, "你好 world").unwrap();
        let extracted = extract_text(&root, "default_kb/a.md").unwrap();
        assert_eq!(extracted.text, "你好 world");
        assert_eq!(extracted.pages, 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_traversal() {
        let root = tmp_root("escape");
        assert!(extract_text(&root, "../secret.txt").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn slice_uses_character_offsets() {
        let text = "一二三四五六";
        let (chunk, total, more) = slice(text, 2, 3);
        assert_eq!(chunk, "三四五");
        assert_eq!(total, 6);
        assert!(more);
        let (chunk, _, more) = slice(text, 5, 10);
        assert_eq!(chunk, "六");
        assert!(!more);
    }
}
