use super::entries::{
    backup_before_v2, decode_entries, decode_restored, entries_json, entries_version,
    normalize_entry_timestamps, LibraryEntry, RestoredEntry,
};
use super::linked::{LinkedSource, LinkedTrackDecision};
use super::sync::meta::{
    commit_with_meta, normalize_timestamp_str, playlist_item_key, playlist_item_pos_key,
    playlist_key, playlist_name_key, playlist_pos_key, playlist_prefix, playlist_source_key,
    read_sync_meta_at, sync_meta_path_beside,
};
use super::sync::pos::{generate_initial_positions, needs_rebalance, pos_after, pos_between};
use super::{
    library_file_path, normalize_bvid, normalize_playlist_name, read_json_or_default,
    snapshot_from_input_at, TrackSnapshot, TrackSnapshotInput, Versioned, PLAYLISTS_FILE, VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSource {
    pub kind: String,
    pub media_id: String,
    pub url: String,
    pub imported_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub items: Vec<LibraryEntry>,
    /// 导入来源（如 B 站收藏夹）。手动新建或旧版本数据为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<PlaylistSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_source: Option<LinkedSource>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(try_from = "PlaylistsWire")]
pub(crate) struct PlaylistsFile {
    pub(crate) version: u32,
    pub(crate) playlists: Vec<Playlist>,
    pub(crate) times: BTreeMap<String, u64>,
    pub(crate) positions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlaylistWire {
    id: String,
    name: String,
    created_at: String,
    items: Vec<serde_json::Value>,
    #[serde(default)]
    source: Option<PlaylistSource>,
    #[serde(default)]
    linked_source: Option<LinkedSource>,
}
#[derive(Deserialize)]
struct PlaylistsWire {
    version: u32,
    playlists: Vec<PlaylistWire>,
    #[serde(default)]
    times: BTreeMap<String, u64>,
    #[serde(default)]
    positions: BTreeMap<String, String>,
}
impl TryFrom<PlaylistsWire> for PlaylistsFile {
    type Error = String;
    fn try_from(wire: PlaylistsWire) -> Result<Self, String> {
        let playlists = wire
            .playlists
            .into_iter()
            .map(|playlist| {
                if let Some(link) = &playlist.linked_source {
                    link.validate()?;
                }
                let mut items = decode_entries(wire.version, playlist.items)?;
                for entry in &mut items {
                    normalize_entry_timestamps(entry);
                }
                let source = playlist.source.map(|mut s| {
                    s.imported_at = normalize_timestamp_str(&s.imported_at);
                    s
                });
                Ok(Playlist {
                    id: playlist.id,
                    name: playlist.name,
                    created_at: normalize_timestamp_str(&playlist.created_at),
                    items,
                    linked_source: playlist.linked_source,
                    source,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(Self {
            version: wire.version,
            playlists,
            times: wire.times,
            positions: super::sync::pos::valid_positions(wire.positions),
        })
    }
}
impl Serialize for PlaylistsFile {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let version = if self
            .playlists
            .iter()
            .any(|p| entries_version(&p.items) == 2)
        {
            2
        } else {
            1
        };
        let playlists = self.playlists.iter().map(|playlist| {
            let items = entries_json(&playlist.items, version)?;
            let mut value = serde_json::json!({"id":playlist.id,"name":playlist.name,"createdAt":playlist.created_at,"items":items});
            if let Some(source) = &playlist.source {
                value["source"] = serde_json::to_value(source).map_err(serde::ser::Error::custom)?;
            }
            if let Some(link) = &playlist.linked_source {
                value["linkedSource"] = serde_json::to_value(link).map_err(serde::ser::Error::custom)?;
            }
            Ok(value)
        }).collect::<Result<Vec<serde_json::Value>, serde_json::Error>>().map_err(serde::ser::Error::custom)?;
        let mut object = serde_json::json!({"version": version, "playlists": playlists});
        if !self.times.is_empty() {
            object["times"] =
                serde_json::to_value(&self.times).map_err(serde::ser::Error::custom)?;
        }
        if !self.positions.is_empty() {
            object["positions"] =
                serde_json::to_value(&self.positions).map_err(serde::ser::Error::custom)?;
        }
        object.serialize(serializer)
    }
}
pub(super) fn write_playlists(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    file: &PlaylistsFile,
) -> Result<(), String> {
    encode_playlists(guard, path, file)?;
    super::write_json_atomic(guard, path, file)
}
pub(super) fn encode_playlists(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    file: &PlaylistsFile,
) -> Result<Vec<u8>, String> {
    let bytes = serde_json::to_vec(file).map_err(|_| "无法编码歌单资料库。")?;
    validate_import_json("playlists.json", &bytes)?;
    if file
        .playlists
        .iter()
        .any(|p| entries_version(&p.items) == 2)
    {
        backup_before_v2(guard, path)?;
    }
    Ok(bytes)
}

impl Default for PlaylistsFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            playlists: Vec::new(),
            times: BTreeMap::new(),
            positions: BTreeMap::new(),
        }
    }
}

pub(super) fn ensure_playlist_order_positions(file: &mut PlaylistsFile) {
    if file.playlists.is_empty() {
        return;
    }
    let has_any = file
        .playlists
        .iter()
        .any(|p| file.positions.contains_key(&playlist_key(&p.id)));
    if !has_any {
        for (pl, pos) in file
            .playlists
            .iter()
            .zip(generate_initial_positions(file.playlists.len()))
        {
            file.positions.insert(playlist_key(&pl.id), pos);
        }
        return;
    }
    let mut max_pos = file
        .playlists
        .iter()
        .filter_map(|p| file.positions.get(&playlist_key(&p.id)).cloned())
        .max();
    for pl in &file.playlists {
        let key = playlist_key(&pl.id);
        if !file.positions.contains_key(&key) {
            let next = pos_after(max_pos.as_deref());
            max_pos = Some(next.clone());
            file.positions.insert(key, next);
        }
    }
}

fn rebalance_playlist_order_positions(file: &mut PlaylistsFile, ts: u64) {
    let fresh = generate_initial_positions(file.playlists.len());
    for (pl, new_pos) in file.playlists.iter().zip(fresh) {
        let pos_map_key = playlist_key(&pl.id);
        let changed = file
            .positions
            .get(&pos_map_key)
            .is_none_or(|old| old != &new_pos);
        if changed {
            file.positions.insert(pos_map_key, new_pos);
            file.times.insert(playlist_pos_key(&pl.id), ts);
        }
    }
}

fn sort_playlists_by_pos(file: &mut PlaylistsFile) {
    let positions = &file.positions;
    file.playlists.sort_by(|a, b| {
        let ka = playlist_key(&a.id);
        let kb = playlist_key(&b.id);
        let pa = positions.get(&ka).map(String::as_str).unwrap_or("");
        let pb = positions.get(&kb).map(String::as_str).unwrap_or("");
        pa.cmp(pb).then_with(|| a.id.cmp(&b.id))
    });
}

pub(super) fn ensure_playlist_item_positions(file: &mut PlaylistsFile, id: &str) {
    let Some(playlist) = file.playlists.iter().find(|p| p.id == id) else {
        return;
    };
    if playlist.items.is_empty() {
        return;
    }
    let has_any = playlist.items.iter().any(|e| {
        file.positions
            .contains_key(&playlist_item_key(id, &e.key()))
    });
    if !has_any {
        for (entry, pos) in playlist
            .items
            .iter()
            .zip(generate_initial_positions(playlist.items.len()))
        {
            file.positions
                .insert(playlist_item_key(id, &entry.key()), pos);
        }
        return;
    }
    let mut max_pos = playlist
        .items
        .iter()
        .filter_map(|e| {
            file.positions
                .get(&playlist_item_key(id, &e.key()))
                .cloned()
        })
        .max();
    for entry in &playlist.items {
        let map_key = playlist_item_key(id, &entry.key());
        if !file.positions.contains_key(&map_key) {
            let next = pos_after(max_pos.as_deref());
            max_pos = Some(next.clone());
            file.positions.insert(map_key, next);
        }
    }
}

pub(super) fn rebalance_playlist_item_positions(file: &mut PlaylistsFile, id: &str, ts: u64) {
    let Some(items_keys) = file
        .playlists
        .iter()
        .find(|p| p.id == id)
        .map(|p| p.items.iter().map(LibraryEntry::key).collect::<Vec<_>>())
    else {
        return;
    };
    let fresh = generate_initial_positions(items_keys.len());
    for (entry_key, new_pos) in items_keys.into_iter().zip(fresh) {
        let map_key = playlist_item_key(id, &entry_key);
        let changed = file
            .positions
            .get(&map_key)
            .is_none_or(|old| old != &new_pos);
        if changed {
            file.positions.insert(map_key, new_pos);
            file.times.insert(playlist_item_pos_key(id, &entry_key), ts);
        }
    }
}

pub(super) fn sort_playlist_items_by_pos(file: &mut PlaylistsFile, id: &str) {
    let positions = &file.positions;
    if let Some(playlist) = file.playlists.iter_mut().find(|p| p.id == id) {
        playlist.items.sort_by(|a, b| {
            let ka = a.key();
            let kb = b.key();
            let pa = positions
                .get(&playlist_item_key(id, &ka))
                .map(String::as_str)
                .unwrap_or("");
            let pb = positions
                .get(&playlist_item_key(id, &kb))
                .map(String::as_str)
                .unwrap_or("");
            pa.cmp(pb).then_with(|| ka.cmp(&kb))
        });
    }
}

pub(super) fn append_playlist_entry(
    file: &mut PlaylistsFile,
    id: &str,
    entry: LibraryEntry,
    ts: u64,
) -> Result<(), String> {
    append_playlist_entries(file, id, [entry], ts)
}

pub(super) fn append_playlist_entries(
    file: &mut PlaylistsFile,
    id: &str,
    entries: impl IntoIterator<Item = LibraryEntry>,
    ts: u64,
) -> Result<(), String> {
    ensure_playlist_item_positions(file, id);
    let index = file
        .playlists
        .iter()
        .position(|p| p.id == id)
        .ok_or("歌单不存在。")?;
    let mut last = file.playlists[index]
        .items
        .iter()
        .filter_map(|e| file.positions.get(&playlist_item_key(id, &e.key())))
        .max()
        .cloned();
    for entry in entries {
        let pos = pos_after(last.as_deref());
        let key = entry.key();
        let full_key = playlist_item_key(id, &key);
        file.playlists[index].items.push(entry);
        file.times.insert(full_key.clone(), ts);
        file.times.insert(playlist_item_pos_key(id, &key), ts);
        file.positions.insert(full_key.clone(), pos.clone());
        if needs_rebalance(&pos) {
            rebalance_playlist_item_positions(file, id, ts);
            last = file.positions.get(&full_key).cloned();
        } else {
            last = Some(pos)
        }
    }
    sort_playlist_items_by_pos(file, id);
    Ok(())
}

#[tauri::command]
pub fn reorder_playlist(from_index: usize, to_index: usize) -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    reorder_playlist_at(guard, &playlists_path(guard)?, from_index, to_index)
}

fn reorder_playlist_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    from_index: usize,
    to_index: usize,
) -> Result<Vec<Playlist>, String> {
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    if from_index >= file.playlists.len() || to_index >= file.playlists.len() {
        return Err("歌单下标越界。".to_owned());
    }
    if from_index == to_index {
        return Ok(file.playlists);
    }
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    ensure_playlist_order_positions(&mut file);
    let playlist = file.playlists.remove(from_index);
    let moved_id = playlist.id.clone();
    file.playlists.insert(to_index, playlist);
    let before = (to_index > 0)
        .then(|| {
            file.positions
                .get(&playlist_key(&file.playlists[to_index - 1].id))
                .cloned()
        })
        .flatten();
    let after = (to_index + 1 < file.playlists.len())
        .then(|| {
            file.positions
                .get(&playlist_key(&file.playlists[to_index + 1].id))
                .cloned()
        })
        .flatten();
    match pos_between(before.as_deref(), after.as_deref()) {
        Ok(new_pos) if !needs_rebalance(&new_pos) => {
            file.positions.insert(playlist_key(&moved_id), new_pos);
            file.times.insert(playlist_pos_key(&moved_id), ts);
        }
        _ => rebalance_playlist_order_positions(&mut file, ts),
    }
    sort_playlists_by_pos(&mut file);
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(file.playlists)
}

#[tauri::command]
pub fn list_playlists() -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    Ok(read_playlists(guard)?.playlists)
}

#[tauri::command]
pub fn create_playlist(name: String) -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    create_playlist_at(guard, &playlists_path(guard)?, name)
}

fn create_playlist_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    name: String,
) -> Result<Vec<Playlist>, String> {
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    let name = normalize_playlist_name(&name)?;
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    let id = insert_empty_playlist(&mut file, name, ts);
    meta.remove_tombstone(&playlist_key(&id));
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(file.playlists)
}
pub(super) fn insert_empty_playlist(file: &mut PlaylistsFile, name: String, ts: u64) -> String {
    ensure_playlist_order_positions(file);
    let max_pos = file
        .playlists
        .iter()
        .filter_map(|p| file.positions.get(&playlist_key(&p.id)))
        .max()
        .cloned();
    let new_pos = pos_after(max_pos.as_deref());
    let id = format!("{ts}-{}", Uuid::new_v4().simple());
    file.playlists.push(Playlist {
        id: id.clone(),
        name,
        created_at: ts.to_string(),
        items: Vec::new(),
        linked_source: None,
        source: None,
    });
    file.times.insert(playlist_key(&id), ts);
    file.times.insert(playlist_name_key(&id), ts);
    file.times.insert(playlist_source_key(&id), ts);
    if needs_rebalance(&new_pos) {
        file.positions.insert(playlist_key(&id), new_pos);
        rebalance_playlist_order_positions(file, ts);
    } else {
        file.positions.insert(playlist_key(&id), new_pos);
        file.times.insert(playlist_pos_key(&id), ts);
    }
    sort_playlists_by_pos(file);
    id
}

#[tauri::command]
pub fn rename_playlist(id: String, name: String) -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    rename_playlist_at(guard, &playlists_path(guard)?, id, name)
}

fn rename_playlist_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    id: String,
    name: String,
) -> Result<Vec<Playlist>, String> {
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    let name = normalize_playlist_name(&name)?;
    let playlist = find_playlist_mut(&mut file, &id)?;
    playlist.name = name;
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    file.times.insert(playlist_name_key(&id), ts);
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(file.playlists)
}

#[tauri::command]
pub fn delete_playlist(id: String) -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    delete_playlist_at(guard, &playlists_path(guard)?, id)
}

fn delete_playlist_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    id: String,
) -> Result<Vec<Playlist>, String> {
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    let original_len = file.playlists.len();
    file.playlists.retain(|playlist| playlist.id != id);
    if file.playlists.len() == original_len {
        return Err("歌单不存在。".to_owned());
    }
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    let pl_key = playlist_key(&id);
    let prefix = playlist_prefix(&id);
    file.times
        .retain(|key, _| key != &pl_key && !key.starts_with(&prefix));
    file.positions
        .retain(|key, _| key != &pl_key && !key.starts_with(&prefix));
    meta.record_tombstone(pl_key, ts);
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(file.playlists)
}

#[tauri::command]
pub fn add_to_playlist(id: String, track: TrackSnapshotInput) -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    add_to_playlist_at(guard, &playlists_path(guard)?, id, track)
}

fn add_to_playlist_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    id: String,
    track: TrackSnapshotInput,
) -> Result<Vec<Playlist>, String> {
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    let snapshot = snapshot_from_input_at(track, ts.to_string())?;
    let playlist = find_playlist_mut(&mut file, &id)?;
    if playlist
        .items
        .iter()
        .any(|item| item.is_video(&snapshot.bvid))
    {
        return Err(format!("歌曲已在歌单“{}”中。", playlist.name));
    }
    let entry: LibraryEntry = snapshot.into();
    file.record_decision(&id, &entry.key(), LinkedTrackDecision::Manual, ts);
    let item_key = playlist_item_key(&id, &entry.key());
    append_playlist_entry(&mut file, &id, entry, ts)?;
    meta.remove_tombstone(&item_key);
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(file.playlists)
}

#[tauri::command]
pub fn remove_from_playlist(id: String, bvid: String) -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    remove_from_playlist_at(guard, &playlists_path(guard)?, id, bvid)
}

fn remove_from_playlist_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    id: String,
    bvid: String,
) -> Result<Vec<Playlist>, String> {
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    let bvid = normalize_bvid(&bvid)?;
    let playlist = find_playlist_mut(&mut file, &id)?;
    let removed: Vec<String> = playlist
        .items
        .iter()
        .filter(|item| item.is_video(&bvid))
        .map(LibraryEntry::key)
        .collect();
    let original_len = playlist.items.len();
    playlist.items.retain(|item| !item.is_video(&bvid));
    if playlist.items.len() == original_len {
        return Err("歌曲不在这个歌单中。".to_owned());
    }
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    for entry_key in removed {
        file.record_decision(&id, &entry_key, LinkedTrackDecision::Excluded, ts);
        let item_key = playlist_item_key(&id, &entry_key);
        file.times.remove(&item_key);
        file.times.remove(&playlist_item_pos_key(&id, &entry_key));
        file.positions.remove(&item_key);
        meta.record_tombstone(item_key, ts);
    }
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(file.playlists)
}

#[tauri::command]
pub fn reorder_playlist_item(
    id: String,
    from_index: usize,
    to_index: usize,
) -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    reorder_playlist_item_at(guard, &playlists_path(guard)?, &id, from_index, to_index)
}

fn reorder_playlist_item_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    id: &str,
    from_index: usize,
    to_index: usize,
) -> Result<Vec<Playlist>, String> {
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    let len = find_playlist_mut(&mut file, id)?.items.len();
    if from_index >= len || to_index >= len {
        return Err("歌单歌曲下标越界。".to_owned());
    }
    if from_index == to_index {
        return Ok(file.playlists);
    }
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    ensure_playlist_item_positions(&mut file, id);
    let item = find_playlist_mut(&mut file, id)?.items.remove(from_index);
    insert_playlist_item_at(&mut file, id, to_index, item, ts)?;
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(file.playlists)
}

/// 插到指定位置，并给它一个落在前后两项之间的位置键。
fn insert_playlist_item_at(
    file: &mut PlaylistsFile,
    id: &str,
    index: usize,
    entry: LibraryEntry,
    ts: u64,
) -> Result<(), String> {
    let entry_key = entry.key();
    let playlist = find_playlist_mut(file, id)?;
    playlist.items.insert(index, entry);
    let neighbor_key = |at: Option<usize>| {
        at.and_then(|at| playlist.items.get(at))
            .map(|entry| playlist_item_key(id, &entry.key()))
    };
    let (before, after) = (
        neighbor_key(index.checked_sub(1)),
        neighbor_key(Some(index + 1)),
    );
    let before = before.and_then(|key| file.positions.get(&key).cloned());
    let after = after.and_then(|key| file.positions.get(&key).cloned());
    match pos_between(before.as_deref(), after.as_deref()) {
        Ok(new_pos) if !needs_rebalance(&new_pos) => {
            file.positions
                .insert(playlist_item_key(id, &entry_key), new_pos);
            file.times.insert(playlist_item_pos_key(id, &entry_key), ts);
        }
        _ => rebalance_playlist_item_positions(file, id, ts),
    }
    sort_playlist_items_by_pos(file, id);
    Ok(())
}

/// 撤销移出歌单：放回原来的位置，保留原来的加入时间；关联歌单也不再把它当成手动排除。
#[tauri::command]
pub fn restore_playlist_items(
    id: String,
    items: Vec<RestoredEntry>,
) -> Result<Vec<Playlist>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    restore_playlist_items_at(guard, &playlists_path(guard)?, &id, items)
}

fn restore_playlist_items_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    id: &str,
    items: Vec<RestoredEntry>,
) -> Result<Vec<Playlist>, String> {
    let restored = decode_restored(items)?;
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    ensure_playlist_item_positions(&mut file, id);
    for (index, entry) in restored {
        let entry_key = entry.key();
        let items = &find_playlist_mut(&mut file, id)?.items;
        if items.iter().any(|item| item.key() == entry_key) {
            continue;
        }
        let index = index.min(items.len());
        let is_video = entry.video().is_some();
        insert_playlist_item_at(&mut file, id, index, entry, ts)?;
        let item_key = playlist_item_key(id, &entry_key);
        file.times.insert(item_key.clone(), ts);
        meta.remove_tombstone(&item_key);
        if is_video {
            file.record_decision(id, &entry_key, LinkedTrackDecision::Manual, ts);
        }
    }
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(file.playlists)
}

pub(super) fn read_playlists(
    guard: &crate::storage::StorageGuard,
) -> Result<PlaylistsFile, String> {
    read_json_or_default(guard, &playlists_path(guard)?)
}

impl Versioned for PlaylistsFile {
    fn version(&self) -> u32 {
        self.version
    }
    fn ensure_supported_version(&self, path: &Path) -> Result<(), String> {
        if self.version == 1 || self.version == 2 {
            Ok(())
        } else {
            Err(format!(
                "{} 的数据版本 {} 暂不支持。",
                path.display(),
                self.version
            ))
        }
    }
}

// Import uses the same reader, normalization and atomic writer as add_to_playlist.
#[tauri::command]
pub fn create_imported_playlist(
    name: String,
    tracks: Vec<TrackSnapshotInput>,
    source_url: Option<String>,
) -> Result<Playlist, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    create_imported_playlist_at(guard, &playlists_path(guard)?, name, tracks, source_url)
}

fn create_imported_playlist_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    name: String,
    tracks: Vec<TrackSnapshotInput>,
    source_url: Option<String>,
) -> Result<Playlist, String> {
    // 仅在导入时校验并保存原始收藏夹链接，不发起网络请求或做自动同步。
    let parsed_source = match source_url
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
    {
        Some(url)
            if matches!(
                super::linked::fetch::parse_source(&url),
                Ok(super::linked::fetch::Target::Season(..)
                    | super::linked::fetch::Target::Series(..))
            ) =>
        {
            None
        }
        Some(url) => {
            let media_id = crate::fav_import::parse_media_id(&url)?;
            Some((media_id, url))
        }
        None => None,
    };
    let mut file: PlaylistsFile = read_json_or_default(guard, path)?;
    let name = normalize_playlist_name(&name)?;
    if file
        .playlists
        .iter()
        .any(|item| item.name.trim().to_lowercase() == name.to_lowercase())
    {
        return Err("已存在同名歌单，请换个名字。".to_owned());
    }
    if tracks.is_empty() || tracks.len() > 200 {
        return Err("导入歌单须包含 1 至 200 条视频。".to_owned());
    }
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    let ts_str = ts.to_string();
    let source = parsed_source.map(|(media_id, url)| PlaylistSource {
        kind: "bili-fav".to_owned(),
        media_id,
        url,
        imported_at: ts_str.clone(),
    });
    let mut items: Vec<TrackSnapshot> = Vec::new();
    for track in tracks {
        let snapshot = snapshot_from_input_at(track, ts_str.clone())?;
        if !items
            .iter()
            .any(|item| item.bvid.eq_ignore_ascii_case(&snapshot.bvid))
        {
            items.push(snapshot);
        }
    }
    let entries: Vec<LibraryEntry> = items.into_iter().map(LibraryEntry::from).collect();
    let id = format!("{ts}-{}", Uuid::new_v4().simple());
    ensure_playlist_order_positions(&mut file);
    let max_pos = file
        .playlists
        .iter()
        .filter_map(|p| file.positions.get(&playlist_key(&p.id)))
        .max()
        .cloned();
    let pl_pos = pos_after(max_pos.as_deref());
    file.times.insert(playlist_key(&id), ts);
    file.times.insert(playlist_name_key(&id), ts);
    file.times.insert(playlist_source_key(&id), ts);
    if needs_rebalance(&pl_pos) {
        file.positions.insert(playlist_key(&id), pl_pos);
        rebalance_playlist_order_positions(&mut file, ts);
    } else {
        file.positions.insert(playlist_key(&id), pl_pos);
        file.times.insert(playlist_pos_key(&id), ts);
    }
    meta.remove_tombstone(&playlist_key(&id));
    for (entry, pos) in entries
        .iter()
        .zip(generate_initial_positions(entries.len()))
    {
        let entry_key = entry.key();
        let item_key = playlist_item_key(&id, &entry_key);
        file.times.insert(item_key.clone(), ts);
        file.times
            .insert(playlist_item_pos_key(&id, &entry_key), ts);
        file.positions.insert(item_key.clone(), pos);
        meta.remove_tombstone(&item_key);
    }
    let playlist = Playlist {
        id,
        name,
        created_at: ts_str,
        items: entries,
        linked_source: None,
        source,
    };
    file.playlists.push(playlist.clone());
    sort_playlists_by_pos(&mut file);
    commit_with_meta(guard, path, encode_playlists(guard, path, &file)?, &meta)?;
    Ok(playlist)
}

fn find_playlist_mut<'a>(
    file: &'a mut PlaylistsFile,
    id: &str,
) -> Result<&'a mut Playlist, String> {
    file.playlists
        .iter_mut()
        .find(|playlist| playlist.id == id)
        .ok_or_else(|| "歌单不存在。".to_owned())
}

pub(super) fn playlists_path(guard: &crate::storage::StorageGuard) -> Result<PathBuf, String> {
    library_file_path(guard, PLAYLISTS_FILE)
}

pub(super) fn validate_import_json(file_name: &str, bytes: &[u8]) -> Result<(), String> {
    super::validate_json_bytes::<PlaylistsFile>(file_name, bytes)
}

#[cfg(test)]
mod tests {
    use super::super::test_support::track;
    use super::*;
    use std::fs;

    fn temp_playlist_path(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir.join("playlists.json")
    }

    fn cleanup_playlist_dir(path: &PathBuf) {
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    fn reorder_fixture() -> (PathBuf, PlaylistsFile) {
        let file = PlaylistsFile {
            version: VERSION,
            playlists: vec![
                Playlist {
                    id: "test".to_owned(),
                    name: "排序测试".to_owned(),
                    created_at: "1".to_owned(),
                    linked_source: None,
                    source: None,
                    items: [
                        "BV1rW4y1Q7o7",
                        "BV1gB7m6eEHm",
                        "BV1FEQuBXEn1",
                        "BV1FPjy6TEiE",
                    ]
                    .into_iter()
                    .map(|bvid| TrackSnapshot {
                        bvid: bvid.to_owned(),
                        ..track(bvid)
                    })
                    .map(super::LibraryEntry::from)
                    .collect(),
                },
                Playlist {
                    id: "empty".to_owned(),
                    name: "空歌单".to_owned(),
                    created_at: "2".to_owned(),
                    linked_source: None,
                    source: None,
                    items: Vec::new(),
                },
            ],
            times: BTreeMap::new(),
            positions: BTreeMap::new(),
        };
        let path = temp_playlist_path("bili-music-playlist-dir");
        // Compact JSON makes an unnecessary write via the pretty-printing writer detectable.
        fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
        (path, file)
    }

    #[test]
    fn restored_items_return_to_their_places_with_original_times() {
        let (path, original) = reorder_fixture();
        let guard = crate::storage::lock_storage().unwrap();
        let items = &original.playlists[0].items;
        for index in [0, 2] {
            let bvid = items[index].video().unwrap().bvid.clone();
            remove_from_playlist_at(&guard, &path, "test".into(), bvid).unwrap();
        }
        let restored = |index: usize| RestoredEntry {
            index,
            entry: serde_json::to_value(&items[index]).unwrap(),
        };
        let result =
            restore_playlist_items_at(&guard, &path, "test", vec![restored(2), restored(0)])
                .unwrap();
        assert_eq!(&result[0].items, items);
        let meta = read_sync_meta_at(&guard, &sync_meta_path_beside(&path)).unwrap();
        assert!(meta.tombstones.is_empty());
        // 歌单已经删掉时不写入。
        assert!(restore_playlist_items_at(&guard, &path, "gone", vec![restored(0)]).is_err());
        drop(guard);
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn reorder_moves_item_forward() {
        let (path, original) = reorder_fixture();
        let result = reorder_playlist_item_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "test",
            0,
            3,
        )
        .unwrap();
        let expected = [1, 2, 3, 0].map(|index| original.playlists[0].items[index].clone());
        assert_eq!(
            serde_json::to_value(&result[0].items).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        assert_eq!(
            serde_json::to_value(&result[1]).unwrap(),
            serde_json::to_value(&original.playlists[1]).unwrap()
        );
        let persisted: PlaylistsFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(persisted.version, 1);
        assert_eq!(
            serde_json::to_value(persisted.playlists).unwrap(),
            serde_json::to_value(result).unwrap()
        );
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn reorder_moves_item_backward() {
        let (path, original) = reorder_fixture();
        let result = reorder_playlist_item_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "test",
            3,
            1,
        )
        .unwrap();
        let expected = [0, 3, 1, 2].map(|index| original.playlists[0].items[index].clone());
        assert_eq!(
            serde_json::to_value(&result[0].items).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        let persisted: PlaylistsFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(
            serde_json::to_value(persisted.playlists).unwrap(),
            serde_json::to_value(result).unwrap()
        );
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn reorder_same_index_does_not_write() {
        let (path, original) = reorder_fixture();
        let before = fs::read(&path).unwrap();
        let result = reorder_playlist_item_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "test",
            2,
            2,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::to_value(original.playlists).unwrap()
        );
        assert_eq!(fs::read(&path).unwrap(), before);
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn reorder_out_of_bounds_leaves_data_unchanged() {
        let (path, original) = reorder_fixture();
        let before = fs::read(&path).unwrap();
        let len = original.playlists[0].items.len();
        for (from, to) in [
            (len, 0),
            (0, len),
            (len, len),
            (usize::MAX, 0),
            (0, usize::MAX),
        ] {
            assert!(reorder_playlist_item_at(
                &crate::storage::lock_storage().unwrap(),
                &path,
                "test",
                from,
                to
            )
            .is_err());
            assert_eq!(fs::read(&path).unwrap(), before);
        }
        assert!(reorder_playlist_item_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "empty",
            0,
            0
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn reorder_missing_playlist_returns_error() {
        let (path, _) = reorder_fixture();
        let before = fs::read(&path).unwrap();
        assert!(reorder_playlist_item_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "missing",
            0,
            1
        )
        .is_err());
        assert!(reorder_playlist_item_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "missing",
            0,
            0
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn reorder_preserves_length_and_bvids() {
        let (path, original) = reorder_fixture();
        let mut expected: Vec<_> = original.playlists[0]
            .items
            .iter()
            .map(|item| &item.video().unwrap().bvid)
            .collect();
        expected.sort();
        for from in 0..expected.len() {
            for to in 0..expected.len() {
                let result = reorder_playlist_item_at(
                    &crate::storage::lock_storage().unwrap(),
                    &path,
                    "test",
                    from,
                    to,
                )
                .unwrap();
                assert_eq!(result[0].items.len(), expected.len());
                let mut actual: Vec<_> = result[0]
                    .items
                    .iter()
                    .map(|item| &item.video().unwrap().bvid)
                    .collect();
                actual.sort();
                // Comparing sorted lists also verifies multiplicity, not just set membership.
                assert_eq!(actual, expected);
            }
        }
        cleanup_playlist_dir(&path);
    }

    fn playlist_order_fixture() -> (PathBuf, PlaylistsFile) {
        let file = PlaylistsFile {
            version: VERSION,
            playlists: ["alpha", "beta", "gamma", "empty"]
                .into_iter()
                .map(|id| Playlist {
                    id: id.to_owned(),
                    name: format!("歌单 {id}"),
                    created_at: "1".to_owned(),
                    linked_source: None,
                    source: None,
                    items: if id == "empty" {
                        Vec::new()
                    } else {
                        vec![
                            track(&format!("{id} first")).into(),
                            TrackSnapshot {
                                bvid: "BV1gB7m6eEHm".to_owned(),
                                ..track(&format!("{id} second"))
                            }
                            .into(),
                        ]
                    },
                })
                .collect(),
            times: BTreeMap::new(),
            positions: BTreeMap::new(),
        };
        let path = temp_playlist_path("bili-music-playlist-order-dir");
        // Preserve compact bytes so a no-op rewrite through write_json_atomic is detectable.
        fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
        (path, file)
    }

    #[test]
    fn playlist_order_moves_forward() {
        let (path, original) = playlist_order_fixture();
        let result =
            reorder_playlist_at(&crate::storage::lock_storage().unwrap(), &path, 0, 3).unwrap();
        let expected = [1, 2, 3, 0].map(|index| &original.playlists[index]);
        assert_eq!(
            serde_json::to_value(&result).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        let persisted: PlaylistsFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(persisted.version, 1);
        assert_eq!(
            serde_json::to_value(persisted.playlists).unwrap(),
            serde_json::to_value(result).unwrap()
        );
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn playlist_order_moves_backward() {
        let (path, original) = playlist_order_fixture();
        let result =
            reorder_playlist_at(&crate::storage::lock_storage().unwrap(), &path, 3, 1).unwrap();
        let expected = [0, 3, 1, 2].map(|index| &original.playlists[index]);
        assert_eq!(
            serde_json::to_value(&result).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        let persisted: PlaylistsFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(
            serde_json::to_value(persisted.playlists).unwrap(),
            serde_json::to_value(result).unwrap()
        );
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn playlist_order_same_index_does_not_write() {
        let (path, original) = playlist_order_fixture();
        let before = fs::read(&path).unwrap();
        let result =
            reorder_playlist_at(&crate::storage::lock_storage().unwrap(), &path, 2, 2).unwrap();
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::to_value(original.playlists).unwrap()
        );
        assert_eq!(fs::read(&path).unwrap(), before);
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn playlist_order_out_of_bounds_leaves_data_unchanged() {
        let (path, original) = playlist_order_fixture();
        let before = fs::read(&path).unwrap();
        let len = original.playlists.len();
        for (from, to) in [
            (len, 0),
            (0, len),
            (len, len),
            (usize::MAX, 0),
            (0, usize::MAX),
        ] {
            assert!(
                reorder_playlist_at(&crate::storage::lock_storage().unwrap(), &path, from, to)
                    .is_err()
            );
            assert_eq!(fs::read(&path).unwrap(), before);
        }
        let empty = serde_json::to_vec(&PlaylistsFile::default()).unwrap();
        fs::write(&path, &empty).unwrap();
        assert!(
            reorder_playlist_at(&crate::storage::lock_storage().unwrap(), &path, 0, 0).is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), empty);
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn playlist_order_preserves_count_and_ids() {
        let (path, original) = playlist_order_fixture();
        let mut expected: Vec<_> = original
            .playlists
            .iter()
            .map(|playlist| &playlist.id)
            .collect();
        expected.sort();
        for from in 0..expected.len() {
            for to in 0..expected.len() {
                let result =
                    reorder_playlist_at(&crate::storage::lock_storage().unwrap(), &path, from, to)
                        .unwrap();
                assert_eq!(result.len(), expected.len());
                let mut actual: Vec<_> = result.iter().map(|playlist| &playlist.id).collect();
                actual.sort();
                assert_eq!(actual, expected);
            }
        }
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn playlist_order_preserves_each_playlist_contents() {
        let (path, original) = playlist_order_fixture();
        for from in 0..original.playlists.len() {
            for to in 0..original.playlists.len() {
                reorder_playlist_at(&crate::storage::lock_storage().unwrap(), &path, from, to)
                    .unwrap();
                let persisted: PlaylistsFile =
                    read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
                for expected in &original.playlists {
                    let actual = persisted
                        .playlists
                        .iter()
                        .find(|playlist| playlist.id == expected.id)
                        .unwrap();
                    // Compare the entire playlist, including every song field and its array position.
                    assert_eq!(
                        serde_json::to_value(actual).unwrap(),
                        serde_json::to_value(expected).unwrap()
                    );
                }
            }
        }
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn add_to_playlist_rejects_duplicates_without_writing() {
        let path = temp_playlist_path("bili-add-dir");
        let created = create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "歌单".into(),
            vec![input("BV1rW4y1Q7o7")],
            None,
        )
        .unwrap();
        let before = fs::read(&path).unwrap();
        let error = add_to_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "不存在".into(),
            input("BV1rW4y1Q7o7"),
        )
        .unwrap_err();
        assert!(error.contains("不存在"));
        let playlists = add_to_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            created.id.clone(),
            input("BV1rW4y1Q7o7"),
        )
        .unwrap_err();
        assert!(playlists.contains("歌曲已在歌单“歌单”中"));
        // 大小写不同的 BV 号也应视为重复。
        let error = add_to_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            created.id.clone(),
            input("BV1RW4Y1Q7O7"),
        )
        .unwrap_err();
        assert!(error.contains("歌曲已在歌单"));
        assert_eq!(fs::read(&path).unwrap(), before);
        add_to_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            created.id,
            input("BV1cs411f7ZC"),
        )
        .unwrap();
        let file: PlaylistsFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(file.playlists[0].items.len(), 2);
        cleanup_playlist_dir(&path);
    }

    fn input(bvid: &str) -> TrackSnapshotInput {
        TrackSnapshotInput {
            bvid: bvid.into(),
            title: "  歌名  ".into(),
            uploader: "  ".into(),
            music_metadata: None,
            thumbnail_url: " https://example.com/cover.jpg ".into(),
            duration_seconds: 12,
        }
    }

    #[test]
    fn import_normalizes_deduplicates_and_preserves_existing_playlists() {
        let path = temp_playlist_path("bili-import-dir");
        let first = create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "原歌单".into(),
            vec![input("BV1rW4y1Q7o7")],
            None,
        )
        .unwrap();
        let created = create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "  新歌单  ".into(),
            vec![input("BV1rW4y1Q7o7"), input("BV1RW4Y1Q7O7")],
            None,
        )
        .unwrap();
        assert_eq!(created.name, "新歌单");
        assert_eq!(created.items.len(), 1);
        assert_eq!(created.items[0].video().unwrap().title, "歌名");
        assert_eq!(created.items[0].video().unwrap().uploader, "未知 UP 主");
        assert_eq!(
            created.items[0].video().unwrap().thumbnail_url,
            "https://example.com/cover.jpg"
        );
        let file: PlaylistsFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(file.version, VERSION);
        assert_eq!(file.playlists.len(), 2);
        assert_eq!(file.playlists[0].id, first.id);
        let before = fs::read(&path).unwrap();
        assert!(create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "新歌单".into(),
            vec![input("BV1rW4y1Q7o7")],
            None,
        )
        .is_err());
        assert!(create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "坏输入".into(),
            vec![input("BV1rW4y1Q7o7"), input("bad")],
            None,
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        cleanup_playlist_dir(&path);
    }

    #[test]
    fn import_rejects_bad_files_and_invalid_sizes_without_writing() {
        let path = temp_playlist_path("bili-import-dir");
        for contents in ["broken", r#"{"version":999,"playlists":[]}"#] {
            fs::write(&path, contents).unwrap();
            assert!(create_imported_playlist_at(
                &crate::storage::lock_storage().unwrap(),
                &path,
                "歌单".into(),
                vec![input("BV1rW4y1Q7o7")],
                None,
            )
            .is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), contents);
        }
        fs::remove_file(&path).unwrap();
        assert!(create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "歌单".into(),
            vec![],
            None,
        )
        .is_err());
        assert!(create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "歌单".into(),
            (0..201).map(|_| input("BV1rW4y1Q7o7")).collect(),
            None,
        )
        .is_err());
        assert!(create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            " ".into(),
            vec![input("BV1rW4y1Q7o7")],
            None,
        )
        .is_err());
        assert!(!path.exists());
    }

    #[test]
    fn playlist_source_round_trip_and_legacy_file_compatibility() {
        let with_source = Playlist {
            id: "p1".into(),
            name: "收藏夹歌单".into(),
            created_at: "1700000000000".into(),
            items: vec![track("BV1rW4y1Q7o7").into()],
            linked_source: None,
            source: Some(PlaylistSource {
                kind: "bili-fav".into(),
                media_id: "123456".into(),
                url: "https://space.bilibili.com/100/favlist?fid=123456".into(),
                imported_at: "1700000000001".into(),
            }),
        };
        let without_source = Playlist {
            id: "p2".into(),
            name: "手动歌单".into(),
            created_at: "1700000000002".into(),
            items: Vec::new(),
            linked_source: None,
            source: None,
        };
        let json_with = serde_json::to_value(&with_source).unwrap();
        assert_eq!(json_with["source"]["kind"], "bili-fav");
        assert_eq!(json_with["source"]["mediaId"], "123456");
        assert_eq!(
            json_with["source"]["url"],
            "https://space.bilibili.com/100/favlist?fid=123456"
        );
        assert_eq!(json_with["source"]["importedAt"], "1700000000001");
        let decoded_with: Playlist = serde_json::from_value(json_with).unwrap();
        assert_eq!(decoded_with.source, with_source.source);

        let json_without = serde_json::to_value(&without_source).unwrap();
        assert!(json_without.get("source").is_none());

        // 旧格式（无 source 字段）playlists.json 可正常反序列化为 source: None
        let legacy = r#"{"version":1,"playlists":[{"id":"old","name":"旧歌单","createdAt":"1","items":[]}]}"#.as_bytes();
        let legacy_file: PlaylistsFile = serde_json::from_slice(legacy).unwrap();
        assert_eq!(legacy_file.version, 1);
        assert_eq!(legacy_file.playlists.len(), 1);
        assert_eq!(legacy_file.playlists[0].source, None);
    }

    #[test]
    fn imported_playlist_saves_source_and_mutations_preserve_it() {
        let path = temp_playlist_path("bili-source-dir");
        let url = "https://space.bilibili.com/42/favlist?fid=987654";

        // 非法来源链接直接报错且不写盘
        assert!(create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "非法来源".into(),
            vec![input("BV1rW4y1Q7o7")],
            Some("https://example.com/not-bili".into()),
        )
        .is_err());
        assert!(!path.exists());

        let created = create_imported_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "导入歌单".into(),
            vec![input("BV1rW4y1Q7o7"), input("BV1gB7m6eEHm")],
            Some(format!("  {url}  ")),
        )
        .unwrap();
        let expected_source = created.source.clone().expect("导入歌单应保存 source");
        assert_eq!(expected_source.kind, "bili-fav");
        assert_eq!(expected_source.media_id, "987654");
        assert_eq!(expected_source.url, url);
        assert!(!expected_source.imported_at.is_empty());

        // 改名、加歌、排序、删歌后均保留 source
        let renamed = rename_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            created.id.clone(),
            "新名字".into(),
        )
        .unwrap();
        assert_eq!(renamed[0].source.as_ref(), Some(&expected_source));

        let added = add_to_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            created.id.clone(),
            input("BV1cs411f7ZC"),
        )
        .unwrap();
        assert_eq!(added[0].source.as_ref(), Some(&expected_source));

        let reordered = reorder_playlist_item_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            &created.id,
            0,
            2,
        )
        .unwrap();
        assert_eq!(reordered[0].source.as_ref(), Some(&expected_source));

        let removed = remove_from_playlist_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            created.id.clone(),
            "BV1gB7m6eEHm".into(),
        )
        .unwrap();
        assert_eq!(removed[0].source.as_ref(), Some(&expected_source));

        let persisted: PlaylistsFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(persisted.version, 1);
        assert_eq!(
            persisted.playlists[0].source.as_ref(),
            Some(&expected_source)
        );
        cleanup_playlist_dir(&path);
    }
}
