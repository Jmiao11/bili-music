use bilibili_music_core::{StreamAudioInfo, BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::header::{ACCEPT_ENCODING, COOKIE, RANGE, REFERER, SET_COOKIE, USER_AGENT};
use reqwest::redirect::Policy;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;

const HOME_URL: &str = "https://www.bilibili.com/";
const SPI_URL: &str = "https://api.bilibili.com/x/frontend/finger/spi";
const VIEW_URL: &str = "https://api.bilibili.com/x/web-interface/wbi/view";
const PLAYURL_URL: &str = "https://api.bilibili.com/x/player/wbi/playurl";
const AUDIO_PROBE_RANGE: &str = "bytes=0-4095";
pub(crate) const AUDIO_PROBE_BYTES: usize = 4096;
use bili_playback::source::{codec_matches, kbps};
pub use bili_playback::source::{
    Allowed, AudioQuality, Premium, AAC_AUDIO_IDS, PLAYABLE_AUDIO_IDS,
};

#[derive(Clone, Debug, Default)]
pub struct GuestPageHint {
    pub quality: AudioQuality,
    pub allowed: Allowed,
    pub cid: Option<u64>,
    pub page: Option<u32>,
    pub part: Option<String>,
    pub duration_seconds: Option<u64>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPage {
    pub page: u32,
    pub cid: u64,
    pub part: String,
    pub duration_seconds: u64,
    /// 原视频标题。分 P 名常常是歌名，前端靠它显示正确的视频名。
    pub video_title: String,
}

pub struct GuestPlayurlClient {
    client: reqwest::Client,
    guest_identity: RwLock<Option<GuestIdentity>>,
    wbi_cache: RwLock<Option<CachedWbiKey>>,
}

#[derive(Clone)]
struct CachedWbiKey {
    mixin_key: String,
    fetched_at: Instant,
}

impl GuestPlayurlClient {
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            client: build_client()?,
            guest_identity: RwLock::new(None),
            wbi_cache: RwLock::new(None),
        })
    }

    pub async fn resolve_with_auth(
        &self,
        bvid: &str,
        page_hint: Option<GuestPageHint>,
        auth_cookie: Option<&str>,
        cancellation: &AtomicBool,
    ) -> Result<StreamAudioInfo, String> {
        #[cfg(debug_assertions)]
        let mut diag = ResolveDiag::new();
        let bvid = bvid.trim();
        if !is_valid_bvid(bvid) {
            return Err(format!("invalid Bilibili BV ID: {bvid}"));
        }

        ensure_not_cancelled(cancellation)?;
        #[cfg(debug_assertions)]
        if debug_force_guest_failure() {
            return Err("debug forced guest resolve failure".to_owned());
        }

        let guest = self.guest_identity(cancellation).await?;
        let cookie_header = guest.cookie_header();
        ensure_not_cancelled(cancellation)?;

        let mixin_key = self.wbi_key(&cookie_header, cancellation, false).await?;
        ensure_not_cancelled(cancellation)?;

        let view = fetch_view(
            &self.client,
            bvid,
            &cookie_header,
            &mixin_key,
            Some(cancellation),
            || self.wbi_key(&cookie_header, cancellation, true),
        )
        .await?;
        ensure_not_cancelled(cancellation)?;

        let target_cid = page_hint
            .as_ref()
            .and_then(|hint| hint.cid)
            .unwrap_or(view.cid);
        #[cfg(debug_assertions)]
        {
            diag.playurl_started = Some(Instant::now());
        }
        let playurl = fetch_playurl(
            &self.client,
            bvid,
            target_cid,
            &cookie_header,
            auth_cookie,
            &mixin_key,
            Some(cancellation),
            || self.wbi_key(&cookie_header, cancellation, true),
        )
        .await?;
        #[cfg(debug_assertions)]
        {
            diag.playurl_elapsed = diag.playurl_started.take().unwrap().elapsed();
        }
        ensure_not_cancelled(cancellation)?;

        // DASH 音频轨优先；新投稿可能只有 durl 混合流，作为兜底。
        let quality = page_hint
            .as_ref()
            .map(|hint| hint.quality)
            .unwrap_or_default();
        let allowed = auth_cookie
            .and(page_hint.as_ref().map(|hint| hint.allowed))
            .unwrap_or_default();
        let (audio_url, muxed_preview, audio_id, tracks) = match select_audio_tracks(
            playurl.data.as_ref(),
            quality,
            auth_cookie.is_some(),
            allowed,
        ) {
            Ok((choices, tracks)) => {
                #[cfg(debug_assertions)]
                stream_diag_tracks(playurl.data.as_ref(), Some(choices[0].id));
                #[cfg(debug_assertions)]
                {
                    diag.probe_started = Some(Instant::now());
                }
                let (audio_url, id) = first_working_track(&self.client, &choices).await?;
                #[cfg(debug_assertions)]
                {
                    diag.probe_elapsed = diag.probe_started.take().unwrap().elapsed();
                }
                (audio_url.to_owned(), false, Some(id), tracks)
            }
            Err(audio_error) => {
                #[cfg(debug_assertions)]
                stream_diag_tracks(playurl.data.as_ref(), None);
                let durl = select_muxed_durl(playurl.data.as_ref());
                match durl {
                    Ok(durl) => {
                        #[cfg(debug_assertions)]
                        {
                            diag.probe_started = Some(Instant::now());
                        }
                        let url = first_working_muxed_url(&self.client, durl).await?;
                        #[cfg(debug_assertions)]
                        {
                            diag.probe_elapsed = diag.probe_started.take().unwrap().elapsed();
                        }
                        (url, true, None, Vec::new())
                    }
                    Err(durl_error) => {
                        return Err(format!(
                            "{audio_error}; durl fallback unavailable: {durl_error}"
                        ));
                    }
                }
            }
        };
        ensure_not_cancelled(cancellation)?;

        let title = page_hint
            .as_ref()
            .and_then(|hint| hint.part.as_deref())
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .map(str::to_owned)
            .unwrap_or(view.title);
        let duration_seconds = page_hint
            .as_ref()
            .and_then(|hint| hint.duration_seconds)
            .unwrap_or(view.duration_seconds);

        Ok(StreamAudioInfo {
            measured_lufs: playurl
                .data
                .as_ref()
                .and_then(|data| bili_playback::source::measured_lufs(&data.volume)),
            available_audio_ids: tracks.iter().map(|(id, _)| *id).collect(),
            audio_bitrates: tracks
                .into_iter()
                .filter_map(|(id, kbps)| Some((id, kbps?)))
                .collect(),
            audio_id,
            is_fallback: false,
            audio_url,
            title,
            uploader: view.uploader,
            thumbnail_url: normalize_url(&view.thumbnail_url),
            duration_seconds: duration_seconds as f64,
            muxed_preview,
        })
    }

    pub(crate) async fn video_data(
        &self,
        bvid: &str,
        cid: Option<u64>,
        auth: Option<&str>,
    ) -> Result<crate::video::VideoData, String> {
        let cancellation = AtomicBool::new(false);
        let cookie = self.guest_cookie_header().await?;
        let key = self.wbi_key(&cookie, &cancellation, false).await?;
        let refresh = || self.wbi_key(&cookie, &cancellation, true);
        let cid = match cid {
            Some(cid) => cid,
            None => {
                fetch_view_with_http(
                    &self.client,
                    bvid,
                    &cookie,
                    &key,
                    None,
                    VIEW_URL,
                    true,
                    |request| send_with_guest_retry(request, "view", None),
                    refresh,
                )
                .await?
                .cid
            }
        };
        let result = fetch_playurl_with_http(
            &self.client,
            bvid,
            cid,
            &cookie,
            auth,
            &key,
            None,
            PLAYURL_URL,
            |request| send_with_guest_retry(request, "playurl", None),
            refresh,
        )
        .await?;
        result.data.ok_or_else(|| "视频没有可用的播放信息".into())
    }

    pub(crate) async fn probe_video(&self, stream: &DurlStream) -> Result<reqwest::Url, String> {
        let mut hosts = FailedProbeHosts::default();
        for candidate in ordered_candidates(stream.url_candidates()) {
            let Ok(url) = reqwest::Url::parse(&normalize_url(candidate)) else {
                continue;
            };
            let (host, skip) = hosts.candidate(url.as_str());
            if skip || crate::proxy::validate_cdn_url(&url).is_err() {
                continue;
            }
            match probe_media_url(&self.client, url.as_str(), true).await {
                Ok(probe) if probe.looks_mp4() => return Ok(url),
                Ok(_) => continue,
                Err(error) if error == PLAYURL_RESTRICTED => return Err(error),
                Err(_) => hosts.record_failure(host),
            }
        }
        Err("视频线路不可用或不是 MP4".into())
    }

    pub async fn pages(&self, bvid: &str) -> Result<Vec<VideoPage>, String> {
        let bvid = bvid.trim();
        if !is_valid_bvid(bvid) {
            return Err(format!("invalid Bilibili BV ID: {bvid}"));
        }

        let cancellation = AtomicBool::new(false);
        let guest = self.guest_identity(&cancellation).await?;
        let cookie_header = guest.cookie_header();
        let mixin_key = self.wbi_key(&cookie_header, &cancellation, false).await?;
        let view = fetch_view(
            &self.client,
            bvid,
            &cookie_header,
            &mixin_key,
            Some(&cancellation),
            || self.wbi_key(&cookie_header, &cancellation, true),
        )
        .await?;
        Ok(view.pages)
    }

    pub async fn guest_cookie_header(&self) -> Result<String, String> {
        let cancellation = AtomicBool::new(false);
        let guest = self.guest_identity(&cancellation).await?;
        Ok(guest.cookie_header())
    }

    async fn guest_identity(&self, cancellation: &AtomicBool) -> Result<GuestIdentity, String> {
        if let Some(identity) = self.guest_identity.read().await.as_ref().cloned() {
            return Ok(identity);
        }

        ensure_not_cancelled(cancellation)?;
        let identity = issue_guest_identity(&self.client, Some(cancellation)).await?;
        ensure_not_cancelled(cancellation)?;
        *self.guest_identity.write().await = Some(identity.clone());
        Ok(identity)
    }

    pub(crate) async fn cached_wbi_key(&self) -> Option<String> {
        self.wbi_cache
            .read()
            .await
            .as_ref()
            .filter(|key| key.fetched_at.elapsed() < crate::wbi::WBI_CACHE_TTL)
            .map(|key| key.mixin_key.clone())
    }

    async fn wbi_key(
        &self,
        cookie_header: &str,
        cancellation: &AtomicBool,
        force_refresh: bool,
    ) -> Result<String, String> {
        if !force_refresh {
            if let Some(cached) = self.wbi_cache.read().await.as_ref() {
                if cached.fetched_at.elapsed() < crate::wbi::WBI_CACHE_TTL {
                    return Ok(cached.mixin_key.clone());
                }
            }
        }

        ensure_not_cancelled(cancellation)?;
        let mixin_key = crate::wbi::fetch_mixin_key_cancellable(
            &self.client,
            Some(cookie_header),
            cancellation,
        )
        .await?;
        ensure_not_cancelled(cancellation)?;
        *self.wbi_cache.write().await = Some(CachedWbiKey {
            mixin_key: mixin_key.clone(),
            fetched_at: Instant::now(),
        });
        Ok(mixin_key)
    }
}

// Drop also reports early errors/cancellation without changing resolve's return paths.
#[cfg(debug_assertions)]
struct ResolveDiag {
    started: Instant,
    playurl_started: Option<Instant>,
    playurl_elapsed: Duration,
    probe_started: Option<Instant>,
    probe_elapsed: Duration,
}

#[cfg(debug_assertions)]
impl ResolveDiag {
    fn new() -> Self {
        let started = Instant::now();
        Self {
            started,
            playurl_started: None,
            playurl_elapsed: Duration::ZERO,
            probe_started: None,
            probe_elapsed: Duration::ZERO,
        }
    }
}

#[cfg(debug_assertions)]
impl Drop for ResolveDiag {
    fn drop(&mut self) {
        let total = self.started.elapsed();
        let playurl = self
            .playurl_started
            .map(|start| start.elapsed())
            .unwrap_or(self.playurl_elapsed);
        let probe = self
            .probe_started
            .map(|start| start.elapsed())
            .unwrap_or(self.probe_elapsed);
        eprintln!(
            "[stream-diag] resolve exit timestamp={:?} id={:?} 本次解析总耗时 {}ms，其中 playurl 请求 {}ms，probe 合计 {}ms（含候选遍历及诊断日志）",
            SystemTime::now(), self.started, total.as_millis(), playurl.as_millis(), probe.as_millis()
        );
    }
}

/// 高规格音轨的地址失效时改用下一条。断网和受限换音轨也没用，直接报出来。
async fn first_working_track<'a>(
    client: &reqwest::Client,
    choices: &[&'a AudioStream],
) -> Result<(&'a str, i64), String> {
    let mut choices = choices.iter();
    loop {
        let track = choices.next().expect("至少有一条音轨");
        match first_working_audio_url(client, track).await {
            Ok(url) => return Ok((url, track.id)),
            Err(error)
                if Premium::of(track.id).is_none()
                    || choices.len() == 0
                    || !error.contains("probe returned") =>
            {
                return Err(error)
            }
            Err(error) => {
                eprintln!(
                    "[prepare_audio] track {} unavailable, trying the next one: {error}",
                    track.id
                );
            }
        }
    }
}

async fn first_working_audio_url<'a>(
    client: &reqwest::Client,
    audio: &'a AudioStream,
) -> Result<&'a str, String> {
    let candidates = ordered_candidates(audio.url_candidates());
    #[cfg(debug_assertions)]
    stream_diag_candidates(audio, &candidates);
    if candidates.is_empty() {
        return Err(format!(
            "selected audio id {} has no baseUrl/base_url or backup URLs",
            audio.id
        ));
    }

    let mut last_error = None;
    let mut probe_hosts = FailedProbeHosts::default();
    #[cfg(debug_assertions)]
    let mut candidate_index = 0;
    for candidate in candidates {
        #[cfg(debug_assertions)]
        {
            candidate_index += 1;
        }
        let (host, should_skip) = probe_hosts.candidate(candidate);
        if should_skip {
            #[cfg(debug_assertions)]
            eprintln!(
                "[stream-diag] dash probe candidate={} host={} 跳过：该主机已失败",
                candidate_index, host
            );
            continue;
        }
        match probe_media_url(client, candidate, false).await {
            Ok(_probe) => {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[stream-diag] dash probe candidate={} host={} HTTP={} 选中第 {} 个候选",
                    candidate_index, host, _probe.status, candidate_index
                );
                return Ok(candidate);
            }
            Err(error) if error == PLAYURL_RESTRICTED => return Err(error),
            Err(error) => {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[stream-diag] dash probe candidate={} host={} error={}",
                    candidate_index, host, error
                );
                probe_hosts.record_failure(host);
                last_error = Some(error);
            }
        }
    }
    Err(format!(
        "all audio URLs for id {} failed probe: {}",
        audio.id,
        probe_hosts.failure_detail(last_error)
    ))
}

/// durl 兜底专用：逐个候选 probe，且必须验证 MP4 签名（ftyp），
/// 老 FLV durl 交给 `<audio>` 播不了，宁可失败走现有跳过逻辑。
async fn first_working_muxed_url(
    client: &reqwest::Client,
    durl: &DurlStream,
) -> Result<String, String> {
    // 和 DASH 一样先试允许的主机；第一个地址常是第三方节点，选中它后面会被拒绝。
    let candidates = ordered_candidates(durl.url_candidates());
    if candidates.is_empty() {
        return Err("durl entry has no baseUrl/url".to_owned());
    }

    let mut last_error = None;
    let mut probe_hosts = FailedProbeHosts::default();
    #[cfg(debug_assertions)]
    let mut candidate_index = 0;
    for candidate in candidates {
        #[cfg(debug_assertions)]
        {
            candidate_index += 1;
        }
        let (host, should_skip) = probe_hosts.candidate(candidate);
        if should_skip {
            #[cfg(debug_assertions)]
            eprintln!(
                "[stream-diag] durl probe candidate={} host={} 跳过：该主机已失败",
                candidate_index, host
            );
            continue;
        }
        match probe_media_url(client, candidate, false).await {
            Ok(probe) => {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[stream-diag] durl probe candidate={} host={} HTTP={} mp4={}",
                    candidate_index,
                    host,
                    probe.status,
                    probe.looks_mp4()
                );
                if probe.looks_mp4() {
                    #[cfg(debug_assertions)]
                    eprintln!("[stream-diag] durl 选中第 {} 个候选", candidate_index);
                    return Ok(normalize_url(candidate));
                }
                last_error = Some("durl stream is not MP4 (unsupported container)".to_owned());
            }
            Err(error) if error == PLAYURL_RESTRICTED => return Err(error),
            Err(error) => {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[stream-diag] durl probe candidate={} host={} error={}",
                    candidate_index, host, error
                );
                probe_hosts.record_failure(host);
                last_error = Some(error);
            }
        }
    }
    Err(format!(
        "all durl URLs failed probe: {}",
        probe_hosts.failure_detail(last_error)
    ))
}

fn stream_diag_host(url: &str) -> String {
    // 用于候选失败主机去重与诊断输出，不再仅服务于 debug 日志。
    reqwest::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "<invalid-or-missing-host>".to_owned())
}

#[derive(Default)]
struct FailedProbeHosts {
    failed: BTreeSet<String>,
    skipped: BTreeSet<String>,
}

impl FailedProbeHosts {
    fn candidate(&mut self, url: &str) -> (String, bool) {
        let host = stream_diag_host(url);
        let should_skip = self.failed.contains(&host);
        if should_skip {
            self.skipped.insert(host.clone());
        }
        (host, should_skip)
    }

    fn record_failure(&mut self, host: String) {
        self.failed.insert(host);
    }

    fn failure_detail(&self, last_error: Option<String>) -> String {
        let error = last_error.unwrap_or_else(|| "unknown probe failure".to_owned());
        if self.skipped.is_empty() {
            error
        } else {
            format!(
                "{error}; skipped previously failed hosts: {}",
                self.skipped.iter().cloned().collect::<Vec<_>>().join(", ")
            )
        }
    }
}

fn stream_diag_allowed_host(host: &str) -> bool {
    // 用于候选排序与诊断输出；修改 lib.rs 的白名单时此处必须同步。
    let host = host.to_ascii_lowercase();
    ["bilivideo.com", "bilivideo.cn"]
        .iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
        || host == "upos-hz-mirrorakam.akamaized.net"
}

#[cfg(debug_assertions)]
fn stream_diag_tracks(data: Option<&PlayurlData>, selected_id: Option<i64>) {
    let tracks = data
        .and_then(|data| data.dash.as_ref())
        .map(|dash| dash.audio.as_slice())
        .unwrap_or_default();
    eprintln!("[stream-diag] dash.audio count={}", tracks.len());
    for track in tracks {
        eprintln!(
            "[stream-diag] track id={} codecs={:?} mimeType={:?} base_host={} backupUrl_count={} backup_url_count={}",
            track.id, track.codecs, track.mime_type(),
            track.base_url().map(stream_diag_host).unwrap_or_else(|| "<none>".to_owned()),
            track.backup_url_camel.len(), track.backup_url_snake.len()
        );
    }
    eprintln!("[stream-diag] selected audio id={selected_id:?}");
}

#[cfg(debug_assertions)]
fn stream_diag_candidates(audio: &AudioStream, ordered: &[&str]) {
    let sources: Vec<_> = audio
        .base_url()
        .into_iter()
        .map(|url| ("base", url))
        .chain(
            audio
                .backup_url_camel
                .iter()
                .map(|url| ("backupUrl", url.as_str()))
                .filter(|(_, url)| !url.trim().is_empty()),
        )
        .chain(
            audio
                .backup_url_snake
                .iter()
                .map(|url| ("backup_url", url.as_str()))
                .filter(|(_, url)| !url.trim().is_empty()),
        )
        .collect();
    for (stage, urls) in [
        ("before", audio.url_candidates()),
        ("after", ordered.to_vec()),
    ] {
        eprintln!("[stream-diag] candidates {stage} count={}", urls.len());
        for (index, url) in urls.iter().enumerate() {
            let source = sources
                .iter()
                .find(|(_, original)| std::ptr::eq(*original, *url))
                .map(|(source, _)| *source)
                .unwrap_or("unknown");
            let host = stream_diag_host(url);
            eprintln!(
                "[stream-diag] {stage} candidate={} source={} host={} mcdn={} allowed_host={}",
                index + 1,
                source,
                host,
                host.contains("mcdn."),
                stream_diag_allowed_host(&host)
            );
        }
    }
}

fn build_client() -> Result<reqwest::Client, String> {
    crate::http::client_builder()
        // 健康连接实测 33–819ms，3 秒未建立连接时换下一个候选的期望收益高于继续等待。
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(30))
        .redirect(Policy::none())
        .build()
        .map_err(|error| format!("failed to create guest playurl client: {error}"))
}

#[derive(Clone, Debug)]
struct GuestIdentity {
    cookies: BTreeMap<String, String>,
}

fn ensure_not_cancelled(cancellation: &AtomicBool) -> Result<(), String> {
    if cancellation.load(Ordering::Acquire) {
        Err("audio resolution was cancelled".to_owned())
    } else {
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RetryFailure {
    Network,
    HttpResponse,
    #[cfg(test)]
    BusinessCode,
}

fn should_retry(failure: RetryFailure, cancelled: bool, retried: bool) -> bool {
    failure == RetryFailure::Network && !cancelled && !retried
}

fn check_cancellation(cancellation: Option<&AtomicBool>) -> Result<(), SendError> {
    if cancellation.is_some_and(|flag| flag.load(Ordering::Acquire)) {
        Err(SendError::Cancelled)
    } else {
        Ok(())
    }
}

pub(crate) async fn send_with_guest_retry(
    request: reqwest::RequestBuilder,
    name: &str,
    cancellation: Option<&AtomicBool>,
) -> Result<reqwest::Response, SendError> {
    check_cancellation(cancellation)?;
    let retry = request.try_clone();
    match request.send().await {
        Ok(response) => Ok(response),
        Err(error) => {
            let network = error.is_connect() || error.is_timeout() || error.is_request();
            let cancelled = cancellation.is_some_and(|flag| flag.load(Ordering::Acquire));
            if !should_retry(
                if network {
                    RetryFailure::Network
                } else {
                    RetryFailure::HttpResponse
                },
                cancelled,
                false,
            ) || retry.is_none()
            {
                check_cancellation(cancellation)?;
                return Err(SendError::Request(error));
            }
            check_cancellation(cancellation)?;
            #[cfg(debug_assertions)]
            eprintln!(
                "[guest-retry] {name} attempt=2 reason={}",
                error.without_url()
            );
            #[cfg(not(debug_assertions))]
            let _ = name;
            tokio::time::sleep(Duration::from_millis(300)).await;
            check_cancellation(cancellation)?;
            retry.unwrap().send().await.map_err(SendError::Request)
        }
    }
}

pub(crate) enum SendError {
    Cancelled,
    Request(reqwest::Error),
}

pub(crate) fn format_send_error(error: SendError, prefix: &str) -> String {
    match error {
        SendError::Cancelled => "audio resolution was cancelled".to_owned(),
        SendError::Request(error) => format!("{prefix}: {error}"),
    }
}

#[cfg(debug_assertions)]
fn debug_force_guest_failure() -> bool {
    matches!(
        std::env::var("BILIBILI_MUSIC_FORCE_GUEST_FAILURE")
            .ok()
            .as_deref(),
        Some("1") | Some("true") | Some("TRUE") | Some("yes") | Some("YES")
    )
}

impl GuestIdentity {
    fn cookie_header(&self) -> String {
        self.cookies
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ")
    }
}

async fn issue_guest_identity(
    client: &reqwest::Client,
    cancellation: Option<&AtomicBool>,
) -> Result<GuestIdentity, String> {
    let mut cookies = BTreeMap::new();
    let response = client
        .get(HOME_URL)
        .header(ACCEPT_ENCODING, "identity")
        .header(USER_AGENT, DESKTOP_USER_AGENT)
        .header(REFERER, BILIBILI_REFERER);
    let response = send_with_guest_retry(response, "homepage buvid", cancellation)
        .await
        .map_err(|error| {
            format_send_error(error, "failed to request Bilibili homepage for buvid")
        })?;
    if matches!(response.status().as_u16(), 412 | 429) {
        return Err(format!(
            "Bilibili homepage returned HTTP {} while issuing guest buvid",
            response.status().as_u16()
        ));
    }

    for value in response.headers().get_all(SET_COOKIE) {
        if let Ok(value) = value.to_str() {
            if let Some((name, value)) = parse_set_cookie(value) {
                if matches!(name.as_str(), "buvid3" | "buvid4" | "b_nut") {
                    cookies.insert(name, value);
                }
            }
        }
    }

    if !cookies.contains_key("buvid3") || !cookies.contains_key("buvid4") {
        for (name, value) in issue_spi_buvid(client, &cookies, cancellation).await? {
            cookies.entry(name).or_insert(value);
        }
    }

    if !cookies.contains_key("buvid3") {
        return Err("Bilibili did not issue buvid3 from homepage or SPI".to_owned());
    }
    Ok(GuestIdentity { cookies })
}

async fn issue_spi_buvid(
    client: &reqwest::Client,
    existing: &BTreeMap<String, String>,
    cancellation: Option<&AtomicBool>,
) -> Result<BTreeMap<String, String>, String> {
    let mut request = client
        .get(SPI_URL)
        .header(ACCEPT_ENCODING, "identity")
        .header(USER_AGENT, DESKTOP_USER_AGENT)
        .header(REFERER, BILIBILI_REFERER);
    if !existing.is_empty() {
        request = request.header(
            COOKIE,
            existing
                .iter()
                .map(|(name, value)| format!("{name}={value}"))
                .collect::<Vec<_>>()
                .join("; "),
        );
    }

    let response = send_with_guest_retry(request, "SPI buvid", cancellation)
        .await
        .map_err(|error| format_send_error(error, "failed to request SPI buvid"))?;
    decode_spi_buvid(response).await
}

pub(crate) async fn decode_spi_buvid(
    response: reqwest::Response,
) -> Result<BTreeMap<String, String>, String> {
    if matches!(response.status().as_u16(), 412 | 429) {
        return Err(format!(
            "Bilibili SPI returned HTTP {} while issuing buvid",
            response.status().as_u16()
        ));
    }
    let body = response
        .json()
        .await
        .map_err(|error| format!("invalid SPI buvid response: {error}"))?;
    if restricted_response(&body) {
        return Err(PLAYURL_RESTRICTED.into());
    }
    let envelope: SpiEnvelope = serde_json::from_value(body)
        .map_err(|error| format!("invalid SPI buvid response: {error}"))?;
    if envelope.code != 0 {
        return Err(format!(
            "SPI buvid failed with code {}: {}",
            envelope.code, envelope.message
        ));
    }

    let mut issued = BTreeMap::new();
    if !envelope.data.b_3.is_empty() {
        issued.insert("buvid3".to_owned(), envelope.data.b_3);
    }
    if !envelope.data.b_4.is_empty() {
        issued.insert("buvid4".to_owned(), envelope.data.b_4);
    }
    Ok(issued)
}

fn signed_view_url(bvid: &str, mixin_key: &str, wts: u64) -> String {
    let params = BTreeMap::from([("bvid".to_owned(), bvid.to_owned())]);
    let signed_query = crate::wbi::sign_parameters(params, mixin_key, wts);
    format!("{VIEW_URL}?{signed_query}")
}

#[derive(Debug)]
enum WbiAttemptError {
    RefreshWbi(String),
    Fatal(String),
}

async fn with_wbi_refresh<T, A, AF, R, RF>(
    mixin_key: &str,
    attempt: A,
    refresh: R,
    cancellation: Option<&AtomicBool>,
) -> Result<T, String>
where
    A: Fn(String) -> AF,
    AF: std::future::Future<Output = Result<T, WbiAttemptError>>,
    R: FnOnce() -> RF,
    RF: std::future::Future<Output = Result<String, String>>,
{
    match attempt(mixin_key.to_owned()).await {
        Ok(result) => Ok(result),
        Err(WbiAttemptError::Fatal(error)) => Err(error),
        Err(WbiAttemptError::RefreshWbi(first_error)) => {
            check_cancellation(cancellation)
                .map_err(|error| format_send_error(error, "failed to fetch WBI keys"))?;
            let refreshed_key = refresh().await?;
            check_cancellation(cancellation)
                .map_err(|error| format_send_error(error, "failed to fetch WBI keys"))?;
            attempt(refreshed_key).await.map_err(|error| match error {
                WbiAttemptError::RefreshWbi(second_error) => format!(
                    "Bilibili rejected the refreshed WBI signature: {second_error}; first error: {first_error}"
                ),
                WbiAttemptError::Fatal(error) => error,
            })
        }
    }
}

fn wbi_refresh_reason(envelope: &serde_json::Value) -> Option<String> {
    let code = envelope.get("code")?.as_i64()?;
    let message = envelope.get("message")?.as_str()?;
    crate::wbi::should_refresh_wbi(code, message, false).then(|| format!("code {code}: {message}"))
}

// 普通业务错误附带的 voucher 仍按业务错误处理，只拦截成功响应和会触发 WBI 重试的响应。
fn guest_voucher(envelope: &serde_json::Value) -> bool {
    envelope["data"]["v_voucher"]
        .as_str()
        .is_some_and(|voucher| !voucher.trim().is_empty())
        && (envelope["code"] == 0 || wbi_refresh_reason(envelope).is_some())
}

async fn fetch_view<R, RF>(
    client: &reqwest::Client,
    bvid: &str,
    cookie_header: &str,
    mixin_key: &str,
    cancellation: Option<&AtomicBool>,
    refresh: R,
) -> Result<ViewData, String>
where
    R: FnOnce() -> RF,
    RF: std::future::Future<Output = Result<String, String>>,
{
    fetch_view_with_http(
        client,
        bvid,
        cookie_header,
        mixin_key,
        cancellation,
        VIEW_URL,
        false,
        |request| send_with_guest_retry(request, "view", cancellation),
        refresh,
    )
    .await
}

async fn fetch_view_with_http<S, SF, R, RF>(
    client: &reqwest::Client,
    bvid: &str,
    cookie_header: &str,
    mixin_key: &str,
    cancellation: Option<&AtomicBool>,
    request_url: &str,
    video: bool,
    send: S,
    refresh: R,
) -> Result<ViewData, String>
where
    S: Fn(reqwest::RequestBuilder) -> SF,
    SF: std::future::Future<Output = Result<reqwest::Response, SendError>>,
    R: FnOnce() -> RF,
    RF: std::future::Future<Output = Result<String, String>>,
{
    let send = &send;
    with_wbi_refresh(
        mixin_key,
        |key| async move {
            fetch_view_once(client, bvid, cookie_header, &key, request_url, video, send).await
        },
        refresh,
        cancellation,
    )
    .await
}

async fn fetch_view_once<S, SF>(
    client: &reqwest::Client,
    bvid: &str,
    cookie_header: &str,
    mixin_key: &str,
    request_url: &str,
    video: bool,
    send: &S,
) -> Result<ViewData, WbiAttemptError>
where
    S: Fn(reqwest::RequestBuilder) -> SF,
    SF: std::future::Future<Output = Result<reqwest::Response, SendError>>,
{
    let response = async {
        let request = client
            .get(format!(
                "{request_url}?{}",
                signed_view_url(bvid, mixin_key, unix_timestamp())
                    .split_once('?')
                    .unwrap()
                    .1
            ))
            .header(ACCEPT_ENCODING, "identity")
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .header(COOKIE, cookie_header);
        let response = send(request)
            .await
            .map_err(|error| format_send_error(error, "Bilibili view request failed"))?;
        if response.status().as_u16() == 412 {
            return Err("Bilibili view returned HTTP 412".to_owned());
        }
        if !response.status().is_success() {
            return Err(format!("Bilibili view returned HTTP {}", response.status()));
        }
        Ok(response)
    }
    .await
    .map_err(WbiAttemptError::Fatal)?;
    let response_url = response.url().clone();
    let body = response.bytes().await.map_err(|error| {
        WbiAttemptError::Fatal(format!("invalid Bilibili view response: {error}"))
    })?;
    if let Ok(mut value) = serde_json::from_slice::<serde_json::Value>(&body) {
        let voucher = guest_voucher(&value);
        if !video && value["data"]["v_voucher"].is_string() {
            value["data"]["v_voucher"].take();
        }
        if restricted_response(&value) {
            return Err(WbiAttemptError::Fatal(PLAYURL_RESTRICTED.into()));
        }
        if voucher {
            return Err(WbiAttemptError::Fatal(GUEST_VOUCHER.into()));
        }
        if let Some(reason) = wbi_refresh_reason(&value) {
            return Err(WbiAttemptError::RefreshWbi(reason));
        }
    }
    // Replay the same bytes and URL through the original typed JSON decoder so
    // non-WBI decode errors retain reqwest's original error text.
    use reqwest::ResponseBuilderExt;
    let response = reqwest::Response::from(
        axum::http::Response::builder()
            .url(response_url)
            .body(body)
            .unwrap(),
    );
    let parsed = async {
        let envelope: ViewEnvelope = response
            .json()
            .await
            .map_err(|error| format!("invalid Bilibili view response: {error}"))?;
        if envelope.code != 0 {
            // Frontend contract for dynamic codes: failed with code 62002; failed with code -404; failed with code -403.
            return Err(format!(
                "Bilibili view failed with code {}: {}",
                envelope.code, envelope.message
            ));
        }
        let data = envelope
            .data
            .ok_or_else(|| "Bilibili view response has no data".to_owned())?;
        let cid = data
            .cid
            .or_else(|| data.pages.first().map(|page| page.cid))
            .ok_or_else(|| "Bilibili view response has no cid".to_owned())?;
        let pages = normalize_view_pages(&data.pages, cid, &data.title, data.duration);
        Ok(ViewData {
            cid,
            title: data.title,
            uploader: data.owner.name,
            thumbnail_url: data.pic,
            duration_seconds: data.duration,
            pages,
        })
    }
    .await;
    parsed.map_err(WbiAttemptError::Fatal)
}

fn normalize_view_pages(
    pages: &[ViewPage],
    fallback_cid: u64,
    fallback_title: &str,
    fallback_duration: u64,
) -> Vec<VideoPage> {
    if pages.is_empty() {
        return vec![VideoPage {
            page: 1,
            cid: fallback_cid,
            part: fallback_title.to_owned(),
            duration_seconds: fallback_duration,
            video_title: fallback_title.to_owned(),
        }];
    }

    pages
        .iter()
        .enumerate()
        .map(|(index, page)| VideoPage {
            page: if page.page == 0 {
                (index + 1) as u32
            } else {
                page.page
            },
            cid: page.cid,
            part: if page.part.trim().is_empty() {
                fallback_title.to_owned()
            } else {
                page.part.clone()
            },
            duration_seconds: page.duration.unwrap_or(fallback_duration),
            video_title: fallback_title.to_owned(),
        })
        .collect()
}

pub(crate) const PLAYURL_RESTRICTED: &str =
    "Bilibili playurl returned HTTP 412 or restricted response";
/// 与 PLAYURL_RESTRICTED 分开：自动模式遇到它直接改走 yt-dlp。
pub(crate) const GUEST_VOUCHER: &str = "Bilibili asked the guest for v_voucher verification";

pub(crate) fn restricted_response(body: &serde_json::Value) -> bool {
    use serde_json::Value;
    if let Some(message) = body["message"].as_str() {
        let message = message.to_lowercase();
        if [
            "验证码",
            "请完成验证",
            "请求过于频繁",
            "访问频繁",
            "风控",
            "captcha",
            "geetest",
        ]
        .iter()
        .any(|s| message.contains(s))
        {
            return true;
        }
    }
    [body, &body["data"]].iter().any(|part| {
        matches!(part["code"].as_i64(), Some(-412 | -352))
            || ["v_voucher", "captcha", "geetest", "ga_data"]
                .iter()
                .any(|key| match &part[*key] {
                    Value::Null | Value::Bool(false) => false,
                    Value::String(value) => !value.trim().is_empty(),
                    Value::Object(value) => !value.is_empty(),
                    Value::Array(value) => !value.is_empty(),
                    _ => true,
                })
    })
}

async fn fetch_playurl<R, RF>(
    client: &reqwest::Client,
    bvid: &str,
    cid: u64,
    cookie_header: &str,
    auth_cookie: Option<&str>,
    mixin_key: &str,
    cancellation: Option<&AtomicBool>,
    refresh: R,
) -> Result<PlayurlEnvelope, String>
where
    R: FnOnce() -> RF,
    RF: std::future::Future<Output = Result<String, String>>,
{
    fetch_playurl_with_http(
        client,
        bvid,
        cid,
        cookie_header,
        auth_cookie,
        mixin_key,
        cancellation,
        PLAYURL_URL,
        |request| send_with_guest_retry(request, "playurl", cancellation),
        refresh,
    )
    .await
}

async fn fetch_playurl_with_http<T: serde::de::DeserializeOwned, S, SF, R, RF>(
    client: &reqwest::Client,
    bvid: &str,
    cid: u64,
    cookie_header: &str,
    auth_cookie: Option<&str>,
    mixin_key: &str,
    cancellation: Option<&AtomicBool>,
    request_url: &str,
    send: S,
    refresh: R,
) -> Result<PlayurlEnvelope<T>, String>
where
    S: Fn(reqwest::RequestBuilder) -> SF,
    SF: std::future::Future<Output = Result<reqwest::Response, SendError>>,
    R: FnOnce() -> RF,
    RF: std::future::Future<Output = Result<String, String>>,
{
    let send = &send;
    with_wbi_refresh(
        mixin_key,
        |key| async move {
            fetch_playurl_once(
                client,
                bvid,
                cid,
                cookie_header,
                auth_cookie,
                &key,
                request_url,
                send,
            )
            .await
        },
        refresh,
        cancellation,
    )
    .await
}

async fn fetch_playurl_once<T: serde::de::DeserializeOwned, S, SF>(
    client: &reqwest::Client,
    bvid: &str,
    cid: u64,
    cookie_header: &str,
    auth_cookie: Option<&str>,
    mixin_key: &str,
    request_url: &str,
    send: &S,
) -> Result<PlayurlEnvelope<T>, WbiAttemptError>
where
    S: Fn(reqwest::RequestBuilder) -> SF,
    SF: std::future::Future<Output = Result<reqwest::Response, SendError>>,
{
    let response = async {
        let mut params = BTreeMap::new();
        params.insert("bvid".to_owned(), bvid.to_owned());
        params.insert("cid".to_owned(), cid.to_string());
        params.insert("fnval".to_owned(), "4048".to_owned());
        params.insert("fnver".to_owned(), "0".to_owned());
        params.insert("qn".to_owned(), "0".to_owned());
        // 不带它接口就不返回 volume。
        params.insert("voice_balance".to_owned(), "1".to_owned());
        let mut cookie = cookie_header.to_owned();
        if let Some(auth) = auth_cookie {
            params.insert("fourk".to_owned(), "1".to_owned());
            cookie.push_str("; ");
            cookie.push_str(auth);
        }
        let signed_query = crate::wbi::sign_parameters(params, mixin_key, unix_timestamp());

        let request = client
            .get(format!("{request_url}?{signed_query}"))
            .header(ACCEPT_ENCODING, "identity")
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .header(COOKIE, cookie);
        let response = send(request)
            .await
            .map_err(|error| format_send_error(error, "Bilibili playurl request failed"))?;
        if response.status().as_u16() == 412 {
            return Err("Bilibili playurl returned HTTP 412".to_owned());
        }
        if !response.status().is_success() {
            return Err(format!(
                "Bilibili playurl returned HTTP {}",
                response.status()
            ));
        }
        Ok(response)
    }
    .await
    .map_err(WbiAttemptError::Fatal)?;
    let content_encoding = response
        .headers()
        .get(reqwest::header::CONTENT_ENCODING)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = response.bytes().await.map_err(|error| {
        WbiAttemptError::Fatal(format!(
            "failed to read Bilibili playurl response body: {error}"
        ))
    })?;
    if let Ok(mut value) = serde_json::from_slice::<serde_json::Value>(&body) {
        let refresh = wbi_refresh_reason(&value);
        let voucher = auth_cookie.is_none() && guest_voucher(&value);
        // 游客 data.v_voucher 单独处理，其他风控信号优先停止。
        if auth_cookie.is_none() && value["data"]["v_voucher"].is_string() {
            value["data"]["v_voucher"].take();
        }
        if restricted_response(&value) {
            return Err(WbiAttemptError::Fatal(PLAYURL_RESTRICTED.into()));
        }
        if voucher {
            return Err(WbiAttemptError::Fatal(GUEST_VOUCHER.into()));
        }
        if let Some(reason) = refresh {
            return Err(WbiAttemptError::RefreshWbi(if auth_cookie.is_some() {
                "WBI signature rejected".into()
            } else {
                reason
            }));
        }
    }
    let parsed = async {
        let envelope: PlayurlEnvelope<T> = serde_json::from_slice(&body).map_err(|error| {
            if auth_cookie.is_some() {
                return "invalid Bilibili playurl response".to_owned();
            }
            format!(
                "invalid Bilibili playurl response: {:?}; length={}; content-encoding={}",
                error.classify(),
                body.len(),
                content_encoding.as_deref().unwrap_or("<none>")
            )
        })?;
        if envelope.code != 0 {
            return Err(format!(
                "Bilibili playurl failed with code {}: {}",
                envelope.code,
                if auth_cookie.is_some() {
                    "request rejected"
                } else {
                    &envelope.message
                }
            ));
        }
        Ok(envelope)
    }
    .await;
    parsed.map_err(WbiAttemptError::Fatal)
}

#[cfg(test)]
fn select_audio(data: Option<&PlayurlData>, quality: AudioQuality) -> Result<&AudioStream, String> {
    select_audio_tracks(data, quality, false, Allowed::default()).map(|(choices, _)| choices[0])
}

type TrackBitrates = Vec<(i64, Option<u32>)>;

/// 返回按优先顺序排好的可选音轨，以及响应里所有能识别的音轨和码率。
fn select_audio_tracks(
    data: Option<&PlayurlData>,
    quality: AudioQuality,
    authenticated: bool,
    allowed: Allowed,
) -> Result<(Vec<&AudioStream>, TrackBitrates), String> {
    let dash = data
        .and_then(|data| data.dash.as_ref())
        .ok_or_else(|| "Bilibili playurl response has no data.dash.audio".to_owned())?;
    let audio = &dash.audio;
    let flac = dash.flac.as_ref().and_then(|flac| flac.audio.as_ref());
    let dolby = dash.dolby.iter().flat_map(|dolby| &dolby.audio);
    let streams: Vec<_> = flac
        .into_iter()
        .chain(dolby)
        .filter(|track| authenticated && Premium::of(track.id).is_some())
        .chain(
            audio
                .iter()
                .filter(|track| AAC_AUDIO_IDS.contains(&track.id)),
        )
        .collect();
    if audio.is_empty() && streams.is_empty() {
        return Err("Bilibili playurl response data.dash.audio is empty".to_owned());
    }
    let tracks: Vec<&AudioStream> = PLAYABLE_AUDIO_IDS
        .into_iter()
        .filter_map(|id| {
            streams.iter().copied().find(|track| {
                track.id == id
                    && codec_matches(id, track.codecs.as_deref())
                    && !track.url_candidates().is_empty()
            })
        })
        .collect();
    let choices: Vec<_> = quality
        .candidates_for(allowed)
        .into_iter()
        .filter_map(|id| tracks.iter().copied().find(|track| track.id == id))
        .collect();
    if !choices.is_empty() {
        let tracks = tracks
            .iter()
            .map(|track| (track.id, track.bandwidth.as_u64().and_then(kbps)))
            .collect();
        return Ok((choices, tracks));
    }

    Err({
        let ids = audio
            .iter()
            .map(|stream| stream.id.to_string())
            .collect::<Vec<_>>()
            .join(", ");
        format!("no browser-playable AAC audio stream found in data.dash.audio; ids: {ids}")
    })
}

/// 新投稿兜底：DASH 音频轨缺失时，回退到 durl 混合流（音视频合一的渐进式 mp4）。
/// `<audio>` 元素只出音轨，但老视频可能是 FLV 容器，需要 probe 后验证 MP4 签名。
fn select_muxed_durl(data: Option<&PlayurlData>) -> Result<&DurlStream, String> {
    let durl = data
        .and_then(|data| {
            if data.durl.is_empty() {
                None
            } else {
                Some(&data.durl)
            }
        })
        .ok_or_else(|| "Bilibili playurl response has no data.durl".to_owned())?;
    Ok(&durl[0])
}

/// mcdn 边缘节点（P2P 风格 CDN 池）存活时间极短：探测时可能存活、
/// 播放器真正取流时已 404。因此稳定镜像优先，mcdn 仅作无替代时的兑底。
fn is_volatile_mcdn_host(url: &str) -> bool {
    url.split_once("//")
        .and_then(|(_, rest)| rest.split('/').next())
        .map(|host| {
            let host = host.split('@').next().unwrap_or(host);
            host.contains("mcdn.")
        })
        .unwrap_or(false)
}

/// 候选重排：合规非 mcdn、合规 mcdn、不合规三档，组内严格保序。
fn ordered_candidates(mut candidates: Vec<&str>) -> Vec<&str> {
    // 保留第 3 档：所有合规候选都失败时仍会探测它，行为不差于现状，
    // 且日志能区分“所有合规候选都失败”与“被排序坑了”。
    candidates.sort_by_key(|url| {
        let allowed = reqwest::Url::parse(url)
            .ok()
            .is_some_and(|url| url.host_str().is_some_and(stream_diag_allowed_host));
        if !allowed {
            2
        } else if is_volatile_mcdn_host(url) {
            1
        } else {
            0
        }
    });
    candidates
}

async fn probe_media_url(
    client: &reqwest::Client,
    audio_url: &str,
    video: bool,
) -> Result<ProbeResult, String> {
    #[cfg(debug_assertions)]
    let started = Instant::now();
    let request = client
        .get(audio_url)
        .header(ACCEPT_ENCODING, "identity")
        .header(USER_AGENT, DESKTOP_USER_AGENT)
        .header(REFERER, BILIBILI_REFERER)
        .header(RANGE, AUDIO_PROBE_RANGE);
    let mut response = if video {
        send_with_guest_retry(request, "video probe", None).await
    } else {
        request.send().await.map_err(SendError::Request)
    }
        .map_err(|error| {
            let SendError::Request(error) = error else { return "probe cancelled".to_owned() };
            let error = error.without_url();
            #[cfg(debug_assertions)]
            eprintln!("[stream-diag] probe host={} elapsed_ms={} bytes=0 Content-Length=<none> Content-Range=<none> error=audio URL probe request failed: {error}", stream_diag_host(audio_url), started.elapsed().as_millis());
            format!("audio URL probe request failed: {error}")
        })?;
    #[cfg(debug_assertions)]
    let (content_length, content_range) = (
        response
            .headers()
            .get("content-length")
            .map(|value| String::from_utf8_lossy(value.as_bytes()).into_owned())
            .unwrap_or_else(|| "<none>".to_owned()),
        response
            .headers()
            .get("content-range")
            .map(|value| String::from_utf8_lossy(value.as_bytes()).into_owned())
            .unwrap_or_else(|| "<none>".to_owned()),
    );
    let status = response.status();
    if status.as_u16() == 412 {
        return Err(PLAYURL_RESTRICTED.into());
    }
    if status.as_u16() != 200 && status.as_u16() != 206 {
        #[cfg(debug_assertions)]
        eprintln!("[stream-diag] probe host={} elapsed_ms={} bytes=0 Content-Length={} Content-Range={} error=audio URL probe returned HTTP {status}", stream_diag_host(audio_url), started.elapsed().as_millis(), content_length, content_range);
        return Err(format!("audio URL probe returned HTTP {status}"));
    }
    // 部分线路忽略 Range 并返回整个视频，只取探测所需的前缀。
    let mut bytes = Vec::new();
    while bytes.len() < AUDIO_PROBE_BYTES {
        let Some(chunk) = response.chunk().await.map_err(|error| {
            format!("failed to read audio probe bytes: {}", error.without_url())
        })?
        else {
            break;
        };
        bytes.extend_from_slice(&chunk[..chunk.len().min(AUDIO_PROBE_BYTES - bytes.len())]);
    }
    validate_audio_prefix(&bytes)?;
    #[cfg(debug_assertions)]
    eprintln!("[stream-diag] probe host={} HTTP={} elapsed_ms={} bytes={} Content-Length={} Content-Range={}", stream_diag_host(audio_url), status.as_u16(), started.elapsed().as_millis(), bytes.len(), content_length, content_range);
    Ok(ProbeResult {
        status: status.as_u16(),
        head: bytes[..bytes.len().min(16)].to_vec(),
    })
}

pub(crate) fn validate_audio_prefix(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("audio URL probe returned zero bytes".into());
    }
    match serde_json::from_slice(bytes) {
        Ok(value) if restricted_response(&value) => return Err(PLAYURL_RESTRICTED.into()),
        Ok(_) => return Err("audio URL probe returned JSON".into()),
        // 错误页的 JSON 可能比探测前缀更长。
        Err(error) if bytes.len() == AUDIO_PROBE_BYTES && error.is_eof() => {
            return Err("audio URL probe returned JSON".into());
        }
        Err(_) => {}
    }
    if bytes.trim_ascii_start().starts_with(b"<") {
        return Err("audio URL probe returned HTML".into());
    }
    Ok(())
}

fn parse_set_cookie(value: &str) -> Option<(String, String)> {
    let first = value.split(';').next()?;
    let (name, value) = first.split_once('=')?;
    if name.is_empty() || value.is_empty() {
        return None;
    }
    Some((name.to_owned(), value.to_owned()))
}

fn normalize_url(value: &str) -> String {
    if value.starts_with("//") {
        format!("https:{value}")
    } else if let Some(value) = value.strip_prefix("http://") {
        format!("https://{value}")
    } else {
        value.to_owned()
    }
}

pub(crate) fn is_valid_bvid(value: &str) -> bool {
    value.len() == 12
        && value.starts_with("BV")
        && value[2..].bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn unix_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

struct ProbeResult {
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    status: u16,
    head: Vec<u8>,
}

impl ProbeResult {
    /// MP4 文件在偏移 4~8 字节处有 "ftyp" 盒类型标识。
    fn looks_mp4(&self) -> bool {
        self.head.len() >= 8 && &self.head[4..8] == b"ftyp"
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

struct ViewData {
    cid: u64,
    title: String,
    uploader: String,
    thumbnail_url: String,
    duration_seconds: u64,
    pages: Vec<VideoPage>,
}

#[derive(Deserialize)]
struct ViewEnvelope {
    code: i64,
    message: String,
    data: Option<RawViewData>,
}

#[derive(Deserialize)]
struct RawViewData {
    cid: Option<u64>,
    title: String,
    owner: ViewOwner,
    pic: String,
    duration: u64,
    #[serde(default)]
    pages: Vec<ViewPage>,
}

#[derive(Deserialize)]
struct ViewOwner {
    name: String,
}

#[derive(Deserialize)]
struct ViewPage {
    #[serde(default)]
    page: u32,
    cid: u64,
    #[serde(default)]
    part: String,
    #[serde(default)]
    duration: Option<u64>,
}

#[derive(Deserialize)]
struct PlayurlEnvelope<T = PlayurlData> {
    code: i64,
    message: String,
    data: Option<T>,
}

#[derive(Deserialize)]
struct PlayurlData {
    #[serde(default)]
    volume: serde_json::Value,
    dash: Option<DashData>,
    /// 新投稿在音频轨转码完成前，playurl 可能只返回 durl（音视频混合流）。
    #[serde(default)]
    durl: Vec<DurlStream>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DurlStream {
    #[serde(default, rename = "baseUrl")]
    base_url_camel: Option<String>,
    #[serde(default, rename = "base_url")]
    base_url_snake: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_vec_or_default",
        rename = "backupUrl"
    )]
    backup_url_camel: Vec<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_vec_or_default",
        rename = "backup_url"
    )]
    backup_url_snake: Vec<String>,
}

impl DurlStream {
    pub(crate) fn url_candidates(&self) -> Vec<&str> {
        let mut candidates = Vec::new();
        if let Some(url) = self
            .base_url_camel
            .as_deref()
            .or(self.base_url_snake.as_deref())
            .or(self.url.as_deref())
        {
            if !url.trim().is_empty() {
                candidates.push(url);
            }
        }
        candidates.extend(
            self.backup_url_camel
                .iter()
                .chain(self.backup_url_snake.iter())
                .map(String::as_str)
                .filter(|url| !url.trim().is_empty()),
        );
        candidates
    }
}

fn deserialize_vec_or_default<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    de: D,
) -> Result<Vec<T>, D::Error> {
    Ok(Option::<Vec<T>>::deserialize(de)?.unwrap_or_default())
}

#[derive(Default, Deserialize)]
struct DashData {
    #[serde(default, deserialize_with = "deserialize_vec_or_default")]
    audio: Vec<AudioStream>,
    flac: Option<DashFlac>,
    dolby: Option<DashDolby>,
}

#[derive(Deserialize)]
struct DashFlac {
    #[serde(default)]
    #[cfg_attr(not(test), allow(dead_code))]
    display: Option<bool>,
    #[serde(default)]
    audio: Option<AudioStream>,
}

#[derive(Deserialize)]
struct DashDolby {
    #[serde(default, deserialize_with = "deserialize_vec_or_default")]
    audio: Vec<AudioStream>,
}

#[derive(Debug, Deserialize)]
struct AudioStream {
    id: i64,
    #[serde(default, rename = "baseUrl")]
    base_url_camel: Option<String>,
    #[serde(default, rename = "base_url")]
    base_url_snake: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_vec_or_default",
        rename = "backupUrl"
    )]
    backup_url_camel: Vec<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_vec_or_default",
        rename = "backup_url"
    )]
    backup_url_snake: Vec<String>,
    #[serde(default)]
    codecs: Option<String>,
    #[serde(default)]
    bandwidth: serde_json::Value,
    #[serde(default, rename = "mimeType")]
    mime_type_camel: Option<String>,
    #[serde(default, rename = "mime_type")]
    mime_type_snake: Option<String>,
}

impl AudioStream {
    fn base_url(&self) -> Option<&str> {
        self.base_url_camel
            .as_deref()
            .or(self.base_url_snake.as_deref())
    }

    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    fn mime_type(&self) -> Option<&str> {
        self.mime_type_camel
            .as_deref()
            .or(self.mime_type_snake.as_deref())
    }

    fn url_candidates(&self) -> Vec<&str> {
        let mut candidates = Vec::new();
        if let Some(url) = self.base_url().filter(|url| !url.trim().is_empty()) {
            candidates.push(url);
        }
        candidates.extend(
            self.backup_url_camel
                .iter()
                .chain(self.backup_url_snake.iter())
                .map(String::as_str)
                .filter(|url| !url.trim().is_empty()),
        );
        candidates
    }
}

#[cfg(test)]
mod tests {
    use super::AudioQuality;

    #[test]
    fn optional_playurl_volume_does_not_break_audio_selection() {
        use bili_playback::source::measured_lufs;
        use serde_json::json;
        for (volume, expected) in [
            (json!({"measured_i":-8.25}), Some(-8.25)),
            (json!({"measured_i":-20,"measured_tp":-7}), Some(-20.0)),
            (json!({"measured_i":0}), None),
            (json!({"measured_i":-120}), None),
            (json!({"measured_i":"bad"}), None),
            (json!(null), None),
        ] {
            let data: PlayurlData = serde_json::from_value(json!({"volume":volume})).unwrap();
            assert_eq!(measured_lufs(&data.volume), expected);
        }
    }

    #[test]
    fn invalid_optional_bitrate_does_not_discard_playable_audio() {
        for bad in [serde_json::json!(-1), serde_json::json!("640000")] {
            let data: PlayurlData = serde_json::from_value(serde_json::json!({"dash":{
                "audio":[{"id":30280,"baseUrl":"aac","bandwidth":319000}],
                "dolby":{"audio":[{"id":30250,"baseUrl":"dolby","codecs":"ec-3","bandwidth":bad}]}
            }}))
            .unwrap();
            let (choices, tracks) = super::select_audio_tracks(
                Some(&data),
                AudioQuality::Highest,
                true,
                Default::default(),
            )
            .unwrap();
            assert_eq!(choices[0].id, 30280);
            assert_eq!(tracks, [(30250, None), (30280, Some(319))]);
        }
    }

    #[test]
    fn premium_selection_filters_invalid_streams_and_follows_what_is_allowed() {
        use super::{select_audio_tracks, Allowed};
        let allowed = |hires, dolby| Allowed { hires, dolby };
        let data: PlayurlData = serde_json::from_value(serde_json::json!({"dash":{
            "audio":[
                {"id":30232,"backupUrl":["medium"]},
                {"id":30280,"baseUrl":"high","codecs":"mp4a.40.2","bandwidth":319_200,"backupUrl":null},
                {"id":30280,"base_url":"duplicate"},
                {"id":30250,"base_url":"misplaced","codecs":"ec-3"},
                {"id":30216,"baseUrl":" "},
                {"id":30216,"baseUrl":"low","codecs":"ec-3"}
            ],
            "flac":{"display":true,"audio":{"id":30251,"base_url":"lossless","codecs":"fLaC","bandwidth":1_857_000,"backup_url":null}},
            "dolby":{"type":2,"audio":[
                {"id":30255,"codecs":"mp4a.40.2","baseUrl":"wrong codec"},
                {"id":30250,"codecs":"ec-3","bandwidth":640_000,"baseUrl":"dolby"}
            ]}
        }})).unwrap();
        assert_eq!(
            data.dash.as_ref().unwrap().flac.as_ref().unwrap().display,
            Some(true)
        );
        let first = |quality, allowed| {
            let (choices, tracks) =
                select_audio_tracks(Some(&data), quality, true, allowed).unwrap();
            assert_eq!(
                tracks,
                [
                    (30251, Some(1857)),
                    (30250, Some(640)),
                    (30280, Some(319)),
                    (30232, None)
                ]
            );
            choices[0].id
        };
        for (quality, allow, expected) in [
            (AudioQuality::Highest, allowed(true, true), 30251),
            (AudioQuality::HiRes, allowed(true, false), 30251),
            (AudioQuality::Highest, allowed(false, true), 30250),
            (AudioQuality::Highest, allowed(false, false), 30280),
            (AudioQuality::Dolby, allowed(true, true), 30250),
            (AudioQuality::Dolby, allowed(true, false), 30251),
            (AudioQuality::Aac192, allowed(true, true), 30280),
            (AudioQuality::Aac64, allowed(true, true), 30232),
        ] {
            assert_eq!(first(quality, allow), expected, "{quality:?} {allow:?}");
        }
        // 游客响应里即使出现高规格音轨也不使用。
        let (choices, tracks) =
            select_audio_tracks(Some(&data), AudioQuality::Dolby, false, Allowed::default())
                .unwrap();
        assert_eq!(choices[0].id, 30280);
        assert_eq!(tracks.len(), 2);
        for (id, codec, url, playable) in [
            (30251, "flac", "track", true),
            (30251, "mp4a", "track", false),
            (30250, "flac", "track", false),
            (30251, "flac", "", false),
        ] {
            let data: PlayurlData = serde_json::from_value(serde_json::json!({"dash":{
                "audio":null, "dolby":{"audio":null}, "flac":{"audio":{"id":id,"codecs":codec,"baseUrl":url}}
            }})).unwrap();
            assert_eq!(
                select_audio_tracks(Some(&data), AudioQuality::HiRes, true, allowed(true, true))
                    .is_ok(),
                playable
            );
            assert!(select_audio(Some(&data), AudioQuality::HiRes).is_err());
        }
    }

    #[tokio::test]
    async fn video_restrictions_stop_before_signature_refresh() {
        use serde_json::json;
        for body in [
            json!({"code":-352,"message":"wbi"}),
            json!({"code":-412,"message":"wbi"}),
            json!({"code":0,"data":{"v_voucher":"verify"}}),
            json!({"code":0,"data":{"captcha":"verify"}}),
        ] {
            let send = |_: reqwest::RequestBuilder| async {
                Ok(reqwest::Response::from(axum::http::Response::new(
                    body.to_string(),
                )))
            };
            let refresh = || async { panic!("must stop on restriction") };
            let client = reqwest::Client::new();
            let view = super::fetch_view_with_http(
                &client,
                "BV0000000001",
                "",
                "key",
                None,
                super::VIEW_URL,
                true,
                send,
                refresh,
            )
            .await;
            assert_eq!(view.err().as_deref(), Some(super::PLAYURL_RESTRICTED));
            let result = super::fetch_playurl_with_http::<crate::video::VideoData, _, _, _, _>(
                &client,
                "BV0000000001",
                1,
                "",
                None,
                "key",
                None,
                super::PLAYURL_URL,
                send,
                refresh,
            )
            .await;
            assert!(matches!(
                result.err().as_deref(),
                Some(super::PLAYURL_RESTRICTED | super::GUEST_VOUCHER)
            ));
        }
    }

    #[tokio::test]
    async fn account_playurl_merges_cookie_signs_fourk_and_stops_on_risk() {
        use serde_json::json;
        for body in [
            json!({"code":-352,"message":"wbi"}),
            json!({"code":-412}),
            json!({"code":0,"message":"0","data":{"v_voucher":"verify"}}),
            json!({"code":0,"data":{"captcha":"verify"}}),
            json!({"code":0,"geetest":{"challenge":"test"}}),
            json!({"code":0,"data":{"ga_data":"test"}}),
        ] {
            let result = super::fetch_playurl_with_http::<super::PlayurlData, _, _, _, _>(
                &reqwest::Client::new(),
                "BV0000000001",
                11,
                "buvid3=fake",
                Some("SESSDATA=synthetic"),
                "key",
                None,
                "http://127.0.0.1/playurl",
                |request| {
                    let request = request.build().unwrap();
                    assert!(request.headers()[super::COOKIE] == "buvid3=fake; SESSDATA=synthetic");
                    let params: super::BTreeMap<_, _> = request.url().query_pairs().collect();
                    for (key, value) in [
                        ("fourk", "1"),
                        ("fnver", "0"),
                        ("fnval", "4048"),
                        ("qn", "0"),
                        ("voice_balance", "1"),
                    ] {
                        assert_eq!(params[key], value);
                    }
                    assert!(params.contains_key("w_rid"));
                    let response = axum::http::Response::builder()
                        .body(body.to_string())
                        .unwrap();
                    async { Ok(reqwest::Response::from(response)) }
                },
                || async { panic!("restricted request must not retry") },
            )
            .await;
            assert_eq!(result.err().as_deref(), Some(super::PLAYURL_RESTRICTED));
        }
    }

    #[test]
    fn audio_quality_selects_all_aac_subsets_and_ignores_other_tracks() {
        let qualities = [
            AudioQuality::Highest,
            AudioQuality::Aac192,
            AudioQuality::Aac132,
            AudioQuality::Aac64,
        ];
        let expected = [
            [None, None, None, None],
            [Some(30280), Some(30280), Some(30280), Some(30280)],
            [Some(30232), Some(30232), Some(30232), Some(30232)],
            [Some(30280), Some(30280), Some(30232), Some(30232)],
            [Some(30216), Some(30216), Some(30216), Some(30216)],
            [Some(30280), Some(30280), Some(30216), Some(30216)],
            [Some(30232), Some(30232), Some(30232), Some(30216)],
            [Some(30280), Some(30280), Some(30232), Some(30216)],
        ];
        for (mask, row) in expected.iter().enumerate() {
            let mut ids = vec![30250, 30251, 99999];
            for (bit, id) in super::AAC_AUDIO_IDS.iter().enumerate().rev() {
                if mask & (1 << bit) != 0 {
                    ids.push(*id);
                }
            }
            let data: super::PlayurlData = serde_json::from_value(serde_json::json!({"dash":{"audio":ids.into_iter().map(|id|serde_json::json!({"id":id,"baseUrl":"https://example.invalid/audio","codecs":"mp4a.40.2","mimeType":"audio/mp4"})).collect::<Vec<_>>()}})).unwrap();
            for (quality, expected_id) in qualities.into_iter().zip(row) {
                assert_eq!(
                    super::select_audio(Some(&data), quality)
                        .ok()
                        .map(|audio| audio.id),
                    *expected_id,
                    "mask={mask} quality={quality:?}"
                );
            }
        }
        let empty: super::PlayurlData =
            serde_json::from_value(serde_json::json!({"dash":{"audio":[]}})).unwrap();
        for quality in qualities {
            assert!(super::select_audio(Some(&empty), quality).is_err());
        }
    }
    use super::{
        first_working_audio_url, first_working_muxed_url, ordered_candidates, select_audio,
        select_muxed_durl, should_retry, signed_view_url, AudioStream, DashData, DurlStream,
        FailedProbeHosts, PlayurlData, ProbeResult, RetryFailure, VIEW_URL,
    };

    // Fake HTTP responses only; all request URLs are loopback and are never sent.
    async fn wbi_http_case(
        endpoint: &str,
        bodies: &[serde_json::Value],
        refresh_error: Option<&str>,
        cancel_during_refresh: bool,
        cancel_on_retry: bool,
    ) -> (Result<(), String>, Vec<reqwest::Url>, usize) {
        use reqwest::ResponseBuilderExt;
        use std::sync::{atomic::AtomicUsize, Mutex};
        let cancellation = std::sync::atomic::AtomicBool::new(false);
        let requests = Mutex::new(Vec::new());
        let replies = Mutex::new(
            bodies
                .iter()
                .map(ToString::to_string)
                .collect::<std::collections::VecDeque<_>>(),
        );
        let refreshes = AtomicUsize::new(0);
        let client = reqwest::Client::new();
        let send = |builder: reqwest::RequestBuilder| {
            let request = builder.build().unwrap();
            let requests = &requests;
            let replies = &replies;
            let cancellation = &cancellation;
            async move {
                if cancel_on_retry && !requests.lock().unwrap().is_empty() {
                    cancellation.store(true, super::Ordering::Release);
                }
                super::check_cancellation(Some(cancellation))?;
                assert_eq!(request.url().host_str(), Some("127.0.0.1"));
                assert_eq!(
                    request.headers()[reqwest::header::REFERER],
                    bilibili_music_core::BILIBILI_REFERER
                );
                assert_eq!(request.headers()[reqwest::header::COOKIE], "buvid3=fake");
                requests.lock().unwrap().push(request.url().clone());
                let body = replies
                    .lock()
                    .unwrap()
                    .pop_front()
                    .expect("unexpected extra HTTP attempt");
                Ok(reqwest::Response::from(
                    axum::http::Response::builder()
                        .status(200)
                        .url(request.url().clone())
                        .body(body)
                        .unwrap(),
                ))
            }
        };
        let refresh = || async {
            refreshes.fetch_add(1, super::Ordering::AcqRel);
            if cancel_during_refresh {
                cancellation.store(true, super::Ordering::Release);
            }
            if let Some(error) = refresh_error {
                return Err(error.to_owned());
            }
            Ok("new-key".to_owned())
        };
        let result = if endpoint == "view" {
            super::fetch_view_with_http(
                &client,
                "BV0000000001",
                "buvid3=fake",
                "old-key",
                Some(&cancellation),
                "http://127.0.0.1/view",
                false,
                send,
                refresh,
            )
            .await
            .map(|data| {
                assert_eq!(data.cid, 11);
            })
        } else {
            super::fetch_playurl_with_http::<super::PlayurlData, _, _, _, _>(
                &client,
                "BV0000000001",
                11,
                "buvid3=fake",
                None,
                "old-key",
                Some(&cancellation),
                "http://127.0.0.1/playurl",
                send,
                refresh,
            )
            .await
            .map(|data| {
                assert_eq!(data.code, 0);
            })
        };
        let urls = requests.into_inner().unwrap();
        for (index, url) in urls.iter().enumerate() {
            let mut params: super::BTreeMap<String, String> = url
                .query_pairs()
                .map(|(key, value)| (key.into_owned(), value.into_owned()))
                .collect();
            let wts = params.remove("wts").unwrap().parse().unwrap();
            let actual = params.remove("w_rid").unwrap();
            let key = if index == 0 { "old-key" } else { "new-key" };
            let expected = crate::wbi::sign_parameters(params, key, wts);
            assert!(
                expected.ends_with(&format!("w_rid={actual}")),
                "attempt {index} must sign with {key}"
            );
        }
        (result, urls, refreshes.load(super::Ordering::Acquire))
    }

    fn wbi_success_body(endpoint: &str) -> serde_json::Value {
        if endpoint == "view" {
            serde_json::json!({"code":0,"message":"0","data":{"cid":11,"title":"test","owner":{"name":"test"},"pic":"","duration":20}})
        } else {
            serde_json::json!({"code":0,"message":"0","data":{"dash":{"audio":[]}}})
        }
    }

    async fn assert_wbi_refresh_success(first: serde_json::Value) {
        let mut outcomes = Vec::new();
        let mut attempts = Vec::new();
        for endpoint in ["view", "playurl"] {
            let (result, urls, refreshes) = wbi_http_case(
                endpoint,
                &[first.clone(), wbi_success_body(endpoint)],
                None,
                false,
                false,
            )
            .await;
            outcomes.push(result);
            attempts.push((urls.len(), refreshes));
        }
        assert_eq!(outcomes, vec![Ok(()), Ok(())]);
        assert_eq!(attempts, vec![(2, 1), (2, 1)]);
    }

    #[tokio::test]
    async fn guest_wbi_message_refreshes_once() {
        assert_wbi_refresh_success(serde_json::json!({"code":-403,"message":"wbi expired"})).await;
    }

    #[tokio::test]
    async fn guest_uppercase_wbi_message_refreshes_once() {
        assert_wbi_refresh_success(serde_json::json!({"code":-403,"message":"WBI expired"})).await;
    }

    #[tokio::test]
    async fn guest_signature_message_refreshes_once() {
        assert_wbi_refresh_success(serde_json::json!({"code":-403,"message":"签名失效"})).await;
    }

    #[tokio::test]
    async fn guest_v_voucher_stops_without_refresh_or_retry() {
        for endpoint in ["view", "playurl"] {
            for (code, message) in [(0, "0"), (-403, "wbi expired")] {
                let body = serde_json::json!({"code":code,"message":message,"data":{"v_voucher":"voucher_test"}});
                let (result, urls, refreshes) =
                    wbi_http_case(endpoint, &[body], None, false, false).await;
                assert_eq!(result, Err(super::GUEST_VOUCHER.to_owned()));
                assert_eq!((urls.len(), refreshes), (1, 0));
            }
        }
    }

    #[tokio::test]
    async fn guest_rejected_refreshed_signature_reports_both_errors_without_more_retries() {
        for endpoint in ["view", "playurl"] {
            let first = serde_json::json!({"code":-403,"message":"wbi first"});
            let second = serde_json::json!({"code":-403,"message":"签名 second"});
            let (result, urls, refreshes) =
                wbi_http_case(endpoint, &[first, second], None, false, false).await;
            assert_eq!(result, Err("Bilibili rejected the refreshed WBI signature: code -403: 签名 second; first error: code -403: wbi first".to_owned()));
            assert_eq!((urls.len(), refreshes), (2, 1));
        }
    }

    #[tokio::test]
    async fn audit_audio_view_challenge_is_restricted_before_business_errors() {
        let body = serde_json::json!({"code":-403,"message":"受限","geetest":{"challenge":"test"}});
        let (result, _, _) = wbi_http_case("view", &[body], None, false, false).await;
        assert_eq!(result, Err(super::PLAYURL_RESTRICTED.to_owned()));
    }

    #[tokio::test]
    async fn guest_ordinary_business_error_never_refreshes() {
        for endpoint in ["view", "playurl"] {
            let body = serde_json::json!({"code":-403,"message":"权限不足"});
            let (result, urls, refreshes) =
                wbi_http_case(endpoint, &[body], None, false, false).await;
            assert_eq!(
                result,
                Err(format!(
                    "Bilibili {endpoint} failed with code -403: 权限不足"
                ))
            );
            assert_eq!((urls.len(), refreshes), (1, 0));
        }
    }

    #[tokio::test]
    async fn guest_decode_errors_keep_view_reason_but_omit_playurl_body() {
        use reqwest::ResponseBuilderExt;
        for endpoint in ["view", "playurl"] {
            for body in [
                serde_json::json!({"code":"bad","message":"0","data":{}}),
                serde_json::json!({"code":0,"message":123,"data":{}}),
                serde_json::json!({"code":-403,"message":"权限不足","data":{"v_voucher":"voucher_test","dash":"bad"}}),
            ] {
                let (result, urls, refreshes) =
                    wbi_http_case(endpoint, &[body.clone()], None, false, false).await;
                let text = body.to_string();
                let expected = if endpoint == "view" {
                    let response = reqwest::Response::from(
                        axum::http::Response::builder()
                            .url(urls[0].clone())
                            .body(text)
                            .unwrap(),
                    );
                    let error = response.json::<super::ViewEnvelope>().await.err().unwrap();
                    format!("invalid Bilibili view response: {error}")
                } else {
                    format!("invalid Bilibili playurl response: Data; length={}; content-encoding=<none>", text.len())
                };
                assert_eq!(result, Err(expected));
                assert_eq!((urls.len(), refreshes), (1, 0));
            }
        }
    }

    #[tokio::test]
    async fn guest_refresh_failure_and_second_fatal_error_follow_search_error_selection() {
        for endpoint in ["view", "playurl"] {
            let first = serde_json::json!({"code":-403,"message":"wbi first"});
            let (result, urls, refreshes) = wbi_http_case(
                endpoint,
                &[first.clone()],
                Some("key refresh failed"),
                false,
                false,
            )
            .await;
            assert_eq!(result, Err("key refresh failed".to_owned()));
            assert_eq!((urls.len(), refreshes), (1, 1));
            let second = serde_json::json!({"code":-403,"message":"权限不足"});
            let (result, urls, refreshes) =
                wbi_http_case(endpoint, &[first, second], None, false, false).await;
            assert_eq!(
                result,
                Err(format!(
                    "Bilibili {endpoint} failed with code -403: 权限不足"
                ))
            );
            assert_eq!((urls.len(), refreshes), (2, 1));
        }
    }

    #[tokio::test]
    async fn guest_cancellation_during_refresh_or_retry_keeps_cancellation_error() {
        for endpoint in ["view", "playurl"] {
            for during_refresh in [true, false] {
                let first = serde_json::json!({"code":-403,"message":"wbi first"});
                let (result, urls, refreshes) =
                    wbi_http_case(endpoint, &[first], None, during_refresh, !during_refresh).await;
                assert_eq!(result, Err("audio resolution was cancelled".to_owned()));
                assert_eq!((urls.len(), refreshes), (1, 1));
            }
        }
    }

    #[test]
    fn cdn_hosts_match_shared_fixture() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/cdn-hosts.json")).unwrap();
        for case in cases {
            let host = case["host"].as_str().unwrap();
            assert_eq!(
                super::stream_diag_allowed_host(host),
                case["allowed"].as_bool().unwrap(),
                "{host}"
            );
        }
    }

    #[test]
    fn view_url_uses_wbi_signature() {
        let bvid = "BV1xx411c7mD";
        let mixin_key = "ea1db124af3c7062474693fa704f4ff8";
        let wts = 1_702_204_169;
        let params = std::collections::BTreeMap::from([("bvid".to_owned(), bvid.to_owned())]);
        let url = signed_view_url(bvid, mixin_key, wts);

        assert_eq!(
            url,
            format!(
                "{VIEW_URL}?{}",
                crate::wbi::sign_parameters(params, mixin_key, wts)
            )
        );
        assert!(url.starts_with("https://api.bilibili.com/x/web-interface/wbi/view?"));
        assert!(url.contains("bvid=BV1xx411c7mD"));
        assert!(url.contains("wts=1702204169"));
        assert!(url.contains("w_rid="));
    }

    #[test]
    fn retries_only_first_network_failure_while_active() {
        assert!(should_retry(RetryFailure::Network, false, false));
        assert!(!should_retry(RetryFailure::HttpResponse, false, false));
        assert!(!should_retry(RetryFailure::BusinessCode, false, false));
        assert!(!should_retry(RetryFailure::Network, true, false));
        assert!(!should_retry(RetryFailure::Network, false, true));
    }

    #[test]
    fn prefers_medium_aac_then_low_aac() {
        let low = AudioStream {
            id: 30216,
            base_url_camel: Some("low".to_owned()),
            base_url_snake: None,
            backup_url_camel: vec![],
            backup_url_snake: vec![],
            codecs: Some("mp4a.40.2".to_owned()),
            bandwidth: Default::default(),
            mime_type_camel: Some("audio/mp4".to_owned()),
            mime_type_snake: None,
        };
        let medium = AudioStream {
            id: 30232,
            base_url_camel: Some("medium".to_owned()),
            base_url_snake: None,
            backup_url_camel: vec![],
            backup_url_snake: vec![],
            codecs: Some("mp4a.40.2".to_owned()),
            bandwidth: Default::default(),
            mime_type_camel: Some("audio/mp4".to_owned()),
            mime_type_snake: None,
        };
        let data = PlayurlData {
            volume: Default::default(),
            dash: Some(DashData {
                audio: vec![low, medium],
                ..Default::default()
            }),
            durl: vec![],
        };

        assert_eq!(
            select_audio(Some(&data), AudioQuality::default())
                .unwrap()
                .id,
            30232
        );
    }

    #[test]
    fn rejects_missing_audio_streams_clearly() {
        let data = PlayurlData {
            volume: Default::default(),
            dash: Some(DashData::default()),
            durl: vec![],
        };

        assert!(select_audio(Some(&data), AudioQuality::default())
            .unwrap_err()
            .contains("data.dash.audio is empty"));
        assert!(select_audio(None, AudioQuality::default())
            .unwrap_err()
            .contains("no data.dash.audio"));
    }

    #[test]
    fn falls_back_to_durl_only_for_fresh_uploads() {
        let data = PlayurlData {
            volume: Default::default(),
            dash: None,
            durl: vec![DurlStream {
                base_url_camel: None,
                base_url_snake: Some("https://upos.example.bilivideo.com/m.mp4".to_owned()),
                url: None,
                backup_url_camel: vec![
                    "".to_owned(),
                    "https://backup.example.bilivideo.com/b.mp4".to_owned(),
                ],
                backup_url_snake: vec![],
            }],
        };

        assert!(select_audio(Some(&data), AudioQuality::default()).is_err());
        let candidates = select_muxed_durl(Some(&data)).unwrap().url_candidates();
        assert_eq!(
            candidates,
            vec![
                "https://upos.example.bilivideo.com/m.mp4",
                "https://backup.example.bilivideo.com/b.mp4",
            ]
        );
    }

    #[test]
    fn durl_prefers_an_allowed_host_over_a_third_party_node() {
        let durl: DurlStream = serde_json::from_value(serde_json::json!({
            "url":"https://node.edge.mountaintoys.cn/a.mp4",
            "backup_url":["https://upos-sz-mirrorcos.bilivideo.com/a.mp4"]
        }))
        .unwrap();
        assert_eq!(
            ordered_candidates(durl.url_candidates()),
            [
                "https://upos-sz-mirrorcos.bilivideo.com/a.mp4",
                "https://node.edge.mountaintoys.cn/a.mp4"
            ]
        );
    }

    #[test]
    fn durl_fallback_reports_missing_durl_clearly() {
        let data = PlayurlData {
            volume: Default::default(),
            dash: Some(DashData::default()),
            durl: vec![],
        };

        let error = select_muxed_durl(Some(&data)).unwrap_err();
        assert!(error.contains("no data.durl"));
    }

    async fn audit_audio_probe(body: &[u8], length: usize) -> Result<ProbeResult, String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/audio", listener.local_addr().unwrap());
        let client = super::build_client().unwrap();
        let request =
            tokio::spawn(async move { super::probe_media_url(&client, &url, false).await });
        let (mut socket, _) = listener.accept().await.unwrap();
        socket.read_exact(&mut [0; 4]).await.unwrap();
        let headers = format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n");
        socket.write_all(headers.as_bytes()).await.unwrap();
        socket.write_all(body).await.unwrap();
        request.await.unwrap()
    }

    #[tokio::test]
    async fn audit_audio_probe_stops_at_requested_prefix_when_range_is_ignored() {
        let mut prefix = [0; 4096];
        prefix[4..8].copy_from_slice(b"ftyp");
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            audit_audio_probe(&prefix, 1_000_000),
        )
        .await
        .expect("probe waited for bytes beyond the requested range");
        assert!(result.unwrap().looks_mp4());
    }

    #[tokio::test]
    async fn audio_http_412_stops_before_switching_tracks() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = axum::Router::new()
            .route(
                "/blocked",
                axum::routing::get(|| async { axum::http::StatusCode::PRECONDITION_FAILED }),
            )
            .route("/aac", axum::routing::get(|| async { "audio" }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut flac = audio_stream(vec![&format!("{base}/blocked")]);
        flac.id = 30251;
        let aac = audio_stream(vec![&format!("{base}/aac")]);
        let result =
            super::first_working_track(&super::build_client().unwrap(), &[&flac, &aac]).await;
        server.abort();
        assert_eq!(result.err().as_deref(), Some(super::PLAYURL_RESTRICTED));
    }

    #[tokio::test]
    async fn audit_audio_probe_rejects_challenge_body() {
        let body = br#"{"code":-352}"#;
        let result = audit_audio_probe(body, body.len()).await;
        assert_eq!(result.err().as_deref(), Some(super::PLAYURL_RESTRICTED));
    }

    #[tokio::test]
    async fn audio_probe_rejects_json_larger_than_the_probe() {
        let body = serde_json::json!({"message":"x".repeat(5000)}).to_string();
        assert!(audit_audio_probe(body.as_bytes(), body.len())
            .await
            .is_err());
    }

    #[tokio::test]
    async fn audit_audio_probe_rejects_html_instead_of_selecting_the_bad_mirror() {
        let body = b"<!doctype html><html>upstream error</html>";
        assert!(audit_audio_probe(body, body.len()).await.is_err());
    }

    #[test]
    fn probe_head_detects_mp4_signature() {
        let mp4 = ProbeResult {
            status: 206,
            head: vec![0, 0, 0, 24, b'f', b't', b'y', b'p', b'i', b's', b'o', b'm'],
        };
        assert!(mp4.looks_mp4());

        let flv = ProbeResult {
            status: 206,
            head: vec![b'F', b'L', b'V', 1, 5, 0, 0, 0, 9],
        };
        assert!(!flv.looks_mp4());

        let short = ProbeResult {
            status: 206,
            head: vec![0, 0, 0, 24],
        };
        assert!(!short.looks_mp4());
    }

    #[test]
    fn candidates_prefer_stable_mirrors_over_mcdn() {
        let audio = audio_stream(vec![
            "https://xy113x207x85x153xy.mcdn.bilivideo.cn:8082/base.mp4",
            "https://upos-sz-mirrorcos.bilivideo.com/backup1.mp4",
            "https://cn-sccd-ct-02-11.bilivideo.com/backup2.mp4",
            "https://xy116x196x140x19xy.mcdn.bilivideo.cn/base3.mp4",
        ]);

        assert_eq!(
            ordered_candidates(audio.url_candidates()),
            vec![
                "https://upos-sz-mirrorcos.bilivideo.com/backup1.mp4",
                "https://cn-sccd-ct-02-11.bilivideo.com/backup2.mp4",
                "https://xy113x207x85x153xy.mcdn.bilivideo.cn:8082/base.mp4",
                "https://xy116x196x140x19xy.mcdn.bilivideo.cn/base3.mp4",
            ]
        );
    }

    #[test]
    fn all_mcdn_candidates_still_usable_in_original_order() {
        let audio = audio_stream(vec![
            "https://xy1x1x1x1xy.mcdn.bilivideo.cn/a.mp4",
            "https://xy2x2x2x2xy.mcdn.bilivideo.cn/b.mp4",
        ]);

        assert_eq!(
            ordered_candidates(audio.url_candidates()),
            vec![
                "https://xy1x1x1x1xy.mcdn.bilivideo.cn/a.mp4",
                "https://xy2x2x2x2xy.mcdn.bilivideo.cn/b.mp4",
            ]
        );
    }

    #[test]
    fn candidates_keep_each_of_three_tiers_in_original_order() {
        let urls = vec![
            "https://a.mcdn.bilivideo.cn/base.mp4",
            "https://a.edge.mountaintoys.cn/backup.mp4",
            "https://upos-a.bilivideo.com/a.mp4",
            "https://b.mcdn.bilivideo.cn/b.mp4",
            "https://b.mcdn.example.org/b.mp4",
            "https://upos-b.bilivideo.com/b.mp4",
        ];
        let audio = audio_stream(urls.clone());
        assert_eq!(
            ordered_candidates(audio.url_candidates()),
            vec![urls[2], urls[5], urls[0], urls[3], urls[1], urls[4]]
        );
    }

    #[test]
    fn candidates_keep_all_allowed_non_mcdn_in_original_order() {
        let urls = vec![
            "https://upos-b.bilivideo.com/b.mp4",
            "https://upos-hz-mirrorakam.akamaized.net/a.mp4",
            "https://upos-a.bilivideo.cn/a.mp4",
        ];
        assert_eq!(
            ordered_candidates(audio_stream(urls.clone()).url_candidates()),
            urls
        );
    }

    #[test]
    fn candidates_keep_all_disallowed_in_original_order() {
        let urls = vec![
            "https://b.edge.mountaintoys.cn/b.mp4",
            "https://a.mcdn.example.org/a.mp4",
            "https://bilivideo.com.example.org/c.mp4",
        ];
        assert_eq!(
            ordered_candidates(audio_stream(urls.clone()).url_candidates()),
            urls
        );
    }

    #[test]
    fn candidates_preserve_duplicate_occurrences_in_each_tier() {
        let audio = audio_stream(vec![
            "https://a.mcdn.bilivideo.cn/a.mp4",
            "https://a.edge.mountaintoys.cn/a.mp4",
            "https://upos-a.bilivideo.com/a.mp4",
            "https://a.mcdn.bilivideo.cn/a.mp4",
            "https://a.edge.mountaintoys.cn/a.mp4",
            "https://upos-a.bilivideo.com/a.mp4",
        ]);
        let original = audio.url_candidates();
        let expected: Vec<_> = [2, 5, 0, 3, 1, 4].map(|index| original[index]).into();
        let ordered = ordered_candidates(audio.url_candidates());
        assert_eq!(ordered, expected);
        // 相同内容来自不同 String；同时断言引用身份，确认重复项没有互换。
        assert!(ordered
            .iter()
            .zip(&expected)
            .all(|(actual, expected)| std::ptr::eq(*actual, *expected)));
    }

    #[test]
    fn candidates_allow_empty_list() {
        assert!(ordered_candidates(audio_stream(vec![]).url_candidates()).is_empty());
    }

    #[test]
    fn failed_host_is_only_attempted_once() {
        let (attempted, _) = simulate_failed_probes(&[
            "https://upos-sz-mirrorcos.bilivideo.com/audio.m4s?deadline=1",
            "https://upos-sz-mirrorcos.bilivideo.com/audio.m4s?deadline=2",
        ]);

        assert_eq!(attempted, vec!["upos-sz-mirrorcos.bilivideo.com"]);
    }

    #[test]
    fn different_failed_hosts_are_each_attempted() {
        let (attempted, _) = simulate_failed_probes(&[
            "https://upos-sz-mirrorcos.bilivideo.com/audio.m4s",
            "https://upos-sz-mirrorcosb.bilivideo.com/audio.m4s",
        ]);

        assert_eq!(
            attempted,
            vec![
                "upos-sz-mirrorcos.bilivideo.com",
                "upos-sz-mirrorcosb.bilivideo.com",
            ]
        );
    }

    #[test]
    fn all_failed_error_reports_skipped_host() {
        let (_, probe_hosts) = simulate_failed_probes(&[
            "https://upos-sz-mirrorcos.bilivideo.com/audio.m4s?deadline=1",
            "https://upos-sz-mirrorcos.bilivideo.com/audio.m4s?deadline=2",
        ]);
        let error = probe_hosts.failure_detail(Some(
            "audio URL probe request failed: connection timed out".to_owned(),
        ));

        assert!(error.contains("upos-sz-mirrorcos.bilivideo.com"));
        assert!(!error.contains("unknown probe failure"));
    }

    #[test]
    fn empty_probe_candidates_keep_existing_errors() {
        let client = reqwest::Client::new();
        let audio = audio_stream(vec![]);
        let durl = DurlStream {
            base_url_camel: None,
            base_url_snake: None,
            url: None,
            backup_url_camel: vec![],
            backup_url_snake: vec![],
        };

        let audio_error =
            tauri::async_runtime::block_on(first_working_audio_url(&client, &audio)).unwrap_err();
        let durl_error =
            tauri::async_runtime::block_on(first_working_muxed_url(&client, &durl)).unwrap_err();

        assert_eq!(
            audio_error,
            "selected audio id 30232 has no baseUrl/base_url or backup URLs"
        );
        assert_eq!(durl_error, "durl entry has no baseUrl/url");
    }

    fn simulate_failed_probes(urls: &[&str]) -> (Vec<String>, FailedProbeHosts) {
        let mut attempted = Vec::new();
        let mut probe_hosts = FailedProbeHosts::default();
        for url in urls {
            let (host, should_skip) = probe_hosts.candidate(url);
            if should_skip {
                continue;
            }
            attempted.push(host.clone());
            probe_hosts.record_failure(host);
        }
        (attempted, probe_hosts)
    }

    fn audio_stream(urls: Vec<&str>) -> AudioStream {
        let mut iter = urls.into_iter();
        AudioStream {
            id: 30232,
            base_url_camel: iter.next().map(str::to_owned),
            base_url_snake: None,
            backup_url_camel: iter.map(str::to_owned).collect(),
            backup_url_snake: vec![],
            codecs: Some("mp4a.40.2".to_owned()),
            bandwidth: Default::default(),
            mime_type_camel: Some("audio/mp4".to_owned()),
            mime_type_snake: None,
        }
    }
}
