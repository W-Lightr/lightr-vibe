//! One update transaction per process. Webviews never supply URLs, keys or installer bytes.
use serde::Serialize;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{
    utils::{config::BundleType, platform::bundle_type},
    AppHandle, Emitter, Manager, WebviewWindow,
};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    #[default]
    Idle,
    Checking,
    Latest,
    Available,
    Downloading,
    Ready,
    Installing,
    Error,
}

#[derive(Clone, Default, Serialize)]
pub struct UpdateStatus {
    phase: Phase,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    notes: Option<String>,
    manual: bool,
    downloaded: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Default)]
struct Transaction {
    status: UpdateStatus,
    update: Option<Update>,
    verified: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct Updates(Mutex<Transaction>);

pub(crate) fn installing(app: &AppHandle) -> bool {
    app.state::<Updates>().0.lock().map(|tx| tx.status.phase == Phase::Installing).unwrap_or(true)
}

impl Transaction {
    fn begin_check(&mut self) -> bool {
        if matches!(
            self.status.phase,
            Phase::Checking | Phase::Downloading | Phase::Ready | Phase::Installing
        ) {
            return false;
        }
        *self = Self::default();
        self.status.phase = Phase::Checking;
        true
    }

    fn fail(&mut self, message: &str) {
        *self = Self::default();
        self.status.phase = Phase::Error;
        self.status.error = Some(message.to_owned());
    }

    fn publish(&self, app: &AppHandle) -> UpdateStatus {
        for label in ["main", "settings-window"] {
            let _ = app.emit_to(label, "update-status", &self.status);
        }
        self.status.clone()
    }
}

fn access<T>(window: &WebviewWindow, f: impl FnOnce(&mut Transaction) -> T) -> Result<T, String> {
    if !matches!(window.label(), "main" | "settings-window") {
        return Err("当前窗口无权操作更新".into());
    }
    let state = window.state::<Updates>();
    let mut tx = state.0.lock().map_err(|_| "更新服务不可用")?;
    Ok(f(&mut tx))
}

#[tauri::command]
pub fn update_status(window: WebviewWindow) -> Result<UpdateStatus, String> {
    access(&window, |tx| tx.status.clone())
}

#[tauri::command]
pub fn update_defer(window: WebviewWindow) -> Result<UpdateStatus, String> {
    access(&window, |tx| {
        if matches!(
            tx.status.phase,
            Phase::Available | Phase::Ready | Phase::Error
        ) {
            *tx = Transaction::default();
            return tx.publish(window.app_handle());
        }
        tx.status.clone()
    })
}

// DEB/RPM only read release metadata. Never retain an installer for manual updates.
fn target(bundle: Option<BundleType>, arch: &str) -> Option<(&'static str, bool)> {
    use BundleType::*;
    Some(match (bundle?, arch) {
        (Msi, "x86_64") => ("windows-x86_64-msi", false),
        (Nsis, "x86_64") => ("windows-x86_64-nsis", false),
        (App, "x86_64") => ("darwin-x86_64-app", false),
        (App, "aarch64") => ("darwin-aarch64-app", false),
        (AppImage, "x86_64") => ("linux-x86_64-appimage", false),
        (Deb | Rpm, "x86_64") => ("linux-x86_64-appimage", true),
        _ => return None,
    })
}

fn newer(current: &semver::Version, candidate: &semver::Version) -> bool {
    candidate.pre.is_empty() && candidate.cmp_precedence(current).is_gt()
}

async fn check(app: &AppHandle) -> Result<(Option<Update>, bool), &'static str> {
    let (key, manual) =
        target(bundle_type(), std::env::consts::ARCH).ok_or("请使用支持在线更新的正式安装版")?;
    if !manual
        && app
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|c| c.get("pubkey")?.as_str())
            .unwrap_or("")
            .trim()
            .is_empty()
    {
        return Err("当前构建未配置更新签名公钥，请安装正式版");
    }
    let updater = app
        .updater_builder()
        .target(key)
        .version_comparator(|current, release| newer(&current, &release.version))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "更新配置无效")?;
    let update = updater
        .check()
        .await
        .map_err(|_| "无法获取更新信息，请检查网络或稍后重试")?;
    if let Some(u) = &update {
        let prefix = format!(
            "https://github.com/W-Lightr/lightr-vibe/releases/download/v{}/",
            u.version
        );
        if !u.download_url.as_str().starts_with(&prefix) || u.signature.trim().is_empty() {
            return Err("更新包地址或签名无效");
        }
    }
    Ok((update, manual))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_upgrades_only() {
        let current = "0.1.5".parse().unwrap();
        for version in ["0.1.4", "0.1.5", "0.1.5+build", "1.0.0-beta.1"] {
            assert!(!newer(&current, &version.parse().unwrap()));
        }
        assert!(newer(&current, &"0.1.10".parse().unwrap()));
    }

    #[test]
    fn match_installer_without_cross_format_fallback() {
        use BundleType::*;
        for (bundle, arch, key) in [
            (Msi, "x86_64", "windows-x86_64-msi"),
            (Nsis, "x86_64", "windows-x86_64-nsis"),
            (App, "aarch64", "darwin-aarch64-app"),
            (App, "x86_64", "darwin-x86_64-app"),
            (AppImage, "x86_64", "linux-x86_64-appimage"),
        ] {
            assert_eq!(target(Some(bundle), arch), Some((key, false)));
        }
        for bundle in [Deb, Rpm] {
            assert!(target(Some(bundle), "x86_64").unwrap().1);
        }
        assert!(target(None, "x86_64").is_none());
        assert!(target(Some(AppImage), "aarch64").is_none());
    }

    #[test]
    fn checking_cannot_replace_an_active_transaction() {
        let mut tx = Transaction::default();
        assert!(tx.begin_check());
        for phase in [
            Phase::Checking,
            Phase::Downloading,
            Phase::Ready,
            Phase::Installing,
        ] {
            tx.status.phase = phase;
            assert!(!tx.begin_check());
            assert_eq!(tx.status.phase, phase);
        }
        tx.verified = Some(vec![1]);
        tx.fail("error");
        assert!(tx.verified.is_none());
        assert!(tx.begin_check());
        assert!(tx.status.error.is_none());
    }
}

#[tauri::command]
pub async fn update_check(window: WebviewWindow) -> Result<UpdateStatus, String> {
    let app = window.app_handle();
    let (started, status) = access(&window, |tx| {
        if tx.begin_check() {
            (true, tx.publish(app))
        } else {
            (false, tx.status.clone())
        }
    })?;
    if !started {
        return Ok(status);
    }
    let result = check(app).await;
    access(&window, |tx| {
        match result {
            Err(message) => tx.fail(message),
            Ok((None, _)) => tx.status.phase = Phase::Latest,
            Ok((Some(update), manual)) => {
                tx.status.phase = Phase::Available;
                tx.status.version = Some(update.version.clone());
                tx.status.notes = update.body.clone();
                tx.status.manual = manual;
                if !manual {
                    tx.update = Some(update);
                }
            }
        }
        tx.publish(app)
    })
}

#[tauri::command]
pub async fn update_download(window: WebviewWindow) -> Result<UpdateStatus, String> {
    let app = window.app_handle();
    let pending = access(&window, |tx| {
        if tx.status.phase != Phase::Available || tx.status.manual {
            return None;
        }
        let update = tx.update.take()?;
        tx.status.phase = Phase::Downloading;
        tx.publish(app);
        Some(update)
    })?;
    let Some(mut update) = pending else {
        return update_status(window);
    };
    update.timeout = Some(Duration::from_secs(1800));
    let mut last = Instant::now();
    let mut downloaded = 0;
    // The plugin returns bytes only after verifying the signature.
    let result = update
        .download(
            |size, total| {
                downloaded += size as u64;
                if last.elapsed() >= Duration::from_millis(150) {
                    last = Instant::now();
                    let _ = access(&window, |tx| {
                        tx.status.downloaded = downloaded;
                        tx.status.total = total;
                        tx.publish(app);
                    });
                }
            },
            || {},
        )
        .await;
    access(&window, |tx| {
        match result {
            Ok(bytes) if !bytes.is_empty() => {
                tx.status.phase = Phase::Ready;
                tx.status.downloaded = bytes.len() as u64;
                tx.status.total = Some(bytes.len() as u64);
                tx.verified = Some(bytes);
                tx.update = Some(update);
            }
            _ => tx.fail("下载失败或更新包签名无效，未安装更新，请重试"),
        }
        tx.publish(app)
    })
}

#[tauri::command]
pub async fn update_install(window: WebviewWindow) -> Result<UpdateStatus, String> {
    let app = window.app_handle();
    let pending = access(&window, |tx| {
        if tx.status.phase != Phase::Ready {
            return None;
        }
        let pair = (tx.update.take()?, tx.verified.take()?);
        tx.status.phase = Phase::Installing;
        tx.publish(app);
        Some(pair)
    })?;
    let Some((update, bytes)) = pending else {
        return update_status(window);
    };
    match tauri::async_runtime::spawn_blocking(move || update.install(bytes)).await {
        Ok(Ok(())) => app.restart(),
        _ => access(&window, |tx| {
            tx.fail("安装失败，请检查权限和磁盘空间后重试");
            tx.publish(app)
        }),
    }
}
