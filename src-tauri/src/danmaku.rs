//! 弹幕：只读，游客身份，一次请求拿到整个分 P。内容来自外部，只当纯文本。

use crate::guest_playurl::{restricted_response, PLAYURL_RESTRICTED};
use crate::state::AppState;
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::header::{COOKIE, REFERER, USER_AGENT};
use serde::Serialize;
use std::io::Read;
use std::sync::OnceLock;
use std::time::Duration;

const DOWNLOAD_LIMIT: usize = 8 * 1024 * 1024;
const TEXT_LIMIT: u64 = 32 * 1024 * 1024;
const MAX_ITEMS: usize = 20_000;
const MAX_CHARS: usize = 100;

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Danmaku {
    /// 出现的时间，秒。
    time: f64,
    /// 1 滚动（B 站的 1、2、3），4 底部，5 顶部，6 反向滚动。
    mode: u8,
    /// B 站的字号，25 是标准。
    size: u8,
    color: u32,
    /// B 站给的 0 到 10 分，越高越值得显示。
    weight: u8,
    text: String,
}

#[tauri::command]
pub(crate) async fn get_danmaku(
    state: tauri::State<'_, AppState>,
    cid: u64,
) -> Result<Vec<Danmaku>, String> {
    if cid == 0 || cid > 9_007_199_254_740_991 {
        return Err("无效的分 P".into());
    }
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let client = match CLIENT.get() {
        Some(client) => client,
        None => {
            let client = crate::http::client_builder()
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(20))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "failed to create the danmaku client")?;
            CLIENT.get_or_init(|| client)
        }
    };
    let cookie = state.guest.guest_cookie_header().await?;
    let url = format!("https://api.bilibili.com/x/v1/dm/list.so?oid={cid}");
    fetch(client, &url, &cookie).await
}

/// 只请求一次。失败和受限都直接返回，由界面安静地不显示。
async fn fetch(client: &reqwest::Client, url: &str, cookie: &str) -> Result<Vec<Danmaku>, String> {
    let mut response = client
        .get(url)
        .header(USER_AGENT, DESKTOP_USER_AGENT)
        .header(REFERER, BILIBILI_REFERER)
        .header(COOKIE, cookie)
        .send()
        .await
        .map_err(|error| format!("danmaku request failed: {}", error.without_url()))?;
    if matches!(response.status().as_u16(), 412 | 429) {
        return Err(PLAYURL_RESTRICTED.into());
    }
    if !response.status().is_success() {
        return Err(format!("danmaku returned HTTP {}", response.status()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("failed to read danmaku: {}", error.without_url()))?
    {
        if body.len() + chunk.len() > DOWNLOAD_LIMIT {
            return Err("danmaku response is too large".into());
        }
        body.extend_from_slice(&chunk);
    }
    parse(&body)
}

fn parse(body: &[u8]) -> Result<Vec<Danmaku>, String> {
    if let Ok(json) = serde_json::from_slice(body) {
        return Err(if restricted_response(&json) {
            PLAYURL_RESTRICTED.into()
        } else {
            "danmaku response is not XML".into()
        });
    }
    // B 站不管请求头怎么写都返回没有 zlib 头的 deflate，reqwest 解不了。
    let mut inflated = Vec::new();
    let xml = if body.starts_with(b"<") {
        body
    } else {
        flate2::read::DeflateDecoder::new(body)
            .take(TEXT_LIMIT)
            .read_to_end(&mut inflated)
            .map_err(|_| "danmaku response cannot be decompressed")?;
        &inflated
    };
    let xml = String::from_utf8_lossy(xml);
    let mut items: Vec<_> = xml
        .split("<d p=\"")
        .skip(1)
        .filter_map(item)
        .take(MAX_ITEMS)
        .collect();
    items.sort_by(|a, b| a.time.total_cmp(&b.time));
    Ok(items)
}

/// `时间,模式,字号,颜色,发送时间,弹幕池,发送者,编号,权重">内容</d>`。
/// 只要普通弹幕池和前六种模式；高级弹幕和代码弹幕忽略。
fn item(raw: &str) -> Option<Danmaku> {
    let (fields, rest) = raw.split_once("\">")?;
    let (text, _) = rest.split_once("</d>")?;
    let fields: Vec<_> = fields.split(',').collect();
    if *fields.get(5)? != "0" {
        return None;
    }
    let time: f64 = fields[0].parse().ok()?;
    let mode = match fields[1].parse().ok()? {
        1..=3 => 1,
        mode @ 4..=6 => mode,
        _ => return None,
    };
    let text: String = html_escape::decode_html_entities(text)
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        // 零宽字符和改变文字方向的控制符。
        .filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'))
        .collect();
    let text: String = text.trim().chars().take(MAX_CHARS).collect();
    (time.is_finite() && time >= 0. && !text.is_empty()).then(|| Danmaku {
        time,
        mode,
        size: fields[2].parse().unwrap_or(25).clamp(12, 64),
        color: fields[3].parse().unwrap_or(0xff_ffff) & 0xff_ffff,
        weight: fields
            .get(8)
            .and_then(|weight| weight.parse().ok())
            .unwrap_or(5)
            .min(10),
        text,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const XML: &str = r#"<?xml version="1.0" encoding="UTF-8"?><i><chatid>1</chatid>
<d p="9.5,1,25,16777215,1,0,a,1,10">后来的 &lt;b&gt;</d>
<d p="0.6,5,18,255,1,0,a,2,3"> 顶部&#10;弹幕 </d>
<d p="1,7,25,1,1,0,a,3,10">[0,0,"1-1",4.5,"高级"]</d>
<d p="1,8,25,1,1,2,a,4,10">代码</d><d p="1,1,25,1,1,1,a,5,10">字幕池</d>
<d p="nan,1,25,1,1,0,a,6,10">坏时间</d><d p="2,1">缺字段</d><d p="3,1,25,1,1,0,a,7,10">  </d></i>"#;

    #[test]
    fn keeps_plain_items_in_time_order_and_drops_scripted_ones() {
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
        encoder.write_all(XML.as_bytes()).unwrap();
        let items = parse(&encoder.finish().unwrap()).unwrap();
        assert_eq!(items, parse(XML.as_bytes()).unwrap());
        assert_eq!(
            items.iter().map(|i| i.text.as_str()).collect::<Vec<_>>(),
            ["顶部 弹幕", "后来的 <b>"]
        );
        assert_eq!((items[0].mode, items[0].size, items[0].color), (5, 18, 255));
        crate::contract_tests::assert_fixture("danmaku", &items);
    }

    #[test]
    fn restriction_is_reported_and_garbage_is_an_error() {
        assert_eq!(
            parse(br#"{"code":-412,"message":"x"}"#).unwrap_err(),
            PLAYURL_RESTRICTED
        );
        assert!(parse(b"\xff\xff\xff\xff").is_err());
        assert!(parse(b"<i></i>").unwrap().is_empty());
    }
}
