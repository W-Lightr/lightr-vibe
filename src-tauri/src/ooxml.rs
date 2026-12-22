//! 完整 OOXML 模型（第一阶段）：docx 包检查 + 字体补丁。
//!
//! 设计（与 `.trellis/tasks` 的 OOXML 规划一致）：
//! - **真相源是原 docx 包**：只改目标 XML part，其余 part 原样复制（不重新生成文档）。
//! - 检查（inspect）：解析 `word/document.xml` 的顶层块与 `word/styles.xml` 的样式链，
//!   给出每块当前“生效字体/字号”（直接格式 → 样式 → docDefaults）。
//! - 补丁（patch）：`set_style_font` 改样式定义（全部同类标题生效）；
//!   `set_paragraph_font` 改单段直接格式；两者都会清掉 `*Theme` 主题字体属性，
//!   否则 Word 会用主题字体覆盖显式字体（这是“改了不生效”的常见原因）。
//!
//! 这一阶段只覆盖字体/字号；表格、图片、页眉页脚、批注等 part 已经能“原样保留”，
//! 后续阶段再逐步开放编辑。

use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read, Write};

use base64::Engine;
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const DOCUMENT_PART: &str = "word/document.xml";
const STYLES_PART: &str = "word/styles.xml";

// ---------- 公共结果形状 ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocBlock {
    pub index: usize,
    /// paragraph | heading | table | other
    pub kind: String,
    pub style_id: Option<String>,
    pub text: String,
    pub font: Option<String>,
    pub size_pt: Option<f32>,
    pub bold: bool,
    pub heading_level: Option<u8>,
    /// 表格块：行数/列数；是否含合并单元格（合并表格暂不支持结构补丁）
    pub rows: Option<usize>,
    pub cols: Option<usize>,
    pub merged: bool,
    /// 表格块：单元格文本矩阵（与行列一一对应），供 UI 选择要改的格子、也用作编辑器补丁基线
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cells: Option<Vec<Vec<String>>>,
    /// 表格块：单元格底纹（RRGGBB 大写，无则 null），用于斑马纹等补丁
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell_fills: Option<Vec<Vec<Option<String>>>>,
    /// 段落布局（直接格式 → 样式链 → docDefaults 解析后的结果），用于贴近 Word 分页
    #[serde(skip_serializing_if = "Option::is_none")]
    pub word_line: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub word_line_rule: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_before: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_after: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_line_chars: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_line_twips: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_next: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_break_before: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub widow_control: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StyleInfo {
    pub id: String,
    pub name: Option<String>,
    pub based_on: Option<String>,
    pub font: Option<String>,
    pub size_pt: Option<f32>,
    /// 样式里是否带 asciiTheme/eastAsiaTheme（Word 主题字体会覆盖显式字体）
    pub theme_font: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PartParagraph {
    /// part 名，例如 word/header1.xml
    pub part: String,
    /// 该 part 根元素下第几个块（与 set_part_text 的 index 一致）
    pub index: usize,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteParagraph {
    /// footnote | endnote
    pub kind: String,
    /// Word 的脚注 id（正文里 w:footnoteReference 的 w:id）
    pub id: String,
    /// 该脚注内第几段
    pub index: usize,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommentParagraph {
    pub id: String,
    pub author: Option<String>,
    pub index: usize,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImagePart {
    /// part 名，例如 word/media/image1.png
    pub part: String,
    pub size: usize,
    /// 小写扩展名（png/jpeg/emf…）
    pub extension: String,
    /// 正文里是否还有 drawing 引用它（删除图片后媒介文件会留下，标记为未引用）
    pub used: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InspectResult {
    pub blocks: Vec<DocBlock>,
    pub styles: Vec<StyleInfo>,
    pub default_font: Option<String>,
    pub default_size_pt: Option<f32>,
    pub has_header: bool,
    pub has_footer: bool,
    pub comments: usize,
    pub revisions: usize,
    pub sections: usize,
    /// 页眉/页脚里的顶层段落（可直接改文字，其它内容原样保留）
    pub header_paragraphs: Vec<PartParagraph>,
    pub footer_paragraphs: Vec<PartParagraph>,
    /// 脚注/尾注段落（只列正文实际引用的脚注，跳过 -1/0 分隔符）
    pub notes: Vec<NoteParagraph>,
    /// 批注段落（word/comments.xml）
    pub comment_paragraphs: Vec<CommentParagraph>,
    /// 包内图片（word/media/*），可直接整体替换
    pub images: Vec<ImagePart>,
    /// docProps/app.xml 里 Word 保存时记录的页数（用于校验我们的分页）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_pages: Option<u32>,
    /// 解析时跳过的 part（原样保留，不在本阶段编辑）
    pub preserved_parts: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PatchReport {
    pub output_path: String,
    pub changed_parts: Vec<String>,
    pub summaries: Vec<String>,
}

// ---------- 样式模型 ----------

#[derive(Debug, Clone, Default)]
struct ParaSpacing {
    line: Option<i64>,
    line_rule: Option<String>,
    before: Option<i64>,
    after: Option<i64>,
    first_line_chars: Option<i64>,
    first_line: Option<i64>,
    keep_next: Option<bool>,
    page_break_before: Option<bool>,
    widow_control: Option<bool>,
}

impl ParaSpacing {
    /// 只补齐当前缺失的字段（直接格式 > 样式 > docDefaults）。
    fn fill_from(&mut self, other: &ParaSpacing) {
        if self.line.is_none() {
            self.line = other.line;
        }
        if self.line_rule.is_none() {
            self.line_rule = other.line_rule.clone();
        }
        if self.before.is_none() {
            self.before = other.before;
        }
        if self.after.is_none() {
            self.after = other.after;
        }
        if self.first_line_chars.is_none() {
            self.first_line_chars = other.first_line_chars;
        }
        if self.first_line.is_none() {
            self.first_line = other.first_line;
        }
        if self.keep_next.is_none() {
            self.keep_next = other.keep_next;
        }
        if self.page_break_before.is_none() {
            self.page_break_before = other.page_break_before;
        }
        if self.widow_control.is_none() {
            self.widow_control = other.widow_control;
        }
    }
}

/// 读取 `w:spacing` 的 line/lineRule/before/after。
fn read_spacing_attrs(event: &quick_xml::events::BytesStart<'_>, target: &mut ParaSpacing) {
    if let Some(line) = attr_value(event, "w:line").and_then(|value| value.parse::<i64>().ok()) {
        if line > 0 {
            target.line = Some(line);
        }
    }
    if let Some(rule) = attr_value(event, "w:lineRule") {
        target.line_rule = Some(rule);
    }
    if let Some(before) = attr_value(event, "w:before").and_then(|value| value.parse::<i64>().ok()) {
        if before >= 0 {
            target.before = Some(before);
        }
    }
    if let Some(after) = attr_value(event, "w:after").and_then(|value| value.parse::<i64>().ok()) {
        if after >= 0 {
            target.after = Some(after);
        }
    }
}

/// 读取 `w:ind` 的首行缩进（firstLineChars 优先，其次 firstLine twips）。
fn read_indent_attrs(event: &quick_xml::events::BytesStart<'_>, target: &mut ParaSpacing) {
    if let Some(chars) = attr_value(event, "w:firstLineChars")
        .and_then(|value| value.parse::<i64>().ok())
    {
        if chars > 0 {
            target.first_line_chars = Some(chars);
        }
    }
    if let Some(first) = attr_value(event, "w:firstLine").and_then(|value| value.parse::<i64>().ok()) {
        if first > 0 {
            target.first_line = Some(first);
        }
    }
}

fn flag_value(event: &quick_xml::events::BytesStart<'_>) -> bool {
    match attr_value(event, "w:val") {
        Some(value) => matches!(value.as_str(), "1" | "true" | "on" | "True"),
        None => true,
    }
}

#[derive(Debug, Clone, Default)]
struct Style {
    id: String,
    name: Option<String>,
    based_on: Option<String>,
    font: Option<String>,
    size_pt: Option<f32>,
    outline_level: Option<u8>,
    theme_font: bool,
    spacing: ParaSpacing,
}

#[derive(Debug, Clone, Default)]
struct Styles {
    map: HashMap<String, Style>,
    default_paragraph: Option<String>,
    default_font: Option<String>,
    default_size_pt: Option<f32>,
    default_spacing: ParaSpacing,
}

#[allow(deprecated)] // quick-xml 0.41 的替代 API 需要 Decoder；这里沿用旧的 unescape_value 保持行为不变
fn attr_value(event: &quick_xml::events::BytesStart<'_>, key: &str) -> Option<String> {
    for attr in event.attributes().flatten() {
        if attr.key.as_ref() == key.as_bytes() {
            return attr.unescape_value().ok().map(|value| value.into_owned());
        }
    }
    None
}

fn half_points_to_pt(raw: &str) -> Option<f32> {
    raw.trim()
        .parse::<f32>()
        .ok()
        .map(|half| half / 2.0)
        .filter(|pt| *pt > 0.0)
}

fn parse_rfonts(event: &quick_xml::events::BytesStart<'_>) -> (Option<String>, bool) {
    let font = attr_value(event, "w:eastAsia")
        .or_else(|| attr_value(event, "w:ascii"))
        .or_else(|| attr_value(event, "w:hAnsi"))
        .filter(|value| !value.trim().is_empty());
    let theme = attr_value(event, "w:eastAsiaTheme").is_some()
        || attr_value(event, "w:asciiTheme").is_some()
        || attr_value(event, "w:hAnsiTheme").is_some();
    (font, theme)
}

/// 解析 `word/styles.xml`：docDefaults + 每个样式的字体/字号/basedOn。
fn parse_styles(xml: &str) -> Styles {
    let mut styles = Styles::default();
    let mut reader = Reader::from_str(xml);
    let mut current: Option<Style> = None;
    let mut in_default_rpr = false;
    let mut in_default_ppr = false;
    loop {
        match reader.read_event() {
            // A self-closing defaults container has no matching End event. Do not
            // let properties from subsequent named styles leak into docDefaults.
            Ok(Event::Empty(event))
                if matches!(event.local_name().as_ref(), b"rPrDefault" | b"pPrDefault") => {}
            Ok(Event::Start(event)) | Ok(Event::Empty(event)) => {
                let local = event.local_name();
                let name = local.as_ref();
                match name {
                    b"rPrDefault" => in_default_rpr = true,
                    b"pPrDefault" => in_default_ppr = true,
                    b"rPr" => {}
                    b"spacing" => {
                        if in_default_ppr {
                            read_spacing_attrs(&event, &mut styles.default_spacing);
                        } else if let Some(style) = current.as_mut() {
                            read_spacing_attrs(&event, &mut style.spacing);
                        }
                    }
                    b"ind" => {
                        if in_default_ppr {
                            read_indent_attrs(&event, &mut styles.default_spacing);
                        } else if let Some(style) = current.as_mut() {
                            read_indent_attrs(&event, &mut style.spacing);
                        }
                    }
                    b"keepNext" | b"pageBreakBefore" | b"widowControl" => {
                        let flag = flag_value(&event);
                        let target = if in_default_ppr {
                            Some(&mut styles.default_spacing)
                        } else {
                            current.as_mut().map(|style| &mut style.spacing)
                        };
                        if let Some(spacing) = target {
                            match name {
                                b"keepNext" => spacing.keep_next = Some(flag),
                                b"pageBreakBefore" => spacing.page_break_before = Some(flag),
                                _ => spacing.widow_control = Some(flag),
                            }
                        }
                    }
                    b"style" => {
                        if let Some(id) = attr_value(&event, "w:styleId") {
                            if attr_value(&event, "w:type").as_deref() == Some("paragraph")
                                && matches!(attr_value(&event, "w:default").as_deref(), Some("1" | "true" | "on"))
                            {
                                styles.default_paragraph = Some(id.clone());
                            }
                            current = Some(Style {
                                id,
                                ..Style::default()
                            });
                        }
                    }
                    b"name" => {
                        if let Some(style) = current.as_mut() {
                            style.name = attr_value(&event, "w:val");
                        }
                    }
                    b"basedOn" => {
                        if let Some(style) = current.as_mut() {
                            style.based_on = attr_value(&event, "w:val");
                        }
                    }
                    b"rFonts" => {
                        let (font, theme) = parse_rfonts(&event);
                        if in_default_rpr {
                            if let Some(font) = font {
                                styles.default_font = Some(font);
                            }
                        } else if let Some(style) = current.as_mut() {
                            if font.is_some() {
                                style.font = font;
                            }
                            style.theme_font |= theme;
                        }
                    }
                    b"sz" => {
                        let size = attr_value(&event, "w:val")
                            .as_deref()
                            .and_then(half_points_to_pt);
                        if in_default_rpr {
                            if let Some(size) = size {
                                styles.default_size_pt = Some(size);
                            }
                        } else if let Some(style) = current.as_mut() {
                            if style.size_pt.is_none() {
                                style.size_pt = size;
                            }
                        }
                    }
                    b"outlineLvl" => {
                        if let Some(style) = current.as_mut() {
                            style.outline_level = attr_value(&event, "w:val")
                                .and_then(|value| value.parse::<u8>().ok());
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(event)) => {
                let local = event.local_name();
                match local.as_ref() {
                    b"rPrDefault" => in_default_rpr = false,
                    b"pPrDefault" => in_default_ppr = false,
                    b"style" => {
                        if let Some(style) = current.take() {
                            styles.map.insert(style.id.clone(), style);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    styles
}

/// 沿 basedOn 链解析样式最终字体/字号（最多 10 层，防环）。
fn resolve_style<'a>(styles: &'a Styles, id: &str) -> (Option<String>, Option<f32>, Option<u8>) {
    let mut font = None;
    let mut size = None;
    let mut outline = None;
    let mut cursor = Some(id.to_string());
    let mut depth = 0;
    while let Some(current) = cursor {
        if depth > 10 {
            break;
        }
        depth += 1;
        let Some(style) = styles.map.get(&current) else {
            break;
        };
        if font.is_none() {
            font = style.font.clone();
        }
        if size.is_none() {
            size = style.size_pt;
        }
        if outline.is_none() {
            outline = style.outline_level;
        }
        cursor = style.based_on.clone();
    }
    (
        font.or_else(|| styles.default_font.clone()),
        size.or_else(|| styles.default_size_pt),
        outline,
    )
}

/// 沿 basedOn 链解析段落间距/行距/分页控制（样式 > docDefaults）。
fn resolve_style_spacing(styles: &Styles, id: &str) -> ParaSpacing {
    let mut out = ParaSpacing::default();
    let mut cursor = Some(id.to_string());
    let mut depth = 0;
    while let Some(current) = cursor {
        if depth > 10 {
            break;
        }
        depth += 1;
        let Some(style) = styles.map.get(&current) else {
            break;
        };
        out.fill_from(&style.spacing);
        cursor = style.based_on.clone();
    }
    out.fill_from(&styles.default_spacing);
    out
}

// ---------- 文档块 ----------

#[derive(Debug, Clone)]
struct BlockRange {
    kind: &'static str,
    start: usize,
    end: usize,
}

/// 扫出 `<w:body>` 的直接子块范围（p / tbl / sectPr）。
fn body_block_ranges(xml: &str) -> Vec<BlockRange> {
    root_block_ranges(xml, b"body")
}

/// 扫出指定根元素（body / hdr / ftr）的直接子块范围。
fn root_block_ranges(xml: &str, root: &[u8]) -> Vec<BlockRange> {
    let mut reader = Reader::from_str(xml);
    let mut depth = 0usize;
    let mut body_depth = 0usize;
    let mut in_body = false;
    let mut open: Option<(&'static str, usize, usize)> = None;
    let mut ranges = Vec::new();

    loop {
        let pos = reader.buffer_position() as usize;
        let event = match reader.read_event() {
            Ok(event) => event,
            Err(_) => break,
        };
        match event {
            Event::Start(ref event) => {
                depth += 1;
                let local = event.local_name();
                let name = local.as_ref();
                if name == root && !in_body {
                    in_body = true;
                    body_depth = depth;
                } else if in_body && depth == body_depth + 1 {
                    open = Some((block_kind(name), pos, depth));
                }
            }
            Event::Empty(ref event) => {
                // 只在没有未闭合的块时才算 body 的直接子元素；
                // 否则 <w:tblPr/> 这类表格内部的自闭合元素会被误当成顶层块。
                if in_body && open.is_none() && depth == body_depth {
                    let name = event.local_name();
                    let name = name.as_ref();
                    ranges.push(BlockRange {
                        kind: block_kind(name),
                        start: pos,
                        end: reader.buffer_position() as usize,
                    });
                }
            }
            Event::End(ref event) => {
                if let Some((kind, start, open_depth)) = open {
                    if depth == open_depth {
                        ranges.push(BlockRange {
                            kind,
                            start,
                            end: reader.buffer_position() as usize,
                        });
                        open = None;
                    }
                }
                if in_body && depth == body_depth && event.local_name().as_ref() == root {
                    in_body = false;
                }
                depth = depth.saturating_sub(1);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    ranges
}

fn block_kind(name: &[u8]) -> &'static str {
    match name {
        b"p" => "paragraph",
        b"tbl" => "table",
        b"sectPr" => "other",
        _ => "other",
    }
}

/// 脚注/尾注元素范围：返回 (id, 起, 止)。只匹配 `<w:footnote …>`，不会误匹配 `<w:footnoteRef/>`。
fn note_elements(xml: &str, element: &str) -> Vec<(String, usize, usize)> {
    let open = format!("<w:{element}");
    let close = format!("</w:{element}>");
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while let Some(offset) = xml[cursor..].find(&open) {
        let start = cursor + offset;
        let after = &xml[start + open.len()..];
        if !(after.starts_with(' ') || after.starts_with('>') || after.starts_with('/')) {
            cursor = start + open.len();
            continue;
        }
        let Some(tag_end) = xml[start..].find('>').map(|value| start + value + 1) else {
            break;
        };
        let tag = &xml[start..tag_end];
        let id = tag
            .split("w:id=\"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .unwrap_or_default()
            .to_string();
        let end = if tag.ends_with("/>") {
            tag_end
        } else {
            match xml[tag_end..].find(&close) {
                Some(value) => tag_end + value + close.len(),
                None => break,
            }
        };
        out.push((id, start, end));
        cursor = end;
    }
    out
}

fn heading_level(style_id: Option<&str>, outline: Option<u8>) -> Option<u8> {
    if let Some(style_id) = style_id {
        let lower = style_id.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("heading") {
            if let Ok(level) = rest.parse::<u8>() {
                return Some(level.clamp(1, 9));
            }
        }
        if let Some(rest) = style_id.strip_prefix("标题") {
            if let Ok(level) = rest.trim().parse::<u8>() {
                return Some(level.clamp(1, 9));
            }
        }
    }
    outline.map(|level| level.saturating_add(1).clamp(1, 9))
}

#[derive(Debug, Default)]
struct ParagraphInfo {
    style_id: Option<String>,
    text: String,
    run_font: Option<String>,
    run_size_pt: Option<f32>,
    bold: bool,
    spacing: ParaSpacing,
}

/// 解析单个 `<w:p>` 片段：pStyle、首 run 的字体/字号、文本。
fn parse_paragraph(fragment: &str) -> ParagraphInfo {
    let mut reader = Reader::from_str(fragment);
    let mut info = ParagraphInfo::default();
    let mut in_run = false;
    let mut first_rpr_done = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref event)) | Ok(Event::Empty(ref event)) => {
                let local = event.local_name();
                match local.as_ref() {
                    b"pStyle" => {
                        if info.style_id.is_none() {
                            info.style_id = attr_value(event, "w:val");
                        }
                    }
                    b"spacing" if !in_run => read_spacing_attrs(event, &mut info.spacing),
                    b"ind" if !in_run => read_indent_attrs(event, &mut info.spacing),
                    b"keepNext" if !in_run => info.spacing.keep_next = Some(flag_value(event)),
                    b"pageBreakBefore" if !in_run => {
                        info.spacing.page_break_before = Some(flag_value(event))
                    }
                    b"widowControl" if !in_run => {
                        info.spacing.widow_control = Some(flag_value(event))
                    }
                    b"r" => in_run = true,
                    b"rPr" => {
                        if in_run && !first_rpr_done {
                            first_rpr_done = true;
                        }
                    }
                    b"rFonts" => {
                        if in_run && info.run_font.is_none() {
                            let (font, _) = parse_rfonts(event);
                            info.run_font = font;
                        }
                    }
                    b"sz" => {
                        if in_run && info.run_size_pt.is_none() {
                            info.run_size_pt = attr_value(event, "w:val")
                                .as_deref()
                                .and_then(half_points_to_pt);
                        }
                    }
                    b"b" => {
                        if in_run {
                            let value = attr_value(event, "w:val").unwrap_or_default();
                            if value.is_empty() || value == "1" || value == "true" {
                                info.bold = true;
                            }
                        }
                    }
                    b"t" => {
                        if let Ok(Event::Text(text)) = reader.read_event() {
                            if let Ok(value) = text.decode() {
                                info.text.push_str(&value);
                            }
                        }
                    }                    b"tab" => info.text.push('\t'),
                    b"br" => info.text.push('\n'),
                    _ => {}
                }
            }
            Ok(Event::End(ref event)) => {
                if event.local_name().as_ref() == b"r" {
                    in_run = false;
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    info
}

/// 解析 docx 包（内存）。
pub(crate) fn inspect_bytes(bytes: &[u8]) -> Result<InspectResult, String> {
    let parts = read_zip(bytes)?;
    let document = parts
        .get(DOCUMENT_PART)
        .ok_or("不是有效的 docx：缺少 word/document.xml")?;
    let document = String::from_utf8_lossy(document).into_owned();
    let styles_xml = parts
        .get(STYLES_PART)
        .map(|xml| String::from_utf8_lossy(xml).into_owned())
        .unwrap_or_default();
    let styles = parse_styles(&styles_xml);

    let mut blocks = Vec::new();
    for (index, range) in body_block_ranges(&document).iter().enumerate() {
        let fragment = &document[range.start..range.end];
        if range.kind == "table" {
            let row_ranges = direct_children(fragment, b"tbl", b"tr");
            let rows = row_ranges.len();
            let mut cols = 0usize;
            for (start, end) in &row_ranges {
                cols = cols.max(direct_children(&fragment[*start..*end], b"tr", b"tc").len());
            }
            let merged =
                fragment.contains("<w:gridSpan") || fragment.contains("<w:vMerge");
            let cells: Vec<Vec<String>> = row_ranges
                .iter()
                .map(|(row_start, row_end)| {
                    let row = &fragment[*row_start..*row_end];
                    direct_children(row, b"tr", b"tc")
                        .iter()
                        .map(|(cell_start, cell_end)| cell_text_of(&row[*cell_start..*cell_end]))
                        .collect()
                })
                .collect();
            let cell_fills: Vec<Vec<Option<String>>> = row_ranges
                .iter()
                .map(|(row_start, row_end)| {
                    let row = &fragment[*row_start..*row_end];
                    direct_children(row, b"tr", b"tc")
                        .iter()
                        .map(|(cell_start, cell_end)| cell_fill(&row[*cell_start..*cell_end]))
                        .collect()
                })
                .collect();
            blocks.push(DocBlock {
                index,
                kind: "table".into(),
                style_id: None,
                text: if merged {
                    format!("表格（{rows} 行 × {cols} 列，含合并单元格）")
                } else {
                    format!("表格（{rows} 行 × {cols} 列）")
                },
                font: None,
                size_pt: None,
                bold: false,
                heading_level: None,
                rows: Some(rows),
                cols: Some(cols),
                merged,
                cells: Some(cells),
                cell_fills: Some(cell_fills),
                word_line: None,
                word_line_rule: None,
                space_before: None,
                space_after: None,
                first_line_chars: None,
                first_line_twips: None,
                keep_next: None,
                page_break_before: None,
                widow_control: None,
            });
            continue;
        }
        if range.kind != "paragraph" {
            continue;
        }
        let info = parse_paragraph(fragment);
        let effective_style = info.style_id.as_deref().or(styles.default_paragraph.as_deref());
        let (style_font, style_size, outline) = effective_style
            .map(|id| resolve_style(&styles, id))
            .unwrap_or((styles.default_font.clone(), styles.default_size_pt, None));
        // 直接格式优先，缺的从样式链 / docDefaults 继承
        let mut spacing = info.spacing.clone();
        match effective_style {
            Some(style_id) => spacing.fill_from(&resolve_style_spacing(&styles, style_id)),
            None => spacing.fill_from(&styles.default_spacing),
        }
        let level = heading_level(info.style_id.as_deref(), outline);
        blocks.push(DocBlock {
            index,
            kind: if level.is_some() { "heading".into() } else { "paragraph".into() },
            style_id: info.style_id,
            text: info.text.chars().take(200).collect(),
            font: info.run_font.or(style_font),
            size_pt: info.run_size_pt.or(style_size),
            bold: info.bold,
            heading_level: level,
            rows: None,
            cols: None,
            merged: false,
            cells: None,
            cell_fills: None,
            word_line: spacing.line,
            word_line_rule: spacing.line_rule,
            space_before: spacing.before,
            space_after: spacing.after,
            first_line_chars: spacing.first_line_chars,
            first_line_twips: spacing.first_line,
            keep_next: spacing.keep_next,
            page_break_before: spacing.page_break_before,
            widow_control: spacing.widow_control,
        });
    }

    let has_header = parts.keys().any(|name| name.starts_with("word/header"));
    let has_footer = parts.keys().any(|name| name.starts_with("word/footer"));
    let comments = parts
        .get("word/comments.xml")
        .map(|xml| count_occurrences(&String::from_utf8_lossy(xml), "<w:comment "))
        .unwrap_or(0);
    let revisions = count_occurrences(&document, "<w:ins ")
        + count_occurrences(&document, "<w:del ")
        + count_occurrences(&document, "<w:rPrChange ")
        + count_occurrences(&document, "<w:pPrChange ");
    let sections = count_occurrences(&document, "<w:sectPr");

    let mut style_list: Vec<StyleInfo> = styles
        .map
        .values()
        .map(|style| StyleInfo {
            id: style.id.clone(),
            name: style.name.clone(),
            based_on: style.based_on.clone(),
            font: style.font.clone(),
            size_pt: style.size_pt,
            theme_font: style.theme_font,
        })
        .collect();
    style_list.sort_by(|a, b| a.id.cmp(&b.id));

    let preserved_parts = parts
        .keys()
        .filter(|name| name.starts_with("word/") && *name != DOCUMENT_PART && *name != STYLES_PART)
        .cloned()
        .collect();

    let collect_paragraphs = |prefix: &str, root: &[u8]| -> Vec<PartParagraph> {
        let mut names: Vec<&String> = parts
            .keys()
            .filter(|name| name.starts_with(prefix) && name.ends_with(".xml"))
            .collect();
        names.sort();
        let mut out = Vec::new();
        for name in names {
            let xml = String::from_utf8_lossy(&parts[name]).into_owned();
            for (index, range) in root_block_ranges(&xml, root).iter().enumerate() {
                if range.kind != "paragraph" {
                    continue;
                }
                out.push(PartParagraph {
                    part: name.clone(),
                    index,
                    text: parse_paragraph(&xml[range.start..range.end]).text,
                });
            }
        }
        out
    };
    let header_paragraphs = collect_paragraphs("word/header", b"hdr");
    let footer_paragraphs = collect_paragraphs("word/footer", b"ftr");

    // 脚注/尾注：跳过 -1 / 0 分隔符，只列正文真正引用的注释
    let mut notes = Vec::new();
    for (kind, part_name, element) in [
        ("footnote", "word/footnotes.xml", "footnote"),
        ("endnote", "word/endnotes.xml", "endnote"),
    ] {
        let Some(raw) = parts.get(part_name) else {
            continue;
        };
        let xml = String::from_utf8_lossy(raw).into_owned();
        for (id, start, end) in note_elements(&xml, element) {
            if id.parse::<i64>().map(|value| value < 1).unwrap_or(true) {
                continue;
            }
            let slice = &xml[start..end];
            for (index, range) in root_block_ranges(slice, element.as_bytes()).iter().enumerate() {
                if range.kind != "paragraph" {
                    continue;
                }
                notes.push(NoteParagraph {
                    kind: kind.to_string(),
                    id: id.clone(),
                    index,
                    text: parse_paragraph(&slice[range.start..range.end]).text,
                });
            }
        }
    }

    // 批注：逐条列出注释里的段落（author 用于 UI 区分）
    let mut comment_paragraphs = Vec::new();
    if let Some(raw) = parts.get("word/comments.xml") {
        let xml = String::from_utf8_lossy(raw).into_owned();
        for (id, start, end) in note_elements(&xml, "comment") {
            let tag_end = xml[start..].find('>').map(|value| start + value).unwrap_or(start);
            let author = xml[start..tag_end]
                .split("w:author=\"")
                .nth(1)
                .and_then(|rest| rest.split('"').next())
                .map(|value| value.to_string());
            let slice = &xml[start..end];
            for (index, range) in root_block_ranges(slice, b"comment").iter().enumerate() {
                if range.kind != "paragraph" {
                    continue;
                }
                comment_paragraphs.push(CommentParagraph {
                    id: id.clone(),
                    author: author.clone(),
                    index,
                    text: parse_paragraph(&slice[range.start..range.end]).text,
                });
            }
        }
    }

    let usage = media_usage(&parts);
    let mut images: Vec<ImagePart> = parts
        .keys()
        .filter(|name| name.starts_with("word/media/"))
        .map(|name| ImagePart {
            part: name.clone(),
            size: parts[name].len(),
            extension: name
                .rsplit('.')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase(),
            used: usage.get(name).copied().unwrap_or(0) > 0,
        })
        .collect();
    images.sort_by(|a, b| a.part.cmp(&b.part));

    // docProps/app.xml 里 Word 保存时记录的页数（用于校验我们的分页）
    let expected_pages = parts
        .get("docProps/app.xml")
        .map(|raw| String::from_utf8_lossy(raw).into_owned())
        .and_then(|xml| {
            let start = xml.find("<Pages>")? + "<Pages>".len();
            let end = xml[start..].find("</Pages>")? + start;
            xml[start..end].trim().parse::<u32>().ok()
        })
        .filter(|pages| *pages > 0);

    Ok(InspectResult {
        blocks,
        styles: style_list,
        default_font: styles.default_font,
        default_size_pt: styles.default_size_pt,
        has_header,
        has_footer,
        comments,
        revisions,
        sections,
        header_paragraphs,
        footer_paragraphs,
        notes,
        comment_paragraphs,
        images,
        expected_pages,
        preserved_parts,
    })
}

fn count_occurrences(haystack: &str, needle: &str) -> usize {
    haystack.match_indices(needle).count()
}

// ---------- 包读写 ----------

fn read_zip(bytes: &[u8]) -> Result<HashMap<String, Vec<u8>>, String> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| format!("打开 docx 失败: {error}"))?;
    let mut parts = HashMap::new();
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|error| format!("读取 docx 条目失败: {error}"))?;
        if file.is_dir() {
            continue;
        }
        let name = file
            .name()
            .map_err(|error| format!("读取条目名失败: {error}"))?
            .to_string();
        let mut buffer = Vec::new();
        file.read_to_end(&mut buffer)
            .map_err(|error| format!("读取 {name} 失败: {error}"))?;
        parts.insert(name, buffer);
    }
    Ok(parts)
}

/// 复制原包，替换指定 part；其余 part 内容原样写入。
fn write_zip_replacing(
    bytes: &[u8],
    replacements: &HashMap<String, Vec<u8>>,
) -> Result<Vec<u8>, String> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| format!("打开 docx 失败: {error}"))?;
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut written: std::collections::HashSet<String> = std::collections::HashSet::new();
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|error| format!("读取 docx 条目失败: {error}"))?;
        let name = file.name().map_err(|error| format!("读取条目名失败: {error}"))?.to_string();
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(file.compression())
            .last_modified_time(file.last_modified().unwrap_or_default());
        if file.is_dir() {
            writer
                .add_directory(name, options)
                .map_err(|error| format!("写入目录失败: {error}"))?;
            continue;
        }
        let mut buffer = Vec::new();
        file.read_to_end(&mut buffer)
            .map_err(|error| format!("读取 {name} 失败: {error}"))?;
        let content = replacements.get(&name).unwrap_or(&buffer);
        writer
            .start_file(name.clone(), options)
            .map_err(|error| format!("写入条目失败: {error}"))?;
        writer
            .write_all(content)
            .map_err(|error| format!("写入内容失败: {error}"))?;
        written.insert(name);
    }
    // 新增 part（例如插入图片时的 word/media/xxx）
    for (name, content) in replacements {
        if written.contains(name) {
            continue;
        }
        writer
            .start_file(name.clone(), zip::write::SimpleFileOptions::default())
            .map_err(|error| format!("写入新条目失败: {error}"))?;
        writer
            .write_all(content)
            .map_err(|error| format!("写入新条目内容失败: {error}"))?;
    }
    let cursor = writer
        .finish()
        .map_err(|error| format!("生成 docx 失败: {error}"))?;
    Ok(cursor.into_inner())
}

// ---------- 补丁 ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchOp {
    op: String,
    style_id: Option<String>,
    index: Option<usize>,
    font: Option<String>,
    size_pt: Option<f32>,
    text: Option<String>,
    /// 表格操作：行/列下标与插入位置
    row: Option<usize>,
    col: Option<usize>,
    position: Option<String>,
    /// merge_table_cells：合并区域的行数/列数
    rows: Option<usize>,
    cols: Option<usize>,
    /// set_part_text：页眉/页脚 part 名（word/header1.xml 等）
    part: Option<String>,
    /// set_note_text：footnote | endnote 与脚注 id
    note_kind: Option<String>,
    note_id: Option<String>,
    /// replace_image：新图片的 base64（与 part 扩展名一致）
    data_base64: Option<String>,
    /// insert_image：扩展名与可选显示尺寸（EMU）
    extension: Option<String>,
    width_emu: Option<u64>,
    height_emu: Option<u64>,
    /// set_cell_shading：底纹颜色 RRGGBB（空/缺省 = 清除）
    fill: Option<String>,
    /// set_style_font：是否同时刷新使用该样式的段落中已有的直接格式（默认 true）。
    /// Word 里“直接格式”优先于样式，只改 styles.xml 对已排版的文档不会生效。
    include_direct: Option<bool>,
}

fn image_content_type(extension: &str) -> &'static str {
    match extension {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "emf" => "image/x-emf",
        "wmf" => "image/x-wmf",
        _ => "application/octet-stream",
    }
}

fn attr_of(tag: &str, prefix: &str) -> Option<String> {
    tag.split(prefix)
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .map(|value| value.to_string())
}

/// 解析 relationships 里的 (Id, Target)。
fn relationship_targets(rels: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while let Some(offset) = rels[cursor..].find("<Relationship ") {
        let start = cursor + offset;
        let Some(end) = rels[start..].find('>').map(|value| start + value + 1) else {
            break;
        };
        let tag = &rels[start..end];
        if let (Some(id), Some(target)) = (attr_of(tag, "Id=\""), attr_of(tag, "Target=\"")) {
            out.push((id, target));
        }
        cursor = end;
    }
    out
}

fn media_part_from_target(target: &str) -> Option<String> {
    let target = target.trim_start_matches('/');
    let full = if target.starts_with("word/") {
        target.to_string()
    } else {
        format!("word/{target}")
    };
    if full.starts_with("word/media/") {
        Some(full)
    } else {
        None
    }
}

/// 正文里每张媒体文件被引用的次数（通过 document.xml.rels 的 rId 映射）。
fn media_usage(parts: &HashMap<String, Vec<u8>>) -> HashMap<String, usize> {
    let mut usage: HashMap<String, usize> = HashMap::new();
    let (Some(document), Some(rels)) = (
        parts.get(DOCUMENT_PART),
        parts.get("word/_rels/document.xml.rels"),
    ) else {
        return usage;
    };
    let document = String::from_utf8_lossy(document).into_owned();
    let rels = String::from_utf8_lossy(rels).into_owned();
    for (id, target) in relationship_targets(&rels) {
        let Some(part) = media_part_from_target(&target) else {
            continue;
        };
        let embeds = count_occurrences(&document, &format!("r:embed=\"{id}\""))
            + count_occurrences(&document, &format!("r:id=\"{id}\""));
        if embeds > 0 {
            *usage.entry(part).or_insert(0) += embeds;
        }
    }
    usage
}

/// 解析常见位图格式的像素尺寸（png/gif/bmp/jpeg）。
fn image_px(extension: &str, bytes: &[u8]) -> Option<(u32, u32)> {
    match extension {
        "png" if bytes.len() >= 24 => Some((
            u32::from_be_bytes(bytes[16..20].try_into().ok()?),
            u32::from_be_bytes(bytes[20..24].try_into().ok()?),
        )),
        "gif" if bytes.len() >= 10 => Some((
            u16::from_le_bytes([bytes[6], bytes[7]]) as u32,
            u16::from_le_bytes([bytes[8], bytes[9]]) as u32,
        )),
        "bmp" if bytes.len() >= 26 => Some((
            u32::from_le_bytes(bytes[18..22].try_into().ok()?),
            u32::from_le_bytes(bytes[22..26].try_into().ok()?),
        )),
        "jpg" | "jpeg" => jpeg_px(bytes),
        _ => None,
    }
}

fn jpeg_px(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut offset = 2usize;
    while offset + 4 <= bytes.len() {
        if bytes[offset] != 0xFF {
            offset += 1;
            continue;
        }
        let marker = bytes[offset + 1];
        if marker == 0xD8 || marker == 0xD9 || (0xD0..=0xD7).contains(&marker) {
            offset += 2;
            continue;
        }
        let length = u16::from_be_bytes([bytes[offset + 2], bytes[offset + 3]]) as usize;
        if (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            if offset + 9 > bytes.len() {
                return None;
            }
            let height = u16::from_be_bytes([bytes[offset + 5], bytes[offset + 6]]) as u32;
            let width = u16::from_be_bytes([bytes[offset + 7], bytes[offset + 8]]) as u32;
            return Some((width, height));
        }
        offset += 2 + length;
    }
    None
}

const EMU_PER_PX: u64 = 9525;
const MAX_WIDTH_EMU: u64 = 6_000_000;

/// 计算图片显示尺寸（EMU）：优先用传入值，否则按像素尺寸换算并限制页面宽度。
fn image_extent(
    extension: &str,
    bytes: &[u8],
    width_emu: Option<u64>,
    height_emu: Option<u64>,
) -> (u64, u64) {
    let (mut cx, mut cy) = match (width_emu, height_emu) {
        (Some(width), Some(height)) if width > 0 && height > 0 => (width, height),
        _ => {
            let (px_width, px_height) = image_px(extension, bytes).unwrap_or((320, 200));
            (
                (px_width.max(1) as u64) * EMU_PER_PX,
                (px_height.max(1) as u64) * EMU_PER_PX,
            )
        }
    };
    if cx > MAX_WIDTH_EMU {
        cy = (cy * MAX_WIDTH_EMU / cx).max(1);
        cx = MAX_WIDTH_EMU;
    }
    (cx.max(1), cy.max(1))
}

/// 在 [Content_Types].xml 里补一张图片的 Default（已存在则不变）。
fn ensure_content_type(xml: &str, extension: &str) -> Result<String, String> {
    if xml.contains(&format!("Extension=\"{extension}\"")) {
        return Ok(xml.to_string());
    }
    let Some(insert) = xml.rfind("</Types>") else {
        return Err("[Content_Types].xml 结构异常，无法插入图片".into());
    };
    Ok(format!(
        "{}<Default Extension=\"{extension}\" ContentType=\"{}\"/>{}",
        &xml[..insert],
        image_content_type(extension),
        &xml[insert..]
    ))
}

/// 追加一条 image 关系，返回新的 rels 与 rId。
fn add_image_relationship(rels: &str, part: &str) -> Result<(String, String), String> {
    let mut max = 0usize;
    let mut cursor = 0usize;
    while let Some(offset) = rels[cursor..].find("Id=\"rId") {
        let start = cursor + offset + "Id=\"rId".len();
        let end = rels[start..].find('"').map(|value| start + value).unwrap_or(start);
        if let Ok(value) = rels[start..end].parse::<usize>() {
            max = max.max(value);
        }
        cursor = end.max(start + 1);
    }
    let rid = format!("rId{}", max + 1);
    let target = part.trim_start_matches("word/");
    let relationship = format!(
        "<Relationship Id=\"{rid}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"{target}\"/>"
    );
    let Some(insert) = rels.rfind("</Relationships>") else {
        return Err("document.xml.rels 结构异常，无法插入图片".into());
    };
    Ok((
        format!("{}{}{}", &rels[..insert], relationship, &rels[insert..]),
        rid,
    ))
}

fn next_media_name(parts: &HashMap<String, Vec<u8>>, extension: &str) -> String {
    let mut max = 0usize;
    for name in parts.keys() {
        if let Some(rest) = name.strip_prefix("word/media/image") {
            let digits: String = rest.chars().take_while(|ch| ch.is_ascii_digit()).collect();
            if !digits.is_empty() {
                if let Ok(value) = digits.parse::<usize>() {
                    max = max.max(value);
                }
            }
        }
    }
    let mut index = max + 1;
    loop {
        let name = format!("word/media/image{index}.{extension}");
        if !parts.contains_key(&name) {
            return name;
        }
        index += 1;
    }
}

fn next_doc_pr_id(document: &str) -> usize {
    let mut max = 0usize;
    let mut cursor = 0usize;
    while let Some(offset) = document[cursor..].find("<wp:docPr id=\"") {
        let start = cursor + offset + "<wp:docPr id=\"".len();
        let end = document[start..]
            .find('"')
            .map(|value| start + value)
            .unwrap_or(start);
        if let Ok(value) = document[start..end].parse::<usize>() {
            max = max.max(value);
        }
        cursor = end.max(start + 1);
    }
    max + 1
}

/// 生成一个内联图片段落（命名空间就地声明，避免依赖 document.xml 根上的声明）。
fn inline_drawing(rid: &str, cx: u64, cy: u64, doc_pr_id: usize, name: &str) -> String {
    let name = xml_escape(name);
    format!(
        r#"<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="{doc_pr_id}" name="Picture {doc_pr_id}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="{doc_pr_id}" name="{name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#
    )
}

/// 找到包含 inner 位置的最近一个指定元素（用于删除图片所在的 drawing/pict）。
fn enclosing_element(xml: &str, inner: usize, name: &str) -> Option<(usize, usize)> {
    let mut cursor = 0usize;
    while let Some(start) = find_open_tag(xml, cursor, name) {
        let end = element_range(xml, start, name)?;
        if start < inner && inner < end {
            return Some((start, end));
        }
        cursor = end;
    }
    None
}

/// 删除正文里引用某个 rId 的图片元素（drawing/pict）；没有引用返回 None。
fn remove_media_reference(xml: &str, rid: &str) -> Option<String> {
    let mut out = xml.to_string();
    let mut removed = false;
    let references = [format!("r:embed=\"{rid}\""), format!("r:id=\"{rid}\"")];
    for reference in references {
        loop {
            let Some(position) = out.find(&reference) else { break };
            let target = enclosing_element(&out, position, "drawing")
                .or_else(|| enclosing_element(&out, position, "pict"))
                .or_else(|| enclosing_element(&out, position, "object"))
                .or_else(|| enclosing_element(&out, position, "r"));
            match target {
                Some((start, end)) => {
                    out.replace_range(start..end, "");
                    removed = true;
                }
                None => break,
            }
        }
    }
    if removed {
        Some(out)
    } else {
        None
    }
}

fn is_supported_image_extension(extension: &str) -> bool {
    matches!(
        extension,
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "tif" | "tiff" | "svg" | "webp" | "emf" | "wmf"
    )
}

/// 把 drawing 片段里 `<wp:extent>` / `<a:ext>` 的尺寸改成新的 EMU。
fn set_drawing_extent(fragment: &str, cx: u64, cy: u64) -> String {
    let mut current = fragment.to_string();
    for tag in ["<wp:extent", "<a:ext"] {
        let mut out = String::new();
        let mut position = 0usize;
        let mut finder = 0usize;
        while let Some(offset) = current[finder..].find(tag) {
            let start = finder + offset;
            let after = &current[start + tag.len()..];
            if !(after.starts_with(' ') || after.starts_with('/')) {
                finder = start + tag.len();
                continue;
            }
            let Some(end) = current[start..].find('>').map(|value| start + value + 1) else {
                break;
            };
            let original = &current[start..end];
            if !(original.contains("cx=") && original.contains("cy=")) {
                finder = end;
                continue;
            }
            out.push_str(&current[position..start]);
            out.push_str(&format!("{tag} cx=\"{cx}\" cy=\"{cy}\"/>"));
            position = end;
            finder = end;
        }
        out.push_str(&current[position..]);
        current = out;
    }
    current
}

/// 调整图片显示尺寸：按 part 找到所有引用它的 drawing/pict，统一改写 extent。
/// 只给宽或高时按第一个实例的宽高比缩放。
fn resize_images(
    document: &str,
    rels: &str,
    part: &str,
    width_emu: Option<u64>,
    height_emu: Option<u64>,
) -> Result<(String, usize), String> {
    if width_emu.is_none() && height_emu.is_none() {
        return Err("需要宽或高其中一项".into());
    }
    let ids: Vec<String> = relationship_targets(rels)
        .into_iter()
        .filter(|(_, target)| media_part_from_target(target).as_deref() == Some(part))
        .map(|(id, _)| id)
        .collect();
    if ids.is_empty() {
        return Err(format!("正文没有引用这张图片: {part}"));
    }

    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for id in &ids {
        for reference in [format!("r:embed=\"{id}\""), format!("r:id=\"{id}\"")] {
            let mut cursor = 0usize;
            while let Some(offset) = document[cursor..].find(&reference) {
                let position = cursor + offset;
                let enclosing = enclosing_element(document, position, "drawing")
                    .or_else(|| enclosing_element(document, position, "pict"))
                    .or_else(|| enclosing_element(document, position, "object"));
                match enclosing {
                    Some((start, end)) => {
                        if !ranges.iter().any(|(existing, _)| *existing == start) {
                            ranges.push((start, end));
                        }
                        cursor = end;
                    }
                    None => cursor = position + reference.len(),
                }
            }
        }
    }
    ranges.sort_unstable();
    if ranges.is_empty() {
        return Err(format!("没找到引用该图片的 drawing: {part}"));
    }

    let (base_cx, base_cy) = current_extent(&document[ranges[0].0..ranges[0].1])
        .ok_or_else(|| format!("图片 {part} 缺少 wp:extent，无法调整尺寸"))?;
    let (cx, cy) = match (width_emu, height_emu) {
        (Some(width), Some(height)) => (width, height),
        (Some(width), None) => (width, (base_cy * width / base_cx.max(1)).max(1)),
        (None, Some(height)) => ((base_cx * height / base_cy.max(1)).max(1), height),
        (None, None) => (0, 0),
    };
    if cx == 0 || cy == 0 {
        return Err("新的宽/高必须大于 0".into());
    }

    let mut out = document.to_string();
    let mut resized = 0usize;
    for (start, end) in ranges.iter().rev() {
        let replaced = set_drawing_extent(&out[*start..*end], cx, cy);
        if replaced != out[*start..*end] {
            resized += 1;
        }
        out.replace_range(*start..*end, &replaced);
    }
    if resized == 0 {
        return Err(format!("图片 {part} 的尺寸标签结构异常，无法调整"));
    }
    Ok((out, resized))
}

/// 读取 drawing 里第一个带 cx/cy 的尺寸标签。
fn current_extent(drawing: &str) -> Option<(u64, u64)> {
    for tag in ["<wp:extent", "<a:ext"] {
        let mut finder = 0usize;
        while let Some(offset) = drawing[finder..].find(tag) {
            let start = finder + offset;
            let after = &drawing[start + tag.len()..];
            if !(after.starts_with(' ') || after.starts_with('/')) {
                finder = start + tag.len();
                continue;
            }
            let end = drawing[start..].find('>').map(|value| start + value + 1)?;
            let tag_text = &drawing[start..end];
            let cx = attr_of(tag_text, "cx=\"")?.parse::<u64>().ok()?;
            let cy = attr_of(tag_text, "cy=\"")?.parse::<u64>().ok()?;
            return Some((cx, cy));
        }
    }
    None
}

/// 检查图片二进制是否与扩展名匹配（至少挡住“把 jpg 改名成 png”这类错误）。
fn matches_image_signature(extension: &str, bytes: &[u8]) -> bool {
    match extension {
        "png" => bytes.starts_with(&[0x89, b'P', b'N', b'G']),
        "jpg" | "jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "gif" => bytes.starts_with(b"GIF8"),
        "bmp" => bytes.starts_with(b"BM"),
        "tif" | "tiff" => bytes.starts_with(b"II*") || bytes.starts_with(b"MM\0*"),
        "svg" => {
            let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]);
            head.contains("<svg")
        }
        "webp" => bytes.starts_with(b"RIFF") && bytes.len() > 12 && &bytes[8..12] == b"WEBP",
        // emf/wmf 等矢量格式不做签名校验
        _ => true,
    }
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 在 rPr 片段里 upsert 字体与字号，并清掉主题字体属性。
fn upsert_rpr(rpr: &str, font: Option<&str>, size_pt: Option<f32>) -> String {
    let mut result = rpr.to_string();
    if let Some(font) = font {
        let escaped = xml_escape(font);
        let canonical = format!(
            "<w:rFonts w:ascii=\"{0}\" w:hAnsi=\"{0}\" w:eastAsia=\"{0}\" w:cs=\"{0}\"/>",
            escaped
        );
        result = match find_self_closing(&result, "w:rFonts") {
            Some((start, end)) => format!("{}{}{}", &result[..start], canonical, &result[end..]),
            None => format!("{}{}", canonical, result),
        };
    }
    if let Some(size_pt) = size_pt {
        let half = (size_pt * 2.0).round() as i64;
        result = upsert_empty_tag(&result, "w:sz", &format!("<w:sz w:val=\"{half}\"/>"));
        result = upsert_empty_tag(&result, "w:szCs", &format!("<w:szCs w:val=\"{half}\"/>"));
    }
    result
}

/// 找到自闭合标签的范围（含属性）。
fn find_self_closing(xml: &str, tag: &str) -> Option<(usize, usize)> {
    let mut search = 0;
    while let Some(offset) = xml[search..].find(&format!("<{tag}")) {
        let start = search + offset;
        let after = &xml[start..];
        if after.starts_with(&format!("<{tag}/")) || after.starts_with(&format!("<{tag} ")) {
            if let Some(end_offset) = after.find('>') {
                let end = start + end_offset + 1;
                if after[..end_offset].ends_with('/') {
                    return Some((start, end));
                }
                // 成对标签：找闭合
                if let Some(close) = after.find(&format!("</{tag}>")) {
                    return Some((start, start + close + tag.len() + 3));
                }
            }
        }
        search = start + 1;
    }
    None
}

/// upsert 一个自闭合标签（存在则替换，否则插到片段开头）。
fn upsert_empty_tag(xml: &str, tag: &str, replacement: &str) -> String {
    match find_self_closing(xml, tag) {
        Some((start, end)) => format!("{}{}{}", &xml[..start], replacement, &xml[end..]),
        None => format!("{}{}", replacement, xml),
    }
}

/// 修改 `styles.xml` 里某个样式的 rPr。
fn patch_style_xml(
    xml: &str,
    style_id: &str,
    font: Option<&str>,
    size_pt: Option<f32>,
) -> Result<String, String> {
    let marker = format!("w:styleId=\"{}\"", xml_escape(style_id));
    let style_start = xml
        .find(&marker)
        .and_then(|pos| xml[..pos].rfind("<w:style"))
        .ok_or_else(|| format!("样式不存在: {style_id}"))?;
    let style_end = xml[style_start..]
        .find("</w:style>")
        .map(|offset| style_start + offset + "</w:style>".len())
        .ok_or("样式缺少结束标签")?;
    let style = &xml[style_start..style_end];

    let patched_style = match style.find("<w:rPr>") {
        Some(rpr_start) => {
            let rpr_end = style[rpr_start..]
                .find("</w:rPr>")
                .map(|offset| rpr_start + offset + "</w:rPr>".len())
                .ok_or("样式 rPr 缺少结束标签")?;
            let rpr = upsert_rpr(&style[rpr_start..rpr_end], font, size_pt);
            format!("{}{}{}", &style[..rpr_start], rpr, &style[rpr_end..])
        }
        None => {
            let insert = style.len() - "</w:style>".len();
            format!(
                "{}{}{}",
                &style[..insert],
                format!("<w:rPr>{}</w:rPr>", upsert_rpr("", font, size_pt)),
                &style[insert..]
            )
        }
    };

    Ok(format!(
        "{}{}{}",
        &xml[..style_start],
        patched_style,
        &xml[style_end..]
    ))
}

/// 文本 → OOXML run 内容（tab → w:tab，换行 → w:br，保留空格）。
fn text_run_content(text: &str) -> String {
    let mut out = String::new();
    for (line_index, line) in text.split('\n').enumerate() {
        if line_index > 0 {
            out.push_str("<w:br/>");
        }
        for (part_index, part) in line.split('\t').enumerate() {
            if part_index > 0 {
                out.push_str("<w:tab/>");
            }
            if !part.is_empty() {
                out.push_str(&format!(
                    "<w:t xml:space=\"preserve\">{}</w:t>",
                    xml_escape(part)
                ));
            }
        }
    }
    if out.is_empty() {
        out.push_str("<w:t xml:space=\"preserve\"></w:t>");
    }
    out
}

/// run 的 rPr 片段（没有则空串），用于判断多个 run 是否同格式。
fn run_rpr(run: &str) -> &str {
    match run.find("<w:rPr>") {
        Some(start) => match run[start..].find("</w:rPr>") {
            Some(end) => &run[start..start + end + "</w:rPr>".len()],
            None => "",
        },
        None => "",
    }
}

/// 单个顶层段落改文本：保留段落属性与 run 格式；
/// 超链接/内容控件/图片/复杂域原样保留，只替换它们之间的普通文字。
fn patch_paragraph_text(xml: &str, index: usize, text: &str) -> Result<String, String> {
    patch_part_paragraph_text(xml, b"body", index, &format!("第 {index} 块"), text)
}

/// 指定根元素（body / hdr / ftr）下第 index 个段落改文本。
fn patch_part_paragraph_text(
    xml: &str,
    root: &[u8],
    index: usize,
    label: &str,
    text: &str,
) -> Result<String, String> {
    let ranges = root_block_ranges(xml, root);
    let paragraph = ranges
        .get(index)
        .ok_or_else(|| format!("块索引越界: {index}"))?;
    if paragraph.kind != "paragraph" {
        return Err(format!(
            "{label}不是段落（是 {}），只能改段落/标题",
            paragraph.kind
        ));
    }
    let fragment = &xml[paragraph.start..paragraph.end];
    let patched = patch_paragraph_fragment(fragment, label, text)?;
    Ok(format!(
        "{}{}{}",
        &xml[..paragraph.start],
        patched,
        &xml[paragraph.end..]
    ))
}

/// 段落的所有直接子元素范围（保持文档顺序）。
fn direct_children_all(xml: &str, parent: &[u8]) -> Vec<(usize, usize)> {
    let mut reader = Reader::from_str(xml);
    let mut depth = 0usize;
    let mut parent_depth = 0usize;
    let mut in_parent = false;
    let mut open: Option<(usize, usize)> = None;
    let mut out = Vec::new();
    loop {
        let position = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                depth += 1;
                let name = event.local_name();
                if name.as_ref() == parent && !in_parent {
                    in_parent = true;
                    parent_depth = depth;
                } else if in_parent && depth == parent_depth + 1 {
                    open = Some((position, depth));
                }
            }
            Ok(Event::Empty(_)) => {
                if open.is_none() && in_parent && depth == parent_depth {
                    out.push((position, reader.buffer_position() as usize));
                }
            }
            Ok(Event::End(event)) => {
                if let Some((start, open_depth)) = open {
                    if depth == open_depth {
                        out.push((start, reader.buffer_position() as usize));
                        open = None;
                    }
                }
                if in_parent && depth == parent_depth && event.local_name().as_ref() == parent {
                    in_parent = false;
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    out
}

/// 段落里需要原样保留的容器：超链接、简单域、内容控件、修订、智能标记等。
fn paragraph_specials(fragment: &str) -> Vec<(usize, usize)> {
    let names: [&[u8]; 7] = [
        b"hyperlink",
        b"fldSimple",
        b"sdt",
        b"ins",
        b"del",
        b"smartTag",
        b"customXml",
    ];
    let mut out: Vec<(usize, usize)> = Vec::new();
    for name in names {
        out.extend(direct_children(fragment, b"p", name));
    }
    out.sort_unstable();
    out
}

fn render_text_run(run: &str, text: &str) -> String {
    let open_end = run.find('>').map(|value| value + 1).unwrap_or(3);
    format!(
        "{}{}{}</w:r>",
        &run[..open_end],
        run_rpr(run),
        text_run_content(text)
    )
}

fn is_field_run(run: &str) -> bool {
    run.contains("<w:fldChar")
        || run.contains("<w:instrText")
        || run.contains("<w:delInstrText")
}

/// 复杂域整体范围（`fldChar begin … end`）：域指令与结果必须一起保留。
/// 结果文字（separate 之后）用来和新文本做匹配。嵌套域暂不支持。
fn field_spans(
    fragment: &str,
    run_ranges: &[(usize, usize)],
) -> Result<Vec<(usize, usize, String)>, String> {
    let mut spans = Vec::new();
    let mut depth = 0usize;
    let mut start = 0usize;
    let mut in_result = false;
    let mut result = String::new();
    for (run_start, run_end) in run_ranges {
        let run = &fragment[*run_start..*run_end];
        if !is_field_run(run) {
            if depth == 1 && in_result {
                result.push_str(&parse_paragraph(run).text);
            }
            continue;
        }
        let begin = run.contains("w:fldCharType=\"begin\"");
        let separate = run.contains("w:fldCharType=\"separate\"");
        let end = run.contains("w:fldCharType=\"end\"");
        if begin {
            if depth > 0 {
                return Err("嵌套域暂不支持文本补丁；请改用「导出 Word」".into());
            }
            depth = 1;
            start = *run_start;
            in_result = false;
            result.clear();
            continue;
        }
        if depth == 0 {
            continue;
        }
        if separate {
            in_result = true;
            continue;
        }
        if end {
            depth = 0;
            spans.push((start, *run_end, std::mem::take(&mut result)));
            in_result = false;
        }
    }
    if depth != 0 {
        return Err("域结构不完整（缺少 fldChar end），暂不支持文本补丁".into());
    }
    Ok(spans)
}

/// 含超链接/域/内容控件/图片的段落：保留这些元素，只替换它们之间的普通文字。
fn patch_paragraph_specials(
    fragment: &str,
    label: &str,
    text: &str,
    run_ranges: &[(usize, usize)],
    specials: &[(usize, usize)],
) -> Result<String, String> {
    let mut spans: Vec<(usize, usize, String)> = specials
        .iter()
        .map(|(start, end)| {
            (
                *start,
                *end,
                parse_paragraph(&fragment[*start..*end]).text,
            )
        })
        .collect();
    // 图片/对象 run 也是“保留内容”，但没有文字，不参与文字匹配
    for (start, end) in run_ranges {
        let run = &fragment[*start..*end];
        if run.contains("<w:drawing") || run.contains("<w:pict") || run.contains("<w:object") {
            spans.push((*start, *end, String::new()));
        }
    }
    // 复杂域整体保留（fldChar begin/separate/end + instrText + 域结果）
    spans.extend(field_spans(fragment, run_ranges)?);
    spans.sort_by_key(|span| span.0);
    // 去掉被其它 span 覆盖的（超链接里嵌域等），只保留最外层
    let mut outer: Vec<(usize, usize, String)> = Vec::new();
    for span in spans {
        if outer
            .last()
            .map(|last: &(usize, usize, String)| span.0 < last.1)
            .unwrap_or(false)
        {
            continue;
        }
        outer.push(span);
    }
    let spans = outer;

    // 按保留内容的文字顺序切分新文本：段 0 = 第一个超链接前，段 i = 两个保留内容之间
    let mut segments: Vec<String> = Vec::new();
    let mut remainder = text;
    for (_, _, special_text) in &spans {
        if special_text.is_empty() {
            continue;
        }
        let Some(position) = remainder.find(special_text.as_str()) else {
            return Err(format!(
                "{label}里的超链接/域/内容控件文字被改动（找不到“{special_text}”），暂不支持；请改用「导出 Word」"
            ));
        };
        segments.push(remainder[..position].to_string());
        remainder = &remainder[position + special_text.len()..];
    }
    segments.push(remainder.to_string());

    let children = direct_children_all(fragment, b"p");
    let span_index: std::collections::HashMap<usize, usize> = spans
        .iter()
        .enumerate()
        .map(|(index, span)| (span.0, index))
        .collect();

    // 每段是否已有普通 run 可以承载文字（span 覆盖的子 run 不算）
    let mut has_run = vec![false; segments.len()];
    let mut segment = 0usize;
    let mut skip_until = 0usize;
    for (start, end) in &children {
        if *start < skip_until {
            continue;
        }
        match span_index.get(start) {
            Some(index) => {
                if !spans[*index].2.is_empty() {
                    segment += 1;
                }
                skip_until = spans[*index].1;
            }
            None => {
                let child = &fragment[*start..*end];
                let is_run = child.starts_with("<w:r>") || child.starts_with("<w:r ");
                if is_run {
                    has_run[segment] = true;
                }
            }
        }
    }

    // 段尾边界：第 i 个有文字的保留内容的起点；最后一段是 </w:p> 之前
    let mut boundaries: Vec<usize> = spans
        .iter()
        .filter(|span| !span.2.is_empty())
        .map(|span| span.0)
        .collect();
    boundaries.push(fragment.len() - "</w:p>".len());

    let mut inserts: std::collections::HashMap<usize, String> = std::collections::HashMap::new();
    for (index, segment_text) in segments.iter().enumerate() {
        if segment_text.is_empty() || has_run.get(index).copied().unwrap_or(false) {
            continue;
        }
        let offset = boundaries.get(index).copied().unwrap_or(fragment.len());
        inserts.insert(
            offset,
            format!("<w:r>{}</w:r>", text_run_content(segment_text)),
        );
    }

    let mut out = String::new();
    let mut cursor = 0usize;
    let mut segment = 0usize;
    let mut written = vec![false; segments.len()];
    let mut skip_until = 0usize;
    for (start, end) in &children {
        if *start < skip_until {
            continue;
        }
        out.push_str(&fragment[cursor..*start]);
        if let Some(extra) = inserts.get(start) {
            out.push_str(extra);
        }
        if let Some(index) = span_index.get(start) {
            let (_, span_end, _) = &spans[*index];
            out.push_str(&fragment[*start..*span_end]);
            cursor = *span_end;
            skip_until = *span_end;
            if !spans[*index].2.is_empty() {
                segment += 1;
            }
            continue;
        }
        let child = &fragment[*start..*end];
        let is_run = child.starts_with("<w:r>") || child.starts_with("<w:r ");
        let segment_text = segments.get(segment).cloned().unwrap_or_default();
        if is_run && !written[segment] && !segment_text.is_empty() {
            out.push_str(&render_text_run(child, &segment_text));
            written[segment] = true;
        } else if !is_run {
            out.push_str(child);
        }
        cursor = *end;
    }
    if let Some(extra) = inserts.get(&(fragment.len() - "</w:p>".len())) {
        out.push_str(extra);
    }
    out.push_str(&fragment[cursor..]);
    Ok(out)
}

/// 段落里多个 run 格式不同时的文字替换：
/// 只改“改动落点”那个 run，其余 run（加粗、斜体、颜色…）原样保留。
/// 改动跨多个 run 时无法无损判断格式归属，拒绝。
fn patch_mixed_format_runs(
    fragment: &str,
    label: &str,
    text: &str,
    text_runs: &[(usize, usize)],
) -> Result<String, String> {
    let runs: Vec<(usize, usize, String)> = text_runs
        .iter()
        .map(|(start, end)| (*start, *end, parse_paragraph(&fragment[*start..*end]).text))
        .collect();
    let old: String = runs.iter().map(|run| run.2.as_str()).collect();
    if old == text {
        return Ok(fragment.to_string());
    }

    let old_chars: Vec<char> = old.chars().collect();
    let new_chars: Vec<char> = text.chars().collect();
    let mut prefix = 0usize;
    while prefix < old_chars.len()
        && prefix < new_chars.len()
        && old_chars[prefix] == new_chars[prefix]
    {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix < old_chars.len().saturating_sub(prefix)
        && suffix < new_chars.len().saturating_sub(prefix)
        && old_chars[old_chars.len() - 1 - suffix] == new_chars[new_chars.len() - 1 - suffix]
    {
        suffix += 1;
    }
    let old_end = old_chars.len() - suffix;
    let new_middle: String = new_chars[prefix..new_chars.len() - suffix].iter().collect();

    // 定位改动起点所在的 run（位置落在两个 run 之间时归到后一个 run）
    let mut cursor = 0usize;
    let mut target: Option<(usize, usize, usize)> = None; // run 下标、run 起始字符、run 内偏移
    for (index, (_, _, run)) in runs.iter().enumerate() {
        let len = run.chars().count();
        if prefix < cursor + len || (index + 1 == runs.len() && prefix <= cursor + len) {
            target = Some((index, cursor, prefix - cursor));
            break;
        }
        cursor += len;
    }
    let Some((index, run_start, inside)) = target else {
        return Err(format!("{label}的文本补丁定位失败；请改用「导出 Word」"));
    };
    let run_chars: Vec<char> = runs[index].2.chars().collect();
    if old_end > run_start + run_chars.len() {
        return Err(format!(
            "{label}的改动跨越了多种文字的格式，无法无损写回；请改用「导出 Word」"
        ));
    }

    let updated: String = run_chars[..inside]
        .iter()
        .chain(new_middle.chars().collect::<Vec<_>>().iter())
        .chain(run_chars[old_end - run_start..].iter())
        .collect();

    let (start, end, _) = runs[index];
    let replacement = render_text_run(&fragment[start..end], &updated);
    let mut out = String::new();
    out.push_str(&fragment[..start]);
    out.push_str(&replacement);
    out.push_str(&fragment[end..]);
    Ok(out)
}

/// 段落片段（`<w:p>…</w:p>`）改文本：保留 pPr 与首个文字 run 的 rPr；其余文字 run 合并。
/// `label` 只用于错误信息，例如“第 3 块”“表格 2 第 1 行第 2 列”。
fn patch_paragraph_fragment(
    fragment: &str,
    label: &str,
    text: &str,
) -> Result<String, String> {
    // 只收集段落的直接子 run：超链接/内容控件/修订/域里的 run 由 special 分支保留。
    let run_ranges: Vec<(usize, usize)> = direct_children(fragment, b"p", b"r");

    // 超链接 / 简单域 / 内容控件 / 修订 / 图片 / 复杂域：这些内容原样保留，
    // 只替换它们之间的普通文字。
    let specials = paragraph_specials(fragment);
    let has_fields = run_ranges
        .iter()
        .any(|(start, end)| is_field_run(&fragment[*start..*end]));
    if !specials.is_empty() || has_fields {
        return patch_paragraph_specials(fragment, label, text, &run_ranges, &specials);
    }

    let new_content = text_run_content(text);
    if run_ranges.is_empty() {
        // 空段落：在 </w:p> 前插入一个 run
        let insert = fragment.len() - "</w:p>".len();
        return Ok(format!(
            "{}{}{}",
            &fragment[..insert],
            format!("<w:r>{new_content}</w:r>"),
            &fragment[insert..]
        ));
    }

    // 脚注/尾注/批注里的编号或引用标记必须原样保留，
    // 否则补丁后编号会消失（脚注 footnoteRef、尾注 endnoteRef、批注 annotationRef）。
    let is_marker = |run: &str| {
        run.contains("<w:footnoteRef")
            || run.contains("<w:endnoteRef")
            || run.contains("<w:annotationRef")
    };
    let marker_runs: Vec<(usize, usize)> = run_ranges
        .iter()
        .copied()
        .filter(|(start, end)| is_marker(&fragment[*start..*end]))
        .collect();
    let text_runs: Vec<(usize, usize)> = run_ranges
        .iter()
        .copied()
        .filter(|(start, end)| !is_marker(&fragment[*start..*end]))
        .collect();

    // 多个文字 run 的格式不同时，不做整段合并（会丢局部加粗/斜体），
    // 改为只改写“改动落点所在的 run”，其余 run 原样保留。
    let signature = text_runs
        .first()
        .map(|(start, end)| run_rpr(&fragment[*start..*end]).to_string())
        .unwrap_or_default();
    let formats_differ = text_runs
        .iter()
        .skip(1)
        .any(|(start, end)| run_rpr(&fragment[*start..*end]) != signature);
    if formats_differ && marker_runs.is_empty() {
        return patch_mixed_format_runs(fragment, label, text, &text_runs);
    }
    if formats_differ {
        return Err(format!(
            "{label}含多种 run 格式，暂不支持整段文本补丁；请改用「导出 Word」"
        ));
    }
    let (open_tag, rpr) = match text_runs.first() {
        Some((start, end)) => {
            let run = &fragment[*start..*end];
            let open_end = run.find('>').map(|value| value + 1).unwrap_or(3);
            (run[..open_end].to_string(), signature.clone())
        }
        None => ("<w:r>".to_string(), String::new()),
    };
    let new_run = format!("{open_tag}{rpr}{new_content}</w:r>");

    if marker_runs.is_empty() {
        // 普通段落：保留第一个 run 的位置与格式，其余 run 删除
        let mut out = String::new();
        let mut position = 0;
        for (run_index, (start, end)) in run_ranges.iter().enumerate() {
            out.push_str(&fragment[position..*start]);
            if run_index == 0 {
                out.push_str(&new_run);
            }
            position = *end;
        }
        out.push_str(&fragment[position..]);
        return Ok(out);
    }

    // 带编号标记的段落：标记 run 原样保留，文字 run 合并成一个新 run 放在标记之后
    let marker_end = marker_runs.last().map(|(_, end)| *end).unwrap_or(0);
    let mut out = String::new();
    let mut position = 0;
    let mut inserted = false;
    for (start, end) in &run_ranges {
        out.push_str(&fragment[position..*start]);
        if marker_runs.iter().any(|(m, _)| m == start) {
            out.push_str(&fragment[*start..*end]);
        }
        position = *end;
        if !inserted && *end >= marker_end {
            out.push_str(&new_run);
            inserted = true;
        }
    }
    out.push_str(&fragment[position..]);
    Ok(out)
}

/// 直接子元素的字节范围（按 XML 深度，跳过嵌套同名元素，例如单元格里的嵌套表格）。
fn direct_children(xml: &str, parent: &[u8], child: &[u8]) -> Vec<(usize, usize)> {
    let mut reader = Reader::from_str(xml);
    let mut depth = 0usize;
    let mut parent_depth = 0usize;
    let mut in_parent = false;
    let mut open: Option<(usize, usize)> = None;
    let mut out = Vec::new();
    loop {
        let position = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                depth += 1;
                let name = event.local_name();
                let name = name.as_ref();
                if name == parent && !in_parent {
                    in_parent = true;
                    parent_depth = depth;
                } else if in_parent && depth == parent_depth + 1 && name == child {
                    open = Some((position, depth));
                }
            }
            Ok(Event::Empty(event)) => {
                let name = event.local_name();
                let name = name.as_ref();
                if open.is_none() && in_parent && depth == parent_depth && name == child {
                    out.push((position, reader.buffer_position() as usize));
                }
            }
            Ok(Event::End(event)) => {
                if let Some((start, open_depth)) = open {
                    if depth == open_depth && event.local_name().as_ref() == child {
                        out.push((start, reader.buffer_position() as usize));
                        open = None;
                    }
                }
                if in_parent && depth == parent_depth && event.local_name().as_ref() == parent {
                    in_parent = false;
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    out
}

/// 把单元格里的文本清空（保留 tcPr 与段落属性），用于新增行/列。
fn clear_cell_text(xml: &str) -> String {
    let mut out = String::new();
    let mut cursor = 0usize;
    let mut search = 0usize;
    while let Some(offset) = xml[search..].find("<w:t") {
        let start = search + offset;
        let after = &xml[start..];
        // 跳过 </w:tr>、<w:tc> 这类前缀相同的标签
        if !(after.starts_with("<w:t>") || after.starts_with("<w:t ")) {
            search = start + 4;
            continue;
        }
        let Some(close_offset) = xml[start..].find("</w:t>") else {
            break;
        };
        let end = start + close_offset + "</w:t>".len();
        out.push_str(&xml[cursor..start]);
        out.push_str("<w:t xml:space=\"preserve\"></w:t>");
        cursor = end;
        search = end;
    }
    out.push_str(&xml[cursor..]);
    out
}

/// 表格网格：行/单元格都是 fragment 内字节范围，不要求无合并（合并/拆分要用）。
struct TableGrid {
    start: usize,
    end: usize,
    fragment: String,
    rows: Vec<(usize, usize)>,
    cells: Vec<Vec<(usize, usize)>>,
}

fn table_grid(document: &str, index: usize) -> Result<TableGrid, String> {
    let ranges = body_block_ranges(document);
    let table = ranges
        .get(index)
        .ok_or_else(|| format!("块索引越界: {index}"))?;
    if table.kind != "table" {
        return Err(format!("块索引 {index} 不是表格（是 {}）", table.kind));
    }
    let fragment = document[table.start..table.end].to_string();
    let rows = direct_children(&fragment, b"tbl", b"tr");
    if rows.is_empty() {
        return Err(format!("第 {index} 块表格没有行"));
    }
    let cells: Vec<Vec<(usize, usize)>> = rows
        .iter()
        .map(|(start, end)| {
            direct_children(&fragment[*start..*end], b"tr", b"tc")
                .into_iter()
                .map(|(cell_start, cell_end)| (start + cell_start, start + cell_end))
                .collect()
        })
        .collect();
    let width = cells[0].len();
    if width == 0 {
        return Err(format!("第 {index} 块表格存在没有单元格的行"));
    }
    Ok(TableGrid {
        start: table.start,
        end: table.end,
        fragment,
        rows,
        cells,
    })
}

fn cell_open_tag(cell: &str) -> &str {
    let end = cell.find('>').map(|value| value + 1).unwrap_or(cell.len());
    &cell[..end]
}

/// `<w:tcPr>…</w:tcPr>` 元素本身（没有则空串）。
fn tcpr_element(cell: &str) -> &str {
    let Some(start) = cell.find("<w:tcPr>") else {
        return "";
    };
    let Some(offset) = cell[start..].find("</w:tcPr>") else {
        return "";
    };
    &cell[start..start + offset + "</w:tcPr>".len()]
}

/// 单个元素（自闭合或成对）的结束位置；`start` 指向 `<`。
fn element_end(xml: &str, start: usize) -> Option<usize> {
    let gt = xml[start..].find('>')? + start;
    let tag = &xml[start..gt + 1];
    if tag.ends_with("/>") {
        return Some(gt + 1);
    }
    let name = tag[1..]
        .split([' ', '>', '\t', '\n'])
        .next()
        .unwrap_or_default();
    let close = format!("</{name}>");
    xml[gt + 1..].find(&close).map(|offset| gt + 1 + offset + close.len())
}

/// 从 XML 片段里删掉所有 `<w:name …/>` 或 `<w:name …>…</w:name>`。
fn remove_element(xml: &str, name: &str) -> String {
    let open = format!("<w:{name}");
    let mut out = String::new();
    let mut cursor = 0usize;
    while let Some(offset) = xml[cursor..].find(&open) {
        let start = cursor + offset;
        let Some(end) = element_end(xml, start) else {
            break;
        };
        out.push_str(&xml[cursor..start]);
        cursor = end;
    }
    out.push_str(&xml[cursor..]);
    out
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum VMerge {
    Remove,
    Continue,
    Restart,
}

/// 重写单元格的 `tcPr`：去掉旧的 gridSpan/vMerge，按需写入新的。
/// 插入点放在 `w:tcW` 之后，保持 OOXML 的元素顺序（tcW → gridSpan → vMerge）。
fn set_cell_props(cell: &str, grid_span: Option<usize>, v_merge: VMerge) -> String {
    let open_end = cell_open_tag(cell).len();
    let existing = cell.find("<w:tcPr>").and_then(|start| {
        let inner_start = start + "<w:tcPr>".len();
        cell[start..]
            .find("</w:tcPr>")
            .map(|offset| (start, inner_start, start + offset))
    });

    let mut insert = String::new();
    if let Some(span) = grid_span {
        insert.push_str(&format!("<w:gridSpan w:val=\"{span}\"/>"));
    }
    match v_merge {
        VMerge::Remove => {}
        VMerge::Continue => insert.push_str("<w:vMerge/>"),
        VMerge::Restart => insert.push_str("<w:vMerge w:val=\"restart\"/>"),
    }

    match existing {
        Some((tcp_start, inner_start, inner_end)) => {
            let content = &cell[inner_start..inner_end];
            let content = remove_element(&remove_element(content, "gridSpan"), "vMerge");
            // 插入点：tcW 之后；没有 tcW 就放到最前面
            let offset = content
                .find("<w:tcW")
                .and_then(|tcw| element_end(&content, tcw))
                .unwrap_or(0);
            let mut new_content = String::new();
            new_content.push_str(&content[..offset]);
            new_content.push_str(&insert);
            new_content.push_str(&content[offset..]);
            format!(
                "{}{}{}",
                &cell[..tcp_start],
                format!("<w:tcPr>{new_content}</w:tcPr>"),
                &cell[inner_end + "</w:tcPr>".len()..]
            )
        }
        None => format!(
            "{}{}{}",
            &cell[..open_end],
            format!("<w:tcPr>{insert}</w:tcPr>"),
            &cell[open_end..]
        ),
    }
}

/// 空的补位单元格（尽量沿用原格的 tcW 宽度）。
fn empty_cell_like(cell: &str) -> String {
    let width = tcpr_element(cell)
        .find("<w:tcW")
        .and_then(|start| {
            let props = tcpr_element(cell);
            element_end(props, start).map(|end| &props[start..end])
        })
        .unwrap_or("");
    if width.is_empty() {
        "<w:tc><w:p/></w:tc>".to_string()
    } else {
        format!("<w:tc><w:tcPr>{width}</w:tcPr><w:p/></w:tc>")
    }
}

/// 应用一组 (start,end,replacement) 编辑；倒序应用，前面的偏移不会被后面的改动破坏。
fn apply_edits(mut xml: String, mut edits: Vec<(usize, usize, String)>) -> String {
    edits.sort_by(|a, b| b.0.cmp(&a.0));
    for (start, end, replacement) in edits {
        xml.replace_range(start..end, &replacement);
    }
    xml
}

/// 找到从 `from` 开始的 `<w:name` 开标签（带边界判断，避免 del 命中 delText）。
fn find_open_tag(xml: &str, from: usize, name: &str) -> Option<usize> {
    let open = format!("<w:{name}");
    let mut search = from;
    while let Some(offset) = xml[search..].find(&open) {
        let start = search + offset;
        let after = &xml[start + open.len()..];
        if after.starts_with(' ') || after.starts_with('>') || after.starts_with('/') {
            return Some(start);
        }
        search = start + open.len();
    }
    None
}

/// 同名元素可能嵌套（嵌套表格的 w:tr/w:tc），按深度找到真正的结束位置。
fn element_range(xml: &str, start: usize, name: &str) -> Option<usize> {
    let tag_end = xml[start..].find('>').map(|value| start + value + 1)?;
    if xml[start..tag_end].ends_with("/>") {
        return Some(tag_end);
    }
    let close = format!("</w:{name}>");
    let mut depth = 1usize;
    let mut cursor = tag_end;
    while depth > 0 {
        let next_close = xml[cursor..].find(&close).map(|value| cursor + value);
        let next_open = find_open_tag(xml, cursor, name);
        match (next_open, next_close) {
            (Some(open), Some(close_at)) if open < close_at => {
                let end = xml[open..].find('>').map(|value| open + value + 1)?;
                if !xml[open..end].ends_with("/>") {
                    depth += 1;
                }
                cursor = end;
            }
            (_, Some(close_at)) => {
                depth -= 1;
                cursor = close_at + close.len();
            }
            _ => return None,
        }
    }
    Some(cursor)
}

/// 删除所有指定元素（含子元素）。
fn remove_element_bounded(xml: &str, name: &str) -> String {
    let mut out = String::new();
    let mut cursor = 0usize;
    while let Some(start) = find_open_tag(xml, cursor, name) {
        let Some(end) = element_range(xml, start, name) else {
            break;
        };
        out.push_str(&xml[cursor..start]);
        cursor = end;
    }
    out.push_str(&xml[cursor..]);
    out
}

/// 去掉指定元素的开始/结束标签，保留里面的内容（自闭合标签整体删除）。
fn unwrap_element(xml: &str, name: &str) -> String {
    let close = format!("</w:{name}>");
    let mut out = String::new();
    let mut cursor = 0usize;
    while let Some(start) = find_open_tag(xml, cursor, name) {
        let Some(tag_end) = xml[start..].find('>').map(|value| start + value + 1) else {
            break;
        };
        out.push_str(&xml[cursor..start]);
        if xml[start..tag_end].ends_with("/>") {
            cursor = tag_end;
            continue;
        }
        match xml[tag_end..].find(&close) {
            Some(offset) => {
                out.push_str(&xml[tag_end..tag_end + offset]);
                cursor = tag_end + offset + close.len();
            }
            None => cursor = tag_end,
        }
    }
    out.push_str(&xml[cursor..]);
    out
}

/// 取得 `w:trPr` / `w:tcPr` 这类属性元素的片段。
fn props_element<'a>(xml: &'a str, props: &str) -> Option<&'a str> {
    let start = find_open_tag(xml, 0, props)?;
    let end = element_end(xml, start)?;
    Some(&xml[start..end])
}

/// 删除带指定标记的行/单元格（例如行级 `<w:trPr><w:del/></w:trPr>`）。
fn remove_marked_elements(xml: &str, element: &str, props: &str, marker: &str) -> String {
    let mut out = String::new();
    let mut cursor = 0usize;
    while let Some(start) = find_open_tag(xml, cursor, element) {
        let Some(end) = element_range(xml, start, element) else {
            break;
        };
        let slice = &xml[start..end];
        let marked = props_element(slice, props)
            .map(|props| find_open_tag(props, 0, marker).is_some())
            .unwrap_or(false);
        out.push_str(&xml[cursor..start]);
        if !marked {
            out.push_str(slice);
        }
        cursor = end;
    }
    out.push_str(&xml[cursor..]);
    out
}

const CHANGE_ELEMENTS: [&str; 10] = [
    "rPrChange",
    "pPrChange",
    "tblPrChange",
    "tblPrExChange",
    "tblGridChange",
    "trPrChange",
    "tcPrChange",
    "sectPrChange",
    "numberingChange",
    "pPrChange",
];

/// 接受 / 拒绝全部修订：只动 document.xml 的修订标记，其余字节原样保留。
fn transform_revisions(xml: &str, accept: bool) -> Result<String, String> {
    let mut doc = xml.to_string();
    if accept {
        doc = remove_marked_elements(&doc, "tr", "trPr", "del");
        doc = remove_marked_elements(&doc, "tc", "tcPr", "cellDel");
        doc = remove_element_bounded(&doc, "cellIns");
        doc = remove_element_bounded(&doc, "del");
        doc = unwrap_element(&doc, "ins");
        doc = unwrap_element(&doc, "moveTo");
        doc = remove_element_bounded(&doc, "moveFrom");
        doc = remove_element_bounded(&doc, "moveFromRangeStart");
        doc = remove_element_bounded(&doc, "moveFromRangeEnd");
    } else {
        doc = remove_marked_elements(&doc, "tr", "trPr", "ins");
        doc = remove_marked_elements(&doc, "tc", "tcPr", "cellIns");
        doc = remove_element_bounded(&doc, "cellDel");
        doc = remove_element_bounded(&doc, "ins");
        doc = unwrap_element(&doc, "del");
        doc = unwrap_element(&doc, "moveFrom");
        doc = remove_element_bounded(&doc, "moveTo");
        doc = remove_element_bounded(&doc, "moveToRangeStart");
        doc = remove_element_bounded(&doc, "moveToRangeEnd");
        // 撤销删除后要把 delText 还原成普通文本
        doc = doc
            .replace("<w:delText", "<w:t")
            .replace("</w:delText>", "</w:t>");
    }
    for name in CHANGE_ELEMENTS {
        doc = remove_element_bounded(&doc, name);
    }

    // 宁可拒绝，也不要留下半成品：还有不认识的修订结构就报错
    let leftovers = [
        "ins",
        "del",
        "moveFrom",
        "moveTo",
        "cellIns",
        "cellDel",
        "rPrChange",
        "pPrChange",
        "trPrChange",
        "tcPrChange",
    ];
    let mut remaining: Vec<&str> = Vec::new();
    for name in leftovers {
        if find_open_tag(&doc, 0, name).is_some() {
            remaining.push(name);
        }
    }
    if !remaining.is_empty() {
        return Err(format!(
            "还有暂不支持的修订结构（{}），请用 Word 处理",
            remaining.join("、")
        ));
    }
    Ok(doc)
}

struct TableLayout {    fragment_start: usize,
    fragment_end: usize,
    fragment: String,
    rows: Vec<(usize, usize)>,
    cells_per_row: Vec<usize>,
}

fn table_layout(xml: &str, index: usize) -> Result<TableLayout, String> {
    let ranges = body_block_ranges(xml);
    let table = ranges
        .get(index)
        .ok_or_else(|| format!("块索引越界: {index}"))?;
    if table.kind != "table" {
        return Err(format!("块索引 {index} 不是表格（是 {}）", table.kind));
    }
    let fragment = xml[table.start..table.end].to_string();
    if fragment.contains("<w:gridSpan") || fragment.contains("<w:vMerge") {
        return Err(format!(
            "第 {index} 块表格含合并单元格，暂不支持结构补丁；请改用「导出 Word」"
        ));
    }
    let rows = direct_children(&fragment, b"tbl", b"tr");
    if rows.is_empty() {
        return Err(format!("第 {index} 块表格没有行"));
    }
    let mut cells_per_row = Vec::new();
    for (start, end) in &rows {
        cells_per_row.push(direct_children(&fragment[*start..*end], b"tr", b"tc").len());
    }
    if cells_per_row.iter().any(|count| *count == 0) {
        return Err(format!("第 {index} 块表格存在没有单元格的行"));
    }
    if cells_per_row.iter().any(|count| *count != cells_per_row[0]) {
        return Err(format!(
            "第 {index} 块表格各行单元格数不一致（可能是复杂表格），暂不支持结构补丁"
        ));
    }
    let grid_cols = direct_children(&fragment, b"tblGrid", b"gridCol");
    if !grid_cols.is_empty() && grid_cols.len() != cells_per_row[0] {
        return Err(format!(
            "第 {index} 块表格的网格列数与单元格数不一致（可能是复杂表格），暂不支持结构补丁"
        ));
    }
    Ok(TableLayout {
        fragment_start: table.start,
        fragment_end: table.end,
        fragment,
        rows,
        cells_per_row,
    })
}

fn splice(document: &str, layout: &TableLayout, fragment: String) -> String {
    format!(
        "{}{}{}",
        &document[..layout.fragment_start],
        fragment,
        &document[layout.fragment_end..]
    )
}

fn insert_table_row(
    document: &str,
    index: usize,
    row: usize,
    position: &str,
) -> Result<String, String> {
    let layout = table_layout(document, index)?;
    if row >= layout.rows.len() {
        return Err(format!("行号越界: {row}（共 {} 行）", layout.rows.len()));
    }
    let (start, end) = layout.rows[row];
    let cloned = clear_cell_text(&layout.fragment[start..end]);
    let at = if position == "before" { start } else { end };
    let mut fragment = layout.fragment.clone();
    fragment.insert_str(at, &cloned);
    Ok(splice(document, &layout, fragment))
}

fn delete_table_row(document: &str, index: usize, row: usize) -> Result<String, String> {
    let layout = table_layout(document, index)?;
    if layout.rows.len() <= 1 {
        return Err("表格只剩一行，不能删除".into());
    }
    let (start, end) = *layout
        .rows
        .get(row)
        .ok_or_else(|| format!("行号越界: {row}（共 {} 行）", layout.rows.len()))?;
    let mut fragment = layout.fragment.clone();
    fragment.replace_range(start..end, "");
    Ok(splice(document, &layout, fragment))
}

fn insert_table_column(
    document: &str,
    index: usize,
    col: usize,
    position: &str,
) -> Result<String, String> {
    let mut layout = table_layout(document, index)?;
    let count = layout.cells_per_row[0];
    if col >= count {
        return Err(format!("列号越界: {col}（共 {count} 列）"));
    }
    // 从后往前改行，避免前面的插入让后面的偏移失效
    let rows = layout.rows.clone();
    for (row_start, row_end) in rows.iter().rev() {
        let row_fragment = &layout.fragment[*row_start..*row_end];
        let cells = direct_children(row_fragment, b"tr", b"tc");
        let (cell_start, cell_end) = *cells
            .get(col)
            .ok_or_else(|| format!("第 {row_start} 行缺少第 {col} 列"))?;
        let cloned = clear_cell_text(&row_fragment[cell_start..cell_end]);
        let at = if position == "before" { cell_start } else { cell_end };
        let mut updated_row = row_fragment.to_string();
        updated_row.insert_str(at, &cloned);
        layout
            .fragment
            .replace_range(*row_start..*row_end, &updated_row);
    }

    // 表格网格同步加一列（在行编辑之后：grid 在 rows 之前，偏移未受影响）
    let grid = direct_children(&layout.fragment, b"tblGrid", b"gridCol");
    if !grid.is_empty() {
        let (grid_start, grid_end) = *grid.get(col).ok_or("表格网格列数不足")?;
        let mut grid_col = layout.fragment[grid_start..grid_end].to_string();
        if !grid_col.ends_with("/>") {
            grid_col = "<w:gridCol w:w=\"1200\"/>".to_string();
        }
        let at = if position == "before" { grid_start } else { grid_end };
        layout.fragment.insert_str(at, &grid_col);
    }
    let fragment = std::mem::take(&mut layout.fragment);
    Ok(splice(document, &layout, fragment))
}

fn delete_table_column(document: &str, index: usize, col: usize) -> Result<String, String> {
    let mut layout = table_layout(document, index)?;
    let count = layout.cells_per_row[0];
    if count <= 1 {
        return Err("表格只剩一列，不能删除".into());
    }
    if col >= count {
        return Err(format!("列号越界: {col}（共 {count} 列）"));
    }
    let rows = layout.rows.clone();
    for (row_start, row_end) in rows.iter().rev() {
        let row_fragment = &layout.fragment[*row_start..*row_end];
        let cells = direct_children(row_fragment, b"tr", b"tc");
        let (cell_start, cell_end) = *cells
            .get(col)
            .ok_or_else(|| format!("第 {row_start} 行缺少第 {col} 列"))?;
        let mut updated_row = row_fragment.to_string();
        updated_row.replace_range(cell_start..cell_end, "");
        layout
            .fragment
            .replace_range(*row_start..*row_end, &updated_row);
    }
    let grid = direct_children(&layout.fragment, b"tblGrid", b"gridCol");
    if let Some((grid_start, grid_end)) = grid.get(col).copied() {
        layout.fragment.replace_range(grid_start..grid_end, "");
    }
    let fragment = std::mem::take(&mut layout.fragment);
    Ok(splice(document, &layout, fragment))
}

/// 单元格底纹：从 tcPr 的 `w:shd@w:fill` 读 RRGGBB（auto/空视为无）。
fn cell_fill(cell: &str) -> Option<String> {
    let props = tcpr_element(cell);
    let mut finder = 0usize;
    while let Some(offset) = props[finder..].find("<w:shd") {
        let start = finder + offset;
        let after = &props[start + "<w:shd".len()..];
        if !(after.starts_with(' ') || after.starts_with('/')) {
            finder = start + 6;
            continue;
        }
        let end = props[start..].find('>').map(|value| start + value + 1)?;
        let value = attr_of(&props[start..end], "w:fill=")?;
        let value = value.trim().trim_start_matches('#').to_ascii_uppercase();
        if value.is_empty() || value.eq_ignore_ascii_case("auto") {
            return None;
        }
        return Some(value);
    }
    None
}

/// 设置/清除单元格底纹（`w:shd`），保持 tcPr 内元素顺序。
fn set_cell_fill(cell: &str, fill: Option<&str>) -> String {
    let Some((tcp_start, inner_start, inner_end)) = cell.find("<w:tcPr>").and_then(|start| {
        let inner_start = start + "<w:tcPr>".len();
        cell[start..]
            .find("</w:tcPr>")
            .map(|offset| (start, inner_start, start + offset))
    }) else {
        // 没有 tcPr：新建一个，底纹放最前（tcPr 内仅 shd 时顺序无冲突）
        let open_end = cell_open_tag(cell).len();
        let shading = fill
            .map(|value| format!("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{value}\"/>"))
            .unwrap_or_default();
        return format!(
            "{}{}{}",
            &cell[..open_end],
            format!("<w:tcPr>{shading}</w:tcPr>"),
            &cell[open_end..]
        );
    };

    let content = &cell[inner_start..inner_end];
    let content = remove_element_bounded(content, "shd");
    let trimmed_end = content.trim_end().len();
    let mut new_content = content[..trimmed_end].to_string();
    if let Some(value) = fill {
        // 插在 tcW/gridSpan/vMerge/tcBorders 之后（这些元素的 schema 顺序都在 shd 前）
        let mut insert_at = 0usize;
        for tag in ["tcW", "gridSpan", "hMerge", "vMerge", "tcBorders"] {
            if let Some(start) = find_open_tag(&new_content, 0, tag) {
                if let Some(end) = element_end(&new_content, start) {
                    insert_at = insert_at.max(end);
                }
            }
        }
        let shading = format!("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{value}\"/>");
        new_content.insert_str(insert_at, &shading);
    }
    format!(
        "{}{}{}",
        &cell[..tcp_start],
        format!("<w:tcPr>{new_content}</w:tcPr>"),
        &cell[inner_end + "</w:tcPr>".len()..]
    )
}

/// 改单个单元格底纹；`fill` 为空表示清除底纹。
fn patch_cell_fill(
    document: &str,
    index: usize,
    row: usize,
    col: usize,
    fill: Option<&str>,
) -> Result<String, String> {
    let (cell_start, cell_end) = cell_range(document, index, row, col)?;
    let cell = &document[cell_start..cell_end];
    let normalized = fill
        .map(|value| value.trim().trim_start_matches('#').to_ascii_uppercase())
        .filter(|value| !value.is_empty());
    if let Some(value) = normalized.as_deref() {
        if !(value.len() == 6 && value.chars().all(|ch| ch.is_ascii_hexdigit())) {
            return Err(format!("底纹颜色必须是 RRGGBB（如 F5F5F5），收到 {value}"));
        }
    }
    let patched = set_cell_fill(cell, normalized.as_deref());
    Ok(format!(
        "{}{}{}",
        &document[..cell_start],
        patched,
        &document[cell_end..]
    ))
}

/// 单元格文本：把格内各段文本用换行拼起来（表格单元格里可以有多段）。
fn cell_text_of(cell: &str) -> String {
    direct_children(cell, b"tc", b"p")
        .iter()
        .map(|(start, end)| parse_paragraph(&cell[*start..*end]).text)
        .collect::<Vec<_>>()
        .join("\n")
}

/// 定位单元格在文档里的绝对字节范围（文本编辑不要求表格无合并，合并单元格也可以改字）。
fn cell_range(
    document: &str,
    index: usize,
    row: usize,
    col: usize,
) -> Result<(usize, usize), String> {
    let ranges = body_block_ranges(document);
    let table = ranges
        .get(index)
        .ok_or_else(|| format!("块索引越界: {index}"))?;
    if table.kind != "table" {
        return Err(format!("块索引 {index} 不是表格（是 {}）", table.kind));
    }
    let fragment = &document[table.start..table.end];
    let rows = direct_children(fragment, b"tbl", b"tr");
    let (row_start, row_end) = *rows
        .get(row)
        .ok_or_else(|| format!("行号越界: {row}（共 {} 行）", rows.len()))?;
    let cells = direct_children(&fragment[row_start..row_end], b"tr", b"tc");
    let (cell_start, cell_end) = *cells.get(col).ok_or_else(|| {
        format!(
            "列号越界: {col}（表格 {index} 第 {row} 行共 {} 列）",
            cells.len()
        )
    })?;
    let base = table.start + row_start;
    Ok((base + cell_start, base + cell_end))
}

/// 改单元格文本：只动目标格内的第一段（保留 tcPr、段落属性与 run 格式）。
fn patch_cell_text(
    document: &str,
    index: usize,
    row: usize,
    col: usize,
    text: &str,
) -> Result<String, String> {
    let (cell_start, cell_end) = cell_range(document, index, row, col)?;
    let cell = &document[cell_start..cell_end];
    let paragraphs = direct_children(cell, b"tc", b"p");
    let Some((first_start, first_end)) = paragraphs.first().copied() else {
        return Err(format!(
            "表格 {index} 第 {row} 行第 {col} 列的单元格没有段落，暂不支持写入文本"
        ));
    };
    // 多段单元格：只允许其它段是空段，否则写回会丢内容
    for (start, end) in paragraphs.iter().skip(1) {
        if !parse_paragraph(&cell[*start..*end]).text.trim().is_empty() {
            return Err(format!(
                "表格 {index} 第 {row} 行第 {col} 列的单元格有多个段落，暂不支持整体改文本；请用 Word 编辑"
            ));
        }
    }
    let label = format!("表格 {index} 第 {row} 行第 {col} 列的段落");
    let patched_paragraph = patch_paragraph_fragment(&cell[first_start..first_end], &label, text)?;
    let patched_cell = format!(
        "{}{}{}",
        &cell[..first_start],
        patched_paragraph,
        &cell[first_end..]
    );
    Ok(format!(
        "{}{}{}",
        &document[..cell_start],
        patched_cell,
        &document[cell_end..]
    ))
}

/// 单元格的横向合并跨度（gridSpan），默认 1。
fn cell_grid_span(cell: &str) -> usize {
    let props = tcpr_element(cell);
    let Some(start) = props.find("<w:gridSpan") else {
        return 1;
    };
    let Some(end) = element_end(props, start) else {
        return 1;
    };
    let tag = &props[start..end];
    tag.split("w:val=\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .and_then(|value| value.parse().ok())
        .unwrap_or(1)
}

fn cell_vmerge(cell: &str) -> Option<VMerge> {
    let props = tcpr_element(cell);
    let start = props.find("<w:vMerge")?;
    let end = element_end(props, start).unwrap_or(props.len());
    Some(if props[start..end].contains("restart") {
        VMerge::Restart
    } else {
        VMerge::Continue
    })
}

/// 合并矩形区域：横向写 `gridSpan`，纵向写 `vMerge restart` + 续接格。
fn merge_table_cells(
    document: &str,
    index: usize,
    row: usize,
    col: usize,
    rows: usize,
    cols: usize,
) -> Result<String, String> {
    if rows == 0 || cols == 0 {
        return Err("合并区域的行数/列数必须大于 0".into());
    }
    if rows == 1 && cols == 1 {
        return Err("合并区域至少要有 2 个单元格".into());
    }
    let grid = table_grid(document, index)?;
    let height = grid.rows.len();
    if row + rows > height {
        return Err(format!(
            "行越界: 从第 {row} 行开始合并 {rows} 行（共 {height} 行）"
        ));
    }
    for r in row..row + rows {
        let count = grid.cells[r].len();
        if col + cols > count {
            return Err(format!(
                "列越界: 第 {r} 行从第 {col} 列开始合并 {cols} 列（该行共 {count} 列）"
            ));
        }
        for c in col..col + cols {
            let (start, end) = grid.cells[r][c];
            let cell = &grid.fragment[start..end];
            if cell_grid_span(cell) > 1 || cell_vmerge(cell).is_some() {
                return Err(format!(
                    "合并区域包含已合并的单元格（第 {r} 行第 {c} 列），请先拆分"
                ));
            }
        }
    }

    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let (top_start, top_end) = grid.cells[row][col];
    let top = &grid.fragment[top_start..top_end];
    edits.push((
        top_start,
        top_end,
        set_cell_props(
            top,
            (cols > 1).then_some(cols),
            if rows > 1 { VMerge::Restart } else { VMerge::Remove },
        ),
    ));
    for c in (col + 1)..(col + cols) {
        let (start, end) = grid.cells[row][c];
        edits.push((start, end, String::new()));
    }
    for r in (row + 1)..(row + rows) {
        let (start, end) = grid.cells[r][col];
        let cell = &grid.fragment[start..end];
        let props = set_cell_props(cell, (cols > 1).then_some(cols), VMerge::Continue);
        // 续接格只保留 tcPr 与一个空段落，文字由最上面的 restart 格显示
        let continuation = format!(
            "{}{}<w:p/></w:tc>",
            cell_open_tag(cell),
            tcpr_element(&props)
        );
        edits.push((start, end, continuation));
        for c in (col + 1)..(col + cols) {
            let (start, end) = grid.cells[r][c];
            edits.push((start, end, String::new()));
        }
    }

    let fragment = apply_edits(grid.fragment.clone(), edits);
    Ok(format!(
        "{}{}{}",
        &document[..grid.start],
        fragment,
        &document[grid.end..]
    ))
}

/// 拆分合并单元格：去掉目标格的 gridSpan/vMerge，按跨度补回空单元格。
fn split_table_cell(
    document: &str,
    index: usize,
    row: usize,
    col: usize,
) -> Result<String, String> {
    let grid = table_grid(document, index)?;
    let height = grid.rows.len();
    if row >= height {
        return Err(format!("行号越界: {row}（共 {height} 行）"));
    }
    if col >= grid.cells[row].len() {
        return Err(format!(
            "列号越界: {col}（第 {row} 行共 {} 列）",
            grid.cells[row].len()
        ));
    }

    // 指到纵向合并的续接格时，向上找到 restart 格再拆
    let mut row = row;
    let cell_at = |r: usize| {
        grid.cells[r]
            .get(col)
            .map(|(start, end)| &grid.fragment[*start..*end])
    };
    let Some(first) = cell_at(row) else {
        return Err(format!("第 {row} 行缺少第 {col} 列"));
    };
    if cell_vmerge(first) == Some(VMerge::Continue) {
        loop {
            if row == 0 {
                return Err("找不到纵向合并的起始单元格，请重新打开该文档".into());
            }
            row -= 1;
            let Some(cell) = cell_at(row) else {
                return Err("纵向合并的结构异常，请用 Word 编辑".into());
            };
            match cell_vmerge(cell) {
                Some(VMerge::Continue) => continue,
                Some(VMerge::Restart) => break,
                _ => return Err("纵向合并的结构异常，请用 Word 编辑".into()),
            }
        }
    }

    let target = cell_at(row).ok_or_else(|| format!("第 {row} 行缺少第 {col} 列"))?;
    let span_cols = cell_grid_span(target);
    let vmerge = cell_vmerge(target);
    if vmerge.is_none() && span_cols <= 1 {
        return Err(format!(
            "表格 {index} 第 {row} 行第 {col} 列的单元格没有合并，无需拆分"
        ));
    }
    let mut span_rows = 1usize;
    if vmerge == Some(VMerge::Restart) {
        for r in (row + 1)..height {
            match cell_at(r).and_then(cell_vmerge) {
                Some(VMerge::Continue) => span_rows += 1,
                _ => break,
            }
        }
    }

    let filler = empty_cell_like(target);
    let extras = filler.repeat(span_cols.saturating_sub(1));
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for r in row..row + span_rows {
        let (start, end) = grid.cells[r][col];
        let cleared = set_cell_props(&grid.fragment[start..end], None, VMerge::Remove);
        edits.push((start, end, format!("{cleared}{extras}")));
    }
    let fragment = apply_edits(grid.fragment.clone(), edits);
    Ok(format!(
        "{}{}{}",
        &document[..grid.start],
        fragment,
        &document[grid.end..]
    ))
}

/// 改脚注/尾注/批注里某一段的文字：保留标记 run 和其它内容。
fn patch_note_text(
    xml: &str,
    element: &str,
    note_id: &str,
    index: usize,
    text: &str,
    min_id: i64,
) -> Result<String, String> {
    let valid_id = note_id
        .parse::<i64>()
        .map(|value| value >= min_id)
        .unwrap_or(false);
    if !valid_id {
        return Err(format!("不能修改分隔符或不存在的 {element} id: {note_id}"));
    }
    for (id, start, end) in note_elements(xml, element) {
        if id != note_id {
            continue;
        }
        let slice = &xml[start..end];
        let ranges = root_block_ranges(slice, element.as_bytes());
        let paragraph = ranges
            .get(index)
            .ok_or_else(|| format!("{element} {note_id} 没有第 {index} 段"))?;
        if paragraph.kind != "paragraph" {
            return Err(format!(
                "{element} {note_id} 第 {index} 段不是段落（是 {}）",
                paragraph.kind
            ));
        }
        let patched = patch_paragraph_fragment(
            &slice[paragraph.start..paragraph.end],
            &format!("{element} {note_id} 第 {index} 段"),
            text,
        )?;
        let new_slice = format!(
            "{}{}{}",
            &slice[..paragraph.start],
            patched,
            &slice[paragraph.end..]
        );
        return Ok(format!("{}{}{}", &xml[..start], new_slice, &xml[end..]));
    }
    Err(format!("找不到 {element} id={note_id}"))
}

/// 修改单个顶层段落的直接格式：pPr/rPr + 每个 run 的 rPr。
fn patch_paragraph_xml(xml: &str, index: usize, font: Option<&str>, size_pt: Option<f32>) -> Result<String, String> {
    let ranges = body_block_ranges(xml);
    let paragraph = ranges
        .get(index)
        .ok_or_else(|| format!("块索引越界: {index}"))?;
    if paragraph.kind != "paragraph" {
        return Err(format!(
            "块索引 {index} 不是段落（是 {}），set_paragraph_font 只能改段落/标题",
            paragraph.kind
        ));
    }
    let fragment = &xml[paragraph.start..paragraph.end];

    // 逐个 run 打补丁
    let mut patched = fragment.to_string();
    let mut search = 0;
    loop {
        let Some(offset) = patched[search..].find("<w:r>").or_else(|| patched[search..].find("<w:r ")) else {
            break;
        };
        let run_start = search + offset;
        let Some(run_end_offset) = patched[run_start..].find("</w:r>") else {
            break;
        };
        let run_end = run_start + run_end_offset + "</w:r>".len();
        let run = &patched[run_start..run_end];
        let updated = match run.find("<w:rPr>") {
            Some(rpr_start) => {
                let rpr_end = run[rpr_start..]
                    .find("</w:rPr>")
                    .map(|value| rpr_start + value + "</w:rPr>".len())
                    .ok_or("run rPr 缺少结束标签")?;
                let rpr = upsert_rpr(&run[rpr_start..rpr_end], font, size_pt);
                format!("{}{}{}", &run[..rpr_start], rpr, &run[rpr_end..])
            }
            None => {
                // 插在 <w:r> 之后（<w:r> 可能是 <w:r ...>）
                let open_end = run.find('>').map(|value| value + 1).unwrap_or(3);
                format!(
                    "{}{}{}",
                    &run[..open_end],
                    format!("<w:rPr>{}</w:rPr>", upsert_rpr("", font, size_pt)),
                    &run[open_end..]
                )
            }
        };
        patched = format!("{}{}{}", &patched[..run_start], updated, &patched[run_end..]);
        search = run_start + updated.len();
    }

    // 段落标记 rPr（pPr/rPr）
    let ppr_patch = match patched.find("<w:pPr>") {
        Some(ppr_start) => {
            let ppr_end = patched[ppr_start..]
                .find("</w:pPr>")
                .map(|value| ppr_start + value + "</w:pPr>".len())
                .ok_or("pPr 缺少结束标签")?;
            let ppr = &patched[ppr_start..ppr_end];
            match ppr.find("<w:rPr>") {
                Some(rpr_start) => {
                    let rpr_end = ppr[rpr_start..]
                        .find("</w:rPr>")
                        .map(|value| rpr_start + value + "</w:rPr>".len())
                        .ok_or("pPr/rPr 缺少结束标签")?;
                    let rpr = upsert_rpr(&ppr[rpr_start..rpr_end], font, size_pt);
                    format!("{}{}{}", &ppr[..rpr_start], rpr, &ppr[rpr_end..])
                }
                None => format!(
                    "{}{}{}",
                    &ppr[..ppr.len() - "</w:pPr>".len()],
                    format!("<w:rPr>{}</w:rPr>", upsert_rpr("", font, size_pt)),
                    "</w:pPr>"
                ),
            }
        }
        None => format!("<w:pPr><w:rPr>{}</w:rPr></w:pPr>", upsert_rpr("", font, size_pt)),
    };
    let patched = match patched.find("<w:pPr>") {
        Some(ppr_start) => {
            let ppr_end = patched[ppr_start..]
                .find("</w:pPr>")
                .map(|value| ppr_start + value + "</w:pPr>".len())
                .unwrap_or(ppr_start);
            format!("{}{}{}", &patched[..ppr_start], ppr_patch, &patched[ppr_end..])
        }
        None => {
            let open_end = patched.find('>').map(|value| value + 1).unwrap_or(0);
            format!("{}{}{}", &patched[..open_end], ppr_patch, &patched[open_end..])
        }
    };

    Ok(format!(
        "{}{}{}",
        &xml[..paragraph.start],
        patched,
        &xml[paragraph.end..]
    ))
}

/// 对 docx 应用字体补丁，返回新包字节、摘要与实际改动的 part。
pub(crate) fn patch_bytes(
    bytes: &[u8],
    ops: &Value,
) -> Result<(Vec<u8>, Vec<String>, Vec<String>), String> {
    let ops: Vec<PatchOp> = serde_json::from_value(ops.clone())
        .map_err(|error| format!("补丁参数不合法: {error}"))?;
    if ops.is_empty() {
        return Err("补丁列表为空".into());
    }
    let parts = read_zip(bytes)?;
    let mut replacements: HashMap<String, Vec<u8>> = HashMap::new();
    let mut summaries = Vec::new();

    let mut document = parts
        .get(DOCUMENT_PART)
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .ok_or("缺少 word/document.xml")?;
    let mut styles = parts
        .get(STYLES_PART)
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .unwrap_or_default();
    let mut document_dirty = false;
    let mut styles_dirty = false;
    // 页眉/页脚等 part 的文本缓存：多次改同一个 part 不会互相覆盖
    let mut part_docs: HashMap<String, String> = HashMap::new();
    let mut part_dirty: HashSet<String> = HashSet::new();
    // 整体替换的图片 part
    let mut replaced_images: HashSet<String> = HashSet::new();

    for op in ops {
        match op.op.as_str() {
            "set_style_font" => {
                let style_id = op.style_id.as_deref().ok_or("set_style_font 需要 styleId")?;
                let font = op.font.as_deref();
                if font.is_none() && op.size_pt.is_none() {
                    return Err("set_style_font 需要 font 或 sizePt".into());
                }
                styles = patch_style_xml(&styles, style_id, font, op.size_pt)?;
                styles_dirty = true;
                let mut touched = 0usize;
                // 默认同时刷新直接格式，否则已排版的文档看不到变化（Word 中直接格式优先）。
                if op.include_direct.unwrap_or(true) {
                    let ranges = body_block_ranges(&document);
                    let indices: Vec<usize> = ranges
                        .iter()
                        .enumerate()
                        .filter(|(_, range)| range.kind == "paragraph")
                        .filter(|(_, range)| {
                            parse_paragraph(&document[range.start..range.end]).style_id.as_deref()
                                == Some(style_id)
                        })
                        .map(|(index, _)| index)
                        .collect();
                    for index in indices {
                        document = patch_paragraph_xml(&document, index, font, op.size_pt)?;
                        touched += 1;
                    }
                    if touched > 0 {
                        document_dirty = true;
                    }
                }
                summaries.push(format!(
                    "样式 {style_id} → {}{}（同步直接格式 {touched} 段）",
                    font.unwrap_or("字号不变"),
                    op.size_pt.map(|size| format!(" {size}pt")).unwrap_or_default()
                ));
            }
            "set_paragraph_font" => {
                let index = op.index.ok_or("set_paragraph_font 需要 index")?;
                let font = op.font.as_deref();
                if font.is_none() && op.size_pt.is_none() {
                    return Err("set_paragraph_font 需要 font 或 sizePt".into());
                }
                document = patch_paragraph_xml(&document, index, font, op.size_pt)?;
                document_dirty = true;
                summaries.push(format!(
                    "第 {index} 段 → {}{}",
                    font.unwrap_or("字号不变"),
                    op.size_pt.map(|size| format!(" {size}pt")).unwrap_or_default()
                ));
            }
            "set_paragraph_text" => {
                let index = op.index.ok_or("set_paragraph_text 需要 index")?;
                let text = op.text.as_deref().ok_or("set_paragraph_text 需要 text")?;
                document = patch_paragraph_text(&document, index, text)?;
                document_dirty = true;
                summaries.push(format!("第 {index} 段文本已更新"));
            }
            "set_cell_text" => {
                let index = op.index.ok_or("set_cell_text 需要 index（表格所在块下标）")?;
                let row = op.row.ok_or("set_cell_text 需要 row")?;
                let col = op.col.ok_or("set_cell_text 需要 col")?;
                let text = op.text.as_deref().ok_or("set_cell_text 需要 text")?;
                document = patch_cell_text(&document, index, row, col, text)?;
                document_dirty = true;
                summaries.push(format!("表格 {index}：第 {row} 行第 {col} 列文本已更新"));
            }
            "merge_table_cells" => {
                let index = op.index.ok_or("merge_table_cells 需要 index（表格所在块下标）")?;
                let row = op.row.ok_or("merge_table_cells 需要 row")?;
                let col = op.col.ok_or("merge_table_cells 需要 col")?;
                let rows = op.rows.ok_or("merge_table_cells 需要 rows")?;
                let cols = op.cols.ok_or("merge_table_cells 需要 cols")?;
                document = merge_table_cells(&document, index, row, col, rows, cols)?;
                document_dirty = true;
                summaries.push(format!(
                    "表格 {index}：合并第 {row} 行第 {col} 列起的 {rows}×{cols} 区域"
                ));
            }
            "split_table_cell" => {
                let index = op.index.ok_or("split_table_cell 需要 index（表格所在块下标）")?;
                let row = op.row.ok_or("split_table_cell 需要 row")?;
                let col = op.col.ok_or("split_table_cell 需要 col")?;
                document = split_table_cell(&document, index, row, col)?;
                document_dirty = true;
                summaries.push(format!("表格 {index}：拆分第 {row} 行第 {col} 列的合并单元格"));
            }
            "set_part_text" => {
                let part = op.part.as_deref().ok_or("set_part_text 需要 part")?;
                let index = op.index.ok_or("set_part_text 需要 index")?;
                let text = op.text.as_deref().ok_or("set_part_text 需要 text")?;
                let is_header = part.starts_with("word/header");
                let is_footer = part.starts_with("word/footer");
                if !(part.ends_with(".xml") && (is_header || is_footer)) {
                    return Err(format!(
                        "set_part_text 只支持页眉/页脚 part（收到 {part}）"
                    ));
                }
                let xml = match part_docs.get(part) {
                    Some(xml) => xml.clone(),
                    None => {
                        let raw = parts
                            .get(part)
                            .ok_or_else(|| format!("找不到 part: {part}"))?;
                        String::from_utf8_lossy(raw).into_owned()
                    }
                };
                let root: &[u8] = if is_header { b"hdr" } else { b"ftr" };
                let patched = patch_part_paragraph_text(
                    &xml,
                    root,
                    index,
                    &format!("{part} 第 {index} 段"),
                    text,
                )?;
                part_docs.insert(part.to_string(), patched);
                part_dirty.insert(part.to_string());
                summaries.push(format!("{part}：第 {index} 段文本已更新"));
            }
            "set_note_text" => {
                let kind = op.note_kind.as_deref().ok_or("set_note_text 需要 noteKind")?;
                let note_id = op.note_id.as_deref().ok_or("set_note_text 需要 noteId")?;
                let index = op.index.ok_or("set_note_text 需要 index")?;
                let text = op.text.as_deref().ok_or("set_note_text 需要 text")?;
                let (part, element, min_id) = match kind {
                    "footnote" => ("word/footnotes.xml", "footnote", 1),
                    "endnote" => ("word/endnotes.xml", "endnote", 1),
                    "comment" => ("word/comments.xml", "comment", 0),
                    other => {
                        return Err(format!(
                            "noteKind 只能是 footnote / endnote / comment（收到 {other}）"
                        ))
                    }
                };
                let xml = match part_docs.get(part) {
                    Some(xml) => xml.clone(),
                    None => {
                        let raw = parts
                            .get(part)
                            .ok_or_else(|| format!("文档没有{kind}（缺少 {part}）"))?;
                        String::from_utf8_lossy(raw).into_owned()
                    }
                };
                let patched = patch_note_text(&xml, element, note_id, index, text, min_id)?;
                part_docs.insert(part.to_string(), patched);
                part_dirty.insert(part.to_string());
                summaries.push(format!("{element} {note_id}：第 {index} 段文本已更新"));
            }
            "replace_image" => {
                let part = op.part.as_deref().ok_or("replace_image 需要 part")?;
                let data = op
                    .data_base64
                    .as_deref()
                    .ok_or("replace_image 需要 dataBase64")?;
                if !part.starts_with("word/media/") {
                    return Err(format!("只会替换 word/media/ 下的图片（收到 {part}）"));
                }
                if !parts.contains_key(part) {
                    return Err(format!("找不到图片 part: {part}"));
                }
                let extension = part
                    .rsplit('.')
                    .next()
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data.trim())
                    .map_err(|error| format!("图片数据不是合法的 base64: {error}"))?;
                if bytes.is_empty() {
                    return Err("图片数据为空".into());
                }
                if !matches_image_signature(&extension, &bytes) {
                    return Err(format!(
                        "新图片内容和扩展名 .{extension} 不匹配；请选择同格式图片"
                    ));
                }
                replacements.insert(part.to_string(), bytes.clone());
                replaced_images.insert(part.to_string());
                summaries.push(format!("图片 {part} 已替换（{} 字节）", bytes.len()));
            }
            "insert_image" => {
                let data = op.data_base64.as_deref().ok_or("insert_image 需要 dataBase64")?;
                let extension = op
                    .extension
                    .as_deref()
                    .ok_or("insert_image 需要 extension")?
                    .to_ascii_lowercase();
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data.trim())
                    .map_err(|error| format!("图片数据不是合法的 base64: {error}"))?;
                if bytes.is_empty() {
                    return Err("图片数据为空".into());
                }
                if !matches_image_signature(&extension, &bytes) {
                    return Err(format!("图片内容和扩展名 .{extension} 不匹配"));
                }
                if !is_supported_image_extension(&extension) {
                    return Err(format!("不支持的图片扩展名: .{extension}"));
                }                let content_types_name = "[Content_Types].xml";
                let content_types = match part_docs.get(content_types_name) {
                    Some(xml) => xml.clone(),
                    None => {
                        let raw = parts
                            .get(content_types_name)
                            .ok_or("缺少 [Content_Types].xml，无法插入图片")?;
                        String::from_utf8_lossy(raw).into_owned()
                    }
                };
                let content_types = ensure_content_type(&content_types, &extension)?;
                part_docs.insert(content_types_name.to_string(), content_types);
                part_dirty.insert(content_types_name.to_string());

                let rels_name = "word/_rels/document.xml.rels";
                let rels = match part_docs.get(rels_name) {
                    Some(xml) => xml.clone(),
                    None => match parts.get(rels_name) {
                        Some(raw) => String::from_utf8_lossy(raw).into_owned(),
                        None => "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"></Relationships>".to_string(),
                    },
                };
                let media_part = next_media_name(&parts, &extension);
                let (rels, rid) = add_image_relationship(&rels, &media_part)?;
                part_docs.insert(rels_name.to_string(), rels);
                part_dirty.insert(rels_name.to_string());

                let (cx, cy) = image_extent(&extension, &bytes, op.width_emu, op.height_emu);
                let doc_pr_id = next_doc_pr_id(&document);
                let file_name = media_part.rsplit('/').next().unwrap_or("image");
                let drawing = inline_drawing(&rid, cx, cy, doc_pr_id, file_name);
                let insert_at = match op.index {
                    Some(index) => body_block_ranges(&document)
                        .get(index)
                        .map(|range| range.end)
                        .ok_or_else(|| format!("块索引越界: {index}"))?,
                    None => document
                        .rfind("<w:sectPr")
                        .or_else(|| document.rfind("</w:body>"))
                        .unwrap_or(document.len()),
                };
                document.insert_str(insert_at, &drawing);
                document_dirty = true;
                replacements.insert(media_part.clone(), bytes.clone());
                replaced_images.insert(media_part.clone());
                summaries.push(format!(
                    "已插入图片 {file_name}（{cx}×{cy} EMU，{rid}）"
                ));
            }
            "delete_image" => {
                let part = op.part.as_deref().ok_or("delete_image 需要 part")?;
                if !part.starts_with("word/media/") {
                    return Err(format!("只会删除 word/media/ 下的图片（收到 {part}）"));
                }
                if !parts.contains_key(part) {
                    return Err(format!("找不到图片 part: {part}"));
                }
                let rels = parts
                    .get("word/_rels/document.xml.rels")
                    .map(|raw| String::from_utf8_lossy(raw).into_owned())
                    .unwrap_or_default();
                let ids: Vec<String> = relationship_targets(&rels)
                    .into_iter()
                    .filter(|(_, target)| media_part_from_target(target).as_deref() == Some(part))
                    .map(|(id, _)| id)
                    .collect();
                if ids.is_empty() {
                    return Err(format!("正文没有引用这张图片: {part}"));
                }
                let mut removed = 0usize;
                for id in ids {
                    if let Some(updated) = remove_media_reference(&document, &id) {
                        document = updated;
                        removed += 1;
                    }
                }
                if removed == 0 {
                    return Err(format!(
                        "没找到引用该图片的 drawing/pict（图片可能在页眉页脚里）: {part}"
                    ));
                }
                document_dirty = true;
                summaries.push(format!("已删除图片引用 {part}（媒介文件保留）"));
            }
            "set_image_size" => {
                let part = op.part.as_deref().ok_or("set_image_size 需要 part")?;
                if !part.starts_with("word/media/") {
                    return Err(format!("只会调整 word/media/ 下的图片（收到 {part}）"));
                }
                if !parts.contains_key(part) {
                    return Err(format!("找不到图片 part: {part}"));
                }
                let rels = parts
                    .get("word/_rels/document.xml.rels")
                    .map(|raw| String::from_utf8_lossy(raw).into_owned())
                    .unwrap_or_default();
                let (updated, count) =
                    resize_images(&document, &rels, part, op.width_emu, op.height_emu)?;
                document = updated;
                document_dirty = true;
                summaries.push(format!("图片 {part} 尺寸已调整（{count} 处）"));
            }
            "set_cell_shading" => {
                let index = op.index.ok_or("set_cell_shading 需要 index（表格所在块下标）")?;
                let row = op.row.ok_or("set_cell_shading 需要 row")?;
                let col = op.col.ok_or("set_cell_shading 需要 col")?;
                document = patch_cell_fill(&document, index, row, col, op.fill.as_deref())?;
                document_dirty = true;
                summaries.push(match op.fill.as_deref() {
                    Some(fill) if !fill.trim().is_empty() => format!(
                        "表格 {index}：第 {row} 行第 {col} 列底纹 → #{fill}"
                    ),
                    _ => format!("表格 {index}：已清除第 {row} 行第 {col} 列底纹"),
                });
            }
            "insert_table_row" | "delete_table_row" | "insert_table_column"
            | "delete_table_column" => {
                let index = op.index.ok_or("表格操作需要 index（表格所在块下标）")?;
                let position = op.position.as_deref().unwrap_or("after");
                if position != "before" && position != "after" {
                    return Err("position 只能是 before 或 after".into());
                }
                match op.op.as_str() {
                    "insert_table_row" => {
                        let row = op.row.ok_or("insert_table_row 需要 row")?;
                        document = insert_table_row(&document, index, row, position)?;
                        summaries.push(format!("表格 {index}：在第 {row} 行后插入一行"));
                    }
                    "delete_table_row" => {
                        let row = op.row.ok_or("delete_table_row 需要 row")?;
                        document = delete_table_row(&document, index, row)?;
                        summaries.push(format!("表格 {index}：删除第 {row} 行"));
                    }
                    "insert_table_column" => {
                        let col = op.col.ok_or("insert_table_column 需要 col")?;
                        document = insert_table_column(&document, index, col, position)?;
                        summaries.push(format!("表格 {index}：在第 {col} 列后插入一列"));
                    }
                    _ => {
                        let col = op.col.ok_or("delete_table_column 需要 col")?;
                        document = delete_table_column(&document, index, col)?;
                        summaries.push(format!("表格 {index}：删除第 {col} 列"));
                    }
                }
                document_dirty = true;
            }
            "accept_revisions" | "reject_revisions" => {
                let accept = op.op == "accept_revisions";
                document = transform_revisions(&document, accept)?;
                document_dirty = true;
                summaries.push(
                    if accept { "已接受全部修订" } else { "已拒绝全部修订" }.to_string(),
                );
            }
            other => return Err(format!("不支持的补丁: {other}")),
        }
    }

    if document_dirty {
        replacements.insert(DOCUMENT_PART.to_string(), document.into_bytes());
    }
    if styles_dirty {
        replacements.insert(STYLES_PART.to_string(), styles.into_bytes());
    }
    let mut changed_parts = Vec::new();
    if document_dirty {
        changed_parts.push(DOCUMENT_PART.to_string());
    }
    if styles_dirty {
        changed_parts.push(STYLES_PART.to_string());
    }
    let mut part_names: Vec<&String> = part_dirty.iter().collect();
    part_names.sort();
    for name in part_names {
        if let Some(xml) = part_docs.get(name) {
            replacements.insert(name.clone(), xml.clone().into_bytes());
            changed_parts.push(name.clone());
        }
    }
    let mut image_names: Vec<&String> = replaced_images.iter().collect();
    image_names.sort();
    for name in image_names {
        changed_parts.push(name.clone());
    }
    let output = write_zip_replacing(bytes, &replacements)?;
    Ok((output, summaries, changed_parts))
}

// ---------- 命令 ----------

#[tauri::command]
pub(crate) fn ooxml_inspect(path: String) -> Result<InspectResult, String> {
    let bytes = std::fs::read(&path).map_err(|error| format!("读取 docx 失败: {error}"))?;
    inspect_bytes(&bytes)
}

/// 直接解析内存里的 docx（草稿重放补丁后用，不落盘）。
#[tauri::command]
pub(crate) fn ooxml_inspect_bytes(bytes: Vec<u8>) -> Result<InspectResult, String> {
    inspect_bytes(&bytes)
}

/// 把补丁应用到源文件并直接返回新 docx 字节（草稿“原文件 + op 栈”重放用）。
#[tauri::command]
pub(crate) fn ooxml_patch_bytes(path: String, ops: Value) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(&path).map_err(|error| format!("读取 docx 失败: {error}"))?;
    let (output, _, _) = patch_bytes(&bytes, &ops)?;
    Ok(output)
}

#[tauri::command]
pub(crate) fn ooxml_patch_format(
    path: String,
    ops: Value,
    out_path: Option<String>,
) -> Result<PatchReport, String> {
    let bytes = std::fs::read(&path).map_err(|error| format!("读取 docx 失败: {error}"))?;
    let (output, summaries, changed_parts) = patch_bytes(&bytes, &ops)?;
    let output_path = match out_path {
        Some(path) if !path.trim().is_empty() => path,
        _ => {
            let source = std::path::Path::new(&path);
            let stem = source
                .file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
                .unwrap_or_else(|| "document".into());
            let parent = source.parent().unwrap_or_else(|| std::path::Path::new("."));
            parent
                .join(format!("{stem}.ooxml.docx"))
                .to_string_lossy()
                .into_owned()
        }
    };
    std::fs::write(&output_path, &output).map_err(|error| format!("写入 docx 失败: {error}"))?;
    Ok(PatchReport {
        output_path,
        changed_parts,
        summaries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_docx(document: &str, styles: &str, extra: &[(&str, &str)]) -> Vec<u8> {
        let binary: Vec<(&str, &[u8])> = extra
            .iter()
            .map(|(name, content)| (*name, content.as_bytes()))
            .collect();
        build_docx_binary(document, styles, &binary)
    }

    fn build_docx_binary(document: &str, styles: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
        let owned: Vec<(String, Vec<u8>)> = extra
            .iter()
            .map(|(name, content)| (name.to_string(), content.to_vec()))
            .collect();
        write_docx(document, styles, &owned)
    }

    fn write_docx(document: &str, styles: &str, extra: &[(String, Vec<u8>)]) -> Vec<u8> {
        let cursor = Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(cursor);
        let options = zip::write::SimpleFileOptions::default();
        writer.start_file(DOCUMENT_PART, options).unwrap();
        writer.write_all(document.as_bytes()).unwrap();
        writer.start_file(STYLES_PART, options).unwrap();
        writer.write_all(styles.as_bytes()).unwrap();
        for (name, content) in extra {
            writer.start_file(name.as_str(), options).unwrap();
            writer.write_all(content).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    const DOC: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>二级标题</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:rFonts w:eastAsia="楷体"/></w:rPr><w:t>正文一段</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:sectPr/>
</w:body></w:document>"#;

    const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:eastAsiaTheme="majorEastAsia" w:eastAsia="黑体"/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>"#;

    #[test]
    fn inspect_resolves_style_and_direct_fonts() {
        let bytes = build_docx(DOC, STYLES, &[("word/settings.xml", "<w:settings/>")]);
        let result = inspect_bytes(&bytes).unwrap();
        assert_eq!(result.default_font.as_deref(), Some("宋体"));
        assert_eq!(result.blocks.len(), 3);
        assert_eq!(result.blocks[0].kind, "heading");
        assert_eq!(result.blocks[0].font.as_deref(), Some("黑体"));
        assert_eq!(result.blocks[1].font.as_deref(), Some("楷体"));
        assert_eq!(result.blocks[2].kind, "table");
        assert_eq!(result.sections, 1);
    }

    #[test]
    fn patch_style_font_clears_theme_and_keeps_other_parts() {
        let bytes = build_docx(DOC, STYLES, &[("word/settings.xml", "<w:settings/>")]);
        let ops = serde_json::json!([
            { "op": "set_style_font", "styleId": "Heading2", "font": "宋体", "sizePt": 14.0 }
        ]);
        let (patched, summaries, _) = patch_bytes(&bytes, &ops).unwrap();
        assert_eq!(summaries.len(), 1);
        let inspected = inspect_bytes(&patched).unwrap();
        assert_eq!(inspected.blocks[0].font.as_deref(), Some("宋体"));
        assert_eq!(inspected.blocks[0].size_pt, Some(14.0));

        let before = read_zip(&bytes).unwrap();
        let after = read_zip(&patched).unwrap();
        assert_eq!(before["word/settings.xml"], after["word/settings.xml"]);
    }

    #[test]
    fn patch_paragraph_font_only_touches_target() {
        let bytes = build_docx(DOC, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "set_paragraph_font", "index": 1, "font": "宋体" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let document = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        // 正文段被改成宋体；标题段保持样式字体（不含显式宋体）
        assert!(document.contains("正文一段"));
        let heading_fragment = &document[document.find("<w:p>").unwrap()..document.find("二级标题").unwrap()];
        assert!(!heading_fragment.contains("eastAsia=\"宋体\""));
        let body_fragment = &document[document.find("正文一段").unwrap()..];
        assert!(body_fragment.contains("eastAsia=\"宋体\"") || document.contains("w:eastAsia=\"宋体\""));
        // 块索引与 inspect 一致：index 2 是表格，必须拒绝
        assert!(patch_bytes(&bytes, &serde_json::json!([
            { "op": "set_paragraph_font", "index": 2, "font": "宋体" }
        ])).is_err());
    }

    const TABLE_DOC: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>表格前</w:t></w:r></w:p>
<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid>
<w:tr><w:tc><w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:sectPr/>
</w:body></w:document>"#;

    fn patched_table_doc(ops: serde_json::Value) -> String {
        let bytes = build_docx(TABLE_DOC, STYLES, &[]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap()
    }

    fn table_fragment(document: &str) -> &str {
        let range = body_block_ranges(document)
            .into_iter()
            .find(|range| range.kind == "table")
            .expect("缺少表格");
        &document[range.start..range.end]
    }

    #[test]
    fn table_insert_row_clones_formatting_and_clears_text() {
        let document = patched_table_doc(serde_json::json!([
            { "op": "insert_table_row", "index": 1, "row": 0, "position": "after" }
        ]));
        let table = table_fragment(&document);
        let rows = direct_children(table, b"tbl", b"tr");
        assert_eq!(rows.len(), 3);
        let inserted = &table[rows[1].0..rows[1].1];
        assert!(inserted.contains("w:fill=\"EEEEEE\""), "应保留单元格底纹");
        assert!(!inserted.contains("A1"), "新行文本应清空");
        assert!(!inserted.contains("B1"));
    }

    #[test]
    fn table_delete_row_removes_only_target() {
        let document = patched_table_doc(serde_json::json!([
            { "op": "delete_table_row", "index": 1, "row": 0 }
        ]));
        let table = table_fragment(&document);
        assert_eq!(direct_children(table, b"tbl", b"tr").len(), 1);
        assert!(table.contains("A2"));
        assert!(!table.contains("A1"));
    }

    #[test]
    fn table_insert_and_delete_column_keep_grid_in_sync() {
        let inserted = patched_table_doc(serde_json::json!([
            { "op": "insert_table_column", "index": 1, "col": 1, "position": "after" }
        ]));
        let table = table_fragment(&inserted);
        let rows = direct_children(table, b"tbl", b"tr");
        for (start, end) in rows {
            assert_eq!(direct_children(&table[start..end], b"tr", b"tc").len(), 3);
        }
        assert_eq!(direct_children(table, b"tblGrid", b"gridCol").len(), 3);
        assert!(!table.contains("B1B1"));

        let deleted = patched_table_doc(serde_json::json!([
            { "op": "delete_table_column", "index": 1, "col": 0 }
        ]));
        let table = table_fragment(&deleted);
        let rows = direct_children(table, b"tbl", b"tr");
        for (start, end) in rows {
            assert_eq!(direct_children(&table[start..end], b"tr", b"tc").len(), 1);
        }
        assert_eq!(direct_children(table, b"tblGrid", b"gridCol").len(), 1);
        assert!(table.contains("B1"));
        assert!(!table.contains("A1"));
    }

    #[test]
    fn table_ops_refuse_merged_cells() {
        let merged = TABLE_DOC.replace(
            "<w:tc><w:tcPr><w:shd w:fill=\"EEEEEE\"/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:tcPr><w:gridSpan w:val=\"2\"/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>",
        );
        let bytes = build_docx(&merged, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "insert_table_row", "index": 1, "row": 0, "position": "after" }
        ]);
        assert!(patch_bytes(&bytes, &ops).is_err());
    }

    #[test]
    fn table_ops_handle_empty_cells_and_self_closing_props() {
        // 空格单元格常被 Word 写成 <w:tcPr/> + <w:p/>，扫描时不能被误判为行/单元格。
        let doc = TABLE_DOC.replace(
            "<w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:tcPr/><w:p/></w:tc>",
        );
        let bytes = build_docx(&doc, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "insert_table_row", "index": 1, "row": 0, "position": "after" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let document =
            String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        let table = table_fragment(&document);
        let rows = direct_children(table, b"tbl", b"tr");
        assert_eq!(rows.len(), 3);
        for (start, end) in &rows {
            assert_eq!(direct_children(&table[*start..*end], b"tr", b"tc").len(), 2);
        }
        let inserted = &table[rows[1].0..rows[1].1];
        assert!(inserted.contains("<w:tcPr/>"), "应保留自闭合 tcPr");
        assert!(inserted.contains("<w:p/>"), "应保留空段落占位");
    }

    #[test]
    fn cell_text_patch_only_touches_target_cell() {
        let document = patched_table_doc(serde_json::json!([
            { "op": "set_cell_text", "index": 1, "row": 0, "col": 1, "text": "新内容" }
        ]));
        let table = table_fragment(&document);
        let rows = direct_children(table, b"tbl", b"tr");
        let row = &table[rows[0].0..rows[0].1];
        let cells = direct_children(row, b"tr", b"tc");
        let first = &row[cells[0].0..cells[0].1];
        let second = &row[cells[1].0..cells[1].1];
        assert!(first.contains("A1"), "其它单元格不能被改");
        assert!(first.contains("w:fill=\"EEEEEE\""), "单元格底纹要保留");
        assert!(second.contains("新内容"));
        assert!(!second.contains("B1"));
        assert!(table.contains("A2"));
        assert!(table.contains("B2"));
    }

    #[test]
    fn cell_text_patch_keeps_run_format() {
        let source = TABLE_DOC.replace(
            "<w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii=\"SimHei\"/></w:rPr><w:t>B1</w:t></w:r></w:p></w:tc>",
        );
        let bytes = build_docx(&source, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "set_cell_text", "index": 1, "row": 0, "col": 1, "text": "粗黑体" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let document =
            String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        let table = table_fragment(&document);
        assert!(table.contains("粗黑体"));
        assert!(table.contains("w:ascii=\"SimHei\""), "应保留 run 字体");
    }

    #[test]
    fn cell_text_patch_refuses_multi_paragraph_cells_and_bad_coords() {
        let source = TABLE_DOC.replace(
            "<w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p><w:p><w:r><w:t>B1 续</w:t></w:r></w:p></w:tc>",
        );
        let bytes = build_docx(&source, STYLES, &[]);
        let multi = serde_json::json!([
            { "op": "set_cell_text", "index": 1, "row": 0, "col": 1, "text": "挤成一段" }
        ]);
        assert!(patch_bytes(&bytes, &multi).is_err(), "多段单元格应拒绝");

        let ok_bytes = build_docx(TABLE_DOC, STYLES, &[]);
        for bad in [
            serde_json::json!([{ "op": "set_cell_text", "index": 1, "row": 9, "col": 0, "text": "x" }]),
            serde_json::json!([{ "op": "set_cell_text", "index": 1, "row": 0, "col": 9, "text": "x" }]),
            serde_json::json!([{ "op": "set_cell_text", "index": 0, "row": 0, "col": 0, "text": "x" }]),
        ] {
            assert!(patch_bytes(&ok_bytes, &bad).is_err(), "越界/非表格应拒绝: {bad}");
        }
    }

    #[test]
    fn merge_cells_horizontal_and_vertical_write_spans() {
        let horizontal = patched_table_doc(serde_json::json!([
            { "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 1, "cols": 2 }
        ]));
        let table = table_fragment(&horizontal);
        let rows = direct_children(table, b"tbl", b"tr");
        let row0 = &table[rows[0].0..rows[0].1];
        assert_eq!(direct_children(row0, b"tr", b"tc").len(), 1);
        assert!(row0.contains("<w:gridSpan w:val=\"2\"/>"));
        assert!(row0.contains("A1"));
        assert!(!row0.contains("B1"));
        assert_eq!(
            direct_children(&table[rows[1].0..rows[1].1], b"tr", b"tc").len(),
            2,
            "其它行不受影响"
        );

        let vertical = patched_table_doc(serde_json::json!([
            { "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 2, "cols": 1 }
        ]));
        let table = table_fragment(&vertical);
        let rows = direct_children(table, b"tbl", b"tr");
        let row0 = &table[rows[0].0..rows[0].1];
        let row1 = &table[rows[1].0..rows[1].1];
        assert_eq!(direct_children(row0, b"tr", b"tc").len(), 2);
        assert_eq!(direct_children(row1, b"tr", b"tc").len(), 2);
        assert!(row0.contains("<w:vMerge w:val=\"restart\"/>"));
        assert!(row0.contains("A1"));
        assert!(row1.contains("<w:vMerge/>"));
        assert!(!row1.contains("A2"), "续接格文字应清空");
        assert!(row1.contains("B2"), "同行的其它格保留");
    }

    #[test]
    fn merge_cells_whole_region_then_split_restores_grid() {
        let ops = serde_json::json!([
            { "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 2, "cols": 2 }
        ]);
        let document = patched_table_doc(ops);
        let table = table_fragment(&document);
        let rows = direct_children(table, b"tbl", b"tr");
        let row0 = &table[rows[0].0..rows[0].1];
        let row1 = &table[rows[1].0..rows[1].1];
        assert_eq!(direct_children(row0, b"tr", b"tc").len(), 1);
        assert!(row0.contains("<w:gridSpan w:val=\"2\"/>"));
        assert!(row0.contains("<w:vMerge w:val=\"restart\"/>"));
        assert_eq!(direct_children(row1, b"tr", b"tc").len(), 1);
        assert!(row1.contains("<w:gridSpan w:val=\"2\"/>"));
        assert!(row1.contains("<w:vMerge/>"));

        // 拆回 2×2：两行各两个空单元格，不再有 span/vMerge
        for split_row in [0usize, 1] {
            let ops = serde_json::json!([
                { "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 2, "cols": 2 },
                { "op": "split_table_cell", "index": 1, "row": split_row, "col": 0 }
            ]);
            let document = patched_table_doc(ops);
            let table = table_fragment(&document);
            assert!(!table.contains("<w:gridSpan"));
            assert!(!table.contains("<w:vMerge"));
            let rows = direct_children(table, b"tbl", b"tr");
            assert_eq!(rows.len(), 2);
            for (start, end) in rows {
                assert_eq!(direct_children(&table[start..end], b"tr", b"tc").len(), 2);
            }
        }
    }

    #[test]
    fn merge_and_split_refuse_invalid_regions() {
        let bytes = build_docx(TABLE_DOC, STYLES, &[]);
        for bad in [
            // 越界
            serde_json::json!([{ "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 3, "cols": 1 }]),
            serde_json::json!([{ "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 1, "cols": 3 }]),
            // 单个单元格
            serde_json::json!([{ "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 1, "cols": 1 }]),
            // 已经合并过
            serde_json::json!([
                { "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 1, "cols": 2 },
                { "op": "merge_table_cells", "index": 1, "row": 0, "col": 0, "rows": 1, "cols": 2 }
            ]),
            // 没合并就拆
            serde_json::json!([{ "op": "split_table_cell", "index": 1, "row": 0, "col": 0 }]),
        ] {
            assert!(patch_bytes(&bytes, &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn cell_shading_patch_writes_and_clears_fill() {
        let document = patched_table_doc(serde_json::json!([
            { "op": "set_cell_shading", "index": 1, "row": 1, "col": 1, "fill": "#F5F5F5" }
        ]));
        let table = table_fragment(&document);
        let rows = direct_children(table, b"tbl", b"tr");
        let row = &table[rows[1].0..rows[1].1];
        let cells = direct_children(row, b"tr", b"tc");
        let target = &row[cells[1].0..cells[1].1];
        assert!(target.contains("w:fill=\"F5F5F5\""), "应写入底纹: {target}");

        let cleared = patched_table_doc(serde_json::json!([
            { "op": "set_cell_shading", "index": 1, "row": 0, "col": 0, "fill": "" }
        ]));
        let table = table_fragment(&cleared);
        let rows = direct_children(table, b"tbl", b"tr");
        let row = &table[rows[0].0..rows[0].1];
        let cells = direct_children(row, b"tr", b"tc");
        let target = &row[cells[0].0..cells[0].1];
        assert!(!target.contains("<w:shd"), "应清除底纹: {target}");
        assert!(target.contains("<w:tcPr>"), "tcPr 要保留");

        for bad in [
            serde_json::json!([{ "op": "set_cell_shading", "index": 1, "row": 0, "col": 0, "fill": "red" }]),
            serde_json::json!([{ "op": "set_cell_shading", "index": 1, "row": 9, "col": 0, "fill": "F5F5F5" }]),
        ] {
            assert!(patch_bytes(&build_docx(TABLE_DOC, STYLES, &[]), &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn empty_defaults_do_not_inherit_unrelated_style_breaks() {
        let styles = r#"<w:styles><w:docDefaults><w:rPrDefault/><w:pPrDefault/></w:docDefaults>
          <w:style w:type="paragraph" w:default="1" w:styleId="1">
            <w:pPr><w:spacing w:line="360"/></w:pPr><w:rPr><w:sz w:val="28"/></w:rPr>
          </w:style>
          <w:style w:styleId="chapter"><w:basedOn w:val="1"/>
            <w:pPr><w:pageBreakBefore/><w:keepNext/></w:pPr><w:rPr><w:sz w:val="44"/></w:rPr>
          </w:style></w:styles>"#;
        let doc = r#"<w:document><w:body>
          <w:p><w:r><w:t>Body</w:t></w:r></w:p>
          <w:p><w:pPr><w:pStyle w:val="chapter"/></w:pPr></w:p>
          <w:p><w:pPr><w:pStyle w:val="chapter"/><w:pageBreakBefore w:val="0"/></w:pPr></w:p>
          </w:body></w:document>"#;
        let blocks = inspect_bytes(&build_docx(doc, styles, &[])).unwrap().blocks;
        assert_eq!(blocks[0].page_break_before, None);
        assert_eq!(blocks[0].keep_next, None);
        assert_eq!(blocks[0].word_line, Some(360));
        assert_eq!(blocks[0].size_pt, Some(14.0));
        assert_eq!(blocks[1].page_break_before, Some(true));
        assert_eq!(blocks[2].page_break_before, Some(false));
    }

    #[test]
    fn inspect_resolves_style_spacing_and_expected_pages() {
        let styles = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="120" w:after="240" w:line="360" w:lineRule="auto"/><w:ind w:firstLineChars="200"/><w:keepNext/></w:pPr></w:style>
</w:styles>"#;
        let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t>继承样式行距</w:t></w:r></w:p>
<w:p><w:pPr><w:spacing w:line="400" w:lineRule="exact"/></w:pPr><w:r><w:t>直接行距</w:t></w:r></w:p>
<w:sectPr/>
</w:body></w:document>"#;
        let bytes = build_docx(
            doc,
            styles,
            &[(
                "docProps/app.xml",
                "<Properties><Pages>5</Pages></Properties>",
            )],
        );
        let inspected = inspect_bytes(&bytes).unwrap();
        assert_eq!(inspected.expected_pages, Some(5));
        let inherited = &inspected.blocks[0];
        assert_eq!(inherited.word_line, Some(360));
        assert_eq!(inherited.word_line_rule.as_deref(), Some("auto"));
        assert_eq!(inherited.space_before, Some(120));
        assert_eq!(inherited.space_after, Some(240));
        assert_eq!(inherited.first_line_chars, Some(200));
        assert_eq!(inherited.keep_next, Some(true));
        let direct = &inspected.blocks[1];
        assert_eq!(direct.word_line, Some(400));
        assert_eq!(direct.word_line_rule.as_deref(), Some("exact"));
        assert_eq!(direct.space_after, Some(160), "未直接设置的段后继承 docDefaults");
    }

    #[test]
    #[test]
    fn inspect_reports_table_dimensions() {
        let bytes = build_docx(TABLE_DOC, STYLES, &[]);
        let inspect = inspect_bytes(&bytes).unwrap();
        let table = inspect
            .blocks
            .iter()
            .find(|block| block.kind == "table")
            .expect("缺少表格块");
        assert_eq!(table.rows, Some(2));
        assert_eq!(table.cols, Some(2));
        assert!(!table.merged);
        assert!(table.text.contains("2 行 × 2 列"), "实际文本: {}", table.text);
    }

    #[test]
    fn unknown_op_is_rejected() {        let bytes = build_docx(DOC, STYLES, &[]);
        let ops = serde_json::json!([{ "op": "nope" }]);
        assert!(patch_bytes(&bytes, &ops).is_err());
    }

    #[test]
    fn patch_paragraph_text_keeps_run_format_and_drops_extra_runs() {
        let bytes = build_docx(DOC, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 1, "text": "新的正文\n第二行" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let document = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(document.contains("新的正文"));
        assert!(!document.contains("正文一段"));
        let position = document.find("新的正文").unwrap();
        let end = (position + 200).min(document.len());
        let body_fragment = &document[position.saturating_sub(400)..end];
        assert!(body_fragment.contains("w:eastAsia=\"楷体\""), "run 格式应保留");
        assert!(document.contains("<w:br/>"), "换行应转成 w:br");
    }

    #[test]
    fn patch_paragraph_text_rejects_mixed_runs_and_links() {        let mixed_doc = DOC.replace(
            "<w:r><w:rPr><w:rFonts w:eastAsia=\"楷体\"/></w:rPr><w:t>正文一段</w:t></w:r>",
            "<w:r><w:rPr><w:rFonts w:eastAsia=\"楷体\"/></w:rPr><w:t>正文</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>一段</w:t></w:r>",
        );
        let bytes = build_docx(&mixed_doc, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 1, "text": "新文本" }
        ]);
        assert!(patch_bytes(&bytes, &ops).is_err());

        let link_doc = DOC.replace(
            "<w:r><w:rPr><w:rFonts w:eastAsia=\"楷体\"/></w:rPr><w:t>正文一段</w:t></w:r>",
            "<w:hyperlink><w:r><w:t>链接</w:t></w:r></w:hyperlink>",
        );
        let bytes = build_docx(&link_doc, STYLES, &[]);
        assert!(patch_bytes(&bytes, &ops).is_err());
    }

    #[test]
    #[ignore]
    fn inspect_real_docx_from_env() {
        let path = std::env::var("LIGHTR_OOXML_DOCX").expect("set LIGHTR_OOXML_DOCX");
        let bytes = std::fs::read(&path).unwrap();
        let inspected = inspect_bytes(&bytes).unwrap();
        println!(
            "blocks={} styles={} header={} footer={} comments={} revisions={} sections={}",
            inspected.blocks.len(),
            inspected.styles.len(),
            inspected.has_header,
            inspected.has_footer,
            inspected.comments,
            inspected.revisions,
            inspected.sections
        );
        for block in inspected.blocks.iter().take(12) {
            println!(
                "#{} {} font={:?} size={:?} text={}",
                block.index, block.kind, block.font, block.size_pt, block.text
            );
        }
    }

    /// 真实文档补丁回归：改第一个标题样式为宋体，写副本后重新解析验证。
    #[test]
    #[ignore]
    fn patch_real_docx_from_env() {
        let path = std::env::var("LIGHTR_OOXML_DOCX").expect("set LIGHTR_OOXML_DOCX");
        let bytes = std::fs::read(&path).unwrap();
        let inspected = inspect_bytes(&bytes).unwrap();
        let style_id = inspected
            .blocks
            .iter()
            .find(|block| block.heading_level.is_some())
            .and_then(|block| block.style_id.clone())
            .expect("文档里没有带样式的标题");
        println!("patching style {style_id}");
        let ops = serde_json::json!([
            { "op": "set_style_font", "styleId": style_id, "font": "宋体" }
        ]);
        let (patched, summaries, _) = patch_bytes(&bytes, &ops).unwrap();
        println!("summaries={summaries:?} bytes={}", patched.len());

        let out = std::env::temp_dir().join("lightr-ooxml-patched.docx");
        std::fs::write(&out, &patched).unwrap();
        println!("wrote {}", out.display());

        let rechecked = inspect_bytes(&patched).unwrap();
        let heading = rechecked
            .blocks
            .iter()
            .find(|block| block.heading_level.is_some())
            .expect("补丁后标题丢失");
        assert_eq!(heading.font.as_deref(), Some("宋体"));
        // 未编辑的 part 必须原样保留
        let before = read_zip(&bytes).unwrap();
        let after = read_zip(&patched).unwrap();
        for (name, content) in before.iter() {
            if name == DOCUMENT_PART || name == STYLES_PART {
                continue;
            }
            assert_eq!(after.get(name), Some(content), "part 丢失或被改写: {name}");
        }
    }

    const RICH_DOC: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>标题</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/></w:rPr><w:t>正文</w:t></w:r></w:p>
<w:p><w:hyperlink r:id="rId1"><w:r><w:t>链接</w:t></w:r></w:hyperlink></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>单元格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:sectPr/>
</w:body></w:document>"#;

    const HEADER: &str = r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>页眉</w:t></w:r></w:p></w:hdr>"#;
    const FOOTER: &str = r#"<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>页脚</w:t></w:r></w:p></w:ftr>"#;
    const COMMENTS: &str = r#"<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1" w:author="tester"><w:p><w:r><w:t>批注</w:t></w:r></w:p></w:comment></w:comments>"#;
    const FOOTNOTES: &str = r#"<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
<w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> 脚注内容</w:t></w:r></w:p></w:footnote>
</w:footnotes>"#;
    const ENDNOTES: &str = r#"<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>
<w:endnote w:id="1"><w:p><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:endnoteRef/></w:r><w:r><w:t>尾注内容</w:t></w:r></w:p></w:endnote>
</w:endnotes>"#;

    fn rich_docx() -> Vec<u8> {
        build_docx(
            RICH_DOC,
            STYLES,
            &[
                ("word/header1.xml", HEADER),
                ("word/footer1.xml", FOOTER),
                ("word/comments.xml", COMMENTS),
            ],
        )
    }

    #[test]
    fn footnotes_inspect_and_patch_keeps_reference_mark() {
        let bytes = build_docx(
            RICH_DOC,
            STYLES,
            &[
                ("word/footnotes.xml", FOOTNOTES),
                ("word/endnotes.xml", ENDNOTES),
            ],
        );
        let inspected = inspect_bytes(&bytes).unwrap();
        assert_eq!(inspected.notes.len(), 2, "只列正文引用脚注/尾注，不含分隔符");
        let footnote = inspected.notes.iter().find(|note| note.kind == "footnote").unwrap();
        assert_eq!(footnote.id, "1");
        assert_eq!(footnote.index, 0);
        assert_eq!(footnote.text.trim(), "脚注内容");
        let endnote = inspected.notes.iter().find(|note| note.kind == "endnote").unwrap();
        assert_eq!(endnote.text.trim(), "尾注内容");

        let ops = serde_json::json!([
            { "op": "set_note_text", "noteKind": "footnote", "noteId": "1", "index": 0, "text": "新脚注" },
            { "op": "set_note_text", "noteKind": "endnote", "noteId": "1", "index": 0, "text": "新尾注" }
        ]);
        let (patched, _, changed) = patch_bytes(&bytes, &ops).unwrap();
        assert!(changed.contains(&"word/footnotes.xml".to_string()));
        assert!(changed.contains(&"word/endnotes.xml".to_string()));
        assert!(!changed.contains(&DOCUMENT_PART.to_string()));

        let before = read_zip(&bytes).unwrap();
        let after = read_zip(&patched).unwrap();
        let footnotes = String::from_utf8(after["word/footnotes.xml"].clone()).unwrap();
        assert!(footnotes.contains("<w:footnoteRef/>"), "脚注编号标记必须保留");
        assert!(footnotes.contains("新脚注"));
        assert!(!footnotes.contains("脚注内容"));
        assert!(footnotes.contains("w:type=\"separator\""), "分隔符不能被改");
        let endnotes = String::from_utf8(after["word/endnotes.xml"].clone()).unwrap();
        assert!(endnotes.contains("<w:endnoteRef/>"));
        assert!(endnotes.contains("新尾注"));
        for (name, content) in before.iter() {
            if name == "word/footnotes.xml" || name == "word/endnotes.xml" {
                continue;
            }
            assert_eq!(after.get(name), Some(content), "part 被改写: {name}");
        }

        let rechecked = inspect_bytes(&patched).unwrap();
        assert!(rechecked
            .notes
            .iter()
            .any(|note| note.kind == "footnote" && note.text.trim() == "新脚注"));
        assert!(rechecked
            .notes
            .iter()
            .any(|note| note.kind == "endnote" && note.text.trim() == "新尾注"));
    }

    #[test]
    fn set_note_text_refuses_separator_missing_id_and_bad_index() {
        let bytes = build_docx(RICH_DOC, STYLES, &[("word/footnotes.xml", FOOTNOTES)]);
        for bad in [
            serde_json::json!([{ "op": "set_note_text", "noteKind": "footnote", "noteId": "-1", "index": 0, "text": "x" }]),
            serde_json::json!([{ "op": "set_note_text", "noteKind": "footnote", "noteId": "7", "index": 0, "text": "x" }]),
            serde_json::json!([{ "op": "set_note_text", "noteKind": "footnote", "noteId": "1", "index": 5, "text": "x" }]),
            serde_json::json!([{ "op": "set_note_text", "noteKind": "endnote", "noteId": "1", "index": 0, "text": "x" }]),
        ] {
            assert!(patch_bytes(&bytes, &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn inspect_lists_media_and_replace_image() {
        let png: [u8; 11] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];
        let bytes = build_docx_binary(RICH_DOC, STYLES, &[("word/media/image1.png", &png)]);
        let inspected = inspect_bytes(&bytes).unwrap();
        assert_eq!(inspected.images.len(), 1);
        assert_eq!(inspected.images[0].part, "word/media/image1.png");
        assert_eq!(inspected.images[0].extension, "png");
        assert_eq!(inspected.images[0].size, png.len());

        let new_png = [0x89u8, b'P', b'N', b'G', 9, 9, 9];
        let data = base64::engine::general_purpose::STANDARD.encode(new_png);
        let ops = serde_json::json!([
            { "op": "replace_image", "part": "word/media/image1.png", "dataBase64": data }
        ]);
        let (patched, _, changed) = patch_bytes(&bytes, &ops).unwrap();
        assert_eq!(changed, vec!["word/media/image1.png".to_string()]);

        let before = read_zip(&bytes).unwrap();
        let after = read_zip(&patched).unwrap();
        assert_eq!(after["word/media/image1.png"], new_png.to_vec());
        for (name, content) in before.iter() {
            if name == "word/media/image1.png" {
                continue;
            }
            assert_eq!(after.get(name), Some(content), "part 被改写: {name}");
        }
        assert_eq!(inspect_bytes(&patched).unwrap().images[0].size, new_png.len());
    }

    #[test]
    fn replace_image_refuses_wrong_signature_and_bad_parts() {
        let png: [u8; 5] = [0x89, b'P', b'N', b'G', 1];
        let bytes = build_docx_binary(RICH_DOC, STYLES, &[("word/media/image1.png", &png)]);
        let jpeg = base64::engine::general_purpose::STANDARD.encode([0xFFu8, 0xD8, 0xFF, 0x00]);
        let not_base64 = "***".to_string();
        for bad in [
            // jpg 数据冒充 png
            serde_json::json!([{ "op": "replace_image", "part": "word/media/image1.png", "dataBase64": jpeg }]),
            // 非法 base64
            serde_json::json!([{ "op": "replace_image", "part": "word/media/image1.png", "dataBase64": not_base64 }]),
            // 不是 media part
            serde_json::json!([{ "op": "replace_image", "part": "word/document.xml", "dataBase64": "" }]),
            // 不存在的图片
            serde_json::json!([{ "op": "replace_image", "part": "word/media/image9.png", "dataBase64": "" }]),
        ] {
            assert!(patch_bytes(&bytes, &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn accept_and_reject_revisions_transform_inline_marks() {
        let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>保留</w:t></w:r><w:ins w:id="1" w:author="a"><w:r><w:t>新增</w:t></w:r></w:ins><w:del w:id="2" w:author="a"><w:r><w:delText>删除</w:delText></w:r></w:del><w:r><w:rPr><w:rPrChange w:id="3" w:author="a"><w:rPr/></w:rPrChange></w:rPr><w:t>后</w:t></w:r></w:p>
<w:sectPr/>
</w:body></w:document>"#;
        let bytes = build_docx(doc, STYLES, &[]);

        let accepted = patch_bytes(&bytes, &serde_json::json!([{ "op": "accept_revisions" }])).unwrap().0;
        let accepted_xml = String::from_utf8(read_zip(&accepted).unwrap()[DOCUMENT_PART].clone()).unwrap();
        let accepted_text: String = inspect_bytes(&accepted)
            .unwrap()
            .blocks
            .iter()
            .map(|block| block.text.clone())
            .collect();
        assert_eq!(accepted_text, "保留新增后");
        assert!(!accepted_xml.contains("<w:ins"));
        assert!(!accepted_xml.contains("<w:del"));
        assert!(!accepted_xml.contains("rPrChange"));
        assert_eq!(inspect_bytes(&accepted).unwrap().revisions, 0);

        let rejected = patch_bytes(&bytes, &serde_json::json!([{ "op": "reject_revisions" }])).unwrap().0;
        let rejected_xml = String::from_utf8(read_zip(&rejected).unwrap()[DOCUMENT_PART].clone()).unwrap();
        let rejected_text: String = inspect_bytes(&rejected)
            .unwrap()
            .blocks
            .iter()
            .map(|block| block.text.clone())
            .collect();
        assert_eq!(rejected_text, "保留删除后");
        assert!(!rejected_xml.contains("<w:ins"));
        assert!(!rejected_xml.contains("<w:del "));
        assert!(!rejected_xml.contains("delText"));
        assert!(!rejected_xml.contains("rPrChange"));
        assert_eq!(inspect_bytes(&rejected).unwrap().revisions, 0);
    }

    #[test]
    fn accept_revisions_removes_deleted_table_rows_and_cells() {
        let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>保留行</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:trPr><w:del w:id="9" w:author="a"/></w:trPr><w:tc><w:p><w:r><w:t>删除行</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:tbl><w:tr><w:tc><w:tcPr><w:cellIns w:id="10" w:author="a"/></w:tcPr><w:p><w:r><w:t>新增格</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:cellDel w:id="11" w:author="a"/></w:tcPr><w:p><w:r><w:t>删除格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:sectPr/>
</w:body></w:document>"#;
        let bytes = build_docx(doc, STYLES, &[]);
        let patched = patch_bytes(&bytes, &serde_json::json!([{ "op": "accept_revisions" }])).unwrap().0;
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("保留行"));
        assert!(!xml.contains("删除行"), "被删除的行应整行移除");
        assert!(xml.contains("新增格"));
        assert!(!xml.contains("删除格"), "被删除的单元格应移除");
        assert!(!xml.contains("cellIns"));
        assert!(!xml.contains("cellDel"));
        assert!(xml.contains("<w:tr"), "保留下来的行结构不能被破坏");

        let rejected = patch_bytes(&bytes, &serde_json::json!([{ "op": "reject_revisions" }])).unwrap().0;
        let xml = String::from_utf8(read_zip(&rejected).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("删除行"), "拒绝删除要保留整行");
        assert!(!xml.contains("新增格"), "拒绝插入的单元格应移除");
        assert!(xml.contains("删除格"));
        assert!(!xml.contains("cellIns"));
        assert!(!xml.contains("cellDel"));
    }

    #[test]
    fn revision_ops_refuse_unknown_markup() {
        // mc:AlternateContent 里的 ins 我们暂时处理不了：宁可拒绝
        let doc = DOC.replace(
            "<w:p><w:r><w:t>二级标题</w:t></w:r></w:p>",
            "<w:p><w:r><w:t>二级标题</w:t></w:r></w:p><w:sdt><w:sdtContent><w:p><w:ins w:id=\"1\"><w:r><w:t>奇怪结构</w:t></w:r></w:ins></w:p></w:sdtContent></w:sdt>",
        );
        let bytes = build_docx(&doc, STYLES, &[]);
        // sdt 未被拒绝，但 ins 在 sdt 里同样会被展开；这里主要验证不会 panic 且结果无残留
        let patched = patch_bytes(&bytes, &serde_json::json!([{ "op": "accept_revisions" }])).unwrap().0;
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(!xml.contains("<w:ins"));
    }

    #[test]
    fn text_patch_keeps_hyperlinks_and_their_text() {
        let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>前</w:t></w:r><w:hyperlink r:id="rId1"><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>链接</w:t></w:r></w:hyperlink><w:r><w:t>后</w:t></w:r></w:p>
<w:sectPr/>
</w:body></w:document>"#;
        let bytes = build_docx(doc, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "前缀链接后缀" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("<w:hyperlink r:id=\"rId1\">"), "超链接元素要保留");
        assert!(xml.contains("<w:t>链接</w:t>"), "链接文字要保留");
        assert!(xml.contains("前缀") && xml.contains("后缀"));
        assert!(!xml.contains("<w:t>前</w:t>"), "旧文字要被替换");
        let checked = inspect_bytes(&patched).unwrap();
        assert_eq!(checked.blocks[0].text, "前缀链接后缀");

        // 链接文字被改掉（新文字里不再出现链接文字）→ 拒绝，否则会丢链接目标
        let bad = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "前缀另一个网址后缀" }
        ]);
        assert!(patch_bytes(&bytes, &bad).is_err());
    }

    #[test]
    fn text_patch_keeps_drawings_and_content_controls() {
        let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>文字</w:t></w:r><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="100" cy="100"/></wp:inline></w:drawing></w:r><w:sdt><w:sdtPr/><w:sdtContent><w:r><w:t>控件</w:t></w:r></w:sdtContent></w:sdt></w:p>
<w:sectPr/>
</w:body></w:document>"#;
        let bytes = build_docx(doc, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "新文字控件" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("<w:drawing>"), "图片不能丢");
        assert!(xml.contains("<w:sdtContent>"), "内容控件不能丢");
        assert!(xml.contains("<w:t>控件</w:t>"));
        assert!(xml.contains("新文字"));
        assert!(!xml.contains("<w:t>文字</w:t>"));
        let checked = inspect_bytes(&patched).unwrap();
        assert_eq!(checked.blocks[0].text, "新文字控件");
    }

    #[test]
    fn text_patch_keeps_complex_fields_and_refuses_dropping_result() {
        let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>第</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>页</w:t></w:r></w:p>
<w:sectPr/>
</w:body></w:document>"#;
        let bytes = build_docx(doc, STYLES, &[]);

        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "第1页（补丁）" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("w:fldCharType=\"begin\""), "域结构要保留");
        assert!(xml.contains("w:fldCharType=\"separate\""));
        assert!(xml.contains("w:fldCharType=\"end\""));
        assert!(xml.contains("PAGE"), "域指令要保留");
        assert!(xml.contains("<w:t>1</w:t>"), "域结果要保留");
        let checked = inspect_bytes(&patched).unwrap();
        assert_eq!(checked.blocks[0].text, "第1页（补丁）");

        // 新文字里没有域结果 → 拒绝（否则域会显示成空）
        let bad = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "第X页" }
        ]);
        assert!(patch_bytes(&bytes, &bad).is_err());

        // 嵌套域暂不支持
        let nested = doc.replace(
            "<w:r><w:t>1</w:t></w:r>",
            "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText>PAGEREF _Toc1 \\h</w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r><w:r><w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType=\"end\"/></w:r>",
        );
        let nested_bytes = build_docx(&nested, STYLES, &[]);
        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "第1页" }
        ]);
        assert!(patch_bytes(&nested_bytes, &ops).is_err());
    }

    #[test]
    fn text_patch_in_mixed_format_paragraph_touches_only_target_run() {
        let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>普通</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>重点</w:t></w:r><w:r><w:t>结尾</w:t></w:r></w:p>
<w:sectPr/>
</w:body></w:document>"#;
        let bytes = build_docx(doc, STYLES, &[]);

        // 在“结尾”前插入文字：不应把新文字变成加粗
        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "普通重点新结尾" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("<w:b/>"), "加粗 run 的格式要保留");
        let position = xml.find("重点").unwrap();
        let bold_fragment = &xml[position.saturating_sub(120)..position];
        assert!(bold_fragment.contains("<w:b/>"), "重点仍然在加粗 run 里");
        assert!(
            xml.contains(">新结尾</w:t>"),
            "插入的文字应落在普通 run"
        );
        assert_eq!(inspect_bytes(&patched).unwrap().blocks[0].text, "普通重点新结尾");

        // 改加粗 run 自己的文字：只换这一格，其它 run 不动
        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "普通着重结尾" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("<w:t>普通</w:t>"));
        assert!(xml.contains("<w:t>结尾</w:t>"));
        let position = xml.find("着重").unwrap();
        let bold_fragment = &xml[position.saturating_sub(120)..position];
        assert!(bold_fragment.contains("<w:b/>"), "替换后的文字仍在加粗 run 里");

        // 改动跨两个不同格式的 run：拒绝
        let ops = serde_json::json!([
            { "op": "set_paragraph_text", "index": 0, "text": "普重结尾" }
        ]);
        assert!(patch_bytes(&bytes, &ops).is_err());
    }

    const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
    const DOC_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;

    fn fake_png(width: u32, height: u32) -> Vec<u8> {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&width.to_be_bytes());
        png.extend_from_slice(&height.to_be_bytes());
        png.extend_from_slice(&[8, 2, 0, 0, 0]);
        png
    }

    /// 按扩展名造一份“签名合法”的最小图片数据（语料回归里验证插入用）。
    fn fake_image_bytes(extension: &str) -> Option<Vec<u8>> {
        match extension {
            "png" => Some(fake_png(16, 16)),
            "jpg" | "jpeg" => Some(vec![0xFF, 0xD8, 0xFF, 0xE0]),
            "gif" => Some(b"GIF89a".to_vec()),
            "bmp" => Some(b"BM".to_vec()),
            "svg" => Some(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec()),
            "webp" => Some(b"RIFF\x00\x00\x00\x00WEBP".to_vec()),
            _ => None,
        }
    }

    #[test]
    fn insert_image_adds_media_relationship_and_content_type() {
        let bytes = build_docx_binary(
            RICH_DOC,
            STYLES,
            &[
                ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
                ("word/_rels/document.xml.rels", DOC_RELS.as_bytes()),
            ],
        );
        let png = fake_png(100, 50);
        let data = base64::engine::general_purpose::STANDARD.encode(&png);
        let ops = serde_json::json!([
            { "op": "insert_image", "index": 0, "dataBase64": data, "extension": "png" }
        ]);
        let (patched, _, changed) = patch_bytes(&bytes, &ops).unwrap();
        assert!(changed.contains(&"word/media/image1.png".to_string()));
        assert!(changed.contains(&"word/_rels/document.xml.rels".to_string()));
        assert!(changed.contains(&"[Content_Types].xml".to_string()));

        let parts = read_zip(&patched).unwrap();
        assert_eq!(parts["word/media/image1.png"], png);
        let document = String::from_utf8(parts[DOCUMENT_PART].clone()).unwrap();
        assert!(document.contains("<w:drawing>"));
        assert!(document.contains("r:embed=\"rId2\""));
        // 100px × 50px → 952500 × 476250 EMU
        assert!(document.contains("cx=\"952500\""), "extent 宽度应换算成 EMU");
        assert!(document.contains("cy=\"476250\""));
        let rels = String::from_utf8(parts["word/_rels/document.xml.rels"].clone()).unwrap();
        assert!(rels.contains("Id=\"rId2\""));
        assert!(rels.contains("Target=\"media/image1.png\""));
        let content_types = String::from_utf8(parts["[Content_Types].xml"].clone()).unwrap();
        assert!(content_types.contains("Extension=\"png\""));
        assert!(content_types.contains("image/png"));

        let inspected = inspect_bytes(&patched).unwrap();
        let image = inspected
            .images
            .iter()
            .find(|image| image.part == "word/media/image1.png")
            .unwrap();
        assert!(image.used, "新插入的图片应被正文引用");
        assert_eq!(image.extension, "png");

        // 不带 index：插到 sectPr 之前（文末）
        let ops = serde_json::json!([
            { "op": "insert_image", "dataBase64": base64::engine::general_purpose::STANDARD.encode(&png), "extension": "png" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let document = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(document.find("<w:drawing>").unwrap() < document.find("<w:sectPr").unwrap());
    }

    #[test]
    fn insert_image_refuses_bad_input() {
        let png = fake_png(10, 10);
        let data = base64::engine::general_purpose::STANDARD.encode(&png);
        let no_types = build_docx(RICH_DOC, STYLES, &[]);
        for bytes in [no_types] {
            let ops = serde_json::json!([
                { "op": "insert_image", "dataBase64": data, "extension": "png" }
            ]);
            assert!(patch_bytes(&bytes, &ops).is_err(), "缺少 content types 应拒绝");
        }

        let bytes = build_docx_binary(
            RICH_DOC,
            STYLES,
            &[("[Content_Types].xml", CONTENT_TYPES.as_bytes())],
        );
        let jpeg_data = base64::engine::general_purpose::STANDARD.encode([0xFFu8, 0xD8, 0xFF]);
        for bad in [
            serde_json::json!([{ "op": "insert_image", "dataBase64": jpeg_data, "extension": "png" }]),
            serde_json::json!([{ "op": "insert_image", "dataBase64": data, "extension": "txt" }]),
            serde_json::json!([{ "op": "insert_image", "dataBase64": "***", "extension": "png" }]),
            serde_json::json!([{ "op": "insert_image", "dataBase64": data, "extension": "png", "index": 99 }]),
        ] {
            assert!(patch_bytes(&bytes, &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn delete_image_removes_drawing_but_keeps_media() {
        let png = fake_png(40, 30);
        let document = RICH_DOC.replace(
            "<w:sectPr/>",
            &format!("{}{}", inline_drawing("rId2", 100, 100, 1, "image1.png"), "<w:sectPr/>"),
        );
        let rels = DOC_RELS.replace(
            "</Relationships>",
            "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/image1.png\"/></Relationships>",
        );
        let bytes = build_docx_binary(
            &document,
            STYLES,
            &[
                ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
                ("word/_rels/document.xml.rels", rels.as_bytes()),
                ("word/media/image1.png", &png),
            ],
        );
        let inspected = inspect_bytes(&bytes).unwrap();
        assert!(inspected.images[0].used);

        let ops = serde_json::json!([{ "op": "delete_image", "part": "word/media/image1.png" }]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let parts = read_zip(&patched).unwrap();
        let patched_document = String::from_utf8(parts[DOCUMENT_PART].clone()).unwrap();
        assert!(!patched_document.contains("<w:drawing>"), "图片引用要删除");
        assert_eq!(parts["word/media/image1.png"], png, "媒介文件保留（Word 会忽略未引用的图）");
        let before = read_zip(&bytes).unwrap();
        assert_eq!(
            parts.get("word/_rels/document.xml.rels"),
            before.get("word/_rels/document.xml.rels"),
            "relationship 不动"
        );
        let rechecked = inspect_bytes(&patched).unwrap();
        assert!(!rechecked.images[0].used, "删除后应标记为未引用");
        assert_eq!(rechecked.blocks.len(), inspected.blocks.len(), "段落结构不变");

        for bad in [
            serde_json::json!([{ "op": "delete_image", "part": "word/media/image1.png" }]),
            serde_json::json!([{ "op": "delete_image", "part": "word/document.xml" }]),
        ] {
            let target = if bad[0]["part"] == "word/document.xml" { bytes.clone() } else { patched.clone() };
            assert!(patch_bytes(&target, &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn resize_image_scales_ratio_and_updates_both_extents() {
        let png = fake_png(40, 30);
        let document = RICH_DOC.replace(
            "<w:sectPr/>",
            &format!(
                "{}{}",
                inline_drawing("rId2", 1000, 2000, 1, "image1.png"),
                "<w:sectPr/>"
            ),
        );
        let rels = DOC_RELS.replace(
            "</Relationships>",
            "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/image1.png\"/></Relationships>",
        );
        let bytes = build_docx_binary(
            &document,
            STYLES,
            &[
                ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
                ("word/_rels/document.xml.rels", rels.as_bytes()),
                ("word/media/image1.png", &png),
            ],
        );

        // 只给宽度：高度按 1000:2000 的比例变成 2000
        let ops = serde_json::json!([
            { "op": "set_image_size", "part": "word/media/image1.png", "widthEmu": 1500 }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("<wp:extent cx=\"1500\" cy=\"3000\"/>"), "wp:extent 要更新: {xml}");
        assert!(xml.contains("<a:ext cx=\"1500\" cy=\"3000\"/>"), "a:ext 也要更新");

        // 宽高都给：直接使用
        let ops = serde_json::json!([
            { "op": "set_image_size", "part": "word/media/image1.png", "widthEmu": 800, "heightEmu": 600 }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let xml = String::from_utf8(read_zip(&patched).unwrap()[DOCUMENT_PART].clone()).unwrap();
        assert!(xml.contains("<wp:extent cx=\"800\" cy=\"600\"/>"));

        for bad in [
            serde_json::json!([{ "op": "set_image_size", "part": "word/media/image1.png" }]),
            serde_json::json!([{ "op": "set_image_size", "part": "word/media/image9.png", "widthEmu": 100 }]),
            serde_json::json!([{ "op": "set_image_size", "part": "word/document.xml", "widthEmu": 100 }]),
        ] {
            assert!(patch_bytes(&bytes, &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn comments_inspect_and_patch_keep_annotation_mark() {
        let comments = r#"<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:comment w:id="0" w:author="张三" w:date="2026-01-01T00:00:00Z"><w:p><w:r><w:rPr><w:annotationRef/></w:rPr><w:annotationRef/></w:r><w:r><w:t>第一条批注</w:t></w:r></w:p></w:comment>
<w:comment w:id="1" w:author="李四"><w:p><w:r><w:t>第二条批注</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:comment>
</w:comments>"#;
        let bytes = build_docx(RICH_DOC, STYLES, &[("word/comments.xml", comments)]);
        let inspected = inspect_bytes(&bytes).unwrap();
        assert_eq!(inspected.comments, 2);
        assert_eq!(inspected.comment_paragraphs.len(), 3);
        let first = &inspected.comment_paragraphs[0];
        assert_eq!(first.id, "0");
        assert_eq!(first.author.as_deref(), Some("张三"));
        assert_eq!(first.text, "第一条批注");

        let ops = serde_json::json!([
            { "op": "set_note_text", "noteKind": "comment", "noteId": "0", "index": 0, "text": "改过的批注" }
        ]);
        let (patched, _, changed) = patch_bytes(&bytes, &ops).unwrap();
        assert_eq!(changed, vec!["word/comments.xml".to_string()]);
        let after = read_zip(&patched).unwrap();
        let xml = String::from_utf8(after["word/comments.xml"].clone()).unwrap();
        assert!(xml.contains("<w:annotationRef/>"), "批注引用标记要保留");
        assert!(xml.contains("改过的批注"));
        assert!(!xml.contains("第一条批注"));
        assert!(xml.contains("第二条批注"), "其它批注不能被改");
        assert!(xml.contains("w:author=\"张三\""), "作者信息保留");
        let before = read_zip(&bytes).unwrap();
        assert_eq!(after.get(DOCUMENT_PART), before.get(DOCUMENT_PART));

        let rechecked = inspect_bytes(&patched).unwrap();
        assert_eq!(rechecked.comment_paragraphs[0].text, "改过的批注");
        assert_eq!(rechecked.comment_paragraphs[1].text, "第二条批注");

        // 第二段越界、批注 id 不存在都要拒绝
        for bad in [
            serde_json::json!([{ "op": "set_note_text", "noteKind": "comment", "noteId": "0", "index": 3, "text": "x" }]),
            serde_json::json!([{ "op": "set_note_text", "noteKind": "comment", "noteId": "9", "index": 0, "text": "x" }]),
        ] {
            assert!(patch_bytes(&bytes, &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn inspect_reports_headers_comments_and_preserved_parts() {
        let result = inspect_bytes(&rich_docx()).unwrap();
        assert!(result.has_header);
        assert!(result.has_footer);
        assert_eq!(result.comments, 1);
        assert!(result.preserved_parts.iter().any(|name| name.contains("header1.xml")));
        assert!(result.preserved_parts.iter().any(|name| name.contains("comments.xml")));
        assert_eq!(result.blocks.len(), 4);
        assert_eq!(result.header_paragraphs.len(), 1);
        assert_eq!(result.header_paragraphs[0].part, "word/header1.xml");
        assert_eq!(result.header_paragraphs[0].index, 0);
        assert_eq!(result.header_paragraphs[0].text, "页眉");
        assert_eq!(result.footer_paragraphs[0].text, "页脚");
    }

    #[test]
    fn patch_header_and_footer_text_keeps_body_and_other_parts() {
        let bytes = rich_docx();
        let ops = serde_json::json!([
            { "op": "set_part_text", "part": "word/header1.xml", "index": 0, "text": "新页眉" },
            { "op": "set_part_text", "part": "word/footer1.xml", "index": 0, "text": "第 1 页" }
        ]);
        let (patched, summaries, changed) = patch_bytes(&bytes, &ops).unwrap();
        assert!(changed.contains(&"word/header1.xml".to_string()));
        assert!(changed.contains(&"word/footer1.xml".to_string()));
        assert!(!changed.contains(&DOCUMENT_PART.to_string()));
        assert_eq!(summaries.len(), 2);

        let before = read_zip(&bytes).unwrap();
        let after = read_zip(&patched).unwrap();
        let header = String::from_utf8(after["word/header1.xml"].clone()).unwrap();
        let footer = String::from_utf8(after["word/footer1.xml"].clone()).unwrap();
        assert!(header.contains("新页眉"));
        assert!(!header.contains(">页眉<"));
        assert!(footer.contains("第 1 页"));
        assert_eq!(after.get(DOCUMENT_PART), before.get(DOCUMENT_PART), "正文不能被改");
        assert_eq!(after.get("word/comments.xml"), before.get("word/comments.xml"));

        let rechecked = inspect_bytes(&patched).unwrap();
        assert_eq!(rechecked.header_paragraphs[0].text, "新页眉");
        assert_eq!(rechecked.footer_paragraphs[0].text, "第 1 页");
    }

    #[test]
    fn set_part_text_refuses_body_and_bad_indices() {
        let bytes = rich_docx();
        for bad in [
            serde_json::json!([
                { "op": "set_part_text", "part": "word/document.xml", "index": 0, "text": "x" }
            ]),
            serde_json::json!([
                { "op": "set_part_text", "part": "word/header1.xml", "index": 9, "text": "x" }
            ]),
        ] {
            assert!(patch_bytes(&bytes, &bad).is_err(), "应当拒绝: {bad}");
        }
    }

    #[test]
    fn noop_save_roundtrips_every_part_byte_identical() {
        let bytes = rich_docx();
        let output = write_zip_replacing(&bytes, &HashMap::new()).unwrap();
        let before = read_zip(&bytes).unwrap();
        let after = read_zip(&output).unwrap();
        assert_eq!(before.len(), after.len());
        for (name, content) in before.iter() {
            assert_eq!(after.get(name), Some(content), "part 被改写: {name}");
        }
    }

    #[test]
    fn patch_rich_document_keeps_header_footer_and_comments() {
        let bytes = rich_docx();
        let ops = serde_json::json!([
            { "op": "set_paragraph_font", "index": 1, "font": "楷体" }
        ]);
        let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
        let before = read_zip(&bytes).unwrap();
        let after = read_zip(&patched).unwrap();
        for name in ["word/header1.xml", "word/footer1.xml", "word/comments.xml"] {
            assert_eq!(after.get(name), before.get(name), "part 被改写: {name}");
        }
        let rechecked = inspect_bytes(&patched).unwrap();
        assert_eq!(rechecked.blocks[1].font.as_deref(), Some("楷体"));
        // 带超链接/表格的其它块不受影响
        assert_eq!(rechecked.blocks[0].font.as_deref(), Some("黑体"));
    }

    /// 真实文档语料回归：`LIGHTR_OOXML_CORPUS` 指向目录（默认 Downloads），最多 20 份。
    #[test]
    #[ignore]
    fn regression_corpus_from_env() {
        let dir = std::env::var("LIGHTR_OOXML_CORPUS").unwrap_or_else(|_| {
            format!(
                "{}\\Downloads",
                std::env::var("USERPROFILE").unwrap_or_default()
            )
        });
        run_corpus(&dir);
    }

    /// 合成语料：覆盖页眉页脚/脚注/批注/修订/图片/超链接/混合格式/表格等组合，
    /// 每次 `cargo test` 都会跑，避免只有单点用例。
    #[test]
    fn regression_synthetic_corpus() {
        let dir = std::env::temp_dir().join("lightr-ooxml-synthetic-corpus");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let corpus = synthetic_corpus();
        assert!(corpus.len() >= 20, "合成语料至少 20 份");
        for (name, bytes) in corpus {
            std::fs::write(dir.join(name), bytes).unwrap();
        }
        run_corpus(dir.to_str().unwrap());
    }

    /// 生成 20 份结构各异的 docx（不依赖外部文件）。
    fn synthetic_corpus() -> Vec<(String, Vec<u8>)> {
        let mut docs: Vec<(String, Vec<u8>)> = Vec::new();
        let png = fake_png(60, 40);
        let rels_with_image = DOC_RELS.replace(
            "</Relationships>",
            "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/image1.png\"/></Relationships>",
        );
        let image_extras = |rels: &str, media: bool| -> Vec<(String, Vec<u8>)> {
            let mut extras: Vec<(String, Vec<u8>)> = vec![
                (
                    "[Content_Types].xml".to_string(),
                    CONTENT_TYPES.as_bytes().to_vec(),
                ),
                (
                    "word/_rels/document.xml.rels".to_string(),
                    rels.as_bytes().to_vec(),
                ),
            ];
            if media {
                extras.push(("word/media/image1.png".to_string(), png.clone()));
            }
            extras
        };

        // 1-3：纯文字 + 不同字体（直接格式）
        for (index, font) in ["宋体", "黑体", "楷体"].iter().enumerate() {
            let doc = DOC.replace("楷体", font);
            docs.push((format!("text-{index}.docx"), build_docx(&doc, STYLES, &[])));
        }

        // 4-6：表格（基础 / 合并单元格 / 带底纹）
        docs.push(("table-basic.docx".into(), build_docx(TABLE_DOC, STYLES, &[])));
        let merged = TABLE_DOC.replace(
            "<w:tc><w:tcPr><w:shd w:fill=\"EEEEEE\"/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:tcPr><w:gridSpan w:val=\"2\"/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>",
        );
        docs.push(("table-merged.docx".into(), build_docx(&merged, STYLES, &[])));
        let vmerge = TABLE_DOC.replace(
            "<w:tc><w:tcPr><w:shd w:fill=\"EEEEEE\"/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:tcPr><w:vMerge w:val=\"restart\"/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>",
        )
        .replace(
            "<w:tc><w:tcPr><w:shd w:fill=\"EEEEEE\"/></w:tcPr><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>",
        );
        docs.push(("table-vmerge.docx".into(), build_docx(&vmerge, STYLES, &[])));

        // 7-8：页眉页脚 + 批注
        docs.push(("rich.docx".into(), rich_docx()));
        let multi_header = HEADER.replace(
            "</w:hdr>",
            "<w:p><w:r><w:t>第二行页眉</w:t></w:r></w:p></w:hdr>",
        );
        docs.push((
            "rich-multi-header.docx".into(),
            build_docx(
                RICH_DOC,
                STYLES,
                &[
                    ("word/header1.xml", multi_header.as_str()),
                    ("word/footer1.xml", FOOTER),
                    ("word/comments.xml", COMMENTS),
                ],
            ),
        ));

        // 9-10：脚注 / 尾注
        docs.push((
            "notes-footnote.docx".into(),
            build_docx(RICH_DOC, STYLES, &[("word/footnotes.xml", FOOTNOTES)]),
        ));
        docs.push((
            "notes-both.docx".into(),
            build_docx(
                RICH_DOC,
                STYLES,
                &[
                    ("word/footnotes.xml", FOOTNOTES),
                    ("word/endnotes.xml", ENDNOTES),
                ],
            ),
        ));

        // 11-13：超链接 / 混合格式 / 内容控件
        let hyperlink_doc = RICH_DOC.replace(
            "<w:tbl>",
            "<w:p><w:r><w:t>前</w:t></w:r><w:hyperlink r:id=\"rId1\"><w:r><w:t>链接</w:t></w:r></w:hyperlink><w:r><w:t>后</w:t></w:r></w:p><w:tbl>",
        );
        docs.push(("inline-hyperlink.docx".into(), build_docx(&hyperlink_doc, STYLES, &[])));
        let mixed_doc = RICH_DOC.replace(
            "<w:tbl>",
            "<w:p><w:r><w:t>普通</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>重点</w:t></w:r><w:r><w:t>结尾</w:t></w:r></w:p><w:tbl>",
        );
        docs.push(("inline-mixed.docx".into(), build_docx(&mixed_doc, STYLES, &[])));
        let sdt_doc = RICH_DOC.replace(
            "<w:tbl>",
            "<w:p><w:r><w:t>文</w:t></w:r><w:sdt><w:sdtPr/><w:sdtContent><w:r><w:t>控件</w:t></w:r></w:sdtContent></w:sdt></w:p><w:tbl>",
        );
        docs.push(("inline-sdt.docx".into(), build_docx(&sdt_doc, STYLES, &[])));

        // 14-15：修订（内联 / 表格行）
        let revisions_doc = RICH_DOC.replace(
            "<w:tbl>",
            "<w:p><w:r><w:t>保留</w:t></w:r><w:ins w:id=\"1\" w:author=\"a\"><w:r><w:t>新增</w:t></w:r></w:ins><w:del w:id=\"2\" w:author=\"a\"><w:r><w:delText>删除</w:delText></w:r></w:del><w:r><w:rPr><w:rPrChange w:id=\"3\" w:author=\"a\"><w:rPr/></w:rPrChange></w:rPr><w:t>后</w:t></w:r></w:p><w:tbl>",
        );
        docs.push(("revisions-inline.docx".into(), build_docx(&revisions_doc, STYLES, &[])));
        let revisions_rows = revisions_doc.replace(
            "<w:tbl>",
            "<w:tbl><w:tr><w:trPr><w:del w:id=\"9\" w:author=\"a\"/></w:trPr><w:tc><w:p><w:r><w:t>删行</w:t></w:r></w:p></w:tc></w:tr>",
        );
        docs.push(("revisions-rows.docx".into(), build_docx(&revisions_rows, STYLES, &[])));

        // 16-18：图片（引用 / 未引用 / 多张）
        let image_doc = RICH_DOC.replace(
            "<w:sectPr/>",
            &format!("{}{}", inline_drawing("rId2", 300000, 200000, 1, "image1.png"), "<w:sectPr/>"),
        );
        docs.push((
            "image-1.docx".into(),
            write_docx(&image_doc, STYLES, &image_extras(&rels_with_image, true)),
        ));
        docs.push((
            "image-orphan.docx".into(),
            write_docx(RICH_DOC, STYLES, &image_extras(&rels_with_image, true)),
        ));
        let two_images = RICH_DOC.replace(
            "<w:sectPr/>",
            &format!(
                "{}{}{}",
                inline_drawing("rId2", 300000, 200000, 1, "image1.png"),
                inline_drawing("rId3", 400000, 100000, 2, "image2.png"),
                "<w:sectPr/>"
            ),
        );
        let rels_two = DOC_RELS.replace(
            "</Relationships>",
            "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/image1.png\"/><Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/image2.png\"/></Relationships>",
        );
        let mut extras_two = image_extras(&rels_two, true);
        extras_two.push(("word/media/image2.png".to_string(), png.clone()));
        docs.push((
            "image-2.docx".into(),
            write_docx(&two_images, STYLES, &extras_two),
        ));

        // 19-20：综合（页眉页脚 + 脚注 + 批注 + 表格 + 修订）
        let combo_doc = RICH_DOC.replace(
            "<w:tbl>",
            "<w:p><w:ins w:id=\"5\" w:author=\"a\"><w:r><w:t>综合新增</w:t></w:r></w:ins></w:p><w:tbl>",
        );
        docs.push((
            "combo-a.docx".into(),
            build_docx(
                &combo_doc,
                STYLES,
                &[
                    ("word/header1.xml", HEADER),
                    ("word/footer1.xml", FOOTER),
                    ("word/comments.xml", COMMENTS),
                    ("word/footnotes.xml", FOOTNOTES),
                ],
            ),
        ));
        docs.push((
            "combo-b.docx".into(),
            build_docx(
                TABLE_DOC,
                STYLES,
                &[
                    ("word/header1.xml", multi_header.as_str()),
                    ("word/footer1.xml", FOOTER),
                    ("word/endnotes.xml", ENDNOTES),
                ],
            ),
        ));

        docs
    }

    /// 对目录里的 docx 逐份跑同一套回归检查（真实语料与合成语料共用）。
    fn run_corpus(dir: &str) {
        let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(&dir)
            .expect("语料目录不可读")
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("docx"))
            .collect();
        files.sort();
        files.truncate(20);
        assert!(!files.is_empty(), "语料目录没有 docx: {dir}");

        let mut checked = 0usize;
        for file in files {
            let bytes = std::fs::read(&file).unwrap();
            let inspected = inspect_bytes(&bytes).unwrap_or_else(|error| {
                panic!("{} 解析失败: {error}", file.display())
            });

            // 1) 无操作保存：每个 part 字节一致
            let noop = write_zip_replacing(&bytes, &HashMap::new()).unwrap();
            let before = read_zip(&bytes).unwrap();
            let after = read_zip(&noop).unwrap();
            for (name, content) in before.iter() {
                assert_eq!(
                    after.get(name),
                    Some(content),
                    "{} 的 part 被改写: {name}",
                    file.display()
                );
            }

            // 1.5) 段落文字补丁（含超链接/内容控件/混合格式的段落也要能改；
            //      真实文档里遇到复杂域等合法拒绝就跳过）
            if let Some(block) = inspected
                .blocks
                .iter()
                .find(|block| block.kind == "paragraph" && !block.text.trim().is_empty())
            {
                let new_text = format!("{}（补丁）", block.text);
                let ops = serde_json::json!([
                    { "op": "set_paragraph_text", "index": block.index, "text": new_text }
                ]);
                match patch_bytes(&bytes, &ops) {
                    Ok((patched, _, _)) => {
                        let rechecked = inspect_bytes(&patched).unwrap();
                        let updated = rechecked
                            .blocks
                            .iter()
                            .find(|item| item.index == block.index)
                            .expect("补丁后段落消失");
                        assert_eq!(updated.text, new_text, "{}", file.display());
                        let patched_parts = read_zip(&patched).unwrap();
                        for (name, content) in before.iter() {
                            if name == DOCUMENT_PART {
                                continue;
                            }
                            assert_eq!(
                                patched_parts.get(name),
                                Some(content),
                                "{} 文本补丁改写了 part: {name}",
                                file.display()
                            );
                        }
                        println!("  text #{} patched", block.index);
                    }
                    Err(error) => println!("  text #{} skipped: {error}", block.index),
                }
            }

            // 2) 改第一个标题样式字体，验证生效且其它 part 不变
            let heading_style = inspected
                .blocks
                .iter()
                .find(|block| block.heading_level.is_some())
                .and_then(|block| block.style_id.clone());
            if let Some(style_id) = heading_style {
                let ops = serde_json::json!([
                    { "op": "set_style_font", "styleId": style_id, "font": "宋体" }
                ]);
                let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap();
                let rechecked = inspect_bytes(&patched).unwrap();
                let heading = rechecked
                    .blocks
                    .iter()
                    .find(|block| block.heading_level.is_some())
                    .unwrap();
                assert_eq!(heading.font.as_deref(), Some("宋体"), "{}", file.display());
                let patched_parts = read_zip(&patched).unwrap();
                for (name, content) in before.iter() {
                    if name == DOCUMENT_PART || name == STYLES_PART {
                        continue;
                    }
                    assert_eq!(
                        patched_parts.get(name),
                        Some(content),
                        "{} 补丁后 part 被改写: {name}",
                        file.display()
                    );
                }
            }

            // 3) 表格结构补丁：插入一行 + 一列，行列数必须同步增长
            for table in inspected
                .blocks
                .iter()
                .filter(|block| block.kind == "table" && !block.merged)
            {
                let rows = table.rows.unwrap_or(0);
                let cols = table.cols.unwrap_or(0);
                let ops = serde_json::json!([
                    { "op": "insert_table_row", "index": table.index, "row": 0, "position": "after" },
                    { "op": "insert_table_column", "index": table.index, "col": 0, "position": "after" }
                ]);
                let (patched, _, _) = patch_bytes(&bytes, &ops)
                    .unwrap_or_else(|error| panic!("{} 表格补丁失败: {error}", file.display()));
                let rechecked = inspect_bytes(&patched).unwrap();
                let updated = rechecked
                    .blocks
                    .iter()
                    .find(|block| block.index == table.index)
                    .expect("补丁后表格块消失");
                assert_eq!(updated.rows, Some(rows + 1), "{}", file.display());
                assert_eq!(updated.cols, Some(cols + 1), "{}", file.display());
                let patched_parts = read_zip(&patched).unwrap();
                for (name, content) in before.iter() {
                    if name == DOCUMENT_PART {
                        continue;
                    }
                    assert_eq!(
                        patched_parts.get(name),
                        Some(content),
                        "{} 表格补丁改写了 part: {name}",
                        file.display()
                    );
                }
                println!(
                    "  table #{} {rows}×{cols} -> {}×{}",
                    table.index,
                    updated.rows.unwrap_or(0),
                    updated.cols.unwrap_or(0)
                );
            }

            // 4) 单元格文本补丁：改第一个有文字的单元格，其余 part 不变
            for table in inspected.blocks.iter().filter(|block| block.kind == "table") {
                let Some(cells) = table.cells.as_ref() else {
                    continue;
                };
                let mut target: Option<(usize, usize)> = None;
                for (row_index, row) in cells.iter().enumerate() {
                    for (col_index, text) in row.iter().enumerate() {
                        if !text.trim().is_empty() {
                            target = Some((row_index, col_index));
                            break;
                        }
                    }
                    if target.is_some() {
                        break;
                    }
                }
                let Some((row, col)) = target else { continue };
                let new_text = "Lightr 单元格补丁";
                let ops = serde_json::json!([
                    { "op": "set_cell_text", "index": table.index, "row": row, "col": col, "text": new_text }
                ]);
                let (patched, _, _) = patch_bytes(&bytes, &ops)
                    .unwrap_or_else(|error| panic!("{} 单元格补丁失败: {error}", file.display()));
                let rechecked = inspect_bytes(&patched).unwrap();
                let updated = rechecked
                    .blocks
                    .iter()
                    .find(|block| block.index == table.index)
                    .expect("补丁后表格块消失");
                let cell = updated
                    .cells
                    .as_ref()
                    .and_then(|cells| cells.get(row))
                    .and_then(|row| row.get(col))
                    .cloned()
                    .unwrap_or_default();
                assert_eq!(cell, new_text, "{}", file.display());
                let patched_parts = read_zip(&patched).unwrap();
                for (name, content) in before.iter() {
                    if name == DOCUMENT_PART {
                        continue;
                    }
                    assert_eq!(
                        patched_parts.get(name),
                        Some(content),
                        "{} 单元格补丁改写了 part: {name}",
                        file.display()
                    );
                }
                println!("  cell #{} [{row},{col}] -> {new_text}", table.index);
                break;
            }

            // 5) 合并/拆分往返：表格行列数必须回到原样
            if let Some(table) = inspected
                .blocks
                .iter()
                .find(|block| block.kind == "table" && !block.merged)
            {
                let cols = table.cols.unwrap_or(0);
                if cols >= 2 {
                    let ops = serde_json::json!([
                        { "op": "merge_table_cells", "index": table.index, "row": 0, "col": 0, "rows": 1, "cols": 2 },
                        { "op": "split_table_cell", "index": table.index, "row": 0, "col": 0 }
                    ]);
                    let (patched, _, _) = patch_bytes(&bytes, &ops).unwrap_or_else(|error| {
                        panic!("{} 合并/拆分失败: {error}", file.display())
                    });
                    let rechecked = inspect_bytes(&patched).unwrap();
                    let updated = rechecked
                        .blocks
                        .iter()
                        .find(|block| block.index == table.index)
                        .expect("补丁后表格块消失");
                    assert_eq!(updated.rows, table.rows, "{}", file.display());
                    assert_eq!(updated.cols, table.cols, "{}", file.display());
                    assert!(!updated.merged, "{}", file.display());
                    println!("  merge/split #{} ok", table.index);
                }
            }

            // 6) 页眉/页脚文字：只改目标 part，正文不变
            let header = inspected.header_paragraphs.first().cloned();
            let footer = inspected.footer_paragraphs.first().cloned();
            for (label, target) in [("页眉", header), ("页脚", footer)] {
                let Some(target) = target else { continue };
                let new_text = format!("Lightr {label}补丁");
                let ops = serde_json::json!([
                    { "op": "set_part_text", "part": target.part, "index": target.index, "text": new_text }
                ]);
                let (patched, _, changed) = patch_bytes(&bytes, &ops)
                    .unwrap_or_else(|error| panic!("{} {label}补丁失败: {error}", file.display()));
                assert_eq!(changed, vec![target.part.clone()], "{}", file.display());
                let rechecked = inspect_bytes(&patched).unwrap();
                let list = if label == "页眉" {
                    &rechecked.header_paragraphs
                } else {
                    &rechecked.footer_paragraphs
                };
                let updated = list
                    .iter()
                    .find(|item| item.part == target.part && item.index == target.index)
                    .expect("补丁后段落消失");
                assert_eq!(updated.text, new_text, "{}", file.display());
                let patched_parts = read_zip(&patched).unwrap();
                assert_eq!(
                    patched_parts.get(DOCUMENT_PART),
                    before.get(DOCUMENT_PART),
                    "{} 正文被改写",
                    file.display()
                );
                println!("  {label} {} 第 {} 段 -> {new_text}", target.part, target.index);
            }

            // 7) 脚注/尾注文字：只改 footnotes/endnotes part，正文不变
            if let Some(note) = inspected.notes.first() {
                let kind = if note.kind == "endnote" { "endnote" } else { "footnote" };
                let part = if kind == "endnote" {
                    "word/endnotes.xml"
                } else {
                    "word/footnotes.xml"
                };
                let new_text = format!("Lightr {}补丁", if kind == "endnote" { "尾注" } else { "脚注" });
                let ops = serde_json::json!([{
                    "op": "set_note_text",
                    "noteKind": kind,
                    "noteId": note.id,
                    "index": note.index,
                    "text": new_text
                }]);
                let (patched, _, changed) = patch_bytes(&bytes, &ops)
                    .unwrap_or_else(|error| panic!("{} 脚注补丁失败: {error}", file.display()));
                assert_eq!(changed, vec![part.to_string()], "{}", file.display());
                let rechecked = inspect_bytes(&patched).unwrap();
                let updated = rechecked
                    .notes
                    .iter()
                    .find(|item| item.kind == kind && item.id == note.id && item.index == note.index)
                    .expect("补丁后注释段落消失");
                assert_eq!(updated.text.trim(), new_text, "{}", file.display());
                println!("  {kind} {} 第 {} 段 -> {new_text}", note.id, note.index);
            }

            // 8) 图片：有媒介文件时替换第一张，其它 part 不变
            if let Some(image) = inspected.images.first() {
                let sample = match image.extension.as_str() {
                    "png" => Some(vec![0x89u8, b'P', b'N', b'G', 0, 0, 0, 0]),
                    "jpg" | "jpeg" => Some(vec![0xFFu8, 0xD8, 0xFF, 0xE0]),
                    "gif" => Some(b"GIF89a".to_vec()),
                    "bmp" => Some(b"BM".to_vec()),
                    "svg" => Some(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec()),
                    "webp" => Some(b"RIFF\x00\x00\x00\x00WEBP".to_vec()),
                    _ => None,
                };
                if let Some(sample) = sample {
                    let data = base64::engine::general_purpose::STANDARD.encode(&sample);
                    let ops = serde_json::json!([{
                        "op": "replace_image",
                        "part": image.part,
                        "dataBase64": data
                    }]);
                    let (patched, _, changed) = patch_bytes(&bytes, &ops)
                        .unwrap_or_else(|error| panic!("{} 图片替换失败: {error}", file.display()));
                    assert_eq!(changed, vec![image.part.clone()], "{}", file.display());
                    let after_image = read_zip(&patched).unwrap();
                    assert_eq!(after_image[&image.part], sample, "{}", file.display());
                    for (name, content) in before.iter() {
                        if *name == image.part {
                            continue;
                        }
                        assert_eq!(after_image.get(name), Some(content), "part 被改写: {name}");
                    }
                    println!("  image {} -> {} 字节", image.part, sample.len());
                }
            }

            // 9) 批注文字：只改 comments part
            if let Some(comment) = inspected.comment_paragraphs.first() {
                let new_text = "Lightr 批注补丁";
                let ops = serde_json::json!([{
                    "op": "set_note_text",
                    "noteKind": "comment",
                    "noteId": comment.id,
                    "index": comment.index,
                    "text": new_text
                }]);
                let (patched, _, changed) = patch_bytes(&bytes, &ops)
                    .unwrap_or_else(|error| panic!("{} 批注补丁失败: {error}", file.display()));
                assert_eq!(changed, vec!["word/comments.xml".to_string()], "{}", file.display());
                let rechecked = inspect_bytes(&patched).unwrap();
                let updated = rechecked
                    .comment_paragraphs
                    .iter()
                    .find(|item| item.id == comment.id && item.index == comment.index)
                    .expect("补丁后批注段落消失");
                assert_eq!(updated.text, new_text, "{}", file.display());
                let patched_parts = read_zip(&patched).unwrap();
                assert_eq!(
                    patched_parts.get(DOCUMENT_PART),
                    before.get(DOCUMENT_PART),
                    "{} 正文被改写",
                    file.display()
                );
                println!("  comment {} 第 {} 段 -> {new_text}", comment.id, comment.index);
            }

            // 10) 修订：有修订就接受全部，确认不再残留
            if inspected.revisions > 0 {
                let patched = patch_bytes(&bytes, &serde_json::json!([{ "op": "accept_revisions" }]))
                    .unwrap_or_else(|error| panic!("{} 接受修订失败: {error}", file.display()))
                    .0;
                let rechecked = inspect_bytes(&patched).unwrap();
                assert_eq!(rechecked.revisions, 0, "{}", file.display());
                println!("  revisions {} -> 0", inspected.revisions);
            }

            // 11) 图片插入/删除：有图片时验证插入新增媒介、删除后引用消失
            if let Some(image) = inspected.images.first() {
                let sample = fake_image_bytes(&image.extension);
                if let Some(sample) = sample {
                    let data = base64::engine::general_purpose::STANDARD.encode(&sample);
                    let ops = serde_json::json!([
                        { "op": "insert_image", "dataBase64": data, "extension": image.extension }
                    ]);
                    if let Ok((patched, _, _)) = patch_bytes(&bytes, &ops) {
                        let rechecked = inspect_bytes(&patched).unwrap();
                        assert_eq!(
                            rechecked.images.len(),
                            inspected.images.len() + 1,
                            "{} 插入图片应新增媒介文件",
                            file.display()
                        );
                        println!("  image inserted ({})", image.extension);
                    }
                }
                if image.used {
                    let ops = serde_json::json!([
                        { "op": "delete_image", "part": image.part }
                    ]);
                    let (patched, _, _) = patch_bytes(&bytes, &ops)
                        .unwrap_or_else(|error| panic!("{} 删除图片失败: {error}", file.display()));
                    let rechecked = inspect_bytes(&patched).unwrap();
                    let after = rechecked
                        .images
                        .iter()
                        .find(|item| item.part == image.part)
                        .expect("删除后媒介文件应保留");
                    assert!(!after.used, "{}", file.display());
                    println!("  image deleted {}", image.part);
                }
            }

            println!(
                "ok {} blocks={} styles={} header={} footer={} comments={} revisions={}",
                file.file_name().unwrap().to_string_lossy(),
                inspected.blocks.len(),
                inspected.styles.len(),
                inspected.has_header,
                inspected.has_footer,
                inspected.comments,
                inspected.revisions
            );
            checked += 1;
        }
        println!("corpus checked={checked}");
    }
}
