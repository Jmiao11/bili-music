//! 安卓只从本次检查选中的发布文件下载。校验和系统授权由 SystemPlugin 执行。
use reqwest::Url;
use std::path::Path;
#[cfg(target_os = "android")]
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

const NETWORK: &str = "下载中断，请检查网络连接后重试。";
const SPACE: &str = "存储空间不足，请清理空间后重试。";
const SIZE: &str = "安装包大小与发布信息不一致，请重新下载。";

#[derive(Default)]
struct Requests {
    id: u64,
    active: Option<CancellationToken>,
}

impl Requests {
    fn begin(&mut self, id: u64) -> Option<CancellationToken> {
        if id <= self.id {
            return None;
        }
        self.cancel(id);
        let token = CancellationToken::new();
        self.active = Some(token.clone());
        Some(token)
    }

    fn cancel(&mut self, id: u64) {
        if id >= self.id {
            self.id = id;
            if let Some(token) = self.active.take() {
                token.cancel();
            }
        }
    }
}

fn allowed(url: &Url) -> bool {
    #[cfg(feature = "update-test")]
    if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") {
        return true;
    }
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
            )
        )
}

fn client() -> Result<reqwest::Client, &'static str> {
    let builder = crate::http::client_builder();
    #[cfg(test)]
    let builder = builder.no_proxy();
    builder
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() <= 5 && allowed(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("不支持的更新地址")
            }
        }))
        .build()
        .map_err(|_| NETWORK)
}

fn write_error(error: std::io::Error) -> &'static str {
    if error.kind() == std::io::ErrorKind::StorageFull {
        SPACE
    } else {
        "无法保存安装包，请检查存储空间后重试。"
    }
}

struct PartialFile<'a>(&'a Path);

fn discard(path: &Path) {
    if let Err(error) = std::fs::remove_file(path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            log_failure!("[updates] 无法删除过期或未完成的安装包：{error}");
        }
    }
}

impl Drop for PartialFile<'_> {
    fn drop(&mut self) {
        discard(self.0);
    }
}

async fn fetch(
    url: Url,
    dest: &Path,
    size: u64,
    available: u64,
    mut progress: impl FnMut(u64),
) -> Result<(), &'static str> {
    if available < size {
        return Err(SPACE);
    }
    let mut response = client()?.get(url).send().await.map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err("无法下载安装包，请稍后重试或打开下载页。");
    }
    if response.content_length().is_some_and(|len| len != size) {
        return Err(SIZE);
    }
    let temp = dest.with_extension("part");
    let output = std::fs::File::create(&temp).map_err(write_error)?;
    let _cleanup = PartialFile(&temp);
    let mut output =
        tokio::io::BufWriter::with_capacity(64 * 1024, tokio::fs::File::from_std(output));
    let mut received = 0;
    let mut last = None;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        received += chunk.len() as u64;
        if received > size {
            return Err(SIZE);
        }
        output.write_all(&chunk).await.map_err(write_error)?;
        let now = Instant::now();
        if last.is_none_or(|time| now.duration_since(time) >= Duration::from_millis(100))
            || received == size
        {
            progress(received);
            last = Some(now);
        }
    }
    if received != size {
        return Err(SIZE);
    }
    output.flush().await.map_err(write_error)?;
    drop(output);
    std::fs::rename(temp.as_path(), dest).map_err(write_error)
}

#[cfg(target_os = "android")]
pub(super) mod device {
    use super::*;
    use crate::mobile::android;
    use serde::Deserialize;
    use tauri::{AppHandle, Manager};

    static REQUESTS: Mutex<Requests> = Mutex::new(Requests {
        id: 0,
        active: None,
    });
    // 串行处理发布信息和同一个缓存文件，取消不需要拿这把锁。
    pub(crate) static CURRENT: tokio::sync::Mutex<Option<Apk>> =
        tokio::sync::Mutex::const_new(None);

    #[derive(Debug)]
    pub(crate) struct Apk {
        pub version: String,
        pub name: String,
        pub size: u64,
        pub digest: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(tag = "status", rename_all = "lowercase")]
    enum Status {
        Ready,
        Invalid { message: String },
        Permission,
        System,
    }

    impl Apk {
        fn url(&self) -> Result<Url, String> {
            #[cfg(not(feature = "update-test"))]
            let base = format!(
                "https://github.com/Jmiao11/bili-music/releases/download/v{}",
                self.version
            );
            #[cfg(feature = "update-test")]
            let base = super::super::TEST_DOWNLOADS;
            format!("{base}/{}", self.name)
                .parse::<Url>()
                .ok()
                .filter(allowed)
                .ok_or_else(|| "更新地址无效，请打开下载页。".into())
        }

        async fn verify(&self, install: bool) -> Result<Status, String> {
            let args = serde_json::json!({
                "version": self.version, "size": self.size, "digest": self.digest, "install": install,
            });
            tauri::async_runtime::spawn_blocking(move || android::call("updateApk", args))
                .await
                .map_err(|_| "安装包检查未完成，请重试。")?
        }
    }

    fn destination(app: &AppHandle) -> Result<std::path::PathBuf, String> {
        Ok(app
            .path()
            .app_cache_dir()
            .map_err(|_| "无法访问更新缓存。")?
            .join("updates/update.apk"))
    }

    pub(crate) async fn cached(app: &AppHandle, apk: Option<&Apk>) -> Result<bool, String> {
        if let Some(apk) = apk {
            return Ok(matches!(apk.verify(false).await?, Status::Ready));
        }
        // 新版已发布但尚无本平台的包，旧包不应继续用于安装。
        discard(&destination(app)?);
        Ok(false)
    }

    pub(crate) fn cancel(id: u64) {
        REQUESTS.lock().unwrap().cancel(id);
    }

    pub(crate) async fn download(app: &AppHandle, version: &str, id: u64) -> Result<bool, String> {
        let Some(token) = REQUESTS.lock().unwrap().begin(id) else {
            return Ok(false);
        };
        let slot = CURRENT.lock().await;
        let apk = slot
            .as_ref()
            .filter(|a| a.version == version)
            .ok_or("版本已变化，请重新检查更新。")?;
        let dest = destination(app)?;
        std::fs::create_dir_all(dest.parent().unwrap()).map_err(write_error)?;
        #[derive(Deserialize)]
        struct Space {
            bytes: u64,
        }
        let total = apk.size;
        let progress = |received| {
            if let Some(main) = app.get_webview_window("main") {
                if let Err(error) =
                    main.eval(format!("window.updateProgress?.({id},{received},{total})"))
                {
                    log_failure!("[updates] 发送下载进度失败：{error}");
                }
            }
        };
        let space: Space = android::wait("updateSpace").await?;
        tokio::select! {
            biased;
            _ = token.cancelled() => return Ok(false),
            result = fetch(apk.url()?, &dest, total, space.bytes, progress) => result?,
        }
        match apk.verify(false).await? {
            Status::Ready => Ok(!token.is_cancelled()),
            Status::Invalid { message } => Err(message),
            _ => unreachable!(),
        }
    }

    pub(crate) async fn install() -> Result<&'static str, String> {
        let slot = CURRENT.lock().await;
        let apk = slot.as_ref().ok_or("请先重新检查更新。")?;
        match apk.verify(true).await? {
            Status::Permission => Ok("permission"),
            Status::System => Ok("system"),
            Status::Invalid { message } => Err(format!("UPDATE_INVALID:{message}")),
            Status::Ready => unreachable!(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allow_only_https_github_assets_and_explicit_loopback_builds() {
        for path in [
            "https://github.com/a",
            "https://release-assets.githubusercontent.com/a",
            "https://objects.githubusercontent.com/b",
        ] {
            assert!(allowed(&path.parse().unwrap()));
        }
        for path in [
            "http://github.com/a",
            "https://github.com.evil.test/",
            "https://evil.test@github.com/",
            "https://github.com:8080/a",
            "http://192.168.1.2/",
            "https://raw.githubusercontent.com/a",
        ] {
            assert!(!allowed(&path.parse().unwrap()));
        }
        assert_eq!(
            allowed(&"http://127.0.0.1:19842/file".parse().unwrap()),
            cfg!(feature = "update-test")
        );
    }

    #[test]
    fn cancellation_before_start_and_late_cancellation() {
        let mut requests = Requests::default();
        requests.cancel(4);
        assert!(requests.begin(4).is_none());
        let running = requests.begin(5).unwrap();
        requests.cancel(4);
        assert!(!running.is_cancelled());
        requests.cancel(5);
        assert!(running.is_cancelled());
    }

    #[tokio::test]
    async fn apk_is_committed_only_after_complete_download() {
        use axum::{routing::get, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new()
            .route("/apk", get(|| async { "apk" }))
            .route(
                "/redirect",
                get(|| async { axum::response::Redirect::temporary("https://example.invalid/") }),
            )
            .route(
                "/slow",
                get(|| async {
                    let (mut write, read) = tokio::io::duplex(64);
                    tokio::spawn(async move {
                        use tokio::io::AsyncReadExt;
                        write.write_all(b"a").await.unwrap();
                        write.read(&mut [0]).await.unwrap()
                    });
                    axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(read))
                }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let dest = dir.join("update.apk");
        let url = |name| format!("{base}/{name}").parse().unwrap();
        assert_eq!(fetch(url("apk"), &dest, 3, 2, |_| {}).await, Err(SPACE));
        assert_eq!(fetch(url("apk"), &dest, 2, 4, |_| {}).await, Err(SIZE));
        assert_eq!(
            fetch(url("redirect"), &dest, 3, 4, |_| {}).await,
            Err(NETWORK)
        );
        let started = tokio::sync::Notify::new();
        tokio::select! {
            _ = started.notified() => {},
            result = fetch(url("slow"),&dest,3,4,|_|started.notify_one()) => panic!("unexpected: {result:?}"),
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let mut received = 0;
        fetch(url("apk"), &dest, 3, 4, |n| received = n)
            .await
            .unwrap();
        assert_eq!(received, 3);
        assert_eq!(std::fs::read(&dest).unwrap(), b"apk");
        server.abort();
        let _ = server.await;
        assert_eq!(fetch(url("apk"), &dest, 3, 4, |_| {}).await, Err(NETWORK));
        assert_eq!(std::fs::read(&dest).unwrap(), b"apk");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
