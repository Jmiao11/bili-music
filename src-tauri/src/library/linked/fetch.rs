use super::{LinkedSource, LinkedSourceKind as Kind};
use crate::account::{AccountService, ApiError, Session};
use crate::fav_import::{favorite_path, parse_media_id, FavoriteImportClient};
use crate::library::{normalize_bvid, snapshot_from_input, TrackSnapshot, TrackSnapshotInput};
use crate::search::normalize_thumbnail_url;
use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;

const LIMIT: usize = 1000;
const BAD_URL: &str = "请使用完整的 B 站收藏夹、合集、系列或稍后再看链接。";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Target {
    Favorite(u64),
    Season(u64, u64),
    Series(u64, u64),
    ToView,
}

fn number(s: &str) -> Result<u64, String> {
    s.parse()
        .ok()
        .filter(|n| *n > 0 && s.bytes().all(|b| b.is_ascii_digit()))
        .ok_or_else(|| BAD_URL.into())
}

pub(crate) fn parse_source(input: &str) -> Result<Target, String> {
    let input = input.trim();
    let url = Url::parse(input).map_err(|_| BAD_URL)?;
    let authority = input
        .strip_prefix("https://")
        .ok_or(BAD_URL)?
        .split('/')
        .next()
        .unwrap_or_default();
    if Some(authority) != url.host_str()
        || input.contains('\\')
        || input.chars().any(char::is_control)
    {
        return Err(BAD_URL.into());
    }
    if let Ok(id) = parse_media_id(input) {
        return number(&id).map(Target::Favorite);
    }
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let arg = |name: &str| -> Result<Option<String>, String> {
        let mut values = url.query_pairs().filter(|(k, _)| k == name);
        let first = values.next().map(|(_, v)| v.into_owned());
        if values.next().is_some() {
            return Err(BAD_URL.into());
        }
        Ok(first)
    };
    let kind = arg("type")?;
    let sid = arg("sid")?;
    let (mid, id, ty) = match (authority, parts.as_slice()) {
        ("www.bilibili.com", ["watchlater"] | ["list", "watchlater"]) => return Ok(Target::ToView),
        ("space.bilibili.com", [mid, "lists", id]) if sid.is_none() => {
            (*mid, *id, kind.as_deref().ok_or(BAD_URL)?)
        }
        ("space.bilibili.com", [mid, "channel", path]) if kind.is_none() => (
            *mid,
            sid.as_deref().ok_or(BAD_URL)?,
            match *path {
                "collectiondetail" => "season",
                "seriesdetail" => "series",
                _ => return Err(BAD_URL.into()),
            },
        ),
        _ => return Err(BAD_URL.into()),
    };
    match ty {
        "season" => Ok(Target::Season(number(mid)?, number(id)?)),
        "series" => Ok(Target::Series(number(mid)?, number(id)?)),
        _ => Err(BAD_URL.into()),
    }
}

impl Target {
    pub(super) fn resolve(
        kind: Option<Kind>,
        url: Option<&str>,
        media: Option<&str>,
        mid: Option<u64>,
        collection: Option<&str>,
    ) -> Result<Self, String> {
        let target = if let Some(url) = url {
            parse_source(url)?
        } else {
            match kind.ok_or(BAD_URL)? {
                Kind::Fav => Self::Favorite(number(media.ok_or(BAD_URL)?)?),
                Kind::Season | Kind::Series => {
                    let mid = mid.filter(|n| *n > 0).ok_or(BAD_URL)?;
                    let id = number(collection.ok_or(BAD_URL)?)?;
                    if kind == Some(Kind::Season) {
                        Self::Season(mid, id)
                    } else {
                        Self::Series(mid, id)
                    }
                }
                Kind::ToView => Self::ToView,
            }
        };
        let (actual, fav, owner, list) = target.fields();
        if kind.is_some_and(|k| k != actual)
            || media.is_some_and(|s| Some(s) != fav.as_deref())
            || collection.is_some_and(|s| Some(s) != list.as_deref())
            || (actual != Kind::Fav && mid.is_some() && mid != owner)
        {
            return Err(BAD_URL.into());
        }
        Ok(target)
    }

    pub(super) fn fields(self) -> (Kind, Option<String>, Option<u64>, Option<String>) {
        match self {
            Self::Favorite(id) => (Kind::Fav, Some(id.to_string()), None, None),
            Self::Season(mid, id) => (Kind::Season, None, Some(mid), Some(id.to_string())),
            Self::Series(mid, id) => (Kind::Series, None, Some(mid), Some(id.to_string())),
            Self::ToView => (Kind::ToView, None, None, None),
        }
    }

    pub(crate) fn url(self) -> String {
        match self {
            Self::Favorite(id) => format!("https://www.bilibili.com/list/ml{id}"),
            Self::Season(mid, id) => {
                format!("https://space.bilibili.com/{mid}/lists/{id}?type=season")
            }
            Self::Series(mid, id) => {
                format!("https://space.bilibili.com/{mid}/lists/{id}?type=series")
            }
            Self::ToView => "https://www.bilibili.com/watchlater/".into(),
        }
    }

    pub(super) fn path(self, page: u32) -> String {
        match self {
            Self::Favorite(id) => favorite_path(&id.to_string(), page),
            Self::Season(mid, id) => format!(
                "/x/polymer/web-space/seasons_archives_list?mid={mid}&season_id={id}&page_num={page}&page_size=30&sort_reverse=false"
            ),
            Self::Series(mid, id) => format!(
                "/x/series/archives?mid={mid}&series_id={id}&pn={page}&ps=20&sort=desc"
            ),
            Self::ToView => "/x/v2/history/toview".into(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountFavoriteFolder {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected: Option<bool>,
    pub kind: Kind,
    pub media_id: Option<String>,
    pub target_mid: Option<u64>,
    pub collection_id: Option<String>,
    pub title: String,
    pub count: u64,
    pub is_private: bool,
    pub cover_url: Option<String>,
    pub url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountFavoriteFoldersResponse {
    pub created: Vec<AccountFavoriteFolder>,
    pub collected: Vec<AccountFavoriteFolder>,
}

fn required(v: &Value) -> Result<u64, ApiError> {
    v.as_u64().ok_or(ApiError::Invalid)
}
fn rows<'a>(data: &'a Value, key: &str, total: u64) -> Result<&'a [Value], ApiError> {
    match data.get(key) {
        Some(Value::Null) if total == 0 => Ok(&[]),
        Some(Value::Array(rows)) => Ok(rows),
        _ => Err(ApiError::Invalid),
    }
}

pub(crate) async fn folders(
    account: &AccountService,
    session: Session,
    created: bool,
    resource: Option<u64>,
) -> Result<Vec<AccountFavoriteFolder>, ApiError> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut count = None;
    let mut scanned = 0;
    let uid = session.uid;
    for page in 1..=100 {
        let path = if created {
            let filter = resource
                .map(|id| format!("&type=2&rid={id}"))
                .unwrap_or_default();
            format!("/x/v3/fav/folder/created/list-all?up_mid={uid}{filter}")
        } else {
            format!("/x/v3/fav/folder/collected/list?up_mid={uid}&pn={page}&ps=20&platform=web")
        };
        let data = account.data(session, &path).await?;
        let total = required(&data["count"])?;
        if count.replace(total).is_some_and(|old| old != total) {
            return Err(ApiError::Invalid);
        }
        let list = rows(&data, "list", total)?;
        scanned += list.len() as u64;
        for row in list {
            let ty = if created { 11 } else { required(&row["type"])? };
            if !matches!(ty, 11 | 21) {
                continue;
            }
            let id = required(&row["id"])?;
            if id == 0 || !seen.insert((ty, id)) {
                return Err(ApiError::Invalid);
            }
            let target = if ty == 11 {
                Target::Favorite(id)
            } else {
                Target::Season(
                    row["mid"]
                        .as_u64()
                        .filter(|n| *n > 0)
                        .ok_or(ApiError::Invalid)?,
                    id,
                )
            };
            if created && row["mid"].as_u64().is_some_and(|n| n != uid) {
                return Err(ApiError::Denied);
            }
            let (kind, media_id, target_mid, collection_id) = target.fields();
            result.push(AccountFavoriteFolder {
                selected: resource
                    .map(|_| match required(&row["fav_state"])? {
                        0 => Ok(false),
                        1 => Ok(true),
                        _ => Err(ApiError::Invalid),
                    })
                    .transpose()?,
                kind,
                media_id,
                target_mid,
                collection_id,
                title: row["title"].as_str().ok_or(ApiError::Invalid)?.into(),
                count: required(&row["media_count"])?,
                is_private: ty == 11 && required(&row["attr"])? & 1 == 1,
                cover_url: row["cover"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(normalize_thumbnail_url),
                url: target.url(),
            });
        }
        if scanned > total {
            return Err(ApiError::Invalid);
        }
        // count 可能包含已删除或无权查看的收藏夹。
        if created || scanned == total || data["has_more"] == false {
            return Ok(result);
        }
        if list.is_empty() {
            return Err(ApiError::Invalid);
        }
    }
    Err(ApiError::Invalid)
}

pub(super) async fn list(
    account: &AccountService,
) -> Result<AccountFavoriteFoldersResponse, ApiError> {
    let session = account.session().await?;
    let created = folders(account, session, true, None).await?;
    let collected = match folders(account, session, false, None).await {
        Ok(folders) => folders,
        Err(e @ (ApiError::Login | ApiError::Restricted)) => return Err(e),
        Err(_) => Vec::new(),
    };
    let _guard = account.authenticated(session).await?;
    Ok(AccountFavoriteFoldersResponse { created, collected })
}

#[tauri::command]
pub(crate) async fn list_account_favorite_folders(
    state: tauri::State<'_, crate::AppState>,
) -> Result<AccountFavoriteFoldersResponse, String> {
    list(&state.account).await.map_err(ApiError::message)
}

#[derive(Default)]
pub(super) struct Snapshot {
    pub title: String,
    pub tracks: Vec<TrackSnapshot>,
    pub observed: HashSet<String>,
    pub scanned: usize,
    duplicates: usize,
    pub complete: bool,
    pub owner: Option<u64>,
    pub private: bool,
}

#[derive(PartialEq)]
struct Metadata {
    title: String,
    total: u64,
    owner: Option<u64>,
    attr: Option<u64>,
    size: u64,
}

fn page_data(
    target: Target,
    page: u32,
    data: &Value,
) -> Result<(Metadata, &[Value], bool), ApiError> {
    let (key, title, total, owner, attr, size, more) = match target {
        Target::Favorite(id) => {
            let info = &data["info"];
            if info["id"].as_u64().is_some_and(|v| v != id) {
                return Err(ApiError::Invalid);
            }
            (
                "medias",
                info["title"].as_str().ok_or(ApiError::Invalid)?,
                required(&info["media_count"])?,
                info["mid"]
                    .as_u64()
                    .or_else(|| info["upper"]["mid"].as_u64()),
                info["attr"].as_u64(),
                20,
                data["has_more"].as_bool().ok_or(ApiError::Invalid)?,
            )
        }
        Target::ToView => (
            "list",
            "稍后再看",
            required(&data["count"])?,
            None,
            None,
            u64::MAX,
            false,
        ),
        Target::Season(mid, id) | Target::Series(mid, id) => {
            let season = matches!(target, Target::Season(..));
            let (num, size, field, label) = if season {
                ("page_num", "page_size", "season_id", "合集")
            } else {
                ("num", "size", "series_id", "系列")
            };
            let p = &data["page"];
            let size = required(&p[size])?;
            let total = required(&p["total"])?;
            let meta = &data["meta"];
            if required(&p[num])? != page as u64
                || size == 0
                || size > 1000
                || meta[field].as_u64().is_some_and(|v| v != id)
                || meta["mid"].as_u64().is_some_and(|v| v != mid)
                || meta["total"].as_u64().is_some_and(|v| v != total)
            {
                return Err(ApiError::Invalid);
            }
            (
                "archives",
                meta["name"]
                    .as_str()
                    .or_else(|| meta["title"].as_str())
                    .unwrap_or(label),
                total,
                Some(mid),
                None,
                size,
                (page as u64) * size < total,
            )
        }
    };
    let list = rows(data, key, total)?;
    if list.len() as u64 > size || (more && list.is_empty()) {
        return Err(ApiError::Invalid);
    }
    Ok((
        Metadata {
            title: title.to_owned(),
            total,
            owner,
            attr,
            size,
        },
        list,
        more,
    ))
}

impl Snapshot {
    fn observe(&mut self, target: Target, row: &Value) {
        self.scanned += 1;
        let Some(bvid) = ["bvid", "bv_id"]
            .iter()
            .filter_map(|k| row[*k].as_str())
            .find_map(|s| normalize_bvid(s).ok())
        else {
            self.complete = false;
            return;
        };
        if !self
            .observed
            .insert(format!("video:{}", bvid.to_ascii_lowercase()))
        {
            self.duplicates += 1;
            self.complete = false;
            return;
        }
        if matches!(target, Target::Favorite(_)) && (row["attr"] != 0 || row["type"] != 2)
            || row["state"].as_i64().is_some_and(|s| s != 0)
            || row["is_avoided"] == true
            || row["valid"] == false
        {
            return;
        }
        let Some(title) = row["title"].as_str().filter(|s| !s.trim().is_empty()) else {
            return;
        };
        let uploader = ["upper", "owner"]
            .iter()
            .find_map(|k| row[*k]["name"].as_str())
            .unwrap_or_default();
        let cover = row["cover"]
            .as_str()
            .or_else(|| row["pic"].as_str())
            .unwrap_or_default();
        self.tracks.push(
            snapshot_from_input(TrackSnapshotInput {
                bvid,
                title: title.into(),
                uploader: uploader.into(),
                music_metadata: None,
                thumbnail_url: normalize_thumbnail_url(cover),
                duration_seconds: row["duration"].as_u64().unwrap_or_default(),
            })
            .expect("normalized BV"),
        );
    }
}

pub(crate) async fn import_page(
    guest: &FavoriteImportClient,
    target: Target,
    page: u32,
    existing: &[String],
) -> Result<crate::fav_import::ImportPage, String> {
    use crate::fav_import::{ImportPage, LIMIT as IMPORT_LIMIT};
    let data = guest
        .public_data(&target.path(page))
        .await
        .map_err(ApiError::message)?;
    let (meta, list, more) = page_data(target, page, &data).map_err(ApiError::message)?;
    let mut snapshot = Snapshot {
        observed: existing
            .iter()
            .map(|s| format!("video:{}", s.to_ascii_lowercase()))
            .collect(),
        ..Default::default()
    };
    let remaining = IMPORT_LIMIT - snapshot.observed.len();
    for row in list {
        if snapshot.tracks.len() >= remaining {
            break;
        }
        snapshot.observe(target, row);
    }
    let duplicates = snapshot.duplicates;
    let truncated = snapshot.tracks.len() >= remaining && (more || snapshot.scanned < list.len());
    Ok(ImportPage {
        media_id: target.fields().3.unwrap(),
        title: meta.title,
        total: meta.total,
        skipped: snapshot.scanned - snapshot.tracks.len() - duplicates,
        duplicates,
        scanned: snapshot.scanned,
        items: snapshot.tracks,
        has_more: more && !truncated,
        truncated,
    })
}

pub(super) async fn load(
    account: &AccountService,
    guest: &FavoriteImportClient,
    target: Target,
    link: &LinkedSource,
    session: Option<Session>,
) -> Result<Snapshot, ApiError> {
    let mut snapshot = Snapshot {
        complete: true,
        private: link.is_private,
        ..Default::default()
    };
    let mut first = None;
    for page in 1..=LIMIT as u32 {
        let path = target.path(page);
        let data = if snapshot.private {
            let auth = session
                .filter(|s| Some(s.uid) == link.account_mid)
                .ok_or(ApiError::Login)?;
            account.data(auth, &path).await?
        } else {
            match guest.public_data(&path).await {
                Err(ApiError::Private) if matches!(target, Target::Favorite(_)) => {
                    let auth = session.ok_or(ApiError::Login)?;
                    if Some(auth.uid) != link.account_mid || page != 1 {
                        return Err(ApiError::Denied);
                    }
                    snapshot.private = true;
                    account.data(auth, &path).await?
                }
                result => result?,
            }
        };
        let (meta, list, more) = page_data(target, page, &data)?;
        if first.as_ref().is_some_and(|prev| prev != &meta) {
            return Err(ApiError::Invalid);
        }
        if matches!(target, Target::Favorite(_))
            && ((snapshot.private
                && meta
                    .owner
                    .is_some_and(|owner| Some(owner) != link.account_mid))
                || (!snapshot.private && meta.attr.is_some_and(|n| n & 1 == 1)))
        {
            return Err(ApiError::Denied);
        }
        snapshot.owner = meta.owner;
        snapshot.title = meta.title.clone();
        snapshot.complete &= list.len() <= LIMIT - snapshot.scanned;
        for row in list.iter().take(LIMIT - snapshot.scanned) {
            snapshot.observe(target, row)
        }
        if !more || snapshot.scanned >= LIMIT || snapshot.scanned as u64 >= meta.total {
            snapshot.complete &=
                !more && snapshot.scanned as u64 == meta.total && meta.total <= LIMIT as u64;
            return Ok(snapshot);
        }
        first = Some(meta);
        if snapshot.private {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        }
    }
    Err(ApiError::Invalid)
}
