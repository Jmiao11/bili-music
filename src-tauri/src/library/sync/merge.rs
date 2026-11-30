use super::super::entries::LibraryEntry;
use super::super::favorites::FavoritesFile;
use super::super::history::{PlayHistoryFile, PlayHistoryItem};
use super::super::playlists::{Playlist, PlaylistsFile};
use super::vault::{
    earliest_stamp, entry_base_ms, map_ms, max_stamp, parse_ms, prune, DeletedList, DeletedRecord,
};
use super::Vault;
use std::collections::{BTreeMap, BTreeSet};

const MAX_PLAY_HISTORY_ITEMS: usize = 200;

#[derive(Default, Debug)]
pub(crate) struct MergeStats {
    pub favorites: usize,
    pub playlists: usize,
    pub history: usize,
}

type StampMap = BTreeMap<String, String>;
type DeletedMap = BTreeMap<String, u64>;

fn deleted_map(list: &DeletedList) -> DeletedMap {
    list.items
        .iter()
        .map(|item| (item.key.clone(), parse_ms(&item.at)))
        .collect()
}

/// 记录是否仍存活：删除时间 >= 记录时间算删除，重新加入（时间更大）自动复活。
fn alive(time: u64, key: &str, deleted: &DeletedMap) -> bool {
    match deleted.get(key) {
        Some(deleted_at) => time > *deleted_at,
        None => true,
    }
}

fn pick(
    local: Option<&(LibraryEntry, u64)>,
    remote: Option<&(LibraryEntry, u64)>,
) -> Option<LibraryEntry> {
    match (local, remote) {
        (Some((left, local_time)), Some((_, remote_time))) if *local_time >= *remote_time => {
            Some(LibraryEntry::clone(left))
        }
        (Some(_), Some(right)) => Some(LibraryEntry::clone(&right.0)),
        (Some((left, _)), None) => Some(LibraryEntry::clone(left)),
        (None, Some((right, _))) => Some(LibraryEntry::clone(right)),
        (None, None) => None,
    }
}

fn live_favorites(file: &FavoritesFile, deleted: &DeletedMap) -> BTreeMap<String, (LibraryEntry, u64)> {
    let mut map: BTreeMap<String, (LibraryEntry, u64)> = BTreeMap::new();
    for entry in &file.items {
        let key = entry.key();
        let time = map_ms(&file.times, &key).max(entry_base_ms(entry));
        if !alive(time, &super::vault::favorite_delete_key(&key), deleted) {
            continue;
        }
        match map.get(&key) {
            Some((_, existing)) if *existing >= time => {}
            _ => {
                map.insert(key, (LibraryEntry::clone(entry), time));
            }
        }
    }
    map
}

fn merge_favorites(local: &FavoritesFile, remote: &FavoritesFile, deleted: &DeletedMap) -> FavoritesFile {
    let local_live = live_favorites(local, deleted);
    let remote_live = live_favorites(remote, deleted);

    let base = if parse_ms(&local.order_at) >= parse_ms(&remote.order_at) {
        local
    } else {
        remote
    };

    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut items: Vec<LibraryEntry> = Vec::new();
    for entry in &base.items {
        let key = entry.key();
        if !seen.insert(key.clone()) {
            continue;
        }
        if let Some(chosen) = pick(local_live.get(&key), remote_live.get(&key)) {
            items.push(chosen);
        }
    }

    let mut extras: Vec<(u64, LibraryEntry)> = local_live
        .iter()
        .chain(remote_live.iter())
        .filter(|(key, _)| !seen.contains(key.as_str()))
        .map(|(_, (entry, time))| (*time, LibraryEntry::clone(entry)))
        .collect();
    extras.sort_by(|left, right| {
        left.0
            .cmp(&right.0)
            .then_with(|| left.1.key().cmp(&right.1.key()))
    });
    items.extend(extras.into_iter().map(|(_, entry)| entry));

    let mut times: StampMap = BTreeMap::new();
    for entry in &items {
        let key = entry.key();
        let time = local_live
            .get(&key)
            .map(|(_, time)| *time)
            .unwrap_or(0)
            .max(remote_live.get(&key).map(|(_, time)| *time).unwrap_or(0));
        if time > 0 {
            times.insert(key, time.to_string());
        }
    }

    FavoritesFile {
        version: if items.iter().any(|entry| entry.collection_id().is_some()) {
            2
        } else {
            1
        },
        items,
        times,
        order_at: max_stamp(&local.order_at, &remote.order_at),
    }
}

fn live_playlists(file: &PlaylistsFile, deleted: &DeletedMap) -> BTreeMap<String, (Playlist, u64)> {
    let mut map: BTreeMap<String, (Playlist, u64)> = BTreeMap::new();
    for playlist in &file.playlists {
        let time_key = super::vault::playlist_time_key(&playlist.id);
        let time = map_ms(&file.times, &time_key).max(parse_ms(&playlist.created_at));
        if !alive(
            time,
            &super::vault::playlist_delete_key(&playlist.id),
            deleted,
        ) {
            continue;
        }
        match map.get(&playlist.id) {
            Some((_, existing)) if *existing >= time => {}
            _ => {
                map.insert(playlist.id.clone(), (Playlist::clone(playlist), time));
            }
        }
    }
    map
}

fn merge_items(
    playlist_id: &str,
    local: Option<&Playlist>,
    remote: Option<&Playlist>,
    local_times: &StampMap,
    remote_times: &StampMap,
    deleted: &DeletedMap,
) -> (Vec<LibraryEntry>, StampMap) {
    let collect = |source: Option<&Playlist>, times: &StampMap| {
        let mut map: BTreeMap<String, (LibraryEntry, u64)> = BTreeMap::new();
        let Some(playlist) = source else {
            return map;
        };
        for entry in &playlist.items {
            let key = entry.key();
            let time = map_ms(
                times,
                &super::vault::playlist_item_time_key(playlist_id, &key),
            )
            .max(entry_base_ms(entry));
            if !alive(
                time,
                &super::vault::playlist_item_delete_key(playlist_id, &key),
                deleted,
            ) {
                continue;
            }
            match map.get(&key) {
                Some((_, existing)) if *existing >= time => {}
                _ => {
                    map.insert(key, (LibraryEntry::clone(entry), time));
                }
            }
        }
        map
    };
    let local_live = collect(local, local_times);
    let remote_live = collect(remote, remote_times);

    let order_key = super::vault::playlist_items_order_key(playlist_id);
    let base = if map_ms(local_times, &order_key) >= map_ms(remote_times, &order_key) {
        local
    } else {
        remote
    };

    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut items: Vec<LibraryEntry> = Vec::new();
    if let Some(playlist) = base {
        for entry in &playlist.items {
            let key = entry.key();
            if !seen.insert(key.clone()) {
                continue;
            }
            if let Some(chosen) = pick(local_live.get(&key), remote_live.get(&key)) {
                items.push(chosen);
            }
        }
    }

    let mut extras: Vec<(u64, LibraryEntry)> = local_live
        .iter()
        .chain(remote_live.iter())
        .filter(|(key, _)| !seen.contains(key.as_str()))
        .map(|(_, (entry, time))| (*time, LibraryEntry::clone(entry)))
        .collect();
    extras.sort_by(|left, right| {
        left.0
            .cmp(&right.0)
            .then_with(|| left.1.key().cmp(&right.1.key()))
    });
    items.extend(extras.into_iter().map(|(_, entry)| entry));

    let mut times: StampMap = BTreeMap::new();
    for entry in &items {
        let key = entry.key();
        let time = local_live
            .get(&key)
            .map(|(_, time)| *time)
            .unwrap_or(0)
            .max(remote_live.get(&key).map(|(_, time)| *time).unwrap_or(0));
        if time > 0 {
            times.insert(
                super::vault::playlist_item_time_key(playlist_id, &key),
                time.to_string(),
            );
        }
    }
    let order_stamp = max_stamp(
        local_times.get(&order_key).map(String::as_str).unwrap_or(""),
        remote_times.get(&order_key).map(String::as_str).unwrap_or(""),
    );
    if !order_stamp.is_empty() {
        times.insert(order_key, order_stamp);
    }
    (items, times)
}

fn merge_playlists(
    local: &PlaylistsFile,
    remote: &PlaylistsFile,
    deleted: &DeletedMap,
) -> PlaylistsFile {
    let local_live = live_playlists(local, deleted);
    let remote_live = live_playlists(remote, deleted);

    let ids: BTreeSet<String> = local_live
        .keys()
        .chain(remote_live.keys())
        .cloned()
        .collect();

    let mut merged: BTreeMap<String, Playlist> = BTreeMap::new();
    let mut times: StampMap = BTreeMap::new();
    for id in &ids {
        let local_pair = local_live.get(id);
        let remote_pair = remote_live.get(id);
        let local_time = local_pair.map(|(_, time)| *time).unwrap_or(0);
        let remote_time = remote_pair.map(|(_, time)| *time).unwrap_or(0);
        if local_time == 0 && remote_time == 0 {
            continue;
        }
        let name = if remote_time > local_time {
            remote_pair
                .map(|(playlist, _)| playlist.name.clone())
                .unwrap_or_default()
        } else {
            local_pair
                .map(|(playlist, _)| playlist.name.clone())
                .unwrap_or_default()
        };
        let created_at = match (local_pair, remote_pair) {
            (Some((left, _)), Some((right, _))) => earliest_stamp(&left.created_at, &right.created_at),
            (Some((left, _)), None) => left.created_at.clone(),
            (None, Some((right, _))) => right.created_at.clone(),
            (None, None) => String::new(),
        };
        // 来源链接与名称取同一侧（时间较新），避免名称与来源错位。
        let source = if remote_time > local_time {
            remote_pair.and_then(|(playlist, _)| playlist.source.clone())
        } else {
            local_pair.and_then(|(playlist, _)| playlist.source.clone())
        };
        let (items, item_times) = merge_items(
            id,
            local_pair.map(|(playlist, _)| playlist),
            remote_pair.map(|(playlist, _)| playlist),
            &local.times,
            &remote.times,
            deleted,
        );
        times.insert(
            super::vault::playlist_time_key(id),
            local_time.max(remote_time).to_string(),
        );
        times.extend(item_times);
        merged.insert(
            id.clone(),
            Playlist {
                id: id.clone(),
                name,
                created_at,
                items,
                source,
            },
        );
    }

    let base = if parse_ms(&local.order_at) >= parse_ms(&remote.order_at) {
        local
    } else {
        remote
    };
    let mut playlists: Vec<Playlist> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for playlist in &base.playlists {
        if !seen.insert(playlist.id.clone()) {
            continue;
        }
        if let Some(item) = merged.get(&playlist.id) {
            playlists.push(Playlist::clone(item));
        }
    }
    let mut extras: Vec<(u64, String)> = merged
        .iter()
        .filter(|(id, _)| !seen.contains(id.as_str()))
        .map(|(id, playlist)| {
            (
                map_ms(&times, &super::vault::playlist_time_key(id)),
                playlist.id.clone(),
            )
        })
        .collect();
    extras.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));
    for (_, id) in extras {
        if let Some(item) = merged.get(&id) {
            playlists.push(Playlist::clone(item));
        }
    }

    PlaylistsFile {
        version: if playlists
            .iter()
            .any(|playlist| playlist.items.iter().any(|entry| entry.collection_id().is_some()))
        {
            2
        } else {
            1
        },
        playlists,
        times,
        order_at: max_stamp(&local.order_at, &remote.order_at),
    }
}

fn merge_history(local: &PlayHistoryFile, remote: &PlayHistoryFile) -> Vec<PlayHistoryItem> {
    let mut map: BTreeMap<String, PlayHistoryItem> = BTreeMap::new();
    for item in local.items.iter().chain(remote.items.iter()) {
        let key = item.bvid.to_ascii_lowercase();
        match map.get_mut(&key) {
            None => {
                map.insert(key, PlayHistoryItem::clone(item));
            }
            Some(existing) => {
                let count = existing.count.max(item.count);
                if parse_ms(&item.last_played_at) > parse_ms(&existing.last_played_at) {
                    *existing = PlayHistoryItem::clone(item);
                }
                existing.count = count;
            }
        }
    }
    let mut items: Vec<PlayHistoryItem> = map.into_values().collect();
    items.sort_by(|left, right| {
        parse_ms(&right.last_played_at).cmp(&parse_ms(&left.last_played_at))
    });
    items.truncate(MAX_PLAY_HISTORY_ITEMS);
    items
}

fn merge_deleted(local: &DeletedList, remote: &DeletedList, now: u64) -> DeletedList {
    let mut records: BTreeMap<String, u64> = BTreeMap::new();
    for item in local.items.iter().chain(remote.items.iter()) {
        let at = parse_ms(&item.at);
        let slot = records.entry(item.key.clone()).or_insert(at);
        if at > *slot {
            *slot = at;
        }
    }
    let mut list = DeletedList::default();
    for (key, at) in records {
        list.items.push(DeletedRecord {
            key,
            at: at.to_string(),
        });
    }
    prune(&mut list, now);
    list
}

pub(crate) fn merge(local: &Vault, remote: &Vault, now: u64) -> (Vault, MergeStats) {
    let deleted = merge_deleted(&local.deleted, &remote.deleted, now);
    let deleted_map = deleted_map(&deleted);

    let favorites = merge_favorites(&local.favorites, &remote.favorites, &deleted_map);
    let playlists = merge_playlists(&local.playlists, &remote.playlists, &deleted_map);
    let history_items = merge_history(&local.history, &remote.history);

    let stats = MergeStats {
        favorites: favorites.items.len(),
        playlists: playlists.playlists.len(),
        history: history_items.len(),
    };

    (
        Vault {
            favorites,
            playlists,
            history: PlayHistoryFile {
                version: local.history.version,
                items: history_items,
            },
            deleted,
        },
        stats,
    )
}
