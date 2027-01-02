use crate::guest_playurl::GuestPlayurlClient;
pub(crate) use crate::search::negative_title;
use crate::search::{music_division, music_title, unsuitable_title};
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::header::{COOKIE, REFERER, USER_AGENT};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;

const RANKING_V2_MUSIC_URL: &str =
    "https://api.bilibili.com/x/web-interface/ranking/v2?rid=1003&type=all";
const NEW_MUSIC_URL: &str = "https://api.bilibili.com/x/centralization/interface/new/music";
const RELATED_URL: &str = "https://api.bilibili.com/x/web-interface/archive/related";

pub(crate) const MIN_SECONDS: u64 = 60;
pub(crate) const MAX_SECONDS: u64 = 600;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct MusicMetadata {
    pub title: String,
    pub artist: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RankingTrack {
    #[serde(skip)]
    pub(crate) owner_mid: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music_metadata: Option<MusicMetadata>,
    pub bvid: String,
    pub title: String,
    pub uploader: String,
    pub thumbnail_url: String,
    pub duration_seconds: u64,
    pub play_count: Option<u64>,
    /// 响应里带的发布时间（秒）；没有就不写，旧的首页缓存也能读。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pubdate: Option<u64>,
}

#[derive(Clone)]
pub struct RankingClient {
    client: reqwest::Client,
    guest: Arc<GuestPlayurlClient>,
    identity_gate: Arc<tokio::sync::Mutex<()>>,
}

impl RankingClient {
    pub fn new(guest: Arc<GuestPlayurlClient>) -> Result<Self, String> {
        let client = crate::http::client_builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| format!("failed to create Bilibili ranking client: {error}"))?;
        Ok(Self {
            client,
            guest,
            identity_gate: Default::default(),
        })
    }

    async fn cookie(&self) -> Result<String, String> {
        let _gate = self.identity_gate.lock().await;
        self.guest.guest_cookie_header().await
    }

    pub async fn music_ranking(&self) -> Result<Vec<RankingTrack>, String> {
        let cookie_header = self.cookie().await?;
        let data = self.fetch(RANKING_V2_MUSIC_URL, &cookie_header).await?;
        let raw: RankingV2Data =
            serde_json::from_value(data).map_err(|_| "音乐热门响应格式错误")?;
        Ok(popular_tracks(raw.list))
    }

    pub async fn new_songs(&self) -> Result<Vec<RankingTrack>, String> {
        let cookie = self.cookie().await?;
        let data = self.fetch(NEW_MUSIC_URL, &cookie).await?;
        let raw: NewMusicData = serde_json::from_value(data).map_err(|_| "新歌速递响应格式错误")?;
        Ok(raw.list.into_iter().filter_map(new_track).collect())
    }

    pub(crate) async fn related(
        &self,
        seeds: impl IntoIterator<Item = String>,
    ) -> Result<Vec<Vec<RelatedVideo>>, String> {
        let cookie = self.cookie().await?;
        let cookie = &cookie;
        related_batch(seeds, |bvid| async move {
            let data = self
                .fetch(&format!("{RELATED_URL}?bvid={bvid}"), cookie)
                .await?;
            serde_json::from_value(data).map_err(|_| "相关视频响应格式错误".into())
        })
        .await
    }

    async fn fetch(&self, url: &str, cookie: &str) -> Result<serde_json::Value, String> {
        let response = self
            .client
            .get(url)
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .header(COOKIE, cookie)
            .send()
            .await
            .map_err(|_| "首页网络请求失败")?;
        if response.status().as_u16() == 412 {
            return Err("首页请求受限".into());
        }
        let success = response.status().is_success();
        let body = response.text().await.map_err(|_| "首页响应读取失败")?;
        parse_feed_body(success, &body)
    }
}

async fn related_batch<F, Fut>(
    seeds: impl IntoIterator<Item = String>,
    fetch: F,
) -> Result<Vec<Vec<RelatedVideo>>, String>
where
    F: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<RelatedVideo>, String>>,
{
    let mut rows = Vec::new();
    for seed in seeds.into_iter().take(2) {
        rows.push(fetch(seed).await?);
    }
    Ok(rows)
}

fn parse_feed_body(success: bool, body: &str) -> Result<serde_json::Value, String> {
    let parsed = serde_json::from_str::<serde_json::Value>(body);
    if let Ok(v) = &parsed {
        let msg = v["message"].as_str().unwrap_or_default();
        if matches!(v["code"].as_i64(), Some(-412 | -352))
            || v.get("v_voucher").is_some()
            || v["data"].get("v_voucher").is_some()
            || msg.contains("验证码")
            || msg.to_ascii_lowercase().contains("captcha")
        {
            return Err("首页请求受限".into());
        }
    } else if body.contains("验证码") || body.to_ascii_lowercase().contains("captcha") {
        return Err("首页请求受限".into());
    }
    let v = parsed.map_err(|_| "首页响应格式错误")?;
    if !success || v["code"].as_i64() != Some(0) {
        return Err("首页请求失败".into());
    }
    Ok(v["data"].clone())
}

fn popular_tracks(rows: Vec<RankingV2Item>) -> Vec<RankingTrack> {
    let mut seen = std::collections::HashSet::new();
    rows.into_iter()
        .filter(|r| {
            r.has_music_evidence()
                && (MIN_SECONDS..=MAX_SECONDS).contains(&r.duration.unwrap_or(0))
                && r.is_song()
                && (r.tnamev2.as_deref() != Some("AI音乐")
                    || r.title.as_deref().is_some_and(music_title))
        })
        .filter_map(RankingTrack::from_v2)
        .filter(|r| seen.insert(r.bvid.clone()))
        .take(30)
        .collect()
}

#[derive(Deserialize)]
pub(crate) struct RelatedVideo {
    tid: Option<u32>,
    #[serde(flatten)]
    video: RankingV2Item,
}

impl RelatedVideo {
    pub(crate) fn into_track(self) -> Option<(RankingTrack, u64)> {
        self.into_candidate()
            .filter(|(track, _)| !unsuitable_title(&track.title))
    }

    pub(crate) fn into_candidate(self) -> Option<(RankingTrack, u64)> {
        let row = self.video;
        let old_music = self
            .tid
            .is_some_and(|id| music_division(id.into()) || matches!(id, 243 | 244));
        if !(old_music || row.has_music_evidence())
            || !(MIN_SECONDS..=MAX_SECONDS).contains(&row.duration.unwrap_or_default())
            || !row.is_candidate()
        {
            return None;
        }
        let mid = row.owner.as_ref()?.mid.filter(|mid| *mid > 0)?;
        crate::library::normalize_bvid(row.bvid.as_deref()?).ok()?;
        Some((RankingTrack::from_v2(row)?, mid))
    }
}

#[derive(Deserialize)]
struct NewMusicData {
    list: Vec<NewSong>,
}
#[derive(Deserialize)]
struct NewSong {
    bvid: Option<String>,
    title: Option<String>,
    owner: Option<RankingOwner>,
    related_archive: Option<RankingV2Item>,
    music_title: Option<String>,
    author: Option<String>,
    cover: Option<String>,
    duration: Option<u64>,
}
fn new_track(row: NewSong) -> Option<RankingTrack> {
    let bvid = clean_required(row.bvid)?;
    let archive = row
        .related_archive
        .filter(|v| v.bvid.as_ref() == Some(&bvid));
    if row.title.as_deref().is_some_and(unsuitable_title)
        || archive.as_ref().is_some_and(|v| !v.is_song())
    {
        return None;
    }
    let title = clean_required(row.music_title).unwrap_or_default();
    let artist = clean_required(row.author).unwrap_or_default();
    let named = clean_required(Some(title.clone()));
    let music_metadata =
        (!title.is_empty() || !artist.is_empty()).then_some(MusicMetadata { title, artist });
    // row.cover 是平台压成方形的专辑图，和视频封面不是同一张。带了原视频就用视频的。
    let pic = archive
        .as_ref()
        .and_then(|v| clean_required(v.pic.clone()))
        .or(row.cover);
    Some(RankingTrack {
        owner_mid: None,
        bvid,
        music_metadata,
        pubdate: archive.as_ref().and_then(RankingV2Item::published),
        title: clean_required(row.title)
            .or_else(|| {
                archive
                    .as_ref()
                    .and_then(|v| clean_required(v.title.clone()))
            })
            // 接口常常不给视频标题，先用曲名，播放时再换成视频的。
            .or(named)
            .unwrap_or_else(|| "未命名视频".into()),
        uploader: row
            .owner
            .or_else(|| archive.and_then(|v| v.owner))
            .and_then(|owner| clean_required(owner.name))
            .unwrap_or_else(|| "未知 UP 主".into()),
        thumbnail_url: normalize_url(pic),
        duration_seconds: row.duration.unwrap_or_default(),
        play_count: None,
    })
}

impl RankingTrack {
    fn from_v2(raw: RankingV2Item) -> Option<Self> {
        let pubdate = raw.published();
        let bvid = clean_required(raw.bvid)?;
        Some(Self {
            owner_mid: raw.owner.as_ref().and_then(|o| o.mid),
            bvid,
            music_metadata: None,
            pubdate,
            title: clean_required(raw.title).unwrap_or_else(|| "未命名视频".to_owned()),
            uploader: raw
                .owner
                .and_then(|owner| clean_required(owner.name))
                .unwrap_or_else(|| "未知 UP 主".to_owned()),
            thumbnail_url: normalize_url(raw.pic),
            duration_seconds: raw.duration.unwrap_or_default(),
            play_count: raw.stat.and_then(|stat| non_negative_i64_to_u64(stat.view)),
        })
    }
}

fn clean_required(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let value = value.trim();
        if value.is_empty() {
            None
        } else {
            Some(value.to_owned())
        }
    })
}

fn normalize_url(value: Option<String>) -> String {
    let value = value.unwrap_or_default();
    let value = value.trim();
    if let Some(url) = value.strip_prefix("//") {
        return format!("https://{url}");
    }
    if let Some(url) = value.strip_prefix("http://") {
        return format!("https://{url}");
    }
    value.to_owned()
}

#[derive(Deserialize)]
struct RankingV2Data {
    list: Vec<RankingV2Item>,
}

#[derive(Deserialize)]
struct RankingV2Item {
    pid_v2: Option<u32>,
    tname: Option<String>,
    tnamev2: Option<String>,
    bvid: Option<String>,
    title: Option<String>,
    owner: Option<RankingOwner>,
    pic: Option<String>,
    duration: Option<u64>,
    stat: Option<RankingStat>,
    pubdate: Option<serde_json::Value>,
    #[serde(default)]
    rights: serde_json::Value,
    #[serde(default)]
    redirect_url: serde_json::Value,
    #[serde(default)]
    is_upower_exclusive: serde_json::Value,
}

/// 游客一定取不到完整音频的视频：充电专属、付费，或者会跳转到番剧影视页。字段缺了当能播。
fn needs_payment(
    rights: &serde_json::Value,
    redirect_url: &serde_json::Value,
    upower: &serde_json::Value,
) -> bool {
    let on = |value: &serde_json::Value| value == true || value.as_i64().is_some_and(|n| n > 0);
    on(upower)
        || ["pay", "ugc_pay", "arc_pay"]
            .iter()
            .any(|key| on(&rights[*key]))
        || redirect_url
            .as_str()
            .is_some_and(|url| !url.trim().is_empty())
}

impl RankingV2Item {
    // 只是展示用的附带信息，格式不对就当没有，不能让整份榜单失败。
    fn published(&self) -> Option<u64> {
        self.pubdate.as_ref()?.as_u64().filter(|at| *at > 0)
    }
    fn has_music_evidence(&self) -> bool {
        self.pid_v2 == Some(1003) || self.title.as_deref().is_some_and(music_title)
    }

    fn is_song(&self) -> bool {
        self.is_candidate() && !self.title.as_deref().is_some_and(unsuitable_title)
    }
    fn is_candidate(&self) -> bool {
        !needs_payment(&self.rights, &self.redirect_url, &self.is_upower_exclusive)
            && ![self.tname.as_deref(), self.tnamev2.as_deref()]
                .into_iter()
                .flatten()
                .any(|name| matches!(name, "乐评盘点" | "音乐教学"))
            && !self.title.as_deref().is_some_and(negative_title)
    }
}

#[derive(Deserialize)]
struct RankingOwner {
    name: Option<String>,
    mid: Option<u64>,
}

#[derive(Deserialize)]
struct RankingStat {
    view: Option<i64>,
}

fn non_negative_i64_to_u64(value: Option<i64>) -> Option<u64> {
    value.and_then(|value| u64::try_from(value).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn related_batch_is_ordered_capped_and_stops_on_restriction() {
        let seeds = ["BV0000000001", "BV0000000002", "BV0000000003"];
        let issued = std::cell::RefCell::new(Vec::new());
        let in_flight = std::cell::Cell::new(false);
        let ok = related_batch(seeds.map(String::from), |bvid| {
            let issued = &issued;
            let in_flight = &in_flight;
            async move {
                assert!(
                    !in_flight.replace(true),
                    "seeds must be requested in sequence"
                );
                tokio::task::yield_now().await;
                issued.borrow_mut().push(bvid);
                in_flight.set(false);
                Ok(vec![])
            }
        })
        .await
        .unwrap();
        assert_eq!(ok.len(), 2);
        assert_eq!(*issued.borrow(), seeds[..2]);
        issued.borrow_mut().clear();
        let error = related_batch(seeds.map(String::from), |bvid| {
            issued.borrow_mut().push(bvid);
            async { parse_feed_body(true, r#"{"code":-352}"#).map(|_| vec![]) }
        })
        .await
        .err()
        .unwrap();
        assert_eq!(error, "首页请求受限");
        assert_eq!(*issued.borrow(), seeds[..1]);
    }

    #[test]
    fn detects_restrictions_before_decoding_items() {
        for body in [
            r#"{"code":-412}"#,
            r#"{"code":-352}"#,
            r#"{"code":0,"data":{"v_voucher":"synthetic"}}"#,
            r#"{"code":1,"message":"验证码"}"#,
            "<title>Captcha</title>",
        ] {
            assert_eq!(parse_feed_body(true, body).unwrap_err(), "首页请求受限");
        }
        assert_eq!(
            parse_feed_body(true, "broken").unwrap_err(),
            "首页响应格式错误"
        );
    }
    fn candidate(id: usize, edits: serde_json::Value) -> RankingV2Item {
        let mut value = serde_json::json!({"bvid":format!("BV{id:010}"),"pid_v2":1003,"duration":200,"title":"合成歌曲"});
        for (k, v) in edits.as_object().unwrap() {
            value[k] = v.clone();
        }
        serde_json::from_value(value).unwrap()
    }
    #[test]
    fn cross_division_requires_music_evidence_and_still_excludes_scores() {
        assert!(popular_tracks(vec![candidate(1, serde_json::json!({"pid_v2":1008}))]).is_empty());
        let tracks = popular_tracks(vec![
            candidate(2, serde_json::json!({"pid_v2":1008,"title":"游戏原声 OST"})),
            candidate(3, serde_json::json!({"title":"主题曲 乐队总谱"})),
        ]);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "游戏原声 OST");
    }
    #[test]
    fn filters_both_division_names() {
        for field in ["tname", "tnamev2"] {
            for name in ["乐评盘点", "音乐教学"] {
                assert!(
                    popular_tracks(vec![candidate(1, serde_json::json!({(field):name}))])
                        .is_empty()
                );
            }
        }
    }
    #[test]
    fn filters_negative_titles() {
        let tracks = popular_tracks(vec![
            candidate(1, serde_json::json!({"title":"教会我爱 完整版"})),
            candidate(2, serde_json::json!({"title":"教会我爱 完整版 吉他教程"})),
        ]);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "教会我爱 完整版");
        for word in crate::search::NEGATIVE_TITLE_WORDS {
            assert!(popular_tracks(vec![candidate(
                1,
                serde_json::json!({"title":format!("歌曲{word}")})
            )])
            .is_empty());
        }
    }
    #[test]
    fn skips_videos_that_guests_cannot_play() {
        for edits in [
            serde_json::json!({"rights":{"arc_pay":1}}),
            serde_json::json!({"rights":{"ugc_pay":1}}),
            serde_json::json!({"rights":{"pay":1}}),
            serde_json::json!({"is_upower_exclusive":true}),
            serde_json::json!({"redirect_url":"https://www.bilibili.com/bangumi/play/ep1"}),
        ] {
            assert!(popular_tracks(vec![candidate(1, edits)]).is_empty());
        }
        for edits in [
            serde_json::json!({"rights":{"pay":0,"elec":1,"arc_pay":0},"redirect_url":"","is_upower_exclusive":false}),
            serde_json::json!({"rights":null,"redirect_url":null}),
        ] {
            assert_eq!(popular_tracks(vec![candidate(1, edits)]).len(), 1);
        }
    }

    #[test]
    fn duration_boundaries() {
        for (duration, count) in [(59, 0), (60, 1), (600, 1), (601, 0)] {
            assert_eq!(
                popular_tracks(vec![candidate(1, serde_json::json!({"duration":duration}))]).len(),
                count
            );
        }
    }
    #[test]
    fn keeps_first_thirty_distinct_in_order() {
        let tracks = popular_tracks(
            [0, 0]
                .into_iter()
                .chain(1..36)
                .map(|i| candidate(i, serde_json::json!({})))
                .collect(),
        );
        assert_eq!(tracks.len(), 30);
        assert_eq!(tracks[29].bvid, "BV0000000029");
    }
    #[test]
    fn maps_top_level_new_song() {
        let row = serde_json::json!({"bvid":"BV0000000001","related_archive":{"bvid":"BV0000000002"},"music_title":"曲目","author":"歌手"});
        let track = new_track(serde_json::from_value(row).unwrap()).unwrap();
        let music = track.music_metadata.as_ref().unwrap();
        assert_eq!(
            (
                track.bvid.as_str(),
                music.title.as_str(),
                music.artist.as_str(),
                track.duration_seconds
            ),
            ("BV0000000001", "曲目", "歌手", 0)
        );
        assert_eq!(track.title, "曲目");
        assert_eq!(track.uploader, "未知 UP 主");
        assert!(
            new_track(serde_json::from_value(serde_json::json!({"bvid":" "})).unwrap()).is_none()
        );
    }

    #[test]
    fn partial_music_credits_do_not_replace_the_video_uploader() {
        let row = serde_json::json!({"bvid":"BV0000000001","music_title":"曲名","owner":{"name":"字幕组"}});
        let track = new_track(serde_json::from_value(row).unwrap()).unwrap();
        let music = track.music_metadata.unwrap();
        assert_eq!(music.title, "曲名");
        assert!(music.artist.is_empty());
        assert_eq!(track.uploader, "字幕组");
    }

    #[test]
    fn new_song_keeps_the_video_identity_and_legacy_cache_separate() {
        let row = serde_json::json!({
            "bvid":"BV0000000001", "music_title":" SOLITAIRE ", "author":"Alan Walker",
            "related_archive":{"bvid":"BV0000000001","title":"视频标题","owner":{"name":"字幕组"}}
        });
        let track = new_track(serde_json::from_value(row).unwrap()).unwrap();
        let mut json = serde_json::to_value(track).unwrap();
        assert_eq!(json["title"], "视频标题");
        assert_eq!(json["uploader"], "字幕组");
        assert_eq!(
            json["musicMetadata"],
            serde_json::json!({"title":"SOLITAIRE","artist":"Alan Walker"})
        );
        json.as_object_mut().unwrap().remove("musicMetadata");
        let legacy: RankingTrack = serde_json::from_value(json.clone()).unwrap();
        assert!(legacy.music_metadata.is_none());
        assert_eq!(serde_json::to_value(legacy).unwrap(), json);
    }

    #[test]
    fn parses_v2_play_count_from_stat_view() {
        let raw: RankingV2Item = serde_json::from_str(
            r#"{
                "bvid": "BV1xx411c7mD",
                "title": "Song",
                "owner": { "name": "UP" },
                "pic": "//i0.hdslb.com/bfs/archive/cover.jpg",
                "duration": 187,
                "pubdate": 1700000000,
                "stat": { "view": 12345 }
            }"#,
        )
        .unwrap();
        let track = RankingTrack::from_v2(raw).unwrap();

        assert_eq!(track.play_count, Some(12_345));
        assert_eq!(track.pubdate, Some(1_700_000_000));
    }

    #[test]
    fn parses_v2_without_stat_view() {
        let raw: RankingV2Item = serde_json::from_str(
            r#"{
                "bvid": "BV1xx411c7mD",
                "title": "Song",
                "owner": { "name": "UP" },
                "pic": "//i0.hdslb.com/bfs/archive/cover.jpg",
                "duration": 187,
                "pubdate": "未知"
            }"#,
        )
        .unwrap();
        let track = RankingTrack::from_v2(raw).unwrap();

        assert_eq!(track.play_count, None);
        assert_eq!(track.pubdate, None);
        assert!(!serde_json::to_string(&track).unwrap().contains("pubdate"));
    }
}
