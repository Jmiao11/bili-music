pub(crate) mod merge;
pub(crate) mod run;
pub(crate) mod vault;
pub(crate) mod webdav;

use super::favorites::FavoritesFile;
use super::history::PlayHistoryFile;
use super::playlists::PlaylistsFile;
use self::vault::DeletedList;
use super::{
    library_file_path, read_json_or_default, write_json_atomic, Versioned,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub(crate) const CONFIG_FILE: &str = "sync-config.json";
pub(crate) const BUNDLE_FORMAT: &str = "bili-music-sync";
pub(crate) const BUNDLE_VERSION: u32 = 1;
pub(crate) const MAX_BUNDLE_BYTES: usize = 8 * 1024 * 1024;

/// 一次同步里的完整资料库快照：三份数据加删除清单。
pub(crate) struct Vault {
    pub(crate) favorites: FavoritesFile,
    pub(crate) playlists: PlaylistsFile,
    pub(crate) history: PlayHistoryFile,
    pub(crate) deleted: DeletedList,
}

/// 云端存储配置。密码是坚果云单独生成的应用密码，只存在本机。
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct SyncConfig {
    pub(crate) url: String,
    pub(crate) username: String,
    pub(crate) password: String,
    pub(crate) directory: String,
    pub(crate) device_id: String,
    pub(crate) auto_seconds: u64,
    pub(crate) last_etag: String,
    pub(crate) revision: u64,
    pub(crate) last_sync_at: String,
    pub(crate) last_error: String,
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            url: "https://dav.jianguoyun.com/dav/".to_owned(),
            username: String::new(),
            password: String::new(),
            directory: "bili-music".to_owned(),
            device_id: String::new(),
            auto_seconds: 0,
            last_etag: String::new(),
            revision: 0,
            last_sync_at: String::new(),
            last_error: String::new(),
        }
    }
}

impl SyncConfig {
    pub(crate) fn configured(&self) -> bool {
        !self.url.trim().is_empty()
            && !self.username.trim().is_empty()
            && !self.password.trim().is_empty()
    }

    /// 首次保存时分配设备标识；已存在则保持稳定。
    pub(crate) fn ensure_device_id(&mut self) {
        if self.device_id.trim().is_empty() {
            self.device_id = format!("win-{}", uuid::Uuid::new_v4().simple());
        }
    }

    pub(crate) fn normalize(&mut self) {
        self.url = self.url.trim().to_owned();
        if !self.url.ends_with('/') && !self.url.is_empty() {
            self.url.push('/');
        }
        self.username = self.username.trim().to_owned();
        self.directory = self.directory.trim_matches('/').trim().to_owned();
        if self.directory.is_empty() {
            self.directory = "bili-music".to_owned();
        }
        if self.auto_seconds > 600 {
            self.auto_seconds = 600;
        }
        self.ensure_device_id();
    }
}

pub(crate) fn config_path(guard: &crate::storage::StorageGuard) -> Result<PathBuf, String> {
    library_file_path(guard, CONFIG_FILE)
}

pub(crate) fn read_config(
    guard: &crate::storage::StorageGuard,
) -> Result<SyncConfig, String> {
    read_json_or_default(guard, &config_path(guard)?)
}

pub(crate) fn write_config(
    guard: &crate::storage::StorageGuard,
    config: &SyncConfig,
) -> Result<(), String> {
    let path = config_path(guard)?;
    write_json_atomic(guard, &path, config)
}

impl Versioned for SyncConfig {
    fn version(&self) -> u32 {
        1
    }
}

/// 云端那一份文件。
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Bundle {
    pub(crate) format: String,
    pub(crate) version: u32,
    pub(crate) device: String,
    pub(crate) revision: u64,
    pub(crate) generated_at: String,
    pub(crate) favorites: FavoritesFile,
    pub(crate) playlists: PlaylistsFile,
    pub(crate) history: PlayHistoryFile,
    pub(crate) deleted: DeletedList,
}

pub(crate) fn build_bundle(vault: &Vault, device: &str, revision: u64) -> Bundle {
    Bundle {
        format: BUNDLE_FORMAT.to_owned(),
        version: BUNDLE_VERSION,
        device: device.to_owned(),
        revision,
        generated_at: super::now_string(),
        favorites: FavoritesFile {
            version: vault.favorites.version,
            items: vault.favorites.items.iter().map(Clone::clone).collect(),
            times: vault.favorites.times.clone(),
            order_at: vault.favorites.order_at.clone(),
        },
        playlists: PlaylistsFile {
            version: vault.playlists.version,
            playlists: vault.playlists.playlists.iter().map(Clone::clone).collect(),
            times: vault.playlists.times.clone(),
            order_at: vault.playlists.order_at.clone(),
        },
        history: PlayHistoryFile {
            version: vault.history.version,
            items: vault.history.items.iter().map(Clone::clone).collect(),
        },
        deleted: DeletedList {
            version: vault.deleted.version,
            items: vault.deleted.items.iter().map(Clone::clone).collect(),
        },
    }
}

pub(crate) fn encode_bundle(bundle: &Bundle) -> Result<Vec<u8>, String> {
    serde_json::to_vec(bundle).map_err(|_| "无法编码云同步数据。".to_owned())
}

pub(crate) fn decode_bundle(bytes: &[u8]) -> Result<Bundle, String> {
    if bytes.len() > MAX_BUNDLE_BYTES {
        return Err("云端同步文件超过 8 MB，已拒绝导入。".to_owned());
    }
    let bundle: Bundle =
        serde_json::from_slice(bytes).map_err(|_| "云端同步文件格式无效。".to_owned())?;
    if bundle.format != BUNDLE_FORMAT {
        return Err("云端文件不是本应用的同步数据。".to_owned());
    }
    if bundle.version != BUNDLE_VERSION {
        return Err(format!(
            "云端同步数据版本 {} 暂不支持。",
            bundle.version
        ));
    }
    Ok(bundle)
}

pub(crate) fn vault_from_bundle(bundle: Bundle) -> Vault {
    Vault {
        favorites: bundle.favorites,
        playlists: bundle.playlists,
        history: bundle.history,
        deleted: bundle.deleted,
    }
}
