#[cfg(test)]
use super::sync::meta::HIST_CLEARED_AT_KEY;
use super::sync::meta::{
    commit_with_meta, hist_entry_key, normalize_timestamp_str, parse_timestamp_ms,
    read_sync_meta_at, sync_meta_path_beside,
};
use super::{
    clean_text, library_file_path, normalize_bvid, now_string, read_json_or_default,
    write_json_atomic, TrackSnapshotInput, Versioned, PLAY_HISTORY_FILE, SEARCH_HISTORY_FILE,
    VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const MAX_SEARCH_HISTORY_ITEMS: usize = 100;

pub(crate) const MAX_PLAY_HISTORY_ITEMS: usize = 200;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHistoryItem {
    pub keyword: String,
    pub searched_at: String,
    pub count: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayHistoryItem {
    pub bvid: String,
    pub title: String,
    pub uploader: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music_metadata: Option<crate::ranking::MusicMetadata>,
    pub thumbnail_url: String,
    pub duration_seconds: u64,
    pub last_played_at: String,
    pub count: u64,
    #[serde(default)]
    pub last_cid: Option<u64>,
    #[serde(default)]
    pub last_page: Option<u32>,
    #[serde(default)]
    pub last_part_name: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
struct SearchHistoryFile {
    version: u32,
    items: Vec<SearchHistoryItem>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct PlayHistoryFile {
    pub(crate) version: u32,
    pub(crate) items: Vec<PlayHistoryItem>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) times: BTreeMap<String, u64>,
}

impl Default for SearchHistoryFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            items: Vec::new(),
        }
    }
}

impl Default for PlayHistoryFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            items: Vec::new(),
            times: BTreeMap::new(),
        }
    }
}

impl Versioned for SearchHistoryFile {
    fn version(&self) -> u32 {
        self.version
    }
}

impl Versioned for PlayHistoryFile {
    fn version(&self) -> u32 {
        self.version
    }
}

#[tauri::command]
pub fn record_search_history(keyword: String) -> Result<(), String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    record_search_history_at(guard, || search_history_path(guard), keyword)
}

fn record_search_history_at(
    guard: &crate::storage::StorageGuard,
    path: impl Fn() -> Result<PathBuf, String>,
    keyword: String,
) -> Result<(), String> {
    let keyword = normalize_search_keyword(&keyword)?;
    let mut file = read_search_history_at(guard, &path()?)?;
    let key = keyword.to_lowercase();

    if let Some(index) = file
        .items
        .iter()
        .position(|item| item.keyword.to_lowercase() == key)
    {
        let mut item = file.items.remove(index);
        item.keyword = keyword;
        item.searched_at = now_string();
        item.count = item.count.saturating_add(1);
        file.items.insert(0, item);
    } else {
        file.items.insert(
            0,
            SearchHistoryItem {
                keyword,
                searched_at: now_string(),
                count: 1,
            },
        );
    }

    if file.items.len() > MAX_SEARCH_HISTORY_ITEMS {
        file.items.truncate(MAX_SEARCH_HISTORY_ITEMS);
    }
    write_json_atomic(guard, &path()?, &file)
}
pub fn get_search_history() -> Result<Vec<SearchHistoryItem>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    get_search_history_at(guard, || search_history_path(guard))
}

fn get_search_history_at(
    guard: &crate::storage::StorageGuard,
    path: impl Fn() -> Result<PathBuf, String>,
) -> Result<Vec<SearchHistoryItem>, String> {
    Ok(read_search_history_at(guard, &path()?)?.items)
}
/// 清空并交回清掉的记录，供撤销时放回。
#[tauri::command]
pub fn clear_search_history() -> Result<Vec<SearchHistoryItem>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    clear_search_history_at(guard, || search_history_path(guard))
}

fn clear_search_history_at(
    guard: &crate::storage::StorageGuard,
    path: impl Fn() -> Result<PathBuf, String>,
) -> Result<Vec<SearchHistoryItem>, String> {
    let path = path()?;
    // 读不出来也照样清空，只是没有可以放回的。
    let removed = read_search_history_at(guard, &path).unwrap_or_default();
    write_json_atomic(guard, &path, &SearchHistoryFile::default())?;
    Ok(removed.items)
}

/// 撤销清空：和之后新搜的合在一起，仍按时间排序。
#[tauri::command]
pub fn restore_search_history(items: Vec<SearchHistoryItem>) -> Result<(), String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    restore_search_history_at(guard, &search_history_path(guard)?, items)
}

fn restore_search_history_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    items: Vec<SearchHistoryItem>,
) -> Result<(), String> {
    let mut file = read_search_history_at(guard, path)?;
    for mut item in items {
        item.keyword = normalize_search_keyword(&item.keyword)?;
        let key = item.keyword.to_lowercase();
        match file
            .items
            .iter_mut()
            .find(|current| current.keyword.to_lowercase() == key)
        {
            Some(current) => current.count = current.count.saturating_add(item.count),
            None => file.items.push(item),
        }
    }
    file.items
        .sort_by_key(|item| std::cmp::Reverse(parse_timestamp_ms(&item.searched_at)));
    file.items.truncate(MAX_SEARCH_HISTORY_ITEMS);
    write_json_atomic(guard, path, &file)
}
#[tauri::command]
pub fn record_play(
    track: TrackSnapshotInput,
    last_cid: Option<u64>,
    last_page: Option<u32>,
    last_part_name: Option<String>,
) -> Result<(), String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    record_play_with_page_at(
        guard,
        || play_history_path(guard),
        track,
        (last_cid, last_page, last_part_name),
    )
}

#[cfg(test)]
fn record_play_at(
    guard: &crate::storage::StorageGuard,
    path: impl Fn() -> Result<PathBuf, String>,
    track: TrackSnapshotInput,
) -> Result<(), String> {
    record_play_with_page_at(guard, path, track, (None, None, None))
}

fn record_play_with_page_at(
    guard: &crate::storage::StorageGuard,
    path: impl Fn() -> Result<PathBuf, String>,
    track: TrackSnapshotInput,
    position: (Option<u64>, Option<u32>, Option<String>),
) -> Result<(), String> {
    let read_path = path()?;
    let mut file = read_play_history_at(guard, &read_path)?;
    let bvid = normalize_bvid(&track.bvid)?;
    let meta_path = sync_meta_path_beside(&read_path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    apply_play(&mut file, bvid, track, position, ts.to_string());
    let write_path = path()?;
    commit_with_meta(
        guard,
        &write_path,
        serde_json::to_vec(&file).map_err(|_| "无法编码播放记录。")?,
        &meta,
    )
}

pub(crate) fn apply_play(
    file: &mut PlayHistoryFile,
    bvid: String,
    track: TrackSnapshotInput,
    position: (Option<u64>, Option<u32>, Option<String>),
    now: String,
) {
    file.times.remove(&hist_entry_key(&bvid));
    if let Some(index) = file
        .items
        .iter()
        .position(|item| item.bvid.eq_ignore_ascii_case(&bvid))
    {
        let mut item = file.items.remove(index);
        item.bvid = bvid;
        item.title = clean_text(&track.title, "Untitled video");
        item.uploader = clean_text(&track.uploader, "Unknown UP");
        item.music_metadata = track.music_metadata.or(item.music_metadata);
        item.thumbnail_url = track.thumbnail_url.trim().to_owned();
        item.duration_seconds = track.duration_seconds;
        item.last_played_at = now;
        item.count = item.count.saturating_add(1);
        item.last_cid = position.0;
        item.last_page = position.1;
        item.last_part_name = position.2;
        file.items.insert(0, item);
    } else {
        file.items.insert(
            0,
            PlayHistoryItem {
                bvid,
                title: clean_text(&track.title, "Untitled video"),
                uploader: clean_text(&track.uploader, "Unknown UP"),
                music_metadata: track.music_metadata,
                thumbnail_url: track.thumbnail_url.trim().to_owned(),
                duration_seconds: track.duration_seconds,
                last_played_at: now,
                count: 1,
                last_cid: position.0,
                last_page: position.1,
                last_part_name: position.2,
            },
        );
    }

    trim_history(file);
}

fn trim_history(file: &mut PlayHistoryFile) {
    for item in file
        .items
        .drain(MAX_PLAY_HISTORY_ITEMS.min(file.items.len())..)
    {
        file.times.remove(&hist_entry_key(&item.bvid));
    }
}
#[tauri::command]
pub fn get_play_history() -> Result<Vec<PlayHistoryItem>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    get_play_history_at(guard, || play_history_path(guard))
}

fn get_play_history_at(
    guard: &crate::storage::StorageGuard,
    path: impl Fn() -> Result<PathBuf, String>,
) -> Result<Vec<PlayHistoryItem>, String> {
    Ok(read_play_history_at(guard, &path()?)?.items)
}
fn read_search_history_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
) -> Result<SearchHistoryFile, String> {
    read_json_or_default(guard, path)
}

pub(crate) fn read_play_history_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
) -> Result<PlayHistoryFile, String> {
    let mut file: PlayHistoryFile = read_json_or_default(guard, path)?;
    for item in &mut file.items {
        item.last_played_at = normalize_timestamp_str(&item.last_played_at);
    }
    Ok(file)
}

#[tauri::command]
pub fn delete_play_history(bvids: Vec<String>) -> Result<Vec<PlayHistoryItem>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    delete_play_history_at(guard, &play_history_path(guard)?, &bvids)
}

/// 删除并记下墓碑，其他设备同步后也会删掉；之后又播放过的，播放时间比墓碑新，不受影响。
pub(crate) fn delete_play_history_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    bvids: &[String],
) -> Result<Vec<PlayHistoryItem>, String> {
    let keys = bvids
        .iter()
        .map(|bvid| normalize_bvid(bvid).map(|bvid| hist_entry_key(&bvid)))
        .collect::<Result<Vec<_>, _>>()?;
    let mut file = read_play_history_at(guard, path)?;
    let (removed, kept): (Vec<_>, Vec<_>) = file
        .items
        .into_iter()
        .partition(|item| keys.contains(&hist_entry_key(&item.bvid)));
    file.items = kept;
    if removed.is_empty() {
        return Ok(file.items);
    }
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    for item in &removed {
        let key = hist_entry_key(&item.bvid);
        file.times.remove(&key);
        meta.record_tombstone(key, ts);
    }
    commit_with_meta(
        guard,
        path,
        serde_json::to_vec(&file).map_err(|_| "无法编码播放记录。")?,
        &meta,
    )?;
    Ok(file.items)
}

/// 撤销删除：按原来的播放时间放回。期间又播放过的保留新记录。
#[tauri::command]
pub fn restore_play_history(items: Vec<PlayHistoryItem>) -> Result<Vec<PlayHistoryItem>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    restore_play_history_at(guard, &play_history_path(guard)?, items)
}

fn restore_play_history_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    items: Vec<PlayHistoryItem>,
) -> Result<Vec<PlayHistoryItem>, String> {
    let mut file = read_play_history_at(guard, path)?;
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    for mut item in items {
        item.bvid = normalize_bvid(&item.bvid)?;
        let key = hist_entry_key(&item.bvid);
        meta.remove_tombstone(&key);
        if file
            .items
            .iter()
            .any(|current| hist_entry_key(&current.bvid) == key)
        {
            continue;
        }
        file.times.insert(key, ts);
        let played = parse_timestamp_ms(&item.last_played_at);
        let index = file
            .items
            .iter()
            .position(|current| parse_timestamp_ms(&current.last_played_at) < played)
            .unwrap_or(file.items.len());
        file.items.insert(index, item);
    }
    trim_history(&mut file);
    commit_with_meta(
        guard,
        path,
        serde_json::to_vec(&file).map_err(|_| "无法编码播放记录。")?,
        &meta,
    )?;
    Ok(file.items)
}

#[cfg(test)]
pub(crate) fn clear_play_history_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
) -> Result<(), String> {
    let mut file = read_play_history_at(guard, path)?;
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    file.items.clear();
    file.times.clear();
    file.times.insert(HIST_CLEARED_AT_KEY.to_owned(), ts);
    commit_with_meta(
        guard,
        path,
        serde_json::to_vec(&file).map_err(|_| "无法编码播放记录。")?,
        &meta,
    )
}

fn normalize_search_keyword(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() {
        return Err("search keyword cannot be empty".to_owned());
    }
    if value.chars().count() > 100 {
        return Err("search keyword is too long".to_owned());
    }
    Ok(value.to_owned())
}

fn search_history_path(guard: &crate::storage::StorageGuard) -> Result<PathBuf, String> {
    library_file_path(guard, SEARCH_HISTORY_FILE)
}

fn play_history_path(guard: &crate::storage::StorageGuard) -> Result<PathBuf, String> {
    library_file_path(guard, PLAY_HISTORY_FILE)
}

pub(super) fn validate_search_import_json(file_name: &str, bytes: &[u8]) -> Result<(), String> {
    super::validate_json_bytes::<SearchHistoryFile>(file_name, bytes)
}

pub(super) fn validate_play_import_json(file_name: &str, bytes: &[u8]) -> Result<(), String> {
    super::validate_json_bytes::<PlayHistoryFile>(file_name, bytes)
}

#[cfg(test)]
mod tests {
    use super::super::test_support::test_path;
    use super::*;
    use std::fs;

    #[test]
    fn optional_page_history_is_backward_compatible_and_updates_per_bv() {
        // v1.0.0 的原始结构：不拒绝未知字段。
        #[derive(Deserialize, Serialize)]
        #[serde(rename_all = "camelCase")]
        struct LegacyPlayHistoryItem {
            bvid: String,
            title: String,
            uploader: String,
            thumbnail_url: String,
            duration_seconds: u64,
            last_played_at: String,
            count: u64,
        }
        #[derive(Deserialize)]
        struct LegacyPlayHistoryFile {
            version: u32,
            items: Vec<LegacyPlayHistoryItem>,
        }
        let path = test_path();
        let guard = crate::storage::lock_storage().unwrap();
        let old = r#"{"version":1,"items":[{"bvid":"BV1GF4X6MEb1","title":"old","uploader":"up","thumbnailUrl":"","durationSeconds":120,"lastPlayedAt":"1","count":2}]}"#;
        fs::write(&path, old).unwrap();
        let old_items = get_play_history_at(&guard, || Ok(path.clone())).unwrap();
        assert_eq!(
            (
                old_items[0].last_cid,
                old_items[0].last_page,
                &old_items[0].last_part_name
            ),
            (None, None, &None)
        );
        for (cid, page, part) in [(11, 1, "一"), (22, 2, "二")] {
            record_play_with_page_at(
                &guard,
                || Ok(path.clone()),
                history_input("BV1GF4X6MEb1"),
                (Some(cid), Some(page), Some(part.into())),
            )
            .unwrap();
            let items = get_play_history_at(&guard, || Ok(path.clone())).unwrap();
            assert_eq!(items.len(), 1);
            assert_eq!(
                (
                    items[0].last_cid,
                    items[0].last_page,
                    items[0].last_part_name.as_deref()
                ),
                (Some(cid), Some(page), Some(part))
            );
        }
        let new_bytes = fs::read(&path).unwrap();
        let legacy: LegacyPlayHistoryFile = serde_json::from_slice(&new_bytes).unwrap();
        assert_eq!(legacy.version, 1);
        assert_eq!(legacy.items.len(), 1);
        assert_eq!(legacy.items[0].count, 4);
        let mut new_item =
            serde_json::from_slice::<serde_json::Value>(&new_bytes).unwrap()["items"][0].clone();
        for field in ["lastCid", "lastPage", "lastPartName"] {
            new_item.as_object_mut().unwrap().remove(field);
        }
        assert_eq!(serde_json::to_value(&legacy.items[0]).unwrap(), new_item);
        record_play_at(&guard, || Ok(path.clone()), history_input("BV1GF4X6MEb1")).unwrap();
        let item = &get_play_history_at(&guard, || Ok(path.clone())).unwrap()[0];
        assert_eq!(
            (item.last_cid, item.last_page, &item.last_part_name),
            (None, None, &None)
        );
        fs::remove_file(path).unwrap();
    }

    fn history_input(bvid: &str) -> TrackSnapshotInput {
        TrackSnapshotInput {
            bvid: bvid.to_owned(),
            title: " title ".to_owned(),
            uploader: " uploader ".to_owned(),
            music_metadata: None,
            thumbnail_url: " https://example.test/cover ".to_owned(),
            duration_seconds: 123,
        }
    }

    #[test]
    fn deleted_plays_can_be_restored_with_their_time_and_count() {
        let root = test_path();
        fs::create_dir(&root).unwrap();
        let path = root.join("play-history.json");
        let guard = crate::storage::lock_storage().unwrap();
        for bvid in ["BV1GF4X6MEb1", "BV1rW4y1Q7o7", "BV1gB7m6eEHm"] {
            super::record_play_at(&guard, || Ok(path.clone()), history_input(bvid)).unwrap();
        }
        let original = super::get_play_history_at(&guard, || Ok(path.clone())).unwrap();
        assert!(super::delete_play_history_at(&guard, &path, &["av1".to_owned()]).is_err());
        let removed = [original[1].bvid.clone(), original[2].bvid.clone()];
        assert_eq!(
            super::delete_play_history_at(&guard, &path, &removed).unwrap(),
            original[..1]
        );
        // 删除后又播放过的保留新记录，另一条按原来的时间和次数放回。
        super::record_play_at(&guard, || Ok(path.clone()), history_input(&removed[0])).unwrap();
        let restored =
            super::restore_play_history_at(&guard, &path, original[1..].to_vec()).unwrap();
        let order: Vec<_> = restored.iter().map(|item| item.bvid.as_str()).collect();
        assert_eq!(order, ["BV1rW4y1Q7o7", "BV1gB7m6eEHm", "BV1GF4X6MEb1"]);
        assert_ne!(restored[0].last_played_at, original[1].last_played_at);
        assert_eq!(restored[2], original[2]);
        let meta = super::read_sync_meta_at(&guard, &super::sync_meta_path_beside(&path)).unwrap();
        assert!(meta.tombstones.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cleared_search_history_can_be_restored() {
        let path = test_path();
        let guard = crate::storage::lock_storage().unwrap();
        for keyword in ["Jay", "周深"] {
            super::record_search_history_at(&guard, || Ok(path.clone()), keyword.into()).unwrap();
        }
        let removed = super::clear_search_history_at(&guard, || Ok(path.clone())).unwrap();
        assert_eq!(removed.len(), 2);
        super::record_search_history_at(&guard, || Ok(path.clone()), "jay".into()).unwrap();
        super::restore_search_history_at(&guard, &path, removed).unwrap();
        let items = super::get_search_history_at(&guard, || Ok(path.clone())).unwrap();
        let summary: Vec<_> = items
            .iter()
            .map(|i| (i.keyword.as_str(), i.count))
            .collect();
        assert_eq!(summary, [("jay", 2), ("周深", 1)]);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn replay_without_music_fields_preserves_the_original_song_identity() {
        let root = test_path();
        fs::create_dir(&root).unwrap();
        let path = root.join(PLAY_HISTORY_FILE);
        let guard = crate::storage::lock_storage().unwrap();
        let bvid = "BV1GF4X6MEb1";
        let mut song = history_input(bvid);
        song.music_metadata = Some(crate::ranking::MusicMetadata {
            title: "歌名".into(),
            artist: "演唱者".into(),
        });
        for track in [song, history_input(bvid)] {
            record_play_at(&guard, || Ok(path.clone()), track).unwrap();
        }
        let rows = get_play_history_at(&guard, || Ok(path.clone())).unwrap();
        let row = &rows[0];
        assert_eq!(
            (row.title.as_str(), row.uploader.as_str()),
            ("title", "uploader")
        );
        let song = row.music_metadata.as_ref().unwrap();
        assert_eq!(
            (song.title.as_str(), song.artist.as_str()),
            ("歌名", "演唱者")
        );
        fs::remove_dir_all(root).unwrap();
    }

    fn history_search_item(keyword: &str, count: u64) -> super::SearchHistoryItem {
        super::SearchHistoryItem {
            keyword: keyword.to_owned(),
            searched_at: "seed".to_owned(),
            count,
        }
    }

    fn history_play_item(bvid: &str, count: u64) -> super::PlayHistoryItem {
        super::PlayHistoryItem {
            bvid: bvid.to_owned(),
            title: "old title".to_owned(),
            uploader: "old uploader".to_owned(),
            music_metadata: None,
            thumbnail_url: "old cover".to_owned(),
            duration_seconds: 1,
            last_played_at: "seed".to_owned(),
            count,
            last_cid: None,
            last_page: None,
            last_part_name: None,
        }
    }

    #[test]
    fn history_search_normalizes_counts_and_orders() {
        let path = test_path();
        for keyword in [" Alpha ", "Beta", " ALPHA "] {
            super::record_search_history_at(
                &crate::storage::lock_storage().unwrap(),
                || Ok(path.clone()),
                keyword.to_owned(),
            )
            .unwrap();
        }
        let items = super::get_search_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!((&*items[0].keyword, items[0].count), ("ALPHA", 2));
        assert_eq!((&*items[1].keyword, items[1].count), ("Beta", 1));
        assert!(items
            .iter()
            .all(|item| item.searched_at.parse::<u128>().is_ok()));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn history_search_get_preserves_order_and_record_truncates() {
        let path = test_path();
        let file = super::SearchHistoryFile {
            version: VERSION,
            items: (0..105)
                .map(|i| history_search_item(&format!("key{i}"), 1))
                .collect(),
        };
        write_json_atomic(&crate::storage::lock_storage().unwrap(), &path, &file).unwrap();
        let before = super::get_search_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert_eq!(before.len(), 105);
        assert_eq!(before[0].keyword, "key0");
        assert_eq!(before[104].keyword, "key104");
        super::record_search_history_at(
            &crate::storage::lock_storage().unwrap(),
            || Ok(path.clone()),
            "new".to_owned(),
        )
        .unwrap();
        let after = super::get_search_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert_eq!(after.len(), 100);
        assert_eq!(after[0].keyword, "new");
        assert_eq!(after[99].keyword, "key98");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn history_search_saturates_counts_but_does_not_trim_stored_keys() {
        let path = test_path();
        let mut file = super::SearchHistoryFile {
            version: VERSION,
            items: vec![history_search_item("Alpha", u64::MAX)],
        };
        write_json_atomic(&crate::storage::lock_storage().unwrap(), &path, &file).unwrap();
        super::record_search_history_at(
            &crate::storage::lock_storage().unwrap(),
            || Ok(path.clone()),
            "alpha".to_owned(),
        )
        .unwrap();
        assert_eq!(
            super::get_search_history_at(&crate::storage::lock_storage().unwrap(), || Ok(
                path.clone()
            ))
            .unwrap()[0]
                .count,
            u64::MAX
        );
        file.items[0].keyword = " Alpha ".to_owned();
        write_json_atomic(&crate::storage::lock_storage().unwrap(), &path, &file).unwrap();
        super::record_search_history_at(
            &crate::storage::lock_storage().unwrap(),
            || Ok(path.clone()),
            " alpha ".to_owned(),
        )
        .unwrap();
        let items = super::get_search_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!((&*items[0].keyword, items[0].count), ("alpha", 1));
        assert_eq!(items[1].keyword, " Alpha ");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn history_search_rejects_input_before_resolving_path() {
        let calls = std::cell::Cell::new(0);
        for keyword in ["".to_owned(), " \n\t ".to_owned(), "音".repeat(101)] {
            let error = super::record_search_history_at(
                &crate::storage::lock_storage().unwrap(),
                || {
                    calls.set(calls.get() + 1);
                    Err("path failure".to_owned())
                },
                keyword,
            )
            .unwrap_err();
            assert!(error.starts_with("search keyword"));
        }
        assert_eq!(calls.get(), 0);
        assert_eq!(
            super::record_search_history_at(
                &crate::storage::lock_storage().unwrap(),
                || {
                    calls.set(calls.get() + 1);
                    Err("path failure".to_owned())
                },
                "音".repeat(100)
            )
            .unwrap_err(),
            "path failure"
        );
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn history_search_preserves_bad_files_and_clear_replaces_them() {
        let path = test_path();
        assert!(
            super::get_search_history_at(&crate::storage::lock_storage().unwrap(), || Ok(
                path.clone()
            ))
            .unwrap()
            .is_empty()
        );
        for bytes in ["{broken", r#"{"version":999,"items":[]}"#] {
            fs::write(&path, bytes).unwrap();
            assert!(
                super::get_search_history_at(&crate::storage::lock_storage().unwrap(), || Ok(
                    path.clone()
                ))
                .is_err()
            );
            assert!(super::record_search_history_at(
                &crate::storage::lock_storage().unwrap(),
                || Ok(path.clone()),
                "valid".to_owned()
            )
            .is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
            super::clear_search_history_at(&crate::storage::lock_storage().unwrap(), || {
                Ok(path.clone())
            })
            .unwrap();
            assert!(
                super::get_search_history_at(&crate::storage::lock_storage().unwrap(), || Ok(
                    path.clone()
                ))
                .unwrap()
                .is_empty()
            );
            let file: super::SearchHistoryFile =
                read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
            assert_eq!(file.version, VERSION);
        }
        fs::remove_file(&path).unwrap();
        super::clear_search_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert!(path.exists());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn history_play_normalizes_counts_updates_and_orders() {
        let path = test_path();
        for bvid in [" BV1GF4X6MEb1 ", "BV1rW4y1Q7o7"] {
            super::record_play_at(
                &crate::storage::lock_storage().unwrap(),
                || Ok(path.clone()),
                history_input(bvid),
            )
            .unwrap();
        }
        let mut input = history_input(" BV1gf4x6meb1 ");
        input.title = " \t ".to_owned();
        input.uploader.clear();
        input.duration_seconds = 456;
        super::record_play_at(
            &crate::storage::lock_storage().unwrap(),
            || Ok(path.clone()),
            input,
        )
        .unwrap();
        let items = super::get_play_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!((&*items[0].bvid, items[0].count), ("BV1gf4x6meb1", 2));
        assert_eq!(items[0].title, "Untitled video");
        assert_eq!(items[0].uploader, "Unknown UP");
        assert_eq!(items[0].thumbnail_url, "https://example.test/cover");
        assert_eq!(items[0].duration_seconds, 456);
        assert!(items[0].last_played_at.parse::<u128>().is_ok());
        assert_eq!((&*items[1].bvid, items[1].count), ("BV1rW4y1Q7o7", 1));
        assert_eq!(items[1].title, "title");
        assert_eq!(items[1].uploader, "uploader");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn history_play_get_preserves_order_and_record_truncates() {
        let path = test_path();
        let file = super::PlayHistoryFile {
            version: VERSION,
            items: (0..205)
                .map(|i| history_play_item(&format!("BV{i:010}"), 1))
                .collect(),
            times: BTreeMap::new(),
        };
        write_json_atomic(&crate::storage::lock_storage().unwrap(), &path, &file).unwrap();
        let before = super::get_play_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert_eq!(before.len(), 205);
        assert_eq!(before[0].bvid, "BV0000000000");
        assert_eq!(before[204].bvid, "BV0000000204");
        super::record_play_at(
            &crate::storage::lock_storage().unwrap(),
            || Ok(path.clone()),
            history_input("BV1GF4X6MEb1"),
        )
        .unwrap();
        let after = super::get_play_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert_eq!(after.len(), 200);
        assert_eq!(after[0].bvid, "BV1GF4X6MEb1");
        assert_eq!(after[199].bvid, "BV0000000198");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn history_play_saturates_counts_but_does_not_trim_stored_keys() {
        let path = test_path();
        let mut file = super::PlayHistoryFile {
            version: VERSION,
            items: vec![history_play_item("BV1GF4X6MEb1", u64::MAX)],
            times: BTreeMap::new(),
        };
        write_json_atomic(&crate::storage::lock_storage().unwrap(), &path, &file).unwrap();
        super::record_play_at(
            &crate::storage::lock_storage().unwrap(),
            || Ok(path.clone()),
            history_input("BV1GF4X6MEb1"),
        )
        .unwrap();
        assert_eq!(
            super::get_play_history_at(&crate::storage::lock_storage().unwrap(), || Ok(
                path.clone()
            ))
            .unwrap()[0]
                .count,
            u64::MAX
        );
        file.items[0].bvid = " BV1GF4X6MEb1 ".to_owned();
        write_json_atomic(&crate::storage::lock_storage().unwrap(), &path, &file).unwrap();
        super::record_play_at(
            &crate::storage::lock_storage().unwrap(),
            || Ok(path.clone()),
            history_input(" BV1GF4X6MEb1 "),
        )
        .unwrap();
        let items = super::get_play_history_at(&crate::storage::lock_storage().unwrap(), || {
            Ok(path.clone())
        })
        .unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!((&*items[0].bvid, items[0].count), ("BV1GF4X6MEb1", 1));
        assert_eq!(items[1].bvid, " BV1GF4X6MEb1 ");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn history_play_reads_before_validating_and_preserves_bad_files() {
        let path = test_path();
        assert!(
            super::get_play_history_at(&crate::storage::lock_storage().unwrap(), || Ok(
                path.clone()
            ))
            .unwrap()
            .is_empty()
        );
        assert_eq!(
            super::record_play_at(
                &crate::storage::lock_storage().unwrap(),
                || Err("path failure".to_owned()),
                history_input("av123")
            )
            .unwrap_err(),
            "path failure"
        );
        for bytes in ["{broken", r#"{"version":999,"items":[]}"#] {
            fs::write(&path, bytes).unwrap();
            let error = super::record_play_at(
                &crate::storage::lock_storage().unwrap(),
                || Ok(path.clone()),
                history_input("av123"),
            )
            .unwrap_err();
            assert!(!error.starts_with("无效的 BV 号"));
            assert!(
                super::get_play_history_at(&crate::storage::lock_storage().unwrap(), || Ok(
                    path.clone()
                ))
                .is_err()
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
        }
        fs::remove_file(&path).unwrap();
        for bvid in ["", "av123", "bv1GF4X6MEb1"] {
            assert!(super::record_play_at(
                &crate::storage::lock_storage().unwrap(),
                || Ok(path.clone()),
                history_input(bvid)
            )
            .unwrap_err()
            .starts_with("无效的 BV 号"));
            assert!(!path.exists());
        }
    }

    #[test]
    fn history_record_resolves_path_twice_and_get_clear_once() {
        let path = test_path();
        let calls = std::cell::Cell::new(0);
        let resolve = || {
            calls.set(calls.get() + 1);
            Ok(path.clone())
        };
        super::record_search_history_at(
            &crate::storage::lock_storage().unwrap(),
            resolve,
            "valid".to_owned(),
        )
        .unwrap();
        assert_eq!(calls.replace(0), 2);
        super::get_search_history_at(&crate::storage::lock_storage().unwrap(), resolve).unwrap();
        assert_eq!(calls.replace(0), 1);
        super::clear_search_history_at(&crate::storage::lock_storage().unwrap(), resolve).unwrap();
        assert_eq!(calls.replace(0), 1);
        fs::remove_file(&path).unwrap();
        super::record_play_at(
            &crate::storage::lock_storage().unwrap(),
            resolve,
            history_input("BV1GF4X6MEb1"),
        )
        .unwrap();
        assert_eq!(calls.replace(0), 2);
        super::get_play_history_at(&crate::storage::lock_storage().unwrap(), resolve).unwrap();
        assert_eq!(calls.get(), 1);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn record_play_accepts_fractional_duration_and_stores_rounded_seconds() {
        let input: crate::library::TrackSnapshotInput = serde_json::from_str(
            &include_str!("../../../tests/fixtures/contract/input-track-snapshot.json")
                .replace("\"durationSeconds\":120", "\"durationSeconds\":120.5"),
        )
        .unwrap();
        let path = test_path();
        let guard = crate::storage::lock_storage().unwrap();
        super::record_play_at(&guard, || Ok(path.clone()), input).unwrap();
        let items = super::get_play_history_at(&guard, || Ok(path.clone())).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].duration_seconds, 121);
        fs::remove_file(path).unwrap();
    }
}
