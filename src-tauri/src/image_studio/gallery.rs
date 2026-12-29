use super::{root, Input, Result};
use crate::storage;
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader, Limits};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::Cursor,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};
use tokio::sync::oneshot;
use uuid::Uuid;

pub const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_REFERENCE_BYTES: usize = 10 * 1024 * 1024;

/// Bound the read before sending a dropped file through the WebView bridge.
pub fn dropped_reference(path: &Path) -> Result<String> {
    use std::io::Read;
    let file = fs::File::open(path).map_err(|_| "无法打开参考图")?;
    let info = file.metadata().map_err(|_| "无法读取参考图信息")?;
    if !info.is_file() || info.len() > MAX_REFERENCE_BYTES as u64 {
        return Err("请选择不超过 10 MiB 的参考图".into());
    }
    let mut bytes = Vec::with_capacity(info.len() as usize);
    file.take(MAX_REFERENCE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "读取参考图失败")?;
    if bytes.len() > MAX_REFERENCE_BYTES {
        return Err("参考图超过 10 MiB".into());
    }
    let (_, ext) = decode(&bytes)?;
    Ok(format!(
        "data:image/{ext};base64,{}",
        STANDARD.encode(bytes)
    ))
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Artwork {
    id: String,
    path: String,
    favorite: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    #[serde(flatten)]
    pub input: Input,
    pub channel_name: String,
    pub created_at: u64,
    pub source: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub images: Vec<Artwork>,
}

type Active = HashMap<String, Option<oneshot::Sender<()>>>;
static ACTIVE: LazyLock<Mutex<Active>> = LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) fn generation_active() -> bool {
    ACTIVE.lock().map(|jobs| !jobs.is_empty()).unwrap_or(true)
}

fn save(jobs: &[Job]) -> Result<()> {
    let json = serde_json::to_string(jobs).map_err(|_| "保存生图历史失败")?;
    storage::atomic_write(&root()?.join("history.json"), &json)
}

fn read(active: &Active) -> Result<Vec<Job>> {
    let mut jobs: Vec<Job> = storage::read_json(&root()?.join("history.json"))?.unwrap_or_default();
    let mut changed = false;
    for job in &mut jobs {
        if job.status == "running" && !active.contains_key(&job.input.id) {
            job.status = "interrupted".into();
            job.error = Some("任务意外中断，服务端可能仍在运行".into());
            changed = true;
        }
    }
    if changed {
        save(&jobs)?
    }
    Ok(jobs)
}

fn lock() -> Result<std::sync::MutexGuard<'static, Active>> {
    ACTIVE.lock().map_err(|_| "生图历史锁不可用".into())
}

pub fn list() -> Result<Vec<Job>> {
    let active = lock()?;
    read(&active)
}

pub fn start(job: &Job) -> Result<oneshot::Receiver<()>> {
    let mut active = lock()?;
    let mut jobs = read(&active)?;
    if jobs.iter().any(|r| r.input.id == job.input.id) {
        return Err("此任务已提交，请勿重复生成".into());
    }
    if active.len() >= 4 {
        return Err("同时运行的生图任务过多，请稍后重试".into());
    }
    jobs.insert(0, job.clone());
    save(&jobs)?;
    let (tx, rx) = oneshot::channel();
    active.insert(job.input.id.clone(), Some(tx));
    Ok(rx)
}

pub fn cancel(id: &str) -> Result<()> {
    let mut active = lock()?;
    // 保留活动占位，等待运行中的任务自行写入最终状态。
    if let Some(tx) = active.get_mut(id).and_then(Option::take) {
        let _ = tx.send(());
    }
    Ok(())
}

pub fn update(job: &Job) -> Result<()> {
    let mut active = lock()?;
    let result = (|| {
        let mut jobs = read(&active)?;
        let current = jobs
            .iter_mut()
            .find(|r| r.input.id == job.input.id)
            .ok_or("生图任务丢失")?;
        for image in job.images.iter().skip(current.images.len()) {
            current.images.push(image.clone());
        }
        current.status.clone_from(&job.status);
        current.error.clone_from(&job.error);
        save(&jobs)
    })();
    if job.status != "running" {
        active.remove(&job.input.id);
    }
    result
}

fn files(root: &Path, image: &Artwork) -> Result<(PathBuf, PathBuf)> {
    let path = PathBuf::from(&image.path);
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .ok_or("图片扩展名无效")?;
    if Uuid::parse_str(&image.id).is_err()
        || !matches!(ext, "png" | "jpeg" | "webp")
        || path != root.join(format!("{}.{ext}", image.id))
    {
        return Err("图片路径无效".into());
    }
    Ok((path, root.join(format!("{}.thumb.png", image.id))))
}

pub fn edit(id: &str, favorite: Option<bool>) -> Result<()> {
    let active = lock()?;
    let mut jobs = read(&active)?;
    let job = jobs
        .iter_mut()
        .find(|j| j.images.iter().any(|i| i.id == id))
        .ok_or("作品不存在")?;
    let idx = job
        .images
        .iter()
        .position(|i| i.id == id)
        .ok_or("作品不存在")?;
    if let Some(favorite) = favorite {
        job.images[idx].favorite = favorite;
        return save(&jobs);
    }
    if job.status == "running" {
        return Err("请等待生成结束后再删除".into());
    }
    let image = job.images.remove(idx);
    let (full, thumb) = files(&root()?, &image)?;
    jobs.retain(|j| !j.images.is_empty() || !matches!(j.status.as_str(), "succeeded" | "partial"));
    save(&jobs)?;
    for path in [full, thumb] {
        match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err("记录已移除，图片文件清理失败".into())
            }
            _ => (),
        }
    }
    Ok(())
}

fn lookup(id: &str, thumbnail: bool) -> Result<PathBuf> {
    let jobs = list()?;
    let image = jobs
        .iter()
        .flat_map(|j| j.images.iter())
        .find(|i| i.id == id)
        .ok_or("作品不存在")?;
    let (full, thumb) = files(&root()?, image)?;
    let path = if thumbnail { thumb } else { full };
    let info = fs::symlink_metadata(&path).map_err(|_| "图片文件不存在")?;
    if !info.is_file() || info.len() > MAX_BYTES as u64 {
        return Err("图片文件无效".into());
    }
    Ok(path)
}

pub fn data(id: &str, thumbnail: bool) -> Result<String> {
    let path = lookup(id, thumbnail)?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .ok_or("图片格式未知")?;
    let bytes = fs::read(&path).map_err(|_| "图片读取失败")?;
    Ok(format!(
        "data:image/{ext};base64,{}",
        STANDARD.encode(bytes)
    ))
}

pub fn export(id: &str, dest: &Path) -> Result<()> {
    let src = lookup(id, false)?;
    if dest == src || dest.starts_with(root()?) {
        return Err("请选择图库以外的保存位置".into());
    }
    fs::copy(src, dest).map_err(|_| "图片导出失败")?;
    Ok(())
}

fn decode(bytes: &[u8]) -> Result<(image::DynamicImage, &'static str)> {
    if bytes.len() > MAX_BYTES {
        return Err("图片超过 32 MiB".into());
    }
    let format = image::guess_format(bytes).map_err(|_| "无法识别图片格式")?;
    let ext = match format {
        ImageFormat::Png => "png",
        ImageFormat::Jpeg => "jpeg",
        ImageFormat::WebP => "webp",
        _ => return Err("仅支持 PNG、JPEG 和 WebP".into()),
    };
    let reader = || ImageReader::with_format(Cursor::new(bytes), format);
    let (w, h) = reader().into_dimensions().map_err(|_| "图片头无效")?;
    if w == 0 || h == 0 || w > 8192 || h > 8192 || w * h > 24_000_000 {
        return Err("图片尺寸超出限制".into());
    }
    let mut r = reader();
    let mut limits = Limits::default();
    limits.max_alloc = Some(256 * 1024 * 1024);
    r.limits(limits);
    Ok((r.decode().map_err(|_| "图片解码失败")?, ext))
}

pub fn reference(url: String) -> Result<(Vec<u8>, &'static str)> {
    let (prefix, body) = url.split_once(',').ok_or("参考图格式无效")?;
    if !matches!(
        prefix,
        "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
    ) {
        return Err("请使用 PNG、JPEG 或 WebP 参考图".into());
    }
    if body.len() > MAX_REFERENCE_BYTES.div_ceil(3) * 4 {
        return Err("参考图超过 10 MiB".into());
    }
    let bytes = base64_image(body)?;
    if bytes.len() > MAX_REFERENCE_BYTES {
        return Err("参考图超过 10 MiB".into());
    }
    let (_, ext) = decode(&bytes)?;
    Ok((bytes, ext))
}

pub fn base64_image(body: &str) -> Result<Vec<u8>> {
    if body.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err("图片超过 32 MiB".into());
    }
    STANDARD.decode(body).map_err(|_| "图片编码无效".into())
}

fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension("tmp");
    if fs::write(&tmp, bytes)
        .and_then(|_| fs::rename(&tmp, path))
        .is_err()
    {
        let _ = fs::remove_file(tmp);
        return Err("无法保存图片，请检查磁盘空间与写入权限".into());
    }
    Ok(())
}

pub fn store(root: &Path, bytes: &[u8]) -> Result<Artwork> {
    let (image, ext) = decode(bytes)?;
    let mut thumbnail = Cursor::new(Vec::new());
    image
        .thumbnail(512, 512)
        .write_to(&mut thumbnail, ImageFormat::Png)
        .map_err(|_| "生成缩略图失败")?;
    let id = Uuid::new_v4().to_string();
    let path = root.join(format!("{id}.{ext}"));
    let thumb = root.join(format!("{id}.thumb.png"));
    atomic(&path, bytes)?;
    if let Err(error) = atomic(&thumb, thumbnail.get_ref()) {
        let _ = fs::remove_file(&path);
        return Err(error);
    }
    Ok(Artwork {
        id,
        path: path.to_string_lossy().into_owned(),
        favorite: false,
    })
}
