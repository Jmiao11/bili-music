use crate::guest_playurl::{is_valid_bvid, DurlStream, PLAYURL_RESTRICTED};
use crate::proxy::{ProxyState, StreamEntry, StreamLocation, STREAM_SESSION_TTL};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::BTreeSet;
use std::time::Instant;
use tokio::sync::watch;
use uuid::Uuid;

const CANCELLED: &str = "video resolution was cancelled";
const UNSUPPORTED: &str = "这台设备播放不了";
const UNAVAILABLE: &str = "这个视频暂时没有提供";

#[derive(Serialize)]
struct VideoQualityOption {
    id: u8,
    label: String,
    available: bool,
    reason: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoResponse {
    video_url: String,
    quality_id: u8,
    qualities: Vec<VideoQualityOption>,
    muxed: bool,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Ord, PartialOrd)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Codec {
    Avc,
    Hevc,
    Av1,
}

#[derive(Deserialize)]
struct Track {
    id: u8,
    codecid: Option<u8>,
    codecs: Option<String>,
    #[serde(flatten)]
    urls: DurlStream,
}

impl Codec {
    fn from_stream(id: Option<u8>, name: Option<&str>) -> Option<Self> {
        match id {
            Some(7) => Some(Self::Avc),
            Some(12) => Some(Self::Hevc),
            Some(13) => Some(Self::Av1),
            _ => match name?.split('.').next()? {
                "avc1" | "avc3" => Some(Codec::Avc),
                "hev1" | "hvc1" => Some(Codec::Hevc),
                "av01" => Some(Codec::Av1),
                _ => None,
            },
        }
    }
}

#[derive(Deserialize)]
struct Format {
    quality: u8,
    new_description: Option<String>,
}

#[derive(Deserialize)]
struct Dash {
    video: Option<Vec<Track>>,
}

#[derive(Deserialize)]
pub(crate) struct VideoData {
    quality: Option<u8>,
    video_codecid: Option<u8>,
    support_formats: Option<Vec<Format>>,
    accept_quality: Option<Vec<u8>>,
    dash: Option<Dash>,
    durl: Option<Vec<DurlStream>>,
}

fn label(id: u8) -> Option<&'static str> {
    Some(match id {
        6 => "240P",
        16 => "360P",
        32 => "480P",
        64 => "720P",
        74 => "720P 60帧",
        80 => "1080P",
        100 => "智能修复",
        112 => "1080P 高码率",
        116 => "1080P 60帧",
        120 => "4K",
        125 => "HDR",
        126 => "杜比视界",
        127 => "8K",
        _ => return None,
    })
}

struct Selection<'a> {
    candidates: Vec<(u8, &'a DurlStream)>,
    qualities: Vec<VideoQualityOption>,
    muxed: bool,
}

impl VideoData {
    fn select(
        &self,
        quality: u8,
        codecs: &[Codec],
        logged_in: bool,
    ) -> Result<Selection<'_>, String> {
        let tracks = self
            .dash
            .as_ref()
            .and_then(|dash| dash.video.as_deref())
            .unwrap_or_default();
        let formats = self.support_formats.as_deref().unwrap_or_default();
        let mut ids = BTreeSet::new();
        let mut candidates = Vec::new();
        let muxed = tracks.is_empty();
        if muxed {
            let stream = match self.durl.as_deref().unwrap_or_default() {
                [] => return Err(UNAVAILABLE.into()),
                [stream] => stream,
                _ => return Err("分段混合流无法和整首音频对齐".into()),
            };
            let id = self
                .quality
                .filter(|&id| id > 0)
                .ok_or("混合流缺少清晰度信息")?;
            if Codec::from_stream(self.video_codecid, None)
                .is_some_and(|codec| !codecs.contains(&codec))
            {
                return Err(UNSUPPORTED.into());
            }
            ids.insert(id);
            candidates.push((id, stream));
        } else {
            ids.extend(self.accept_quality.iter().flatten().copied());
            ids.extend(formats.iter().map(|format| format.quality));
            ids.extend(tracks.iter().map(|track| track.id));
            let mut playable: Vec<_> = tracks
                .iter()
                .filter_map(|track| {
                    let codec = Codec::from_stream(track.codecid, track.codecs.as_deref())?;
                    (track.id > 0
                        && codecs.contains(&codec)
                        && !track.urls.url_candidates().is_empty())
                    .then_some((track, codec))
                })
                .collect();
            playable.sort_by_key(|(track, codec)| {
                let preferred = quality == 0 && track.id <= 80 && *codec == Codec::Avc;
                (!preferred, Reverse(track.id), *codec)
            });
            candidates.extend(
                playable
                    .into_iter()
                    .map(|(track, _)| (track.id, &track.urls)),
            );
        }
        let qualities = ids
            .into_iter()
            .rev()
            .filter(|&id| id > 0)
            .map(|id| {
                let format = formats.iter().find(|format| format.quality == id);
                let label = label(id)
                    .or_else(|| format?.new_description.as_deref())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("清晰度 {id}"));
                // 仅当清晰度列表里有这一档、DASH 却没下发对应轨道时，才按身份推断。
                let reason = if candidates.iter().any(|(available, _)| *available == id) {
                    ""
                } else if tracks
                    .iter()
                    .any(|track| track.id == id && !track.urls.url_candidates().is_empty())
                {
                    UNSUPPORTED
                } else if tracks.iter().any(|track| track.id == id) {
                    UNAVAILABLE
                } else if id >= 100 {
                    "需要大会员"
                } else if !logged_in {
                    "登录后可选"
                } else {
                    UNAVAILABLE
                };
                VideoQualityOption {
                    id,
                    label,
                    available: reason.is_empty(),
                    reason,
                }
            })
            .collect();
        if quality != 0 && !muxed {
            candidates.retain(|(id, _)| *id <= quality);
        }
        if candidates.is_empty() {
            return Err(UNAVAILABLE.into());
        }
        Ok(Selection {
            candidates,
            qualities,
            muxed,
        })
    }
}

impl Selection<'_> {
    fn lower_one_tier(&mut self) {
        // 同一档可能有多个编码；只有确实能降档时才排除默认档和更高档。
        let top = self.candidates[0].0;
        if self.candidates.iter().any(|(id, _)| *id < top) {
            self.candidates.retain(|(id, _)| *id < top);
        }
    }
}

pub(crate) struct VideoState {
    proxy: ProxyState,
    changes: watch::Sender<()>,
}

impl VideoState {
    pub(crate) fn new(proxy: ProxyState) -> Self {
        Self {
            proxy,
            changes: watch::Sender::new(()),
        }
    }

    // 安卓不启动音频代理，画面就绪才开端口，换歌或释放时一起关闭。
    fn serve_video(&self, mut request: watch::Receiver<()>) -> std::io::Result<String> {
        let socket = crate::proxy::bind_browser_safe_loopback()?;
        let address = socket.local_addr()?;
        socket.set_nonblocking(true)?;
        let listener = tokio::net::TcpListener::from_std(socket)?;
        let router = axum::Router::new()
            .route(
                "/video/{token}",
                axum::routing::get(crate::proxy::proxy_video),
            )
            .with_state(self.proxy.clone());
        tokio::spawn(async move {
            let stop = async move {
                let _ = request.changed().await;
            };
            if let Err(error) = axum::serve(listener, router)
                .with_graceful_shutdown(stop)
                .await
            {
                log_failure!("local video proxy stopped: {error}");
            }
        });
        Ok(format!("http://{address}"))
    }

    // 换请求、释放和登记都持有视频表的写锁，旧请求不能在清空后补写。
    async fn reset(&self) -> watch::Receiver<()> {
        let mut streams = self.proxy.streams.write().await;
        self.changes.send_replace(());
        streams.clear();
        self.changes.subscribe()
    }

    async fn register(
        &self,
        request: &watch::Receiver<()>,
        url: reqwest::Url,
    ) -> Result<String, String> {
        let mut streams = self.proxy.streams.write().await;
        if request.has_changed().expect("video state owns sender") {
            return Err(CANCELLED.into());
        }
        let token = Uuid::new_v4().simple().to_string();
        streams.insert(
            token.clone(),
            StreamEntry {
                source: StreamLocation::Remote(url),
                auth_generation: None,
                measured_lufs: None,
                expires_at: Instant::now() + STREAM_SESSION_TTL,
            },
        );
        Ok(token)
    }
}

#[tauri::command]
pub(crate) async fn release_video(video: tauri::State<'_, VideoState>) -> Result<(), String> {
    video.reset().await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn prepare_video(
    state: tauri::State<'_, AppState>,
    video: tauri::State<'_, VideoState>,
    bv_id: String,
    cid: Option<u64>,
    quality: Option<u8>,
    codecs: Vec<Codec>,
    metered: Option<bool>,
) -> Result<VideoResponse, String> {
    let quality = quality.unwrap_or_default();
    if !is_valid_bvid(&bv_id)
        || cid.is_some_and(|id| id == 0 || id > 9_007_199_254_740_991)
        || (quality != 0 && label(quality).is_none())
        || codecs.is_empty()
    {
        return Err("无效的视频参数".into());
    }
    let request = video.reset().await;
    let mut cancelled = request.clone();
    let resolve = async {
        #[cfg(all(target_os = "android", debug_assertions))]
        if let Some(url) = debug_url(&bv_id, cid)? {
            let token = video.register(&request, url).await?;
            let base = video
                .serve_video(request.clone())
                .map_err(|e| e.to_string())?;
            return Ok(VideoResponse {
                video_url: format!("{base}/video/{token}"),
                quality_id: 64,
                qualities: vec![VideoQualityOption {
                    id: 64,
                    label: "720P".into(),
                    available: true,
                    reason: "",
                }],
                muxed: false,
            });
        }
        let (generation, auth) = state.account.active_playback_auth().await;
        let cookie = auth.as_ref().map(|auth| auth.cookie_header.as_str());
        let data = state.guest.video_data(&bv_id, cid, cookie).await?;
        let mut selection = data.select(quality, &codecs, auth.is_some())?;
        if cfg!(target_os = "android") && metered == Some(true) && quality == 0 {
            selection.lower_one_tier();
        }
        for (id, stream) in selection.candidates {
            let probe = state.guest.probe_video(stream).await;
            if probe
                .as_ref()
                .is_err_and(|error| error == PLAYURL_RESTRICTED)
            {
                return Err(PLAYURL_RESTRICTED.to_owned());
            }
            let option = selection
                .qualities
                .iter_mut()
                .find(|option| option.id == id)
                .unwrap();
            option.available = probe.is_ok();
            option.reason = if option.available { "" } else { UNAVAILABLE };
            let Ok(url) = probe else { continue };
            // 安卓上登录页返回时，原游客请求也可能仍在探测线路。
            let _guard = if auth.is_some() || cfg!(target_os = "android") {
                Some(
                    state
                        .account
                        .lock_generation(generation)
                        .await
                        .ok_or(CANCELLED)?,
                )
            } else {
                None
            };
            let token = video.register(&request, url).await?;
            let base = if cfg!(target_os = "android") {
                video
                    .serve_video(request.clone())
                    .map_err(|e| e.to_string())?
            } else {
                state.proxy_base_url.clone()
            };
            return Ok(VideoResponse {
                video_url: format!("{base}/video/{token}"),
                quality_id: id,
                qualities: selection.qualities,
                muxed: selection.muxed,
            });
        }
        Err("视频线路不可用或不是 MP4".to_owned())
    };
    tokio::select! {
        biased;
        _ = cancelled.changed() => Err(CANCELLED.into()),
        result = resolve => result,
    }
}

#[cfg(all(target_os = "android", debug_assertions))]
fn debug_url(bvid: &str, cid: Option<u64>) -> Result<Option<reqwest::Url>, String> {
    let path = bilibili_music_core::user_data_base()?.join("video-port");
    if !path.exists() {
        return Ok(None);
    }
    let port = crate::storage::read_to_string(&crate::storage::lock_storage()?, path)
        .map_err(|e| e.to_string())?;
    let port: u16 = port.trim().parse().map_err(|_| "无效的调试端口")?;
    let cid = cid.unwrap_or_default();
    let url = format!("http://127.0.0.1:{port}/video?bvid={bvid}&cid={cid}");
    Ok(Some(reqwest::Url::parse(&url).map_err(|e| e.to_string())?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn advertised_qualities_without_dash_tracks_follow_playback_identity() {
        let data: VideoData = serde_json::from_value(json!({
            "accept_quality":[112,80,64,32,16],
            "support_formats":[
                {"quality":112,"new_description":"1080P 高码率","display_desc":"1080P","superscript":"高码率","codecs":null,"can_watch_qn_reason":0,"limit_watch_reason":0},
                {"quality":80,"new_description":"1080P"},
                {"quality":64,"new_description":"720P"},
                {"quality":32,"new_description":"480P"},
                {"quality":16,"new_description":"360P"}
            ],
            "dash":{"video":[
                {"id":32,"codecid":7,"baseUrl":"480-avc"},
                {"id":32,"codecid":12,"baseUrl":"480-hevc"},
                {"id":32,"codecid":13,"baseUrl":"480-av1"},
                {"id":16,"codecid":7,"baseUrl":"360-avc"},
                {"id":16,"codecid":12,"baseUrl":"360-hevc"},
                {"id":16,"codecid":13,"baseUrl":"360-av1"}
            ]}
        })).unwrap();
        for (logged_in, reason) in [(false, "登录后可选"), (true, UNAVAILABLE)] {
            let selection = data.select(80, &[Codec::Avc], logged_in).unwrap();
            assert_eq!(selection.candidates[0].0, 32);
            assert_eq!(
                selection
                    .qualities
                    .iter()
                    .map(|q| (q.id, q.available, q.reason))
                    .collect::<Vec<_>>(),
                [
                    (112, false, "需要大会员"),
                    (80, false, reason),
                    (64, false, reason),
                    (32, true, ""),
                    (16, true, "")
                ]
            );
        }
    }

    #[test]
    fn auto_prefers_avc_and_manual_uses_the_nearest_decodable_quality() {
        let data: VideoData = serde_json::from_value(json!({
            "support_formats": [{"quality":120,"new_description":"4K"}],
            "accept_quality":[116,112,80,74,64,32],
            "dash":{"video":[
                {"id":116,"codecid":7,"baseUrl":"high"},
                {"id":80,"codecs":"hev1.1","base_url":"hevc"},
                {"id":64,"codecid":13,"baseUrl":"av1"},
                {"id":64,"codecs":"avc1.4","baseUrl":"avc"},
                {"id":32,"codecid":7,"baseUrl":"low"}
            ]}
        }))
        .unwrap();
        let codecs = [Codec::Hevc, Codec::Av1, Codec::Avc];
        let auto = data.select(0, &codecs, false).unwrap();
        assert_eq!(auto.candidates[0].1.url_candidates(), ["avc"]);
        assert_eq!(
            data.select(112, &codecs, false).unwrap().candidates[0].0,
            80
        );
        assert_eq!(
            data.select(80, &[Codec::Avc], false).unwrap().candidates[0].0,
            64
        );
        let guest = data.select(0, &[Codec::Avc], false).unwrap();
        assert_eq!(
            guest
                .qualities
                .iter()
                .map(|q| (q.id, q.reason))
                .collect::<Vec<_>>(),
            [
                (120, "需要大会员"),
                (116, ""),
                (112, "需要大会员"),
                (80, UNSUPPORTED),
                (74, "登录后可选"),
                (64, ""),
                (32, "")
            ]
        );
        assert_eq!(
            data.select(0, &codecs, true).unwrap().qualities[2].reason,
            "需要大会员"
        );
        assert!(data.select(16, &codecs, false).is_err());
    }

    #[test]
    fn metered_auto_drops_one_available_tier_but_keeps_the_menu() {
        let data: VideoData = serde_json::from_value(json!({
            "dash":{"video":[
                {"id":112,"codecid":7,"baseUrl":"high"},
                {"id":80,"codecid":7,"baseUrl":"full"},
                {"id":80,"codecid":12,"baseUrl":"full-hevc"},
                {"id":32,"codecid":7,"baseUrl":"low"}
            ]}
        }))
        .unwrap();
        let mut selected = data.select(0, &[Codec::Hevc, Codec::Avc], false).unwrap();
        assert_eq!(selected.candidates[0].0, 80);
        selected.lower_one_tier();
        assert_eq!(selected.candidates[0].0, 32);
        assert!(selected.qualities.iter().all(|option| option.available));
        let mut single = data.select(0, &[Codec::Hevc], false).unwrap();
        single.lower_one_tier();
        assert_eq!(single.candidates[0].0, 80);
    }

    #[tokio::test]
    async fn mobile_proxy_only_accepts_video_on_loopback_until_release() {
        let client = crate::http::client_builder().no_proxy().build().unwrap();
        let state = VideoState::new(ProxyState {
            client: client.clone(),
            streams: Default::default(),
        });
        let request = state.reset().await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let upstream = tokio::spawn(async {
            let router = axum::Router::new().route("/", axum::routing::get(|| async { "frame" }));
            axum::serve(listener, router).await.unwrap();
        });
        let token = state
            .register(&request, url.parse().unwrap())
            .await
            .unwrap();
        let base = state.serve_video(request).unwrap();
        let address = base.strip_prefix("http://").unwrap();
        assert!(address.starts_with("127.0.0.1:"));
        for path in [format!("audio/{token}"), "video/missing".into()] {
            let reply = client.get(format!("{base}/{path}")).send().await.unwrap();
            assert_eq!(reply.status(), 404);
        }
        let reply = client
            .get(format!("{base}/video/{token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(reply.headers()["content-type"], "video/mp4");
        assert_eq!(reply.text().await.unwrap(), "frame");
        state.reset().await;
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            while tokio::net::TcpStream::connect(address).await.is_ok() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        upstream.abort();
    }

    #[test]
    fn muxed_has_one_quality_and_rejects_segments() {
        let mut data: VideoData = serde_json::from_value(json!({
            "quality":32, "video_codecid":7, "accept_quality":[80,32], "durl":[{"url":"one"}]
        }))
        .unwrap();
        let selection = data.select(0, &[Codec::Avc], false).unwrap();
        assert!(selection.muxed);
        assert_eq!(selection.qualities.len(), 1);
        assert_eq!(selection.qualities[0].id, 32);
        assert_eq!(
            data.select(0, &[Codec::Av1], false).err().as_deref(),
            Some(UNSUPPORTED)
        );
        data.durl
            .as_mut()
            .unwrap()
            .push(serde_json::from_value(json!({"url":"two"})).unwrap());
        assert!(data
            .select(0, &[Codec::Avc], false)
            .err()
            .unwrap()
            .contains("分段"));
    }

    #[tokio::test]
    async fn replacement_and_release_block_late_registration() {
        let state = VideoState::new(ProxyState {
            client: reqwest::Client::new(),
            streams: Default::default(),
        });
        let url = reqwest::Url::parse("https://example.bilivideo.com/test").unwrap();
        let old = state.reset().await;
        let current = state.reset().await;
        assert!(old.has_changed().unwrap());
        assert!(state.register(&old, url.clone()).await.is_err());
        state.register(&current, url.clone()).await.unwrap();
        assert_eq!(state.proxy.streams.read().await.len(), 1);
        state.reset().await;
        assert!(current.has_changed().unwrap());
        assert!(state.register(&current, url).await.is_err());
        assert!(state.proxy.streams.read().await.is_empty());
    }

    #[test]
    fn video_contract_fixture() {
        let data: VideoData = serde_json::from_value(json!({
            "support_formats":[{"quality":112,"new_description":"1080P 高码率"}],
            "dash":{"video":[{"id":80,"codecid":7,"baseUrl":"sample"}]}
        }))
        .unwrap();
        let selected = data.select(0, &[Codec::Avc], false).unwrap();
        crate::contract_tests::assert_fixture(
            "video-response",
            &VideoResponse {
                video_url: "http://127.0.0.1:1234/video/sample".into(),
                quality_id: selected.candidates[0].0,
                qualities: selected.qualities,
                muxed: selected.muxed,
            },
        );
    }
}
