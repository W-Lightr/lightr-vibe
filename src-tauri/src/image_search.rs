// Office 演示配图：公共图库检索 + 下载缓存 + data URL。
//
// 只做「检索/取图」这一层，不生成图片：
// - Openverse（CC 公共图库，匿名可用；部分网络不可达时自动跳过）
// - Wikimedia Commons（免 key，作为兜底）
// 搜索结果与图片都缓存在本地，图片会压到 1280px / JPEG 82 以内，避免草稿
// localStorage 与 pptx 体积失控。所有请求都在 Rust 侧发出，密钥与 CORS 都不
// 经过 WebView；下载前拒绝内网地址，防止 SSRF。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::Serialize;
use serde_json::Value;
use tauri::Manager;

const USER_AGENT: &str = "LightrOffice/0.1 (desktop)";
const OPENVERSE_ENDPOINT: &str = "https://api.openverse.org/v1/images/";
const WIKIMEDIA_ENDPOINT: &str = "https://commons.wikimedia.org/w/api.php";
const SEARCH_TTL: Duration = Duration::from_secs(600);
const OPENVERSE_COOLDOWN: Duration = Duration::from_secs(900);
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_NORMALIZED_BYTES: usize = 3 * 1024 * 1024;
const MAX_WIDTH: u32 = 1280;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageHit {
    pub id: String,
    pub provider: String,
    pub thumb_url: String,
    pub url: String,
    pub width: u32,
    pub height: u32,
    pub title: String,
    pub author: String,
    pub license: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageData {
    pub data_url: String,
    pub mime: String,
    pub bytes: usize,
    pub cached: bool,
}

fn search_cache() -> &'static Mutex<HashMap<String, (Instant, Vec<ImageHit>)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Vec<ImageHit>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn openverse_cooldown() -> &'static Mutex<Option<Instant>> {
    static UNTIL: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    UNTIL.get_or_init(|| Mutex::new(None))
}

fn openverse_available() -> bool {
    let guard = openverse_cooldown().lock().unwrap_or_else(|e| e.into_inner());
    match *guard {
        Some(until) => Instant::now() >= until,
        None => true,
    }
}

fn mark_openverse_down() {
    let mut guard = openverse_cooldown().lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(Instant::now() + OPENVERSE_COOLDOWN);
}

fn cached_search(query: &str, count: u32) -> Option<Vec<ImageHit>> {
    let key = format!("{count}:{query}");
    let mut guard = search_cache().lock().unwrap_or_else(|e| e.into_inner());
    let entry = guard.get(&key)?;
    if entry.0.elapsed() > SEARCH_TTL {
        guard.remove(&key);
        return None;
    }
    Some(entry.1.clone())
}

fn store_search(query: &str, count: u32, hits: Vec<ImageHit>) -> Vec<ImageHit> {
    let key = format!("{count}:{query}");
    let mut guard = search_cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.insert(key, (Instant::now(), hits.clone()));
    if guard.len() > 200 {
        guard.retain(|_, (stamp, _)| stamp.elapsed() < SEARCH_TTL);
    }
    hits
}

fn text_field(value: &Value, keys: &[&str]) -> String {
    for key in keys {
        if let Some(text) = value.get(*key).and_then(|item| item.as_str()) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

fn u32_field(value: &Value, keys: &[&str]) -> u32 {
    for key in keys {
        if let Some(number) = value.get(*key).and_then(|item| item.as_u64()) {
            if number > 0 {
                return number.min(u32::MAX as u64) as u32;
            }
        }
    }
    0
}

/// 去掉 Wikimedia extmetadata 里的 HTML（作者字段常带链接）。
fn strip_html(input: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            other if !in_tag => out.push(other),
            _ => {}
        }
    }
    let decoded = out
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ");
    let squeezed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    squeezed.chars().take(80).collect()
}

fn strip_query(url: &str) -> String {
    match reqwest::Url::parse(url) {
        Ok(mut parsed) => {
            parsed.set_query(None);
            parsed.to_string()
        }
        Err(_) => url.to_string(),
    }
}

async fn search_openverse(
    client: &reqwest::Client,
    query: &str,
    count: u32,
) -> Result<Vec<ImageHit>, String> {
    let mut endpoint =
        reqwest::Url::parse(OPENVERSE_ENDPOINT).map_err(|e| format!("Openverse 地址无效：{e}"))?;
    {
        let mut pairs = endpoint.query_pairs_mut();
        pairs.append_pair("q", query);
        pairs.append_pair("page_size", &count.to_string());
        pairs.append_pair("mature", "false");
    }
    let response = client
        .get(endpoint)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::ACCEPT, "application/json")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("Openverse 请求失败：{e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Openverse 返回 HTTP {}", status.as_u16()));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|e| format!("Openverse 响应不是 JSON：{e}"))?;
    let results = body
        .get("results")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    let mut hits = Vec::new();
    for item in results {
        let thumb = text_field(&item, &["thumbnail"]);
        let full = text_field(&item, &["url"]);
        if thumb.is_empty() && full.is_empty() {
            continue;
        }
        let license = text_field(&item, &["license"]);
        let version = text_field(&item, &["license_version"]);
        let license = if license.is_empty() {
            "见来源".to_string()
        } else {
            let mut label = license.to_uppercase();
            if !version.is_empty() {
                label.push(' ');
                label.push_str(&version);
            }
            label
        };
        hits.push(ImageHit {
            id: text_field(&item, &["id"]),
            provider: "openverse".to_string(),
            thumb_url: thumb.clone(),
            url: if full.is_empty() { thumb } else { full },
            width: u32_field(&item, &["width"]),
            height: u32_field(&item, &["height"]),
            title: text_field(&item, &["title"]),
            author: text_field(&item, &["creator"]),
            license,
            source: text_field(&item, &["source"]),
        });
    }
    Ok(hits)
}

async fn search_wikimedia(
    client: &reqwest::Client,
    query: &str,
    count: u32,
) -> Result<Vec<ImageHit>, String> {
    let mut endpoint =
        reqwest::Url::parse(WIKIMEDIA_ENDPOINT).map_err(|e| format!("Wikimedia 地址无效：{e}"))?;
    {
        let mut pairs = endpoint.query_pairs_mut();
        pairs.append_pair("action", "query");
        pairs.append_pair("format", "json");
        pairs.append_pair("generator", "search");
        pairs.append_pair("gsrsearch", query);
        pairs.append_pair("gsrnamespace", "6");
        pairs.append_pair("gsrlimit", &count.to_string());
        pairs.append_pair("prop", "imageinfo");
        pairs.append_pair("iiprop", "url|size|extmetadata");
        pairs.append_pair("iiurlwidth", "1280");
    }
    let response = client
        .get(endpoint)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::ACCEPT, "application/json")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("Wikimedia 请求失败：{e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Wikimedia 返回 HTTP {}", status.as_u16()));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|e| format!("Wikimedia 响应不是 JSON：{e}"))?;
    let pages = body
        .pointer("/query/pages")
        .and_then(|value| value.as_object())
        .cloned()
        .unwrap_or_default();
    let mut hits = Vec::new();
    for (page_id, page) in pages {
        let info = match page
            .get("imageinfo")
            .and_then(|value| value.as_array())
            .and_then(|list| list.first())
        {
            Some(info) => info,
            None => continue,
        };
        let thumb = text_field(info, &["thumburl"]);
        let full = text_field(info, &["url"]);
        if thumb.is_empty() && full.is_empty() {
            continue;
        }
        let meta = info.get("extmetadata").cloned().unwrap_or(Value::Null);
        let meta_text = |key: &str| {
            meta.get(key)
                .and_then(|item| item.get("value"))
                .and_then(|value| value.as_str())
                .map(strip_html)
                .unwrap_or_default()
        };
        let title = page
            .get("title")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim_start_matches("File:")
            .to_string();
        hits.push(ImageHit {
            id: page_id,
            provider: "wikimedia".to_string(),
            thumb_url: strip_query(&thumb),
            url: if full.is_empty() { strip_query(&thumb) } else { full },
            width: u32_field(info, &["thumbwidth", "width"]),
            height: u32_field(info, &["thumbheight", "height"]),
            title,
            author: meta_text("Artist"),
            license: {
                let license = meta_text("LicenseShortName");
                if license.is_empty() {
                    "见来源".to_string()
                } else {
                    license
                }
            },
            source: "Wikimedia Commons".to_string(),
        });
    }
    Ok(hits)
}

/// 从公共图库检索图片；Openverse 不可用时自动回退 Wikimedia。
#[tauri::command]
pub async fn image_search(query: String, count: Option<u32>) -> Result<Vec<ImageHit>, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Err("搜索词为空".to_string());
    }
    let count = count.unwrap_or(8).clamp(1, 20);
    if let Some(hits) = cached_search(&query, count) {
        return Ok(hits);
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;

    let mut hits: Vec<ImageHit> = Vec::new();
    let mut first_error: Option<String> = None;

    if openverse_available() {
        match search_openverse(&client, &query, count).await {
            Ok(list) if !list.is_empty() => hits.extend(list),
            Ok(_) => {}
            Err(error) => {
                mark_openverse_down();
                first_error = Some(error);
            }
        }
    }
    if hits.len() < 3 {
        match search_wikimedia(&client, &query, count).await {
            Ok(list) => hits.extend(list),
            Err(error) => {
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
        }
    }

    if hits.is_empty() {
        return Err(first_error.unwrap_or_else(|| "没有找到匹配的图片".to_string()));
    }
    // 去重：同一张图可能同时出现在两个来源
    let mut seen = std::collections::HashSet::new();
    hits.retain(|hit| seen.insert(hit.url.clone()));
    Ok(store_search(&query, count, hits))
}

fn is_private_host(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']);
    if host.eq_ignore_ascii_case("localhost")
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return true;
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => {
                v4.is_private()
                    || v4.is_loopback()
                    || v4.is_link_local()
                    || v4.is_unspecified()
                    || v4.is_broadcast()
            }
            std::net::IpAddr::V6(v6) => {
                v6.is_loopback() || v6.is_unspecified() || v6.is_unique_local() || v6.is_unicast_link_local()
            }
        };
    }
    false
}

fn cache_key(url: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(url.as_bytes());
    hasher
        .finalize()
        .iter()
        .take(16)
        .map(|byte| format!("{:02x}", byte))
        .collect()
}

fn mime_to_ext(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "jpg",
    }
}

fn ext_to_mime(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/jpeg",
    }
}

fn data_url(bytes: &[u8], mime: &str) -> String {
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:{};base64,{}", mime, encoded)
}

/// 压到 1280px / JPEG 82；带透明通道的图先铺白底。解码失败则原样返回。
fn normalize_image(bytes: Vec<u8>, mime: String) -> (Vec<u8>, String) {
    if mime != "image/jpeg" && mime != "image/png" {
        return (bytes, mime);
    }
    let image = match image::load_from_memory(&bytes) {
        Ok(image) => image,
        Err(_) => return (bytes, mime),
    };
    let needs_resize = image.width() > MAX_WIDTH;
    let needs_reencode = needs_resize || bytes.len() > 350_000;
    if !needs_reencode {
        return (bytes, mime);
    }

    let mut target = if needs_resize {
        image.resize(MAX_WIDTH, u32::MAX, image::imageops::FilterType::Triangle)
    } else {
        image
    };
    if target.color().has_alpha() {
        let rgba = target.to_rgba8();
        let mut rgb = image::RgbImage::new(rgba.width(), rgba.height());
        for (x, y, pixel) in rgba.enumerate_pixels() {
            let alpha = pixel[3] as u32;
            let blend = |channel: u8| {
                ((channel as u32 * alpha + 255 * (255 - alpha)) / 255).min(255) as u8
            };
            rgb.put_pixel(
                x,
                y,
                image::Rgb([blend(pixel[0]), blend(pixel[1]), blend(pixel[2])]),
            );
        }
        target = image::DynamicImage::ImageRgb8(rgb);
    }

    let mut out = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82);
    match encoder.encode_image(&target) {
        Ok(()) if !out.is_empty() && out.len() <= MAX_NORMALIZED_BYTES => {
            (out, "image/jpeg".to_string())
        }
        _ => (bytes, mime),
    }
}

/// 下载并规整图片字节；不含缓存逻辑，便于单测。
async fn download_image(parsed: reqwest::Url) -> Result<(Vec<u8>, String), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let response = client
        .get(parsed)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("图片下载失败：{e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("图片下载失败：HTTP {}", status.as_u16()));
    }
    if let Some(length) = response.content_length() {
        if length > MAX_IMAGE_BYTES as u64 {
            return Err("图片文件过大（超过 8MB）".to_string());
        }
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(';').next().unwrap_or(value).trim().to_lowercase())
        .unwrap_or_default();
    if !matches!(
        mime.as_str(),
        "image/jpeg" | "image/png" | "image/webp" | "image/gif"
    ) {
        return Err(format!(
            "不支持的图片类型：{}",
            if mime.is_empty() { "未知" } else { &mime }
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("读取图片失败：{e}"))?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("图片文件过大（超过 8MB）".to_string());
    }
    let (bytes, mime) = normalize_image(bytes.to_vec(), mime);
    if bytes.len() > MAX_NORMALIZED_BYTES {
        return Err("图片体积过大，已放弃使用".to_string());
    }
    Ok((bytes, mime))
}

/// 下载图片并转成 data URL；同 URL 命中磁盘缓存时直接返回。
#[tauri::command]
pub async fn image_fetch(app: tauri::AppHandle, url: String) -> Result<ImageData, String> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| "图片地址不合法".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("只支持 http(s) 图片地址".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "图片地址缺少主机名".to_string())?;
    if is_private_host(host) {
        return Err("拒绝访问内网图片地址".to_string());
    }
    let key = cache_key(parsed.as_str());
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("获取缓存目录失败：{e}"))?
        .join("office-images");
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("创建缓存目录失败：{e}"))?;
    for ext in ["jpg", "png", "webp", "gif"] {
        let path = cache_dir.join(format!("{}.{}", key, ext));
        if let Ok(bytes) = std::fs::read(&path) {
            if !bytes.is_empty() {
                let mime = ext_to_mime(ext);
                return Ok(ImageData {
                    data_url: data_url(&bytes, mime),
                    mime: mime.to_string(),
                    bytes: bytes.len(),
                    cached: true,
                });
            }
        }
    }

    let (bytes, mime) = download_image(parsed.clone()).await?;
    let ext = mime_to_ext(&mime);
    let _ = std::fs::write(cache_dir.join(format!("{}.{}", key, ext)), &bytes);
    Ok(ImageData {
        data_url: data_url(&bytes, &mime),
        mime,
        bytes: bytes.len(),
        cached: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_private_hosts() {
        assert!(is_private_host("127.0.0.1"));
        assert!(is_private_host("192.168.1.5"));
        assert!(is_private_host("10.0.0.2"));
        assert!(is_private_host("localhost"));
        assert!(is_private_host("[::1]"));
        assert!(!is_private_host("thumb.wikimedia.org"));
        assert!(!is_private_host("8.8.8.8"));
    }

    #[test]
    fn strips_wikimedia_html() {
        let raw = "<bdi><a href=\"x\" title=\"y\"><span>Jane Doe</span></a></bdi>";
        assert_eq!(strip_html(raw), "Jane Doe");
        assert_eq!(strip_html("A &amp; B"), "A & B");
    }

    #[test]
    fn cache_keys_are_stable_and_distinct() {
        assert_eq!(cache_key("https://a/1.jpg"), cache_key("https://a/1.jpg"));
        assert_ne!(cache_key("https://a/1.jpg"), cache_key("https://a/2.jpg"));
        assert_eq!(cache_key("https://a/1.jpg").len(), 32);
    }
}
