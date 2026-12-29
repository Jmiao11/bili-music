use super::entries::{
    backup_before_v2, decode_entries, decode_restored, entries_json, entries_version,
    normalize_entry_timestamps, LibraryEntry, RestoredEntry,
};
use super::sync::meta::{
    commit_with_meta, fav_entry_key, fav_pos_key, read_sync_meta_at, sync_meta_path_beside,
};
use super::sync::pos::{
    generate_initial_positions, needs_rebalance, pos_after, pos_before, pos_between,
};
use super::{
    library_file_path, normalize_bvid, read_json_or_default, snapshot_from_input_at,
    TrackSnapshotInput, Versioned, FAVORITES_FILE, VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteToggleResult {
    pub favorited: bool,
    pub items: Vec<LibraryEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(try_from = "FavoritesWire")]
pub(crate) struct FavoritesFile {
    pub(crate) version: u32,
    pub(crate) items: Vec<LibraryEntry>,
    pub(crate) times: BTreeMap<String, u64>,
    pub(crate) positions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct FavoritesWire {
    version: u32,
    items: Vec<serde_json::Value>,
    #[serde(default)]
    times: BTreeMap<String, u64>,
    #[serde(default)]
    positions: BTreeMap<String, String>,
}
impl TryFrom<FavoritesWire> for FavoritesFile {
    type Error = String;
    fn try_from(wire: FavoritesWire) -> Result<Self, String> {
        let mut items = decode_entries(wire.version, wire.items)?;
        for entry in &mut items {
            normalize_entry_timestamps(entry);
        }
        Ok(Self {
            version: wire.version,
            items,
            times: wire.times,
            positions: super::sync::pos::valid_positions(wire.positions),
        })
    }
}
impl Serialize for FavoritesFile {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let version = entries_version(&self.items);
        let items = entries_json(&self.items, version).map_err(serde::ser::Error::custom)?;
        let mut object = serde_json::json!({"version": version, "items": items});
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
#[cfg(test)]
pub(super) fn write_favorites(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    file: &FavoritesFile,
) -> Result<(), String> {
    encode_favorites(guard, path, file)?;
    super::write_json_atomic(guard, path, file)
}

pub(super) fn encode_favorites(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    file: &FavoritesFile,
) -> Result<Vec<u8>, String> {
    let bytes = serde_json::to_vec(file).map_err(|_| "无法编码收藏资料库。")?;
    validate_import_json("favorites.json", &bytes)?;
    if entries_version(&file.items) == 2 {
        backup_before_v2(guard, path)?;
    }
    Ok(bytes)
}

impl Default for FavoritesFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            items: Vec::new(),
            times: BTreeMap::new(),
            positions: BTreeMap::new(),
        }
    }
}

pub(super) fn ensure_favorite_positions(file: &mut FavoritesFile) {
    if file.items.is_empty() {
        return;
    }
    if file.positions.is_empty() {
        for (entry, pos) in file
            .items
            .iter()
            .zip(generate_initial_positions(file.items.len()))
        {
            file.positions.insert(entry.key(), pos);
        }
        return;
    }
    let mut max_pos = file.positions.values().max().cloned();
    for entry in &file.items {
        let key = entry.key();
        if !file.positions.contains_key(&key) {
            let next = pos_after(max_pos.as_deref());
            max_pos = Some(next.clone());
            file.positions.insert(key, next);
        }
    }
}

pub(super) fn rebalance_favorite_positions(file: &mut FavoritesFile, ts: u64) {
    let fresh = generate_initial_positions(file.items.len());
    for (entry, new_pos) in file.items.iter().zip(fresh) {
        let key = entry.key();
        let changed = file.positions.get(&key).is_none_or(|old| old != &new_pos);
        if changed {
            file.positions.insert(key.clone(), new_pos);
            file.times.insert(fav_pos_key(&key), ts);
        }
    }
}

pub(super) fn sort_favorites_by_pos(file: &mut FavoritesFile) {
    let positions = &file.positions;
    file.items.sort_by(|a, b| {
        let ka = a.key();
        let kb = b.key();
        let pa = positions.get(&ka).map(String::as_str).unwrap_or("");
        let pb = positions.get(&kb).map(String::as_str).unwrap_or("");
        pa.cmp(pb).then_with(|| ka.cmp(&kb))
    });
}

pub(super) fn prepend_favorite_entry(file: &mut FavoritesFile, entry: LibraryEntry, ts: u64) {
    ensure_favorite_positions(file);
    let min_pos = file
        .items
        .first()
        .and_then(|first| file.positions.get(&first.key()))
        .map(String::as_str);
    let new_pos = pos_before(min_pos);
    let key = entry.key();
    file.items.insert(0, entry);
    file.times.insert(fav_entry_key(&key), ts);
    if needs_rebalance(&new_pos) {
        file.positions.insert(key, new_pos);
        rebalance_favorite_positions(file, ts);
    } else {
        file.positions.insert(key.clone(), new_pos);
        file.times.insert(fav_pos_key(&key), ts);
    }
    sort_favorites_by_pos(file);
}

#[tauri::command]
pub fn list_favorites() -> Result<Vec<LibraryEntry>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    Ok(read_favorites(guard)?.items)
}

#[tauri::command]
pub fn toggle_favorite(track: TrackSnapshotInput) -> Result<FavoriteToggleResult, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    toggle_favorite_at(guard, &favorites_path(guard)?, track)
}

fn toggle_favorite_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    track: TrackSnapshotInput,
) -> Result<FavoriteToggleResult, String> {
    let mut file: FavoritesFile = read_json_or_default(guard, path)?;
    let bvid = normalize_bvid(&track.bvid)?;
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    let favorited = apply_toggle(&mut file, &mut meta, &bvid, track, ts)?;
    commit_with_meta(guard, path, encode_favorites(guard, path, &file)?, &meta)?;
    Ok(FavoriteToggleResult {
        favorited,
        items: file.items,
    })
}

pub(crate) fn apply_toggle(
    file: &mut FavoritesFile,
    meta: &mut super::sync::meta::SyncMetaFile,
    bvid: &str,
    track: TrackSnapshotInput,
    ts: u64,
) -> Result<bool, String> {
    if let Some(index) = file.items.iter().position(|item| item.is_video(bvid)) {
        let entry_key = file.items[index].key();
        let time_key = fav_entry_key(&entry_key);
        let pos_key = fav_pos_key(&entry_key);
        file.items.remove(index);
        file.times.remove(&time_key);
        file.times.remove(&pos_key);
        file.positions.remove(&entry_key);
        meta.record_tombstone(time_key, ts);
        return Ok(false);
    }

    let entry: LibraryEntry = snapshot_from_input_at(track, ts.to_string())?.into();
    let time_key = fav_entry_key(&entry.key());
    prepend_favorite_entry(file, entry, ts);
    meta.remove_tombstone(&time_key);
    Ok(true)
}

#[tauri::command]
pub fn reorder_favorite(from_index: usize, to_index: usize) -> Result<Vec<LibraryEntry>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    reorder_favorite_at(guard, &favorites_path(guard)?, from_index, to_index)
}

fn reorder_favorite_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    from_index: usize,
    to_index: usize,
) -> Result<Vec<LibraryEntry>, String> {
    let mut file: FavoritesFile = read_json_or_default(guard, path)?;
    if from_index >= file.items.len() || to_index >= file.items.len() {
        return Err("收藏歌曲下标越界。".to_owned());
    }
    if from_index == to_index {
        return Ok(file.items);
    }
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    ensure_favorite_positions(&mut file);
    let item = file.items.remove(from_index);
    insert_favorite_at(&mut file, to_index, item, ts);
    commit_with_meta(guard, path, encode_favorites(guard, path, &file)?, &meta)?;
    Ok(file.items)
}

/// 插到指定位置，并给它一个落在前后两项之间的位置键。
fn insert_favorite_at(file: &mut FavoritesFile, index: usize, entry: LibraryEntry, ts: u64) {
    let key = entry.key();
    file.items.insert(index, entry);
    let before = (index > 0)
        .then(|| file.positions.get(&file.items[index - 1].key()).cloned())
        .flatten();
    let after = (index + 1 < file.items.len())
        .then(|| file.positions.get(&file.items[index + 1].key()).cloned())
        .flatten();
    match pos_between(before.as_deref(), after.as_deref()) {
        Ok(new_pos) if !needs_rebalance(&new_pos) => {
            file.positions.insert(key.clone(), new_pos);
            file.times.insert(fav_pos_key(&key), ts);
        }
        _ => rebalance_favorite_positions(file, ts),
    }
    sort_favorites_by_pos(file);
}

/// 撤销取消喜欢：放回原来的位置，保留原来的喜欢时间。
#[tauri::command]
pub fn restore_favorites(items: Vec<RestoredEntry>) -> Result<Vec<LibraryEntry>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    restore_favorites_at(guard, &favorites_path(guard)?, items)
}

fn restore_favorites_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    items: Vec<RestoredEntry>,
) -> Result<Vec<LibraryEntry>, String> {
    let restored = decode_restored(items)?;
    let mut file: FavoritesFile = read_json_or_default(guard, path)?;
    let meta_path = sync_meta_path_beside(path);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    ensure_favorite_positions(&mut file);
    for (index, entry) in restored {
        let key = entry.key();
        if file.items.iter().any(|item| item.key() == key) {
            continue;
        }
        let index = index.min(file.items.len());
        insert_favorite_at(&mut file, index, entry, ts);
        file.times.insert(fav_entry_key(&key), ts);
        meta.remove_tombstone(&fav_entry_key(&key));
    }
    commit_with_meta(guard, path, encode_favorites(guard, path, &file)?, &meta)?;
    Ok(file.items)
}

pub(super) fn read_favorites(
    guard: &crate::storage::StorageGuard,
) -> Result<FavoritesFile, String> {
    read_json_or_default(guard, &favorites_path(guard)?)
}

impl Versioned for FavoritesFile {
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

pub(super) fn favorites_path(guard: &crate::storage::StorageGuard) -> Result<PathBuf, String> {
    library_file_path(guard, FAVORITES_FILE)
}

pub(super) fn validate_import_json(file_name: &str, bytes: &[u8]) -> Result<(), String> {
    super::validate_json_bytes::<FavoritesFile>(file_name, bytes)
}

#[cfg(test)]
mod tests {
    use super::super::read_json_or_default;
    use super::super::test_support::track;
    use super::{
        reorder_favorite_at, toggle_favorite_at, FavoritesFile, TrackSnapshotInput, VERSION,
    };
    use crate::library::TrackSnapshot;
    use std::fs;
    use std::path::PathBuf;
    use uuid::Uuid;

    fn favorite_fixture() -> (PathBuf, FavoritesFile) {
        let file = FavoritesFile {
            version: VERSION,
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
            times: std::collections::BTreeMap::new(),
            positions: std::collections::BTreeMap::new(),
        };
        let dir = std::env::temp_dir().join(format!("bili-music-favorites-dir-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("favorites.json");
        // A rewrite through the pretty-printing writer would change these compact bytes.
        fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
        (path, file)
    }

    fn cleanup_fixture(path: &PathBuf) {
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    fn favorite_input(bvid: &str) -> TrackSnapshotInput {
        TrackSnapshotInput {
            bvid: bvid.to_owned(),
            title: "new favorite".to_owned(),
            uploader: "UP".to_owned(),
            music_metadata: None,
            thumbnail_url: "https://example.com/cover.jpg".to_owned(),
            duration_seconds: 120,
        }
    }

    #[cfg(windows)]
    #[test]
    fn failed_meta_replace_keeps_favorite() {
        use std::os::windows::fs::OpenOptionsExt;
        let (path, original) = favorite_fixture();
        let guard = crate::storage::lock_storage().unwrap();
        let meta = super::sync_meta_path_beside(&path);
        fs::write(&meta, br#"{"version":1,"clock":1700000000000}"#).unwrap();
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(meta)
            .unwrap();
        let result = toggle_favorite_at(&guard, &path, favorite_input("BV1rW4y1Q7o7"));
        drop(held);
        let after: FavoritesFile = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        cleanup_fixture(&path);
        assert!(result.is_err());
        assert_eq!(after.items.len(), original.items.len());
    }

    #[test]
    fn favorite_order_moves_forward() {
        let (path, original) = favorite_fixture();
        let result =
            reorder_favorite_at(&crate::storage::lock_storage().unwrap(), &path, 0, 3).unwrap();
        let expected = [1, 2, 3, 0].map(|index| &original.items[index]);
        assert_eq!(
            serde_json::to_value(&result).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        let persisted: FavoritesFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(persisted.version, 1);
        assert_eq!(
            serde_json::to_value(persisted.items).unwrap(),
            serde_json::to_value(result).unwrap()
        );
        cleanup_fixture(&path);
    }

    #[test]
    fn restored_favorites_return_to_their_places_with_original_times() {
        let (path, original) = favorite_fixture();
        let guard = crate::storage::lock_storage().unwrap();
        for index in [1, 2] {
            toggle_favorite_at(
                &guard,
                &path,
                favorite_input(original.items[index].video().unwrap().bvid.as_str()),
            )
            .unwrap();
        }
        let restored = |index: usize| super::RestoredEntry {
            index,
            entry: serde_json::to_value(&original.items[index]).unwrap(),
        };
        // 交回的顺序不影响结果；已经在里面的不重复。
        let items =
            super::restore_favorites_at(&guard, &path, vec![restored(2), restored(1), restored(0)])
                .unwrap();
        assert_eq!(items, original.items);
        let meta = super::read_sync_meta_at(&guard, &super::sync_meta_path_beside(&path)).unwrap();
        assert!(meta.tombstones.is_empty());
        let mut broken = restored(0);
        broken.entry["video"]["bvid"] = "av1".into();
        let before = fs::read(&path).unwrap();
        assert!(super::restore_favorites_at(&guard, &path, vec![broken]).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        drop(guard);
        cleanup_fixture(&path);
    }

    #[test]
    fn favorite_order_moves_backward() {
        let (path, original) = favorite_fixture();
        let result =
            reorder_favorite_at(&crate::storage::lock_storage().unwrap(), &path, 3, 1).unwrap();
        let expected = [0, 3, 1, 2].map(|index| &original.items[index]);
        assert_eq!(
            serde_json::to_value(&result).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        let persisted: FavoritesFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(
            serde_json::to_value(persisted.items).unwrap(),
            serde_json::to_value(result).unwrap()
        );
        cleanup_fixture(&path);
    }

    #[test]
    fn favorite_order_same_index_does_not_write() {
        let (path, original) = favorite_fixture();
        let before = fs::read(&path).unwrap();
        let result =
            reorder_favorite_at(&crate::storage::lock_storage().unwrap(), &path, 2, 2).unwrap();
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::to_value(original.items).unwrap()
        );
        assert_eq!(fs::read(&path).unwrap(), before);
        cleanup_fixture(&path);
    }

    #[test]
    fn favorite_order_out_of_bounds_leaves_data_unchanged() {
        let (path, original) = favorite_fixture();
        let before = fs::read(&path).unwrap();
        let len = original.items.len();
        for (from, to) in [
            (len, 0),
            (0, len),
            (len, len),
            (usize::MAX, 0),
            (0, usize::MAX),
        ] {
            assert!(
                reorder_favorite_at(&crate::storage::lock_storage().unwrap(), &path, from, to)
                    .is_err()
            );
            assert_eq!(fs::read(&path).unwrap(), before);
        }
        let empty = serde_json::to_vec(&FavoritesFile::default()).unwrap();
        fs::write(&path, &empty).unwrap();
        assert!(
            reorder_favorite_at(&crate::storage::lock_storage().unwrap(), &path, 0, 0).is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), empty);
        cleanup_fixture(&path);
    }

    #[test]
    fn favorite_order_preserves_count_and_bvids() {
        let (path, original) = favorite_fixture();
        let mut expected: Vec<_> = original
            .items
            .iter()
            .map(|item| &item.video().unwrap().bvid)
            .collect();
        expected.sort();
        for from in 0..expected.len() {
            for to in 0..expected.len() {
                let result =
                    reorder_favorite_at(&crate::storage::lock_storage().unwrap(), &path, from, to)
                        .unwrap();
                assert_eq!(result.len(), expected.len());
                let mut actual: Vec<_> = result
                    .iter()
                    .map(|item| &item.video().unwrap().bvid)
                    .collect();
                actual.sort();
                assert_eq!(actual, expected);
            }
        }
        cleanup_fixture(&path);
    }

    #[test]
    fn toggle_favorite_inserts_new_item_at_front() {
        let (path, original) = favorite_fixture();
        let result = toggle_favorite_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            favorite_input("BV1i6K46HEcf"),
        )
        .unwrap();
        assert!(result.favorited);
        assert_eq!(result.items.len(), original.items.len() + 1);
        assert_eq!(result.items[0].video().unwrap().bvid, "BV1i6K46HEcf");
        assert_eq!(result.items[0].video().unwrap().title, "new favorite");
        assert!(!result.items[0].video().unwrap().added_at.is_empty());
        assert_eq!(
            serde_json::to_value(&result.items[1..]).unwrap(),
            serde_json::to_value(original.items).unwrap()
        );
        let persisted: FavoritesFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(persisted.version, 1);
        assert_eq!(
            serde_json::to_value(persisted.items).unwrap(),
            serde_json::to_value(result.items).unwrap()
        );
        cleanup_fixture(&path);
    }

    #[test]
    fn toggle_favorite_removes_existing_bvid_case_insensitively() {
        for bvid in ["BV1rW4y1Q7o7", "BV1RW4Y1Q7O7"] {
            let (path, original) = favorite_fixture();
            let result = toggle_favorite_at(
                &crate::storage::lock_storage().unwrap(),
                &path,
                favorite_input(bvid),
            )
            .unwrap();
            assert!(!result.favorited);
            assert_eq!(result.items.len(), original.items.len() - 1);
            assert_eq!(
                serde_json::to_value(&result.items).unwrap(),
                serde_json::to_value(&original.items[1..]).unwrap()
            );
            let persisted: FavoritesFile =
                read_json_or_default(&crate::storage::lock_storage().unwrap(), &path).unwrap();
            assert_eq!(
                serde_json::to_value(persisted.items).unwrap(),
                serde_json::to_value(result.items).unwrap()
            );
            cleanup_fixture(&path);
        }
    }

    #[test]
    fn favorite_reorder_rebalance_updates_all_pos_timestamps() {
        let (path, _) = favorite_fixture();
        let guard = crate::storage::lock_storage().unwrap();
        let mut file: FavoritesFile = read_json_or_default(&guard, &path).unwrap();
        let base_ts = 1_700_000_000_000u64;
        super::ensure_favorite_positions(&mut file);
        // 制造一个超过 MAX_POS_LEN 的位置键与偏移位置以触发均匀重排
        let long_pos = "V".repeat(super::super::sync::pos::MAX_POS_LEN + 2);
        for (idx, item) in file.items.iter().enumerate() {
            let ek = item.key();
            let pos = if idx == 0 {
                long_pos.clone()
            } else {
                format!("W{idx:03}")
            };
            file.positions.insert(ek.clone(), pos);
            file.times
                .insert(super::super::sync::meta::fav_pos_key(&ek), base_ts);
        }

        let new_ts = base_ts + 5_000;
        super::rebalance_favorite_positions(&mut file, new_ts);

        for item in &file.items {
            let ek = item.key();
            let pos = &file.positions[&ek];
            assert!(pos.len() <= super::super::sync::pos::MAX_POS_LEN);
            assert_eq!(
                file.times
                    .get(&super::super::sync::meta::fav_pos_key(&ek))
                    .copied(),
                Some(new_ts)
            );
        }
        cleanup_fixture(&path);
    }
}
