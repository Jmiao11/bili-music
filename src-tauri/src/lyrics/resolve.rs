use super::*;
use crate::ranking::MusicMetadata;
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
    auto_ai: bool,
    use_ai: bool,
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
            auto_ai: false,
            use_ai: false,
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
        [Source::Vkeys, Source::Lrclib]
            .into_iter()
            .filter(|s| match s {
                Source::Vkeys => self.vkeys,
                Source::Lrclib => self.lrclib,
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
        let multi = !part.is_empty() && part != self.title.trim();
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
    verified: Option<LyricsBinding>,
    blocked: bool,
    plain: Option<Lyrics>,
    attempted: HashSet<String>,
    rejected: HashSet<String>,
    force: bool,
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

fn quality(lyrics: &Lyrics) -> u8 {
    let words = lyrics
        .lines
        .iter()
        .any(|l| l.words.as_ref().is_some_and(|w| !w.is_empty()));
    let translation = lyrics
        .lines
        .iter()
        .any(|l| l.translation.as_ref().is_some_and(|s| !s.trim().is_empty()));
    2 * u8::from(words) + u8::from(translation)
}

fn best_candidate(rows: &[(Candidate, Lyrics)], seconds: i64) -> Option<usize> {
    let delta = |row: &Candidate| matching::delta(seconds, row);
    let closest = rows.iter().map(|(row, _)| delta(row)).min()?;
    rows.iter()
        .enumerate()
        .filter(|(_, (row, _))| delta(row) <= closest + 3)
        .min_by_key(|(_, (row, lyrics))| {
            (
                std::cmp::Reverse(quality(lyrics)),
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

fn manual_rows(input: &MatchInput, rows: Vec<Candidate>) -> Vec<ScoredCandidate> {
    let mut unique = Vec::<ScoredCandidate>::new();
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

async fn find(
    input: &MatchInput,
    query: Option<&MatchInput>,
    options: &LyricsOptions,
    generation: Option<u64>,
    state: &mut SearchState,
) -> Result<(MatchOutcome, Option<Lyrics>), String> {
    if should_skip_auto(input) {
        return Ok(skip_match());
    }
    let credits = state
        .verified
        .as_ref()
        .and_then(binding_credits)
        .or_else(|| options.platform_credits(input));
    let identity = matching::Identity::new(input, credits);
    let mut pairs = query.map_or_else(|| identity.pairs.clone(), |q| matching::queries(q));
    if query.is_none() && credits.is_none() && input.videos == 1 {
        if let Some(rec) = &options.recommendation {
            if let Some(pair) = matching::recommendation_query(input, &rec.title, &rec.artist) {
                if !pairs.contains(&pair) {
                    pairs.insert(0, pair);
                }
            }
        }
    }
    let mut seen = HashSet::new();
    pairs.retain(|(name, artist)| {
        !name.is_empty() && seen.insert((matching::normalize(name), matching::normalize(artist)))
    });
    pairs.truncate(2);
    let used_keyword = pairs.first().map(|p| p.0.clone()).unwrap_or_default();
    let mut rows = Vec::new();
    let mut ids = HashSet::new();
    for source in options.sources() {
        if state.blocked {
            break;
        }
        if state.failed.contains(&source) {
            continue;
        }
        let exact = source == Source::Lrclib && (1..=3600).contains(&input.page_duration);
        let mut searched = HashSet::new();
        for (title, artist) in &pairs {
            let signature = (exact && !artist.is_empty()).then_some((
                title.as_str(),
                artist.as_str(),
                input.page_duration,
            ));
            for params in signature.into_iter().map(Some).chain(std::iter::once(None)) {
                if params.is_none() && !searched.insert(title) {
                    continue;
                }
                let found = match source
                    .search_with_policy(title, params, generation, state.force)
                    .await
                {
                    Ok(rows) => rows,
                    Err(error) => {
                        state.failure(source, error, generation)?;
                        break;
                    }
                };
                let mut exact_timed = false;
                for row in found {
                    if state.rejected.contains(&row.song_id) || !ids.insert(row.song_id.clone()) {
                        continue;
                    }
                    if row.instrumental {
                        if params.is_some() || identity.eligible(&row).is_some() {
                            return Ok(skip_match());
                        }
                        continue;
                    }
                    if params.is_some() && identity.eligible(&row).is_some() {
                        match read_lyrics_cache(&row.song_id) {
                            Ok(cached) => exact_timed = cached.is_some_and(|l| !l.lines.is_empty()),
                            Err(error) => {
                                state.failure(source, error, generation)?;
                                break;
                            }
                        }
                    }
                    rows.push(row);
                }
                if exact_timed || state.failed.contains(&source) {
                    break;
                }
            }
            if state.failed.contains(&source)
                || rows.iter().any(|row| {
                    Source::of(&row.song_id) == source && identity.eligible(row).is_some()
                })
            {
                break;
            }
        }
    }
    let mut eligible: Vec<_> = rows
        .iter()
        .filter_map(|row| identity.eligible(row).map(|kind| (kind, row)))
        .collect();
    eligible.sort_by_key(|(kind, row)| (*kind, matching::delta(identity.seconds, row)));
    let groups = recording_groups(eligible.into_iter().map(|(_, row)| row));
    let mut timed = Vec::new();
    let mut tier = None;
    for group in groups {
        if state.blocked {
            break;
        }
        let kind = identity.eligible(group[0]);
        if !timed.is_empty()
            && (kind != tier
                || matching::delta(identity.seconds, group[0])
                    > timed
                        .iter()
                        .map(|(c, _)| matching::delta(identity.seconds, c))
                        .min()
                        .unwrap()
                        + 3)
        {
            break;
        }
        // 保留录音组内各来源的不同编号，先轮到每个来源，再比较同源副本。
        let mut group = group;
        if let Some(second) = group
            .iter()
            .position(|row| Source::of(&row.song_id) != Source::of(&group[0].song_id))
        {
            group.swap(1, second);
        }
        for row in group.into_iter().take(3) {
            let source = Source::of(&row.song_id);
            if state.failed.contains(&source) || !state.attempted.insert(row.song_id.clone()) {
                continue;
            }
            let lyrics = match source
                .fetch_with_policy(&row.song_id, generation, state.force)
                .await
            {
                Ok(lyrics) => lyrics,
                Err(error) => {
                    state.failure(source, error, generation)?;
                    if state.blocked {
                        break;
                    }
                    continue;
                }
            };
            if lyrics.instrumental
                || lyrics.lines.iter().any(|line| {
                    line.text.contains("纯音乐，请欣赏") || line.text.contains("纯音乐，请您欣赏")
                })
            {
                return Ok(skip_match());
            }
            if lyrics.plain_text.is_some() {
                state.plain.get_or_insert(lyrics);
                continue;
            }
            if !lyrics.lines.iter().any(|l| !l.text.trim().is_empty()) {
                continue;
            }
            tier = kind;
            timed.push((row.clone(), lyrics));
        }
    }
    if !state.blocked {
        if let Some(index) = best_candidate(&timed, identity.seconds) {
            let (candidate, lyrics) = timed.swap_remove(index);
            return Ok((
                MatchOutcome {
                    confidence: "high".into(),
                    used_keyword,
                    candidates: vec![ScoredCandidate {
                        candidate,
                        score: 1.0,
                    }],
                },
                Some(lyrics),
            ));
        }
    }
    let candidates = manual_rows(input, rows);
    Ok((
        MatchOutcome {
            confidence: if candidates.is_empty() {
                "low"
            } else {
                "medium"
            }
            .into(),
            used_keyword,
            candidates,
        },
        None,
    ))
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
            return serde_json::from_slice(&bytes).map_err(|_| "歌词提示格式异常".into());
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
    offset: i64,
    rejected: HashSet<String>,
}

fn snapshot(guard: &crate::storage::StorageGuard, key: &str) -> Result<Snapshot, String> {
    let mut bindings =
        crate::library::read_json_or_default::<LyricsBindingsFile>(guard, &bindings_path()?)?;
    let offsets =
        crate::library::read_json_or_default::<LyricsOffsetsFile>(guard, &offsets_path()?)?;
    Ok(Snapshot {
        binding: bindings.bindings.remove(key),
        offset: offsets.offsets.get(key).copied().unwrap_or(0),
        rejected: bindings.rejected.remove(key).unwrap_or_default(),
    })
}

fn binding_credits(binding: &LyricsBinding) -> Option<(&str, &str)> {
    let pair = (binding.song_name.trim(), binding.singer.trim());
    (!pair.0.is_empty() && !pair.1.is_empty()).then_some(pair)
}

fn compatible_binding(
    input: &MatchInput,
    credits: Option<(&str, &str)>,
    binding: &LyricsBinding,
) -> bool {
    credits.is_none()
        || matching::Identity::new(input, credits)
            .eligible(&Candidate {
                song_id: binding.song_id.clone(),
                name: binding.song_name.clone(),
                singer: binding.singer.clone(),
                duration: 0,
                instrumental: false,
            })
            .is_some()
}

pub async fn resolve_lyrics(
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
    if let Some(meta) = get_cached_video_pages(vec![bvid.to_owned()])?.get(bvid) {
        if let Some(page) = meta.pages.iter().find(|page| page.cid == cid) {
            input.videos = meta.videos;
            if meta.videos > 1 && !page.part.trim().is_empty() {
                input.page_part = Some(page.part.clone());
            }
            if page.duration > 0 {
                input.page_duration = page.duration;
            }
        }
    }
    let credits = options.platform_credits(&input);
    let protected = bound.is_some_and(|b| b.source != "auto" || *offset_ms != 0);
    if !protected
        && (matching::is_instrumental(&input)
            || credits.is_some_and(|(title, _)| matching::has_instrumental_evidence(title)))
    {
        return Ok(empty_resolve_outcome("skip", *offset_ms));
    }
    if protected || credits.is_none() {
        state.verified = bound.cloned();
    }
    if let Some(b) = bound {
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
                    Ok(lyrics) if lyrics.instrumental => {
                        return Ok(empty_resolve_outcome("skip", *offset_ms))
                    }
                    Ok(lyrics) if !lyrics.lines.is_empty() => {
                        return Ok(ResolveOutcome {
                            song_id: b.song_id.clone(),
                            song_name: b.song_name.clone(),
                            singer: b.singer.clone(),
                            lyrics: Some(lyrics),
                            ..empty_resolve_outcome("bound", *offset_ms)
                        })
                    }
                    Ok(lyrics) if lyrics.plain_text.is_some() => state.plain = Some(lyrics),
                    Ok(_) => {}
                    Err(e) => state.failure(source, e, Some(generation))?,
                }
                if state.blocked {
                    return Ok(empty_resolve_outcome("blocked", *offset_ms));
                }
            }
        }
    }
    if options.sources().next().is_none() {
        return Ok(empty_resolve_outcome("none", *offset_ms));
    }
    if options.use_ai && should_skip_auto(&input) {
        return Ok(empty_resolve_outcome("skip", *offset_ms));
    }
    let mut result = if options.use_ai {
        None
    } else {
        Some(find(&input, None, &options, Some(generation), &mut state).await?)
    };
    if (options.use_ai
        || options.auto_ai
            && result
                .as_ref()
                .is_some_and(|(m, _)| matches!(m.confidence.as_str(), "medium" | "low")))
        && !state.blocked
        && state.plain.is_none()
        && options.sources().any(|s| !state.failed.contains(&s))
        && crate::ai::lyrics_ai_configured()?
    {
        let hint = hint_for(bvid, cid, &input, generation).await?;
        let assisted = matching::with_hint(&input, &hint.title, &hint.artist, &hint.version);
        let retry = find(
            &input,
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
            result = Some(retry);
        }
    }
    let (matched, lyrics) = result.ok_or("AI 配置不完整")?;
    let guard = crate::storage::lock_storage()?;
    check_current(Some(generation))?;
    if initial != snapshot(&guard, &key)? {
        return Err("歌词绑定或校准已变化".into());
    }
    let mut outcome = empty_resolve_outcome(
        if matched.confidence == "skip" {
            "skip"
        } else {
            state.status()
        },
        *offset_ms,
    );
    if outcome.status == "plain" {
        outcome.lyrics = state.plain;
    }
    outcome.used_keyword = matched.used_keyword;
    if let Some(first) = matched.candidates.first() {
        if lyrics.is_some() && bound.is_none_or(|b| b.source == "auto") && *offset_ms == 0 {
            let c = &first.candidate;
            write_binding(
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
            )?;
            outcome.status = "auto".into();
            outcome.song_id = c.song_id.clone();
            outcome.song_name = c.name.clone();
            outcome.singer = c.singer.clone();
            outcome.lyrics = lyrics;
        } else {
            if outcome.status == "none" {
                outcome.status = "candidates".into();
            }
            outcome.candidates = matched.candidates;
        }
    }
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
            assert_eq!(manual_rows(&input, rows.clone()).len(), 1);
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
