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
const PAYLOAD: &str = "MZ synthetic test payload";
const PUBLIC: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IERCQTJBRTZFQzU4NTZEMzYKUldRMmJZWEZicTZpMjdseHNaSUdWUVBoRmxrNkZoK3pNN2dNbFkwYnFMZkhzNEVaNkRxMzdHVUsK";
const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRMmJZWEZicTZpMjlKaWlicGJaaHZYakxLcnJYcVBacnZxcmQ5RklLWjUxQlpieThJMG5vZXQvTEVmMmoyZmg1d2hnOWFZa21MUlNmMy9xT1ZMR213ZzhzM1BzL0svVUFJPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NTE3Mzg2CWZpbGU6c2FtcGxlLmJpbgpVNVFsSjUwNXRJU0o5MkZOb21aN25NemdsWDNJZ3AwNDJpaWg3QWhoS0doUk1rc2RsOThVRW9tenFxbzRLbDBtdmRnYStoTDJEZlh4M1lXamdad1REQT09Cg==";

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
            download(app.handle(), "1.2.0", 1).await.unwrap_err(),
            super::super::NOT_INSTALLABLE
        );
    }
}

#[tokio::test]
async fn manifest_outage_is_not_reported_as_a_missing_version() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let app = app(
        &format!("http://{}/latest.json", listener.local_addr().unwrap()),
        PUBLIC,
        true,
    );
    let router = Router::new().route(
        "/latest.json",
        get(|| async { axum::http::StatusCode::SERVICE_UNAVAILABLE }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let error = download(app.handle(), "1.2.0", 1).await.unwrap_err();
    server.abort();
    assert!(error.contains("无法获取更新清单") && error.contains("网络"));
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
    let manifests = Arc::new(AtomicUsize::new(0));
    let requests = manifests.clone();
    let router = Router::new()
        .route(
            "/latest.json",
            get(move || async move {
                requests.fetch_add(1, Ordering::SeqCst);
                Json(manifest)
            }),
        )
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
    // 异步命令还未首次执行就收到取消，连清单也不能请求。
    let delayed = download(app, "1.2.0", 1);
    cancel(app, 1).unwrap();
    assert!(!delayed.await.unwrap());
    assert_eq!(manifests.load(Ordering::SeqCst), 0);
    assert_eq!(download(app, "1.3.0", 2).await.unwrap_err(), NO_VERSION);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    let first = download(app, "1.2.0", 3);
    tokio::pin!(first);
    tokio::select! {
        _ = started.notified() => {}
        result = &mut first => panic!("unexpected download result: {result:?}"),
    }
    assert!(download(app, "1.2.0", 4).await.is_err());
    cancel(app, 3).unwrap();
    assert_eq!(download(app, "1.2.0", 5).await.unwrap_err(), BAD_SIGNATURE);
    assert!(matches!(
        state(app).unwrap().lock().unwrap().phase,
        Download::Idle
    ));
    assert!(download(app, "1.2.0", 6).await.unwrap());
    cancel(app, 3).unwrap();
    assert!(!first.await.unwrap());
    assert!(
        matches!(&state(app).unwrap().lock().unwrap().phase, Download::Ready(_, data) if data == PAYLOAD.as_bytes())
    );
    let slot = state(app).unwrap();
    assert!(!install_with(slot, async |_, _| Ok(false)).await.unwrap());
    for expected in ["安装失败", "再次安装"] {
        let error = install_with(slot, async |update, data| {
            assert_eq!(update.version, "1.2.0");
            assert_eq!(data, PAYLOAD.as_bytes());
            assert!(cancel(app, 6).is_err());
            Err(expected.into())
        })
        .await
        .unwrap_err();
        assert_eq!(error, expected);
    }
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    cancel(app, 6).unwrap();
    assert!(matches!(
        state(app).unwrap().lock().unwrap().phase,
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
    assert_eq!(download(app, "1.2.0", 7).await.unwrap_err(), NETWORK);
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
    assert_eq!(
        progress,
        [(7, None); 3],
        "卡住时自动重试两次，每次从头算进度"
    );
    assert!(matches!(result, Err(message) if message.contains("超时")));
    server.abort();
}

#[tokio::test]
async fn a_connection_lost_mid_download_is_a_network_error() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = app(&format!("{base}/latest.json"), PUBLIC, true);
    let manifest =
        json!({"version":"1.2.0", "url":format!("{base}/setup.exe"), "signature":SIGNATURE})
            .to_string();
    let server = tokio::spawn(async move {
        // 先完整返回清单，再在安装包传到一半时断开。
        for (length, body) in [(manifest.len(), manifest.as_str()), (100, "MZ")] {
            let (mut stream, _) = listener.accept().await.unwrap();
            stream.read(&mut [0; 4096]).await.unwrap();
            let head = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {length}\r\n\r\n"
            );
            stream.write_all(head.as_bytes()).await.unwrap();
            stream.write_all(body.as_bytes()).await.unwrap();
        }
    });
    let result = fetch(app.handle(), "1.2.0", |_, _| {}).await;
    assert!(matches!(result, Err(NETWORK)));
    server.await.unwrap();
}
