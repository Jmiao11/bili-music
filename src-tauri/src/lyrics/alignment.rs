// Adapted from licpp/BiliMusic-Desktop lyricAlignment.ts and lyricText.ts.
// Copyright (c) 2026 BiliMusic Contributors. MIT, see BILIMUSIC-DESKTOP-LICENSE.
use super::{lines::LyricLine, simplify};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

mod drift;
#[cfg(test)]
mod tests;

const TOLERANCE: f64 = 1200.;
pub(super) const SCALE_RANGE: std::ops::RangeInclusive<f64> = 0.95..=1.05;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Alignment {
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    timing_conflict: bool,
    pub bias_ms: i64,
    pub scale: f64,
    matched_lines: usize,
    coverage: f64,
    span_ms: f64,
    spread_ms: f64,
    before_ms: f64,
    after_ms: f64,
}

struct Line {
    text: String,
    time: f64,
    index: usize,
}

fn credit(text: &str) -> bool {
    let Some((role, _)) = text.trim_start().split_once([':', '：']) else {
        return false;
    };
    let role = role.trim_end().to_ascii_lowercase();
    matches!(
        role.as_str(),
        "作词"
            | "作曲"
            | "作词op"
            | "作词sp"
            | "作曲op"
            | "作曲sp"
            | "词"
            | "曲"
            | "词曲"
            | "编曲"
            | "制作"
            | "制作人"
            | "配唱制作"
            | "演唱"
            | "和音"
            | "和声"
            | "吉他"
            | "贝司"
            | "贝斯"
            | "鼓"
            | "弦乐"
            | "弦乐编写"
            | "弦乐监制"
            | "弦乐录音"
            | "弦乐录音师"
            | "弦乐录音棚"
            | "乐队"
            | "乐谱"
            | "乐队监制"
            | "乐谱监制"
            | "人声录音"
            | "人声录音师"
            | "人声录音棚"
            | "人声编辑"
            | "混音"
            | "混音&母带"
            | "混音＆母带"
            | "母带"
            | "发行"
            | "字幕"
            | "lyric"
            | "lyrics"
    ) || matches!(role.trim_end_matches(['师', '室', '棚']), "录音" | "录影")
        && role.chars().count() <= 3
        || role
            .strip_suffix("by")
            .is_some_and(|s| matches!(s.trim_end(), "lyric" | "lyrics" | "music"))
}

fn clean(lines: &[LyricLine], scale: f64) -> Vec<Line> {
    let mut result: Vec<_> = lines
        .iter()
        .enumerate()
        .filter_map(|(index, line)| {
            let time = (line.time * scale * 1000.).round();
            if !time.is_finite() || time < 0. {
                return None;
            }
            // The webview applies NFKC on comparison copies before IPC.
            let text = simplify(&line.text);
            if credit(&text) {
                return None;
            }
            let text: String = text
                .to_lowercase()
                .chars()
                .filter(|c| c.is_alphanumeric())
                .collect();
            (1..=240)
                .contains(&text.encode_utf16().count())
                .then_some(Line { text, time, index })
        })
        .collect();
    result.sort_by(|a, b| a.time.total_cmp(&b.time));
    result
}

struct Block {
    text: String,
    len: usize,
    time: f64,
    start: usize,
    end: usize,
}
fn blocks(lines: &[Line], gap: f64) -> Vec<Block> {
    let mut result = vec![];
    for (start, line) in lines.iter().enumerate() {
        let mut text = String::new();
        for end in start..(start + 3).min(lines.len()) {
            let next = &lines[end];
            if end > start
                && (next.index != lines[end - 1].index + 1 || next.time - lines[end - 1].time > gap)
            {
                break;
            }
            text.push_str(&next.text);
            let len = text.encode_utf16().count();
            if len > 180 {
                break;
            }
            if len >= 4 {
                result.push(Block {
                    text: text.clone(),
                    len,
                    time: line.time,
                    start,
                    end,
                })
            }
        }
    }
    result
}

fn grams(s: &str) -> impl Iterator<Item = (char, char)> + '_ {
    let mut seen = HashSet::new();
    s.chars()
        .zip(s.chars().skip(1))
        .filter(move |pair| seen.insert(*pair))
}

fn similarity(a: &Block, b: &Block) -> f64 {
    if a.text == b.text {
        return 1.;
    }
    if (a.len.min(b.len) as f64) < 0.65 * a.len.max(b.len) as f64 {
        return 0.;
    }
    let right: Vec<_> = b.text.chars().collect();
    let mut row: Vec<_> = (0..=right.len()).collect();
    for (i, c) in a.text.chars().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, &other) in right.iter().enumerate() {
            let cost = (row[j].min(row[j + 1]) + 1).min(diagonal + usize::from(c != other));
            diagonal = std::mem::replace(&mut row[j + 1], cost);
        }
    }
    1. - row[right.len()] as f64 / a.text.chars().count().max(right.len()) as f64
}

#[derive(Clone, Copy)]
struct Anchor<'a> {
    lyric: &'a Block,
    caption: &'a Block,
    offset: f64,
    similarity: f64,
    weight: f64,
}
type Chain<'a> = Vec<Anchor<'a>>;

fn anchors<'a>(left: &'a [Block], right: &'a [Block]) -> Chain<'a> {
    let mut index = HashMap::new();
    for (i, caption) in right.iter().enumerate() {
        for gram in grams(&caption.text) {
            index.entry(gram).or_insert_with(Vec::new).push(i)
        }
    }
    let mut result = vec![];
    let mut hits = vec![0; right.len()];
    for lyric in left {
        let mut shortlist = vec![];
        for gram in grams(&lyric.text) {
            for &i in index.get(&gram).into_iter().flatten() {
                if hits[i] == 0 {
                    shortlist.push(i)
                }
                hits[i] += 1;
            }
        }
        shortlist.sort_by_key(|&i| std::cmp::Reverse(hits[i]));
        for &i in shortlist.iter().take(32) {
            let caption = &right[i];
            if lyric.end > lyric.start && caption.end > caption.start {
                continue;
            }
            let score = similarity(lyric, caption);
            if score
                < if lyric.len.min(caption.len) < 6 {
                    1.
                } else {
                    0.72
                }
            {
                continue;
            }
            result.push(Anchor {
                lyric,
                caption,
                offset: caption.time - lyric.time,
                similarity: score,
                weight: score * lyric.len.min(24) as f64,
            });
        }
        for i in shortlist {
            hits[i] = 0
        }
    }
    result
}

fn median(values: impl Iterator<Item = f64>) -> f64 {
    let mut v: Vec<_> = values.collect();
    v.sort_by(f64::total_cmp);
    (v[(v.len() - 1) / 2] + v[v.len() / 2]) / 2.
}

fn score(chain: &[Anchor]) -> f64 {
    chain.iter().map(|a| a.weight).sum()
}
fn distinct(chain: &[Anchor]) -> usize {
    chain
        .iter()
        .map(|a| &a.lyric.text)
        .collect::<HashSet<_>>()
        .len()
}
fn characters(chain: &[Anchor]) -> usize {
    chain.iter().map(|a| a.lyric.len).sum()
}
fn span(chain: &[Anchor]) -> f64 {
    if chain.is_empty() {
        0.
    } else {
        chain.last().unwrap().lyric.time - chain[0].lyric.time
    }
}

// Prefix maxima over caption ends avoid a quadratic scan on the unfiltered drift pass.
// Store the earliest index on ties, as in the upstream dynamic program.
fn ordered(mut a: Chain<'_>) -> Chain<'_> {
    if a.is_empty() {
        return a;
    }
    a.sort_by_key(|p| (p.lyric.end, p.caption.end));
    let mut by_start: Vec<_> = (0..a.len()).collect();
    by_start.sort_by_key(|&i| a[i].lyric.start);
    let mut tree = vec![None; a.iter().map(|p| p.caption.end).max().unwrap() + 2];
    let mut scores = vec![0.; a.len()];
    let mut parents = vec![None; a.len()];
    let better = |scores: &[f64], i: usize, old: Option<usize>| {
        old.is_none_or(|j| scores[i] > scores[j] || scores[i] == scores[j] && i < j)
    };
    let mut cursor = 0;
    let mut best = None;
    for i in by_start {
        while a[cursor].lyric.end < a[i].lyric.start {
            let mut k = a[cursor].caption.end + 1;
            while k < tree.len() {
                if better(&scores, cursor, tree[k]) {
                    tree[k] = Some(cursor)
                }
                k += k & k.wrapping_neg();
            }
            cursor += 1;
        }
        let mut k = a[i].caption.start;
        while k > 0 {
            if let Some(j) = tree[k] {
                if better(&scores, j, parents[i]) {
                    parents[i] = Some(j)
                }
            }
            k &= k - 1;
        }
        scores[i] = a[i].weight + parents[i].map_or(0., |j| scores[j]);
        if better(&scores, i, best) {
            best = Some(i)
        }
    }
    let mut result = vec![];
    while let Some(i) = best {
        result.push(a[i]);
        best = parents[i]
    }
    result.reverse();
    result
}

fn rounded(n: f64) -> f64 {
    (n + 0.5).floor()
}

fn chain_at<'a>(anchors: &[Anchor<'a>], offset: f64) -> Chain<'a> {
    let near = |centre: f64| {
        ordered(
            anchors
                .iter()
                .copied()
                .filter(|a| (a.offset - centre).abs() <= TOLERANCE)
                .collect(),
        )
    };
    let mut chain = near(offset);
    if !chain.is_empty() {
        chain = near(median(chain.iter().map(|a| a.offset)))
    }
    while !chain.is_empty() {
        let centre = rounded(median(chain.iter().map(|a| a.offset)));
        let len = chain.len();
        chain.retain(|a| (a.offset - centre).abs() <= TOLERANCE);
        if len == chain.len() {
            break;
        }
    }
    chain
}

fn modes<'a>(anchors: &[Anchor<'a>]) -> Vec<(f64, Chain<'a>)> {
    let mut buckets: Vec<Vec<Anchor>> = vec![];
    let mut bins = HashMap::new();
    for &a in anchors {
        let bin = rounded(a.offset / 1000.) as i64;
        for key in bin.saturating_sub(1)..=bin.saturating_add(1) {
            let i = *bins.entry(key).or_insert_with(|| {
                buckets.push(vec![]);
                buckets.len() - 1
            });
            // Lyric blocks are generated in start order.
            match buckets[i].last_mut() {
                Some(old) if old.lyric.start == a.lyric.start => {
                    if old.weight < a.weight {
                        *old = a
                    }
                }
                _ => buckets[i].push(a),
            }
        }
    }
    buckets.sort_by(|a, b| score(b).total_cmp(&score(a)));
    let mut modes: Vec<(f64, Chain)> = vec![];
    for b in buckets {
        let offset = median(b.iter().map(|a| a.offset));
        if modes
            .iter()
            .all(|(other, _)| (other - offset).abs() > 2400.)
        {
            modes.push((offset, chain_at(anchors, offset)));
            if modes.len() == 8 {
                break;
            }
        }
    }
    modes.sort_by(|a, b| score(&b.1).total_cmp(&score(&a.1)));
    modes
}

fn conflicts(all: &[Anchor], chain: &[Anchor], bias: f64) -> bool {
    let rest = ordered(
        all.iter()
            .copied()
            .filter(|a| {
                a.similarity >= 0.85
                    && (a.offset - bias).abs() > 2400.
                    && chain.iter().all(|p| {
                        (a.lyric.end < p.lyric.start && a.caption.end < p.caption.start)
                            || (p.lyric.end < a.lyric.start && p.caption.end < a.caption.start)
                    })
            })
            .collect(),
    );
    rest.len() >= 3
        && distinct(&rest) >= 3
        && characters(&rest) >= 24
        && score(&rest) >= score(chain) * 0.35
}

fn measure(
    chain: &[Anchor],
    count: usize,
    scale: f64,
    bias: f64,
    reason: Option<&str>,
) -> Alignment {
    let matched_lines = chain.iter().map(|a| a.lyric.end - a.lyric.start + 1).sum();
    let coverage = matched_lines as f64 / count.max(1) as f64;
    let span_ms = span(chain);
    // 校准失败不等于歌词错位。只有可靠的分段冲突或持续偏差才值得换源。
    let timing_conflict = chain.len() >= 5
        && coverage >= 0.3
        && span_ms >= 15_000.
        && match reason {
            Some("inconsistent" | "range") => true,
            // 拟合改善不足也会报 nonlinear，排除小抖动和孤立的错句。
            Some("nonlinear") => chain.windows(3).any(|part| {
                part.iter().all(|p| p.offset > TOLERANCE)
                    || part.iter().all(|p| p.offset < -TOLERANCE)
            }),
            _ => false,
        };
    let errors = chain
        .iter()
        .map(|a| (a.caption.time - a.lyric.time * scale - bias).abs());
    Alignment {
        reason: reason.map(str::to_owned),
        bias_ms: bias as i64,
        scale,
        matched_lines,
        timing_conflict,
        coverage,
        span_ms,
        spread_ms: errors.clone().fold(0., f64::max),
        before_ms: if chain.is_empty() {
            0.
        } else {
            median(chain.iter().map(|a| (a.caption.time - a.lyric.time).abs()))
        },
        after_ms: if chain.is_empty() { 0. } else { median(errors) },
    }
}

fn supported(chain: &[Anchor], left: &[Line]) -> bool {
    let varied =
        distinct(chain) >= 3 || distinct(chain) >= 2 && chain.len() >= 5 && span(chain) >= 60_000.;
    chain.len() >= 3
        && varied
        && characters(chain) >= 24
        && chain
            .iter()
            .map(|a| a.lyric.end - a.lyric.start + 1)
            .sum::<usize>()
            >= 3.max((left.len() as f64 * 0.15).ceil() as usize)
        && span(chain) >= 15_000_f64.min((left.last().unwrap().time - left[0].time) * 0.5)
}

fn fixed(all: &[Anchor], left: &[Line]) -> Alignment {
    let results = modes(all);
    let chain = &results[0].1;
    let bias = if chain.is_empty() {
        0.
    } else {
        rounded(median(chain.iter().map(|a| a.offset)))
    };
    let reason =
        if !supported(chain, left) {
            Some("insufficient")
        } else if results.iter().skip(1).any(|(offset, other)| {
            score(other) >= score(chain) * 0.78 && (offset - bias).abs() > 2400.
        }) {
            Some("ambiguous")
        } else if conflicts(all, chain, bias) {
            Some("inconsistent")
        } else {
            None
        };
    measure(chain, left.len(), 1., bias, reason)
}

/// 字幕多是翻译时，原文对不上就拿译文再对一次。
pub(super) fn align_either(
    lyrics: &[LyricLine],
    captions: &[LyricLine],
    scale: f64,
    duration: f64,
) -> Alignment {
    let run = |lines: &[LyricLine]| align(lines, captions, scale, duration, Some(SCALE_RANGE));
    let result = run(lyrics);
    if result.reason.as_deref() != Some("insufficient") {
        return result;
    }
    let translated: Vec<_> = lyrics
        .iter()
        .filter_map(|l| {
            let text = l
                .translation
                .as_ref()
                .filter(|s| !s.is_empty() && *s != &l.text)?;
            Some(LyricLine {
                time: l.time,
                text: text.clone(),
                translation: None,
                words: None,
            })
        })
        .collect();
    if translated.len() < 3 {
        return result;
    }
    let alternate = run(&translated);
    if alternate.reason.as_deref() == Some("insufficient") {
        result
    } else {
        alternate
    }
}

/// 足以认定是同一首歌：时间轴对得上，而且至少三成半的句子对上了。
pub(super) fn same_song(result: &Alignment) -> bool {
    result.reason.is_none() && result.matched_lines >= 5 && result.coverage >= 0.35
}

pub(super) fn align(
    lyrics: &[LyricLine],
    captions: &[LyricLine],
    scale: f64,
    duration: f64,
    range: Option<std::ops::RangeInclusive<f64>>,
) -> Alignment {
    let left = clean(lyrics, scale);
    let mut right = clean(captions, 1.);
    if duration > 0. {
        let end = duration * 1000.;
        if end < 3_600_000.
            && right.first().is_some_and(|l| l.time >= 3_600_000.)
            && right.last().unwrap().time <= 3_600_000. + end
        {
            for l in &mut right {
                l.time -= 3_600_000.
            }
        } else {
            right.retain(|l| l.time <= end)
        }
    }
    let insufficient = || measure(&[], left.len(), 1., 0., Some("insufficient"));
    if !(3..=600).contains(&left.len())
        || !(3..=2000).contains(&right.len())
        || left.iter().all(|l| l.text == left[0].text)
    {
        return insufficient();
    }
    let lyrics = blocks(&left, 12000.);
    let captions = blocks(&right, 7000.);
    let all = anchors(&lyrics, &captions);
    if all.len() < 3 {
        return insufficient();
    }
    if let Some(range) = range {
        if let Some(result) = drift::detect(&all, &left, range) {
            return result;
        }
    }
    fixed(&all, &left)
}
