use reqwest::header::{HeaderMap, HeaderValue, ACCEPT};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[cfg(any(test, target_os = "android"))]
mod android;
#[cfg(any(windows, target_os = "macos"))]
pub(crate) mod installer;
#[cfg(target_os = "android")]
use android::device;
#[cfg(any(test, target_os = "macos"))]
mod macos;

#[cfg(feature = "update-test")]
const LATEST_RELEASE_API: &str = env!("BILI_UPDATE_TEST_RELEASE");
#[cfg(feature = "update-test")]
const TEST_DOWNLOADS: &str = env!("BILI_UPDATE_TEST_DOWNLOADS");
#[cfg(not(feature = "update-test"))]
const LATEST_RELEASE_API: &str = "https://api.github.com/repos/Jmiao11/bili-music/releases/latest";
#[cfg(not(feature = "update-test"))]
const RELEASES_PAGE: &str = "https://github.com/Jmiao11/bili-music/releases/latest";

#[derive(Debug, Serialize)]
pub struct AvailableUpdate {
    version: String,
    status: &'static str,
    size: Option<u64>,
    installable: bool,
    downloaded: bool,
    #[cfg(target_os = "android")]
    #[serde(skip)]
    apk: Option<device::Apk>,
    blocked: Option<&'static str>,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    state: String,
    size: u64,
    #[cfg(target_os = "android")]
    digest: Option<String>,
}

// Match the stable vMAJOR.MINOR.PATCH tags used by the release workflow.
fn stable_version(tag: &str) -> Option<[u64; 3]> {
    let mut parts = tag.strip_prefix('v').unwrap_or(tag).split('.');
    let mut version = [0; 3];
    for part in &mut version {
        let text = parts.next()?;
        if text.is_empty()
            || !text.bytes().all(|byte| byte.is_ascii_digit())
            || (text.len() > 1 && text.starts_with('0'))
        {
            return None;
        }
        *part = text.parse().ok()?;
    }
    parts.next().is_none().then_some(version)
}

fn available_update(
    release: Release,
    package: &tauri::PackageInfo,
    asset_suffix: &str,
    enabled: bool,
    blocked: Option<&'static str>,
) -> Option<AvailableUpdate> {
    if release.draft || release.prerelease {
        return None;
    }
    let latest = stable_version(&release.tag_name)?;
    let current = [
        package.version.major,
        package.version.minor,
        package.version.patch,
    ];
    if latest < current || (latest == current && package.version.pre.is_empty()) {
        return None;
    }
    let version = release
        .tag_name
        .strip_prefix('v')
        .unwrap_or(&release.tag_name);
    let asset = |name: &str| {
        release
            .assets
            .iter()
            .find(|asset| asset.name == name && asset.state == "uploaded" && asset.size > 0)
    };
    let package_asset = |suffix: &str| asset(&format!("Bili-Music-v{version}-{suffix}"));
    let manual = package_asset(asset_suffix).or_else(|| match asset_suffix {
        "android-arm64.apk" => package_asset("android.apk").or_else(|| asset("app-release.apk")),
        "android-x64.apk" => package_asset("android.apk"),
        _ => None,
    });
    let installer = if asset_suffix.ends_with(".apk") {
        manual
    } else if enabled && asset("latest.json").is_some() {
        match asset_suffix {
            "windows-x64.zip" => package_asset("windows-x64-setup.exe"),
            "macos-arm64.dmg" => package_asset("macos-arm64.app.tar.gz"),
            "macos-x64.dmg" => package_asset("macos-x64.app.tar.gz"),
            _ => None,
        }
    } else {
        None
    };
    let blocked = installer.and(blocked);
    let size = installer
        .filter(|_| blocked.is_none())
        .or(manual)
        .map(|a| a.size);
    Some(AvailableUpdate {
        version: version.to_owned(),
        status: if size.is_some() { "ready" } else { "pending" },
        size,
        installable: installer.is_some() && blocked.is_none(),
        downloaded: false,
        #[cfg(target_os = "android")]
        apk: installer.map(|a| device::Apk {
            version: version.to_owned(),
            name: a.name.clone(),
            size: a.size,
            digest: a.digest.clone(),
        }),
        blocked,
    })
}

fn platform_asset_suffix() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("android", "aarch64") => Some("android-arm64.apk"),
        ("android", "x86_64") => Some("android-x64.apk"),
        ("windows", "x86_64") => Some("windows-x64.zip"),
        ("macos", "aarch64") => Some("macos-arm64.dmg"),
        ("macos", "x86_64") => Some("macos-x64.dmg"),
        _ => None,
    }
}

#[tauri::command]
pub async fn check_for_update(app: tauri::AppHandle) -> Result<Option<AvailableUpdate>, String> {
    let Some(asset_suffix) = platform_asset_suffix() else {
        return Ok(None);
    };
    let package = app.package_info();
    #[cfg(any(windows, target_os = "macos"))]
    let enabled = installer::enabled(&app);
    #[cfg(not(any(windows, target_os = "macos")))]
    let enabled = false;
    #[cfg(target_os = "android")]
    let mut current = device::CURRENT.lock().await;
    let result = fetch_update(package, asset_suffix, enabled)
        .await
        .inspect_err(|error| log_failure!("[updates] check failed: {error}"))?;
    #[cfg(target_os = "android")]
    let result = {
        let mut result = result;
        let apk = result.as_mut().and_then(|update| update.apk.take());
        if let Some(update) = &mut result {
            update.downloaded = device::cached(&app, apk.as_ref()).await?;
        }
        *current = apk;
        result
    };
    Ok(result)
}

#[cfg(feature = "update-test")]
fn test_release(mut release: Release) -> Result<Release, String> {
    release.tag_name = release
        .tag_name
        .strip_prefix("update-test-")
        .ok_or("测试发布标签不正确。")?
        .to_owned();
    release.prerelease = false;
    Ok(release)
}

async fn fetch_update(
    package: &tauri::PackageInfo,
    asset_suffix: &str,
    enabled: bool,
) -> Result<Option<AvailableUpdate>, String> {
    let client = update_client(&package.version.to_string())?;
    let Some(release) = fetch_release(&client, LATEST_RELEASE_API).await? else {
        return Ok(None);
    };
    #[cfg(feature = "update-test")]
    let release = test_release(release)?;
    #[cfg(target_os = "macos")]
    let blocked = if enabled {
        macos::location().err()
    } else {
        None
    };
    #[cfg(not(target_os = "macos"))]
    let blocked = None;
    Ok(available_update(
        release,
        package,
        asset_suffix,
        enabled,
        blocked,
    ))
}

const RETRY_DELAYS: [Duration; 2] = if cfg!(test) {
    [Duration::from_millis(1); 2]
} else {
    [Duration::from_secs(1), Duration::from_secs(3)]
};

/// 临时的网络故障自动再试两次。取消时调用方丢弃整个 future，等待也随之结束。
#[derive(Default)]
struct Retries(usize);

impl Retries {
    /// 等一会儿再试，返回 false 表示次数用完了。
    async fn wait(&mut self) -> bool {
        let Some(delay) = RETRY_DELAYS.get(self.0) else {
            return false;
        };
        self.0 += 1;
        tokio::time::sleep(*delay).await;
        true
    }
}

/// 地址或重定向不合规矩，再试也一样，其余都可能是网络抖动。
fn transient(error: &reqwest::Error) -> bool {
    !error.is_builder() && !error.is_redirect()
}

fn busy(status: reqwest::StatusCode) -> bool {
    status.is_server_error() || matches!(status.as_u16(), 408 | 429)
}

fn update_client(version: &str) -> Result<reqwest::Client, String> {
    update_client_builder(version)
        .build()
        .map_err(|_| "无法创建更新检查客户端。".to_owned())
}

fn update_client_builder(version: &str) -> reqwest::ClientBuilder {
    // A separate anonymous client keeps Bilibili cookies and headers out of GitHub requests.
    let mut headers = HeaderMap::new();
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("application/vnd.github+json"),
    );
    headers.insert(
        "X-GitHub-Api-Version",
        HeaderValue::from_static("2022-11-28"),
    );
    crate::http::client_builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .default_headers(headers)
        .user_agent(format!("Bili-Music/{version}"))
}

async fn fetch_release(client: &reqwest::Client, url: &str) -> Result<Option<Release>, String> {
    let mut retries = Retries::default();
    let (status, body) = loop {
        let result = async {
            let response = client.get(url).send().await?;
            Ok::<_, reqwest::Error>((response.status(), response.bytes().await?))
        }
        .await;
        let again = match &result {
            Ok((status, _)) => busy(*status),
            Err(error) => transient(error),
        };
        if !again || !retries.wait().await {
            break result;
        }
    }
    .map_err(|_| "无法连接到发布服务，请检查网络后重试。".to_owned())?;
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if status != reqwest::StatusCode::OK {
        return Err(format!("发布服务返回错误（HTTP {}）。", status.as_u16()));
    }
    let release = serde_json::from_slice(&body).map_err(|_| "无法读取发布信息。".to_owned())?;
    Ok(Some(release))
}

#[tauri::command]
pub fn open_update_download() -> Result<(), String> {
    // No frontend-supplied URL or release content is passed to the system opener.
    #[cfg(feature = "update-test")]
    let page = &TEST_DOWNLOADS.replace("/releases/download/", "/releases/tag/");
    #[cfg(not(feature = "update-test"))]
    let page = RELEASES_PAGE;
    super::runtime::open_url_in_system_browser(page).map_err(|_| {
        log_failure!("[updates] 无法打开下载页。");
        "无法打开下载页，请检查默认浏览器设置。".to_owned()
    })
}

fn notes_page(version: &str) -> Result<String, String> {
    if version.starts_with('v') || stable_version(version).is_none() {
        return Err("版本号格式不正确。".into());
    }
    #[cfg(feature = "update-test")]
    let prefix = "update-test-";
    #[cfg(not(feature = "update-test"))]
    let prefix = "";
    Ok(format!(
        "https://github.com/Jmiao11/bili-music/releases/tag/{prefix}v{version}"
    ))
}

#[tauri::command]
pub fn open_update_notes(version: String) -> Result<(), String> {
    super::runtime::open_url_in_system_browser(&notes_page(&version)?)
        .map_err(|_| "无法打开更新内容，请检查默认浏览器设置。".to_owned())
}

#[tauri::command]
pub(crate) async fn open_update_permission() -> Result<(), String> {
    #[cfg(target_os = "android")]
    return crate::mobile::android::wait("openUpdatePermission").await;
    #[cfg(not(target_os = "android"))]
    Err(NOT_INSTALLABLE.into())
}

#[cfg(not(target_os = "android"))]
const NOT_INSTALLABLE: &str = "当前版本不支持应用内更新，请打开下载页。";

#[tauri::command]
pub(crate) async fn download_update(
    app: tauri::AppHandle,
    version: String,
    id: u64,
) -> Result<bool, String> {
    #[cfg(any(windows, target_os = "macos"))]
    return installer::download(&app, &version, id)
        .await
        .inspect_err(|error| log_failure!("[updates] {error}"));
    #[cfg(target_os = "android")]
    return device::download(&app, &version, id).await;
    #[cfg(not(any(windows, target_os = "macos", target_os = "android")))]
    {
        let _ = (app, version, id);
        Err(NOT_INSTALLABLE.into())
    }
}

#[tauri::command]
pub(crate) fn cancel_update_download(app: tauri::AppHandle, id: u64) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos"))]
    return installer::cancel(&app, id).inspect_err(|error| log_failure!("[updates] {error}"));
    #[cfg(target_os = "android")]
    {
        let _ = app;
        device::cancel(id);
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "android")))]
    {
        let _ = (app, id);
        Err(NOT_INSTALLABLE.into())
    }
}

#[tauri::command]
pub(crate) async fn install_update(
    app: tauri::AppHandle,
    force: bool,
) -> Result<&'static str, String> {
    #[cfg(any(windows, target_os = "macos"))]
    return installer::install(&app, force)
        .await
        .map(|installed| if installed { "restarting" } else { "unsaved" })
        .inspect_err(|error| log_failure!("[updates] {error}"));
    #[cfg(target_os = "android")]
    {
        let _ = force;
        device::install(&app).await
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "android")))]
    {
        let _ = (app, force);
        Err(NOT_INSTALLABLE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn available_update_contract_fixture() {
        crate::contract_tests::assert_fixture(
            "available-update",
            &Some(AvailableUpdate {
                version: "0.9.0".into(),
                status: "ready",
                size: Some(1024),
                installable: true,
                downloaded: false,
                #[cfg(target_os = "android")]
                apk: None,
                blocked: None,
            }),
        );
        assert_eq!(
            serde_json::to_value(None::<AvailableUpdate>).unwrap(),
            serde_json::Value::Null
        );
    }

    #[tokio::test]
    async fn http_status_body_headers_redirect_and_timeout_handling() {
        use axum::{routing::get, Json, Router};
        use reqwest::StatusCode;
        let hits = std::sync::atomic::AtomicUsize::new(0);
        let hits: &'static _ = Box::leak(Box::new(hits));
        let app = Router::new()
            .route("/latest", get(|headers: HeaderMap| async move {
                assert_eq!(headers["accept"], "application/vnd.github+json");
                assert_eq!(headers["user-agent"], "Bili-Music/0.8.0");
                assert_eq!(headers["x-github-api-version"], "2022-11-28");
                assert!(!headers.contains_key("cookie"));
                assert!(!headers.contains_key("authorization"));
                assert!(!headers.contains_key("referer"));
                Json(serde_json::json!({"tag_name":"v0.9.0","draft":false,"prerelease":false,
                    "assets":[{"name":"Bili-Music-v0.9.0-windows-x64.zip","state":"uploaded","size":1024}]}))
            }))
            .route("/not-found", get(|| async { StatusCode::NOT_FOUND }))
            .route("/limited", get(|| async { StatusCode::FORBIDDEN }))
            .route("/server-error", get(|| async { StatusCode::BAD_GATEWAY }))
            .route("/bad-json", get(|| async { "invalid json" }))
            .route("/incomplete", get(|| async { Json(serde_json::json!({"tag_name":"v0.9.0"})) }))
            .route("/redirect", get(|| async { axum::response::Redirect::temporary("/latest") }))
            .route("/flaky", get(move || async move {
                match hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst) {
                    0 => Err(StatusCode::BAD_GATEWAY),
                    1 => Err(StatusCode::TOO_MANY_REQUESTS),
                    _ => Ok(Json(serde_json::json!({"tag_name":"v0.9.0","draft":false,"prerelease":false,"assets":[]}))),
                }
            }))
            .route("/slow", get(|| async { tokio::time::sleep(Duration::from_millis(300)).await; "{}" }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let client = update_client_builder("0.8.0").no_proxy().build().unwrap();
        let release = fetch_release(&client, &format!("{base}/latest"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            available_update(release, &package("0.8.0"), "windows-x64.zip", false, None)
                .unwrap()
                .version,
            "0.9.0"
        );
        assert!(fetch_release(&client, &format!("{base}/flaky"))
            .await
            .unwrap()
            .is_some());
        assert!(fetch_release(&client, &format!("{base}/not-found"))
            .await
            .unwrap()
            .is_none());
        for path in [
            "limited",
            "server-error",
            "bad-json",
            "incomplete",
            "redirect",
        ] {
            assert!(
                fetch_release(&client, &format!("{base}/{path}"))
                    .await
                    .is_err(),
                "{path}"
            );
        }
        let impatient = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(20))
            .build()
            .unwrap();
        assert!(fetch_release(&impatient, &format!("{base}/slow"))
            .await
            .is_err());
        server.abort();
        let _ = server.await;
        assert!(fetch_release(&impatient, &format!("{base}/latest"))
            .await
            .is_err());
    }

    fn package(version: &str) -> tauri::PackageInfo {
        tauri::PackageInfo {
            name: "Bili Music".into(),
            version: version.parse().unwrap(),
            authors: "",
            description: "",
            crate_name: "bili-music",
        }
    }

    fn release(tag: &str, suffix: &str) -> Release {
        Release {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            assets: vec![ReleaseAsset {
                #[cfg(target_os = "android")]
                digest: None,
                name: format!("Bili-Music-v{}-{suffix}", tag.trim_start_matches('v')),
                state: "uploaded".into(),
                size: 1024,
            }],
        }
    }

    #[test]
    fn compares_numeric_versions_and_ignores_same_or_older_releases() {
        for (current, latest, expected) in [
            ("0.8.0", "v0.8.1", true),
            ("0.9.0", "v0.10.0", true),
            ("0.8.0", "v1.0.0", true),
            ("0.8.0", "v0.8.0", false),
            ("0.10.0", "v0.9.0", false),
            ("0.8.0+local", "v0.8.0", false),
            ("0.9.0-rc.1", "v0.9.0", true),
        ] {
            assert_eq!(
                available_update(
                    release(latest, "windows-x64.zip"),
                    &package(current),
                    "windows-x64.zip",
                    false,
                    None
                )
                .is_some(),
                expected,
                "{current} -> {latest}"
            );
        }
    }

    fn assert_pending(update: AvailableUpdate) {
        assert_eq!(update.status, "pending");
        assert_eq!(update.size, None);
        assert!(!update.installable);
    }

    #[test]
    fn notes_only_accept_numeric_versions() {
        assert!(notes_page("1.2.3").unwrap().ends_with("v1.2.3"));
        for bad in [
            "v1.2.3",
            "1.2.3?url=",
            "../",
            "https://example.test/",
            "1.02.3",
        ] {
            assert!(notes_page(bad).is_err());
        }
    }

    #[cfg(feature = "update-test")]
    #[test]
    fn test_build_accepts_only_prefixed_releases() {
        let mut r = release("v1.2.3", "windows-x64.zip");
        r.prerelease = true;
        r.tag_name = "update-test-v1.2.3".into();
        let r = test_release(r).unwrap();
        assert!(!r.prerelease);
        assert_eq!(r.tag_name, "v1.2.3");
        assert!(test_release(r).is_err());
    }

    #[test]
    fn installer_needs_both_assets_and_reports_the_actual_download_size() {
        let check = |enabled, manifest, installer| {
            let mut r = release("v1.2.3", "windows-x64.zip");
            for (name, size) in [
                ("latest.json", manifest),
                ("Bili-Music-v1.2.3-windows-x64-setup.exe", installer),
            ] {
                r.assets.push(ReleaseAsset {
                    #[cfg(target_os = "android")]
                    digest: None,
                    name: name.into(),
                    size,
                    state: "uploaded".into(),
                });
            }
            available_update(r, &package("1.0.0"), "windows-x64.zip", enabled, None).unwrap()
        };
        for r in [check(false, 1, 345), check(true, 0, 345), check(true, 1, 0)] {
            assert_eq!(r.status, "ready");
            assert!(!r.installable);
            assert_eq!(r.size, Some(1024));
        }
        let r = check(true, 1, 345);
        assert!(r.installable);
        assert_eq!(r.size, Some(345));
    }

    #[test]
    fn macos_matches_arch_and_falls_back_to_the_dmg_when_blocked_or_disabled() {
        for arch in ["arm64", "x64"] {
            let dmg = format!("macos-{arch}.dmg");
            let check = |enabled, blocked, manual: bool| {
                let mut r = release("v2.1.0", &dmg);
                if !manual {
                    r.assets.clear();
                }
                for name in [
                    format!("Bili-Music-v2.1.0-macos-{arch}.app.tar.gz"),
                    "latest.json".into(),
                ] {
                    r.assets.push(ReleaseAsset {
                        #[cfg(target_os = "android")]
                        digest: None,
                        name,
                        size: 123,
                        state: "uploaded".into(),
                    });
                }
                available_update(r, &package("2.0.0"), &dmg, enabled, blocked).unwrap()
            };
            let update = check(true, None, true);
            assert!(update.installable);
            assert_eq!(update.size, Some(123));
            assert_pending(check(true, Some("需要移动"), false));
            assert!(check(true, None, false).installable);
            let blocked = check(true, Some("需要移动"), true);
            assert_eq!(blocked.blocked, Some("需要移动"));
            assert_eq!(blocked.size, Some(1024));
            assert!(!blocked.installable);
            let disabled = check(false, None, true);
            assert!(!disabled.installable);
            assert_eq!(disabled.size, Some(1024));
        }
    }

    #[test]
    fn requires_a_completed_nonempty_build_for_the_current_platform() {
        for suffix in ["windows-x64.zip", "macos-arm64.dmg", "macos-x64.dmg"] {
            let update = available_update(
                release("v0.9.0", suffix),
                &package("0.8.0"),
                suffix,
                false,
                None,
            )
            .unwrap();
            assert_eq!(update.version, "0.9.0");
            assert_eq!(update.status, "ready");
            assert_eq!(update.size, Some(1024));
        }
        let check =
            |release| available_update(release, &package("0.8.0"), "windows-x64.zip", false, None);
        assert_pending(check(release("v0.9.0", "macos-arm64.dmg")).unwrap());
        let mut empty = release("v0.9.0", "windows-x64.zip");
        empty.assets.clear();
        assert_pending(check(empty).unwrap());
        for (state, size) in [("new", 1024), ("uploaded", 0)] {
            let mut incomplete = release("v0.9.0", "windows-x64.zip");
            incomplete.assets[0].state = state.into();
            incomplete.assets[0].size = size;
            assert_pending(check(incomplete).unwrap());
        }
    }

    #[test]
    fn android_requires_a_release_apk_and_keeps_desktop_builds_separate() {
        let android = |r| available_update(r, &package("1.1.0"), "android-arm64.apk", false, None);
        assert_eq!(
            android(release("v1.2.0", "android-arm64.apk"))
                .unwrap()
                .status,
            "ready"
        );
        assert_eq!(
            android(release("v1.2.0", "android.apk")).unwrap().status,
            "ready"
        );
        let mut both = release("v1.2.0", "android.apk");
        both.assets[0].size = 4096;
        both.assets
            .extend(release("v1.2.0", "android-arm64.apk").assets);
        let selected = android(both).unwrap();
        assert!(selected.installable && !selected.downloaded);
        assert_eq!(selected.size, Some(1024));
        assert_pending(android(release("v1.2.0", "android-x64.apk")).unwrap());
        assert_pending(android(release("v1.2.0", "windows-x64.zip")).unwrap());
        let mut r = release("v1.2.0", "android.apk");
        r.assets[0].name = "app-release.apk".into();
        assert_eq!(android(r).unwrap().status, "ready");
        let mut r = release("v1.2.0", "android-arm64.apk");
        r.assets[0].size = 0;
        assert_pending(android(r).unwrap());
    }

    #[test]
    fn excludes_drafts_prereleases_and_malformed_tags() {
        let check =
            |release| available_update(release, &package("0.8.0"), "windows-x64.zip", false, None);
        let mut draft = release("v0.9.0", "windows-x64.zip");
        draft.draft = true;
        assert!(check(draft).is_none());
        let mut prerelease = release("v0.9.0", "windows-x64.zip");
        prerelease.prerelease = true;
        assert!(check(prerelease).is_none());
        for tag in [
            "v0.9.0-beta.1",
            "v01.0.0",
            "v1.2",
            "v1.2.3.4",
            "v+1.0.0",
            "v1..0",
            "latest",
            "v18446744073709551616.0.0",
        ] {
            assert!(check(release(tag, "windows-x64.zip")).is_none(), "{tag}");
        }
        assert_eq!(stable_version("1.2.3"), Some([1, 2, 3]));
    }
}
