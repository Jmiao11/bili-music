use super::{for_you, timestamp, FeedResult, Mode};
use crate::account::{AccountService, ApiError, Session};
use crate::fav_import::FavoriteImportClient;
use crate::ranking::{negative_title, RankingTrack, RelatedVideo, MAX_SECONDS, MIN_SECONDS};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Serialize;
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum FollowingFeedStatus {
    Ok,
    Empty,
    Unauthenticated,
    Restricted,
    Error,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FollowingMusicFeedResponse {
    pub status: FollowingFeedStatus,
    pub items: Vec<RankingTrack>,
    pub fetched_at: Option<u64>,
    pub error: Option<String>,
}

#[derive(Clone, Default)]
struct Batch {
    tracks: Vec<RankingTrack>,
    fetched_at: Option<u64>,
    error: Option<ApiError>,
}

#[derive(Default)]
pub(crate) struct PersonalCache {
    following: Mutex<Batch>,
    recommended: Mutex<Batch>,
    details: Mutex<HashMap<String, (Instant, Option<RankingTrack>)>>,
}

fn video(row: &Value, following: bool) -> Option<(u64, Value)> {
    if following {
        if row["type"] != "DYNAMIC_TYPE_AV" {
            return None;
        }
        let author = &row["modules"]["module_author"];
        let mut archive = row["modules"]["module_dynamic"]["major"]["archive"]
            .as_object()?
            .clone();
        archive.insert(
            "owner".into(),
            serde_json::json!({"name":author["name"],"mid":author["mid"]}),
        );
        if let Some(cover) = archive.remove("cover") {
            archive.insert("pic".into(), cover);
        }
        if let Some(seconds) = archive
            .get("duration_text")
            .and_then(Value::as_str)
            .and_then(crate::search::parse_duration)
        {
            archive.entry("duration").or_insert_with(|| seconds.into());
        }
        Some((author["pub_ts"].as_u64()?, Value::Object(archive)))
    } else if row["goto"] == "av"
        && row["ad_info"].is_null()
        && row["is_ad"] != true
        && row["is_ad"] != 1
    {
        Some((0, row.clone()))
    } else {
        None
    }
}

fn music(value: Value) -> Option<RankingTrack> {
    serde_json::from_value::<RelatedVideo>(value)
        .ok()?
        .into_candidate()
        .map(|(track, _)| track)
}

async fn candidates(
    account: &AccountService,
    session: Session,
    guest: &FavoriteImportClient,
    cache: &PersonalCache,
    following: bool,
) -> Result<Vec<RankingTrack>, ApiError> {
    const FEED: &str = "/x/polymer/web-dynamic/v1/feed/all?type=video";
    let mut path = FEED.to_owned();
    let mut offsets = HashSet::new();
    let mut budget = if following { 16 } else { 12 };
    let mut result = Vec::new();
    let mut latest = HashMap::new();
    for _ in 0..3 {
        let data = if following {
            account.data(session, &path).await?
        } else {
            account.recommendations(session).await?
        };
        let rows = data[if following { "items" } else { "item" }]
            .as_array()
            .ok_or(ApiError::Invalid)?;
        let mut videos = rows
            .iter()
            .filter_map(|row| video(row, following))
            .collect::<Vec<_>>();
        if following {
            videos.sort_by(|(a, x), (b, y)| {
                b.cmp(a)
                    .then_with(|| x["bvid"].as_str().cmp(&y["bvid"].as_str()))
            });
        }
        let mut details = cache.details.lock().await;
        details.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(3600));
        for (published, row) in videos {
            if following && (result.len() == 20 || budget == 0) {
                break;
            }
            if row["duration"]
                .as_u64()
                .is_some_and(|seconds| !(MIN_SECONDS..=MAX_SECONDS).contains(&seconds))
                || row["title"].as_str().is_some_and(negative_title)
            {
                continue;
            }
            let Some(bvid) = row["bvid"]
                .as_str()
                .and_then(|s| crate::library::normalize_bvid(s).ok())
            else {
                continue;
            };
            let key = bvid.to_ascii_lowercase();
            if let Some(previous) = latest.get_mut(&key) {
                *previous = published.max(*previous);
                continue;
            }
            latest.insert(key.clone(), published);
            let track = if (row["pid_v2"].as_u64().is_some() || row["tid"].as_u64().is_some())
                && row["duration"].is_u64()
            {
                music(row)
            } else if let Some((_, cached)) = details.get(&key) {
                cached.clone()
            } else {
                if budget == 0 {
                    continue;
                }
                account.authenticated(session).await?;
                budget -= 1;
                let detail = match guest
                    .public_data(&format!("/x/web-interface/view?bvid={bvid}"))
                    .await
                {
                    Ok(detail) => detail,
                    Err(ApiError::Restricted) => return Err(ApiError::Restricted),
                    Err(_) => continue,
                };
                let _guard = account.authenticated(session).await?;
                if !detail["bvid"]
                    .as_str()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&bvid))
                {
                    continue;
                }
                let track = music(detail);
                details.insert(key, (Instant::now(), track.clone()));
                track
            };
            if let Some(mut track) = track {
                track.pubdate = track.pubdate.or((published > 0).then_some(published));
                result.push(track);
            }
        }
        if !following || result.len() == 20 || budget == 0 || data["has_more"] != true {
            break;
        }
        let Some(offset) = data["offset"].as_str().filter(|s| !s.trim().is_empty()) else {
            break;
        };
        if !offsets.insert(offset.to_owned()) {
            break;
        }
        path = format!(
            "{FEED}&offset={}",
            utf8_percent_encode(offset, NON_ALPHANUMERIC)
        );
    }
    // 新增过滤放在收集之后，避免为凑满 20 首多翻页或多查详情。
    result.retain(|track| !crate::search::unsuitable_title(&track.title));
    if following {
        result.sort_by_cached_key(|track| {
            (
                Reverse(latest[&track.bvid.to_ascii_lowercase()]),
                track.bvid.clone(),
            )
        });
    }
    Ok(result)
}

async fn load(
    account: &AccountService,
    session: Session,
    guest: &FavoriteImportClient,
    mode: Mode,
    following: bool,
) -> Result<Batch, ApiError> {
    let cache = account.personal(session).await?;
    let mut batch = if following {
        &cache.following
    } else {
        &cache.recommended
    }
    .lock()
    .await;
    let fresh = batch
        .fetched_at
        .is_some_and(|at| timestamp().saturating_sub(at) < 3_600_000);
    if mode == Mode::Cache
        || mode == Mode::Auto && (fresh || batch.error == Some(ApiError::Restricted))
    {
        let _guard = account.authenticated(session).await?;
        return Ok(batch.clone());
    }
    let result = candidates(account, session, guest, &cache, following).await;
    let _guard = account.authenticated(session).await?;
    match result {
        Ok(tracks) => {
            *batch = Batch {
                tracks,
                fetched_at: Some(timestamp()),
                error: None,
            }
        }
        Err(error) => batch.error = Some(error),
    }
    Ok(batch.clone())
}

pub(crate) async fn following(
    account: &AccountService,
    guest: &FavoriteImportClient,
    mode: Mode,
) -> FollowingMusicFeedResponse {
    let result = async {
        let session = account.session().await?;
        let batch = load(account, session, guest, mode, true).await?;
        let _guard = account.authenticated(session).await?;
        Ok::<_, ApiError>(batch)
    }
    .await;
    let batch = result.unwrap_or_else(|e| Batch {
        error: Some(e),
        ..Default::default()
    });
    let status = match batch.error {
        Some(ApiError::Login) => FollowingFeedStatus::Unauthenticated,
        Some(ApiError::Restricted) => FollowingFeedStatus::Restricted,
        Some(_) => FollowingFeedStatus::Error,
        None if batch.tracks.is_empty() => FollowingFeedStatus::Empty,
        None => FollowingFeedStatus::Ok,
    };
    FollowingMusicFeedResponse {
        status,
        items: batch.tracks,
        fetched_at: batch.fetched_at,
        error: batch.error.map(ApiError::message),
    }
}

pub(crate) async fn mix_account(
    account: &AccountService,
    guest: &FavoriteImportClient,
    mode: Mode,
    feed: &mut FeedResult,
) -> Result<(), String> {
    if feed.restricted {
        return Ok(());
    }
    let Ok(session) = account.session().await else {
        return Ok(());
    };
    let Ok(batch) = load(account, session, guest, mode, false).await else {
        return Ok(());
    };
    if batch.error.is_some() || batch.tracks.is_empty() {
        return Ok(());
    }
    let history = crate::library::get_play_history()?;
    let Ok(_guard) = account.authenticated(session).await else {
        return Ok(());
    };
    let section = &mut feed.section;
    let mixed = for_you::mix(
        &section.items,
        &batch.tracks,
        &section.seeds,
        &history,
        timestamp(),
    );
    if !mixed.is_empty() {
        section.items = mixed;
        feed.available = Some(true);
    }
    Ok(())
}
