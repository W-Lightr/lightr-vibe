//! 截图：可见视口或单个元素裁剪，缩放后编码为 PNG/JPEG。
//!
//! 元素路径的几何全部在这里完成：world 只返回元素相对视口的 CSS 矩形，宿主
//! 负责 `scrollIntoView` 之后的「视口截图 → 按比例裁剪 → 缩放到 maxWidth →
//! 体积重试」。纯函数（`normalize_max_width` / `fit_size` / `crop_rect` /
//! `encode_with_budget`）可单测，不依赖 WebView2。

use std::time::Duration;

use base64::Engine as _;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ExtendedColorType, ImageEncoder, ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::read::{self, BrowserReadError};
use super::surface::BrowserSurface;

pub const DEFAULT_MAX_WIDTH: u32 = 1568;
pub const MAX_WIDTH_LIMIT: u32 = 4096;
pub const MIN_WIDTH: u32 = 64;
/// 编码后体积上限（3.5 MB），超过则缩小重试。
pub const MAX_ENCODED_BYTES: usize = 3_500_000;
/// 元素截图等待帧与编码的总预算。
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(15);

/// 截图区域，CSS 像素、相对视口。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CaptureFormat {
    #[default]
    Png,
    /// Phase 4 的 MCP 截图可选 JPEG；本阶段命令固定 PNG。
    #[allow(dead_code)]
    Jpeg,
}

impl CaptureFormat {
    pub fn mime(self) -> &'static str {
        match self {
            CaptureFormat::Png => "image/png",
            CaptureFormat::Jpeg => "image/jpeg",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CaptureOptions {
    /// 缺省 1568，上限 4096，下限 64。
    pub max_width: Option<u32>,
    pub format: CaptureFormat,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureTarget {
    /// 当前可见视口（不是滚动拼接的整页长图）。
    Viewport,
    /// 快照返回的 ref；`generation` 必须与 ref 同批。
    Element { generation: String, ref_: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOutcome {
    pub mime: String,
    /// base64；不返回本地文件路径。
    pub data: String,
    pub width: u32,
    pub height: u32,
    pub url: String,
    pub region: CaptureRegion,
    /// 元素超出视口、只截了可见部分。
    pub clipped: bool,
}

/// 编码后的字节与像素尺寸。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Encoded {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// 像素矩形（图像坐标系，左上原点）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PixelRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// 裁剪结果：对外的 CSS 区域、对内的像素矩形与是否被视口截断。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Crop {
    pub region: CaptureRegion,
    pub pixels: PixelRect,
    pub clipped: bool,
}

pub fn normalize_max_width(value: Option<u32>) -> u32 {
    match value {
        None | Some(0) => DEFAULT_MAX_WIDTH,
        Some(width) => width.clamp(MIN_WIDTH, MAX_WIDTH_LIMIT),
    }
}

/// 等比缩放到不超过 `max_width`。
pub fn fit_size(width: u32, height: u32, max_width: u32) -> (u32, u32) {
    if max_width == 0 || width == 0 || width <= max_width {
        return (width, height);
    }
    let scaled = ((height as u64 * max_width as u64) / width as u64).max(1) as u32;
    (max_width, scaled)
}

/// 把元素 CSS 矩形映射到视口截图的像素坐标。
///
/// 先与视口相交得到可见的 CSS 区域，再按 `image/inner` 比例映射。完全在视口外
/// 时返回 0 宽高区域与 1×1 像素盒（调用方在此之前已用 world 的 `empty` 拒绝）。
pub fn crop_rect(
    rect: CaptureRegion,
    inner_width: f64,
    inner_height: f64,
    image_width: u32,
    image_height: u32,
) -> Crop {
    let scale_x = if inner_width > 0.0 {
        image_width as f64 / inner_width
    } else {
        1.0
    };
    let scale_y = if inner_height > 0.0 {
        image_height as f64 / inner_height
    } else {
        1.0
    };

    let left = rect.x.max(0.0).min(inner_width);
    let top = rect.y.max(0.0).min(inner_height);
    let right = (rect.x + rect.width).max(0.0).min(inner_width);
    let bottom = (rect.y + rect.height).max(0.0).min(inner_height);
    let clipped = rect.x < 0.0
        || rect.y < 0.0
        || rect.x + rect.width > inner_width
        || rect.y + rect.height > inner_height;

    if right <= left || bottom <= top {
        return Crop {
            region: CaptureRegion {
                x: left,
                y: top,
                width: 0.0,
                height: 0.0,
            },
            pixels: PixelRect {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
            },
            clipped: true,
        };
    }

    let map = |value: f64, scale: f64, limit: u32| -> u32 {
        let raw = (value * scale).round();
        if raw <= 0.0 {
            0
        } else if raw >= limit as f64 {
            limit
        } else {
            raw as u32
        }
    };
    // 左上角只能落在最后一个有效像素上：`px0 == image_width` 会得到越界裁剪
    // （宽度至少为 1，`crop_imm` 无法容纳）。
    let last_x = image_width.saturating_sub(1);
    let last_y = image_height.saturating_sub(1);
    let px0 = map(left, scale_x, image_width).min(last_x);
    let py0 = map(top, scale_y, image_height).min(last_y);
    let px1 = map(right, scale_x, image_width);
    let py1 = map(bottom, scale_y, image_height);

    let mut width = px1.saturating_sub(px0).max(1);
    let mut height = py1.saturating_sub(py0).max(1);
    if px0 + width > image_width {
        width = image_width.saturating_sub(px0).max(1);
    }
    if py0 + height > image_height {
        height = image_height.saturating_sub(py0).max(1);
    }

    Crop {
        region: CaptureRegion {
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
        },
        pixels: PixelRect {
            x: px0,
            y: py0,
            width,
            height,
        },
        clipped,
    }
}

/// 编码并按体积上限重试：最多 4 次，每次把宽度缩到 80%（不低于 64）。
pub fn encode_with_budget(
    image: &RgbaImage,
    mut encode: impl FnMut(&RgbaImage, u32) -> Option<Encoded>,
    max_width: u32,
) -> Option<Encoded> {
    let mut width = max_width.max(1);
    for _ in 0..4 {
        if let Some(encoded) = encode(image, width) {
            if encoded.bytes.len() <= MAX_ENCODED_BYTES {
                return Some(encoded);
            }
        }
        if width <= MIN_WIDTH {
            break;
        }
        width = (width.saturating_mul(4) / 5).max(MIN_WIDTH);
    }
    None
}

/// 缩放到 `max_width` 并编码。JPEG 不保留 alpha，先转 RGB。
fn encode_rgba(image: &RgbaImage, max_width: u32, format: CaptureFormat) -> Option<Encoded> {
    let (width, height) = fit_size(image.width(), image.height(), max_width);
    let resized: RgbaImage = if width == image.width() && height == image.height() {
        image.clone()
    } else {
        image::imageops::resize(image, width, height, FilterType::Triangle)
    };
    let mut out: Vec<u8> = Vec::new();
    match format {
        CaptureFormat::Png => {
            PngEncoder::new(&mut out)
                .write_image(resized.as_raw(), width, height, ExtendedColorType::Rgba8)
                .ok()?;
        }
        CaptureFormat::Jpeg => {
            let rgb = DynamicImage::ImageRgba8(resized).to_rgb8();
            JpegEncoder::new_with_quality(&mut out, 85)
                .write_image(rgb.as_raw(), width, height, ExtendedColorType::Rgb8)
                .ok()?;
        }
    }
    Some(Encoded {
        bytes: out,
        width,
        height,
    })
}

fn decode_png(base64_png: &str) -> Result<RgbaImage, BrowserReadError> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_png)
        .map_err(|e| read::read_failed(format!("截图数据无法解码：{e}")))?;
    let image = image::load_from_memory_with_format(&bytes, ImageFormat::Png)
        .map_err(|e| read::read_failed(format!("截图不可解析：{e}")))?;
    Ok(image.to_rgba8())
}

fn wait_capture_png(handle: &BrowserSurface) -> Result<String, BrowserReadError> {
    let (tx, rx) = std::sync::mpsc::channel();
    handle
        .capture_png(move |result| {
            let _ = tx.send(result);
        })
        .map_err(|e| read::read_failed(e.to_string()))?;
    rx.recv_timeout(CAPTURE_TIMEOUT)
        .map_err(|_| read::read_failed("截图超时（15s）"))?
        .map_err(read::read_failed)
}

/// 截图完成后再读一次 `location.href`。
///
/// 与截图前的校验合起来把「校验 → 截图」的导航竞态压缩到一次 CDP 往返；仍非
/// 原子，但导航后能立刻丢弃刚截下的新页面。
fn recheck_origin_after_capture(
    handle: &BrowserSurface,
    expected_origin: &str,
) -> Result<(), BrowserReadError> {
    let value = read::eval_value(handle, VIEWPORT_SCRIPT)?;
    let url = value["url"].as_str().unwrap_or_default();
    read::ensure_same_origin(url, expected_origin)
}

/// 元素截图脚本：解析 ref → 滚动到视口中央 → 等两帧 → 量矩形。
pub fn element_script(generation: &str, ref_: &str) -> String {
    let generation = serde_json::to_string(generation).unwrap_or_else(|_| "\"\"".to_string());
    let ref_ = serde_json::to_string(ref_).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(async () => {{ \
           const a = globalThis.__lightrAgent; \
           if (!a) return {{ error: \"not-installed\" }}; \
           const el = a.elementForRef({generation}, {ref_}); \
           if (!el) return {{ error: \"stale\" }}; \
           el.scrollIntoView({{ block: \"center\", inline: \"center\" }}); \
           await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); \
           const r = el.getBoundingClientRect(); \
           if (r.width <= 0 || r.height <= 0) return {{ error: \"empty\" }}; \
           return {{ x: r.x, y: r.y, width: r.width, height: r.height, \
             innerWidth: window.innerWidth, innerHeight: window.innerHeight, url: location.href }}; \
         }})()"
    )
}

const VIEWPORT_SCRIPT: &str =
    "(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, url: location.href }))()";

/// 同步实现，供 Tauri 命令在 `spawn_blocking` 中调用。
pub fn agent_capture_core(
    app: &AppHandle,
    tab_id: &str,
    target: CaptureTarget,
    options: CaptureOptions,
) -> Result<CaptureOutcome, BrowserReadError> {
    let settings = super::settings::load();
    let prepared = read::prepare_read(app, tab_id, &settings, read::ACTION_CAPTURE)?;
    let result = capture(&prepared, target, options);
    let outcome = if result.is_ok() { "done" } else { "failed" };
    super::activity::emit(app, tab_id, read::ACTION_CAPTURE, outcome);
    result
}

fn capture(
    prepared: &read::ReadTarget,
    target: CaptureTarget,
    options: CaptureOptions,
) -> Result<CaptureOutcome, BrowserReadError> {
    let max_width = normalize_max_width(options.max_width);
    match target {
        CaptureTarget::Viewport => capture_viewport(prepared, max_width, options.format),
        CaptureTarget::Element { generation, ref_ } => {
            capture_element(prepared, &generation, &ref_, max_width, options.format)
        }
    }
}

fn capture_viewport(
    prepared: &read::ReadTarget,
    max_width: u32,
    format: CaptureFormat,
) -> Result<CaptureOutcome, BrowserReadError> {
    let value = read::eval_value(&prepared.handle, VIEWPORT_SCRIPT)?;
    let url = value["url"].as_str().unwrap_or_default().to_string();
    read::ensure_same_origin(&url, &prepared.expected_origin)?;
    let inner_width = value["innerWidth"].as_f64().unwrap_or(0.0);
    let inner_height = value["innerHeight"].as_f64().unwrap_or(0.0);
    if inner_width <= 0.0 || inner_height <= 0.0 {
        return Err(read::read_failed("视口尺寸不可用"));
    }

    let png = wait_capture_png(&prepared.handle)?;
    // 校验与截图之间仍可能发生导航；截图完成后再读一次地址，缩小截到新页面的窗口。
    recheck_origin_after_capture(&prepared.handle, &prepared.expected_origin)?;
    let image = decode_png(&png)?;
    let encoded = encode_with_budget(&image, |img, width| encode_rgba(img, width, format), max_width)
        .ok_or_else(|| read::read_failed("截图编码失败或超过体积上限"))?;
    Ok(CaptureOutcome {
        mime: format.mime().to_string(),
        data: base64::engine::general_purpose::STANDARD.encode(&encoded.bytes),
        width: encoded.width,
        height: encoded.height,
        url,
        region: CaptureRegion {
            x: 0.0,
            y: 0.0,
            width: inner_width,
            height: inner_height,
        },
        clipped: false,
    })
}

fn capture_element(
    prepared: &read::ReadTarget,
    generation: &str,
    ref_: &str,
    max_width: u32,
    format: CaptureFormat,
) -> Result<CaptureOutcome, BrowserReadError> {
    super::snapshot::ensure_agent(&prepared.handle)?;
    let value = read::eval_value_await(&prepared.handle, &element_script(generation, ref_))?;
    if let Some(error) = value["error"].as_str() {
        return Err(match error {
            "stale" | "not-installed" => read::stale_ref("元素引用已失效，请重新获取快照"),
            "empty" => read::read_failed("元素没有可见面积"),
            other => read::read_failed(format!("元素截图失败：{other}")),
        });
    }
    let url = value["url"].as_str().unwrap_or_default().to_string();
    read::ensure_same_origin(&url, &prepared.expected_origin)?;

    let rect = CaptureRegion {
        x: value["x"].as_f64().unwrap_or(0.0),
        y: value["y"].as_f64().unwrap_or(0.0),
        width: value["width"].as_f64().unwrap_or(0.0),
        height: value["height"].as_f64().unwrap_or(0.0),
    };
    let inner_width = value["innerWidth"].as_f64().unwrap_or(0.0);
    let inner_height = value["innerHeight"].as_f64().unwrap_or(0.0);
    if rect.width <= 0.0 || rect.height <= 0.0 || inner_width <= 0.0 || inner_height <= 0.0 {
        return Err(read::read_failed("元素没有可见面积"));
    }

    let png = wait_capture_png(&prepared.handle)?;
    recheck_origin_after_capture(&prepared.handle, &prepared.expected_origin)?;
    let image = decode_png(&png)?;
    let crop = crop_rect(rect, inner_width, inner_height, image.width(), image.height());
    let cropped = image::imageops::crop_imm(
        &image,
        crop.pixels.x,
        crop.pixels.y,
        crop.pixels.width,
        crop.pixels.height,
    )
    .to_image();
    let encoded = encode_with_budget(
        &cropped,
        |img, width| encode_rgba(img, width, format),
        max_width,
    )
    .ok_or_else(|| read::read_failed("截图编码失败或超过体积上限"))?;

    Ok(CaptureOutcome {
        mime: format.mime().to_string(),
        data: base64::engine::general_purpose::STANDARD.encode(&encoded.bytes),
        width: encoded.width,
        height: encoded.height,
        url,
        region: crop.region,
        clipped: crop.clipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::rc::Rc;

    fn region(x: f64, y: f64, width: f64, height: f64) -> CaptureRegion {
        CaptureRegion {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn max_width_defaults_and_clamps() {
        assert_eq!(normalize_max_width(None), DEFAULT_MAX_WIDTH);
        assert_eq!(normalize_max_width(Some(0)), DEFAULT_MAX_WIDTH);
        assert_eq!(normalize_max_width(Some(10_000)), MAX_WIDTH_LIMIT);
        assert_eq!(normalize_max_width(Some(10)), MIN_WIDTH);
        assert_eq!(normalize_max_width(Some(800)), 800);
    }

    #[test]
    fn fit_size_keeps_aspect_ratio() {
        assert_eq!(fit_size(2000, 1000, 1568), (1568, 784));
        assert_eq!(fit_size(100, 50, 1568), (100, 50));
        assert_eq!(fit_size(0, 0, 1568), (0, 0));
    }

    #[test]
    fn crop_maps_css_to_pixels() {
        let crop = crop_rect(region(10.0, 20.0, 100.0, 50.0), 800.0, 600.0, 1600, 1200);
        assert_eq!(crop.region, region(10.0, 20.0, 100.0, 50.0));
        assert_eq!(
            crop.pixels,
            PixelRect {
                x: 20,
                y: 40,
                width: 200,
                height: 100
            }
        );
        assert!(!crop.clipped);
    }

    #[test]
    fn crop_clips_to_viewport() {
        let crop = crop_rect(region(-20.0, -10.0, 100.0, 50.0), 800.0, 600.0, 800, 600);
        assert_eq!(crop.region, region(0.0, 0.0, 80.0, 40.0));
        assert_eq!(
            crop.pixels,
            PixelRect {
                x: 0,
                y: 0,
                width: 80,
                height: 40
            }
        );
        assert!(crop.clipped);
    }

    #[test]
    fn crop_handles_fully_outside() {
        let crop = crop_rect(region(900.0, 700.0, 100.0, 50.0), 800.0, 600.0, 800, 600);
        assert_eq!(crop.region.width, 0.0);
        assert_eq!(crop.region.height, 0.0);
        assert_eq!(crop.pixels.width, 1);
        assert!(crop.clipped);
    }

    #[test]
    fn crop_stays_inside_image_at_right_bottom_edge() {
        // 元素贴住右下角、宽高小于一个像素：四舍五入会把左上角映射到 800/600。
        let crop = crop_rect(
            region(799.6, 599.7, 0.4, 0.3),
            800.0,
            600.0,
            800,
            600,
        );
        assert_eq!(crop.pixels.x, 799);
        assert_eq!(crop.pixels.y, 599);
        assert_eq!(crop.pixels.width, 1);
        assert_eq!(crop.pixels.height, 1);
        assert!(crop.pixels.x + crop.pixels.width <= 800);
        assert!(crop.pixels.y + crop.pixels.height <= 600);
    }

    fn big_image() -> RgbaImage {
        RgbaImage::from_pixel(64, 32, image::Rgba([1, 2, 3, 255]))
    }

    #[test]
    fn encode_retries_shrinking_until_under_budget() {
        let attempts = Rc::new(Cell::new(0usize));
        let recorded = attempts.clone();
        let image = big_image();
        let encoded = encode_with_budget(
            &image,
            move |_img, width| {
                recorded.set(recorded.get() + 1);
                // 只有在宽度缩到 ≤ 1024 时才符合体积上限。
                let bytes = if width <= 1024 {
                    vec![0u8; 16]
                } else {
                    vec![0u8; MAX_ENCODED_BYTES + 1]
                };
                Some(Encoded {
                    bytes,
                    width,
                    height: 1,
                })
            },
            1568,
        )
        .expect("should succeed");
        assert_eq!(encoded.bytes.len(), 16);
        assert!(attempts.get() >= 2 && attempts.get() <= 4);
    }

    #[test]
    fn encode_gives_up_after_four_attempts() {
        let attempts = Rc::new(Cell::new(0usize));
        let recorded = attempts.clone();
        let image = big_image();
        let result = encode_with_budget(
            &image,
            move |_img, width| {
                recorded.set(recorded.get() + 1);
                Some(Encoded {
                    bytes: vec![0u8; MAX_ENCODED_BYTES + 1],
                    width,
                    height: 1,
                })
            },
            1568,
        );
        assert!(result.is_none());
        assert_eq!(attempts.get(), 4);
    }

    #[test]
    fn element_script_embeds_json_strings() {
        let script = element_script("tok.3", "s3e1");
        assert!(script.contains("\"tok.3\""), "{script}");
        assert!(script.contains("\"s3e1\""), "{script}");
        assert!(script.contains("scrollIntoView"), "{script}");
    }
}
