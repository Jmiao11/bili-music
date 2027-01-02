use crate::guest_playurl::{Allowed, AudioQuality, Premium, PLAYABLE_AUDIO_IDS};
use crate::AppState;
use crate::{
    library::{library_root, Versioned},
    storage::{
        read_json_or_default_without_storage_lock as read_json_or_default,
        write_json_atomic_without_storage_lock as write_json_atomic,
    },
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::AsyncWriteExt;

#[cfg(any(target_os = "android", test))]
pub(crate) mod android;

const VERSION: u32 = 1;
const DEFAULT_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const CAPACITY_OPTIONS: [u64; 5] = [
    512 * 1024 * 1024,
    1024 * 1024 * 1024,
    DEFAULT_MAX_BYTES,
    5 * 1024 * 1024 * 1024,
    10 * 1024 * 1024 * 1024,
];
const INDEX_FILE: &str = "index.json";
const DOWNLOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5 * 60);
static AUDIO_CACHE_INDEX_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
const QUALITY_MEMO_TTL_MS: u128 = 7 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioQualityMemo {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    available_audio_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    audio_bitrates: BTreeMap<i64, u32>,
    audio_id: i64,
    recorded_at: u128,
}

fn deserialize_quality_memos<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<String, AudioQualityMemo>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value
        .as_object()
        .map(|items| {
            items
                .iter()
                .filter_map(|(key, value)| {
                    serde_json::from_value(value.clone())
                        .ok()
                        .map(|memo| (key.clone(), memo))
                })
                .collect()
        })
        .unwrap_or_default())
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioCacheMetadata {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) measured_lufs: Option<f64>,
    pub(crate) title: String,
    pub(crate) uploader: String,
    pub(crate) thumbnail_url: String,
    pub(crate) duration_seconds: u64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioCacheItem {
    #[serde(default, skip_serializing_if = "is_false")]
    pub(crate) account_scoped: bool,
    pub(crate) key: String,
    pub(crate) file_name: String,
    pub(crate) bytes: u64,
    pub(crate) last_access_at: u128,
    #[serde(flatten)]
    pub(crate) metadata: AudioCacheMetadata,
}

fn is_false(value: &bool) -> bool {
    !*value
}

impl AudioCacheItem {
    fn is_private(&self) -> bool {
        self.account_scoped || is_private_key(&self.key)
    }
}

/// 高规格音轨要登录才拿得到，退出或换号时一并清理。
fn is_private_key(key: &str) -> bool {
    key.rsplit_once(':')
        .and_then(|(_, id)| id.parse().ok())
        .and_then(Premium::of)
        .is_some()
}

#[derive(Clone, Copy, Default)]
pub(crate) struct CacheScope {
    pub auth_uid: Option<u64>,
    pub allowed: Allowed,
}

impl CacheScope {
    /// 没登录时不允许任何高规格音轨。
    pub(crate) fn allowed(self) -> Allowed {
        self.auth_uid.map(|_| self.allowed).unwrap_or_default()
    }
}

pub(crate) struct CachedAudio {
    pub(crate) available_audio_ids: Vec<i64>,
    pub(crate) audio_bitrates: BTreeMap<i64, u32>,
    pub(crate) audio_id: i64,
    // 仅用于 debug 诊断日志。
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    pub(crate) key: String,
    pub(crate) path: PathBuf,
    pub(crate) metadata: AudioCacheMetadata,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioCacheIndex {
    #[cfg(any(target_os = "android", test))]
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pages: BTreeMap<String, Vec<bili_playback::pages::VideoPage>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    account_memo_uid: Option<u64>,
    #[serde(
        default,
        deserialize_with = "deserialize_quality_memos",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    account_quality_memos: BTreeMap<String, AudioQualityMemo>,
    #[serde(default, deserialize_with = "deserialize_quality_memos")]
    quality_memos: BTreeMap<String, AudioQualityMemo>,
    pub(crate) version: u32,
    pub(crate) max_bytes: u64,
    pub(crate) enabled: bool,
    pub(crate) items: Vec<AudioCacheItem>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioCacheSettings {
    enabled: bool,
    max_bytes: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioCacheUsage {
    bytes: u64,
    items: usize,
}

impl Default for AudioCacheIndex {
    fn default() -> Self {
        Self {
            #[cfg(any(target_os = "android", test))]
            pages: BTreeMap::new(),
            account_memo_uid: None,
            account_quality_memos: BTreeMap::new(),
            quality_memos: BTreeMap::new(),
            version: VERSION,
            max_bytes: DEFAULT_MAX_BYTES,
            enabled: true,
            items: Vec::new(),
        }
    }
}

impl Versioned for AudioCacheIndex {
    fn version(&self) -> u32 {
        self.version
    }
}

pub(crate) fn cache_dir() -> Result<PathBuf, String> {
    let dir = library_root()?.join("cache").join("audio");
    fs::create_dir_all(&dir)
        .map_err(|error| format!("无法创建音频缓存目录 {}：{error}", dir.display()))?;
    Ok(dir)
}

pub(crate) fn cache_key(bvid: &str, cid: Option<u64>) -> Option<String> {
    cid.map(|cid| format!("{bvid}:{cid}"))
}

pub(crate) fn audio_cache_key(
    bvid: &str,
    cid: Option<u64>,
    audio_id: Option<i64>,
) -> Option<String> {
    let audio_id = audio_id.filter(|id| PLAYABLE_AUDIO_IDS.contains(id))?;
    Some(format!("{}:{audio_id}", cache_key(bvid, cid)?))
}

fn memo_key(bvid: &str, cid: Option<u64>, quality: AudioQuality) -> Option<String> {
    Some(format!("{}:{}", cache_key(bvid, cid)?, quality.as_str()))
}

fn quality_memo<'a>(
    index: &'a AudioCacheIndex,
    key: &str,
    scope: CacheScope,
) -> Option<&'a AudioQualityMemo> {
    let memos = match scope.auth_uid {
        Some(uid) if index.account_memo_uid == Some(uid) => &index.account_quality_memos,
        Some(_) => return None,
        None => &index.quality_memos,
    };
    memos.get(key)
}

pub(crate) fn remember_audio_quality(
    bvid: &str,
    cid: Option<u64>,
    quality: AudioQuality,
    audio_id: i64,
    available_audio_ids: &[i64],
    audio_bitrates: &BTreeMap<i64, u32>,
    auth_uid: Option<u64>,
) -> Result<(), String> {
    let Some(key) = memo_key(bvid, cid, quality) else {
        return Ok(());
    };
    if !PLAYABLE_AUDIO_IDS.contains(&audio_id)
        || (Premium::of(audio_id).is_some() && auth_uid.is_none())
    {
        return Ok(());
    }
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    remember_audio_quality_at(
        &cache_dir()?,
        key,
        audio_id,
        now_millis(),
        available_audio_ids,
        audio_bitrates,
        auth_uid,
    )
}

fn remember_audio_quality_at(
    dir: &Path,
    key: String,
    audio_id: i64,
    now: u128,
    available_audio_ids: &[i64],
    audio_bitrates: &BTreeMap<i64, u32>,
    auth_uid: Option<u64>,
) -> Result<(), String> {
    let path = dir.join(INDEX_FILE);
    let mut index = read_index_at(&path)?;
    let memos = if let Some(uid) = auth_uid {
        if index.account_memo_uid != Some(uid) {
            remove_account_items(dir, &mut index)?;
            index.account_memo_uid = Some(uid);
        }
        &mut index.account_quality_memos
    } else {
        &mut index.quality_memos
    };
    memos.insert(
        key,
        AudioQualityMemo {
            available_audio_ids: available_audio_ids.to_vec(),
            audio_bitrates: audio_bitrates.clone(),
            audio_id,
            recorded_at: now,
        },
    );
    write_index_at(&path, &index)
}

pub(crate) fn cache_file_name(key: &str) -> String {
    // 刻意使用哈希而非歌名，避免缓存目录变成可直接使用的音乐库。
    let digest = format!("{:x}", md5::compute(key.as_bytes()));
    format!("{}.m4a", &digest[..16])
}

pub(crate) fn lookup_file_name(
    index: &mut AudioCacheIndex,
    key: &str,
    last_access_at: u128,
) -> Option<String> {
    let item = index.items.iter_mut().find(|item| item.key == key)?;
    item.last_access_at = last_access_at;
    Some(item.file_name.clone())
}

pub(crate) fn record_item(
    index: &mut AudioCacheIndex,
    key: &str,
    file_name: &str,
    bytes: u64,
    last_access_at: u128,
    metadata: AudioCacheMetadata,
) {
    index.items.retain(|item| item.key != key);
    index.items.push(AudioCacheItem {
        account_scoped: is_private_key(key),
        key: key.to_owned(),
        file_name: file_name.to_owned(),
        bytes,
        last_access_at,
        metadata,
    });
}

pub(crate) fn should_cache_length(content_length: Option<u64>, max_bytes: u64) -> bool {
    content_length.is_none_or(|bytes| bytes <= max_bytes / 4)
}

pub(crate) fn eviction_candidates(index: &AudioCacheIndex) -> Vec<AudioCacheItem> {
    let mut total = index
        .items
        .iter()
        .map(|item| u128::from(item.bytes))
        .sum::<u128>();
    let limit = u128::from(index.max_bytes);
    if total <= limit {
        return Vec::new();
    }

    let mut oldest = index.items.clone();
    oldest.sort_by(|left, right| {
        left.last_access_at
            .cmp(&right.last_access_at)
            .then_with(|| left.key.cmp(&right.key))
    });
    let mut remove = Vec::new();
    for item in oldest {
        total -= u128::from(item.bytes);
        remove.push(item);
        if total <= limit {
            break;
        }
    }
    remove
}

pub(crate) fn lookup_cached_file(
    bvid: &str,
    cid: Option<u64>,
    quality: AudioQuality,
    audio_id: Option<i64>,
    scope: CacheScope,
) -> Result<Option<CachedAudio>, String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    lookup_cached_file_at(&cache_dir()?, bvid, cid, quality, audio_id, scope)
}

pub(crate) fn cached_file_path_for_analysis(
    key: &str,
    auth_uid: Option<u64>,
) -> Result<Option<PathBuf>, String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    let dir = library_root()?.join("cache").join("audio");
    cached_file_path_for_analysis_at(&dir, key, auth_uid)
}

fn cached_file_path_for_analysis_at(
    dir: &Path,
    key: &str,
    auth_uid: Option<u64>,
) -> Result<Option<PathBuf>, String> {
    let index = read_index_at(&dir.join(INDEX_FILE))?;
    if !index.enabled {
        return Ok(None);
    }
    let Some(item) = index.items.iter().find(|item| item.key == key) else {
        return Ok(None);
    };
    if item.is_private() && (auth_uid.is_none() || auth_uid != index.account_memo_uid) {
        return Ok(None);
    }
    validate_cache_file_name(&item.file_name)?;
    let path = dir.join(&item.file_name);
    Ok(is_complete_file(&path, item.bytes).then_some(path))
}

/// 被截断的文件不能算命中，否则这首歌会一直播放失败。
fn is_complete_file(path: &Path, bytes: u64) -> bool {
    bytes > 0 && fs::metadata(path).is_ok_and(|file| file.is_file() && file.len() == bytes)
}

enum CacheLookup {
    Hit(CachedAudio),
    Missing(String),
    Miss,
}

/// 缓存音频的时长。安卓不写元数据，改看分 P 表。
fn cached_seconds(index: &AudioCacheIndex, key: &str, item: &AudioCacheItem) -> Option<u64> {
    #[cfg(any(target_os = "android", test))]
    {
        let mut parts = key.split(':');
        let (bvid, cid) = (parts.next()?, parts.next()?.parse::<u64>().ok()?);
        if let Some(page) = index
            .pages
            .get(bvid)
            .and_then(|pages| pages.iter().find(|page| page.cid == cid))
        {
            return Some(page.duration_seconds).filter(|n| *n > 0);
        }
    }
    #[cfg(not(any(target_os = "android", test)))]
    let _ = (index, key);
    Some(item.metadata.duration_seconds).filter(|n| *n > 0)
}

fn inspect_cached_file_at(
    dir: &Path,
    index: &AudioCacheIndex,
    bvid: &str,
    cid: Option<u64>,
    quality: AudioQuality,
    audio_id: Option<i64>,
    now: u128,
    scope: CacheScope,
) -> Result<CacheLookup, String> {
    let Some(memo_key) = memo_key(bvid, cid, quality) else {
        return Ok(CacheLookup::Miss);
    };
    if !index.enabled {
        return Ok(CacheLookup::Miss);
    }
    let memo = quality_memo(index, &memo_key, scope);
    // 旧账号备忘要回源补齐音轨，按 ID 恢复或离线播放仍可用原文件。
    if audio_id.is_none()
        && scope.auth_uid.is_some()
        && memo.is_some_and(|m| m.audio_bitrates.is_empty())
    {
        return Ok(CacheLookup::Miss);
    }
    let allowed = scope.allowed();
    let memo = memo.filter(|memo| {
        // 选轨条件变了（换输出设备、音源恢复可用）就重新选，不沿用当时的结果。
        let choice = quality
            .candidates_for(allowed)
            .into_iter()
            .find(|id| memo.available_audio_ids.contains(id));
        PLAYABLE_AUDIO_IDS.contains(&memo.audio_id)
            && allowed.includes(memo.audio_id)
            && choice.is_none_or(|id| id == memo.audio_id || Premium::of(id).is_none())
            && now
                .checked_sub(memo.recorded_at)
                .is_some_and(|age| age < QUALITY_MEMO_TTL_MS)
    });
    let audio_id = audio_id
        .or_else(|| memo.map(|memo| memo.audio_id))
        .unwrap_or_else(|| quality.candidates_for(allowed)[0]);
    let Some(key) = audio_cache_key(bvid, cid, Some(audio_id)) else {
        return Ok(CacheLookup::Miss);
    };
    let Some(item) = index.items.iter().find(|item| item.key == key) else {
        return Ok(CacheLookup::Miss);
    };
    if item.is_private()
        && (!allowed.includes(audio_id)
            || scope.auth_uid.is_none()
            || scope.auth_uid != index.account_memo_uid)
    {
        return Ok(CacheLookup::Miss);
    }
    validate_cache_file_name(&item.file_name)?;
    let file_path = dir.join(&item.file_name);
    if is_complete_file(&file_path, item.bytes) {
        let available_audio_ids = memo
            .map(|memo| {
                PLAYABLE_AUDIO_IDS
                    .into_iter()
                    .filter(|id| {
                        (scope.auth_uid.is_some() || Premium::of(*id).is_none())
                            && memo.available_audio_ids.contains(id)
                    })
                    .collect()
            })
            .unwrap_or_default();
        // 没有接口给的标称值时，用完整文件的大小和时长算平均码率。
        let mut audio_bitrates = memo
            .map(|memo| memo.audio_bitrates.clone())
            .unwrap_or_default();
        if let (false, Some(seconds)) = (
            audio_bitrates.contains_key(&audio_id),
            cached_seconds(index, &key, item),
        ) {
            audio_bitrates.extend(
                bili_playback::source::kbps(item.bytes.saturating_mul(8) / seconds)
                    .map(|kbps| (audio_id, kbps)),
            );
        }
        return Ok(CacheLookup::Hit(CachedAudio {
            available_audio_ids,
            audio_bitrates,
            audio_id,
            key,
            path: file_path,
            metadata: item.metadata.clone(),
        }));
    }

    Ok(CacheLookup::Missing(key))
}

fn lookup_cached_file_at(
    dir: &Path,
    bvid: &str,
    cid: Option<u64>,
    quality: AudioQuality,
    audio_id: Option<i64>,
    scope: CacheScope,
) -> Result<Option<CachedAudio>, String> {
    let path = dir.join(INDEX_FILE);
    let mut index = read_index_at(&path)?;
    let mut cid = cid;
    if cid.is_none() && index.enabled {
        // 分 P 表缺失时只认一个可用 CID，仍由下方的音轨和身份检查决定是否命中。
        for item in &index.items {
            let mut parts = item.key.split(':');
            if parts.next() != Some(bvid)
                || item.is_private()
                    && (scope.allowed() == Allowed::default()
                        || scope.auth_uid.is_none()
                        || scope.auth_uid != index.account_memo_uid)
            {
                continue;
            }
            let Some(candidate) = parts
                .next()
                .and_then(|n| n.parse::<u64>().ok())
                .filter(|&n| n > 0)
            else {
                continue;
            };
            if !parts
                .next()
                .and_then(|id| id.parse::<i64>().ok())
                .is_some_and(|id| PLAYABLE_AUDIO_IDS.contains(&id))
                || parts.next().is_some()
            {
                continue;
            }
            validate_cache_file_name(&item.file_name)?;
            if !is_complete_file(&dir.join(&item.file_name), item.bytes) {
                continue;
            }
            if cid.is_some_and(|id| id != candidate) {
                return Ok(None);
            }
            cid = Some(candidate);
        }
    }
    match inspect_cached_file_at(
        dir,
        &index,
        bvid,
        cid,
        quality,
        audio_id,
        now_millis(),
        scope,
    )? {
        CacheLookup::Hit(cached) => {
            lookup_file_name(&mut index, &cached.key, now_millis());
            // 访问时间只影响清理顺序；磁盘已满或只读时仍应播放缓存。
            if let Err(error) = write_index_at(&path, &index) {
                log_failure!("[audio-cache] access time write failed: {error}");
            }
            Ok(Some(cached))
        }
        CacheLookup::Missing(key) => {
            index.items.retain(|item| item.key != key);
            write_index_at(&path, &index)?;
            Ok(None)
        }
        CacheLookup::Miss => Ok(None),
    }
}

/// 有完整缓存文件的视频 BV 号。只读：不建目录、不清理索引、不更新访问时间。
#[tauri::command]
pub(crate) async fn list_cached_bvids(
    state: tauri::State<'_, AppState>,
) -> Result<BTreeSet<String>, String> {
    let (_, auth) = state.account.active_playback_auth().await;
    cached_bvids(auth.map(|auth| auth.uid))
}

fn cached_bvids(auth_uid: Option<u64>) -> Result<BTreeSet<String>, String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    let dir = library_root()?.join("cache").join("audio");
    let index = read_index_at(&dir.join(INDEX_FILE))?;
    if !index.enabled {
        return Ok(BTreeSet::new());
    }
    Ok(index
        .items
        .iter()
        .filter(|item| {
            (!item.is_private() || auth_uid.is_some() && auth_uid == index.account_memo_uid)
                && validate_cache_file_name(&item.file_name).is_ok()
                && is_complete_file(&dir.join(&item.file_name), item.bytes)
        })
        .filter_map(|item| item.key.split(':').next())
        .map(str::to_owned)
        .collect())
}

fn finish_download_at(
    dir: &Path,
    part_path: &Path,
    key: &str,
    metadata: AudioCacheMetadata,
    bytes: u64,
) -> Result<bool, String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    let index_path = dir.join(INDEX_FILE);
    let mut index = read_index_at(&index_path)?;
    if !index.enabled || !should_cache_length(Some(bytes), index.max_bytes) {
        return Ok(false);
    }
    let file_name = cache_file_name(key);
    let final_path = dir.join(&file_name);
    if index
        .items
        .iter()
        .any(|item| item.key == key && is_complete_file(&final_path, item.bytes))
    {
        return Ok(false);
    }
    fs::rename(part_path, &final_path)
        .map_err(|error| format!("无法保存音频缓存文件 {}：{error}", final_path.display()))?;
    record_item(&mut index, key, &file_name, bytes, now_millis(), metadata);
    if let Err(error) = write_index_at(&index_path, &index) {
        // 未登记的私有文件在退出账号时无法按索引清理。
        fs::remove_file(&final_path)
            .map_err(|cleanup| format!("{error} 无法撤回音频缓存：{cleanup}"))?;
        return Err(error);
    }
    evict_excess_at(dir, &mut index)?;
    write_index_at(&index_path, &index)?;
    Ok(true)
}

fn evict_excess_at(dir: &Path, index: &mut AudioCacheIndex) -> Result<(), String> {
    let candidates = eviction_candidates(index);
    delete_items_at(dir, index, candidates)
}

fn delete_items_at(
    dir: &Path,
    index: &mut AudioCacheIndex,
    items: Vec<AudioCacheItem>,
) -> Result<(), String> {
    for item in items {
        let path = dir.join(&item.file_name);
        // Windows 下若当前播放仍持有已打开句柄，先原子改名再标记删除，可立即释放原缓存文件名并保证句柄关闭后由系统回收。
        #[cfg(windows)]
        let delete_result = {
            let tombstone = dir.join(format!(
                "{}.{}.del",
                item.file_name,
                uuid::Uuid::new_v4().simple()
            ));
            match fs::rename(&path, &tombstone) {
                Ok(()) => fs::remove_file(&tombstone),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => fs::remove_file(&path),
            }
        };
        #[cfg(not(windows))]
        let delete_result = fs::remove_file(&path);
        match delete_result {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("无法删除音频缓存文件 {}：{error}", path.display())),
        }
        index.items.retain(|saved| saved.key != item.key);
    }
    Ok(())
}

fn remove_part_file(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "无法删除音频缓存临时文件 {}：{error}",
            path.display()
        )),
    }
}

#[derive(Debug, Eq, PartialEq)]
enum CachePreflight {
    Disabled,
    AlreadyCached,
    Download { max_bytes: u64 },
}

fn cache_status(key: &str, measured_lufs: Option<f64>) -> Result<CachePreflight, String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    let dir = cache_dir()?;
    cache_status_at(&dir, key, measured_lufs)
}

fn cache_status_at(
    dir: &Path,
    key: &str,
    measured_lufs: Option<f64>,
) -> Result<CachePreflight, String> {
    let path = dir.join(INDEX_FILE);
    let mut index = read_index_at(&path)?;
    if !index.enabled {
        return Ok(CachePreflight::Disabled);
    }
    if let Some(item) = index
        .items
        .iter_mut()
        .find(|item| item.key == key && is_complete_file(&dir.join(&item.file_name), item.bytes))
    {
        // 音质回退可能重新解析到已有文件，补齐旧缓存缺失的响度，无须重下。
        if measured_lufs.is_some() && item.metadata.measured_lufs != measured_lufs {
            item.metadata.measured_lufs = measured_lufs;
            write_index_at(&path, &index)?;
        }
        return Ok(CachePreflight::AlreadyCached);
    }
    Ok(CachePreflight::Download {
        max_bytes: index.max_bytes,
    })
}

fn settings_at(dir: &Path) -> Result<AudioCacheSettings, String> {
    let index = read_index_at(&dir.join(INDEX_FILE))?;
    Ok(AudioCacheSettings {
        enabled: index.enabled,
        max_bytes: index.max_bytes,
    })
}

fn set_settings_at(
    dir: &Path,
    enabled: bool,
    max_bytes: u64,
) -> Result<AudioCacheSettings, String> {
    if !CAPACITY_OPTIONS.contains(&max_bytes) {
        return Err("无效的音频缓存容量上限。".to_owned());
    }
    let path = dir.join(INDEX_FILE);
    let mut index = read_index_at(&path)?;
    let needs_eviction = enabled && (!index.enabled || index.max_bytes != max_bytes);
    index.enabled = enabled;
    index.max_bytes = max_bytes;
    if needs_eviction {
        let oversized = index
            .items
            .iter()
            .filter(|item| item.bytes > max_bytes / 4)
            .cloned()
            .collect();
        delete_items_at(dir, &mut index, oversized)?;
        evict_excess_at(dir, &mut index)?;
    }
    write_index_at(&path, &index)?;
    settings_at(dir)
}

fn usage_at(dir: &Path) -> Result<AudioCacheUsage, String> {
    let mut usage = AudioCacheUsage { bytes: 0, items: 0 };
    for entry in fs::read_dir(dir)
        .map_err(|error| format!("无法读取音频缓存目录 {}：{error}", dir.display()))?
    {
        let entry = entry.map_err(|error| format!("无法读取音频缓存目录项：{error}"))?;
        let path = entry.path();
        let is_audio = match path.extension().and_then(|extension| extension.to_str()) {
            Some("m4a") => true,
            Some("part") => false,
            _ => continue,
        };
        let metadata = entry
            .metadata()
            .map_err(|error| format!("无法读取音频缓存文件 {}：{error}", path.display()))?;
        if !metadata.is_file() {
            continue;
        }
        usage.bytes = usage.bytes.saturating_add(metadata.len());
        if is_audio {
            usage.items += 1;
        }
    }
    Ok(usage)
}

#[tauri::command]
pub(crate) fn get_audio_cache_settings() -> Result<AudioCacheSettings, String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    #[cfg(target_os = "android")]
    return settings_at(&library_root()?.join("cache/audio"));
    #[cfg(not(target_os = "android"))]
    settings_at(&cache_dir()?)
}

#[tauri::command]
pub(crate) async fn set_audio_cache_settings(
    enabled: bool,
    max_bytes: u64,
) -> Result<AudioCacheSettings, String> {
    #[cfg(target_os = "android")]
    return crate::playback_android::android::call(
        "cache",
        serde_json::json!({"enabled":enabled,"maxBytes":max_bytes}),
    )
    .await;
    #[cfg(not(target_os = "android"))]
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = AUDIO_CACHE_INDEX_LOCK
            .lock()
            .map_err(|_| "音频缓存索引锁异常。")?;
        set_settings_at(&cache_dir()?, enabled, max_bytes)
    })
    .await
    .map_err(|error| format!("保存音频缓存设置失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn get_audio_cache_usage() -> Result<AudioCacheUsage, String> {
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "android")]
        {
            let dir = library_root()?.join("cache/audio");
            if !dir.try_exists().map_err(|e| e.to_string())? {
                return Ok(AudioCacheUsage { bytes: 0, items: 0 });
            }
            usage_at(&dir)
        }
        #[cfg(not(target_os = "android"))]
        usage_at(&cache_dir()?)
    })
    .await
    .map_err(|error| format!("统计音频缓存占用失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn clear_audio_cache(state: tauri::State<'_, AppState>) -> Result<u32, String> {
    #[cfg(target_os = "android")]
    {
        let _ = state;
        let result: serde_json::Value =
            crate::playback_android::android::call("cache", serde_json::json!({"clear":true}))
                .await?;
        return serde_json::from_value(result["removed"].clone()).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    let slot = acquire_clear_cache_slot(Arc::clone(&state.cache_busy))?;
    #[cfg(not(target_os = "android"))]
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        clear_cache()
    })
    .await
    .map_err(|error| format!("清空音频缓存失败：{error}"))?
}

// 复刻 loudness.rs::proxy_token 的校验；该函数私有，不能修改其可见性。
fn proxy_token<'a>(audio_url: &'a str, proxy_base_url: &str) -> Result<&'a str, String> {
    audio_url
        .strip_prefix(&format!("{proxy_base_url}/audio/"))
        .filter(|token| token.len() == 32 && token.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| "只接受当前应用的本地音频代理 URL。".to_owned())
}

struct CacheSlot(Arc<AtomicBool>);

#[cfg(not(target_os = "android"))]
fn acquire_clear_cache_slot(busy: Arc<AtomicBool>) -> Result<CacheSlot, String> {
    if busy
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("正在缓存音频，请稍后再清空。".to_owned());
    }
    Ok(CacheSlot(busy))
}

impl Drop for CacheSlot {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub(crate) async fn cache_track_audio(
    state: &AppState,
    audio_url: String,
    bvid: String,
    cid: Option<u64>,
    audio_id: Option<i64>,
    mut metadata: AudioCacheMetadata,
) -> Result<String, String> {
    if cid.is_none() {
        return Ok("no_cid".to_owned());
    }
    let Some(key) = audio_cache_key(&bvid, cid, audio_id) else {
        return Ok("unknown_quality".to_owned());
    };
    let generation = if is_private_key(&key) {
        let (generation, auth) = state.account.active_playback_auth().await;
        if auth.is_none() {
            return Ok("skipped".into());
        }
        Some(generation)
    } else {
        None
    };
    let token = proxy_token(&audio_url, &state.proxy_base_url)?;
    #[cfg(debug_assertions)]
    eprintln!("[audio-cache] start token={token} key={key}");
    {
        let streams = state.proxy.streams.read().await;
        let Some(stream) = streams.get(token) else {
            return Ok("skipped".into());
        };
        // 换号后旧流仍可播放，但不能写进新账号的私有缓存。
        if generation.is_some() && stream.auth_generation != generation {
            return Ok("skipped".into());
        }
        metadata.measured_lufs = stream.measured_lufs;
    }

    let max_bytes = match cache_status(&key, metadata.measured_lufs)? {
        CachePreflight::Disabled => return Ok("disabled".to_owned()),
        CachePreflight::AlreadyCached => return Ok("already_cached".to_owned()),
        CachePreflight::Download { max_bytes } => max_bytes,
    };
    if state
        .cache_busy
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Ok("busy".to_owned());
    }
    let _slot = CacheSlot(Arc::clone(&state.cache_busy));
    let dir = cache_dir()?;
    let part_path = dir.join(format!("{}.part", cache_file_name(&key)));
    remove_part_file(&part_path)?;
    let result = tokio::time::timeout(DOWNLOAD_TIMEOUT, async {
        let response = state
            .proxy
            .client
            .get(&audio_url)
            .send()
            .await
            .map_err(|error| format!("音频缓存请求失败：{error}"))?;
        if matches!(response.status().as_u16(), 404 | 410) {
            return Ok("skipped".to_owned());
        }
        if response.status() != reqwest::StatusCode::OK {
            return Err(format!("音频缓存代理返回 HTTP {}", response.status()));
        }
        let content_length = response.content_length();
        if !should_cache_length(content_length, max_bytes) {
            return Ok("too_large".to_owned());
        }
        let mut file = tokio::fs::File::create(&part_path).await.map_err(|error| {
            format!("无法创建音频缓存临时文件 {}：{error}", part_path.display())
        })?;
        let mut response = response;
        let mut bytes = 0u64;
        let mut prefix = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| format!("音频缓存读取失败：{error}"))?
        {
            bytes = bytes.saturating_add(chunk.len() as u64);
            if bytes > max_bytes / 4 {
                return Ok("too_large".to_owned());
            }
            let remaining = crate::guest_playurl::AUDIO_PROBE_BYTES - prefix.len();
            prefix.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            file.write_all(&chunk)
                .await
                .map_err(|error| format!("音频缓存写入失败：{error}"))?;
        }
        crate::guest_playurl::validate_audio_prefix(&prefix)
            .map_err(|_| "缓存下载未返回有效音频。".to_owned())?;
        file.sync_all()
            .await
            .map_err(|error| format!("音频缓存同步失败：{error}"))?;
        drop(file);
        if content_length.is_some_and(|length| length != bytes) {
            return Err("音频缓存下载字节数与 Content-Length 不一致。".to_owned());
        }
        let finish = || finish_download_at(&dir, &part_path, &key, metadata, bytes);
        let saved = if let Some(generation) = generation {
            let Some(result) = state.account.with_generation(generation, finish).await else {
                return Ok("skipped".into());
            };
            result?
        } else {
            finish()?
        };
        Ok(if saved { "cached" } else { "skipped" }.to_owned())
    })
    .await
    .unwrap_or_else(|_| Ok("skipped".to_owned()));
    let cleanup = remove_part_file(&part_path);
    #[cfg(debug_assertions)]
    eprintln!("[audio-cache] key={key} result={result:?}");
    cleanup?;
    result
}

fn remove_account_items(dir: &Path, index: &mut AudioCacheIndex) -> Result<u32, String> {
    let items: Vec<_> = index
        .items
        .iter()
        .filter(|item| item.is_private())
        .cloned()
        .collect();
    for item in &items {
        validate_cache_file_name(&item.file_name)?;
        if item.file_name != cache_file_name(&item.key) {
            return Err("账号音频缓存文件名与缓存键不符。".into());
        }
    }
    let count = items.len() as u32;
    delete_items_at(dir, index, items)?;
    index.account_memo_uid = None;
    index.account_quality_memos.clear();
    Ok(count)
}

pub(crate) fn clear_account_cache() -> Result<u32, String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    let dir = library_root()?.join("cache").join("audio");
    let path = dir.join(INDEX_FILE);
    if !path
        .try_exists()
        .map_err(|error| format!("无法检查音频缓存索引：{error}"))?
    {
        return Ok(0);
    }
    let mut index = read_index_at(&path)?;
    let removed = remove_account_items(&dir, &mut index)?;
    write_index_at(&path, &index)?;
    Ok(removed)
}

#[cfg(not(target_os = "android"))]
pub(crate) fn clear_cache() -> Result<u32, String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK
        .lock()
        .map_err(|_| "音频缓存索引锁异常。")?;
    let dir = cache_dir()?;
    clear_cache_at(&dir)
}

fn clear_cache_at(dir: &Path) -> Result<u32, String> {
    let index_path = dir.join(INDEX_FILE);
    let mut index = read_index_at(&index_path)?;
    let mut removed = 0u32;
    for entry in fs::read_dir(dir)
        .map_err(|error| format!("无法读取音频缓存目录 {}：{error}", dir.display()))?
    {
        let entry = entry.map_err(|error| format!("无法读取音频缓存目录项：{error}"))?;
        let path = entry.path();
        if path.is_file()
            && (path.extension().is_some_and(|extension| extension == "m4a")
                || path
                    .extension()
                    .is_some_and(|extension| extension == "part"))
        {
            fs::remove_file(&path)
                .map_err(|error| format!("无法删除音频缓存文件 {}：{error}", path.display()))?;
            if path.extension().is_some_and(|extension| extension == "m4a") {
                removed = removed.saturating_add(1);
            }
        }
    }
    #[cfg(any(target_os = "android", test))]
    index.pages.clear();
    index.items.clear();
    index.quality_memos.clear();
    index.account_memo_uid = None;
    index.account_quality_memos.clear();
    write_index_at(&index_path, &index)?;
    Ok(removed)
}

fn read_index_at(path: &Path) -> Result<AudioCacheIndex, String> {
    read_json_or_default(path)
}

fn write_index_at(path: &Path, index: &AudioCacheIndex) -> Result<(), String> {
    write_json_atomic(path, index)
}

fn validate_cache_file_name(file_name: &str) -> Result<(), String> {
    let path = Path::new(file_name);
    if path.file_name().and_then(|name| name.to_str()) != Some(file_name)
        || path.extension().and_then(|extension| extension.to_str()) != Some("m4a")
    {
        return Err("无效的音频缓存文件名。".to_owned());
    }
    Ok(())
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: Allowed = Allowed {
        hires: true,
        dolby: true,
    };

    #[test]
    fn offline_single_page_uses_unique_cached_cid() {
        let temp = TempDir::new();
        crate::storage::set_test_root(temp.path().to_owned());
        let dir = cache_dir().unwrap();
        fs::create_dir_all(&dir).unwrap();
        quality_cache(&dir, &[30280]);
        let lookup = |cid| {
            lookup_cached_file(
                "BV1xx411c7mD",
                cid,
                AudioQuality::Highest,
                None,
                CacheScope::default(),
            )
            .unwrap()
            .map(|file| file.key)
        };
        let expected = lookup(Some(42)).unwrap();
        assert_eq!(lookup(None), Some(expected));
        let mut index = read_index_at(&dir.join(INDEX_FILE)).unwrap();
        let second = "BV1xx411c7mD:43:30280";
        let name = cache_file_name(second);
        fs::write(dir.join(&name), b"audio").unwrap();
        record_item(&mut index, second, &name, 5, 1, metadata());
        write_index_at(&dir.join(INDEX_FILE), &index).unwrap();
        assert_eq!(lookup(None), None);
        assert_eq!(lookup(Some(43)).as_deref(), Some(second));
        assert_eq!(lookup(Some(44)), None);
    }

    #[test]
    fn cached_bvids_lists_complete_files_without_writing() {
        let temp = TempDir::new();
        crate::storage::set_test_root(temp.path().to_owned());
        assert!(cached_bvids(None).unwrap().is_empty());
        let dir = temp.path().join("cache/audio");
        assert!(!dir.exists());
        fs::create_dir_all(&dir).unwrap();
        quality_cache(&dir, &[30232, 30251]);
        let path = dir.join(INDEX_FILE);
        let mut index = read_index_at(&path).unwrap();
        index.account_memo_uid = Some(7);
        write_index_at(&path, &index).unwrap();
        let before = fs::read(&path).unwrap();
        let hit = BTreeSet::from(["BV1xx411c7mD".to_owned()]);
        assert_eq!(cached_bvids(None).unwrap(), hit);
        let public = index.items.iter().find(|item| !item.is_private()).unwrap();
        fs::write(dir.join(&public.file_name), b"cut").unwrap();
        // 公开音轨不完整后，只剩当前账号自己的那份。
        assert!(cached_bvids(None).unwrap().is_empty());
        assert!(cached_bvids(Some(8)).unwrap().is_empty());
        assert_eq!(cached_bvids(Some(7)).unwrap(), hit);
        assert_eq!(fs::read(&path).unwrap(), before);
        index.enabled = false;
        write_index_at(&path, &index).unwrap();
        assert!(cached_bvids(Some(7)).unwrap().is_empty());
    }

    #[test]
    fn readonly_cache_inspection_matches_lookup_without_writing() {
        let temp = TempDir::new();
        quality_cache(temp.path(), &[30232, 30216]);
        let memo = memo_key("BV1xx411c7mD", Some(42), AudioQuality::Highest).unwrap();
        for age in [0, QUALITY_MEMO_TTL_MS] {
            remember_audio_quality_at(
                temp.path(),
                memo.clone(),
                30232,
                now_millis() - age,
                &[],
                &Default::default(),
                None,
            )
            .unwrap();
            for quality in [
                AudioQuality::Highest,
                AudioQuality::Aac192,
                AudioQuality::Aac132,
                AudioQuality::Aac64,
            ] {
                let path = temp.path().join(INDEX_FILE);
                let before = fs::read(&path).unwrap();
                let index = read_index_at(&path).unwrap();
                let readonly = inspect_cached_file_at(
                    temp.path(),
                    &index,
                    "BV1xx411c7mD",
                    Some(42),
                    quality,
                    None,
                    now_millis(),
                    CacheScope::default(),
                )
                .unwrap();
                assert_eq!(fs::read(&path).unwrap(), before);
                let actual = lookup_cached_file_at(
                    temp.path(),
                    "BV1xx411c7mD",
                    Some(42),
                    quality,
                    None,
                    CacheScope::default(),
                )
                .unwrap();
                let readonly = match readonly {
                    CacheLookup::Hit(cached) => Some((cached.audio_id, cached.path)),
                    _ => None,
                };
                assert_eq!(
                    readonly,
                    actual.map(|cached| (cached.audio_id, cached.path))
                );
            }
        }
        let path = temp.path().join(INDEX_FILE);
        let mut index = read_index_at(&path).unwrap();
        let old = "BV1xx411c7mD:42";
        fs::write(temp.path().join(cache_file_name(old)), b"old").unwrap();
        index.items = vec![item(old, 3, 1)];
        index.quality_memos.clear();
        write_index_at(&path, &index).unwrap();
        assert!(matches!(
            inspect_cached_file_at(
                temp.path(),
                &index,
                "BV1xx411c7mD",
                Some(42),
                AudioQuality::Highest,
                None,
                now_millis(),
                CacheScope::default()
            )
            .unwrap(),
            CacheLookup::Miss
        ));
        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        quality_cache(temp.path(), &[30280]);
        let index = read_index_at(&path).unwrap();
        fs::remove_file(temp.path().join(&index.items[0].file_name)).unwrap();
        let before = fs::read(&path).unwrap();
        assert!(matches!(
            inspect_cached_file_at(
                temp.path(),
                &index,
                "BV1xx411c7mD",
                Some(42),
                AudioQuality::Highest,
                None,
                now_millis(),
                CacheScope::default()
            )
            .unwrap(),
            CacheLookup::Missing(_)
        ));
        assert_eq!(fs::read(&path).unwrap(), before);
        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        assert!(read_index_at(&path).unwrap().items.is_empty());
    }

    fn quality_cache(dir: &Path, ids: &[i64]) {
        let mut index = AudioCacheIndex {
            enabled: true,
            ..AudioCacheIndex::default()
        };
        for id in ids {
            let key = audio_cache_key("BV1xx411c7mD", Some(42), Some(*id)).unwrap();
            let file = cache_file_name(&key);
            fs::write(dir.join(&file), b"audio").unwrap();
            record_item(&mut index, &key, &file, 5, 1, metadata());
        }
        write_index_at(&dir.join(INDEX_FILE), &index).unwrap();
    }

    #[test]
    fn account_memos_are_isolated_and_cleanup_preserves_public_audio() {
        let temp = TempDir::new();
        crate::storage::set_test_root(temp.path().to_owned());
        let dir = cache_dir().unwrap();
        let bvid = "BV1xx411c7mD";
        let quality = AudioQuality::Highest;
        let memo = memo_key(bvid, Some(42), quality).unwrap();
        let guest = CacheScope::default();
        let account = CacheScope {
            auth_uid: Some(1),
            allowed: ALL,
        };
        let other = CacheScope {
            auth_uid: Some(2),
            ..account
        };
        let lookup =
            |scope, id| lookup_cached_file_at(&dir, bvid, Some(42), quality, id, scope).unwrap();
        let remember = |uid, id, ids: &[i64]| {
            let bitrates = ids.iter().map(|id| (*id, 128)).collect();
            remember_audio_quality_at(&dir, memo.clone(), id, now_millis(), ids, &bitrates, uid)
                .unwrap()
        };
        quality_cache(&dir, &[30280, 30232]);
        remember(None, 30232, &[30280, 30232]);
        assert_eq!(lookup(guest, None).unwrap().audio_id, 30232);
        assert!(lookup(account, None).is_none());
        remember(Some(1), 30280, &[30280, 30232]);
        assert_eq!(
            lookup(account, None).unwrap().available_audio_ids,
            [30280, 30232]
        );
        assert!(lookup(other, None).is_none());
        let part = dir.join("hires.part");
        fs::write(&part, b"flac").unwrap();
        let key = audio_cache_key(bvid, Some(42), Some(30251)).unwrap();
        finish_download_at(&dir, &part, &key, metadata(), 4).unwrap();
        remember(Some(1), 30251, &[30251, 30280]);
        let private = lookup(account, None).unwrap();
        assert_eq!(private.audio_id, 30251);
        assert_eq!(private.available_audio_ids, [30251, 30280]);
        for scope in [
            guest,
            other,
            CacheScope {
                allowed: Allowed::default(),
                ..account
            },
        ] {
            assert!(lookup(scope, Some(30251)).is_none());
        }
        assert!(cached_file_path_for_analysis(&key, None).unwrap().is_none());
        assert!(cached_file_path_for_analysis(&key, Some(1))
            .unwrap()
            .is_some());
        assert_eq!(clear_account_cache().unwrap(), 1);
        assert!(!private.path.exists());
        let index = read_index_at(&dir.join(INDEX_FILE)).unwrap();
        assert_eq!(index.version, 1);
        assert_eq!(index.account_memo_uid, None);
        assert!(index.account_quality_memos.is_empty());
        assert_eq!(index.items.len(), 2);
        assert!(index
            .items
            .iter()
            .all(|item| !item.account_scoped && dir.join(&item.file_name).exists()));
        assert_eq!(lookup(guest, None).unwrap().audio_id, 30232);
        assert_eq!(clear_account_cache().unwrap(), 0);
    }

    // 换输出设备、音源恢复可用时要重新选轨；离线文件没有标称值就按大小和时长算。
    #[test]
    fn account_memo_follows_what_can_play_now_and_bitrate_survives_without_it() {
        let temp = TempDir::new();
        let dir = temp.path();
        let (bvid, quality) = ("BV1xx411c7mD", AudioQuality::Highest);
        let memo = memo_key(bvid, Some(42), quality).unwrap();
        quality_cache(dir, &[30280]);
        let scope = |hires, dolby| CacheScope {
            auth_uid: Some(1),
            allowed: Allowed { hires, dolby },
        };
        let hit = |scope, id| {
            lookup_cached_file_at(dir, bvid, Some(42), quality, id, scope)
                .unwrap()
                .map(|file| file.audio_id)
        };
        let ids = [30251, 30250, 30280];
        let bitrates = BTreeMap::from([(30251, 1857), (30250, 640), (30280, 319)]);
        let remember = |id, bitrates: &BTreeMap<i64, u32>| {
            remember_audio_quality_at(dir, memo.clone(), id, now_millis(), &ids, bitrates, Some(1))
                .unwrap()
        };
        remember(30280, &bitrates);
        let part = dir.join("dolby.part");
        fs::write(&part, b"ec-3").unwrap();
        let key = audio_cache_key(bvid, Some(42), Some(30250)).unwrap();
        finish_download_at(dir, &part, &key, metadata(), 4).unwrap();
        assert_eq!(hit(scope(false, false), None), Some(30280));
        assert_eq!(hit(scope(true, false), None), None);
        assert_eq!(hit(scope(false, true), None), Some(30250));
        assert_eq!(hit(scope(false, false), Some(30250)), None);
        assert_eq!(hit(CacheScope::default(), Some(30250)), None);
        remember(30280, &BTreeMap::new());
        assert_eq!(hit(scope(false, false), None), None);
        assert_eq!(hit(scope(false, false), Some(30280)), Some(30280));
        remember(30250, &BTreeMap::new());
        assert_eq!(hit(scope(false, true), None), None);
        assert_eq!(hit(scope(false, true), Some(30250)), Some(30250));
        remember_audio_quality_at(dir, memo.clone(), 30250, 0, &ids, &BTreeMap::new(), Some(1))
            .unwrap();
        assert_eq!(hit(scope(false, true), None), None);
        remember(30250, &bitrates);
        assert_eq!(hit(scope(false, true), None), Some(30250));

        let path = dir.join(INDEX_FILE);
        let mut index = read_index_at(&path).unwrap();
        let file = index
            .items
            .iter_mut()
            .find(|i| i.key.ends_with(":30280"))
            .unwrap();
        file.bytes = 1_000_000;
        file.metadata.duration_seconds = 25;
        fs::write(dir.join(&file.file_name), vec![0; 1_000_000]).unwrap();
        write_index_at(&path, &index).unwrap();
        let guest = lookup_cached_file_at(
            dir,
            bvid,
            Some(42),
            quality,
            Some(30280),
            CacheScope::default(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(guest.audio_bitrates, BTreeMap::from([(30280, 320)]));
    }

    #[test]
    fn quality_keys_and_legacy_cache_are_separate() {
        assert_eq!(
            audio_cache_key("BV1xx411c7mD", Some(42), Some(30280)).as_deref(),
            Some("BV1xx411c7mD:42:30280")
        );
        assert_ne!(
            audio_cache_key("BV1xx411c7mD", Some(42), Some(30280)),
            audio_cache_key("BV1xx411c7mD", Some(42), Some(30232))
        );
        assert!(audio_cache_key("BV1xx411c7mD", None, Some(30280)).is_none());
        assert!(audio_cache_key("BV1xx411c7mD", Some(42), None).is_none());
        assert!(audio_cache_key("BV1xx411c7mD", Some(42), Some(30250)).is_some());
        assert!(audio_cache_key("BV1xx411c7mD", Some(42), Some(99999)).is_none());
        assert_eq!(
            audio_cache_key("BV1xx411c7mD", Some(42), Some(30251)).as_deref(),
            Some("BV1xx411c7mD:42:30251")
        );
        let temp = TempDir::new();
        let old = "BV1xx411c7mD:42";
        fs::write(temp.path().join(cache_file_name(old)), b"old").unwrap();
        let index = AudioCacheIndex {
            enabled: true,
            items: vec![item(old, 3, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();
        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        assert!(temp.path().join(cache_file_name(old)).exists());
        assert_eq!(clear_cache_at(temp.path()).unwrap(), 1);
    }

    #[test]
    fn quality_memo_hit_expiry_update_and_clear() {
        let temp = TempDir::new();
        quality_cache(temp.path(), &[30232, 30216]);
        let key = memo_key("BV1xx411c7mD", Some(42), AudioQuality::Highest).unwrap();
        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        remember_audio_quality_at(
            temp.path(),
            key.clone(),
            30232,
            now_millis(),
            &[],
            &Default::default(),
            None,
        )
        .unwrap();
        assert_eq!(
            lookup_cached_file_at(
                temp.path(),
                "BV1xx411c7mD",
                Some(42),
                AudioQuality::Highest,
                None,
                CacheScope::default()
            )
            .unwrap()
            .unwrap()
            .audio_id,
            30232
        );
        remember_audio_quality_at(
            temp.path(),
            key.clone(),
            30232,
            now_millis() - QUALITY_MEMO_TTL_MS,
            &[],
            &Default::default(),
            None,
        )
        .unwrap();
        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        remember_audio_quality_at(
            temp.path(),
            key,
            30216,
            now_millis(),
            &[],
            &Default::default(),
            None,
        )
        .unwrap();
        assert_eq!(
            lookup_cached_file_at(
                temp.path(),
                "BV1xx411c7mD",
                Some(42),
                AudioQuality::Highest,
                None,
                CacheScope::default()
            )
            .unwrap()
            .unwrap()
            .audio_id,
            30216
        );
        assert_eq!(clear_cache_at(temp.path()).unwrap(), 2);
        let cleared = read_index_at(&temp.path().join(INDEX_FILE)).unwrap();
        assert!(cleared.quality_memos.is_empty());
        assert!(cleared.items.is_empty());
    }

    #[test]
    fn quality_memo_corruption_falls_back_and_recovery_pins_actual_track() {
        let temp = TempDir::new();
        quality_cache(temp.path(), &[30280, 30232, 30216]);
        let path = temp.path().join(INDEX_FILE);
        for invalid in [
            serde_json::json!(null),
            serde_json::json!("damaged"),
            serde_json::json!({"BV1xx411c7mD:42:highest":{"audioId":"bad","recordedAt":0}}),
        ] {
            let mut json = serde_json::to_value(read_index_at(&path).unwrap()).unwrap();
            json["qualityMemos"] = invalid;
            fs::write(&path, serde_json::to_vec(&json).unwrap()).unwrap();
            assert_eq!(
                lookup_cached_file_at(
                    temp.path(),
                    "BV1xx411c7mD",
                    Some(42),
                    AudioQuality::Highest,
                    None,
                    CacheScope::default()
                )
                .unwrap()
                .unwrap()
                .audio_id,
                30280
            );
        }
        for (quality, id) in [
            (AudioQuality::Highest, 30280),
            (AudioQuality::Aac192, 30280),
            (AudioQuality::Aac132, 30232),
            (AudioQuality::Aac64, 30216),
        ] {
            assert_eq!(
                lookup_cached_file_at(
                    temp.path(),
                    "BV1xx411c7mD",
                    Some(42),
                    quality,
                    None,
                    CacheScope::default()
                )
                .unwrap()
                .unwrap()
                .audio_id,
                id
            );
        }
        remember_audio_quality_at(
            temp.path(),
            memo_key("BV1xx411c7mD", Some(42), AudioQuality::Highest).unwrap(),
            30216,
            now_millis(),
            &[],
            &Default::default(),
            None,
        )
        .unwrap();
        assert_eq!(
            lookup_cached_file_at(
                temp.path(),
                "BV1xx411c7mD",
                Some(42),
                AudioQuality::Highest,
                Some(30232),
                CacheScope::default()
            )
            .unwrap()
            .unwrap()
            .audio_id,
            30232
        );
    }
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn proxy_tokens_match_shared_fixture() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/proxy-token.json")).unwrap();
        for case in cases {
            assert_eq!(
                proxy_token(
                    case["url"].as_str().unwrap(),
                    case["base"].as_str().unwrap()
                )
                .ok(),
                case["token"].as_str(),
                "{case}"
            );
        }
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "bili-music-audio-cache-{}-{id}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn item(key: &str, bytes: u64, last_access_at: u128) -> AudioCacheItem {
        AudioCacheItem {
            account_scoped: false,
            key: key.to_owned(),
            file_name: cache_file_name(key),
            bytes,
            last_access_at,
            metadata: AudioCacheMetadata::default(),
        }
    }

    fn metadata() -> AudioCacheMetadata {
        AudioCacheMetadata {
            measured_lufs: None,
            title: "测试标题".to_owned(),
            uploader: "测试 UP".to_owned(),
            thumbnail_url: "https://example.test/cover.jpg".to_owned(),
            duration_seconds: 123,
        }
    }

    #[test]
    fn cache_key_requires_cid() {
        assert_eq!(
            cache_key("BV1xx411c7mD", Some(123)),
            Some("BV1xx411c7mD:123".to_owned())
        );
        assert_eq!(cache_key("BV1xx411c7mD", None), None);
    }

    #[test]
    fn cache_file_name_is_stable_and_distinct() {
        let first = cache_file_name("BV1xx411c7mD:1");
        assert_eq!(first, cache_file_name("BV1xx411c7mD:1"));
        assert_ne!(first, cache_file_name("BV1xx411c7mD:2"));
        assert_eq!(first.len(), 20);
        assert!(first.ends_with(".m4a"));
    }

    #[test]
    fn index_defaults_write_and_read_back() {
        let temp = TempDir::new();
        let path = temp.path().join(INDEX_FILE);
        let default = read_index_at(&path).unwrap();
        assert_eq!(default.version, VERSION);
        assert_eq!(default.max_bytes, DEFAULT_MAX_BYTES);
        assert!(default.enabled);
        assert!(default.items.is_empty());

        let mut saved = default;
        record_item(&mut saved, "BV1xx411c7mD:1", "track.m4a", 42, 7, metadata());
        write_index_at(&path, &saved).unwrap();
        assert_eq!(read_index_at(&path).unwrap(), saved);
    }

    #[test]
    fn unsupported_index_version_is_rejected() {
        let temp = TempDir::new();
        let path = temp.path().join(INDEX_FILE);
        fs::write(
            &path,
            r#"{"version":2,"maxBytes":2147483648,"enabled":true,"items":[]}"#,
        )
        .unwrap();
        let error = read_index_at(&path).unwrap_err();
        assert!(error.contains("版本 2 暂不支持"));
    }

    #[test]
    fn lookup_updates_last_access_time() {
        let mut index = AudioCacheIndex {
            items: vec![item("key", 10, 1)],
            ..AudioCacheIndex::default()
        };
        assert_eq!(
            lookup_file_name(&mut index, "key", 99),
            Some(cache_file_name("key"))
        );
        assert_eq!(index.items[0].last_access_at, 99);
        assert_eq!(lookup_file_name(&mut index, "missing", 100), None);
    }

    #[test]
    fn cached_audio_hit_returns_path_and_updates_access() {
        let temp = TempDir::new();
        let key = "BV1xx411c7mD:42:30280";
        let file_name = cache_file_name(key);
        let file_path = temp.path().join(&file_name);
        fs::write(&file_path, b"audio").unwrap();
        let mut saved = item(key, 5, 1);
        saved.metadata = metadata();
        let index = AudioCacheIndex {
            enabled: true,
            items: vec![saved],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        let hit = lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(hit.key, key);
        assert_eq!(hit.path, file_path);
        assert_eq!(hit.metadata, metadata());
        let updated = read_index_at(&temp.path().join(INDEX_FILE)).unwrap();
        assert!(updated.items[0].last_access_at > 1);
    }

    #[test]
    fn analysis_lookup_returns_file_without_updating_access() {
        let temp = TempDir::new();
        let key = "BV1xx411c7mD:42:30280";
        let file_path = temp.path().join(cache_file_name(key));
        fs::write(&file_path, b"audio").unwrap();
        let index = AudioCacheIndex {
            enabled: true,
            items: vec![item(key, 5, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        assert_eq!(
            cached_file_path_for_analysis_at(temp.path(), key, None),
            Ok(Some(file_path))
        );
        assert_eq!(read_index_at(&temp.path().join(INDEX_FILE)).unwrap(), index);
    }

    #[test]
    fn analysis_lookup_missing_file_is_a_miss_without_index_change() {
        let temp = TempDir::new();
        let key = "BV1xx411c7mD:42:30280";
        let index = AudioCacheIndex {
            enabled: true,
            items: vec![item(key, 5, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        assert_eq!(
            cached_file_path_for_analysis_at(temp.path(), key, None),
            Ok(None)
        );
        assert_eq!(read_index_at(&temp.path().join(INDEX_FILE)).unwrap(), index);
    }

    #[test]
    fn analysis_lookup_disabled_cache_is_a_miss() {
        let temp = TempDir::new();
        let key = "BV1xx411c7mD:42:30280";
        let file_path = temp.path().join(cache_file_name(key));
        fs::write(&file_path, b"audio").unwrap();
        let index = AudioCacheIndex {
            enabled: false,
            items: vec![item(key, 5, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        assert_eq!(
            cached_file_path_for_analysis_at(temp.path(), key, None),
            Ok(None)
        );
        assert_eq!(read_index_at(&temp.path().join(INDEX_FILE)).unwrap(), index);
    }

    #[test]
    fn cached_audio_missing_file_cleans_index_item() {
        let temp = TempDir::new();
        let key = "BV1xx411c7mD:42:30280";
        let file_path = temp.path().join(cache_file_name(key));
        fs::write(&file_path, b"audio").unwrap();
        fs::remove_file(&file_path).unwrap();
        let index = AudioCacheIndex {
            enabled: true,
            items: vec![item(key, 5, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        assert!(read_index_at(&temp.path().join(INDEX_FILE))
            .unwrap()
            .items
            .is_empty());
    }

    #[test]
    fn truncated_cache_file_is_not_a_hit_and_can_be_downloaded_again() {
        let temp = TempDir::new();
        let key = "BV1xx411c7mD:42:30280";
        fs::write(temp.path().join(cache_file_name(key)), b"audio").unwrap();
        let index_path = temp.path().join(INDEX_FILE);
        let index = AudioCacheIndex {
            enabled: true,
            items: vec![item(key, 100, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&index_path, &index).unwrap();

        assert_eq!(
            cached_file_path_for_analysis_at(temp.path(), key, None),
            Ok(None)
        );
        assert!(matches!(
            cache_status_at(temp.path(), key, None),
            Ok(CachePreflight::Download { .. })
        ));
        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        assert!(read_index_at(&index_path).unwrap().items.is_empty());
    }

    #[test]
    fn fallback_can_fill_missing_platform_loudness_without_redownloading() {
        let temp = TempDir::new();
        quality_cache(temp.path(), &[30232, 30280]);
        for value in [Some(-9.5), None] {
            assert_eq!(
                cache_status_at(temp.path(), "BV1xx411c7mD:42:30232", value).unwrap(),
                CachePreflight::AlreadyCached
            );
        }
        let index = read_index_at(&temp.path().join(INDEX_FILE)).unwrap();
        assert_eq!(index.items[0].metadata.measured_lufs, Some(-9.5));
        assert_eq!(index.items[1].metadata.measured_lufs, None);
    }

    #[test]
    fn cache_hit_survives_a_failed_access_time_write() {
        let temp = TempDir::new();
        quality_cache(temp.path(), &[30280]);
        // 占住原子写入的临时路径，使索引写入必然失败。
        fs::create_dir(crate::library::atomic_temp_path(
            &temp.path().join(INDEX_FILE),
        ))
        .unwrap();
        let hit = lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default(),
        );
        assert!(hit.unwrap().is_some());
    }

    #[test]
    fn cached_audio_unknown_key_is_a_miss() {
        let temp = TempDir::new();
        let index = AudioCacheIndex {
            enabled: true,
            items: vec![item("other", 5, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        assert_eq!(read_index_at(&temp.path().join(INDEX_FILE)).unwrap(), index);
    }

    #[test]
    fn cached_audio_disabled_is_a_miss_without_index_change() {
        let temp = TempDir::new();
        let index = AudioCacheIndex {
            items: vec![item("BV1xx411c7mD:42", 5, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            Some(42),
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        assert_eq!(read_index_at(&temp.path().join(INDEX_FILE)).unwrap(), index);
    }

    #[test]
    fn cached_audio_without_cid_is_a_miss() {
        let temp = TempDir::new();
        let index = AudioCacheIndex {
            enabled: true,
            items: vec![item("BV1xx411c7mD:42", 5, 1)],
            ..AudioCacheIndex::default()
        };
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        assert!(lookup_cached_file_at(
            temp.path(),
            "BV1xx411c7mD",
            None,
            AudioQuality::Highest,
            None,
            CacheScope::default()
        )
        .unwrap()
        .is_none());
        assert_eq!(read_index_at(&temp.path().join(INDEX_FILE)).unwrap(), index);
    }

    #[test]
    fn record_inserts_and_updates_one_item() {
        let mut index = AudioCacheIndex::default();
        record_item(
            &mut index,
            "key",
            "first.m4a",
            10,
            1,
            AudioCacheMetadata::default(),
        );
        record_item(
            &mut index,
            "key",
            "second.m4a",
            20,
            2,
            AudioCacheMetadata::default(),
        );
        assert_eq!(
            index.items,
            vec![AudioCacheItem {
                account_scoped: false,
                key: "key".to_owned(),
                file_name: "second.m4a".to_owned(),
                bytes: 20,
                last_access_at: 2,
                metadata: AudioCacheMetadata::default(),
            }]
        );
    }

    #[test]
    fn content_length_limit() {
        assert!(should_cache_length(None, 400));
        assert!(should_cache_length(Some(99), 400));
        assert!(should_cache_length(Some(100), 400));
        assert!(!should_cache_length(Some(101), 400));
    }

    #[test]
    fn settings_persist_enabled_and_all_capacity_options() {
        let temp = TempDir::new();
        assert_eq!(
            settings_at(temp.path()).unwrap(),
            AudioCacheSettings {
                enabled: true,
                max_bytes: DEFAULT_MAX_BYTES,
            }
        );
        for max_bytes in CAPACITY_OPTIONS {
            assert_eq!(
                set_settings_at(temp.path(), true, max_bytes).unwrap(),
                AudioCacheSettings {
                    enabled: true,
                    max_bytes,
                }
            );
            assert_eq!(settings_at(temp.path()).unwrap().max_bytes, max_bytes);
        }
        assert_eq!(
            set_settings_at(temp.path(), false, DEFAULT_MAX_BYTES).unwrap(),
            AudioCacheSettings {
                enabled: false,
                max_bytes: DEFAULT_MAX_BYTES,
            }
        );
        assert_eq!(settings_at(temp.path()).unwrap().enabled, false);
    }

    #[test]
    fn invalid_capacity_does_not_change_settings() {
        let temp = TempDir::new();
        set_settings_at(temp.path(), true, DEFAULT_MAX_BYTES).unwrap();
        assert!(set_settings_at(temp.path(), false, 123).is_err());
        assert_eq!(
            settings_at(temp.path()).unwrap(),
            AudioCacheSettings {
                enabled: true,
                max_bytes: DEFAULT_MAX_BYTES,
            }
        );
    }

    #[test]
    fn disabling_cache_keeps_existing_file_and_index_item() {
        let temp = TempDir::new();
        let key = "existing";
        let file_name = cache_file_name(key);
        fs::write(temp.path().join(&file_name), b"audio").unwrap();
        let mut index = AudioCacheIndex {
            enabled: true,
            ..AudioCacheIndex::default()
        };
        record_item(&mut index, key, &file_name, 5, 1, metadata());
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        set_settings_at(temp.path(), false, DEFAULT_MAX_BYTES).unwrap();
        assert!(temp.path().join(file_name).is_file());
        let saved = read_index_at(&temp.path().join(INDEX_FILE)).unwrap();
        assert!(!saved.enabled);
        assert_eq!(saved.items.len(), 1);
    }

    #[test]
    fn lowering_capacity_removes_file_above_new_quarter_limit() {
        let temp = TempDir::new();
        let key = "existing";
        let file_name = cache_file_name(key);
        fs::write(temp.path().join(&file_name), b"audio").unwrap();
        let mut index = AudioCacheIndex {
            enabled: true,
            ..AudioCacheIndex::default()
        };
        record_item(
            &mut index,
            key,
            &file_name,
            CAPACITY_OPTIONS[0] / 2,
            1,
            metadata(),
        );
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        set_settings_at(temp.path(), true, CAPACITY_OPTIONS[0]).unwrap();
        assert!(!temp.path().join(file_name).exists());
        assert!(read_index_at(&temp.path().join(INDEX_FILE))
            .unwrap()
            .items
            .is_empty());
    }

    #[test]
    fn usage_counts_audio_and_partial_file_bytes() {
        let temp = TempDir::new();
        fs::write(temp.path().join("one.m4a"), b"audio").unwrap();
        fs::write(temp.path().join("two.m4a"), b"123").unwrap();
        fs::write(temp.path().join("incomplete.m4a.part"), b"xx").unwrap();
        fs::write(temp.path().join(INDEX_FILE), b"{}").unwrap();
        assert_eq!(
            usage_at(temp.path()).unwrap(),
            AudioCacheUsage {
                bytes: 10,
                items: 2
            }
        );
    }

    #[test]
    fn disabled_status_creates_no_audio_file() {
        let temp = TempDir::new();
        set_settings_at(temp.path(), false, DEFAULT_MAX_BYTES).unwrap();
        assert_eq!(
            cache_status_at(temp.path(), "BV1xx411c7mD:1", None).unwrap(),
            CachePreflight::Disabled
        );
        // 只有设置所在的索引文件。
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
    }

    #[test]
    fn clear_removes_files_and_items_but_keeps_settings() {
        let temp = TempDir::new();
        let key = "BV1xx411c7mD:1";
        let file_name = cache_file_name(key);
        fs::write(temp.path().join(&file_name), b"audio").unwrap();
        fs::write(temp.path().join(format!("{file_name}.part")), b"partial").unwrap();
        let mut index = AudioCacheIndex {
            enabled: true,
            max_bytes: CAPACITY_OPTIONS[0],
            ..AudioCacheIndex::default()
        };
        record_item(&mut index, key, &file_name, 5, 1, metadata());
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        assert_eq!(clear_cache_at(temp.path()).unwrap(), 1);
        assert_eq!(
            usage_at(temp.path()).unwrap(),
            AudioCacheUsage { bytes: 0, items: 0 }
        );
        let saved = read_index_at(&temp.path().join(INDEX_FILE)).unwrap();
        assert!(saved.items.is_empty());
        assert!(saved.enabled);
        assert_eq!(saved.max_bytes, CAPACITY_OPTIONS[0]);
    }

    #[test]
    fn clear_reports_corrupt_index_without_deleting_audio() {
        let temp = TempDir::new();
        let audio = temp.path().join("saved.m4a");
        fs::write(&audio, b"audio").unwrap();
        fs::write(temp.path().join(INDEX_FILE), b"invalid json").unwrap();
        assert!(clear_cache_at(temp.path()).is_err());
        assert!(audio.is_file());
    }

    #[test]
    fn clear_rejects_busy_cache_without_deleting_files() {
        let temp = TempDir::new();
        let audio = temp.path().join("saved.m4a");
        fs::write(&audio, b"audio").unwrap();
        let busy = Arc::new(AtomicBool::new(true));
        assert_eq!(
            acquire_clear_cache_slot(Arc::clone(&busy)).err(),
            Some("正在缓存音频，请稍后再清空。".to_owned())
        );
        assert!(audio.is_file());
        assert!(busy.load(Ordering::Acquire));
    }

    #[test]
    fn clear_holds_slot_until_done_and_releases_after_success() {
        let temp = TempDir::new();
        fs::write(temp.path().join("saved.m4a"), b"audio").unwrap();
        let busy = Arc::new(AtomicBool::new(false));
        {
            let _slot = acquire_clear_cache_slot(Arc::clone(&busy)).unwrap();
            assert!(busy.load(Ordering::Acquire));
            assert_eq!(clear_cache_at(temp.path()), Ok(1));
            assert!(busy.load(Ordering::Acquire));
        }
        assert!(!busy.load(Ordering::Acquire));
    }

    #[test]
    fn clear_releases_slot_after_error() {
        let temp = TempDir::new();
        fs::write(temp.path().join(INDEX_FILE), b"invalid json").unwrap();
        let busy = Arc::new(AtomicBool::new(false));
        {
            let _slot = acquire_clear_cache_slot(Arc::clone(&busy)).unwrap();
            assert!(clear_cache_at(temp.path()).is_err());
            assert!(busy.load(Ordering::Acquire));
        }
        assert!(!busy.load(Ordering::Acquire));
    }

    #[test]
    fn zero_bytes_are_not_a_complete_cache_file() {
        let temp = TempDir::new();
        let path = temp.path().join("empty.m4a");
        fs::write(&path, []).unwrap();
        assert!(!is_complete_file(&path, 0));
    }

    #[cfg(windows)]
    #[test]
    fn failed_index_replacement_leaves_no_private_audio() {
        use std::os::windows::fs::OpenOptionsExt;
        let temp = TempDir::new();
        let dir = temp.path();
        quality_cache(dir, &[30280]);
        let index = dir.join(INDEX_FILE);
        let before = fs::read(&index).unwrap();
        let _busy = fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&index)
            .unwrap();
        let part = dir.join("private.part");
        fs::write(&part, b"flac").unwrap();
        let key = "BV1xx411c7mD:42:30251";
        assert!(finish_download_at(dir, &part, key, metadata(), 4).is_err());
        assert!(!dir.join(cache_file_name(key)).exists());
        assert_eq!(fs::read(index).unwrap(), before);
        assert_eq!(usage_at(dir).unwrap().items, 1);
    }

    #[test]
    fn cache_commit_rechecks_settings_after_download() {
        for (enabled, max_bytes) in [(false, DEFAULT_MAX_BYTES), (true, 16)] {
            let temp = TempDir::new();
            let dir = temp.path();
            let key = "BV1xx411c7mD:42:30280";
            assert!(matches!(
                cache_status_at(dir, key, None).unwrap(),
                CachePreflight::Download { .. }
            ));
            let part = dir.join("test.part");
            fs::write(&part, b"audio").unwrap();
            let path = dir.join(INDEX_FILE);
            let index = AudioCacheIndex {
                enabled,
                max_bytes,
                ..Default::default()
            };
            write_index_at(&path, &index).unwrap();
            assert!(!finish_download_at(dir, &part, key, metadata(), 5).unwrap());
            assert_eq!(read_index_at(&path).unwrap(), index);
            assert!(!dir.join(cache_file_name(key)).exists());
        }
    }

    #[test]
    fn finish_download_renames_and_records_metadata() {
        let temp = TempDir::new();
        let key = "BV1xx411c7mD:1";
        let file_name = cache_file_name(key);
        let part_path = temp.path().join(format!("{file_name}.part"));
        fs::write(&part_path, b"audio").unwrap();
        finish_download_at(temp.path(), &part_path, key, metadata(), 5).unwrap();
        assert!(!part_path.exists());
        assert_eq!(fs::read(temp.path().join(&file_name)).unwrap(), b"audio");
        let index = read_index_at(&temp.path().join(INDEX_FILE)).unwrap();
        assert_eq!(index.items.len(), 1);
        assert_eq!(index.items[0].key, key);
        assert_eq!(index.items[0].bytes, 5);
        assert_eq!(index.items[0].metadata, metadata());
    }

    #[test]
    fn finish_download_evicts_oldest_file() {
        let temp = TempDir::new();
        let old_key = "old";
        let old_file = cache_file_name(old_key);
        fs::write(temp.path().join(&old_file), [0; 16]).unwrap();
        let mut index = AudioCacheIndex {
            max_bytes: 16,
            ..AudioCacheIndex::default()
        };
        record_item(
            &mut index,
            old_key,
            &old_file,
            16,
            1,
            AudioCacheMetadata::default(),
        );
        write_index_at(&temp.path().join(INDEX_FILE), &index).unwrap();

        let new_key = "new";
        let new_file = cache_file_name(new_key);
        let part_path = temp.path().join(format!("{new_file}.part"));
        fs::write(&part_path, b"new!").unwrap();
        finish_download_at(temp.path(), &part_path, new_key, metadata(), 4).unwrap();
        assert!(!temp.path().join(old_file).exists());
        assert!(temp.path().join(new_file).is_file());
        let saved = read_index_at(&temp.path().join(INDEX_FILE)).unwrap();
        assert_eq!(saved.items.len(), 1);
        assert_eq!(saved.items[0].key, new_key);
    }

    #[test]
    fn part_files_are_removed_before_download_and_on_clear() {
        let temp = TempDir::new();
        let part_path = temp.path().join("orphan.m4a.part");
        fs::write(&part_path, b"incomplete").unwrap();
        remove_part_file(&part_path).unwrap();
        assert!(!part_path.exists());
        fs::write(&part_path, b"incomplete").unwrap();
        fs::write(temp.path().join("saved.m4a"), b"audio").unwrap();
        assert_eq!(clear_cache_at(temp.path()).unwrap(), 1);
        assert!(!part_path.exists());
        assert!(!temp.path().join("saved.m4a").exists());
    }

    #[test]
    fn proxy_url_requires_current_port_and_hex_token() {
        let base = "http://127.0.0.1:12345";
        let valid = format!("{base}/audio/0123456789abcdef0123456789abcdef");
        assert_eq!(
            proxy_token(&valid, base),
            Ok("0123456789abcdef0123456789abcdef")
        );
        assert!(proxy_token(
            "http://127.0.0.1:12346/audio/0123456789abcdef0123456789abcdef",
            base
        )
        .is_err());
        assert!(proxy_token(&format!("{base}/audio/not-a-token"), base).is_err());
    }

    #[test]
    fn eviction_is_empty_within_limit() {
        let index = AudioCacheIndex {
            max_bytes: 20,
            items: vec![item("old", 10, 1), item("new", 10, 2)],
            ..AudioCacheIndex::default()
        };
        assert!(eviction_candidates(&index).is_empty());
    }

    #[test]
    fn eviction_selects_oldest_until_total_fits() {
        let index = AudioCacheIndex {
            max_bytes: 10,
            items: vec![
                item("new", 6, 30),
                item("oldest", 4, 10),
                item("middle", 5, 20),
            ],
            ..AudioCacheIndex::default()
        };
        let remove = eviction_candidates(&index);
        assert_eq!(
            remove
                .iter()
                .map(|item| item.key.as_str())
                .collect::<Vec<_>>(),
            vec!["oldest", "middle"]
        );
    }

    #[test]
    fn eviction_removes_single_oversized_item() {
        let index = AudioCacheIndex {
            max_bytes: 10,
            items: vec![item("oversized", 11, 1)],
            ..AudioCacheIndex::default()
        };
        assert_eq!(
            eviction_candidates(&index)
                .iter()
                .map(|item| item.key.as_str())
                .collect::<Vec<_>>(),
            vec!["oversized"]
        );
    }

    #[test]
    fn audio_cache_command_contract_fixtures() {
        crate::contract_tests::assert_fixture(
            "audio-cache-settings",
            &super::AudioCacheSettings {
                enabled: true,
                max_bytes: 1073741824,
            },
        );
        crate::contract_tests::assert_fixture(
            "audio-cache-usage",
            &super::AudioCacheUsage {
                bytes: 1024,
                items: 2,
            },
        );
    }
}
