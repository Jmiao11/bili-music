use crate::guest_playurl::GuestPlayurlClient;
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::header::{COOKIE, REFERER, USER_AGENT};
use reqwest::redirect::Policy;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;

#[path = "search/all_mode.rs"]
mod all_mode;

pub(crate) const NEGATIVE_TITLE_WORDS: &[&str] = &[
    "教学",
    "教程",
    "乐评",
    "解说",
    "解析",
    "讲解",
    "教会",
    "一节课",
    "保姆级",
    "零基础入门",
];

const SPI_URL: &str = "https://api.bilibili.com/x/frontend/finger/spi";
const SEARCH_URL: &str = "https://api.bilibili.com/x/web-interface/wbi/search/type";
const SEARCH_RESTRICTION_INITIAL_COOLDOWN: Duration = Duration::from_secs(60);
const SEARCH_RESTRICTION_EXTENDED_COOLDOWN: Duration = Duration::from_secs(300);
const SEARCH_RESTRICTION_PREFIX: &str = "SEARCH_TEMPORARILY_RESTRICTED:";

#[allow(dead_code)] // AI recommendation consumes this contract.
pub(crate) fn is_search_restricted_error(error: &str) -> bool {
    error
        .strip_prefix(SEARCH_RESTRICTION_PREFIX)
        .is_some_and(|seconds| seconds.parse::<std::num::NonZeroU64>().is_ok())
}

fn search_restriction_error(remaining: Duration) -> String {
    let seconds = remaining.as_secs() + u64::from(remaining.subsec_nanos() != 0);
    format!("{SEARCH_RESTRICTION_PREFIX}{}", seconds.max(1))
}

#[derive(Default)]
struct SearchCooldownState {
    // Keep an expired deadline until a post-cooldown success so the next restriction uses the longer cooldown.
    until: Option<Instant>,
    epoch: u64,
}

#[derive(Clone)]
pub struct SearchClient {
    client: reqwest::Client,
    cookie_path: PathBuf,
    guest: Arc<GuestPlayurlClient>,
    wbi_cache: Arc<RwLock<Option<CachedWbiKey>>>,
    cooldown: Arc<Mutex<SearchCooldownState>>,
    #[cfg(test)]
    test_server: Option<SearchTestServer>,
}

#[cfg(test)]
#[derive(Clone)]
struct SearchTestServer {
    origin: String,
    now: Arc<Mutex<Instant>>,
}

#[derive(Clone)]
struct CachedWbiKey {
    mixin_key: String,
    fetched_at: Instant,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchVideo {
    pub bvid: String,
    pub title: String,
    pub uploader: String,
    pub thumbnail_url: String,
    pub duration_seconds: u64,
    pub play_count: Option<u64>,
    pub pubdate: Option<u64>,
}

enum SearchAttemptError {
    Restricted,
    RefreshWbi(String),
    Fatal(String),
}

impl SearchClient {
    pub fn new(cookie_path: PathBuf, guest: Arc<GuestPlayurlClient>) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30))
            .redirect(Policy::none())
            .build()
            .map_err(|error| format!("failed to create Bilibili search client: {error}"))?;

        Ok(Self {
            client,
            cookie_path,
            guest,
            wbi_cache: Arc::new(RwLock::new(None)),
            cooldown: Arc::new(Mutex::new(SearchCooldownState::default())),
            #[cfg(test)]
            test_server: None,
        })
    }

    #[allow(dead_code)]
    pub async fn search_videos(&self, keyword: &str) -> Result<Vec<SearchVideo>, String> {
        self.search_videos_page(keyword, 1, None, None, None, true)
            .await
    }

    pub async fn search_videos_page(
        &self,
        keyword: &str,
        page: u32,
        tids: Option<u32>,
        order: Option<&str>,
        sort_mode: Option<&str>,
        rerank: bool,
    ) -> Result<Vec<SearchVideo>, String> {
        let started_epoch = self.check_search_cooldown()?;
        let keyword = keyword.trim();
        if keyword.is_empty() {
            return Err("search keyword cannot be empty".to_owned());
        }
        if keyword.chars().count() > 100 {
            return Err("search keyword is too long (maximum 100 characters)".to_owned());
        }
        if page == 0 {
            return Err("search page must be greater than 0".to_owned());
        }
        let order = normalize_search_order(order)?;
        let sort_mode = SortMode::parse(sort_mode)?;

        let first_keys = self.wbi_key(false).await?;
        let results = match self
            .search_once(keyword, page, tids, order, &first_keys)
            .await
        {
            Err(SearchAttemptError::RefreshWbi(first_error)) => {
                let refreshed_keys = self.wbi_key(true).await?;
                self.search_once(keyword, page, tids, order, &refreshed_keys)
                    .await
                    .map_err(|error| match error {
                        SearchAttemptError::RefreshWbi(second_error) => SearchAttemptError::Fatal(format!(
                            "Bilibili rejected the refreshed WBI signature: {second_error}; first error: {first_error}"
                        )),
                        error => error,
                    })
            }
            results => results,
        };
        match results {
            Ok(results) => {
                self.clear_search_cooldown(started_epoch);
                Ok(rank_search_response(keyword, results, rerank, sort_mode))
            }
            Err(SearchAttemptError::Restricted) => Err(self.start_search_cooldown()),
            Err(SearchAttemptError::Fatal(error) | SearchAttemptError::RefreshWbi(error)) => {
                Err(error)
            }
        }
    }

    fn search_now(&self) -> Instant {
        #[cfg(test)]
        if let Some(server) = &self.test_server {
            return *server.now.lock().unwrap();
        }
        Instant::now()
    }

    fn check_search_cooldown(&self) -> Result<u64, String> {
        let state = self.cooldown.lock().unwrap();
        match state
            .until
            .and_then(|until| until.checked_duration_since(self.search_now()))
        {
            Some(remaining) if !remaining.is_zero() => Err(search_restriction_error(remaining)),
            _ => Ok(state.epoch),
        }
    }

    fn clear_search_cooldown(&self, started_epoch: u64) {
        let mut state = self.cooldown.lock().unwrap();
        if state.epoch != started_epoch {
            return;
        }
        if state.until.is_some_and(|until| until > self.search_now()) {
            return;
        }
        state.until = None;
    }

    fn start_search_cooldown(&self) -> String {
        let mut state = self.cooldown.lock().unwrap();
        let now = self.search_now();
        if let Some(until) = state.until {
            // Concurrent replies from the same window do not extend it.
            if until > now {
                return search_restriction_error(until - now);
            }
        }
        let duration = if state.until.is_some() {
            SEARCH_RESTRICTION_EXTENDED_COOLDOWN
        } else {
            SEARCH_RESTRICTION_INITIAL_COOLDOWN
        };
        state.epoch = state.epoch.wrapping_add(1);
        state.until = Some(now + duration);
        search_restriction_error(duration)
    }

    async fn search_once(
        &self,
        keyword: &str,
        page: u32,
        tids: Option<u32>,
        order: &str,
        mixin_key: &str,
    ) -> Result<Vec<RawSearchVideo>, SearchAttemptError> {
        let mut params = BTreeMap::new();
        params.insert("duration".to_owned(), "0".to_owned());
        params.insert("keyword".to_owned(), keyword.to_owned());
        params.insert("order".to_owned(), order.to_owned());
        params.insert("page".to_owned(), page.to_string());
        params.insert("search_type".to_owned(), "video".to_owned());
        params.insert("tids".to_owned(), tids.unwrap_or(0).to_string());
        let wts = unix_timestamp();
        let signed_query = crate::wbi::sign_parameters(params, mixin_key, wts);
        #[cfg(debug_assertions)]
        eprintln!(
            "[search-diag] request keyword={keyword} page={page} order={order} tids={}",
            tids.unwrap_or(0)
        );
        self.check_search_cooldown()
            .map_err(SearchAttemptError::Fatal)?;
        let cookie_header = self
            .cookie_header()
            .await
            .map_err(SearchAttemptError::Fatal)?;
        self.check_search_cooldown()
            .map_err(SearchAttemptError::Fatal)?;

        let search_url = SEARCH_URL.to_owned();
        #[cfg(test)]
        let search_url = self
            .test_server
            .as_ref()
            .map_or(search_url, |server| format!("{}/search", server.origin));
        let response = self
            .client
            .get(format!("{search_url}?{signed_query}"))
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .header(COOKIE, cookie_header)
            .send()
            .await
            .map_err(|error| {
                SearchAttemptError::Fatal(format!("Bilibili search request failed: {error}"))
            })?;

        if response.status() == reqwest::StatusCode::PRECONDITION_FAILED {
            return Err(SearchAttemptError::Restricted);
        }
        let status = response.status();
        let body = response.json::<Value>().await;
        if body.as_ref().is_ok_and(has_search_restriction) {
            return Err(SearchAttemptError::Restricted);
        }
        if !status.is_success() {
            return Err(SearchAttemptError::Fatal(format!(
                "Bilibili search returned HTTP {status}"
            )));
        }

        let body = body.map_err(|error| {
            SearchAttemptError::Fatal(format!("invalid Bilibili search response: {error}"))
        })?;
        let envelope: SearchEnvelope = serde_json::from_value(body).map_err(|error| {
            SearchAttemptError::Fatal(format!("invalid Bilibili search response: {error}"))
        })?;
        #[cfg(debug_assertions)]
        eprintln!("[search-diag] response code={}", envelope.code);
        if envelope.code != 0 {
            let details = format!("code {}: {}", envelope.code, envelope.message);
            if crate::wbi::should_refresh_wbi(envelope.code, &envelope.message, false) {
                return Err(SearchAttemptError::RefreshWbi(details));
            }
            return Err(SearchAttemptError::Fatal(format!(
                "Bilibili search failed with {details}"
            )));
        }

        let data = envelope.data.ok_or_else(|| {
            SearchAttemptError::Fatal("Bilibili search response has no data".to_owned())
        })?;

        #[cfg(debug_assertions)]
        {
            let raw_count = data.result.len();
            eprintln!("[search-diag] raw result count={raw_count}");
            for raw in &data.result {
                let drop_reason = if raw.kind.as_deref().is_some_and(|kind| kind != "video") {
                    Some("kind不符")
                } else if raw.bvid.is_none() {
                    Some("缺bvid")
                } else if !raw.bvid.as_deref().is_some_and(is_valid_bvid) {
                    Some("bvid非法")
                } else if raw.title.is_none() {
                    Some("缺title")
                } else if raw.author.is_none() {
                    Some("缺author")
                } else if raw.pic.is_none() {
                    Some("缺pic")
                } else if raw.duration.is_none() {
                    Some("缺duration")
                } else if !raw
                    .duration
                    .as_deref()
                    .is_some_and(|value| parse_duration(value).is_some())
                {
                    Some("时长解析失败")
                } else {
                    None
                };
                if let Some(reason) = drop_reason {
                    eprintln!(
                        "[search-diag] dropped bvid={:?} title={:?} reason={reason}",
                        raw.bvid, raw.title
                    );
                }
            }
        }

        Ok(data.result)
    }

    async fn wbi_key(&self, force_refresh: bool) -> Result<String, String> {
        if !force_refresh {
            let cache = self.wbi_cache.read().await;
            if let Some(cached) = cache.as_ref() {
                if cached.fetched_at.elapsed() < crate::wbi::WBI_CACHE_TTL {
                    return Ok(cached.mixin_key.clone());
                }
            }
        }

        self.check_search_cooldown()?;
        let cookie_header = self.cookie_header().await?;
        self.check_search_cooldown()?;
        let mixin_key = self.fetch_wbi_key(&cookie_header).await?;

        *self.wbi_cache.write().await = Some(CachedWbiKey {
            mixin_key: mixin_key.clone(),
            fetched_at: Instant::now(),
        });
        Ok(mixin_key)
    }

    async fn fetch_wbi_key(&self, cookie_header: &str) -> Result<String, String> {
        #[cfg(test)]
        if let Some(server) = &self.test_server {
            return self
                .client
                .get(format!("{}/nav", server.origin))
                .header(COOKIE, cookie_header)
                .send()
                .await
                .expect("connect to test WBI endpoint")
                .error_for_status()
                .expect("test WBI endpoint should respond successfully")
                .text()
                .await
                .map_err(|error| error.to_string());
        }
        crate::wbi::fetch_mixin_key(&self.client, Some(cookie_header)).await
    }

    async fn cookie_header(&self) -> Result<String, String> {
        #[cfg(test)]
        if self.test_server.is_some() {
            return Ok("buvid3=synthetic".to_owned());
        }
        match self.guest.guest_cookie_header().await {
            Ok(header) if header.contains("buvid3=") => return Ok(header),
            Ok(header) => {
                eprintln!(
                    "[search] guest identity did not include buvid3; falling back to buvid-only cookies.txt/SPI"
                );
                if !header.trim().is_empty() {
                    eprintln!("[search] ignored guest cookie header without buvid3");
                }
            }
            Err(error) => {
                eprintln!(
                    "[search] failed to obtain guest identity for search; falling back to buvid-only cookies.txt/SPI: {error}"
                );
            }
        }

        let mut cookies = read_optional_buvid_cookies(&self.cookie_path, "api.bilibili.com");
        if !cookies.contains_key("buvid3") {
            let issued = self.issue_buvid(&cookies).await?;
            cookies.extend(issued);
        }
        if !cookies.contains_key("buvid3") {
            return Err(
                "Bilibili did not issue a guest buvid3 for search, and the buvid-only fallback also failed"
                    .to_owned(),
            );
        }

        Ok(cookies
            .into_iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; "))
    }

    async fn issue_buvid(
        &self,
        existing: &BTreeMap<String, String>,
    ) -> Result<BTreeMap<String, String>, String> {
        let mut request = self
            .client
            .get(SPI_URL)
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER);
        if !existing.is_empty() {
            let header = existing
                .iter()
                .map(|(name, value)| format!("{name}={value}"))
                .collect::<Vec<_>>()
                .join("; ");
            request = request.header(COOKIE, header);
        }

        let response = request
            .send()
            .await
            .map_err(|error| format!("failed to request buvid3: {error}"))?;
        if response.status().as_u16() == 412 {
            return Err("Bilibili rejected the buvid3 request with HTTP 412".to_owned());
        }
        let envelope: SpiEnvelope = response
            .json()
            .await
            .map_err(|error| format!("invalid buvid3 response: {error}"))?;
        if envelope.code != 0 {
            return Err(format!(
                "failed to request buvid3 (code {}): {}",
                envelope.code, envelope.message
            ));
        }

        let mut issued = BTreeMap::new();
        issued.insert("buvid3".to_owned(), envelope.data.b_3);
        if !envelope.data.b_4.is_empty() {
            issued.insert("buvid4".to_owned(), envelope.data.b_4);
        }
        Ok(issued)
    }
}

impl SearchVideo {
    fn from_raw(raw: RawSearchVideo) -> Option<Self> {
        if raw.kind.as_deref().is_some_and(|kind| kind != "video") {
            return None;
        }
        let bvid = raw.bvid?;
        if !is_valid_bvid(&bvid) {
            return None;
        }

        Some(Self {
            bvid,
            title: clean_title(&raw.title?),
            uploader: raw.author?,
            thumbnail_url: normalize_thumbnail_url(&raw.pic?),
            duration_seconds: parse_duration(&raw.duration?)?,
            play_count: raw.play,
            pubdate: raw.pubdate,
        })
    }
}

#[derive(Deserialize)]
struct SpiEnvelope {
    code: i64,
    message: String,
    data: SpiData,
}

#[derive(Deserialize)]
struct SpiData {
    b_3: String,
    b_4: String,
}

#[derive(Deserialize)]
struct SearchEnvelope {
    code: i64,
    message: String,
    data: Option<SearchData>,
}

#[derive(Deserialize)]
struct SearchData {
    #[serde(default)]
    result: Vec<RawSearchVideo>,
}

fn has_search_restriction(body: &Value) -> bool {
    if matches!(body.get("code").and_then(Value::as_i64), Some(-412 | -352)) {
        return true;
    }
    [Some(body), body.get("data")]
        .into_iter()
        .flatten()
        .any(|scope| {
            ["v_voucher", "captcha", "geetest", "ga_data"]
                .into_iter()
                .filter_map(|name| scope.get(name))
                .any(|value| match value {
                    Value::Null => false,
                    Value::Bool(value) => *value,
                    Value::String(value) => !value.trim().is_empty(),
                    Value::Array(value) => !value.is_empty(),
                    Value::Object(value) => !value.is_empty(),
                    Value::Number(value) => value.as_f64().is_some_and(|value| value != 0.0),
                })
        })
}

#[derive(Deserialize)]
struct RawSearchVideo {
    #[serde(rename = "type")]
    kind: Option<String>,
    bvid: Option<String>,
    title: Option<String>,
    author: Option<String>,
    pic: Option<String>,
    duration: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_u64_lossy")]
    play: Option<u64>,
    #[serde(default, deserialize_with = "deserialize_optional_u64_lossy")]
    pubdate: Option<u64>,
    #[serde(default, deserialize_with = "deserialize_optional_string_lossy")]
    description: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_string_lossy")]
    tag: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_u64_lossy")]
    typeid: Option<u64>,
    #[serde(default, deserialize_with = "deserialize_optional_string_lossy")]
    typename: Option<String>,
}

fn deserialize_optional_string_lossy<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    match serde_json::Value::deserialize(deserializer)? {
        serde_json::Value::String(value) => Ok(Some(value)),
        _ => Ok(None),
    }
}

fn deserialize_optional_u64_lossy<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    let Some(value) = value else {
        return Ok(None);
    };
    let parsed = match value {
        serde_json::Value::Number(number) => number
            .as_u64()
            .or_else(|| number.as_i64().and_then(|value| u64::try_from(value).ok())),
        serde_json::Value::String(value) => value
            .trim()
            .parse::<i64>()
            .ok()
            .and_then(|value| u64::try_from(value).ok()),
        _ => None,
    };
    Ok(parsed)
}

fn read_netscape_cookies(path: &Path, host: &str) -> Result<BTreeMap<String, String>, String> {
    let contents = fs::read_to_string(path)
        .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
    let now = unix_timestamp();
    let mut cookies = BTreeMap::new();

    for original_line in contents.lines() {
        let line = if let Some(line) = original_line.strip_prefix("#HttpOnly_") {
            line
        } else if original_line.starts_with('#') || original_line.trim().is_empty() {
            continue;
        } else {
            original_line
        };
        let fields: Vec<&str> = line.splitn(7, '\t').collect();
        if fields.len() != 7 {
            continue;
        }

        let domain = fields[0].trim_start_matches('.').to_ascii_lowercase();
        let domain_matches = host == domain || host.ends_with(&format!(".{domain}"));
        let expires_at = fields[4].parse::<u64>().unwrap_or(0);
        if !domain_matches || (expires_at != 0 && expires_at <= now) || fields[5].is_empty() {
            continue;
        }
        cookies.insert(fields[5].to_owned(), fields[6].to_owned());
    }

    Ok(cookies)
}

fn read_optional_buvid_cookies(path: &Path, host: &str) -> BTreeMap<String, String> {
    match read_netscape_cookies(path, host) {
        Ok(cookies) => cookies
            .into_iter()
            .filter(|(name, _)| is_buvid_cookie(name))
            .collect(),
        Err(error) => {
            eprintln!(
                "[search] ignoring optional buvid-only cookies fallback at {}: {error}",
                path.display()
            );
            BTreeMap::new()
        }
    }
}

fn is_buvid_cookie(name: &str) -> bool {
    matches!(name, "buvid3" | "buvid4" | "b_nut")
}

fn clean_title(value: &str) -> String {
    let without_highlights = value
        .replace("<em class=\"keyword\">", "")
        .replace("<em class='keyword'>", "")
        .replace("</em>", "");
    html_escape::decode_html_entities(&without_highlights).into_owned()
}

pub(crate) fn normalize_thumbnail_url(value: &str) -> String {
    let value = value.trim();
    if value.starts_with("//") {
        format!("https:{value}")
    } else if let Some(value) = value.strip_prefix("http://") {
        format!("https://{value}")
    } else {
        value.to_owned()
    }
}

pub(crate) fn parse_duration(value: &str) -> Option<u64> {
    let parts: Vec<u64> = value
        .split(':')
        .map(str::parse)
        .collect::<Result<_, _>>()
        .ok()?;
    if parts.is_empty() || parts.len() > 3 || parts.iter().skip(1).any(|part| *part >= 60) {
        return None;
    }
    parts
        .into_iter()
        .try_fold(0u64, |total, part| total.checked_mul(60)?.checked_add(part))
}

fn is_valid_bvid(value: &str) -> bool {
    value.len() == 12
        && value.starts_with("BV")
        && value[2..].bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn normalize_search_order(order: Option<&str>) -> Result<&'static str, String> {
    match order.unwrap_or("totalrank") {
        "totalrank" => Ok("totalrank"),
        "click" => Ok("click"),
        other => Err(format!("unsupported Bilibili search order: {other}")),
    }
}

#[derive(Clone, Copy)]
struct SearchScore {
    total: f64,
    // Component scores are read by debug-only search diagnostics.
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    containment: f64,
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    duration: f64,
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    phrase_match: f64,
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    original_position: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SortMode {
    #[default]
    All,
    Single,
    Collection,
}

impl SortMode {
    fn parse(value: Option<&str>) -> Result<Self, String> {
        match value.unwrap_or("all") {
            "all" => Ok(Self::All),
            "single" => Ok(Self::Single),
            "collection" => Ok(Self::Collection),
            other => Err(format!("unsupported search sort mode: {other}")),
        }
    }
}

struct ScoredSearchVideo {
    original_index: usize,
    score: SearchScore,
    item: SearchVideo,
}

const SINGLE_SECONDS: std::ops::RangeInclusive<u64> = 90..=600;
const LOOP_MIN_SECONDS: u64 = 900;
const COLLECTION_TITLE_MIN_SECONDS: u64 = 660;
const COLLECTION_METADATA_MIN_SECONDS: u64 = 1_200;
const LONG_PROGRAM_MIN_SECONDS: u64 = 1_500;
const LEARNING_MARKERS: &[&str] = &[
    "教学",
    "教程",
    "讲解",
    "指法",
    "广场舞",
    "光遇",
    "扒谱",
    "扒带",
    "乐评",
    "解说",
    "音高测量",
    "总谱",
    "曲谱",
    "鼓谱",
    "学不会",
    "零基础",
    "0基础",
    "网课",
];
const COLLECTION_MARKERS: &[&str] = &[
    "合集", "合辑", "全集", "曲集", "串烧", "组曲", "精选", "歌单", "盘点", "playlist",
];

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
enum ContentType {
    Uncertain,
    Single,
    Collection,
    SingleLoop,
}

impl ContentType {
    fn priority(self, mode: SortMode) -> u8 {
        match (mode, self) {
            (SortMode::Single, Self::Single) | (SortMode::Collection, Self::Collection) => 0,
            (_, Self::Uncertain) => 1,
            (_, Self::SingleLoop) => 2,
            _ => 3,
        }
    }
}

fn contains_any(text: &str, markers: &[&str]) -> bool {
    markers.iter().any(|marker| text.contains(marker))
}

fn content_text(text: &str) -> String {
    text.chars()
        .map(search_to_halfwidth)
        .map(fold_math_latin)
        .flat_map(char::to_lowercase)
        .collect()
}

fn fold_math_latin(character: char) -> char {
    let code = character as u32;
    let (base, alphabet) = match code {
        // The original letters for these holes are outside this Unicode block.
        0x1D455 | 0x1D49D | 0x1D4A0 | 0x1D4A1 | 0x1D4A3 | 0x1D4A4 | 0x1D4A7 | 0x1D4A8 | 0x1D4AD
        | 0x1D4BA | 0x1D4BC | 0x1D4C4 | 0x1D506 | 0x1D50B | 0x1D50C | 0x1D515 | 0x1D51D
        | 0x1D53A | 0x1D53F | 0x1D545 | 0x1D547 | 0x1D548 | 0x1D549 | 0x1D551 => return character,
        0x1D7CE..=0x1D7FF => return char::from(b'0' + ((code - 0x1D7CE) % 10) as u8),
        0x1D6A4 => return 'i',
        0x1D6A5 => return 'j',
        0x1D400..=0x1D6A3 => {
            let offset = code - 0x1D400;
            if offset % 52 < 26 {
                (code - offset % 52, b'A')
            } else {
                (code - offset % 52 + 26, b'a')
            }
        }
        _ => return character,
    };
    char::from(alphabet + (code - base) as u8)
}

fn track_title_evidence(title: &str) -> (String, usize, bool) {
    const SOURCE_PREFIXES: &[&str] = &[
        "专辑",
        "出自",
        "选自",
        "电影",
        "电视剧",
        "剧集",
        "游戏",
        "动画",
        "演唱会",
        "配乐",
        "原声",
        "ost",
        "主题曲",
        "片头曲",
        "片尾曲",
        "配上",
    ];
    const SOURCE_SUFFIXES: &[&str] = &[
        "演唱会",
        "经典配乐",
        "配乐",
        "主题曲",
        "片头曲",
        "片尾曲",
        "原声带",
        "游戏原声",
        "电影原声",
    ];
    let quotes: Vec<_> = title
        .match_indices('《')
        .filter_map(|(start, _)| {
            let body_start = start + '《'.len_utf8();
            let (name, _) = title[body_start..].split_once('》')?;
            (!name.contains('《')).then_some((
                start,
                body_start + name.len() + '》'.len_utf8(),
                name.trim(),
            ))
        })
        .collect();
    let punctuation =
        |ch: char| ch.is_whitespace() || matches!(ch, ':' | '-' | '|' | '(' | ')' | '[' | ']');
    let mut soundtrack_refs = vec![false; quotes.len()];
    for index in (0..quotes.len()).rev() {
        let end = quotes[index].1;
        let next = quotes.get(index + 1).map_or(title.len(), |quote| quote.0);
        let tail = title[end..next].trim_matches(punctuation);
        soundtrack_refs[index] = ["经典配乐", "配乐", "电影原声", "游戏原声"]
            .iter()
            .any(|suffix| tail.starts_with(suffix))
            || (matches!(tail, "" | "、") && soundtrack_refs.get(index + 1).copied() == Some(true));
    }
    let joined = |gap: &str| {
        matches!(
            gap.trim_matches(punctuation),
            "+" | "&" | "、" | "/" | "串烧"
        )
    };
    let ascii_name = |name: &str| {
        let latin = name.chars().filter(char::is_ascii_alphabetic).count();
        latin > 0 && 2 * latin >= name.chars().filter(|ch| ch.is_alphabetic()).count()
    };
    let chinese_name = |name: &str| name.chars().any(|ch| matches!(ch, '\u{3400}'..='\u{9fff}'));

    let mut scoring_title = String::with_capacity(title.len());
    let mut names = HashSet::new();
    let mut connected = HashSet::new();
    let mut connected_three = false;
    let mut previous_name = None;
    let mut end = 0;
    for (index, &(start, next_end, name)) in quotes.iter().enumerate() {
        let before = &title[end..start];
        let after = &title[next_end..quotes.get(index + 1).map_or(title.len(), |quote| quote.0)];
        let prefix = before.trim_end_matches(punctuation);
        let suffix = after.trim_start_matches(punctuation);
        let source_prefix = SOURCE_PREFIXES.iter().any(|word| prefix.ends_with(word));
        let source_suffix = SOURCE_SUFFIXES.iter().any(|word| suffix.starts_with(word))
            && (index + 1 == quotes.len()
                || !SOURCE_PREFIXES
                    .iter()
                    .any(|word| suffix.trim_end_matches(punctuation) == *word));
        scoring_title.push_str(before);
        if source_prefix || source_suffix || soundtrack_refs[index] {
            scoring_title.push(' ');
            connected.clear();
            previous_name = None;
        } else {
            scoring_title.push_str(&title[start..next_end]);
            let neighboring_translation = previous_name.is_some_and(|previous: &str| {
                (before.trim_matches(punctuation).is_empty()
                    || before.trim_start().starts_with('(')
                    || (quotes.len() == 2 && before.trim() == "/"))
                    && ((ascii_name(previous) && chinese_name(name))
                        || (chinese_name(previous) && ascii_name(name)))
            });
            if !joined(before) {
                connected.clear();
            }
            if !neighboring_translation && !name.is_empty() {
                names.insert(name);
                connected.insert(name);
                connected_three |= connected.len() >= 3;
            }
            previous_name = Some(name);
        }
        end = next_end;
    }
    scoring_title.push_str(&title[end..]);
    (scoring_title, names.len(), connected_three)
}

// ASCII counts next to a unit distinguish "20 首" or "3 个版本" from a bare numeral.
fn has_counted_suffix(text: &str, units: &[&str], limits: std::ops::RangeInclusive<u32>) -> bool {
    for (index, ch) in text.char_indices() {
        if !ch.is_ascii_digit() || index > 0 && text.as_bytes()[index - 1].is_ascii_digit() {
            continue;
        }
        let digits = text[index..].bytes().take_while(u8::is_ascii_digit).count();
        let suffix = text[index + digits..].trim_start();
        if units.iter().any(|unit| {
            let Some(rest) = suffix.strip_prefix(unit) else {
                return false;
            };
            if *unit != "p" {
                return true;
            }
            let preceded_by_ascii_word = text[..index]
                .chars()
                .next_back()
                .is_some_and(|ch| ch.is_ascii_alphanumeric());
            !preceded_by_ascii_word && !rest.starts_with(|ch: char| ch.is_ascii_alphanumeric())
        }) && text[index..index + digits]
            .parse()
            .is_ok_and(|value| limits.contains(&value))
        {
            return true;
        }
    }
    false
}

// P1/P2 and numbered part counts are separate from common resolution/frame-rate tokens.
fn has_numbered_part(text: &str, first_part: u8) -> bool {
    text.match_indices('p').any(|(index, _)| {
        let before = text[..index].chars().next_back();
        let after = text.as_bytes().get(index + 1);
        !before.is_some_and(|ch| ch.is_ascii_alphanumeric())
            && after.is_some_and(|digit| (first_part..=b'9').contains(digit))
    })
}

fn has_track_timestamps(description: &str) -> bool {
    let mut timestamps = HashSet::new();
    for line in description.lines() {
        let line = line.trim_start_matches(|ch: char| ch.is_whitespace() || "[【(".contains(ch));
        let Some((minutes, tail)) = line.split_once(':') else {
            continue;
        };
        let (Ok(minutes), Some(seconds), Some(track)) =
            (minutes.parse::<u32>(), tail.get(..2), tail.get(2..))
        else {
            continue;
        };
        let Ok(seconds) = seconds.parse::<u32>() else {
            continue;
        };
        let track_name =
            track.trim_start_matches(|ch: char| ch.is_whitespace() || "]】).-—:、".contains(ch));
        // Require the timestamp and a separated name, not a chapter time or a clock alone.
        if minutes <= 999
            && seconds < 60
            && track_name.len() < track.len()
            && track_name.starts_with(|ch: char| ch.is_alphabetic() || ch == '《')
        {
            timestamps.insert(minutes * 60 + seconds);
            if timestamps.len() >= 3 {
                return true;
            }
        }
    }
    false
}

fn classify_search_content(
    video: &SearchVideo,
    description: &str,
    tag: &str,
    typeid: Option<u64>,
    typename: &str,
) -> ContentType {
    let title = content_text(&video.title);
    let description = content_text(description);
    let tag = content_text(tag);
    let typename = content_text(typename);
    let seconds = video.duration_seconds;
    // Learning, notation and commentary titles don't establish a playable music format.
    if contains_any(&title, LEARNING_MARKERS)
        || ((typeid == Some(244) || typename.contains("教学"))
            && contains_any(&tag, LEARNING_MARKERS))
    {
        return ContentType::Uncertain;
    }

    // A real tracklist or an explicit upload describing added parts is stronger than duration.
    if has_track_timestamps(&description)
        || (contains_any(&description, &["更新", "新增"]) && has_numbered_part(&description, b'2'))
    {
        return ContentType::Collection;
    }

    let (title, tracks, connected_three) = track_title_evidence(&title);
    let collection_words = contains_any(&title, COLLECTION_MARKERS) || title.contains("专辑");
    let distinct_tracks = connected_three || (tracks >= 2 && (collection_words || seconds >= 600));
    let counted_tracks = has_counted_suffix(&title, &["首", "个版本"], 2..=999);
    let multipart =
        contains_any(&title, &["全p", "分p", "多p"]) || has_counted_suffix(&title, &["p"], 2..=300);
    let collection_title = contains_any(&title, COLLECTION_MARKERS)
        || has_numbered_part(&title, b'1')
        || has_counted_suffix(&title, &["首", "个版本"], 1..=999)
        || (title.contains("top") && title.chars().any(|ch| ch.is_ascii_digit()));
    // Explicit tracks/parts beat descriptions such as “每首值得循环”.
    if distinct_tracks
        || ((counted_tracks || multipart || contains_any(&title, &["串烧", "组曲"]))
            && seconds >= 420)
    {
        return ContentType::Collection;
    }

    let loop_title = contains_any(&title, &["循环", "单循", "一小时", "一个小时", "loop"])
        || has_counted_suffix(&title, &["小时"], 1..=999);
    // “循环歌单” can mean one recurring song, but multi-track language wins.
    if loop_title
        && seconds >= LOOP_MIN_SECONDS
        && tracks <= 1
        && !contains_any(
            &title,
            &["合集", "合辑", "全专", "盘点", "串烧", "精选", "专辑"],
        )
        && (tracks == 1 || !contains_any(&title, &["歌单", "背景音乐"]))
    {
        return ContentType::SingleLoop;
    }

    // Advertising terms alone are weak, so require a longer recording or corroborating metadata.
    if (seconds >= COLLECTION_TITLE_MIN_SECONDS && collection_title)
        || (seconds >= COLLECTION_METADATA_MIN_SECONDS
            && (contains_any(
                &tag,
                &[
                    "歌曲合集",
                    "音乐合集",
                    "精选合集",
                    "优质歌单",
                    "专辑",
                    "串烧",
                ],
            ) || contains_any(&title, &["专辑", "演唱会", "原声带", "ost", "套装"])))
        || (seconds >= LONG_PROGRAM_MIN_SECONDS
            && !loop_title
            && tracks == 0
            && contains_any(&typename, &["音乐", "mv", "现场"])
            && !contains_any(&tag, LEARNING_MARKERS))
    {
        return ContentType::Collection;
    }

    // A normal track length is useful only when the title has no material conflicting evidence.
    if SINGLE_SECONDS.contains(&seconds)
        && tracks <= 1
        && !collection_title
        && !contains_any(
            &title,
            &[
                "ニコカラ",
                "纯k投屏",
                "剪辑",
                "片段",
                "现场花絮",
                "慢速练习",
            ],
        )
        && !(title.contains("前奏") && title.contains("示范"))
    {
        return ContentType::Single;
    }
    ContentType::Uncertain
}

fn rank_search_response(
    keyword: &str,
    results: Vec<RawSearchVideo>,
    enabled: bool,
    sort_mode: SortMode,
) -> Vec<SearchVideo> {
    if enabled && sort_mode == SortMode::All {
        return all_mode::rank(keyword, results);
    }
    let mut content_types = Vec::new();
    let items: Vec<_> = results
        .into_iter()
        .filter_map(|mut raw| {
            let description = raw.description.take();
            let tag = raw.tag.take();
            let typeid = raw.typeid;
            let typename = raw.typename.take();
            let video = SearchVideo::from_raw(raw)?;
            if enabled {
                content_types.push(classify_search_content(
                    &video,
                    description.as_deref().unwrap_or_default(),
                    tag.as_deref().unwrap_or_default(),
                    typeid,
                    typename.as_deref().unwrap_or_default(),
                ));
            }
            Some(video)
        })
        .collect();
    #[cfg(debug_assertions)]
    eprintln!("[search-diag] filtered result count={}", items.len());

    if content_types.is_empty() {
        return rerank_search_results(keyword, items, enabled, sort_mode);
    }
    score_search_results_with_types(
        keyword,
        items,
        enabled,
        sort_mode,
        penalize_search_titles(keyword),
        &content_types,
    )
}

fn rerank_search_results(
    keyword: &str,
    items: Vec<SearchVideo>,
    enabled: bool,
    sort_mode: SortMode,
) -> Vec<SearchVideo> {
    score_search_results(
        keyword,
        items,
        enabled,
        sort_mode,
        penalize_search_titles(keyword),
    )
}

fn penalize_search_titles(keyword: &str) -> bool {
    const INTENT: [&str; 6] = ["教程", "教学", "乐评", "解说", "解析", "讲解"];
    !contains_any(keyword, &INTENT)
}

fn score_search_results(
    keyword: &str,
    items: Vec<SearchVideo>,
    enabled: bool,
    sort_mode: SortMode,
    penalize_titles: bool,
) -> Vec<SearchVideo> {
    score_search_results_with_types(keyword, items, enabled, sort_mode, penalize_titles, &[])
}

fn score_search_results_with_types(
    keyword: &str,
    items: Vec<SearchVideo>,
    enabled: bool,
    sort_mode: SortMode,
    penalize_titles: bool,
    content_types: &[ContentType],
) -> Vec<SearchVideo> {
    #[cfg(debug_assertions)]
    eprintln!("[search-diag] rerank sort_mode={sort_mode:?}");
    if !enabled {
        return items;
    }

    let normalized_keyword = normalize_search_text(keyword);
    let long_audio_intent = ["合集", "歌单", "playlist", "纯音乐", "小时", "循环"]
        .iter()
        .any(|marker| normalized_keyword.contains(marker));
    let total_items = items.len();
    let mut scored: Vec<_> = items
        .into_iter()
        .enumerate()
        .map(|(index, item)| {
            let normalized_title = normalize_search_text(&item.title);
            let containment = keyword_containment(&normalized_keyword, &normalized_title);
            let duration = match sort_mode {
                SortMode::All => duration_score(item.duration_seconds, long_audio_intent),
                SortMode::Single => duration_score(item.duration_seconds, false),
                SortMode::Collection => collection_duration_score(item.duration_seconds),
            };
            let phrase_match = exact_phrase_match_score(keyword, &normalized_title);
            let original_position = 1.0 - index as f64 / total_items as f64;
            let penalty = if penalize_titles
                && NEGATIVE_TITLE_WORDS
                    .iter()
                    .any(|word| item.title.contains(word))
            {
                0.12
            } else {
                0.0
            };
            ScoredSearchVideo {
                original_index: index,
                score: SearchScore {
                    total: containment * 0.60
                        + duration * 0.20
                        + phrase_match * 0.10
                        + original_position * 0.10
                        - penalty,
                    containment,
                    duration,
                    phrase_match,
                    original_position,
                },
                item,
            }
        })
        .collect();

    stable_sort_scored_results(&mut scored);
    if !content_types.is_empty() {
        // Stable grouping preserves each mode's existing score and tie order within a type.
        scored.sort_by_key(|entry| content_types[entry.original_index].priority(sort_mode));
    }
    #[cfg(debug_assertions)]
    for (final_index, entry) in scored.iter().enumerate() {
        let title_preview: String = entry.item.title.chars().take(20).collect();
        eprintln!(
            "[search-diag] rerank final={} original={} score={:.6} containment={:.6} duration={:.6} phrase_match={:.6} position={:.6} title={:?}",
            final_index + 1,
            entry.original_index + 1,
            entry.score.total,
            entry.score.containment,
            entry.score.duration,
            entry.score.phrase_match,
            entry.score.original_position,
            title_preview
        );
    }

    scored.into_iter().map(|entry| entry.item).collect()
}

fn stable_sort_scored_results(items: &mut [ScoredSearchVideo]) {
    items.sort_by(|left, right| right.score.total.total_cmp(&left.score.total));
}

fn normalize_search_text(value: &str) -> String {
    value
        .chars()
        .map(search_to_halfwidth)
        .flat_map(char::to_lowercase)
        .filter(|character| character.is_alphanumeric())
        .collect()
}

fn search_to_halfwidth(character: char) -> char {
    match character {
        '\u{3000}' => ' ',
        '\u{FF01}'..='\u{FF5E}' => char::from_u32(character as u32 - 0xFEE0).unwrap_or(character),
        _ => character,
    }
}

fn keyword_containment(keyword: &str, title: &str) -> f64 {
    let keyword: Vec<_> = keyword.chars().collect();
    if keyword.len() < 2 {
        return if keyword
            .first()
            .is_some_and(|character| title.contains(*character))
        {
            1.0
        } else {
            0.0
        };
    }

    let title: Vec<_> = title.chars().collect();
    let keyword_bigrams: HashSet<_> = keyword.windows(2).map(|pair| (pair[0], pair[1])).collect();
    let title_bigrams: HashSet<_> = title.windows(2).map(|pair| (pair[0], pair[1])).collect();
    keyword_bigrams.intersection(&title_bigrams).count() as f64 / keyword_bigrams.len() as f64
}

fn duration_score(duration_seconds: u64, long_audio_intent: bool) -> f64 {
    if long_audio_intent {
        return 1.0;
    }
    match duration_seconds {
        0..60 => 0.2,
        60..150 => 0.7,
        150..=420 => 1.0,
        421..=900 => 0.5,
        _ => 0.15,
    }
}

fn collection_duration_score(duration_seconds: u64) -> f64 {
    match duration_seconds {
        0..60 => 0.15,
        60..150 => 0.2,
        150..=420 => 0.3,
        421..=900 => 0.6,
        _ => 1.0,
    }
}

fn exact_phrase_match_score(keyword: &str, normalized_title: &str) -> f64 {
    let terms: Vec<_> = keyword
        .split_whitespace()
        .map(normalize_search_text)
        .filter(|term| !term.is_empty())
        .collect();
    if terms.is_empty() {
        return 0.0;
    }
    terms
        .iter()
        .filter(|term| normalized_title.contains(term.as_str()))
        .count() as f64
        / terms.len() as f64
}

fn unix_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[cfg(test)]
mod tests {
    use super::{
        classify_search_content, clean_title, duration_score, exact_phrase_match_score,
        normalize_search_order, normalize_search_text, normalize_thumbnail_url, parse_duration,
        rank_search_response, read_optional_buvid_cookies, rerank_search_results,
        stable_sort_scored_results, ContentType, RawSearchVideo, ScoredSearchVideo, SearchScore,
        SearchVideo, SortMode,
    };
    use crate::wbi::{gen_mixin_key, sign_parameters};
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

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

    #[test]
    fn cleans_search_titles_and_parses_durations() {
        assert_eq!(clean_title("A <em class=\"keyword\">B&amp;C</em>"), "A B&C");
        assert_eq!(parse_duration("03:07"), Some(187));
        assert_eq!(parse_duration("1:02:03"), Some(3723));
        assert_eq!(parse_duration("1:99"), None);
    }

    #[test]
    fn normalizes_thumbnail_urls_and_treats_blank_pic_as_empty() {
        assert_eq!(
            normalize_thumbnail_url("//i0.hdslb.com/bfs/archive/a.jpg"),
            "https://i0.hdslb.com/bfs/archive/a.jpg"
        );
        assert_eq!(
            normalize_thumbnail_url(" http://i0.hdslb.com/bfs/archive/a.jpg "),
            "https://i0.hdslb.com/bfs/archive/a.jpg"
        );
        assert_eq!(
            normalize_thumbnail_url(" https://i0.hdslb.com/bfs/archive/a.jpg "),
            "https://i0.hdslb.com/bfs/archive/a.jpg"
        );
        assert_eq!(normalize_thumbnail_url("   "), "");
        assert_eq!(normalize_thumbnail_url(""), "");

        let raw: RawSearchVideo = serde_json::from_value(serde_json::json!({
            "type": "video",
            "bvid": "BV1xx411c7mD",
            "title": "Song",
            "author": "UP",
            "pic": "  \t ",
            "duration": "03:07"
        }))
        .unwrap();
        assert_eq!(SearchVideo::from_raw(raw).unwrap().thumbnail_url, "");
    }

    #[test]
    fn parses_search_video_play_count_and_pubdate() {
        let raw: RawSearchVideo = serde_json::from_str(
            r#"{
                "type": "video",
                "bvid": "BV1xx411c7mD",
                "title": "Song",
                "author": "UP",
                "pic": "//i0.hdslb.com/bfs/archive/cover.jpg",
                "duration": "03:07",
                "play": 12345,
                "pubdate": "1712345678"
            }"#,
        )
        .unwrap();
        let video = SearchVideo::from_raw(raw).unwrap();

        assert_eq!(video.play_count, Some(12_345));
        assert_eq!(video.pubdate, Some(1_712_345_678));
    }

    #[test]
    fn parses_search_video_without_play_count_and_pubdate() {
        let raw: RawSearchVideo = serde_json::from_str(
            r#"{
                "type": "video",
                "bvid": "BV1xx411c7mD",
                "title": "Song",
                "author": "UP",
                "pic": "//i0.hdslb.com/bfs/archive/cover.jpg",
                "duration": "03:07"
            }"#,
        )
        .unwrap();
        let video = SearchVideo::from_raw(raw).unwrap();

        assert_eq!(video.play_count, None);
        assert_eq!(video.pubdate, None);
    }

    #[test]
    fn rerank_places_exact_match_before_generic_match() {
        let items = vec![
            test_video("BV1aa411c7mD", "热门日语歌曲推荐", 180),
            test_video("BV1bb411c7mD", "night【音乐】完整版", 180),
        ];

        let reranked = rerank_search_results("ＮＩＧＨＴ 音乐", items, true, SortMode::All);

        assert_eq!(reranked[0].bvid, "BV1bb411c7mD");
        assert_eq!(reranked[1].bvid, "BV1aa411c7mD");
    }

    #[test]
    fn rerank_places_three_minute_track_before_long_compilation() {
        let items = vec![
            test_video("BV1aa411c7mD", "夜曲", 901),
            test_video("BV1bb411c7mD", "夜曲", 180),
        ];

        let reranked = rerank_search_results("夜曲", items, true, SortMode::All);

        assert_eq!(reranked[0].bvid, "BV1bb411c7mD");
        assert_eq!(reranked[1].bvid, "BV1aa411c7mD");
    }

    #[test]
    fn rerank_does_not_penalize_long_audio_for_compilation_keyword() {
        let items = vec![
            test_video("BV1aa411c7mD", "夜曲合集", 3_600),
            test_video("BV1bb411c7mD", "夜曲合集", 180),
        ];

        let reranked = rerank_search_results("夜曲合集", items, true, SortMode::All);

        assert_eq!(duration_score(3_600, true), 1.0);
        assert_eq!(reranked[0].bvid, "BV1aa411c7mD");
        assert_eq!(reranked[1].bvid, "BV1bb411c7mD");
    }

    #[test]
    fn rerank_disabled_preserves_input_order() {
        let items = vec![
            test_video("BV1aa411c7mD", "泛匹配", 3_600),
            test_video("BV1bb411c7mD", "夜曲", 180),
        ];

        let reranked = rerank_search_results("夜曲", items, false, SortMode::All);

        assert_eq!(reranked[0].bvid, "BV1aa411c7mD");
        assert_eq!(reranked[1].bvid, "BV1bb411c7mD");
    }

    #[test]
    fn explicit_rerank_false_preserves_exact_input_order() {
        let items = vec![
            test_video("BV1aa411c7mD", "泛匹配", 3_600),
            test_video("BV1bb411c7mD", "夜曲", 180),
            test_video("BV1cc411c7mD", "夜曲现场", 240),
        ];
        let input_order = items
            .iter()
            .map(|item| item.bvid.clone())
            .collect::<Vec<_>>();

        let results = rerank_search_results("夜曲", items, false, SortMode::All);

        assert_eq!(
            results
                .iter()
                .map(|item| item.bvid.clone())
                .collect::<Vec<_>>(),
            input_order
        );
    }

    #[test]
    fn explicit_rerank_true_still_reranks_click_order() {
        let order = normalize_search_order(Some("click")).unwrap();
        let items = vec![
            test_video("BV1aa411c7mD", "泛匹配", 3_600),
            test_video("BV1bb411c7mD", "夜曲", 180),
        ];

        let results = rerank_search_results("夜曲", items, true, SortMode::All);

        assert_eq!(order, "click");
        assert_eq!(results[0].bvid, "BV1bb411c7mD");
        assert_eq!(results[1].bvid, "BV1aa411c7mD");
    }

    #[test]
    fn stable_sort_preserves_order_when_all_scores_are_equal() {
        let equal_score = SearchScore {
            total: 0.5,
            containment: 0.5,
            duration: 0.5,
            phrase_match: 0.5,
            original_position: 0.5,
        };
        let mut items = vec![
            ScoredSearchVideo {
                original_index: 0,
                score: equal_score,
                item: test_video("BV1aa411c7mD", "第一首", 180),
            },
            ScoredSearchVideo {
                original_index: 1,
                score: equal_score,
                item: test_video("BV1bb411c7mD", "第二首", 180),
            },
            ScoredSearchVideo {
                original_index: 2,
                score: equal_score,
                item: test_video("BV1cc411c7mD", "第三首", 180),
            },
        ];

        stable_sort_scored_results(&mut items);

        assert_eq!(items[0].original_index, 0);
        assert_eq!(items[1].original_index, 1);
        assert_eq!(items[2].original_index, 2);
    }

    #[test]
    fn rerank_preserves_result_count() {
        let items = vec![
            test_video("BV1aa411c7mD", "泛匹配", 3_600),
            test_video("BV1bb411c7mD", "夜曲", 180),
            test_video("BV1cc411c7mD", "夜曲现场", 240),
        ];
        let original_count = items.len();

        let reranked = rerank_search_results("夜曲", items, true, SortMode::All);

        assert_eq!(reranked.len(), original_count);
    }

    #[test]
    fn sort_modes_preserve_count_and_bvid_set() {
        let make_items = || {
            vec![
                test_video("BV1aa411c7mD", "夜曲", 1_200),
                test_video("BV1bb411c7mD", "夜曲", 180),
                test_video("BV1cc411c7mD", "夜曲现场", 360),
            ]
        };
        let all = rerank_search_results("夜曲", make_items(), true, SortMode::All);
        let single = rerank_search_results("夜曲", make_items(), true, SortMode::Single);
        let collection = rerank_search_results("夜曲", make_items(), true, SortMode::Collection);

        assert_eq!(all.len(), 3);
        assert_eq!(single.len(), all.len());
        assert_eq!(collection.len(), all.len());
        assert_eq!(bvid_set(&single), bvid_set(&all));
        assert_eq!(bvid_set(&collection), bvid_set(&all));
        assert_ne!(
            single.iter().map(|item| &item.bvid).collect::<Vec<_>>(),
            collection.iter().map(|item| &item.bvid).collect::<Vec<_>>()
        );
    }

    #[test]
    fn single_mode_ignores_collection_keyword_duration_exception() {
        let items = vec![
            test_video("BV1aa411c7mD", "夜曲合集", 3_600),
            test_video("BV1bb411c7mD", "夜曲合集", 180),
        ];

        let reranked = rerank_search_results("夜曲合集", items, true, SortMode::Single);

        assert_eq!(reranked[0].bvid, "BV1bb411c7mD");
        assert_eq!(reranked[1].bvid, "BV1aa411c7mD");
    }

    #[test]
    fn collection_mode_places_long_audio_before_three_minute_track() {
        let items = vec![
            test_video("BV1aa411c7mD", "夜曲", 180),
            test_video("BV1bb411c7mD", "夜曲", 3_600),
        ];

        let reranked = rerank_search_results("夜曲", items, true, SortMode::Collection);

        assert_eq!(reranked[0].bvid, "BV1bb411c7mD");
        assert_eq!(reranked[1].bvid, "BV1aa411c7mD");
    }

    #[test]
    fn all_mode_preserves_pre_sort_mode_output() {
        let items = vec![
            test_video("BV1aa411c7mD", "夜曲合集", 3_600),
            test_video("BV1bb411c7mD", "夜曲合集", 180),
        ];

        let reranked = rerank_search_results("夜曲合集", items, true, SortMode::All);

        assert_eq!(reranked[0].bvid, "BV1aa411c7mD");
        assert_eq!(reranked[1].bvid, "BV1bb411c7mD");
    }

    #[test]
    fn sort_mode_parser_defaults_to_all_and_rejects_unknown_values() {
        assert_eq!(SortMode::parse(None).unwrap(), SortMode::All);
        assert_eq!(SortMode::parse(Some("all")).unwrap(), SortMode::All);
        assert_eq!(SortMode::parse(Some("single")).unwrap(), SortMode::Single);
        assert_eq!(
            SortMode::parse(Some("collection")).unwrap(),
            SortMode::Collection
        );
        assert!(SortMode::parse(Some("invalid")).is_err());
    }

    #[test]
    fn disabled_rerank_ignores_collection_mode() {
        let items = vec![
            test_video("BV1aa411c7mD", "夜曲", 180),
            test_video("BV1bb411c7mD", "夜曲", 3_600),
        ];

        let reranked = rerank_search_results("夜曲", items, false, SortMode::Collection);

        assert_eq!(reranked[0].bvid, "BV1aa411c7mD");
        assert_eq!(reranked[1].bvid, "BV1bb411c7mD");
    }

    #[test]
    fn phrase_match_does_not_penalize_long_title_suffixes() {
        let keyword = "青花瓷";
        let short_title = normalize_search_text("青花瓷");
        let long_title =
            normalize_search_text("青花瓷《素胚勾勒出青花笔锋浓转淡》周杰伦原唱完整版现场");

        assert_eq!(exact_phrase_match_score(keyword, &short_title), 1.0);
        assert_eq!(exact_phrase_match_score(keyword, &long_title), 1.0);
    }

    #[test]
    fn phrase_match_rejects_keyword_characters_scattered_across_title() {
        let title = normalize_search_text("青色花开瓷器");

        assert_eq!(exact_phrase_match_score("青花瓷", &title), 0.0);
    }

    #[test]
    fn phrase_match_scores_partial_multi_term_matches_proportionally() {
        let title = normalize_search_text("助眠纯音乐放松版");

        assert_eq!(exact_phrase_match_score("纯音乐 合集", &title), 0.5);
    }

    #[test]
    fn missing_optional_cookie_file_does_not_fail_search_identity_fallback() {
        let missing = unique_temp_cookie_path("missing");
        let cookies = read_optional_buvid_cookies(&missing, "api.bilibili.com");
        assert!(cookies.is_empty());
    }

    #[test]
    fn optional_cookie_fallback_keeps_only_buvid_cookies() {
        let path = unique_temp_cookie_path("buvid-only");
        let future = 4_102_444_800_u64;
        let contents = format!(
            ".bilibili.com\tTRUE\t/\tFALSE\t{future}\tbuvid3\tBUVID3_VALUE\n\
             .bilibili.com\tTRUE\t/\tFALSE\t{future}\tbuvid4\tBUVID4_VALUE\n\
             .bilibili.com\tTRUE\t/\tFALSE\t{future}\tb_nut\tBNUT_VALUE\n\
             .bilibili.com\tTRUE\t/\tFALSE\t{future}\tSESSDATA\tLOGIN_VALUE\n"
        );
        fs::write(&path, contents).unwrap();

        let cookies = read_optional_buvid_cookies(&path, "api.bilibili.com");
        let _ = fs::remove_file(&path);

        assert_eq!(
            cookies.get("buvid3").map(String::as_str),
            Some("BUVID3_VALUE")
        );
        assert_eq!(
            cookies.get("buvid4").map(String::as_str),
            Some("BUVID4_VALUE")
        );
        assert_eq!(cookies.get("b_nut").map(String::as_str), Some("BNUT_VALUE"));
        assert!(!cookies.contains_key("SESSDATA"));
    }

    fn unique_temp_cookie_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "bilibili-music-search-{label}-{}-{nanos}.txt",
            std::process::id()
        ))
    }

    fn raw_content_item(
        bvid: &str,
        title: &str,
        seconds: u64,
        description: &str,
    ) -> RawSearchVideo {
        serde_json::from_value(serde_json::json!({
            "type": "video",
            "bvid": bvid,
            "title": title,
            "author": "",
            "pic": "",
            "duration": seconds.to_string(),
            "description": description,
        }))
        .unwrap()
    }

    #[test]
    fn recognizes_one_track_loop_without_swallowing_compilations() {
        let classify = |title, duration| {
            classify_search_content(
                &test_video("BV1aa411c7mD", title, duration),
                "",
                "",
                None,
                "",
            )
        };
        assert_eq!(
            classify("《晴天》10 小时循环", 36_002),
            ContentType::SingleLoop
        );
        assert_eq!(
            classify("50 首经典歌曲合集，每首都值得单曲循环", 12_084),
            ContentType::Collection
        );
        assert_eq!(classify("《体面》适合循环播放", 283), ContentType::Single);
        assert_eq!(classify("未经说明的长视频", 3_600), ContentType::Uncertain);
    }

    #[test]
    fn folds_mathematical_latin_for_type_classification() {
        assert_eq!(
            super::content_text("𝐀𝐳 𝐴𝑧 𝑨𝒛 𝒜𝓏 𝓐𝔃 𝔄𝔷 𝔸𝕫 𝕬𝖟 𝖠𝗓 𝗔𝘇 𝘈𝘻 𝘼𝙯 𝙰𝚣"),
            "az az az az az az az az az az az az az"
        );
        assert_eq!(super::content_text("𝟎𝟗 𝟘𝟡 𝟢𝟫 𝟬𝟵 𝟶𝟿"), "09 09 09 09 09");
        assert_eq!(super::fold_math_latin('\u{1d455}'), '\u{1d455}');
        let playlist = test_video("BV1aa411c7mD", "𝙋𝙡𝙖𝙮𝙡𝙞𝙨𝙩 · 午后音乐", 2_000);
        assert_eq!(
            classify_search_content(&playlist, "", "", None, ""),
            ContentType::Collection
        );
    }

    #[test]
    fn quoted_sources_and_translations_are_not_separate_tracks() {
        let classify = |title, duration| {
            classify_search_content(
                &test_video("BV1aa411c7mD", title, duration),
                "",
                "",
                None,
                "",
            )
        };
        for title in [
            "《街灯》专辑： 《往日电影金曲精选》",
            "《街灯》／音乐人《夏夜》演唱会",
            "《街灯》出自 电影：《夏夜》",
            "街灯 小提琴演奏 《夏夜》《森林》《雨中》经典配乐",
        ] {
            assert_eq!(classify(title, 260), ContentType::Single, "{title}");
        }
        assert_eq!(
            classify("《Night Light》（《夜光》）", 600),
            ContentType::Single
        );
        assert_eq!(
            classify("《街灯》＋《雨声》＋《夏夜》", 300),
            ContentType::Collection
        );
        assert_eq!(classify("《街灯》／《雨声》", 600), ContentType::Collection);
        assert_eq!(classify("《街灯》／《雨声》", 599), ContentType::Uncertain);
        assert_eq!(
            classify("《街灯》／《雨声》合集", 599),
            ContentType::Collection
        );
    }

    #[test]
    fn description_track_timestamps_promote_a_compilation() {
        let video = test_video("BV1aa411c7mD", "午后音乐", 563);
        let classify = |description| classify_search_content(&video, description, "", None, "");
        assert_eq!(
            classify("00:00 稻香\n[03:45] 轨迹\n【06:00】《晴天》"),
            ContentType::Collection
        );
        assert_eq!(
            classify("00:00 稻香\n00:00 重复\n03:45\n06:66 无效"),
            ContentType::Single
        );
        assert_eq!(
            classify("00:00 稻香\n03:45轨迹\n06:00"),
            ContentType::Single
        );
    }

    #[test]
    fn classifies_search_metadata_and_distinguishes_parts_from_resolution() {
        let video = test_video("BV1aa411c7mD", "一首练唱版本", 527);
        let classify_title = |title, seconds| {
            classify_search_content(
                &test_video("BV1aa411c7mD", title, seconds),
                "",
                "",
                None,
                "",
            )
        };
        assert_eq!(
            classify_search_content(&video, "应小伙伴需要，更新P2女生版本~", "", None, ""),
            ContentType::Collection
        );
        assert_eq!(
            classify_title("一首歌曲 1080P 4K60P 720P", 527),
            ContentType::Single
        );
        assert_eq!(classify_title("旧录音（P1）", 780), ContentType::Collection);
        assert_eq!(classify_title("片段", 45), ContentType::Uncertain);
        assert_eq!(classify_title("一首曲子", 601), ContentType::Uncertain);
        assert_eq!(
            classify_search_content(&video, "", "钢琴教程", Some(244), "音乐教学"),
            ContentType::Uncertain
        );

        let raw: RawSearchVideo = serde_json::from_value(serde_json::json!({
            "description": {"unexpected": 1}, "tag": [1], "typeid": "193", "typename": 2,
        }))
        .unwrap();
        assert_eq!(raw.typeid, Some(193));
        assert!(raw.description.is_none() && raw.tag.is_none() && raw.typename.is_none());
    }

    #[test]
    fn soft_type_order_keeps_every_result_and_existing_in_class_rank() {
        let raw = || {
            vec![
                raw_content_item("BV1aa411c7mD", "合集 A 30 首", 3_600, ""),
                raw_content_item("BV1bb411c7mD", "暂存一段", 40, ""),
                raw_content_item("BV1cc411c7mD", "晴天", 260, ""),
                raw_content_item("BV1dd411c7mD", "《晴天》一小时循环", 3_600, ""),
                raw_content_item("BV1ee411c7mD", "其他", 200, ""),
                raw_content_item("BV1cc411c7mD", "晴天", 260, ""),
            ]
        };
        let bvids =
            |videos: Vec<SearchVideo>| videos.into_iter().map(|v| v.bvid).collect::<Vec<_>>();
        let original = bvids(
            raw()
                .into_iter()
                .filter_map(SearchVideo::from_raw)
                .collect(),
        );
        for (mode, order) in [
            (SortMode::Single, [2, 5, 4, 1, 3, 0]),
            (SortMode::Collection, [0, 1, 3, 2, 5, 4]),
        ] {
            let after = bvids(rank_search_response("晴天", raw(), true, mode));
            let mut actual = after.clone();
            actual.sort_unstable();
            let mut expected = original.clone();
            expected.sort_unstable();
            assert_eq!(actual, expected, "soft sorting removed or added a result");
            assert_eq!(after, order.map(|i| original[i].clone()));
            assert_eq!(
                bvids(rank_search_response("晴天", raw(), false, mode)),
                original
            );
        }
    }

    fn test_video(bvid: &str, title: &str, duration_seconds: u64) -> SearchVideo {
        SearchVideo {
            bvid: bvid.to_owned(),
            title: title.to_owned(),
            uploader: "tester".to_owned(),
            thumbnail_url: "https://example.com/cover.jpg".to_owned(),
            duration_seconds,
            play_count: None,
            pubdate: None,
        }
    }

    fn bvid_set(items: &[SearchVideo]) -> std::collections::HashSet<String> {
        items.iter().map(|item| item.bvid.clone()).collect()
    }
}

#[cfg(test)]
#[path = "search/evaluation_tests.rs"]
mod evaluation_tests;

#[cfg(test)]
mod restriction_tests {
    use super::*;
    use axum::{
        extract::State,
        http::{StatusCode, Uri},
        routing::get,
        Json, Router,
    };
    use serde_json::json;
    use std::collections::VecDeque;

    type SearchReply = (StatusCode, Value);

    #[derive(Clone)]
    struct Requests {
        seen: Arc<Mutex<Vec<Uri>>>,
        replies: Arc<Mutex<VecDeque<SearchReply>>>,
    }

    impl Requests {
        fn paths(&self) -> Vec<String> {
            self.seen
                .lock()
                .unwrap()
                .iter()
                .map(|uri| uri.path().to_owned())
                .collect()
        }
    }

    async fn loopback(replies: Vec<SearchReply>) -> (SearchClient, Requests) {
        let requests = Requests {
            seen: Default::default(),
            replies: Arc::new(Mutex::new(replies.into())),
        };
        let app = Router::new()
            .route(
                "/search",
                get(|State(requests): State<Requests>, uri: Uri| async move {
                    requests.seen.lock().unwrap().push(uri);
                    let (status, body) = requests
                        .replies
                        .lock()
                        .unwrap()
                        .pop_front()
                        .expect("unexpected search request");
                    (status, Json(body))
                }),
            )
            .route(
                "/nav",
                get(|State(requests): State<Requests>, uri: Uri| async move {
                    requests.seen.lock().unwrap().push(uri);
                    "new-key"
                }),
            )
            .with_state(requests.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let mut search =
            SearchClient::new(PathBuf::new(), Arc::new(GuestPlayurlClient::new().unwrap()))
                .unwrap();
        search.client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        search.test_server = Some(SearchTestServer {
            origin,
            now: Arc::new(Mutex::new(Instant::now())),
        });
        *search.wbi_cache.write().await = Some(CachedWbiKey {
            mixin_key: "old-key".to_owned(),
            fetched_at: Instant::now(),
        });
        (search, requests)
    }

    #[tokio::test]
    async fn search_restrictions_skip_the_wbi_refresh_and_retry() {
        let cases = [
            (StatusCode::PRECONDITION_FAILED, Value::Null),
            (StatusCode::OK, json!({"code": -412})),
            (
                StatusCode::OK,
                json!({"code": -352, "message": "wbi 签名校验失败"}),
            ),
            (
                StatusCode::OK,
                json!({"code": 0, "data": {"v_voucher": "test"}}),
            ),
            (
                StatusCode::OK,
                json!({"code": 0, "data": {"v_voucher": "test", "result": [{"bvid": "BV0000000001"}]}}),
            ),
            (
                StatusCode::OK,
                json!({"code": -403, "message": "wbi invalid", "data": {"captcha": {"token": "test"}}}),
            ),
            (
                StatusCode::OK,
                json!({"code": 0, "data": {"geetest": {"gt": "test"}}}),
            ),
            (
                StatusCode::OK,
                json!({"code": 0, "data": {"ga_data": {"token": "test"}}}),
            ),
            (
                StatusCode::FORBIDDEN,
                json!({"code": 0, "captcha": {"token": "test"}}),
            ),
        ];
        for (status, body) in cases {
            let (search, requests) = loopback(vec![(status, body.clone())]).await;
            let error = search.search_videos("test").await.unwrap_err();
            assert_eq!(error, "SEARCH_TEMPORARILY_RESTRICTED:60", "{status} {body}");
            assert!(is_search_restricted_error(&error));
            assert_eq!(requests.paths(), ["/search"], "{status} {body}");
        }
    }

    #[tokio::test]
    async fn ordinary_wbi_signature_error_refreshes_once_and_retries() {
        let (search, requests) = loopback(vec![
            (StatusCode::OK, json!({"code": -403, "message": "wbi invalid"})),
            (StatusCode::OK, json!({
                "code": 0, "message": "ok", "captcha": {}, "geetest": false,
                "data": {"ga_data": [], "result": [{
                    "type": "video", "bvid": "BV0000000001", "title": "captcha geetest ga_data v_voucher",
                    "author": "test", "pic": "", "duration": "3:00"
                }]}
            })),
        ]).await;

        let results = search.search_videos("test").await.unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "captcha geetest ga_data v_voucher");
        assert_eq!(requests.paths(), ["/search", "/nav", "/search"]);
        let seen = requests.seen.lock().unwrap();
        for (index, mixin_key) in [(0, "old-key"), (2, "new-key")] {
            let query = seen[index].query().unwrap();
            let mut params: BTreeMap<String, String> =
                reqwest::Url::parse(&format!("http://127.0.0.1/?{query}"))
                    .unwrap()
                    .query_pairs()
                    .into_owned()
                    .collect();
            let wts = params.remove("wts").unwrap().parse().unwrap();
            let actual = params.remove("w_rid").unwrap();
            assert_eq!(
                params,
                [
                    ("duration", "0"),
                    ("keyword", "test"),
                    ("order", "totalrank"),
                    ("page", "1"),
                    ("search_type", "video"),
                    ("tids", "0")
                ]
                .into_iter()
                .map(|(key, value)| (key.to_owned(), value.to_owned()))
                .collect()
            );
            assert!(crate::wbi::sign_parameters(params, mixin_key, wts)
                .ends_with(&format!("w_rid={actual}")));
        }
    }

    #[tokio::test]
    async fn cooldown_blocks_all_pages_and_success_resets_the_backoff() {
        let restricted = (StatusCode::OK, json!({"code": -412, "message": "test"}));
        let (search, requests) = loopback(vec![
            restricted.clone(),
            restricted.clone(),
            restricted.clone(),
            (
                StatusCode::OK,
                json!({"code": 0, "message": "ok", "data": {}}),
            ),
            restricted,
        ])
        .await;
        let server = search.test_server.as_ref().unwrap();
        let clone = search.clone();
        let advance = |duration| *server.now.lock().unwrap() += duration;

        for (index, seconds) in [60, 300, 300].into_iter().enumerate() {
            let error = search.search_videos("test").await.unwrap_err();
            assert_eq!(error, format!("SEARCH_TEMPORARILY_RESTRICTED:{seconds}"));
            assert_eq!(requests.paths(), vec!["/search"; index + 1]);
            let cached_wbi = search.wbi_cache.write().await.take();

            advance(Duration::from_millis(1234));
            let error = clone
                .search_videos_page("test", 2, None, None, None, true)
                .await
                .unwrap_err();
            assert_eq!(
                error,
                format!("SEARCH_TEMPORARILY_RESTRICTED:{}", seconds - 1)
            );

            advance(Duration::from_secs(seconds - 1) - Duration::from_millis(235));
            assert_eq!(
                search.search_videos("test").await.unwrap_err(),
                "SEARCH_TEMPORARILY_RESTRICTED:1"
            );
            assert_eq!(requests.paths(), vec!["/search"; index + 1]);
            *search.wbi_cache.write().await = cached_wbi;
            advance(Duration::from_millis(1));
        }

        assert!(search.search_videos("test").await.unwrap().is_empty());
        assert_eq!(
            search.search_videos("test").await.unwrap_err(),
            "SEARCH_TEMPORARILY_RESTRICTED:60"
        );
        assert_eq!(requests.paths(), ["/search"; 5]);
    }

    #[tokio::test]
    async fn late_success_does_not_clear_active_cooldown_or_reset_backoff() {
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let early_entered = Arc::new(tokio::sync::Notify::new());
        let release_early = Arc::new(tokio::sync::Notify::new());

        let state = (seen.clone(), early_entered.clone(), release_early.clone());
        let app = Router::new()
            .route(
                "/search",
                get(
                    |State((seen, early_entered, release_early)): State<(
                        Arc<Mutex<Vec<String>>>,
                        Arc<tokio::sync::Notify>,
                        Arc<tokio::sync::Notify>,
                    )>,
                     uri: Uri| async move {
                        let query = uri.query().unwrap_or_default().to_owned();
                        seen.lock().unwrap().push(query.clone());
                        if query.contains("keyword=early") {
                            early_entered.notify_one();
                            release_early.notified().await;
                            return (
                                StatusCode::OK,
                                Json(json!({"code": 0, "message": "ok", "data": {}})),
                            );
                        }
                        (
                            StatusCode::OK,
                            Json(json!({"code": -412, "message": "restricted"})),
                        )
                    },
                ),
            )
            .with_state(state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let mut search =
            SearchClient::new(PathBuf::new(), Arc::new(GuestPlayurlClient::new().unwrap()))
                .unwrap();
        search.client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        search.test_server = Some(SearchTestServer {
            origin,
            now: Arc::new(Mutex::new(Instant::now())),
        });
        *search.wbi_cache.write().await = Some(CachedWbiKey {
            mixin_key: "old-key".to_owned(),
            fetched_at: Instant::now(),
        });

        let early_client = search.clone();
        let early_task = tokio::spawn(async move { early_client.search_videos("early").await });
        early_entered.notified().await;

        assert_eq!(
            search.search_videos("restricted").await.unwrap_err(),
            "SEARCH_TEMPORARILY_RESTRICTED:60"
        );

        release_early.notify_one();
        assert!(early_task.await.unwrap().unwrap().is_empty());

        // Late success from the earlier request must not lift the active cooldown.
        assert_eq!(
            search.search_videos("blocked").await.unwrap_err(),
            "SEARCH_TEMPORARILY_RESTRICTED:60"
        );
        assert_eq!(seen.lock().unwrap().len(), 2);

        // Nor may it reset the 60s -> 300s backoff after the active window expires.
        *search.test_server.as_ref().unwrap().now.lock().unwrap() += Duration::from_secs(60);
        assert_eq!(
            search.search_videos("after-expiry").await.unwrap_err(),
            "SEARCH_TEMPORARILY_RESTRICTED:300"
        );
        assert_eq!(seen.lock().unwrap().len(), 3);
    }
}
