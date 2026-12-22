#![allow(dead_code)]

use super::super::entries::LibraryEntry;
use super::super::favorites::FavoritesFile;
use super::super::history::{PlayHistoryFile, PlayHistoryItem};
use super::super::playlists::{Playlist, PlaylistSource, PlaylistsFile};
use super::super::VERSION;
use super::meta::{
    fav_entry_key, fav_pos_key, hist_entry_key, normalize_timestamp_str, parse_timestamp_ms,
    playlist_item_key, playlist_item_pos_key, playlist_key, playlist_name_key, playlist_pos_key,
    playlist_source_key, validate_ts_ms, Tombstone, HIST_CLEARED_AT_KEY,
};
use super::meta::{link_time_key, playlist_link_key};
use super::pos::{generate_initial_positions, pos_after};
use crate::library::linked::{LinkedSource, LinkedTrackDecision};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub const TOMBSTONE_TTL_MS: u64 = 180 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncSnapshot {
    pub favorites: FavoritesFile,
    pub playlists: PlaylistsFile,
    pub history: PlayHistoryFile,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncState {
    pub snapshot: SyncSnapshot,
    #[serde(default)]
    pub tombstones: Vec<Tombstone>,
}

fn canonicalize_value(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let sorted: BTreeMap<String, Value> = map
                .into_iter()
                .map(|(k, v)| (k, canonicalize_value(v)))
                .collect();
            let mut out = serde_json::Map::new();
            for (k, v) in sorted {
                out.insert(k, v);
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(canonicalize_value).collect()),
        other => other,
    }
}

pub fn canonical_json<T: Serialize>(value: &T) -> String {
    let raw = serde_json::to_value(value).unwrap_or(Value::Null);
    serde_json::to_string(&canonicalize_value(raw)).unwrap_or_default()
}

fn pick_by_time<T: Serialize>(t_a: u64, v_a: T, t_b: u64, v_b: T) -> (u64, T) {
    if t_a > t_b {
        (t_a, v_a)
    } else if t_b > t_a {
        (t_b, v_b)
    } else if canonical_json(&v_a) >= canonical_json(&v_b) {
        (t_a, v_a)
    } else {
        (t_b, v_b)
    }
}

#[derive(Clone)]
struct Timed<T> {
    time: u64,
    explicit: bool,
    value: T,
}

fn pick_timed<T: Serialize>(a: Option<Timed<T>>, b: Option<Timed<T>>) -> Option<Timed<T>> {
    match (a, b) {
        (Some(a), Some(b)) => {
            let explicit = a.explicit || b.explicit;
            let (time, value) = pick_by_time(a.time, a.value, b.time, b.value);
            Some(Timed {
                time,
                explicit,
                value,
            })
        }
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

// 旧客户端写回同一 BV 时可能没有音乐字段，保留另一端已有的曲目信息。
fn pick_entry(
    a: Option<&Timed<LibraryEntry>>,
    b: Option<&Timed<LibraryEntry>>,
    deleted_at: Option<&u64>,
) -> Option<Timed<LibraryEntry>> {
    let mut winner = pick_timed(a.cloned(), b.cloned())?;
    if deleted_at.is_some_and(|&del| del >= winner.time) {
        return None;
    }
    if let LibraryEntry::Video { video, .. } = &mut winner.value {
        if video.music_metadata.is_none() {
            video.music_metadata = a
                .into_iter()
                .chain(b)
                .filter(|row| deleted_at.is_none_or(|&del| row.time > del))
                .filter_map(|row| row.value.video())
                .find_map(|v| v.music_metadata.clone());
        }
    }
    Some(winner)
}

fn valid_time_from_map(times: &BTreeMap<String, u64>, key: &str) -> Option<u64> {
    times.get(key).copied().and_then(validate_ts_ms)
}

fn ts_or_zero(raw: &str) -> u64 {
    parse_timestamp_ms(raw).unwrap_or(0)
}

fn merge_tombstone_maps(a: &[Tombstone], b: &[Tombstone]) -> BTreeMap<String, u64> {
    let mut map = BTreeMap::new();
    for t in a.iter().chain(b.iter()) {
        let valid_at = validate_ts_ms(t.at).unwrap_or(0);
        if valid_at == 0 {
            continue;
        }
        map.entry(t.key.clone())
            .and_modify(|existing: &mut u64| *existing = (*existing).max(valid_at))
            .or_insert(valid_at);
    }
    map
}

fn deduplicate_entries_map(
    entries: &[LibraryEntry],
    times: &BTreeMap<String, u64>,
    key_fn: impl Fn(&str) -> String,
) -> BTreeMap<String, Timed<LibraryEntry>> {
    let mut map: BTreeMap<String, Timed<LibraryEntry>> = BTreeMap::new();
    for entry in entries {
        let stable_key = entry.key();
        let time_key = key_fn(&stable_key);
        let (time, explicit) = match valid_time_from_map(times, &time_key) {
            Some(t) => (t, true),
            None => (ts_or_zero(entry.added_at()), false),
        };
        let candidate = Timed {
            time,
            explicit,
            value: entry.clone(),
        };
        let merged = match map.remove(&stable_key) {
            Some(existing) => pick_timed(Some(existing), Some(candidate)).unwrap(),
            None => candidate,
        };
        map.insert(stable_key, merged);
    }
    map
}

fn resolve_item_positions(
    entries: &[LibraryEntry],
    stored: &BTreeMap<String, String>,
    map_key_fn: impl Fn(&str) -> String,
) -> BTreeMap<String, (String, bool)> {
    let mut out = BTreeMap::new();
    if entries.is_empty() {
        return out;
    }
    let has_any = entries
        .iter()
        .any(|e| stored.contains_key(&map_key_fn(&e.key())));
    if !has_any {
        for (entry, pos) in entries
            .iter()
            .zip(generate_initial_positions(entries.len()))
        {
            out.insert(entry.key(), (pos, false));
        }
        return out;
    }
    let mut max_pos = entries
        .iter()
        .filter_map(|e| stored.get(&map_key_fn(&e.key())).cloned())
        .max();
    for entry in entries {
        let sk = entry.key();
        let mk = map_key_fn(&sk);
        if let Some(pos) = stored.get(&mk) {
            out.insert(sk, (pos.clone(), true));
        } else {
            let next = pos_after(max_pos.as_deref());
            max_pos = Some(next.clone());
            out.insert(sk, (next, false));
        }
    }
    out
}

fn resolve_playlist_positions(
    playlists: &[Playlist],
    stored: &BTreeMap<String, String>,
) -> BTreeMap<String, (String, bool)> {
    let mut out = BTreeMap::new();
    if playlists.is_empty() {
        return out;
    }
    let has_any = playlists
        .iter()
        .any(|p| stored.contains_key(&playlist_key(&p.id)));
    if !has_any {
        for (pl, pos) in playlists
            .iter()
            .zip(generate_initial_positions(playlists.len()))
        {
            out.insert(pl.id.clone(), (pos, false));
        }
        return out;
    }
    let mut max_pos = playlists
        .iter()
        .filter_map(|p| stored.get(&playlist_key(&p.id)).cloned())
        .max();
    for pl in playlists {
        let mk = playlist_key(&pl.id);
        if let Some(pos) = stored.get(&mk) {
            out.insert(pl.id.clone(), (pos.clone(), true));
        } else {
            let next = pos_after(max_pos.as_deref());
            max_pos = Some(next.clone());
            out.insert(pl.id.clone(), (next, false));
        }
    }
    out
}

fn disambiguate_entry_ids(entries: &mut BTreeMap<String, Timed<LibraryEntry>>) {
    let mut used = HashSet::new();
    for timed in entries.values_mut() {
        match &mut timed.value {
            LibraryEntry::Video { entry_id, .. } => {
                used.insert(entry_id.clone());
            }
            LibraryEntry::Collection {
                entry_id,
                collection,
            } => {
                if !used.insert(entry_id.clone()) {
                    let disambiguated = format!("{entry_id}-c{}", collection.collection_id);
                    used.insert(disambiguated.clone());
                    *entry_id = disambiguated;
                }
            }
        }
    }
}

fn merge_favorites(
    a: &FavoritesFile,
    b: &FavoritesFile,
    tombstones: &mut BTreeMap<String, u64>,
) -> FavoritesFile {
    let mut map_a = deduplicate_entries_map(&a.items, &a.times, fav_entry_key);
    let mut map_b = deduplicate_entries_map(&b.items, &b.times, fav_entry_key);
    let pos_a = resolve_item_positions(&a.items, &a.positions, |k| k.to_owned());
    let pos_b = resolve_item_positions(&b.items, &b.positions, |k| k.to_owned());

    let mut all_keys: BTreeSet<String> = BTreeSet::new();
    all_keys.extend(map_a.keys().cloned());
    all_keys.extend(map_b.keys().cloned());

    let mut live: BTreeMap<String, Timed<LibraryEntry>> = BTreeMap::new();
    let mut live_pos: BTreeMap<String, String> = BTreeMap::new();
    let mut times = BTreeMap::new();
    let mut positions = BTreeMap::new();

    for stable_key in all_keys {
        let entry_a = map_a.remove(&stable_key);
        let entry_b = map_b.remove(&stable_key);
        let t_key = fav_entry_key(&stable_key);
        let chosen = pick_entry(entry_a.as_ref(), entry_b.as_ref(), tombstones.get(&t_key));
        let Some(timed) = chosen else {
            continue;
        };
        tombstones.remove(&t_key);
        if timed.explicit {
            times.insert(t_key, timed.time);
        }

        let pos_key = fav_pos_key(&stable_key);
        let p_a = entry_a.as_ref().and_then(|ea| {
            pos_a.get(&stable_key).map(|(p, exp)| Timed {
                time: valid_time_from_map(&a.times, &pos_key).unwrap_or(ea.time),
                explicit: a.times.contains_key(&pos_key)
                    && valid_time_from_map(&a.times, &pos_key).is_some(),
                value: (p.clone(), *exp),
            })
        });
        let p_b = entry_b.as_ref().and_then(|eb| {
            pos_b.get(&stable_key).map(|(p, exp)| Timed {
                time: valid_time_from_map(&b.times, &pos_key).unwrap_or(eb.time),
                explicit: b.times.contains_key(&pos_key)
                    && valid_time_from_map(&b.times, &pos_key).is_some(),
                value: (p.clone(), *exp),
            })
        });
        let merged_pos = pick_timed(
            p_a.map(|t| Timed {
                time: t.time,
                explicit: t.explicit,
                value: t.value.0,
            }),
            p_b.map(|t| Timed {
                time: t.time,
                explicit: t.explicit,
                value: t.value.0,
            }),
        )
        .unwrap();
        let had_explicit_pos = a.positions.contains_key(&stable_key)
            || b.positions.contains_key(&stable_key)
            || merged_pos.explicit;
        if merged_pos.explicit {
            times.insert(pos_key, merged_pos.time);
        }
        if had_explicit_pos {
            positions.insert(stable_key.clone(), merged_pos.value.clone());
        }
        live_pos.insert(stable_key.clone(), merged_pos.value);
        live.insert(stable_key, timed);
    }

    disambiguate_entry_ids(&mut live);
    let mut items: Vec<LibraryEntry> = live.into_values().map(|t| t.value).collect();
    items.sort_by(|x, y| {
        let kx = x.key();
        let ky = y.key();
        let px = live_pos.get(&kx).map(String::as_str).unwrap_or("");
        let py = live_pos.get(&ky).map(String::as_str).unwrap_or("");
        px.cmp(py).then_with(|| kx.cmp(&ky))
    });

    let version = if items.iter().any(|e| e.collection_id().is_some()) {
        2
    } else {
        VERSION
    };
    FavoritesFile {
        version,
        items,
        times,
        positions,
    }
}

fn deduplicate_playlists_map(file: &PlaylistsFile) -> BTreeMap<String, Timed<Playlist>> {
    let mut map: BTreeMap<String, Timed<Playlist>> = BTreeMap::new();
    for pl in &file.playlists {
        let t_key = playlist_key(&pl.id);
        let (time, explicit) = match valid_time_from_map(&file.times, &t_key) {
            Some(t) => (t, true),
            None => (ts_or_zero(&pl.created_at), false),
        };
        let candidate = Timed {
            time,
            explicit,
            value: pl.clone(),
        };
        let merged = match map.remove(&pl.id) {
            Some(existing) => pick_timed(Some(existing), Some(candidate)).unwrap(),
            None => candidate,
        };
        map.insert(pl.id.clone(), merged);
    }
    map
}

fn merge_link(
    id: &str,
    sides: [(Option<&Timed<Playlist>>, &PlaylistsFile); 2],
    times: &mut BTreeMap<String, u64>,
) -> Option<LinkedSource> {
    let key = playlist_link_key(id);
    // Only compare the link itself here. Observation and decision maps have their own clocks.
    let (stamp, _, _, base) = sides
        .iter()
        .filter_map(|(pl, file)| {
            let mut link = pl.as_ref()?.value.linked_source.clone();
            let stamp = valid_time_from_map(&file.times, &key)
                .or_else(|| validate_ts_ms(link.as_ref()?.linked_at))?;
            if let Some(l) = &mut link {
                l.last_refreshed_at = None;
                l.source_tracks.clear();
                l.track_decisions.clear();
            }
            Some((stamp, link.is_none(), canonical_json(&link), link))
        })
        .max_by(|a, b| (&a.0, &a.1, &a.2).cmp(&(&b.0, &b.1, &b.2)))?;
    times.insert(key, stamp);
    let mut out = base?;
    for (pl, file) in sides {
        let Some(link) = pl
            .and_then(|p| p.value.linked_source.as_ref())
            .filter(|l| l.link_id == out.link_id)
        else {
            continue;
        };
        out.last_refreshed_at = out
            .last_refreshed_at
            .max(link.last_refreshed_at.and_then(validate_ts_ms));
        merge_link_values(
            &mut out.source_tracks,
            &link.source_tracks,
            |k| link_time_key(id, &link.link_id, "seen", k),
            times,
            &file.times,
            link.linked_at,
        );
        merge_link_values(
            &mut out.track_decisions,
            &link.track_decisions,
            |k| link_time_key(id, &link.link_id, "decision", k),
            times,
            &file.times,
            link.linked_at,
        );
    }
    Some(out)
}

fn merge_link_values<T: Ord + Copy>(
    out: &mut BTreeMap<String, T>,
    values: &BTreeMap<String, T>,
    time_key: impl Fn(&str) -> String,
    times: &mut BTreeMap<String, u64>,
    input: &BTreeMap<String, u64>,
    linked_at: u64,
) {
    for (key, &value) in values {
        let k = time_key(key);
        let at = valid_time_from_map(input, &k)
            .or_else(|| validate_ts_ms(linked_at))
            .unwrap_or(0);
        if out
            .get(key)
            .is_none_or(|prev| (at, value) > (times[&k], *prev))
        {
            times.insert(k, at);
            out.insert(key.clone(), value);
        }
    }
}

fn merge_playlists(
    a: &PlaylistsFile,
    b: &PlaylistsFile,
    tombstones: &mut BTreeMap<String, u64>,
) -> PlaylistsFile {
    let mut map_a = deduplicate_playlists_map(a);
    let mut map_b = deduplicate_playlists_map(b);
    let pl_pos_a = resolve_playlist_positions(&a.playlists, &a.positions);
    let pl_pos_b = resolve_playlist_positions(&b.playlists, &b.positions);

    let mut all_ids: BTreeSet<String> = BTreeSet::new();
    all_ids.extend(map_a.keys().cloned());
    all_ids.extend(map_b.keys().cloned());

    let mut live_playlists: Vec<(String, Playlist)> = Vec::new();
    let mut times = BTreeMap::new();
    let mut positions = BTreeMap::new();

    for id in all_ids {
        let pl_a = map_a.remove(&id);
        let pl_b = map_b.remove(&id);
        let chosen_meta = pick_timed(pl_a.clone(), pl_b.clone());
        let Some(base_pl) = chosen_meta else {
            continue;
        };

        let pl_key = playlist_key(&id);
        if tombstones
            .get(&pl_key)
            .is_some_and(|&del| del >= base_pl.time)
        {
            continue;
        }
        tombstones.remove(&pl_key);
        if base_pl.explicit {
            times.insert(pl_key.clone(), base_pl.time);
        }

        // playlist pos
        let pl_pos_key = playlist_pos_key(&id);
        let pa = pl_a.as_ref().and_then(|p| {
            pl_pos_a.get(&id).map(|(pos, _)| Timed {
                time: valid_time_from_map(&a.times, &pl_pos_key).unwrap_or(p.time),
                explicit: valid_time_from_map(&a.times, &pl_pos_key).is_some(),
                value: pos.clone(),
            })
        });
        let pb = pl_b.as_ref().and_then(|p| {
            pl_pos_b.get(&id).map(|(pos, _)| Timed {
                time: valid_time_from_map(&b.times, &pl_pos_key).unwrap_or(p.time),
                explicit: valid_time_from_map(&b.times, &pl_pos_key).is_some(),
                value: pos.clone(),
            })
        });
        let merged_pl_pos = pick_timed(pa, pb).unwrap();
        let had_pl_pos = a.positions.contains_key(&pl_key)
            || b.positions.contains_key(&pl_key)
            || merged_pl_pos.explicit;
        if merged_pl_pos.explicit {
            times.insert(pl_pos_key, merged_pl_pos.time);
        }
        if had_pl_pos {
            positions.insert(pl_key.clone(), merged_pl_pos.value.clone());
        }

        // name
        let name_key = playlist_name_key(&id);
        let name_a = pl_a.as_ref().map(|p| Timed {
            time: valid_time_from_map(&a.times, &name_key)
                .unwrap_or_else(|| ts_or_zero(&p.value.created_at)),
            explicit: valid_time_from_map(&a.times, &name_key).is_some(),
            value: p.value.name.clone(),
        });
        let name_b = pl_b.as_ref().map(|p| Timed {
            time: valid_time_from_map(&b.times, &name_key)
                .unwrap_or_else(|| ts_or_zero(&p.value.created_at)),
            explicit: valid_time_from_map(&b.times, &name_key).is_some(),
            value: p.value.name.clone(),
        });
        let merged_name = pick_timed(name_a, name_b).unwrap();
        if merged_name.explicit {
            times.insert(name_key, merged_name.time);
        }

        // source
        let source_key = playlist_source_key(&id);
        let source_a = pl_a.as_ref().map(|p| Timed {
            time: valid_time_from_map(&a.times, &source_key)
                .unwrap_or_else(|| ts_or_zero(&p.value.created_at)),
            explicit: valid_time_from_map(&a.times, &source_key).is_some(),
            value: p.value.source.clone(),
        });
        let source_b = pl_b.as_ref().map(|p| Timed {
            time: valid_time_from_map(&b.times, &source_key)
                .unwrap_or_else(|| ts_or_zero(&p.value.created_at)),
            explicit: valid_time_from_map(&b.times, &source_key).is_some(),
            value: p.value.source.clone(),
        });
        let merged_source: Timed<Option<PlaylistSource>> = pick_timed(source_a, source_b).unwrap();
        if merged_source.explicit {
            times.insert(source_key, merged_source.time);
        }

        let linked_source = merge_link(&id, [(pl_a.as_ref(), a), (pl_b.as_ref(), b)], &mut times);
        // items & item positions
        let mut items_a = pl_a
            .as_ref()
            .map(|p| {
                deduplicate_entries_map(&p.value.items, &a.times, |k| playlist_item_key(&id, k))
            })
            .unwrap_or_default();
        let mut items_b = pl_b
            .as_ref()
            .map(|p| {
                deduplicate_entries_map(&p.value.items, &b.times, |k| playlist_item_key(&id, k))
            })
            .unwrap_or_default();
        let item_pos_a = pl_a
            .as_ref()
            .map(|p| {
                resolve_item_positions(&p.value.items, &a.positions, |k| playlist_item_key(&id, k))
            })
            .unwrap_or_default();
        let item_pos_b = pl_b
            .as_ref()
            .map(|p| {
                resolve_item_positions(&p.value.items, &b.positions, |k| playlist_item_key(&id, k))
            })
            .unwrap_or_default();

        let mut item_keys: BTreeSet<String> = BTreeSet::new();
        item_keys.extend(items_a.keys().cloned());
        item_keys.extend(items_b.keys().cloned());

        let mut live_items: BTreeMap<String, Timed<LibraryEntry>> = BTreeMap::new();
        let mut live_item_pos: BTreeMap<String, String> = BTreeMap::new();
        for item_key in item_keys {
            let decision = linked_source
                .as_ref()
                .and_then(|l| l.track_decisions.get(&item_key));
            if decision == Some(&LinkedTrackDecision::Excluded) {
                continue;
            }
            // 离线自动导入的时间可能更新，不能盖过用户明确加回的条目与位置。
            let eligible = |p: &Option<Timed<Playlist>>| {
                decision != Some(&LinkedTrackDecision::Manual)
                    || p.as_ref()
                        .and_then(|p| p.value.linked_source.as_ref())
                        .is_none_or(|l| l.track_decisions.get(&item_key) == decision)
            };
            let ea = items_a.remove(&item_key).filter(|_| eligible(&pl_a));
            let eb = items_b.remove(&item_key).filter(|_| eligible(&pl_b));
            let full_key = playlist_item_key(&id, &item_key);
            let Some(timed) = pick_entry(ea.as_ref(), eb.as_ref(), tombstones.get(&full_key))
            else {
                continue;
            };
            tombstones.remove(&full_key);
            if timed.explicit {
                times.insert(full_key.clone(), timed.time);
            }

            let ipos_key = playlist_item_pos_key(&id, &item_key);
            let pa = ea.as_ref().and_then(|e| {
                item_pos_a.get(&item_key).map(|(p, _)| Timed {
                    time: valid_time_from_map(&a.times, &ipos_key).unwrap_or(e.time),
                    explicit: valid_time_from_map(&a.times, &ipos_key).is_some(),
                    value: p.clone(),
                })
            });
            let pb = eb.as_ref().and_then(|e| {
                item_pos_b.get(&item_key).map(|(p, _)| Timed {
                    time: valid_time_from_map(&b.times, &ipos_key).unwrap_or(e.time),
                    explicit: valid_time_from_map(&b.times, &ipos_key).is_some(),
                    value: p.clone(),
                })
            });
            let merged_ipos = pick_timed(pa, pb).unwrap();
            let had_explicit_ipos = a.positions.contains_key(&full_key)
                || b.positions.contains_key(&full_key)
                || merged_ipos.explicit;
            if merged_ipos.explicit {
                times.insert(ipos_key, merged_ipos.time);
            }
            if had_explicit_ipos {
                positions.insert(full_key, merged_ipos.value.clone());
            }
            live_item_pos.insert(item_key.clone(), merged_ipos.value);
            live_items.insert(item_key, timed);
        }

        disambiguate_entry_ids(&mut live_items);
        let mut ordered_items: Vec<LibraryEntry> =
            live_items.into_values().map(|t| t.value).collect();
        ordered_items.sort_by(|x, y| {
            let kx = x.key();
            let ky = y.key();
            let px = live_item_pos.get(&kx).map(String::as_str).unwrap_or("");
            let py = live_item_pos.get(&ky).map(String::as_str).unwrap_or("");
            px.cmp(py).then_with(|| kx.cmp(&ky))
        });

        live_playlists.push((
            merged_pl_pos.value,
            Playlist {
                id,
                name: merged_name.value,
                created_at: base_pl.value.created_at,
                items: ordered_items,
                source: merged_source.value,
                linked_source,
            },
        ));
    }

    live_playlists.sort_by(|x, y| x.0.cmp(&y.0).then_with(|| x.1.id.cmp(&y.1.id)));
    let playlists: Vec<Playlist> = live_playlists.into_iter().map(|(_, pl)| pl).collect();

    let version = if playlists
        .iter()
        .any(|p| p.items.iter().any(|e| e.collection_id().is_some()))
    {
        2
    } else {
        VERSION
    };
    PlaylistsFile {
        version,
        playlists,
        times,
        positions,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayHistoryComparable<'a> {
    bvid: &'a str,
    title: &'a str,
    uploader: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    music_metadata: Option<&'a crate::ranking::MusicMetadata>,
    thumbnail_url: &'a str,
    duration_seconds: u64,
    last_played_at: String,
    last_cid: Option<u64>,
    last_page: Option<u32>,
    last_part_name: Option<&'a str>,
}

fn history_comparable(item: &PlayHistoryItem) -> PlayHistoryComparable<'_> {
    PlayHistoryComparable {
        bvid: &item.bvid,
        title: &item.title,
        uploader: &item.uploader,
        music_metadata: item.music_metadata.as_ref(),
        thumbnail_url: &item.thumbnail_url,
        duration_seconds: item.duration_seconds,
        last_played_at: normalize_timestamp_str(&item.last_played_at),
        last_cid: item.last_cid,
        last_page: item.last_page,
        last_part_name: item.last_part_name.as_deref(),
    }
}

fn pick_history_item(a: PlayHistoryItem, b: PlayHistoryItem) -> PlayHistoryItem {
    let count = a.count.max(b.count);
    let t_a = ts_or_zero(&a.last_played_at);
    let t_b = ts_or_zero(&b.last_played_at);
    let (mut winner, other) = if t_a > t_b {
        (a, b)
    } else if t_b > t_a {
        (b, a)
    } else if canonical_json(&history_comparable(&a)) >= canonical_json(&history_comparable(&b)) {
        (a, b)
    } else {
        (b, a)
    };
    winner.music_metadata = winner.music_metadata.or(other.music_metadata);
    winner.last_played_at = normalize_timestamp_str(&winner.last_played_at);
    winner.count = count;
    winner
}

fn merge_history(
    a: &PlayHistoryFile,
    b: &PlayHistoryFile,
    tombstones: &mut BTreeMap<String, u64>,
) -> PlayHistoryFile {
    let cleared_a = valid_time_from_map(&a.times, HIST_CLEARED_AT_KEY);
    let cleared_b = valid_time_from_map(&b.times, HIST_CLEARED_AT_KEY);
    let cleared_at = match (cleared_a, cleared_b) {
        (Some(x), Some(y)) => Some(x.max(y)),
        (Some(x), None) | (None, Some(x)) => Some(x),
        (None, None) => None,
    };

    let mut map: HashMap<String, PlayHistoryItem> = HashMap::new();
    let clear_threshold = cleared_at.unwrap_or(0);
    for item in a.items.iter().chain(b.items.iter()) {
        let key = item.bvid.to_ascii_lowercase();
        let mut normalized = item.clone();
        normalized.last_played_at = normalize_timestamp_str(&normalized.last_played_at);
        let item_ts = ts_or_zero(&normalized.last_played_at);
        let tomb_key = hist_entry_key(&normalized.bvid);
        let tomb_at = tombstones.get(&tomb_key).copied().unwrap_or(0);
        let delete_threshold = tomb_at.max(clear_threshold);
        if delete_threshold > 0 && item_ts <= delete_threshold {
            continue;
        }
        let next = match map.remove(&key) {
            Some(existing) => pick_history_item(existing, normalized),
            None => normalized,
        };
        map.insert(key, next);
    }

    let mut items = Vec::with_capacity(map.len());
    for (_, item) in map {
        tombstones.remove(&hist_entry_key(&item.bvid));
        items.push(item);
    }

    items.sort_by(|x, y| {
        Reverse(ts_or_zero(&x.last_played_at))
            .cmp(&Reverse(ts_or_zero(&y.last_played_at)))
            .then_with(|| {
                x.bvid
                    .to_ascii_lowercase()
                    .cmp(&y.bvid.to_ascii_lowercase())
            })
    });

    let mut times = BTreeMap::new();
    if let Some(c) = cleared_at {
        times.insert(HIST_CLEARED_AT_KEY.to_owned(), c);
    }

    PlayHistoryFile {
        version: a.version.max(b.version).max(VERSION),
        items,
        times,
    }
}

pub fn merge(a: &SyncState, b: &SyncState) -> SyncState {
    let mut tombstones = merge_tombstone_maps(&a.tombstones, &b.tombstones);
    let favorites = merge_favorites(
        &a.snapshot.favorites,
        &b.snapshot.favorites,
        &mut tombstones,
    );
    let playlists = merge_playlists(
        &a.snapshot.playlists,
        &b.snapshot.playlists,
        &mut tombstones,
    );
    let history = merge_history(&a.snapshot.history, &b.snapshot.history, &mut tombstones);

    let tombstones = tombstones
        .into_iter()
        .map(|(key, at)| Tombstone { key, at })
        .collect();

    SyncState {
        snapshot: SyncSnapshot {
            favorites,
            playlists,
            history,
        },
        tombstones,
    }
}

fn insert_tombstone(list: &mut Vec<Tombstone>, key: String, at: u64) {
    if let Some(existing) = list.iter_mut().find(|t| t.key == key) {
        existing.at = existing.at.max(at);
    } else {
        list.push(Tombstone { key, at });
    }
    list.sort_by(|a, b| a.key.cmp(&b.key));
}

pub fn infer_deletions(
    local: &SyncState,
    remote: &SyncState,
    last_synced_at: Option<u64>,
) -> (SyncState, SyncState) {
    let Some(since) = last_synced_at.and_then(validate_ts_ms) else {
        return (local.clone(), remote.clone());
    };
    let mut local_out = local.clone();
    let mut remote_out = remote.clone();

    let local_tomb_keys: HashSet<String> = local.tombstones.iter().map(|t| t.key.clone()).collect();
    let remote_tomb_keys: HashSet<String> =
        remote.tombstones.iter().map(|t| t.key.clone()).collect();

    // Favorites
    let local_favs: HashMap<String, u64> = local
        .snapshot
        .favorites
        .items
        .iter()
        .map(|e| {
            let k = e.key();
            let t = valid_time_from_map(&local.snapshot.favorites.times, &fav_entry_key(&k))
                .unwrap_or_else(|| ts_or_zero(e.added_at()));
            (k, t)
        })
        .collect();
    let remote_favs: HashMap<String, u64> = remote
        .snapshot
        .favorites
        .items
        .iter()
        .map(|e| {
            let k = e.key();
            let t = valid_time_from_map(&remote.snapshot.favorites.times, &fav_entry_key(&k))
                .unwrap_or_else(|| ts_or_zero(e.added_at()));
            (k, t)
        })
        .collect();

    for (k, t) in &local_favs {
        let tomb_key = fav_entry_key(k);
        if *t <= since && !remote_favs.contains_key(k) && !remote_tomb_keys.contains(&tomb_key) {
            insert_tombstone(&mut remote_out.tombstones, tomb_key, since);
        }
    }
    for (k, t) in &remote_favs {
        let tomb_key = fav_entry_key(k);
        if *t <= since && !local_favs.contains_key(k) && !local_tomb_keys.contains(&tomb_key) {
            insert_tombstone(&mut local_out.tombstones, tomb_key, since);
        }
    }

    // Playlists
    let local_pls: HashMap<&str, (&Playlist, u64)> = local
        .snapshot
        .playlists
        .playlists
        .iter()
        .map(|pl| {
            let t = valid_time_from_map(&local.snapshot.playlists.times, &playlist_key(&pl.id))
                .unwrap_or_else(|| ts_or_zero(&pl.created_at));
            (pl.id.as_str(), (pl, t))
        })
        .collect();
    let remote_pls: HashMap<&str, (&Playlist, u64)> = remote
        .snapshot
        .playlists
        .playlists
        .iter()
        .map(|pl| {
            let t = valid_time_from_map(&remote.snapshot.playlists.times, &playlist_key(&pl.id))
                .unwrap_or_else(|| ts_or_zero(&pl.created_at));
            (pl.id.as_str(), (pl, t))
        })
        .collect();

    for (&pid, &(_, t)) in &local_pls {
        let tomb_key = playlist_key(pid);
        if t <= since && !remote_pls.contains_key(pid) && !remote_tomb_keys.contains(&tomb_key) {
            insert_tombstone(&mut remote_out.tombstones, tomb_key, since);
        }
    }
    for (&pid, &(_, t)) in &remote_pls {
        let tomb_key = playlist_key(pid);
        if t <= since && !local_pls.contains_key(pid) && !local_tomb_keys.contains(&tomb_key) {
            insert_tombstone(&mut local_out.tombstones, tomb_key, since);
        }
    }

    // Playlist items when both playlists exist
    for (&pid, &(lpl, _)) in &local_pls {
        let Some(&(rpl, _)) = remote_pls.get(pid) else {
            continue;
        };
        let l_items: HashMap<String, u64> = lpl
            .items
            .iter()
            .map(|e| {
                let k = e.key();
                let t = valid_time_from_map(
                    &local.snapshot.playlists.times,
                    &playlist_item_key(pid, &k),
                )
                .unwrap_or_else(|| ts_or_zero(e.added_at()));
                (k, t)
            })
            .collect();
        let r_items: HashMap<String, u64> = rpl
            .items
            .iter()
            .map(|e| {
                let k = e.key();
                let t = valid_time_from_map(
                    &remote.snapshot.playlists.times,
                    &playlist_item_key(pid, &k),
                )
                .unwrap_or_else(|| ts_or_zero(e.added_at()));
                (k, t)
            })
            .collect();

        for (k, t) in &l_items {
            let tomb_key = playlist_item_key(pid, k);
            if *t <= since && !r_items.contains_key(k) && !remote_tomb_keys.contains(&tomb_key) {
                insert_tombstone(&mut remote_out.tombstones, tomb_key, since);
            }
        }
        for (k, t) in &r_items {
            let tomb_key = playlist_item_key(pid, k);
            if *t <= since && !l_items.contains_key(k) && !local_tomb_keys.contains(&tomb_key) {
                insert_tombstone(&mut local_out.tombstones, tomb_key, since);
            }
        }
    }

    (local_out, remote_out)
}

pub fn prune_tombstones(
    tombstones: Vec<Tombstone>,
    now_ms: u64,
    last_synced_at: Option<u64>,
) -> Vec<Tombstone> {
    let Some(synced) = last_synced_at.and_then(validate_ts_ms) else {
        return tombstones;
    };
    let Some(now_valid) = validate_ts_ms(now_ms) else {
        return tombstones;
    };
    let cutoff = now_valid.saturating_sub(TOMBSTONE_TTL_MS);
    tombstones
        .into_iter()
        .filter(|t| !(t.at < cutoff && t.at <= synced))
        .collect()
}

pub fn max_timestamp_in_state(state: &SyncState) -> u64 {
    let mut max_ts = 0u64;
    for &t in state.snapshot.favorites.times.values() {
        if let Some(v) = validate_ts_ms(t) {
            max_ts = max_ts.max(v);
        }
    }
    for e in &state.snapshot.favorites.items {
        max_ts = max_ts.max(ts_or_zero(e.added_at()));
    }
    for &t in state.snapshot.playlists.times.values() {
        if let Some(v) = validate_ts_ms(t) {
            max_ts = max_ts.max(v);
        }
    }
    for pl in &state.snapshot.playlists.playlists {
        max_ts = max_ts.max(ts_or_zero(&pl.created_at));
        if let Some(link) = &pl.linked_source {
            for at in [Some(link.linked_at), link.last_refreshed_at]
                .into_iter()
                .flatten()
                .filter_map(validate_ts_ms)
            {
                max_ts = max_ts.max(at);
            }
        }
        if let Some(src) = &pl.source {
            max_ts = max_ts.max(ts_or_zero(&src.imported_at));
        }
        for e in &pl.items {
            max_ts = max_ts.max(ts_or_zero(e.added_at()));
        }
    }
    for &t in state.snapshot.history.times.values() {
        if let Some(v) = validate_ts_ms(t) {
            max_ts = max_ts.max(v);
        }
    }
    for h in &state.snapshot.history.items {
        max_ts = max_ts.max(ts_or_zero(&h.last_played_at));
    }
    for t in &state.tombstones {
        if let Some(v) = validate_ts_ms(t.at) {
            max_ts = max_ts.max(v);
        }
    }
    max_ts
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::entries::{CollectionSnapshot, CollectionSourceStatus, LibraryCollection};
    use crate::library::sync::meta::{SyncMetaFile, MAX_VALID_TS_MS, MIN_VALID_TS_MS};
    use crate::library::TrackSnapshot;

    const BASE_TS: u64 = 1_700_000_000_000;

    fn video_track(bvid: &str, title: &str, added_at: u64) -> LibraryEntry {
        TrackSnapshot {
            bvid: bvid.to_owned(),
            title: title.to_owned(),
            uploader: "UP".to_owned(),
            music_metadata: None,
            thumbnail_url: "https://example.com/c.jpg".to_owned(),
            duration_seconds: 100,
            added_at: added_at.to_string(),
        }
        .into()
    }

    #[test]
    fn merging_a_newer_legacy_video_preserves_song_metadata_on_both_devices() {
        let bvid = "BV1rW4y1Q7o7";
        let mut old = SyncState::default();
        let mut latest = SyncState::default();
        let mut song = video_track(bvid, "原视频", BASE_TS);
        let LibraryEntry::Video { video, .. } = &mut song else {
            unreachable!()
        };
        video.music_metadata = Some(crate::ranking::MusicMetadata {
            title: "曲名".into(),
            artist: "歌手".into(),
        });
        old.snapshot.favorites.items.push(song);
        latest
            .snapshot
            .favorites
            .items
            .push(video_track(bvid, "新标题", BASE_TS + 1));
        let merged = merge(&old, &latest);
        assert_eq!(merged, merge(&latest, &old));
        let track = merged.snapshot.favorites.items[0].video().unwrap();
        assert_eq!(track.title, "新标题");
        assert_eq!(track.music_metadata.as_ref().unwrap().artist, "歌手");
        latest.tombstones.push(Tombstone {
            key: fav_entry_key(&old.snapshot.favorites.items[0].key()),
            at: BASE_TS,
        });
        let restored = merge(&old, &latest);
        assert!(restored.snapshot.favorites.items[0]
            .video()
            .unwrap()
            .music_metadata
            .is_none());
    }

    fn collection_entry(entry_id: &str, id: i64, title: &str, added_at: u64) -> LibraryEntry {
        LibraryEntry::Collection {
            entry_id: entry_id.to_owned(),
            collection: LibraryCollection {
                collection_id: id,
                anchor_bvid: "BV1rW4y1Q7o7".to_owned(),
                title: title.to_owned(),
                thumbnail_url: String::new(),
                video_count: 1,
                added_at: added_at.to_string(),
                snapshot: CollectionSnapshot {
                    fetched_at: added_at.to_string(),
                    items: vec![TrackSnapshot {
                        bvid: "BV1rW4y1Q7o7".to_owned(),
                        title: "成员".to_owned(),
                        uploader: "UP".to_owned(),
                        music_metadata: None,
                        thumbnail_url: String::new(),
                        duration_seconds: 60,
                        added_at: added_at.to_string(),
                    }],
                },
                source_status: CollectionSourceStatus::Active,
            },
        }
    }

    #[test]
    fn timestamps_validate_normalize_and_never_promote_invalid_values() {
        // 14 位 YYYYMMDDHHmmss 按 UTC+8 换算：2024-01-01 08:00:00 (UTC+8) == 2024-01-01 00:00:00Z = 1704067200000
        assert_eq!(
            parse_timestamp_ms("20240101080000"),
            Some(1_704_067_200_000)
        );
        assert_eq!(normalize_timestamp_str("20240101080000"), "1704067200000");

        // 越界与非数字全部无效
        assert_eq!(parse_timestamp_ms(&(MIN_VALID_TS_MS - 1).to_string()), None);
        assert_eq!(parse_timestamp_ms(&MAX_VALID_TS_MS.to_string()), None);
        assert_eq!(parse_timestamp_ms("9999999999999"), None);
        assert_eq!(parse_timestamp_ms("not-a-number"), None);
        assert_eq!(parse_timestamp_ms("20240230120000"), None);

        // 无效时间（超范围或非数字）不推高 clock，合并中永不胜出
        let mut meta = SyncMetaFile::default();
        meta.advance_clock(MAX_VALID_TS_MS + 999_999);
        assert_eq!(meta.clock, 0);

        let mut valid = SyncState::default();
        valid.snapshot.favorites.items = vec![video_track("BV1rW4y1Q7o7", "合法", BASE_TS)];
        valid
            .snapshot
            .favorites
            .times
            .insert(fav_entry_key("video:bv1rw4y1q7o7"), BASE_TS);
        valid.snapshot.history.items.push(PlayHistoryItem {
            bvid: "BV1rW4y1Q7o7".into(),
            title: "合法播放".into(),
            uploader: "u".into(),
            music_metadata: None,
            thumbnail_url: String::new(),
            duration_seconds: 10,
            last_played_at: BASE_TS.to_string(),
            count: 1,
            last_cid: None,
            last_page: None,
            last_part_name: None,
        });

        let mut invalid = SyncState::default();
        let mut bad_track = TrackSnapshot {
            bvid: "BV1rW4y1Q7o7".into(),
            title: "越界未来".into(),
            uploader: "u".into(),
            music_metadata: None,
            thumbnail_url: String::new(),
            duration_seconds: 10,
            added_at: "9999999999999".into(),
        };
        invalid.snapshot.favorites.items = vec![bad_track.clone().into()];
        invalid
            .snapshot
            .favorites
            .times
            .insert(fav_entry_key("video:bv1rw4y1q7o7"), MAX_VALID_TS_MS + 5000);
        invalid.snapshot.history.items = vec![
            PlayHistoryItem {
                bvid: "BV1rW4y1Q7o7".into(),
                title: "越界未来播放".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 10,
                last_played_at: "9999999999999".into(),
                count: 1,
                last_cid: None,
                last_page: None,
                last_part_name: None,
            },
            PlayHistoryItem {
                bvid: "BV1gB7m6eEHm".into(),
                title: "非数字播放".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 10,
                last_played_at: "invalid".into(),
                count: 1,
                last_cid: None,
                last_page: None,
                last_part_name: None,
            },
        ];

        // 14 位旧格式也不应作为“大于毫秒数”的字面值胜出，只按真实毫秒比较
        bad_track.added_at = "20200101000000".into();
        let mut legacy_14 = SyncState::default();
        legacy_14.snapshot.favorites.items = vec![bad_track.into()];

        let merged_bad = merge(&valid, &invalid);
        assert_eq!(
            merged_bad.snapshot.favorites.items[0]
                .video()
                .unwrap()
                .title,
            "合法"
        );
        assert_eq!(merged_bad.snapshot.history.items[0].title, "合法播放");
        assert_eq!(merged_bad.snapshot.history.items[1].title, "非数字播放");
        assert!(max_timestamp_in_state(&merged_bad) == BASE_TS);

        let merged_14 = merge(&valid, &legacy_14);
        assert_eq!(
            merged_14.snapshot.favorites.items[0].video().unwrap().title,
            "合法"
        );
    }

    #[test]
    fn ten_imported_tracks_with_identical_added_at_preserve_relative_order_after_edits() {
        let bvids = [
            "BV1rW4y1Q7o7",
            "BV1gB7m6eEHm",
            "BV1FEQuBXEn1",
            "BV1FPjy6TEiE",
            "BV1cs411f7ZC",
            "BV1i6K46HEcf",
            "BV1GF4X6MEb1",
            "BV1LAjP61EbF",
            "BV1A11111111",
            "BV1B22222222",
        ];
        let mut base = SyncState::default();
        let positions = generate_initial_positions(10);
        let items: Vec<LibraryEntry> = bvids.iter().map(|b| video_track(b, b, BASE_TS)).collect();
        for (entry, pos) in items.iter().zip(positions.iter()) {
            let ek = entry.key();
            base.snapshot
                .favorites
                .times
                .insert(fav_entry_key(&ek), BASE_TS);
            base.snapshot
                .favorites
                .times
                .insert(fav_pos_key(&ek), BASE_TS);
            base.snapshot.favorites.positions.insert(ek, pos.clone());
        }
        base.snapshot.favorites.items = items;

        // A 端删除第 2 首并在尾部追加 1 首；B 端删除第 7 首
        let mut dev_a = base.clone();
        let del_a = dev_a.snapshot.favorites.items.remove(1).key();
        dev_a.snapshot.favorites.positions.remove(&del_a);
        dev_a
            .snapshot
            .favorites
            .times
            .remove(&fav_entry_key(&del_a));
        dev_a.snapshot.favorites.times.remove(&fav_pos_key(&del_a));
        dev_a.tombstones.push(Tombstone {
            key: fav_entry_key(&del_a),
            at: BASE_TS + 100,
        });
        let added = video_track("BV1C33333333", "新增", BASE_TS + 200);
        let max_p = dev_a.snapshot.favorites.positions.values().max().cloned();
        let new_p = pos_after(max_p.as_deref());
        dev_a
            .snapshot
            .favorites
            .positions
            .insert(added.key(), new_p);
        dev_a
            .snapshot
            .favorites
            .times
            .insert(fav_entry_key(&added.key()), BASE_TS + 200);
        dev_a
            .snapshot
            .favorites
            .times
            .insert(fav_pos_key(&added.key()), BASE_TS + 200);
        dev_a.snapshot.favorites.items.push(added);

        let mut dev_b = base.clone();
        let del_b = dev_b.snapshot.favorites.items.remove(6).key();
        dev_b.snapshot.favorites.positions.remove(&del_b);
        dev_b
            .snapshot
            .favorites
            .times
            .remove(&fav_entry_key(&del_b));
        dev_b.snapshot.favorites.times.remove(&fav_pos_key(&del_b));
        dev_b.tombstones.push(Tombstone {
            key: fav_entry_key(&del_b),
            at: BASE_TS + 150,
        });

        let merged_ab = merge(&dev_a, &dev_b);
        let merged_ba = merge(&dev_b, &dev_a);
        assert_eq!(merged_ab, merged_ba);
        let actual: Vec<&str> = merged_ab
            .snapshot
            .favorites
            .items
            .iter()
            .map(|e| e.video().unwrap().bvid.as_str())
            .collect();
        assert_eq!(
            actual,
            vec![
                "BV1rW4y1Q7o7",
                "BV1FEQuBXEn1",
                "BV1FPjy6TEiE",
                "BV1cs411f7ZC",
                "BV1i6K46HEcf",
                "BV1LAjP61EbF",
                "BV1A11111111",
                "BV1B22222222",
                "BV1C33333333",
            ]
        );
    }

    #[test]
    fn concurrent_drags_on_different_and_same_tracks_are_deterministic() {
        let bvids = [
            "BV1rW4y1Q7o7",
            "BV1gB7m6eEHm",
            "BV1FEQuBXEn1",
            "BV1FPjy6TEiE",
        ];
        let mut base = SyncState::default();
        let pos = generate_initial_positions(4);
        for (b, p) in bvids.iter().zip(pos) {
            let e = video_track(b, b, BASE_TS);
            let k = e.key();
            base.snapshot
                .favorites
                .times
                .insert(fav_entry_key(&k), BASE_TS);
            base.snapshot
                .favorites
                .times
                .insert(fav_pos_key(&k), BASE_TS);
            base.snapshot.favorites.positions.insert(k, p);
            base.snapshot.favorites.items.push(e);
        }

        // A 拖动第 4 首到最前；B 拖动第 2 首到第 3 首之后
        let mut a = base.clone();
        let k_last = "video:bv1fpjy6teie";
        let p_first = super::super::pos::pos_before(Some("V000"));
        a.snapshot
            .favorites
            .positions
            .insert(k_last.into(), p_first);
        a.snapshot
            .favorites
            .times
            .insert(fav_pos_key(k_last), BASE_TS + 10);

        let mut b = base.clone();
        let k_second = "video:bv1gb7m6eehm";
        let p_between = super::super::pos::pos_between(Some("V002"), Some("V003")).unwrap();
        b.snapshot
            .favorites
            .positions
            .insert(k_second.into(), p_between);
        b.snapshot
            .favorites
            .times
            .insert(fav_pos_key(k_second), BASE_TS + 20);

        let ab = merge(&a, &b);
        let ba = merge(&b, &a);
        assert_eq!(ab, ba);
        let order: Vec<&str> = ab
            .snapshot
            .favorites
            .items
            .iter()
            .map(|e| e.video().unwrap().bvid.as_str())
            .collect();
        // 两个不同的拖动都保留下来：BV1FP 在最前，BV1gB 在 BV1FE 之后
        assert_eq!(
            order,
            vec![
                "BV1FPjy6TEiE",
                "BV1rW4y1Q7o7",
                "BV1FEQuBXEn1",
                "BV1gB7m6eEHm"
            ]
        );

        // 同时拖动同一曲目 k_last：时间戳较新者胜出
        let mut b_same = base.clone();
        b_same
            .snapshot
            .favorites
            .positions
            .insert(k_last.into(), "V001M".into());
        b_same
            .snapshot
            .favorites
            .times
            .insert(fav_pos_key(k_last), BASE_TS + 50);
        let same_ab = merge(&a, &b_same);
        let same_ba = merge(&b_same, &a);
        assert_eq!(same_ab, same_ba);
        assert_eq!(same_ab.snapshot.favorites.positions[k_last], "V001M");
    }

    #[test]
    fn history_clear_and_single_delete_work_across_devices_and_preserve_newer_plays() {
        let mut a = SyncState::default();
        a.snapshot.history.items = vec![
            PlayHistoryItem {
                bvid: "BV1rW4y1Q7o7".into(),
                title: "旧记录".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 100,
                last_played_at: (BASE_TS + 100).to_string(),
                count: 5,
                last_cid: Some(1),
                last_page: Some(1),
                last_part_name: Some("P1".into()),
            },
            PlayHistoryItem {
                bvid: "BV1FEQuBXEn1".into(),
                title: "清空后单条删除".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 100,
                last_played_at: (BASE_TS + 350).to_string(),
                count: 2,
                last_cid: Some(1),
                last_page: Some(1),
                last_part_name: Some("P1".into()),
            },
            PlayHistoryItem {
                bvid: "BV1gB7m6eEHm".into(),
                title: "清空后新播放".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 100,
                last_played_at: (BASE_TS + 500).to_string(),
                count: 1,
                last_cid: Some(2),
                last_page: Some(2),
                last_part_name: Some("P2".into()),
            },
        ];

        let mut b = SyncState::default();
        b.snapshot
            .history
            .times
            .insert(HIST_CLEARED_AT_KEY.to_owned(), BASE_TS + 300);
        b.tombstones.push(Tombstone {
            key: hist_entry_key("BV1FEQuBXEn1"),
            at: BASE_TS + 400,
        });

        let merged = merge(&a, &b);
        assert_eq!(merged.snapshot.history.items.len(), 1);
        assert_eq!(merged.snapshot.history.items[0].bvid, "BV1gB7m6eEHm");
        assert_eq!(
            merged
                .snapshot
                .history
                .times
                .get(HIST_CLEARED_AT_KEY)
                .copied(),
            Some(BASE_TS + 300)
        );
    }

    #[test]
    fn history_remote_future_clock_skew_and_invalid_do_not_override_local_play() {
        let one_hour_ahead = BASE_TS + 3_600_000;
        let mut remote = SyncState::default();
        remote.snapshot.history.items = vec![
            PlayHistoryItem {
                bvid: "BV1rW4y1Q7o7".into(),
                title: "远端未来1小时".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 100,
                last_played_at: one_hour_ahead.to_string(),
                count: 10,
                last_cid: Some(11),
                last_page: Some(1),
                last_part_name: Some("P1".into()),
            },
            PlayHistoryItem {
                bvid: "BV1gB7m6eEHm".into(),
                title: "非法时间播放".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 100,
                last_played_at: "not-a-ts".into(),
                count: 3,
                last_cid: Some(1),
                last_page: Some(1),
                last_part_name: None,
            },
        ];

        let first_merge = merge(&SyncState::default(), &remote);
        let mut meta = SyncMetaFile::default();
        meta.advance_clock(max_timestamp_in_state(&first_merge));
        let local_ts = meta.tick_at(BASE_TS);
        assert!(local_ts > one_hour_ahead);

        let mut local = first_merge;
        local.snapshot.history.items = vec![
            PlayHistoryItem {
                bvid: "BV1rW4y1Q7o7".into(),
                title: "本机之后播放".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 100,
                last_played_at: local_ts.to_string(),
                count: 2,
                last_cid: Some(22),
                last_page: Some(2),
                last_part_name: Some("P2".into()),
            },
            PlayHistoryItem {
                bvid: "BV1gB7m6eEHm".into(),
                title: "本机合法播放".into(),
                uploader: "u".into(),
                music_metadata: None,
                thumbnail_url: String::new(),
                duration_seconds: 100,
                last_played_at: local_ts.to_string(),
                count: 1,
                last_cid: Some(33),
                last_page: Some(3),
                last_part_name: Some("P3".into()),
            },
        ];

        let merged = merge(&local, &remote);
        let rw = merged
            .snapshot
            .history
            .items
            .iter()
            .find(|h| h.bvid == "BV1rW4y1Q7o7")
            .unwrap();
        assert_eq!(rw.title, "本机之后播放");
        assert_eq!(rw.last_cid, Some(22));
        assert_eq!(rw.count, 10);

        let gb = merged
            .snapshot
            .history
            .items
            .iter()
            .find(|h| h.bvid == "BV1gB7m6eEHm")
            .unwrap();
        assert_eq!(gb.title, "本机合法播放");
        assert_eq!(gb.count, 3);
    }

    #[test]
    fn legacy_files_without_positions_generate_identical_deterministic_positions() {
        let mut legacy_a = SyncState::default();
        legacy_a.snapshot.favorites.items = vec![
            video_track("BV1gB7m6eEHm", "第一首", BASE_TS),
            video_track("BV1rW4y1Q7o7", "第二首", BASE_TS),
        ];
        legacy_a.snapshot.playlists.playlists.push(Playlist {
            id: "legacy-pl".into(),
            name: "旧歌单".into(),
            created_at: BASE_TS.to_string(),
            items: vec![
                video_track("BV1FPjy6TEiE", "歌单1", BASE_TS),
                video_track("BV1FEQuBXEn1", "歌单2", BASE_TS),
            ],
            linked_source: None,
            source: None,
        });
        let legacy_b = legacy_a.clone();

        let merged_legacy = merge(&legacy_a, &legacy_b);
        let fav_bvids: Vec<&str> = merged_legacy
            .snapshot
            .favorites
            .items
            .iter()
            .map(|e| e.video().unwrap().bvid.as_str())
            .collect();
        assert_eq!(fav_bvids, vec!["BV1gB7m6eEHm", "BV1rW4y1Q7o7"]);
        let pl_bvids: Vec<&str> = merged_legacy.snapshot.playlists.playlists[0]
            .items
            .iter()
            .map(|e| e.video().unwrap().bvid.as_str())
            .collect();
        assert_eq!(pl_bvids, vec!["BV1FPjy6TEiE", "BV1FEQuBXEn1"]);
        // 无显式 positions 时不强行写入多余 positions 键
        assert!(merged_legacy.snapshot.favorites.positions.is_empty());
        assert!(merged_legacy.snapshot.playlists.positions.is_empty());
    }

    #[test]
    fn collection_and_video_entries_with_same_bvid_never_deduplicate_across_kinds() {
        let mut a = SyncState::default();
        a.snapshot.favorites.items = vec![video_track("BV1rW4y1Q7o7", "单视频", BASE_TS)];
        a.snapshot
            .favorites
            .times
            .insert(fav_entry_key("video:bv1rw4y1q7o7"), BASE_TS);
        a.snapshot
            .favorites
            .positions
            .insert("video:bv1rw4y1q7o7".into(), "V000".into());

        let mut b = SyncState::default();
        b.snapshot.favorites.items = vec![collection_entry("eid-1", 31, "合集31", BASE_TS + 10)];
        b.snapshot
            .favorites
            .times
            .insert(fav_entry_key("collection:31"), BASE_TS + 10);
        b.snapshot
            .favorites
            .positions
            .insert("collection:31".into(), "V001".into());

        let merged = merge(&a, &b);
        assert_eq!(merged.snapshot.favorites.items.len(), 2);
    }

    #[test]
    fn rule_15_and_16_infer_and_prune_with_valid_timestamps() {
        let mut local = SyncState::default();
        local.snapshot.favorites.items = vec![
            video_track("BV1rW4y1Q7o7", "同步前已有", BASE_TS),
            video_track("BV1gB7m6eEHm", "同步后新增", BASE_TS + 250),
        ];
        local
            .snapshot
            .favorites
            .times
            .insert(fav_entry_key("video:bv1rw4y1q7o7"), BASE_TS);
        local
            .snapshot
            .favorites
            .times
            .insert(fav_entry_key("video:bv1gb7m6eehm"), BASE_TS + 250);

        let remote = SyncState::default();
        let (_, ir) = infer_deletions(&local, &remote, Some(BASE_TS + 100));
        assert_eq!(
            ir.tombstones,
            vec![Tombstone {
                key: fav_entry_key("video:bv1rw4y1q7o7"),
                at: BASE_TS + 100
            }]
        );

        let now = BASE_TS + TOMBSTONE_TTL_MS + 10_000;
        let tombs = vec![
            Tombstone {
                key: "expired_and_synced".into(),
                at: BASE_TS + 5_000,
            },
            Tombstone {
                key: "expired_but_unsynced".into(),
                at: BASE_TS + 9_000,
            },
            Tombstone {
                key: "fresh_and_synced".into(),
                at: BASE_TS + 10_000,
            },
        ];
        assert_eq!(prune_tombstones(tombs.clone(), now, None).len(), 3);
        let pruned = prune_tombstones(tombs, now, Some(BASE_TS + 8_000));
        assert_eq!(
            pruned.into_iter().map(|t| t.key).collect::<Vec<_>>(),
            vec!["expired_but_unsynced", "fresh_and_synced"]
        );
    }

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }
        fn range(&mut self, upper: usize) -> usize {
            (self.next() as usize) % upper
        }
    }

    const BVID_POOL: [&str; 6] = [
        "BV1rW4y1Q7o7",
        "BV1gB7m6eEHm",
        "BV1FEQuBXEn1",
        "BV1FPjy6TEiE",
        "BV1cs411f7ZC",
        "BV1i6K46HEcf",
    ];

    fn random_state(rng: &mut Rng) -> SyncState {
        let mut state = SyncState::default();
        let fav_count = rng.range(5);
        for _ in 0..fav_count {
            let pos = format!("V00{}", rng.range(8));
            let pos_t = BASE_TS + 20 + rng.range(8) as u64 * 10;
            if rng.range(4) == 0 {
                let cid = (30 + rng.range(3)) as i64;
                let t = BASE_TS + (cid as u64 - 30) * 20;
                let entry = collection_entry(
                    &format!("eid-{cid}-{}", rng.range(3)),
                    cid,
                    &format!("C{}", rng.range(4)),
                    t,
                );
                let ek = entry.key();
                let k = fav_entry_key(&ek);
                if !state.snapshot.favorites.times.contains_key(&k) {
                    state.snapshot.favorites.items.push(entry);
                    state.snapshot.favorites.times.insert(k, t);
                    state
                        .snapshot
                        .favorites
                        .times
                        .insert(fav_pos_key(&ek), pos_t);
                    state.snapshot.favorites.positions.insert(ek, pos);
                }
            } else {
                let idx = rng.range(BVID_POOL.len());
                let bvid = BVID_POOL[idx];
                let t = BASE_TS + (idx as u64) * 10;
                let entry = video_track(bvid, &format!("T{}", rng.range(4)), t);
                let ek = entry.key();
                let k = fav_entry_key(&ek);
                if !state.snapshot.favorites.times.contains_key(&k) {
                    state.snapshot.favorites.items.push(entry);
                    state.snapshot.favorites.times.insert(k, t);
                    state
                        .snapshot
                        .favorites
                        .times
                        .insert(fav_pos_key(&ek), pos_t);
                    state.snapshot.favorites.positions.insert(ek, pos);
                }
            }
        }
        if state
            .snapshot
            .favorites
            .items
            .iter()
            .any(|e| e.collection_id().is_some())
        {
            state.snapshot.favorites.version = 2;
        }

        let pl_count = rng.range(4);
        for p_idx in 0..pl_count {
            let pid_idx = rng.range(3);
            let pid = format!("p{pid_idx}");
            if state
                .snapshot
                .playlists
                .playlists
                .iter()
                .any(|p| p.id == pid)
            {
                continue;
            }
            let ct = BASE_TS + pid_idx as u64 * 10;
            let mut items = Vec::new();
            let item_count = rng.range(4);
            for _ in 0..item_count {
                let bvid = BVID_POOL[rng.range(BVID_POOL.len())];
                let it = ct + rng.range(10) as u64 * 10;
                let ipos_t = ct + rng.range(10) as u64 * 10;
                let ipos = format!("V00{}", rng.range(8));
                let entry = video_track(bvid, &format!("PT{p_idx}-{}", rng.range(3)), it);
                let ek = entry.key();
                let ik = playlist_item_key(&pid, &ek);
                if !state.snapshot.playlists.times.contains_key(&ik) {
                    items.push(entry);
                    state.snapshot.playlists.times.insert(ik.clone(), it);
                    state
                        .snapshot
                        .playlists
                        .times
                        .insert(playlist_item_pos_key(&pid, &ek), ipos_t);
                    state.snapshot.playlists.positions.insert(ik, ipos);
                }
            }
            let source = if rng.range(2) == 0 {
                Some(PlaylistSource {
                    kind: "bili-fav".into(),
                    media_id: format!("{}", 10 + rng.range(5)),
                    url: "https://space.bilibili.com/1/favlist?fid=10".into(),
                    imported_at: ct.to_string(),
                })
            } else {
                None
            };
            let pl_key = playlist_key(&pid);
            state.snapshot.playlists.times.insert(pl_key.clone(), ct);
            state
                .snapshot
                .playlists
                .times
                .insert(playlist_name_key(&pid), BASE_TS + rng.range(10) as u64 * 10);
            state.snapshot.playlists.times.insert(
                playlist_source_key(&pid),
                BASE_TS + rng.range(10) as u64 * 10,
            );
            state
                .snapshot
                .playlists
                .times
                .insert(playlist_pos_key(&pid), BASE_TS + rng.range(10) as u64 * 10);
            state
                .snapshot
                .playlists
                .positions
                .insert(pl_key, format!("V00{}", rng.range(6)));
            state.snapshot.playlists.playlists.push(Playlist {
                id: pid,
                name: format!("歌单{}", rng.range(5)),
                created_at: ct.to_string(),
                items,
                linked_source: None,
                source,
            });
        }
        if state
            .snapshot
            .playlists
            .playlists
            .iter()
            .any(|p| p.items.iter().any(|e| e.collection_id().is_some()))
        {
            state.snapshot.playlists.version = 2;
        }

        if rng.range(4) == 0 {
            state.snapshot.history.times.insert(
                HIST_CLEARED_AT_KEY.to_owned(),
                BASE_TS + rng.range(5) as u64 * 10,
            );
        }
        for bvid in BVID_POOL {
            if rng.range(2) == 0 {
                let step = rng.range(10) as u64;
                state.snapshot.history.items.push(PlayHistoryItem {
                    bvid: bvid.to_owned(),
                    title: format!("H{}", rng.range(4)),
                    uploader: "U".into(),
                    music_metadata: None,
                    thumbnail_url: String::new(),
                    duration_seconds: 100,
                    last_played_at: (BASE_TS + step * 10).to_string(),
                    count: 1 + step + (rng.range(2) as u64),
                    last_cid: Some((1 + rng.range(3)) as u64),
                    last_page: Some(1),
                    last_part_name: None,
                });
            }
        }

        for _ in 0..rng.range(4) {
            let key = if rng.range(2) == 0 {
                fav_entry_key(&format!(
                    "video:{}",
                    BVID_POOL[rng.range(BVID_POOL.len())].to_ascii_lowercase()
                ))
            } else {
                playlist_key(&format!("p{}", rng.range(3)))
            };
            insert_tombstone(
                &mut state.tombstones,
                key,
                BASE_TS + rng.range(12) as u64 * 10,
            );
        }
        state
    }

    fn assert_unique_keys_and_entry_ids(state: &SyncState) {
        let mut fav_keys = HashSet::new();
        let mut fav_ids = HashSet::new();
        for e in &state.snapshot.favorites.items {
            assert!(fav_keys.insert(e.key()));
            assert!(fav_ids.insert(e.entry_id().to_owned()));
        }
        let mut pl_ids = HashSet::new();
        for pl in &state.snapshot.playlists.playlists {
            assert!(pl_ids.insert(pl.id.clone()));
            let mut item_keys = HashSet::new();
            let mut item_ids = HashSet::new();
            for e in &pl.items {
                assert!(item_keys.insert(e.key()));
                assert!(item_ids.insert(e.entry_id().to_owned()));
            }
        }
        let mut hist_keys = HashSet::new();
        for h in &state.snapshot.history.items {
            assert!(hist_keys.insert(h.bvid.to_ascii_lowercase()));
        }
        let mut tomb_keys = HashSet::new();
        for t in &state.tombstones {
            assert!(tomb_keys.insert(t.key.clone()));
        }
    }

    #[test]
    fn linked_merge_is_symmetric_and_persistent_across_offline_refreshes() {
        use crate::library::linked::{fetch::Target, LinkedTrackPresence::*};
        use crate::library::sync::bundle::{states_equivalent, SyncBundle};
        use LinkedTrackDecision::*;
        let key = "video:bv0000000001";
        let item = playlist_item_key("p", key);
        let seen = link_time_key("p", "l", "seen", key);
        let decision = link_time_key("p", "l", "decision", key);
        let mut base = SyncState::default();
        let mut link = LinkedSource::new(Target::Favorite(1), false, None);
        link.link_id = "l".into();
        link.linked_at = BASE_TS;
        link.source_tracks.insert(key.into(), Active);
        let file = &mut base.snapshot.playlists;
        file.playlists.push(Playlist {
            id: "p".into(),
            name: "测试".into(),
            created_at: BASE_TS.to_string(),
            source: None,
            linked_source: Some(link),
            items: vec![video_track("BV0000000001", "作品", BASE_TS)],
        });
        file.times.insert(playlist_link_key("p"), BASE_TS);
        file.times.insert(seen.clone(), BASE_TS);
        file.times.insert(item.clone(), BASE_TS);
        file.positions.insert(item.clone(), "abcd".into());
        let mut removed = base.clone();
        let f = &mut removed.snapshot.playlists;
        f.record_decision("p", key, Excluded, BASE_TS + 10);
        f.playlists[0].items.clear();
        f.times.remove(&item);
        f.positions.remove(&item);
        removed.tombstones.push(Tombstone {
            key: item.clone(),
            at: BASE_TS + 10,
        });
        let mut offline = base.clone();
        let f = &mut offline.snapshot.playlists;
        f.times.insert(item.clone(), BASE_TS + 20);
        f.times.insert(seen.clone(), BASE_TS + 20);
        let link = f.playlists[0].linked_source.as_mut().unwrap();
        link.last_refreshed_at = Some(BASE_TS + 20);
        link.source_tracks.insert(key.into(), Removed);
        let mut other = base.clone();
        let f = &mut other.snapshot.playlists;
        f.record_decision("p", key, Manual, BASE_TS + 10);
        f.times.insert(seen.clone(), BASE_TS + 20);
        let ab = merge(&removed, &offline);
        assert_eq!(ab, merge(&offline, &removed));
        assert_eq!(ab, merge(&ab, &ab));
        assert_eq!(ab, merge(&ab, &offline));
        assert_eq!(ab, merge(&ab, &removed));
        let abc = merge(&ab, &other);
        assert_eq!(abc, merge(&removed, &merge(&offline, &other)));
        assert_eq!(abc, merge(&offline, &merge(&other, &removed)));
        let file = &abc.snapshot.playlists;
        let link = file.playlists[0].linked_source.as_ref().unwrap();
        assert_eq!(link.source_tracks[key], Active);
        assert_eq!(link.track_decisions[key], Excluded);
        assert_eq!(link.last_refreshed_at, Some(BASE_TS + 20));
        assert!(file.playlists[0].items.is_empty() && !file.positions.contains_key(&item));
        assert_eq!(file.times[&decision], BASE_TS + 10);
        let encoded = SyncBundle::encode(abc.clone(), "test", BASE_TS, BASE_TS + 20).unwrap();
        let (mut old, _) = SyncBundle::decode(&encoded).unwrap();
        assert!(states_equivalent(&old, &abc));
        old.tombstones = prune_tombstones(
            old.tombstones,
            BASE_TS + TOMBSTONE_TTL_MS + 30,
            Some(BASE_TS + 20),
        );
        assert!(old.tombstones.is_empty());
        assert!(merge(&old, &offline).snapshot.playlists.playlists[0]
            .items
            .is_empty());
        other
            .snapshot
            .playlists
            .record_decision("p", key, Manual, BASE_TS + 50);
        other
            .snapshot
            .playlists
            .times
            .insert(item.clone(), BASE_TS + 50);
        let added = merge(&old, &other);
        assert_eq!(added.snapshot.playlists.playlists[0].items.len(), 1);
        assert_eq!(added.snapshot.playlists.times[&decision], BASE_TS + 50);
        assert_eq!(max_timestamp_in_state(&added), BASE_TS + 50);
        assert!(!states_equivalent(&added, &old));
        let mut late = offline.clone();
        late.snapshot
            .playlists
            .times
            .insert(item.clone(), BASE_TS + 70);
        late.snapshot
            .playlists
            .positions
            .insert(item.clone(), "zzz".into());
        let merged = merge(&merge(&removed, &late), &other);
        assert_eq!(merged, merge(&removed, &merge(&late, &other)));
        assert_eq!(merged, merge(&merge(&removed, &other), &late));
        assert_eq!(merged.snapshot.playlists.times[&item], BASE_TS + 50);
        assert_eq!(merged.snapshot.playlists.positions[&item], "abcd");
        let mut detached = base.clone();
        detached.snapshot.playlists.playlists[0].linked_source = None;
        detached.snapshot.playlists.times.remove(&seen);
        let unlinked = merge(&offline, &detached);
        assert_eq!(unlinked, merge(&detached, &offline));
        assert!(unlinked.snapshot.playlists.playlists[0]
            .linked_source
            .is_none());
        assert!(!unlinked.snapshot.playlists.times.contains_key(&seen));
        assert_eq!(merge(&unlinked, &base), unlinked);
    }

    #[test]
    fn property_tests_60_seeded_cases_each() {
        let mut rng = Rng(0x5EED_C0DE_2026_1202);
        for case in 0..60 {
            let a = random_state(&mut rng);
            let b = random_state(&mut rng);
            let c = random_state(&mut rng);

            let ab = merge(&a, &b);
            let ba = merge(&b, &a);
            assert_eq!(ab, ba, "commutativity failed on case {case}");

            let ab_c = merge(&ab, &c);
            let a_bc = merge(&a, &merge(&b, &c));
            assert_eq!(ab_c, a_bc, "associativity failed on case {case}");

            let a_norm = merge(&a, &a);
            let aa_again = merge(&a_norm, &a_norm);
            assert_eq!(a_norm, aa_again, "idempotence failed on case {case}");

            assert_eq!(merge(&ab, &a), ab, "absorption A failed on case {case}");
            assert_eq!(merge(&ab, &b), ab, "absorption B failed on case {case}");

            assert_unique_keys_and_entry_ids(&ab_c);
        }
    }

    #[test]
    fn three_device_convergence_across_three_sync_orders() {
        let mut rng = Rng(0x3D_C047_E9CE_2026);
        let dev_a = random_state(&mut rng);
        let dev_b = random_state(&mut rng);
        let dev_c = random_state(&mut rng);

        let sync_pair = |x: &mut SyncState, y: &mut SyncState| {
            let merged = merge(x, y);
            *x = merged.clone();
            *y = merged;
        };

        let orders: [[(usize, usize); 3]; 3] = [
            [(0, 1), (1, 2), (2, 0)],
            [(0, 2), (2, 1), (1, 0)],
            [(1, 2), (0, 1), (0, 2)],
        ];

        let mut final_results = Vec::new();
        for schedule in orders {
            let mut devs = [dev_a.clone(), dev_b.clone(), dev_c.clone()];
            for _round in 0..2 {
                for (i, j) in schedule {
                    let (left, right) = if i < j {
                        let (head, tail) = devs.split_at_mut(j);
                        (&mut head[i], &mut tail[0])
                    } else {
                        let (head, tail) = devs.split_at_mut(i);
                        (&mut tail[0], &mut head[j])
                    };
                    sync_pair(left, right);
                }
            }
            assert_eq!(devs[0], devs[1]);
            assert_eq!(devs[1], devs[2]);
            final_results.push(devs[0].clone());
        }
        assert_eq!(final_results[0], final_results[1]);
        assert_eq!(final_results[1], final_results[2]);
    }
}
