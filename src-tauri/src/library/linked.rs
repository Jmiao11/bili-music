pub(crate) mod fetch;
use super::entries::LibraryEntry;
use super::playlists::{
    append_playlist_entries, encode_playlists, insert_empty_playlist, playlists_path,
    read_playlists, Playlist, PlaylistsFile,
};
use super::sync::meta::{
    link_time_key, notify_library_dirty, playlist_item_key, playlist_link_key, read_sync_meta_at,
    sync_meta_path_beside, SyncMetaFile,
};
use super::{normalize_playlist_name, now_millis_u64, PLAYLISTS_FILE, SYNC_META_FILE};
use crate::account::{AccountService, ApiError};
use crate::fav_import::FavoriteImportClient;
use crate::{storage, AppState};
use fetch::{Snapshot, Target};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, LazyLock, Weak};
use tokio::sync::Mutex;

const LINKED_SOURCE_AUTO_REFRESH_INTERVAL_MS: u64 = 6 * 60 * 60 * 1000;
const PARTIAL: &str = "来源未完整读取，仅添加已确认的视频，未标记移除。";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) enum LinkedSourceKind {
    #[serde(rename = "bili-fav")]
    Fav,
    #[serde(rename = "bili-season")]
    Season,
    #[serde(rename = "bili-series")]
    Series,
    #[serde(rename = "bili-toview")]
    ToView,
}

// 同刻冲突取较大值，排除与在源状态分别优先。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LinkedTrackDecision {
    Manual,
    Excluded,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LinkedTrackPresence {
    Removed,
    Active,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LinkedSource {
    pub link_id: String,
    pub kind: LinkedSourceKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_mid: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_mid: Option<u64>,
    #[serde(default)]
    pub is_private: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_title: Option<String>,
    pub linked_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_refreshed_at: Option<u64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub source_tracks: BTreeMap<String, LinkedTrackPresence>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub track_decisions: BTreeMap<String, LinkedTrackDecision>,
}

impl LinkedSource {
    pub(crate) fn new(target: Target, private: bool, account_mid: Option<u64>) -> Self {
        let (kind, media_id, target_mid, collection_id) = target.fields();
        Self {
            link_id: uuid::Uuid::new_v4().to_string(),
            kind,
            media_id,
            target_mid,
            collection_id,
            account_mid,
            is_private: private,
            url: Some(target.url()),
            source_title: None,
            linked_at: now_millis_u64(),
            last_refreshed_at: None,
            source_tracks: BTreeMap::new(),
            track_decisions: BTreeMap::new(),
        }
    }
    fn target(&self) -> Result<Target, String> {
        Target::resolve(
            Some(self.kind),
            None,
            self.media_id.as_deref(),
            self.target_mid,
            self.collection_id.as_deref(),
        )
    }
    pub(super) fn validate(&self) -> Result<(), String> {
        let target = self.target()?;
        if self.link_id.is_empty()
            || self.link_id.contains('/')
            || (self.is_private
                && (self.account_mid.unwrap_or(0) == 0
                    || !matches!(target, Target::Favorite(_) | Target::ToView)))
            || (!self.is_private && target == Target::ToView)
            || self
                .url
                .as_deref()
                .is_some_and(|url| fetch::parse_source(url) != Ok(target))
            || self
                .source_tracks
                .keys()
                .chain(self.track_decisions.keys())
                .any(|k| {
                    let Some(bv) = k.strip_prefix("video:bv") else {
                        return true;
                    };
                    bv.len() != 10
                        || !bv
                            .bytes()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
                })
        {
            return Err("歌单关联数据无效。".into());
        }
        Ok(())
    }
    fn recent(&self, now: u64) -> bool {
        self.last_refreshed_at.is_some_and(|at| {
            at <= now + 60_000 && now.saturating_sub(at) < LINKED_SOURCE_AUTO_REFRESH_INTERVAL_MS
        })
    }
}

impl PlaylistsFile {
    pub(super) fn record_decision(
        &mut self,
        id: &str,
        key: &str,
        decision: LinkedTrackDecision,
        ts: u64,
    ) {
        let Some(link) = self
            .playlists
            .iter_mut()
            .find(|p| p.id == id)
            .and_then(|p| p.linked_source.as_mut())
        else {
            return;
        };
        link.track_decisions.insert(key.to_owned(), decision);
        self.times
            .insert(link_time_key(id, &link.link_id, "decision", key), ts);
        if decision == LinkedTrackDecision::Manual && link.source_tracks.contains_key(key) {
            link.source_tracks
                .insert(key.into(), LinkedTrackPresence::Active);
            self.times
                .insert(link_time_key(id, &link.link_id, "seen", key), ts);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LinkedPlaylistResult {
    pub playlist: Playlist,
    pub playlists: Vec<Playlist>,
    pub added: usize,
    pub skipped: usize,
    pub complete: bool,
    pub warning: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LinkedRefreshStatus {
    Updated,
    UpToDate,
    NeedsLogin,
    Restricted,
    PermissionDenied,
    Incomplete,
    Error,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LinkedPlaylistRefreshResult {
    pub status: LinkedRefreshStatus,
    pub playlist: Option<Playlist>,
    pub playlists: Option<Vec<Playlist>>,
    pub added: usize,
    pub marked_removed: usize,
    pub restored: usize,
    pub message: Option<String>,
}
impl LinkedPlaylistRefreshResult {
    pub(crate) fn empty(status: LinkedRefreshStatus, message: Option<String>) -> Self {
        Self {
            status,
            message,
            playlist: None,
            playlists: None,
            added: 0,
            marked_removed: 0,
            restored: 0,
        }
    }
    fn failure(error: ApiError) -> Self {
        use LinkedRefreshStatus::*;
        Self::empty(
            match error {
                ApiError::Login => NeedsLogin,
                ApiError::Private | ApiError::Denied => PermissionDenied,
                ApiError::Restricted => Restricted,
                ApiError::Invalid => Incomplete,
                _ => Error,
            },
            Some(error.message()),
        )
    }
}

fn edit_library<T>(
    edit: impl FnOnce(&mut PlaylistsFile, &mut SyncMetaFile, u64) -> Result<T, String>,
) -> Result<(T, Vec<Playlist>), String> {
    let guard = storage::lock_storage()?;
    let path = playlists_path(&guard)?;
    let mut file = read_playlists(&guard)?;
    let mut meta = read_sync_meta_at(&guard, &sync_meta_path_beside(&path))?;
    let ts = meta.checked_tick()?;
    let result = edit(&mut file, &mut meta, ts)?;
    let files = [
        (
            PLAYLISTS_FILE.into(),
            encode_playlists(&guard, &path, &file)?,
        ),
        (
            SYNC_META_FILE.into(),
            serde_json::to_vec(&meta).map_err(|_| "无法编码同步记录。")?,
        ),
    ];
    storage::staged_commit(&guard, path.parent().unwrap(), &files)?;
    notify_library_dirty();
    Ok((result, file.playlists))
}

fn apply(
    file: &mut PlaylistsFile,
    meta: &mut SyncMetaFile,
    id: &str,
    mut link: LinkedSource,
    snapshot: Snapshot,
    ts: u64,
) -> Result<LinkedPlaylistRefreshResult, String> {
    use LinkedRefreshStatus::*;
    use LinkedTrackPresence::*;
    let mut result = LinkedPlaylistRefreshResult::empty(UpToDate, None);
    let index = file
        .playlists
        .iter()
        .position(|p| p.id == id)
        .ok_or("歌单不存在。")?;
    let existing: HashSet<_> = file.playlists[index]
        .items
        .iter()
        .map(LibraryEntry::key)
        .collect();
    if snapshot.private && !link.is_private {
        link.is_private = true;
        file.times.insert(playlist_link_key(id), ts);
    }
    if snapshot.complete {
        link.last_refreshed_at = Some(now_millis_u64());
    } else {
        result.status = Incomplete;
        result.message = Some(PARTIAL.into());
    }
    link.source_title = Some(snapshot.title);
    for (key, presence) in &mut link.source_tracks {
        if !existing.contains(key) || link.track_decisions.contains_key(key) {
            continue;
        }
        let next = if snapshot.observed.contains(key) {
            Active
        } else if snapshot.complete {
            Removed
        } else {
            continue;
        };
        if *presence != next {
            if next == Active {
                result.restored += 1
            } else {
                result.marked_removed += 1
            }
            *presence = next;
            file.times
                .insert(link_time_key(id, &link.link_id, "seen", key), ts);
        }
    }
    let mut additions = Vec::new();
    for mut track in snapshot.tracks {
        track.added_at = ts.to_string();
        let entry = LibraryEntry::from(track);
        let key = entry.key();
        if existing.contains(&key)
            || link.track_decisions.get(&key) == Some(&LinkedTrackDecision::Excluded)
        {
            continue;
        }
        additions.push(entry);
        meta.remove_tombstone(&playlist_item_key(id, &key));
        file.times
            .insert(link_time_key(id, &link.link_id, "seen", &key), ts);
        link.source_tracks.insert(key, Active);
    }
    result.added = additions.len();
    if result.added > 0 {
        append_playlist_entries(file, id, additions, ts)?;
    }
    if snapshot.complete && result.added + result.restored + result.marked_removed > 0 {
        result.status = Updated
    }
    file.playlists[index].linked_source = Some(link);
    result.playlist = Some(file.playlists[index].clone());
    Ok(result)
}

fn choose_name(
    file: &PlaylistsFile,
    explicit: Option<String>,
    title: &str,
) -> Result<String, String> {
    let taken = |s: &str| {
        file.playlists
            .iter()
            .any(|p| p.name.trim().to_lowercase() == s.to_lowercase())
    };
    if let Some(name) = explicit {
        let name = normalize_playlist_name(&name)?;
        if taken(&name) {
            return Err("已存在同名歌单，请换个名字。".into());
        }
        return Ok(name);
    }
    let title = super::clean_text(title, "关联歌单");
    for n in 1.. {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!(" ({n})")
        };
        let base = title.chars().take(40 - suffix.len()).collect::<String>();
        let name = format!("{}{suffix}", base.trim_end());
        if !taken(&name) {
            return Ok(name);
        }
    }
    unreachable!()
}

async fn source_lock(target: Target, account: Option<u64>) -> tokio::sync::OwnedMutexGuard<()> {
    static LOCKS: LazyLock<Mutex<HashMap<String, Weak<Mutex<()>>>>> = LazyLock::new(Mutex::default);
    let key = match target {
        Target::Favorite(id) => format!("fav:{id}"),
        Target::Season(mid, id) => format!("season:{mid}:{id}"),
        Target::Series(mid, id) => format!("series:{mid}:{id}"),
        Target::ToView => format!("toview:{}", account.expect("validated watch-later owner")),
    };
    let lock = {
        let mut locks = LOCKS.lock().await;
        locks.retain(|_, v| v.strong_count() > 0);
        let weak = locks.entry(key).or_default();
        weak.upgrade().unwrap_or_else(|| {
            let lock = Arc::new(Mutex::new(()));
            *weak = Arc::downgrade(&lock);
            lock
        })
    };
    lock.lock_owned().await
}

#[tauri::command]
pub(crate) async fn create_linked_playlist(
    state: tauri::State<'_, AppState>,
    kind: Option<LinkedSourceKind>,
    url: Option<String>,
    media_id: Option<String>,
    target_mid: Option<u64>,
    collection_id: Option<String>,
    is_private: Option<bool>,
    name: Option<String>,
) -> Result<LinkedPlaylistResult, String> {
    let target = Target::resolve(
        kind,
        url.as_deref(),
        media_id.as_deref(),
        target_mid,
        collection_id.as_deref(),
    )?;
    create(
        &state.account,
        &state.favorite_import,
        target,
        is_private.unwrap_or(false),
        name,
    )
    .await
}

async fn create(
    account: &AccountService,
    guest: &FavoriteImportClient,
    target: Target,
    private: bool,
    name: Option<String>,
) -> Result<LinkedPlaylistResult, String> {
    let private = private || target == Target::ToView;
    let session = account.session().await.ok();
    if private && session.is_none() {
        return Err(ApiError::Login.message());
    }
    let mid = session.map(|s| s.uid);
    let mut link = LinkedSource::new(target, private, mid.filter(|_| private));
    link.validate()?;
    let _lock = source_lock(target, mid).await;
    let snapshot = fetch::load(account, guest, target, &link, session)
        .await
        .map_err(ApiError::message)?;
    if matches!(target, Target::Favorite(_)) && mid.is_some() && snapshot.owner == mid {
        link.account_mid = mid
    }
    let _guard = match session {
        Some(s) if link.account_mid.is_some() => {
            Some(account.authenticated(s).await.map_err(ApiError::message)?)
        }
        _ => None,
    };
    let scanned = snapshot.scanned;
    let complete = snapshot.complete;
    let (result, playlists) = edit_library(|file, meta, ts| {
        let name = choose_name(file, name, &snapshot.title)?;
        let id = insert_empty_playlist(file, name, ts);
        file.times.insert(playlist_link_key(&id), ts);
        apply(file, meta, &id, link, snapshot, ts)
    })?;
    Ok(LinkedPlaylistResult {
        playlist: result.playlist.unwrap(),
        playlists,
        added: result.added,
        skipped: scanned - result.added,
        complete,
        warning: result.message,
    })
}

#[tauri::command]
pub(crate) async fn refresh_linked_playlist(
    state: tauri::State<'_, AppState>,
    playlist_id: String,
    manual: Option<bool>,
) -> Result<LinkedPlaylistRefreshResult, String> {
    refresh(
        &state.account,
        &state.favorite_import,
        &playlist_id,
        manual.unwrap_or(false),
    )
    .await
}

fn current(file: &PlaylistsFile, id: &str) -> Result<LinkedSource, String> {
    file.playlists
        .iter()
        .find(|p| p.id == id)
        .and_then(|p| p.linked_source.clone())
        .ok_or_else(|| "歌单不存在或已解除关联。".into())
}

// 未完整读取的来源不会更新 last_refreshed_at，只在本次运行内按关联记住，避免每次打开都重新请求。
fn incomplete_attempts() -> std::sync::MutexGuard<'static, HashMap<String, u64>> {
    static ATTEMPTS: LazyLock<std::sync::Mutex<HashMap<String, u64>>> =
        LazyLock::new(Default::default);
    ATTEMPTS.lock().unwrap_or_else(|error| error.into_inner())
}

async fn refresh(
    account: &AccountService,
    guest: &FavoriteImportClient,
    id: &str,
    manual: bool,
) -> Result<LinkedPlaylistRefreshResult, String> {
    let initial = current(&read_playlists(&storage::lock_storage()?)?, id)?;
    let target = initial.target()?;
    let session = account.session().await.ok();
    let _lock = source_lock(target, initial.account_mid).await;
    let original = {
        let file = read_playlists(&storage::lock_storage()?)?;
        let link = current(&file, id)?;
        if link.link_id != initial.link_id
            || link.target()? != target
            || link.account_mid != initial.account_mid
        {
            return Err("歌单关联已更改。".into());
        }
        if link.is_private && session.is_none_or(|s| Some(s.uid) != link.account_mid) {
            return Ok(LinkedPlaylistRefreshResult::failure(ApiError::Login));
        }
        let now = now_millis_u64();
        if !manual
            && file
                .playlists
                .iter()
                .filter_map(|p| p.linked_source.as_ref())
                .any(|l| {
                    l.target() == Ok(target)
                        && (target != Target::ToView || l.account_mid == link.account_mid)
                        && l.recent(now)
                })
        {
            return Ok(LinkedPlaylistRefreshResult::empty(
                LinkedRefreshStatus::UpToDate,
                None,
            ));
        }
        let attempted = incomplete_attempts().get(&link.link_id).copied();
        if !manual
            && attempted
                .is_some_and(|at| now.saturating_sub(at) < LINKED_SOURCE_AUTO_REFRESH_INTERVAL_MS)
        {
            return Ok(LinkedPlaylistRefreshResult::empty(
                LinkedRefreshStatus::Incomplete,
                Some(PARTIAL.into()),
            ));
        }
        link
    };
    let snapshot = match fetch::load(account, guest, target, &original, session).await {
        Ok(v) => v,
        Err(e) => return Ok(LinkedPlaylistRefreshResult::failure(e)),
    };
    if snapshot.complete {
        incomplete_attempts().remove(&original.link_id);
    } else {
        incomplete_attempts().insert(original.link_id.clone(), now_millis_u64());
    }
    let _guard = if snapshot.private {
        match account.authenticated(session.unwrap()).await {
            Ok(guard) => Some(guard),
            Err(e) => return Ok(LinkedPlaylistRefreshResult::failure(e)),
        }
    } else {
        None
    };
    let (mut result, playlists) = edit_library(|file, meta, ts| {
        let link = current(file, id)?;
        if link.link_id != original.link_id
            || link.target()? != target
            || link.account_mid != original.account_mid
            || link.is_private != original.is_private
        {
            return Err("歌单关联已更改。".into());
        }
        apply(file, meta, id, link, snapshot, ts)
    })?;
    result.playlists = Some(playlists);
    Ok(result)
}

#[tauri::command]
pub(crate) fn unlink_playlist(playlist_id: String) -> Result<Vec<Playlist>, String> {
    let (_, playlists) = edit_library(|file, _, ts| {
        let pl = file
            .playlists
            .iter_mut()
            .find(|p| p.id == playlist_id)
            .ok_or("歌单不存在。")?;
        pl.linked_source.take().ok_or("歌单已解除关联。")?;
        file.times.insert(playlist_link_key(&playlist_id), ts);
        let prefix = format!("pl/{playlist_id}/link/");
        file.times.retain(|k, _| !k.starts_with(&prefix));
        Ok(())
    })?;
    Ok(playlists)
}

#[cfg(test)]
mod tests;
