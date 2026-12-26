pub(super) mod bundle;
pub(super) mod config;
mod credentials;
pub(crate) mod merge;
pub(crate) mod meta;
pub(crate) mod pos;
mod run;
mod scheduler;
#[cfg(test)]
mod tests;
mod webdav;

use crate::library::library_root;
use config::{SyncConfigView, SyncTarget};
use credentials::{CredentialStore, KeyringCredentialStore};
use run::{SyncReport, SYNC_LOCK};
use scheduler::{
    should_sync_before_exit, Clock, ExitCoordinator, RequestBudget, SyncStatusEvent,
    EXIT_SYNC_TIMEOUT, SCHEDULER,
};
use serde::Serialize;
use std::path::Path;
use std::sync::LazyLock;
use tauri::{AppHandle, Emitter, Window};
use webdav::WebDav;

const MAIN_WINDOW_LABEL: &str = "main";
static EXIT_SYNC: LazyLock<ExitCoordinator> = LazyLock::new(ExitCoordinator::default);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncConnectionTestResult {
    ok: bool,
    message: String,
}

#[cfg_attr(target_os = "android", tauri::command(async))]
#[cfg_attr(not(target_os = "android"), tauri::command)]
pub(crate) fn get_sync_config() -> Result<SyncConfigView, String> {
    get_sync_status()
}

#[cfg_attr(target_os = "android", tauri::command(async))]
#[cfg_attr(not(target_os = "android"), tauri::command)]
pub(crate) fn save_sync_config(
    app: AppHandle,
    url: String,
    remote_dir: String,
    username: String,
    password: Option<String>,
    auto_sync: Option<bool>,
    check_interval_minutes: Option<u32>,
) -> Result<SyncConfigView, String> {
    let target = SyncTarget::new(&url, &remote_dir, &username)?;
    let root = library_root()?;
    SCHEDULER.configure(
        || {
            config::save_config(
                &root,
                &KeyringCredentialStore,
                target,
                password.as_deref(),
                auto_sync,
                check_interval_minutes,
            )
        },
        true,
        &|event| emit_status(&app, event),
    )
}

#[cfg_attr(target_os = "android", tauri::command(async))]
#[cfg_attr(not(target_os = "android"), tauri::command)]
pub(crate) fn set_sync_auto_settings(
    app: AppHandle,
    auto_sync: bool,
    check_interval_minutes: u32,
) -> Result<SyncConfigView, String> {
    let root = library_root()?;
    SCHEDULER.configure(
        || {
            config::set_auto_settings(
                &root,
                &KeyringCredentialStore,
                auto_sync,
                check_interval_minutes,
            )
        },
        false,
        &|event| emit_status(&app, event),
    )
}

#[cfg_attr(target_os = "android", tauri::command(async))]
#[cfg_attr(not(target_os = "android"), tauri::command)]
pub(crate) fn get_sync_status() -> Result<SyncConfigView, String> {
    SCHEDULER.view(&library_root()?, &KeyringCredentialStore)
}

#[tauri::command]
pub(crate) async fn test_sync_connection(
    url: String,
    remote_dir: String,
    username: String,
    password: Option<String>,
) -> Result<SyncConnectionTestResult, String> {
    let target = SyncTarget::new(&url, &remote_dir, &username)?;
    test_connection_at(
        &library_root()?,
        &KeyringCredentialStore,
        target,
        password,
        &SCHEDULER.budget,
    )
    .await
}

async fn test_connection_at(
    root: &Path,
    credentials: &dyn CredentialStore,
    target: SyncTarget,
    password: Option<String>,
    budget: &RequestBudget,
) -> Result<SyncConnectionTestResult, String> {
    let password = config::connection_password(root, credentials, &target, password)?;
    let has_remote_dir = !target.remote_dir.is_empty();
    let remote = WebDav::new(target, password)?.with_budget(budget, false);
    let result = remote.probe_directory().await;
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
            Err(error) => SyncConnectionTestResult {
                ok: false,
                message: error.to_string(),
            },
        },
        Ok(None) => SyncConnectionTestResult {
            ok: false,
            message: "WebDAV 路径不存在（HTTP 404）。".to_owned(),
        },
        Err(error) => SyncConnectionTestResult {
            ok: false,
            message: error.to_string(),
        },
    })
}

#[tauri::command]
pub(crate) async fn sync_now(app: AppHandle) -> Result<SyncReport, String> {
    SCHEDULER
        .manual(
            &library_root()?,
            &KeyringCredentialStore,
            &SYNC_LOCK,
            &|event| emit_status(&app, event),
        )
        .await
}

#[cfg_attr(target_os = "android", tauri::command(async))]
#[cfg_attr(not(target_os = "android"), tauri::command)]
pub(crate) fn clear_sync_credentials(app: AppHandle) -> Result<SyncConfigView, String> {
    let root = library_root()?;
    SCHEDULER.configure(
        || config::clear_credentials(&root, &KeyringCredentialStore),
        false,
        &|event| emit_status(&app, event),
    )
}

fn emit_status(app: &AppHandle, event: SyncStatusEvent) {
    if app
        .emit_to(MAIN_WINDOW_LABEL, "sync-status-changed", &event)
        .is_err()
    {
        log_failure!("[sync] 无法发送同步状态。");
    }
}

#[cfg(target_os = "android")]
pub(crate) fn set_foreground(active: bool) {
    SCHEDULER.set_foreground(active);
}

pub(crate) fn start_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        match library_root() {
            Ok(root) => {
                SCHEDULER
                    .run(&root, &KeyringCredentialStore, &SYNC_LOCK, |event| {
                        emit_status(&app, event);
                    })
                    .await
            }
            Err(_) => log_failure!("[sync] 无法读取本地资料库目录。"),
        }
    });
}

#[derive(Clone, Serialize)]
struct SyncExitNotice {
    active: bool,
}

fn emit_exit_notice(window: &Window, active: bool) {
    if window
        .emit_to(
            MAIN_WINDOW_LABEL,
            "sync-exit-notice",
            SyncExitNotice { active },
        )
        .is_err()
    {
        log_failure!("[sync] 无法发送退出前同步状态。");
    }
}

pub(crate) fn on_main_close(window: &Window, api: &tauri::CloseRequestApi) {
    let clock = Clock::Real;
    let deadline = clock.now() + EXIT_SYNC_TIMEOUT;
    if EXIT_SYNC.request_close(
        || get_sync_status().is_ok_and(|view| should_sync_before_exit(&view)),
        || api.prevent_close(),
        &|active| emit_exit_notice(window, active),
    ) {
        let window = window.clone();
        tauri::async_runtime::spawn(async move {
            EXIT_SYNC
                .finish(
                    clock,
                    deadline,
                    async {
                        SCHEDULER
                            .sync_before_exit(&library_root()?, &KeyringCredentialStore, &SYNC_LOCK)
                            .await
                    },
                    |active| emit_exit_notice(&window, active),
                    || {
                        if window.close().is_err() {
                            log_failure!("[sync] 无法关闭主窗口。");
                        }
                    },
                )
                .await;
        });
    }
}
