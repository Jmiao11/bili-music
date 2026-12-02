use super::bundle::{states_equivalent, SyncBundle};
use super::config::{read_config, SyncConfigFile, SyncResult, REENTER_PASSWORD, SYNC_CONFIG_FILE};
use super::credentials::CredentialStore;
use super::merge::{
    infer_deletions, max_timestamp_in_state, merge, prune_tombstones, SyncSnapshot, SyncState,
};
use super::meta::{read_sync_meta_at, validate_ts_ms};
use super::scheduler::RequestBudget;
use super::webdav::{PutCondition, PutResult, RemoteMetadata, SyncError, WebDav};
use crate::library::entries::backup_before_v2;
use crate::library::{
    now_millis_u64, FAVORITES_FILE, PLAYLISTS_FILE, PLAY_HISTORY_FILE, SYNC_META_FILE,
};
use crate::storage::{self, StorageGuard};
use serde::Serialize;
use std::path::Path;
use tokio::sync::{Mutex, MutexGuard};

pub(super) static SYNC_LOCK: Mutex<()> = Mutex::const_new(());
pub(super) const SYNC_BUSY: &str = "正在同步，请稍后再试。";
const MAX_SYNC_ROUNDS: usize = 3;
const CHANGED_CONFIG: &str = "WebDAV 配置已更改，请重新同步。";
const LOCAL_READ_FAILED: &str = "无法读取本地同步资料库。";
const LOCAL_WRITE_FAILED: &str = "无法保存本地同步资料库。";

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
    _lock: &MutexGuard<'_, ()>,
    budget: &RequestBudget,
    limited: bool,
    library_updated: &mut bool,
    expected_account_id: Option<&str>,
) -> Result<SyncReport, SyncError> {
    let (config, remote) = {
        let guard = storage::lock_storage()?;
        let config = read_config(&guard, root)?
            .ok_or_else(|| "请先配置 WebDAV 并重新输入密码。".to_owned())?;
        if expected_account_id.is_some_and(|account| config.account_id != account) {
            return Err(CHANGED_CONFIG.to_owned().into());
        }
        let target = config.target()?;
        let password = credentials
            .get_password(&target.keyring_account())?
            .ok_or_else(|| REENTER_PASSWORD.to_owned())?;
        (
            config,
            WebDav::new(target, password)?.with_budget(budget, limited),
        )
    };

    match sync_rounds(root, &config, &remote, library_updated).await {
        Ok(report) => Ok(report),
        Err(error)
            if matches!(error, SyncError::BudgetExhausted) || (limited && error.is_auth()) =>
        {
            Err(error)
        }
        Err(error) => {
            if let Err(status_error) = record_error(root, &config.account_id, &error.to_string()) {
                return Err(format!("{error} {status_error}").into());
            }
            Err(error)
        }
    }
}

async fn sync_rounds(
    root: &Path,
    config: &SyncConfigFile,
    remote: &WebDav<'_>,
    library_updated: &mut bool,
) -> Result<SyncReport, SyncError> {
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
        let (merged, clock, content_changed) = commit_merge(
            root,
            &config.account_id,
            &remote_state,
            remote_clock,
            now,
            has_etag,
        )?;
        *library_updated |= fetched.is_some() && content_changed;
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
        return Ok(report);
    }
    Err("云端文件连续发生冲突，请重新同步。".to_owned().into())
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
) -> Result<(SyncState, u64, bool), String> {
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
    let content_changed = local.snapshot.favorites.items != merged.snapshot.favorites.items
        || local.snapshot.playlists.playlists != merged.snapshot.playlists.playlists
        || local.snapshot.history.items != merged.snapshot.history.items;
    storage::staged_commit(&guard, root, &files).map_err(|_| LOCAL_WRITE_FAILED.to_owned())?;
    Ok((merged, meta.clock, content_changed))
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
