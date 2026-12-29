use super::{now_ms, AccountService, ApiError, AppState, Session};
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::{
    header::{REFERER, USER_AGENT},
    Url,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

#[cfg(test)]
mod tests;

const LIMIT: usize = 4 * 1024 * 1024;
const TTL: Duration = Duration::from_secs(600);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubtitleList {
    need_login: bool,
    choices: Vec<Choice>,
}
#[derive(Clone, Serialize)]
struct Choice {
    language: String,
    label: String,
    ai: bool,
    #[serde(skip)]
    url: Url,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Cue {
    #[serde(rename(deserialize = "from"))]
    time: f64,
    #[serde(rename(deserialize = "to"))]
    end: f64,
    #[serde(rename(deserialize = "content"))]
    text: String,
}

#[derive(Default)]
pub(super) struct Cache {
    lists: VecDeque<((String, i64), Instant, SubtitleList)>,
    lines: VecDeque<CachedLines>,
}

struct CachedLines {
    track: (String, i64),
    language: String,
    ai: bool,
    url: Url,
    cues: Vec<Cue>,
}

fn cdn_url(raw: &str) -> Option<Url> {
    let url = if raw.starts_with("//") {
        Url::parse(&format!("https:{raw}"))
    } else {
        Url::parse(raw)
    }
    .ok()?;
    let host = url.domain()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
        || !(host.ends_with(".hdslb.com") || host == "subtitle.bilibili.com")
    {
        return None;
    }
    Some(url)
}

fn choices(data: &Value) -> Result<SubtitleList, ApiError> {
    let need_login = data["need_login_subtitle"] == true || data["need_login_subtitle"] == 1;
    let entries = &data["subtitle"]["subtitles"];
    if !entries.is_null() && !entries.is_array() {
        return Err(ApiError::Invalid);
    }
    let mut choices = vec![];
    for row in entries.as_array().into_iter().flatten() {
        let Some(language) = row["lan"].as_str().filter(|s| {
            !s.is_empty()
                && s.len() <= 32
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        }) else {
            continue;
        };
        let Some(url) = row["subtitle_url"].as_str().and_then(cdn_url) else {
            continue;
        };
        let ai = language.to_ascii_lowercase().starts_with("ai-")
            || row["ai_type"].as_u64().is_some_and(|n| n > 0)
            || row["type"] == 1;
        if choices
            .iter()
            .any(|c: &Choice| c.language == language && c.ai == ai)
        {
            continue;
        }
        let label = row["lan_doc"]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.chars().count() <= 32)
            .unwrap_or(language);
        choices.push(Choice {
            language: language.into(),
            label: label.into(),
            ai,
            url,
        });
    }
    if !need_login && choices.is_empty() && entries.as_array().is_some_and(|a| !a.is_empty()) {
        return Err(ApiError::Invalid);
    }
    Ok(SubtitleList {
        need_login,
        choices,
    })
}

fn parse(bytes: &[u8], status: reqwest::StatusCode) -> Result<Vec<Cue>, ApiError> {
    let mut json = super::client::response_json(bytes, status, false)?;
    let mut cues: Vec<Cue> =
        serde_json::from_value(json["body"].take()).map_err(|_| ApiError::Invalid)?;
    cues.retain(|c| {
        c.time >= 0.
            && c.end >= c.time
            && c.end < 1e10
            && !c.text.trim().is_empty()
            && c.text.len() <= 4096
    });
    if cues.is_empty() || cues.len() > 20_000 {
        return Err(ApiError::Invalid);
    }
    cues.sort_by(|a, b| a.time.total_cmp(&b.time));
    Ok(cues)
}

impl AccountService {
    async fn download(&self, url: Url) -> Result<Vec<Cue>, ApiError> {
        // AccountClient has no cookie jar and follows no redirects. Only API calls attach credentials.
        let mut response = self
            .client
            .http
            .get(url)
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .send()
            .await
            .map_err(|_| ApiError::Transient)?;
        let status = response.status();
        if matches!(status.as_u16(), 412 | 429) {
            return Err(ApiError::Restricted);
        }
        if !status.is_success() && !status.is_server_error()
            || response.content_length().is_some_and(|n| n > LIMIT as u64)
        {
            return Err(ApiError::Invalid);
        }
        let mut bytes = vec![];
        while let Some(chunk) = response.chunk().await.map_err(|_| ApiError::Transient)? {
            if bytes.len() + chunk.len() > LIMIT {
                return Err(ApiError::Invalid);
            }
            bytes.extend_from_slice(&chunk);
        }
        parse(&bytes, status)
    }

    async fn list(
        &self,
        track: (String, i64),
        generation: u64,
        session: Option<Session>,
        guest_key: Option<String>,
    ) -> Result<SubtitleList, ApiError> {
        let (bvid, cid) = &track;
        let bv = crate::library::normalize_bvid(bvid).map_err(|_| ApiError::Invalid)?;
        if *cid <= 0 {
            return Err(ApiError::Invalid);
        }
        let query = |key: Option<String>| {
            let params = [("bvid".into(), bv.clone()), ("cid".into(), cid.to_string())];
            // The endpoint also accepts the plain BV/CID query on a cold WBI cache.
            let q = key.map_or_else(
                || format!("bvid={bv}&cid={cid}"),
                |key| crate::wbi::sign_parameters(params.into(), &key, now_ms() / 1000),
            );
            format!("/x/player/wbi/v2?{q}")
        };
        {
            let state = self.state.read().await;
            if generation != self.generation() || self.identity(&state) != session {
                return Err(ApiError::Login);
            }
            if let Some((_, _, list)) = state
                .subtitles
                .lists
                .iter()
                .find(|(k, t, _)| k == &track && t.elapsed() < TTL)
            {
                return Ok(list.clone());
            }
        }
        let mut list = match self.public_data(&query(guest_key.clone())).await {
            Ok(data) => choices(&data)?,
            Err(ApiError::Login) => SubtitleList {
                need_login: true,
                choices: vec![],
            },
            Err(err) => return Err(err),
        };
        if let Some(user) = session.filter(|_| list.need_login) {
            let key = {
                let guard = self.authenticated(user).await?;
                let state = &guard._guard;
                state.auth_wbi_cache.clone().filter(|_| {
                    state.checked_at.is_some_and(|t| {
                        now_ms().saturating_sub(t) < crate::wbi::WBI_CACHE_TTL.as_millis() as u64
                    })
                })
            };
            list = choices(&self.data(user, &query(key.or(guest_key))).await?)?;
        }
        let mut state = self.state.write().await;
        if generation != self.generation() || self.identity(&state) != session {
            return Err(ApiError::Login);
        }
        let cache = &mut state.subtitles;
        cache
            .lists
            .retain(|(k, t, _)| k != &track && t.elapsed() < TTL);
        cache
            .lists
            .push_front((track, Instant::now(), list.clone()));
        cache.lists.truncate(16);
        cache
            .lines
            .retain(|entry| cache.lists.iter().any(|(key, _, _)| *key == entry.track));
        Ok(list)
    }

    async fn subtitle_lines(
        &self,
        track: (String, i64),
        generation: u64,
        session: Option<Session>,
        language: &str,
        ai: bool,
    ) -> Result<Vec<Cue>, ApiError> {
        let url = {
            let state = self.state.read().await;
            if generation != self.generation() || self.identity(&state) != session {
                return Err(ApiError::Login);
            }
            let cache = &state.subtitles;
            let (_, _, list) = cache
                .lists
                .iter()
                .find(|(k, _, _)| k == &track)
                .ok_or(ApiError::Invalid)?;
            let choice = list
                .choices
                .iter()
                .find(|c| c.language == language && c.ai == ai)
                .ok_or(ApiError::Invalid)?;
            if let Some(entry) = cache.lines.iter().find(|entry| {
                entry.track == track
                    && entry.language == language
                    && entry.ai == ai
                    && entry.url == choice.url
            }) {
                return Ok(entry.cues.clone());
            }
            choice.url.clone()
        };
        let cues = self.download(url.clone()).await?;
        let mut state = self.state.write().await;
        if generation != self.generation() || self.identity(&state) != session {
            return Err(ApiError::Login);
        }
        state.subtitles.lines.push_front(CachedLines {
            track,
            language: language.into(),
            ai,
            url,
            cues: cues.clone(),
        });
        state.subtitles.lines.truncate(8);
        Ok(cues)
    }
}

fn subtitle_error(error: ApiError) -> String {
    match error {
        ApiError::Transient => "字幕网络请求失败".into(),
        _ => error.message(),
    }
}

#[tauri::command]
pub(crate) async fn list_subtitles(
    state: tauri::State<'_, AppState>,
    bvid: String,
    cid: i64,
    generation: u64,
    logged_in: bool,
) -> Result<SubtitleList, String> {
    let user = state
        .account
        .viewer(generation, logged_in)
        .await
        .map_err(ApiError::message)?;
    state
        .account
        .list(
            (bvid, cid),
            generation,
            user,
            state.guest.cached_wbi_key().await,
        )
        .await
        .map_err(subtitle_error)
}

#[tauri::command]
pub(crate) async fn get_subtitle_lines(
    state: tauri::State<'_, AppState>,
    bvid: String,
    cid: i64,
    generation: u64,
    logged_in: bool,
    language: String,
    ai: bool,
) -> Result<Vec<Cue>, String> {
    let user = state
        .account
        .viewer(generation, logged_in)
        .await
        .map_err(ApiError::message)?;
    state
        .account
        .subtitle_lines((bvid, cid), generation, user, &language, ai)
        .await
        .map_err(subtitle_error)
}
