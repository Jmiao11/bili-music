pub use bili_playback::source::{gen_mixin_key, key_from_url, should_refresh_wbi, sign_parameters};
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::header::{ACCEPT_ENCODING, COOKIE, REFERER, USER_AGENT};
use serde::Deserialize;
#[cfg(test)]
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

const NAV_URL: &str = "https://api.bilibili.com/x/web-interface/nav";
pub const WBI_CACHE_TTL: Duration = Duration::from_secs(60 * 60);

pub async fn fetch_mixin_key(
    client: &reqwest::Client,
    cookie_header: Option<&str>,
) -> Result<String, String> {
    fetch_mixin_key_inner(client, cookie_header, None).await
}

pub async fn fetch_mixin_key_cancellable(
    client: &reqwest::Client,
    cookie_header: Option<&str>,
    cancellation: &AtomicBool,
) -> Result<String, String> {
    fetch_mixin_key_inner(client, cookie_header, Some(cancellation)).await
}

async fn fetch_mixin_key_inner(
    client: &reqwest::Client,
    cookie_header: Option<&str>,
    cancellation: Option<&AtomicBool>,
) -> Result<String, String> {
    let mut request = client
        .get(NAV_URL)
        .header(ACCEPT_ENCODING, "identity")
        .header(USER_AGENT, DESKTOP_USER_AGENT)
        .header(REFERER, BILIBILI_REFERER);
    if let Some(cookie_header) = cookie_header.filter(|value| !value.is_empty()) {
        request = request.header(COOKIE, cookie_header);
    }

    let response = crate::guest_playurl::send_with_guest_retry(request, "WBI keys", cancellation)
        .await
        .map_err(|error| {
            crate::guest_playurl::format_send_error(error, "failed to fetch WBI keys")
        })?;
    decode_nav(response).await
}

async fn decode_nav(response: reqwest::Response) -> Result<String, String> {
    let status = response.status();
    if matches!(status.as_u16(), 412 | 429) {
        return Err(format!(
            "Bilibili rejected the WBI key request with HTTP {}",
            status.as_u16()
        ));
    }
    if status.is_server_error() {
        return Err(format!("failed to fetch WBI keys: HTTP {status}"));
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|error| format!("invalid WBI key response: {error}"))?;
    if crate::guest_playurl::restricted_response(&body) {
        return Err(crate::guest_playurl::PLAYURL_RESTRICTED.into());
    }
    let envelope: NavEnvelope = serde_json::from_value(body)
        .map_err(|error| format!("invalid WBI key response: {error}"))?;
    if envelope.code != 0 && envelope.code != -101 {
        return Err(format!(
            "failed to fetch WBI keys (code {}): {}",
            envelope.code, envelope.message
        ));
    }
    let wbi = envelope
        .data
        .ok_or_else(|| "WBI key response has no data".to_owned())?
        .wbi_img;
    let img_key = key_from_url(&wbi.img_url)?;
    let sub_key = key_from_url(&wbi.sub_url)?;
    gen_mixin_key(&(img_key + &sub_key))
}

#[derive(Deserialize)]
struct NavEnvelope {
    code: i64,
    message: String,
    data: Option<NavData>,
}

#[derive(Deserialize)]
struct NavData {
    wbi_img: NavWbiImage,
}

#[derive(Deserialize)]
struct NavWbiImage {
    img_url: String,
    sub_url: String,
}

#[cfg(test)]
mod tests {
    use super::{gen_mixin_key, sign_parameters, BTreeMap};

    #[tokio::test]
    async fn nav_outage_and_challenge_keep_their_reason() {
        for (status, body, reason) in [
            (429, "", "HTTP 429"),
            (502, "<html>", "failed to fetch WBI keys: HTTP 502"),
            (200, "", "invalid WBI key response"),
            (200, "<html>", "invalid WBI key response"),
            (
                200,
                r#"{"code":-403,"geetest":{"challenge":"verify"}}"#,
                "HTTP 412",
            ),
        ] {
            let reply = axum::http::Response::builder()
                .status(status)
                .body(body)
                .unwrap();
            assert!(super::decode_nav(reply.into())
                .await
                .unwrap_err()
                .contains(reason));
        }
    }

    #[test]
    fn refresh_wbi_predicate_table() {
        let cases = [
            (-403, "wbi expired", false, true),
            (-403, "WBI expired", false, true),
            (-403, "签名失效", false, true),
            (-403, "权限不足", false, false),
            (-403, "权限不足", true, false),
            (0, "0", true, true),
            (0, "0", false, false),
            (0, "WBI 签名", false, false),
        ];
        for (code, message, has_v_voucher, expected) in cases {
            assert_eq!(
                super::should_refresh_wbi(code, message, has_v_voucher),
                expected,
                "code={code} message={message} has_v_voucher={has_v_voucher}"
            );
        }
    }

    #[test]
    fn generates_documented_mixin_key() {
        let raw = "7cd084941338484aae1ad9425b84077c4932caff0ff746eab6f01bf08b70ac45";
        assert_eq!(
            gen_mixin_key(raw).unwrap(),
            "ea1db124af3c7062474693fa704f4ff8"
        );
    }

    #[test]
    fn generates_documented_wbi_signature() {
        let mut params = BTreeMap::new();
        params.insert("foo".to_owned(), "114".to_owned());
        params.insert("bar".to_owned(), "514".to_owned());
        params.insert("zab".to_owned(), "1919810".to_owned());
        let signed = sign_parameters(params, "ea1db124af3c7062474693fa704f4ff8", 1_702_204_169);
        assert_eq!(
            signed,
            "bar=514&foo=114&wts=1702204169&zab=1919810&w_rid=8f6f2b5b3d485fe1886cec6a0be8c5d4"
        );
    }

    #[test]
    fn encodes_spaces_and_unicode_like_encode_uri_component() {
        let mut params = BTreeMap::new();
        params.insert("bar".to_owned(), "五一四".to_owned());
        params.insert("foo".to_owned(), "one one four".to_owned());
        let signed = sign_parameters(params, "mixin", 1);
        assert!(signed.starts_with("bar=%E4%BA%94%E4%B8%80%E5%9B%9B&foo=one%20one%20four&wts=1&"));
    }
}
