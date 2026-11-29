use super::merge::merge;
use super::vault::{self, DeletedList};
use super::webdav::{PutResult, Remote};
use super::{
    build_bundle, decode_bundle, encode_bundle, read_config, vault_from_bundle, write_config,
    SyncConfig, Vault,
};
use crate::storage::{lock_storage, StorageGuard};
use serde::Serialize;

static SYNC_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();

fn sync_mutex() -> &'static tokio::sync::Mutex<()> {
    SYNC_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub downloaded: bool,
    pub favorites: usize,
    pub playlists: usize,
    pub history: usize,
    pub revision: u64,
}

fn empty_vault() -> Vault {
    Vault {
        favorites: super::super::favorites::FavoritesFile::default(),
        playlists: super::super::playlists::PlaylistsFile::default(),
        history: super::super::history::PlayHistoryFile::default(),
        deleted: DeletedList::default(),
    }
}

fn read_vault(guard: &StorageGuard) -> Result<Vault, String> {
    Ok(Vault {
        favorites: super::super::favorites::read_favorites(guard)?,
        playlists: super::super::playlists::read_playlists(guard)?,
        history: super::super::history::read_play_history(guard)?,
        deleted: vault::read_deleted(guard)?,
    })
}

fn same<T: Serialize>(left: &T, right: &T) -> bool {
    match (serde_json::to_vec(left), serde_json::to_vec(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn write_changed(guard: &StorageGuard, local: &Vault, merged: &Vault) -> Result<(), String> {
    if !same(&local.favorites, &merged.favorites) {
        let path = super::super::favorites::favorites_path(guard)?;
        super::super::favorites::write_favorites(guard, &path, &merged.favorites)?;
    }
    if !same(&local.playlists, &merged.playlists) {
        let path = super::super::playlists::playlists_path(guard)?;
        super::super::playlists::write_playlists(guard, &path, &merged.playlists)?;
    }
    if !same(&local.history, &merged.history) {
        super::super::history::write_play_history(guard, &merged.history)?;
    }
    if !same(&local.deleted, &merged.deleted) {
        vault::write_deleted(guard, &merged.deleted)?;
    }
    Ok(())
}

async fn sync_once() -> Result<SyncReport, String> {
    let mut config = {
        let guard = lock_storage()?;
        read_config(&guard)?
    };
    if !config.configured() {
        return Err("尚未配置云同步，请先在设置里填写服务器地址与账号。".to_owned());
    }
    config.ensure_device_id();
    let remote = Remote::new(&config)?;
    let now_ms = vault::parse_ms(&super::super::now_string());

    let mut downloaded = false;

    for attempt in 0..2 {
        let fetch = remote.get().await?;
        // GET 不返回修改时间，再补一次 PROPFIND，记下服务器的修改时间用于下次比较。
        let mut known_modified = fetch.modified.clone();
        let mut known_size = fetch.size;
        if fetch.bytes.is_some() {
            if let Ok(meta) = remote.probe().await {
                if !meta.modified.is_empty() {
                    known_modified = meta.modified;
                }
                if meta.size > 0 {
                    known_size = meta.size;
                }
            }
        }
        let mut remote_revision = 0;
        let mut remote_device = String::new();
        let remote_vault = match &fetch.bytes {
            Some(bytes) => {
                let decoded = decode_bundle(bytes)?;
                // 云端仍是我们上次看到的那一版，就不算“拉到了更新”。
                downloaded = decoded.revision != config.revision;
                remote_revision = decoded.revision;
                remote_device = decoded.device.clone();
                vault_from_bundle(decoded)
            }
            None => empty_vault(),
        };

        let merged = {
            let guard = lock_storage()?;
            let local = read_vault(&guard)?;
            let (merged, _stats) = merge(&local, &remote_vault, now_ms);
            write_changed(&guard, &local, &merged)?;
            merged
        };

        // 云端内容与合并结果一致时不再上传，避免每个周期都改一次 revision。
        if fetch.bytes.is_some()
            && remote_device == config.device_id
            && same(&merged.favorites, &remote_vault.favorites)
            && same(&merged.playlists, &remote_vault.playlists)
            && same(&merged.history, &remote_vault.history)
            && same(&merged.deleted, &remote_vault.deleted)
        {
            let report = SyncReport {
                downloaded,
                favorites: merged.favorites.items.len(),
                playlists: merged.playlists.playlists.len(),
                history: merged.history.items.len(),
                revision: remote_revision,
            };
            let mut next = config.clone();
            next.revision = remote_revision;
            next.last_modified = known_modified;
            next.last_size = known_size;
            next.last_etag = fetch.etag.unwrap_or_default();
            next.last_sync_at = super::super::now_string();
            next.last_check_at = next.last_sync_at.clone();
            next.last_local_mtime = vault_mtime_ms().to_string();
            next.last_error.clear();
            let guard = lock_storage()?;
            write_config(&guard, &next)?;
            return Ok(report);
        }

        let revision = remote_revision + 1;
        let bundle = build_bundle(&merged, &config.device_id, revision);
        let bytes = encode_bundle(&bundle)?;

        if fetch.bytes.is_none() {
            remote.ensure_directory().await?;
        }

        match remote.put(&bytes, fetch.etag.as_deref()).await? {
            PutResult::Ok(etag) => {
                let report = SyncReport {
                    downloaded,
                    favorites: merged.favorites.items.len(),
                    playlists: merged.playlists.playlists.len(),
                    history: merged.history.items.len(),
                    revision,
                };
                let mut next = config.clone();
                next.revision = revision;
                next.last_etag = etag.unwrap_or_default();
                next.last_size = bytes.len() as u64;
                // 上传成功后补一次元数据，记下服务器给的修改时间，下一次检查才能判断“没变”。
                if let Ok(meta) = remote.probe().await {
                    if !meta.etag.is_empty() {
                        next.last_etag = meta.etag;
                    }
                    next.last_modified = meta.modified;
                    if meta.size > 0 {
                        next.last_size = meta.size;
                    }
                }
                next.last_sync_at = super::super::now_string();
                next.last_check_at = next.last_sync_at.clone();
                next.last_local_mtime = vault_mtime_ms().to_string();
                next.last_error.clear();
                let guard = lock_storage()?;
                write_config(&guard, &next)?;
                return Ok(report);
            }
            PutResult::PreconditionFailed if attempt == 0 => continue,
            PutResult::PreconditionFailed => {
                return Err("云端刚被另一台设备更新，请稍后重试。".to_owned())
            }
        }
    }

    Err("同步失败，请稍后重试。".to_owned())
}

#[tauri::command]
pub fn get_sync_config() -> Result<SyncConfig, String> {
    let guard = lock_storage()?;
    let mut config = read_config(&guard)?;
    // 旧配置（地址 + 目录两栏）在读取时就合并成一条地址。
    config.normalize();
    // 密码不回传前端：界面留空即表示沿用已保存的密码。
    config.password.clear();
    Ok(config)
}

/// 表单密码留空时沿用文件里已保存的密码，避免“改个间隔就把密码清掉”。
fn with_stored_password(mut config: SyncConfig) -> Result<SyncConfig, String> {
    if config.password.trim().is_empty() {
        let guard = lock_storage()?;
        config.password = read_config(&guard)?.password;
    }
    Ok(config)
}

#[tauri::command]
pub fn save_sync_config(mut config: SyncConfig) -> Result<SyncConfig, String> {
    let guard = lock_storage()?;
    let stored = read_config(&guard).unwrap_or_default();
    // 密码与同步游标由后端维护：界面留空就沿用文件里的值。
    if config.password.trim().is_empty() {
        config.password = stored.password;
    }
    if config.device_id.trim().is_empty() {
        config.device_id = stored.device_id;
    }
    if config.last_etag.is_empty() {
        config.last_etag = stored.last_etag;
    }
    if config.revision == 0 {
        config.revision = stored.revision;
    }
    if config.last_sync_at.is_empty() {
        config.last_sync_at = stored.last_sync_at;
    }
    if config.last_check_at.is_empty() {
        config.last_check_at = stored.last_check_at;
    }
    if config.last_local_mtime.is_empty() {
        config.last_local_mtime = stored.last_local_mtime;
    }
    if config.last_modified.is_empty() {
        config.last_modified = stored.last_modified;
    }
    if config.last_size == 0 {
        config.last_size = stored.last_size;
    }
    config.normalize();
    if config.password.is_empty() {
        return Err("请填写坚果云等 WebDAV 服务的应用密码。".to_owned());
    }
    write_config(&guard, &config)?;
    drop(guard);
    let mut saved = config;
    saved.password.clear();
    Ok(saved)
}

#[tauri::command]
pub async fn test_sync_connection(config: SyncConfig) -> Result<String, String> {
    let mut config = with_stored_password(config)?;
    config.normalize();
    if config.password.is_empty() {
        return Err("请填写坚果云等 WebDAV 服务的应用密码。".to_owned());
    }
    let remote = Remote::new(&config)?;
    remote.ensure_directory().await?;
    let fetch = remote.get().await?;
    Ok(if fetch.bytes.is_some() {
        "连接成功，云端已有同步文件。"
    } else {
        "连接成功，云端还没有同步文件。"
    }
    .to_owned())
}

#[tauri::command]
pub async fn sync_now() -> Result<SyncReport, String> {
    let _guard = sync_mutex().lock().await;
    sync_once().await
}

/// 四个数据文件里最新的修改时间（毫秒）。写入都是原子替换，mtime 一定会变。
fn vault_mtime_ms() -> u64 {
    let Ok(guard) = lock_storage() else {
        return 0;
    };
    let mut newest = 0;
    let deleted = vault::deleted_path(&guard).ok();
    let mut paths: Vec<Option<std::path::PathBuf>> = vec![
        super::super::favorites::favorites_path(&guard).ok(),
        super::super::playlists::playlists_path(&guard).ok(),
        Some(super::super::history::play_history_path(&guard).unwrap_or_default())
            .filter(|path: &std::path::PathBuf| !path.as_os_str().is_empty()),
        deleted,
    ];
    for path in paths.drain(..).flatten() {
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let Ok(modified) = meta.modified() else {
            continue;
        };
        let Ok(delta) = modified.duration_since(std::time::UNIX_EPOCH) else {
            continue;
        };
        newest = newest.max(delta.as_millis() as u64);
    }
    newest
}

/// 单设备请求预算：每 30 分钟最多 120 次，四台设备合计仍在坚果云免费版的 600 次以内。
struct Budget {
    window_start: std::time::Instant,
    count: u32,
}

const BUDGET_WINDOW: std::time::Duration = std::time::Duration::from_secs(30 * 60);
const BUDGET_LIMIT: u32 = 120;

static REQUEST_BUDGET: std::sync::OnceLock<std::sync::Mutex<Budget>> = std::sync::OnceLock::new();

fn budget_take(enabled: bool, cost: u32) -> bool {
    if !enabled {
        return true;
    }
    let budget = REQUEST_BUDGET.get_or_init(|| {
        std::sync::Mutex::new(Budget {
            window_start: std::time::Instant::now(),
            count: 0,
        })
    });
    let Ok(mut budget) = budget.lock() else {
        return true;
    };
    if budget.window_start.elapsed() >= BUDGET_WINDOW {
        budget.window_start = std::time::Instant::now();
        budget.count = 0;
    }
    if budget.count.saturating_add(cost) > BUDGET_LIMIT {
        return false;
    }
    budget.count += cost;
    true
}

/// 检查间隔按空闲次数退避：连续 3 次无变化升到第一档，6 次升到上限。
fn effective_interval(config: &SyncConfig, idle_streak: u64) -> u64 {
    if !config.backoff_enabled {
        return config.check_seconds;
    }
    if idle_streak >= 6 {
        config.backoff_max_seconds
    } else if idle_streak >= 3 {
        config.backoff_first_seconds
    } else {
        config.check_seconds
    }
}

/// ±15% 抖动，避免同账号的多台设备在同一秒一起发请求。
fn jittered(seconds: u64) -> std::time::Duration {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.subsec_nanos())
        .unwrap_or(0);
    let factor = 0.85 + 0.3 * (nanos as f64 / 1_000_000_000.0);
    std::time::Duration::from_millis((seconds as f64 * 1000.0 * factor) as u64)
}

fn record_error(error: String) {
    if let Ok(guard) = lock_storage() {
        let mut config = read_config(&guard).unwrap_or_default();
        config.last_error = error;
        let _ = write_config(&guard, &config);
    }
}

fn record_check() {
    if let Ok(guard) = lock_storage() {
        let mut config = read_config(&guard).unwrap_or_default();
        config.last_check_at = super::super::now_string();
        if !config.last_error.is_empty() {
            config.last_error.clear();
        }
        let _ = write_config(&guard, &config);
    }
}

/// 云端是否变了：优先 ETag，坚果云不给 ETag 时退回修改时间，再退回大小。
fn cloud_changed(config: &SyncConfig, meta: &super::webdav::Meta) -> bool {
    if !meta.exists {
        return true;
    }
    if !meta.etag.is_empty() && !config.last_etag.is_empty() && meta.etag != config.last_etag {
        return true;
    }
    if !meta.modified.is_empty() && !config.last_modified.is_empty() {
        return meta.modified != config.last_modified;
    }
    if config.last_size > 0 && meta.size > 0 {
        return meta.size != config.last_size;
    }
    false
}

/// 只看云端元数据：ETag / 修改时间 / 大小任一变化或文件消失才算“云端变了”。
async fn remote_changed(config: &SyncConfig) -> Result<bool, String> {
    let remote = Remote::new(config)?;
    let meta = remote.probe().await?;
    Ok(cloud_changed(config, &meta))
}

/// 后台同步循环：每 5 秒看一次状态，真正发请求由检查间隔/改动延迟/限流决定。
/// 启动后 20 秒先给一次机会，这样没有界面时也能靠配置文件完成首次同步。
pub(crate) fn spawn_auto_sync() {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        let mut seen_mtime = vault_mtime_ms();
        let mut last_change_at = std::time::Instant::now();
        let mut idle_streak: u64 = 0;
        loop {
            let config = match lock_storage() {
                Ok(guard) => read_config(&guard).unwrap_or_default(),
                Err(_) => SyncConfig::default(),
            };
            let mtime = vault_mtime_ms();
            if mtime != seen_mtime {
                seen_mtime = mtime;
                last_change_at = std::time::Instant::now();
                idle_streak = 0;
            }
            let dirty = mtime > vault::parse_ms(&config.last_local_mtime);
            if !config.configured() {
                // 没配置时什么都不做，保持安静。
            } else if dirty {
                let debounce = config.debounce_seconds;
                let ready = debounce == 0
                    || last_change_at.elapsed() >= std::time::Duration::from_secs(debounce);
                if ready && budget_take(config.throttle_enabled, 2) {
                    if let Err(error) = sync_now().await {
                        record_error(error);
                    }
                    seen_mtime = vault_mtime_ms();
                    idle_streak = 0;
                }
            } else if config.check_seconds > 0 {
                let interval = effective_interval(&config, idle_streak);
                let now = vault::parse_ms(&super::super::now_string());
                let last = vault::parse_ms(&config.last_check_at);
                let due = last == 0
                    || now >= last.saturating_add(jittered(interval).as_millis() as u64);
                if due && budget_take(config.throttle_enabled, 1) {
                    match remote_changed(&config).await {
                        Ok(true) => {
                            if let Err(error) = sync_now().await {
                                record_error(error);
                            }
                            seen_mtime = vault_mtime_ms();
                            idle_streak = 0;
                        }
                        Ok(false) => {
                            idle_streak += 1;
                            record_check();
                        }
                        Err(error) => record_error(error),
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
    });
}

/// 退出前补同步：开关打开且本地有未上传的改动时返回 true。
pub(crate) fn exit_sync_wanted() -> bool {
    let Ok(guard) = lock_storage() else {
        return false;
    };
    let config = read_config(&guard).unwrap_or_default();
    drop(guard);
    config.wants_exit_sync() && vault_mtime_ms() > vault::parse_ms(&config.last_local_mtime)
}

pub(crate) async fn sync_before_exit() {
    if !exit_sync_wanted() {
        return;
    }
    match tokio::time::timeout(std::time::Duration::from_secs(20), sync_now()).await {
        Ok(Ok(_)) => {}
        Ok(Err(error)) => {
            eprintln!("[sync] exit sync failed: {error}");
            record_error(format!("退出前同步失败：{error}"));
        }
        Err(_) => {
            eprintln!("[sync] exit sync timed out");
            record_error("退出前同步超时，下次启动会自动重试。".to_owned());
        }
    }
}

/// ZIP 导入视为本地权威：清空本机删除记录，并把导入内容的修改时间刷到当前，
/// 这样即使云端还留着旧墓碑，下次同步也不会把刚恢复的条目再删掉。
pub(crate) fn reset_after_import(guard: &StorageGuard) -> Result<(), String> {
    vault::clear_deleted(guard)?;
    let now = super::super::now_string();

    let mut favorites = super::super::favorites::read_favorites(guard)?;
    favorites.times.clear();
    favorites.order_at = now.clone();
    for entry in &favorites.items {
        favorites.times.insert(entry.key(), now.clone());
    }
    let favorites_path = super::super::favorites::favorites_path(guard)?;
    super::super::favorites::write_favorites(guard, &favorites_path, &favorites)?;

    let mut playlists = super::super::playlists::read_playlists(guard)?;
    playlists.times.clear();
    playlists.order_at = now.clone();
    for playlist in &playlists.playlists {
        playlists
            .times
            .insert(vault::playlist_time_key(&playlist.id), now.clone());
        playlists
            .times
            .insert(vault::playlist_items_order_key(&playlist.id), now.clone());
        for entry in &playlist.items {
            playlists.times.insert(
                vault::playlist_item_time_key(&playlist.id, &entry.key()),
                now.clone(),
            );
        }
    }
    let playlists_path = super::super::playlists::playlists_path(guard)?;
    super::super::playlists::write_playlists(guard, &playlists_path, &playlists)?;
    Ok(())
}
