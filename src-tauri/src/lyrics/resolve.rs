use super::*;
use match_info::{Evidence, MatchInfo, Recording, SongIdentity, Synchronization, VersionTag};
use matching::{Eligibility, Identity};
use std::sync::atomic::{AtomicU64, Ordering};

static GENERATION: AtomicU64 = AtomicU64::new(0);

pub(super) fn check_current(generation: Option<u64>) -> Result<(), String> {
    if generation.is_some_and(|g| g != GENERATION.load(Ordering::SeqCst)) {
        return Err("歌词请求已过期".into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LyricsOptions {
    vkeys: bool,
    lrclib: bool,
    netease: bool,
    auto_ai: bool,
    use_ai: bool,
    /// 后台补查：等所有来源查完再比质量，并允许自动 AI 识别。
    more: bool,
    title: String,
    part: String,
    duration: i64,
    music_metadata: Option<MusicMetadata>,
    recommendation: Option<MusicMetadata>,
}

impl Default for LyricsOptions {
    fn default() -> Self {
        Self {
            vkeys: true,
            lrclib: true,
            // 界面总会传设置里的开关。没传的是旧调用，不多请求一个服务。
            netease: false,
            auto_ai: false,
            use_ai: false,
            more: false,
            title: String::new(),
            part: String::new(),
            duration: 0,
            music_metadata: None,
            recommendation: None,
        }
    }
}

impl LyricsOptions {
    pub(super) fn sources(&self) -> impl Iterator<Item = Source> + '_ {
        [Source::Vkeys, Source::Lrclib, Source::Netease]
            .into_iter()
            .filter(|s| match s {
                Source::Vkeys => self.vkeys,
                Source::Lrclib => self.lrclib,
                Source::Netease => self.netease,
            })
    }

    fn platform_credits(&self, input: &MatchInput) -> Option<(&str, &str)> {
        // 新歌速递的署名属于整条视频，不能套给合集里的某一分 P。
        let music = self.music_metadata.as_ref().filter(|_| input.videos == 1)?;
        let pair = (music.title.trim(), music.artist.trim());
        (!pair.0.is_empty() && !pair.1.is_empty()).then_some(pair)
    }

    fn input(&self) -> MatchInput {
        let part = self.part.trim();
        let multi = !part.is_empty();
        MatchInput {
            title: self.title.clone(),
            desc: String::new(),
            bgm_name: None,
            videos: if multi { 2 } else { 1 },
            page_part: multi.then(|| part.into()),
            page_duration: self.duration,
        }
    }
}

#[derive(Default)]
struct SearchState {
    failed: Vec<Source>,
    explicit: bool,
    instrumental: Option<Source>,
    blocked: bool,
    retryable: bool,
    plain: Option<(Candidate, Lyrics)>,
    attempted: HashSet<String>,
    rejected: HashSet<String>,
    force: bool,
    /// 有来源还没查完就先返回了。
    unfinished: bool,
    /// 裸曲名查到了不同歌手的同名歌曲。
    ambiguous: bool,
}

impl SearchState {
    fn failure(
        &mut self,
        source: Source,
        error: String,
        generation: Option<u64>,
    ) -> Result<(), String> {
        check_current(generation)?;
        self.blocked = sources::is_blocked(&error);
        self.retryable |= sources::is_retryable(&error);
        self.failed.push(source);
        Ok(())
    }

    fn status(&self) -> &'static str {
        if self.blocked {
            "blocked"
        } else if self.plain.is_some() {
            "plain"
        } else if !self.failed.is_empty() {
            "error"
        } else {
            "none"
        }
    }
}

#[cfg(test)]
pub(super) async fn match_song(input: MatchInput) -> Result<MatchOutcome, String> {
    Ok(find(
        &input,
        &Identity::new(&input, None),
        None,
        &LyricsOptions::default(),
        None,
        &mut SearchState::default(),
    )
    .await?
    .0)
}

fn skip_match() -> (MatchOutcome, Option<Lyrics>) {
    (
        MatchOutcome {
            confidence: "skip".into(),
            used_keyword: String::new(),
            candidates: vec![],
        },
        None,
    )
}

fn instrumental_lyrics(lyrics: &Lyrics) -> bool {
    lyrics.instrumental
        || lyrics.lines.iter().any(|line| {
            if !line.text.contains("纯音乐") && !line.text.contains("純音樂") {
                return false;
            }
            let text = matching::normalize(&line.text);
            text.contains("纯音乐请欣赏") || text.contains("纯音乐请您欣赏")
        })
}

pub(super) fn has_words(lyrics: &Lyrics) -> bool {
    lyrics
        .lines
        .iter()
        .any(|l| l.words.as_ref().is_some_and(|w| !w.is_empty()))
}

/// 分句最影响阅读，其次是逐字时间和译文。
fn quality(lyrics: &Lyrics) -> i8 {
    let translation = lyrics
        .lines
        .iter()
        .any(|l| l.translation.as_ref().is_some_and(|s| !s.trim().is_empty()));
    2 * i8::from(has_words(lyrics)) + i8::from(translation) - 4 * i8::from(lyrics.crowded)
}

/// 质量相同时，LRCLIB 的中文歌词多是繁体，分句也粗一些，换成别的来源。
fn rank(song_id: &str, lyrics: &Lyrics) -> i8 {
    2 * quality(lyrics) + i8::from(Source::of(song_id) != Source::Lrclib)
}

fn source_name(source: Source) -> String {
    match source {
        Source::Lrclib => "lrclib",
        Source::Netease => "netease",
        Source::Vkeys => "vkeys",
    }
    .into()
}

impl MatchInfo {
    fn outcome(self, status: &str, offset: i64) -> ResolveOutcome {
        ResolveOutcome {
            match_info: Some(self),
            ..empty_resolve_outcome(status, offset)
        }
    }

    fn mark_instrumental(&mut self, source: Option<Source>) {
        self.source = source.map(source_name);
        if !self.version_tags.contains(&VersionTag::Instrumental) {
            self.version_tags.push(VersionTag::Instrumental);
        }
    }

    fn confirmed(&mut self, id: &str, lyrics: &Lyrics) {
        self.identity = SongIdentity::Confirmed;
        self.source = Some(source_name(Source::of(id)));
        self.sync = if lyrics.plain_text.is_some() {
            Synchronization::Plain
        } else if has_words(lyrics) {
            Synchronization::Word
        } else {
            Synchronization::Line
        };
    }

    fn selected(&mut self, identity: &Identity, row: &Candidate, lyrics: &Lyrics) {
        self.confirmed(&row.song_id, lyrics);
        if identity.selection(row) == Some(Eligibility::OriginalSong) {
            self.recording = Recording::OriginalSong;
            self.time_scale = identity.scale(row.duration);
        } else if identity.song(row) != Some(Eligibility::SongOnly) {
            self.recording = Recording::SameRecording;
        }
    }

    fn binding_evidence(&mut self, binding: &LyricsBinding, saved: Option<&AutoMatch>) {
        if !binding.automatic() {
            self.evidence = vec![Evidence::ManualBinding];
        } else if let Some(saved) = saved {
            self.evidence.clone_from(&saved.evidence);
        }
    }

    fn bound(&mut self, binding: &LyricsBinding, saved: Option<&AutoMatch>, lyrics: &Lyrics) {
        self.confirmed(&binding.song_id, lyrics);
        self.binding_evidence(binding, saved);
        if binding.source == "import" {
            self.source = Some("import".into());
        }
        if let Some(saved) = saved.filter(|_| binding.automatic()) {
            self.time_scale = saved.time_scale;
            let mv = self.version_tags.contains(&VersionTag::Mv);
            self.version_tags.clone_from(&saved.version_tags);
            if mv && !self.version_tags.contains(&VersionTag::Mv) {
                self.version_tags.push(VersionTag::Mv);
            }
            self.recording = saved.recording.clone();
        }
    }
}

fn best_candidate(rows: &[(Candidate, Lyrics)], seconds: i64) -> Option<usize> {
    let delta = |row: &Candidate| matching::delta(seconds, row);
    let closest = rows.iter().map(|(row, _)| delta(row)).min()?;
    rows.iter()
        .enumerate()
        .filter(|(_, (row, _))| delta(row) <= closest + 3)
        .min_by_key(|(_, (row, lyrics))| {
            (
                std::cmp::Reverse(rank(&row.song_id, lyrics)),
                Source::of(&row.song_id) != Source::Vkeys,
                delta(row),
                &row.song_id,
            )
        })
        .map(|(index, _)| index)
}

fn recording_groups<'a>(rows: impl Iterator<Item = &'a Candidate>) -> Vec<Vec<&'a Candidate>> {
    let mut groups: Vec<Vec<&Candidate>> = Vec::new();
    for row in rows {
        if let Some(group) = groups
            .iter_mut()
            .find(|g| matching::same_recording(g[0], row))
        {
            if !group.iter().any(|r| r.song_id == row.song_id) {
                group.push(row);
            }
        } else {
            groups.push(vec![row]);
        }
    }
    groups
}

// 手动搜索不预取整页详情。有缓存的同版歌词按相同质量规则选择代表项。
pub(super) fn search_results(rows: Vec<Candidate>) -> Result<Vec<Candidate>, String> {
    let mut results = Vec::new();
    for group in recording_groups(rows.iter()) {
        let mut best = group[0];
        let mut best_quality = None;
        if group.len() > 1 {
            for row in group {
                if let Some(lyrics) = read_lyrics_cache(&row.song_id)? {
                    if !lyrics.lines.is_empty() && Some(quality(&lyrics)) > best_quality {
                        best_quality = Some(quality(&lyrics));
                        best = row;
                    }
                }
            }
        }
        results.push(best.clone());
    }
    Ok(results)
}

fn candidate_rows(
    input: &MatchInput,
    rows: Vec<Candidate>,
    preferred: Option<ScoredCandidate>,
) -> Vec<ScoredCandidate> {
    let mut unique: Vec<_> = preferred.into_iter().collect();
    for row in rank_candidates(input, rows) {
        if !unique
            .iter()
            .any(|other| matching::same_recording(&other.candidate, &row.candidate))
        {
            unique.push(row);
            if unique.len() == 8 {
                break;
            }
        }
    }
    unique
}

/// 一个来源查完的结果；途中取到的歌词先单独送出。
enum Found {
    Timed(Eligibility, Candidate, Lyrics),
    Done(SourceResult),
}

struct SourceResult {
    source: Source,
    rows: Vec<Candidate>,
    plain: Option<(Candidate, Lyrics)>,
    attempted: Vec<String>,
    instrumental: bool,
    error: Option<String>,
}

/// 一次查询的条件，各来源的任务共用。
struct Plan {
    identity: Identity,
    pairs: Vec<(String, String)>,
    duration: i64,
    rejected: HashSet<String>,
    attempted: HashSet<String>,
    force: bool,
    generation: Option<u64>,
}

type FoundSender = tokio::sync::mpsc::UnboundedSender<Found>;

/// 先有歌词的来源到了，再等这么久看另一个来源是否也马上就到。
const GRACE: Duration = Duration::from_millis(300);
/// LRCLIB 常常先到，但中文歌的分句和译文不如别处，多等一会儿。
const LRCLIB_GRACE: Duration = Duration::from_secs(1);

impl Plan {
    fn tier(&self, row: &Candidate) -> Option<Eligibility> {
        self.identity.song(row)
    }

    fn target(&self, kind: Eligibility) -> i64 {
        let id = &self.identity;
        if kind == Eligibility::OriginalSong {
            id.speed_ratio
                .map_or(id.seconds, |rate| (id.seconds as f64 * rate).round() as i64)
        } else {
            id.seconds
        }
    }

    async fn search(&self, source: Source) -> SourceResult {
        let mut found = SourceResult {
            source,
            rows: vec![],
            plain: None,
            attempted: vec![],
            instrumental: false,
            error: None,
        };
        if let Err(error) = self.search_into(&mut found).await {
            found.error = Some(error);
        }
        found
    }

    async fn search_into(&self, found: &mut SourceResult) -> Result<(), String> {
        let source = found.source;
        let mut ids = HashSet::new();
        let exact = source == Source::Lrclib && (1..=3600).contains(&self.duration);
        let mut searched = HashSet::new();
        for (title, artist) in &self.pairs {
            // LRCLIB 按原文比对，带上歌手反而常因繁简和译名查不到，它另有精确查询。
            let keyword = if source == Source::Lrclib || artist.is_empty() {
                title.clone()
            } else {
                format!("{title} {artist}")
            };
            let signature = (exact && !artist.is_empty()).then_some((
                title.as_str(),
                artist.as_str(),
                self.duration,
            ));
            for params in signature.into_iter().map(Some).chain(std::iter::once(None)) {
                if params.is_none() && !searched.insert(keyword.clone()) {
                    continue;
                }
                let mut rows = source
                    .search_with_policy(&keyword, params, self.generation, self.force)
                    .await?;
                if rows.is_empty() && keyword != *title && searched.insert(title.clone()) {
                    rows = source
                        .search_with_policy(title, None, self.generation, self.force)
                        .await?;
                }
                let mut exact_timed = false;
                let mut instrumental = false;
                for row in rows {
                    if self.rejected.contains(&row.song_id) || !ids.insert(row.song_id.clone()) {
                        continue;
                    }
                    if row.instrumental {
                        instrumental |= self.identity.confirms_instrumental(&row);
                        continue;
                    }
                    if params.is_some() && self.identity.selection(&row).is_some() {
                        exact_timed =
                            read_lyrics_cache(&row.song_id)?.is_some_and(|l| !l.lines.is_empty());
                    }
                    found.rows.push(row);
                }
                // 同名伴奏可能排在演唱版前面，整批看完再判断。
                if instrumental
                    && !found
                        .rows
                        .iter()
                        .any(|row| self.identity.confirms_instrumental(row))
                {
                    found.instrumental = true;
                    return Ok(());
                }
                if exact_timed {
                    break;
                }
            }
            if found
                .rows
                .iter()
                .any(|row| self.identity.selection(row).is_some())
            {
                break;
            }
        }
        Ok(())
    }

    /// 取这个来源里对得上的候选歌词，取到一份就送出一份。
    async fn fetch(&self, found: &mut SourceResult, send: &FoundSender) {
        if let Err(error) = self.fetch_into(found, send).await {
            found.error = Some(error);
        }
    }

    async fn fetch_into(&self, found: &mut SourceResult, send: &FoundSender) -> Result<(), String> {
        let mut eligible: Vec<_> = found
            .rows
            .iter()
            .filter_map(|row| self.tier(row).map(|kind| (kind, row)))
            .collect();
        eligible.sort_by_key(|(kind, row)| (*kind, matching::delta(self.target(*kind), row)));
        // 已经取到的最好一档，以及它的时长差。
        let mut reached: Option<(Eligibility, u64)> = None;
        for group in recording_groups(eligible.into_iter().map(|(_, row)| row)) {
            let kind = self.tier(group[0]).unwrap();
            let gap = matching::delta(self.target(kind), group[0]);
            if reached.is_some_and(|(tier, closest)| tier != kind || gap > closest + 3) {
                break;
            }
            for row in group.into_iter().take(3) {
                if self.attempted.contains(&row.song_id) || found.attempted.contains(&row.song_id) {
                    continue;
                }
                found.attempted.push(row.song_id.clone());
                let lyrics = found
                    .source
                    .fetch_with_policy(&row.song_id, self.generation, self.force)
                    .await?;
                if instrumental_lyrics(&lyrics) {
                    if self.identity.confirms_instrumental(row) {
                        found.instrumental = true;
                        return Ok(());
                    }
                    continue;
                }
                if self.identity.lyrics_conflict(&lyrics) {
                    continue;
                }
                if lyrics.plain_text.is_some() {
                    if matches!(kind, Eligibility::Exact | Eligibility::PerformerSuffix)
                        || self.identity.timing_trusted(kind, row)
                    {
                        found.plain.get_or_insert_with(|| (row.clone(), lyrics));
                    }
                    continue;
                }
                if !lyrics.lines.iter().any(|l| !l.text.trim().is_empty()) {
                    continue;
                }
                let gap = matching::delta(self.target(kind), row);
                reached = Some((kind, reached.map_or(gap, |(_, old)| old.min(gap))));
                let _ = send.send(Found::Timed(kind, row.clone(), lyrics));
            }
        }
        Ok(())
    }
}

/// 裸曲名同名异人时，仅接受两个来源共同指向的同一录音，且其他歌手不能也在近邻。
fn corroborated_recording(identity: &Identity, rows: &[Candidate]) -> Option<Candidate> {
    let mut near: Vec<_> = rows
        .iter()
        .filter(|row| {
            matching::delta(identity.seconds, row) <= 8 && identity.selection(row).is_some()
        })
        .collect();
    if !matching::share_singer(near.iter().copied()) {
        return None;
    }
    near.retain(|row| matching::delta(identity.seconds, row) <= 3);
    near.sort_unstable_by_key(|row| (matching::delta(identity.seconds, row), &row.song_id));
    near.iter()
        .copied()
        .find(|row| {
            near.iter().any(|other| {
                Source::of(&row.song_id) != Source::of(&other.song_id)
                    && matching::same_recording(row, other)
            })
        })
        .cloned()
}

/// 两个来源同时查。一般先到先用，`more` 时等都查完再挑质量最好的。
async fn find(
    input: &MatchInput,
    identity: &Identity,
    query: Option<&MatchInput>,
    options: &LyricsOptions,
    generation: Option<u64>,
    state: &mut SearchState,
) -> Result<(MatchOutcome, Option<Lyrics>), String> {
    if should_skip_auto(input) {
        return Ok(skip_match());
    }
    let mut pairs = query.map_or_else(|| identity.pairs.clone(), |q| matching::queries(q));
    if query.is_none() && !state.explicit && input.videos == 1 {
        if let Some(rec) = &options.recommendation {
            if let Some(pair) = matching::recommendation_query(input, &rec.title, &rec.artist) {
                if !pairs.contains(&pair) {
                    pairs.insert(0, pair);
                }
            }
        }
    }
    if query.is_none() && identity.tags & matching::TAG_COVER != 0 {
        if let Some(original) = &identity.original {
            pairs.insert(1, (identity.pairs[0].0.clone(), original.clone()));
        }
    }
    let mut seen = HashSet::new();
    pairs.retain(|(name, artist)| {
        !name.is_empty() && seen.insert((matching::normalize(name), matching::normalize(artist)))
    });
    pairs.truncate(2);
    let used_keyword = pairs.first().map(|p| p.0.clone()).unwrap_or_default();
    // 裸曲名可能对应不同歌手，先看清有没有歧义再取歌词。
    let decisive = !identity.pairs[0].1.is_empty() || identity.original.is_some();
    let plan = std::sync::Arc::new(Plan {
        identity: identity.clone(),
        pairs,
        duration: input.page_duration,
        rejected: state.rejected.clone(),
        attempted: state.attempted.clone(),
        force: state.force,
        generation,
    });
    let sources: Vec<_> = options
        .sources()
        .filter(|source| !state.blocked && !state.failed.contains(source))
        // 网易云的翻唱很多，不用它判断裸曲名指的是谁。
        .filter(|source| decisive || *source != Source::Netease)
        .collect();
    let (send, mut found) = tokio::sync::mpsc::unbounded_channel();
    let tasks: Vec<_> = sources
        .iter()
        .map(|&source| {
            let (plan, send) = (plan.clone(), send.clone());
            let task = tokio::spawn(async move {
                let mut result = plan.search(source).await;
                if decisive && result.error.is_none() && !result.instrumental {
                    plan.fetch(&mut result, &send).await;
                }
                let _ = send.send(Found::Done(result));
            });
            (source, task)
        })
        .collect();
    drop(send);
    let enough = |rows: &[Candidate]| {
        !decisive
            && !options.more
            && identity.sole_singer(rows)
            && rows.iter().any(|row| identity.selection(row).is_some())
    };
    let mut gathered = gather(
        &mut found,
        tasks,
        options.more || !decisive,
        enough,
        generation,
        state,
    )
    .await?;
    if !decisive && !gathered.instrumental && !state.blocked {
        state.ambiguous = !matching::share_singer(
            gathered
                .rows
                .iter()
                .filter(|row| identity.selection(row).is_some()),
        );
        if state.ambiguous {
            if let Some(recording) = corroborated_recording(identity, &gathered.rows) {
                gathered
                    .rows
                    .retain(|row| matching::same_recording(row, &recording));
                state.ambiguous = false;
            }
        }
        if !state.ambiguous {
            // 另开一条通道，没等的那个来源迟到的结果不混进来。
            let (send, mut found) = tokio::sync::mpsc::unbounded_channel();
            let tasks: Vec<_> = sources
                .iter()
                .filter(|source| {
                    !state.failed.contains(source)
                        && gathered
                            .rows
                            .iter()
                            .any(|row| Source::of(&row.song_id) == **source)
                })
                .map(|&source| {
                    let (plan, send) = (plan.clone(), send.clone());
                    let mut result = SourceResult {
                        source,
                        rows: gathered
                            .rows
                            .iter()
                            .filter(|row| Source::of(&row.song_id) == source)
                            .cloned()
                            .collect(),
                        plain: None,
                        attempted: vec![],
                        instrumental: false,
                        error: None,
                    };
                    let task = tokio::spawn(async move {
                        plan.fetch(&mut result, &send).await;
                        let _ = send.send(Found::Done(result));
                    });
                    (source, task)
                })
                .collect();
            drop(send);
            let fetched = gather(
                &mut found,
                tasks,
                options.more,
                |_| false,
                generation,
                state,
            )
            .await?;
            gathered.timed = fetched.timed;
            gathered.instrumental = fetched.instrumental;
        }
    }
    if gathered.instrumental {
        return Ok(skip_match());
    }
    let Gathered {
        rows, mut timed, ..
    } = gathered;
    if !state.blocked {
        if let Some(tier) = timed.iter().map(|(kind, ..)| *kind).min() {
            timed.retain(|(kind, ..)| *kind == tier);
            let mut timed: Vec<_> = timed.into_iter().map(|(_, row, l)| (row, l)).collect();
            if let Some(index) = best_candidate(&timed, plan.target(tier)) {
                let (candidate, lyrics) = timed.swap_remove(index);
                let trusted = identity.timing_trusted(tier, &candidate);
                let first = ScoredCandidate {
                    candidate,
                    score: 1.0,
                };
                let candidates = if trusted {
                    vec![first]
                } else {
                    // 时长没对上时，还可用字幕核对其他录音。
                    candidate_rows(input, rows, Some(first))
                };
                return Ok((
                    MatchOutcome {
                        confidence: if trusted { "high" } else { "untimed" }.into(),
                        used_keyword,
                        candidates,
                    },
                    Some(lyrics),
                ));
            }
        }
    }
    // 自动判断在手动列表排序和截断之前完成，不能用分数决定置信度。
    let plausible = rows.iter().any(|row| identity.song(row).is_some());
    let candidates = candidate_rows(input, rows, None);
    Ok((
        MatchOutcome {
            confidence: if plausible { "medium" } else { "low" }.into(),
            used_keyword,
            candidates,
        },
        None,
    ))
}

#[derive(Default)]
struct Gathered {
    rows: Vec<Candidate>,
    timed: Vec<(Eligibility, Candidate, Lyrics)>,
    instrumental: bool,
}

/// 收集各来源的结果。受限或确认是纯音乐时，其余来源立即停止；
/// 不耐心等时，有了歌词就先返回；`enough` 认为已有的候选够用时也不再等。没查完的在后台写进缓存。
async fn gather(
    found: &mut tokio::sync::mpsc::UnboundedReceiver<Found>,
    tasks: Vec<(Source, tokio::task::JoinHandle<()>)>,
    patient: bool,
    enough: impl Fn(&[Candidate]) -> bool,
    generation: Option<u64>,
    state: &mut SearchState,
) -> Result<Gathered, String> {
    let mut result = Gathered::default();
    let mut done = vec![];
    let mut deadline = None;
    while done.len() < tasks.len() {
        let next = match deadline {
            Some(at) => match tokio::time::timeout_at(at, found.recv()).await {
                Ok(next) => next,
                Err(_) => {
                    state.unfinished = true;
                    break;
                }
            },
            None => found.recv().await,
        };
        match next {
            Some(Found::Timed(kind, row, lyrics)) => {
                if !patient {
                    let wait = if Source::of(&row.song_id) == Source::Lrclib {
                        LRCLIB_GRACE
                    } else {
                        GRACE
                    };
                    let at = tokio::time::Instant::now() + wait;
                    deadline = Some(deadline.map_or(at, |old: tokio::time::Instant| old.min(at)));
                }
                result.timed.push((kind, row, lyrics));
            }
            Some(Found::Done(source)) => {
                state.attempted.extend(source.attempted);
                if source.instrumental {
                    state.instrumental = Some(source.source);
                    result.instrumental = true;
                }
                if let Some(error) = source.error {
                    let failed = state.failure(source.source, error, generation);
                    if failed.is_err() || state.blocked {
                        tasks.iter().for_each(|(_, task)| task.abort());
                        failed?;
                        break;
                    }
                }
                if let Some(plain) = source.plain {
                    state.plain.get_or_insert(plain);
                }
                let settled = enough(&source.rows);
                done.push((source.source, source.rows));
                if result.instrumental {
                    tasks.iter().for_each(|(_, task)| task.abort());
                    break;
                }
                if settled && done.len() < tasks.len() {
                    state.unfinished = true;
                    break;
                }
            }
            None => {
                // 发送端已全部退出，没有发回 Done 的来源不能算作未命中。
                for (source, _) in tasks {
                    if !done.iter().any(|(reported, _)| *reported == source) {
                        state.failure(source, "歌词来源任务异常退出".into(), generation)?;
                    }
                }
                break;
            }
        }
    }
    // 候选按来源的固定顺序排，不看谁先到。
    done.sort_by_key(|(source, _)| *source as usize);
    result.rows = done.into_iter().flat_map(|(_, rows)| rows).collect();
    Ok(result)
}

async fn hint_for(
    bvid: &str,
    cid: i64,
    input: &MatchInput,
    generation: u64,
) -> Result<crate::ai::LyricHint, String> {
    let path = lyrics_cache_dir()?.join(format!("hint-{bvid}-{cid}.json"));
    {
        let guard = crate::storage::lock_storage()?;
        if path.try_exists().map_err(|_| "无法检查歌词提示缓存")? {
            let bytes = crate::storage::read(&guard, &path).map_err(|_| "无法读取歌词提示缓存")?;
            // 坏的提示缓存不能挡住重新识别，继续请求并覆盖。
            if let Ok(hint) = serde_json::from_slice(&bytes) {
                return Ok(hint);
            }
        }
    }
    check_current(Some(generation))?;
    let title = match &input.page_part {
        Some(part) => format!("{} · 分P：{part}", input.title),
        None => input.title.clone(),
    };
    let hint = crate::ai::parse_lyrics_title(&title, input.page_duration).await?;
    let guard = crate::storage::lock_storage()?;
    check_current(Some(generation))?;
    crate::library::write_json_atomic(&guard, &path, &hint)?;
    Ok(hint)
}

#[derive(PartialEq)]
struct Snapshot {
    binding: Option<LyricsBinding>,
    automatic: Option<AutoMatch>,
    offset: i64,
    mode: timing::Mode,
    revision: Option<String>,
    rejected: HashSet<String>,
}

fn snapshot(guard: &crate::storage::StorageGuard, key: &str) -> Result<Snapshot, String> {
    let mut bindings =
        crate::library::read_json_or_default::<LyricsBindingsFile>(guard, &bindings_path()?)?;
    let offsets =
        crate::library::read_json_or_default::<LyricsOffsetsFile>(guard, &offsets_path()?)?;
    Ok(Snapshot {
        binding: bindings.bindings.remove(key),
        automatic: bindings.automatic.remove(key),
        offset: offsets.offsets.get(key).copied().unwrap_or(0),
        mode: offsets.mode(key),
        revision: bindings.revisions.remove(key),
        rejected: bindings.rejected.remove(key).unwrap_or_default(),
    })
}

fn binding_credits(binding: &LyricsBinding) -> Option<(&str, &str)> {
    let pair = (binding.song_name.trim(), binding.singer.trim());
    (!pair.0.is_empty() && !pair.1.is_empty()).then_some(pair)
}

fn binding_candidate(binding: &LyricsBinding) -> Candidate {
    Candidate {
        song_id: binding.song_id.clone(),
        name: binding.song_name.clone(),
        singer: binding.singer.clone(),
        duration: 0,
        instrumental: false,
    }
}

fn compatible_binding(
    input: &MatchInput,
    credits: Option<(&str, &str)>,
    binding: &LyricsBinding,
) -> bool {
    credits.is_none()
        || binding.source == CAPTION_SOURCE
        || matching::Identity::new(input, credits)
            .selection(&binding_candidate(binding))
            .is_some()
}

pub async fn resolve_lyrics(
    bvid: &str,
    cid: i64,
    force: bool,
    options: LyricsOptions,
) -> Result<ResolveOutcome, String> {
    use match_info::TimelineSource;
    let mut result = resolve(bvid, cid, force, options).await?;
    if let Some(info) = &mut result.match_info {
        info.timeline_source = Some(if info.user_calibrated {
            TimelineSource::Manual
        } else if info.time_scale != 1. {
            TimelineSource::Version
        } else {
            TimelineSource::Original
        });
    }
    Ok(result)
}

async fn resolve(
    bvid: &str,
    cid: i64,
    force: bool,
    options: LyricsOptions,
) -> Result<ResolveOutcome, String> {
    if !is_safe_song_id(bvid) || cid <= 0 {
        return Err("无效的视频或分 P".into());
    }
    let key = offset_key(bvid, cid);
    let (generation, initial) = {
        let guard = crate::storage::lock_storage()?;
        (
            GENERATION.fetch_add(1, Ordering::SeqCst) + 1,
            snapshot(&guard, &key)?,
        )
    };
    let mut state = SearchState {
        force,
        ..Default::default()
    };
    if !force {
        state.rejected = initial.rejected.clone();
    }
    let binding = &initial.binding;
    let offset_ms = &initial.offset;
    let bound = binding.as_ref().filter(|b| !b.song_id.is_empty());
    let mut input = options.input();
    let mut bgm = None;
    if let Some(meta) = get_cached_video_pages(vec![bvid.to_owned()])?.get(bvid) {
        if let Some(page) = meta.pages.iter().find(|page| page.cid == cid) {
            input.videos = meta.videos.max(input.videos);
            if meta.videos > 1 && !page.part.trim().is_empty() {
                input.page_part = Some(matching::strip_page_number(&page.part, page.page).into());
            }
            if page.duration > 0 {
                input.page_duration = page.duration;
            }
            if meta.videos == 1 && meta.pages.len() == 1
                || input
                    .page_part
                    .as_deref()
                    .is_some_and(matching::generic_part)
            {
                bgm = meta
                    .music_metadata
                    .as_ref()
                    .map(|music| music.title.clone());
            }
        }
    }
    // 这一 P 就是整首歌的另一种画面，曲名写在视频标题里。
    if input
        .page_part
        .as_deref()
        .is_some_and(matching::generic_part)
    {
        input.page_part = None;
        input.videos = 1;
    }
    let credits = options.platform_credits(&input);
    let protected = bound.is_some_and(|b| !b.automatic() || initial.mode != timing::Mode::Auto);
    let trusted = bound.filter(|b| {
        protected
            || b.source == CAPTION_SOURCE
            || !matching::language_conflict(&input, &b.song_name)
    });
    // 后台补查是在复核刚才的自动结果，不能拿它自己当证据。
    let verified =
        trusted.filter(|b| protected || credits.is_none() && !(options.more && b.source == "auto"));
    let explicit = verified.and_then(binding_credits).or(credits);
    if explicit.is_none() {
        input.bgm_name = bgm.filter(|name| matching::supported_bgm(&input, name));
    }
    state.explicit = explicit.is_some() || input.bgm_name.is_some();
    let identity = Identity::new(&input, explicit);
    let mut info = MatchInfo {
        version_tags: identity.labels(),
        user_calibrated: initial.mode == timing::Mode::Manual,
        original_timing: initial.mode == timing::Mode::Original,
        ..Default::default()
    };
    if !protected
        && (matching::is_instrumental(&input)
            || credits.is_some_and(|(title, _)| matching::has_instrumental_evidence(title)))
    {
        info.mark_instrumental(None);
        return Ok(info.outcome("skip", *offset_ms));
    }
    let mut current_quality = None;
    if let Some(b) = trusted {
        let source = Source::of(&b.song_id);
        if !force && !options.use_ai && options.sources().any(|s| s == source) {
            if protected
                || (!state.rejected.contains(&b.song_id) && compatible_binding(&input, credits, b))
            {
                let result = source.fetch(&b.song_id, Some(generation)).await;
                let guard = crate::storage::lock_storage()?;
                check_current(Some(generation))?;
                if initial != snapshot(&guard, &key)? {
                    return Err("歌词绑定或校准已变化".into());
                }
                match result {
                    Ok(lyrics)
                        if lyrics.instrumental || !protected && instrumental_lyrics(&lyrics) =>
                    {
                        info.mark_instrumental(Some(source));
                        return Ok(info.outcome("skip", *offset_ms));
                    }
                    Ok(lyrics)
                        if !protected
                            && b.source != CAPTION_SOURCE
                            && identity.lyrics_conflict(&lyrics) =>
                    {
                        state.rejected.insert(b.song_id.clone());
                    }
                    // 后台补查时，手上这份先记着，找到更好的才换。
                    Ok(lyrics)
                        if options.more && b.source == "auto" && !lyrics.lines.is_empty() =>
                    {
                        current_quality = Some(rank(&b.song_id, &lyrics));
                    }
                    Ok(lyrics) if !lyrics.lines.is_empty() => {
                        info.bound(b, initial.automatic.as_ref(), &lyrics);
                        return Ok(ResolveOutcome {
                            song_id: b.song_id.clone(),
                            song_name: b.song_name.clone(),
                            singer: b.singer.clone(),
                            // 以前自动选到的歌词没分好句，先显示，再在后台找更好的。
                            more: !options.more
                                && b.source == "auto"
                                && !protected
                                && lyrics.crowded,
                            lyrics: Some(lyrics),
                            ..info.outcome("bound", *offset_ms)
                        });
                    }
                    Ok(lyrics) if lyrics.plain_text.is_some() => {
                        state.plain = Some((binding_candidate(b), lyrics));
                    }
                    Ok(_) => {}
                    Err(e) => state.failure(source, e, Some(generation))?,
                }
                if state.blocked {
                    return Ok(info.outcome("blocked", *offset_ms));
                }
            }
        }
    }
    if options.sources().next().is_none() {
        return Ok(info.outcome("none", *offset_ms));
    }
    if options.use_ai && should_skip_auto(&input) {
        return Ok(info.outcome("skip", *offset_ms));
    }
    let mut assisted_query = false;
    let mut result = if options.use_ai {
        None
    } else {
        Some(
            find(
                &input,
                &identity,
                None,
                &options,
                Some(generation),
                &mut state,
            )
            .await?,
        )
    };
    if (options.use_ai
        || options.auto_ai
            && options.more
            && current_quality.is_none()
            && result
                .as_ref()
                .is_some_and(|(m, _)| matches!(m.confidence.as_str(), "medium" | "low")))
        && !state.blocked
        && state.plain.is_none()
        && options.sources().any(|s| !state.failed.contains(&s))
    {
        let hint = match crate::ai::lyrics_ai_configured() {
            Ok(true) => hint_for(bvid, cid, &input, generation).await.map(Some),
            Ok(false) => Ok(None),
            Err(error) => Err(error),
        };
        let hint = match hint {
            // 自动 AI 只是补充，失败时沿用首轮候选；主动重试才报告失败。
            Err(error) if !options.use_ai => {
                check_current(Some(generation))?;
                log_failure!("自动 AI 歌词识别失败：{error}");
                None
            }
            hint => hint?,
        };
        if let Some(hint) = hint {
            let assisted = matching::with_hint(&input, &hint.title, &hint.artist, &hint.version);
            let retry = find(
                &input,
                &identity,
                Some(&assisted),
                &options,
                Some(generation),
                &mut state,
            )
            .await?;
            if retry.0.confidence == "skip"
                || retry.1.is_some()
                || result.as_ref().is_none_or(|(m, _)| m.candidates.is_empty())
            {
                assisted_query = true;
                result = Some(retry);
            }
        }
    }
    let (matched, lyrics) = result.ok_or("AI 配置不完整")?;
    // 先用一个来源定下的裸曲名，等慢的来源查完才发现有同名歧义时撤回。
    let retract = current_quality.is_some() && state.ambiguous && !protected;
    let found = matched.candidates.first().zip(lyrics.as_ref());
    if !retract
        && current_quality.is_some_and(|old| {
            protected || found.is_none_or(|(row, l)| rank(&row.candidate.song_id, l) <= old)
        })
    {
        check_current(Some(generation))?;
        let options = LyricsOptions {
            more: false,
            ..options
        };
        return Box::pin(resolve(bvid, cid, false, options)).await;
    }
    let guard = crate::storage::lock_storage()?;
    check_current(Some(generation))?;
    if initial != snapshot(&guard, &key)? {
        return Err("歌词绑定或校准已变化".into());
    }
    if retract {
        remove_binding(&guard, &key)?;
    }
    let status = if matched.confidence == "skip" {
        if state.instrumental.is_some() {
            info.mark_instrumental(state.instrumental);
        }
        "skip"
    } else {
        state.status()
    };
    if status != "skip"
        && status != "blocked"
        && (!matched.candidates.is_empty() || status == "plain")
    {
        if let Some(b) = verified {
            info.binding_evidence(b, initial.automatic.as_ref());
        } else if credits.is_some() || input.bgm_name.is_some() {
            info.evidence.push(Evidence::PlatformMetadata);
        } else {
            info.evidence.push(Evidence::Title);
        }
        if identity.via_lexicon && !info.evidence.contains(&Evidence::Lexicon) {
            info.evidence.push(Evidence::Lexicon);
        }
        if assisted_query {
            info.evidence.push(Evidence::Ai);
        }
    }
    let mut outcome = empty_resolve_outcome(status, *offset_ms);
    if status == "plain" && lyrics.is_none() {
        let (row, text) = state.plain.unwrap();
        if let Some(b) = bound.filter(|b| b.song_id == row.song_id) {
            info.bound(b, initial.automatic.as_ref(), &text);
        } else {
            info.selected(&identity, &row, &text);
        }
        outcome.lyrics = Some(text);
    }
    outcome.used_keyword = matched.used_keyword;
    if let Some(first) = matched.candidates.first() {
        if let Some(lyrics) = lyrics.filter(|_| !protected && *offset_ms == 0) {
            let c = &first.candidate;
            info.selected(&identity, c, &lyrics);
            // 时长没核对过时，保留候选，等待字幕核对或手选。
            let trusted = matched.confidence != "untimed";
            if trusted {
                write_auto_binding(
                    &guard,
                    bvid,
                    cid,
                    LyricsBinding {
                        song_id: c.song_id.clone(),
                        song_name: c.name.clone(),
                        singer: c.singer.clone(),
                        source: "auto".into(),
                        confidence: first.score,
                        checked_at: unix_now(),
                    },
                    &info,
                )?;
            }
            outcome.status = if trusted { "auto" } else { "untimed" }.into();
            outcome.song_id = c.song_id.clone();
            outcome.song_name = c.name.clone();
            outcome.singer = c.singer.clone();
            outcome.lyrics = Some(lyrics);
            if !trusted {
                outcome.candidates = matched.candidates;
            }
        } else {
            // 主动重匹配已有手选时，保留待选身份，只有用户确认才可改绑。
            if outcome.lyrics.is_none()
                && status != "blocked"
                && (matched.confidence != "low" || force && protected)
            {
                info.source = Some(source_name(Source::of(&first.candidate.song_id)));
                info.identity = SongIdentity::Pending {
                    best_candidate: first.candidate.clone(),
                };
            }
            if outcome.status == "none" || outcome.status == "plain" && outcome.lyrics.is_none() {
                outcome.status = "candidates".into();
            }
            outcome.candidates = matched.candidates;
        }
    }
    outcome.retryable = outcome.status == "error" && state.retryable;
    // 没把握时自动 AI 识别放到后台补查。
    outcome.more = !options.more
        && match outcome.status.as_str() {
            "auto" | "untimed" => state.unfinished,
            "candidates" | "none" | "error" => options.auto_ai && !options.use_ai,
            _ => false,
        };
    outcome.match_info = Some(info);
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, song: &str, singer: &str, seconds: i64) -> Candidate {
        Candidate {
            song_id: id.into(),
            name: song.into(),
            singer: singer.into(),
            duration: seconds,
            instrumental: false,
        }
    }

    #[test]
    fn candidate_evidence_separates_recordings_without_scores() {
        for (name, singer, version, video, expected) in [
            ("纸窗", "甲", "", 210, "high"),
            ("小岛以南", "甲", "", 215, "high"),
            ("七只木船", "甲", "", 201, "high"),
            ("雾中邮局", "甲", "", 209, "high"),
            ("雨后沙盘", "甲", "", 280, "medium"),
            ("深蓝信筒", "甲", "", 165, "medium"),
            ("山腰灯塔", "乙", "", 210, "low"),
            ("木纹潮汐", "甲", " (Live)", 210, "low"),
            ("零号白昼", "甲", " (Remix)", 210, "low"),
        ] {
            let input = LyricsOptions {
                title: format!("甲《{name}》"),
                duration: video,
                ..Default::default()
            }
            .input();
            let id = Identity::new(&input, None);
            let song = row("1", &format!("{name}{version}"), singer, 210);
            let result = match id.song(&song) {
                Some(kind) if id.timing_trusted(kind, &song) => "high",
                Some(_) => "medium",
                None => "low",
            };
            assert_eq!(result, expected, "{name}");
        }

        // 歌手不同、时长都在容差内；要两边都找到同一录音，还要排除近邻。
        for (name, other, trusted) in [
            ("纸风筝与灯", 225, true),
            ("远山驿站", 198, true),
            ("船尾灯", 215, false),
        ] {
            let input = LyricsOptions {
                title: format!("《{name}》"),
                duration: 210,
                ..Default::default()
            }
            .input();
            let id = Identity::new(&input, None);
            let mut rows = vec![row("1", name, "甲", 210), row("2", name, "乙", other)];
            assert!(rows.iter().all(|r| id.selection(r).is_some()));
            assert!(corroborated_recording(&id, &rows).is_none());
            rows.push(row("lrclib-3", name, "甲", 211));
            assert_eq!(
                corroborated_recording(&id, &rows).map(|r| r.singer),
                trusted.then(|| "甲".into()),
                "{name}"
            );
        }
    }

    #[test]
    fn bare_title_corroboration_checks_all_neighbors_in_any_order() {
        let options = LyricsOptions {
            title: "枫".into(),
            duration: 274,
            ..Default::default()
        };
        let id = Identity::new(&options.input(), None);
        let mut rows = vec![
            row("1", "枫", "周杰伦", 275),
            row("lrclib-2", "枫", "周杰伦", 275),
            row("3", "枫", "Chou, Jay", 277),
            row("4", "枫", "周杰伦", 270),
            row("5", "枫", "周杰伦", 279),
            row("6", "枫 (Live)", "杨搏", 280),
        ];
        let selected = |rows: &[Candidate]| corroborated_recording(&id, rows).map(|r| r.song_id);
        assert!(matching::share_singer(
            rows.iter().filter(|r| id.selection(r).is_some())
        ));
        assert_eq!(selected(&rows).as_deref(), Some("1"));
        // 271 秒也在近邻，但与两边印证的 275 秒录音相差四秒。
        rows[1].singer = "周杰伦 (Jay Chou)".into();
        rows.push(row("7", "枫", "周杰伦", 271));
        rows.push(row("8", "枫", "另一位歌手", 285));
        for _ in 0..rows.len() {
            rows.rotate_left(1);
            assert_eq!(selected(&rows).as_deref(), Some("1"));
        }
        rows.push(row("9", "枫", "另一位歌手", 274));
        assert!(selected(&rows).is_none());
        rows.push(row("lrclib-10", "枫", "另一位歌手", 274));
        rows.push(row("11", "枫", "周杰伦、另一位歌手", 274));
        for _ in 0..rows.len() {
            rows.rotate_left(1);
            assert!(!id.sole_singer(&rows));
            assert!(selected(&rows).is_none());
        }
    }

    #[test]
    fn extended_mv_requires_explicit_matching_title_and_full_artist() {
        let studio = row("1", "没有人会来", "希林娜依高", 225);
        let video = |caption: &str| {
            LyricsOptions {
                title: caption.into(),
                duration: 293,
                ..Default::default()
            }
            .input()
        };
        let caption = "希林娜依·高《没有人会来》";
        for label in ["MV", "官方 MV", "【官方MV】", "Official Music Video"] {
            let input = video(&format!("{caption}{label}"));
            let id = Identity::new(&input, None);
            assert_eq!(
                id.selection(&studio),
                Some(Eligibility::OriginalSong),
                "{label}"
            );
            assert_eq!(id.pairs[0].0, "没有人会来");
            assert_eq!(id.labels(), [VersionTag::Mv]);
            assert!(!id.confirms_instrumental(&studio));
            assert_eq!(
                id.selection(&row("2", "没有人会来", "希林娜依高", 290)),
                Some(Eligibility::Exact)
            );
            for wrong in [
                row("3", "没有人会来", "希林娜依高/另一位", 225),
                row("4", "没有人会来 (Live)", "希林娜依高", 225),
                row("5", "没有人会来 (韩语版)", "希林娜依高", 225),
                row("6", "没有人会来 (另一首)", "希林娜依高", 225),
                row("7", "没有人会来", "希林娜依高", 370),
                row("8", "没有人会来", "希林娜依高", 90),
            ] {
                assert_eq!(id.selection(&wrong), None);
            }
        }
        for suffix in [
            "",
            "AMV",
            "MV循环",
            "MV循环版",
            "MV合集",
            "MV串烧",
            "MV剪辑版",
            "MV片段",
            "MV加长版",
            "MV (Extended)",
            "MV《另一首》",
        ] {
            let input = video(&format!("{caption}{suffix}"));
            assert_eq!(
                Identity::new(&input, None).selection(&studio),
                None,
                "{suffix}"
            );
        }
        let mut multi = video(&format!("{caption}MV"));
        multi.videos = 2;
        assert_eq!(Identity::new(&multi, None).selection(&studio), None);
        let mut inferred = video("《没有人会来》官方MV");
        inferred.desc = "歌手：希林娜依高".into();
        assert_eq!(
            Identity::new(&inferred, Some(("没有人会来", "希林娜依高"))).selection(&studio),
            None
        );
        let bare = video("晴天 MV");
        assert_eq!(
            Identity::new(&bare, None).selection(&row("9", "晴天", "周杰伦", 225)),
            None
        );
    }

    #[test]
    fn the_song_and_its_timing_are_judged_separately() {
        let identity = |title: &str, seconds: i64| {
            let input = LyricsOptions {
                title: title.into(),
                duration: seconds,
                ..Default::default()
            }
            .input();
            Identity::new(&input, None)
        };
        let id = identity("歌手甲《唱首歌》", 270);
        let studio = row("1", "唱首歌", "歌手甲", 215);
        // 自动使用的条件没有放宽，只是另外认出「同一首歌、时长不同」。
        assert_eq!(id.selection(&studio), None);
        assert_eq!(id.song(&studio), Some(Eligibility::SongOnly));
        assert!(!id.timing_trusted(Eligibility::SongOnly, &studio));
        for wrong in [
            row("2", "唱首歌", "歌手乙", 215),
            row("3", "唱首歌 (Live)", "歌手甲", 215),
            row("4", "再唱首歌", "歌手甲", 215),
        ] {
            assert_eq!(id.song(&wrong), None);
        }
        // 标题没写歌手，不能凭歌名认定。
        assert_eq!(identity("《唱首歌》", 270).song(&studio), None);

        for (title, seconds, duration, trusted) in [
            ("希林娜依·高《没有人会来》官方MV", 293, 225, false),
            ("小明翻唱《晴天》", 230, 180, false),
            ("小明翻唱《晴天》", 185, 180, true),
            ("周杰伦《晴天》0.9倍速", 200, 180, true),
        ] {
            let id = identity(title, seconds);
            let song = row(
                "5",
                &id.pairs[0].0,
                id.original.as_deref().unwrap_or("希林娜依高"),
                duration,
            );
            let kind = id.song(&song).unwrap();
            assert_eq!(kind, Eligibility::OriginalSong, "{title}");
            assert_eq!(id.timing_trusted(kind, &song), trusted, "{title}");
        }

        let bare = identity("《唱首歌》", 215);
        let other = row("6", "唱首歌", "歌手乙", 100);
        let again = row("7", "唱首歌", "歌手甲", 230);
        assert!(!bare.sole_singer(std::slice::from_ref(&studio)));
        assert!(bare.sole_singer(&[studio.clone(), again.clone()]));
        assert!(!bare.sole_singer(&[studio, again, other]));
    }

    #[test]
    fn language_guard_uses_explicit_editions_and_original_lines_only() {
        let input = LyricsOptions {
            title: "【韩】《鸣潮》先约电台EP2.1——菲比《Daisy Crown》".into(),
            duration: 210,
            ..Default::default()
        }
        .input();
        let id = Identity::new(&input, None);
        assert!(id.labels().contains(&VersionTag::Korean));
        let chinese = row("1", "Daisy Crown (中文)", "鸣潮先约电台/芜桃", 198);
        assert!(matching::language_conflict(&input, &chinese.name));
        assert!(id.selection(&chinese).is_none());
        assert!(id
            .selection(&row("2", "Daisy Crown", "鸣潮先约电台", 210))
            .is_some());
        let text = |body: &str| {
            Lyrics::parse(
                format!("[00:01]{body}"),
                "[00:01]这里是很长的中文翻译文字不应影响原文判断".into(),
                "",
            )
        };
        assert!(id.lyrics_conflict(&text("这是完全不同的中文歌曲版本")));
        assert!(!id.lyrics_conflict(&text("하늘에 핀 작은 꽃 Daisy Crown")));
        assert!(!id.lyrics_conflict(&text("Oh")));
        for (title, body, conflict) in [
            ("Daisy Crown", "하늘에 피어나는 작은 꽃", false),
            ("紅蓮華", "ありがとう世界の光が輝く", false),
            ("日语版《紅蓮華》", "ありがとう世界の光が輝く", false),
            ("日语版《紅蓮華》", "全是汉字没有假名的另一首歌", true),
            ("英文版《测试曲》", "하늘에 피어나는 작은 꽃", true),
            ("国语版《测试曲》", "This is an English song", true),
            ("韩语版《测试曲》", "这是中文翻译 하늘에 피어난 꽃", false),
            ("中英字幕《测试曲》", "하늘에 피어나는 작은 꽃", false),
        ] {
            let input = LyricsOptions {
                title: title.into(),
                ..Default::default()
            }
            .input();
            assert_eq!(
                Identity::new(&input, None).lyrics_conflict(&text(body)),
                conflict,
                "{title}"
            );
        }
    }

    #[test]
    fn original_reuse_needs_identity_and_never_crosses_editions() {
        let studio = row("1", "晴天", "周杰伦", 180);
        for title in [
            "小明翻唱《晴天》",
            "小明AI翻唱《晴天》",
            "周杰倫《晴天》现场",
        ] {
            let input = LyricsOptions {
                title: title.into(),
                duration: 230,
                ..Default::default()
            }
            .input();
            let id = Identity::new(&input, None);
            assert_eq!(
                id.selection(&studio),
                Some(Eligibility::OriginalSong),
                "{title}"
            );
            assert_eq!(id.selection(&row("2", "晴天", "其他歌手", 230)), None);
            assert_eq!(id.selection(&row("3", "晴天 (Remix)", "周杰伦", 230)), None);
            assert_eq!(id.selection(&row("4", "雨天", "周杰伦", 230)), None);
        }
        let input = LyricsOptions {
            title: "翻唱《没有署名的测试曲》".into(),
            duration: 180,
            ..Default::default()
        }
        .input();
        let id = Identity::new(&input, None);
        assert_eq!(
            id.selection(&row("5", "没有署名的测试曲", "任意", 180)),
            None
        );
        assert_eq!(
            id.selection(&row("6", "没有署名的测试曲 (Cover)", "任意", 180)),
            None
        );
    }

    #[test]
    fn speed_confirmation_compares_relative_error_and_preserves_actual_ratio() {
        for (label, seconds, duration, expected) in [
            ("0.9倍速", 200, 180, 200.0 / 180.0),
            ("0.9倍速", 206, 180, 206.0 / 180.0),
            ("0.9倍速", 207, 180, 1.0),
            ("1.25x", 145, 180, 145.0 / 180.0),
            ("1.25x", 0, 180, 1.0),
            ("1.25x", 144, 0, 1.0),
            ("加速版", 144, 180, 1.0),
        ] {
            let input = LyricsOptions {
                title: format!("周杰伦《晴天》{label}"),
                duration: seconds,
                ..Default::default()
            }
            .input();
            let id = Identity::new(&input, None);
            let studio = row("1", "晴天", "周杰伦", duration);
            assert_eq!(
                id.selection(&studio),
                Some(Eligibility::OriginalSong),
                "{label}"
            );
            assert_eq!(id.scale(duration), expected, "{label}");
            assert!(id.labels().contains(&VersionTag::SpeedChanged));
        }
    }

    #[test]
    fn recommendations_require_video_support_and_bindings_take_precedence() {
        let input = LyricsOptions {
            title: "「4K中字」SOLITAIRE - Alan Walker, Khalid & ERA".into(),
            duration: 209,
            ..Default::default()
        }
        .input();
        assert!(matching::recommendation_query(&input, "Other", "Someone").is_none());
        let q = matching::recommendation_query(&input, "SOLITAIRE", "错误歌手").unwrap();
        assert_eq!(q.1, "Alan Walker, Khalid & ERA");
        let verified = LyricsBinding {
            song_id: "1".into(),
            song_name: "用户曲名".into(),
            singer: "用户歌手".into(),
            source: "manual".into(),
            confidence: 1.0,
            checked_at: 1,
        };
        let identity = matching::Identity::new(&input, binding_credits(&verified));
        assert!(identity
            .eligible(&row("1", "用户曲名", "用户歌手", 209))
            .is_some());
        assert!(identity
            .eligible(&row("2", "SOLITAIRE", "Alan Walker", 209))
            .is_none());
    }

    #[test]
    fn platform_song_credits_override_caption_noise_but_respect_version_duration_and_part() {
        let options: LyricsOptions = serde_json::from_value(serde_json::json!({
            "title":"「4K中字」视频标题", "duration":230,
            "musicMetadata":{"title":"SOLITAIRE", "artist":"Alan Walker"},
            "recommendation":{"title":"其他推荐", "artist":"视频作者"}
        }))
        .unwrap();
        let mut input = options.input();
        let credits = options.platform_credits(&input);
        let identity = matching::Identity::new(&input, credits);
        assert_eq!(
            identity.pairs,
            [("SOLITAIRE".to_owned(), "Alan Walker".to_owned())]
        );
        let original = row("1", "SOLITAIRE", "Alan Walker/Khalid/Era", 209);
        assert!(identity.eligible(&original).is_some());
        assert!(identity
            .eligible(&row("2", "SOLITAIRE", "Alan Walker", 202))
            .is_none());
        assert!(identity
            .eligible(&row("3", "SOLITAIRE", "视频作者", 230))
            .is_none());
        let old = LyricsBinding {
            song_id: "4".into(),
            song_name: "中字".into(),
            singer: "视频作者".into(),
            source: "auto".into(),
            confidence: 1.0,
            checked_at: 1,
        };
        assert!(!compatible_binding(&input, credits, &old));
        input.title = "SOLITAIRE 现场".into();
        let live = matching::Identity::new(&input, credits);
        assert!(live.eligible(&original).is_none());
        assert!(live
            .eligible(&row("5", "SOLITAIRE (Live)", "Alan Walker", 230))
            .is_some());
        input.title = "翻唱 SOLITAIRE".into();
        assert!(matching::Identity::new(&input, credits)
            .eligible(&original)
            .is_none());
        input.videos = 2;
        input.page_part = Some("半岛铁盒【3rd 八度空间】".into());
        assert!(options.platform_credits(&input).is_none());
        assert_eq!(matching::Identity::new(&input, None).pairs[0].0, "半岛铁盒");
    }

    #[test]
    fn real_captions_use_song_identity_then_choose_the_best_timed_copy() {
        for (title, song, artist) in [
            (
                "「4K中字」SOLITAIRE - Alan Walker, Khalid & ERA",
                "SOLITAIRE",
                "Alan Walker",
            ),
            ("半岛铁盒【3rd 八度空间】", "半岛铁盒", "周杰伦"),
        ] {
            let input = LyricsOptions {
                title: title.into(),
                duration: 260,
                ..Default::default()
            }
            .input();
            let identity = matching::Identity::new(&input, None);
            assert_eq!(identity.pairs[0].0, song);
            assert!(identity.pairs[0].1.contains(artist));
            assert!(identity.eligible(&row("0", "中字", artist, 260)).is_none());
            assert!(identity
                .eligible(&row("1", song, "其他歌手", 260))
                .is_none());
            let rows = vec![row("2", song, artist, 260), row("3", song, artist, 262)];
            assert!(rows
                .iter()
                .all(|r| identity.eligible(r) == Some(matching::Eligibility::Exact)));
            assert_eq!(candidate_rows(&input, rows.clone(), None).len(), 1);
            let preferred = ScoredCandidate {
                candidate: row("4", song, artist, 215),
                score: 1.0,
            };
            let mut alternatives = rows.clone();
            alternatives.push(row("5", song, artist, 216));
            let candidates = candidate_rows(&input, alternatives, Some(preferred));
            assert_eq!(candidates.len(), 2);
            assert_eq!(candidates[0].candidate.song_id, "4");
            let mut timed: Vec<_> = rows
                .into_iter()
                .map(|r| (r, Lyrics::parse("[00:01]line".into(), String::new(), "")))
                .collect();
            timed[1].1.lines[0].translation = Some("译".into());
            assert_eq!(best_candidate(&timed, 260), Some(1));
            timed.reverse();
            assert_eq!(best_candidate(&timed, 260), Some(0));
        }
    }

    #[test]
    fn closest_timed_recording_anchors_three_second_provider_window() {
        let timed = |id: &str, time| {
            (
                row(id, "晴天", "周杰伦", time),
                Lyrics::parse("[00:01]line".into(), String::new(), ""),
            )
        };
        assert_eq!(
            best_candidate(&[timed("lrclib-1", 260), timed("1", 263)], 260),
            Some(1)
        );
        assert_eq!(
            best_candidate(&[timed("lrclib-1", 260), timed("netease-2", 260)], 260),
            Some(1)
        );
        assert_eq!(
            best_candidate(
                &[
                    timed("lrclib-1", 260),
                    timed("lrclib-2", 263),
                    timed("1", 266)
                ],
                260
            ),
            Some(0)
        );
    }

    #[tokio::test]
    async fn missing_source_report_is_a_failure() {
        let (send, mut found) = tokio::sync::mpsc::unbounded_channel();
        let task = tokio::spawn(async move { drop(send) });
        let mut state = SearchState::default();
        gather(
            &mut found,
            vec![(Source::Netease, task)],
            true,
            |_| false,
            None,
            &mut state,
        )
        .await
        .unwrap();
        assert_eq!(state.status(), "error");
        assert_eq!(state.failed, [Source::Netease]);
    }

    #[test]
    fn timed_quality_prefers_words_before_translation() {
        let mut lyrics = Lyrics::parse("[00:01]line".into(), String::new(), "");
        assert_eq!(quality(&lyrics), 0);
        lyrics.lines[0].translation = Some("译".into());
        assert_eq!(quality(&lyrics), 1);
        lyrics.lines[0].words = Some(vec![lines::LyricWord {
            time: 1.0,
            text: "line".into(),
        }]);
        assert_eq!(quality(&lyrics), 3);
        lyrics.lines[0].translation = None;
        assert_eq!(quality(&lyrics), 2);
    }
}
