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
    /// 云端地址，已包含目标目录，例如 `https://dav.jianguoyun.com/dav/bili-music-sync`。
    pub(crate) url: String,
    pub(crate) username: String,
    pub(crate) password: String,
    /// 旧格式的目录字段，仅用于兼容读取，迁移后清空。
    pub(crate) directory: String,
    pub(crate) device_id: String,
    /// 旧字段，仅用于兼容读取，迁移后由 `check_seconds` 取代。
    pub(crate) auto_seconds: u64,
    /// 检查间隔：每隔这么久查一次云端元数据；0 表示关闭自动检查。
    pub(crate) check_seconds: u64,
    /// 改动后上传延迟：本地变化静默这么久后同步；0 表示改动后立刻同步。
    pub(crate) debounce_seconds: u64,
    /// 空闲退避：连续多次检查无变化时把检查间隔拉长。
    pub(crate) backoff_enabled: bool,
    pub(crate) backoff_first_seconds: u64,
    pub(crate) backoff_max_seconds: u64,
    /// 单设备限流：每 30 分钟最多发固定数量的请求。
    pub(crate) throttle_enabled: bool,
    /// 退出前补同步：默认关闭。
    pub(crate) sync_on_exit: bool,
    pub(crate) last_etag: String,
    /// 云端文件大小与修改时间；坚果云的 PROPFIND 不回 ETag，只能靠这两个。
    pub(crate) last_modified: String,
    pub(crate) last_size: u64,
    pub(crate) revision: u64,
    pub(crate) last_sync_at: String,
    /// 最近一次云端元数据检查时间。
    pub(crate) last_check_at: String,
    /// 上次同步完成时四个数据文件里最新的修改时间（毫秒），用于判断本地有没有改动。
    pub(crate) last_local_mtime: String,
    pub(crate) last_error: String,
}

/// 0 保留为“关闭”，其余限制在合理区间，避免配置里出现离谱的间隔。
pub(crate) fn clamp_seconds(value: u64, min: u64, max: u64) -> u64 {
    if value == 0 {
        return 0;
    }
    value.clamp(min.max(1), max)
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            url: "https://dav.jianguoyun.com/dav/bili-music-sync".to_owned(),
            username: String::new(),
            password: String::new(),
            directory: String::new(),
            device_id: String::new(),
            auto_seconds: 0,
            check_seconds: 300,
            debounce_seconds: 600,
            backoff_enabled: true,
            backoff_first_seconds: 600,
            backoff_max_seconds: 1200,
            throttle_enabled: true,
            sync_on_exit: false,
            last_etag: String::new(),
            last_modified: String::new(),
            last_size: 0,
            revision: 0,
            last_sync_at: String::new(),
            last_check_at: String::new(),
            last_local_mtime: String::new(),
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
        self.url = self.url.trim().trim_end_matches('/').to_owned();
        // 旧配置是“地址 + 目录”两栏，迁移成一条包含目录的地址。
        let directory = self.directory.trim_matches('/').trim().to_owned();
        if !directory.is_empty() && !self.url.is_empty() {
            let suffix = format!("/{directory}");
            if !self.url.ends_with(&suffix) {
                self.url.push_str(&suffix);
            }
        }
        self.directory.clear();
        self.username = self.username.trim().to_owned();
        if self.check_seconds == 0 && self.auto_seconds > 0 {
            self.check_seconds = self.auto_seconds;
        }
        self.auto_seconds = 0;
        self.check_seconds = clamp_seconds(self.check_seconds, 0, 3600);
        self.debounce_seconds = clamp_seconds(self.debounce_seconds, 0, 3600);
        self.backoff_first_seconds = clamp_seconds(self.backoff_first_seconds, 60, 86_400);
        self.backoff_max_seconds = clamp_seconds(self.backoff_max_seconds, 60, 86_400);
        if self.backoff_max_seconds < self.backoff_first_seconds {
            self.backoff_max_seconds = self.backoff_first_seconds;
        }
        self.ensure_device_id();
    }

    /// 本地是否允许退出前补同步：开关打开、已配置、且四个数据文件比上次同步新。
    pub(crate) fn wants_exit_sync(&self) -> bool {
        self.sync_on_exit && self.configured()
    }
}

pub(crate) fn config_path(guard: &crate::storage::StorageGuard) -> Result<PathBuf, String> {    library_file_path(guard, CONFIG_FILE)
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
