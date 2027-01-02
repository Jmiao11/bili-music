// LRCLIB client, get, get_by_id and search adapted from LRCGET 58eba220.
// Copyright (c) 2023 tranxuanthang, MIT. See LRCGET-LICENSE.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::Value;
use std::sync::{Arc, LazyLock, Mutex};
use tokio::time::Instant;

const LRCLIB: &str = "https://lrclib.net/api";
const QQ_MUSIC: &str = "https://u.y.qq.com/cgi-bin/musicu.fcg";
/// 上面的接口搜索快，但连着查十来次会限流。这个慢一些，不容易限流，返回的曲目信息相同。
const QQ_SEARCH_SLOW: &str = "https://c.y.qq.com/soso/fcgi-bin/client_search_cp";
/// 落月 API，QQ 音乐数据的第三方转发，歌曲编号相同。多出逐字时间，但不一定连得上。
const VKEYS: &str = "https://api.vkeys.cn/v2/music/tencent";
/// 直连已经拿到歌词时，最多等落月这么久。
const VKEYS_PATIENCE: Duration = Duration::from_secs(1);
/// 落月连不上或受限时，隔这么久再试。
const VKEYS_REST: Duration = Duration::from_secs(1800);
const NETEASE: &str = "https://music.163.com/api";
const AGENT: &str = concat!(
    "Bili Music v",
    env!("CARGO_PKG_VERSION"),
    " (https://github.com/Jmiao11/bili-music)"
);
const INTERVAL: Duration = Duration::from_millis(1100);
const TIMEOUT: Duration = Duration::from_secs(8);
/// 闲了一阵之后可以连着发的请求数：一次搜索加两次取歌词。
const BURST: u32 = 3;
/// 每个服务各自的配额。先占名额再等，慢请求不挡后面的。
static PACE: [Mutex<Pace>; 4] = [const { Mutex::new(Pace(None)) }; 4];
#[derive(Clone, Copy)]
enum Host {
    Qq,
    Vkeys,
    Lrclib,
    Netease,
}
/// 按 INTERVAL 均匀发完已有请求的时刻。最多提前 BURST - 1 个间隔，所以长期平均频率不变。
struct Pace(Option<Instant>);
impl Pace {
    /// 占一个名额，返回可以发出的时刻。
    fn take(&mut self, now: Instant) -> Instant {
        let due = self.0.map_or(now, |due| due.max(now));
        self.0 = Some(due + INTERVAL);
        due.checked_sub(INTERVAL * (BURST - 1))
            .map_or(now, |at| at.max(now))
    }
    /// 占了名额却没有发出，退回去。
    fn refund(&mut self) {
        self.0 = self.0.and_then(|due| due.checked_sub(INTERVAL));
    }
    /// 来源说太频繁了：用掉全部名额，之后只能一个一个来。
    fn exhaust(&mut self, now: Instant) {
        let full = now + INTERVAL * BURST;
        self.0 = Some(self.0.map_or(full, |due| due.max(full)));
    }
}
type Flights = HashMap<String, Arc<tokio::sync::Mutex<()>>>;
static FLIGHTS: LazyLock<Mutex<Flights>> = LazyLock::new(Default::default);
/// 同一个查询正在进行时排在它后面，等它写好缓存直接用，不重复请求。
fn flight(key: &str) -> Result<Arc<tokio::sync::Mutex<()>>, String> {
    let mut flights = FLIGHTS.lock().map_err(|_| "歌词缓存锁异常")?;
    flights.retain(|_, gate| Arc::strong_count(gate) > 1);
    Ok(flights.entry(key.to_owned()).or_default().clone())
}
struct SearchEntry {
    expires: i64,
    rows: Vec<Candidate>,
}
static SEARCH: LazyLock<Mutex<HashMap<String, SearchEntry>>> = LazyLock::new(Default::default);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// QQ 音乐。名字沿用最早的转发服务，已存的绑定和设置都用它。
    Vkeys,
    Lrclib,
    Netease,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrackSummary {
    id: i64,
    track_name: Option<String>,
    artist_name: Option<String>,
    duration: Option<f64>,
    #[serde(default)]
    instrumental: bool,
    has_synced_lyrics: bool,
    has_plain_lyrics: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawResponse {
    id: i64,
    track_name: Option<String>,
    artist_name: Option<String>,
    duration: Option<f64>,
    instrumental: bool,
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
}

impl TrackSummary {
    fn candidate(self) -> Result<Candidate, String> {
        if self.id <= 0 {
            return Err("LRCLIB 编号无效".into());
        }
        Ok(Candidate {
            instrumental: self.instrumental,
            song_id: format!("lrclib-{}", self.id),
            name: self
                .track_name
                .filter(|s| !s.trim().is_empty())
                .ok_or("LRCLIB 缺少曲名")?,
            singer: self.artist_name.unwrap_or_default(),
            duration: self.duration.unwrap_or_default().round() as i64,
        })
    }
}

pub(crate) fn blocked(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(blocked),
        Value::Object(map) => map.iter().any(|(key, v)| match key.as_str() {
            "code" => {
                matches!(v.as_i64(), Some(-412 | -352 | 412 | 429))
                    || matches!(v.as_str(), Some("-412" | "-352" | "412" | "429"))
            }
            "need_captcha" => v == true,
            "v_voucher" | "captcha" => !v.is_null() && v != "" && v != false,
            "message" | "msg" | "error" => {
                blocked(v)
                    || v.as_str().is_some_and(|s| {
                        s.contains("验证码") || s.to_lowercase().contains("captcha")
                    })
            }
            _ => blocked(v),
        }),
        _ => false,
    }
}

const BLOCKED: &str = "歌词服务拒绝请求";

pub(super) fn is_blocked(error: &str) -> bool {
    error.starts_with(BLOCKED)
}

pub(super) fn is_retryable(error: &str) -> bool {
    matches!(
        error,
        "歌词服务请求超时" | "歌词服务请求失败" | "歌词服务响应读取失败"
    ) || error.starts_with("歌词服务 HTTP 5")
}

#[cfg(test)]
thread_local! {static TEST_VKEYS:std::cell::Cell<bool>=const{std::cell::Cell::new(false)};}
#[cfg(test)]
thread_local! {static TEST_SERVER:std::cell::RefCell<Option<std::net::SocketAddr>>=const{std::cell::RefCell::new(None)};}

async fn request(
    host: Host,
    url: &str,
    params: &[(&str, &str)],
    generation: Option<u64>,
) -> Result<Option<Value>, String> {
    let mut url = reqwest::Url::parse(url).map_err(|_| "歌词来源地址无效")?;
    #[cfg(test)]
    {
        let address = TEST_SERVER.with(|server| {
            server
                .borrow()
                .expect("lyrics tests require a loopback server")
        });
        url = reqwest::Url::parse(&format!("http://{address}{}", url.path())).unwrap();
    }
    if !params.is_empty() {
        url.query_pairs_mut().extend_pairs(params);
    }
    let pace = || PACE[host as usize].lock().map_err(|_| "歌词限速锁异常");
    check_current(generation)?;
    let at = pace()?.take(Instant::now());
    tokio::time::sleep_until(at).await;
    if let Err(expired) = check_current(generation) {
        pace()?.refund();
        return Err(expired);
    }
    let result = send(url).await;
    if result.as_ref().is_err_and(|error| is_blocked(error)) {
        pace()?.exhaust(Instant::now());
    }
    result
}

async fn send(url: reqwest::Url) -> Result<Option<Value>, String> {
    static CLIENT: tokio::sync::OnceCell<reqwest::Client> = tokio::sync::OnceCell::const_new();
    let client = CLIENT
        .get_or_try_init(|| async {
            crate::http::client_builder()
                .user_agent(AGENT)
                .timeout(TIMEOUT)
                // 一首歌往往超过默认的 90 秒，连接留久一点，下一首不用重新握手。
                .pool_idle_timeout(Duration::from_secs(600))
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .build()
                .map_err(|_| "无法初始化歌词客户端")
        })
        .await?;
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "歌词服务请求超时"
            } else {
                "歌词服务请求失败"
            }
        })?;
    let status = response.status();
    if matches!(status.as_u16(), 412 | 429) {
        return Err(format!("{BLOCKED}（HTTP {status}）"));
    }
    let bytes = response.bytes().await.map_err(|_| {
        if status.is_client_error() {
            format!("歌词服务 HTTP {status}")
        } else {
            "歌词服务响应读取失败".to_owned()
        }
    })?;
    let value = serde_json::from_slice::<Value>(&bytes);
    if value.as_ref().map_or_else(
        |_| {
            let text = String::from_utf8_lossy(&bytes);
            text.contains("验证码") || text.to_ascii_lowercase().contains("captcha")
        },
        blocked,
    ) {
        return Err(BLOCKED.into());
    }
    if !status.is_success() && status.as_u16() != 404 {
        return Err(format!("歌词服务 HTTP {status}"));
    }
    let value = value.map_err(|_| "歌词服务响应格式错误")?;
    if status.as_u16() == 404 || value["code"] == 404 {
        if matches!(value["name"].as_str(), Some("TrackNotFound" | "NotFound"))
            || value["code"] == 404 && value["message"] == "not found"
        {
            return Ok(None);
        }
        return Err("歌词服务未找到接口".into());
    }
    Ok(Some(value))
}

fn decode<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|_| "歌词数据格式错误".into())
}

static VKEYS_DOWN_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

fn vkeys_up() -> bool {
    #[cfg(test)]
    if !TEST_VKEYS.get() {
        return false;
    }
    VKEYS_DOWN_UNTIL
        .lock()
        .is_ok_and(|until| until.is_none_or(|until| Instant::now() >= until))
}

fn note_vkeys<T>(result: &Result<T, String>) {
    if result
        .as_ref()
        .is_err_and(|error| is_retryable(error) || is_blocked(error))
    {
        if let Ok(mut until) = VKEYS_DOWN_UNTIL.lock() {
            *until = Some(Instant::now() + VKEYS_REST);
        }
    }
}

async fn qq_call(
    module: &str,
    method: &str,
    param: Value,
    generation: Option<u64>,
) -> Result<Value, String> {
    let data = serde_json::json!({
        "comm": {"ct": "19", "cv": "1859"},
        "req": {"module": module, "method": method, "param": param}
    })
    .to_string();
    let mut reply = request(Host::Qq, QQ_MUSIC, &[("data", &data)], generation)
        .await?
        .ok_or("QQ 音乐接口不可用")?;
    Ok(reply["req"].take())
}

async fn qq_search(keyword: &str, generation: Option<u64>) -> Result<Vec<Candidate>, String> {
    let param = serde_json::json!({
        "query": keyword, "num_per_page": 20, "page_num": 1, "search_type": 0, "grp": 1
    });
    let fast = qq_call(
        "music.search.SearchCgiService",
        "DoSearchForQQMusicDesktop",
        param,
        generation,
    )
    .await?;
    if let (true, Some(songs)) = (
        fast["code"] == 0,
        fast["data"]["body"]["song"]["list"].as_array(),
    ) {
        return Ok(qq_candidates(songs));
    }
    let params = [
        ("w", keyword),
        ("n", "20"),
        ("format", "json"),
        ("new_json", "1"),
        ("cr", "1"),
    ];
    let slow = request(Host::Qq, QQ_SEARCH_SLOW, &params, generation)
        .await?
        .ok_or("QQ 音乐接口不可用")?;
    slow["data"]["song"]["list"]
        .as_array()
        .filter(|_| slow["code"] == 0)
        .map(|songs| qq_candidates(songs))
        .ok_or_else(|| "QQ 音乐搜索异常".into())
}

fn qq_candidates(songs: &[Value]) -> Vec<Candidate> {
    let mut seen = HashSet::new();
    songs
        .iter()
        .flat_map(|song| std::iter::once(song).chain(song["grp"].as_array().into_iter().flatten()))
        .filter_map(|song| {
            let id = song["id"].as_i64().filter(|id| *id > 0)?;
            let name = song["title"].as_str().filter(|s| !s.trim().is_empty())?;
            seen.insert(id).then(|| Candidate {
                // 语种 9 是纯音乐。
                instrumental: song["language"] == 9,
                song_id: id.to_string(),
                name: name.to_owned(),
                singer: names(&song["singer"]),
                duration: song["interval"].as_i64().unwrap_or_default(),
            })
        })
        .take(20)
        .collect()
}

fn names(artists: &Value) -> String {
    let names: Vec<_> = artists
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|artist| artist["name"].as_str())
        .collect();
    names.join("/")
}

async fn qq_lyrics(id: &str, generation: Option<u64>) -> Result<Lyrics, String> {
    let number: u64 = id.parse().map_err(|_| "无效的歌词编号")?;
    let param = serde_json::json!({
        "songID": number, "crypt": 0, "qrc": 0, "trans": 1, "roma": 0
    });
    let reply = qq_call(
        "music.musichallSong.PlayLyricInfo",
        "GetPlayLyricInfo",
        param,
        generation,
    )
    .await?;
    // 没有收录这首歌的歌词。
    if reply["code"] == 10006 {
        return Ok(no_lyrics());
    }
    let text = |key: &str| {
        let bytes = STANDARD
            .decode(reply["data"][key].as_str().unwrap_or_default())
            .map_err(|_| "QQ 音乐歌词格式错误")?;
        let text = String::from_utf8(bytes).map_err(|_| "QQ 音乐歌词格式错误")?;
        Ok::<_, String>(html_escape::decode_html_entities(&text).into_owned())
    };
    if reply["code"] != 0 || !reply["data"]["lyric"].is_string() {
        return Err("QQ 音乐歌词响应异常".into());
    }
    checked(LyricApiData {
        lrc: Some(text("lyric")?),
        trans: Some(text("trans")?),
        yrc: None,
    })
}

async fn vkeys_search(keyword: &str, generation: Option<u64>) -> Result<Vec<Candidate>, String> {
    let url = format!("{VKEYS}/search/song");
    let Some(value) = request(Host::Vkeys, &url, &[("word", keyword)], generation).await? else {
        return Ok(vec![]);
    };
    let response: SongSearchResponse = decode(value)?;
    if response.code != Some(200) || response.data.is_none() {
        return Err("vkeys 搜索异常".into());
    }
    let empty = response.data.as_ref().is_some_and(Vec::is_empty);
    let rows = candidates_from_search_response(response);
    if !empty && rows.is_empty() {
        return Err("vkeys 候选格式异常".into());
    }
    Ok(rows)
}

async fn vkeys_lyrics(id: &str, generation: Option<u64>) -> Result<Lyrics, String> {
    let url = format!("{VKEYS}/lyric");
    let Some(value) = request(Host::Vkeys, &url, &[("id", id)], generation).await? else {
        return Ok(no_lyrics());
    };
    if value["code"] == 200 && value["data"]["instrumental"] == true {
        return Ok(Lyrics {
            instrumental: true,
            ..no_lyrics()
        });
    }
    if value["code"] != 200
        || !value["data"]["lrc"].is_string() && !value["data"]["yrc"].is_string()
    {
        return Err("vkeys 歌词响应异常".into());
    }
    let response: LyricApiResponse = decode(value)?;
    response.data.map_or_else(|| Ok(no_lyrics()), checked)
}

/// 有内容却解析不出时间轴时报错，不当成没有歌词。
fn checked(data: LyricApiData) -> Result<Lyrics, String> {
    let empty = [&data.lrc, &data.yrc]
        .iter()
        .all(|text| text.as_deref().is_none_or(|text| text.trim().is_empty()));
    let lyrics = lyrics_from_data(data);
    if !empty && !lyrics.has_lyric {
        return Err("歌词时间轴格式异常".into());
    }
    Ok(lyrics)
}

async fn netease(
    path: &str,
    params: &[(&str, &str)],
    generation: Option<u64>,
) -> Result<Value, String> {
    let value = request(
        Host::Netease,
        &format!("{NETEASE}/{path}"),
        params,
        generation,
    )
    .await
    // 只是补充来源，它拒绝请求时不影响其他来源。
    .map_err(|error| {
        if is_blocked(&error) {
            "网易云音乐拒绝请求".into()
        } else {
            error
        }
    })?;
    value
        .filter(|value| value["code"] == 200)
        .ok_or_else(|| "网易云音乐响应异常".into())
}

async fn netease_search(keyword: &str, generation: Option<u64>) -> Result<Vec<Candidate>, String> {
    let params = [("s", keyword), ("type", "1"), ("limit", "20")];
    let value = netease("search/get", &params, generation).await?;
    Ok(value["result"]["songs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|song| {
            let id = song["id"].as_i64().filter(|id| *id > 0)?;
            let name = song["name"].as_str().filter(|s| !s.trim().is_empty())?;
            Some(Candidate {
                instrumental: false,
                song_id: format!("netease-{id}"),
                name: name.to_owned(),
                singer: names(&song["artists"]),
                duration: (song["duration"].as_f64().unwrap_or_default() / 1000.0).round() as i64,
            })
        })
        .collect())
}

async fn netease_lyrics(id: &str, generation: Option<u64>) -> Result<Lyrics, String> {
    let number = id["netease-".len()..]
        .parse::<u64>()
        .map_err(|_| "无效的歌词编号")?
        .to_string();
    let params = [
        ("id", number.as_str()),
        ("lv", "0"),
        ("tv", "0"),
        ("yv", "0"),
    ];
    let value = netease("song/lyric/v1", &params, generation).await?;
    if value["pureMusic"] == true {
        return Ok(Lyrics {
            instrumental: true,
            ..no_lyrics()
        });
    }
    let text = |key: &str| {
        value[key]["lyric"]
            .as_str()
            .filter(|text| !text.trim().is_empty())
            .map(str::to_owned)
    };
    checked(LyricApiData {
        lrc: text("lrc"),
        trans: text("tlyric"),
        yrc: text("yrc"),
    })
}

impl RawResponse {
    fn decode(value: Value) -> Result<Self, String> {
        if value.get("syncedLyrics").is_none()
            && !value["plainLyrics"].is_string()
            && value["instrumental"] != true
        {
            return Err("LRCLIB 缺少歌词字段".into());
        }
        decode(value)
    }

    fn lyrics(&mut self) -> Result<Lyrics, String> {
        if self.instrumental {
            return Ok(Lyrics {
                instrumental: true,
                ..no_lyrics()
            });
        }
        let synced = self.synced_lyrics.take().unwrap_or_default();
        if synced.trim().is_empty() {
            return Ok(self
                .plain_lyrics
                .take()
                .filter(|s| !s.trim().is_empty())
                .map_or_else(no_lyrics, Lyrics::plain));
        }
        let lyrics = Lyrics::parse(synced, String::new(), "");
        if !lyrics.has_lyric {
            return Err("LRCLIB 时间轴格式异常".into());
        }
        Ok(lyrics)
    }
}

impl Source {
    pub(super) fn of(id: &str) -> Self {
        if id.starts_with("lrclib-") {
            Self::Lrclib
        } else if id.starts_with("netease-") {
            Self::Netease
        } else {
            Self::Vkeys
        }
    }

    pub(super) async fn search(
        self,
        keyword: &str,
        exact: Option<(&str, &str, i64)>,
        generation: Option<u64>,
    ) -> Result<Vec<Candidate>, String> {
        self.search_with_policy(keyword, exact, generation, false)
            .await
    }

    pub(super) async fn search_with_policy(
        self,
        keyword: &str,
        exact: Option<(&str, &str, i64)>,
        generation: Option<u64>,
        bypass_miss: bool,
    ) -> Result<Vec<Candidate>, String> {
        let key = format!("{self:?}:{exact:?}:{keyword}");
        let gate = flight(&key)?;
        let _flight = gate.lock().await;
        if let Some(entry) = SEARCH
            .lock()
            .map_err(|_| "歌词缓存锁异常")?
            .get(&key)
            .filter(|entry| entry.expires > unix_now() && (!bypass_miss || !entry.rows.is_empty()))
        {
            return Ok(entry.rows.clone());
        }
        let candidates = match self {
            Self::Vkeys => match qq_search(keyword, generation).await {
                Err(error) if !is_blocked(&error) && vkeys_up() => {
                    let rows = vkeys_search(keyword, generation).await;
                    note_vkeys(&rows);
                    rows?
                }
                rows => rows?,
            },
            Self::Netease => netease_search(keyword, generation).await?,
            Self::Lrclib => {
                if let Some((track, artist, duration)) = exact {
                    let params = [
                        ("track_name", track.trim()),
                        ("artist_name", artist.trim()),
                        ("duration", &duration.to_string()),
                    ];
                    if let Some(value) =
                        request(Host::Lrclib, &format!("{LRCLIB}/get"), &params, generation).await?
                    {
                        let mut raw = RawResponse::decode(value)?;
                        let lyrics = raw.lyrics()?;
                        if !lyrics.instrumental && !lyrics.has_lyric {
                            vec![]
                        } else {
                            let row = TrackSummary {
                                id: raw.id,
                                track_name: raw.track_name.take(),
                                artist_name: raw.artist_name.take(),
                                duration: raw.duration,
                                instrumental: raw.instrumental,
                                has_synced_lyrics: !lyrics.lines.is_empty(),
                                has_plain_lyrics: Some(lyrics.plain_text.is_some()),
                            }
                            .candidate()?;
                            if !raw.instrumental
                                && read_lyrics_cache(&row.song_id)?.is_none_or(|cached| {
                                    !cached.has_lyric
                                        || cached.lines.is_empty() && !lyrics.lines.is_empty()
                                })
                            {
                                write_lyrics_cache(&row.song_id, &lyrics)?;
                            }
                            vec![row]
                        }
                    } else {
                        vec![]
                    }
                } else {
                    let value = request(
                        Host::Lrclib,
                        &format!("{LRCLIB}/v2/search"),
                        &[("q", keyword.trim())],
                        generation,
                    )
                    .await?
                    .ok_or("LRCLIB 搜索接口不可用")?;
                    let records: Vec<TrackSummary> = decode(value)?;
                    records
                        .into_iter()
                        .filter(|r| {
                            r.instrumental
                                || r.has_synced_lyrics
                                || r.has_plain_lyrics != Some(false)
                        })
                        .take(20)
                        .map(TrackSummary::candidate)
                        .collect::<Result<Vec<_>, _>>()?
                }
            }
        };
        let now = unix_now();
        let mut cache = SEARCH.lock().map_err(|_| "歌词缓存锁异常")?;
        cache.retain(|_, entry| entry.expires > now);
        let ttl = if candidates.is_empty() {
            NEGATIVE_TTL_SECS
        } else {
            3600
        };
        cache.insert(
            key,
            SearchEntry {
                expires: now + ttl,
                rows: candidates.clone(),
            },
        );
        Ok(candidates)
    }

    pub(super) async fn fetch(self, id: &str, generation: Option<u64>) -> Result<Lyrics, String> {
        self.fetch_with_policy(id, generation, false).await
    }

    pub(super) async fn fetch_with_policy(
        self,
        id: &str,
        generation: Option<u64>,
        bypass_miss: bool,
    ) -> Result<Lyrics, String> {
        if !is_safe_song_id(id) {
            return Err("无效的歌词编号".into());
        }
        let gate = flight(id)?;
        let _flight = gate.lock().await;
        if let Some(lyrics) =
            read_lyrics_cache(id)?.filter(|l| !bypass_miss || l.has_lyric || l.instrumental)
        {
            return Ok(lyrics);
        }
        let lyrics = match self {
            Self::Vkeys if vkeys_up() => {
                // 两边同时取：直连保证有歌词，落月及时到了就用它的逐字时间。
                let wanted = id.to_owned();
                let mirror = tokio::spawn(async move {
                    let found = vkeys_lyrics(&wanted, generation).await;
                    note_vkeys(&found);
                    found
                });
                let direct = qq_lyrics(id, generation).await;
                if direct.as_ref().is_err_and(|error| is_blocked(error)) {
                    mirror.abort();
                    return direct;
                }
                let patience = if direct.is_ok() {
                    VKEYS_PATIENCE
                } else {
                    TIMEOUT
                };
                match tokio::time::timeout(patience, mirror).await {
                    Ok(Ok(Err(error))) if direct.is_err() && is_blocked(&error) => {
                        return Err(error)
                    }
                    Ok(Ok(Ok(found))) if direct.is_err() || resolve::has_words(&found) => found,
                    _ => direct?,
                }
            }
            Self::Vkeys => qq_lyrics(id, generation).await?,
            Self::Netease => netease_lyrics(id, generation).await?,
            Self::Lrclib => {
                let number = id["lrclib-".len()..]
                    .parse::<i64>()
                    .map_err(|_| "无效的歌词编号")?;
                if let Some(value) = request(
                    Host::Lrclib,
                    &format!("{LRCLIB}/get/{number}"),
                    &[],
                    generation,
                )
                .await?
                {
                    let mut record = RawResponse::decode(value)?;
                    if record.id != number {
                        return Err("LRCLIB 歌词编号不符".into());
                    }
                    record.lyrics()?
                } else {
                    no_lyrics()
                }
            }
        };
        write_lyrics_cache(id, &lyrics)?;
        Ok(lyrics)
    }
}

pub(super) fn clear_search_cache() -> Result<(), String> {
    SEARCH.lock().map_err(|_| "歌词缓存锁异常")?.clear();
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// 测试脚本按落月的路径和格式写。直连 QQ 音乐的请求换成同样的写法查脚本，再把回答换回去。
    fn as_mirror(request: String) -> (String, bool) {
        let line = request.split(' ').nth(1).unwrap_or_default();
        let url = reqwest::Url::parse(&format!("http://test{line}")).unwrap();
        if url.path() != "/cgi-bin/musicu.fcg" {
            return (request, false);
        }
        let data = url.query_pairs().find(|(key, _)| key == "data").unwrap().1;
        let param = serde_json::from_str::<Value>(&data).unwrap()["req"]["param"].take();
        let path = match param["query"].as_str() {
            Some(word) => format!(
                "/v2/music/tencent/search/song?word={}",
                utf8_percent_encode(word, NON_ALPHANUMERIC)
            ),
            None => format!("/v2/music/tencent/lyric?id={}", param["songID"]),
        };
        (request.replacen(line, &path, 1), true)
    }

    fn from_mirror(body: &str) -> String {
        let Ok(mut value) = serde_json::from_str::<Value>(body) else {
            return body.into();
        };
        let data = value["data"].take();
        let reply = if let Some(rows) = data.as_array() {
            let list: Vec<_> = rows
                .iter()
                .map(|row| {
                    let interval = row["interval"].as_str().unwrap();
                    let (minutes, seconds) = interval.split_once('分').unwrap();
                    let seconds: i64 = seconds.trim_end_matches('秒').parse().unwrap();
                    serde_json::json!({
                        "id": row["id"], "title": row["song"], "singer": [{"name": row["singer"]}],
                        "interval": minutes.parse::<i64>().unwrap() * 60 + seconds,
                        "language": if row["instrumental"] == true { 9 } else { 0 }
                    })
                })
                .collect();
            serde_json::json!({"body": {"song": {"list": list}}})
        } else if data.is_object() {
            let text = |key: &str| STANDARD.encode(data[key].as_str().unwrap_or_default());
            serde_json::json!({"lyric": text("lrc"), "trans": text("trans")})
        } else {
            return body.into();
        };
        serde_json::json!({"code": 0, "req": {"code": 0, "data": reply}}).to_string()
    }

    // 请求代次和限速是全局的，发请求的测试一个一个跑。
    static NETWORK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// 轮到自己时清空限速名额，前一个测试用掉的不影响这一个的先后顺序。
    async fn network() -> tokio::sync::MutexGuard<'static, ()> {
        let guard = NETWORK.lock().await;
        reset_pace();
        guard
    }

    fn reset_pace() {
        for pace in &PACE {
            *pace.lock().unwrap() = Pace(None);
        }
    }

    #[test]
    fn challenges_interrupt_even_success_responses() {
        for value in [
            serde_json::json!({"code":-412}),
            serde_json::json!({"code":"-352"}),
            serde_json::json!({"data":{"v_voucher":"challenge"}}),
            serde_json::json!({"message":"验证码"}),
            serde_json::json!({"data":{"need_captcha":true}}),
        ] {
            assert!(blocked(&value));
        }
        assert!(!blocked(
            &serde_json::json!({"code":200,"data":{"v_voucher":""}})
        ));
    }

    #[test]
    fn only_transport_and_server_errors_allow_a_retry() {
        for error in [
            "歌词服务请求失败",
            "歌词服务请求超时",
            "歌词服务响应读取失败",
            "歌词服务 HTTP 503 Service Unavailable",
        ] {
            assert!(is_retryable(error));
        }
        for error in [
            BLOCKED,
            "歌词服务 HTTP 403 Forbidden",
            "歌词服务响应格式错误",
            "vkeys 搜索异常",
            "歌词请求已过期",
        ] {
            assert!(!is_retryable(error));
        }
    }

    #[test]
    fn short_bursts_keep_the_long_term_rate_and_stop_after_a_refusal() {
        let start = Instant::now();
        let mut pace = Pace(None);
        let waits: Vec<_> = (0..6)
            .map(|_| (pace.take(start) - start).as_millis())
            .collect();
        assert_eq!(waits, [0, 0, 0, 1100, 2200, 3300]);
        // 闲得再久也只攒这么多。
        let later = start + Duration::from_secs(600);
        let burst = (0..4).filter(|_| pace.take(later) == later).count();
        assert_eq!(burst, BURST as usize);
        let mut pace = Pace(None);
        pace.exhaust(start);
        assert_eq!(pace.take(start), start + INTERVAL);
        assert_eq!(pace.take(start), start + INTERVAL * 2);
        pace.refund();
        assert_eq!(pace.take(start), start + INTERVAL * 2);
    }

    #[test]
    fn missing_lyrics_are_not_evidence_of_an_instrumental() {
        for instrumental in [false, true] {
            let mut raw: RawResponse = decode(
                serde_json::json!({"id":42,"instrumental":instrumental,"syncedLyrics":null}),
            )
            .unwrap();
            let lyrics = raw.lyrics().unwrap();
            assert!(!lyrics.has_lyric);
            assert_eq!(lyrics.instrumental, instrumental);
        }
    }

    #[tokio::test]
    async fn fallback_caching_and_binding_protection() {
        let _network = network().await;
        let root = std::env::temp_dir().join(format!("lyrics-source-{}", uuid::Uuid::new_v4()));
        crate::storage::set_test_root(root.clone());
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        TEST_SERVER.with(|slot| *slot.borrow_mut() = Some(server.local_addr().unwrap()));
        let serve = tokio::spawn(async move {
            // 两个来源同时查，先后不定：按路径从头找第一条还没用过的。
            let mut script = vec![
                (
                    "/v2/music/tencent/search/song?word=Reverse",
                    "200 OK",
                    r#"{"code":200,"data":[{"id":71,"song":"Reverse","singer":"歌手甲","interval":"4分0秒","instrumental":true},{"id":72,"song":"Reverse","singer":"歌手甲","interval":"4分0秒"}]}"#,
                ),
                (
                    "/v2/music/tencent/lyric?id=72",
                    "200 OK",
                    r#"{"code":200,"data":{"lrc":"[00:01]有演唱的版本"}}"#,
                ),
                (
                    "/v2/music/tencent/search/song?word=",
                    "200 OK",
                    r#"{"code":200,"data":[]}"#,
                ),
                (
                    "/v2/music/tencent/search/song?word=",
                    "200 OK",
                    r#"{"code":200,"data":[]}"#,
                ),
                (
                    "/api/get?track_name=",
                    "404 Not Found",
                    r#"{"name":"TrackNotFound","code":404}"#,
                ),
                (
                    "/api/v2/search?q=",
                    "200 OK",
                    r#"[{"id":7,"trackName":"无关曲目","artistName":"其他歌手","duration":240,"hasSyncedLyrics":false,"instrumental":true},{"id":8,"trackName":"晴天","artistName":"周杰伦","duration":240,"hasSyncedLyrics":true}]"#,
                ),
                (
                    "/api/get/8",
                    "200 OK",
                    r#"{"id":8,"syncedLyrics":"[00:01]晴天","instrumental":false}"#,
                ),
                // 主动重匹配用用户绑定的新曲名查询，不再复用旧曲名的结果。
                (
                    "/v2/music/tencent/search/song?word=",
                    "200 OK",
                    r#"{"code":200,"data":[]}"#,
                ),
                (
                    "/v2/music/tencent/search/song?word=",
                    "200 OK",
                    r#"{"code":200,"data":[]}"#,
                ),
                (
                    "/api/get?track_name=",
                    "404 Not Found",
                    r#"{"name":"TrackNotFound","code":404}"#,
                ),
                (
                    "/api/v2/search?q=%E6%89%8B%E9%80%89",
                    "200 OK",
                    r#"[{"id":8,"trackName":"晴天","artistName":"周杰伦","duration":240,"hasSyncedLyrics":true}]"#,
                ),
                (
                    "/api/get?track_name=",
                    "200 OK",
                    r#"{"id":9,"trackName":"River Flows in You","artistName":"Yiruma","duration":187,"instrumental":true}"#,
                ),
                (
                    "/v2/music/tencent/search/song?word=",
                    "200 OK",
                    r#"{"code":200,"data":[{"id":10,"song":"梦中的婚礼","singer":"理查德","interval":"2分44秒","instrumental":true},{"id":11,"song":"梦中的婚礼","singer":"理查德","interval":"2分44秒"}]}"#,
                ),
                // 同名的第二条未标语种，正文也明确是纯音乐。
                (
                    "/v2/music/tencent/lyric?id=11",
                    "200 OK",
                    r#"{"code":200,"data":{"lrc":"[00:01]纯音乐，请欣赏"}}"#,
                ),
                // 手动搜索只用输入的词，不沿用带歌手的结果。
                (
                    "/v2/music/tencent/search/song?word=",
                    "200 OK",
                    r#"{"code":200,"data":[{"id":10,"song":"梦中的婚礼","singer":"理查德","interval":"2分44秒","instrumental":true},{"id":11,"song":"梦中的婚礼","singer":"理查德","interval":"2分44秒"}]}"#,
                ),
                (
                    "/v2/music/tencent/lyric?id=97",
                    "412 Precondition Failed",
                    "{}",
                ),
                (
                    "/v2/music/tencent/lyric?id=98",
                    "200 OK",
                    r#"{"code":200,"data":{"lrc":""}}"#,
                ),
                (
                    "/v2/music/tencent/lyric?id=98",
                    "200 OK",
                    r#"{"code":200,"data":{"lrc":"尚无时间轴"}}"#,
                ),
                (
                    "/v2/music/tencent/search/song?word=",
                    "503 Service Unavailable",
                    "{}",
                ),
                (
                    "/api/get?track_name=",
                    "404 Not Found",
                    r#"{"name":"TrackNotFound","code":404}"#,
                ),
                (
                    "/api/v2/search?q=",
                    "200 OK",
                    r#"[
                      {"id":21,"trackName":"晴天","artistName":"周杰伦","duration":240,"hasSyncedLyrics":true},
                      {"id":22,"trackName":"晴天","artistName":"周杰伦","duration":240,"hasSyncedLyrics":false,"hasPlainLyrics":true},
                      {"id":23,"trackName":"晴天","artistName":"周杰伦","duration":240,"hasSyncedLyrics":true}
                    ]"#,
                ),
                (
                    "/api/get/21",
                    "200 OK",
                    r#"{"id":21,"syncedLyrics":null,"instrumental":false}"#,
                ),
                (
                    "/api/get/22",
                    "200 OK",
                    r#"{"id":22,"syncedLyrics":null,"plainLyrics":"纯文本","instrumental":false}"#,
                ),
                (
                    "/api/get/23",
                    "200 OK",
                    r#"{"id":23,"syncedLyrics":"[00:02]晴天","instrumental":false}"#,
                ),
                (
                    "/api/get/21",
                    "200 OK",
                    r#"{"id":21,"syncedLyrics":null,"instrumental":false}"#,
                ),
                (
                    "/api/get?track_name=",
                    "200 OK",
                    r#"{"id":24,"trackName":"晴天","artistName":"周杰伦","duration":240,"plainLyrics":"无时间轴","instrumental":false}"#,
                ),
                ("/api/v2/search?q=", "200 OK", "[]"),
                (
                    "/v2/music/tencent/search/song?word=",
                    "503 Service Unavailable",
                    "Service Unavailable",
                ),
                (
                    "/v2/music/tencent/search/song?word=SOLITAIRE",
                    "200 OK",
                    r#"{"code":200,"data":[{"id":31,"song":"中字","singer":"Alan Walker","interval":"3分29秒"},{"id":32,"song":"SOLITAIRE","singer":"Alan Walker/Khalid/Era","interval":"3分29秒"}]}"#,
                ),
                // 韩语版按完整署名另查一次。
                (
                    "/v2/music/tencent/search/song?word=SOLITAIRE",
                    "200 OK",
                    r#"{"code":200,"data":[{"id":31,"song":"中字","singer":"Alan Walker","interval":"3分29秒"},{"id":32,"song":"SOLITAIRE","singer":"Alan Walker/Khalid/Era","interval":"3分29秒"}]}"#,
                ),
                (
                    "/api/get?track_name=SOLITAIRE",
                    "200 OK",
                    r#"{"id":33,"trackName":"SOLITAIRE","artistName":"Alan Walker","duration":209,"instrumental":false,"syncedLyrics":"[00:01]line"}"#,
                ),
                (
                    "/v2/music/tencent/lyric?id=32",
                    "200 OK",
                    r#"{"code":200,"data":{"lrc":"[00:01]line","trans":"[00:01]译"}} "#,
                ),
                (
                    "/v2/music/tencent/search/song?word=%E5%8D%8A%E5%B2%9B%E9%93%81%E7%9B%92",
                    "200 OK",
                    r#"{"code":200,"data":[{"id":41,"song":"半岛铁盒","singer":"周杰伦","interval":"4分47秒"},{"id":42,"song":"半岛铁盒","singer":"周杰伦","interval":"4分48秒"}]}"#,
                ),
                (
                    "/v2/music/tencent/lyric?id=41",
                    "200 OK",
                    r#"{"code":200,"data":{"lrc":"[00:01]行"}}"#,
                ),
                (
                    "/v2/music/tencent/lyric?id=42",
                    "200 OK",
                    r#"{"code":200,"data":{"lrc":"[00:01]行","trans":"[00:01]译"}}"#,
                ),
                (
                    "/v2/music/tencent/search/song?word=",
                    "200 OK",
                    r#"{"code":200,"data":[{"id":51,"song":"没有人会来","singer":"希林娜依高","interval":"3分45秒"}]}"#,
                ),
                (
                    "/v2/music/tencent/lyric?id=51",
                    "200 OK",
                    r#"{"code":200,"data":{"lrc":"[00:01]合成歌词"}}"#,
                ),
                (
                    "/v2/music/tencent/search/song?word=",
                    "429 Too Many Requests",
                    "{}",
                ),
            ];
            while !script.is_empty() {
                let (mut stream, _) =
                    tokio::time::timeout(Duration::from_secs(10), server.accept())
                        .await
                        .unwrap_or_else(|_| panic!("未用到：{:?}", script[0]))
                        .unwrap();
                let mut data = [0; 4096];
                let n = stream.read(&mut data).await.unwrap();
                let (request, direct) = as_mirror(String::from_utf8_lossy(&data[..n]).into_owned());
                let at = script
                    .iter()
                    .position(|(path, ..)| request.starts_with(&format!("GET {path}")))
                    .unwrap_or_else(|| panic!("多余的请求：{request}"));
                let (_, status, body) = script.remove(at);
                let body = if direct {
                    from_mirror(body)
                } else {
                    body.to_owned()
                };
                assert!(request.contains(AGENT));
                stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
            }
        });
        use match_info::{Evidence, Recording, SongIdentity, Synchronization, VersionTag};
        let bv = "BV0000000001";
        let reverse = serde_json::from_value(serde_json::json!({
            "title":"歌手甲《Reverse》","duration":240,"lrclib":false
        }))
        .unwrap();
        let sung = resolve_lyrics(bv, 17, false, reverse).await.unwrap();
        assert_eq!(sung.song_id, "72");
        reset_pace();
        let options = || {
            serde_json::from_value(serde_json::json!({"title":"周杰伦《晴天》","duration":240}))
                .unwrap()
        };
        let auto = resolve_lyrics(bv, 1, false, options()).await.unwrap();
        assert_eq!(
            (auto.status.as_str(), auto.song_id.as_str()),
            ("auto", "lrclib-8")
        );
        let info = auto.match_info.unwrap();
        assert_eq!(info.source.as_deref(), Some("lrclib"));
        assert_eq!(info.recording, Recording::SameRecording);
        assert_eq!(info.sync, Synchronization::Line);
        assert!(matches!(info.identity, SongIdentity::Confirmed));
        assert_eq!(auto.lyrics.unwrap().lines[0].text, "晴天");
        let piano = || {
            serde_json::from_value(
                serde_json::json!({"title":"晴天","part":"钢琴独奏","duration":240}),
            )
            .unwrap()
        };
        assert_eq!(
            resolve_lyrics(bv, 1, false, piano()).await.unwrap().status,
            "skip"
        );
        assert_eq!(
            get_lyrics_binding(bv.into(), 1)
                .await
                .unwrap()
                .unwrap()
                .source,
            "auto"
        );
        set_lyrics_binding(
            bv.into(),
            1,
            "lrclib-8".into(),
            "晴天".into(),
            "周杰伦".into(),
        )
        .await
        .unwrap();
        assert_eq!(
            resolve_lyrics(bv, 1, false, piano()).await.unwrap().status,
            "bound"
        );
        set_lyrics_binding(bv.into(), 1, "99".into(), "手选".into(), "歌手".into())
            .await
            .unwrap();
        set_lyrics_offset(bv.into(), 1, 500).await.unwrap();
        reset_pace();
        let retry = resolve_lyrics(bv, 1, true, options()).await.unwrap();
        assert_eq!(retry.status, "candidates");
        assert_eq!(retry.offset_ms, 500);
        let pending = retry.match_info.unwrap();
        assert!(pending.user_calibrated);
        assert!(
            matches!(pending.identity, SongIdentity::Pending { best_candidate } if best_candidate.song_id == retry.candidates[0].candidate.song_id)
        );
        assert_eq!(
            get_lyrics_binding(bv.into(), 1)
                .await
                .unwrap()
                .unwrap()
                .song_id,
            "99"
        );
        assert!(get_lyrics_binding(bv.into(), 2).await.unwrap().is_none());
        for (title, duration, lrclib) in [
            ("Yiruma《River Flows in You》", 187, true),
            ("理查德《梦中的婚礼》", 164, false),
        ] {
            let prefs = || {
                serde_json::from_value(serde_json::json!({"title":title,"duration":duration,"lrclib":lrclib,"vkeys":!lrclib,"autoAi":true})).unwrap()
            };
            for _ in 0..2 {
                let result = resolve_lyrics(bv, 2, false, prefs()).await.unwrap();
                assert_eq!(result.status, "skip");
                assert!(result.lyrics.is_none());
            }
            if !lrclib {
                let manual = search_lyrics_songs("梦中的婚礼".into(), Some(prefs()))
                    .await
                    .unwrap();
                assert_eq!(manual.len(), 1);
                assert_eq!(manual[0].song_id, "11");
            }
        }
        assert!(get_lyrics_by_id("97".into())
            .await
            .unwrap_err()
            .contains("412"));
        assert!(read_lyrics_cache("97").unwrap().is_none());
        for _ in 0..2 {
            assert!(!get_lyrics_by_id("98".into()).await.unwrap().has_lyric);
        }
        for _ in 0..2 {
            let lyrics = Source::Vkeys
                .fetch_with_policy("98", None, true)
                .await
                .unwrap();
            assert_eq!(lyrics.plain_text.as_deref(), Some("尚无时间轴"));
            assert!(lyrics.has_lyric && lyrics.lines.is_empty());
        }
        clear_search_cache().unwrap();
        reset_pace();
        let fallback = resolve_lyrics(bv, 3, false, options()).await.unwrap();
        assert_eq!(fallback.status, "auto");
        assert!(!fallback.retryable);
        assert_eq!(fallback.song_id, "lrclib-23");
        assert_eq!(fallback.lyrics.unwrap().lines[0].time, 2.0);
        let cached = read_lyrics_cache("lrclib-22").unwrap().unwrap();
        assert_eq!(cached.plain_text.as_deref(), Some("纯文本"));
        assert!(cached.has_lyric && cached.lines.is_empty());
        let suggestions = search_lyrics_songs(
            "晴天".into(),
            Some(serde_json::from_value(serde_json::json!({"vkeys":false})).unwrap()),
        )
        .await
        .unwrap();
        assert_eq!(suggestions.len(), 1);
        assert_eq!(suggestions[0].song_id, "lrclib-23");
        reject_lyrics_candidates(bv.into(), 3, vec!["lrclib-23".into(), "lrclib-21".into()])
            .unwrap();
        let cached_only = || {
            serde_json::from_value(
                serde_json::json!({"title":"周杰伦《晴天》","duration":0,"vkeys":false}),
            )
            .unwrap()
        };
        assert_eq!(
            resolve_lyrics(bv, 3, false, cached_only())
                .await
                .unwrap()
                .status,
            "plain"
        );
        assert_eq!(
            resolve_lyrics(bv, 7, false, cached_only())
                .await
                .unwrap()
                .song_id,
            "lrclib-23"
        );
        assert_eq!(
            resolve_lyrics(bv, 3, true, cached_only())
                .await
                .unwrap()
                .song_id,
            "lrclib-23"
        );
        clear_search_cache().unwrap();
        let only_lrc = serde_json::from_value(
            serde_json::json!({"title":"周杰伦《晴天》","duration":240,"vkeys":false}),
        )
        .unwrap();
        let plain = resolve_lyrics(bv, 4, false, only_lrc).await.unwrap();
        assert_eq!(plain.status, "plain");
        let info = plain.match_info.unwrap();
        assert_eq!(info.sync, Synchronization::Plain);
        assert_eq!(info.source.as_deref(), Some("lrclib"));
        assert!(get_lyrics_binding(bv.into(), 4).await.unwrap().is_none());
        assert_eq!(
            read_lyrics_cache("lrclib-24")
                .unwrap()
                .unwrap()
                .plain_text
                .as_deref(),
            Some("无时间轴")
        );
        let only_vkeys = serde_json::from_value(
            serde_json::json!({"title":"周杰伦《晴天》","duration":240,"lrclib":false}),
        )
        .unwrap();
        let failed = resolve_lyrics(bv, 6, false, only_vkeys).await.unwrap();
        assert_eq!(failed.status, "error");
        assert!(failed.retryable);
        assert_eq!(serde_json::to_value(failed).unwrap()["retryable"], true);
        for (cid, options, song_id) in [
            (
                8,
                serde_json::json!({"title":"「4K中字」SOLITAIRE - Alan Walker, Khalid & ERA","recommendation":{"title":"SOLITAIRE","artist":""},"duration":209,"more":true}),
                "32",
            ),
            (
                9,
                serde_json::json!({"title":"半岛铁盒【3rd 八度空间】","duration":287,"lrclib":false,"more":true}),
                "42",
            ),
        ] {
            let selected = resolve_lyrics(bv, cid, false, serde_json::from_value(options).unwrap())
                .await
                .unwrap();
            assert_eq!(selected.status, "auto");
            assert_eq!(selected.song_id, song_id);
            let info = selected.match_info.unwrap();
            assert_eq!(info.source.as_deref(), Some("vkeys"));
            if cid == 9 {
                assert!(info.evidence.contains(&Evidence::Lexicon));
            }
            assert_eq!(
                selected.lyrics.unwrap().lines[0].translation.as_deref(),
                Some("译")
            );
            assert_eq!(
                get_lyrics_binding(bv.into(), cid)
                    .await
                    .unwrap()
                    .unwrap()
                    .song_id,
                song_id
            );
        }
        // 使用刚保存的候选，检查自动绑定、旧偏移和重新读取。
        let slow = || {
            serde_json::from_value(serde_json::json!({
                "title":"周杰伦《半岛铁盒》0.9倍速", "duration":319, "lrclib":false,
                "musicMetadata":{"title":"半岛铁盒", "artist":"周杰伦"}
            }))
            .unwrap()
        };
        for (offset, status) in [(0, "auto"), (-300, "bound")] {
            set_lyrics_offset(bv.into(), 10, offset).await.unwrap();
            let result = resolve_lyrics(bv, 10, false, slow()).await.unwrap();
            assert_eq!(result.status, status);
            let info = result.match_info.unwrap();
            assert_eq!(info.evidence, [Evidence::PlatformMetadata]);
            assert_eq!(info.time_scale, 319.0 / 288.0);
            assert!(info.user_calibrated);
            assert_eq!(info.recording, Recording::OriginalSong);
            assert_eq!(info.version_tags, [VersionTag::SpeedChanged]);
        }
        // 旧自动绑定没有语种信息，缓存正文也必须复核。手选不参与自动筛选。
        let korean = || {
            serde_json::from_value(serde_json::json!({
                "title":"【韩】SOLITAIRE - Alan Walker, Khalid & ERA", "duration":209,"lrclib":false
            }))
            .unwrap()
        };
        write_lyrics_cache(
            "32",
            &Lyrics::parse("[00:01]完全不同的中文版本".into(), String::new(), ""),
        )
        .unwrap();
        for force in [false, true] {
            let rejected = resolve_lyrics(bv, 8, force, korean()).await.unwrap();
            assert!(rejected.lyrics.is_none());
            assert_eq!(rejected.status, "candidates");
        }
        set_lyrics_binding(
            bv.into(),
            8,
            "32".into(),
            "SOLITAIRE".into(),
            "Alan Walker".into(),
        )
        .await
        .unwrap();
        let manual = resolve_lyrics(bv, 8, false, korean()).await.unwrap();
        assert_eq!(manual.status, "bound");
        assert_eq!(
            manual.match_info.unwrap().evidence,
            [Evidence::ManualBinding]
        );

        // 自动 AI 失败时保留首轮候选；用户主动点 AI 才报告失败。损坏的提示缓存不能挡住重新识别。
        fs::write(
            root.join("ai-config.json"),
            r#"{"version":1,"base_url":"http://127.0.0.1:9/v1","model":"m","api_key":"k"}"#,
        )
        .unwrap();
        let with_ai = |use_ai: bool| {
            serde_json::from_value(serde_json::json!({
                "title":"【韩】SOLITAIRE - Alan Walker, Khalid & ERA", "duration":209,"lrclib":false,
                "autoAi":true,"useAi":use_ai,"more":true
            }))
            .unwrap()
        };
        let kept = resolve_lyrics(bv, 14, false, with_ai(false)).await.unwrap();
        assert_eq!(kept.status, "candidates");
        assert!(!kept.candidates.is_empty());
        fs::write(
            lyrics_cache_dir()
                .unwrap()
                .join(format!("hint-{bv}-14.json")),
            "broken",
        )
        .unwrap();
        let error = resolve_lyrics(bv, 14, false, with_ai(true))
            .await
            .err()
            .unwrap();
        assert!(!error.contains("歌词提示"), "{error}");

        // 已有详情和歌词缓存足够，无需新请求。BGM 没有歌手，仍由词库独立补充。
        let detail = video_meta_from_response(
            serde_json::from_value(serde_json::json!({
                "code":0,"data":{"View":{"videos":1,"pages":[{"cid":12,"page":1,"duration":287}]},
                "Tags":[{"tag_type":"bgm","tag_name":"发现《半岛铁盒》"}]}
            }))
            .unwrap(),
        )
        .unwrap();
        let music = serde_json::json!({"title":"半岛铁盒", "artist":""});
        assert_eq!(
            serde_json::to_value(&detail).unwrap()["musicMetadata"],
            music
        );
        cache_video_pages(bv.into(), (&detail).into()).unwrap();
        let cache = get_cached_video_pages(vec![bv.into()]).unwrap();
        assert_eq!(
            serde_json::to_value(&cache[bv]).unwrap()["musicMetadata"],
            music
        );
        let bgm_options = serde_json::from_value(serde_json::json!({
            "title":"循环播放半岛铁盒的夏天","lrclib":false
        }))
        .unwrap();
        let bgm = resolve_lyrics(bv, 12, false, bgm_options).await.unwrap();
        assert_eq!(bgm.status, "auto");
        assert_eq!(bgm.song_id, "42");
        assert_eq!(
            bgm.match_info.unwrap().evidence,
            [Evidence::PlatformMetadata, Evidence::Lexicon]
        );

        // 是这首歌，但 MV 比录音长得多：给出歌词，不当成时间准确，也不保存绑定。
        for _ in 0..2 {
            let mv = serde_json::from_value(serde_json::json!({
                "title":"希林娜依·高《没有人会来》官方MV", "duration":293,"lrclib":false
            }))
            .unwrap();
            let result = resolve_lyrics(bv, 13, false, mv).await.unwrap();
            assert_eq!(result.status, "untimed");
            assert_eq!(result.lyrics.as_ref().unwrap().lines.len(), 1);
            assert_eq!(result.candidates[0].candidate.song_id, "51");
            assert!(get_lyrics_binding(bv.into(), 13).await.unwrap().is_none());
            assert_eq!(result.song_name, "没有人会来");
            assert!(!result.used_keyword.contains("MV"));
            let info = result.match_info.unwrap();
            assert_eq!(info.recording, Recording::OriginalSong);
            assert_eq!(info.time_scale, 1.0);
            assert_eq!(info.version_tags, [VersionTag::Mv]);
        }
        let disabled =
            serde_json::from_value(serde_json::json!({"vkeys":false, "lrclib":false})).unwrap();
        let none = resolve_lyrics(bv, 11, false, disabled).await.unwrap();
        assert!(matches!(
            none.match_info.unwrap().identity,
            SongIdentity::Unknown
        ));
        assert_eq!(
            resolve_lyrics(bv, 5, false, options())
                .await
                .unwrap()
                .status,
            "blocked"
        );
        serve.await.unwrap();
        assert!(check_current(Some(0)).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn a_slow_source_never_holds_back_the_fast_one() {
        let _network = network().await;
        let root = std::env::temp_dir().join(format!("lyrics-fast-{}", uuid::Uuid::new_v4()));
        crate::storage::set_test_root(root.clone());
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        TEST_SERVER.with(|slot| *slot.borrow_mut() = Some(server.local_addr().unwrap()));
        let seen = Arc::new(Mutex::new(Vec::<(String, Instant)>::new()));
        let log = seen.clone();
        let serve = tokio::spawn(async move {
            loop {
                let (mut stream, _) = server.accept().await.unwrap();
                let log = log.clone();
                tokio::spawn(async move {
                    let mut data = [0; 4096];
                    let n = stream.read(&mut data).await.unwrap();
                    let (request, direct) =
                        as_mirror(String::from_utf8_lossy(&data[..n]).into_owned());
                    let path = request.split(['?', ' ']).nth(1).unwrap().to_owned();
                    log.lock().unwrap().push((path.clone(), Instant::now()));
                    let (delay, body) = match path.as_str() {
                        // 比 LRCLIB 先到后再等的 1 秒长得多，慢机器上也分得清。
                        "/v2/music/tencent/search/song" => (
                            2500,
                            r#"{"code":200,"data":[{"id":71,"song":"慢来源之歌","singer":"歌手甲","interval":"4分0秒"}]}"#,
                        ),
                        "/v2/music/tencent/lyric" => (
                            0,
                            r#"{"code":200,"data":{"lrc":"[00:01]line","trans":"[00:01]译"}}"#,
                        ),
                        "/api/get" => (
                            0,
                            r#"{"id":72,"trackName":"慢来源之歌","artistName":"歌手甲","duration":240,"instrumental":false,"syncedLyrics":"[00:01]line"}"#,
                        ),
                        other => panic!("多余的请求：{other}"),
                    };
                    let body = if direct {
                        from_mirror(body)
                    } else {
                        body.to_owned()
                    };
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).await;
                });
            }
        });
        let options = |more: bool| {
            serde_json::from_value(
                serde_json::json!({"title":"歌手甲《慢来源之歌》","duration":240,"more":more}),
            )
            .unwrap()
        };
        let bv = "BV0000000077";
        let started = Instant::now();
        let first = resolve_lyrics(bv, 1, false, options(false)).await.unwrap();
        // 只等快的那个来源和它自己的请求间隔，不等慢的。
        assert!(started.elapsed() < Duration::from_millis(2450));
        assert_eq!((first.song_id.as_str(), first.more), ("lrclib-72", true));
        // 后台补查接着用已经发出的搜索，换成带翻译的版本。
        let better = resolve_lyrics(bv, 1, false, options(true)).await.unwrap();
        assert_eq!((better.song_id.as_str(), better.more), ("71", false));
        assert_eq!(
            better.lyrics.unwrap().lines[0].translation.as_deref(),
            Some("译")
        );
        // 再播放时直接用缓存，不再请求；补查也没有更好的，原样返回。
        let before = seen.lock().unwrap().len();
        let again = resolve_lyrics(bv, 1, false, options(false)).await.unwrap();
        assert_eq!(
            (again.status.as_str(), again.song_id.as_str(), again.more),
            ("bound", "71", false)
        );
        let kept = resolve_lyrics(bv, 1, false, options(true)).await.unwrap();
        assert_eq!(kept.song_id, "71");
        let log = seen.lock().unwrap().clone();
        assert_eq!(log.len(), before);
        // 每个来源只各查一次；搜索和取歌词可以连着发，不再固定隔 1.1 秒。
        let count = |path: &str| log.iter().filter(|(p, _)| p == path).count();
        assert_eq!(count("/v2/music/tencent/search/song"), 1);
        assert_eq!(count("/api/get"), 1);
        serve.abort();
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn a_bare_title_skips_the_slow_source_only_when_one_singer_is_certain() {
        let _network = network().await;
        let root = std::env::temp_dir().join(format!("lyrics-bare-{}", uuid::Uuid::new_v4()));
        crate::storage::set_test_root(root.clone());
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        TEST_SERVER.with(|slot| *slot.borrow_mut() = Some(server.local_addr().unwrap()));
        let serve = tokio::spawn(async move {
            loop {
                let (mut stream, _) = server.accept().await.unwrap();
                tokio::spawn(async move {
                    let mut data = [0; 4096];
                    let n = stream.read(&mut data).await.unwrap();
                    let (request, direct) =
                        as_mirror(String::from_utf8_lossy(&data[..n]).into_owned());
                    let path = request.split(['?', ' ']).nth(1).unwrap().to_owned();
                    // 歌名 LONE 在快的来源里只有一条，另一首有两条。
                    let lone = request.contains("LONE");
                    let (delay, body) = match path.as_str() {
                        "/v2/music/tencent/search/song" if lone => (
                            900,
                            r#"{"code":200,"data":[{"id":81,"song":"LONE","singer":"歌手甲","interval":"4分0秒"}]}"#,
                        ),
                        "/v2/music/tencent/search/song" => (
                            900,
                            r#"{"code":200,"data":[{"id":82,"song":"PAIR","singer":"歌手乙","interval":"4分0秒"}]}"#,
                        ),
                        "/v2/music/tencent/lyric" => {
                            (0, r#"{"code":200,"data":{"lrc":"[00:01]line"}}"#)
                        }
                        "/api/v2/search" if lone => (
                            0,
                            r#"[{"id":83,"trackName":"LONE","artistName":"歌手甲","duration":240,"hasSyncedLyrics":true}]"#,
                        ),
                        "/api/v2/search" => (
                            0,
                            r#"[{"id":84,"trackName":"PAIR","artistName":"歌手甲","duration":240,"hasSyncedLyrics":true},{"id":85,"trackName":"PAIR","artistName":"歌手甲","duration":300,"hasSyncedLyrics":true}]"#,
                        ),
                        "/api/get/83" => (
                            0,
                            r#"{"id":83,"syncedLyrics":"[00:01]line","instrumental":false}"#,
                        ),
                        "/api/get/84" => (
                            0,
                            r#"{"id":84,"syncedLyrics":"[00:01]line","instrumental":false}"#,
                        ),
                        other => panic!("多余的请求：{other}"),
                    };
                    let body = if direct {
                        from_mirror(body)
                    } else {
                        body.to_owned()
                    };
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).await;
                });
            }
        });
        let options = |title: &str, more: bool| {
            serde_json::from_value(serde_json::json!({"title":title,"duration":240,"more":more}))
                .unwrap()
        };
        let bv = "BV0000000078";
        let started = Instant::now();
        let first = resolve_lyrics(bv, 1, false, options("《PAIR》", false))
            .await
            .unwrap();
        assert!(started.elapsed() < Duration::from_millis(850));
        assert_eq!((first.song_id.as_str(), first.more), ("lrclib-84", true));
        // 慢的来源查完发现另一位歌手也有同名歌曲：撤回，请用户确认。
        let doubted = resolve_lyrics(bv, 1, false, options("《PAIR》", true))
            .await
            .unwrap();
        assert_eq!(doubted.status, "candidates");
        assert!(doubted.lyrics.is_none());
        assert!(get_lyrics_binding(bv.into(), 1).await.unwrap().is_none());
        // 只有一条同名的，不足以排除同名歌曲，等另一个来源。
        let started = Instant::now();
        let sure = resolve_lyrics(bv, 2, false, options("《LONE》", false))
            .await
            .unwrap();
        assert_eq!((sure.status.as_str(), sure.more), ("auto", false));
        assert!(started.elapsed() >= Duration::from_millis(850));
        serve.abort();
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn word_timings_come_from_the_mirror_or_netease_without_holding_back_lyrics() {
        let _network = network().await;
        let root = std::env::temp_dir().join(format!("lyrics-words-{}", uuid::Uuid::new_v4()));
        crate::storage::set_test_root(root.clone());
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        TEST_SERVER.with(|slot| *slot.borrow_mut() = Some(server.local_addr().unwrap()));
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        let serve = tokio::spawn(async move {
            loop {
                let (mut stream, _) = server.accept().await.unwrap();
                let log = log.clone();
                tokio::spawn(async move {
                    let mut data = [0; 4096];
                    let n = stream.read(&mut data).await.unwrap();
                    let (request, direct) =
                        as_mirror(String::from_utf8_lossy(&data[..n]).into_owned());
                    let path = request.split(' ').nth(1).unwrap().to_owned();
                    log.lock().unwrap().push(format!("{direct} {path}"));
                    let (status, body) = match path.as_str() {
                        "/v2/music/tencent/search/song?word=blocked" if direct => ("412 Precondition Failed", "{}".into()),
                        "/v2/music/tencent/search/song?word=blocked" => ("200 OK", r#"{"code":200,"data":[]}"#.into()),
                        "/v2/music/tencent/lyric?id=99" if direct => ("429 Too Many Requests", "{}".into()),
                        "/v2/music/tencent/lyric?id=98" if direct => ("503 Service Unavailable", "{}".into()),
                        "/v2/music/tencent/lyric?id=99" => ("200 OK", r#"{"code":200,"data":{"lrc":"[00:01]不应采用"}}"#.into()),
                        _ if direct && path.contains("/search/song") => (
                            "200 OK",
                            from_mirror(r#"{"code":200,"data":[{"id":91,"song":"灯塔","singer":"歌手甲","interval":"4分0秒"},{"id":98,"song":"灯塔","singer":"歌手甲","interval":"3分53秒","instrumental":true}]}"#),
                        ),
                        _ if direct => (
                            "200 OK",
                            from_mirror(r#"{"code":200,"data":{"lrc":"[00:01]灯塔&#39;s","trans":"[00:01]//"}}"#),
                        ),
                        "/v2/music/tencent/lyric?id=91" => (
                            "200 OK",
                            r#"{"code":200,"data":{"lrc":"[00:01]灯塔","yrc":"[1000,800](1000,400,0)灯(1400,400,0)塔"}}"#.into(),
                        ),
                        "/v2/music/tencent/lyric?id=92" => ("503 Service Unavailable", "{}".into()),
                        "/v2/music/tencent/lyric?id=96" => ("429 Too Many Requests", "{}".into()),
                        _ if path.starts_with("/api/search/get") => (
                            "200 OK",
                            r#"{"code":200,"result":{"songs":[{"id":93,"name":"灯塔","artists":[{"name":"歌手甲"}],"duration":240400}]}}"#.into(),
                        ),
                        _ if path.starts_with("/api/song/lyric/v1?id=93") => (
                            "200 OK",
                            r#"{"code":200,"lrc":{"lyric":"[00:01.50]灯塔"},"yrc":{"lyric":"{\"t\":0,\"c\":[{\"tx\":\"作词\"}]}\n[1500,800](1500,400,0)灯(1900,400,0)塔"}}"#.into(),
                        ),
                        _ if path.starts_with("/api/song/lyric/v1?id=94") => {
                            ("200 OK", r#"{"code":200,"pureMusic":true}"#.into())
                        }
                        _ => ("412 Precondition Failed", "{}".into()),
                    };
                    let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).await;
                });
            }
        });

        TEST_VKEYS.set(true);
        *VKEYS_DOWN_UNTIL.lock().unwrap() = None;
        let words = Source::Vkeys.fetch("91", None).await.unwrap();
        assert_eq!(words.lines[0].words.as_ref().unwrap()[1].time, 1.4);
        // 落月连不上时用直连的结果，并且歇一阵不再等它。
        let plain = Source::Vkeys.fetch("92", None).await.unwrap();
        assert_eq!(plain.lines[0].text, "灯塔's");
        assert!(plain.lines[0].translation.is_none(), "「//」不是译文");
        assert!(!vkeys_up());
        Source::Vkeys.fetch("95", None).await.unwrap();
        assert!(!seen
            .lock()
            .unwrap()
            .contains(&"false /v2/music/tencent/lyric?id=95".into()));
        // 落月限流不影响直连已经取到的歌词，下一首只走直连。
        reset_pace();
        *VKEYS_DOWN_UNTIL.lock().unwrap() = None;
        let direct = Source::Vkeys.fetch("96", None).await.unwrap();
        assert_eq!(direct.lines[0].text, "灯塔's");
        assert!(!vkeys_up());
        Source::Vkeys.fetch("97", None).await.unwrap();
        {
            let requests = seen.lock().unwrap();
            assert!(requests.contains(&"false /v2/music/tencent/lyric?id=96".into()));
            assert!(requests.contains(&"true /v2/music/tencent/lyric?id=97".into()));
            assert!(!requests.contains(&"false /v2/music/tencent/lyric?id=97".into()));
        }
        *VKEYS_DOWN_UNTIL.lock().unwrap() = None;
        let failed = Source::Vkeys.fetch("98", None).await.unwrap_err();
        assert!(is_blocked(&failed));
        assert!(!vkeys_up());
        TEST_VKEYS.set(false);
        *VKEYS_DOWN_UNTIL.lock().unwrap() = None;

        // 有逐字时间的来源胜出，同名伴奏不影响；网易云拒绝请求不影响其他来源。
        let options = |title: &str| {
            serde_json::from_value(serde_json::json!({
                "title":title,"duration":240,"lrclib":false,"netease":true,"more":true
            }))
            .unwrap()
        };
        fs::remove_file(lyrics_cache_dir().unwrap().join("91.json")).unwrap();
        let bv = "BV0000000079";
        let best = resolve_lyrics(bv, 1, false, options("歌手甲《灯塔》"))
            .await
            .unwrap();
        assert_eq!(best.song_id, "netease-93");
        let info = best.match_info.unwrap();
        assert_eq!(info.source.as_deref(), Some("netease"));
        assert_eq!(info.sync, match_info::Synchronization::Word);
        let lyrics = best.lyrics.unwrap();
        assert_eq!((lyrics.lines.len(), lyrics.lines[0].time), (1, 1.5));
        assert!(
            Source::Netease
                .fetch("netease-94", None)
                .await
                .unwrap()
                .instrumental
        );
        let error = Source::Netease
            .fetch("netease-96", None)
            .await
            .err()
            .unwrap();
        assert!(!is_blocked(&error), "{error}");

        // 以前自动选到一行多句的版本：先照常显示，再提示后台换更好的。
        write_lyrics_cache(
            "lrclib-97",
            &Lyrics::parse(
                "[00:01]雨停以后街灯亮起 我们走过旧的路口 谁还记得那年夏天\n[00:09]风吹散了没说的话 你站在原地没回头 我把名字写在墙上\n[00:17]船靠岸时天还没亮 潮水带走所有脚印 灯塔下面只剩我们".into(),
                String::new(),
                "",
            ),
        )
        .unwrap();
        {
            let guard = crate::storage::lock_storage().unwrap();
            let binding = LyricsBinding {
                song_id: "lrclib-97".into(),
                song_name: "灯塔".into(),
                singer: "歌手甲".into(),
                source: "auto".into(),
                confidence: 1.0,
                checked_at: 0,
            };
            write_auto_binding(&guard, bv, 2, binding, &Default::default()).unwrap();
        }
        let options = |more: bool| {
            serde_json::from_value(serde_json::json!({
                "title":"歌手甲《灯塔》","duration":240,"more":more
            }))
            .unwrap()
        };
        let old = resolve_lyrics(bv, 2, false, options(false)).await.unwrap();
        assert_eq!((old.song_id.as_str(), old.more), ("lrclib-97", true));
        assert!(old.lyrics.unwrap().lines.len() > 3);
        // LRCLIB 被拒绝会停掉整次查询，这里只让 QQ 音乐回答。
        let only_qq = serde_json::from_value(serde_json::json!({
            "title":"歌手甲《灯塔》","duration":240,"more":true,"lrclib":false
        }))
        .unwrap();
        let better = resolve_lyrics(bv, 2, false, only_qq).await.unwrap();
        assert_eq!(
            (better.status.as_str(), better.song_id.as_str()),
            ("auto", "91")
        );
        TEST_VKEYS.set(true);
        reset_pace();
        let search = Source::Vkeys.search("blocked", None, None).await;
        let lyrics = Source::Vkeys.fetch("99", None).await;
        TEST_VKEYS.set(false);
        assert!(search.is_err_and(|e| is_blocked(&e)));
        assert!(lyrics.is_err_and(|e| is_blocked(&e)));
        assert!(!seen
            .lock()
            .unwrap()
            .iter()
            .any(|entry| entry == "false /v2/music/tencent/search/song?word=blocked"));
        serve.abort();
        fs::remove_dir_all(root).unwrap();
    }
}
