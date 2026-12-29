//! 生图渠道、任务和本地图库。工作台与 Agent 仅在请求入口和授权方式上有差异。
mod api;
mod channels;
mod gallery;
pub(crate) fn generation_active() -> bool {
    gallery::generation_active()
}
#[cfg(test)]
mod tests;

use channels::Channel;
use gallery::Job;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::storage;

type Result<T> = std::result::Result<T, String>;
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());
const MAX_IMAGE_EDGE: u32 = 8192;
const MAX_IMAGE_PIXELS: u64 = 24_000_000;

fn parse_image_size(value: &str) -> Result<Option<String>> {
    let trimmed = value.trim();
    if trimmed.eq_ignore_ascii_case("auto") {
        return Ok(Some("auto".into()));
    }
    let tier = match trimmed {
        value if value.eq_ignore_ascii_case("1K") => Some(1024),
        value if value.eq_ignore_ascii_case("2K") => Some(2048),
        value if value.eq_ignore_ascii_case("4K") => Some(4096),
        _ => None,
    };
    if let Some(edge) = tier {
        return Ok(Some(format!("{edge}x{edge}")));
    }
    let (width, height) = trimmed
        .split_once(['x', 'X'])
        .ok_or("尺寸应为 auto、1K、2K、4K 或 宽x高")?;
    let width: u32 = width.trim().parse().map_err(|_| "尺寸宽度必须为正整数")?;
    let height: u32 = height.trim().parse().map_err(|_| "尺寸高度必须为正整数")?;
    if width == 0 || height == 0 {
        return Err("尺寸宽高必须为正整数".into());
    }
    if width > MAX_IMAGE_EDGE
        || height > MAX_IMAGE_EDGE
        || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS
    {
        return Err("尺寸超出单边 8192 或总像素 24 MP 的限制".into());
    }
    Ok(Some(format!("{width}x{height}")))
}

pub(crate) fn normalize_image_size(value: &str) -> Result<String> {
    parse_image_size(value)?.ok_or_else(|| "尺寸不能为空".into())
}

pub(crate) fn image_size_is_valid(value: &str) -> bool {
    parse_image_size(value).is_ok()
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageSettings {
    #[serde(default)]
    agent_tools_enabled: bool,
}

impl Default for ImageSettings {
    fn default() -> Self {
        Self {
            // Paid tools are opt-in. Enabling this gate never overrides session policy.
            agent_tools_enabled: false,
        }
    }
}

fn root() -> Result<PathBuf> {
    #[cfg(test)]
    if let Some(path) = tests::SANDBOX.get() {
        return Ok(path.clone());
    }
    Ok(crate::engine::app_namespace_dir()?.join("images"))
}
fn changed(app: &AppHandle) {
    let _ = app.emit("images:changed", ());
}
fn load_settings() -> Result<ImageSettings> {
    let _lock = SETTINGS_LOCK.lock().map_err(|_| "生图设置锁不可用")?;
    Ok(storage::read_json(&root()?.join("settings.json"))?.unwrap_or_default())
}
fn save_settings(settings: &ImageSettings) -> Result<()> {
    let _lock = SETTINGS_LOCK.lock().map_err(|_| "生图设置锁不可用")?;
    let json = serde_json::to_string_pretty(settings).map_err(|_| "生图设置序列化失败")?;
    storage::atomic_write(&root()?.join("settings.json"), &json)
}
pub(crate) fn agent_tools_enabled() -> bool {
    load_settings()
        .map(|settings| settings.agent_tools_enabled)
        .unwrap_or(false)
}
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "生图任务异常中断")?
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    id: String,
    channel_id: String,
    model: String,
    prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    n: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    background: Option<String>,
    #[serde(skip_serializing)]
    reference: Option<String>,
}

#[tauri::command]
pub async fn image_channels() -> Result<Vec<Channel>> {
    blocking(channels::list).await
}

#[tauri::command]
pub async fn image_settings_get() -> Result<ImageSettings> {
    blocking(load_settings).await
}

#[tauri::command]
pub async fn image_settings_set(app: AppHandle, settings: ImageSettings) -> Result<()> {
    blocking(move || save_settings(&settings)).await?;
    if !agent_tools_enabled() {
        crate::acp::revoke_image_tools();
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn image_save_channel(
    app: AppHandle,
    channel: Channel,
    api_key: Option<String>,
) -> Result<()> {
    blocking(move || channels::upsert(channel, api_key)).await?;
    changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn image_delete_channel(app: AppHandle, id: String) -> Result<()> {
    blocking(move || channels::remove(&id)).await?;
    changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn image_history() -> Result<Vec<Job>> {
    blocking(gallery::list).await
}

#[tauri::command]
pub async fn image_cancel(id: String) -> Result<()> {
    gallery::cancel(&id)
}

#[tauri::command]
pub async fn image_favorite(app: AppHandle, id: String, favorite: bool) -> Result<()> {
    blocking(move || gallery::edit(&id, Some(favorite))).await?;
    changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn image_delete(app: AppHandle, id: String) -> Result<()> {
    let result = blocking(move || gallery::edit(&id, None)).await;
    changed(&app);
    result
}

#[tauri::command]
pub async fn image_read(id: String, thumbnail: bool) -> Result<String> {
    blocking(move || gallery::data(&id, thumbnail)).await
}

#[tauri::command]
pub async fn image_read_reference(path: String) -> Result<String> {
    blocking(move || gallery::dropped_reference(Path::new(&path))).await
}

#[tauri::command]
pub async fn image_export(id: String, path: String) -> Result<()> {
    blocking(move || gallery::export(&id, Path::new(&path))).await
}

#[tauri::command]
pub async fn image_generate(app: AppHandle, input: Input) -> Result<Job> {
    let id = input.channel_id.clone();
    let (channel, key) = blocking(move || channels::select(Some(&id))).await?;
    generate(app, input, channel, key, "studio").await
}

pub async fn generate_for_agent(
    app: AppHandle,
    permit: &str,
    prompt: String,
    size: Option<String>,
    n: u32,
) -> Result<serde_json::Value> {
    if !agent_tools_enabled() {
        return Err("Agent 生图工具已在设置中关闭。".into());
    }
    let permit = permit.to_owned();
    let permission_id = permit.clone();
    let (channel, key, conn_id) = blocking(move || {
        let (before, _) = channels::select(None)?;
        let conn_id = crate::acp::check_image_permission(&permission_id, &before.model)?;
        let (channel, key) = channels::select(None)?;
        if before != channel {
            return Err("渠道已变更，请重新确认".into());
        }
        Ok((channel, key, conn_id))
    })
    .await?;
    if size.is_some() && !channel.supports("size") {
        return Err("当前渠道不支持指定尺寸".into());
    }
    let input = Input {
        id: Uuid::new_v4().to_string(),
        channel_id: channel.id.clone(),
        model: channel.model.clone(),
        prompt,
        size,
        n: Some(n),
        quality: None,
        output_format: None,
        background: None,
        reference: None,
    };
    let job = generate(app.clone(), input, channel, key, "agent").await?;
    emit_agent_result(&app, &conn_id, &permit, &job);
    serde_json::to_value(&job).map_err(|_| "读取生图结果失败".into())
}

fn emit_agent_result(app: &AppHandle, conn_id: &str, task_id: &str, job: &gallery::Job) {
    let images = serde_json::to_value(&job.images)
        .ok()
        .and_then(|value| value.as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|image| {
            let id = image.get("id")?.as_str()?;
            let path = image.get("path")?.as_str()?;
            Some(serde_json::json!({ "id": id, "path": path }))
        })
        .collect::<Vec<_>>();
    let _ = app.emit_to(
        "main",
        "acp://image-result",
        serde_json::json!({
            "connId": conn_id,
            "taskId": task_id,
            "jobId": job.input.id,
            "status": job.status,
            "model": job.input.model,
            "prompt": job.input.prompt,
            "size": job.input.size,
            "images": images,
        }),
    );
}

async fn generate(
    app: AppHandle,
    mut input: Input,
    channel: Channel,
    key: Option<String>,
    source: &str,
) -> Result<Job> {
    if source == "agent" && !agent_tools_enabled() {
        return Err("Agent 生图工具已在设置中关闭。".into());
    }
    let fields = api::validate(&mut input, &channel)?;
    let reference = input.reference.take();
    let url = channel.base_url;
    let request = blocking(move || api::request(&url, key.as_deref(), fields, reference)).await?;
    let mut job = Job {
        input,
        channel_name: channel.name,
        created_at: crate::storage::now_ms(),
        source: source.into(),
        status: "running".into(),
        error: None,
        images: vec![],
    };
    let mut cancel = gallery::start(&job)?;
    changed(&app);
    let expected = job.input.n.unwrap_or(1) as usize;
    let run: Result<()> = async {
        let items = tokio::select! {
            biased;
            _=&mut cancel=>return Err("cancelled".into()),
            res=api::submit(request)=>res?,
        };
        for item in items.into_iter().take(expected) {
            let bytes = tokio::select! {
                biased;
                _=&mut cancel=>return Err("cancelled".into()),
                data=api::bytes(item)=>data,
            };
            // 已进入文件写入阶段的单张作品必须完成入库，以免留下孤立文件。
            match blocking(move || gallery::store(&root()?, &bytes?)).await {
                Ok(image) => {
                    job.images.push(image);
                    gallery::update(&job)?;
                    changed(&app);
                }
                Err(e) => job.error = Some(e),
            }
        }
        if job.images.len() < expected {
            return Err(job
                .error
                .take()
                .unwrap_or_else(|| "返回图片少于请求张数".into()));
        }
        Ok(())
    }
    .await;
    match run {
        Ok(()) => job.status = "succeeded".into(),
        Err(e) if e == "cancelled" => {
            job.status = "cancelled".into();
            job.error = Some("已停止等待，服务端可能仍会计费".into())
        }
        Err(e) => {
            job.status = if job.images.is_empty() {
                "failed"
            } else {
                "partial"
            }
            .into();
            job.error = Some(e)
        }
    }
    let result = gallery::update(&job);
    changed(&app);
    result?;
    Ok(job)
}
