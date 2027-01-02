//! 安卓只从本次检查选中的发布文件下载。校验和系统授权由 SystemPlugin 执行。
use reqwest::{header, StatusCode, Url};
use std::path::{Path, PathBuf};
#[cfg(target_os = "android")]
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

const NETWORK: &str = "自动重试后仍然下载中断。可以换个网络，或打开代理后重试。";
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
        .connect_timeout(Duration::from_secs(10))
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
    let client = client()?;
    let temp = dest.with_extension("part");
    let output = std::fs::File::create(&temp).map_err(write_error)?;
    let _cleanup = PartialFile(&temp);
    let mut output =
        tokio::io::BufWriter::with_capacity(64 * 1024, tokio::fs::File::from_std(output));
    let mut received = 0;
    let mut last = None;
    // 错误里的 true 表示值得再试。已经下好的部分留着，下次从断开的地方接着下，整包最后由 SystemPlugin 校验。
    let network = |error: reqwest::Error| (super::transient(&error), NETWORK);
    let mut retries = super::Retries::default();
    loop {
        let result = async {
            if received == size {
                return Ok(());
            }
            let mut request = client.get(url.clone());
            if received > 0 {
                request = request.header(header::RANGE, format!("bytes={received}-"));
            }
            let mut response = request.send().await.map_err(network)?;
            let status = response.status();
            let resumed = status == StatusCode::PARTIAL_CONTENT
                && received > 0
                && response
                    .headers()
                    .get(header::CONTENT_RANGE)
                    .and_then(|range| range.to_str().ok())
                    .is_some_and(|range| range.starts_with(&format!("bytes {received}-")));
            if status != StatusCode::OK && !resumed {
                return Err((
                    super::busy(status),
                    "无法下载安装包，请稍后重试或打开下载页。",
                ));
            }
            if !resumed && received > 0 {
                output.rewind().await.map_err(|e| (false, write_error(e)))?;
                output
                    .get_ref()
                    .set_len(0)
                    .await
                    .map_err(|e| (false, write_error(e)))?;
                received = 0;
            }
            if response
                .content_length()
                .is_some_and(|len| len != size - received)
            {
                return Err((false, SIZE));
            }
            while let Some(chunk) = response.chunk().await.map_err(network)? {
                if received + chunk.len() as u64 > size {
                    return Err((false, SIZE));
                }
                output
                    .write_all(&chunk)
                    .await
                    .map_err(|e| (false, write_error(e)))?;
                received += chunk.len() as u64;
                let now = Instant::now();
                if last.is_none_or(|time| now.duration_since(time) >= Duration::from_millis(100))
                    || received == size
                {
                    progress(received);
                    last = Some(now);
                }
            }
            if received == size {
                Ok(())
            } else {
                Err((false, SIZE))
            }
        }
        .await;
        match result {
            Ok(()) => break,
            Err((again, message)) => {
                if !again || !retries.wait().await {
                    return Err(message);
                }
            }
        }
    }
    output.flush().await.map_err(write_error)?;
    drop(output);
    std::fs::rename(temp.as_path(), dest).map_err(write_error)
}

// FileProvider 只开放 updates/。下载和校验都在它外面，旧 URI 永远不复用。
fn staged(cache: &Path) -> PathBuf {
    cache.join("update-staging.apk")
}

fn publish(cache: &Path, version: &str) -> Result<(), &'static str> {
    let dir = cache.join("updates");
    std::fs::create_dir_all(&dir).map_err(write_error)?;
    let name = format!("update-{version}-{}.apk", uuid::Uuid::new_v4());
    std::fs::rename(staged(cache), dir.join(name)).map_err(write_error)
}

fn cached_name(cache: &Path, version: Option<&str>) -> Result<Option<String>, &'static str> {
    let dir = cache.join("updates");
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法读取更新缓存。"),
    };
    let mut found = None;
    for entry in entries {
        let path = entry.map_err(|_| "无法读取更新缓存。")?.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.ends_with(".apk") {
            continue;
        }
        if found.is_none() && version.is_some_and(|v| name.starts_with(&format!("update-{v}-"))) {
            found = Some(name.to_owned());
        } else {
            discard(&path);
        }
    }
    Ok(found)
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

        async fn verify(&self, file: Option<&str>, install: bool) -> Result<Status, String> {
            let args = serde_json::json!({
                "version": self.version, "size": self.size, "digest": self.digest, "file": file, "install": install,
            });
            tauri::async_runtime::spawn_blocking(move || android::call("updateApk", args))
                .await
                .map_err(|_| "安装包检查未完成，请重试。")?
        }
    }

    fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
        app.path()
            .app_cache_dir()
            .map_err(|_| "无法访问更新缓存。".into())
    }

    pub(crate) async fn cached(app: &AppHandle, apk: Option<&Apk>) -> Result<bool, String> {
        let file = cached_name(&cache_dir(app)?, apk.map(|a| a.version.as_str()))?;
        match (apk, file) {
            (Some(apk), Some(name)) => Ok(matches!(
                apk.verify(Some(&name), false).await?,
                Status::Ready
            )),
            _ => Ok(false),
        }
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
        let cache = cache_dir(app)?;
        let dest = staged(&cache);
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
        let _cleanup = PartialFile(&dest);
        match apk.verify(None, false).await? {
            Status::Ready if token.is_cancelled() => Ok(false),
            Status::Ready => {
                publish(&cache, version)?;
                Ok(true)
            }
            Status::Invalid { message } => Err(message),
            _ => unreachable!(),
        }
    }

    pub(crate) async fn install(app: &AppHandle) -> Result<&'static str, String> {
        let slot = CURRENT.lock().await;
        let apk = slot.as_ref().ok_or("请先重新检查更新。")?;
        let name = cached_name(&cache_dir(app)?, Some(&apk.version))?
            .ok_or("UPDATE_INVALID:安装包已被清理，请重新下载。")?;
        match apk.verify(Some(&name), true).await? {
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

    #[test]
    fn only_verified_files_get_unique_versioned_uris() {
        let cache = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&cache).unwrap();
        let staged = staged(&cache);
        std::fs::write(&staged, b"new").unwrap();
        assert!(!staged.starts_with(cache.join("updates")));
        assert_eq!(cached_name(&cache, Some("2.1.1")).unwrap(), None);
        publish(&cache, "2.1.1").unwrap();
        let first = cached_name(&cache, Some("2.1.1")).unwrap().unwrap();
        assert!(first.starts_with("update-2.1.1-"));
        let old = cache.join("updates").join(&first);
        assert_eq!(std::fs::read(&old).unwrap(), b"new");
        assert_eq!(cached_name(&cache, Some("2.1.10")).unwrap(), None);
        assert!(!old.exists());
        std::fs::write(&staged, b"replacement").unwrap();
        publish(&cache, "2.1.1").unwrap();
        assert_ne!(first, cached_name(&cache, Some("2.1.1")).unwrap().unwrap());
        assert!(!old.exists());
        cached_name(&cache, None).unwrap();
        assert_eq!(std::fs::read_dir(cache.join("updates")).unwrap().count(), 0);
        std::fs::remove_dir_all(cache).unwrap();
    }

    #[tokio::test]
    async fn dropped_connections_resume_or_restart_without_user_action() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // 每条连接依次返回：响应头、正文。正文比 content-length 短就是中途断开。
        let run = async |replies: Vec<(&str, &str)>, size| {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url: Url = format!("http://{}/apk", listener.local_addr().unwrap())
                .parse()
                .unwrap();
            let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            std::fs::create_dir(&dir).unwrap();
            let dest = staged(&dir);
            let mut asked = Vec::new();
            let serve = async {
                for (head, body) in &replies {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let mut buffer = [0; 4096];
                    let n = stream.read(&mut buffer).await.unwrap();
                    let request = String::from_utf8_lossy(&buffer[..n]).to_lowercase();
                    asked.push(
                        request
                            .lines()
                            .find_map(|line| line.strip_prefix("range: ").map(str::to_owned)),
                    );
                    let reply = format!("HTTP/1.1 {head}\r\nconnection: close\r\n\r\n{body}");
                    stream.write_all(reply.as_bytes()).await.unwrap();
                }
            };
            let (result, ()) = tokio::join!(fetch(url, &dest, size, 99, |_| {}), serve);
            let saved = std::fs::read_to_string(&dest).ok();
            std::fs::remove_dir_all(dir).unwrap();
            (result, saved, asked)
        };
        let partial = ("200 OK\r\ncontent-length: 6", "abc");
        let resumed = "206 Partial Content\r\ncontent-length: 3\r\ncontent-range: bytes 3-5/6";
        let from_three = Some("bytes=3-".to_owned());
        let (result, saved, asked) = run(
            vec![
                ("502 Bad Gateway\r\ncontent-length: 0", ""),
                partial,
                (resumed, "def"),
            ],
            6,
        )
        .await;
        assert_eq!((result, saved.as_deref()), (Ok(()), Some("abcdef")));
        assert_eq!(asked, [None, None, from_three.clone()]);
        // 服务器不认续传就从头下，不能拼在旧内容后面。
        let (result, saved, asked) =
            run(vec![partial, ("200 OK\r\ncontent-length: 6", "ABCDEF")], 6).await;
        assert_eq!((result, saved.as_deref()), (Ok(()), Some("ABCDEF")));
        assert_eq!(asked, [None, from_three]);
        // 找不到文件、大小不对不再试，一直断开时试三次后停下，都不留文件。
        let (result, saved, _) = run(vec![("404 Not Found\r\ncontent-length: 0", "")], 6).await;
        assert!(result.is_err() && saved.is_none());
        let (result, saved, _) = run(vec![("200 OK\r\ncontent-length: 9", "")], 6).await;
        assert_eq!((result, saved), (Err(SIZE), None));
        let empty = ("200 OK\r\ncontent-length: 6", "");
        let (result, saved, _) = run(vec![empty; 3], 6).await;
        assert_eq!((result, saved), (Err(NETWORK), None));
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
        let dest = staged(&dir);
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
