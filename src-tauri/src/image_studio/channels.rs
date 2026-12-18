use super::{root, Result};
use crate::storage;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use uuid::Uuid;

static LOCK: Mutex<()> = Mutex::new(());
const VAULT_ERROR: &str = "无法访问系统凭据库，请解锁后重试或重新设置 API Key";

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
    pub model: String,
    pub enabled: bool,
    pub is_default: bool,
    #[serde(default)]
    has_key: bool,
    capabilities: Vec<String>,
}

impl Channel {
    pub fn supports(&self, field: &str) -> bool {
        self.capabilities.iter().any(|s| s == field)
    }

    fn validate(&mut self) -> Result<bool> {
        self.name = self.name.trim().to_string();
        if self.name.is_empty()
            || self.name.len() > 256
            || self.id.is_empty()
            || self.id.len() > 128
            || !self
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err("渠道名称或标识无效".into());
        }
        if !self.models.contains(&self.model)
            || self
                .models
                .iter()
                .any(|m| m.trim().is_empty() || m.len() > 256)
        {
            return Err("请选择有效的默认模型".into());
        }
        let url = Url::parse(self.base_url.trim()).map_err(|_| "Base URL 格式错误")?;
        let localhost = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if !(url.scheme() == "https" || (url.scheme() == "http" && localhost))
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("请填写 HTTPS 基础地址，不要携带账号或查询参数。仅本机允许 HTTP".into());
        }
        self.base_url = url.as_str().trim_end_matches('/').to_owned();
        self.is_default &= self.enabled;
        Ok(localhost)
    }
}

#[derive(Serialize, Deserialize)]
struct Stored {
    channel: Channel,
    // 每次换密钥都创建新条目，配置落盘成功后再删除旧条目。
    credential: Option<String>,
}

impl Stored {
    fn entry(&self) -> Result<keyring::Entry> {
        let tag = self.credential.as_ref().ok_or(VAULT_ERROR)?;
        // 将凭据绑定到地址，防止修改配置文件后发送到另一个服务。
        let key = format!("{}:{}:{}", self.channel.id, self.channel.base_url, tag);
        let id: String = Sha256::digest(key.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        keyring::Entry::new("lightr-vibe.image", &id).map_err(|_| VAULT_ERROR.into())
    }

    fn key(&self) -> Result<Option<String>> {
        let Some(_) = self.credential else {
            return Ok(None);
        };
        self.entry()?
            .get_password()
            .map(Some)
            .map_err(|_| VAULT_ERROR.into())
    }

    fn forget(&self) {
        if let Ok(entry) = self.entry() {
            let _ = entry.delete_credential();
        }
    }
}

fn load() -> Result<Vec<Stored>> {
    Ok(storage::read_json(&root()?.join("channels.json"))?.unwrap_or_default())
}

fn save(rows: &mut [Stored]) -> Result<()> {
    if !rows.iter().any(|r| r.channel.is_default) {
        if let Some(r) = rows.iter_mut().find(|r| r.channel.enabled) {
            r.channel.is_default = true;
        }
    }
    let json = serde_json::to_string_pretty(rows).map_err(|_| "渠道配置序列化失败")?;
    storage::atomic_write(&root()?.join("channels.json"), &json)
}

pub fn list() -> Result<Vec<Channel>> {
    let _lock = LOCK.lock().map_err(|_| "渠道锁不可用")?;
    Ok(load()?.into_iter().map(|r| r.channel).collect())
}

pub fn select(id: Option<&str>) -> Result<(Channel, Option<String>)> {
    let _lock = LOCK.lock().map_err(|_| "渠道锁不可用")?;
    let mut row = load()?
        .into_iter()
        .find(|r| {
            r.channel.enabled
                && match id {
                    Some(id) => r.channel.id == id,
                    None => r.channel.is_default,
                }
        })
        .ok_or("请先在设置中启用生图渠道")?;
    let local = row.channel.validate()?;
    let key = row.key()?;
    if !local && key.is_none() {
        return Err("请为渠道设置 API Key".into());
    }
    Ok((row.channel, key))
}

pub fn upsert(mut channel: Channel, api_key: Option<String>) -> Result<()> {
    let _lock = LOCK.lock().map_err(|_| "渠道锁不可用")?;
    let local = channel.validate()?;
    let mut rows = load()?;
    let index = rows.iter().position(|r| r.channel.id == channel.id);
    let old = index.map(|i| rows.remove(i));
    let same = old
        .as_ref()
        .filter(|r| r.channel.base_url == channel.base_url);
    let key = api_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if key.is_some_and(|s| !s.bytes().all(|b| b.is_ascii_graphic())) {
        return Err("API Key 含无效字符".into());
    }
    let credential = if key.is_some() {
        Some(Uuid::new_v4().to_string())
    } else {
        same.and_then(|r| r.credential.clone())
    };
    if !local && credential.is_none() {
        return Err("请为此地址填写 API Key".into());
    }
    channel.has_key = credential.is_some();
    if channel.is_default {
        for r in &mut rows {
            r.channel.is_default = false;
        }
    }
    let row = Stored {
        channel,
        credential,
    };
    if let Some(key) = key {
        row.entry()?.set_password(key).map_err(|_| VAULT_ERROR)?;
        if row.key().ok().flatten().as_deref() != Some(key) {
            row.forget();
            return Err(VAULT_ERROR.into());
        }
    }
    let i = index.unwrap_or(rows.len());
    rows.insert(i, row);
    if let Err(e) = save(&mut rows) {
        if key.is_some() {
            rows[i].forget()
        }
        return Err(e);
    }
    if let Some(old) = old {
        if old.credential != rows[i].credential {
            old.forget()
        }
    }
    Ok(())
}

pub fn remove(id: &str) -> Result<()> {
    let _lock = LOCK.lock().map_err(|_| "渠道锁不可用")?;
    let mut rows = load()?;
    let i = rows
        .iter()
        .position(|r| r.channel.id == id)
        .ok_or("渠道不存在")?;
    let old = rows.remove(i);
    save(&mut rows)?;
    old.forget();
    Ok(())
}
