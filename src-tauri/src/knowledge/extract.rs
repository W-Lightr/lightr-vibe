// 原始文件文本提取：PDF（文本层，pdf-inspector）、Office（anydoc）与纯文本。
//
// 背景：不少模型不支持 PDF 输入（read 会报 `this model does not support pdf input`）。
// 加工会话通过 `kb_read_source` 调到这里，由宿主提取文本，模型只读文本。
// 扫描件/图片没有文本层，当前不内置 OCR；逐页标出缺文本的页，整篇都没有文本时
// 明确报错，让 agent 建元信息页。

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use super::store;

#[derive(Debug, Clone)]
pub(crate) struct ExtractedText {
    pub text: String,
    /// PDF 页数；其他格式为 None（不适用）。
    pub pages: Option<usize>,
}

/// 交给 anydoc 转 Markdown 的 Office / OpenDocument / RTF / EPUB / CSV 扩展名。
/// PDF 走 pdf-inspector（逐页 Markdown + 缺文本页标记）；纯文本仍直接读。
const ANYDOC_EXTENSIONS: &[&str] = &[
    "doc", "docx", "docm", "dot", "dotx", "dotm", "ppt", "pptx", "pptm", "pps", "ppsx", "ppsm",
    "pot", "potx", "potm", "xls", "xlsx", "xlsm", "xlsb", "odt", "ods", "odp", "rtf", "epub",
    "csv",
];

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

/// 该扩展名是否交给 anydoc 处理（供加工提示词判断）。
pub(crate) fn is_anydoc_extension(extension: &str) -> bool {
    ANYDOC_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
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
    if ANYDOC_EXTENSIONS.contains(&extension.as_str()) {
        return extract_with_anydoc(&path);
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
        Ok(text) => Ok(ExtractedText {
            text,
            pages: None,
        }),
        Err(error) => Err(format!(
            "无法按文本读取 {source_path}: {error}；若为二进制格式，请建元信息页"
        )),
    }
}

/// Office / OpenDocument / RTF / EPUB / CSV → Markdown（anydoc，纯 Rust）。
fn extract_with_anydoc(path: &Path) -> Result<ExtractedText, String> {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        anydoc::to_markdown(path)
    }));
    let markdown = match result {
        Ok(Ok(markdown)) => markdown,
        Ok(Err(error)) => return Err(describe_anydoc_error(path, error)),
        Err(_) => {
            return Err(format!(
                "文档解析崩溃（{}）；请建一页只记录元信息的 wiki 页",
                path.display()
            ))
        }
    };
    if markdown.trim().is_empty() {
        return Err(format!(
            "文档没有可提取的文本内容（{}）；请建一页只记录元信息的 wiki 页",
            path.display()
        ));
    }
    Ok(ExtractedText {
        text: markdown,
        pages: None,
    })
}

fn describe_anydoc_error(path: &Path, error: anydoc::ConvertError) -> String {
    let name = path.display();
    match error {
        anydoc::ConvertError::NeedsOcr { pages, page_count } => format!(
            "PDF 有 {} 页需要 OCR（共 {} 页），当前版本不支持 OCR（{name}）；请建一页只记录元信息的 wiki 页",
            pages.len(),
            page_count
        ),
        anydoc::ConvertError::Encrypted => {
            format!("文档已加密/受密码保护（{name}）；请建一页只记录元信息的 wiki 页")
        }
        anydoc::ConvertError::Unsupported(what) => {
            format!("暂不支持该格式（{name}: {what}）；请建一页只记录元信息的 wiki 页")
        }
        anydoc::ConvertError::Malformed { part, detail } => format!(
            "文档结构损坏{}（{name}）: {detail}；请建一页只记录元信息的 wiki 页",
            part.map(|part| format!("（{part}）")).unwrap_or_default()
        ),
        anydoc::ConvertError::ResourceLimit { limit, detail } => format!(
            "文档超出安全限制（{name}: {limit}: {detail}）；请建一页只记录元信息的 wiki 页"
        ),
        anydoc::ConvertError::MissingPart { part } => format!(
            "文档缺少必要部件（{name}: {part}）；请建一页只记录元信息的 wiki 页"
        ),
        anydoc::ConvertError::Io(error) => format!("读取文档失败（{name}）: {error}"),
        other => format!("文档解析失败（{name}）: {other}；请建一页只记录元信息的 wiki 页"),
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
                    pages: Some(cached.pages),
                });
            }
        }
    }

    let bytes = fs::read(path)
        .map_err(|error| format!("读取 PDF 失败（{}）: {error}", path.display()))?;

    // pdf-inspector 对损坏文件可能 panic；隔离掉，避免拖垮整个加工会话。
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        pdf_inspector::extract_pages_markdown_mem(&bytes, None)
    }));
    let extraction = match result {
        Ok(Ok(extraction)) => extraction,
        Ok(Err(error)) => return Err(describe_pdf_error(path, error)),
        Err(_) => {
            return Err(format!(
                "PDF 解析崩溃（{}）；请建一页只记录元信息的 wiki 页",
                path.display()
            ))
        }
    };

    let page_count = extraction.pages.len();
    let (mut text, ocr_pages) = merge_pages(&extraction.pages);

    if text.trim().is_empty() {
        return Err(describe_pdf_without_text(path, page_count, &ocr_pages));
    }
    if !ocr_pages.is_empty() {
        text.push_str(&format!(
            "\n\n[注意：第 {} 页为扫描件/图片或文本不可靠，本页内容可能缺失或乱码；如需原文请先 OCR]",
            join_page_numbers(&ocr_pages)
        ));
    }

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
        pages: Some(page_count),
    })
}

/// 逐页 Markdown 合并成带页标记的全文；返回 `(全文, 需要 OCR 的页码)`。
///
/// 没有正文的页（扫描页/空白页）不写页标记，但页码仍按原 PDF 计数，避免后续
/// “第 N 页”错位；这些页统一在全文末尾提示。
fn merge_pages(pages: &[pdf_inspector::PageMarkdown]) -> (String, Vec<usize>) {
    let multi_page = pages.len() > 1;
    let mut text = String::new();
    for page in pages {
        let body = page.markdown.trim();
        if body.is_empty() {
            continue;
        }
        if multi_page {
            text.push_str(&format!("\n\n--- 第 {} 页 ---\n\n", page.page + 1));
        }
        text.push_str(body);
    }
    let ocr_pages = pages
        .iter()
        .filter(|page| page.needs_ocr)
        .map(|page| page.page as usize + 1)
        .collect();
    (text, ocr_pages)
}

/// 页码列举：超过 20 页时只列前 20 个，避免错误信息过长。
fn join_page_numbers(pages: &[usize]) -> String {
    const LIMIT: usize = 20;
    let mut listing: String = pages
        .iter()
        .take(LIMIT)
        .map(|page| page.to_string())
        .collect::<Vec<_>>()
        .join("、");
    if pages.len() > LIMIT {
        listing.push_str(&format!(" 等 {} 页", pages.len()));
    }
    listing
}

fn describe_pdf_without_text(path: &Path, page_count: usize, ocr_pages: &[usize]) -> String {
    let name = path.display();
    if ocr_pages.is_empty() {
        format!(
            "PDF 没有可提取的文本层（{name}，共 {page_count} 页）；请建一页只记录元信息的 wiki 页"
        )
    } else {
        format!(
            "PDF 没有可提取的文本层，{page_count} 页中第 {} 页需要 OCR（{name}）；当前版本不支持 OCR，请建一页只记录元信息的 wiki 页",
            join_page_numbers(ocr_pages)
        )
    }
}

fn describe_pdf_error(path: &Path, error: pdf_inspector::PdfError) -> String {
    let name = path.display();
    match error {
        pdf_inspector::PdfError::Encrypted => {
            format!("PDF 已加密/受密码保护（{name}）；请建一页只记录元信息的 wiki 页")
        }
        pdf_inspector::PdfError::NotAPdf(detail) => {
            format!("不是有效的 PDF（{name}: {detail}）；请建一页只记录元信息的 wiki 页")
        }
        pdf_inspector::PdfError::InvalidStructure => {
            format!("PDF 结构损坏（{name}）；请建一页只记录元信息的 wiki 页")
        }
        pdf_inspector::PdfError::Parse(detail) => {
            format!("PDF 解析失败（{name}）: {detail}；请建一页只记录元信息的 wiki 页")
        }
        pdf_inspector::PdfError::Io(error) => format!("读取 PDF 失败（{name}）: {error}"),
    }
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
        assert_eq!(extracted.pages, None);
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

    fn page(number: u32, body: &str, needs_ocr: bool) -> pdf_inspector::PageMarkdown {
        pdf_inspector::PageMarkdown {
            page: number,
            markdown: body.to_string(),
            needs_ocr,
            ocr_reason: None,
        }
    }

    #[test]
    fn merge_pages_keeps_page_numbers_and_lists_ocr_pages() {
        let pages = vec![
            page(0, "# 第一页\n", false),
            page(1, "", true),
            page(2, "第三页", true),
        ];
        let (text, ocr_pages) = merge_pages(&pages);
        assert!(text.contains("--- 第 1 页 ---"), "actual: {text}");
        assert!(!text.contains("--- 第 2 页 ---"), "actual: {text}");
        assert!(text.contains("--- 第 3 页 ---"), "actual: {text}");
        assert!(text.contains("第三页"), "actual: {text}");
        assert_eq!(ocr_pages, vec![2, 3]);
    }

    #[test]
    fn merge_pages_single_page_has_no_page_marker() {
        let (text, ocr_pages) = merge_pages(&[page(0, "只有一页", false)]);
        assert_eq!(text, "只有一页");
        assert!(ocr_pages.is_empty());
    }

    #[test]
    fn join_page_numbers_caps_long_lists() {
        let pages: Vec<usize> = (1..=25).collect();
        let listing = join_page_numbers(&pages);
        assert!(listing.starts_with("1、2、3"));
        assert!(listing.ends_with("等 25 页"), "actual: {listing}");
        assert_eq!(join_page_numbers(&[2, 3]), "2、3");
    }
}
