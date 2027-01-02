use super::credentials::CredentialStore;
use super::meta::{read_sync_meta_at, SyncMetaFile};
use crate::library::SYNC_META_FILE;
use crate::storage::{self, StorageGuard};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::io::ErrorKind;
use std::path::Path;
use uuid::Uuid;

pub(crate) const SYNC_CONFIG_FILE: &str = "sync-config.json";
pub(super) const REENTER_PASSWORD: &str = "请重新输入密码。";
const CONFIG_VERSION: u32 = 1;
const INVALID_CONFIG: &str = "WebDAV 同步配置损坏或版本不受支持。";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SyncConfigFile {
    version: u32,
    url: String,
    remote_dir: String,
    username: String,
    pub(super) device_id: String,
    pub(super) account_id: String,
    pub(super) remote_etag: Option<String>,
    pub(super) remote_last_modified: Option<String>,
    pub(super) remote_size: Option<u64>,
    pub(super) last_result: SyncResult,
    pub(super) last_error: String,
    #[serde(default = "default_auto_sync")]
    pub(super) auto_sync: bool,
    #[serde(default = "default_check_interval")]
    pub(super) check_interval_minutes: u32,
}

fn default_auto_sync() -> bool {
    true
}

fn default_check_interval() -> u32 {
    10
}

fn validate_check_interval(minutes: u32) -> Result<u32, String> {
    match minutes {
        5 | 10 | 30 => Ok(minutes),
        _ => Err("自动同步检查间隔仅支持 5、10 或 30 分钟。".to_owned()),
    }
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum SyncResult {
    #[default]
    Idle,
    Ok,
    Error,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum SyncScheduleStatus {
    #[default]
    Unconfigured,
    Synced,
    Syncing,
    Dirty,
    Error,
    PausedAuth,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncConfigView {
    #[serde(skip)]
    pub(super) account_id: String,
    url: String,
    remote_dir: String,
    username: String,
    has_password: bool,
    pub(super) configured: bool,
    device_id: String,
    last_synced_at: Option<u64>,
    pub(super) last_result: SyncResult,
    pub(super) last_error: String,
    pub(super) auto_sync: bool,
    pub(super) check_interval_minutes: u32,
    pub(super) status: SyncScheduleStatus,
    pub(super) has_pending_changes: bool,
    pub(super) next_check_at: Option<u64>,
}

impl SyncConfigView {
    fn unconfigured(meta: &SyncMetaFile) -> Self {
        Self {
            account_id: String::new(),
            url: String::new(),
            remote_dir: String::new(),
            username: String::new(),
            has_password: false,
            configured: false,
            device_id: String::new(),
            last_synced_at: None,
            last_result: SyncResult::Idle,
            last_error: String::new(),
            auto_sync: default_auto_sync(),
            check_interval_minutes: default_check_interval(),
            status: SyncScheduleStatus::Unconfigured,
            has_pending_changes: meta.has_pending_changes(),
            next_check_at: None,
        }
    }
}

pub(super) struct SyncTarget {
    pub(super) base_url: Url,
    pub(super) remote_dir: String,
    pub(super) username: String,
}

fn parse_webdav_url(input: &str) -> Result<Url, String> {
    let input = input.trim();
    let (_, remainder) = input
        .split_once("://")
        .ok_or_else(|| "WebDAV 地址无效。".to_owned())?;
    if input.contains('\\') {
        return Err("WebDAV 地址无效。".to_owned());
    }
    let authority = remainder.split(['/', '?', '#']).next().unwrap_or_default();
    let mut url = Url::parse(input).map_err(|_| "WebDAV 地址无效。".to_owned())?;
    if authority.contains('@') || !url.username().is_empty() || url.password().is_some() {
        return Err("WebDAV 地址不能包含用户名或密码。".to_owned());
    }
    if authority.is_empty()
        || url.host().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("WebDAV 地址无效。".to_owned());
    }
    // Append directories to this base without changing existing URL escapes.
    while url.path().ends_with('/') && url.path() != "/" {
        url.path_segments_mut()
            .map_err(|_| "WebDAV 地址无效。".to_owned())?
            .pop_if_empty();
    }
    Ok(url)
}

pub(super) fn validate_webdav_url(input: &str) -> Result<Url, String> {
    let url = parse_webdav_url(input)?;
    #[cfg(all(target_os = "android", debug_assertions, not(test)))]
    if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") {
        return Ok(url);
    }
    if url.scheme() != "https" {
        return Err("WebDAV 地址必须使用 HTTPS。".to_owned());
    }
    Ok(url)
}

#[cfg(test)]
fn validate_loopback_url(input: &str) -> Result<Url, String> {
    let url = parse_webdav_url(input)?;
    if url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
    {
        Ok(url)
    } else {
        validate_webdav_url(input)
    }
}

impl SyncTarget {
    pub(super) fn new(url: &str, remote_dir: &str, username: &str) -> Result<Self, String> {
        Self::from_url(validate_webdav_url(url)?, remote_dir, username)
    }

    #[cfg(test)]
    pub(super) fn loopback(url: &str, remote_dir: &str, username: &str) -> Result<Self, String> {
        Self::from_url(validate_loopback_url(url)?, remote_dir, username)
    }

    fn from_url(base_url: Url, remote_dir: &str, username: &str) -> Result<Self, String> {
        let parts: Vec<&str> = remote_dir
            .trim()
            .split('/')
            .filter(|part| !part.is_empty())
            .collect();
        if parts.iter().any(|part| {
            matches!(*part, "." | "..") || part.contains('\\') || part.chars().any(char::is_control)
        }) {
            return Err("WebDAV 远端目录无效。".to_owned());
        }
        let username = username.trim();
        if username.is_empty() || username.contains(':') || username.chars().any(char::is_control) {
            return Err("WebDAV 用户名无效。".to_owned());
        }
        Ok(Self {
            base_url,
            remote_dir: parts.join("/"),
            username: username.to_owned(),
        })
    }

    fn account_id(&self) -> String {
        format!("{}\n{}\n{}", self.base_url, self.remote_dir, self.username)
    }

    pub(super) fn keyring_account(&self) -> String {
        let host = self.base_url.host_str().expect("validated WebDAV host");
        let host = match self.base_url.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_owned(),
        };
        format!("{host}\n{}", self.username)
    }
}

impl SyncConfigFile {
    pub(super) fn target(&self) -> Result<SyncTarget, String> {
        #[cfg(not(test))]
        let target = SyncTarget::new(&self.url, &self.remote_dir, &self.username);
        #[cfg(test)]
        let target = SyncTarget::loopback(&self.url, &self.remote_dir, &self.username);
        target
    }

    pub(super) fn staged_file(&self) -> Result<(String, Vec<u8>), String> {
        let bytes =
            serde_json::to_vec(self).map_err(|_| "无法编码 WebDAV 同步配置。".to_owned())?;
        Ok((SYNC_CONFIG_FILE.to_owned(), bytes))
    }
}

pub(super) fn read_config(
    guard: &StorageGuard,
    root: &Path,
) -> Result<Option<SyncConfigFile>, String> {
    let path = root.join(SYNC_CONFIG_FILE);
    let raw = match storage::read(guard, &path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法读取 WebDAV 同步配置。".to_owned()),
    };
    let config: SyncConfigFile =
        serde_json::from_slice(&raw).map_err(|_| INVALID_CONFIG.to_owned())?;
    validate_check_interval(config.check_interval_minutes)?;
    if config.version != CONFIG_VERSION
        || Uuid::parse_str(&config.device_id).is_err()
        || !config
            .target()
            .is_ok_and(|target| config.account_id == target.account_id())
    {
        return Err(INVALID_CONFIG.to_owned());
    }
    Ok(Some(config))
}

fn config_view(config: SyncConfigFile, has_password: bool, meta: &SyncMetaFile) -> SyncConfigView {
    SyncConfigView {
        account_id: config.account_id,
        url: config.url,
        remote_dir: config.remote_dir,
        username: config.username,
        has_password,
        configured: has_password,
        device_id: config.device_id,
        last_synced_at: meta.last_synced_at,
        last_result: config.last_result,
        last_error: config.last_error,
        auto_sync: config.auto_sync,
        check_interval_minutes: config.check_interval_minutes,
        status: SyncScheduleStatus::Unconfigured,
        has_pending_changes: meta.has_pending_changes(),
        next_check_at: None,
    }
}

pub(super) fn get_config(
    root: &Path,
    credentials: &dyn CredentialStore,
) -> Result<SyncConfigView, String> {
    let guard = storage::lock_storage()?;
    let meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE))?;
    let Some(config) = read_config(&guard, root)? else {
        return Ok(SyncConfigView::unconfigured(&meta));
    };
    let has_password = credentials
        .get_password(&config.target()?.keyring_account())?
        .is_some();
    Ok(config_view(config, has_password, &meta))
}

pub(super) fn save_config(
    root: &Path,
    credentials: &dyn CredentialStore,
    target: SyncTarget,
    password: Option<&str>,
    auto_sync: Option<bool>,
    check_interval_minutes: Option<u32>,
) -> Result<SyncConfigView, String> {
    let check_interval_minutes = check_interval_minutes
        .map(validate_check_interval)
        .transpose()?;
    let guard = storage::lock_storage()?;
    let previous = read_config(&guard, root)?;
    let url = target.base_url.as_str();
    let password = password.filter(|value| !value.trim().is_empty());
    if password.is_none()
        && !previous
            .as_ref()
            .is_some_and(|old| old.url == url && old.username == target.username)
    {
        return Err(REENTER_PASSWORD.to_owned());
    }

    let account_id = target.account_id();
    let keyring_account = target.keyring_account();
    let mut files = Vec::new();
    let mut meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE))?;
    let auto_sync = auto_sync.unwrap_or_else(|| {
        previous
            .as_ref()
            .map_or_else(default_auto_sync, |c| c.auto_sync)
    });
    let check_interval_minutes = check_interval_minutes.unwrap_or_else(|| {
        previous
            .as_ref()
            .map_or_else(default_check_interval, |c| c.check_interval_minutes)
    });
    let mut config = match previous {
        Some(config) if config.account_id == account_id => config,
        old => {
            meta.last_synced_at = None;
            files.push((
                SYNC_META_FILE.to_owned(),
                serde_json::to_vec(&meta).map_err(|_| "无法编码同步状态。".to_owned())?,
            ));
            SyncConfigFile {
                version: CONFIG_VERSION,
                url: url.to_owned(),
                remote_dir: target.remote_dir,
                username: target.username,
                device_id: old
                    .map_or_else(|| Uuid::new_v4().to_string(), |config| config.device_id),
                account_id,
                remote_etag: None,
                remote_last_modified: None,
                remote_size: None,
                last_result: SyncResult::Idle,
                last_error: String::new(),
                auto_sync,
                check_interval_minutes,
            }
        }
    };
    config.auto_sync = auto_sync;
    config.check_interval_minutes = check_interval_minutes;
    files.push(config.staged_file()?);
    let previous_password = credentials.get_password(&keyring_account);
    if let Some(password) = password {
        credentials.set_password(&keyring_account, password)?;
    } else if previous_password.as_ref().map_err(Clone::clone)?.is_none() {
        return Err(REENTER_PASSWORD.to_owned());
    }
    if let Err(error) = storage::staged_commit(&guard, root, &files) {
        // 保留提交清单时下次会补完新配置，密码也要保留新值。
        if password.is_some() && !error.contains("稍后会自动完成") {
            let restored = previous_password.and_then(|previous| match previous {
                Some(old) => credentials.set_password(&keyring_account, &old),
                None => credentials.delete_password(&keyring_account),
            });
            if restored.is_err() {
                return Err(format!("{error} 原 WebDAV 凭据未能恢复，请重新输入密码。"));
            }
        }
        return Err(error);
    }
    Ok(config_view(config, true, &meta))
}

pub(super) fn set_auto_settings(
    root: &Path,
    credentials: &dyn CredentialStore,
    auto_sync: bool,
    check_interval_minutes: u32,
) -> Result<SyncConfigView, String> {
    let check_interval_minutes = validate_check_interval(check_interval_minutes)?;
    let guard = storage::lock_storage()?;
    let mut config = read_config(&guard, root)?.ok_or_else(|| "请先配置 WebDAV。".to_owned())?;
    let has_password = credentials
        .get_password(&config.target()?.keyring_account())?
        .is_some();
    let meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE))?;
    config.auto_sync = auto_sync;
    config.check_interval_minutes = check_interval_minutes;
    storage::write_json_atomic(&guard, &root.join(SYNC_CONFIG_FILE), &config)?;
    Ok(config_view(config, has_password, &meta))
}

pub(super) fn clear_credentials(
    root: &Path,
    credentials: &dyn CredentialStore,
) -> Result<SyncConfigView, String> {
    let guard = storage::lock_storage()?;
    let meta = read_sync_meta_at(&guard, &root.join(SYNC_META_FILE))?;
    if let Some(config) = read_config(&guard, root)? {
        credentials.delete_password(&config.target()?.keyring_account())?;
        storage::remove_file(&guard, root.join(SYNC_CONFIG_FILE))
            .map_err(|_| "无法删除 WebDAV 同步配置。".to_owned())?;
    }
    Ok(SyncConfigView::unconfigured(&meta))
}

pub(super) fn connection_password(
    root: &Path,
    credentials: &dyn CredentialStore,
    target: &SyncTarget,
    password: Option<String>,
) -> Result<String, String> {
    if let Some(password) = password.filter(|value| !value.trim().is_empty()) {
        return Ok(password);
    }
    let guard = storage::lock_storage()?;
    if read_config(&guard, root)?.is_some_and(|config| config.account_id == target.account_id()) {
        if let Some(password) = credentials.get_password(&target.keyring_account())? {
            return Ok(password);
        }
    }
    Err(REENTER_PASSWORD.to_owned())
}
