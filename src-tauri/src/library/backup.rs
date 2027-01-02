use super::sync::meta::{
    fav_entry_key, fav_pos_key, hist_entry_key, notify_library_dirty, parse_timestamp_ms,
    playlist_item_key, playlist_item_pos_key, playlist_key, playlist_name_key, playlist_pos_key,
    playlist_source_key, read_sync_meta_at,
};
use super::sync::pos::generate_initial_positions;
use super::{
    library_root, DISABLED_PAGES_FILE, FAVORITES_FILE, PLAYBACK_STATE_FILE, PLAYLISTS_FILE,
    PLAY_HISTORY_FILE, SEARCH_HISTORY_FILE, SHORTCUTS_FILE, SYNC_META_FILE,
    UNAVAILABLE_TRACKS_FILE,
};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, Write};
use std::path::Path;
use uuid::Uuid;
use zip::write::SimpleFileOptions;

const AI_CONFIG_FILE: &str = "ai-config.json";
const BACKUP_JSON_FILES: &[&str] = &[
    FAVORITES_FILE,
    PLAYLISTS_FILE,
    SEARCH_HISTORY_FILE,
    PLAY_HISTORY_FILE,
    PLAYBACK_STATE_FILE,
    UNAVAILABLE_TRACKS_FILE,
    DISABLED_PAGES_FILE,
    SHORTCUTS_FILE,
    "loudness.json",
    AI_CONFIG_FILE,
    "recommendations.json",
    "lyrics-offsets.json",
    "lyrics-bindings.json",
    "video-pages-cache.json",
];
const BACKUP_BACKGROUND_FILES: &[&str] = &[
    "background.jpg",
    "background.jpeg",
    "background.png",
    "background.webp",
    "background.bmp",
    "background.img",
];
// 背景图现有限制为 50 MiB；总量给 13 个 JSON 留余量，同时限制 ZIP 解压后的内存占用。
const MAX_IMPORT_ENTRY_BYTES: u64 = 50 * 1024 * 1024;
const MAX_IMPORT_TOTAL_BYTES: u64 = 128 * 1024 * 1024;

fn is_backup_file(name: &str) -> bool {
    BACKUP_JSON_FILES.contains(&name) || BACKUP_BACKGROUND_FILES.contains(&name)
}

#[tauri::command]
pub async fn export_data() -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    return crate::mobile::android::save_document(
        "application/zip",
        "bili-music-backup.zip",
        |path| {
            let root = library_root()?;
            crate::playback_android::merge(&root)?;
            export_to_path(&root, path)
        },
    )
    .await;

    #[cfg(not(target_os = "android"))]
    tauri::async_runtime::spawn_blocking(export_data_blocking)
        .await
        .map_err(|error| format!("数据导出任务失败：{error}"))?
}

#[cfg(not(target_os = "android"))]
type ImportResult = String;

#[cfg(target_os = "android")]
type ImportResult = AndroidImportResult;

#[cfg(any(target_os = "android", test))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidImportResult {
    message: String,
    background_path: Option<std::path::PathBuf>,
}

#[tauri::command]
pub async fn import_data() -> Result<Option<ImportResult>, String> {
    #[cfg(target_os = "android")]
    return crate::mobile::android::open_document(
        "application/zip",
        // 允许 ZIP 头和不可压缩内容带来的少量开销。
        MAX_IMPORT_TOTAL_BYTES + 1024 * 1024,
        |path, _| import_data_blocking(path),
    )
    .await;

    #[cfg(not(target_os = "android"))]
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(desktop)]
        let chosen = rfd::FileDialog::new()
            .add_filter("Zip", &["zip"])
            .pick_file();
        #[cfg(mobile)]
        let chosen: Option<std::path::PathBuf> = None;
        chosen.as_deref().map(import_data_blocking).transpose()
    })
    .await
    .map_err(|error| format!("数据导入任务失败：{error}"))?
}

#[cfg(not(target_os = "android"))]
fn export_data_blocking() -> Result<Option<String>, String> {
    #[cfg(desktop)]
    let chosen = rfd::FileDialog::new()
        .set_file_name("bili-music-backup.zip")
        .add_filter("Zip", &["zip"])
        .save_file();
    #[cfg(mobile)]
    let chosen: Option<std::path::PathBuf> = None;
    let Some(path) = chosen else {
        return Ok(None);
    };

    export_to_path(&library_root()?, &path)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn export_to_path(root: &Path, path: &Path) -> Result<(), String> {
    // 先在同目录写完整再替换，失败或中断时原有备份不受影响。
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(".tmp-{}", Uuid::new_v4()));
    let exported = File::create(&tmp)
        .map_err(|error| format!("无法创建备份文件 {}：{error}", path.display()))
        .and_then(|file| export_data_at(root, file))
        .and_then(|file| {
            file.sync_all()
                .and_then(|()| {
                    drop(file);
                    fs::rename(&tmp, path)
                })
                .map_err(|error| format!("无法保存备份文件 {}：{error}", path.display()))
        });
    if exported.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    exported
}

pub(super) fn export_data_at<W: Write + Seek>(root: &Path, output: W) -> Result<W, String> {
    let files = {
        let guard = crate::storage::lock_storage()?;
        export_snapshot(&guard, root)?
    };
    let mut total = 0;
    for (name, bytes) in &files {
        total += bytes.len() as u64;
        if bytes.len() as u64 > MAX_IMPORT_ENTRY_BYTES || total > MAX_IMPORT_TOTAL_BYTES {
            return Err(format!("备份条目 {name} 超过大小上限。"));
        }
        if name.ends_with(".json") {
            if name == AI_CONFIG_FILE {
                let mut value: serde_json::Value = serde_json::from_slice(bytes)
                    .map_err(|_| format!("备份条目 {name} 的 JSON 格式损坏。"))?;
                value["api_key"] = serde_json::json!("");
                validate_backup_json(
                    name,
                    &serde_json::to_vec(&value).map_err(|e| e.to_string())?,
                )?;
            } else {
                validate_backup_json(name, bytes)?;
            }
        }
    }
    let mut zip = zip::ZipWriter::new(output);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in files {
        zip.start_file(&name, options)
            .map_err(|error| format!("无法写入备份条目 {name}：{error}"))?;
        zip.write_all(&bytes)
            .map_err(|error| format!("无法写入备份条目 {name}：{error}"))?;
    }
    zip.finish()
        .map_err(|error| format!("无法完成备份文件：{error}"))
}

fn export_snapshot(
    guard: &crate::storage::StorageGuard,
    root: &Path,
) -> Result<Vec<(String, Vec<u8>)>, String> {
    let mut files = Vec::new();
    if root.exists() {
        for entry in fs::read_dir(root)
            .map_err(|error| format!("无法读取数据目录 {}：{error}", root.display()))?
        {
            let path = entry
                .map_err(|error| format!("无法读取数据目录项：{error}"))?
                .path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
            else {
                continue;
            };
            if !is_backup_file(&file_name) {
                continue;
            }
            let mut bytes = crate::storage::read(guard, &path)
                .map_err(|error| format!("无法读取数据文件 {}：{error}", path.display()))?;
            if file_name == AI_CONFIG_FILE {
                let mut config: serde_json::Value = serde_json::from_slice(&bytes)
                    .map_err(|error| format!("ai-config.json 配置格式损坏：{error}"))?;
                let fields = config
                    .as_object_mut()
                    .ok_or_else(|| "ai-config.json 不是 JSON 对象。".to_owned())?;
                fields.remove("api_key");
                bytes = serde_json::to_vec(&config)
                    .map_err(|error| format!("无法写入备份条目 {file_name}：{error}"))?;
            }
            files.push((file_name, bytes));
        }
    }
    Ok(files)
}

fn import_data_blocking(path: &Path) -> Result<ImportResult, String> {
    let root = library_root().map_err(|error| format!("导入失败，现有数据未被修改：{error}"))?;
    let file = File::open(path).map_err(|error| {
        format!(
            "导入失败，现有数据未被修改：无法打开备份文件 {}：{error}",
            path.display()
        )
    })?;
    let describe = |error: String| {
        if error.starts_with("回滚未完成") || error.contains("稍后会自动完成") {
            format!("导入失败：{error}")
        } else {
            format!("导入失败，现有数据未被修改：{error}")
        }
    };
    #[cfg(target_os = "android")]
    return import_android_data_at(&root, file).map_err(describe);
    #[cfg(not(target_os = "android"))]
    read_import_files(file)
        .and_then(|(files, skipped)| {
            commit_import(&root, files, skipped, crate::storage::staged_commit)
        })
        .map(|(imported, skipped)| {
            format!("导入了 {imported} 个文件，跳过了 {skipped} 个不认识的条目。")
        })
        .map_err(describe)
}

fn read_import_files<R: Read + Seek>(input: R) -> Result<(Vec<(String, Vec<u8>)>, usize), String> {
    let mut archive =
        zip::ZipArchive::new(input).map_err(|error| format!("备份文件不是有效 zip：{error}"))?;
    let mut files = Vec::<(String, Vec<u8>)>::new();
    let mut names = HashSet::new();
    let mut skipped = 0;
    let mut total = 0u64;
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("无法读取备份条目 #{index}：{error}"))?;
        let name = entry.name().to_owned();
        if entry.is_dir() || !is_backup_file(&name) {
            skipped += 1;
            continue;
        }
        if !names.insert(name.clone()) {
            return Err(format!("备份包含重复条目 {name}。"));
        }
        if entry.size() > MAX_IMPORT_ENTRY_BYTES
            || total.saturating_add(entry.size()) > MAX_IMPORT_TOTAL_BYTES
        {
            return Err(format!("备份条目 {name} 超过大小上限。"));
        }
        let mut bytes = Vec::new();
        entry
            .take(MAX_IMPORT_ENTRY_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("无法解压备份条目 {name}：{error}"))?;
        total = total.saturating_add(bytes.len() as u64);
        if bytes.len() as u64 > MAX_IMPORT_ENTRY_BYTES || total > MAX_IMPORT_TOTAL_BYTES {
            return Err(format!("备份条目 {name} 超过大小上限。"));
        }
        if name.ends_with(".json") {
            let json: serde_json::Value = serde_json::from_slice(&bytes)
                .map_err(|error| format!("备份条目 {name} 的 JSON 格式损坏：{error}"))?;
            if name != AI_CONFIG_FILE || json.get("api_key").is_some() || !json.is_object() {
                validate_backup_json(&name, &bytes)?;
            }
            if matches!(name.as_str(), FAVORITES_FILE | PLAYLISTS_FILE)
                && json.get("version").and_then(serde_json::Value::as_u64) == Some(2)
            {
                let normalized = if name == FAVORITES_FILE {
                    serde_json::from_slice::<super::favorites::FavoritesFile>(&bytes)
                        .and_then(serde_json::to_value)
                } else {
                    serde_json::from_slice::<super::playlists::PlaylistsFile>(&bytes)
                        .and_then(serde_json::to_value)
                }
                .map_err(|_| "无法处理资料库备份格式。")?;
                if normalized
                    .get("version")
                    .and_then(serde_json::Value::as_u64)
                    == Some(1)
                {
                    bytes = serde_json::to_vec(&normalized).map_err(|_| "无法编码资料库备份。")?;
                }
            }
            if name == PLAYBACK_STATE_FILE
                && json.get("version").and_then(serde_json::Value::as_u64) == Some(2)
            {
                let state = serde_json::from_slice::<super::playback_state::PlaybackState>(&bytes)
                    .map_err(|_| "无法处理播放状态备份。")?;
                bytes = serde_json::to_vec(&super::playback_state::normalize_for_write(state)?)
                    .map_err(|_| "无法编码播放状态备份。")?;
            }
        }
        files.push((name, bytes));
    }

    Ok((files, skipped))
}

#[cfg(any(target_os = "android", test))]
fn import_android_data_at<R: Read + Seek>(
    root: &Path,
    input: R,
) -> Result<AndroidImportResult, String> {
    let (mut files, mut skipped) = read_import_files(input)?;
    // 安卓的队列归播放进程，桌面的播放状态不能代替它。
    let count = files.len();
    files.retain(|(name, _)| name != PLAYBACK_STATE_FILE);
    skipped += count - files.len();
    if files.is_empty() {
        return Err("备份中没有可导入的资料。".to_owned());
    }
    let mut background = None;
    for (name, bytes) in &mut files {
        if BACKUP_BACKGROUND_FILES.contains(&name.as_str()) {
            if background.is_some() {
                return Err("备份中有多张背景图。".to_owned());
            }
            #[cfg(target_os = "android")]
            crate::appearance::decode_android(bytes)?;
            #[cfg(not(target_os = "android"))]
            crate::appearance::decode_background(Path::new(name), bytes)?;
            *name = "background.img".to_owned();
            background = Some(root.join(name));
        }
    }
    crate::playback_android::merge(root)?;
    let (imported, skipped) = commit_import(root, files, skipped, crate::storage::staged_commit)?;
    Ok(AndroidImportResult {
        message: format!("导入了 {imported} 个文件，跳过了 {skipped} 个不适用的条目。"),
        background_path: background,
    })
}

#[cfg(all(test, not(target_os = "android")))]
pub(super) fn import_data_at<R: Read + Seek>(
    root: &Path,
    input: R,
    write_file: impl FnMut(&crate::storage::StorageGuard, &Path, &[u8]) -> std::io::Result<()>,
) -> Result<(usize, usize), String> {
    let (files, skipped) = read_import_files(input)?;
    commit_import(root, files, skipped, |guard, root, files| {
        crate::storage::staged_commit_with_replacer(guard, root, files, write_file)
    })
}

fn commit_import(
    root: &Path,
    mut files: Vec<(String, Vec<u8>)>,
    skipped: usize,
    commit: impl FnOnce(
        &crate::storage::StorageGuard,
        &Path,
        &[(String, Vec<u8>)],
    ) -> Result<(), String>,
) -> Result<(usize, usize), String> {
    let guard = crate::storage::lock_storage()?;
    complete_ai_key(&guard, root, &mut files)?;
    let imports_ai = files.iter().any(|(name, _)| name == AI_CONFIG_FILE);
    let result = import_files_at(&guard, root, files, skipped, commit)?;
    if imports_ai {
        crate::ai::invalidate_recommendations(&guard);
    }
    Ok(result)
}

fn complete_ai_key(
    guard: &crate::storage::StorageGuard,
    root: &Path,
    files: &mut [(String, Vec<u8>)],
) -> Result<(), String> {
    for (name, bytes) in files {
        if name == AI_CONFIG_FILE {
            let mut json: serde_json::Value = serde_json::from_slice(bytes)
                .map_err(|error| format!("备份条目 {name} 的 JSON 格式损坏：{error}"))?;

            let fields = json
                .as_object_mut()
                .ok_or_else(|| "备份中的 AI 配置不是 JSON 对象。".to_owned())?;
            if !fields.contains_key("api_key") {
                let existing = root.join(AI_CONFIG_FILE);
                let key = if existing.exists() {
                    let current: serde_json::Value = serde_json::from_slice(
                        &crate::storage::read(guard, &existing)
                            .map_err(|error| format!("无法读取本机 AI 配置：{error}"))?,
                    )
                    .map_err(|error| format!("本机 AI 配置格式损坏：{error}"))?;
                    current
                        .get("api_key")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("")
                        .to_owned()
                } else {
                    String::new()
                };
                fields.insert("api_key".to_owned(), serde_json::Value::String(key));
                *bytes = serde_json::to_vec(&json)
                    .map_err(|error| format!("无法处理 AI 配置：{error}"))?;
                validate_backup_json(name, bytes)?;
            }
        }
    }
    Ok(())
}

fn validate_backup_json(name: &str, bytes: &[u8]) -> Result<(), String> {
    let result = match name {
        FAVORITES_FILE => super::favorites::validate_import_json(name, bytes),
        PLAYLISTS_FILE => super::playlists::validate_import_json(name, bytes),
        SEARCH_HISTORY_FILE => super::history::validate_search_import_json(name, bytes),
        PLAY_HISTORY_FILE => super::history::validate_play_import_json(name, bytes),
        PLAYBACK_STATE_FILE => super::playback_state::validate_import_json(name, bytes),
        UNAVAILABLE_TRACKS_FILE => super::unavailable::validate_import_json(name, bytes),
        DISABLED_PAGES_FILE => super::disabled_pages::validate_import_json(name, bytes),
        SHORTCUTS_FILE => super::shortcut_config::validate_import_json(name, bytes),
        "loudness.json" => super::loudness_store::validate_import_json(name, bytes),
        AI_CONFIG_FILE | "recommendations.json" => crate::ai::validate_import_json(name, bytes),
        "lyrics-offsets.json" | "lyrics-bindings.json" | "video-pages-cache.json" => {
            crate::lyrics::validate_import_json(name, bytes)
        }
        _ => unreachable!("backup JSON dispatch must cover the whitelist"),
    };
    result
        .map_err(|_| crate::ai::safe_error(&format!("备份条目 {name} 的数据结构或版本无效。"), ""))
}

fn prepare_sync_import(
    guard: &crate::storage::StorageGuard,
    root: &Path,
    files: &mut [(String, Vec<u8>)],
) -> Result<Option<Vec<u8>>, String> {
    let touches_sync_data = files.iter().any(|(name, _)| {
        matches!(
            name.as_str(),
            FAVORITES_FILE | PLAYLISTS_FILE | PLAY_HISTORY_FILE
        )
    });
    if !touches_sync_data {
        return Ok(None);
    }

    let meta_path = root.join(SYNC_META_FILE);
    let mut meta = read_sync_meta_at(guard, &meta_path)?;

    let ts = if let Some((_, bytes)) = files.iter_mut().find(|(name, _)| name == PLAY_HISTORY_FILE)
    {
        let history: super::history::PlayHistoryFile =
            serde_json::from_slice(bytes).map_err(|_| "无法解析备份中的播放历史。".to_owned())?;
        for item in &history.items {
            if let Some(ms) = parse_timestamp_ms(&item.last_played_at) {
                meta.advance_clock(ms);
            }
        }
        for &time in history.times.values() {
            meta.advance_clock(time);
        }
        let ts = meta.checked_tick()?;
        if !history.items.is_empty() {
            // 只补恢复键，保留旧历史原有字段，包括缺省的分 P 信息。
            let mut json: serde_json::Value =
                serde_json::from_slice(bytes).map_err(|_| "无法解析备份中的播放历史。")?;
            for item in history.items {
                let key = hist_entry_key(&item.bvid);
                meta.remove_tombstone(&key);
                json["times"][key] = ts.into();
            }
            *bytes = serde_json::to_vec(&json).map_err(|_| "无法编码播放历史。")?;
        }
        ts
    } else {
        meta.checked_tick()?
    };

    if let Some((_, bytes)) = files.iter_mut().find(|(name, _)| name == FAVORITES_FILE) {
        let existing_path = root.join(FAVORITES_FILE);
        let old_keys: HashSet<String> = if existing_path.exists() {
            crate::storage::read(guard, &existing_path)
                .ok()
                .and_then(|raw| {
                    serde_json::from_slice::<super::favorites::FavoritesFile>(&raw).ok()
                })
                .map(|fav| {
                    fav.items
                        .iter()
                        .map(|entry| fav_entry_key(&entry.key()))
                        .collect()
                })
                .unwrap_or_default()
        } else {
            HashSet::new()
        };

        let mut fav: super::favorites::FavoritesFile =
            serde_json::from_slice(bytes).map_err(|_| "无法解析备份中的收藏资料库。".to_owned())?;
        fav.times.clear();
        fav.positions.clear();
        let mut new_keys = HashSet::with_capacity(fav.items.len());
        let positions = generate_initial_positions(fav.items.len());
        for (entry, pos) in fav.items.iter().zip(positions) {
            let entry_key = entry.key();
            let key = fav_entry_key(&entry_key);
            fav.times.insert(key.clone(), ts);
            fav.times.insert(fav_pos_key(&entry_key), ts);
            fav.positions.insert(entry_key, pos);
            meta.remove_tombstone(&key);
            new_keys.insert(key);
        }
        for old_key in old_keys {
            if !new_keys.contains(&old_key) {
                meta.record_tombstone(old_key, ts);
            }
        }
        let mut encoded = serde_json::to_string_pretty(&fav)
            .map_err(|error| format!("无法编码收藏资料库：{error}"))?;
        encoded.push('\n');
        *bytes = encoded.into_bytes();
        validate_backup_json(FAVORITES_FILE, bytes)?;
    }

    if let Some((_, bytes)) = files.iter_mut().find(|(name, _)| name == PLAYLISTS_FILE) {
        let existing_path = root.join(PLAYLISTS_FILE);
        let old_playlists: HashMap<String, HashSet<String>> = if existing_path.exists() {
            crate::storage::read(guard, &existing_path)
                .ok()
                .and_then(|raw| {
                    serde_json::from_slice::<super::playlists::PlaylistsFile>(&raw).ok()
                })
                .map(|pls| {
                    pls.playlists
                        .into_iter()
                        .map(|pl| {
                            let keys = pl
                                .items
                                .iter()
                                .map(|entry| playlist_item_key(&pl.id, &entry.key()))
                                .collect();
                            (pl.id, keys)
                        })
                        .collect()
                })
                .unwrap_or_default()
        } else {
            HashMap::new()
        };

        let mut pls: super::playlists::PlaylistsFile =
            serde_json::from_slice(bytes).map_err(|_| "无法解析备份中的歌单资料库。".to_owned())?;
        let old_times = std::mem::take(&mut pls.times);
        pls.positions.clear();
        let mut new_pl_ids = HashSet::with_capacity(pls.playlists.len());
        let pl_positions = generate_initial_positions(pls.playlists.len());
        for (pl, pl_pos) in pls.playlists.iter().zip(pl_positions) {
            new_pl_ids.insert(pl.id.clone());
            let pl_key = playlist_key(&pl.id);
            pls.times.insert(pl_key.clone(), ts);
            pls.times.insert(playlist_name_key(&pl.id), ts);
            pls.times.insert(playlist_source_key(&pl.id), ts);
            let link_key = super::sync::meta::playlist_link_key(&pl.id);
            if pl.linked_source.is_some() || old_times.contains_key(&link_key) {
                pls.times.insert(link_key, ts);
            }
            if let Some(link) = &pl.linked_source {
                for (field, key) in link
                    .source_tracks
                    .keys()
                    .map(|k| ("seen", k))
                    .chain(link.track_decisions.keys().map(|k| ("decision", k)))
                {
                    pls.times.insert(
                        super::sync::meta::link_time_key(&pl.id, &link.link_id, field, key),
                        ts,
                    );
                }
            }
            pls.times.insert(playlist_pos_key(&pl.id), ts);
            pls.positions.insert(pl_key.clone(), pl_pos);
            meta.remove_tombstone(&pl_key);

            let mut new_items = HashSet::with_capacity(pl.items.len());
            let item_positions = generate_initial_positions(pl.items.len());
            for (entry, item_pos) in pl.items.iter().zip(item_positions) {
                let entry_key = entry.key();
                let item_key = playlist_item_key(&pl.id, &entry_key);
                pls.times.insert(item_key.clone(), ts);
                pls.times
                    .insert(playlist_item_pos_key(&pl.id, &entry_key), ts);
                pls.positions.insert(item_key.clone(), item_pos);
                meta.remove_tombstone(&item_key);
                new_items.insert(item_key);
            }
            if let Some(old_items) = old_playlists.get(&pl.id) {
                for old_item in old_items {
                    if !new_items.contains(old_item) {
                        meta.record_tombstone(old_item.clone(), ts);
                    }
                }
            }
        }
        for old_pid in old_playlists.keys() {
            if !new_pl_ids.contains(old_pid) {
                meta.record_tombstone(playlist_key(old_pid), ts);
            }
        }
        let mut encoded = serde_json::to_string_pretty(&pls)
            .map_err(|error| format!("无法编码歌单资料库：{error}"))?;
        encoded.push('\n');
        *bytes = encoded.into_bytes();
        validate_backup_json(PLAYLISTS_FILE, bytes)?;
    }

    let mut meta_json = serde_json::to_string_pretty(&meta)
        .map_err(|error| format!("无法编码同步元数据：{error}"))?;
    meta_json.push('\n');
    Ok(Some(meta_json.into_bytes()))
}

fn import_files_at(
    guard: &crate::storage::StorageGuard,
    root: &Path,
    mut files: Vec<(String, Vec<u8>)>,
    skipped: usize,
    commit: impl FnOnce(
        &crate::storage::StorageGuard,
        &Path,
        &[(String, Vec<u8>)],
    ) -> Result<(), String>,
) -> Result<(usize, usize), String> {
    let imported_count = files.len();
    for (name, _) in &files {
        match fs::symlink_metadata(root.join(name)) {
            Ok(metadata) if !metadata.file_type().is_file() => {
                return Err(format!("现有路径 {name} 不是普通文件。"));
            }
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("无法检查现有文件 {name}：{error}"));
            }
            _ => {}
        }
    }
    fs::create_dir_all(root)
        .map_err(|error| format!("无法创建数据目录 {}：{error}", root.display()))?;
    for (name, bytes) in &files {
        if matches!(
            name.as_str(),
            FAVORITES_FILE | PLAYLISTS_FILE | PLAYBACK_STATE_FILE
        ) && serde_json::from_slice::<serde_json::Value>(bytes)
            .ok()
            .and_then(|value| value.get("version").and_then(serde_json::Value::as_u64))
            == Some(2)
        {
            super::entries::backup_before_v2(guard, &root.join(name))?;
        }
    }
    let sync_meta = prepare_sync_import(guard, root, &mut files)?;
    let library_updated = sync_meta.is_some();
    if let Some(meta_bytes) = sync_meta {
        files.push((SYNC_META_FILE.to_owned(), meta_bytes));
    }
    commit(guard, root, &files)?;
    if library_updated {
        notify_library_dirty();
    }
    Ok((imported_count, skipped))
}

#[cfg(test)]
mod backup_tests {
    use super::super::sync::bundle::REMOTE_SYNC_FILE;
    use super::super::sync::config::SYNC_CONFIG_FILE;
    use super::super::sync::meta::validate_ts_ms;
    use super::super::PLAYBACK_PROGRESS_FILE;
    use super::*;
    use std::collections::BTreeMap;
    use std::io::{Cursor, Error};
    use std::path::PathBuf;

    fn temp_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("bili-backup-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        root
    }

    fn backup(entries: &[(&str, &[u8])]) -> Cursor<Vec<u8>> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap()
    }

    fn declared_json_files(source: &str) -> Vec<&str> {
        let mut names = Vec::new();
        for (position, _) in source.match_indices("const") {
            if position > 0 && source.as_bytes()[position - 1].is_ascii_alphanumeric() {
                continue;
            }
            let tail = &source[position + 5..];
            if !tail.starts_with(char::is_whitespace) {
                continue;
            }
            let tail = tail.trim_start();
            let end = tail
                .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                .unwrap_or(tail.len());
            if !tail[..end].ends_with("_FILE") {
                continue;
            }
            let mut rest = &tail[end..];
            let mut valid = true;
            for token in [":", "&", "str", "=", "\""] {
                if let Some(next) = rest.trim_start().strip_prefix(token) {
                    rest = next;
                } else {
                    valid = false;
                    break;
                }
            }
            if valid {
                if let Some(end) = rest.find('"') {
                    let name = &rest[..end];
                    if name.ends_with(".json") {
                        names.push(name);
                    }
                }
            }
        }
        names
    }

    #[test]
    fn export_invalid_history_keeps_restorable_zip() {
        let root = temp_root();
        let path = root.join("backup.zip");
        fs::write(root.join(PLAY_HISTORY_FILE), imported_history()).unwrap();
        export_to_path(&root, &path).unwrap();
        read_import_files(File::open(&path).unwrap()).unwrap();
        fs::write(root.join(PLAY_HISTORY_FILE), b"{").unwrap();
        let failed = export_to_path(&root, &path).is_err();
        let usable = read_import_files(File::open(&path).unwrap()).is_ok();
        fs::remove_dir_all(root).unwrap();
        assert_eq!((failed, usable), (true, true));
    }

    #[cfg(windows)]
    #[test]
    fn committed_import_reports_success_when_manifest_is_busy() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = temp_root();
        let old = br#"{"version":1,"items":[]}"#;
        fs::write(root.join(PLAY_HISTORY_FILE), old).unwrap();
        let history = imported_history();
        let mut held = None;
        let result = import_data_at(
            &root,
            backup(&[(PLAY_HISTORY_FILE, &history)]),
            |guard, target, bytes| {
                if held.is_none() {
                    held = Some(
                        File::options()
                            .read(true)
                            .share_mode(1)
                            .open(root.join(crate::storage::STAGED_MANIFEST_FILE))?,
                    );
                }
                crate::storage::write_bytes_atomic(guard, target, bytes)
            },
        );
        drop(held);
        let mut restored: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(PLAY_HISTORY_FILE)).unwrap()).unwrap();
        check_restore_time(&mut restored);
        assert_eq!(
            restored,
            serde_json::from_slice::<serde_json::Value>(&history).unwrap()
        );
        fs::remove_dir_all(root).unwrap();
        assert!(result.is_ok(), "{result:?}");
    }

    #[test]
    fn imported_history_survives_sync_after_local_delete() {
        use super::super::sync::merge::{merge, SyncState};
        let root = temp_root();
        let path = root.join(PLAY_HISTORY_FILE);
        let mut history: super::super::history::PlayHistoryFile =
            serde_json::from_slice(&imported_history()).unwrap();
        history.items[0].last_played_at = "1700000000000".into();
        let bytes = serde_json::to_vec(&history).unwrap();
        fs::write(&path, &bytes).unwrap();
        super::super::history::delete_play_history_at(
            &crate::storage::lock_storage().unwrap(),
            &path,
            &[history.items[0].bvid.clone()],
        )
        .unwrap();
        import_data_at(
            &root,
            backup(&[(PLAY_HISTORY_FILE, &bytes)]),
            crate::storage::write_bytes_atomic,
        )
        .unwrap();
        let mut local = SyncState::default();
        local.snapshot.history = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        local.tombstones = read_sync_meta_at(
            &crate::storage::lock_storage().unwrap(),
            &root.join(SYNC_META_FILE),
        )
        .unwrap()
        .tombstones;
        fs::remove_dir_all(root).unwrap();
        assert_eq!(local.snapshot.history.items.len(), 1);
        assert_eq!(
            merge(&local, &SyncState::default())
                .snapshot
                .history
                .items
                .len(),
            1
        );
    }

    #[test]
    fn every_declared_json_file_has_an_explicit_backup_decision() {
        // Ratchet guard (棘轮守卫), not a complete Rust AST analysis.
        // Visibility prefixes are irrelevant; whitespace/newlines around tokens are accepted.
        for declaration in [
            "const X_FILE: &str = \"index.json\";",
            "pub const X_FILE : & str = \"index.json\";",
            "pub(crate) const\nX_FILE\n:\n&str\n=\n\"index.json\";",
        ] {
            assert_eq!(declared_json_files(declaration), ["index.json"]);
        }
        let excluded = [
            "index.json",   // Audio cache index lives in cache/audio/, not the backed-up root.
            SYNC_META_FILE, // Sync tombstones and hybrid clock are device-local runtime state, excluded from backup ZIP.
            SYNC_CONFIG_FILE,
            REMOTE_SYNC_FILE,
            PLAYBACK_PROGRESS_FILE,
        ];
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut directories = vec![root.clone()];
        let mut seen = HashSet::new();
        while let Some(directory) = directories.pop() {
            for entry in fs::read_dir(directory).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    directories.push(path);
                } else if path.extension().is_some_and(|extension| extension == "rs") {
                    let source = fs::read_to_string(&path).unwrap();
                    for name in declared_json_files(&source) {
                        assert!(
                            BACKUP_JSON_FILES.contains(&name) || excluded.contains(&name),
                            "{}: {name} has no explicit backup decision",
                            path.display()
                        );
                        seen.insert(name.to_owned());
                    }
                }
            }
        }
        for name in BACKUP_JSON_FILES.iter().chain(excluded.iter()) {
            assert!(
                seen.contains(*name),
                "{name} is no longer declared; review the decision list"
            );
        }
    }

    #[test]
    fn music_credits_survive_backup_alongside_legacy_tracks() {
        let source = temp_root();
        let target = temp_root();
        let credits = serde_json::json!({"title":"歌名","artist":"歌手"});
        let mut legacy = serde_json::json!({"bvid":"BV1GF4X6MEb1","title":"视频标题","uploader":"字幕组",
            "thumbnailUrl":"","durationSeconds":200,"addedAt":"123","musicMetadata":credits});
        let mut current = legacy.clone();
        legacy.as_object_mut().unwrap().remove("musicMetadata");
        current["bvid"] = serde_json::json!("BV1GF4X6MEb2");
        let data = serde_json::json!({"version":1,"items":[legacy,current]});
        fs::write(
            source.join(FAVORITES_FILE),
            serde_json::to_vec(&data).unwrap(),
        )
        .unwrap();
        let archive = export_data_at(&source, Cursor::new(Vec::new())).unwrap();
        import_data_at(&target, archive, crate::storage::write_bytes_atomic).unwrap();
        let restored: serde_json::Value =
            serde_json::from_slice(&fs::read(target.join(FAVORITES_FILE)).unwrap()).unwrap();
        assert_eq!(restored["items"], data["items"]);
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(target).unwrap();
    }

    #[test]
    fn automatic_timing_survives_backup_and_legacy_bindings_replace_it() {
        let source = temp_root();
        let target = temp_root();
        let bindings = "lyrics-bindings.json";
        let offsets = "lyrics-offsets.json";
        let mut data = serde_json::json!({
            "version":1,
            "bindings":{"BV0000000001:2":{"song_id":"1","song_name":"歌曲","singer":"歌手",
                "source":"auto","confidence":1.0,"checked_at":123}},
            "automatic":{"BV0000000001:2":{"recording":"originalSong","timeScale":1.04,
                "versionTags":["cover"],"evidence":["title"]}}
        });
        fs::write(source.join(bindings), serde_json::to_vec(&data).unwrap()).unwrap();
        fs::write(
            source.join(offsets),
            br#"{"version":1,"offsets":{"BV0000000001:2":-140}}"#,
        )
        .unwrap();
        let archive = export_data_at(&source, Cursor::new(Vec::new())).unwrap();
        import_data_at(&target, archive, crate::storage::write_bytes_atomic).unwrap();
        for file in [bindings, offsets] {
            assert_eq!(
                fs::read(target.join(file)).unwrap(),
                fs::read(source.join(file)).unwrap()
            );
        }
        data["automatic"]["BV0000000001:2"]["timeScale"] = serde_json::json!(0);
        assert_invalid_import_unchanged(bindings, &serde_json::to_vec(&data).unwrap());
        data.as_object_mut().unwrap().remove("automatic");
        data["bindings"]["BV0000000001:2"]["source"] = serde_json::json!("manual");
        let old = serde_json::to_vec(&data).unwrap();
        import_data_at(
            &target,
            backup(&[(bindings, &old)]),
            crate::storage::write_bytes_atomic,
        )
        .unwrap();
        assert_eq!(fs::read(target.join(bindings)).unwrap(), old);
        assert_eq!(
            fs::read(target.join(offsets)).unwrap(),
            fs::read(source.join(offsets)).unwrap()
        );
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(target).unwrap();
    }

    fn check_restore_time(value: &mut serde_json::Value) {
        let times = value.as_object_mut().unwrap().remove("times").unwrap();
        assert_eq!(times.as_object().unwrap().len(), 1);
        assert!(times["hist/video:bv1gf4x6meb1"]
            .as_u64()
            .and_then(validate_ts_ms)
            .is_some());
    }

    #[test]
    fn every_backup_json_file_round_trips() {
        let source = temp_root();
        let target = temp_root();
        let mut expected = BTreeMap::new();
        let track = serde_json::json!({"bvid": "BV1GF4X6MEb1", "title": "备份测试歌曲",
            "uploader": "测试作者", "thumbnailUrl": "https://example.test/cover.jpg",
            "durationSeconds": 123, "addedAt": "123"});
        for &name in BACKUP_JSON_FILES {
            let value = match name {
                "favorites.json" => serde_json::json!({"version": 1, "items": [track.clone()]}),
                "search-history.json" => {
                    serde_json::json!({"version": 1, "items": [{"keyword": "音乐", "searchedAt": "123", "count": 2}]})
                }
                "play-history.json" => {
                    serde_json::json!({"version": 1, "items": [{"bvid": "BV1GF4X6MEb1", "title": "备份测试歌曲", "uploader": "测试作者", "thumbnailUrl": "https://example.test/cover.jpg", "durationSeconds": 123, "lastPlayedAt": "123", "count": 2}]})
                }
                "unavailable-tracks.json" => {
                    serde_json::json!({"version": 1, "items": [{"bvid": "BV1GF4X6MEb1", "reason": "测试原因", "markedAt": 123}]})
                }
                "loudness.json" => {
                    serde_json::json!({"version": 1, "items": [{"key": "BV1GF4X6MEb1:123", "lufs": -12.0, "measuredAt": 123}]})
                }
                "playlists.json" => {
                    serde_json::json!({"version": 1, "playlists": [{"id": "test-list", "name": "测试歌单", "createdAt": "123", "items": [track.clone()]}]})
                }
                "playback-state.json" => {
                    serde_json::json!({"version": 1, "queue": [track.clone()], "currentIndex": 0,
                    "positionSeconds": 12.5, "page": null, "cid": null, "savedAt": 123})
                }
                "disabled-pages.json" => {
                    serde_json::json!({"version": 1, "videos": {"BV1GF4X6MEb1": [123]}})
                }
                "shortcuts.json" => serde_json::json!({"version": 1, "bindings": {
                    "previous": null, "playPause": "Ctrl+P", "next": null, "volumeUp": null, "volumeDown": null}}),
                "ai-config.json" => {
                    serde_json::json!({"version": 1, "api_format": "openai-chat-completions",
                    "base_url": "https://example.test", "model": "test-model", "api_key": "secret"})
                }
                "recommendations.json" => {
                    serde_json::json!({"version": 1, "items": [{"bvid": "BV1GF4X6MEb1", "title": "备份测试歌曲", "uploader": "测试作者", "thumbnailUrl": "https://example.test/cover.jpg", "durationSeconds": 123, "playCount": 42, "pubdate": 123}], "generated_at": 123})
                }
                "lyrics-offsets.json" => {
                    serde_json::json!({"version": 1, "offsets": {"BV1GF4X6MEb1:123": 250}})
                }
                "lyrics-bindings.json" => {
                    serde_json::json!({"version": 1, "bindings": {"BV1GF4X6MEb1:123": {"song_id": "123", "song_name": "测试歌曲", "singer": "测试作者", "source": "manual", "confidence": 1.0, "checked_at": 123}}})
                }
                "video-pages-cache.json" => {
                    serde_json::json!({"version": 1, "entries": {"BV1GF4X6MEb1": {"videos": 1, "pages": [{"cid": 123, "page": 1, "part": "测试分P", "duration": 123}], "cached_at": 123}}})
                }
                other => panic!("add representative backup content for {other}"),
            };
            fs::write(source.join(name), serde_json::to_vec(&value).unwrap()).unwrap();
            expected.insert(name, value);
        }
        let archive = export_data_at(&source, Cursor::new(Vec::new())).unwrap();
        assert_eq!(
            import_data_at(&target, archive, |_guard, path, bytes| fs::write(
                path, bytes
            ))
            .unwrap(),
            (BACKUP_JSON_FILES.len(), 0)
        );
        expected.get_mut(AI_CONFIG_FILE).unwrap()["api_key"] = serde_json::json!("");
        for (name, mut value) in expected {
            let mut restored: serde_json::Value =
                serde_json::from_slice(&fs::read(target.join(name)).unwrap()).unwrap();
            if name == FAVORITES_FILE || name == PLAYLISTS_FILE {
                assert!(restored["times"].as_object().is_some_and(|t| !t.is_empty()));
                assert!(restored["positions"]
                    .as_object()
                    .is_some_and(|p| !p.is_empty()));
                restored.as_object_mut().unwrap().remove("times");
                restored.as_object_mut().unwrap().remove("positions");
                value.as_object_mut().unwrap().remove("times");
                value.as_object_mut().unwrap().remove("positions");
            }
            if name == PLAY_HISTORY_FILE {
                check_restore_time(&mut restored);
            }
            assert_eq!(restored, value, "{name}");
        }
        assert!(target.join(SYNC_META_FILE).is_file());
        assert_eq!(
            fs::read_dir(&target).unwrap().count(),
            BACKUP_JSON_FILES.len() + 1
        );
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(target).unwrap();
    }

    #[test]
    fn export_excludes_real_ai_writer_residuals_and_all_secret_bytes() {
        let root = temp_root();
        let target = root.join(AI_CONFIG_FILE);
        let secret = "sk-backup-residual-test-secret";
        let config = serde_json::json!({"version": 1, "base_url":"https://example.test","api_key": secret, "model": "test"});
        fs::write(&target, serde_json::to_vec(&config).unwrap()).unwrap();
        let tmp = crate::library::atomic_temp_path(&target);
        let bak = root.join("ai-config.json.bak-1-2");
        let legacy_backup = root.join("ai-config.json.backup");
        for path in [&tmp, &bak, &legacy_backup] {
            fs::write(path, secret).unwrap();
        }
        let output = export_data_at(&root, Cursor::new(Vec::new())).unwrap();
        let mut archive = zip::ZipArchive::new(output).unwrap();
        for path in [&tmp, &bak, &legacy_backup] {
            assert!(archive
                .by_name(path.file_name().unwrap().to_str().unwrap())
                .is_err());
        }
        let exported: serde_json::Value =
            serde_json::from_reader(archive.by_name(AI_CONFIG_FILE).unwrap()).unwrap();
        assert!(exported.get("api_key").is_none());
        for index in 0..archive.len() {
            let mut contents = Vec::new();
            archive
                .by_index(index)
                .unwrap()
                .read_to_end(&mut contents)
                .unwrap();
            assert!(!contents
                .windows(secret.len())
                .any(|bytes| bytes == secret.as_bytes()));
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_export_keeps_the_previous_backup_file() {
        let root = temp_root();
        let output = temp_root();
        let zip = output.join("bili-music-backup.zip");
        fs::write(root.join(FAVORITES_FILE), br#"{"version":1,"items":[]}"#).unwrap();
        export_to_path(&root, &zip).unwrap();
        let previous = fs::read(&zip).unwrap();
        fs::write(root.join(AI_CONFIG_FILE), b"{ broken").unwrap();
        assert!(export_to_path(&root, &zip).is_err());
        assert_eq!(fs::read(&zip).unwrap(), previous);
        fs::remove_file(root.join(AI_CONFIG_FILE)).unwrap();
        export_to_path(&root, &zip).unwrap();
        assert_eq!(fs::read_dir(&output).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(output).unwrap();
    }

    #[test]
    fn export_contains_only_files_that_import_accepts() {
        let root = temp_root();
        for name in [
            FAVORITES_FILE,
            "background.png",
            "favorites.json.bak-1-2",
            "playback-state.v1.bak.json",
            "home_feed.json",
            "search_state.json",
        ] {
            fs::write(root.join(name), br#"{"version":1,"items":[]}"#).unwrap();
        }
        let output = export_data_at(&root, Cursor::new(Vec::new())).unwrap();
        let archive = zip::ZipArchive::new(output).unwrap();
        let names: HashSet<_> = archive.file_names().collect();
        assert_eq!(names, HashSet::from([FAVORITES_FILE, "background.png"]));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn export_excludes_playback_progress_and_damage_backup() {
        let root = temp_root();
        fs::write(root.join(PLAYBACK_PROGRESS_FILE), b"private progress").unwrap();
        fs::write(
            root.join("playback-progress.json.corrupt-test.backup"),
            b"damaged progress",
        )
        .unwrap();
        let output = export_data_at(&root, Cursor::new(Vec::new())).unwrap();
        assert!(zip::ZipArchive::new(output).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn export_ai_config_removes_key_and_keeps_other_fields() {
        let root = temp_root();
        fs::write(
            root.join(AI_CONFIG_FILE),
            br#"{"version":1,"base_url":"https://example.test","model":"m","api_key":"secret"}"#,
        )
        .unwrap();
        fs::write(root.join(FAVORITES_FILE), br#"{"version":1,"items":[]}"#).unwrap();
        fs::write(root.join("ai-config.json.bak-stale"), b"secret").unwrap();
        let output = export_data_at(&root, Cursor::new(Vec::new())).unwrap();
        let mut archive = zip::ZipArchive::new(output).unwrap();
        let config: serde_json::Value =
            serde_json::from_reader(archive.by_name(AI_CONFIG_FILE).unwrap()).unwrap();
        assert_eq!(config["model"], "m");
        assert_eq!(config["base_url"], "https://example.test");
        assert!(config.get("api_key").is_none());
        assert!(archive.by_name("ai-config.json.bak-stale").is_err());
        let mut favorites = String::new();
        archive
            .by_name(FAVORITES_FILE)
            .unwrap()
            .read_to_string(&mut favorites)
            .unwrap();
        assert_eq!(favorites, r#"{"version":1,"items":[]}"#);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_legacy_selection_field_keeps_other_settings() {
        let root = temp_root();
        let zip = backup(&[(
            SHORTCUTS_FILE,
            br#"{"version":1,"\u006d\u0061\u0073\u0063\u006f\u0074":"nuomi","bindings":{"previous":"Ctrl+Left","playPause":"Ctrl+P","next":null,"volumeUp":null,"volumeDown":null}}"#,
        )]);
        assert_eq!(
            import_data_at(&root, zip, crate::storage::write_bytes_atomic).unwrap(),
            (1, 0)
        );
        let settings: super::super::shortcut_config::Shortcuts =
            serde_json::from_slice(&fs::read(root.join(SHORTCUTS_FILE)).unwrap()).unwrap();
        assert_eq!(settings.bindings.previous.as_deref(), Some("Ctrl+Left"));
        assert_eq!(settings.bindings.play_pause.as_deref(), Some("Ctrl+P"));
        assert_eq!(
            serde_json::to_value(settings).unwrap(),
            serde_json::json!({"version": 1, "bindings": {
                "previous": "Ctrl+Left", "playPause": "Ctrl+P", "next": null,
                "volumeUp": null, "volumeDown": null
            }})
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_skips_unknown_entries_and_counts_them() {
        let root = temp_root();
        let zip = backup(&[
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
            ("surprise.json", b"{}"),
            ("nested/playlists.json", b"{}"),
            ("background.png", b"image"),
        ]);
        assert_eq!(
            import_data_at(&root, zip, |_guard, path, bytes| fs::write(path, bytes)).unwrap(),
            (2, 2)
        );
        let restored: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(FAVORITES_FILE)).unwrap()).unwrap();
        assert_eq!(restored["version"], 1);
        assert_eq!(restored["items"], serde_json::json!([]));
        assert!(restored.get("times").is_none());
        assert!(!root.join("surprise.json").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_json_rejects_entire_backup_before_writing() {
        let root = temp_root();
        fs::write(root.join(FAVORITES_FILE), b"old").unwrap();
        let zip = backup(&[
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
            (PLAYLISTS_FILE, b"invalid"),
        ]);
        assert!(
            import_data_at(&root, zip, |_guard, path, bytes| fs::write(path, bytes))
                .unwrap_err()
                .contains("JSON 格式损坏")
        );
        assert_eq!(fs::read(root.join(FAVORITES_FILE)).unwrap(), b"old");
        assert!(!root.join(PLAYLISTS_FILE).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_second_write_restores_overwritten_files() {
        let root = temp_root();
        fs::write(root.join(FAVORITES_FILE), b"old-favorites").unwrap();
        fs::write(root.join(PLAYLISTS_FILE), b"old-playlists").unwrap();
        let zip = backup(&[
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
            (PLAYLISTS_FILE, br#"{"version":1,"playlists":[]}"#),
        ]);
        let mut writes = 0;
        let error = import_data_at(&root, zip, |_guard, path, bytes| {
            writes += 1;
            if writes == 2 {
                fs::write(path, b"partial")?;
                return Err(Error::other("injected failure"));
            }
            fs::write(path, bytes)
        })
        .unwrap_err();
        assert!(error.contains("已回滚"));
        assert_eq!(
            fs::read(root.join(FAVORITES_FILE)).unwrap(),
            b"old-favorites"
        );
        assert_eq!(
            fs::read(root.join(PLAYLISTS_FILE)).unwrap(),
            b"old-playlists"
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_rollback_reports_files_snapshot_and_original_error() {
        let root = temp_root();
        fs::write(root.join(FAVORITES_FILE), b"old-favorites").unwrap();
        fs::write(root.join(PLAYLISTS_FILE), b"old-playlists").unwrap();
        let zip = backup(&[
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
            (PLAYLISTS_FILE, br#"{"version":1,"playlists":[]}"#),
        ]);
        let mut writes = 0;
        let error = import_data_at(&root, zip, |_guard, path, bytes| {
            writes += 1;
            if writes == 2 {
                crate::storage::after_read(|file| {
                    if !file
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("favorites.json.stage-tmp-")
                    {
                        return false;
                    }
                    fs::rename(file, file.with_file_name("held")).unwrap();
                    true
                });
                return Err(Error::other("injected write failure"));
            }
            fs::write(path, bytes)
        })
        .unwrap_err();
        assert!(error.starts_with("回滚未完成（快照保留在 "));
        let snapshot = root.join(".staged-rollback");
        assert!(snapshot.is_dir());
        assert!(error.contains(&snapshot.display().to_string()));
        assert!(error.contains("favorites.json:"));
        assert!(error.contains("原错误：injected write failure"));
        let partial_fav: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(FAVORITES_FILE)).unwrap()).unwrap();
        assert_eq!(partial_fav["version"], 1);
        assert_eq!(partial_fav["items"], serde_json::json!([]));
        assert_eq!(
            fs::read(root.join(PLAYLISTS_FILE)).unwrap(),
            b"old-playlists"
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn old_backup_keeps_its_ai_key() {
        let root = temp_root();
        fs::write(
            root.join(AI_CONFIG_FILE),
            br#"{"version":1,"base_url":"https://local.test","model":"local","api_key":"local"}"#,
        )
        .unwrap();
        let zip = backup(&[(AI_CONFIG_FILE, br#"{"version":1,"base_url":"https://backup.test","model":"backup","api_key":"old-backup"}"#)]);
        assert_eq!(
            import_data_at(&root, zip, |_guard, path, bytes| fs::write(path, bytes)).unwrap(),
            (1, 0)
        );
        let config: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(AI_CONFIG_FILE)).unwrap()).unwrap();
        assert_eq!(config["api_key"], "old-backup");
        assert_eq!(config["model"], "backup");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn new_backup_preserves_local_ai_key() {
        let root = temp_root();
        fs::write(
            root.join(AI_CONFIG_FILE),
            br#"{"version":1,"base_url":"https://local.test","model":"local","api_key":"local"}"#,
        )
        .unwrap();
        let zip = backup(&[(
            AI_CONFIG_FILE,
            br#"{"version":1,"base_url":"https://backup.test","model":"new"}"#,
        )]);
        assert_eq!(
            import_data_at(&root, zip, |_guard, path, bytes| fs::write(path, bytes)).unwrap(),
            (1, 0)
        );
        let config: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(AI_CONFIG_FILE)).unwrap()).unwrap();
        assert_eq!(config["api_key"], "local");
        assert_eq!(config["model"], "new");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn disabled_pages_are_importable_from_backup() {
        assert!(super::BACKUP_JSON_FILES.contains(&super::DISABLED_PAGES_FILE));
    }
    fn concurrent_writer(
        root: PathBuf,
        operation: impl FnOnce() -> Result<(), String> + Send + 'static,
    ) -> (
        std::thread::JoinHandle<Result<(), String>>,
        std::sync::mpsc::Receiver<()>,
        std::sync::mpsc::Receiver<()>,
    ) {
        let (attempt_tx, attempt) = std::sync::mpsc::channel();
        let (done_tx, done) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            crate::storage::set_test_root(root);
            crate::storage::before_lock(move || attempt_tx.send(()).unwrap());
            let result = operation();
            done_tx.send(()).unwrap();
            result
        });
        (thread, attempt, done)
    }

    fn new_play() -> super::super::TrackSnapshotInput {
        super::super::TrackSnapshotInput {
            bvid: "BV1rW4y1Q7o7".into(),
            title: "new".into(),
            uploader: "u".into(),
            music_metadata: None,
            thumbnail_url: String::new(),
            duration_seconds: 1,
        }
    }

    fn imported_history() -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({"version":1,"items":[{
            "bvid":"BV1GF4X6MEb1","title":"imported","uploader":"u",
            "thumbnailUrl":"","durationSeconds":1,"lastPlayedAt":"1","count":1
        }]}))
        .unwrap()
    }

    fn wait_for_blocked_writer(done: &std::sync::mpsc::Receiver<()>) -> bool {
        // Negative assertion: after the writer reaches lock_storage, give it at least
        // 200 ms to report completion. No sleep is used to construct the interleaving.
        matches!(
            done.recv_timeout(std::time::Duration::from_millis(200)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        )
    }

    #[test]
    fn concurrent_lyrics_offsets_preserve_both_keys() {
        let root = temp_root();
        let (read_tx, read_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let first_root = root.clone();
        let first = std::thread::spawn(move || {
            crate::storage::set_test_root(first_root);
            crate::storage::after_read(move |_| {
                read_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                true
            });
            tauri::async_runtime::block_on(crate::lyrics::set_lyrics_offset(
                "BV1GF4X6MEb1".into(),
                1,
                100,
            ))
        });
        read_rx.recv().unwrap();
        let (second, attempted, done) = concurrent_writer(root.clone(), || {
            tauri::async_runtime::block_on(crate::lyrics::set_lyrics_offset(
                "BV1rW4y1Q7o7".into(),
                2,
                200,
            ))
        });
        attempted.recv().unwrap();
        let blocked = wait_for_blocked_writer(&done);
        release_tx.send(()).unwrap();
        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
        let offsets: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("lyrics-offsets.json")).unwrap()).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(offsets["offsets"]["BV1GF4X6MEb1:1"], 100);
        assert_eq!(offsets["offsets"]["BV1rW4y1Q7o7:2"], 200);
        assert!(
            blocked,
            "second offset writer completed while first held storage"
        );
    }

    #[test]
    fn concurrent_import_then_record_play_preserves_import_and_new_record() {
        let root = temp_root();
        fs::write(root.join(PLAY_HISTORY_FILE), br#"{"version":1,"items":[]}"#).unwrap();
        let history = imported_history();
        let zip = backup(&[
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
            (PLAY_HISTORY_FILE, &history),
        ]);
        let (written_tx, written_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let first_root = root.clone();
        let first = std::thread::spawn(move || {
            let mut writes = 0;
            import_data_at(&first_root, zip, |_guard, path, bytes| {
                fs::write(path, bytes)?;
                writes += 1;
                if writes == 1 {
                    written_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                }
                Ok(())
            })
        });
        written_rx.recv().unwrap();
        let (second, attempted, done) = concurrent_writer(root.clone(), || {
            super::super::history::record_play(new_play(), None, None, None)
        });
        attempted.recv().unwrap();
        let blocked = wait_for_blocked_writer(&done);
        release_tx.send(()).unwrap();
        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
        let history: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(PLAY_HISTORY_FILE)).unwrap()).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(history["items"].as_array().unwrap().len(), 2);
        assert_eq!(history["items"][0]["bvid"], "BV1rW4y1Q7o7");
        assert_eq!(history["items"][1]["title"], "imported");
        assert!(blocked, "record_play completed before import finished");
    }

    #[test]
    fn concurrent_failed_import_rolls_back_before_record_play() {
        let root = temp_root();
        fs::write(root.join(PLAY_HISTORY_FILE), br#"{"version":1,"items":[]}"#).unwrap();
        let history = imported_history();
        let zip = backup(&[
            (PLAY_HISTORY_FILE, &history),
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
        ]);
        let (written_tx, written_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let first_root = root.clone();
        let first = std::thread::spawn(move || {
            let mut writes = 0;
            import_data_at(&first_root, zip, |_guard, path, bytes| {
                fs::write(path, bytes)?;
                writes += 1;
                if writes == 1 {
                    written_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                } else {
                    return Err(Error::other("injected concurrent import failure"));
                }
                Ok(())
            })
        });
        written_rx.recv().unwrap();
        let (second, attempted, done) = concurrent_writer(root.clone(), || {
            super::super::history::record_play(new_play(), None, None, None)
        });
        attempted.recv().unwrap();
        let blocked = wait_for_blocked_writer(&done);
        release_tx.send(()).unwrap();
        assert!(first.join().unwrap().unwrap_err().contains("已回滚"));
        second.join().unwrap().unwrap();
        let history: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(PLAY_HISTORY_FILE)).unwrap()).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(history["items"].as_array().unwrap().len(), 1);
        assert_eq!(history["items"][0]["bvid"], "BV1rW4y1Q7o7");
        assert!(blocked, "record_play completed before rollback finished");
    }

    #[test]
    fn concurrent_export_snapshot_precedes_purge_as_one_unit() {
        let root = temp_root();
        let track = serde_json::json!({"bvid":"BV1GF4X6MEb1","title":"old","uploader":"u",
            "thumbnailUrl":"","durationSeconds":1,"addedAt":"1"});
        fs::write(
            root.join(FAVORITES_FILE),
            serde_json::to_vec(&serde_json::json!({"version":1,"items":[track.clone()]})).unwrap(),
        )
        .unwrap();
        fs::write(root.join(PLAYLISTS_FILE), serde_json::to_vec(
            &serde_json::json!({"version":1,"playlists":[{"id":"p","name":"p","createdAt":"1","items":[track]}]})).unwrap()).unwrap();
        fs::write(root.join(UNAVAILABLE_TRACKS_FILE), serde_json::to_vec(
            &serde_json::json!({"version":1,"items":[{"bvid":"BV1GF4X6MEb1","reason":"bad","markedAt":1}]})).unwrap()).unwrap();
        let (read_tx, read_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let first_root = root.clone();
        let first = std::thread::spawn(move || {
            crate::storage::after_read(move |path| {
                let name = path.file_name().unwrap().to_str().unwrap();
                if name != FAVORITES_FILE && name != PLAYLISTS_FILE {
                    return false;
                }
                read_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                true
            });
            export_data_at(&first_root, Cursor::new(Vec::new()))
        });
        read_rx.recv().unwrap();
        let (second, attempted, done) = concurrent_writer(root.clone(), || {
            super::super::unavailable::purge_unavailable_tracks(vec!["BV1GF4X6MEb1".into()])
                .map(|_| ())
        });
        attempted.recv().unwrap();
        let blocked = wait_for_blocked_writer(&done);
        release_tx.send(()).unwrap();
        let zip = first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(zip.into_inner())).unwrap();
        let mut favorites = String::new();
        archive
            .by_name(FAVORITES_FILE)
            .unwrap()
            .read_to_string(&mut favorites)
            .unwrap();
        let mut playlists = String::new();
        archive
            .by_name(PLAYLISTS_FILE)
            .unwrap()
            .read_to_string(&mut playlists)
            .unwrap();
        let favorites: serde_json::Value = serde_json::from_str(&favorites).unwrap();
        let playlists: serde_json::Value = serde_json::from_str(&playlists).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(favorites["items"].as_array().unwrap().len(), 1);
        assert_eq!(
            playlists["playlists"][0]["items"].as_array().unwrap().len(),
            1
        );
        assert!(
            blocked,
            "purge completed while the export snapshot was being read"
        );
    }
    fn minimal_backup_json(name: &str) -> serde_json::Value {
        match name {
            FAVORITES_FILE
            | SEARCH_HISTORY_FILE
            | PLAY_HISTORY_FILE
            | UNAVAILABLE_TRACKS_FILE
            | "loudness.json" => serde_json::json!({"version":1,"items":[]}),
            PLAYLISTS_FILE => serde_json::json!({"version":1,"playlists":[]}),
            PLAYBACK_STATE_FILE => serde_json::json!({"version":1,"queue":[],
                "currentIndex":0,"positionSeconds":0.0,"page":null,"cid":null,"savedAt":0}),
            DISABLED_PAGES_FILE => serde_json::json!({"version":1,"videos":{}}),
            SHORTCUTS_FILE => serde_json::json!({"version":1,"bindings":{}}),
            AI_CONFIG_FILE => serde_json::json!({"version":1,"base_url":"https://example.test",
                "model":"m","api_key":"backup-key"}),
            "recommendations.json" => serde_json::json!({"version":1,"items":[],"generated_at":0}),
            "lyrics-offsets.json" => serde_json::json!({"version":1,"offsets":{}}),
            "lyrics-bindings.json" => serde_json::json!({"version":1,"bindings":{}}),
            "video-pages-cache.json" => serde_json::json!({"version":1,"entries":{}}),
            _ => panic!("add a valid minimal fixture for {name}"),
        }
    }

    fn disk_snapshot(root: &Path) -> BTreeMap<String, Vec<u8>> {
        fs::read_dir(root)
            .unwrap()
            .map(|entry| {
                let path = entry.unwrap().path();
                assert!(
                    path.is_file(),
                    "unexpected disk mutation: {}",
                    path.display()
                );
                (
                    path.file_name().unwrap().to_str().unwrap().to_owned(),
                    fs::read(path).unwrap(),
                )
            })
            .collect()
    }

    fn assert_invalid_import_unchanged(name: &str, bytes: &[u8]) {
        let root = temp_root();
        fs::write(root.join("keep.json"), b"keep").unwrap();
        let before = disk_snapshot(&root);
        let good_name = if name == FAVORITES_FILE {
            PLAYLISTS_FILE
        } else {
            FAVORITES_FILE
        };
        let good = serde_json::to_vec(&minimal_backup_json(good_name)).unwrap();
        let zip = backup(&[(good_name, &good), (name, bytes)]);
        let mut writes = 0;
        let error = import_data_at(&root, zip, |guard, path, bytes| {
            writes += 1;
            crate::storage::write_bytes_atomic(guard, path, bytes)
        })
        .unwrap_err();
        assert_eq!(writes, 0, "{name}");
        assert_eq!(disk_snapshot(&root), before, "{name}");
        fs::remove_dir_all(root).unwrap();
        assert_eq!(error, format!("备份条目 {name} 的数据结构或版本无效。"));
    }

    #[test]
    fn android_import_preflights_background_and_leaves_service_state_alone() {
        let root = temp_root();
        fs::write(root.join("background.img"), b"original").unwrap();
        fs::write(root.join("playback-service.json"), b"queue").unwrap();
        fs::write(root.join(FAVORITES_FILE), br#"{"version":1,"items":[]}"#).unwrap();
        let before = disk_snapshot(&root);
        let empty = backup(&[("playback-service.json", b"ignored")]);
        assert!(import_android_data_at(&root, empty).is_err());
        let corrupt = backup(&[
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
            ("background.jpg", b"not a jpeg"),
        ]);
        assert!(import_android_data_at(&root, corrupt).is_err());
        assert_eq!(disk_snapshot(&root), before);

        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(1, 1)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let state = serde_json::to_vec(&minimal_backup_json(PLAYBACK_STATE_FILE)).unwrap();
        let valid = backup(&[
            ("background.png", png.get_ref()),
            (PLAYBACK_STATE_FILE, &state),
            ("playback-service.json", b"ignored"),
        ]);
        let result = serde_json::to_value(import_android_data_at(&root, valid).unwrap()).unwrap();
        assert_eq!(
            result["backgroundPath"],
            root.join("background.img").to_string_lossy().as_ref()
        );
        assert_eq!(
            result["message"],
            "导入了 1 个文件，跳过了 2 个不适用的条目。"
        );
        assert_eq!(
            fs::read(root.join("background.img")).unwrap(),
            png.into_inner()
        );
        assert_eq!(
            fs::read(root.join("playback-service.json")).unwrap(),
            b"queue"
        );
        assert!(!root.join(PLAYBACK_STATE_FILE).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_rejects_wrong_structure_for_every_whitelisted_json_without_writing() {
        for &name in BACKUP_JSON_FILES {
            assert_invalid_import_unchanged(name, b"{}");
        }
    }

    #[test]
    fn import_rejects_unknown_versions_for_every_whitelisted_json_without_writing() {
        for &name in BACKUP_JSON_FILES {
            let mut value = minimal_backup_json(name);
            value["version"] = serde_json::json!(999);
            assert_invalid_import_unchanged(name, &serde_json::to_vec(&value).unwrap());
        }
    }

    #[test]
    fn import_rejects_ai_config_missing_required_fields_without_writing() {
        for field in ["version", "base_url", "model"] {
            let mut value = minimal_backup_json(AI_CONFIG_FILE);
            value.as_object_mut().unwrap().remove(field);
            assert_invalid_import_unchanged(AI_CONFIG_FILE, &serde_json::to_vec(&value).unwrap());
        }
    }

    #[test]
    fn import_ai_key_completion_failure_changes_no_files() {
        let root = temp_root();
        fs::write(
            root.join(AI_CONFIG_FILE),
            serde_json::to_vec(&minimal_backup_json(AI_CONFIG_FILE)).unwrap(),
        )
        .unwrap();
        fs::write(root.join(FAVORITES_FILE), b"old-favorites").unwrap();
        let before = disk_snapshot(&root);
        let zip = backup(&[
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
            (
                AI_CONFIG_FILE,
                br#"{"version":1,"base_url":"https://example.test","model":42}"#,
            ),
        ]);
        let mut writes = 0;
        let error = import_data_at(&root, zip, |guard, path, bytes| {
            writes += 1;
            crate::storage::write_bytes_atomic(guard, path, bytes)
        })
        .unwrap_err();
        assert_eq!(writes, 0);
        assert_eq!(disk_snapshot(&root), before);
        fs::remove_dir_all(root).unwrap();
        assert_eq!(error, "备份条目 ai-config.json 的数据结构或版本无效。");
    }

    #[test]
    fn import_preserves_original_bytes_for_every_complete_json_and_background() {
        let root = temp_root();
        let files: Vec<_> = BACKUP_JSON_FILES
            .iter()
            .map(|&name| {
                let mut value = minimal_backup_json(name);
                value["unknown_preserved_field"] = serde_json::json!("kept");
                let bytes = format!(
                    " 
{}

",
                    serde_json::to_string_pretty(&value).unwrap()
                )
                .into_bytes();
                (name, bytes)
            })
            .collect();
        let mut entries: Vec<_> = files
            .iter()
            .map(|(name, bytes)| (*name, bytes.as_slice()))
            .collect();
        entries.push(("background.png", b"not decoded in this batch"));
        let zip = backup(&entries);
        assert_eq!(
            import_data_at(&root, zip, crate::storage::write_bytes_atomic).unwrap(),
            (BACKUP_JSON_FILES.len() + 1, 0)
        );
        for (name, bytes) in files {
            if name == FAVORITES_FILE || name == PLAYLISTS_FILE {
                let restored: serde_json::Value =
                    serde_json::from_slice(&fs::read(root.join(name)).unwrap()).unwrap();
                assert_eq!(restored["version"], 1, "{name}");
            } else {
                assert_eq!(fs::read(root.join(name)).unwrap(), bytes, "{name}");
            }
        }
        assert_eq!(
            fs::read(root.join("background.png")).unwrap(),
            b"not decoded in this batch"
        );
        assert_eq!(
            fs::read_dir(&root).unwrap().count(),
            BACKUP_JSON_FILES.len() + 2
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_without_local_ai_config_fills_an_empty_key() {
        let root = temp_root();
        let mut value = minimal_backup_json(AI_CONFIG_FILE);
        value.as_object_mut().unwrap().remove("api_key");
        let bytes = serde_json::to_vec(&value).unwrap();
        let zip = backup(&[(AI_CONFIG_FILE, &bytes)]);
        assert_eq!(
            import_data_at(&root, zip, crate::storage::write_bytes_atomic).unwrap(),
            (1, 0)
        );
        let restored: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(AI_CONFIG_FILE)).unwrap()).unwrap();
        assert_eq!(restored["api_key"], "");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn import_with_damaged_local_ai_config_changes_no_files() {
        let root = temp_root();
        fs::write(root.join(AI_CONFIG_FILE), b"{damaged-local-secret").unwrap();
        let before = disk_snapshot(&root);
        let mut value = minimal_backup_json(AI_CONFIG_FILE);
        value.as_object_mut().unwrap().remove("api_key");
        let bytes = serde_json::to_vec(&value).unwrap();
        let zip = backup(&[
            (FAVORITES_FILE, br#"{"version":1,"items":[]}"#),
            (AI_CONFIG_FILE, &bytes),
        ]);
        let error = import_data_at(&root, zip, crate::storage::write_bytes_atomic).unwrap_err();
        assert!(error.starts_with("本机 AI 配置格式损坏："));
        assert!(!error.contains("damaged-local-secret"));
        assert_eq!(disk_snapshot(&root), before);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn linked_zip_rebuilds_per_key_times_and_preserves_legacy_video_arrays() {
        use super::super::playlists::{Playlist, PlaylistsFile};
        let root = temp_root();
        let pl: Playlist = serde_json::from_str(include_str!(
            "../../../tests/fixtures/contract/playlist-linked.json"
        ))
        .unwrap();
        let mut file = PlaylistsFile::default();
        file.playlists.push(pl.clone());
        file.times.insert("pl/playlist-1/@link".into(), 1);
        let bytes = serde_json::to_vec(&file).unwrap();
        let wire: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(wire["version"], 1);
        let legacy: Vec<super::super::TrackSnapshot> =
            serde_json::from_value(wire["playlists"][0]["items"].clone()).unwrap();
        assert_eq!(legacy[0].bvid, "BV1234567890");
        import_data_at(
            &root,
            backup(&[(PLAYLISTS_FILE, &bytes)]),
            crate::storage::write_bytes_atomic,
        )
        .unwrap();
        let restored: PlaylistsFile =
            serde_json::from_slice(&fs::read(root.join(PLAYLISTS_FILE)).unwrap()).unwrap();
        assert_eq!(restored.playlists[0], pl);
        let at = restored.times["pl/playlist-1"];
        assert!(validate_ts_ms(at).is_some());
        for key in [
            "@link",
            "link/link-1/seen/video:bv1234567890",
            "link/link-1/decision/video:bv0000000001",
        ] {
            assert_eq!(restored.times[&format!("pl/playlist-1/{key}")], at)
        }
        let mut restored = restored;
        restored.playlists[0].linked_source = None;
        let bytes = serde_json::to_vec(&restored).unwrap();
        import_data_at(
            &root,
            backup(&[(PLAYLISTS_FILE, &bytes)]),
            crate::storage::write_bytes_atomic,
        )
        .unwrap();
        let detached: PlaylistsFile =
            serde_json::from_slice(&fs::read(root.join(PLAYLISTS_FILE)).unwrap()).unwrap();
        assert!(detached.times["pl/playlist-1/@link"] > at);
        assert!(!detached.times.keys().any(|k| k.contains("/link/")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn collection_v2_zip_preflight_roundtrip_and_v1_backup_are_atomic() {
        use super::super::entries::{tests::collection, LibraryEntry};
        let root = temp_root();
        let old = br#"{"version":1,"items":[]}"#;
        fs::write(root.join(FAVORITES_FILE), old).unwrap();
        let entry = LibraryEntry::Collection {
            entry_id: "saved-reference".to_owned(),
            collection: collection(),
        };
        let bytes = serde_json::to_vec(&serde_json::json!({"version":2,"items":[entry]})).unwrap();
        let zip = backup(&[(FAVORITES_FILE, &bytes)]);
        import_data_at(&root, zip, crate::storage::write_bytes_atomic).unwrap();
        let restored: super::super::favorites::FavoritesFile =
            serde_json::from_slice(&fs::read(root.join(FAVORITES_FILE)).unwrap()).unwrap();
        assert_eq!(restored.version, 2);
        assert_eq!(restored.items, vec![entry.clone()]);
        assert!(!restored.times.is_empty());
        assert_eq!(fs::read(root.join("favorites.v1.bak.json")).unwrap(), old);
        let exported = export_snapshot(&crate::storage::lock_storage().unwrap(), &root).unwrap();
        assert!(!exported
            .iter()
            .any(|(name, _)| name.ends_with(".v1.bak.json")));
        let mut invalid: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        invalid["items"][0]["snapshot"]["items"] = serde_json::json!([]);
        let invalid = serde_json::to_vec(&invalid).unwrap();
        let before = disk_snapshot(&root);
        assert!(import_data_at(
            &root,
            backup(&[(FAVORITES_FILE, &invalid)]),
            crate::storage::write_bytes_atomic
        )
        .is_err());
        assert_eq!(disk_snapshot(&root), before);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn collection_v2_import_rolls_back_files_and_failed_backup_writes_nothing() {
        use super::super::entries::{tests::collection, LibraryEntry};
        let root = temp_root();
        let old = br#"{"version":1,"items":[]}"#;
        fs::write(root.join(FAVORITES_FILE), old).unwrap();
        fs::write(
            root.join(PLAYLISTS_FILE),
            br#"{"version":1,"playlists":[]}"#,
        )
        .unwrap();
        let entry = LibraryEntry::Collection {
            entry_id: "saved-reference".to_owned(),
            collection: collection(),
        };
        let bytes = serde_json::to_vec(&serde_json::json!({"version":2,"items":[entry]})).unwrap();
        let zip = backup(&[
            (FAVORITES_FILE, &bytes),
            (PLAYLISTS_FILE, br#"{"version":1,"playlists":[]}"#),
        ]);
        let result = import_data_at(&root, zip, |guard, path, bytes| {
            if path.ends_with(PLAYLISTS_FILE) {
                return Err(std::io::Error::other("injected write failure"));
            }
            crate::storage::write_bytes_atomic(guard, path, bytes)
        });
        assert!(result.unwrap_err().contains("已回滚"));
        assert_eq!(fs::read(root.join(FAVORITES_FILE)).unwrap(), old);
        assert_eq!(fs::read(root.join("favorites.v1.bak.json")).unwrap(), old);
        fs::remove_file(root.join("favorites.v1.bak.json")).unwrap();
        fs::create_dir(root.join("favorites.v1.bak.json")).unwrap();
        assert!(import_data_at(
            &root,
            backup(&[(FAVORITES_FILE, &bytes)]),
            crate::storage::write_bytes_atomic
        )
        .unwrap_err()
        .contains("自动备份"));
        assert_eq!(fs::read(root.join(FAVORITES_FILE)).unwrap(), old);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn video_only_v2_import_writes_v1_but_existing_v1_import_keeps_exact_bytes() {
        let root = temp_root();
        let video =
            super::super::entries::LibraryEntry::from(super::super::test_support::track("旧视频"));
        let favorites =
            serde_json::to_vec(&serde_json::json!({"version":2,"items":[video]})).unwrap();
        let playlists = serde_json::to_vec(&serde_json::json!({"version":2,"playlists":[{"id":"p","name":"p","createdAt":"1","items":[video]}]})).unwrap();
        import_data_at(
            &root,
            backup(&[(FAVORITES_FILE, &favorites), (PLAYLISTS_FILE, &playlists)]),
            crate::storage::write_bytes_atomic,
        )
        .unwrap();
        for name in [FAVORITES_FILE, PLAYLISTS_FILE] {
            let value: serde_json::Value =
                serde_json::from_slice(&fs::read(root.join(name)).unwrap()).unwrap();
            assert_eq!(value["version"], 1);
        }
        assert!(!root.join("favorites.v1.bak.json").exists());
        let v1 = b"{ \"version\" : 1, \"items\" : [] }";
        import_data_at(
            &root,
            backup(&[(FAVORITES_FILE, v1)]),
            crate::storage::write_bytes_atomic,
        )
        .unwrap();
        let restored_v1: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join(FAVORITES_FILE)).unwrap()).unwrap();
        assert_eq!(restored_v1["version"], 1);
        assert_eq!(restored_v1["items"], serde_json::json!([]));
        assert!(restored_v1.get("times").is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn long_playback_state_preserves_current_collection_across_export_import_and_save() {
        use super::super::{playback_state, read_json_or_default, test_support::track};

        let mut state: playback_state::PlaybackState = serde_json::from_slice(include_bytes!(
            "../../../tests/fixtures/contract/playback-state-collection.json"
        ))
        .unwrap();
        let current = state.queue[0].clone();
        let mut prefix = vec![track("other entry").into(); 240];
        prefix.append(&mut state.queue);
        state.queue = prefix;
        state.current_index = 240;
        state.traversal.as_mut().unwrap().history[0].index = 240;

        let source = temp_root();
        let target = temp_root();
        fs::write(
            source.join(PLAYBACK_STATE_FILE),
            serde_json::to_vec(&state).unwrap(),
        )
        .unwrap();
        let zip = export_data_at(&source, Cursor::new(Vec::new())).unwrap();
        import_data_at(&target, zip, crate::storage::write_bytes_atomic).unwrap();
        let guard = crate::storage::lock_storage().unwrap();
        let path = target.join(PLAYBACK_STATE_FILE);
        let imported: playback_state::PlaybackState = read_json_or_default(&guard, &path).unwrap();
        assert_eq!(imported.queue.len(), 241);
        assert_eq!(imported.current_index, 240);
        playback_state::save_playback_state_to(&guard, &path, imported).unwrap();
        let restored: playback_state::PlaybackState = read_json_or_default(&guard, &path).unwrap();
        assert_eq!(restored.version, 2);
        assert_eq!(restored.current_index, 199);
        assert_eq!(restored.queue.len(), 200);
        assert_eq!(
            serde_json::to_value(&restored.queue[199]).unwrap(),
            serde_json::to_value(current).unwrap()
        );
        assert_eq!(restored.position_seconds, state.position_seconds);
        assert_eq!(restored.cid, state.cid);
        assert_eq!(restored.page, state.page);
        assert_eq!(restored.traversal.unwrap().history[0].index, 199);
        fs::remove_dir_all(source).unwrap();
        fs::remove_dir_all(target).unwrap();
    }

    #[test]
    fn playback_v2_import_backs_up_v1_and_rolls_back_partial_writes() {
        let root = temp_root();
        let v1 = include_bytes!("../../../tests/fixtures/contract/playback-state-some.json");
        let v2 = include_bytes!("../../../tests/fixtures/contract/playback-state-collection.json");
        let state = root.join(PLAYBACK_STATE_FILE);
        fs::write(&state, v1).unwrap();
        let zip = backup(&[(PLAYBACK_STATE_FILE, v2)]);
        import_data_at(&root, zip, |_guard, path, bytes| fs::write(path, bytes)).unwrap();
        assert_eq!(
            fs::read(root.join("playback-state.v1.bak.json")).unwrap(),
            v1
        );
        let restored: super::super::playback_state::PlaybackState =
            serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
        assert_eq!(restored.version, 2);
        assert_eq!(
            restored.queue[0].collection.as_ref().unwrap().member_index,
            1
        );
        fs::write(&state, v1).unwrap();
        let zip = backup(&[
            (PLAYBACK_STATE_FILE, v2),
            (PLAYLISTS_FILE, br#"{"version":1,"playlists":[]}"#),
        ]);
        let mut writes = 0;
        let result = import_data_at(&root, zip, |_guard, path, bytes| {
            writes += 1;
            fs::write(path, bytes)?;
            if writes == 2 {
                Err(Error::other("fixture partial write"))
            } else {
                Ok(())
            }
        });
        assert!(result.unwrap_err().contains("已回滚"));
        assert_eq!(fs::read(&state).unwrap(), v1);
        assert!(!root.join(PLAYLISTS_FILE).exists());
        let mut invalid: serde_json::Value = serde_json::from_slice(v2).unwrap();
        invalid["queue"][0]["collection"]["memberIndex"] = 99.into();
        let invalid = serde_json::to_vec(&invalid).unwrap();
        assert!(read_import_files(backup(&[(PLAYBACK_STATE_FILE, &invalid)])).is_err());
        assert_eq!(fs::read(&state).unwrap(), v1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn export_and_import_preserve_playlist_source() {
        let source_root = temp_root();
        let target_root = temp_root();
        let playlists_json = serde_json::json!({
            "version": 1,
            "playlists": [{
                "id": "p-src",
                "name": "收藏夹导入",
                "createdAt": "1700000000000",
                "items": [],
                "source": {
                    "kind": "bili-fav",
                    "mediaId": "987654",
                    "url": "https://space.bilibili.com/42/favlist?fid=987654",
                    "importedAt": "1700000000001"
                }
            }]
        });
        fs::write(
            source_root.join(PLAYLISTS_FILE),
            serde_json::to_vec(&playlists_json).unwrap(),
        )
        .unwrap();

        let archive = export_data_at(&source_root, Cursor::new(Vec::new())).unwrap();
        import_data_at(
            &target_root,
            Cursor::new(archive.into_inner()),
            |_guard, path, bytes| fs::write(path, bytes),
        )
        .unwrap();

        let restored: super::super::playlists::PlaylistsFile =
            serde_json::from_slice(&fs::read(target_root.join(PLAYLISTS_FILE)).unwrap()).unwrap();
        let source = restored.playlists[0]
            .source
            .as_ref()
            .expect("备份恢复后应保留 source");
        assert_eq!(source.kind, "bili-fav");
        assert_eq!(source.media_id, "987654");
        assert_eq!(
            source.url,
            "https://space.bilibili.com/42/favlist?fid=987654"
        );
        assert_eq!(source.imported_at, "1700000000001");

        fs::remove_dir_all(source_root).unwrap();
        fs::remove_dir_all(target_root).unwrap();
    }

    #[test]
    fn import_refreshes_backup_entries_writes_diff_tombstones_and_keeps_unrelated_tombstones() {
        use super::super::sync::meta::{
            fav_entry_key, playlist_item_key, playlist_key, read_sync_meta_at, write_sync_meta_at,
            SyncMetaFile,
        };
        let root = temp_root();
        let existing_track_keep = serde_json::json!({
            "bvid": "BV1rW4y1Q7o7", "title": "保留", "uploader": "u",
            "thumbnailUrl": "", "durationSeconds": 1, "addedAt": "10"
        });
        let existing_track_drop = serde_json::json!({
            "bvid": "BV1gB7m6eEHm", "title": "仅本机有", "uploader": "u",
            "thumbnailUrl": "", "durationSeconds": 1, "addedAt": "10"
        });
        fs::write(
            root.join(FAVORITES_FILE),
            serde_json::to_vec(&serde_json::json!({
                "version": 1,
                "items": [existing_track_keep.clone(), existing_track_drop.clone()]
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            root.join(PLAYLISTS_FILE),
            serde_json::to_vec(&serde_json::json!({
                "version": 1,
                "playlists": [
                    {"id": "p-keep", "name": "保留歌单", "createdAt": "10", "items": [existing_track_keep.clone(), existing_track_drop.clone()]},
                    {"id": "p-drop", "name": "被移除歌单", "createdAt": "10", "items": []}
                ]
            }))
            .unwrap(),
        )
        .unwrap();

        {
            let guard = crate::storage::lock_storage().unwrap();
            let mut meta = SyncMetaFile::default();
            meta.clock = 500;
            meta.record_tombstone(fav_entry_key("video:bv1rw4y1q7o7"), 300);
            meta.record_tombstone(fav_entry_key("video:bv0000000000"), 300);
            meta.record_tombstone(playlist_key("p-unrelated"), 300);
            meta.record_tombstone(playlist_item_key("p-keep", "video:bv1rw4y1q7o7"), 300);
            write_sync_meta_at(&guard, &root.join(SYNC_META_FILE), &meta).unwrap();
        }

        let backup_fav = serde_json::to_vec(&serde_json::json!({
            "version": 1,
            "items": [existing_track_keep.clone()]
        }))
        .unwrap();
        let backup_pls = serde_json::to_vec(&serde_json::json!({
            "version": 1,
            "playlists": [
                {"id": "p-keep", "name": "保留歌单", "createdAt": "10", "items": [existing_track_keep]}
            ]
        }))
        .unwrap();

        import_data_at(
            &root,
            backup(&[(FAVORITES_FILE, &backup_fav), (PLAYLISTS_FILE, &backup_pls)]),
            crate::storage::write_bytes_atomic,
        )
        .unwrap();

        let guard = crate::storage::lock_storage().unwrap();
        let meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE)).unwrap();
        assert!(meta.clock > 500);
        // 备份中有的条目墓碑被移除
        assert!(!meta
            .tombstones
            .iter()
            .any(|t| t.key == fav_entry_key("video:bv1rw4y1q7o7")));
        assert!(!meta
            .tombstones
            .iter()
            .any(|t| t.key == playlist_item_key("p-keep", "video:bv1rw4y1q7o7")));
        // 导入前存在但备份中没有的条目与歌单写入新墓碑
        assert!(meta
            .tombstones
            .iter()
            .any(|t| t.key == fav_entry_key("video:bv1gb7m6eehm") && t.at == meta.clock));
        assert!(meta.tombstones.iter().any(|t| t.key
            == playlist_item_key("p-keep", "video:bv1gb7m6eehm")
            && t.at == meta.clock));
        assert!(meta
            .tombstones
            .iter()
            .any(|t| t.key == playlist_key("p-drop") && t.at == meta.clock));
        // 无关的其他墓碑保留
        assert!(meta
            .tombstones
            .iter()
            .any(|t| t.key == fav_entry_key("video:bv0000000000") && t.at == 300));
        assert!(meta
            .tombstones
            .iter()
            .any(|t| t.key == playlist_key("p-unrelated") && t.at == 300));
        drop(guard);
        fs::remove_dir_all(root).unwrap();
    }
}
