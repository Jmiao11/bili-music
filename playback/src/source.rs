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

pub fn should_refresh_wbi(code: i64, message: &str, has_v_voucher: bool) -> bool {
    if code != 0 {
        message.to_ascii_lowercase().contains("wbi") || message.contains("签名")
    } else {
        has_v_voucher
    }
}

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

pub const HIRES_AUDIO_ID: i64 = 30251;
/// 杜比全景声和杜比音频，编码都是 E-AC-3。
pub const DOLBY_AUDIO_IDS: [i64; 2] = [30250, 30255];
pub const PLAYABLE_AUDIO_IDS: [i64; 6] = [HIRES_AUDIO_ID, 30250, 30255, 30280, 30232, 30216];
pub const AAC_AUDIO_IDS: [i64; 3] = [30280, 30232, 30216];

/// 高规格音轨的类别。只有带登录态才拿得到，缓存随账号清理。
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Premium {
    HiRes,
    Dolby,
}

impl Premium {
    pub fn of(id: i64) -> Option<Self> {
        match id {
            HIRES_AUDIO_ID => Some(Self::HiRes),
            id if DOLBY_AUDIO_IDS.contains(&id) => Some(Self::Dolby),
            _ => None,
        }
    }
}

/// 本次取流允许选哪些高规格音轨。没有登录态时都不允许。
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Allowed {
    pub hires: bool,
    pub dolby: bool,
}

impl Allowed {
    pub fn includes(self, id: i64) -> bool {
        match Premium::of(id) {
            Some(Premium::HiRes) => self.hires,
            Some(Premium::Dolby) => self.dolby,
            None => true,
        }
    }
}

/// 接口标称码率，单位 kbps。缺失或离谱的值不采用。
pub fn kbps(bandwidth: u64) -> Option<u32> {
    let value = bandwidth.saturating_add(500) / 1000;
    (8..=20_000).contains(&value).then_some(value as u32)
}

/// 各音轨的编码要和档位对得上，否则界面标注和解码判断都会错。
pub fn codec_matches(id: i64, codecs: Option<&str>) -> bool {
    let codecs = codecs.unwrap_or_default().to_ascii_lowercase();
    match Premium::of(id) {
        Some(Premium::HiRes) => codecs == "flac",
        Some(Premium::Dolby) => codecs == "ec-3",
        None => codecs.is_empty() || codecs.starts_with("mp4a"),
    }
}

#[derive(Clone, Copy, Debug, Default, serde::Serialize, Deserialize, Eq, PartialEq)]
pub enum AudioQuality {
    #[default]
    #[serde(rename = "highest")]
    Highest,
    #[serde(rename = "hires")]
    HiRes,
    #[serde(rename = "dolby")]
    Dolby,
    #[serde(rename = "192k")]
    Aac192,
    #[serde(rename = "132k")]
    Aac132,
    #[serde(rename = "64k")]
    Aac64,
}

impl AudioQuality {
    pub fn candidates(self) -> [i64; 3] {
        match self {
            Self::Highest | Self::HiRes | Self::Dolby | Self::Aac192 => AAC_AUDIO_IDS,
            Self::Aac132 => [30232, 30216, 30280],
            Self::Aac64 => [30216, 30232, 30280],
        }
    }

    /// 需要带登录态去取高规格音轨的档位。
    pub fn wants_premium(self) -> bool {
        matches!(self, Self::Highest | Self::HiRes | Self::Dolby)
    }

    /// 这一档会优先选哪些高规格音轨。
    pub fn premium(self) -> &'static [Premium] {
        match self {
            Self::Highest => &[Premium::HiRes, Premium::Dolby],
            Self::HiRes => &[Premium::HiRes],
            Self::Dolby => &[Premium::Dolby],
            _ => &[],
        }
    }

    /// 选轨顺序。无损排在杜比前面：杜比是有损编码，只有主动选它时才优先。
    pub fn candidates_for(self, allowed: Allowed) -> Vec<i64> {
        let mut ids = Vec::new();
        if self.wants_premium() {
            ids.push(HIRES_AUDIO_ID);
            let at = if self == Self::Dolby { 0 } else { 1 };
            ids.splice(at..at, DOLBY_AUDIO_IDS);
            ids.retain(|id| allowed.includes(*id));
        }
        ids.extend(self.candidates());
        ids
    }

    /// 续播和恢复时沿用正在播放的那条音轨。
    pub fn of_track(id: i64) -> Option<Self> {
        Some(match id {
            HIRES_AUDIO_ID => Self::HiRes,
            30250 | 30255 => Self::Dolby,
            30280 => Self::Aac192,
            30232 => Self::Aac132,
            30216 => Self::Aac64,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Highest => "highest",
            Self::HiRes => "hires",
            Self::Dolby => "dolby",
            Self::Aac192 => "192k",
            Self::Aac132 => "132k",
            Self::Aac64 => "64k",
        }
    }
}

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
    CacheFile,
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
    pub expired: bool,
}

// B 站用 0 表示未测量。只衰减，不需要用 measured_tp 计算放大余量。
pub fn measured_lufs(volume: &Value) -> Option<f64> {
    volume["measured_i"]
        .as_f64()
        .filter(|lufs| (-70.0..0.0).contains(lufs))
}

pub struct Candidates {
    pub measured_lufs: Option<f64>,
    pub cache_key: Option<String>,
    pub audio_id: Option<i64>,
    pub available_audio_ids: Vec<i64>,
    /// 音轨 ID → 标称码率（kbps），只含接口给出的值。
    pub audio_bitrates: BTreeMap<i64, u32>,
    pub(crate) candidates: std::collections::VecDeque<Url>,
    pub(crate) muxed: bool,
    pub(crate) probe_error: Failure,
}

impl Default for Candidates {
    fn default() -> Self {
        Self {
            measured_lufs: None,
            cache_key: None,
            candidates: Default::default(),
            audio_id: None,
            available_audio_ids: vec![],
            audio_bitrates: BTreeMap::new(),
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
            expired: false,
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

    async fn api(&self, path: &str, cookie: Option<&str>) -> Result<Value, Failure> {
        let mut request = self.get(&format!("{}/x/{path}", self.base));
        if let Some(value) = cookie {
            request = request.header(reqwest::header::COOKIE, value);
        }
        let response = request.send().await.map_err(|_| Failure::Network)?;
        let status = response.status().as_u16();
        if matches!(status, 412 | 429) {
            return Err(Failure::Restricted);
        }
        if (500..600).contains(&status) {
            return Err(Failure::Network);
        }
        let body = response.bytes().await.map_err(|_| Failure::Network)?;
        let v: Value = serde_json::from_slice(&body).map_err(|_| Failure::Network)?;
        if challenge(&v) {
            return Err(Failure::Restricted);
        }
        if status != 200 {
            return Err(Failure::Other);
        }
        Ok(v)
    }

    fn checked(v: Value, path: &str, authenticated: bool) -> Result<Value, Failure> {
        match v["code"].as_i64() {
            Some(0) => Ok(v),
            Some(-101) if path == "web-interface/nav" || authenticated => Ok(v),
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
        cookie: Option<&str>,
    ) -> Result<Value, Failure> {
        for _ in 0..2 {
            let at = now();
            if !self.key.as_ref().is_some_and(|(_, expiry)| *expiry > at) {
                let path = "web-interface/nav";
                let nav = Self::checked(self.api(path, None).await?, path, false)?;
                let wbi = &nav["data"]["wbi_img"];
                let key = |name: &str| {
                    key_from_url(wbi[name].as_str().ok_or(Failure::Other)?)
                        .map_err(|_| Failure::Other)
                };
                self.key = Some((
                    gen_mixin_key(&(key("img_url")? + &key("sub_url")?))
                        .map_err(|_| Failure::Other)?,
                    at + 3600,
                ));
            }
            let query = sign_parameters(params.clone(), &self.key.as_ref().unwrap().0, at);
            let v = self.api(&format!("{path}?{query}"), cookie).await?;
            if !v["code"].as_i64().is_some_and(|code| {
                should_refresh_wbi(code, v["message"].as_str().unwrap_or_default(), false)
            }) {
                return Self::checked(v, path, cookie.is_some());
            }
            self.key = None;
        }
        Err(Failure::Network)
    }

    pub async fn collection(&self, bvid: &str, id: u64) -> Result<LibraryCollection, Failure> {
        let path = format!("web-interface/view/detail?bvid={bvid}");
        let v = Self::checked(self.api(&path, None).await?, &path, false)?;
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
                None,
            )
            .await?;
        let data = &v["data"];
        let rows = data["pages"].as_array().ok_or(Failure::Other)?;
        let pages: Vec<_> = rows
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
        let mut cids = HashSet::new();
        if pages.len() != rows.len()
            || data["videos"]
                .as_u64()
                .is_some_and(|n| n != pages.len() as u64)
            || pages.iter().any(|p| !cids.insert(p.cid))
        {
            Err(Failure::Other)
        } else if pages.is_empty() {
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

    pub async fn audio(
        &mut self,
        bvid: &str,
        cid: u64,
        quality: AudioQuality,
        cookie: Option<&str>,
        allowed: Allowed,
    ) -> Result<String, Failure> {
        let mut cookie = cookie.filter(|_| {
            !self.expired && quality.wants_premium() && (allowed.hires || allowed.dolby)
        });
        let mut params = BTreeMap::from([
            ("bvid".into(), bvid.into()),
            ("cid".into(), cid.to_string()),
            ("fnval".into(), "4048".into()),
            ("fnver".into(), "0".into()),
            ("qn".into(), "0".into()),
            // 不带它接口就不返回 volume。
            ("voice_balance".into(), "1".into()),
        ]);
        if cookie.is_some() {
            params.insert("fourk".into(), "1".into());
        }
        let mut v = self
            .signed("player/wbi/playurl", params.clone(), cookie)
            .await?;
        // api 已先判风控。只有明确失效才换游客，直到账号变更都不再带旧凭据。
        if cookie.is_some() && v["code"] == -101 {
            self.expired = true;
            cookie = None;
            params.remove("fourk");
            v = self.signed("player/wbi/playurl", params, None).await?;
        }
        let data = &v["data"];
        let dash = &data["dash"];
        let premium = cookie.is_some().then(|| {
            std::iter::once(&dash["flac"]["audio"])
                .chain(dash["dolby"]["audio"].as_array().into_iter().flatten())
        });
        let streams: Vec<_> = premium
            .into_iter()
            .flatten()
            .chain(
                dash["audio"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|t| AAC_AUDIO_IDS.iter().any(|id| t["id"] == *id)),
            )
            .collect();
        let tracks: Vec<(i64, &Value)> = PLAYABLE_AUDIO_IDS
            .into_iter()
            .filter_map(|id| {
                let track = streams.iter().find(|t| {
                    t["id"] == id
                        && codec_matches(id, t["codecs"].as_str())
                        && !ordered_candidates(t).is_empty()
                })?;
                Some((id, *track))
            })
            .collect();
        let allowed = if cookie.is_some() {
            allowed
        } else {
            Allowed::default()
        };
        let mut choices: Vec<_> = quality
            .candidates_for(allowed)
            .into_iter()
            .filter_map(|id| tracks.iter().find(|(key, _)| *key == id))
            .map(|(id, track)| (Some(*id), *track))
            .collect();
        if choices.is_empty() {
            choices.extend(data["durl"].get(0).map(|stream| (None, stream)));
        }
        let mut result = Err(Failure::NoAudio);
        for (id, stream) in choices {
            self.alternatives = Candidates {
                measured_lufs: measured_lufs(&data["volume"]),
                audio_id: id,
                available_audio_ids: tracks.iter().map(|(id, _)| *id).collect(),
                audio_bitrates: tracks
                    .iter()
                    .filter_map(|(id, track)| Some((*id, kbps(track["bandwidth"].as_u64()?)?)))
                    .collect(),
                muxed: id.is_none(),
                ..Default::default()
            };
            result = self.open(stream).await;
            // 高规格音轨的地址失效时改用下一条；断网和受限换音轨也没用。
            if !id.is_some_and(|id| Premium::of(id).is_some())
                || matches!(result, Ok(_) | Err(Failure::Network | Failure::Restricted))
            {
                break;
            }
        }
        result
    }

    async fn open(&mut self, stream: &Value) -> Result<String, Failure> {
        let mut hosts = HashSet::new();
        for raw in ordered_candidates(stream) {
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

    const ALL: Allowed = Allowed {
        hires: true,
        dolby: true,
    };

    #[test]
    fn candidates_put_lossless_first_and_dolby_only_when_chosen() {
        let hires = Allowed {
            hires: true,
            dolby: false,
        };
        let none = Allowed::default();
        for (quality, allowed, expected) in [
            (AudioQuality::Highest, ALL, &PLAYABLE_AUDIO_IDS[..]),
            (AudioQuality::HiRes, ALL, &PLAYABLE_AUDIO_IDS),
            (
                AudioQuality::Dolby,
                ALL,
                &[30250, 30255, 30251, 30280, 30232, 30216],
            ),
            (AudioQuality::Highest, hires, &[30251, 30280, 30232, 30216]),
            (AudioQuality::Dolby, hires, &[30251, 30280, 30232, 30216]),
            (AudioQuality::Dolby, none, &AAC_AUDIO_IDS),
            (AudioQuality::Aac192, ALL, &AAC_AUDIO_IDS),
            (AudioQuality::Aac64, ALL, &[30216, 30232, 30280]),
        ] {
            assert_eq!(quality.candidates_for(allowed), expected, "{quality:?}");
        }
        for (bps, expected) in [(0, None), (319_200, Some(319)), (u64::MAX, None)] {
            assert_eq!(kbps(bps), expected);
        }
    }

    // 杜比地址失效时换下一条音轨，游客响应里没有它。
    #[tokio::test]
    async fn dead_dolby_address_falls_back_and_bitrates_come_from_the_response() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut source = Source::new(Client::builder().no_proxy().build().unwrap());
        source.loopback(port);
        source.key = Some(("k".into(), u64::MAX));
        let task = std::thread::spawn(move || {
            let track = |id, codec, bandwidth| json!({"id":id,"codecs":codec,"bandwidth":bandwidth,"baseUrl":format!("http://127.0.0.1:{port}/{id}")});
            let data = json!({"code":0,"data":{"volume":{"measured_i":-18},"dash":{
                "audio":[track(30280,"mp4a.40.2",329_400)],
                "flac":{"display":false,"audio":null},
                "dolby":{"type":2,"audio":[track(30250,"ec-3",640_000)]}
            }}})
            .to_string();
            for (path, status, body) in [
                ("/x/player/wbi/playurl?", 200, data.as_str()),
                ("/30250", 404, "gone"),
                ("/30280", 206, "audio"),
            ] {
                let (mut socket, _) = listener.accept().unwrap();
                let mut bytes = [0; 4096];
                let n = socket.read(&mut bytes).unwrap();
                let request = String::from_utf8_lossy(&bytes[..n]);
                assert!(request.starts_with(&format!("GET {path}")), "{request}");
                assert_eq!(request.contains("voice_balance=1"), path.ends_with('?'));
                write!(
                    socket,
                    "HTTP/1.1 {status} t\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        let url = source
            .audio(
                "BV1234567890",
                1,
                AudioQuality::Dolby,
                Some("SESSDATA=synthetic"),
                ALL,
            )
            .await
            .unwrap();
        task.join().unwrap();
        assert!(url.ends_with("/30280"));
        let got = &source.alternatives;
        assert_eq!(got.audio_id, Some(30280));
        assert_eq!(got.available_audio_ids, [30250, 30280]);
        assert_eq!(
            got.audio_bitrates,
            BTreeMap::from([(30250, 640), (30280, 329)])
        );
        assert_eq!(got.measured_lufs, Some(-18.0));
    }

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
        assert_eq!(
            source.audio(bv, 1, AudioQuality::Highest, None, ALL).await,
            Err(Failure::NoAudio)
        );
        assert!(source
            .audio(bv, 1, AudioQuality::Highest, None, ALL)
            .await
            .unwrap()
            .ends_with("/audio"));
        assert_eq!(
            source.audio(bv, 1, AudioQuality::Highest, None, ALL).await,
            Err(Failure::Restricted)
        );
        server.join().unwrap();
    }

    #[tokio::test]
    async fn only_hires_playurl_receives_credentials_and_only_expiry_falls_back() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut source = Source::new(Client::builder().no_proxy().build().unwrap());
        source.loopback(port);
        let task = std::thread::spawn(move || {
            let key = "0123456789abcdef0123456789abcdef.png";
            let nav =
                json!({"code":-101,"data":{"wbi_img":{"img_url":key,"sub_url":key}}}).to_string();
            let track = |id, codec| json!({"id":id, "codecs":codec,"baseUrl":format!("http://127.0.0.1:{port}/{id}")});
            let data = json!({"code":0,"data":{"volume":{"measured_i":-8.5,"measured_tp":-0.3},"dash":{
                "audio":[track(30280,"mp4a"), track(30232,"bad"), track(30216,"mp4a.40.2"), track(30250,"ec-3")],
                "flac":{"audio":track(30251,"fLaC")}
            }}}).to_string();
            let api = "/x/player/wbi/playurl?";
            for (path, auth, body) in [
                ("/x/web-interface/nav", false, nav.as_str()),
                (api, true, data.as_str()),
                ("/30251", false, "audio"),
                (api, false, &data),
                ("/30216", false, "audio"),
                (
                    api,
                    true,
                    r#"{"code":-101,"data":{"v_voucher":"challenge"}}"#,
                ),
                (api, true, r#"{"code":-101}"#),
                (api, false, &data),
                ("/30280", false, "audio"),
                (api, false, &data),
                ("/30280", false, "audio"),
            ] {
                let (mut socket, _) = listener.accept().unwrap();
                let mut bytes = [0; 4096];
                let n = socket.read(&mut bytes).unwrap();
                let request = String::from_utf8_lossy(&bytes[..n]).to_lowercase();
                assert!(request.starts_with(&format!("get {path}")));
                assert_eq!(request.contains("cookie:"), auth);
                assert_eq!(request.contains("fourk=1"), auth);
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        let bv = "BV1234567890";
        let auth = Some("SESSDATA=synthetic");
        source
            .audio(bv, 1, AudioQuality::Highest, auth, ALL)
            .await
            .unwrap();
        assert_eq!(source.alternatives.audio_id, Some(HIRES_AUDIO_ID));
        assert_eq!(source.alternatives.measured_lufs, Some(-8.5));
        assert_eq!(
            source.alternatives.available_audio_ids,
            [30251, 30280, 30216]
        );
        source
            .audio(bv, 1, AudioQuality::Aac132, auth, ALL)
            .await
            .unwrap();
        assert_eq!(source.alternatives.audio_id, Some(30216));
        assert_eq!(source.alternatives.available_audio_ids, [30280, 30216]);
        assert_eq!(
            source.audio(bv, 1, AudioQuality::HiRes, auth, ALL).await,
            Err(Failure::Restricted)
        );
        assert!(!source.expired);
        for _ in 0..2 {
            source
                .audio(bv, 1, AudioQuality::HiRes, auth, ALL)
                .await
                .unwrap();
            assert!(source.expired);
            assert_eq!(source.alternatives.audio_id, Some(30280));
        }
        task.join().unwrap();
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
        assert!(source
            .audio(bv, 12, AudioQuality::Highest, None, ALL)
            .await
            .unwrap()
            .ends_with("/ok"));
        task.join().unwrap();
    }
    fn serve(replies: Vec<(u16, String)>) -> (Source, std::thread::JoinHandle<usize>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut source = Source::new(Client::builder().no_proxy().build().unwrap());
        source.loopback(listener.local_addr().unwrap().port());
        listener.set_nonblocking(true).unwrap();
        let task = std::thread::spawn(move || {
            let mut served = 0;
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            for (status, body) in replies {
                let mut socket = loop {
                    match listener.accept() {
                        Ok((socket, _)) => break socket,
                        Err(_) if std::time::Instant::now() > deadline => return served,
                        Err(_) => std::thread::sleep(std::time::Duration::from_millis(5)),
                    }
                };
                socket.set_nonblocking(false).unwrap();
                let _ = socket.read(&mut [0; 4096]).unwrap();
                write!(
                    socket,
                    "HTTP/1.1 {status} t\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
                served += 1;
            }
            served
        });
        (source, task)
    }
    fn nav() -> String {
        let key = "0123456789abcdef0123456789abcdef.png";
        json!({"code":-101,"data":{"wbi_img":{"img_url":key,"sub_url":key}}}).to_string()
    }
    fn view(pages: serde_json::Value) -> String {
        json!({"code":0,"data":{"title":"t","pages":pages}}).to_string()
    }
    #[tokio::test]
    async fn expired_wbi_key_is_refreshed_not_marked_unavailable() {
        let (mut source, task) = serve(vec![
            (
                200,
                json!({"code":-403,"message":"wbi expired"}).to_string(),
            ),
            (200, nav()),
            (200, view(json!([{"cid":12,"page":1}]))),
        ]);
        source.key = Some(("stale".into(), u64::MAX));
        let result = source.pages("BV1234567890").await.map(|(p, _)| p[0].cid);
        assert_eq!((result, task.join().unwrap()), (Ok(12), 3));
    }
    #[tokio::test]
    async fn page_numbers_with_a_gap_still_play() {
        let (mut source, _task) = serve(vec![(
            200,
            view(json!([{"cid":12,"page":1},{"cid":13,"page":3}])),
        )]);
        source.key = Some(("k".into(), u64::MAX));
        assert_eq!(
            source
                .pages("BV1234567890")
                .await
                .map(|(p, _)| p.iter().map(|p| (p.cid, p.page)).collect::<Vec<_>>()),
            Ok(vec![(12, 1), (13, 3)])
        );
    }
    #[tokio::test]
    async fn server_error_counts_as_environment() {
        for status in [200, 500, 502, 503, 504] {
            let (mut source, _task) = serve(vec![(status, "bad gateway".into())]);
            source.key = Some(("k".into(), u64::MAX));
            assert_eq!(
                source.pages("BV1234567890").await.map(|_| ()),
                Err(Failure::Network),
                "{status}"
            );
        }
    }

    #[tokio::test]
    async fn repeated_signature_failure_keeps_the_track_and_stops_after_one_refresh() {
        let rejection = json!({"code":-403,"message":"签名失效"}).to_string();
        let (mut source, task) = serve(vec![
            (200, rejection.clone()),
            (200, nav()),
            (200, rejection),
        ]);
        source.key = Some(("stale".into(), u64::MAX));
        assert_eq!(
            source
                .audio("BV1234567890", 12, AudioQuality::Highest, None, ALL)
                .await,
            Err(Failure::Network)
        );
        assert_eq!(task.join().unwrap(), 3);
    }
}
