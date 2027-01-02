use crate::audio_cache::{self, CacheScope, CachedAudio};
use crate::guest_playurl::{
    Allowed, AudioQuality, GuestPageHint, GuestPlayurlClient, Premium, PLAYABLE_AUDIO_IDS,
};
#[cfg(test)]
use crate::proxy::{build_proxy_client, ProxyState};
use crate::proxy::{validate_cdn_url, StreamEntry, StreamLocation, STREAM_SESSION_TTL};
use crate::state::{AppState, StreamSource};
use crate::ytdlp_adapter::resolve_with_ytdlp;
use bilibili_music_core::AudioError;
use serde::Serialize;
use std::collections::BTreeMap;
#[cfg(test)]
use std::collections::HashMap;
#[cfg(debug_assertions)]
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
#[cfg(test)]
use tokio::sync::RwLock;
use uuid::Uuid;

pub(crate) const AUDIO_RESOLUTION_CANCELLED: &str = "audio resolution was cancelled";

#[derive(Default)]
pub(crate) struct ResolveCoordinator {
    next_id: AtomicU64,
    current: Mutex<Option<ResolveJob>>,
}

pub(crate) struct ResolveJob {
    pub(crate) id: u64,
    pub(crate) cancellation: Arc<AtomicBool>,
}

impl ResolveCoordinator {
    fn run_if_current(&self, id: u64, write: impl FnOnce()) {
        let current = self.current.lock().expect("resolve coordinator poisoned");
        if current
            .as_ref()
            .is_some_and(|job| job.id == id && !job.cancellation.load(Ordering::Acquire))
        {
            write();
        }
    }

    pub(crate) fn begin(&self) -> ResolveJob {
        let job = ResolveJob {
            id: self.next_id.fetch_add(1, Ordering::Relaxed),
            cancellation: Arc::new(AtomicBool::new(false)),
        };
        let mut current = self.current.lock().expect("resolve coordinator poisoned");
        if let Some(previous) = current.replace(ResolveJob {
            id: job.id,
            cancellation: job.cancellation.clone(),
        }) {
            previous.cancellation.store(true, Ordering::Release);
        }
        job
    }

    pub(crate) fn cancel_current(&self) {
        if let Some(job) = self
            .current
            .lock()
            .expect("resolve coordinator poisoned")
            .take()
        {
            job.cancellation.store(true, Ordering::Release);
        }
    }

    pub(crate) fn is_current(&self, id: u64) -> bool {
        self.current
            .lock()
            .expect("resolve coordinator poisoned")
            .as_ref()
            .is_some_and(|job| job.id == id && !job.cancellation.load(Ordering::Acquire))
    }

    pub(crate) fn finish(&self, id: u64) {
        let mut current = self.current.lock().expect("resolve coordinator poisoned");
        if current.as_ref().is_some_and(|job| job.id == id) {
            current.take();
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) measured_lufs: Option<f64>,
    pub(crate) audio_id: Option<i64>,
    pub(crate) available_audio_ids: Vec<i64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) audio_bitrates: BTreeMap<i64, u32>,
    pub(crate) is_fallback: bool,
    pub(crate) audio_url: String,
    pub(crate) title: String,
    pub(crate) uploader: String,
    pub(crate) thumbnail_url: String,
    pub(crate) duration_seconds: f64,
}

#[tauri::command]
pub(crate) async fn prepare_audio(
    state: tauri::State<'_, AppState>,
    bv_id: String,
    cid: Option<u64>,
    // cid 表示用户选定的分P，单P 时前端传 null；cache_cid 表示当前实际播放的分P，
    // 只用于缓存键，两者不可混用。
    cache_cid: Option<u64>,
    page: Option<u32>,
    part: Option<String>,
    duration_seconds: Option<f64>,
    quality: Option<AudioQuality>,
    audio_id: Option<i64>,
    allow_hires: Option<bool>,
    allow_dolby: Option<bool>,
) -> Result<AudioResponse, String> {
    prepare_audio_with_dependencies(
        &state,
        bv_id,
        cid,
        cache_cid,
        page,
        part,
        duration_seconds,
        quality.unwrap_or_default(),
        audio_id,
        Allowed {
            hires: allow_hires.unwrap_or(true),
            dolby: allow_dolby.unwrap_or(false),
        },
        &RealPrepareDependencies,
    )
    .await
}

trait PrepareDependencies: Sync {
    fn remember_audio_quality(
        &self,
        bvid: &str,
        cid: Option<u64>,
        quality: AudioQuality,
        audio_id: i64,
        available_audio_ids: &[i64],
        audio_bitrates: &BTreeMap<i64, u32>,
        auth_uid: Option<u64>,
    );

    fn lookup_cached_file(
        &self,
        bvid: &str,
        cid: Option<u64>,
        quality: AudioQuality,
        audio_id: Option<i64>,
        scope: CacheScope,
    ) -> Result<Option<audio_cache::CachedAudio>, String>;

    /// 取不到流时，备忘可能已过期，按档位顺序找还在的缓存。
    fn offline_cached_file(
        &self,
        bvid: &str,
        cid: Option<u64>,
        quality: AudioQuality,
        scope: CacheScope,
    ) -> Option<CachedAudio> {
        quality
            .candidates_for(scope.allowed())
            .into_iter()
            .find_map(|id| {
                self.lookup_cached_file(bvid, cid, quality, Some(id), scope)
                    .ok()
                    .flatten()
            })
    }

    fn guest(
        &self,
        guest: &GuestPlayurlClient,
        bvid: &str,
        page_hint: Option<GuestPageHint>,
        auth_cookie: Option<&str>,
        cancellation: &AtomicBool,
    ) -> impl std::future::Future<Output = Result<bilibili_music_core::StreamAudioInfo, String>> + Send;

    fn ytdlp(
        &self,
        bv_id_for_log: &str,
        resolving_bv_id: &str,
        page: Option<u32>,
        cancellation: Arc<AtomicBool>,
        label: &str,
    ) -> impl std::future::Future<Output = Result<bilibili_music_core::StreamAudioInfo, String>> + Send;

    #[cfg(test)]
    fn before_streams_lock(&self) -> impl std::future::Future<Output = ()> + Send {
        async {}
    }
}

struct RealPrepareDependencies;

impl PrepareDependencies for RealPrepareDependencies {
    fn remember_audio_quality(
        &self,
        bvid: &str,
        cid: Option<u64>,
        quality: AudioQuality,
        audio_id: i64,
        available_audio_ids: &[i64],
        audio_bitrates: &BTreeMap<i64, u32>,
        auth_uid: Option<u64>,
    ) {
        if let Err(error) = audio_cache::remember_audio_quality(
            bvid,
            cid,
            quality,
            audio_id,
            available_audio_ids,
            audio_bitrates,
            auth_uid,
        ) {
            log_failure!("[audio-cache] memo write failed: {error}");
        }
    }

    fn lookup_cached_file(
        &self,
        bvid: &str,
        cid: Option<u64>,
        quality: AudioQuality,
        audio_id: Option<i64>,
        scope: CacheScope,
    ) -> Result<Option<audio_cache::CachedAudio>, String> {
        audio_cache::lookup_cached_file(bvid, cid, quality, audio_id, scope)
    }

    async fn guest(
        &self,
        guest: &GuestPlayurlClient,
        bvid: &str,
        page_hint: Option<GuestPageHint>,
        auth_cookie: Option<&str>,
        cancellation: &AtomicBool,
    ) -> Result<bilibili_music_core::StreamAudioInfo, String> {
        guest
            .resolve_with_auth(bvid, page_hint, auth_cookie, cancellation)
            .await
    }

    async fn ytdlp(
        &self,
        bv_id_for_log: &str,
        resolving_bv_id: &str,
        page: Option<u32>,
        cancellation: Arc<AtomicBool>,
        label: &str,
    ) -> Result<bilibili_music_core::StreamAudioInfo, String> {
        resolve_with_ytdlp(bv_id_for_log, resolving_bv_id, page, cancellation, label).await
    }
}

// 接口暂时不可用时停在当前歌曲，不能让 yt-dlp 的通用退出码覆盖原因。
fn api_outage(error: &str) -> bool {
    [
        "Bilibili homepage returned HTTP ",
        "Bilibili SPI returned HTTP ",
        "Bilibili view returned HTTP ",
        "Bilibili playurl returned HTTP ",
        "Bilibili rejected the WBI key request with HTTP ",
    ]
    .iter()
    .any(|prefix| {
        error.strip_prefix(prefix).is_some_and(|status| {
            status.starts_with('5') || status.starts_with("412") || status.starts_with("429")
        })
    }) || [
        "invalid Bilibili view response",
        "invalid Bilibili playurl response",
        "invalid WBI key response",
        "WBI key response has no data",
        "failed to fetch WBI keys: HTTP 5",
        "Bilibili rejected the refreshed WBI signature",
    ]
    .iter()
    .any(|prefix| error.starts_with(prefix))
}

// 断网或访问受限，与视频本身无关；前端对应的判断在 playback-policy.ts 的 environmentFailure。
fn environment_failure(error: &str) -> bool {
    if api_outage(error) {
        return true;
    }
    if error.starts_with("yt-dlp failed with exit code") {
        let lower = error.to_ascii_lowercase();
        return [
            "getaddrinfo",
            "name resolution",
            "failed to resolve",
            "timed out",
            "connection refused",
            "connection reset",
            "connection aborted",
            "unreachable",
        ]
        .iter()
        .any(|reason| lower.contains(reason));
    }
    [
        "v_voucher",
        "HTTP 412",
        "failed with code -412",
        "failed with code -352",
        "request failed",
        "failed to request",
        "failed to fetch WBI keys",
        "failed to read",
    ]
    .iter()
    .any(|keyword| error.contains(keyword))
}

/// 视频本身的问题：B 站给了业务错误码，或者没有能播的音频轨。
fn definite_failure(error: &str) -> bool {
    !environment_failure(error)
        && [
            "failed with code",
            "no data.dash.audio",
            "dash.audio is empty",
            "no browser-playable AAC",
        ]
        .iter()
        .any(|keyword| error.contains(keyword))
}

async fn cached_response(
    state: &AppState,
    cached: CachedAudio,
    job_id: u64,
    auth_generation: Option<u64>,
    #[cfg_attr(not(test), allow(unused_variables))] dependencies: &impl PrepareDependencies,
) -> Result<AudioResponse, String> {
    if !state.resolver.is_current(job_id)
        || (auth_generation.is_some_and(|expected| state.account.generation() != expected))
    {
        return Err(AUDIO_RESOLUTION_CANCELLED.to_owned());
    }
    let token = Uuid::new_v4().simple().to_string();
    let now = Instant::now();
    #[cfg(test)]
    dependencies.before_streams_lock().await;
    let _auth_guard = if let Some(expected) = auth_generation {
        Some(
            state
                .account
                .lock_generation(expected)
                .await
                .ok_or_else(|| AUDIO_RESOLUTION_CANCELLED.to_owned())?,
        )
    } else {
        None
    };
    let source = if Premium::of(cached.audio_id).is_some() {
        crate::proxy::open_detached_local_stream(cached.path)
    } else {
        StreamLocation::Local(cached.path)
    };
    let mut streams = state.proxy.streams.write().await;
    if !state.resolver.is_current(job_id) {
        return Err(AUDIO_RESOLUTION_CANCELLED.to_owned());
    }
    streams.retain(|_, stream| stream.expires_at > now);
    streams.insert(
        token.clone(),
        StreamEntry {
            source,
            auth_generation,
            measured_lufs: cached.metadata.measured_lufs,
            expires_at: now + STREAM_SESSION_TTL,
        },
    );
    drop(streams);
    drop(_auth_guard);
    #[cfg(debug_assertions)]
    eprintln!("[audio-cache] hit key={}", cached.key);

    // 索引中的封面 URL 来自前端已规范化的值，命中时直接使用。
    Ok(AudioResponse {
        measured_lufs: cached.metadata.measured_lufs,
        audio_id: Some(cached.audio_id),
        available_audio_ids: cached.available_audio_ids,
        audio_bitrates: cached.audio_bitrates,
        is_fallback: false,
        audio_url: format!("{}/audio/{token}", state.proxy_base_url),
        title: cached.metadata.title,
        uploader: cached.metadata.uploader,
        thumbnail_url: cached.metadata.thumbnail_url,
        duration_seconds: cached.metadata.duration_seconds as f64,
    })
}

async fn prepare_audio_with_dependencies(
    state: &AppState,
    bv_id: String,
    cid: Option<u64>,
    cache_cid: Option<u64>,
    page: Option<u32>,
    part: Option<String>,
    duration_seconds: Option<f64>,
    quality: AudioQuality,
    audio_id: Option<i64>,
    allowed: Allowed,
    dependencies: &impl PrepareDependencies,
) -> Result<AudioResponse, String> {
    let job = state.resolver.begin();
    let job_id = job.id;
    let cancellation = job.cancellation;
    let result = async {
        let (auth_generation, auth) = state.account.active_playback_auth().await;
        let is_authenticated = auth.is_some();
        let auth_cookie = auth.as_ref().map(|auth| auth.cookie_header.as_str());
        let scope = CacheScope {
            auth_uid: auth.as_ref().map(|auth| auth.uid),
            allowed,
        };
        if audio_id.is_some_and(|id| !PLAYABLE_AUDIO_IDS.contains(&id) || !scope.allowed().includes(id)) {
            return Err("invalid audio track ID".to_owned());
        }
        let cached = match dependencies.lookup_cached_file(&bv_id, cache_cid, quality, audio_id, scope) {
            Ok(cached) => cached,
            Err(error) => {
                #[cfg(debug_assertions)]
                log_failure!("[audio-cache] lookup failed: {error}");
                #[cfg(not(debug_assertions))]
                let _ = error;
                None
            }
        };
        if let Some(cached) = cached {
            return cached_response(state, cached, job_id, is_authenticated.then_some(auth_generation), dependencies).await;
        }
        let resolving_bv_id = bv_id.clone();
        let page_hint = GuestPageHint {
            allowed: scope.allowed(),
            quality: audio_id.and_then(AudioQuality::of_track).unwrap_or(quality),
            cid,
            page,
            part,
            duration_seconds: duration_seconds.map(|value| value.max(0.0).round() as u64),
        };
        let source = *state.stream_source.read().await;
        eprintln!(
            "[prepare_audio] begin {bv_id} cid={cid:?} source={}",
            source.as_str()
        );
        let resolved: Result<_, String> = async { Ok(match source {
            StreamSource::Auto => {
                match dependencies
                    .guest(&state.guest, &resolving_bv_id, Some(page_hint.clone()), auth_cookie, &cancellation)
                    .await
                {
                    Ok(info) => info,
                    Err(guest_error) => {
                        if guest_error == AUDIO_RESOLUTION_CANCELLED
                            || !state.resolver.is_current(job_id)
                            || (is_authenticated && state.account.generation() != auth_generation)
                        {
                            return Err(AUDIO_RESOLUTION_CANCELLED.to_owned());
                        }
                        if api_outage(&guest_error) {
                            return Err(guest_error);
                        }
                        log_failure!(
                            "[prepare_audio][auto] guest failed for {bv_id}: {guest_error}; falling back to yt-dlp"
                        );
                        match dependencies
                            .ytdlp(
                                &bv_id,
                                &resolving_bv_id,
                                page_hint.page,
                                cancellation.clone(),
                                "auto fallback",
                            )
                            .await
                        {
                            Ok(info) => info,
                            Err(error) => {
                                if is_authenticated && state.account.generation() != auth_generation
                                {
                                    return Err(AUDIO_RESOLUTION_CANCELLED.to_owned());
                                }
                                // yt-dlp 不可用时游客侧的失败才是真正原因。
                                if error == AudioError::YtDlpNotFound.to_string()
                                    // B 站已经说明原因时，yt-dlp 只会给出笼统的退出码。
                                    || (error.starts_with("yt-dlp failed with exit code")
                                        && definite_failure(&guest_error))
                                    || (error != AUDIO_RESOLUTION_CANCELLED
                                        && !error.starts_with("yt-dlp failed with exit code")
                                        && environment_failure(&guest_error))
                                {
                                    return Err(guest_error);
                                }
                                return Err(error);
                            }
                        }
                    }
                }
            }
            StreamSource::YtDlp => {
                match dependencies
                    .ytdlp(
                        &bv_id,
                        &resolving_bv_id,
                        page_hint.page,
                        cancellation.clone(),
                        "yt-dlp",
                    )
                    .await
                {
                    Ok(info) => info,
                    Err(error) => {
                        if is_authenticated && state.account.generation() != auth_generation {
                            return Err(AUDIO_RESOLUTION_CANCELLED.to_owned());
                        }
                        return Err(error);
                    }
                }
            }
            StreamSource::Guest => {
                match dependencies
                    .guest(&state.guest, &resolving_bv_id, Some(page_hint.clone()), auth_cookie, &cancellation)
                    .await
                {
                    Ok(info) => info,
                    Err(error) => {
                        if is_authenticated && state.account.generation() != auth_generation {
                            return Err(AUDIO_RESOLUTION_CANCELLED.to_owned());
                        }
                        if error != AUDIO_RESOLUTION_CANCELLED {
                            log_failure!("[prepare_audio][guest] {bv_id}: {error}");
                        }
                        return Err(error);
                    }
                }
            }
        }) }.await;
        let info = match resolved {
            Err(error) if audio_id.is_none() && environment_failure(&error) => {
                let cached = dependencies
                    .offline_cached_file(&bv_id, cache_cid, quality, scope)
                    .ok_or(error)?;
                return cached_response(state, cached, job_id, is_authenticated.then_some(auth_generation), dependencies).await;
            }
            other => other?,
        };

        if info.muxed_preview {
            eprintln!(
                "[prepare_audio] {bv_id}: no DASH audio for guest (fresh upload?), using muxed durl stream"
            );
        }

        if !state.resolver.is_current(job_id)
            || (is_authenticated && state.account.generation() != auth_generation)
        {
            return Err(AUDIO_RESOLUTION_CANCELLED.to_owned());
        }

        let upstream_url = reqwest::Url::parse(&info.audio_url).map_err(|error| {
            format!("{} returned an invalid audio URL: {error}", source.as_str())
        })?;
        let validation = validate_cdn_url(&upstream_url);
        #[cfg(debug_assertions)]
        eprintln!(
            "[stream-diag] validate host={} result={:?}",
            upstream_url.host_str().unwrap_or("?"), validation
        );
        validation?;
        let upstream_host = upstream_url.host_str().unwrap_or("?").to_owned();

        let token = Uuid::new_v4().simple().to_string();
        let now = Instant::now();
        #[cfg(test)]
        dependencies.before_streams_lock().await;
        let _auth_guard = if is_authenticated {
            Some(
                state
                    .account
                    .lock_generation(auth_generation)
                    .await
                    .ok_or_else(|| AUDIO_RESOLUTION_CANCELLED.to_owned())?,
            )
        } else {
            None
        };
        let mut streams = state.proxy.streams.write().await;
        if !state.resolver.is_current(job_id) {
            return Err(AUDIO_RESOLUTION_CANCELLED.to_owned());
        }
        streams.retain(|_, stream| stream.expires_at > now);
        streams.insert(
            token.clone(),
            StreamEntry {
                source: StreamLocation::Remote(upstream_url),
                auth_generation: is_authenticated.then_some(auth_generation),
                measured_lufs: info.measured_lufs,
                expires_at: now + STREAM_SESSION_TTL,
            },
        );
        drop(streams);

        if let Some(audio_id) = info.audio_id {
            if _auth_guard.is_some() {
                state.resolver.run_if_current(job_id, || {
                    // 已持有同代际账号读锁，直接核验任务并记录备忘，避免同任务重入 RwLock。
                    dependencies.remember_audio_quality(&bv_id, cache_cid, quality, audio_id, &info.available_audio_ids, &info.audio_bitrates, scope.auth_uid);
                });
            } else {
                state.account.with_generation(auth_generation, || {
                    state.resolver.run_if_current(job_id, || {
                        // 备忘写入与请求替换互斥，磁盘故障不阻断已经成功的取流。
                        dependencies.remember_audio_quality(&bv_id, cache_cid, quality, audio_id, &info.available_audio_ids, &info.audio_bitrates, scope.auth_uid);
                    });
                }).await;
            }
        }
        drop(_auth_guard);

        let thumbnail_url = info
            .thumbnail_url
            .strip_prefix("http://")
            .map(|url| format!("https://{url}"))
            .unwrap_or(info.thumbnail_url);
        eprintln!(
            "[prepare_audio] resolved {bv_id} muxed={} host={upstream_host}",
            info.muxed_preview
        );

        Ok(AudioResponse {
            measured_lufs: info.measured_lufs,
            audio_id: info.audio_id,
            available_audio_ids: info.available_audio_ids,
            audio_bitrates: info.audio_bitrates,
            is_fallback: info.is_fallback,
            audio_url: format!("{}/audio/{token}", state.proxy_base_url),
            title: info.title,
            uploader: info.uploader,
            thumbnail_url,
            duration_seconds: info.duration_seconds,
        })
    }
    .await;
    state.resolver.finish(job_id);
    result
}

#[tauri::command]
pub(crate) fn cancel_prepare_audio(state: tauri::State<'_, AppState>) {
    state.resolver.cancel_current();
}

#[cfg(debug_assertions)]
#[tauri::command]
pub(crate) async fn debug_register_local_stream(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<String, String> {
    let token = Uuid::new_v4().simple().to_string();
    state.proxy.streams.write().await.insert(
        token.clone(),
        StreamEntry {
            source: StreamLocation::Local(PathBuf::from(path)),
            auth_generation: None,
            measured_lufs: None,
            expires_at: Instant::now() + STREAM_SESSION_TTL,
        },
    );
    Ok(format!("{}/audio/{token}", state.proxy_base_url))
}

#[cfg(test)]
mod tests {
    use super::ResolveCoordinator;
    use std::sync::atomic::Ordering;

    #[test]
    fn newer_resolution_cancels_and_supersedes_the_previous_one() {
        let coordinator = ResolveCoordinator::default();
        let first = coordinator.begin();
        let second = coordinator.begin();

        assert!(first.cancellation.load(Ordering::Acquire));
        assert!(!coordinator.is_current(first.id));
        assert!(coordinator.is_current(second.id));

        coordinator.finish(first.id);
        assert!(coordinator.is_current(second.id));
        coordinator.cancel_current();
        assert!(!coordinator.is_current(second.id));
        assert!(second.cancellation.load(Ordering::Acquire));
    }

    #[test]
    fn coordinator_old_finish_after_new_begin_keeps_new_job() {
        let coordinator = std::sync::Arc::new(ResolveCoordinator::default());
        let (started, ready) = std::sync::mpsc::channel();
        let (release, proceed) = std::sync::mpsc::channel();
        let old = coordinator.clone();
        let thread = std::thread::spawn(move || {
            let job = old.begin();
            started.send(job.id).unwrap();
            proceed.recv().unwrap();
            old.finish(job.id);
        });
        let old_id = ready.recv().unwrap();
        let new = coordinator.begin();
        assert!(!coordinator.is_current(old_id));
        release.send(()).unwrap();
        thread.join().unwrap();
        assert!(coordinator.is_current(new.id));
    }

    #[test]
    fn coordinator_cancel_between_current_checks_invalidates_job() {
        let coordinator = std::sync::Arc::new(ResolveCoordinator::default());
        let job = coordinator.begin();
        let (release, proceed) = std::sync::mpsc::channel();
        let worker = coordinator.clone();
        let thread = std::thread::spawn(move || {
            proceed.recv().unwrap();
            worker.cancel_current();
        });
        assert!(coordinator.is_current(job.id));
        release.send(()).unwrap();
        thread.join().unwrap();
        assert!(!coordinator.is_current(job.id));
        assert!(job.cancellation.load(Ordering::Acquire));
    }

    #[test]
    fn coordinator_two_threads_begin_supersedes_first_job() {
        let coordinator = std::sync::Arc::new(ResolveCoordinator::default());
        let (started, ready) = std::sync::mpsc::channel();
        let (release, proceed) = std::sync::mpsc::channel();
        let first = coordinator.clone();
        let thread = std::thread::spawn(move || {
            let job = first.begin();
            started.send(job.id).unwrap();
            proceed.recv().unwrap();
            assert!(job.cancellation.load(Ordering::Acquire));
            assert!(!first.is_current(job.id));
        });
        let first_id = ready.recv().unwrap();
        let second = coordinator.clone();
        let next = std::thread::spawn(move || second.begin()).join().unwrap();
        assert_ne!(first_id, next.id);
        assert!(coordinator.is_current(next.id));
        assert!(!next.cancellation.load(Ordering::Acquire));
        release.send(()).unwrap();
        thread.join().unwrap();
    }
}

#[cfg(test)]
mod prepare_tests {
    use super::*;
    use crate::audio_cache::{AudioCacheMetadata, CachedAudio};
    use crate::{fav_import::FavoriteImportClient, ranking::RankingClient, search::SearchClient};
    use bilibili_music_core::StreamAudioInfo;
    use std::sync::atomic::Ordering;
    use std::sync::Mutex;
    use tokio::sync::oneshot;

    struct Gate(Mutex<Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>>);

    impl Gate {
        fn new() -> (Self, oneshot::Receiver<()>, oneshot::Sender<()>) {
            let (arrived, ready) = oneshot::channel();
            let (release, proceed) = oneshot::channel();
            (Self(Mutex::new(Some((arrived, proceed)))), ready, release)
        }

        async fn wait(&self) {
            let (arrived, proceed) = self.0.lock().unwrap().take().unwrap();
            arrived.send(()).unwrap();
            proceed.await.unwrap();
        }
    }

    struct FakeDependencies {
        remembered: Mutex<Vec<i64>>,
        cached: Mutex<Option<Result<Option<CachedAudio>, String>>>,
        guest_result: Mutex<Option<Result<StreamAudioInfo, String>>>,
        ytdlp_result: Mutex<Option<Result<StreamAudioInfo, String>>>,
        calls: Mutex<Vec<&'static str>>,
        guest_gate: Option<Gate>,
        streams_gate: Option<Gate>,
        ytdlp_label: &'static str,
        offline: Mutex<Option<CachedAudio>>,
    }

    impl FakeDependencies {
        fn new() -> Self {
            Self {
                remembered: Mutex::new(Vec::new()),
                cached: Mutex::new(Some(Ok(None))),
                guest_result: Mutex::new(Some(Ok(stream_info()))),
                ytdlp_result: Mutex::new(Some(Ok(stream_info()))),
                calls: Mutex::new(Vec::new()),
                offline: Mutex::new(None),
                guest_gate: None,
                streams_gate: None,
                ytdlp_label: "auto fallback",
            }
        }

        fn calls(&self) -> Vec<&'static str> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl PrepareDependencies for FakeDependencies {
        fn remember_audio_quality(
            &self,
            _bvid: &str,
            _cid: Option<u64>,
            _quality: AudioQuality,
            audio_id: i64,
            _available_audio_ids: &[i64],
            _audio_bitrates: &BTreeMap<i64, u32>,
            _auth_uid: Option<u64>,
        ) {
            self.remembered.lock().unwrap().push(audio_id);
        }

        fn lookup_cached_file(
            &self,
            bvid: &str,
            cid: Option<u64>,
            _quality: AudioQuality,
            _audio_id: Option<i64>,
            _scope: CacheScope,
        ) -> Result<Option<CachedAudio>, String> {
            assert_eq!(bvid, "BV1234567890");
            assert_eq!(cid, Some(29));
            self.calls.lock().unwrap().push("cache");
            self.cached.lock().unwrap().take().unwrap()
        }

        fn offline_cached_file(
            &self,
            _bvid: &str,
            _cid: Option<u64>,
            _quality: AudioQuality,
            _scope: CacheScope,
        ) -> Option<CachedAudio> {
            self.offline.lock().unwrap().take()
        }

        async fn guest(
            &self,
            _guest: &GuestPlayurlClient,
            bvid: &str,
            page_hint: Option<GuestPageHint>,
            _auth_cookie: Option<&str>,
            _cancellation: &AtomicBool,
        ) -> Result<StreamAudioInfo, String> {
            assert_eq!(bvid, "BV1234567890");
            let hint = page_hint.unwrap();
            assert_eq!(hint.cid, Some(17));
            assert_eq!(hint.page, Some(3));
            assert_eq!(hint.part.as_deref(), Some("分P"));
            assert_eq!(hint.duration_seconds, Some(121));
            self.calls.lock().unwrap().push("guest");
            if let Some(gate) = &self.guest_gate {
                gate.wait().await;
            }
            self.guest_result.lock().unwrap().take().unwrap()
        }

        async fn ytdlp(
            &self,
            bv_id_for_log: &str,
            resolving_bv_id: &str,
            page: Option<u32>,
            cancellation: Arc<AtomicBool>,
            label: &str,
        ) -> Result<StreamAudioInfo, String> {
            assert_eq!(bv_id_for_log, "BV1234567890");
            assert_eq!(resolving_bv_id, bv_id_for_log);
            assert_eq!(page, Some(3));
            assert_eq!(label, self.ytdlp_label);
            assert!(!cancellation.load(Ordering::Acquire));
            self.calls.lock().unwrap().push("yt-dlp");
            self.ytdlp_result.lock().unwrap().take().unwrap()
        }

        async fn before_streams_lock(&self) {
            if let Some(gate) = &self.streams_gate {
                gate.wait().await;
            }
        }
    }

    fn stream_info() -> StreamAudioInfo {
        // 仅字符串，不发起网络请求；复用白名单 fixture，不调用代理或客户端，不解析 DNS。
        let hosts: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/cdn-hosts.json")).unwrap();
        let host = hosts.iter().find(|entry| entry["allowed"] == true).unwrap()["host"]
            .as_str()
            .unwrap();
        StreamAudioInfo {
            measured_lufs: Some(-9.5),
            audio_id: Some(30280),
            available_audio_ids: vec![30280],
            audio_bitrates: [(30280, 319)].into(),
            is_fallback: false,
            audio_url: format!("https://{host}/audio.m4s"),
            title: "曲目".into(),
            uploader: "作者".into(),
            thumbnail_url: "http://127.0.0.1/cover.jpg".into(),
            duration_seconds: 120.5,
            muxed_preview: false,
        }
    }

    fn cached_audio() -> CachedAudio {
        CachedAudio {
            audio_id: 30280,
            available_audio_ids: vec![30280],
            audio_bitrates: [(30280, 319)].into(),
            key: "BV1234567890:29".into(),
            path: std::env::temp_dir().join(format!("prepare-{}.m4a", Uuid::new_v4())),
            metadata: AudioCacheMetadata {
                measured_lufs: None,
                title: "缓存曲目".into(),
                uploader: "缓存作者".into(),
                thumbnail_url: "http://127.0.0.1/cache-cover.jpg".into(),
                duration_seconds: 42,
            },
        }
    }

    fn app_state(source: StreamSource) -> Arc<AppState> {
        // 构造客户端不会发送请求；prepare 的全部 I/O 依赖均由 FakeDependencies 接管。
        let guest = Arc::new(GuestPlayurlClient::new().unwrap());
        Arc::new(AppState {
            account: crate::account::AccountService::test("http://127.0.0.1:1"),
            loudness_busy: Arc::new(AtomicBool::new(false)),
            cache_busy: Arc::new(AtomicBool::new(false)),
            proxy: ProxyState {
                client: build_proxy_client().unwrap(),
                streams: Arc::new(RwLock::new(HashMap::new())),
            },
            proxy_base_url: "http://127.0.0.1:1234".into(),
            search: SearchClient::new(
                std::env::temp_dir().join("unused-cookies.txt"),
                guest.clone(),
            )
            .unwrap(),
            ranking: RankingClient::new(guest.clone()).unwrap(),
            favorite_import: FavoriteImportClient::new(guest.clone()).unwrap(),
            home_feed: Default::default(),
            guest,
            collection_cache: Arc::new(RwLock::new(None)),
            resolver: Arc::new(ResolveCoordinator::default()),
            stream_source: Arc::new(RwLock::new(source)),
        })
    }

    async fn prepare(
        state: &AppState,
        dependencies: &FakeDependencies,
    ) -> Result<AudioResponse, String> {
        prepare_audio_with_dependencies(
            state,
            "BV1234567890".into(),
            Some(17),
            Some(29),
            Some(3),
            Some("分P".into()),
            Some(120.5),
            AudioQuality::Highest,
            None,
            Allowed {
                hires: true,
                dolby: false,
            },
            dependencies,
        )
        .await
    }

    async fn assert_remote_response(state: &AppState, response: AudioResponse) {
        assert_eq!(response.measured_lufs, Some(-9.5));
        assert_eq!(response.title, "曲目");
        assert_eq!(response.uploader, "作者");
        assert_eq!(response.thumbnail_url, "https://127.0.0.1/cover.jpg");
        assert_eq!(response.duration_seconds, 120.5);
        let token = response
            .audio_url
            .strip_prefix("http://127.0.0.1:1234/audio/")
            .unwrap();
        assert_eq!(token.len(), 32);
        let streams = state.proxy.streams.read().await;
        assert_eq!(streams.len(), 1);
        assert!(matches!(&streams[token].source, StreamLocation::Remote(url)
            if url.as_str() == stream_info().audio_url));
        assert!(streams[token].expires_at > Instant::now());
        assert!(!state.resolver.is_current(0));
    }

    async fn cache_server(
        body: &'static str,
    ) -> (
        Arc<AppState>,
        tokio::task::JoinHandle<()>,
        std::path::PathBuf,
    ) {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        crate::storage::set_test_root(root.clone());
        let dir = audio_cache::cache_dir().unwrap();
        std::fs::write(
            dir.join("index.json"),
            r#"{"version":1,"enabled":true,"maxBytes":536870912,"items":[]}"#,
        )
        .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut state = app_state(StreamSource::Guest);
        Arc::get_mut(&mut state).unwrap().proxy_base_url =
            format!("http://{}", listener.local_addr().unwrap());
        let api = axum::Router::new().route(
            "/audio/{token}",
            axum::routing::get(move || async move { body }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
        (state, server, root)
    }

    async fn cache_response(state: &AppState, response: AudioResponse) -> Result<String, String> {
        audio_cache::cache_track_audio(
            state,
            response.audio_url,
            "BV1234567890".into(),
            Some(29),
            response.audio_id,
            AudioCacheMetadata::default(),
        )
        .await
    }

    #[tokio::test]
    async fn private_stream_cannot_be_cached_by_a_later_login() {
        for local in [false, true] {
            let (state, server, root) = cache_server("audio").await;
            state.account.set_test_authenticated(1).await;
            let deps = FakeDependencies::new();
            if local {
                let mut hit = cached_audio();
                hit.audio_id = 30251;
                hit.path = root.join("playing.m4a");
                std::fs::write(&hit.path, b"audio").unwrap();
                *deps.cached.lock().unwrap() = Some(Ok(Some(hit)));
            } else {
                *deps.guest_result.lock().unwrap() = Some(Ok(StreamAudioInfo {
                    audio_id: Some(30251),
                    ..stream_info()
                }));
            }
            let old = prepare(&state, &deps).await.unwrap();
            state.account.logout().await.unwrap();
            state.account.set_test_authenticated(2).await;
            let result = cache_response(&state, old).await.unwrap();
            assert_eq!(result, "skipped");
            assert!(!audio_cache::cache_dir()
                .unwrap()
                .join(audio_cache::cache_file_name("BV1234567890:29:30251"))
                .exists());
            let deps = FakeDependencies::new();
            *deps.guest_result.lock().unwrap() = Some(Ok(StreamAudioInfo {
                audio_id: Some(30251),
                ..stream_info()
            }));
            let fresh = prepare(&state, &deps).await.unwrap();
            assert_eq!(cache_response(&state, fresh).await.unwrap(), "cached");
            server.abort();
            drop(state);
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[tokio::test]
    async fn cache_rejects_empty_html_and_json_downloads() {
        for body in ["", "  <html>error</html>", r#"{"code":-352}"#] {
            let (state, server, root) = cache_server(body).await;
            let response = prepare(&state, &FakeDependencies::new()).await.unwrap();
            let result = cache_response(&state, response).await;
            server.abort();
            assert!(result.is_err());
            let dir = audio_cache::cache_dir().unwrap();
            assert_eq!(std::fs::read_dir(dir).unwrap().count(), 1);
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[tokio::test]
    async fn desktop_playurl_gain_survives_cache_and_restart() {
        use crate::loudness::lufs_to_gain;
        let (state, server, root) = cache_server("audio").await;
        let first = prepare(&state, &FakeDependencies::new()).await.unwrap();
        let gain = lufs_to_gain(first.measured_lufs);
        assert!(gain < 1.0);
        let key = "BV1234567890:29:30280";
        let cached = cache_response(&state, first).await.unwrap();
        assert_eq!(cached, "cached");
        server.abort();
        // 模拟较早的本地补测迟到。
        crate::library::save_track_loudness(key, -18.0).unwrap();
        for player in [state, app_state(StreamSource::Guest)] {
            let dependencies = FakeDependencies::new();
            *dependencies.cached.lock().unwrap() = Some(audio_cache::lookup_cached_file(
                "BV1234567890",
                Some(29),
                AudioQuality::Highest,
                None,
                CacheScope::default(),
            ));
            let hit = prepare(&player, &dependencies).await.unwrap();
            assert_eq!(dependencies.calls(), ["cache"]);
            assert_eq!(lufs_to_gain(hit.measured_lufs), gain);
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn prepare_cache_hit_registers_local_token_without_resolving() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Auto);
            let dependencies = FakeDependencies::new();
            let cached = cached_audio();
            let path = cached.path.clone();
            *dependencies.cached.lock().unwrap() = Some(Ok(Some(cached)));
            let response = prepare(&state, &dependencies).await.unwrap();
            assert_eq!(dependencies.calls(), ["cache"]);
            assert_eq!(response.title, "缓存曲目");
            assert_eq!(response.uploader, "缓存作者");
            assert_eq!(response.thumbnail_url, "http://127.0.0.1/cache-cover.jpg");
            assert_eq!(response.duration_seconds, 42.0);
            let token = response
                .audio_url
                .strip_prefix("http://127.0.0.1:1234/audio/")
                .unwrap();
            assert_eq!(token.len(), 32);
            let streams = state.proxy.streams.read().await;
            assert_eq!(streams.len(), 1);
            assert!(
                matches!(&streams[token].source, StreamLocation::Local(value) if value == &path)
            );
            assert!(!state.resolver.is_current(0));
        });
    }

    #[test]
    fn prepare_records_actual_audio_only_for_active_remote_result() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Guest);
            let dependencies = FakeDependencies::new();
            let response = prepare(&state, &dependencies).await.unwrap();
            assert_eq!(response.audio_id, Some(30280));
            assert_eq!(*dependencies.remembered.lock().unwrap(), [30280]);
            for replace in [false, true] {
                let state = app_state(StreamSource::Guest);
                let mut dependencies = FakeDependencies::new();
                let (gate, ready, release) = Gate::new();
                dependencies.guest_gate = Some(gate);
                let dependencies = Arc::new(dependencies);
                let worker_state = state.clone();
                let worker_dependencies = dependencies.clone();
                let task = tauri::async_runtime::spawn(async move {
                    prepare(&worker_state, &worker_dependencies).await
                });
                ready.await.unwrap();
                if replace {
                    state.resolver.begin();
                } else {
                    state.resolver.cancel_current();
                }
                release.send(()).unwrap();
                assert_eq!(
                    task.await.unwrap().err().unwrap(),
                    AUDIO_RESOLUTION_CANCELLED
                );
                assert!(dependencies.remembered.lock().unwrap().is_empty());
            }
        });
    }

    #[tokio::test]
    async fn logout_during_prepare_discards_late_quality_memo() {
        let state = app_state(StreamSource::Guest);
        crate::storage::set_test_root(std::env::temp_dir().join(Uuid::new_v4().to_string()));
        let mut dependencies = FakeDependencies::new();
        let (gate, ready, release) = Gate::new();
        dependencies.guest_gate = Some(gate);
        let (response, _) = tokio::join!(prepare(&state, &dependencies), async {
            ready.await.unwrap();
            state.account.logout().await.unwrap();
            release.send(()).unwrap();
        });
        assert_eq!(response.unwrap().available_audio_ids, [30280]);
        assert!(dependencies.remembered.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn guest_rejects_private_and_unknown_audio_ids_before_cache_lookup() {
        let state = app_state(StreamSource::Auto);
        let dependencies = FakeDependencies::new();
        for id in [30250, 30251, 99999] {
            let result = prepare_audio_with_dependencies(
                &state,
                "BV1234567890".into(),
                None,
                None,
                None,
                None,
                None,
                AudioQuality::Highest,
                Some(id),
                Allowed {
                    hires: true,
                    dolby: true,
                },
                &dependencies,
            )
            .await;
            assert_eq!(result.err().as_deref(), Some("invalid audio track ID"));
        }
        assert!(dependencies.calls().is_empty());
        *dependencies.guest_result.lock().unwrap() =
            Some(Err(crate::guest_playurl::PLAYURL_RESTRICTED.into()));
        assert_eq!(
            prepare(&state, &dependencies).await.err().as_deref(),
            Some(crate::guest_playurl::PLAYURL_RESTRICTED)
        );
        assert_eq!(dependencies.calls(), ["cache", "guest"]);
    }

    // 断网时能放的缓存照常播放；视频本身的问题仍要报出来。
    #[tokio::test]
    async fn offline_cache_is_used_only_when_the_network_is_the_problem() {
        let state = app_state(StreamSource::Guest);
        for (error, served) in [
            ("Bilibili playurl request failed: offline", true),
            ("Bilibili view returned HTTP 503 Service Unavailable", true),
            ("Bilibili playurl returned HTTP 429 Too Many Requests", true),
            ("invalid Bilibili playurl response", true),
            ("Bilibili rejected the refreshed WBI signature", true),
            ("audio URL probe returned HTTP 503", false),
            (AUDIO_RESOLUTION_CANCELLED, false),
            ("Bilibili view failed with code -404: gone", false),
        ] {
            let dependencies = FakeDependencies::new();
            *dependencies.guest_result.lock().unwrap() = Some(Err(error.into()));
            *dependencies.offline.lock().unwrap() = Some(cached_audio());
            let result = prepare(&state, &dependencies).await;
            assert_eq!(dependencies.calls(), ["cache", "guest"]);
            match result {
                Ok(response) => {
                    assert!(served);
                    assert_eq!(response.audio_id, Some(30280));
                    assert_eq!(response.audio_bitrates[&30280], 319);
                }
                Err(message) => assert_eq!((served, message.as_str()), (false, error)),
            }
        }
    }

    #[tokio::test]
    async fn offline_cache_recognizes_ytdlp_network_errors_only() {
        let state = app_state(StreamSource::Auto);
        for (details, hit) in [
            ("Network is unreachable", true),
            ("video unavailable", false),
        ] {
            let deps = FakeDependencies::new();
            *deps.guest_result.lock().unwrap() =
                Some(Err("Bilibili view request failed: offline".into()));
            *deps.ytdlp_result.lock().unwrap() = Some(Err(AudioError::YtDlpFailed {
                code: Some(1),
                details: details.into(),
            }
            .to_string()));
            *deps.offline.lock().unwrap() = Some(cached_audio());
            assert_eq!(prepare(&state, &deps).await.is_ok(), hit);
            assert_eq!(deps.calls(), ["cache", "guest", "yt-dlp"]);
        }
    }

    #[test]
    fn memo_write_guard_rejects_cancelled_and_superseded_jobs() {
        let coordinator = ResolveCoordinator::default();
        let first = coordinator.begin();
        let second = coordinator.begin();
        let mut written = Vec::new();
        coordinator.run_if_current(first.id, || written.push(first.id));
        coordinator.run_if_current(second.id, || written.push(second.id));
        coordinator.cancel_current();
        coordinator.run_if_current(second.id, || written.push(second.id));
        assert_eq!(written, [second.id]);
    }

    #[test]
    fn prepare_corrupt_cache_lookup_falls_back_to_resolution() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Guest);
            let dependencies = FakeDependencies::new();
            *dependencies.cached.lock().unwrap() = Some(Err("corrupt cache entry".into()));
            let response = prepare(&state, &dependencies).await.unwrap();
            assert_eq!(dependencies.calls(), ["cache", "guest"]);
            assert_remote_response(&state, response).await;
        });
    }

    #[test]
    fn prepare_guest_success_registers_remote_token() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Guest);
            let dependencies = FakeDependencies::new();
            let response = prepare(&state, &dependencies).await.unwrap();
            assert_eq!(dependencies.calls(), ["cache", "guest"]);
            assert_remote_response(&state, response).await;
        });
    }

    #[test]
    fn prepare_guest_failure_returns_error_without_fallback() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Guest);
            let dependencies = FakeDependencies::new();
            *dependencies.guest_result.lock().unwrap() = Some(Err("guest failed".into()));
            assert_eq!(
                prepare(&state, &dependencies).await.err().unwrap(),
                "guest failed"
            );
            assert_eq!(dependencies.calls(), ["cache", "guest"]);
            assert!(state.proxy.streams.read().await.is_empty());
            assert!(!state.resolver.is_current(0));
        });
    }

    #[test]
    fn prepare_auto_guest_failure_falls_back_to_ytdlp() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Auto);
            let dependencies = FakeDependencies::new();
            *dependencies.guest_result.lock().unwrap() = Some(Err("guest failed".into()));
            let response = prepare(&state, &dependencies).await.unwrap();
            assert_eq!(dependencies.calls(), ["cache", "guest", "yt-dlp"]);
            assert_remote_response(&state, response).await;
        });
    }

    #[test]
    fn api_outages_do_not_turn_into_ytdlp_business_errors() {
        tauri::async_runtime::block_on(async {
            for reason in [
                "Bilibili homepage returned HTTP 412 while issuing guest buvid",
                "Bilibili SPI returned HTTP 412 while issuing buvid",
                "Bilibili view returned HTTP 503 Service Unavailable",
                "Bilibili playurl returned HTTP 429 Too Many Requests",
                "invalid WBI key response: empty",
                "Bilibili rejected the refreshed WBI signature: code -403",
            ] {
                let state = app_state(StreamSource::Auto);
                let dependencies = FakeDependencies::new();
                *dependencies.guest_result.lock().unwrap() = Some(Err(reason.into()));
                assert_eq!(
                    prepare(&state, &dependencies).await.err().as_deref(),
                    Some(reason)
                );
                assert_eq!(dependencies.calls(), ["cache", "guest"]);
            }
        });
    }

    #[test]
    fn unusable_ytdlp_keeps_the_guest_environment_failure() {
        tauri::async_runtime::block_on(async {
            let network = "Bilibili view request failed: connection closed";
            let gone = "Bilibili view failed with code -404: 啥都木有";
            let broken = "failed to start yt-dlp: access denied";
            let answered = "yt-dlp failed with exit code Some(1): video unavailable";
            for (guest, ytdlp, expected) in [
                (network, broken, network),
                (network, answered, answered),
                (gone, answered, gone),
                (gone, broken, broken),
                (
                    network,
                    AUDIO_RESOLUTION_CANCELLED,
                    AUDIO_RESOLUTION_CANCELLED,
                ),
            ] {
                let state = app_state(StreamSource::Auto);
                let dependencies = FakeDependencies::new();
                *dependencies.guest_result.lock().unwrap() = Some(Err(guest.into()));
                *dependencies.ytdlp_result.lock().unwrap() = Some(Err(ytdlp.into()));
                assert_eq!(
                    prepare(&state, &dependencies).await.err().as_deref(),
                    Some(expected)
                );
            }
        });
    }

    #[test]
    fn guest_voucher_falls_back_only_in_auto_and_stays_the_reported_reason() {
        use crate::guest_playurl::GUEST_VOUCHER;
        tauri::async_runtime::block_on(async {
            let run = |source, ytdlp: Option<String>| async move {
                let state = app_state(source);
                let dependencies = FakeDependencies::new();
                *dependencies.guest_result.lock().unwrap() = Some(Err(GUEST_VOUCHER.into()));
                if let Some(error) = ytdlp {
                    *dependencies.ytdlp_result.lock().unwrap() = Some(Err(error));
                }
                let result = prepare(&state, &dependencies).await.map(|_| ());
                (result, dependencies.calls())
            };
            assert_eq!(
                run(StreamSource::Auto, None).await,
                (Ok(()), vec!["cache", "guest", "yt-dlp"])
            );
            let missing = AudioError::YtDlpNotFound.to_string();
            assert_eq!(
                run(StreamSource::Auto, Some(missing)).await,
                (Err(GUEST_VOUCHER.into()), vec!["cache", "guest", "yt-dlp"])
            );
            assert_eq!(
                run(StreamSource::Guest, None).await,
                (Err(GUEST_VOUCHER.into()), vec!["cache", "guest"])
            );
        });
    }

    #[test]
    fn prepare_auto_cancelled_guest_error_does_not_fallback() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Auto);
            let dependencies = FakeDependencies::new();
            *dependencies.guest_result.lock().unwrap() =
                Some(Err(AUDIO_RESOLUTION_CANCELLED.into()));
            assert_eq!(
                prepare(&state, &dependencies).await.err().unwrap(),
                AUDIO_RESOLUTION_CANCELLED
            );
            assert_eq!(dependencies.calls(), ["cache", "guest"]);
            assert!(state.proxy.streams.read().await.is_empty());
            assert!(!state.resolver.is_current(0));
        });
    }

    async fn guest_failure_after_job_change(supersede: bool) {
        let state = app_state(StreamSource::Auto);
        let mut dependencies = FakeDependencies::new();
        *dependencies.guest_result.lock().unwrap() = Some(Err("guest failed".into()));
        let (gate, ready, release) = Gate::new();
        dependencies.guest_gate = Some(gate);
        let dependencies = Arc::new(dependencies);
        let worker_state = state.clone();
        let worker_dependencies = dependencies.clone();
        let task = tauri::async_runtime::spawn(async move {
            prepare(&worker_state, &worker_dependencies).await
        });
        ready.await.unwrap();
        assert!(state.resolver.is_current(0));
        let new_job = if supersede {
            Some(state.resolver.begin())
        } else {
            state.resolver.cancel_current();
            None
        };
        release.send(()).unwrap();
        assert_eq!(
            task.await.unwrap().err().unwrap(),
            AUDIO_RESOLUTION_CANCELLED
        );
        assert_eq!(dependencies.calls(), ["cache", "guest"]);
        assert!(state.proxy.streams.read().await.is_empty());
        assert!(!state.resolver.is_current(0));
        if let Some(job) = new_job {
            assert!(state.resolver.is_current(job.id));
        }
    }

    #[test]
    fn prepare_auto_cancelled_job_does_not_fallback() {
        tauri::async_runtime::block_on(guest_failure_after_job_change(false));
    }

    #[test]
    fn prepare_auto_superseded_job_does_not_fallback() {
        tauri::async_runtime::block_on(guest_failure_after_job_change(true));
    }

    #[test]
    fn prepare_rejected_cdn_does_not_register_token() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Guest);
            let dependencies = FakeDependencies::new();
            let mut info = stream_info();
            info.audio_url = "http://127.0.0.1/audio.m4s".into();
            *dependencies.guest_result.lock().unwrap() = Some(Ok(info));
            assert_eq!(
                prepare(&state, &dependencies).await.err().unwrap(),
                "audio CDN host is not allowed: 127.0.0.1"
            );
            assert_eq!(dependencies.calls(), ["cache", "guest"]);
            assert!(state.proxy.streams.read().await.is_empty());
            assert!(!state.resolver.is_current(0));
        });
    }

    async fn replacement_between_registration_checks(cached: bool) {
        let state = app_state(StreamSource::Guest);
        let mut dependencies = FakeDependencies::new();
        if cached {
            *dependencies.cached.lock().unwrap() = Some(Ok(Some(cached_audio())));
        }
        let (gate, ready, release) = Gate::new();
        dependencies.streams_gate = Some(gate);
        let dependencies = Arc::new(dependencies);
        let streams = state.proxy.streams.write().await;
        let worker_state = state.clone();
        let worker_dependencies = dependencies.clone();
        let task = tauri::async_runtime::spawn(async move {
            prepare(&worker_state, &worker_dependencies).await
        });
        // 钩子到达证明第一遍核验已通过；持有 streams 写锁，直到新 job 替换旧 job。
        ready.await.unwrap();
        assert!(state.resolver.is_current(0));
        let new_job = state.resolver.begin();
        release.send(()).unwrap();
        drop(streams);
        assert_eq!(
            task.await.unwrap().err().unwrap(),
            AUDIO_RESOLUTION_CANCELLED
        );
        assert!(state.proxy.streams.read().await.is_empty());
        assert!(state.resolver.is_current(new_job.id));
        assert_eq!(
            dependencies.calls(),
            if cached {
                vec!["cache"]
            } else {
                vec!["cache", "guest"]
            }
        );
    }

    #[test]
    fn prepare_cached_job_replaced_between_checks_does_not_register_token() {
        tauri::async_runtime::block_on(replacement_between_registration_checks(true));
    }

    #[test]
    fn prepare_remote_job_replaced_between_checks_does_not_register_token() {
        tauri::async_runtime::block_on(replacement_between_registration_checks(false));
    }

    #[test]
    fn prepare_old_finish_after_guest_success_keeps_new_job() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Guest);
            let mut dependencies = FakeDependencies::new();
            let (gate, ready, release) = Gate::new();
            dependencies.guest_gate = Some(gate);
            let worker_state = state.clone();
            let task =
                tauri::async_runtime::spawn(
                    async move { prepare(&worker_state, &dependencies).await },
                );
            ready.await.unwrap();
            assert!(state.resolver.is_current(0));
            let new_job = state.resolver.begin();
            release.send(()).unwrap();
            assert_eq!(
                task.await.unwrap().err().unwrap(),
                AUDIO_RESOLUTION_CANCELLED
            );
            assert!(state.resolver.is_current(new_job.id));
            assert!(!new_job.cancellation.load(Ordering::Acquire));
            assert!(state.proxy.streams.read().await.is_empty());
        });
    }

    async fn stale_authenticated_prepare(
        cached: bool,
        pause_at_streams: bool,
        switch_account: bool,
    ) {
        let temp_root = std::env::temp_dir().join(format!("bili-resolve-auth-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&temp_root).unwrap();
        crate::storage::set_test_root(temp_root.clone());

        let state = app_state(StreamSource::Auto);
        state.account.set_test_authenticated(1001).await;

        let mut dependencies = FakeDependencies::new();
        let mut hires_info = stream_info();
        hires_info.audio_id = Some(30251);
        hires_info.available_audio_ids = vec![30251, 30280];
        *dependencies.guest_result.lock().unwrap() = Some(Ok(hires_info));
        if cached {
            let mut item = cached_audio();
            item.audio_id = 30251;
            item.available_audio_ids = vec![30251, 30280];
            item.path = temp_root.join("cached_30251.m4a");
            std::fs::write(&item.path, b"synthetic-hires-bytes").unwrap();
            *dependencies.cached.lock().unwrap() = Some(Ok(Some(item)));
        }

        let (gate, ready, release) = Gate::new();
        if pause_at_streams {
            dependencies.streams_gate = Some(gate);
        } else {
            dependencies.guest_gate = Some(gate);
        }
        let dependencies = Arc::new(dependencies);
        let worker_state = state.clone();
        let worker_dependencies = dependencies.clone();
        let task = tauri::async_runtime::spawn(async move {
            prepare(&worker_state, &worker_dependencies).await
        });

        ready.await.unwrap();
        if switch_account {
            state.account.set_test_authenticated(2002).await;
        } else {
            state.account.logout().await.unwrap();
        }
        release.send(()).unwrap();

        assert_eq!(
            task.await.unwrap().err().unwrap(),
            AUDIO_RESOLUTION_CANCELLED
        );
        assert!(state.proxy.streams.read().await.is_empty());
        assert!(dependencies.remembered.lock().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn stale_authenticated_remote_prepare_after_logout_or_switch_registers_no_stream() {
        tauri::async_runtime::block_on(async {
            for (pause_at_streams, switch_account) in
                [(false, false), (false, true), (true, false), (true, true)]
            {
                stale_authenticated_prepare(false, pause_at_streams, switch_account).await;
            }
        });
    }

    #[test]
    fn stale_authenticated_cache_hit_after_logout_or_switch_registers_no_stream() {
        tauri::async_runtime::block_on(async {
            for switch_account in [false, true] {
                stale_authenticated_prepare(true, true, switch_account).await;
            }
        });
    }

    #[test]
    fn guest_prepare_survives_login_mid_flight() {
        tauri::async_runtime::block_on(async {
            let state = app_state(StreamSource::Guest);
            let mut dependencies = FakeDependencies::new();
            let (gate, ready, release) = Gate::new();
            dependencies.guest_gate = Some(gate);
            let dependencies = Arc::new(dependencies);
            let worker_state = state.clone();
            let worker_dependencies = dependencies.clone();
            let task = tauri::async_runtime::spawn(async move {
                prepare(&worker_state, &worker_dependencies).await
            });

            ready.await.unwrap();
            state.account.set_test_authenticated(3003).await;
            release.send(()).unwrap();

            let response = task.await.unwrap().unwrap();
            assert_eq!(response.audio_id, Some(30280));
            assert_eq!(state.proxy.streams.read().await.len(), 1);
        });
    }

    #[test]
    fn active_cached_hires_playback_and_seeking_survive_logout_cache_cleanup() {
        use axum::body::Body;
        use axum::extract::{Path as AxumPath, State as AxumState};
        use axum::http::{header, Method, Request, StatusCode};

        tauri::async_runtime::block_on(async {
            let temp_root =
                std::env::temp_dir().join(format!("bili-hires-logout-seek-{}", Uuid::new_v4()));
            let cache_dir = temp_root.join("cache").join("audio");
            std::fs::create_dir_all(&cache_dir).unwrap();
            crate::storage::set_test_root(temp_root.clone());

            let hires_bytes: Vec<u8> = (0..(200 * 1024))
                .map(|index| ((index * 31 + 7) % 251) as u8)
                .collect();
            let hires_key = "BV1234567890:29:30251";
            let public_key = "BV1234567890:29:30280";
            let hires_file = crate::audio_cache::cache_file_name(hires_key);
            let public_file = crate::audio_cache::cache_file_name(public_key);
            let hires_path = cache_dir.join(&hires_file);
            let public_path = cache_dir.join(&public_file);
            std::fs::write(&hires_path, &hires_bytes).unwrap();
            std::fs::write(&public_path, b"public-aac-audio").unwrap();

            let index_json = serde_json::json!({
                "version": 1,
                "enabled": true,
                "maxBytes": 1073741824_u64,
                "items": [
                    {
                        "key": hires_key,
                        "fileName": hires_file,
                        "bytes": hires_bytes.len(),
                        "lastAccessAt": 1,
                        "title": "无损曲目",
                        "uploader": "测试作者",
                        "thumbnailUrl": "",
                        "durationSeconds": 180,
                        "accountScoped": true
                    },
                    {
                        "key": public_key,
                        "fileName": public_file,
                        "bytes": 16,
                        "lastAccessAt": 1,
                        "title": "公共曲目",
                        "uploader": "测试作者",
                        "thumbnailUrl": "",
                        "durationSeconds": 180,
                        "accountScoped": false
                    }
                ],
                "accountMemoUid": 1001,
                "accountQualityMemos": {
                    "BV1234567890:29:hires": {
                        "audioId": 30251,
                        "recordedAt": 1700000000000_u64,
                        "availableAudioIds": [30251, 30280]
                    }
                }
            });
            std::fs::write(
                cache_dir.join("index.json"),
                serde_json::to_vec(&index_json).unwrap(),
            )
            .unwrap();

            let state = app_state(StreamSource::Guest);
            state.account.set_test_authenticated(1001).await;
            let dependencies = FakeDependencies::new();
            *dependencies.cached.lock().unwrap() = Some(Ok(Some(CachedAudio {
                audio_id: 30251,
                available_audio_ids: vec![30251, 30280],
                audio_bitrates: Default::default(),
                key: "BV1234567890:29:30251".into(),
                path: hires_path.clone(),
                metadata: AudioCacheMetadata {
                    measured_lufs: None,
                    title: "无损曲目".into(),
                    uploader: "测试作者".into(),
                    thumbnail_url: String::new(),
                    duration_seconds: 180,
                },
            })));

            let response = prepare_audio_with_dependencies(
                &state,
                "BV1234567890".into(),
                Some(29),
                Some(29),
                Some(1),
                None,
                Some(180.0),
                AudioQuality::HiRes,
                None,
                Allowed {
                    hires: true,
                    dolby: false,
                },
                &dependencies,
            )
            .await
            .unwrap();
            assert_eq!(response.audio_id, Some(30251));
            let token = response
                .audio_url
                .strip_prefix("http://127.0.0.1:1234/audio/")
                .unwrap()
                .to_owned();
            assert!(matches!(
                state
                    .proxy
                    .streams
                    .read()
                    .await
                    .get(&token)
                    .map(|e| &e.source),
                Some(StreamLocation::DetachedLocal { .. })
            ));

            // 退出登录清理私有 Hi-Res 缓存与账号备忘，同时保留公共 AAC 缓存。
            let logout_view = state.account.logout().await.unwrap();
            assert_eq!(logout_view.status, crate::account::AccountAuthStatus::Guest);
            assert!(!hires_path.exists());
            assert!(public_path.exists());

            // 退出后，正在播放的缓存 Hi-Res 流仍支持 HEAD、整段读取、前进/后退拖动及并发 Range 请求。
            let fetch = |method: Method, range: Option<&str>| {
                let proxy = state.proxy.clone();
                let token = token.clone();
                let range = range.map(str::to_owned);
                async move {
                    let mut builder = Request::builder().method(method).uri("/audio");
                    if let Some(range) = range {
                        builder = builder.header(header::RANGE, range);
                    }
                    let res = crate::proxy::proxy_audio(
                        AxumState(proxy),
                        AxumPath(token),
                        builder.body(Body::empty()).unwrap(),
                    )
                    .await;
                    let status = res.status();
                    let headers = res.headers().clone();
                    let body = axum::body::to_bytes(res.into_body(), usize::MAX)
                        .await
                        .unwrap()
                        .to_vec();
                    (status, headers, body)
                }
            };

            let (head_status, head_headers, head_body) = fetch(Method::HEAD, None).await;
            assert_eq!(head_status, StatusCode::OK);
            assert_eq!(
                head_headers[header::CONTENT_LENGTH],
                hires_bytes.len().to_string()
            );
            assert!(head_body.is_empty());

            let (full_status, _, full_body) = fetch(Method::GET, None).await;
            assert_eq!(full_status, StatusCode::OK);
            assert_eq!(full_body, hires_bytes);

            let ((fwd_status, fwd_headers, fwd_body), (back_status, back_headers, back_body)) = tokio::join!(
                fetch(Method::GET, Some("bytes=131072-196607")),
                fetch(Method::GET, Some("bytes=1024-8191")),
            );
            assert_eq!(fwd_status, StatusCode::PARTIAL_CONTENT);
            assert_eq!(
                fwd_headers[header::CONTENT_RANGE],
                format!("bytes 131072-196607/{}", hires_bytes.len())
            );
            assert_eq!(fwd_body, hires_bytes[131072..=196607]);

            assert_eq!(back_status, StatusCode::PARTIAL_CONTENT);
            assert_eq!(
                back_headers[header::CONTENT_RANGE],
                format!("bytes 1024-8191/{}", hires_bytes.len())
            );
            assert_eq!(back_body, hires_bytes[1024..=8191]);

            let (oob_status, _, oob_body) =
                fetch(Method::GET, Some(&format!("bytes={}-", hires_bytes.len()))).await;
            assert_eq!(oob_status, StatusCode::RANGE_NOT_SATISFIABLE);
            assert!(oob_body.is_empty());

            // 即使旧播放句柄仍在读取，原缓存文件名已可立即重新写入（Windows 下无占用冲突）。
            std::fs::write(&hires_path, b"replacement-after-relogin").unwrap();
            let (still_old_status, _, still_old_body) =
                fetch(Method::GET, Some("bytes=0-31")).await;
            assert_eq!(still_old_status, StatusCode::PARTIAL_CONTENT);
            assert_eq!(still_old_body, hires_bytes[0..=31]);

            state.proxy.streams.write().await.clear();
            let _ = std::fs::remove_dir_all(&temp_root);
        });
    }
}
