use super::*;
use crate::account::tests::setup;
use axum::{
    response::{IntoResponse, Redirect},
    Json,
};
use serde_json::json;

fn track() -> (String, i64) {
    ("BV1234567890".into(), 22)
}
fn metadata() -> Value {
    json!({"subtitle":{"subtitles":[
        {"lan":"zh-Hans","lan_doc":"中文","subtitle_url":"//aisubtitle.hdslb.com/x"},
        {"lan":"ai-zh","subtitle_url":"https://subtitle.bilibili.com/y"},
        {"lan":"ja","ai_type":1,"subtitle_url":"https://i0.hdslb.com/z"}
    ]}})
}

#[test]
fn validate_cdn_and_cues() {
    for url in [
        "http://a.hdslb.com/x",
        "https://a.hdslb.com.evil.test/x",
        "https://api.bilibili.com/x",
        "https://a.bilibili.com:8080/x",
        "https://a@a.hdslb.com/x",
        "file:///tmp/x",
        "//127.0.0.1/x",
        "//a.hdslb.com/#x",
    ] {
        assert!(cdn_url(url).is_none())
    }
    let list = choices(&metadata()).unwrap();
    assert_eq!(
        list.choices.iter().map(|c| c.ai).collect::<Vec<_>>(),
        [false, true, true]
    );
    assert!(!serde_json::to_string(&list).unwrap().contains("https"));
    for bytes in [
        b"{}".as_slice(),
        br#"{"body":[{"content":"x","from":-1,"to":0}]}"#,
        br#"{"body":[]}"#,
        b"<html>",
    ] {
        assert!(parse(bytes).is_err())
    }
}

#[tokio::test]
async fn only_gated_metadata_uses_login_and_cdn_never_does() {
    let (service, mut requests) = setup().await;
    let generation = service.set_test_authenticated(42).await;
    let user = service.session().await.ok();
    let request = service.list(track(), generation, user, Some("synthetic".into()));
    let (result, _) = tokio::join!(request, async {
        for gated in [false, true] {
            let (uri, headers, reply) = requests.recv().await.unwrap();
            assert_eq!(uri.path(), "/x/player/wbi/v2");
            assert!(
                uri.query().unwrap().contains("cid=22") && uri.query().unwrap().contains("w_rid=")
            );
            assert_eq!(headers.contains_key("cookie"), gated);
            let data = if gated {
                metadata()
            } else {
                json!({"need_login_subtitle":true})
            };
            reply
                .send(Json(json!({"code":0,"data":data})).into_response())
                .unwrap()
        }
    });
    assert_eq!(result.unwrap().choices.len(), 3);
    assert!(service.list(track(), generation, user, None).await.is_ok());
    let url = Url::parse(&service.client.api_base).unwrap();
    service.state.write().await.subtitles.lists[0].2.choices[0].url = url.clone();
    let lines = || service.subtitle_lines(track(), generation, user, "zh-Hans", false);
    let (result, _) = tokio::join!(lines(), async {
        let (_, headers, reply) = requests.recv().await.unwrap();
        assert!(!headers.contains_key("cookie"));
        reply
            .send(Json(json!({"body":[{"from":2,"to":3,"content":"字幕"}]})).into_response())
            .unwrap()
    });
    assert_eq!(result.unwrap()[0].time, 2.);
    assert_eq!(lines().await.unwrap().len(), 1);
    assert!(requests.try_recv().is_err());
    for response in [
        Redirect::temporary("/elsewhere").into_response(),
        vec![0u8; LIMIT + 1].into_response(),
    ] {
        let (r, _) = tokio::join!(service.download(url.clone()), async {
            requests.recv().await.unwrap().2.send(response).unwrap()
        });
        assert!(matches!(r, Err(ApiError::Invalid)))
    }
    service.set_test_authenticated(43).await;
    assert!(matches!(lines().await, Err(ApiError::Login)));
}

#[tokio::test]
async fn stops_on_challenge_and_drops_late_list() {
    let (service, mut requests) = setup().await;
    let generation = service.set_test_authenticated(42).await;
    let user = service.session().await.ok();
    for late in [false, true] {
        let (r, _) = tokio::join!(service.list(track(), generation, user, None), async {
            let (_, headers, reply) = requests.recv().await.unwrap();
            assert!(!headers.contains_key("cookie"));
            let value = if late {
                service.set_test_authenticated(44).await;
                json!({"code":0,"data":metadata()})
            } else {
                json!({"code":-352,"data":{"need_login_subtitle":true}})
            };
            reply.send(Json(value).into_response()).unwrap()
        });
        assert_eq!(
            r.err(),
            Some(if late {
                ApiError::Login
            } else {
                ApiError::Restricted
            })
        );
        assert!(service.state.read().await.subtitles.lists.is_empty());
    }
}
