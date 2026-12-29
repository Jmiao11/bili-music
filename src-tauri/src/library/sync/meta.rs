use super::super::{now_millis_u64, read_json_or_default, Versioned, SYNC_META_FILE, VERSION};
use crate::storage::StorageGuard;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// 有效毫秒时间戳下界：2015-01-01T00:00:00Z。
pub const MIN_VALID_TS_MS: u64 = 1_420_070_400_000;
/// 有效毫秒时间戳上界（开区间）：2100-01-01T00:00:00Z。
pub const MAX_VALID_TS_MS: u64 = 4_102_444_800_000;
const UTC8_OFFSET_MS: i64 = 8 * 3_600_000;

pub(crate) fn fav_entry_key(entry_key: &str) -> String {
    format!("fav/{entry_key}")
}

pub(crate) fn fav_pos_key(entry_key: &str) -> String {
    format!("fav/{entry_key}/@pos")
}

pub(crate) fn playlist_key(id: &str) -> String {
    format!("pl/{id}")
}

pub(crate) fn playlist_name_key(id: &str) -> String {
    format!("pl/{id}/@name")
}

pub(crate) fn playlist_source_key(id: &str) -> String {
    format!("pl/{id}/@source")
}

pub(crate) fn playlist_link_key(id: &str) -> String {
    format!("pl/{id}/@link")
}
pub(crate) fn link_time_key(id: &str, link_id: &str, field: &str, key: &str) -> String {
    format!("pl/{id}/link/{link_id}/{field}/{key}")
}

pub(crate) fn playlist_pos_key(id: &str) -> String {
    format!("pl/{id}/@pos")
}

pub(crate) fn playlist_item_key(id: &str, entry_key: &str) -> String {
    format!("pl/{id}/item/{entry_key}")
}

pub(crate) fn playlist_item_pos_key(id: &str, entry_key: &str) -> String {
    format!("pl/{id}/item/{entry_key}/@pos")
}

pub(crate) fn playlist_prefix(id: &str) -> String {
    format!("pl/{id}/")
}

pub(crate) fn hist_entry_key(bvid: &str) -> String {
    format!("hist/video:{}", bvid.to_ascii_lowercase())
}

pub(crate) const HIST_CLEARED_AT_KEY: &str = "hist/@clearedAt";

pub fn validate_ts_ms(ts: u64) -> Option<u64> {
    (ts >= MIN_VALID_TS_MS && ts < MAX_VALID_TS_MS).then_some(ts)
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Howard Hinnant `days_from_civil`：将公历日期转换为自 1970-01-01 起的天数。
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = month as i64;
    let d = day as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// 统一时间戳解析函数：
/// - 13 位十进制毫秒且在 [2015-01-01, 2100-01-01) 内；
/// - 14 位 YYYYMMDDHHmmss 按 UTC+8 换算为毫秒且在有效范围内；
/// - 其余一律视为无效并返回 None。
pub fn parse_timestamp_ms(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    match trimmed.len() {
        13 => trimmed.parse::<u64>().ok().and_then(validate_ts_ms),
        14 => {
            let year: i64 = trimmed[0..4].parse().ok()?;
            let month: u32 = trimmed[4..6].parse().ok()?;
            let day: u32 = trimmed[6..8].parse().ok()?;
            let hour: i64 = trimmed[8..10].parse().ok()?;
            let minute: i64 = trimmed[10..12].parse().ok()?;
            let second: i64 = trimmed[12..14].parse().ok()?;
            if !(1..=12).contains(&month)
                || day == 0
                || day > days_in_month(year, month)
                || !(0..=23).contains(&hour)
                || !(0..=59).contains(&minute)
                || !(0..=59).contains(&second)
            {
                return None;
            }
            let days = days_from_civil(year, month, day);
            let utc_ms =
                (days * 86_400 + hour * 3_600 + minute * 60 + second) * 1000 - UTC8_OFFSET_MS;
            if utc_ms < 0 {
                return None;
            }
            validate_ts_ms(utc_ms as u64)
        }
        _ => None,
    }
}

/// 仅对可识别的 14 位旧格式时间戳规范化为 13 位毫秒字符串；其余原样保留。
pub fn normalize_timestamp_str(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() == 14 && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        if let Some(ms) = parse_timestamp_ms(trimmed) {
            return ms.to_string();
        }
    }
    raw.to_owned()
}

pub(crate) fn next_clock_value(now_ms: u64, current_clock: u64) -> u64 {
    let valid_clock = validate_ts_ms(current_clock).unwrap_or(0);
    validate_ts_ms(now_ms).unwrap_or(0).max(valid_clock + 1)
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tombstone {
    pub key: String,
    pub at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncMetaFile {
    pub version: u32,
    #[serde(default)]
    pub clock: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_synced_at: Option<u64>,
    #[serde(default)]
    pub tombstones: Vec<Tombstone>,
}

impl Default for SyncMetaFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            clock: 0,
            last_synced_at: None,
            tombstones: Vec::new(),
        }
    }
}

impl Versioned for SyncMetaFile {
    fn version(&self) -> u32 {
        self.version
    }
}

impl SyncMetaFile {
    pub(super) fn has_pending_changes(&self) -> bool {
        validate_ts_ms(self.clock)
            .is_some_and(|clock| clock > self.last_synced_at.and_then(validate_ts_ms).unwrap_or(0))
    }

    pub(crate) fn tick_at(&mut self, now_ms: u64) -> u64 {
        let next = next_clock_value(now_ms, self.clock);
        self.clock = next;
        next
    }

    pub(crate) fn tick(&mut self) -> u64 {
        self.tick_at(now_millis_u64())
    }

    pub(crate) fn checked_tick_at(&mut self, now_ms: u64) -> Result<u64, String> {
        let next = next_clock_value(now_ms, self.clock);
        self.clock =
            validate_ts_ms(next).ok_or("无法生成有效的资料修改时间，请检查系统日期和同步时钟。")?;
        Ok(next)
    }

    pub(crate) fn checked_tick(&mut self) -> Result<u64, String> {
        self.checked_tick_at(now_millis_u64())
    }

    /// 仅当时间戳在有效范围 [2015-01-01, 2100-01-01) 内时才推进 clock。
    pub(crate) fn advance_clock(&mut self, ts: u64) {
        if let Some(valid) = validate_ts_ms(ts) {
            let base = validate_ts_ms(self.clock).unwrap_or(0);
            self.clock = base.max(valid);
        }
    }

    pub(crate) fn record_tombstone(&mut self, key: String, at: u64) {
        if let Some(existing) = self.tombstones.iter_mut().find(|item| item.key == key) {
            existing.at = existing.at.max(at);
        } else {
            self.tombstones.push(Tombstone { key, at });
        }
        self.tombstones.sort_by(|a, b| a.key.cmp(&b.key));
    }

    pub(crate) fn remove_tombstone(&mut self, key: &str) {
        self.tombstones.retain(|item| item.key != key);
    }
}

pub(crate) fn sync_meta_path_beside(data_path: &Path) -> PathBuf {
    data_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(SYNC_META_FILE)
}

pub(crate) fn read_sync_meta_at(guard: &StorageGuard, path: &Path) -> Result<SyncMetaFile, String> {
    read_json_or_default(guard, path)
}

pub(crate) fn commit_with_meta(
    guard: &StorageGuard,
    path: &Path,
    bytes: Vec<u8>,
    meta: &SyncMetaFile,
) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("资料文件名无效。")?;
    let files = [
        (name.to_owned(), bytes),
        (
            SYNC_META_FILE.to_owned(),
            serde_json::to_vec(meta).map_err(|_| "无法编码同步记录。")?,
        ),
    ];
    crate::storage::staged_commit(guard, path.parent().unwrap(), &files)?;
    notify_library_dirty();
    Ok(())
}

#[cfg(test)]
pub(crate) fn write_sync_meta_at(
    guard: &StorageGuard,
    path: &Path,
    meta: &SyncMetaFile,
) -> Result<(), String> {
    super::super::write_json_atomic(guard, path, meta)?;
    notify_library_dirty();
    Ok(())
}

pub(crate) fn notify_library_dirty() {
    super::scheduler::SCHEDULER.library_dirty();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::entries::tests::collection;
    use crate::library::{
        collections, favorites, history, playlists, read_json_or_default, unavailable,
        TrackSnapshotInput,
    };
    use std::fs;
    use uuid::Uuid;

    fn temp_root(prefix: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        crate::storage::set_test_root(root.clone());
        root
    }

    fn track_input(bvid: &str) -> TrackSnapshotInput {
        TrackSnapshotInput {
            bvid: bvid.to_owned(),
            title: "测试曲目".to_owned(),
            uploader: "测试作者".to_owned(),
            music_metadata: None,
            thumbnail_url: "https://example.com/cover.jpg".to_owned(),
            duration_seconds: 120,
        }
    }

    #[test]
    fn hybrid_clock_beats_one_hour_ahead_remote_on_subsequent_edits_and_deletes() {
        let root = temp_root("bili-hybrid-clock");
        let guard = crate::storage::lock_storage().unwrap();
        let meta_path = root.join(SYNC_META_FILE);
        let one_hour_ahead = now_millis_u64() + 3_600_000;
        let mut meta = SyncMetaFile::default();
        meta.advance_clock(one_hour_ahead);
        write_sync_meta_at(&guard, &meta_path, &meta).unwrap();
        drop(guard);

        let fav_added = favorites::toggle_favorite(track_input("BV1rW4y1Q7o7")).unwrap();
        assert!(fav_added.favorited);

        let guard = crate::storage::lock_storage().unwrap();
        let fav_file: favorites::FavoritesFile =
            read_json_or_default(&guard, &root.join("favorites.json")).unwrap();
        let add_ts = fav_file.times[&fav_entry_key("video:bv1rw4y1q7o7")];
        assert!(add_ts > one_hour_ahead);
        assert_eq!(fav_file.times[&fav_pos_key("video:bv1rw4y1q7o7")], add_ts);
        drop(guard);

        let fav_removed = favorites::toggle_favorite(track_input("BV1rW4y1Q7o7")).unwrap();
        assert!(!fav_removed.favorited);

        let guard = crate::storage::lock_storage().unwrap();
        let fav_file: favorites::FavoritesFile =
            read_json_or_default(&guard, &root.join("favorites.json")).unwrap();
        assert!(!fav_file
            .times
            .contains_key(&fav_entry_key("video:bv1rw4y1q7o7")));
        assert!(!fav_file.positions.contains_key("video:bv1rw4y1q7o7"));
        let meta_after = read_sync_meta_at(&guard, &meta_path).unwrap();
        let del_ts = meta_after
            .tombstones
            .iter()
            .find(|t| t.key == fav_entry_key("video:bv1rw4y1q7o7"))
            .unwrap()
            .at;
        assert!(del_ts > add_ts);
        assert_eq!(meta_after.clock, del_ts);
        drop(guard);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn every_mutation_entry_records_times_positions_and_tombstones() {
        let root = temp_root("bili-all-mutations");

        // 1. 收藏：视频增、排、删；合集增、更新、删
        favorites::toggle_favorite(track_input("BV1rW4y1Q7o7")).unwrap();
        favorites::toggle_favorite(track_input("BV1gB7m6eEHm")).unwrap();
        favorites::reorder_favorite(0, 1).unwrap();
        let col_fav = collections::toggle_collection_favorite(collection()).unwrap();
        assert!(col_fav.favorited);
        let col_entry_id = col_fav.items[0].entry_id().to_owned();
        let mut updated_col = collection();
        updated_col.title = "刷新后合集".to_owned();
        assert!(
            collections::update_collection_entry(col_entry_id.clone(), None, updated_col).unwrap()
        );

        {
            let guard = crate::storage::lock_storage().unwrap();
            let fav: favorites::FavoritesFile =
                read_json_or_default(&guard, &root.join("favorites.json")).unwrap();
            assert!(fav.times.contains_key(&fav_entry_key("video:bv1rw4y1q7o7")));
            assert!(fav.times.contains_key(&fav_pos_key("video:bv1rw4y1q7o7")));
            assert!(fav.positions.contains_key("video:bv1rw4y1q7o7"));
            assert!(fav.positions.contains_key("collection:31"));
        }

        collections::remove_collection_entry(col_entry_id, None).unwrap();
        {
            let guard = crate::storage::lock_storage().unwrap();
            let fav: favorites::FavoritesFile =
                read_json_or_default(&guard, &root.join("favorites.json")).unwrap();
            assert!(!fav.times.contains_key(&fav_entry_key("collection:31")));
            assert!(!fav.positions.contains_key("collection:31"));
            let meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE)).unwrap();
            assert!(meta
                .tombstones
                .iter()
                .any(|t| t.key == fav_entry_key("collection:31")));
        }

        // 2. 歌单：创建、改名、加歌、排歌、删歌、加合集、加合集视频、更新合集、删合集、排序歌单、导入歌单、删歌单
        let pls = playlists::create_playlist("歌单A".to_owned()).unwrap();
        let pid_a = pls[0].id.clone();
        playlists::rename_playlist(pid_a.clone(), "歌单A-改".to_owned()).unwrap();
        playlists::add_to_playlist(pid_a.clone(), track_input("BV1rW4y1Q7o7")).unwrap();
        playlists::add_to_playlist(pid_a.clone(), track_input("BV1gB7m6eEHm")).unwrap();
        playlists::reorder_playlist_item(pid_a.clone(), 0, 1).unwrap();
        playlists::remove_from_playlist(pid_a.clone(), "BV1gB7m6eEHm".to_owned()).unwrap();

        let pls_col = collections::add_collection_to_playlist(pid_a.clone(), collection()).unwrap();
        let pl_col_entry_id = pls_col[0]
            .items
            .iter()
            .find(|e| e.collection_id() == Some(31))
            .unwrap()
            .entry_id()
            .to_owned();
        let mut updated_pl_col = collection();
        updated_pl_col.title = "歌单合集新标题".to_owned();
        assert!(collections::update_collection_entry(
            pl_col_entry_id.clone(),
            Some(pid_a.clone()),
            updated_pl_col
        )
        .unwrap());
        collections::add_collection_videos_to_playlist(pid_a.clone(), collection()).unwrap();

        {
            let guard = crate::storage::lock_storage().unwrap();
            let file: playlists::PlaylistsFile =
                read_json_or_default(&guard, &root.join("playlists.json")).unwrap();
            assert!(file.times.contains_key(&playlist_key(&pid_a)));
            assert!(file.times.contains_key(&playlist_name_key(&pid_a)));
            assert!(file.times.contains_key(&playlist_source_key(&pid_a)));
            assert!(file.times.contains_key(&playlist_pos_key(&pid_a)));
            assert!(file
                .positions
                .contains_key(&playlist_item_key(&pid_a, "video:bv1rw4y1q7o7")));
            assert!(file
                .times
                .contains_key(&playlist_item_pos_key(&pid_a, "video:bv1rw4y1q7o7")));
            assert!(file
                .times
                .contains_key(&playlist_item_key(&pid_a, "collection:31")));
        }

        collections::remove_collection_entry(pl_col_entry_id, Some(pid_a.clone())).unwrap();
        let imported = playlists::create_imported_playlist(
            "导入收藏夹".to_owned(),
            vec![track_input("BV1FEQuBXEn1")],
            Some("https://space.bilibili.com/42/favlist?fid=12345".to_owned()),
        )
        .unwrap();
        playlists::reorder_playlist(0, 1).unwrap();
        playlists::delete_playlist(imported.id.clone()).unwrap();

        {
            let guard = crate::storage::lock_storage().unwrap();
            let file: playlists::PlaylistsFile =
                read_json_or_default(&guard, &root.join("playlists.json")).unwrap();
            assert!(!file.times.contains_key(&playlist_key(&imported.id)));
            assert!(!file.positions.contains_key(&playlist_key(&imported.id)));
            let meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE)).unwrap();
            assert!(meta
                .tombstones
                .iter()
                .any(|t| t.key == playlist_key(&imported.id)));
            assert!(meta
                .tombstones
                .iter()
                .any(|t| t.key == playlist_item_key(&pid_a, "collection:31")));
        }

        // 3. 听歌记录（含单条删除与清空）与失效清理
        history::record_play(
            track_input("BV1rW4y1Q7o7"),
            Some(11),
            Some(1),
            Some("P1".into()),
        )
        .unwrap();
        history::record_play(track_input("BV1gB7m6eEHm"), None, None, None).unwrap();
        {
            let guard = crate::storage::lock_storage().unwrap();
            let hpath = root.join("play-history.json");
            history::delete_play_history_at(&guard, &hpath, &["BV1gB7m6eEHm".to_owned()]).unwrap();
            let meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE)).unwrap();
            assert!(meta
                .tombstones
                .iter()
                .any(|t| t.key == hist_entry_key("BV1gB7m6eEHm")));
            history::clear_play_history_at(&guard, &hpath).unwrap();
            let hfile: history::PlayHistoryFile = read_json_or_default(&guard, &hpath).unwrap();
            assert!(hfile.items.is_empty());
            assert!(hfile.times.contains_key(HIST_CLEARED_AT_KEY));
        }

        unavailable::mark_track_unavailable("BV1rW4y1Q7o7".to_owned(), "失效".to_owned()).unwrap();
        let purged = unavailable::purge_unavailable_tracks().unwrap();
        assert_eq!(
            (purged.removed_favorites, purged.removed_playlist_items),
            (1, 1)
        );

        {
            let guard = crate::storage::lock_storage().unwrap();
            let meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE)).unwrap();
            assert!(meta
                .tombstones
                .iter()
                .any(|t| t.key == fav_entry_key("video:bv1rw4y1q7o7")));
            assert!(meta
                .tombstones
                .iter()
                .any(|t| t.key == playlist_item_key(&pid_a, "video:bv1rw4y1q7o7")));
        }

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_14_digit_timestamps_normalize_on_read_and_empty_maps_omit() {
        let legacy_fav = r#"{"version":1,"items":[{"bvid":"BV1rW4y1Q7o7","title":"t","uploader":"u","thumbnailUrl":"","durationSeconds":1,"addedAt":"20240101080000"}]}"#;
        let fav: favorites::FavoritesFile = serde_json::from_str(legacy_fav).unwrap();
        assert_eq!(fav.items[0].added_at(), "1704067200000");
        assert!(fav.times.is_empty());
        assert!(fav.positions.is_empty());
        let encoded_fav = serde_json::to_value(&fav).unwrap();
        assert!(encoded_fav.get("times").is_none());
        assert!(encoded_fav.get("positions").is_none());

        let legacy_pls = r#"{"version":1,"playlists":[{"id":"p1","name":"n","createdAt":"20240101080000","items":[]}]}"#;
        let pls: playlists::PlaylistsFile = serde_json::from_str(legacy_pls).unwrap();
        assert_eq!(pls.playlists[0].created_at, "1704067200000");
        assert!(pls.times.is_empty());
        assert!(pls.positions.is_empty());
        let encoded_pls = serde_json::to_value(&pls).unwrap();
        assert!(encoded_pls.get("times").is_none());
        assert!(encoded_pls.get("positions").is_none());
    }
}
