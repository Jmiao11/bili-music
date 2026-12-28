use super::*;
use axum::{routing::get, Json, Router};
use serde_json::json;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
use tokio::sync::Notify;

// Tauri 只给主程序链接清单，使用 mock_builder 的测试程序也需要 Common Controls v6。
#[cfg(target_env = "msvc")]
#[link(name = "resource", kind = "static", modifiers = "-bundle")]
extern "C" {}

// 用临时 Tauri 密钥签署下面的合成内容，只保留公钥和签名。
const PAYLOAD: &str = "synthetic test payload";
const PUBLIC: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRDRTc5OUQyOTUwNzg0QzUKUldURmhBZVYwcG5uVEc2TnZ3T2N3N0ZPOEN0ZStmYXQzc3lUUUNPdFI4eXErTytXMStPZ0pUMEgK";
const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVURmhBZVYwcG5uVEZMV0JseG5nU0tJazZCMkNoM2lDVE5JS09CdzBvRFR5WXRPZHhYazhCM3IxcXBFNjZqa1dFWFpreTJQSFZYZ3ZZN3BvRXNCSlQvamNIeVcwN2FJelFRPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NDMwMDcwCWZpbGU6c2FtcGxlLmJpbgpxUXgyeFBlbGhzRTBQMXpOVDRYR1Z1WVpKREF3T2Z4c000cklzRGk5djcyMDNQUzQzNjYrZ0dmQWVxL0pWcFJtc2NPTzJaYk9WbXBiOEF4Q0dDYTBDUT09Cg==";

fn app(endpoint: &str, key: &str, nsis: bool) -> tauri::App<MockRuntime> {
    let mut context = mock_context(noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        json!({
            "pubkey": key,
            "endpoints": [endpoint],
            "dangerousInsecureTransportProtocol": true,
        }),
    );
    let app = mock_builder().build(context).unwrap();
    register(app.handle(), nsis).unwrap();
    app
}

#[tokio::test]
async fn only_configured_nsis_builds_can_download() {
    for (key, nsis) in [(PUBLIC, false), ("  ", true)] {
        let app = app("http://127.0.0.1:1", key, nsis);
        assert!(!enabled(app.handle()));
        assert_eq!(
            download(app.handle(), "1.2.0").await.unwrap_err(),
            super::super::NOT_INSTALLABLE
        );
    }
}

#[tokio::test]
async fn cancel_reject_tampering_and_retry_on_loopback() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = app(&format!("{base}/latest.json"), PUBLIC, true);
    let app = app.handle();
    assert!(enabled(app));
    let started = Arc::new(Notify::new());
    let signal = started.clone();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let manifest = json!({
        "version": "1.2.0",
        "platforms": {"windows-x86_64": {"url": format!("{base}/setup.exe"), "signature": SIGNATURE}}
    });
    let router = Router::new()
        .route("/latest.json", get(move || async move { Json(manifest) }))
        .route(
            "/setup.exe",
            get(move || async move {
                match count.fetch_add(1, Ordering::SeqCst) {
                    0 => {
                        signal.notify_one();
                        std::future::pending().await
                    }
                    1 => "modified payload",
                    _ => PAYLOAD,
                }
            }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    assert_eq!(download(app, "1.3.0").await.unwrap_err(), NO_VERSION);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    let first = download(app, "1.2.0");
    tokio::pin!(first);
    tokio::select! {
        _ = started.notified() => {}
        result = &mut first => panic!("unexpected download result: {result:?}"),
    }
    assert!(download(app, "1.2.0").await.is_err());
    cancel(app).unwrap();
    assert_eq!(download(app, "1.2.0").await.unwrap_err(), BAD_SIGNATURE);
    assert!(matches!(
        *state(app).unwrap().lock().unwrap(),
        Download::Idle
    ));
    assert!(download(app, "1.2.0").await.unwrap());
    assert!(!first.await.unwrap());
    assert!(
        matches!(&*state(app).unwrap().lock().unwrap(), Download::Ready(_, data) if data == PAYLOAD.as_bytes())
    );
    cancel(app).unwrap();
    assert!(matches!(
        *state(app).unwrap().lock().unwrap(),
        Download::Idle
    ));
    let mut progress = Vec::new();
    fetch(app, "1.2.0", |received, total| {
        progress.push((received, total))
    })
    .await
    .unwrap();
    let size = PAYLOAD.len() as u64;
    assert_eq!(progress.last(), Some(&(size, Some(size))));
    server.abort();
    assert!(server.await.unwrap_err().is_cancelled());
    assert_eq!(download(app, "1.2.0").await.unwrap_err(), NETWORK);
}

#[tokio::test]
async fn a_stalled_body_without_content_length_times_out() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = app(&format!("{base}/latest.json"), PUBLIC, true);
    let manifest =
        json!({"version":"1.2.0", "url":format!("{base}/setup.exe"), "signature":SIGNATURE});
    let router = Router::new()
        .route("/latest.json", get(move || async move { Json(manifest) }))
        .route(
            "/setup.exe",
            get(|| async {
                let (mut write, read) = tokio::io::duplex(32);
                write.write_all(b"partial").await.unwrap();
                tokio::spawn(async move { write.read(&mut [0]).await.unwrap() });
                axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(read))
            }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let mut progress = Vec::new();
    let result = tokio::time::timeout(
        Duration::from_secs(25),
        fetch(app.handle(), "1.2.0", |received, total| {
            progress.push((received, total))
        }),
    )
    .await
    .unwrap();
    assert_eq!(progress, [(7, None)]);
    assert!(matches!(result, Err(message) if message.contains("超时")));
    server.abort();
}
