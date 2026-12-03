use super::bundle::{states_equivalent, SyncBundle};
use super::config::{read_config, SyncConfigFile, SyncResult, REENTER_PASSWORD, SYNC_CONFIG_FILE};
use super::credentials::{CredentialStore, DefaultCredentialStore};
use super::merge::{
    infer_deletions, max_timestamp_in_state, merge, prune_tombstones, SyncSnapshot, SyncState,
};
use super::meta::{read_sync_meta_at, validate_ts_ms};
use super::webdav::{PutCondition, PutResult, RemoteMetadata, WebDav};
use crate::library::entries::backup_before_v2;
use crate::library::{
    library_root, now_millis_u64, FAVORITES_FILE, PLAYLISTS_FILE, PLAY_HISTORY_FILE, SYNC_META_FILE,
};
use crate::storage::{self, StorageGuard};
use serde::Serialize;
use std::collections::VecDeque;
use std::path::Path;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;

pub(super) static SYNC_LOCK: Mutex<()> = Mutex::const_new(());
const MAX_SYNC_ROUNDS: usize = 3;
const CHANGED_CONFIG: &str = "WebDAV 配置已更改，请重新同步。";
const LOCAL_READ_FAILED: &str = "无法读取本地同步资料库。";
const LOCAL_WRITE_FAILED: &str = "无法保存本地同步资料库。";

// 本地自动同步周期：基线 5 分钟，连续空闲退避到 10、20 分钟；仅作定时器参数，不进入配置快照。
const BASE_CHECK_SECS: u64 = 300;
const BACKOFF_FIRST_SECS: u64 = 600;
const BACKOFF_MAX_SECS: u64 = 1200;
const UPLOAD_WINDOW: Duration = Duration::from_secs(30 * 60);

/// 近 30 分钟真正完成 PUT 上传的轮次计数；内存保存、重启清零，不参与限流、合并、远端 bundle 或备份导出。
static RECENT_UPLOADS: StdMutex<VecDeque<Instant>> = StdMutex::new(VecDeque::new());

pub(crate) fn recent_upload_count() -> usize {
    let Ok(mut queue) = RECENT_UPLOADS.lock() else {
        return 0;
    };
    prune_uploads(&mut queue);
    queue.len()
}

fn record_upload() {
    let Ok(mut queue) = RECENT_UPLOADS.lock() else {
        return;
    };
    queue.push_back(Instant::now());
    prune_uploads(&mut queue);
}

/// 自动同步开关：配置缺失、损坏或未显式开启时都视为关闭；手动“立即同步”不受此开关影响。
pub(crate) fn auto_sync_enabled() -> bool {
    let Ok(root) = library_root() else {
        return false;
    };
    let Ok(guard) = storage::lock_storage() else {
        return false;
    };
    match read_config(&guard, &root) {
        Ok(Some(config)) => config.auto_sync.unwrap_or(false),
        _ => false,
    }
}

fn prune_uploads(queue: &mut VecDeque<Instant>) {
    while let Some(front) = queue.front() {
        if front.elapsed() >= UPLOAD_WINDOW {
            queue.pop_front();
        } else {
            break;
        }
    }
}

/// ±15% 抖动，避免同账号多台设备在同一秒一起发请求。
fn jittered(seconds: u64) -> Duration {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.subsec_nanos())
        .unwrap_or(0);
    let factor = 0.85 + 0.3 * (nanos as f64 / 1_000_000_000.0);
    Duration::from_millis((seconds as f64 * 1000.0 * factor) as u64)
}

/// 后台周期自动同步：进程存活期间按退避周期触发；进程被系统或用户杀掉后任务随之结束，不再补发。
pub(crate) fn spawn_auto_sync() {
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(Duration::from_secs(20)).await;
        let mut idle_streak: u64 = 0;
        loop {
            let interval = if idle_streak >= 6 {
                BACKOFF_MAX_SECS
            } else if idle_streak >= 3 {
                BACKOFF_FIRST_SECS
            } else {
                BASE_CHECK_SECS
            };
            tokio::time::sleep(jittered(interval)).await;
            if !auto_sync_enabled() {
                continue;
            }
            let root = match library_root() {
                Ok(root) => root,
                Err(_) => continue,
            };
            match sync_at(&root, &DefaultCredentialStore, &SYNC_LOCK).await {
                Ok(report) => {
                    if report.uploaded {
                        idle_streak = 0;
                    } else {
                        idle_streak = idle_streak.saturating_add(1);
                    }
                }
                Err(_) => idle_streak = idle_streak.saturating_add(1),
            }
        }
    });
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncReport {
    pub(super) downloaded: bool,
    pub(super) uploaded: bool,
    pub(super) favorites: usize,
    pub(super) playlists: usize,
    pub(super) history: usize,
    pub(super) last_synced_at: u64,
}

pub(super) async fn sync_at(
    root: &Path,
    credentials: &dyn CredentialStore,
    lock: &Mutex<()>,
) -> Result<SyncReport, String> {
    let _sync = lock
        .try_lock()
        .map_err(|_| "正在同步，请稍后再试。".to_owned())?;
    let (config, remote) = {
        let guard = storage::lock_storage()?;
        let config = read_config(&guard, root)?
            .ok_or_else(|| "请先配置 WebDAV 并重新输入密码。".to_owned())?;
        let target = config.target()?;
        let password = credentials
            .get_password(&target.keyring_account())?
            .ok_or_else(|| REENTER_PASSWORD.to_owned())?;
        (config, WebDav::new(target, password)?)
    };

    match sync_rounds(root, &config, &remote).await {
        Ok(report) => Ok(report),
        Err(error) => {
            if let Err(status_error) = record_error(root, &config.account_id, &error) {
                return Err(format!("{error} {status_error}"));
            }
            Err(error)
        }
    }
}

async fn sync_rounds(
    root: &Path,
    config: &SyncConfigFile,
    remote: &WebDav,
) -> Result<SyncReport, String> {
    for _ in 0..MAX_SYNC_ROUNDS {
        let fetched = remote.get().await?;
        let (remote_state, remote_clock) = match &fetched {
            Some(file) => SyncBundle::decode(&file.bytes)?,
            None => (SyncState::default(), 0),
        };
        let now = now_millis_u64();
        let has_etag = fetched
            .as_ref()
            .is_some_and(|file| file.metadata.etag.is_some());
        let (merged, clock) = commit_merge(
            root,
            &config.account_id,
            &remote_state,
            remote_clock,
            now,
            has_etag,
        )?;
        let mut report = SyncReport {
            downloaded: fetched.is_some(),
            uploaded: false,
            favorites: merged.snapshot.favorites.items.len(),
            playlists: merged.snapshot.playlists.playlists.len(),
            history: merged.snapshot.history.items.len(),
            last_synced_at: clock,
        };

        let metadata = match fetched {
            Some(file) if states_equivalent(&merged, &remote_state) => file.metadata,
            fetched => {
                let bytes = SyncBundle::encode(merged, &config.device_id, now, clock)?;
                let condition = match fetched.as_ref() {
                    Some(file) => match file.metadata.etag.as_deref() {
                        Some(etag) => PutCondition::IfMatch(etag),
                        None => PutCondition::Unconditional,
                    },
                    None => {
                        remote.ensure_directory().await?;
                        PutCondition::IfNoneMatch
                    }
                };
                match remote.put(bytes, condition).await? {
                    PutResult::Ok(metadata) => {
                        report.uploaded = true;
                        metadata
                    }
                    PutResult::PreconditionFailed => continue,
                }
            }
        };
        finish_sync(
            root,
            &config.account_id,
            remote.redact_cursor(metadata),
            clock,
        )?;
        if report.uploaded {
            record_upload();
        }
        return Ok(report);
    }
    Err("云端文件连续发生冲突，请重新同步。".to_owned())
}

fn encode_local_file(name: &str, value: &impl Serialize) -> Result<(String, Vec<u8>), String> {
    let bytes = serde_json::to_vec(value).map_err(|_| LOCAL_WRITE_FAILED.to_owned())?;
    Ok((name.to_owned(), bytes))
}

fn current_config(
    guard: &StorageGuard,
    root: &Path,
    account: &str,
) -> Result<Option<SyncConfigFile>, String> {
    Ok(read_config(guard, root)?.filter(|config| config.account_id == account))
}

fn commit_merge(
    root: &Path,
    account: &str,
    remote: &SyncState,
    remote_clock: u64,
    now: u64,
    has_etag: bool,
) -> Result<(SyncState, u64), String> {
    let guard = storage::lock_storage()?;
    if current_config(&guard, root, account)?.is_none() {
        return Err(CHANGED_CONFIG.to_owned());
    }
    #[cfg(not(test))]
    for file in [FAVORITES_FILE, PLAYLISTS_FILE, PLAY_HISTORY_FILE] {
        crate::library::migrate_legacy_file(&guard, file, &root.join(file))
            .map_err(|_| LOCAL_READ_FAILED.to_owned())?;
    }
    let mut meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE))
        .map_err(|_| LOCAL_READ_FAILED.to_owned())?;
    let local = SyncState {
        snapshot: SyncSnapshot {
            favorites: storage::read_json_or_default(&guard, &root.join(FAVORITES_FILE))
                .map_err(|_| LOCAL_READ_FAILED.to_owned())?,
            playlists: storage::read_json_or_default(&guard, &root.join(PLAYLISTS_FILE))
                .map_err(|_| LOCAL_READ_FAILED.to_owned())?,
            history: storage::read_json_or_default(&guard, &root.join(PLAY_HISTORY_FILE))
                .map_err(|_| LOCAL_READ_FAILED.to_owned())?,
        },
        tombstones: std::mem::take(&mut meta.tombstones),
    };
    let old_last_synced_at = meta.last_synced_at;
    // A missing resource or an unconditional overwrite cannot prove that a missing item was deleted.
    let mut merged = if has_etag {
        let (local, remote) = infer_deletions(&local, remote, old_last_synced_at);
        merge(&local, &remote)
    } else {
        merge(&local, remote)
    };
    merged.tombstones = prune_tombstones(merged.tombstones, now, old_last_synced_at);
    meta.advance_clock(max_timestamp_in_state(&merged));
    meta.advance_clock(remote_clock);
    if validate_ts_ms(meta.clock).is_none() {
        meta.tick();
    }
    meta.tombstones.clone_from(&merged.tombstones);
    if local.snapshot.favorites.version == 1 && merged.snapshot.favorites.version == 2 {
        backup_before_v2(&guard, &root.join(FAVORITES_FILE))?;
    }
    if local.snapshot.playlists.version == 1 && merged.snapshot.playlists.version == 2 {
        backup_before_v2(&guard, &root.join(PLAYLISTS_FILE))?;
    }
    let files = [
        encode_local_file(FAVORITES_FILE, &merged.snapshot.favorites)?,
        encode_local_file(PLAYLISTS_FILE, &merged.snapshot.playlists)?,
        encode_local_file(PLAY_HISTORY_FILE, &merged.snapshot.history)?,
        encode_local_file(SYNC_META_FILE, &meta)?,
    ];
    storage::staged_commit(&guard, root, &files).map_err(|_| LOCAL_WRITE_FAILED.to_owned())?;
    Ok((merged, meta.clock))
}

fn finish_sync(
    root: &Path,
    account: &str,
    remote: RemoteMetadata,
    clock: u64,
) -> Result<(), String> {
    let guard = storage::lock_storage()?;
    let Some(mut config) = current_config(&guard, root, account)? else {
        return Ok(());
    };
    let mut meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE))
        .map_err(|_| LOCAL_READ_FAILED.to_owned())?;
    meta.last_synced_at = Some(clock);
    config.remote_etag = remote.etag;
    config.remote_last_modified = remote.last_modified;
    config.remote_size = remote.size;
    config.last_result = SyncResult::Ok;
    config.last_error.clear();
    let files = [
        config.staged_file()?,
        encode_local_file(SYNC_META_FILE, &meta)?,
    ];
    storage::staged_commit(&guard, root, &files).map_err(|_| LOCAL_WRITE_FAILED.to_owned())
}

fn record_error(root: &Path, account: &str, message: &str) -> Result<(), String> {
    let guard = storage::lock_storage()?;
    if let Some(mut config) = current_config(&guard, root, account)? {
        config.last_result = SyncResult::Error;
        config.last_error = message.to_owned();
        storage::write_json_atomic(&guard, &root.join(SYNC_CONFIG_FILE), &config)
            .map_err(|_| "无法保存 WebDAV 同步结果。".to_owned())?;
    }
    Ok(())
}
