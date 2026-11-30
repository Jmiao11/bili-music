use super::super::entries::LibraryEntry;
use super::super::{
    library_file_path, now_string, read_json_or_default, write_json_atomic, Versioned,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

pub(crate) const DELETED_FILE: &str = "deleted.json";
pub(crate) const TOMBSTONE_TTL_MS: u64 = 180 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeletedRecord {
    pub(crate) key: String,
    pub(crate) at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct DeletedList {
    pub(crate) version: u32,
    pub(crate) items: Vec<DeletedRecord>,
}

impl Default for DeletedList {
    fn default() -> Self {
        Self {
            version: 1,
            items: Vec::new(),
        }
    }
}

impl Versioned for DeletedList {
    fn version(&self) -> u32 {
        1
    }
}

pub(crate) fn deleted_path(guard: &crate::storage::StorageGuard) -> Result<PathBuf, String> {
    library_file_path(guard, DELETED_FILE)
}

pub(crate) fn read_deleted(guard: &crate::storage::StorageGuard) -> Result<DeletedList, String> {
    read_json_or_default(guard, &deleted_path(guard)?)
}

pub(crate) fn write_deleted(
    guard: &crate::storage::StorageGuard,
    list: &DeletedList,
) -> Result<(), String> {
    let path = deleted_path(guard)?;
    write_json_atomic(guard, &path, list)
}

/// 记录一次删除。键带容器前缀，收藏与各歌单互不影响。
pub(crate) fn record_deleted(guard: &crate::storage::StorageGuard, key: &str) -> Result<(), String> {
    let mut list = read_deleted(guard)?;
    let at = now_string();
    let at_ms = parse_ms(&at);
    match list.items.iter_mut().find(|item| item.key == key) {
        Some(record) => {
            if at_ms > parse_ms(&record.at) {
                record.at = at;
            }
        }
        None => list.items.push(DeletedRecord {
            key: key.to_owned(),
            at,
        }),
    }
    prune(&mut list, at_ms);
    write_deleted(guard, &list)
}

pub(crate) fn clear_deleted(guard: &crate::storage::StorageGuard) -> Result<(), String> {
    write_deleted(guard, &DeletedList::default())
}

pub(crate) fn prune(list: &mut DeletedList, now_ms: u64) {
    let cutoff = now_ms.saturating_sub(TOMBSTONE_TTL_MS);
    list.items.retain(|item| parse_ms(&item.at) >= cutoff);
}

pub(crate) fn favorite_delete_key(entry_key: &str) -> String {
    format!("fav/{entry_key}")
}

pub(crate) fn playlist_time_key(id: &str) -> String {
    format!("pl/{id}")
}

pub(crate) fn playlist_delete_key(id: &str) -> String {
    playlist_time_key(id)
}

pub(crate) fn playlist_item_time_key(id: &str, entry_key: &str) -> String {
    format!("pl/{id}/item/{entry_key}")
}

pub(crate) fn playlist_item_delete_key(id: &str, entry_key: &str) -> String {
    playlist_item_time_key(id, entry_key)
}

pub(crate) fn playlist_item_prefix(id: &str) -> String {
    format!("pl/{id}/item/")
}

pub(crate) fn playlist_items_order_key(id: &str) -> String {
    format!("pl/{id}/@order")
}

pub(crate) const FAVORITES_ORDER_KEY: &str = "@order";

pub(crate) fn parse_ms(value: &str) -> u64 {
    value.trim().parse::<u64>().unwrap_or(0)
}

pub(crate) fn max_stamp(left: &str, right: &str) -> String {
    if parse_ms(left) >= parse_ms(right) {
        left.to_owned()
    } else {
        right.to_owned()
    }
}

pub(crate) fn earliest_stamp(left: &str, right: &str) -> String {
    let left_ms = parse_ms(left);
    let right_ms = parse_ms(right);
    if left_ms == 0 {
        return right.to_owned();
    }
    if right_ms == 0 {
        return left.to_owned();
    }
    if left_ms <= right_ms {
        left.to_owned()
    } else {
        right.to_owned()
    }
}

pub(crate) fn map_ms(map: &BTreeMap<String, String>, key: &str) -> u64 {
    map.get(key).map(|value| parse_ms(value)).unwrap_or(0)
}

/// 条目自带的加入时间，作为没有记录时间时的兜底。
pub(crate) fn entry_base_ms(entry: &LibraryEntry) -> u64 {
    if let Some(video) = entry.video() {
        return parse_ms(&video.added_at);
    }
    entry
        .collection()
        .map(|collection| parse_ms(&collection.added_at))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::DeletedList;

    #[test]
    fn prune_drops_expired_records() {
        // 时间戳使用与生产一致的毫秒量级（TOMBSTONE_TTL_MS 为 180 天）；
        // 若 now 小于 TTL，cutoff 会饱和为 0，无法区分新旧记录。
        let now = super::TOMBSTONE_TTL_MS + 1_000_000;
        let mut list = DeletedList::default();
        list.items.push(super::DeletedRecord {
            key: "old".to_owned(),
            at: "1000".to_owned(),
        });
        list.items.push(super::DeletedRecord {
            key: "fresh".to_owned(),
            at: (super::TOMBSTONE_TTL_MS + 2_000_000).to_string(),
        });
        super::prune(&mut list, now);
        assert_eq!(list.items.len(), 1);
        assert_eq!(list.items[0].key, "fresh");
    }

    #[test]
    fn keys_never_collide_between_favorites_and_playlists() {
        assert_eq!(super::favorite_delete_key("video:bv1"), "fav/video:bv1");
        assert_eq!(super::playlist_delete_key("p1"), "pl/p1");
        assert_eq!(
            super::playlist_item_delete_key("p1", "video:bv1"),
            "pl/p1/item/video:bv1"
        );
        assert_ne!(
            super::favorite_delete_key("video:bv1"),
            super::playlist_item_delete_key("p1", "video:bv1")
        );
    }
}
