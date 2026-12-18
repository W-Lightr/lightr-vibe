use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    sync::OnceLock,
};

pub(super) static SANDBOX: OnceLock<PathBuf> = OnceLock::new();

fn channel() -> Channel {
    channel_with_capabilities(&[])
}
fn channel_with_capabilities(capabilities: &[&str]) -> Channel {
    serde_json::from_value(json!({"id":"fixture","name":"Local","baseUrl":"http://127.0.0.1:12123/v1/","enabled":true,"isDefault":false,"models":["test"],"model":"test","capabilities":capabilities})).unwrap()
}
fn input() -> Input {
    serde_json::from_value(json!({"id":"job","channelId":"fixture","model":"test","prompt":"海边","quality":"high","size":"auto","n":1})).unwrap()
}
fn png() -> Vec<u8> {
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(8, 8)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

#[test]
fn channel_and_persistent_gallery() {
    let dir = std::env::temp_dir().join(format!("lightr-images-{}", Uuid::new_v4()));
    SANDBOX.set(dir.clone()).unwrap();
    let mut c = channel();
    channels::upsert(c.clone(), None).unwrap();
    let (saved, key) = channels::select(None).unwrap();
    assert!(key.is_none() && saved.is_default);
    assert_eq!(saved.base_url, "http://127.0.0.1:12123/v1");
    c.base_url = "https://example.org".into();
    assert!(channels::upsert(c.clone(), None).is_err());
    c.base_url = "http://example.org".into();
    assert!(channels::upsert(c, Some("do-not-persist".into())).is_err());
    let mut disabled = channel();
    disabled.enabled = false;
    channels::upsert(disabled, None).unwrap();
    assert!(channels::select(Some("fixture")).is_err());
    channels::remove("fixture").unwrap();
    assert!(channels::list().unwrap().is_empty());

    let mut job = Job {
        input: input(),
        created_at: 99,
        source: "studio".into(),
        channel_name: "Local".into(),
        status: "running".into(),
        error: None,
        images: vec![],
    };
    let mut cancel = gallery::start(&job).unwrap();
    assert!(gallery::start(&job).is_err());
    gallery::cancel("job").unwrap();
    assert!(cancel.try_recv().is_ok());
    let bytes = png();
    let reference = dir.join("reference.png");
    fs::write(&reference, &bytes).unwrap();
    assert_eq!(
        gallery::dropped_reference(&reference).unwrap(),
        format!("data:image/png;base64,{}", STANDARD.encode(&bytes))
    );
    let large = fs::File::create(&reference).unwrap();
    large.set_len(10 * 1024 * 1024 + 1).unwrap();
    drop(large);
    assert!(gallery::dropped_reference(&reference).is_err());
    fs::remove_file(reference).unwrap();
    let art = gallery::store(&dir, &bytes).unwrap();
    let value = serde_json::to_value(&art).unwrap();
    let id = value["id"].as_str().unwrap();
    job.images.push(art);
    job.status = "partial".into();
    gallery::update(&job).unwrap();
    gallery::edit(id, Some(true)).unwrap();
    assert_eq!(
        serde_json::to_value(gallery::list().unwrap()).unwrap()[0]["images"][0]["favorite"],
        true
    );
    assert_eq!(
        gallery::data(id, false).unwrap(),
        format!("data:image/png;base64,{}", STANDARD.encode(&bytes))
    );
    assert!(gallery::data(id, true).is_ok());
    assert!(gallery::edit("../", None).is_err());
    gallery::edit(id, None).unwrap();
    assert!(!Path::new(value["path"].as_str().unwrap()).exists());
    assert!(gallery::list().unwrap().is_empty());
    job.status = "running".into();
    job.images.clear();
    crate::storage::atomic_write(
        &dir.join("history.json"),
        &serde_json::to_string(&[job]).unwrap(),
    )
    .unwrap();
    assert_eq!(gallery::list().unwrap()[0].status, "interrupted");
    for file in ["history.json", "channels.json"] {
        fs::remove_file(dir.join(file)).unwrap()
    }
    fs::remove_dir(dir).unwrap();
}

#[test]
fn channel_fields_and_reference_are_filtered() {
    let mut data = input();
    assert_eq!(
        api::validate(&mut data, &channel()).unwrap(),
        json!({"prompt":"海边","model":"test"})
    );
    let quality_channel = channel_with_capabilities(&["quality"]);
    data.quality = Some("xhigh".into());
    assert_eq!(
        api::validate(&mut data, &quality_channel).unwrap()["quality"],
        "xhigh"
    );
    data.quality = Some("max".into());
    assert_eq!(
        api::validate(&mut data, &quality_channel).unwrap()["quality"],
        "max"
    );
    data.reference = Some("private".into());
    assert!(api::validate(&mut data, &channel()).is_err());
    assert!(serde_json::to_value(&data)
        .unwrap()
        .get("reference")
        .is_none());
    assert!(gallery::reference("data:image/png;base64,SGVsbG8=".to_owned()).is_err());
    assert!(gallery::reference("https://example.org/".to_owned()).is_err());
}

#[test]
fn generation_count_requires_explicit_channel_capability() {
    let mut standard = input();
    standard.n = Some(4);
    assert_eq!(
        api::validate(&mut standard, &channel_with_capabilities(&["n"])).unwrap()["n"],
        4
    );
    standard.n = Some(5);
    assert!(api::validate(&mut standard, &channel_with_capabilities(&["n"])).is_err());

    let mut extended = input();
    extended.n = Some(8);
    assert_eq!(
        api::validate(&mut extended, &channel_with_capabilities(&["n", "n8"])).unwrap()["n"],
        8
    );
    extended.n = Some(9);
    assert!(api::validate(&mut extended, &channel_with_capabilities(&["n", "n8"])).is_err());

    let mut omitted = input();
    omitted.n = Some(4);
    assert!(api::validate(&mut omitted, &channel()).is_err());

    let mut single = input();
    single.n = Some(1);
    assert!(api::validate(&mut single, &channel())
        .unwrap()
        .get("n")
        .is_none());
}

#[test]
fn image_sizes_open_tiers_custom_and_bounds() {
    assert_eq!(normalize_image_size("auto").unwrap(), "auto");
    assert_eq!(normalize_image_size("1K").unwrap(), "1024x1024");
    assert_eq!(normalize_image_size("2K").unwrap(), "2048x2048");
    assert_eq!(normalize_image_size("4K").unwrap(), "4096x4096");
    assert_eq!(normalize_image_size("2000x1200").unwrap(), "2000x1200");
    assert_eq!(normalize_image_size("1993x1195").unwrap(), "1993x1195");
    assert!(normalize_image_size("0x1200").is_err());
    assert!(normalize_image_size("9000x9000").is_err());
    assert!(normalize_image_size("6000x5000").is_err());
    assert!(normalize_image_size("not-a-size").is_err());

    let mut data = input();
    data.size = Some("2K".into());
    assert_eq!(
        api::validate(&mut data, &channel_with_capabilities(&["size"])).unwrap()["size"],
        "2048x2048"
    );
}

fn server(status: u16, body: String) -> (String, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/gateway/v1", listener.local_addr().unwrap());
    let task = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(&socket);
        let mut header = String::new();
        while !header.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut header).unwrap() > 0);
        }
        let len: usize = header
            .lines()
            .find_map(|l| {
                l.to_ascii_lowercase()
                    .strip_prefix("content-length: ")
                    .map(|x| x.parse().unwrap())
            })
            .unwrap();
        let mut request = vec![0; len];
        reader.read_exact(&mut request).unwrap();
        write!(
            socket,
            "HTTP/1.1 {status} fixture\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .unwrap();
        format!("{header}{}", String::from_utf8_lossy(&request))
    });
    (base, task)
}

#[tokio::test]
async fn images_and_multipart_contract() {
    let bytes = png();
    let b64 = STANDARD.encode(&bytes);
    let fields = json!({"model":"test","prompt":"海边"});
    for edit in [false, true] {
        let (base, server) = server(
            200,
            json!({"data":[{"b64_json":b64},{"url":"https://127.0.0.1/private?token=secret"}]})
                .to_string(),
        );
        let reference = edit.then(|| format!("data:image/png;base64,{b64}"));
        let req = api::request(&base, Some("fake"), fields.clone(), reference).unwrap();
        let mut items = api::submit(req).await.unwrap().into_iter();
        let http = server.join().unwrap();
        assert!(http
            .to_ascii_lowercase()
            .contains("authorization: bearer fake"));
        assert!(http.contains("海边"));
        if edit {
            assert!(http.starts_with("POST /gateway/v1/images/edits "));
            assert!(http.contains("multipart/form-data") && http.contains("name=\"image[]\""));
        } else {
            assert!(http.starts_with("POST /gateway/v1/images/generations "));
            assert!(http.contains("application/json"));
        }
        assert_eq!(api::bytes(items.next().unwrap()).await.unwrap(), bytes);
        assert!(!api::bytes(items.next().unwrap())
            .await
            .unwrap_err()
            .contains("secret"));
    }
    for (code, body) in [(429, "secret"), (200, "bad json"), (200, "{\"data\":[]}")] {
        let (base, server) = server(code, body.into());
        let err = api::submit(api::request(&base, None, fields.clone(), None).unwrap())
            .await
            .err()
            .unwrap();
        assert!(!err.contains("secret"));
        server.join().unwrap();
    }
}
