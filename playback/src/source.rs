use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use std::collections::BTreeMap;
const WBI_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');
const MIXIN_KEY_ENC_TAB: [usize; 64] = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
    28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25,
    54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

pub fn sign_parameters(mut params: BTreeMap<String, String>, mixin_key: &str, wts: u64) -> String {
    params.insert("wts".to_owned(), wts.to_string());
    let query = params
        .into_iter()
        .map(|(key, value)| {
            let filtered: String = value
                .chars()
                .filter(|character| !"!'()*".contains(*character))
                .collect();
            format!(
                "{}={}",
                utf8_percent_encode(&key, WBI_ENCODE_SET),
                utf8_percent_encode(&filtered, WBI_ENCODE_SET)
            )
        })
        .collect::<Vec<_>>()
        .join("&");
    let digest = format!("{:x}", md5::compute(format!("{query}{mixin_key}")));
    format!("{query}&w_rid={digest}")
}

pub fn key_from_url(url: &str) -> Result<String, String> {
    let filename = url
        .rsplit('/')
        .next()
        .ok_or_else(|| "WBI key URL has no filename".to_owned())?;
    filename
        .split('.')
        .next()
        .filter(|key| !key.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "WBI key URL has an empty key".to_owned())
}

pub fn gen_mixin_key(raw_key: &str) -> Result<String, String> {
    let bytes = raw_key.as_bytes();
    if bytes.len() < 64 {
        return Err("combined WBI key is shorter than 64 bytes".to_owned());
    }

    Ok(MIXIN_KEY_ENC_TAB
        .iter()
        .take(32)
        .map(|index| bytes[*index] as char)
        .collect())
}

use crate::pages::VideoPage;
use crate::queue::{CollectionSnapshot, LibraryCollection, Track};
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::{Client, RequestBuilder, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Failure {
    Restricted,
    Network,
    Http,
    Unavailable,
    Paid,
    Region,
    NoAudio,
    Disabled,
    Decode,
    Other,
}

pub(crate) fn valid_bvid(value: &str) -> bool {
    value.len() == 12 && value.starts_with("BV") && value.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn challenge(v: &Value) -> bool {
    matches!(v["code"].as_i64(), Some(-352 | -412))
        || v["message"].as_str().is_some_and(|s| {
            let text = s.to_lowercase();
            [
                "风控",
                "验证码",
                "请求过于频繁",
                "访问频繁",
                "captcha",
                "geetest",
                "请完成验证",
            ]
            .iter()
            .any(|part| text.contains(part))
        })
        || [v, &v["data"]].iter().any(|part| {
            ["v_voucher", "captcha", "geetest", "ga_data"]
                .iter()
                .any(|key| match &part[*key] {
                    Value::Null | Value::Bool(false) => false,
                    Value::String(s) => !s.trim().is_empty(),
                    Value::Object(o) => !o.is_empty(),
                    Value::Array(a) => !a.is_empty(),
                    _ => true,
                })
        })
}

pub fn http_failure(status: u16, body: &[u8]) -> Failure {
    if matches!(status, 412 | 429) || serde_json::from_slice(body).is_ok_and(|v| challenge(&v)) {
        Failure::Restricted
    } else {
        Failure::Http
    }
}

pub struct Source {
    client: Client,
    base: String,
    key: Option<(String, u64)>,
    pub(crate) alternatives: Candidates,
}

pub struct Candidates {
    pub(crate) candidates: std::collections::VecDeque<Url>,
    pub(crate) muxed: bool,
    pub(crate) probe_error: Failure,
}

impl Default for Candidates {
    fn default() -> Self {
        Self {
            candidates: Default::default(),
            muxed: false,
            probe_error: Failure::Http,
        }
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

impl Source {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            base: "https://api.bilibili.com".into(),
            key: None,
            alternatives: Candidates::default(),
        }
    }

    #[cfg(any(test, debug_assertions))]
    pub fn loopback(&mut self, port: u16) {
        self.base = format!("http://127.0.0.1:{port}");
        self.key = None;
    }

    fn get(&self, url: &str) -> RequestBuilder {
        self.client
            .get(url)
            .header("User-Agent", DESKTOP_USER_AGENT)
            .header("Referer", BILIBILI_REFERER)
            .header("Accept-Encoding", "identity")
    }

    async fn api(&self, path: &str) -> Result<Value, Failure> {
        let response = self
            .get(&format!("{}/x/{path}", self.base))
            .send()
            .await
            .map_err(|_| Failure::Network)?;
        let status = response.status().as_u16();
        if matches!(status, 412 | 429) {
            return Err(Failure::Restricted);
        }
        let body = response.bytes().await.map_err(|_| Failure::Network)?;
        let v: Value = serde_json::from_slice(&body).map_err(|_| Failure::Other)?;
        if challenge(&v) {
            return Err(Failure::Restricted);
        }
        if status != 200 {
            return Err(Failure::Other);
        }
        match v["code"].as_i64() {
            Some(0) => Ok(v),
            Some(-101) if path == "web-interface/nav" => Ok(v),
            Some(87007 | 87008) => Err(Failure::Paid),
            Some(-10403) => Err(Failure::Region),
            Some(-404 | 62002 | 62004 | 62012 | -403) if path != "web-interface/nav" => {
                Err(Failure::Unavailable)
            }
            _ => Err(Failure::Other),
        }
    }

    async fn signed(
        &mut self,
        path: &str,
        params: BTreeMap<String, String>,
    ) -> Result<Value, Failure> {
        let at = now();
        if !self.key.as_ref().is_some_and(|(_, expiry)| *expiry > at) {
            let nav = self.api("web-interface/nav").await?;
            let wbi = &nav["data"]["wbi_img"];
            let key = |name: &str| {
                key_from_url(wbi[name].as_str().ok_or(Failure::Other)?).map_err(|_| Failure::Other)
            };
            self.key = Some((
                gen_mixin_key(&(key("img_url")? + &key("sub_url")?)).map_err(|_| Failure::Other)?,
                at + 3600,
            ));
        }
        let query = sign_parameters(params, &self.key.as_ref().unwrap().0, at);
        self.api(&format!("{path}?{query}")).await
    }

    pub async fn collection(&self, bvid: &str, id: u64) -> Result<LibraryCollection, Failure> {
        let v = self
            .api(&format!("web-interface/view/detail?bvid={bvid}"))
            .await?;
        let view = &v["data"]["View"];
        let season = &view["ugc_season"];
        if season["id"].as_u64() != Some(id) {
            return Err(Failure::Other);
        }
        let uploader = view["owner"]["name"].as_str().unwrap_or_default();
        let mut items = Vec::new();
        let mut seen = HashSet::new();
        let image = |v: &Value| {
            let url = v.as_str().unwrap_or_default();
            if url.starts_with("//") {
                format!("https:{url}")
            } else {
                url.replacen("http://", "https://", 1)
            }
        };
        for section in season["sections"].as_array().ok_or(Failure::Other)? {
            for entry in section["episodes"].as_array().ok_or(Failure::Other)? {
                let bv = entry["bvid"]
                    .as_str()
                    .filter(|s| valid_bvid(s))
                    .ok_or(Failure::Other)?;
                if !seen.insert(bv.to_ascii_lowercase()) {
                    return Err(Failure::Other);
                }
                let arc = &entry["arc"];
                items.push(Track {
                    bvid: bv.into(),
                    title: entry["title"].as_str().ok_or(Failure::Other)?.into(),
                    uploader: uploader.into(),
                    duration_seconds: arc["duration"].as_u64().unwrap_or_default(),
                    thumbnail_url: image(&arc["pic"]),
                    extra: [
                        ("addedAt".into(), "".into()),
                        ("playCount".into(), arc["stat"]["view"].clone()),
                        ("pubdate".into(), arc["pubdate"].clone()),
                    ]
                    .into_iter()
                    .collect(),
                    ..Default::default()
                });
            }
        }
        if items.is_empty() || season["ep_count"].as_u64() != Some(items.len() as u64) {
            return Err(Failure::Other);
        }
        Ok(LibraryCollection {
            collection_id: id,
            anchor_bvid: bvid.into(),
            title: season["title"].as_str().ok_or(Failure::Other)?.into(),
            thumbnail_url: image(&season["cover"]),
            video_count: items.len(),
            added_at: String::new(),
            source_status: "active".into(),
            snapshot: CollectionSnapshot {
                items,
                fetched_at: now().to_string(),
                extra: Default::default(),
            },
            extra: Default::default(),
        })
    }

    pub async fn pages(
        &mut self,
        bvid: &str,
    ) -> Result<(Vec<VideoPage>, crate::queue::TrackMetadata), Failure> {
        if !valid_bvid(bvid) {
            return Err(Failure::Unavailable);
        }
        let v = self
            .signed(
                "web-interface/wbi/view",
                BTreeMap::from([("bvid".into(), bvid.into())]),
            )
            .await?;
        let data = &v["data"];
        let pages: Vec<_> = data["pages"]
            .as_array()
            .ok_or(Failure::Other)?
            .iter()
            .filter_map(|p| {
                Some(VideoPage {
                    cid: p["cid"]
                        .as_u64()
                        .filter(|n| (1..=9_007_199_254_740_991).contains(n))?,
                    page: p["page"].as_u64().filter(|n| *n > 0)?.try_into().ok()?,
                    part: p["part"].as_str().unwrap_or_default().into(),
                    duration_seconds: p["duration"]
                        .as_u64()
                        .filter(|n| *n <= u32::MAX as u64)
                        .unwrap_or_default(),
                    video_title: data["title"].as_str().map(str::to_owned),
                })
            })
            .collect();
        if pages.is_empty() {
            Err(Failure::Unavailable)
        } else {
            let text = |v: &Value| {
                v.as_str()
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_owned)
            };
            Ok((
                pages,
                crate::queue::TrackMetadata {
                    title: text(&data["title"]),
                    uploader: text(&data["owner"]["name"]),
                    thumbnail_url: text(&data["pic"]).map(|s| {
                        if s.starts_with("//") {
                            format!("https:{s}")
                        } else {
                            s.replacen("http://", "https://", 1)
                        }
                    }),
                    duration_seconds: data["duration"].as_u64(),
                },
            ))
        }
    }

    pub async fn audio(&mut self, bvid: &str, cid: u64) -> Result<String, Failure> {
        let v = self
            .signed(
                "player/wbi/playurl",
                BTreeMap::from([
                    ("bvid".into(), bvid.into()),
                    ("cid".into(), cid.to_string()),
                    ("fnval".into(), "4048".into()),
                    ("fnver".into(), "0".into()),
                    ("qn".into(), "0".into()),
                ]),
            )
            .await?;
        let data = &v["data"];
        let audio = data["dash"]["audio"].as_array().and_then(|audio| {
            [30280, 30232, 30216]
                .iter()
                .find_map(|id| audio.iter().find(|item| item["id"] == *id))
        });
        let stream = audio
            .or_else(|| data["durl"].get(0))
            .ok_or(Failure::NoAudio)?;
        let candidates = ordered_candidates(stream);
        let mut hosts = HashSet::new();
        self.alternatives = Candidates {
            muxed: audio.is_none(),
            ..Default::default()
        };
        for raw in candidates {
            let Ok(mut url) = Url::parse(raw) else {
                continue;
            };
            let Some(host) = url.host_str().map(str::to_owned) else {
                continue;
            };
            #[cfg(any(test, debug_assertions))]
            let local = self.base.starts_with("http://127.0.0.1:")
                && matches!(host.as_str(), "127.0.0.1" | "localhost");
            #[cfg(not(any(test, debug_assertions)))]
            let local = false;
            if !local {
                if !(host.ends_with(".bilivideo.com")
                    || host.ends_with(".bilivideo.cn")
                    || host == "upos-hz-mirrorakam.akamaized.net")
                {
                    continue;
                }
                if url.scheme() == "http" {
                    url.set_scheme("https").map_err(|_| Failure::Other)?;
                }
                if url.scheme() != "https" {
                    continue;
                }
            }
            if hosts.insert(host) {
                self.alternatives.candidates.push_back(url);
            }
        }
        if self.alternatives.candidates.is_empty() {
            return Err(Failure::Other);
        }
        self.next_candidate().await
    }

    // 探测成功后，解码器的正式请求仍可能收到 HTTP 错误。续用余下候选，不再碰失败主机。
    pub async fn next_candidate(&mut self) -> Result<String, Failure> {
        while let Some(url) = self.alternatives.candidates.pop_front() {
            match self.probe(url.as_str(), self.alternatives.muxed).await {
                Ok(()) => return Ok(url.into()),
                Err(Failure::Restricted) => return Err(Failure::Restricted),
                Err(Failure::Network) => self.alternatives.probe_error = Failure::Network,
                Err(e) => {
                    if self.alternatives.probe_error == Failure::Http {
                        self.alternatives.probe_error = e;
                    }
                }
            }
        }
        Err(self.alternatives.probe_error)
    }

    async fn probe(&self, url: &str, muxed: bool) -> Result<(), Failure> {
        let mut response = self
            .get(url)
            .header("Range", "bytes=0-4095")
            .send()
            .await
            .map_err(|_| Failure::Network)?;
        let status = response.status().as_u16();
        if matches!(status, 412 | 429) {
            return Err(Failure::Restricted);
        }
        // 有些主机会忽略 Range，取够一段就断开，避免把整首歌读进内存。
        let mut head = Vec::new();
        while head.len() < 4096 {
            match response.chunk().await.map_err(|_| Failure::Network)? {
                Some(chunk) => head.extend_from_slice(&chunk[..chunk.len().min(4096 - head.len())]),
                None => break,
            }
        }
        let failure = http_failure(status, &head);
        if failure == Failure::Restricted || !matches!(status, 200 | 206) {
            return Err(failure);
        }
        if muxed && head.get(4..8) != Some(b"ftyp") {
            return Err(Failure::NoAudio);
        }
        if head.is_empty() || serde_json::from_slice::<Value>(&head).is_ok() {
            return Err(Failure::Other);
        }
        Ok(())
    }
}

fn ordered_candidates(stream: &Value) -> Vec<&str> {
    let mut urls: Vec<_> = ["baseUrl", "base_url", "url", "backupUrl", "backup_url"]
        .into_iter()
        .flat_map(|key| {
            let field = &stream[key];
            field.as_str().into_iter().chain(
                field
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str),
            )
        })
        .collect();
    urls.sort_by_key(|url| {
        Url::parse(url).is_ok_and(|u| u.host_str().is_some_and(|h| h.contains("mcdn.")))
    });
    urls
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    #[test]
    fn challenge_ignores_titles_and_descriptions() {
        for value in [
            json!({"code":-352}),
            json!({"data":{"v_voucher":"test"}}),
            json!({"message":"请完成验证"}),
        ] {
            assert_eq!(
                http_failure(403, value.to_string().as_bytes()),
                Failure::Restricted
            );
        }
        assert!(!challenge(
            &json!({"code":-509,"data":{"message":"验证码","episodes":[{"code":-352,"v_voucher":"x"}]}})
        ));
        assert!(challenge(&json!({"code":0,"geetest":{"challenge":"x"}})));
        assert_eq!(http_failure(412, b""), Failure::Restricted);
        let v =
            json!({"code":0,"data":{"title":"风控 验证码","desc":"-352 captcha","v_voucher":""}});
        assert_eq!(http_failure(403, v.to_string().as_bytes()), Failure::Http);
    }

    #[tokio::test]
    async fn muxed_mp4_only_and_mcdn_last() {
        let streams = json!({"url":"https://a.mcdn.bilivideo.cn/slow","backup_url":["https://fast.bilivideo.com/first"]});
        assert!(ordered_candidates(&streams)[0].ends_with("/first"));
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let mut source = Source::new(Client::builder().no_proxy().build().unwrap());
        source.loopback(port);
        source.key = Some(("test".into(), u64::MAX));
        let server = std::thread::spawn(move || {
            for data in ["FLV invalid", "0000ftypisom", r#"{"code":-352}"#] {
                let response=json!({"code":0,"data":{"durl":[{"url":format!("http://127.0.0.1:{port}/audio")}]}}).to_string();
                for body in [response.as_str(), data] {
                    let (mut socket, _) = server.accept().unwrap();
                    assert!(socket.read(&mut [0; 2048]).unwrap() > 0);
                    write!(
                        socket,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .unwrap();
                }
            }
        });
        let bv = "BV1234567890";
        assert_eq!(source.audio(bv, 1).await, Err(Failure::NoAudio));
        assert!(source.audio(bv, 1).await.unwrap().ends_with("/audio"));
        assert_eq!(source.audio(bv, 1).await, Err(Failure::Restricted));
        server.join().unwrap();
    }

    #[tokio::test]
    async fn guest_pages_and_sequential_probes() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let mut source = Source::new(Client::builder().no_proxy().build().unwrap());
        source.loopback(port);
        let task = std::thread::spawn(move || {
            let key = "0123456789abcdef0123456789abcdef.png";
            for (path,status,body) in [
                ("/x/web-interface/nav",200,json!({"code":-101,"data":{"wbi_img":{"img_url":key,"sub_url":key}}}).to_string()),
                ("/x/web-interface/wbi/view?",200,json!({"code":0,"data":{"title":"风控","pages":[{"cid":12,"page":1}]}}).to_string()),
                ("/x/player/wbi/playurl?",200,json!({"code":0,"data":{"dash":{"audio":[{"id":30280,"baseUrl":format!("http://127.0.0.1:{port}/first"),"backup_url":[format!("http://127.0.0.1:{port}/skip"),format!("http://localhost:{port}/ok")]}]}}}).to_string()),
                ("/first",403,"denied".into()),("/ok",206,"audio".into())
            ] {
                let (mut connection,_)=server.accept().unwrap();
                let mut bytes=[0;4096];
                let n=connection.read(&mut bytes).unwrap();
                let request=String::from_utf8_lossy(&bytes[..n]);
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(!request.to_lowercase().contains("cookie:"));
                if path.ends_with('?'){assert!(request.contains("w_rid="));}
                write!(connection,"HTTP/1.1 {status} test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        let bv = "BV1234567890";
        let (pages, metadata) = source.pages(bv).await.unwrap();
        assert_eq!(pages[0].cid, 12);
        assert_eq!(metadata.title.as_deref(), Some("风控"));
        assert!(source.audio(bv, 12).await.unwrap().ends_with("/ok"));
        task.join().unwrap();
    }
}
