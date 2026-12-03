pub(super) mod bundle;
pub(super) mod config;
mod credentials;
pub(crate) mod merge;
pub(crate) mod meta;
pub(crate) mod pos;
mod run;
#[cfg(test)]
mod tests;
mod webdav;

use crate::library::library_root;
use config::{set_auto_sync, SyncConfigView, SyncTarget};
use credentials::{CredentialStore, DefaultCredentialStore};
use run::{SyncReport, SYNC_LOCK};
use serde::Serialize;
use std::path::Path;
use webdav::WebDav;

pub(crate) use run::spawn_auto_sync;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncConnectionTestResult {
    ok: bool,
    message: String,
}

#[tauri::command]
pub(crate) fn get_sync_config() -> Result<SyncConfigView, String> {
    config::get_config(&library_root()?, &DefaultCredentialStore)
}

#[tauri::command]
pub(crate) fn save_sync_config(
    url: String,
    remote_dir: String,
    username: String,
    password: Option<String>,
) -> Result<SyncConfigView, String> {
    let target = SyncTarget::new(&url, &remote_dir, &username)?;
    config::save_config(
        &library_root()?,
        &DefaultCredentialStore,
        target,
        password.as_deref(),
    )
}

#[tauri::command]
pub(crate) async fn test_sync_connection(
    url: String,
    remote_dir: String,
    username: String,
    password: Option<String>,
) -> Result<SyncConnectionTestResult, String> {
    let target = SyncTarget::new(&url, &remote_dir, &username)?;
    test_connection_at(&library_root()?, &DefaultCredentialStore, target, password).await
}

async fn test_connection_at(
    root: &Path,
    credentials: &dyn CredentialStore,
    target: SyncTarget,
    password: Option<String>,
) -> Result<SyncConnectionTestResult, String> {
    let password = config::connection_password(root, credentials, &target, password)?;
    let has_remote_dir = !target.remote_dir.is_empty();
    let remote = WebDav::new(target, password)?;
    let result = remote.probe().await;
    Ok(match result {
        Ok(Some(_)) => SyncConnectionTestResult {
            ok: true,
            message: "WebDAV 连接成功。".to_owned(),
        },
        Ok(None) if has_remote_dir => match remote.ensure_directory().await {
            Ok(()) => SyncConnectionTestResult {
                ok: true,
                message: "WebDAV 连接成功，已创建远端目录。".to_owned(),
            },
            Err(message) => SyncConnectionTestResult { ok: false, message },
        },
        Ok(None) => SyncConnectionTestResult {
            ok: false,
            message: "WebDAV 路径不存在（HTTP 404）。".to_owned(),
        },
        Err(message) => SyncConnectionTestResult { ok: false, message },
    })
}

#[tauri::command]
pub(crate) async fn sync_now() -> Result<SyncReport, String> {
    run::sync_at(&library_root()?, &DefaultCredentialStore, &SYNC_LOCK).await
}

#[tauri::command]
pub(crate) fn clear_sync_credentials() -> Result<SyncConfigView, String> {
    config::clear_credentials(&library_root()?, &DefaultCredentialStore)
}

#[tauri::command]
pub(crate) fn set_sync_auto_sync(enabled: bool) -> Result<SyncConfigView, String> {
    set_auto_sync(&library_root()?, &DefaultCredentialStore, enabled)
}

#[tauri::command]
pub(crate) fn get_recent_sync_uploads() -> usize {
    run::recent_upload_count()
}
