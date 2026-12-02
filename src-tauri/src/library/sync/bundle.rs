use super::super::{Versioned, FAVORITES_FILE, PLAYLISTS_FILE, PLAY_HISTORY_FILE};
use super::merge::{canonical_json, SyncSnapshot, SyncState};
use super::meta::Tombstone;
use serde::{Deserialize, Serialize};
use std::io::{self, Write};

pub(crate) const REMOTE_SYNC_FILE: &str = "bili-music-sync.json";
pub const MAX_SYNC_BODY_BYTES: usize = 8 * 1024 * 1024;
const SYNC_FORMAT: &str = "bili-music-sync";
const SYNC_VERSION: u32 = 1;
const BODY_TOO_LARGE: &str = "同步文件超过 8 MB，无法传输。";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SyncBundle {
    format: String,
    version: u32,
    device_id: String,
    generated_at: u64,
    clock: u64,
    #[serde(flatten)]
    snapshot: SyncSnapshot,
    tombstones: Vec<Tombstone>,
}

struct BoundedBody {
    bytes: Vec<u8>,
    overflowed: bool,
}

impl Write for BoundedBody {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_SYNC_BODY_BYTES - self.bytes.len() {
            self.overflowed = true;
            return Err(io::Error::other(BODY_TOO_LARGE));
        }
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl SyncBundle {
    pub(super) fn encode(
        state: SyncState,
        device_id: &str,
        now: u64,
        clock: u64,
    ) -> Result<Vec<u8>, String> {
        let bundle = Self {
            format: SYNC_FORMAT.to_owned(),
            version: SYNC_VERSION,
            device_id: device_id.to_owned(),
            generated_at: now,
            clock,
            snapshot: state.snapshot,
            tombstones: state.tombstones,
        };
        let mut output = BoundedBody {
            bytes: Vec::new(),
            overflowed: false,
        };
        serde_json::to_writer(&mut output, &bundle).map_err(|_| {
            if output.overflowed {
                BODY_TOO_LARGE
            } else {
                "无法编码同步文件。"
            }
            .to_owned()
        })?;
        Ok(output.bytes)
    }

    pub(super) fn decode(bytes: &[u8]) -> Result<(SyncState, u64), String> {
        if bytes.len() > MAX_SYNC_BODY_BYTES {
            return Err(BODY_TOO_LARGE.to_owned());
        }
        let bundle: Self =
            serde_json::from_slice(bytes).map_err(|_| "云端同步文件格式无效。".to_owned())?;
        if bundle.format != SYNC_FORMAT || bundle.version != SYNC_VERSION {
            return Err("云端同步文件格式或版本不受支持。".to_owned());
        }
        use std::path::Path;
        bundle
            .snapshot
            .favorites
            .ensure_supported_version(Path::new(FAVORITES_FILE))?;
        bundle
            .snapshot
            .playlists
            .ensure_supported_version(Path::new(PLAYLISTS_FILE))?;
        bundle
            .snapshot
            .history
            .ensure_supported_version(Path::new(PLAY_HISTORY_FILE))?;
        Ok((
            SyncState {
                snapshot: bundle.snapshot,
                tombstones: bundle.tombstones,
            },
            bundle.clock,
        ))
    }
}

pub(crate) fn states_equivalent(left: &SyncState, right: &SyncState) -> bool {
    if canonical_json(&left.snapshot) != canonical_json(&right.snapshot) {
        return false;
    }
    let mut left = left.tombstones.iter().collect::<Vec<_>>();
    let mut right = right.tombstones.iter().collect::<Vec<_>>();
    left.sort_unstable();
    right.sort_unstable();
    left == right
}
