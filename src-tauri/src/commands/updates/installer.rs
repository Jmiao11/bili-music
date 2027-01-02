//! 桌面更新。只把已验签的安装包留在内存，页面不能提供下载地址或安装路径。
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tokio_util::sync::CancellationToken;

const NO_VERSION: &str = "更新清单中没有这个版本，请重新检查更新。";
const BAD_SIGNATURE: &str = "安装包签名校验失败，请重新下载或打开下载页。";
const NETWORK: &str = "自动重试后仍然下载中断。可以换个网络，或打开代理后重试。";
const READ_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 4 } else { 15 });

struct Downloads {
    // 取消命令可能先于异步下载执行，空闲时也保留编号。
    id: u64,
    phase: Download,
}

enum Download {
    Idle,
    Running(CancellationToken),
    Ready(Box<Update>, Vec<u8>),
    Installing,
}

pub(crate) fn register<R: Runtime>(app: &AppHandle<R>, supported: bool) -> tauri::Result<()> {
    let key = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config["pubkey"].as_str());
    if supported && key.is_some_and(|key| !key.trim().is_empty()) {
        app.plugin(tauri_plugin_updater::Builder::new().build())?;
        app.manage(Mutex::new(Downloads {
            id: 0,
            phase: Download::Idle,
        }));
    }
    Ok(())
}

pub(super) fn enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Mutex<Downloads>>().is_some()
}

fn state<R: Runtime>(app: &AppHandle<R>) -> Result<&Mutex<Downloads>, String> {
    app.try_state::<Mutex<Downloads>>()
        .map(|state| state.inner())
        .ok_or_else(|| super::NOT_INSTALLABLE.into())
}

fn message(error: Error) -> &'static str {
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => BAD_SIGNATURE,
        Error::Reqwest(error) if error.is_timeout() => {
            "自动重试后仍然下载超时。可以换个网络，或打开代理后重试。"
        }
        Error::Reqwest(error) if error.is_decode() => "无法读取更新清单，请稍后重试。",
        Error::Reqwest(_) | Error::Network(_) => NETWORK,
        Error::ReleaseNotFound => "暂时无法获取更新清单。可以换个网络，或打开代理后重试。",
        Error::TargetsNotFound(_) | Error::TargetNotFound(_) => NO_VERSION,
        Error::Io(_) | Error::TempDirNotFound => "无法写入或启动安装包，请检查磁盘空间和权限。",
        Error::InvalidUpdaterFormat => "安装包格式不正确，请打开下载页。",
        _ => "更新配置或清单无效，请打开下载页。",
    }
}

/// 插件把清单和安装包的错误状态码分别报成 ReleaseNotFound 和 Network，分不出临时还是永久，都再试。
/// 签名、格式和版本不对不在此列。
fn again<T>(result: &Result<T, Error>) -> bool {
    match result {
        Err(Error::Reqwest(error)) => super::transient(error),
        Err(Error::Network(_) | Error::ReleaseNotFound) => true,
        _ => false,
    }
}

async fn fetch<R: Runtime>(
    app: &AppHandle<R>,
    version: &str,
    mut progress: impl FnMut(u64, Option<u64>),
) -> Result<(Update, Vec<u8>), &'static str> {
    let https_only =
        app.config().plugins.0["updater"]["dangerousInsecureTransportProtocol"] != true;
    let builder = app.updater_builder();
    #[cfg(all(feature = "update-test", not(test)))]
    let builder = builder
        .endpoints(vec![format!("{}/latest.json", super::TEST_DOWNLOADS)
            .parse()
            .map_err(|_| NO_VERSION)?])
        .map_err(message)?;
    let updater = builder
        // 插件默认在启动安装器前隐藏窗口并销毁托盘，启动失败时应用还要继续使用。
        .on_before_exit(|| {})
        .restart_after_install(true)
        .configure_client(move |client| {
            #[cfg(test)]
            let client = client.no_proxy();
            client
                .https_only(https_only)
                .connect_timeout(Duration::from_secs(10))
                .read_timeout(READ_TIMEOUT)
        })
        .build()
        .map_err(message)?;
    let mut retries = super::Retries::default();
    let update = loop {
        let result = updater.check().await;
        if !again(&result) || !retries.wait().await {
            break result;
        }
    }
    .map_err(message)?
    .filter(|update| update.version == version)
    .ok_or(NO_VERSION)?;
    #[cfg(all(feature = "update-test", not(test)))]
    if !update
        .download_url
        .as_str()
        .starts_with(&format!("{}/", super::TEST_DOWNLOADS))
    {
        return Err(NO_VERSION);
    }
    // 插件不支持续传，每次重试都从头下载，进度也从头算。
    let mut retries = super::Retries::default();
    let bytes = loop {
        let mut received = 0;
        let mut last = None;
        let result = update
            .download(
                |size, total| {
                    received += size as u64;
                    let now = Instant::now();
                    if last
                        .is_none_or(|time| now.duration_since(time) >= Duration::from_millis(100))
                        || total == Some(received)
                    {
                        progress(received, total);
                        last = Some(now);
                    }
                },
                || {},
            )
            .await;
        if !again(&result) || !retries.wait().await {
            break result;
        }
    }
    .map_err(|error| match error {
        // 下载到一半断开时，reqwest 报的是解码错误，不是清单有问题。
        Error::Reqwest(error) if error.is_decode() && !error.is_timeout() => NETWORK,
        error => message(error),
    })?;
    #[cfg(windows)]
    if !bytes.starts_with(b"MZ") {
        return Err(message(Error::InvalidUpdaterFormat));
    }
    #[cfg(target_os = "macos")]
    // 用户可能稍后再装，校验后只保留已验签的原始字节，避免信任可修改的磁盘副本。
    super::macos::prepare(&bytes, &app.config().identifier, version)?;
    Ok((update, bytes))
}

pub(super) async fn download<R: Runtime>(
    app: &AppHandle<R>,
    version: &str,
    id: u64,
) -> Result<bool, String> {
    let state = state(app)?;
    let cancel = CancellationToken::new();
    {
        let mut slot = state.lock().unwrap();
        if id <= slot.id {
            return Ok(false);
        }
        if matches!(slot.phase, Download::Running(_) | Download::Installing) {
            return Err("正在下载或安装更新，请稍候。".into());
        }
        slot.id = id;
        slot.phase = Download::Running(cancel.clone());
    }
    let progress = |received, total: Option<u64>| {
        if cancel.is_cancelled() {
            return;
        }
        if let Some(main) = app.get_webview_window("main") {
            let total = serde_json::json!(total);
            if let Err(error) = main.eval(format!(
                "window.desktopShell?.updateProgress({id},{received},{total})"
            )) {
                log_failure!("[updates] 发送下载进度失败：{error}");
            }
        }
    };
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Ok(false),
        result = fetch(app, version, progress) => result,
    };
    let mut slot = state.lock().unwrap();
    // 取消后可立即重试，旧请求不能覆盖新下载。
    if cancel.is_cancelled() {
        return Ok(false);
    }
    match result {
        Ok((update, bytes)) => {
            slot.phase = Download::Ready(Box::new(update), bytes);
            Ok(true)
        }
        Err(error) => {
            slot.phase = Download::Idle;
            Err(error.into())
        }
    }
}

pub(super) fn cancel<R: Runtime>(app: &AppHandle<R>, id: u64) -> Result<(), String> {
    let mut slot = state(app)?.lock().unwrap();
    if id < slot.id {
        return Ok(());
    }
    match &slot.phase {
        Download::Running(cancel) => cancel.cancel(),
        Download::Installing => return Err("安装已经开始，无法取消。".into()),
        _ => {}
    }
    slot.id = id;
    slot.phase = Download::Idle;
    Ok(())
}

async fn install_with(
    state: &Mutex<Downloads>,
    run: impl AsyncFnOnce(&Update, &[u8]) -> Result<bool, String>,
) -> Result<bool, String> {
    let (update, bytes) = {
        let mut slot = state.lock().unwrap();
        match std::mem::replace(&mut slot.phase, Download::Installing) {
            Download::Ready(update, bytes) => (update, bytes),
            previous => {
                slot.phase = previous;
                return Err("请先下载并验证更新。".into());
            }
        }
    };
    let result = run(&update, &bytes).await;
    if !matches!(result, Ok(true)) {
        state.lock().unwrap().phase = Download::Ready(update, bytes);
    }
    result
}

pub(super) async fn install(app: &AppHandle, force: bool) -> Result<bool, String> {
    install_with(state(app)?, async |update, bytes| {
        #[cfg(target_os = "macos")]
        let staged = super::macos::prepare(bytes, &app.config().identifier, &update.version)?;
        let exit = crate::desktop_shell::Exit::begin().ok_or("应用正在退出，请稍后重试。")?;
        exit.install(app, force, || {
            #[cfg(target_os = "macos")]
            {
                staged.install()?;
                app.exit(0);
                Ok(())
            }
            #[cfg(windows)]
            {
                let _marker =
                    crate::single_instance::mark_installing(&crate::library::library_root()?)
                        .map_err(|_| "无法准备更新后的重启，请稍后重试。")?;
                // 插件成功启动安装器后直接退出进程，不会再清理托盘图标。
                crate::desktop_shell::set_tray_visible(app, false);
                update.install(bytes).map_err(|error| {
                    crate::desktop_shell::set_tray_visible(app, true);
                    message(error).into()
                })
            }
        })
        .await
    })
    .await
}

#[cfg(all(test, windows))]
mod tests;
