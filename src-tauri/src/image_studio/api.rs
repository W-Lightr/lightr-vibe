use super::{
    channels::Channel,
    gallery::{self, MAX_BYTES},
    normalize_image_size, Input, Result,
};
use reqwest::{multipart, Client, RequestBuilder, Response, Url};
use serde_json::{json, Value};
use std::{net::IpAddr, time::Duration};

pub fn validate(input: &mut Input, c: &Channel) -> Result<Value> {
    input.prompt = input.prompt.trim().to_owned();
    if input.prompt.is_empty() || input.prompt.chars().count() > 32000 {
        return Err("提示词须为 1–32000 个字符".into());
    }
    if input.id.is_empty() || input.id.len() > 128 || !c.models.contains(&input.model) {
        return Err("任务标识或模型无效".into());
    }
    if input.reference.is_some() && !c.supports("edit") {
        return Err("当前渠道不支持参考图编辑".into());
    }
    let max_n = if c.supports("n8") { 8 } else { 4 };
    if input.n.is_some_and(|n| !(1..=max_n).contains(&n))
        || (input.n.unwrap_or(1) > 1 && !c.supports("n"))
    {
        return Err("渠道不支持此生成张数".into());
    }
    let mut fields = json!({"model":input.model,"prompt":input.prompt});
    if !c.supports("n") {
        input.n = None;
    }
    if let Some(n) = input.n {
        fields["n"] = json!(n);
    }
    if input.size.is_some() && !c.supports("size") {
        input.size = None;
    }
    if let Some(size) = input.size.as_mut() {
        *size = normalize_image_size(size)?;
        fields["size"] = json!(size);
    }
    for (field, value, choices) in [
        (
            "quality",
            &mut input.quality,
            &["auto", "low", "medium", "high", "xhigh", "max"][..],
        ),
        (
            "output_format",
            &mut input.output_format,
            &["png", "jpeg", "webp"][..],
        ),
        (
            "background",
            &mut input.background,
            &["auto", "opaque", "transparent"][..],
        ),
    ] {
        if !c.supports(field) {
            *value = None;
        }
        if let Some(v) = value {
            if !choices.contains(&v.as_str()) {
                return Err(format!("参数 {field} 无效"));
            }
            fields[field] = json!(v);
        }
    }
    if input.background.as_deref() == Some("transparent")
        && input.output_format.as_deref() == Some("jpeg")
    {
        return Err("JPEG 不支持透明背景".into());
    }
    Ok(fields)
}

pub fn request(
    url: &str,
    key: Option<&str>,
    fields: Value,
    reference: Option<String>,
) -> Result<RequestBuilder> {
    let client = Client::builder()
        .timeout(Duration::from_secs(300))
        .connect_timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| "初始化请求失败")?;
    let mut request = if let Some(data) = reference {
        let (bytes, ext) = gallery::reference(data)?;
        let file = multipart::Part::bytes(bytes)
            .file_name(format!("reference.{ext}"))
            .mime_str(&format!("image/{ext}"))
            .map_err(|_| "参考图格式错误")?;
        let mut form = multipart::Form::new().part("image[]", file);
        for (name, val) in fields.as_object().ok_or("参数无效")? {
            form = form.text(
                name.clone(),
                val.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| val.to_string()),
            )
        }
        client.post(format!("{url}/images/edits")).multipart(form)
    } else {
        client
            .post(format!("{url}/images/generations"))
            .json(&fields)
    };
    if let Some(key) = key {
        request = request.bearer_auth(key);
    }
    Ok(request)
}

async fn limited(mut r: Response, limit: usize) -> Result<Vec<u8>> {
    if !r.status().is_success() {
        return Err(match r.status().as_u16() {
            401 | 403 => "渠道鉴权失败，请检查 API Key 与模型权限".into(),
            404 => "接口不存在，请检查渠道地址和模型".into(),
            429 => "渠道限流或额度不足，请稍后手动重试".into(),
            400 | 422 => "渠道拒绝生成，请检查模型参数、参考图与提示词是否符合要求".into(),
            code => format!("图片服务请求失败（HTTP {code}）"),
        });
    }
    if r.content_length().is_some_and(|len| len > limit as u64) {
        return Err("图片服务返回数据过大".into());
    }
    let mut buf = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|_| "读取图片服务响应失败")? {
        if chunk.len() > limit - buf.len() {
            return Err("图片服务返回数据过大".into());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

#[derive(serde::Deserialize)]
pub struct Item {
    b64_json: Option<String>,
    url: Option<String>,
}

#[derive(serde::Deserialize)]
struct Output {
    data: Vec<Item>,
}

pub async fn submit(request: RequestBuilder) -> Result<Vec<Item>> {
    let res = request.send().await.map_err(|e| {
        if e.is_timeout() {
            "请求超时，远端可能已计费，请先核实结果"
        } else {
            "无法连接生图渠道，请检查地址和网络"
        }
    })?;
    let bytes = limited(res, 128 * 1024 * 1024).await?;
    let result: Output =
        serde_json::from_slice(&bytes).map_err(|_| "渠道响应不符合 OpenAI Images 格式")?;
    if result.data.is_empty() {
        return Err("渠道未返回图片".into());
    }
    Ok(result.data)
}

fn public(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v) => {
            !v.is_loopback()
                && !v.is_private()
                && !v.is_link_local()
                && !v.is_documentation()
                && !matches!(
                    v.octets(),
                    [0 | 224..=255, ..]
                        | [100, 64..=127, ..]
                        | [198, 18 | 19, ..]
                        | [192, 0, 0, ..]
                )
        }
        IpAddr::V6(v) => {
            matches!(v.segments()[0], 0x2000..=0x3fff)
                && !matches!(v.segments(), [0x2001, 0..=0x1ff | 0xdb8, ..] | [0x2002, ..])
        }
    }
}

// 下载签名 URL 使用独立无鉴权客户端，固定解析结果，禁代理与重定向。
pub async fn bytes(item: Item) -> Result<Vec<u8>> {
    if let Some(data) = item.b64_json.filter(|v| !v.is_empty()) {
        return gallery::base64_image(&data);
    }
    let url = Url::parse(item.url.as_deref().ok_or("渠道未返回可用的图片数据")?)
        .map_err(|_| "下载地址无效")?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("拒绝不安全的图片地址".into());
    }
    let host = url
        .host_str()
        .ok_or("图片地址缺少主机")?
        .trim_matches(['[', ']']);
    let addrs: Vec<_> = tokio::net::lookup_host((host, url.port_or_known_default().unwrap_or(443)))
        .await
        .map_err(|_| "图片地址解析失败")?
        .collect();
    if addrs.is_empty() || addrs.iter().any(|a| !public(a.ip())) {
        return Err("拒绝访问内网图片地址".into());
    }
    let r = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .resolve_to_addrs(host, &addrs)
        .build()
        .map_err(|_| "初始化下载失败")?
        .get(url)
        .send()
        .await
        .map_err(|_| "图片下载失败")?;
    limited(r, MAX_BYTES).await
}
