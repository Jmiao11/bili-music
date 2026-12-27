use super::{for_you::recent_history, timestamp};
use crate::library::{entries::LibraryEntry, history::PlayHistoryItem, playlists::Playlist};
use crate::lyrics::{alternate_recording, normalize_song};
use crate::ranking::MusicMetadata;
use std::collections::HashSet;

#[derive(Default)]
pub(crate) struct OwnedSongs {
    bvids: HashSet<String>,
    recordings: HashSet<(String, String)>,
}

impl OwnedSongs {
    pub(crate) fn new(
        favorites: &[LibraryEntry],
        playlists: &[Playlist],
        history: &[PlayHistoryItem],
    ) -> Self {
        let mut songs = Self::default();
        songs.extend_library(favorites, playlists, history);
        for item in recent_history(history, timestamp()) {
            songs.insert(&item.bvid, &item.title, &item.uploader);
        }
        songs
    }

    pub(super) fn extend_library(
        &mut self,
        favorites: &[LibraryEntry],
        playlists: &[Playlist],
        history: &[PlayHistoryItem],
    ) {
        for entry in favorites
            .iter()
            .chain(playlists.iter().flat_map(|p| &p.items))
        {
            let tracks = match entry {
                LibraryEntry::Video { video, .. } => std::slice::from_ref(video),
                LibraryEntry::Collection { collection, .. } => collection.snapshot.items.as_slice(),
            };
            for track in tracks {
                self.insert(&track.bvid, &track.title, &track.uploader);
                self.add_credit(&track.title, &track.music_metadata);
            }
        }
        for item in history.iter().filter(|p| p.count >= 3) {
            self.insert(&item.bvid, &item.title, &item.uploader);
            self.add_credit(&item.title, &item.music_metadata);
        }
    }

    fn add_credit(&mut self, title: &str, metadata: &Option<MusicMetadata>) {
        if let Some(meta) = metadata {
            if !meta.title.is_empty()
                && !meta.artist.is_empty()
                && !versioned(&title.to_lowercase())
            {
                self.recordings.insert(pair(&meta.title, &meta.artist));
            }
        }
    }

    pub(crate) fn insert(&mut self, bvid: &str, title: &str, uploader: &str) -> bool {
        self.bvids.insert(bvid.to_ascii_lowercase())
            && recording(title, uploader).is_none_or(|key| self.recordings.insert(key))
    }
}

// 两段明确署名可以颠倒；不把只有歌名的不同演唱者合并。
fn pair(left: &str, right: &str) -> (String, String) {
    let (a, b) = (normalize_song(left), normalize_song(right));
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

fn versioned(lower: &str) -> bool {
    alternate_recording(lower) || lower.contains("重制") || lower.contains("remaster")
}

fn recording(title: &str, uploader: &str) -> Option<(String, String)> {
    let lower = title.to_lowercase();
    let mut clean = lower.as_str();
    for label in ["【hi-res】", "【无损】", "【4k】", "[4k]", "【mv】"] {
        clean = clean.trim().trim_start_matches(label);
    }
    for label in [
        "official music video",
        "官方mv",
        "官方 mv",
        "mv",
        "无损",
        "高清",
        "4k",
    ] {
        clean = clean
            .trim_end_matches([' ', '）', ')', '】', ']'])
            .trim_end_matches(label);
    }
    let clean = clean.trim_end_matches([' ', '（', '(', '【', '[']);
    if !versioned(&lower) {
        let mut parts = clean
            .split(['-', '—', '–', '《', '》', '丨', '｜', '|'])
            .map(str::trim)
            .filter(|part| !part.is_empty());
        if let (Some(a), Some(b), None) = (parts.next(), parts.next(), parts.next()) {
            return Some(pair(a, b));
        }
    }
    (!clean.is_empty() && !matches!(uploader, "" | "Unknown UP" | "未知 UP 主"))
        .then(|| pair(clean, uploader))
}
