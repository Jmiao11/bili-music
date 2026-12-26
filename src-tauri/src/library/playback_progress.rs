use super::{library_root, now_millis_u64, PLAYBACK_PROGRESS_FILE};
use crate::storage::{self, StorageGuard};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, io::ErrorKind, path::Path};

const VERSION: u64 = 1;
const MAX_VIDEOS: usize = 500;
const MAX_PAGES: usize = 50;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgressPage {
    page: u32,
    cid: Option<u64>,
}

impl ProgressPage {
    fn valid(self) -> bool {
        self.page > 0
            && self
                .cid
                .is_none_or(|cid| cid > 0 && cid <= 9_007_199_254_740_991)
    }

    fn matches(self, other: Self) -> bool {
        match (self.cid, other.cid) {
            (Some(left), Some(right)) => left == right,
            _ => self.page == other.page,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Position {
    #[serde(flatten)]
    page: ProgressPage,
    position_seconds: f64,
    duration_seconds: f64,
    updated_at: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoProgress {
    last_page: u32,
    last_cid: Option<u64>,
    pages: Vec<Position>,
    updated_at: u64,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct ProgressFile {
    pub(crate) version: u64,
    pub(crate) videos: BTreeMap<String, VideoProgress>,
}

impl Default for ProgressFile {
    fn default() -> Self {
        Self {
            version: VERSION,
            videos: BTreeMap::new(),
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ProgressChange {
    Checkpoint {
        bvid: String,
        page: ProgressPage,
        position_seconds: f64,
        duration_seconds: f64,
    },
    Complete {
        bvid: String,
        page: ProgressPage,
        next: Option<ProgressPage>,
    },
    Restart {
        bvid: String,
        page: ProgressPage,
    },
    Clear,
}

fn normalize_bvid(bvid: &str) -> Result<String, &'static str> {
    let bvid = bvid.trim().to_ascii_lowercase();
    if bvid.len() == 12
        && bvid.starts_with("bv")
        && bvid.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        Ok(bvid)
    } else {
        Err("播放进度的 BV 号无效")
    }
}

fn valid_position(position: f64, duration: f64) -> bool {
    position.is_finite() && duration.is_finite() && position >= 0.0 && duration >= position
}

pub(crate) fn read_at(guard: &StorageGuard, path: &Path) -> Result<ProgressFile, &'static str> {
    let bytes = match storage::read(guard, path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(ProgressFile::default()),
        Err(_) => return Err("无法读取播放进度"),
    };
    if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) {
        let version = value.get("version").and_then(serde_json::Value::as_u64);
        if version.is_some_and(|version| version > VERSION) {
            return Err("播放进度版本过高");
        }
        if version == Some(VERSION) {
            if let Ok(file) = serde_json::from_value::<ProgressFile>(value) {
                if file.videos.len() <= MAX_VIDEOS
                    && file.videos.iter().all(|(bvid, video)| {
                        normalize_bvid(bvid).is_ok_and(|normalized| normalized == *bvid)
                            && ProgressPage {
                                page: video.last_page,
                                cid: video.last_cid,
                            }
                            .valid()
                            && video.pages.len() <= MAX_PAGES
                            && video.pages.iter().all(|point| {
                                point.page.valid()
                                    && valid_position(
                                        point.position_seconds,
                                        point.duration_seconds,
                                    )
                            })
                    })
                {
                    return Ok(file);
                }
            }
        }
    }
    let backup = path.with_file_name(format!(
        "{PLAYBACK_PROGRESS_FILE}.corrupt-{}.backup",
        storage::sha256_hex(&bytes)
    ));
    storage::backup_once(guard, &backup, &bytes).map_err(|_| "无法备份损坏的播放进度")?;
    if storage::read(guard, &backup).ok().as_deref() != Some(bytes.as_slice()) {
        return Err("播放进度损坏备份校验失败");
    }
    storage::remove_file(guard, path).map_err(|_| "无法隔离损坏的播放进度")?;
    log_failure!("[playback-progress] invalid file isolated");
    Ok(ProgressFile::default())
}

impl ProgressFile {
    fn set_position(&mut self, bvid: String, point: Position) {
        let video = self
            .videos
            .entry(bvid.clone())
            .or_insert_with(|| VideoProgress {
                last_page: point.page.page,
                last_cid: point.page.cid,
                pages: Vec::new(),
                updated_at: point.updated_at,
            });
        video.last_page = point.page.page;
        video.last_cid = point.page.cid;
        video.updated_at = point.updated_at;
        video.pages.retain(|old| !old.page.matches(point.page));
        if video.pages.len() == MAX_PAGES {
            let oldest = video
                .pages
                .iter()
                .enumerate()
                .min_by_key(|(_, old)| (old.updated_at, old.page.page))
                .unwrap()
                .0;
            video.pages.remove(oldest);
        }
        video.pages.push(point);
        if self.videos.len() > MAX_VIDEOS {
            let oldest = self
                .videos
                .iter()
                .filter(|(key, _)| **key != bvid)
                .min_by_key(|(key, video)| (video.updated_at, *key))
                .unwrap()
                .0
                .clone();
            self.videos.remove(&oldest);
        }
    }

    pub(crate) fn apply(&mut self, change: ProgressChange, now: u64) -> Result<bool, &'static str> {
        match change {
            ProgressChange::Checkpoint {
                bvid,
                page,
                position_seconds,
                duration_seconds,
            } => {
                if !page.valid()
                    || !valid_position(position_seconds, duration_seconds)
                    || position_seconds < 30.0
                {
                    return Err("播放进度的位置无效");
                }
                self.set_position(
                    normalize_bvid(&bvid)?,
                    Position {
                        page,
                        position_seconds,
                        duration_seconds,
                        updated_at: now,
                    },
                );
            }
            ProgressChange::Complete { bvid, page, next } => {
                let bvid = normalize_bvid(&bvid)?;
                if !page.valid() || next.is_some_and(|next| !next.valid() || next.matches(page)) {
                    return Err("播放进度的分 P 无效");
                }
                if let Some(next) = next {
                    if let Some(video) = self.videos.get_mut(&bvid) {
                        video.pages.retain(|old| !old.page.matches(page));
                    }
                    self.set_position(
                        bvid,
                        Position {
                            page: next,
                            position_seconds: 0.0,
                            duration_seconds: 0.0,
                            updated_at: now,
                        },
                    );
                } else {
                    return Ok(self.videos.remove(&bvid).is_some());
                }
            }
            ProgressChange::Restart { bvid, page } => {
                if !page.valid() {
                    return Err("播放进度的分 P 无效");
                }
                let Some(video) = self.videos.get_mut(&normalize_bvid(&bvid)?) else {
                    return Ok(false);
                };
                let count = video.pages.len();
                video.pages.retain(|old| !old.page.matches(page));
                return Ok(count != video.pages.len());
            }
            ProgressChange::Clear => {
                if self.videos.is_empty() {
                    return Ok(false);
                }
                self.videos.clear();
            }
        }
        Ok(true)
    }
}

fn update_at(path: &Path, change: ProgressChange) -> Result<(), String> {
    let guard = storage::lock_storage()?;
    let mut file = read_at(&guard, path)?;
    if file.apply(change, now_millis_u64())? {
        storage::write_json_atomic(&guard, path, &file)
            .map_err(|_| "无法保存播放进度".to_owned())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn get_playback_progress(bvid: String) -> Result<Option<VideoProgress>, String> {
    let bvid = normalize_bvid(&bvid)?;
    let guard = storage::lock_storage()?;
    Ok(
        read_at(&guard, &library_root()?.join(PLAYBACK_PROGRESS_FILE))?
            .videos
            .remove(&bvid),
    )
}

#[tauri::command]
pub(crate) fn update_playback_progress(change: ProgressChange) -> Result<(), String> {
    update_at(&library_root()?.join(PLAYBACK_PROGRESS_FILE), change)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    struct TestRoot(PathBuf);
    impl TestRoot {
        fn new() -> Self {
            let dir = std::env::temp_dir()
                .join(format!("bili-playback-progress-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> PathBuf {
            self.0.join(PLAYBACK_PROGRESS_FILE)
        }
    }
    impl Drop for TestRoot {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn page(page: u32) -> ProgressPage {
        ProgressPage {
            page,
            cid: Some(u64::from(page)),
        }
    }

    fn checkpoint(bvid: &str, part: u32) -> ProgressChange {
        ProgressChange::Checkpoint {
            bvid: bvid.to_owned(),
            page: page(part),
            position_seconds: 40.0,
            duration_seconds: 150.0,
        }
    }

    #[test]
    fn missing_and_round_trip_normalize_bvid() {
        let root = TestRoot::new();
        let path = root.path();
        assert!(read_at(&storage::lock_storage().unwrap(), &path)
            .unwrap()
            .videos
            .is_empty());
        update_at(&path, checkpoint("BV0000000001", 3)).unwrap();
        let file = read_at(&storage::lock_storage().unwrap(), &path).unwrap();
        let video = &file.videos["bv0000000001"];
        assert_eq!((video.last_page, video.last_cid), (3, Some(3)));
        assert_eq!(video.pages[0].position_seconds, 40.0);
    }

    #[test]
    fn limits_evict_the_least_recent_bv_and_page() {
        let mut file = ProgressFile::default();
        for n in 0..=MAX_VIDEOS {
            file.apply(checkpoint(&format!("BV{n:010}"), 1), n as u64)
                .unwrap();
        }
        assert_eq!(file.videos.len(), MAX_VIDEOS);
        assert!(!file.videos.contains_key("bv0000000000"));
        for part in 2..=51 {
            file.apply(checkpoint("BV0000000001", part), u64::from(part) + 1000)
                .unwrap();
        }
        let video = &file.videos["bv0000000001"];
        assert_eq!(video.pages.len(), MAX_PAGES);
        assert!(!video.pages.iter().any(|point| point.page.page == 1));
    }

    #[test]
    fn completion_zeroes_next_page_and_last_page_clears_video() {
        let mut file = ProgressFile::default();
        let bvid = "BV0000000001";
        file.apply(checkpoint(bvid, 1), 1).unwrap();
        file.apply(checkpoint(bvid, 2), 2).unwrap();
        file.apply(
            ProgressChange::Complete {
                bvid: bvid.into(),
                page: page(1),
                next: Some(page(2)),
            },
            3,
        )
        .unwrap();
        let video = &file.videos["bv0000000001"];
        assert_eq!(video.last_page, 2);
        assert_eq!(video.pages.len(), 1);
        assert_eq!(video.pages[0].position_seconds, 0.0);
        file.apply(
            ProgressChange::Complete {
                bvid: bvid.into(),
                page: page(2),
                next: None,
            },
            4,
        )
        .unwrap();
        assert!(file.videos.is_empty());
    }

    #[test]
    fn damaged_file_is_preserved_but_future_version_is_untouched() {
        let root = TestRoot::new();
        let path = root.path();
        let bytes = b"damaged progress";
        fs::write(&path, bytes).unwrap();
        assert!(read_at(&storage::lock_storage().unwrap(), &path)
            .unwrap()
            .videos
            .is_empty());
        assert!(!path.exists());
        let backup = root.0.join(format!(
            "{PLAYBACK_PROGRESS_FILE}.corrupt-{}.backup",
            storage::sha256_hex(bytes)
        ));
        assert_eq!(fs::read(backup).unwrap(), bytes);
        update_at(&path, checkpoint("BV0000000001", 1)).unwrap();
        let future = br#"{"version":2}"#;
        fs::write(&path, future).unwrap();
        assert_eq!(
            update_at(&path, ProgressChange::Clear).unwrap_err(),
            "播放进度版本过高"
        );
        assert_eq!(fs::read(&path).unwrap(), future);
    }

    #[test]
    fn concurrent_updates_keep_both_pages() {
        let root = TestRoot::new();
        let path = root.path();
        let start = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            for part in [1, 2] {
                let start = &start;
                let path = &path;
                scope.spawn(move || {
                    start.wait();
                    update_at(path, checkpoint("BV0000000001", part)).unwrap();
                });
            }
        });
        let file = read_at(&storage::lock_storage().unwrap(), &path).unwrap();
        assert_eq!(file.videos["bv0000000001"].pages.len(), 2);
    }
}
