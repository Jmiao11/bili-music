use crate::pages::{self, DisabledPages, Preferences, VideoPage};
use crate::queue::{
    HistoryEntry, LibraryCollection, PlaybackCollection, PlaybackQueue, QueueInput,
    QueueNavigation, TrackMetadata,
};
use crate::source::{valid_bvid, Allowed, AudioQuality, Failure, Premium};
use crate::store::Change;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub disabled_pages: DisabledPages,
    pub order: String,
    pub limit: usize,
    #[serde(default)]
    pub quality: AudioQuality,
    // 旧版存的是 normalization 开关。
    #[serde(default, alias = "normalization", deserialize_with = "loudness_mode")]
    pub loudness: LoudnessMode,
    #[serde(default, skip_serializing)]
    pub account_expired: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            disabled_pages: DisabledPages::new(),
            order: "random".into(),
            limit: 0,
            quality: AudioQuality::default(),
            loudness: LoudnessMode::default(),
            account_expired: false,
        }
    }
}

/// 设备能不能放杜比，由 Kotlin 按系统解码器和当前输出判断。
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum DolbySupport {
    #[default]
    None,
    /// 能解码出声，不保证有空间效果：只在用户主动选杜比时使用。
    Decode,
    /// 系统声明支持全景声：自动档也可以选。
    Atmos,
}

const PREMIUM_FAILURE_LIMIT: u8 = 3;
/// 认定放不了以后歇这么久再试一首，还不行就翻倍，最多歇 16 倍。
const PREMIUM_REST_MS: u64 = 10 * 60_000;

/// 解不开的高规格音轨。坏的只是这一首就只避开这一首，连续几首都解不开才先停用一阵。
#[derive(Clone, Debug, Default)]
struct Undecodable {
    tracks: HashSet<(Premium, String, u64)>,
    /// 连续失败的首数和最近一次失败的时刻。
    streak: HashMap<Premium, (u8, u64)>,
}

impl Undecodable {
    fn allows(&self, kind: Premium, bvid: &str, cid: u64, now: u64) -> bool {
        let (streak, at) = self.streak.get(&kind).copied().unwrap_or_default();
        let resting = streak
            .checked_sub(PREMIUM_FAILURE_LIMIT)
            .is_some_and(|over| now.saturating_sub(at) < PREMIUM_REST_MS << over.min(4));
        !resting && !self.failed(kind, bvid, cid)
    }

    fn failed(&self, kind: Premium, bvid: &str, cid: u64) -> bool {
        self.tracks
            .contains(&(kind, bvid.to_ascii_lowercase(), cid))
    }

    /// 返回是否先停用这一类。
    fn fail(&mut self, kind: Premium, bvid: &str, cid: u64, now: u64) -> bool {
        let (streak, at) = self.streak.entry(kind).or_default();
        if self.tracks.insert((kind, bvid.to_ascii_lowercase(), cid)) {
            *streak = streak.saturating_add(1);
            *at = now;
        }
        *streak >= PREMIUM_FAILURE_LIMIT
    }

    /// 稳定播放过，说明设备没问题。
    fn works(&mut self, kind: Premium) {
        self.streak.remove(&kind);
    }

    /// 用户主动选这一档时重新试。
    fn retry(&mut self, kind: Premium, bvid: &str, cid: u64) {
        self.works(kind);
        self.tracks.remove(&(kind, bvid.to_ascii_lowercase(), cid));
    }

    /// 换了输出设备，之前的失败不再作数。
    fn forget(&mut self, kind: Premium) {
        self.works(kind);
        self.tracks.retain(|(failed, ..)| *failed != kind);
    }
}

/// 响度平衡。标准只衰减偏响的歌，较轻在标准的结果上再降 5 dB。
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LoudnessMode {
    Off,
    #[default]
    Standard,
    Light,
}

impl LoudnessMode {
    /// 把标准增益换算成当前档位的增益。没有响度数据时标准增益是 1。
    /// 与 ui/features/playback/playback-settings-state.ts 的换算一致。
    pub fn gain(self, standard: f64) -> f64 {
        match self {
            Self::Off => 1.0,
            Self::Standard => standard,
            Self::Light => standard * 10.0_f64.powf(-5.0 / 20.0),
        }
    }
}

fn loudness_mode<'de, D: serde::Deserializer<'de>>(input: D) -> Result<LoudnessMode, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Saved {
        Switch(bool),
        Mode(LoudnessMode),
    }
    Ok(match Saved::deserialize(input)? {
        Saved::Switch(false) => LoudnessMode::Off,
        Saved::Switch(true) => LoudnessMode::Standard,
        Saved::Mode(mode) => mode,
    })
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct StartPage {
    pub cid: Option<u64>,
    pub page: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Command {
    Configure(Config),
    /// 再次选中当前的音质：刚才降级了就重新尝试。
    RetryQuality,
    #[serde(skip)]
    AccountChanged,
    PlayList {
        entries: Vec<QueueInput>,
        source: String,
        search_version: Option<i64>,
        playlist_id: Option<String>,
        index: usize,
        start_page: Option<StartPage>,
        recent_pages: Option<HashMap<String, StartPage>>,
    },
    PlayIndex {
        index: usize,
    },
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    SkipGroup,
    Dismiss,
    InsertNext {
        entry: QueueInput,
    },
    Append {
        entries: Vec<QueueInput>,
    },
    AppendSearch {
        entries: Vec<QueueInput>,
        version: i64,
        source: String,
    },
    Remove {
        indexes: Vec<usize>,
    },
    Move {
        from: usize,
        to: usize,
    },
    Clear,
    Restore {
        before: Box<PlaybackQueue>,
        indexes: Vec<usize>,
    },
    Seek {
        position_ms: u64,
    },
    SelectPage {
        cid: u64,
    },
    SetShuffle {
        on: bool,
    },
    SetLoop {
        mode: String,
    },
    /// 只由 Kotlin 发送。
    Dolby {
        support: DolbySupport,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Collection {
        data: Option<LibraryCollection>,
    },
    Pages {
        #[serde(default)]
        cached: bool,
        pages: Vec<VideoPage>,
        metadata: TrackMetadata,
    },
    #[serde(skip)]
    PagesUpdated {
        pages: Vec<VideoPage>,
    },
    Resolved {
        url: String,
        #[serde(skip)]
        measured_lufs: Option<f64>,
        audio_id: Option<i64>,
        available_audio_ids: Vec<i64>,
        #[serde(default)]
        audio_bitrates: BTreeMap<i64, u32>,
    },
    #[serde(skip)]
    SwitchFailed,
    Error {
        class: Failure,
    },
    Ready,
    Playing,
    Buffering,
    Paused,
    Ended,
    Suppressed,
    Gain,
    Position,
    NetworkAvailable,
    OtherAudio,
    Retry,
}

pub enum Input {
    Command(Command),
    Player {
        token: u64,
        event: Event,
        position_ms: Option<u64>,
        duration_ms: Option<u64>,
    },
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Effect {
    Save,
    Journal {
        change: Change,
    },
    Resolve {
        token: u64,
        collection_id: Option<u64>,
        bvid: String,
        cid: Option<u64>,
    },
    Load {
        token: u64,
        url: String,
        position_ms: u64,
        play: bool,
    },
    Play,
    Pause,
    Seek {
        position_ms: u64,
    },
    Unload,
    Normalize {
        gain: f64,
        measure: Option<u64>,
        ramp_ms: u64,
    },
    TryNext,
    DiscardCache {
        bvid: String,
        cid: u64,
        audio_id: i64,
    },
    Fetch {
        id: u64,
    },
    Preload {
        url: Option<String>,
    },
    Publish,
    ScheduleRetry {
        token: u64,
    },
}

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    #[default]
    Idle,
    Loading,
    Buffering,
    Playing,
    Paused,
    Interrupted,
    Offline,
    Restricted,
    Failed,
}

#[derive(Clone, Debug)]
struct Undo {
    after: PlaybackQueue,
    pages: Vec<VideoPage>,
    position: u64,
    duration: u64,
    wanted: bool,
    recorded: bool,
}

fn valid_group(group: &PlaybackCollection) -> bool {
    let items = &group.data.snapshot.items;
    valid_bvid(&group.data.anchor_bvid)
        && group.data.collection_id > 0
        && group.data.collection_id <= i64::MAX as u64
        && items.len() == group.data.video_count
        && group.member_index < items.len()
        && group.remaining.len() < items.len()
        && group.remaining.iter().all(|&i| i < items.len())
        && items
            .iter()
            .all(|t| t.collection.is_none() && valid_bvid(&t.bvid))
        && group
            .history_track
            .as_ref()
            .is_none_or(|t| t.collection.is_none() && valid_bvid(&t.bvid))
        && group.played_count < usize::MAX
}
fn valid_entry(entry: &QueueInput) -> bool {
    valid_bvid(entry.bvid.trim()) && entry.collection.as_deref().is_none_or(valid_group)
}
pub(crate) fn valid_queue(q: &PlaybackQueue) -> bool {
    let len = q.queue.len();
    (-1..len as isize).contains(&q.current_index)
        && q.queue
            .iter()
            .all(|e| valid_bvid(&e.bvid) && e.collection.as_deref().is_none_or(valid_group))
        && q.random_remaining.iter().all(|&i| i < len)
        && q.history.iter().all(|h| match h {
            HistoryEntry::Index(i) => *i < len,
            HistoryEntry::Item(item) => item.index < len,
        })
        && q.random_page_round
            .as_ref()
            .is_none_or(|r| r.played_count < usize::MAX)
        && matches!(q.loop_mode.as_str(), "sequence" | "single" | "list")
}
fn valid_indexes(indexes: &[usize], len: usize) -> bool {
    !indexes.is_empty()
        && indexes.len() <= len
        && indexes.windows(2).all(|p| p[0] < p[1])
        && indexes[indexes.len() - 1] < len
}

#[derive(Clone, Default, Debug)]
struct Stream {
    url: String,
    measured_lufs: Option<f64>,
    audio_id: Option<i64>,
    available_audio_ids: Vec<i64>,
    audio_bitrates: BTreeMap<i64, u32>,
}

const OFFLINE_LIMIT_MS: u64 = 5 * 60_000;
// 第 0 档只给网络回调。若回调来得太早，下一次心跳会补试。
const RETRY_DELAYS: [u64; 5] = [2_000, 5_000, 15_000, 30_000, 60_000];

#[derive(Clone, Debug)]
struct NetworkWait {
    since: u64,
    last: u64,
    step: usize,
    notice_id: u64,
    other_audio: Option<(u64, u64)>,
}

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Engine {
    #[serde(skip)]
    elapsed: u64,
    #[serde(skip)]
    wait: Option<NetworkWait>,
    #[serde(skip)]
    stream: Stream,
    #[serde(skip)]
    previous: Option<Stream>,
    #[serde(skip)]
    pub(crate) switching: bool,
    #[serde(skip)]
    switch_again: bool,
    #[serde(skip)]
    undecodable: Undecodable,
    #[serde(skip)]
    dolby: DolbySupport,
    pub queue: PlaybackQueue,
    pub pages: Vec<VideoPage>,
    #[serde(skip)]
    pub(crate) pages_checked: bool,
    pub config: Config,
    pub revision: u64,
    #[serde(skip)]
    pub token: u64,
    #[serde(skip)]
    pub phase: Phase,
    #[serde(skip)]
    pub wanted: bool,
    pub position: u64,
    pub duration: u64,
    pub frozen_at: Option<u64>,
    #[serde(skip)]
    heartbeat: Option<(u64, u64)>,
    pub journal_seq: u64,
    pub seed: u64,
    #[serde(skip)]
    pub notice: Option<Value>,
    notice_id: u64,
    start: Option<StartPage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recent_pages: Option<HashMap<String, StartPage>>,
    random_start: bool,
    #[serde(skip)]
    loaded: bool,
    pub(crate) played: bool,
    recorded: bool,
    #[serde(skip)]
    ticks: u8,
    #[serde(skip)]
    undo: Option<Undo>,
    #[serde(skip)]
    ended_while_interrupted: bool,
    #[serde(skip)]
    retry_pending: bool,
    #[serde(skip)]
    resuming: bool,
    #[serde(skip)]
    refreshed_http: bool,
    #[serde(skip)]
    pub(crate) online_only: bool,
    #[serde(skip)]
    failures: u8,
    #[serde(skip)]
    retries: u8,
    #[serde(skip)]
    stable_seconds: u8,
}

impl Engine {
    // 先按当前快照校验整条指令，拒绝时不能连带改变进度、播放意图或失败计数。
    pub fn parse_command(&self, data: &str) -> Option<Command> {
        let command: Command = serde_json::from_str(data).ok()?;
        let valid = match &command {
            Command::PlayIndex { index } => *index < self.queue.queue.len(),
            Command::PlayList {
                index,
                entries,
                start_page,
                ..
            } => {
                *index < entries.len()
                    && start_page
                        .as_ref()
                        .is_none_or(|p| p.page != Some(0) && p.cid != Some(0))
                    && entries.iter().all(valid_entry)
            }
            Command::InsertNext { entry } => valid_entry(entry),
            Command::Append { entries } | Command::AppendSearch { entries, .. } => {
                !entries.is_empty() && entries.iter().all(valid_entry)
            }
            Command::Remove { indexes } => valid_indexes(indexes, self.queue.queue.len()),
            Command::Move { from, to } => {
                *from < self.queue.queue.len()
                    && *to < self.queue.queue.len()
                    && !self.queue.shuffle
            }
            Command::Restore { before, indexes } => {
                valid_indexes(indexes, before.queue.len()) && valid_queue(before)
            }
            Command::Configure(c) => {
                matches!(c.limit, 0 | 1 | 3 | 5 | 10)
                    && matches!(c.order.as_str(), "random" | "sequential")
            }
            Command::SelectPage { cid } => self.pages.iter().any(|p| p.cid == *cid),
            Command::SetLoop { mode } => matches!(mode.as_str(), "sequence" | "single" | "list"),
            Command::Seek { position_ms } => {
                *position_ms <= i64::MAX as u64 / 1000 && self.queue.current_index >= 0
            }
            _ => true,
        };
        valid.then_some(command)
    }
    pub fn bvid(&self) -> &str {
        self.queue.active_track().map_or("", |t| &t.bvid)
    }
    pub fn measured_lufs(&self) -> Option<f64> {
        self.stream.measured_lufs
    }
    pub fn audio_id(&self) -> Option<i64> {
        self.stream.audio_id
    }
    pub fn page(&self) -> Option<&VideoPage> {
        self.pages.get(self.queue.current_page_index)
    }
    pub(crate) fn requested_page(&self) -> Option<&StartPage> {
        self.start.as_ref().or_else(|| {
            self.recent_pages
                .as_ref()
                .filter(|_| self.queue.queue_source == "recent")
                .and_then(|map| map.get(&self.bvid().to_ascii_lowercase()))
        })
    }
    fn cid(&self) -> Option<u64> {
        self.page().map(|p| p.cid)
    }
    fn supports(&self, kind: Premium) -> bool {
        kind != Premium::Dolby || self.dolby != DolbySupport::None
    }
    fn can_choose(&self, kind: Premium, quality: AudioQuality) -> bool {
        self.supports(kind)
            && (kind != Premium::Dolby
                || quality == AudioQuality::Dolby
                || self.dolby == DolbySupport::Atmos)
    }
    fn decodable(&self, kind: Premium) -> bool {
        self.undecodable.allows(
            kind,
            self.bvid(),
            self.cid().unwrap_or_default(),
            self.elapsed,
        )
    }
    /// 主动选音质时，放不了的记录作废，立即再试。
    fn retry_premium(&mut self) {
        let bvid = self.bvid().to_owned();
        for kind in self.config.quality.premium() {
            self.undecodable
                .retry(*kind, &bvid, self.cid().unwrap_or_default());
        }
    }
    fn switch_quality(&mut self, out: &mut Vec<Effect>) {
        // 只有同曲换源交接期间的选择需要补切，首播和断流恢复只保存偏好。
        if self.previous.is_some() {
            self.switch_again = true;
        } else if self.loaded
            && self.stream.audio_id.is_some()
            && matches!(self.phase, Phase::Playing | Phase::Paused)
        {
            self.start_switch(out);
        }
    }
    fn start_switch(&mut self, out: &mut Vec<Effect>) {
        // 保持旧播放器，收到新地址时再读取最新进度和暂停状态。
        self.switching = true;
        self.switch_again = false;
        out.push(self.request_audio());
    }
    fn finish_switch(&mut self, out: &mut Vec<Effect>) {
        self.previous = None;
        if self.switch_again {
            self.start_switch(out);
        }
    }
    pub(crate) fn allowed(&self, quality: AudioQuality) -> Allowed {
        if self.config.account_expired {
            return Allowed::default();
        }
        Allowed {
            hires: self.decodable(Premium::HiRes),
            dolby: self.can_choose(Premium::Dolby, quality) && self.decodable(Premium::Dolby),
        }
    }
    pub fn state(&self, at: u64) -> Value {
        let available: Vec<_> = self
            .stream
            .available_audio_ids
            .iter()
            // 这首放不了的也留在菜单里，再点一次就是重试。
            .filter(|id| Premium::of(**id).is_none_or(|kind| self.supports(kind)))
            .collect();
        json!({"queueRevision":self.revision,"journalSeq":self.journal_seq,"phase":self.phase,"playWhenReady":self.wanted,
        "audioId":self.stream.audio_id,"availableAudioIds":available,"audioBitrates":self.stream.audio_bitrates,
        "positionMs":self.position,"durationMs":self.duration,"at":at,"frozenAt":self.frozen_at,"speed":1,"bvid":self.bvid(),"cid":self.cid(),"notice":self.notice})
    }
    // 先用旧曲的实际进度检查，再用指令执行后的进度作基准，拖动和换歌不计入播放时间。
    pub fn check_freeze(&mut self, elapsed: u64, position: Option<u64>, now: u64) -> bool {
        let Some((last, start)) = self.heartbeat else {
            return false;
        };
        let gap = elapsed.saturating_sub(last);
        let advanced = position.unwrap_or(self.position).saturating_sub(start);
        if gap >= 30_000 && advanced.saturating_mul(2) < gap {
            self.frozen_at = Some(now);
            return true;
        }
        false
    }
    pub fn heartbeat(&mut self, elapsed: u64) {
        self.heartbeat = (self.wanted && self.phase != Phase::Interrupted && self.wait.is_none())
            .then_some((elapsed, self.position));
    }
    pub fn wait_deadline(&self) -> Option<u64> {
        self.wait.as_ref().map(|w| w.since + OFFLINE_LIMIT_MS)
    }
    pub(crate) fn update_clock(&mut self, elapsed: u64, out: &mut Vec<Effect>) {
        self.elapsed = elapsed;
        if self.wait_deadline().is_some_and(|end| elapsed >= end) {
            self.stop(Phase::Offline, out);
            self.message(
                if self.position == 0 {
                    "音频源暂时连不上，已停在当前歌曲，点击播放重试。"
                } else {
                    "音频源暂时连不上，已保留播放进度，点击播放重试。"
                },
                true,
            );
        }
    }
    fn wait_for_network(&mut self, out: &mut Vec<Effect>) {
        if self.wait.is_none() {
            self.message("网络断开，恢复后会自动接着放。", true);
            self.wait = Some(NetworkWait {
                since: self.elapsed,
                last: self.elapsed,
                step: 1,
                notice_id: self.notice_id,
                other_audio: None,
            });
        }
        self.token += 1;
        self.loaded = false;
        self.phase = Phase::Offline;
        self.retry_pending = true;
        out.push(Effect::Unload);
    }
    fn retry_offline(&mut self, out: &mut Vec<Effect>) {
        if self.phase != Phase::Offline || !self.retry_pending {
            return;
        }
        let wait = self.wait.as_mut().unwrap();
        if self.elapsed.saturating_sub(wait.last) < RETRY_DELAYS[wait.step] {
            return;
        }
        wait.last = self.elapsed;
        wait.step = (wait.step + 1).min(RETRY_DELAYS.len() - 1);
        self.resolve(out);
    }
    fn clear_wait(&mut self) {
        if self
            .wait
            .take()
            .is_some_and(|w| w.notice_id == self.notice_id)
        {
            self.notice = None;
        }
    }
    pub fn snapshot(&self, at: u64) -> Value {
        json!({"state":self.state(at),"queue":self.queue,"pages":self.pages,"pagesBvid":if self.pages.is_empty(){""}else{self.bvid()}})
    }
    pub fn message(&mut self, text: &str, error: bool) {
        self.notice_id += 1;
        self.notice =
            Some(json!({"id":self.notice_id,"text":text,"kind":if error{"error"}else{"info"}}));
    }
    fn collection(&self) -> bool {
        self.queue
            .queue
            .get(self.queue.current_index as usize)
            .is_some_and(|e| e.collection.is_some())
    }

    pub(crate) fn request_quality(&self) -> AudioQuality {
        // 自动恢复沿用出过声的音轨，手动切换和新歌用最新偏好。
        if self.played && !self.switching {
            if let Some(quality) = self.stream.audio_id.and_then(AudioQuality::of_track) {
                return quality;
            }
        }
        self.config.quality
    }
    fn request_audio(&self) -> Effect {
        Effect::Resolve {
            collection_id: None,
            token: self.token,
            bvid: self.bvid().into(),
            cid: self.cid(),
        }
    }
    fn account_changed(&mut self, out: &mut Vec<Effect>) {
        self.previous = None;
        self.switch_again = false;
        // 旧账号的声音可以继续，但不能再用它的地址回退。
        if self.stream.audio_id.and_then(Premium::of).is_some() {
            self.stream.url.clear();
        }
        self.stream
            .available_audio_ids
            .retain(|id| Premium::of(*id).is_none());
        self.stream
            .audio_bitrates
            .retain(|id, _| Premium::of(*id).is_none());
        if self.phase == Phase::Offline && self.wanted && self.cid().is_some() {
            self.retry_pending = true;
        }
        if self.switching
            || (!self.loaded
                && !self.retry_pending
                && self.cid().is_some()
                && matches!(self.phase, Phase::Loading | Phase::Interrupted))
        {
            out.push(self.request_audio());
        }
    }
    fn resolve(&mut self, out: &mut Vec<Effect>) {
        self.switching = false;
        self.switch_again = false;
        self.previous = None;
        self.token += 1;
        self.loaded = false;
        self.stable_seconds = 0;
        self.resuming = false;
        if self.phase != Phase::Interrupted {
            self.phase = if self.wait.is_some() {
                Phase::Offline
            } else {
                Phase::Loading
            };
        }
        self.wanted = true;
        self.retry_pending = false;
        self.ended_while_interrupted = false;
        out.push(Effect::Unload);
        if self.queue.collection_needs_refresh {
            let data = &self.queue.queue[self.queue.current_index as usize]
                .collection
                .as_ref()
                .unwrap()
                .data;
            out.push(Effect::Resolve {
                token: self.token,
                collection_id: Some(data.collection_id),
                bvid: data.anchor_bvid.clone(),
                cid: None,
            });
            return;
        }
        out.push(self.request_audio());
    }
    fn begin(
        &mut self,
        keep_page: bool,
        start: Option<StartPage>,
        random_start: bool,
        out: &mut Vec<Effect>,
    ) {
        if !keep_page {
            self.pages.clear();
            self.queue.reset_page();
        }
        self.revision += 1;
        self.stream = Stream::default();
        self.position = 0;
        self.clear_wait();
        self.refreshed_http = false;
        self.online_only = false;
        self.duration = 0;
        self.start = start;

        self.random_start = random_start;
        self.played = false;

        self.recorded = false;
        self.ticks = 0;

        if keep_page {
            self.set_page_duration();
        }
        self.retries = 0;
        self.resolve(out);
    }
    fn select(
        &mut self,
        index: usize,
        record: bool,
        history: bool,
        start: Option<StartPage>,
        random_start: bool,
        out: &mut Vec<Effect>,
    ) {
        if index >= self.queue.queue.len() {
            return;
        }
        self.queue.select_index(
            index,
            record && (!self.collection() || self.loaded),
            self.cid(),
            !history,
        );
        self.queue.mark_played(index);
        let refresh = self.queue.collection_needs_refresh;
        self.begin(
            false,
            start,
            (random_start || refresh) && self.queue.shuffle && self.config.order == "random",
            out,
        );
    }
    fn advance(
        &mut self,
        automatic: bool,
        failed: bool,
        skip_group: bool,
        random: &mut dyn FnMut() -> f64,
        out: &mut Vec<Effect>,
    ) {
        if self.queue.current_index < 0 {
            return;
        }
        let prefs = Preferences {
            order: self.config.order.clone(),
            limit: self.config.limit,
        };
        if !skip_group {
            if automatic && !failed && self.queue.loop_mode == "single" {
                self.begin(true, None, false, out);
                self.position = 0;
                return;
            }
            if self.collection() {
                if automatic {
                    self.queue.settle_collection_unit(self.cid());
                }
                if let Some(step) = self.queue.advance_collection(
                    &self.pages,
                    &self.config.disabled_pages,
                    random,
                    &prefs,
                    self.cid(),
                    self.loaded,
                ) {
                    self.begin(
                        step == "page",
                        None,
                        self.queue.shuffle && prefs.order == "random",
                        out,
                    );
                    return;
                }
            } else if self.pages.len() > 1
                && self.queue.advance_page(
                    &self.pages,
                    &self.config.disabled_pages,
                    random,
                    &prefs,
                    true,
                )
            {
                self.begin(true, None, false, out);
                return;
            }
        }
        match self.queue.next_navigation(automatic, failed, random) {
            QueueNavigation::Queue { index, .. } => {
                self.select(index, true, false, None, true, out)
            }
            _ if automatic => {
                if !failed {
                    self.position = 0;
                    self.played = false;
                    self.recorded = false;
                }
                self.stop(if failed { Phase::Failed } else { Phase::Paused }, out);
            }
            _ => self.message("已经是最后一首了", false),
        }
    }
    fn stop(&mut self, phase: Phase, out: &mut Vec<Effect>) {
        self.wait = None;
        self.online_only = false;
        self.switching = false;
        self.switch_again = false;
        self.previous = None;
        self.stream = Stream::default();

        self.phase = phase;
        self.ended_while_interrupted = false;
        self.retry_pending = false;
        self.token += 1;
        self.wanted = false;
        self.loaded = false;
        out.push(Effect::Unload);
    }
    fn pause(&mut self, out: &mut Vec<Effect>) {
        if !self.wanted {
            return;
        }
        self.clear_wait();
        self.stable_seconds = 0;
        if self.loaded {
            self.ended_while_interrupted = false;
            self.phase = Phase::Paused;
            self.wanted = false;
            out.push(Effect::Pause);
        } else {
            self.stop(Phase::Paused, out);
        }
    }
    fn play(&mut self, out: &mut Vec<Effect>) {
        if (self.wanted && self.phase != Phase::Offline) || self.queue.current_index < 0 {
            return;
        }
        self.wanted = true;
        self.retries = 0;
        self.failures = 0;
        self.refreshed_http = false;
        if let Some(wait) = &mut self.wait {
            wait.since = self.elapsed;
            wait.last = self.elapsed;
            wait.step = 1;
            if self.retry_pending && wait.other_audio.is_none() {
                self.resolve(out);
            }
            return;
        }
        self.notice = None;
        if self.loaded {
            self.resuming = true;
            self.phase = Phase::Buffering;
            out.push(Effect::Play);
        } else {
            self.resolve(out);
        }
    }
    // 游客响应和回退的旧音轨可能缺少刚才失败的档位，只补到本曲菜单。
    fn keep_failed_tracks(&self, next: &mut Stream) {
        let Some(cid) = self.cid() else { return };
        for &id in self.stream.available_audio_ids.iter().rev() {
            let Some(kind) = Premium::of(id) else {
                continue;
            };
            if !self.undecodable.failed(kind, self.bvid(), cid) {
                continue;
            }
            if !next.available_audio_ids.contains(&id) {
                next.available_audio_ids.insert(0, id);
            }
            if let Some(&rate) = self.stream.audio_bitrates.get(&id) {
                next.audio_bitrates.insert(id, rate);
            }
        }
    }
    fn load(&mut self, stream: Stream, out: &mut Vec<Effect>) {
        if self.loaded {
            self.token += 1;
            out.push(Effect::Unload);
        }
        self.loaded = true;
        self.online_only = false;
        let play = self.wanted && self.phase != Phase::Interrupted;
        if play {
            self.phase = Phase::Buffering;
        }
        out.push(Effect::Load {
            token: self.token,
            url: stream.url.clone(),
            position_ms: self.position,
            play,
        });
        self.stream = stream;
    }
    fn fail(&mut self, class: Failure, random: &mut dyn FnMut() -> f64, out: &mut Vec<Effect>) {
        self.switching = false;
        let broken_file =
            self.loaded && self.stream.url.starts_with("file://") && class == Failure::CacheFile;
        if broken_file {
            out.push(Effect::DiscardCache {
                bvid: self.bvid().into(),
                cid: self.cid().unwrap(),
                audio_id: self.stream.audio_id.unwrap(),
            });
        }
        let undecodable = self
            .stream
            .audio_id
            .and_then(Premium::of)
            .filter(|_| self.loaded && class == Failure::Decode);
        if let Some(kind) = undecodable {
            let bvid = self.bvid().to_owned();
            let unsupported =
                self.undecodable
                    .fail(kind, &bvid, self.cid().unwrap_or_default(), self.elapsed);
            if self.previous.is_none() {
                let name = match kind {
                    Premium::HiRes => " Hi-Res ",
                    Premium::Dolby => "杜比",
                };
                self.message(
                    &if unsupported {
                        format!("连续几首{name}音轨都无法播放，已先改用其他音质")
                    } else {
                        format!("这首歌的{name}音轨无法播放，已改用其他音质")
                    },
                    false,
                );
            }
        }
        if class != Failure::Restricted {
            if let Some(mut previous) = self.previous.take() {
                self.keep_failed_tracks(&mut previous);
                self.message("切换音质失败，已恢复原音质", false);
                self.load(previous, out);
                return;
            }
        }
        if broken_file || undecodable.is_some() {
            self.online_only = broken_file;
            let wanted = self.wanted;
            self.resolve(out);
            self.wanted = wanted;
            if !wanted {
                self.phase = Phase::Paused;
            }
            return;
        }
        self.stable_seconds = 0;
        if class == Failure::Restricted {
            self.message("B 站暂时限制了访问，已停在当前歌曲，请稍后重试。", true);
            self.stop(Phase::Restricted, out);
        } else if self.phase == Phase::Interrupted
            && matches!(class, Failure::Http | Failure::Network)
        {
            // 通话期间连接可能过期，等重新拿到焦点再取流。拔耳机或手动暂停仍会取消。
            self.retry_pending = true;
            self.loaded = false;
            self.token += 1;
            out.push(Effect::Unload);
        } else if !self.wanted || self.phase == Phase::Interrupted {
            self.stop(Phase::Paused, out);
        } else if self.loaded
            && class == Failure::Http
            && (self.resuming || self.played)
            && !self.refreshed_http
        {
            self.refreshed_http = true;
            self.resolve(out);
        } else if self.loaded && !self.played && matches!(class, Failure::Http | Failure::Network) {
            self.loaded = false;
            self.token += 1;
            self.phase = if self.wait.is_some() {
                Phase::Offline
            } else {
                Phase::Loading
            };
            out.push(Effect::Unload);
            out.push(Effect::TryNext);
        } else if class == Failure::Network && self.wait.is_some() {
            self.wait_for_network(out);
        } else if self.retries < 2 && self.played && class == Failure::Network {
            self.retries += 1;
            self.retry_pending = true;
            self.loaded = false;
            self.token += 1;
            self.phase = Phase::Loading;
            out.push(Effect::Unload);
            out.push(Effect::ScheduleRetry { token: self.token });
        } else if class == Failure::Network {
            self.wait_for_network(out);
        } else if self.played || matches!(class, Failure::Other | Failure::Decode) {
            self.message("播放中断，请稍后重试", true);
            self.stop(Phase::Failed, out);
        } else {
            let subject = if self.pages.len() > 1 {
                "该分P"
            } else {
                "该视频"
            };
            let text = match class {
                Failure::Disabled => "该视频的分P都已设为不想听".to_owned(),
                Failure::Paid => format!("{subject}是充电专属内容"),
                Failure::Region => format!("{subject}仅限大会员或部分地区观看"),
                Failure::Unavailable => format!("{subject}已被删除或设为私密"),
                Failure::NoAudio => format!("{subject}没有可播放的音频"),
                _ => "音频源暂时连不上".to_owned(),
            };
            if matches!(class, Failure::Unavailable | Failure::NoAudio) {
                out.push(Effect::Journal {
                    change: Change::Unavailable {
                        bvid: self.bvid().into(),
                        reason: text.clone(),
                    },
                });
            }
            self.failures += 1;
            if self.failures >= 5 {
                self.message("连续五首无法播放，已停止", true);
                self.stop(Phase::Failed, out);
            } else {
                self.message(&text, true);
                self.advance(true, true, false, random, out);
            }
        }
    }
    pub fn handle(&mut self, input: Input) -> Vec<Effect> {
        let mut out = Vec::new();
        let mut seed = self.seed;
        let mut random = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            (seed >> 32) as f64 / 4294967296.0
        };
        let mut save = true;
        match input {
            Input::Command(cmd) => {
                if matches!(&cmd,Command::SelectPage{cid} if Some(*cid)==self.cid()) {
                    return out;
                }
                if !matches!(
                    cmd,
                    Command::Seek { .. }
                        | Command::Configure(_)
                        | Command::AccountChanged
                        | Command::Dolby { .. }
                        | Command::RetryQuality
                ) {
                    self.sample(false, &mut out);
                }
                self.command(cmd, &mut random, &mut out)
            }
            Input::Player {
                token,
                event,
                position_ms,
                duration_ms,
            } => {
                if self.token != token {
                    return out;
                }
                if self.loaded {
                    if let Some(pos) = position_ms {
                        self.position = pos;
                    }
                    if let Some(duration) = duration_ms {
                        self.duration = duration;
                    }
                }
                if matches!(event, Event::Position) {
                    save = false;
                    if self.phase == Phase::Playing {
                        self.ticks = (self.ticks + 1) % 10;
                        save = self.ticks % 5 == 0;
                        self.sample(false, &mut out);
                    }
                } else if matches!(
                    event,
                    Event::Ended | Event::Paused | Event::Error { .. } | Event::Suppressed
                ) {
                    self.sample(matches!(event, Event::Ended), &mut out);
                } else if matches!(
                    event,
                    Event::Ready | Event::Buffering | Event::Resolved { .. }
                ) {
                    save = false;
                }
                self.event(event, &mut random, &mut out);
            }
        }
        self.seed = seed;
        if save || out.iter().any(|e| matches!(e, Effect::Journal { .. })) {
            out.push(Effect::Save);
        }
        out.push(Effect::Publish);
        out
    }

    fn set_page_duration(&mut self) {
        let Some(page) = self.pages.get(self.queue.current_page_index) else {
            return;
        };
        self.duration = page.duration_seconds.saturating_mul(1000);
    }

    fn sample(&mut self, ended: bool, out: &mut Vec<Effect>) {
        if !self.loaded || !self.played {
            return;
        }
        let Some(page) = self.page().cloned() else {
            return;
        };
        let pos = self.position;
        let dur = self.duration;
        if !self.recorded
            && (pos >= 30_000
                || (dur > 0 && (ended || pos.saturating_mul(10) >= dur.saturating_mul(9))))
        {
            self.recorded = true;
            out.push(Effect::Journal {
                change: Change::Played {
                    track: self.queue.active_track().unwrap().clone(),
                    page,
                },
            });
        }
    }

    fn remove(
        &mut self,
        indexes: &[usize],
        clear: bool,
        random: &mut dyn FnMut() -> f64,
        out: &mut Vec<Effect>,
    ) {
        let current = self.queue.current_index;
        let removed = clear || indexes.contains(&(current as usize));
        let wanted = self.wanted;
        if clear {
            self.queue.clear_queue();
        } else {
            // 先移除其他条目，否则删掉尾曲后 currentIndex 为 -1，剩余移除会被忽略。
            for &index in indexes.iter().rev() {
                if current != index as isize {
                    self.queue.remove_non_current_entry(index);
                }
            }
            if removed {
                self.queue.remove_current_entry(random);
            }
        }
        self.revision += 1;
        if removed {
            let pages = std::mem::take(&mut self.pages);
            self.undo = Some(Undo {
                after: self.queue.clone(),
                pages,
                position: self.position,
                duration: self.duration,
                wanted,
                recorded: self.recorded,
            });
            self.position = 0;
            self.duration = 0;
            self.played = false;
            self.recorded = false;

            self.failures = 0;
            self.notice = None;
            self.start = None;
            self.random_start = self.queue.shuffle && self.config.order == "random";
            if self.queue.current_index < 0 {
                self.stop(Phase::Idle, out);
            } else if wanted {
                self.begin(false, None, self.random_start, out);
            } else {
                if self.collection() {
                    let data = self.queue.queue[self.queue.current_index as usize]
                        .collection
                        .as_ref()
                        .unwrap()
                        .data
                        .clone();
                    self.queue
                        .freeze_collection(data, &self.config.order, random);
                }
                self.stop(Phase::Paused, out);
            }
        } else {
            self.undo = None;
        }
    }

    fn restore(&mut self, before: PlaybackQueue, indexes: &[usize], out: &mut Vec<Effect>) {
        self.revision += 1;
        let undo = self.undo.take().filter(|u| {
            indexes.contains(&(before.current_index as usize))
                && self.queue.current_index == u.after.current_index
                && self.queue.same_queue(&u.after)
                && self.queue.active_track().map(|t| &t.bvid)
                    == u.after.active_track().map(|t| &t.bvid)
        });
        let Some(undo) = undo else {
            self.queue.reinsert(&before, indexes);
            return;
        };
        self.queue.restore_queue(before);

        self.pages = undo.pages;
        self.position = undo.position;
        self.duration = undo.duration;
        self.start = None;
        self.played = undo.position > 0;
        self.recorded = undo.recorded;

        self.retries = 0;
        self.failures = 0;
        self.notice = None;
        if undo.wanted {
            self.resolve(out);
        } else {
            self.stop(Phase::Paused, out);
        }
    }

    fn command(&mut self, cmd: Command, random: &mut dyn FnMut() -> f64, out: &mut Vec<Effect>) {
        use Command::*;
        match cmd {
            Dismiss => {
                self.clear_wait();
                self.stop(Phase::Paused, out);
                self.position = 0;
                self.played = false;
                self.recorded = false;
            }
            InsertNext { entry } => {
                if self.queue.insert_next_video(entry) {
                    self.revision += 1;
                    if self.queue.current_index < 0 {
                        self.select(0, false, false, None, false, out);
                    }
                }
            }
            Append { entries } => {
                if self.queue.current_index < 0 {
                    self.queue.replace_queue(entries, "direct", None, None);
                    self.queue.reset_random(random);
                    self.select(0, false, false, None, false, out);
                } else if self.queue.append_videos(entries, random) > 0 {
                    self.revision += 1;
                }
            }
            AppendSearch {
                entries,
                version,
                source,
            } => {
                if self
                    .queue
                    .append_search_queue(entries, version, random, &source)
                {
                    self.revision += 1;
                }
            }
            Move { from, to } => {
                if self.queue.move_parent(from, to) {
                    self.revision += 1;
                }
            }
            Remove { indexes } => self.remove(&indexes, false, random, out),
            Clear => self.remove(&[], true, random, out),
            Restore { before, indexes } => self.restore(*before, &indexes, out),
            Dolby { support } => {
                self.dolby = support;
                self.undecodable.forget(Premium::Dolby);
            }
            RetryQuality => {
                let playing = self.stream.audio_id.and_then(Premium::of);
                let quality = self.config.quality;
                let available = &self.stream.available_audio_ids;
                let better = quality
                    .premium()
                    .iter()
                    .copied()
                    .take_while(|&kind| Some(kind) != playing)
                    .any(|kind| {
                        self.can_choose(kind, quality)
                            && available.iter().any(|&id| Premium::of(id) == Some(kind))
                    });
                if better && !self.config.account_expired {
                    self.retry_premium();
                    self.switch_quality(out);
                }
            }
            Configure(config) => {
                let changed = self.config.quality != config.quality;
                let identity_changed = self.config.account_expired != config.account_expired;
                self.config = config;
                if identity_changed {
                    self.account_changed(out);
                }
                if changed {
                    self.retry_premium();
                    if !identity_changed || !self.switching {
                        self.switch_quality(out);
                    }
                }
            }
            AccountChanged => self.account_changed(out),
            Play => self.play(out),
            Pause => self.pause(out),
            Toggle => {
                if self.wanted {
                    self.pause(out)
                } else {
                    self.play(out)
                }
            }
            Seek { position_ms } => {
                self.ended_while_interrupted = false;

                self.position = if self.duration > 0 {
                    position_ms.min(self.duration)
                } else {
                    position_ms
                };
                if self.loaded {
                    out.push(Effect::Seek {
                        position_ms: self.position,
                    });
                }
            }
            SetLoop { mode } => {
                self.queue.loop_mode = mode;
                self.revision += 1;
            }
            SetShuffle { on } => {
                self.queue.change_shuffle(on, random);
                self.revision += 1;
            }
            other => {
                self.failures = 0;
                self.notice = None;
                match other {
                    PlayList {
                        entries,
                        source,
                        search_version,
                        playlist_id,
                        index,
                        start_page,
                        recent_pages,
                    } => {
                        let Some(target) = entries.get(index) else {
                            return;
                        };
                        self.recent_pages = if source == "recent" {
                            recent_pages
                        } else {
                            None
                        };
                        let q = &mut self.queue;
                        if start_page.is_none()
                            && q.queue_source == source
                            && q.current_index == index as isize
                            && q.queue.get(index).is_some_and(|e| {
                                e.bvid.eq_ignore_ascii_case(&target.bvid)
                                    && e.entry_id == target.entry_id
                            })
                            && (!matches!(source.as_str(), "collection" | "search")
                                || q.queue_search_version == search_version)
                            && (source != "playlist" || q.playlist_id == playlist_id)
                        {
                            self.play(out);
                            return;
                        }
                        q.replace_queue(entries, &source, search_version, playlist_id);
                        q.reset_random(random);
                        self.select(index, false, false, start_page, false, out);
                    }
                    PlayIndex { index } => self.select(index, true, false, None, false, out),
                    Next | SkipGroup => {
                        self.advance(false, false, matches!(other, SkipGroup), random, out)
                    }
                    Previous => {
                        if !self.queue.shuffle
                            && !self.collection()
                            && self
                                .queue
                                .retreat_page(&self.pages, &self.config.disabled_pages)
                        {
                            self.begin(true, None, false, out);
                            return;
                        }
                        match self.queue.previous_navigation(&self.pages) {
                            QueueNavigation::Queue { index, cid, .. } => self.select(
                                index,
                                false,
                                cid.is_some(),
                                cid.flatten().map(|cid| StartPage {
                                    cid: Some(cid),
                                    page: None,
                                }),
                                false,
                                out,
                            ),
                            QueueNavigation::Page => self.begin(true, None, false, out),
                            _ => self.message("已经是第一首了", false),
                        }
                    }
                    SelectPage { cid } => {
                        if let Some(index) = self.pages.iter().position(|p| p.cid == cid) {
                            if self.collection() {
                                self.queue
                                    .select_collection_page(index, self.cid(), self.loaded);
                            } else {
                                self.queue.select_page(index);
                            }
                            self.begin(true, None, false, out);
                        }
                    }
                    _ => unreachable!(),
                }
            }
        }
    }
    fn event(&mut self, event: Event, random: &mut dyn FnMut() -> f64, out: &mut Vec<Effect>) {
        use Event::*;
        match event {
            Collection { data } => {
                let index = self.queue.current_index as usize;
                let Some(group) = self
                    .queue
                    .queue
                    .get(index)
                    .and_then(|t| t.collection.as_ref())
                else {
                    return;
                };
                let old = &group.data;
                let fallback = data.is_none();
                let mut snapshot = data.unwrap_or_else(|| old.clone());
                snapshot.added_at.clone_from(&old.added_at);
                snapshot.extra.clone_from(&old.extra);
                self.queue
                    .freeze_collection(snapshot, &self.config.order, random);
                if fallback {
                    self.message("合集来源无法校验，使用本地快照。", false);
                }
                self.revision += 1;
                self.resolve(out);
            }
            PagesUpdated { pages } => {
                // 刷新只重定位正在播放的 CID，不换源、不重置进度，也不沿用旧下标。
                let Some(cid) = self.cid() else { return };
                let Some(index) = pages.iter().position(|p| p.cid == cid) else {
                    return;
                };
                if pages == self.pages {
                    return;
                }
                if let Some(round) = &mut self.queue.random_page_round {
                    let indices: HashMap<_, _> =
                        pages.iter().enumerate().map(|(i, p)| (p.cid, i)).collect();
                    round.remaining = round
                        .remaining
                        .iter()
                        .filter_map(|&i| indices.get(&self.pages.get(i)?.cid).copied())
                        .collect();
                }
                self.queue.select_page(index);
                self.pages = pages;
                self.revision += 1;
            }
            Pages {
                pages,
                metadata,
                cached,
            } => {
                self.pages_checked = !cached;
                // 多分 P 的队列父项只更正原视频标题，避免把单个分 P 的信息写回父项。
                let metadata = if pages.len() > 1 {
                    TrackMetadata {
                        title: pages[0]
                            .video_title
                            .as_deref()
                            .or(metadata.title.as_deref())
                            .map(str::trim)
                            .filter(|t| !t.is_empty())
                            .map(str::to_owned),
                        ..Default::default()
                    }
                } else {
                    metadata
                };
                self.queue
                    .fill_track_metadata(self.queue.current_index as usize, metadata);
                let disabled = |p: &VideoPage| {
                    pages::is_page_disabled(&self.config.disabled_pages, self.bvid(), p.cid)
                };
                let requested = self.requested_page();
                let selected = requested.and_then(|s| {
                    pages
                        .iter()
                        .position(|p| s.cid.map_or(s.page == Some(p.page), |cid| cid == p.cid))
                });
                if selected.is_none() && requested.is_some_and(|s| s.cid.is_some()) {
                    self.message("找不到指定的分 P，请重新选择。", true);
                    self.stop(Phase::Failed, out);
                    return;
                }
                let index = selected.or_else(|| {
                    if self.random_start && requested.is_none() {
                        pages::pick_random_enabled_page_index(&pages, disabled, random)
                    } else {
                        pages::find_enabled_page_index(&pages, 0, 1, disabled)
                    }
                });
                let Some(index) = index else {
                    self.fail(Failure::Disabled, random, out);
                    return;
                };
                self.pages = pages;
                self.queue.select_page(index);
                self.revision += 1;
                self.set_page_duration();
                out.push(self.request_audio());
            }
            SwitchFailed => {
                self.switching = false;
                self.message("切换音质失败，继续使用当前音质", false);
            }
            Resolved { .. } if self.wait.as_ref().is_some_and(|w| w.other_audio.is_some()) => {
                self.wait_for_network(out);
            }
            Resolved {
                url,
                measured_lufs,
                audio_id,
                available_audio_ids,
                audio_bitrates,
            } => {
                let mut stream = Stream {
                    url,
                    measured_lufs,
                    audio_id,
                    available_audio_ids,
                    audio_bitrates,
                };
                let quality = self.request_quality();
                if !quality.wants_premium() || self.allowed(quality) == Allowed::default() {
                    self.keep_failed_tracks(&mut stream);
                }
                if std::mem::take(&mut self.switching) {
                    if audio_id.is_none() {
                        return;
                    }
                    if audio_id == self.stream.audio_id {
                        // 还是同一条音轨，不打断播放，只更新菜单里的可选项和码率。
                        self.stream.available_audio_ids = stream.available_audio_ids;
                        self.stream.audio_bitrates = stream.audio_bitrates;
                        return;
                    }
                    if !self.stream.url.is_empty() {
                        self.previous = Some(std::mem::take(&mut self.stream));
                    }
                }
                self.load(stream, out);
            }
            Ready => self.finish_switch(out),
            Playing if self.wanted && self.phase != Phase::Interrupted => {
                self.clear_wait();
                self.finish_switch(out);
                self.phase = Phase::Playing;
                if !self.played {
                    out.push(Effect::Journal {
                        change: Change::Available {
                            bvid: self.bvid().into(),
                        },
                    });
                }
                self.played = true;
                self.failures = 0;
            }
            Buffering if self.wanted && self.phase != Phase::Interrupted => {
                self.phase = Phase::Buffering;
                self.stable_seconds = 0;
            }
            Paused => self.pause(out),
            Ended if self.wanted && self.phase != Phase::Interrupted && self.loaded => {
                self.advance(true, false, false, random, out)
            }
            Ended if self.phase == Phase::Interrupted && self.loaded => {
                self.ended_while_interrupted = true
            }
            Suppressed if self.wanted => {
                self.stable_seconds = 0;
                if let Some(wait) = &mut self.wait {
                    wait.other_audio = None;
                    self.token += 1;
                    self.loaded = false;
                    self.retry_pending = true;
                    out.push(Effect::Unload);
                }
                self.phase = Phase::Interrupted;
                out.push(Effect::Pause);
            }
            Gain if self.phase == Phase::Interrupted => {
                if self.ended_while_interrupted {
                    self.phase = Phase::Loading;
                    self.advance(true, false, false, random, out);
                } else if self.retry_pending {
                    if let Some(wait) = &mut self.wait {
                        wait.other_audio = None;
                        wait.last = self.elapsed;
                    }
                    self.phase = Phase::Loading;
                    self.resolve(out);
                } else if self.loaded {
                    self.resuming = true;
                    self.phase = Phase::Buffering;
                    out.push(Effect::Play);
                } else {
                    self.phase = Phase::Loading;
                }
            }
            Error { class } => self.fail(class, random, out),
            NetworkAvailable if self.phase == Phase::Offline && self.wanted => {
                let wait = self.wait.as_mut().unwrap();
                wait.step = 0;
                if wait.other_audio.is_none() {
                    self.retry_offline(out);
                }
            }
            Position if self.phase == Phase::Offline && self.wanted => {
                self.wait.as_mut().unwrap().other_audio = None;
                self.retry_offline(out);
            }
            OtherAudio if self.phase == Phase::Offline && self.wanted => {
                let wait = self.wait.as_mut().unwrap();
                // 冻结期间没有心跳，不能算作连续出声。
                let since = wait
                    .other_audio
                    .filter(|(_, last)| self.elapsed.saturating_sub(*last) <= 1500)
                    .map_or(self.elapsed, |(start, _)| start);
                wait.other_audio = Some((since, self.elapsed));
                if self.elapsed.saturating_sub(since) >= 5000 {
                    self.pause(out);
                }
            }
            Retry if self.phase == Phase::Loading && self.retry_pending => self.resolve(out),
            Position if self.phase == Phase::Playing => {
                self.stable_seconds = self.stable_seconds.saturating_add(1);
                if self.stable_seconds >= 30 {
                    self.retries = 0;
                    self.resuming = false;
                    self.refreshed_http = false;
                    if let Some(kind) = self.stream.audio_id.and_then(Premium::of) {
                        self.undecodable.works(kind);
                    }
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn playlist() -> Engine {
        let mut e = Engine::default();
        e.handle(Input::Command(Command::PlayList {
            entries: (0..6)
                .map(|i| QueueInput {
                    bvid: format!("BV000000000{i}"),
                    ..Default::default()
                })
                .collect(),
            source: "playlist".into(),
            index: 0,
            search_version: None,
            playlist_id: None,
            start_page: None,
            recent_pages: None,
        }));
        e
    }
    fn event(e: &mut Engine, event: Event) -> Vec<Effect> {
        e.handle(Input::Player {
            token: e.token,
            event,
            position_ms: None,
            duration_ms: None,
        })
    }
    fn playing(e: &mut Engine) {
        event(
            e,
            Event::Resolved {
                url: "合成地址".into(),
                measured_lufs: None,
                audio_id: Some(30280),
                available_audio_ids: vec![30280],
                audio_bitrates: Default::default(),
            },
        );
        event(e, Event::Playing);
    }
    fn pages(e: &mut Engine) {
        event(
            e,
            Event::Pages {
                cached: false,
                pages: (1..=3)
                    .map(|page| VideoPage {
                        page,
                        cid: page.into(),
                        duration_seconds: 100,
                        ..Default::default()
                    })
                    .collect(),
                metadata: TrackMetadata {
                    title: Some("完整视频".into()),
                    duration_seconds: Some(300),
                    ..Default::default()
                },
            },
        );
    }
    fn error(e: &mut Engine, class: Failure) -> Vec<Effect> {
        event(e, Event::Error { class })
    }
    #[test]
    fn freeze_checks_progress_before_seek_pause_and_track_changes() {
        let mut e = playlist();
        pages(&mut e);
        playing(&mut e);
        e.heartbeat(0);
        assert!(!e.check_freeze(29_999, Some(0), 90_000));
        assert!(!e.check_freeze(30_000, Some(15_000), 10));
        e.handle(Input::Command(Command::Seek {
            position_ms: 60_000,
        }));
        e.heartbeat(30_000);
        assert!(!e.check_freeze(60_000, Some(90_000), 1));
        event(&mut e, Event::Ended);
        e.heartbeat(60_000);
        assert_eq!(e.phase, Phase::Loading);
        assert!(e.check_freeze(90_000, None, 123));
        e.handle(Input::Command(Command::Pause));
        e.heartbeat(90_000);
        assert!(!e.check_freeze(190_000, None, 456));
        assert_eq!(e.state(0)["frozenAt"], 123);
        e.handle(Input::Command(Command::Play));
        playing(&mut e);
        event(&mut e, Event::Suppressed);
        e.heartbeat(190_000);
        assert!(!e.check_freeze(290_000, Some(0), 789));
        event(&mut e, Event::Gain);
        e.heartbeat(290_000);
        assert!(e.check_freeze(320_000, Some(14_999), 42));
        assert_eq!(e.frozen_at, Some(42));
        e.handle(Input::Command(Command::Clear));
        e.heartbeat(320_000);
        assert!(!e.check_freeze(420_000, None, 900));
    }

    #[test]
    fn shuffle_previous_uses_history_instead_of_adjacent_page() {
        let mut e = playlist();
        pages(&mut e);
        e.handle(Input::Command(Command::SetShuffle { on: true }));
        e.queue.select_page(2);
        e.queue.history.push(HistoryEntry::Item(Box::new(
            crate::queue::PlaybackHistory {
                index: 0,
                cid: Some(1),
                ..Default::default()
            },
        )));
        e.handle(Input::Command(Command::Previous));
        assert_eq!(e.cid(), Some(1));
        assert!(e.queue.history.is_empty());
    }
    #[test]
    fn recent_pages_follow_the_list_and_explicit_start_wins() {
        let mut e = Engine::default();
        let data = json!({
            "kind":"playList","source":"recent","index":0,
            "entries":[{"bvid":"BV0000000000"},{"bvid":"BV0000000001"}],
            "startPage":{"cid":3},
            "recentPages":{"bv0000000000":{"cid":2,"page":2},"bv0000000001":{"cid":3,"page":3}}
        });
        let cmd = e.parse_command(&data.to_string()).unwrap();
        e.handle(Input::Command(cmd));
        pages(&mut e);
        assert_eq!(e.cid(), Some(3));
        let mut e: Engine = serde_json::from_value(json!(e)).unwrap();
        e.handle(Input::Command(Command::SkipGroup));
        pages(&mut e);
        assert_eq!(e.cid(), Some(3));
        e.handle(Input::Command(Command::PlayIndex { index: 0 }));
        pages(&mut e);
        assert_eq!(e.cid(), Some(2));
        e.handle(Input::Command(Command::PlayIndex { index: 1 }));
        pages(&mut e);
        assert_eq!(e.cid(), Some(3));
    }
    #[test]
    fn a_reordered_cid_wins_over_the_old_page_number() {
        let mut e = playlist();
        e.start = Some(StartPage {
            cid: Some(3),
            page: Some(1),
        });
        pages(&mut e);
        assert_eq!(e.cid(), Some(3));
        let mut e = playlist();
        e.start = Some(StartPage {
            cid: Some(4),
            page: Some(1),
        });
        pages(&mut e);
        assert_eq!(e.phase, Phase::Failed);
        assert!(e.cid().is_none());
    }

    #[test]
    fn selecting_the_same_page_is_a_noop() {
        let mut e = playlist();
        pages(&mut e);
        playing(&mut e);
        e.position = 32_000;
        let before = e.snapshot(0);
        let token = e.token;
        assert!(e
            .handle(Input::Command(Command::SelectPage { cid: 1 }))
            .is_empty());
        assert_eq!(e.snapshot(0), before);
        assert_eq!(e.token, token);
    }
    #[test]
    fn system_recovery_keeps_position_but_dismissing_the_task_only_keeps_the_page() {
        let mut e = playlist();
        pages(&mut e);
        e.handle(Input::Command(Command::SelectPage { cid: 2 }));
        playing(&mut e);
        e.position = 35_000;
        let mut legacy = json!(e);
        legacy["config"]["progressMode"] = json!("all");
        let restored: Engine = serde_json::from_value(legacy).unwrap();
        assert_eq!((restored.cid(), restored.position), (Some(2), 35_000));
        let effects = e.handle(Input::Command(Command::Dismiss));
        assert!(effects.iter().any(|fx| matches!(fx, Effect::Save)));
        let reopened: Engine = serde_json::from_value(json!(e)).unwrap();
        assert_eq!((reopened.cid(), reopened.position), (Some(2), 0));
    }
    #[test]
    fn fresh_metadata_replaces_stale_values_only_for_single_page() {
        for count in [1, 2] {
            let mut e = playlist();
            let track = &mut e.queue.queue[0];
            track.title = "旧分P".into();
            track.uploader = "旧作者".into();
            track.thumbnail_url = "旧封面".into();
            track.duration_seconds = 700;
            let pages = (1..=count)
                .map(|page| VideoPage {
                    page,
                    cid: page.into(),
                    ..Default::default()
                })
                .collect();
            event(
                &mut e,
                Event::Pages {
                    cached: false,
                    pages,
                    metadata: TrackMetadata {
                        title: Some("新标题".into()),
                        uploader: Some("新作者".into()),
                        thumbnail_url: Some("新封面".into()),
                        duration_seconds: Some(100),
                    },
                },
            );
            let t = e.queue.active_track().unwrap();
            assert_eq!(t.title, "新标题");
            let expected = if count == 1 {
                ("新作者", "新封面", 100)
            } else {
                ("旧作者", "旧封面", 700)
            };
            assert_eq!(
                (
                    t.uploader.as_str(),
                    t.thumbnail_url.as_str(),
                    t.duration_seconds
                ),
                expected
            );
        }
    }
    #[test]
    fn pausing_even_long_videos_writes_no_per_video_checkpoint() {
        for (saved, actual, expected) in [(900, 599_999, false), (100, 600_000, false)] {
            let mut e = playlist();
            e.queue.queue[0].duration_seconds = saved;
            event(
                &mut e,
                Event::Pages {
                    cached: false,
                    pages: vec![VideoPage {
                        cid: 1,
                        page: 1,
                        duration_seconds: saved,
                        ..Default::default()
                    }],
                    metadata: Default::default(),
                },
            );
            playing(&mut e);
            let effects = e.handle(Input::Player {
                event: Event::Paused,
                token: e.token,
                position_ms: Some(35_000),
                duration_ms: Some(actual),
            });
            assert_eq!(
                effects.iter().any(|f| matches!(
                    f,
                    Effect::Journal {
                        change: Change::Progress { .. }
                    }
                )),
                expected
            );
        }
    }
    #[test]
    fn network_retries_twice_then_stops_and_stability_replenishes() {
        for stable in [false, true] {
            let mut e = playlist();
            pages(&mut e);
            playing(&mut e);
            e.position = 12345;
            for _ in 0..2 {
                assert!(error(&mut e, Failure::Network)
                    .iter()
                    .any(|fx| matches!(fx, Effect::ScheduleRetry { .. })));
                event(&mut e, Event::Retry);
                playing(&mut e);
            }
            for _ in 0..29 {
                event(&mut e, Event::Position);
            }
            if stable {
                event(&mut e, Event::Position);
            }
            error(&mut e, Failure::Network);
            assert_eq!(
                e.phase,
                if stable {
                    Phase::Loading
                } else {
                    Phase::Offline
                }
            );
            assert_eq!((e.queue.current_index, e.position), (0, 12345));
        }
    }
    #[test]
    fn expired_resume_reloads_at_position_and_other_interruptions_never_skip() {
        for class in [
            Failure::Decode,
            Failure::Http,
            Failure::Unavailable,
            Failure::Restricted,
            Failure::Other,
        ] {
            let mut e = playlist();
            pages(&mut e);
            playing(&mut e);
            e.position = 28000;
            event(&mut e, Event::Paused);
            e.handle(Input::Command(Command::Play));
            assert!(error(&mut e, Failure::Http)
                .iter()
                .any(|fx| matches!(fx, Effect::Resolve { cid: Some(1), .. })));
            let effects = event(
                &mut e,
                Event::Resolved {
                    url: "新地址".into(),
                    measured_lufs: None,
                    audio_id: Some(30280),
                    available_audio_ids: vec![30280],
                    audio_bitrates: Default::default(),
                },
            );
            assert!(matches!(
                effects[0],
                Effect::Load {
                    position_ms: 28000,
                    ..
                }
            ));
            event(&mut e, Event::Playing);
            error(&mut e, class);
            assert!(!e.wanted);
            assert_eq!((e.position, e.queue.current_index), (28000, 0));
        }
    }
    #[test]
    fn failed_candidates_skip_only_http_and_unavailable() {
        for class in [
            Failure::NoAudio,
            Failure::Paid,
            Failure::Region,
            Failure::Unavailable,
            Failure::Http,
            Failure::Other,
            Failure::Decode,
        ] {
            let mut e = playlist();
            event(
                &mut e,
                Event::Resolved {
                    url: "首选".into(),
                    measured_lufs: None,
                    audio_id: Some(30280),
                    available_audio_ids: vec![30280],
                    audio_bitrates: Default::default(),
                },
            );
            if class == Failure::Http {
                assert!(error(&mut e, class)
                    .iter()
                    .any(|f| matches!(f, Effect::TryNext)));
            }
            let out = error(&mut e, class);
            assert_eq!(
                e.queue.current_index,
                if matches!(class, Failure::Decode | Failure::Other) {
                    0
                } else {
                    1
                }
            );
            assert_eq!(
                out.iter().any(|f| matches!(
                    f,
                    Effect::Journal {
                        change: Change::Unavailable { .. }
                    }
                )),
                matches!(class, Failure::NoAudio | Failure::Unavailable)
            );
        }
    }
    #[test]
    fn focus_race_during_end_and_loading_waits_for_gain() {
        let mut e = playlist();
        playing(&mut e);
        event(&mut e, Event::Suppressed);
        event(&mut e, Event::Ended);
        assert_eq!((e.queue.current_index, e.phase), (0, Phase::Interrupted));
        event(&mut e, Event::Gain);
        assert_eq!(e.queue.current_index, 1);
        event(&mut e, Event::Suppressed);
        pages(&mut e);
        assert!(matches!(
            event(
                &mut e,
                Event::Resolved {
                    url: "新".into(),
                    measured_lufs: None,
                    audio_id: Some(30280),
                    available_audio_ids: vec![30280],
                    audio_bitrates: Default::default(),
                }
            )[0],
            Effect::Load { play: false, .. }
        ));
        event(&mut e, Event::Paused);
        assert!(!event(&mut e, Event::Gain)
            .iter()
            .any(|f| matches!(f, Effect::Play)));
        assert_eq!(e.phase, Phase::Paused);
    }
    #[test]
    fn interrupted_stream_recovers_only_after_gain_and_never_after_unplug() {
        for unplugged in [false, true] {
            let mut e = playlist();
            pages(&mut e);
            playing(&mut e);
            e.position = 37_000;
            event(&mut e, Event::Suppressed);
            let effects = error(&mut e, Failure::Network);
            assert!(effects
                .iter()
                .all(|fx| !matches!(fx, Effect::ScheduleRetry { .. } | Effect::Resolve { .. })));
            assert_eq!(e.phase, Phase::Interrupted);
            if unplugged {
                event(&mut e, Event::Paused);
            }
            let effects = event(&mut e, Event::Gain);
            assert_eq!(
                effects
                    .iter()
                    .any(|fx| matches!(fx, Effect::Resolve { cid: Some(1), .. })),
                !unplugged
            );
            assert_eq!(
                (e.wanted, e.position, e.queue.current_index),
                (!unplugged, 37_000, 0)
            );
        }
    }

    #[test]
    fn seek_during_interruption_cancels_a_pending_advance() {
        let mut e = playlist();
        pages(&mut e);
        playing(&mut e);
        event(&mut e, Event::Suppressed);
        event(&mut e, Event::Ended);
        e.handle(Input::Command(Command::Seek { position_ms: 7_000 }));
        assert!(matches!(event(&mut e, Event::Gain)[0], Effect::Play));
        assert_eq!((e.cid(), e.position), (Some(1), 7_000));
        assert!(error(&mut e, Failure::Http)
            .iter()
            .any(|fx| matches!(fx, Effect::Resolve { cid: Some(1), .. })));
    }

    #[test]
    fn cancelled_recovery_and_late_page_results_do_not_change_new_request() {
        let mut e = playlist();
        playing(&mut e);
        error(&mut e, Failure::Network);
        let token = e.token;
        e.handle(Input::Command(Command::Next));
        for event in [
            Event::Retry,
            Event::Collection { data: None },
            Event::Pages {
                cached: false,
                pages: vec![],
                metadata: Default::default(),
            },
        ] {
            assert!(e
                .handle(Input::Player {
                    token,
                    event,
                    position_ms: None,
                    duration_ms: None
                })
                .is_empty());
        }
        assert_eq!((e.queue.current_index, e.phase), (1, Phase::Loading));
    }
    #[test]
    fn multipart_history_disabled_pages_and_loops() {
        let mut e = playlist();
        e.config
            .disabled_pages
            .insert(e.bvid().to_ascii_lowercase(), [2].into_iter().collect());
        pages(&mut e);
        assert_eq!(e.queue.active_track().unwrap().title, "完整视频");
        playing(&mut e);
        event(&mut e, Event::Ended);
        assert_eq!(e.cid(), Some(3));
        e.handle(Input::Command(Command::Previous));
        assert_eq!(e.cid(), Some(1));
        e.queue.loop_mode = "single".into();
        playing(&mut e);
        event(&mut e, Event::Ended);
        assert_eq!(e.cid(), Some(1));
        error(&mut e, Failure::NoAudio);
        assert_eq!(e.cid(), Some(3));
        e.handle(Input::Command(Command::SkipGroup));
        assert_eq!(e.queue.current_index, 1);
    }
    #[test]
    fn editing_and_undo_keep_the_original_intent() {
        for wanted in [true, false] {
            let mut e = playlist();
            pages(&mut e);
            playing(&mut e);
            e.position = 35000;
            if !wanted {
                e.handle(Input::Command(Command::Pause));
            }
            let before = Box::new(e.queue.clone());
            e.handle(Input::Command(Command::Remove {
                indexes: vec![0, 3],
            }));
            assert_eq!(e.bvid(), "BV0000000001");
            assert_eq!(e.wanted, wanted);
            e.handle(Input::Command(Command::Restore {
                before: before.clone(),
                indexes: vec![0, 3],
            }));
            assert_eq!((e.position, e.wanted, e.cid()), (35000, wanted, Some(1)));
            e.handle(Input::Command(Command::Clear));
            assert_eq!(e.phase, Phase::Idle);
            e.handle(Input::Command(Command::Restore {
                before,
                indexes: (0..6).collect(),
            }));
            assert_eq!(
                (e.position, e.wanted, e.queue.queue.len()),
                (35000, wanted, 6)
            );
        }
    }
    #[test]
    fn restore_after_song_changed_reinserts_without_interrupting() {
        let mut e = playlist();
        let before = Box::new(e.queue.clone());
        e.handle(Input::Command(Command::Remove { indexes: vec![0] }));
        e.handle(Input::Command(Command::Next));
        let token = e.token;
        e.handle(Input::Command(Command::Restore {
            before,
            indexes: vec![0],
        }));
        assert_eq!(
            (e.token, e.queue.current_index, e.queue.queue.len()),
            (token, 2, 6)
        );
        for indexes in [vec![1, 1], vec![3, 1], vec![6], vec![]] {
            assert!(e
                .parse_command(
                    &json!({"kind":"restore","before":e.queue,"indexes":indexes}).to_string()
                )
                .is_none());
        }
    }
    #[test]
    fn counts_once_without_recording_a_checkpoint() {
        let mut e = playlist();
        pages(&mut e);
        playing(&mut e);
        e.position = 29999;
        let counted = |out: Vec<Effect>| {
            out.iter().any(|fx| {
                matches!(
                    fx,
                    Effect::Journal {
                        change: Change::Played { .. }
                    }
                )
            })
        };
        assert!(!counted(event(&mut e, Event::Position)));
        e.position = 30000;
        assert!(counted(event(&mut e, Event::Position)));
        assert!(!counted(event(&mut e, Event::Position)));
        let out = e.handle(Input::Command(Command::Pause));
        assert!(!out.iter().any(|fx| matches!(
            fx,
            Effect::Journal {
                change: Change::Progress { .. }
            }
        )));
    }
    #[test]
    fn empty_queue_insert_append_move_and_remove_the_tail() {
        let mut e = Engine::default();
        let item = |i| QueueInput {
            bvid: format!("BV000000000{i}"),
            ..Default::default()
        };
        e.handle(Input::Command(Command::InsertNext { entry: item(1) }));
        assert!(e.wanted);
        e.handle(Input::Command(Command::Append {
            entries: vec![item(2), item(3)],
        }));
        e.handle(Input::Command(Command::Move { from: 0, to: 2 }));
        assert_eq!(e.queue.current_index, 2);
        e.handle(Input::Command(Command::Remove {
            indexes: vec![0, 2],
        }));
        assert_eq!(e.queue.queue.len(), 1);
        assert_eq!(e.queue.queue[0].bvid, "BV0000000003");
        assert_eq!(e.phase, Phase::Idle);
        e.handle(Input::Command(Command::Clear));
        e.handle(Input::Command(Command::Append {
            entries: vec![item(4)],
        }));
        assert_eq!(e.bvid(), "BV0000000004");
        assert!(e.wanted);
    }

    #[test]
    fn short_song_counts_at_ninety_percent() {
        let mut e = playlist();
        pages(&mut e);
        playing(&mut e);
        e.duration = 20000;
        e.position = 17999;
        event(&mut e, Event::Position);
        assert!(!e.recorded);
        e.position = 18000;
        event(&mut e, Event::Position);
        assert!(e.recorded);
    }
    #[test]
    fn random_page_limit_and_stale_search_appends() {
        let mut e = playlist();
        e.config.limit = 1;
        e.queue.queue_source = "search".into();
        e.queue.queue_search_version = Some(5);
        for version in [4, 5] {
            e.handle(Input::Command(Command::AppendSearch {
                entries: vec![QueueInput {
                    bvid: "BV0000000008".into(),
                    ..Default::default()
                }],
                version,
                source: "search".into(),
            }));
            assert_eq!(e.queue.queue.len(), if version == 4 { 6 } else { 7 });
        }
        e.handle(Input::Command(Command::SetShuffle { on: true }));
        pages(&mut e);
        playing(&mut e);
        event(&mut e, Event::Ended);
        assert_ne!(e.queue.current_index, 0);
        e.handle(Input::Command(Command::Previous));
        assert_eq!(e.queue.current_index, 0);
    }
    #[test]
    fn invalid_commands_leave_selection_untouched() {
        let mut e = playlist();
        playing(&mut e);
        let before = e.snapshot(0);
        for value in [
            json!({"kind":"playIndex","index":-1}),
            json!({"kind":"playIndex","index":6}),
            json!({"kind":"playList","source":"direct","index":0,"entries":[]}),
            json!({"kind":"seek","positionMs":u64::MAX}),
            json!({"kind":"selectPage","cid":123}),
        ] {
            assert!(e.parse_command(&value.to_string()).is_none());
        }
        assert_eq!(before, e.snapshot(0));
    }
    #[test]
    fn rapid_next_rejects_late_result_error_and_ended() {
        let mut e = playlist();
        playing(&mut e);
        let first = e.token;
        e.handle(Input::Command(Command::Next));
        let second = e.token;
        e.handle(Input::Command(Command::Next));
        for token in [first, second] {
            for event in [
                Event::Ended,
                Event::Error {
                    class: Failure::Restricted,
                },
                Event::Resolved {
                    url: "过期".into(),
                    measured_lufs: None,
                    audio_id: Some(30280),
                    available_audio_ids: vec![30280],
                    audio_bitrates: Default::default(),
                },
            ] {
                assert!(e
                    .handle(Input::Player {
                        token,
                        event,
                        position_ms: Some(1234),
                        duration_ms: None
                    })
                    .is_empty());
            }
        }
        assert_eq!(
            (e.queue.current_index, e.position, e.phase),
            (2, 0, Phase::Loading)
        );
        playing(&mut e);
        event(&mut e, Event::Ended);
        assert_eq!(e.queue.current_index, 3);
    }
    #[test]
    fn pause_retains_audio_and_focus_loss_blocks_ended() {
        let mut e = playlist();
        playing(&mut e);
        let token = e.token;
        e.handle(Input::Command(Command::Seek { position_ms: 2500 }));
        event(&mut e, Event::Paused);
        event(&mut e, Event::Ended);
        assert_eq!(
            (e.queue.current_index, e.token, e.position),
            (0, token, 2500)
        );
        assert!(matches!(
            e.handle(Input::Command(Command::Play))[0],
            Effect::Play
        ));
        event(&mut e, Event::Ended);
        let stale = e.token;
        event(&mut e, Event::Paused);
        assert!(e
            .handle(Input::Player {
                token: stale,
                event: Event::Resolved {
                    url: "旧".into(),
                    measured_lufs: None,
                    audio_id: Some(30280),
                    available_audio_ids: vec![30280],
                    audio_bitrates: Default::default(),
                },
                position_ms: None,
                duration_ms: None
            })
            .is_empty());
        assert_eq!(e.phase, Phase::Paused);
    }
    #[test]
    fn five_failures_stop_even_in_single_loop() {
        let mut e = playlist();
        e.queue.loop_mode = "single".into();
        for i in 0..5 {
            assert_eq!(e.queue.current_index, i);
            event(
                &mut e,
                Event::Error {
                    class: Failure::Http,
                },
            );
        }
        assert_eq!((e.queue.current_index, e.phase), (4, Phase::Failed));
    }
    #[test]
    fn network_and_restriction_keep_current() {
        for (class, phase) in [
            (Failure::Network, Phase::Offline),
            (Failure::Restricted, Phase::Restricted),
        ] {
            let mut e = playlist();
            event(&mut e, Event::Error { class });
            assert_eq!((e.phase, e.queue.current_index), (phase, 0));
        }
    }
    #[test]
    fn expired_url_while_seeking_reloads_once() {
        let mut e = playlist();
        pages(&mut e);
        playing(&mut e);
        for _ in 0..60 {
            event(&mut e, Event::Position);
        }
        e.handle(Input::Command(Command::Seek {
            position_ms: 90_000,
        }));
        let out = error(&mut e, Failure::Http);
        assert!(
            out.iter()
                .any(|fx| matches!(fx, Effect::Resolve { cid: Some(1), .. })),
            "{:?} {:?}",
            e.phase,
            e.notice
        );
        assert_eq!((e.position, e.wanted), (90_000, true));
        playing(&mut e);
        for _ in 0..30 {
            event(&mut e, Event::Position);
        }
        assert!(error(&mut e, Failure::Http)
            .iter()
            .any(|fx| matches!(fx, Effect::Resolve { .. })));
        playing(&mut e);
        error(&mut e, Failure::Http);
        assert!(!e.wanted);
    }
    #[test]
    fn replay_after_a_second_long_pause_refreshes_again() {
        let mut e = playlist();
        pages(&mut e);
        playing(&mut e);
        for _ in 0..2 {
            event(&mut e, Event::Paused);
            e.handle(Input::Command(Command::Play));
            assert!(error(&mut e, Failure::Http)
                .iter()
                .any(|fx| matches!(fx, Effect::Resolve { .. })));
            playing(&mut e);
            for _ in 0..10 {
                event(&mut e, Event::Position);
            }
        }
    }

    #[test]
    fn device_failures_keep_the_cached_file() {
        for class in [Failure::Decode, Failure::Other] {
            let mut e = playlist();
            pages(&mut e);
            event(
                &mut e,
                Event::Resolved {
                    url: "file:///cache/test.m4a".into(),
                    measured_lufs: None,
                    audio_id: Some(30280),
                    available_audio_ids: vec![30280],
                    audio_bitrates: Default::default(),
                },
            );
            let out = error(&mut e, class);
            assert!(!out
                .iter()
                .any(|fx| matches!(fx, Effect::DiscardCache { .. })));
            assert!(!e.wanted);
        }
    }

    #[test]
    fn broken_cache_file_falls_back_online() {
        for class in [Failure::Decode, Failure::Other] {
            let mut e = playlist();
            pages(&mut e);
            event(
                &mut e,
                Event::Resolved {
                    url: "file:///cache/0123456789abcdef.m4a".into(),
                    measured_lufs: None,
                    audio_id: Some(30280),
                    available_audio_ids: vec![30280],
                    audio_bitrates: Default::default(),
                },
            );
            e.position = 12345;
            let out = error(&mut e, Failure::CacheFile);
            assert!(matches!(
                out[0],
                Effect::DiscardCache {
                    cid: 1,
                    audio_id: 30280,
                    ..
                }
            ));
            assert!(e.online_only);
            assert!(
                out.iter().any(|fx| matches!(fx, Effect::Resolve { .. })),
                "{:?} {:?}",
                e.phase,
                e.notice
            );
            playing(&mut e);
            assert_eq!(e.position, 12345);
            assert!(!e.online_only);
            error(&mut e, class);
            assert!(!e.wanted);
        }
    }
}
