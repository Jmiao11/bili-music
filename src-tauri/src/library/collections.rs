use super::entries::{LibraryCollection, LibraryEntry};
use super::favorites::{
    encode_favorites, favorites_path, prepend_favorite_entry, read_favorites, FavoriteToggleResult,
};
use super::playlists::{
    append_playlist_entries, append_playlist_entry, encode_playlists, playlists_path,
    read_playlists, Playlist,
};
use super::sync::meta::{
    commit_with_meta, fav_entry_key, fav_pos_key, playlist_item_key, playlist_item_pos_key,
    read_sync_meta_at, sync_meta_path_beside,
};
use serde::Serialize;

#[tauri::command]
pub fn toggle_collection_favorite(
    collection: LibraryCollection,
) -> Result<FavoriteToggleResult, String> {
    collection.validate()?;
    let guard = crate::storage::lock_storage()?;
    let path = favorites_path(&guard)?;
    let meta_path = sync_meta_path_beside(&path);
    let mut file = read_favorites(&guard)?;
    let mut meta = read_sync_meta_at(&guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    let key = format!("collection:{}", collection.collection_id);
    let time_key = fav_entry_key(&key);
    let favorited = if let Some(index) = file
        .items
        .iter()
        .position(|entry| entry.collection_id() == Some(collection.collection_id))
    {
        file.items.remove(index);
        file.times.remove(&time_key);
        file.times.remove(&fav_pos_key(&key));
        file.positions.remove(&key);
        meta.record_tombstone(time_key, ts);
        false
    } else {
        let entry = LibraryEntry::new_collection_at(collection, ts.to_string())?;
        prepend_favorite_entry(&mut file, entry, ts);
        meta.remove_tombstone(&time_key);
        true
    };
    commit_with_meta(
        &guard,
        &path,
        encode_favorites(&guard, &path, &file)?,
        &meta,
    )?;
    Ok(FavoriteToggleResult {
        favorited,
        items: file.items,
    })
}

#[tauri::command]
pub fn add_collection_to_playlist(
    id: String,
    collection: LibraryCollection,
) -> Result<Vec<Playlist>, String> {
    collection.validate()?;
    let guard = crate::storage::lock_storage()?;
    let path = playlists_path(&guard)?;
    let meta_path = sync_meta_path_beside(&path);
    let mut file = read_playlists(&guard)?;
    let mut meta = read_sync_meta_at(&guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    let playlist = file
        .playlists
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or("歌单不存在。")?;
    if playlist
        .items
        .iter()
        .any(|entry| entry.collection_id() == Some(collection.collection_id))
    {
        return Err(format!("合集已在歌单“{}”中。", playlist.name));
    }
    let entry = LibraryEntry::new_collection_at(collection, ts.to_string())?;
    let item_key = playlist_item_key(&id, &entry.key());
    append_playlist_entry(&mut file, &id, entry, ts)?;
    meta.remove_tombstone(&item_key);
    commit_with_meta(
        &guard,
        &path,
        encode_playlists(&guard, &path, &file)?,
        &meta,
    )?;
    Ok(file.playlists)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchAddResult {
    pub playlists: Vec<Playlist>,
    pub added: usize,
    pub duplicates: usize,
}

#[tauri::command]
pub fn add_collection_videos_to_playlist(
    id: String,
    collection: LibraryCollection,
) -> Result<BatchAddResult, String> {
    collection.validate()?;
    let guard = crate::storage::lock_storage()?;
    let path = playlists_path(&guard)?;
    let meta_path = sync_meta_path_beside(&path);
    let mut file = read_playlists(&guard)?;
    let mut meta = read_sync_meta_at(&guard, &meta_path)?;
    let ts = meta.checked_tick()?;
    let ts_str = ts.to_string();
    let mut new_entries = Vec::new();
    let mut duplicates = 0;
    {
        let playlist = file
            .playlists
            .iter()
            .find(|p| p.id == id)
            .ok_or("歌单不存在。")?;
        for mut video in collection.snapshot.items {
            if playlist
                .items
                .iter()
                .any(|entry| entry.is_video(&video.bvid))
            {
                duplicates += 1;
            } else {
                video.added_at = ts_str.clone();
                new_entries.push(LibraryEntry::from(video));
            }
        }
    }
    let added = new_entries.len();
    if added > 0 {
        for entry in &new_entries {
            file.record_decision(
                &id,
                &entry.key(),
                super::linked::LinkedTrackDecision::Manual,
                ts,
            );
            let item_key = playlist_item_key(&id, &entry.key());
            meta.remove_tombstone(&item_key);
        }
        append_playlist_entries(&mut file, &id, new_entries, ts)?;
        commit_with_meta(
            &guard,
            &path,
            encode_playlists(&guard, &path, &file)?,
            &meta,
        )?;
    }
    Ok(BatchAddResult {
        playlists: file.playlists,
        added,
        duplicates,
    })
}

// Deleting and re-adding creates a new entryId; a late refresh must not resurrect it.
pub(super) fn replace_snapshot(
    entry: &mut LibraryEntry,
    entry_id: &str,
    mut next: LibraryCollection,
) -> Result<bool, String> {
    next.validate()?;
    let LibraryEntry::Collection {
        entry_id: current_id,
        collection,
    } = entry
    else {
        return Ok(false);
    };
    if current_id != entry_id {
        return Ok(false);
    }
    if collection.collection_id != next.collection_id {
        return Err("合集身份不匹配，未更新快照。".to_owned());
    }
    next.added_at = collection.added_at.clone();
    *collection = next;
    Ok(true)
}

#[tauri::command]
pub fn update_collection_entry(
    entry_id: String,
    playlist_id: Option<String>,
    collection: LibraryCollection,
) -> Result<bool, String> {
    collection.validate()?;
    let guard = crate::storage::lock_storage()?;
    if let Some(id) = playlist_id {
        let path = playlists_path(&guard)?;
        let meta_path = sync_meta_path_beside(&path);
        let mut file = read_playlists(&guard)?;
        let Some(entry) = file
            .playlists
            .iter_mut()
            .find(|p| p.id == id)
            .and_then(|p| {
                p.items
                    .iter_mut()
                    .find(|entry| entry.entry_id() == entry_id)
            })
        else {
            return Ok(false);
        };
        let key = entry.key();
        let changed = replace_snapshot(entry, &entry_id, collection)?;
        if changed {
            let mut meta = read_sync_meta_at(&guard, &meta_path)?;
            let ts = meta.checked_tick()?;
            file.times.insert(playlist_item_key(&id, &key), ts);
            commit_with_meta(
                &guard,
                &path,
                encode_playlists(&guard, &path, &file)?,
                &meta,
            )?;
        }
        Ok(changed)
    } else {
        let path = favorites_path(&guard)?;
        let meta_path = sync_meta_path_beside(&path);
        let mut file = read_favorites(&guard)?;
        let Some(entry) = file
            .items
            .iter_mut()
            .find(|entry| entry.entry_id() == entry_id)
        else {
            return Ok(false);
        };
        let key = entry.key();
        let changed = replace_snapshot(entry, &entry_id, collection)?;
        if changed {
            let mut meta = read_sync_meta_at(&guard, &meta_path)?;
            let ts = meta.checked_tick()?;
            file.times.insert(fav_entry_key(&key), ts);
            commit_with_meta(
                &guard,
                &path,
                encode_favorites(&guard, &path, &file)?,
                &meta,
            )?;
        }
        Ok(changed)
    }
}

#[tauri::command]
pub fn remove_collection_entry(
    entry_id: String,
    playlist_id: Option<String>,
) -> Result<(), String> {
    let guard = crate::storage::lock_storage()?;
    let remove = |items: &mut Vec<LibraryEntry>| {
        items.retain(|entry| entry.entry_id() != entry_id || entry.collection_id().is_none())
    };
    if let Some(id) = playlist_id {
        let path = playlists_path(&guard)?;
        let meta_path = sync_meta_path_beside(&path);
        let mut file = read_playlists(&guard)?;
        let Some(playlist) = file.playlists.iter_mut().find(|p| p.id == id) else {
            return Ok(());
        };
        let removed_key = playlist
            .items
            .iter()
            .find(|entry| entry.entry_id() == entry_id && entry.collection_id().is_some())
            .map(LibraryEntry::key);
        let before = playlist.items.len();
        remove(&mut playlist.items);
        if before != playlist.items.len() {
            let mut meta = read_sync_meta_at(&guard, &meta_path)?;
            let ts = meta.checked_tick()?;
            if let Some(key) = removed_key {
                let item_key = playlist_item_key(&id, &key);
                file.times.remove(&item_key);
                file.times.remove(&playlist_item_pos_key(&id, &key));
                file.positions.remove(&item_key);
                meta.record_tombstone(item_key, ts);
            }
            commit_with_meta(
                &guard,
                &path,
                encode_playlists(&guard, &path, &file)?,
                &meta,
            )?;
        }
    } else {
        let path = favorites_path(&guard)?;
        let meta_path = sync_meta_path_beside(&path);
        let mut file = read_favorites(&guard)?;
        let removed_key = file
            .items
            .iter()
            .find(|entry| entry.entry_id() == entry_id && entry.collection_id().is_some())
            .map(LibraryEntry::key);
        let before = file.items.len();
        remove(&mut file.items);
        if before != file.items.len() {
            let mut meta = read_sync_meta_at(&guard, &meta_path)?;
            let ts = meta.checked_tick()?;
            if let Some(key) = removed_key {
                let time_key = fav_entry_key(&key);
                file.times.remove(&time_key);
                file.times.remove(&fav_pos_key(&key));
                file.positions.remove(&key);
                meta.record_tombstone(time_key, ts);
            }
            commit_with_meta(
                &guard,
                &path,
                encode_favorites(&guard, &path, &file)?,
                &meta,
            )?;
        }
    }
    Ok(())
}
