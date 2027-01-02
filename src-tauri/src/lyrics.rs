mod alignment;
mod lines;
pub mod match_info;
mod matching;
#[cfg(target_os = "android")]
pub(crate) use matching::generic_part;
pub(crate) use matching::{alternate_recording, normalize as normalize_song};
mod sources;
pub(crate) mod timing;
mod traditional;
pub(crate) use sources::blocked as blocked_response;
use traditional::simplify;
mod resolve;
use resolve::check_current;
#[cfg(test)]
use resolve::match_song;
pub use resolve::{resolve_lyrics, LyricsOptions};
use sources::Source;

use crate::ranking::MusicMetadata;
use crate::search::normalize_thumbnail_url;
use matching::{candidates_from_search_response, rank_candidates, should_skip_auto};
pub use matching::{Candidate, MatchInput, ScoredCandidate};

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    time::Duration,
};

const VIEW_DETAIL_URL: &str = "https://api.bilibili.com/x/web-interface/view/detail";

const LYRICS_OFFSETS_FILE: &str = "lyrics-offsets.json";
const OFFSETS_VERSION: u32 = 1;
const LYRICS_BINDINGS_FILE: &str = "lyrics-bindings.json";
const BINDINGS_VERSION: u32 = 1;
const NEGATIVE_TTL_SECS: i64 = 7 * 24 * 3600;
const CACHE_VERSION: u32 = 1;
const LYRICS_CACHE_TTL_SECS: i64 = 30 * 24 * 3600;
const VIDEO_PAGES_CACHE_FILE: &str = "video-pages-cache.json";
const VIDEO_PAGES_CACHE_VERSION: u32 = 1;
const VIDEO_PAGES_TTL_SECS: i64 = 30 * 24 * 3600;
#[derive(Debug, Deserialize, Serialize)]
struct LyricsOffsetsFile {
    version: u32,
    offsets: HashMap<String, i64>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    modes: HashMap<String, timing::Mode>,
}

impl Default for LyricsOffsetsFile {
    fn default() -> Self {
        Self {
            version: OFFSETS_VERSION,
            offsets: HashMap::new(),
            modes: HashMap::new(),
        }
    }
}

impl crate::library::Versioned for LyricsOffsetsFile {
    fn version(&self) -> u32 {
        self.version
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    pub lrc: String,
    pub trans: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plain_text: Option<String>,
    pub has_lyric: bool,
    #[serde(skip)]
    instrumental: bool,
    /// 原文把几句写在一行，是按短句拆开的。有分句更好的来源时换掉。
    #[serde(skip)]
    crowded: bool,
    pub lines: Vec<lines::LyricLine>,
}

#[derive(Debug, Deserialize, Serialize)]
struct CachedLyrics {
    version: u32,
    song_id: String,
    lrc: String,
    trans: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    plain_text: Option<String>,
    #[serde(default)]
    lines: Option<Vec<lines::LyricLine>>,
    #[serde(default)]
    instrumental: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    crowded: bool,
    cached_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PageMeta {
    pub cid: i64,
    pub page: i64,
    pub part: String,
    pub duration: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CachedVideoPages {
    pub videos: i64,
    pub pages: Vec<PageMeta>,
    pub cached_at: i64,
    #[serde(
        default,
        rename = "musicMetadata",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) music_metadata: Option<MusicMetadata>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) owner: Option<VideoOwner>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct VideoOwner {
    pub(crate) mid: u64,
}

#[derive(Debug, Deserialize, Serialize)]
struct VideoPagesCacheFile {
    version: u32,
    entries: HashMap<String, CachedVideoPages>,
}

impl Default for VideoPagesCacheFile {
    fn default() -> Self {
        Self {
            version: VIDEO_PAGES_CACHE_VERSION,
            entries: HashMap::new(),
        }
    }
}

impl crate::library::Versioned for VideoPagesCacheFile {
    fn version(&self) -> u32 {
        self.version
    }
}

#[derive(Debug, Serialize)]
pub struct VideoMeta {
    pub title: String,
    pub desc: String,
    pub duration: i64,
    pub videos: i64,
    pub bgm_name: Option<String>,
    #[serde(rename = "musicMetadata", skip_serializing_if = "Option::is_none")]
    pub(crate) music_metadata: Option<MusicMetadata>,
    pub pages: Vec<PageMeta>,
    pub collection: Option<CollectionSummary>,
    #[serde(skip_serializing)]
    pub(crate) owner: Option<VideoOwner>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionSummary {
    pub id: i64,
    pub title: String,
    pub total: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionPage {
    pub items: Vec<crate::search::SearchVideo>,
    pub total: usize,
    pub has_more: bool,
    pub snapshot: Option<crate::library::entries::LibraryCollection>,
}

pub struct MatchOutcome {
    pub confidence: String,
    pub used_keyword: String,
    pub candidates: Vec<ScoredCandidate>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct LyricsBinding {
    pub song_id: String,
    pub song_name: String,
    pub singer: String,
    pub source: String,
    pub confidence: f64,
    pub checked_at: i64,
}

/// 没把握的候选经字幕核对后采用。和 auto 一样由程序决定，但不再按标题重新质疑。
const CAPTION_SOURCE: &str = "subtitle";

impl LyricsBinding {
    /// 程序自己选的，不是用户手动选或导入的。
    fn automatic(&self) -> bool {
        matches!(self.source.as_str(), "auto" | CAPTION_SOURCE)
    }
}

// 倍率取决于这次绑定的录音版本，用户偏移仍独立保存在原偏移文件。
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct AutoMatch {
    recording: match_info::Recording,
    evidence: Vec<match_info::Evidence>,
    version_tags: Vec<match_info::VersionTag>,
    #[serde(deserialize_with = "deserialize_scale")]
    time_scale: f64,
}

fn deserialize_scale<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<f64, D::Error> {
    checked_scale(f64::deserialize(deserializer)?).map_err(serde::de::Error::custom)
}

fn checked_scale(scale: f64) -> Result<f64, &'static str> {
    if !scale.is_finite() || scale <= 0.0 {
        return Err("歌词时间轴倍率无效");
    }
    Ok(scale)
}

#[derive(Debug, Deserialize, Serialize)]
struct LyricsBindingsFile {
    version: u32,
    bindings: HashMap<String, LyricsBinding>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    rejected: HashMap<String, HashSet<String>>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    automatic: HashMap<String, AutoMatch>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    revisions: HashMap<String, String>,
}

impl Default for LyricsBindingsFile {
    fn default() -> Self {
        Self {
            version: BINDINGS_VERSION,
            bindings: HashMap::new(),
            rejected: HashMap::new(),
            automatic: HashMap::new(),
            revisions: HashMap::new(),
        }
    }
}

impl crate::library::Versioned for LyricsBindingsFile {
    fn version(&self) -> u32 {
        self.version
    }
}

#[derive(Deserialize, Serialize)]
pub struct ResolveOutcome {
    pub status: String,
    pub song_id: String,
    pub song_name: String,
    pub singer: String,
    pub lyrics: Option<Lyrics>,
    pub offset_ms: i64,
    pub used_keyword: String,
    pub candidates: Vec<ScoredCandidate>,
    #[serde(rename = "matchInfo", default, skip_serializing_if = "Option::is_none")]
    pub match_info: Option<match_info::MatchInfo>,
    /// 先给了能用的结果，还有更好的可以在后台找（带 `more` 再查一次）。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub more: bool,
    /// 仅匹配失败且有来源遇到网络或服务器故障时返回。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retryable: bool,
}

#[derive(Deserialize)]
struct LyricApiResponse {
    #[serde(default)]
    data: Option<LyricApiData>,
}

#[derive(Deserialize)]
struct LyricApiData {
    #[serde(default)]
    lrc: Option<String>,
    #[serde(default)]
    trans: Option<String>,
    #[serde(default)]
    yrc: Option<String>,
}

#[derive(Deserialize)]
struct ViewDetailResponse {
    #[serde(default)]
    code: Option<i64>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    data: Option<ViewDetailData>,
}

#[derive(Deserialize)]
struct ViewDetailData {
    #[serde(default, rename = "View")]
    view: Option<ViewDetail>,
    #[serde(default, rename = "Tags")]
    tags: Option<Vec<ViewTag>>,
}

#[derive(Deserialize)]
struct ViewDetail {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    desc: Option<String>,
    #[serde(default)]
    duration: Option<i64>,
    #[serde(default)]
    videos: Option<i64>,
    #[serde(default)]
    pages: Option<Vec<ViewPage>>,
    #[serde(default)]
    ugc_season: Option<serde_json::Value>,
    #[serde(default)]
    owner: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct ViewSeason {
    id: i64,
    title: String,
    ep_count: usize,
    #[serde(default)]
    sections: Vec<ViewSection>,
}

#[derive(Deserialize)]
struct ViewSection {
    episodes: Vec<ViewEpisode>,
}

#[derive(Deserialize)]
struct ViewEpisode {
    bvid: String,
    title: String,
    arc: ViewEpisodeArc,
}

#[derive(Deserialize)]
struct ViewEpisodeArc {
    pic: Option<String>,
    duration: Option<u64>,
    pubdate: Option<u64>,
    stat: Option<ViewEpisodeStat>,
}

#[derive(Deserialize)]
struct ViewEpisodeStat {
    view: Option<u64>,
}

#[derive(Deserialize)]
struct ViewPage {
    #[serde(default)]
    cid: Option<i64>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    part: Option<String>,
    #[serde(default)]
    duration: Option<i64>,
}

#[derive(Deserialize)]
struct ViewTag {
    #[serde(default)]
    tag_type: Option<String>,
    #[serde(default)]
    tag_name: Option<String>,
}

#[derive(Deserialize)]
struct SongSearchResponse {
    #[serde(default)]
    code: Option<i64>,
    #[serde(default)]
    data: Option<Vec<SongSearchItem>>,
}

#[derive(Deserialize)]
struct SongSearchItem {
    #[serde(default)]
    instrumental: bool,
    #[serde(default)]
    id: Option<i64>,
    #[serde(default)]
    song: Option<String>,
    #[serde(default)]
    singer: Option<String>,
    #[serde(default)]
    interval: Option<String>,
    #[serde(default)]
    grp: Option<Vec<SongSearchItem>>,
}

fn lyrics_cache_dir() -> Result<PathBuf, String> {
    let dir = crate::library::library_root()?.join("lyrics");
    fs::create_dir_all(&dir)
        .map_err(|error| format!("无法创建歌词缓存目录 {}：{error}", dir.display()))?;
    Ok(dir)
}

fn is_safe_song_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

impl Lyrics {
    fn plain(text: String) -> Self {
        Self {
            plain_text: Some(text),
            has_lyric: true,
            ..no_lyrics()
        }
    }

    pub(crate) fn parse(lrc: String, trans: String, yrc: &str) -> Self {
        let mut lines = lines::parse(&lrc, &trans, yrc);
        let crowded = lines::split_crowded(&mut lines);
        Self {
            plain_text: None,
            has_lyric: !lines.is_empty(),
            instrumental: false,
            crowded,
            lines,
            lrc,
            trans,
        }
    }
}

fn read_lyrics_cache(song_id: &str) -> Result<Option<Lyrics>, String> {
    let guard = crate::storage::lock_storage()?;
    let path = lyrics_cache_dir()?.join(format!("{song_id}.json"));
    if !path.try_exists().map_err(|_| "无法检查歌词缓存")? {
        return Ok(None);
    }
    let bytes = crate::storage::read(&guard, &path).map_err(|_| "无法读取歌词缓存")?;
    // 缓存可以重新下载：坏文件按未命中处理，由下次写入覆盖。
    let Some(mut cached) = serde_json::from_slice::<CachedLyrics>(&bytes)
        .ok()
        .filter(|cached| cached.version == CACHE_VERSION && cached.song_id == song_id)
    else {
        return Ok(None);
    };
    if cached.lines.is_none() {
        cached.lines = Some(lines::parse(&cached.lrc, &cached.trans, ""));
        crate::library::write_json_atomic(&guard, &path, &cached)?;
    }
    let mut lines = cached.lines.unwrap();
    // 没有逐字时间的行可以从原文重新解析，旧缓存也用上现在的规则。
    if !lines.is_empty() && lines.iter().all(|line| line.words.is_none()) {
        let parsed = lines::parse(&cached.lrc, &cached.trans, "");
        if !parsed.is_empty() {
            lines = parsed;
        }
    }
    let crowded = lines::split_crowded(&mut lines) || cached.crowded;
    let has_lyric = !cached.instrumental && (!lines.is_empty() || cached.plain_text.is_some());
    let ttl = if has_lyric {
        LYRICS_CACHE_TTL_SECS
    } else {
        NEGATIVE_TTL_SECS
    };
    if unix_now().saturating_sub(cached.cached_at) >= ttl {
        return Ok(None);
    }
    Ok(Some(Lyrics {
        lrc: cached.lrc,
        trans: cached.trans,
        plain_text: cached.plain_text,
        has_lyric,
        instrumental: cached.instrumental,
        crowded,
        lines,
    }))
}

fn write_lyrics_cache(song_id: &str, lyrics: &Lyrics) -> Result<(), String> {
    let guard = crate::storage::lock_storage()?;
    let path = lyrics_cache_dir()?.join(format!("{song_id}.json"));
    crate::library::write_json_atomic(
        &guard,
        &path,
        &CachedLyrics {
            version: CACHE_VERSION,
            song_id: song_id.into(),
            lrc: lyrics.lrc.clone(),
            trans: lyrics.trans.clone(),
            plain_text: lyrics.plain_text.clone(),
            lines: Some(lyrics.lines.clone()),
            instrumental: lyrics.instrumental,
            crowded: lyrics.crowded,
            cached_at: unix_now(),
        },
    )
}

fn video_detail_client() -> Result<reqwest::Client, String> {
    crate::http::client_builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|error| format!("无法创建视频元数据请求客户端：{error}"))
}

fn video_detail_request(client: &reqwest::Client, url: &str) -> reqwest::RequestBuilder {
    client
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            bilibili_music_core::DESKTOP_USER_AGENT,
        )
        .header(
            reqwest::header::REFERER,
            bilibili_music_core::BILIBILI_REFERER,
        )
}

fn video_detail_url(endpoint: &str, bvid: &str) -> String {
    format!(
        "{endpoint}?bvid={}",
        utf8_percent_encode(bvid, NON_ALPHANUMERIC)
    )
}

pub async fn fetch_video_meta(bvid: &str) -> Result<VideoMeta, String> {
    let client = video_detail_client()?;
    fetch_video_meta_url(&client, &video_detail_url(VIEW_DETAIL_URL, bvid)).await
}

async fn fetch_video_meta_url(client: &reqwest::Client, url: &str) -> Result<VideoMeta, String> {
    // Preserve the metadata/lyrics request behavior from 26818b12; collections use the strict path below.
    let mut retried = false;
    let response = loop {
        match video_detail_request(client, url).send().await {
            Ok(response) if response.status().is_success() => {
                match response.json::<serde_json::Value>().await {
                    Ok(response) => break response,
                    Err(error)
                        if !retried
                            && (error.is_timeout() || error.is_connect() || error.is_body()) =>
                    {
                        retried = true;
                    }
                    Err(error) => return Err(format!("视频元数据响应解析失败：{error}")),
                }
            }
            Ok(response) => return Err(format!("视频元数据请求失败：HTTP {}", response.status())),
            Err(error)
                if !retried && (error.is_timeout() || error.is_connect() || error.is_request()) =>
            {
                retried = true;
            }
            Err(error) => return Err(format!("视频元数据请求失败：{error}")),
        }
    };
    let restricted = crate::search::has_search_restriction(&response);
    let detail = serde_json::from_value::<ViewDetailResponse>(response);
    // 已知风控码沿用原错误。仅返回验证字段或详情残缺时也要停止后台查询。
    if restricted
        && !detail
            .as_ref()
            .is_ok_and(|meta| matches!(meta.code, Some(-412 | -352 | -509)))
    {
        return Err("视频元数据请求受限，请稍后再试".to_owned());
    }
    video_meta_from_response(detail.map_err(|error| format!("视频元数据响应解析失败：{error}"))?)
}

pub async fn fetch_collection(
    bvid: &str,
    id: i64,
) -> Result<(CollectionSummary, Vec<crate::search::SearchVideo>, String), String> {
    let client = video_detail_client().map_err(|_| "无法创建视频详情请求客户端".to_owned())?;
    let response = fetch_view_detail(&client, bvid).await?;
    collection_from_response(response, id)
}

fn collection_from_response(
    response: ViewDetailResponse,
    id: i64,
) -> Result<(CollectionSummary, Vec<crate::search::SearchVideo>, String), String> {
    let view = response
        .data
        .and_then(|data| data.view)
        .ok_or("视频详情缺少 View")?;
    let raw_season = view.ugc_season.ok_or("该视频没有合集")?;
    let cover = normalize_thumbnail_url(
        raw_season
            .get("cover")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default(),
    );
    let season: ViewSeason =
        serde_json::from_value(raw_season).map_err(|_| "合集详情格式异常".to_owned())?;
    if season.id != id {
        return Err("合集已变化，请重新展开".to_owned());
    }
    let summary = season.summary();
    if !season.is_complete() {
        return Err("合集详情未返回完整列表，请稍后重试".to_owned());
    }
    let uploader = view
        .owner
        .as_ref()
        .and_then(|owner| owner.get("name"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    let items: Result<Vec<_>, String> = season
        .sections
        .into_iter()
        .flat_map(|section| section.episodes)
        .map(|episode| {
            if !episode.bvid.starts_with("BV") || episode.bvid.len() != 12 {
                return Err("合集详情包含无效的 BV 号".to_owned());
            }
            Ok(crate::search::SearchVideo {
                bvid: episode.bvid,
                title: episode.title,
                uploader: uploader.to_owned(),
                thumbnail_url: normalize_thumbnail_url(
                    episode.arc.pic.as_deref().unwrap_or_default(),
                ),
                duration_seconds: episode.arc.duration.unwrap_or_default(),
                play_count: episode.arc.stat.and_then(|stat| stat.view),
                pubdate: episode.arc.pubdate,
                skip_channel: false,
                collection_rank: None,
            })
        })
        .collect();
    Ok((summary, items?, cover))
}

pub fn collection_page(
    items: &[crate::search::SearchVideo],
    page: u32,
) -> Result<CollectionPage, String> {
    if page == 0 {
        return Err("合集页码必须大于 0".to_owned());
    }
    let start = (page as usize - 1).saturating_mul(20);
    let end = start.saturating_add(20).min(items.len());
    Ok(CollectionPage {
        items: items.get(start..end).unwrap_or(&[]).to_vec(),
        total: items.len(),
        has_more: end < items.len(),
        snapshot: None,
    })
}

async fn fetch_view_detail(
    client: &reqwest::Client,
    bvid: &str,
) -> Result<ViewDetailResponse, String> {
    if bvid.len() != 12
        || !bvid.starts_with("BV")
        || !bvid[2..].bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return Err("无效的 BV 号".to_owned());
    }
    fetch_view_detail_url(client, &video_detail_url(VIEW_DETAIL_URL, bvid)).await
}

async fn fetch_view_detail_url(
    client: &reqwest::Client,
    url: &str,
) -> Result<ViewDetailResponse, String> {
    let mut retried = false;
    let response = loop {
        match video_detail_request(client, url).send().await {
            Ok(response) => break response,
            Err(error)
                if !retried && (error.is_timeout() || error.is_connect() || error.is_request()) =>
            {
                retried = true
            }
            Err(_) => return Err("视频详情请求失败，请检查网络后重试".to_owned()),
        }
    };
    if response.status().as_u16() == 412 {
        return Err("B站拒绝了视频详情请求（HTTP 412），请稍后再试".to_owned());
    }
    if !response.status().is_success() {
        return Err(format!("视频详情请求失败：HTTP {}", response.status()));
    }
    let envelope = response
        .json::<ViewDetailResponse>()
        .await
        .map_err(|_| "视频详情响应无法解析".to_owned())?;
    if envelope.code == Some(-412) {
        return Err("B站拒绝了视频详情请求（code -412），请稍后再试".to_owned());
    }
    if envelope.code != Some(0) {
        return Err(format!(
            "B站视频详情接口返回错误（code {}）",
            envelope.code.unwrap_or(-1)
        ));
    }
    Ok(envelope)
}

#[tauri::command]
pub fn get_cached_video_pages(
    bvids: Vec<String>,
) -> Result<HashMap<String, CachedVideoPages>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    let Ok(path) = video_pages_cache_path() else {
        return Ok(HashMap::new());
    };
    let Ok(file) = crate::library::read_json_or_default::<VideoPagesCacheFile>(guard, &path) else {
        return Ok(HashMap::new());
    };
    Ok(fresh_video_pages_entries(file, bvids, unix_now()))
}

impl From<&VideoMeta> for CachedVideoPages {
    fn from(meta: &VideoMeta) -> Self {
        Self {
            videos: meta.videos,
            pages: meta.pages.clone(),
            cached_at: unix_now(),
            owner: meta.owner.clone(),
            music_metadata: meta.music_metadata.clone(),
        }
    }
}

pub fn cache_video_pages(bvid: String, entry: CachedVideoPages) -> Result<(), String> {
    if bvid.trim().is_empty() || entry.videos < 1 {
        return Ok(());
    }
    let guard = crate::storage::lock_storage()?;
    write_video_pages(&guard, &video_pages_cache_path()?, bvid, entry)
}

fn write_video_pages(
    guard: &crate::storage::StorageGuard,
    path: &std::path::Path,
    bvid: String,
    entry: CachedVideoPages,
) -> Result<(), String> {
    // 分 P 信息可以重新获取，坏文件直接重建，否则之后每次写入都会失败。
    let mut file = crate::library::read_json_or_default::<VideoPagesCacheFile>(guard, path)
        .unwrap_or_default();
    let now = unix_now();
    file.entries
        .retain(|_, saved| now.saturating_sub(saved.cached_at) < VIDEO_PAGES_TTL_SECS);
    file.entries.insert(bvid.trim().to_owned(), entry);
    crate::library::write_json_atomic(guard, path, &file)
}

fn video_pages_cache_path() -> Result<PathBuf, String> {
    Ok(crate::library::library_root()?.join(VIDEO_PAGES_CACHE_FILE))
}

fn fresh_video_pages_entries(
    file: VideoPagesCacheFile,
    bvids: Vec<String>,
    now: i64,
) -> HashMap<String, CachedVideoPages> {
    let requested = bvids
        .into_iter()
        .map(|bvid| bvid.trim().to_owned())
        .filter(|bvid| !bvid.is_empty())
        .collect::<HashSet<_>>();
    file.entries
        .into_iter()
        .filter(|(bvid, entry)| {
            requested.contains(bvid) && now.saturating_sub(entry.cached_at) < VIDEO_PAGES_TTL_SECS
        })
        .collect()
}

fn video_meta_from_response(response: ViewDetailResponse) -> Result<VideoMeta, String> {
    let code = response.code.unwrap_or(-1);
    if code != 0 {
        return Err(format!(
            "B站视频元数据接口返回错误（code {code}）：{}",
            response.message.unwrap_or_else(|| "未知错误".to_string())
        ));
    }

    let data = response
        .data
        .ok_or_else(|| "B站视频元数据响应缺少 data".to_string())?;
    let view = data
        .view
        .ok_or_else(|| "B站视频元数据响应缺少 View".to_string())?;
    let mut bgms = data
        .tags
        .unwrap_or_default()
        .into_iter()
        .filter(|tag| tag.tag_type.as_deref() == Some("bgm"));
    let bgm_name = bgms.next().and_then(|tag| tag.tag_name).and_then(|name| {
        let name = name.trim();
        name.strip_prefix("发现《")
            .and_then(|name| name.strip_suffix('》'))
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
    });
    let collection = view
        .ugc_season
        .and_then(|value| serde_json::from_value::<ViewSeason>(value).ok())
        .filter(ViewSeason::is_complete)
        .map(|season| season.summary())
        .filter(|season| season.total > 1);
    let pages = view
        .pages
        .unwrap_or_default()
        .into_iter()
        .map(|page| PageMeta {
            cid: page.cid.unwrap_or_default(),
            page: page.page.unwrap_or_default(),
            part: page.part.unwrap_or_default(),
            duration: page.duration.unwrap_or_default(),
        })
        .collect();

    // 详情的“发现《…》”只提供曲名。首条标签仍供旧接口使用，多首或多 P 不作为署名。
    let music_metadata = bgm_name
        .as_ref()
        .filter(|_| view.videos == Some(1) && bgms.next().is_none())
        .map(|title| MusicMetadata {
            title: title.clone(),
            artist: String::new(),
        });
    Ok(VideoMeta {
        music_metadata,
        title: view.title.unwrap_or_default(),
        desc: view.desc.unwrap_or_default(),
        duration: view.duration.unwrap_or_default(),
        videos: view.videos.unwrap_or_default(),
        bgm_name,
        pages,
        collection,
        owner: view
            .owner
            .and_then(|owner| owner.get("mid")?.as_u64())
            .filter(|mid| *mid > 0)
            .map(|mid| VideoOwner { mid }),
    })
}

impl ViewSeason {
    fn is_complete(&self) -> bool {
        self.id > 0
            && !self.title.trim().is_empty()
            && self.ep_count > 0
            && !self.sections.is_empty()
            && self
                .sections
                .iter()
                .all(|section| !section.episodes.is_empty())
            && self
                .sections
                .iter()
                .map(|section| section.episodes.len())
                .sum::<usize>()
                == self.ep_count
    }

    fn summary(&self) -> CollectionSummary {
        CollectionSummary {
            id: self.id,
            title: self.title.clone(),
            total: self.ep_count,
        }
    }
}

fn lyrics_from_data(data: LyricApiData) -> Lyrics {
    let lyrics = Lyrics::parse(
        data.lrc.unwrap_or_default(),
        data.trans.unwrap_or_default(),
        data.yrc.as_deref().unwrap_or_default(),
    );
    // 有时间戳或元数据标签却无法解析时，仍按损坏的格式处理。
    if !lyrics.has_lyric
        && !lyrics.lrc.trim().is_empty()
        && !lyrics.lrc.lines().any(|s| s.trim_start().starts_with('['))
    {
        return Lyrics::plain(lyrics.lrc);
    }
    lyrics
}

fn no_lyrics() -> Lyrics {
    Lyrics {
        lrc: String::new(),
        trans: String::new(),
        plain_text: None,
        lines: vec![],
        has_lyric: false,
        instrumental: false,
        crowded: false,
    }
}

#[tauri::command]
pub async fn get_lyrics_by_id(song_id: String) -> Result<Lyrics, String> {
    Source::of(&song_id).fetch(&song_id, None).await
}

#[tauri::command]
pub async fn search_lyrics_songs(
    keyword: String,
    options: Option<LyricsOptions>,
) -> Result<Vec<Candidate>, String> {
    let mut rows = Vec::new();
    let mut failure = None;
    if !keyword.trim().is_empty() {
        for source in options.unwrap_or_default().sources() {
            match source.search(keyword.trim(), None, None).await {
                Ok(found) => rows.extend(found.into_iter().filter(|row| !row.instrumental)),
                Err(error) if sources::is_blocked(&error) => return Err(error),
                Err(error) => failure = Some(error),
            }
        }
    }
    if rows.is_empty() {
        if let Some(error) = failure {
            return Err(error);
        }
    }
    resolve::search_results(rows)
}

#[allow(dead_code)] // 尚未注册为命令，待界面接入。
pub async fn clear_lyrics_cache() -> Result<u32, String> {
    sources::clear_search_cache()?;
    let _guard = crate::storage::lock_storage()?;
    let dir = crate::library::library_root()?.join("lyrics");
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => {
            return Err(format!("无法读取歌词缓存目录 {}：{error}", dir.display()));
        }
    };
    let mut removed = 0u32;
    for entry in entries {
        let entry = entry.map_err(|error| format!("无法读取歌词缓存目录项：{error}"))?;
        if !entry
            .file_type()
            .map_err(|error| format!("无法读取歌词缓存文件类型：{error}"))?
            .is_file()
        {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.ends_with(".json") || name.ends_with(".json.tmp") {
            fs::remove_file(entry.path())
                .map_err(|error| format!("无法删除歌词缓存文件 {name}：{error}"))?;
            removed = removed.saturating_add(1);
        }
    }
    Ok(removed)
}

fn offsets_path() -> Result<PathBuf, String> {
    Ok(crate::library::library_root()?.join(LYRICS_OFFSETS_FILE))
}

fn offset_key(bvid: &str, cid: i64) -> String {
    format!("{}:{}", bvid.trim(), cid)
}

#[tauri::command]
pub async fn get_lyrics_offset(bvid: String, cid: i64) -> Result<i64, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    let file = crate::library::read_json_or_default::<LyricsOffsetsFile>(guard, &offsets_path()?)?;
    Ok(file
        .offsets
        .get(&offset_key(&bvid, cid))
        .copied()
        .unwrap_or(0))
}

#[tauri::command]
pub async fn set_lyrics_offset(bvid: String, cid: i64, offset_ms: i64) -> Result<(), String> {
    timing::save(&bvid, cid, timing::Mode::Manual, offset_ms)
}

fn bindings_path() -> Result<PathBuf, String> {
    Ok(crate::library::library_root()?.join(LYRICS_BINDINGS_FILE))
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs().min(i64::MAX as u64) as i64)
}

fn write_auto_binding(
    guard: &crate::storage::StorageGuard,
    bvid: &str,
    cid: i64,
    binding: LyricsBinding,
    info: &match_info::MatchInfo,
) -> Result<(), String> {
    write_binding(
        guard,
        bvid,
        cid,
        binding,
        Some(AutoMatch {
            recording: info.recording.clone(),
            evidence: info.evidence.clone(),
            version_tags: info.version_tags.clone(),
            time_scale: checked_scale(info.time_scale)?,
        }),
    )
}

fn write_binding(
    guard: &crate::storage::StorageGuard,
    bvid: &str,
    cid: i64,
    binding: LyricsBinding,
    automatic: Option<AutoMatch>,
) -> Result<(), String> {
    if bvid.trim().is_empty() || cid <= 0 {
        return Ok(());
    }
    let path = bindings_path()?;
    let mut file = crate::library::read_json_or_default::<LyricsBindingsFile>(guard, &path)?;
    let key = offset_key(bvid, cid);
    if let Some(ids) = file.rejected.get_mut(&key) {
        ids.remove(&binding.song_id);
    }
    if let Some(info) = automatic {
        file.automatic.insert(key.clone(), info);
    } else {
        file.automatic.remove(&key);
    }
    file.revisions
        .insert(key.clone(), uuid::Uuid::new_v4().to_string());
    file.bindings.insert(key, binding);
    crate::library::write_json_atomic(guard, &path, &file)
}

#[cfg(test)]
pub async fn get_lyrics_binding(bvid: String, cid: i64) -> Result<Option<LyricsBinding>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    if bvid.trim().is_empty() || cid <= 0 {
        return Ok(None);
    }
    let file =
        crate::library::read_json_or_default::<LyricsBindingsFile>(guard, &bindings_path()?)?;
    Ok(file.bindings.get(&offset_key(&bvid, cid)).cloned())
}

#[tauri::command]
pub async fn set_lyrics_binding(
    bvid: String,
    cid: i64,
    song_id: String,
    song_name: String,
    singer: String,
) -> Result<(), String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    write_binding(
        guard,
        &bvid,
        cid,
        LyricsBinding {
            song_id,
            song_name,
            singer,
            source: "manual".to_string(),
            confidence: 1.0,
            checked_at: unix_now(),
        },
        None,
    )
}

#[tauri::command]
pub fn reject_lyrics_candidates(
    bvid: String,
    cid: i64,
    song_ids: Vec<String>,
) -> Result<(), String> {
    if !is_safe_song_id(&bvid)
        || cid <= 0
        || song_ids.is_empty()
        || song_ids.len() > 8
        || song_ids.iter().any(|id| !is_safe_song_id(id))
    {
        return Err("无效的歌词候选".into());
    }
    let guard = crate::storage::lock_storage()?;
    let path = bindings_path()?;
    let mut file = crate::library::read_json_or_default::<LyricsBindingsFile>(&guard, &path)?;
    let key = offset_key(&bvid, cid);
    file.rejected.entry(key).or_default().extend(song_ids);
    crate::library::write_json_atomic(&guard, &path, &file)
}

#[allow(dead_code)] // 尚未注册为命令，待界面接入。
pub async fn clear_lyrics_binding(bvid: String, cid: i64) -> Result<(), String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    if bvid.trim().is_empty() || cid <= 0 {
        return Ok(());
    }
    remove_binding(guard, &offset_key(&bvid, cid))
}

fn remove_binding(guard: &crate::storage::StorageGuard, key: &str) -> Result<(), String> {
    let path = bindings_path()?;
    let mut file = crate::library::read_json_or_default::<LyricsBindingsFile>(guard, &path)?;
    if file.bindings.remove(key).is_none() {
        return Ok(());
    }
    file.automatic.remove(key);
    file.revisions.remove(key);
    crate::library::write_json_atomic(guard, &path, &file)
}

#[cfg(test)]
fn negative_binding_is_fresh(binding: &LyricsBinding, now: i64) -> bool {
    binding.song_id.is_empty()
        && binding.source == "none"
        && now.saturating_sub(binding.checked_at) < NEGATIVE_TTL_SECS
}

fn empty_resolve_outcome(status: &str, offset_ms: i64) -> ResolveOutcome {
    ResolveOutcome {
        status: status.to_string(),
        song_id: String::new(),
        song_name: String::new(),
        singer: String::new(),
        lyrics: None,
        offset_ms,
        used_keyword: String::new(),
        candidates: Vec::new(),
        more: false,
        retryable: false,
        match_info: None,
    }
}

#[cfg(test)]
fn lyric_match_input(meta: VideoMeta, cid: i64) -> MatchInput {
    let page = meta.pages.iter().find(|page| page.cid == cid);
    let page_part = page.map(|page| page.part.clone());
    let page_duration = page.map_or(meta.duration, |page| page.duration);
    MatchInput {
        title: meta.title,
        desc: meta.desc,
        bgm_name: meta.bgm_name,
        videos: meta.videos,
        page_part,
        page_duration,
    }
}

pub(crate) fn validate_import_json(file_name: &str, bytes: &[u8]) -> Result<(), String> {
    match file_name {
        LYRICS_OFFSETS_FILE => {
            crate::library::validate_json_bytes::<LyricsOffsetsFile>(file_name, bytes)
        }
        LYRICS_BINDINGS_FILE => {
            crate::library::validate_json_bytes::<LyricsBindingsFile>(file_name, bytes)
        }
        VIDEO_PAGES_CACHE_FILE => {
            crate::library::validate_json_bytes::<VideoPagesCacheFile>(file_name, bytes)
        }
        _ => unreachable!("lyrics backup dispatch must use a declared file"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_pages_cache_reads_legacy_rows_and_writes_mid_from_view() {
        let dir = std::env::temp_dir().join(format!("bili-r3-pages-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("video_pages.json");
        let bvid = "BV0000000001";
        std::fs::write(
            &path,
            serde_json::to_vec(&serde_json::json!({
                "version": VIDEO_PAGES_CACHE_VERSION,
                "entries": {(bvid): {"videos":1,"pages":[],"cached_at":1}},
            }))
            .unwrap(),
        )
        .unwrap();
        let guard = crate::storage::lock_storage().unwrap();
        let legacy: VideoPagesCacheFile =
            crate::library::read_json_or_default(&guard, &path).unwrap();
        assert_eq!(legacy.entries[bvid].videos, 1);
        assert!(legacy.entries[bvid].owner.is_none());
        let detail = video_meta_from_response(
            serde_json::from_value(serde_json::json!({
                "code":0,"data":{"View":{"videos":1,"owner":{"mid":700,"name":"合成作者"}}},
            }))
            .unwrap(),
        )
        .unwrap();
        write_video_pages(&guard, &path, bvid.into(), (&detail).into()).unwrap();
        let updated: VideoPagesCacheFile =
            crate::library::read_json_or_default(&guard, &path).unwrap();
        assert_eq!(updated.entries[bvid].owner.as_ref().unwrap().mid, 700);
        let json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(json["entries"][bvid]["owner"]["mid"], 700);
        // 分 P 缓存可以重新获取，损坏后下一次写入必须能恢复。
        std::fs::write(&path, "broken").unwrap();
        write_video_pages(&guard, &path, bvid.into(), (&detail).into()).unwrap();
        let healed: VideoPagesCacheFile =
            crate::library::read_json_or_default(&guard, &path).unwrap();
        assert_eq!(healed.entries[bvid].owner.as_ref().unwrap().mid, 700);
        drop(guard);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn video_pages_cache_write_drops_expired_rows() {
        let dir = std::env::temp_dir().join(format!("bili-r3-pages-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("video_pages.json");
        let row = |cached_at: i64| -> CachedVideoPages {
            serde_json::from_value(serde_json::json!({"videos":1,"pages":[],"cached_at":cached_at}))
                .unwrap()
        };
        let guard = crate::storage::lock_storage().unwrap();
        let now = unix_now();
        write_video_pages(&guard, &path, "fresh".into(), row(now)).unwrap();
        write_video_pages(
            &guard,
            &path,
            "expired".into(),
            row(now - VIDEO_PAGES_TTL_SECS),
        )
        .unwrap();
        write_video_pages(&guard, &path, "added".into(), row(now)).unwrap();
        let saved: VideoPagesCacheFile =
            crate::library::read_json_or_default(&guard, &path).unwrap();
        let mut keys: Vec<_> = saved.entries.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["added", "fresh"]);
        drop(guard);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn song_id_cache_keys_reject_unsafe_paths() {
        assert!(is_safe_song_id("107192078"));
        for song_id in ["../etc", "a/b", "", "a b"] {
            assert!(!is_safe_song_id(song_id), "{song_id}");
        }
    }

    #[test]
    fn lyric_cache_migrates_and_expires_only_confirmed_misses() {
        let root = std::env::temp_dir().join(format!("lyrics-{}", uuid::Uuid::new_v4()));
        crate::storage::set_test_root(root.clone());
        let path = lyrics_cache_dir().unwrap().join("123.json");
        fs::write(&path,serde_json::to_vec(&serde_json::json!({"version":1,"song_id":"123","lrc":"[00:01]旧歌词","trans":"","cached_at":unix_now()})).unwrap()).unwrap();
        assert_eq!(
            read_lyrics_cache("123").unwrap().unwrap().lines[0].text,
            "旧歌词"
        );
        let mut cache: CachedLyrics = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(cache.lines.is_some());
        write_lyrics_cache("123", &no_lyrics()).unwrap();
        assert!(!read_lyrics_cache("123").unwrap().unwrap().has_lyric);
        cache.lines = Some(vec![]);
        cache.cached_at = unix_now() - NEGATIVE_TTL_SECS;
        fs::write(&path, serde_json::to_vec(&cache).unwrap()).unwrap();
        assert!(read_lyrics_cache("123").unwrap().is_none());
        // 歌词缓存可以重新下载，坏文件或不认识的版本按未命中处理，由下次写入覆盖。
        for broken in ["broken", r#"{"version":99,"song_id":"123"}"#] {
            fs::write(&path, broken).unwrap();
            assert!(read_lyrics_cache("123").unwrap().is_none());
        }
        write_lyrics_cache("123", &no_lyrics()).unwrap();
        assert!(read_lyrics_cache("123").unwrap().is_some());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cached_lyrics_json_round_trips() {
        let cached = CachedLyrics {
            version: CACHE_VERSION,
            song_id: "107192078".to_string(),
            lrc: "[00:00.00]歌词".to_string(),
            trans: "[00:00.00]translation".to_string(),
            plain_text: None,
            lines: None,
            instrumental: false,
            crowded: false,
            cached_at: 123456789,
        };
        let json = serde_json::to_string(&cached).unwrap();
        let decoded = serde_json::from_str::<CachedLyrics>(&json).unwrap();
        assert_eq!(decoded.version, cached.version);
        assert_eq!(decoded.song_id, cached.song_id);
        assert_eq!(decoded.lrc, cached.lrc);
        assert_eq!(decoded.trans, cached.trans);
        assert_eq!(decoded.cached_at, cached.cached_at);
    }

    #[test]
    fn video_pages_cache_only_returns_requested_fresh_entries() {
        let page = PageMeta {
            cid: 1,
            page: 1,
            part: "P1".to_owned(),
            duration: 60,
        };
        let file = VideoPagesCacheFile {
            version: VIDEO_PAGES_CACHE_VERSION,
            entries: HashMap::from([
                (
                    "BVfresh".to_owned(),
                    CachedVideoPages {
                        music_metadata: None,
                        videos: 1,
                        pages: vec![page.clone()],
                        cached_at: 100,
                        owner: None,
                    },
                ),
                (
                    "BVstale".to_owned(),
                    CachedVideoPages {
                        music_metadata: None,
                        videos: 1,
                        pages: vec![page],
                        cached_at: 100 - VIDEO_PAGES_TTL_SECS,
                        owner: None,
                    },
                ),
            ]),
        };
        let entries =
            fresh_video_pages_entries(file, vec!["BVfresh".to_owned(), "BVstale".to_owned()], 100);
        assert_eq!(entries.len(), 1);
        assert!(entries.contains_key("BVfresh"));
    }

    #[test]
    fn missing_lyrics_is_a_successful_empty_result() {
        for json in [
            r#"{"code":404,"message":"not found"}"#,
            r#"{"code":200,"data":{"lrc":"","trans":null}}"#,
        ] {
            let response = serde_json::from_str::<LyricApiResponse>(json).unwrap();
            let lyrics = response.data.map_or_else(no_lyrics, lyrics_from_data);
            assert!(!lyrics.has_lyric);
            assert!(lyrics.lrc.is_empty());
            assert!(lyrics.trans.is_empty());
        }
    }

    #[test]
    fn lyric_offsets_default_cleanly_and_trim_the_bvid_key() {
        let file = LyricsOffsetsFile::default();
        assert_eq!(file.version, OFFSETS_VERSION);
        assert!(file.offsets.is_empty());
        assert_eq!(offset_key("  BV1xx411c7mD  ", 123), "BV1xx411c7mD:123");
    }

    #[tokio::test]
    async fn automatic_timing_is_scoped_to_binding_and_independent_of_user_offset() {
        use match_info::{Evidence, MatchInfo, Recording, VersionTag};
        let root = std::env::temp_dir().join(format!("lyrics-timing-{}", uuid::Uuid::new_v4()));
        crate::storage::set_test_root(root.clone());
        let bv = "BV0000000001";
        let read = || -> LyricsBindingsFile {
            crate::library::read_json_or_default(
                &crate::storage::lock_storage().unwrap(),
                &bindings_path().unwrap(),
            )
            .unwrap()
        };
        for (cid, scale) in [(1, 1.05), (2, 0.94)] {
            let binding = LyricsBinding {
                song_id: cid.to_string(),
                song_name: "测试曲".into(),
                singer: "歌手".into(),
                source: "auto".into(),
                confidence: 1.0,
                checked_at: 123,
            };
            let info = MatchInfo {
                recording: Recording::OriginalSong,
                evidence: vec![Evidence::Title],
                version_tags: vec![VersionTag::Cover],
                time_scale: scale,
                ..MatchInfo::default()
            };
            write_auto_binding(
                &crate::storage::lock_storage().unwrap(),
                bv,
                cid,
                binding,
                &info,
            )
            .unwrap();
        }
        let first = offset_key(bv, 1);
        let second = offset_key(bv, 2);
        for offset in [120, 0, -230] {
            set_lyrics_offset(bv.into(), 1, offset).await.unwrap();
            assert_eq!(get_lyrics_offset(bv.into(), 1).await.unwrap(), offset);
            let file = read();
            let saved = &file.automatic[&first];
            assert_eq!(saved.time_scale, 1.05);
            assert_eq!(saved.recording, Recording::OriginalSong);
            assert_eq!(saved.evidence, [Evidence::Title]);
            assert_eq!(saved.version_tags, [VersionTag::Cover]);
        }
        set_lyrics_binding(bv.into(), 1, "3".into(), "手选".into(), "歌手".into())
            .await
            .unwrap();
        let file = read();
        assert!(!file.automatic.contains_key(&first));
        assert_eq!(file.automatic[&second].time_scale, 0.94);
        assert_eq!(get_lyrics_offset(bv.into(), 1).await.unwrap(), -230);
        clear_lyrics_binding(bv.into(), 2).await.unwrap();
        assert!(read().automatic.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn video_meta_extracts_first_bgm_and_pages() {
        let response = serde_json::from_str::<ViewDetailResponse>(
            r#"{
                "code": 0,
                "data": {
                    "View": {
                        "title": "标题",
                        "desc": "简介",
                        "duration": 123,
                        "videos": 1,
                        "pages": [{"cid": 456, "page": 1, "part": "正片", "duration": 123}]
                    },
                    "Tags": [
                        {"tag_type": "bgm", "tag_name": "发现《告白气球》"},
                        {"tag_type": "bgm", "tag_name": "发现《第二首》"}
                    ]
                }
            }"#,
        )
        .unwrap();
        let meta = video_meta_from_response(response).unwrap();
        assert_eq!(meta.bgm_name.as_deref(), Some("告白气球"));
        assert!(meta.music_metadata.is_none());
        assert_eq!(meta.pages.len(), 1);
        assert_eq!(meta.pages[0].cid, 456);

        let no_bgm = serde_json::from_str::<ViewDetailResponse>(
            r#"{"code":0,"data":{"View":{},"Tags":[]}}"#,
        )
        .unwrap();
        assert!(video_meta_from_response(no_bgm).unwrap().bgm_name.is_none());
    }

    #[test]
    fn collection_summary_and_in_memory_page_use_sanitized_detail() {
        let response: ViewDetailResponse = serde_json::from_value(serde_json::json!({
            "code": 0,
            "data": { "View": { "title": "普通视频", "videos": 1, "owner": { "name": "作者" },
                "ugc_season": { "id": 42, "title": "合集", "ep_count": 2, "sections": [
                    { "episodes": [
                        { "bvid": "BV0000000001", "title": "第一首", "arc": { "pic": "https://example.invalid/1", "duration": 60, "pubdate": 123, "stat": { "view": 7 } } },
                        { "bvid": "BV0000000002", "title": "第二首", "arc": { "pic": "https://example.invalid/2", "duration": 90 } }
                    ] }
                ] }
            } }
        })).unwrap();
        let meta_response = serde_json::from_value(serde_json::json!({
            "code": 0, "data": { "View": { "ugc_season": response.data.as_ref().unwrap().view.as_ref().unwrap().ugc_season } }
        })).unwrap();
        let summary = video_meta_from_response(meta_response)
            .unwrap()
            .collection
            .unwrap();
        assert_eq!(
            (summary.id, summary.title.as_str(), summary.total),
            (42, "合集", 2)
        );
        let (_, items, _) = collection_from_response(response, 42).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].uploader, "作者");
        assert_eq!(items[0].play_count, Some(7));
        assert_eq!(items[1].duration_seconds, 90);
        let page = collection_page(&items, 1).unwrap();
        assert_eq!(page.items.len(), 2);
        assert!(!page.has_more);
        assert!(collection_page(&items, 0).is_err());
        assert!(collection_page(&items, 2).unwrap().items.is_empty());
    }

    #[test]
    fn collection_cover_is_optional_and_does_not_affect_the_metadata_or_lyrics_path() {
        for cover in [
            serde_json::json!("https://example.invalid/collection.jpg"),
            serde_json::json!(42),
            serde_json::Value::Null,
        ] {
            let value = serde_json::json!({"code":0,"data":{"View":{"title":"原视频","desc":"原简介","ugc_season":{
                "id":42,"title":"合集","cover":cover,"ep_count":2,"sections":[{"episodes":[
                    {"bvid":"BV0000000001","title":"一","arc":{}},{"bvid":"BV0000000002","title":"二","arc":{}}
                ]}]
            }}}});
            let meta =
                video_meta_from_response(serde_json::from_value(value.clone()).unwrap()).unwrap();
            assert_eq!(meta.title, "原视频");
            assert_eq!(meta.desc, "原简介");
            assert_eq!(meta.collection.unwrap().total, 2);
            let (_, _, parsed_cover) =
                collection_from_response(serde_json::from_value(value).unwrap(), 42).unwrap();
            assert_eq!(parsed_cover, cover.as_str().unwrap_or_default());
        }
    }

    #[test]
    fn collection_cover_and_episode_pics_are_normalized() {
        for (raw, expected) in [
            (
                " //i0.hdslb.com/bfs/archive/cover.jpg ",
                "https://i0.hdslb.com/bfs/archive/cover.jpg",
            ),
            (
                " http://i0.hdslb.com/bfs/archive/cover.jpg ",
                "https://i0.hdslb.com/bfs/archive/cover.jpg",
            ),
            (
                " https://i0.hdslb.com/bfs/archive/cover.jpg ",
                "https://i0.hdslb.com/bfs/archive/cover.jpg",
            ),
            ("   ", ""),
            ("", ""),
        ] {
            let response: ViewDetailResponse = serde_json::from_value(serde_json::json!({
                "code": 0,
                "data": { "View": { "ugc_season": { "id": 42, "title": "合集", "cover": raw, "ep_count": 1, "sections": [
                    { "episodes": [
                        { "bvid": "BV0000000001", "title": "第一首", "arc": { "pic": raw } }
                    ] }
                ] } } }
            }))
            .unwrap();
            let (_, items, cover) = collection_from_response(response, 42).unwrap();
            assert_eq!(cover, expected, "cover {raw:?}");
            assert_eq!(items[0].thumbnail_url, expected, "episode {raw:?}");
        }

        let missing: ViewDetailResponse = serde_json::from_value(serde_json::json!({
            "code": 0,
            "data": { "View": { "ugc_season": { "id": 42, "title": "合集", "ep_count": 1, "sections": [
                { "episodes": [{ "bvid": "BV0000000001", "title": "第一首", "arc": {} }] }
            ] } } }
        }))
        .unwrap();
        let (_, items, cover) = collection_from_response(missing, 42).unwrap();
        assert_eq!(cover, "");
        assert_eq!(items[0].thumbnail_url, "");
    }

    #[test]
    fn incomplete_collection_is_rejected_without_fetching_more() {
        let response: ViewDetailResponse = serde_json::from_value(serde_json::json!({
            "code": 0, "data": { "View": { "ugc_season": { "id": 42, "title": "合集", "ep_count": 2, "sections": [{ "episodes": [] }] } } }
        })).unwrap();
        assert!(collection_from_response(response, 42)
            .err()
            .unwrap()
            .contains("未返回完整列表"));
    }

    #[tokio::test]
    async fn detail_rate_limit_is_not_retried() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/detail", listener.local_addr().unwrap());
        let requests = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&requests);
        let server = tokio::spawn(async move {
            while let Ok(Ok((mut stream, _))) =
                tokio::time::timeout(Duration::from_millis(300), listener.accept()).await
            {
                counted.fetch_add(1, Ordering::SeqCst);
                let mut buffer = [0; 512];
                let _ = stream.read(&mut buffer).await;
                stream.write_all(b"HTTP/1.1 412 Precondition Failed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
            }
        });
        let client = reqwest::Client::new();
        assert!(fetch_view_detail_url(&client, &url)
            .await
            .err()
            .unwrap()
            .contains("HTTP 412"));
        server.await.unwrap();
        assert_eq!(requests.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn negative_binding_expires_at_the_ttl_boundary() {
        let file = LyricsBindingsFile::default();
        assert_eq!(file.version, BINDINGS_VERSION);

        let binding = LyricsBinding {
            song_id: String::new(),
            song_name: String::new(),
            singer: String::new(),
            source: "none".to_string(),
            confidence: 0.0,
            checked_at: 100,
        };
        assert!(negative_binding_is_fresh(
            &binding,
            100 + NEGATIVE_TTL_SECS - 1
        ));
        assert!(!negative_binding_is_fresh(
            &binding,
            100 + NEGATIVE_TTL_SECS
        ));
    }
}

#[cfg(test)]
mod detail_tests;
