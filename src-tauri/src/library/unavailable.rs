use super::favorites::{encode_favorites, favorites_path, FavoritesFile};
use super::playlists::{encode_playlists, playlists_path, PlaylistsFile};
use super::sync::meta::{
    fav_entry_key, fav_pos_key, notify_library_dirty, playlist_item_key, playlist_item_pos_key,
    read_sync_meta_at, sync_meta_path_beside,
};
use super::{
    library_file_path, normalize_bvid, now_millis, read_json_or_default, write_json_atomic,
    Versioned, FAVORITES_FILE, PLAYLISTS_FILE, SYNC_META_FILE, UNAVAILABLE_TRACKS_FILE, VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;

const MAX_UNAVAILABLE_TRACKS: usize = 500;
// ponytail: 单文件锁串行化读写，拆分存储后再按文件细分。
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnavailableTrack {
    pub bvid: String,
    pub reason: String,
    pub marked_at: u128,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeResult {
    pub removed_favorites: usize,
    pub removed_playlist_items: usize,
    pub cleared_marks: usize,
}

#[derive(Debug, Deserialize, Serialize)]
struct UnavailableTracksFile {
    version: u32,
    items: Vec<UnavailableTrack>,
}

impl Default for UnavailableTracksFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            items: Vec::new(),
        }
    }
}

impl Versioned for UnavailableTracksFile {
    fn version(&self) -> u32 {
        self.version
    }
}

pub(crate) fn mark_track_unavailable_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    bvid: &str,
    reason: String,
    marked_at: u128,
) -> Result<(), String> {
    let bvid = normalize_bvid(bvid)?;
    let mut file: UnavailableTracksFile = read_json_or_default(guard, path)?;
    file.items
        .retain(|item| !item.bvid.eq_ignore_ascii_case(&bvid));
    file.items.push(UnavailableTrack {
        bvid,
        reason,
        marked_at,
    });
    file.items
        .sort_by_key(|item| std::cmp::Reverse(item.marked_at));
    file.items.truncate(MAX_UNAVAILABLE_TRACKS);
    write_json_atomic(guard, path, &file)
}

#[tauri::command]
pub fn mark_track_unavailable(bvid: String, reason: String) -> Result<(), String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    mark_track_unavailable_at(
        guard,
        &library_file_path(guard, UNAVAILABLE_TRACKS_FILE)?,
        &bvid,
        reason,
        now_millis(),
    )
}

pub(crate) fn clear_track_unavailable_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
    bvid: &str,
) -> Result<(), String> {
    let bvid = normalize_bvid(bvid)?;
    let mut file: UnavailableTracksFile = read_json_or_default(guard, path)?;
    let original_len = file.items.len();
    file.items
        .retain(|item| !item.bvid.eq_ignore_ascii_case(&bvid));
    if file.items.len() == original_len {
        return Ok(());
    }
    write_json_atomic(guard, path, &file)
}

#[tauri::command]
pub fn clear_track_unavailable(bvid: String) -> Result<(), String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    clear_track_unavailable_at(
        guard,
        &library_file_path(guard, UNAVAILABLE_TRACKS_FILE)?,
        &bvid,
    )
}

fn list_unavailable_tracks_at(
    guard: &crate::storage::StorageGuard,
    path: &Path,
) -> Result<Vec<UnavailableTrack>, String> {
    Ok(read_json_or_default::<UnavailableTracksFile>(guard, path)?.items)
}

#[tauri::command]
pub fn list_unavailable_tracks() -> Result<Vec<UnavailableTrack>, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    list_unavailable_tracks_at(guard, &library_file_path(guard, UNAVAILABLE_TRACKS_FILE)?)
}

fn purge_unavailable_tracks_at(
    guard: &crate::storage::StorageGuard,
    favorites_path: &Path,
    playlists_path: &Path,
    unavailable_path: &Path,
    bvids: Vec<String>,
) -> Result<PurgeResult, String> {
    let confirmed = bvids
        .iter()
        .map(|id| normalize_bvid(id).map(|id| id.to_ascii_lowercase()))
        .collect::<Result<HashSet<_>, _>>()?;
    let mut unavailable: UnavailableTracksFile = read_json_or_default(guard, unavailable_path)?;
    // 确认框打开期间，旧歌可能恢复，也可能有新歌失效。
    let unavailable_bvids: HashSet<String> = unavailable
        .items
        .iter()
        .map(|item| item.bvid.to_lowercase())
        .filter(|id| confirmed.contains(id))
        .collect();
    if unavailable_bvids.is_empty() {
        return Ok(PurgeResult::default());
    }
    unavailable
        .items
        .retain(|item| !unavailable_bvids.contains(&item.bvid.to_lowercase()));
    let mut favorites: FavoritesFile = read_json_or_default(guard, favorites_path)?;
    let mut playlists: PlaylistsFile = read_json_or_default(guard, playlists_path)?;

    let favorites_before = favorites.items.len();
    let favorite_victims: Vec<String> = favorites
        .items
        .iter()
        .filter(|item| {
            item.video()
                .is_some_and(|video| unavailable_bvids.contains(&video.bvid.to_lowercase()))
        })
        .map(super::entries::LibraryEntry::key)
        .collect();
    for key in &favorite_victims {
        favorites.times.remove(&fav_entry_key(key));
        favorites.times.remove(&fav_pos_key(key));
        favorites.positions.remove(key);
    }
    favorites.items.retain(|item| {
        item.video()
            .is_none_or(|video| !unavailable_bvids.contains(&video.bvid.to_lowercase()))
    });
    let removed_favorites = favorites_before - favorites.items.len();

    let mut removed_playlist_items = 0;
    let mut playlist_victims: Vec<(String, String)> = Vec::new();
    for playlist in &mut playlists.playlists {
        let playlist_id = playlist.id.clone();
        playlist_victims.extend(
            playlist
                .items
                .iter()
                .filter(|item| {
                    item.video()
                        .is_some_and(|video| unavailable_bvids.contains(&video.bvid.to_lowercase()))
                })
                .map(|item| (playlist_id.clone(), item.key())),
        );
        let items_before = playlist.items.len();
        playlist.items.retain(|item| {
            item.video()
                .is_none_or(|video| !unavailable_bvids.contains(&video.bvid.to_lowercase()))
        });
        removed_playlist_items += items_before - playlist.items.len();
    }
    for (playlist_id, key) in &playlist_victims {
        let item_key = playlist_item_key(playlist_id, key);
        playlists.times.remove(&item_key);
        playlists
            .times
            .remove(&playlist_item_pos_key(playlist_id, key));
        playlists.positions.remove(&item_key);
    }

    let mut files = Vec::new();
    let changed = removed_favorites > 0 || removed_playlist_items > 0;
    if changed {
        let mut meta = read_sync_meta_at(guard, &sync_meta_path_beside(favorites_path))?;
        if removed_favorites > 0 {
            let ts = meta.checked_tick()?;
            for key in favorite_victims {
                meta.record_tombstone(fav_entry_key(&key), ts);
            }
            files.push((
                FAVORITES_FILE.into(),
                encode_favorites(guard, favorites_path, &favorites)?,
            ));
        }
        if removed_playlist_items > 0 {
            let ts = meta.checked_tick()?;
            for (playlist_id, key) in playlist_victims {
                playlists.record_decision(
                    &playlist_id,
                    &key,
                    super::linked::LinkedTrackDecision::Excluded,
                    ts,
                );
                meta.record_tombstone(playlist_item_key(&playlist_id, &key), ts);
            }
            files.push((
                PLAYLISTS_FILE.into(),
                encode_playlists(guard, playlists_path, &playlists)?,
            ));
        }
        files.push((
            SYNC_META_FILE.into(),
            serde_json::to_vec(&meta).map_err(|_| "无法编码同步记录。")?,
        ));
    }
    files.push((
        UNAVAILABLE_TRACKS_FILE.into(),
        serde_json::to_vec(&unavailable).map_err(|_| "无法编码失效标记。")?,
    ));
    crate::storage::staged_commit(guard, favorites_path.parent().unwrap(), &files)?;
    if changed {
        notify_library_dirty();
    }

    Ok(PurgeResult {
        removed_favorites,
        removed_playlist_items,
        cleared_marks: unavailable_bvids.len(),
    })
}

#[tauri::command]
pub fn purge_unavailable_tracks(bvids: Vec<String>) -> Result<PurgeResult, String> {
    let storage_guard = crate::storage::lock_storage()?;
    let guard = &storage_guard;
    purge_unavailable_tracks_at(
        guard,
        &favorites_path(guard)?,
        &playlists_path(guard)?,
        &library_file_path(guard, UNAVAILABLE_TRACKS_FILE)?,
        bvids,
    )
}

pub(super) fn validate_import_json(file_name: &str, bytes: &[u8]) -> Result<(), String> {
    super::validate_json_bytes::<UnavailableTracksFile>(file_name, bytes)
}

#[cfg(test)]
mod tests {
    use super::super::playlists::Playlist;
    use super::super::test_support::{test_path, track};
    use super::super::TrackSnapshot;
    use super::*;
    use std::fs;
    use uuid::Uuid;

    #[test]
    fn unavailable_tracks_mark_update_list_and_clear() {
        let path = test_path();
        super::mark_track_unavailable_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "BV1GF4X6MEb1",
            "该视频已被删除或设为私密".into(),
            100,
        )
        .unwrap();
        super::mark_track_unavailable_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "BV1GF4X6MEB1",
            "该视频没有可播放的音频".into(),
            200,
        )
        .unwrap();

        let items =
            super::list_unavailable_tracks_at(&crate::storage::lock_storage().unwrap(), &path)
                .unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].bvid, "BV1GF4X6MEB1");
        assert_eq!(items[0].reason, "该视频没有可播放的音频");
        assert_eq!(items[0].marked_at, 200);

        super::clear_track_unavailable_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "BV1GF4X6MEb1",
        )
        .unwrap();
        assert!(
            super::list_unavailable_tracks_at(&crate::storage::lock_storage().unwrap(), &path)
                .unwrap()
                .is_empty()
        );
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn unavailable_tracks_reject_invalid_bvid_without_writing() {
        let path = test_path();
        assert!(super::mark_track_unavailable_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "av123",
            "失效".into(),
            1
        )
        .is_err());
        assert!(super::clear_track_unavailable_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "av123"
        )
        .is_err());
        assert!(!path.exists());
    }

    #[test]
    fn unavailable_tracks_evict_oldest_mark() {
        let path = test_path();
        let file = super::UnavailableTracksFile {
            version: VERSION,
            items: (0..500)
                .map(|index| super::UnavailableTrack {
                    bvid: format!("BV{index:010}"),
                    reason: "失效".into(),
                    marked_at: if index == 123 { 0 } else { index + 1 },
                })
                .collect(),
        };
        write_json_atomic(&crate::storage::lock_storage().unwrap(), &path, &file).unwrap();
        super::mark_track_unavailable_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "BV9999999999",
            "该视频已被删除或设为私密".into(),
            1000,
        )
        .unwrap();

        let items =
            super::list_unavailable_tracks_at(&crate::storage::lock_storage().unwrap(), &path)
                .unwrap();
        assert_eq!(items.len(), 500);
        assert_eq!(items[0].bvid, "BV9999999999");
        assert!(!items.iter().any(|item| item.bvid == "BV0000000123"));
        assert!(items.iter().any(|item| item.bvid == "BV0000000000"));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn unavailable_tracks_reject_unsupported_version_without_overwriting() {
        let path = test_path();
        let bytes = r#"{"version":999,"items":[]}"#;
        fs::write(&path, bytes).unwrap();
        assert!(
            super::list_unavailable_tracks_at(&crate::storage::lock_storage().unwrap(), &path)
                .is_err()
        );
        assert!(super::mark_track_unavailable_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            "BV1GF4X6MEb1",
            "失效".into(),
            1
        )
        .is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), bytes);
        fs::remove_file(path).unwrap();
    }

    fn purge_fixture(kept_bvid: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("bili-music-purge-{}", Uuid::new_v4()));
        let favorites_path = root.join("favorites.json");
        let playlists_path = root.join("playlists.json");
        let unavailable_path = root.join("unavailable-tracks.json");
        let unavailable_bvid = "BV1GF4X6MEb1";

        write_json_atomic(
            &crate::storage::lock_storage().unwrap(),
            &favorites_path,
            &FavoritesFile {
                version: VERSION,
                items: vec![
                    track_with_bvid(unavailable_bvid, "失效收藏"),
                    track_with_bvid(kept_bvid, "保留收藏"),
                ],
                times: std::collections::BTreeMap::new(),
                positions: std::collections::BTreeMap::new(),
            },
        )
        .unwrap();
        write_json_atomic(
            &crate::storage::lock_storage().unwrap(),
            &playlists_path,
            &PlaylistsFile {
                version: VERSION,
                playlists: vec![
                    Playlist {
                        id: "one".into(),
                        name: "歌单一".into(),
                        created_at: "1".into(),
                        linked_source: None,
                        source: None,
                        items: vec![
                            track_with_bvid(unavailable_bvid, "失效一"),
                            track_with_bvid(kept_bvid, "保留歌曲"),
                        ],
                    },
                    Playlist {
                        id: "two".into(),
                        name: "歌单二".into(),
                        created_at: "2".into(),
                        linked_source: None,
                        source: None,
                        items: vec![track_with_bvid("BV1GF4X6MEB1", "失效二")],
                    },
                ],
                times: std::collections::BTreeMap::new(),
                positions: std::collections::BTreeMap::new(),
            },
        )
        .unwrap();
        write_json_atomic(
            &crate::storage::lock_storage().unwrap(),
            &unavailable_path,
            &super::UnavailableTracksFile {
                version: VERSION,
                items: vec![
                    super::UnavailableTrack {
                        bvid: unavailable_bvid.into(),
                        reason: "该视频已被删除或设为私密".into(),
                        marked_at: 2,
                    },
                    super::UnavailableTrack {
                        bvid: "BV0000000000".into(),
                        reason: "该视频没有可播放的音频".into(),
                        marked_at: 1,
                    },
                ],
            },
        )
        .unwrap();

        root
    }

    #[test]
    fn purge_rejects_exhausted_clock_before_either_deletion_is_committed() {
        use crate::library::sync::meta::MAX_VALID_TS_MS;

        for clock in [MAX_VALID_TS_MS - 1, MAX_VALID_TS_MS - 2] {
            let root = purge_fixture("BV1rW4y1Q7o7");
            fs::write(
                root.join(SYNC_META_FILE),
                format!(r#"{{"version":1,"clock":{clock}}}"#),
            )
            .unwrap();
            let snapshot = || {
                [
                    FAVORITES_FILE,
                    PLAYLISTS_FILE,
                    SYNC_META_FILE,
                    UNAVAILABLE_TRACKS_FILE,
                ]
                .map(|name| fs::read(root.join(name)).unwrap())
            };
            let before = snapshot();
            let result = purge_unavailable_tracks_at(
                &crate::storage::lock_storage().unwrap(),
                &root.join(FAVORITES_FILE),
                &root.join(PLAYLISTS_FILE),
                &root.join(UNAVAILABLE_TRACKS_FILE),
                vec!["BV1GF4X6MEb1".into(), "BV0000000000".into()],
            );
            let after = snapshot();
            fs::remove_dir_all(root).unwrap();
            assert!(result.unwrap_err().contains("同步时钟"));
            assert_eq!(after, before);
        }
    }

    #[test]
    fn purge_keeps_new_marks_and_ignores_recovered_tracks() {
        let kept = "BV1rW4y1Q7o7";
        let root = purge_fixture(kept);
        let guard = &crate::storage::lock_storage().unwrap();
        let marks = root.join(UNAVAILABLE_TRACKS_FILE);
        let confirmed = list_unavailable_tracks_at(guard, &marks).unwrap();
        clear_track_unavailable_at(guard, &marks, &confirmed[0].bvid).unwrap();
        mark_track_unavailable_at(guard, &marks, kept, "后来失效".into(), 3).unwrap();
        let result = purge_unavailable_tracks_at(
            guard,
            &root.join(FAVORITES_FILE),
            &root.join(PLAYLISTS_FILE),
            &marks,
            confirmed.into_iter().map(|item| item.bvid).collect(),
        )
        .unwrap();
        let remaining = list_unavailable_tracks_at(guard, &marks).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(result.removed_favorites, 0);
        assert_eq!(result.removed_playlist_items, 0);
        assert_eq!(result.cleared_marks, 1);
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].bvid, kept);
    }

    #[test]
    fn purge_unavailable_tracks_removes_every_occurrence_and_clears_marks() {
        let kept_bvid = "BV1rW4y1Q7o7";
        let root = purge_fixture(kept_bvid);
        let favorites_path = root.join(FAVORITES_FILE);
        let playlists_path = root.join(PLAYLISTS_FILE);
        let unavailable_path = root.join(UNAVAILABLE_TRACKS_FILE);
        let result = super::purge_unavailable_tracks_at(
            &crate::storage::lock_storage().unwrap(),
            &favorites_path,
            &playlists_path,
            &unavailable_path,
            vec!["BV1GF4X6MEB1".into(), "BV0000000000".into()],
        )
        .unwrap();

        assert_eq!(result.removed_favorites, 1);
        assert_eq!(result.removed_playlist_items, 2);
        assert_eq!(result.cleared_marks, 2);
        let favorites: FavoritesFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &favorites_path)
                .unwrap();
        assert_eq!(favorites.items.len(), 1);
        assert_eq!(favorites.items[0].video().unwrap().bvid, kept_bvid);
        let playlists: PlaylistsFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &playlists_path)
                .unwrap();
        assert_eq!(playlists.playlists[0].items.len(), 1);
        assert_eq!(
            playlists.playlists[0].items[0].video().unwrap().bvid,
            kept_bvid
        );
        assert!(playlists.playlists[1].items.is_empty());
        let unavailable: super::UnavailableTracksFile =
            read_json_or_default(&crate::storage::lock_storage().unwrap(), &unavailable_path)
                .unwrap();
        assert!(unavailable.items.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn purge_unavailable_tracks_without_marks_does_not_write_files() {
        let root = std::env::temp_dir().join(format!("bili-music-purge-{}", Uuid::new_v4()));
        let result = super::purge_unavailable_tracks_at(
            &crate::storage::lock_storage().unwrap(),
            &root.join("favorites.json"),
            &root.join("playlists.json"),
            &root.join("unavailable-tracks.json"),
            vec!["BV1GF4X6MEb1".into()],
        )
        .unwrap();

        assert_eq!(result.removed_favorites, 0);
        assert_eq!(result.removed_playlist_items, 0);
        assert_eq!(result.cleared_marks, 0);
        assert!(!root.exists());
    }

    #[cfg(windows)]
    #[test]
    fn purge_rolls_back_all_files_on_intermediate_or_last_write_failure() {
        use std::os::windows::fs::OpenOptionsExt;

        let root = std::env::temp_dir().join(format!("bili-music-purge-{}", Uuid::new_v4()));
        let favorites_path = root.join("favorites.json");
        let playlists_path = root.join("playlists.json");
        let unavailable_path = root.join("unavailable-tracks.json");
        let bvid = "BV1GF4X6MEb1";
        write_json_atomic(
            &crate::storage::lock_storage().unwrap(),
            &favorites_path,
            &FavoritesFile {
                version: VERSION,
                items: vec![track_with_bvid(bvid, "失效收藏")],
                times: std::collections::BTreeMap::new(),
                positions: std::collections::BTreeMap::new(),
            },
        )
        .unwrap();
        write_json_atomic(
            &crate::storage::lock_storage().unwrap(),
            &playlists_path,
            &PlaylistsFile {
                version: VERSION,
                playlists: vec![Playlist {
                    id: "one".into(),
                    name: "歌单".into(),
                    created_at: "1".into(),
                    linked_source: None,
                    source: None,
                    items: vec![track_with_bvid(bvid, "失效歌曲")],
                }],
                times: std::collections::BTreeMap::new(),
                positions: std::collections::BTreeMap::new(),
            },
        )
        .unwrap();
        mark_track_unavailable_at(
            &crate::storage::lock_storage().unwrap(),
            &unavailable_path,
            bvid,
            "失效".into(),
            1,
        )
        .unwrap();
        let meta_path = root.join(SYNC_META_FILE);
        fs::write(&meta_path, r#"{"version":1,"clock":1700000000000}"#).unwrap();
        let favorites_before = fs::read(&favorites_path).unwrap();
        let playlists_before = fs::read(&playlists_path).unwrap();
        let meta_before = fs::read(&meta_path).unwrap();
        let marks_before = fs::read(&unavailable_path).unwrap();
        // 允许读取但禁止改名，分别在第二次替换和前三份都已替换时失败。
        for name in [PLAYLISTS_FILE, UNAVAILABLE_TRACKS_FILE] {
            let held = fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(root.join(name))
                .unwrap();
            let error = purge_unavailable_tracks_at(
                &crate::storage::lock_storage().unwrap(),
                &favorites_path,
                &playlists_path,
                &unavailable_path,
                vec![bvid.into()],
            )
            .unwrap_err();
            assert!(
                error.contains(&format!("写入 {name} 失败并已回滚")),
                "{error}"
            );
            assert_eq!(fs::read(&favorites_path).unwrap(), favorites_before);
            assert_eq!(fs::read(&playlists_path).unwrap(), playlists_before);
            assert_eq!(fs::read(&meta_path).unwrap(), meta_before);
            assert_eq!(fs::read(&unavailable_path).unwrap(), marks_before);
            drop(held);
        }
        fs::remove_dir_all(root).unwrap();
    }

    fn track_with_bvid(bvid: &str, title: &str) -> crate::library::entries::LibraryEntry {
        TrackSnapshot {
            bvid: bvid.into(),
            ..track(title)
        }
        .into()
    }
}
