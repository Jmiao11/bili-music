use crate::pages::{
    build_random_page_round, find_enabled_page_index, is_page_disabled,
    take_random_page_from_round, DisabledPages, Preferences, VideoPage,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueueInput {
    pub bvid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uploader: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub play_count: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pubdate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub music_metadata: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<Box<PlaybackCollection>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub bvid: String,
    pub title: String,
    pub uploader: String,
    pub thumbnail_url: String,
    pub duration_seconds: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<Box<PlaybackCollection>>,
    // 展示曲目、合集成员、队列父项的附加字段不同，透传时要保留缺省与 null 的区别。
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackMetadata {
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub thumbnail_url: Option<String>,
    pub duration_seconds: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryCollection {
    pub collection_id: u64,
    pub anchor_bvid: String,
    pub title: String,
    pub thumbnail_url: String,
    pub video_count: usize,
    pub added_at: String,
    pub snapshot: CollectionSnapshot,
    pub source_status: String,
    // 从资料库直接入队时，原对象还带有 kind 和 entryId。
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CollectionSnapshot {
    pub fetched_at: String,
    pub items: Vec<Track>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LibraryEntry {
    Video {
        entry_id: String,
        video: QueueInput,
    },
    Collection {
        entry_id: String,
        #[serde(flatten)]
        data: LibraryCollection,
    },
}

pub fn library_queue_entries(entries: Vec<LibraryEntry>) -> Vec<QueueInput> {
    entries
        .into_iter()
        .map(|entry| match entry {
            LibraryEntry::Video { entry_id, video } => QueueInput {
                entry_id: Some(entry_id),
                ..video
            },
            LibraryEntry::Collection { entry_id, mut data } => {
                data.extra.insert("kind".into(), "collection".into());
                data.extra.insert("entryId".into(), entry_id.clone().into());
                let remaining = (0..data.snapshot.items.len()).rev().collect();
                QueueInput {
                    bvid: data.anchor_bvid.clone(),
                    title: Some(data.title.clone()),
                    uploader: Some("合集".into()),
                    thumbnail_url: Some(data.thumbnail_url.clone()),
                    duration_seconds: Some(0.0),
                    entry_id: Some(entry_id),
                    collection: Some(Box::new(PlaybackCollection::new(data, remaining))),
                    ..QueueInput::default()
                }
            }
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackCollection {
    pub data: LibraryCollection,
    pub member_index: usize,
    pub remaining: Vec<usize>,
    pub played_count: usize,
    pub unit_charged: bool,
    pub charged_units: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_track: Option<Track>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackHistory {
    pub index: usize,
    pub cid: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_level: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bvid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track: Option<Track>,
}

// 旧队列的历史只有下标，回退时仍要显式返回 cid:null。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum HistoryEntry {
    Index(usize),
    Item(Box<PlaybackHistory>),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RandomPageRound {
    pub bvid: String,
    pub played_count: usize,
    pub remaining: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackTraversal {
    pub random_remaining: Vec<usize>,
    pub history: Vec<HistoryEntry>,
    pub random_page_round: Option<RandomPageRound>,
    pub shuffle: bool,
    pub loop_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackQueue {
    pub queue: Vec<Track>,
    pub queue_source: String,
    pub queue_search_version: Option<i64>,
    pub playlist_id: Option<String>,
    pub current_index: isize,
    pub loop_mode: String,
    pub shuffle: bool,
    pub random_remaining: Vec<usize>,
    pub history: Vec<HistoryEntry>,
    pub current_page_index: usize,
    pub current_display_track: Option<Track>,
    pub random_page_round: Option<RandomPageRound>,
    pub collection_needs_refresh: bool,
}

impl Default for PlaybackQueue {
    fn default() -> Self {
        Self {
            queue: vec![],
            queue_source: "none".into(),
            queue_search_version: None,
            playlist_id: None,
            current_index: -1,
            loop_mode: "sequence".into(),
            shuffle: false,
            random_remaining: vec![],
            history: vec![],
            current_page_index: 0,
            current_display_track: None,
            random_page_round: None,
            collection_needs_refresh: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum QueueNavigation {
    Empty,
    End,
    Page,
    Queue {
        index: usize,
        // 历史返回 cid:null，普通切歌省略 cid。
        #[serde(skip_serializing_if = "Option::is_none")]
        cid: Option<Option<u64>>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        repeat: bool,
    },
}

fn thumbnail_url(url: &str) -> String {
    let url = url.trim();
    let mut result = if let Some(rest) = url.strip_prefix("//") {
        format!("https://{rest}")
    } else if url
        .get(..7)
        .is_some_and(|s| s.eq_ignore_ascii_case("http://"))
    {
        let rest = &url[7..];
        let host = rest.split('/').next().unwrap().to_ascii_lowercase();
        if !host.contains(['?', '#'])
            && (host.ends_with(".hdslb.com") || host.ends_with(".biliimg.com"))
        {
            format!("https://{rest}")
        } else {
            url.to_owned()
        }
    } else {
        url.to_owned()
    };
    let end = result.find(['?', '#']).unwrap_or(result.len());
    let start = result[..end].rfind('/').map_or(0, |i| i + 1);
    if let Some(at) = result[start..end].find('@') {
        result.replace_range(start + at..end, "");
    }
    result
}

impl QueueInput {
    fn normalize(self) -> Track {
        let mut extra = Map::new();
        if let Some(metadata) = self.music_metadata {
            extra.insert("musicMetadata".into(), metadata);
        }
        extra.insert("addedAt".into(), self.added_at.unwrap_or_default().into());
        for (name, number) in [("playCount", self.play_count), ("pubdate", self.pubdate)] {
            let rounded = number
                .filter(|n| n.is_finite() && *n >= 0.0)
                .map(|n| n.round() as u64);
            extra.insert(name.into(), rounded.into());
        }
        Track {
            bvid: self.bvid.trim().into(),
            title: self.title.unwrap_or(self.bvid),
            uploader: self.uploader.unwrap_or_else(|| "未知 UP 主".into()),
            thumbnail_url: thumbnail_url(self.thumbnail_url.as_deref().unwrap_or_default()),
            duration_seconds: self.duration_seconds.unwrap_or_default().round() as u64,
            entry_id: self.entry_id.filter(|s| !s.is_empty()),
            collection: self.collection,
            extra,
        }
    }
}

fn shuffled(mut values: Vec<usize>, random: &mut dyn FnMut() -> f64) -> Vec<usize> {
    for i in (1..values.len()).rev() {
        values.swap(i, (random() * (i + 1) as f64) as usize);
    }
    values
}

impl PlaybackQueue {
    pub fn active_track(&self) -> Option<&Track> {
        let entry = self.queue.get(self.current_index as usize)?;
        match &entry.collection {
            Some(group) => group
                .history_track
                .as_ref()
                .or_else(|| group.data.snapshot.items.get(group.member_index)),
            None => Some(entry),
        }
    }

    pub fn persisted_queue(&self) -> Vec<Track> {
        let mut queue = self.queue.clone();
        for entry in &mut queue {
            entry
                .extra
                .retain(|key, _| matches!(key.as_str(), "addedAt" | "musicMetadata"));
        }
        queue
    }

    pub fn persisted_traversal(&self) -> PlaybackTraversal {
        PlaybackTraversal {
            random_remaining: self.random_remaining.clone(),
            history: self.history.clone(),
            random_page_round: self.random_page_round.clone(),
            shuffle: self.shuffle,
            loop_mode: self.loop_mode.clone(),
        }
    }

    pub fn restore_traversal(&mut self, traversal: PlaybackTraversal) {
        self.random_remaining = traversal.random_remaining;
        self.history = traversal.history;
        self.random_page_round = traversal.random_page_round;
        self.shuffle = traversal.shuffle;
        self.loop_mode = traversal.loop_mode;
        self.collection_needs_refresh = false;
    }

    pub fn restore_queue(&mut self, before: Self) {
        *self = before;
        self.collection_needs_refresh = false;
    }

    pub fn clear_queue(&mut self) {
        *self = Self {
            loop_mode: self.loop_mode.clone(),
            shuffle: self.shuffle,
            ..Self::default()
        };
    }

    pub fn replace_queue(
        &mut self,
        videos: Vec<QueueInput>,
        source: &str,
        search_version: Option<i64>,
        playlist_id: Option<String>,
    ) {
        self.queue = videos.into_iter().map(QueueInput::normalize).collect();
        self.queue_source = source.into();
        self.queue_search_version =
            search_version.filter(|_| matches!(source, "search" | "collection"));
        self.playlist_id = playlist_id.filter(|_| source == "playlist");
        self.current_index = -1;
        self.history.clear();
        self.collection_needs_refresh = false;
    }

    pub fn restore_selection(&mut self, index: f64) {
        self.queue_source = "restored".into();
        self.current_index = (index.round() as isize)
            .min(self.queue.len() as isize - 1)
            .max(0);
    }

    pub fn reset_page(&mut self) {
        self.select_page(0);
    }

    pub fn select_page(&mut self, index: usize) {
        self.current_page_index = index;
        self.current_display_track = None;
    }

    pub fn set_display_track(&mut self, track: Option<Track>) {
        self.current_display_track = track;
    }

    pub fn fill_track_metadata(&mut self, index: usize, metadata: TrackMetadata) {
        let Some(entry) = self.queue.get_mut(index) else {
            return;
        };
        let track = match &mut entry.collection {
            Some(group) => {
                let Some(track) = group
                    .history_track
                    .as_mut()
                    .or_else(|| group.data.snapshot.items.get_mut(group.member_index))
                else {
                    return;
                };
                track
            }
            None => entry,
        };
        if let Some(value) = metadata.title {
            track.title = value;
        }
        if let Some(value) = metadata.uploader {
            track.uploader = value;
        }
        if let Some(value) = metadata.thumbnail_url {
            track.thumbnail_url = value;
        }
        if let Some(value) = metadata.duration_seconds {
            track.duration_seconds = value;
        }
    }

    fn direct_source(&mut self) {
        self.queue_source = "direct".into();
        self.queue_search_version = None;
        self.playlist_id = None;
    }

    fn remap_queue(&mut self, shift: impl Fn(usize) -> Option<usize>) {
        self.direct_source();
        if self.current_index >= 0 {
            self.current_index = shift(self.current_index as usize).map_or(-1, |i| i as isize);
        }
        self.random_remaining.retain_mut(|i| {
            let Some(next) = shift(*i) else { return false };
            *i = next;
            true
        });
        self.history.retain_mut(|entry| {
            let HistoryEntry::Item(entry) = entry else {
                return true;
            };
            let Some(next) = shift(entry.index) else {
                return false;
            };
            entry.index = next;
            true
        });
    }

    pub fn same_queue(&self, other: &Self) -> bool {
        let key = |entry: &Track| {
            entry
                .entry_id
                .clone()
                .unwrap_or_else(|| entry.bvid.to_ascii_lowercase())
        };
        self.queue.iter().map(key).eq(other.queue.iter().map(key))
    }

    fn insert_at(&mut self, at: usize, entry: Track) {
        self.queue.insert(at, entry);
        self.remap_queue(|i| Some(if i < at { i } else { i + 1 }));
    }

    pub fn reinsert(&mut self, before: &Self, indexes: &[usize]) {
        let mut placed = BTreeMap::new();
        for &index in indexes {
            let at = index.min(self.queue.len());
            self.insert_at(at, before.queue[index].clone());
            placed.insert(index, at);
        }
        if self.shuffle {
            for (slot, index) in before.random_remaining.iter().enumerate() {
                if let Some(&at) = placed.get(index) {
                    self.random_remaining
                        .insert(slot.min(self.random_remaining.len()), at);
                }
            }
            if !before.shuffle {
                self.random_remaining.splice(..0, placed.values().copied());
            }
        }
        for (slot, entry) in before.history.iter().enumerate() {
            let HistoryEntry::Item(entry) = entry else {
                continue;
            };
            if let Some(&at) = placed.get(&entry.index) {
                if slot <= self.history.len() {
                    let mut restored = entry.clone();
                    restored.index = at;
                    self.history.insert(slot, HistoryEntry::Item(restored));
                }
            }
        }
        if self.same_queue(before) {
            self.queue_source.clone_from(&before.queue_source);
            self.queue_search_version = before.queue_search_version;
            self.playlist_id.clone_from(&before.playlist_id);
        }
    }

    pub fn insert_next_video(&mut self, video: QueueInput) -> bool {
        let position = (self.current_index + 1) as usize;
        if self.current_index >= 0 {
            if let Some(adjacent) = self.queue.get(position) {
                let duplicate = match (&adjacent.collection, &video.collection) {
                    (Some(a), Some(b)) => a.data.collection_id == b.data.collection_id,
                    (None, None) => adjacent.bvid.eq_ignore_ascii_case(&video.bvid),
                    _ => false,
                };
                if duplicate {
                    return false;
                }
            }
        }
        self.insert_at(position, video.normalize());
        if self.shuffle {
            self.random_remaining.push(position);
        }
        true
    }

    fn remove_at(&mut self, position: usize) {
        self.queue.remove(position);
        self.remap_queue(|i| match i.cmp(&position) {
            std::cmp::Ordering::Less => Some(i),
            std::cmp::Ordering::Equal => None,
            std::cmp::Ordering::Greater => Some(i - 1),
        });
    }

    pub fn remove_non_current_entry(&mut self, index: usize) -> bool {
        if self.current_index < 0
            || index == self.current_index as usize
            || index >= self.queue.len()
        {
            return false;
        }
        self.remove_at(index);
        true
    }

    pub fn remove_current_entry(&mut self, random: &mut dyn FnMut() -> f64) {
        let position = self.current_index;
        if (position as usize) < self.queue.len() {
            self.remove_at(position as usize);
        }
        self.current_index = if self.shuffle {
            if self.random_remaining.is_empty() && self.loop_mode == "list" {
                self.random_remaining = shuffled((0..self.queue.len()).collect(), random);
            }
            self.random_remaining.pop().map_or(-1, |i| i as isize)
        } else if position < self.queue.len() as isize {
            position
        } else if !self.queue.is_empty() && self.loop_mode == "list" {
            0
        } else {
            -1
        };
        self.random_page_round = None;
        self.reset_page();
        self.collection_needs_refresh = self.group().is_some();
        self.queue_source = if self.queue.is_empty() {
            "none"
        } else {
            "direct"
        }
        .into();
    }

    pub fn move_parent(&mut self, from: usize, to: usize) -> bool {
        if self.shuffle || from == to || from >= self.queue.len() || to >= self.queue.len() {
            return false;
        }
        let entry = self.queue.remove(from);
        self.queue.insert(to, entry);
        self.remap_queue(|i| {
            Some(if i == from {
                to
            } else if from < i && i <= to {
                i - 1
            } else if to <= i && i < from {
                i + 1
            } else {
                i
            })
        });
        true
    }

    fn append(&mut self, videos: Vec<QueueInput>, random: &mut dyn FnMut() -> f64) {
        let start = self.queue.len();
        self.queue
            .extend(videos.into_iter().map(QueueInput::normalize));
        if self.shuffle {
            let indexes = (start..self.queue.len())
                .filter(|&i| i != self.current_index as usize)
                .collect();
            self.random_remaining.extend(shuffled(indexes, random));
        }
    }

    pub fn append_videos(
        &mut self,
        videos: Vec<QueueInput>,
        random: &mut dyn FnMut() -> f64,
    ) -> usize {
        let count = videos.len();
        if count == 0 || self.current_index < 0 || self.queue.is_empty() {
            return 0;
        }
        self.append(videos, random);
        self.direct_source();
        count
    }

    pub fn append_search_queue(
        &mut self,
        mut videos: Vec<QueueInput>,
        version: i64,
        random: &mut dyn FnMut() -> f64,
        source: &str,
    ) -> bool {
        if self.queue_source != source || self.queue_search_version != Some(version) {
            return false;
        }
        for video in &mut videos {
            video.entry_id = None;
            video.collection = None;
        }
        self.append(videos, random);
        true
    }

    fn group(&self) -> Option<&PlaybackCollection> {
        self.queue
            .get(self.current_index as usize)?
            .collection
            .as_deref()
    }

    fn group_mut(&mut self) -> Option<&mut PlaybackCollection> {
        self.queue
            .get_mut(self.current_index as usize)?
            .collection
            .as_deref_mut()
    }

    fn record_history(&mut self, cid: Option<u64>, page_level: bool) {
        let index = self.current_index as usize;
        let mut entry = PlaybackHistory {
            index,
            cid,
            page_level: page_level.then_some(true),
            ..PlaybackHistory::default()
        };
        if self.queue.iter().any(|item| item.collection.is_some()) {
            let parent = &self.queue[index];
            let track = self.active_track();
            entry.entry_id = Some(
                parent
                    .entry_id
                    .clone()
                    .unwrap_or_else(|| format!("video:{}", parent.bvid.to_ascii_lowercase())),
            );
            entry.bvid = Some(track.map_or_else(String::new, |t| t.bvid.clone()));
            if parent.collection.is_some() {
                entry.track = track.cloned();
            }
        }
        self.history.push(HistoryEntry::Item(Box::new(entry)));
    }

    pub fn select_index(
        &mut self,
        index: usize,
        record_current: bool,
        cid: Option<u64>,
        refresh_collection: bool,
    ) {
        if record_current && self.current_index >= 0 && self.current_index as usize != index {
            self.record_history(cid, false);
        }
        self.random_page_round = None;
        self.current_index = index as isize;
        self.collection_needs_refresh = refresh_collection && self.group().is_some();
    }

    pub fn reset_random(&mut self, random: &mut dyn FnMut() -> f64) {
        let indexes = (0..self.queue.len())
            .filter(|&i| i != self.current_index as usize)
            .collect();
        self.random_remaining = shuffled(indexes, random);
    }

    pub fn mark_played(&mut self, index: usize) {
        self.random_remaining.retain(|&i| i != index);
    }

    pub fn take_random_next(&mut self, random: &mut dyn FnMut() -> f64) -> Option<usize> {
        if self.random_remaining.is_empty() && self.loop_mode == "list" {
            self.reset_random(random);
            if self.random_remaining.is_empty() && self.queue.len() == 1 {
                return Some(self.current_index as usize);
            }
        }
        self.random_remaining.pop()
    }

    pub fn next_navigation(
        &mut self,
        automatic: bool,
        skip_failed: bool,
        random: &mut dyn FnMut() -> f64,
    ) -> QueueNavigation {
        if self.current_index < 0 {
            return QueueNavigation::Empty;
        }
        let current = self.current_index as usize;
        let repeat = automatic && self.loop_mode == "single" && !skip_failed;
        let next = if repeat {
            Some(current)
        } else if self.shuffle {
            self.take_random_next(random)
        } else if current + 1 < self.queue.len() {
            Some(current + 1)
        } else {
            (self.loop_mode == "list" && !self.queue.is_empty()).then_some(0)
        };
        match next {
            Some(index) if !skip_failed || index != current => QueueNavigation::Queue {
                index,
                cid: None,
                repeat,
            },
            _ => QueueNavigation::End,
        }
    }

    pub fn previous_navigation(&mut self, pages: &[VideoPage]) -> QueueNavigation {
        if self.current_index < 0 {
            return QueueNavigation::Empty;
        }
        let current = self.current_index as usize;
        if let Some(entry) = self.history.pop() {
            let entry = match entry {
                HistoryEntry::Item(entry) => *entry,
                HistoryEntry::Index(index) => PlaybackHistory {
                    index,
                    ..PlaybackHistory::default()
                },
            };
            let index = entry.index;
            let same_track = entry.bvid.as_deref().is_none_or(|bv| {
                bv.is_empty() || self.active_track().is_some_and(|t| t.bvid == bv)
            });
            let page = if index == current && same_track {
                entry
                    .cid
                    .and_then(|cid| pages.iter().position(|p| p.cid == cid))
            } else {
                None
            };
            if let Some(group) = self
                .queue
                .get_mut(index)
                .and_then(|e| e.collection.as_mut())
            {
                let member = entry
                    .bvid
                    .filter(|bv| !bv.is_empty())
                    .and_then(|bv| group.data.snapshot.items.iter().position(|t| t.bvid == bv));
                if let Some(i) = member {
                    group.member_index = i;
                    group.remaining.retain(|&n| n != i);
                    group.history_track = None;
                    group.unit_charged = true;
                } else if entry.track.is_some() {
                    group.history_track = entry.track;
                    group.unit_charged = true;
                }
            }
            if let Some(i) = page {
                self.select_page(i);
                return QueueNavigation::Page;
            }
            return QueueNavigation::Queue {
                index,
                cid: Some(entry.cid),
                repeat: false,
            };
        }
        if !self.shuffle {
            let previous = if current > 0 {
                Some(current - 1)
            } else if self.loop_mode == "list" {
                self.queue.len().checked_sub(1)
            } else {
                None
            };
            if let Some(index) = previous {
                return QueueNavigation::Queue {
                    index,
                    cid: None,
                    repeat: false,
                };
            }
        }
        QueueNavigation::End
    }

    pub fn cycle_loop(&mut self, modes: &[&str]) {
        let next = modes
            .iter()
            .position(|&mode| mode == self.loop_mode)
            .map_or(0, |i| i + 1);
        self.loop_mode = modes[next % modes.len()].into();
    }

    pub fn change_shuffle(&mut self, shuffle: bool, random: &mut dyn FnMut() -> f64) {
        self.shuffle = shuffle;
        self.random_page_round = None;
        if shuffle {
            self.reset_random(random);
        } else {
            self.random_remaining.clear();
            self.history.retain(
                |entry| !matches!(entry, HistoryEntry::Item(item) if item.page_level == Some(true)),
            );
        }
    }

    pub fn select_collection_page(&mut self, index: usize, cid: Option<u64>, record_current: bool) {
        let Some(group) = self.group_mut() else {
            return;
        };
        group.unit_charged = false;
        if record_current {
            self.record_history(cid, true);
        }
        self.select_page(index);
    }

    pub fn freeze_collection(
        &mut self,
        data: LibraryCollection,
        order: &str,
        random: &mut dyn FnMut() -> f64,
    ) {
        let indexes = 0..data.snapshot.items.len();
        let remaining = if self.shuffle && order == "random" {
            shuffled(indexes.collect(), random)
        } else {
            indexes.rev().collect()
        };
        if let Some(entry) = self.queue.get_mut(self.current_index as usize) {
            entry.collection = Some(Box::new(PlaybackCollection::new(data, remaining)));
        }
        self.collection_needs_refresh = false;
        self.random_page_round = None;
        self.reset_page();
    }

    pub fn settle_collection_unit(&mut self, cid: Option<u64>) {
        if self.group().is_none_or(|group| group.unit_charged) {
            return;
        }
        let bv = self.active_track().map_or("undefined", |track| &track.bvid);
        let key = match cid {
            Some(cid) => format!("{bv}:{cid}"),
            None => format!("{bv}:page{}", self.current_page_index),
        };
        let group = self.group_mut().unwrap();
        if !group.charged_units.contains(&key) {
            group.charged_units.push(key);
            group.played_count += 1;
        }
        group.unit_charged = true;
    }

    pub fn advance_page(
        &mut self,
        pages: &[VideoPage],
        disabled: &DisabledPages,
        random: &mut dyn FnMut() -> f64,
        preferences: &Preferences,
        record_current: bool,
    ) -> bool {
        let Some(track) = self.active_track() else {
            return false;
        };
        let bvid = track.bvid.clone();
        let unavailable = |page: &VideoPage| is_page_disabled(disabled, &bvid, page.cid);
        let current = self.current_page_index;
        let sequential = || find_enabled_page_index(pages, current as isize + 1, 1, unavailable);
        let next = if self.shuffle {
            if self
                .random_page_round
                .as_ref()
                .is_some_and(|round| round.bvid != bvid)
            {
                self.random_page_round = None;
            }
            let round = self
                .random_page_round
                .get_or_insert_with(|| RandomPageRound {
                    bvid: bvid.clone(),
                    played_count: 1,
                    remaining: build_random_page_round(pages, current, unavailable),
                });
            if preferences.limit > 0 && round.played_count >= preferences.limit {
                return false;
            }
            let next = if preferences.order == "random" {
                take_random_page_from_round(
                    &mut round.remaining,
                    |i| i == current || pages.get(i).is_none_or(unavailable),
                    random,
                )
            } else {
                let next = sequential();
                round.remaining.retain(|&i| Some(i) != next);
                next
            };
            if next.is_some() {
                round.played_count += 1;
            }
            next
        } else {
            sequential()
        };
        let Some(next) = next else { return false };
        if record_current && (self.shuffle || self.group().is_some()) {
            self.record_history(pages.get(current).map(|page| page.cid), true);
        }
        self.select_page(next);
        true
    }

    pub fn advance_collection(
        &mut self,
        pages: &[VideoPage],
        disabled: &DisabledPages,
        random: &mut dyn FnMut() -> f64,
        preferences: &Preferences,
        cid: Option<u64>,
        record_current: bool,
    ) -> Option<&'static str> {
        let group = self.group()?;
        if self.shuffle && preferences.limit > 0 && group.played_count >= preferences.limit {
            return None;
        }
        // 合集的额度跨成员共用，不能再按每个 BV 的分 P 轮次扣一次。
        if pages.len() > 1
            && self.advance_page(
                pages,
                disabled,
                random,
                &Preferences {
                    order: preferences.order.clone(),
                    limit: 0,
                },
                record_current,
            )
        {
            self.group_mut().unwrap().unit_charged = false;
            return Some("page");
        }
        let next = self.group_mut()?.remaining.pop()?;
        if record_current {
            self.record_history(cid, false);
        }
        let group = self.group_mut().unwrap();
        group.member_index = next;
        group.unit_charged = false;
        group.history_track = None;
        self.random_page_round = None;
        self.reset_page();
        Some("member")
    }

    pub fn retreat_page(&mut self, pages: &[VideoPage], disabled: &DisabledPages) -> bool {
        if pages.len() <= 1 || self.current_page_index == 0 {
            return false;
        }
        let Some(track) = self.active_track() else {
            return false;
        };
        let previous =
            find_enabled_page_index(pages, self.current_page_index as isize - 1, -1, |page| {
                is_page_disabled(disabled, &track.bvid, page.cid)
            });
        let Some(index) = previous else { return false };
        self.select_page(index);
        true
    }
}

impl PlaybackCollection {
    fn new(data: LibraryCollection, mut remaining: Vec<usize>) -> Self {
        Self {
            data,
            member_index: remaining.pop().unwrap_or(0),
            remaining,
            played_count: 0,
            unit_charged: false,
            charged_units: vec![],
            history_track: None,
        }
    }
}
