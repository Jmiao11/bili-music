use serde::{Deserialize, Serialize};

const MATCH_EPSILON_SECS: f64 = 0.05;
/// 同一句的逐行时间和逐字时间常差零点几秒。
const WORDS_TOLERANCE_SECS: f64 = 1.5;
const YRC_TAG_LIMIT_BYTES: usize = 64;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LyricLine {
    pub time: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<Vec<LyricWord>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LyricWord {
    pub time: f64,
    pub text: String,
}

struct TimedText {
    time: f64,
    text: String,
    words: Option<Vec<LyricWord>>,
}

struct YrcLine {
    start_ms: u64,
    text: String,
    words: Option<Vec<LyricWord>>,
}

pub(super) fn parse(lrc: &str, trans: &str, yrc: &str) -> Vec<LyricLine> {
    let lrc_lines = parse_lrc(lrc);
    // QQ 音乐用「//」占住没有译文的行。
    let translations: Vec<_> = parse_lrc(trans)
        .into_iter()
        .filter(|line| line.text != "//")
        .collect();
    let yrc_lines = parse_yrc(yrc);

    let (words, attached) = attach_words(&lrc_lines, &yrc_lines);
    // 两份对不上时可以沿用逐字稿的分行，但它只录了开头时要保留全文。
    let words_only = lrc_lines.is_empty()
        || translations.is_empty()
            && yrc_lines.iter().any(|line| line.words.is_some())
            && attached * 2 < yrc_lines.len()
            && {
                let original: Vec<_> = lrc_lines.iter().flat_map(|line| key(&line.text)).collect();
                let sung: Vec<_> = yrc_lines.iter().flat_map(|line| key(&line.text)).collect();
                sung.len() >= original.len() || !original.starts_with(&sung)
            };
    let mut lines: Vec<LyricLine> = if words_only {
        yrc_lines
            .into_iter()
            .map(|line| LyricLine {
                time: line.start_ms as f64 / 1000.0,
                text: line.text,
                translation: None,
                words: line.words,
            })
            .collect()
    } else {
        lrc_lines
            .into_iter()
            .zip(words)
            .map(|(line, words)| LyricLine {
                time: line.time,
                text: line.text,
                translation: None,
                words: words.or(line.words),
            })
            .collect()
    };
    if translations.is_empty() {
        lines = fold_bilingual(lines);
    }

    if !translations.is_empty() {
        let trans_times: Vec<f64> = translations.iter().map(|line| line.time).collect();
        for line in &mut lines {
            if let Some(index) = nearest_time(&trans_times, line.time, MATCH_EPSILON_SECS) {
                line.translation = Some(translations[index].text.clone());
            }
        }
    }
    // 译文按逐行时间配好以后，再换成更准的逐字起点。
    for line in &mut lines {
        if let Some(first) = line.words.as_ref().and_then(|words| words.first()) {
            line.time = first.time;
        }
    }
    lines.sort_by(|left, right| left.time.total_cmp(&right.time));
    lines
}

/// 比较两份歌词是不是同一句时只看文字，不看空格、标点和大小写。
fn key(text: &str) -> Vec<char> {
    text.chars()
        .filter(|ch| ch.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// 字数相同，最多错五分之一的字。
fn same_words(a: &[char], b: &[char]) -> bool {
    a.len() == b.len() && a.iter().zip(b).filter(|(a, b)| a != b).count() * 5 <= a.len()
}

/// 逐字歌词的空格按演唱的停顿加，常把词拆开，有的还把几句并成一行。逐行歌词的分句和空格才合乎语义，
/// 所以文字用逐行的，只取逐字的时间。一句逐字可以对应连续几句逐行。
/// 返回各行的逐字时间，以及对上了多少句逐字歌词。
fn attach_words(lrc: &[TimedText], yrc: &[YrcLine]) -> (Vec<Option<Vec<LyricWord>>>, usize) {
    let keys: Vec<_> = lrc.iter().map(|line| key(&line.text)).collect();
    let mut result = vec![None; lrc.len()];
    let mut attached = 0;
    for line in yrc {
        let Some(words) = &line.words else { continue };
        let start = line.start_ms as f64 / 1000.0;
        let sizes: Vec<_> = words.iter().map(|word| key(&word.text).len()).collect();
        let sung = key(&line.text);
        if sung.is_empty() {
            continue;
        }
        // 从时间相近的某一句开始，连续几句拼起来正好是这一句。
        let span = |first: usize| {
            let (mut next, mut used) = (first, 0);
            while used < sung.len() && result.get(next).is_some_and(Option::is_none) {
                let part = &keys[next];
                let end = used + part.len();
                if part.is_empty() || end > sung.len() || !same_words(part, &sung[used..end]) {
                    return None;
                }
                (next, used) = (next + 1, end);
            }
            (used == sung.len()).then_some(first..next)
        };
        let gap = |index: usize| (lrc[index].time - start).abs();
        let Some(span) = (0..lrc.len())
            .filter(|&index| gap(index) <= WORDS_TOLERANCE_SECS)
            .filter_map(span)
            .min_by(|a, b| gap(a.start).total_cmp(&gap(b.start)))
        else {
            continue;
        };
        let mut timed = words.iter().zip(sizes);
        let (mut word_end, mut line_end) = (0, 0);
        for index in span {
            let aligned = word_end == line_end;
            line_end += keys[index].len();
            let mut part = Vec::new();
            while word_end < line_end {
                let Some((word, size)) = timed.next() else {
                    break;
                };
                word_end += size;
                if size > 0 {
                    part.push((word.time, size));
                }
            }
            // 词跨过句界时两句都保留逐行时间，从下一个对齐的句界继续。
            if aligned
                && word_end == line_end
                && part
                    .first()
                    .is_some_and(|(time, _)| (time - lrc[index].time).abs() <= WORDS_TOLERANCE_SECS)
            {
                result[index] = respace(&lrc[index].text, &part);
            }
        }
        attached += 1;
    }
    (result, attached)
}

/// 按每个词的字数把整句切开，空格和标点跟着前一个词，左括号跟着后一个词。
fn respace(text: &str, words: &[(f64, usize)]) -> Option<Vec<LyricWord>> {
    let mut letters = text
        .char_indices()
        .filter(|(_, ch)| ch.is_alphanumeric())
        .flat_map(|(at, ch)| ch.to_lowercase().map(move |_| (at, at + ch.len_utf8())));
    let mut starts: Vec<(f64, usize)> = Vec::new();
    let mut before = 0;
    for &(time, size) in words {
        let (first, mut end) = letters.next()?;
        // İ 转小写会展开为两个码点，不能在同一个原字符中间断词。
        let start = text
            .get(before..first)?
            .find(['(', '（', '[', '【', '「', '『', '《', '“', '‘'])
            .map_or(first, |at| before + at);
        starts.push((time, if starts.is_empty() { 0 } else { start }));
        for _ in 1..size {
            end = letters.next()?.1;
        }
        before = end;
    }
    Some(
        starts
            .iter()
            .enumerate()
            .map(|(index, &(time, start))| LyricWord {
                time,
                text: text[start..starts.get(index + 1).map_or(text.len(), |next| next.1)]
                    .to_owned(),
            })
            .collect(),
    )
}

/// 连续的空白只留一个空格，去掉首尾的。只有空格的词并到前一个词。
fn tidy_words(words: Vec<LyricWord>) -> Vec<LyricWord> {
    let mut result: Vec<LyricWord> = Vec::with_capacity(words.len());
    let mut spaced = true;
    for word in words {
        let mut text = String::with_capacity(word.text.len());
        for ch in word.text.chars() {
            if !ch.is_whitespace() {
                text.push(ch);
            } else if !spaced {
                text.push(' ');
            }
            spaced = ch.is_whitespace();
        }
        match result.last_mut() {
            _ if text.is_empty() => {}
            Some(last) if text == " " => last.text.push(' '),
            _ => result.push(LyricWord {
                time: word.time,
                text,
            }),
        }
    }
    if let Some(last) = result.last_mut() {
        last.text.truncate(last.text.trim_end().len());
    }
    result
}

fn tidy(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_lrc(input: &str) -> Vec<TimedText> {
    let mut parsed = Vec::new();
    for raw_line in input.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let timestamps = timestamps(line, b'[', b']');
        if timestamps.is_empty() {
            continue;
        }
        let mut label = String::with_capacity(line.len());
        let mut cursor = 0;
        for &(start, end, _) in &timestamps {
            label.push_str(&line[cursor..start]);
            cursor = end;
        }
        label.push_str(&line[cursor..]);
        let (label, words) = inline_words(&label, timestamps[0].2);
        let label = js_trim(&label);
        let label = tidy(label);
        if label.is_empty() {
            continue;
        }
        // A malformed timestamp train must not multiply an unbounded label.
        if timestamps.len() > 256 || label.len() > 16_384 {
            continue;
        }
        for &(_, _, time) in &timestamps {
            parsed.push(TimedText {
                time,
                text: label.clone(),
                // 逐字时间是绝对时间，一行配多个时间戳时只属于第一个。
                words: words.clone().filter(|_| time == timestamps[0].2),
            });
        }
    }
    parsed.sort_by(|left, right| left.time.total_cmp(&right.time));
    parsed
}

// Mirrors the legacy frontend timestamp pattern: [mm:ss], [mm:ss.ms], [mm:ss:cc].
fn timestamps(line: &str, open: u8, close: u8) -> Vec<(usize, usize, f64)> {
    let bytes = line.as_bytes();
    let mut matches = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == open {
            if let Some((end, time)) = parse_lrc_timestamp(bytes, index, close) {
                matches.push((index, end, time));
                index = end;
                continue;
            }
        }
        index += 1;
    }
    matches
}

fn parse_lrc_timestamp(bytes: &[u8], start: usize, close: u8) -> Option<(usize, f64)> {
    let mut index = start + 1;
    let minutes = parse_digits(bytes, &mut index, 1, 2)?;
    if bytes.get(index).copied() != Some(b':') {
        return None;
    }
    index += 1;
    let seconds = parse_digits(bytes, &mut index, 1, 2)?;
    let fraction = if matches!(bytes.get(index).copied(), Some(b'.') | Some(b':')) {
        index += 1;
        parse_fraction(bytes, &mut index)?
    } else {
        0.0
    };
    if bytes.get(index).copied() != Some(close) {
        return None;
    }
    let time = minutes as f64 * 60.0 + seconds as f64 + fraction;
    Some((index + 1, time))
}

/// 增强 LRC 在行内用 `<mm:ss.xx>` 标出逐字时间。取出时间，返回不带标签的文字。
fn inline_words(label: &str, start: f64) -> (String, Option<Vec<LyricWord>>) {
    let tags = timestamps(label, b'<', b'>');
    if tags.is_empty() {
        return (label.to_owned(), None);
    }
    let mut words = vec![LyricWord {
        time: start,
        text: label[..tags[0].0].to_owned(),
    }];
    for (position, &(_, end, time)) in tags.iter().enumerate() {
        let until = tags.get(position + 1).map_or(label.len(), |next| next.0);
        words.push(LyricWord {
            time,
            text: label[end..until].to_owned(),
        });
    }
    let words = tidy_words(words);
    let text = words.iter().map(|word| word.text.as_str()).collect();
    (text, (words.len() > 1).then_some(words))
}

/// 双语歌词常把译文写成同一时间的第二行。多数行都成对时才合并，偶然重复的时间不动。
fn fold_bilingual(lines: Vec<LyricLine>) -> Vec<LyricLine> {
    let groups: Vec<_> = lines.chunk_by(|a, b| a.time == b.time).collect();
    let paired = groups.iter().filter(|group| group.len() == 2).count();
    if paired < 4 || paired * 2 < groups.len() {
        return lines;
    }
    groups
        .into_iter()
        .flat_map(|group| match group {
            [first, second] => vec![LyricLine {
                translation: (first.text != second.text).then(|| second.text.clone()),
                ..first.clone()
            }],
            _ => group.to_vec(),
        })
        .collect()
}

/// 一行最多这么宽，单位是一个汉字。正常分句的中文歌词都在这以内。
const LINE_WIDTH: f64 = 16.0;
/// 整份分句正常时，只拆明显过长的行。
const LONG_LINE_WIDTH: f64 = 20.0;

fn han_or_kana(ch: char) -> bool {
    matches!(ch, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}')
}

fn width(text: &str) -> f64 {
    text.chars()
        .map(|ch| {
            if han_or_kana(ch) || matches!(ch, '\u{ac00}'..='\u{d7af}' | '\u{ff01}'..='\u{ff60}') {
                1.0
            } else {
                0.5
            }
        })
        .sum()
}

/// 每个字在整行里的起点。逐字文字和整行对不上时不用。
fn word_starts(line: &LyricLine) -> Option<Vec<usize>> {
    let words = line.words.as_ref()?;
    let mut text = String::with_capacity(line.text.len() + 1);
    let starts = words
        .iter()
        .map(|word| {
            let start = text.len();
            text.push_str(&word.text);
            start
        })
        .collect();
    (text.trim_end() == line.text).then_some(starts)
}

/// 各短句的起始位置。中文和日文歌词用空格隔开短句；英文、韩文的空格只是分词，不能在那里断。
/// 「编曲：」这样的制作名单不是歌词，不断。有逐字时间时只在字的边界上断。
fn phrase_starts(line: &LyricLine) -> Vec<usize> {
    let mut starts = vec![0];
    if line
        .text
        .chars()
        .take(24)
        .any(|ch| matches!(ch, ':' | '：'))
    {
        return starts;
    }
    let mut before = None;
    let mut spaced = false;
    for (index, ch) in line.text.char_indices() {
        if ch.is_whitespace() {
            spaced = true;
            continue;
        }
        if spaced && before.is_some_and(|last| han_or_kana(last) || han_or_kana(ch)) {
            starts.push(index);
        }
        before = Some(ch);
        spaced = false;
    }
    if let Some(words) = word_starts(line) {
        starts.retain(|start| words.contains(start));
    }
    starts
}

/// 按短句把一行分成几段，段数最少，长短尽量均匀。返回各段的起始位置。
fn split_points(text: &str, starts: &[usize]) -> Vec<usize> {
    let pack = |limit: f64| {
        let mut rows = vec![0];
        for (at, &start) in starts.iter().enumerate().skip(1) {
            let end = starts.get(at + 1).copied().unwrap_or(text.len());
            if width(text[*rows.last().unwrap()..end].trim_end()) > limit {
                rows.push(start);
            }
        }
        rows
    };
    let fewest = pack(LINE_WIDTH);
    let mut limit = LINE_WIDTH;
    while limit > 1.0 && pack(limit - 0.5).len() == fewest.len() {
        limit -= 0.5;
    }
    pack(limit)
}

/// 有的歌词把几句写在一行，会整段一起高亮。按短句拆开：有逐字时间就用真实时间，没有就按字数估算。
/// 返回是否有相当一部分行拆过，这样的歌词不如原本就分好句的。拆过的不会再拆。
pub(super) fn split_crowded(lines: &mut Vec<LyricLine>) -> bool {
    let crowded = |line: &LyricLine, limit: f64| {
        line.translation.is_none() && width(&line.text) > limit && phrase_starts(line).len() > 1
    };
    let count = lines
        .iter()
        .filter(|line| crowded(line, LINE_WIDTH))
        .count();
    let mostly = count >= 3 && count * 5 >= lines.len();
    let limit = if mostly { LINE_WIDTH } else { LONG_LINE_WIDTH };
    // 间奏前的那一行离下一行很远，估算时长不能超过这首歌平常的语速太多。
    let mut paces: Vec<f64> = lines
        .windows(2)
        .filter(|pair| pair[1].time > pair[0].time)
        .map(|pair| (pair[1].time - pair[0].time) / width(&pair[0].text).max(1.0))
        .collect();
    paces.sort_by(f64::total_cmp);
    let pace = paces.get(paces.len() / 2).copied().unwrap_or(0.3);

    let mut result = Vec::with_capacity(lines.len() + count * 2);
    for (index, line) in lines.iter().enumerate() {
        // 开头的「歌名 - 歌手」不是歌词。
        let title = index == 0 && line.text.contains(" - ");
        let points = if crowded(line, limit) && !title {
            split_points(&line.text, &phrase_starts(line))
        } else {
            vec![0]
        };
        if points.len() < 2 {
            result.push(line.clone());
            continue;
        }
        let words = line
            .words
            .as_ref()
            .filter(|words| words.windows(2).all(|pair| pair[0].time <= pair[1].time))
            .zip(word_starts(line));
        let next = lines[index + 1..]
            .iter()
            .map(|next| next.time)
            .find(|time| *time > line.time);
        let total = width(&line.text);
        let usual = total * pace * 1.5;
        let length = next.map_or(usual, |next| (next - line.time).min(usual));
        for (part, &start) in points.iter().enumerate() {
            let end = points.get(part + 1).copied().unwrap_or(line.text.len());
            let words: Option<Vec<LyricWord>> = words.as_ref().map(|(words, starts)| {
                let inside = starts.iter().map(|at| (start..end).contains(at));
                words
                    .iter()
                    .zip(inside)
                    .filter(|(_, inside)| *inside)
                    .map(|(word, _)| word.clone())
                    .collect()
            });
            result.push(LyricLine {
                time: match words.as_ref().and_then(|words| words.first()) {
                    _ if part == 0 => line.time,
                    Some(word) => word.time,
                    None => line.time + length * width(&line.text[..start]) / total,
                },
                text: js_trim(&line.text[start..end]).to_owned(),
                translation: None,
                words: words.filter(|words| !words.is_empty()),
            });
        }
    }
    // 拆出的短句可能晚于同时起唱的另一行。
    result.sort_by(|left, right| left.time.total_cmp(&right.time));
    *lines = result;
    mostly
}

fn parse_digits(bytes: &[u8], index: &mut usize, min_len: usize, max_len: usize) -> Option<u32> {
    let start = *index;
    let mut value = 0u32;
    while let Some(&byte) = bytes.get(*index) {
        if !byte.is_ascii_digit() {
            break;
        }
        if *index - start >= max_len {
            return None;
        }
        value = value * 10 + u32::from(byte - b'0');
        *index += 1;
    }
    if *index - start < min_len {
        return None;
    }
    Some(value)
}

fn parse_fraction(bytes: &[u8], index: &mut usize) -> Option<f64> {
    let start = *index;
    let value = parse_digits(bytes, index, 1, 3)?;
    match *index - start {
        1 => Some(f64::from(value) / 10.0),
        2 => Some(f64::from(value) / 100.0),
        3 => Some(f64::from(value) / 1000.0),
        _ => None,
    }
}

fn parse_yrc(input: &str) -> Vec<YrcLine> {
    let mut lines = Vec::new();
    for raw_line in input.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let line = js_trim(line);
        if line.is_empty() {
            continue;
        }
        let Some((start_ms, duration_ms, body_start)) = parse_yrc_header(line) else {
            continue;
        };
        let (body_text, words) = parse_yrc_body(&line[body_start..], start_ms, duration_ms);
        let body_text = tidy(js_trim(&body_text));
        if body_text.is_empty() {
            continue;
        }
        lines.push(YrcLine {
            start_ms,
            text: body_text,
            words: words.map(tidy_words),
        });
    }
    lines.sort_by_key(|line| line.start_ms);
    lines
}

fn parse_yrc_header(line: &str) -> Option<(u64, u64, usize)> {
    let bytes = line.as_bytes();
    if bytes.first().copied() != Some(b'[') {
        return None;
    }
    let close = bytes
        .iter()
        .enumerate()
        .skip(1)
        .take(YRC_TAG_LIMIT_BYTES)
        .find(|(_, byte)| **byte == b']')
        .map(|(index, _)| index)?;
    let mut parts = line[1..close].split(',');
    let start_ms = parse_unsigned_ms(parts.next()?)?;
    let duration_ms = parse_unsigned_ms(parts.next()?)?;
    if let Some(extra) = parts.next() {
        parse_unsigned_ms(extra)?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some((start_ms, duration_ms, close + 1))
}

fn parse_yrc_body(
    body: &str,
    line_start_ms: u64,
    line_duration_ms: u64,
) -> (String, Option<Vec<LyricWord>>) {
    let bytes = body.as_bytes();
    let mut tags: Vec<(usize, usize, u64, u64)> = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'(' {
            if let Some((end, start_ms, duration_ms)) = parse_yrc_word_tag(bytes, index) {
                tags.push((index, end, start_ms, duration_ms));
                index = end;
                continue;
            }
        }
        index += 1;
    }
    if tags.is_empty() {
        return (js_trim(body).to_owned(), None);
    }

    let mut text = String::new();
    let mut raw_words: Vec<(u64, u64, &str)> = Vec::new();
    text.push_str(&body[..tags[0].0]);
    for (position, &(_, tag_end, start_ms, duration_ms)) in tags.iter().enumerate() {
        let chunk_end = tags.get(position + 1).map_or(bytes.len(), |next| next.0);
        let chunk = &body[tag_end..chunk_end];
        text.push_str(chunk);
        if !chunk.is_empty() {
            raw_words.push((start_ms, duration_ms, chunk));
        }
    }

    // Standard yrc word times are absolute; tolerate relative word offsets when they clearly are.
    let relative = line_start_ms > 0
        && raw_words
            .first()
            .is_some_and(|(start_ms, _, _)| *start_ms < line_start_ms / 2)
        && raw_words.iter().all(|(start_ms, duration_ms, _)| {
            start_ms.saturating_add(*duration_ms) <= line_duration_ms.saturating_add(500)
        });
    let words: Vec<LyricWord> = raw_words
        .into_iter()
        .map(|(start_ms, _, chunk)| {
            let absolute_ms = if relative {
                line_start_ms.saturating_add(start_ms)
            } else {
                start_ms
            };
            LyricWord {
                time: absolute_ms as f64 / 1000.0,
                text: chunk.to_owned(),
            }
        })
        .collect();
    (text, (!words.is_empty()).then_some(words))
}

fn parse_yrc_word_tag(bytes: &[u8], start: usize) -> Option<(usize, u64, u64)> {
    if bytes.get(start).copied() != Some(b'(') {
        return None;
    }
    let limit = bytes.len().min(start.saturating_add(YRC_TAG_LIMIT_BYTES));
    let close = (start + 1..limit).find(|&index| bytes[index] == b')')?;
    let inner = std::str::from_utf8(&bytes[start + 1..close]).ok()?;
    let mut parts = inner.split(',');
    let start_ms = parse_unsigned_ms(parts.next()?)?;
    let duration_ms = parse_unsigned_ms(parts.next()?)?;
    if let Some(extra) = parts.next() {
        parse_unsigned_ms(extra)?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some((close + 1, start_ms, duration_ms))
}

fn parse_unsigned_ms(value: &str) -> Option<u64> {
    let value = js_trim(value);
    if value.is_empty() || value.len() > 15 || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse::<u64>().ok()
}

fn nearest_time(times: &[f64], target: f64, epsilon: f64) -> Option<usize> {
    if times.is_empty() {
        return None;
    }
    let position = times.partition_point(|&time| time < target);
    let mut best: Option<(usize, f64)> = None;
    if let Some(index) = position.checked_sub(1) {
        let difference = (times[index] - target).abs();
        if difference <= epsilon {
            best = Some((index, difference));
        }
    }
    if position < times.len() {
        let difference = (times[position] - target).abs();
        if difference <= epsilon && best.is_none_or(|(_, current)| difference < current) {
            best = Some((position, difference));
        }
    }
    best.map(|(index, _)| index)
}

fn js_trim(value: &str) -> &str {
    value.trim_matches(|character: char| character.is_whitespace() || character == '\u{feff}')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_lines(lines: &[LyricLine], expected: &[(f64, &str)]) {
        assert_eq!(lines.len(), expected.len(), "line count mismatch");
        for (line, &(time, text)) in lines.iter().zip(expected) {
            assert!(
                (line.time - time).abs() < 1e-9,
                "expected time {time}, got {}",
                line.time
            );
            assert_eq!(line.text, text);
        }
    }

    #[test]
    fn parses_lrc_like_legacy_frontend() {
        let lrc = "\u{feff}[ti:测试]\n[ar:歌手]\n[00:10.500] 第二行 \r\n[00:01.05][00:02.5]重复\n[00:03]无小数\n[00:04:25]冒号小数\n[00:05.1234]四位小数无效\n[无时间]\n[00:06.00]\n[00:00.50]首行\n";
        let lines = parse(lrc, "", "");
        assert_lines(
            &lines,
            &[
                (0.5, "首行"),
                (1.05, "重复"),
                (2.5, "重复"),
                (3.0, "无小数"),
                (4.25, "冒号小数"),
                (10.5, "第二行"),
            ],
        );
        assert!(lines
            .iter()
            .all(|line| line.translation.is_none() && line.words.is_none()));

        let bom = parse("\u{feff}[00:01.00]首行", "", "");
        assert_lines(&bom, &[(1.0, "首行")]);
        assert!(parse("", "", "").is_empty());
        assert!(parse("纯文本\n[t i:1]\n[00:xx]坏时间", "", "").is_empty());
    }

    #[test]
    fn keeps_stable_order_for_duplicate_timestamps() {
        let lines = parse(
            "[00:05.00]后出现\n[00:05.00]先出现\n[00:01.00]开头\n",
            "",
            "",
        );
        assert_lines(&lines, &[(1.0, "开头"), (5.0, "后出现"), (5.0, "先出现")]);
    }

    #[test]
    fn merges_translations_by_timestamp() {
        let lrc = "[00:01.00]你好\n[00:05.50]世界\n";
        let trans = "[00:05.500]World\n[00:01.0]Hello\n[00:09.00]孤儿译文\n";
        let lines = parse(lrc, trans, "");
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].translation.as_deref(), Some("Hello"));
        assert_eq!(lines[1].translation.as_deref(), Some("World"));

        let yrc_only = parse("", "[00:03.50]译文", "[3500,1500](3500,500,0)界");
        assert_eq!(yrc_only[0].translation.as_deref(), Some("译文"));
    }

    #[test]
    fn parses_yrc_alone_with_word_timings() {
        let yrc = "[ti:测试]\n[1000,2000](1000,400,0)你(1400,600,0)好 (live)\n[3500,1500](3500,500,0)世(4000,500,0)界\r\n[9999,1000]\n";
        let lines = parse("", "", yrc);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].time, 1.0);
        assert_eq!(lines[0].text, "你好 (live)");
        let words = lines[0].words.as_ref().expect("words");
        assert_eq!(words.len(), 2);
        assert_eq!((words[0].time, words[0].text.as_str()), (1.0, "你"));
        assert_eq!((words[1].time, words[1].text.as_str()), (1.4, "好 (live)"));
        assert_eq!(lines[1].time, 3.5);
        assert_eq!(lines[1].text, "世界");
        let words = lines[1].words.as_ref().expect("words");
        assert_eq!((words[0].time, words[1].time), (3.5, 4.0));
    }

    #[test]
    fn detects_relative_word_timestamps_without_shifting_absolute_ones() {
        let relative = parse("", "", "[5000,2000](0,500,0)甲(500,500,0)乙");
        assert_eq!(relative.len(), 1);
        assert_eq!(relative[0].text, "甲乙");
        let words = relative[0].words.as_ref().expect("words");
        assert_eq!((words[0].time, words[1].time), (5.0, 5.5));

        let absolute = parse("", "", "[200,1000](200,400,0)早(600,400,0)字");
        let words = absolute[0].words.as_ref().expect("words");
        assert_eq!((words[0].time, words[1].time), (0.2, 0.6));
    }

    #[test]
    fn lrc_lines_keep_text_and_receive_yrc_words() {
        let lrc = "[00:01.00]你好\n[00:03.50]再见\n";
        let trans = "[00:01.00]Hello\n";
        let yrc = "[1000,1000](1000,400,0)你(1400,600,0)好\n[8000,1000](8000,500,0)错位\n";
        let lines = parse(lrc, trans, yrc);
        assert_lines(&lines, &[(1.0, "你好"), (3.5, "再见")]);
        assert_eq!(lines[0].translation.as_deref(), Some("Hello"));
        assert_eq!(lines[0].words.as_ref().expect("words")[1].text, "好");
        assert!(lines[1].translation.is_none());
        assert!(lines[1].words.is_none());
    }

    #[test]
    fn malformed_and_untrusted_input_is_handled_safely() {
        let cases = [
            "",
            "[",
            "[00:",
            "[1,2](",
            "[1,2](1,2",
            "[1,2](1,2,3,4)x",
            "[1,2](999999999999999999999999,0,0)x",
            "\u{feff}[bad]\n[t/i:1]\n[1,]\n[,]\n[]\n",
        ];
        for case in cases {
            let lines = parse(case, case, case);
            assert!(lines
                .iter()
                .all(|line| line.time.is_finite() && !line.text.is_empty()));
        }
        for case in [
            "[00:01.9999]x",
            "[999:99]x",
            "[9007199254740993123456,1000](0,0,0)x",
        ] {
            assert!(parse(case, case, case).is_empty());
        }

        let unicode = parse("[00:01.00]😀 多字节\n", "", "");
        assert_eq!(unicode[0].text, "😀 多字节");
        let unicode_yrc = parse("", "", "[0,1000](0,300,0)😀(300,300,0)好(700)");
        assert_eq!(unicode_yrc[0].text, "😀好(700)");
        let words = unicode_yrc[0].words.as_ref().expect("words");
        assert_eq!(
            (words[0].text.as_str(), words[1].text.as_str()),
            ("😀", "好(700)")
        );
    }

    #[test]
    fn serializes_optional_fields_only_when_present() {
        let lines = parse(
            "[00:01.00]你好",
            "[00:01.00]Hello",
            "[1000,500](1000,200,0)你(1200,300,0)好",
        );
        let json = serde_json::to_value(&lines[0]).unwrap();
        assert_eq!(json["time"].as_f64(), Some(1.0));
        assert_eq!(json["text"].as_str(), Some("你好"));
        assert_eq!(json["translation"].as_str(), Some("Hello"));
        assert_eq!(json["words"][0]["time"].as_f64(), Some(1.0));
        assert_eq!(json["words"][0]["text"].as_str(), Some("你"));
        let decoded: LyricLine = serde_json::from_value(json).unwrap();
        assert_eq!(decoded, lines[0]);

        let plain = parse("[00:02.00]只有文本", "", "");
        let json = serde_json::to_value(&plain[0]).unwrap();
        assert!(json.get("translation").is_none());
        assert!(json.get("words").is_none());
        assert_eq!(json["time"].as_f64(), Some(2.0));
        assert_eq!(json["text"].as_str(), Some("只有文本"));
    }

    fn split(lrc: &str) -> (Vec<LyricLine>, bool) {
        let mut lines = parse(lrc, "", "");
        let crowded = split_crowded(&mut lines);
        (lines, crowded)
    }

    #[test]
    fn splitting_preserves_time_order_with_duplicates_and_overlapping_words() {
        for lrc in [
            "[00:01]甲乙丙丁戊己庚辛 丑寅卯辰巳午未申 天地玄黄宇宙洪荒\n[00:01]同唱\n[00:10]尾声",
            "[00:01]<00:01>甲乙丙丁戊己庚辛 <00:04>丑寅卯辰巳午未申 <00:07>天地玄黄宇宙洪荒\n[00:05]和声",
            "[00:01]<00:01>甲乙丙丁戊己庚辛 <00:07>丑寅卯辰巳午未申 <00:04>天地玄黄宇宙洪荒\n[00:10]尾声",
        ] {
            let (mut lines, _) = split(lrc);
            assert_eq!(lines[0].text, "甲乙丙丁戊己庚辛");
            assert!(lines.windows(2).all(|pair| pair[0].time <= pair[1].time));
            let once = lines.clone();
            split_crowded(&mut lines);
            assert_eq!(lines, once);
        }
    }

    #[test]
    fn crowded_lines_are_split_at_phrases_and_stay_split() {
        let (mut lines, crowded) = split(
            "[00:20.00]雨停以后街灯亮起 我们走过旧的路口 谁还记得那年夏天\n\
             [00:28.00]点一盏灯 海浪慢慢退去 点一盏灯 还有什么值得等待\n\
             [00:36.00]船靠岸时天还没亮 潮水带走所有脚印 灯塔下面只剩我们\n\
             [00:44.00]晚安\n\
             [01:30.00]再见",
        );
        assert!(crowded);
        let texts: Vec<_> = lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "雨停以后街灯亮起",
                "我们走过旧的路口",
                "谁还记得那年夏天",
                "点一盏灯 海浪慢慢退去",
                "点一盏灯 还有什么值得等待",
                "船靠岸时天还没亮",
                "潮水带走所有脚印",
                "灯塔下面只剩我们",
                "晚安",
                "再见"
            ]
            .map(str::to_owned)
            .to_vec()
        );
        assert!(lines.windows(2).all(|pair| pair[0].time < pair[1].time));
        // 按字数估算，原本的行首时间不动。
        assert!((lines[1].time - 22.7).abs() < 0.3, "{}", lines[1].time);
        assert_eq!(lines[3].time, 28.0);
        let once = lines.clone();
        assert!(!split_crowded(&mut lines));
        assert_eq!(lines, once);
    }

    #[test]
    fn splitting_leaves_normal_lyrics_and_word_spaces_alone() {
        for lrc in [
            // 正常长度的行里也有空格。
            "[00:01]失去你 爱恨开始分明\n[00:05]静静听 我黑色的大衣\n[00:09]啊 四周弥漫雾气\n",
            // 英文和韩文的空格只是分词。
            "[00:01]The quick brown fox jumps over the lazy dog and runs away\n[00:05]Nothing in this line should ever be broken into pieces\n[00:09]Because every space here only separates words\n",
            "[00:01]우리는 오늘도 같은 길을 걸어가고 있어요 그대와 함께 영원히 걷고 싶어요\n",
        ] {
            let (lines, crowded) = split(lrc);
            assert!(!crowded);
            assert_eq!(lines, parse(lrc, "", ""));
        }
        // 制作名单、标题行再长也不拆。
        let (lines, _) =
            split("[00:01]和声编写：林见川 / 小岛广播站 / 海盐合唱团 / 晚风乐队 / 南方来信");
        assert_eq!(lines.len(), 1);
        let (lines, _) =
            split("[00:00]灯塔下面 (《海岸线》电影主题曲) - 歌手甲 歌手乙\n[00:09]晚安");
        assert_eq!(lines.len(), 2);
        // 有译文时拆开就对不上译文了。
        let text = "[00:01]雨停以后街灯亮起 我们走过旧的路口 谁还记得那年夏天";
        let mut lines = parse(text, "[00:01]After the rain", "");
        split_crowded(&mut lines);
        assert_eq!(lines.len(), 1);
    }

    #[test]
    fn splitting_uses_real_word_times_when_present() {
        let yrc = "[1000,9000](1000,500,0)雨停以后(2000,500,0)街灯亮起 (4000,500,0)我们走过(5000,500,0)旧的路口 (7000,500,0)谁还(8000,500,0)记得吗";
        let mut lines = parse("", "", yrc);
        split_crowded(&mut lines);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[1].time, 4.0);
        assert_eq!(lines[1].text, "我们走过旧的路口 谁还记得吗");
        let words = |line: &LyricLine| line.words.as_ref().unwrap().len();
        assert_eq!((words(&lines[0]), words(&lines[1])), (2, 4));
        // 一个字的数据跨过了空格，就不在那里断，文字和逐字始终一致。
        let yrc = "[1000,9000](1000,500,0)雨停以后街灯(2000,500,0)亮起 我(4000,500,0)们走过旧的路口 (7000,500,0)谁还记得那年夏天";
        let mut lines = parse("", "", yrc);
        split_crowded(&mut lines);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[1].text, "谁还记得那年夏天");
        for line in &lines {
            let sung: String = line
                .words
                .iter()
                .flatten()
                .map(|w| w.text.as_str())
                .collect();
            assert_eq!(sung.trim_end(), line.text);
        }
    }

    #[test]
    fn enhanced_lrc_tags_become_word_timings() {
        let lines = parse(
            "[00:10.00]<00:10.000>灯<00:10.400>塔<00:10.800> <00:11.000>下<00:11.500>\n[00:12.00]a < b",
            "",
            "",
        );
        assert_lines(&lines, &[(10.0, "灯塔 下"), (12.0, "a < b")]);
        let words = lines[0].words.as_ref().unwrap();
        let words: Vec<_> = words.iter().map(|w| (w.time, w.text.as_str())).collect();
        assert_eq!(words, [(10.0, "灯"), (10.4, "塔 "), (11.0, "下")]);
        assert!(lines[1].words.is_none());
    }

    #[test]
    fn paired_lines_at_the_same_time_are_translations() {
        let lrc: String = (1..=5)
            .map(|at| format!("[00:0{at}.00]line {at}\n[00:0{at}.00]第{at}行\n"))
            .collect();
        let lines = parse(&lrc, "", "");
        assert_eq!(lines.len(), 5);
        assert_eq!(lines[2].text, "line 3");
        assert_eq!(lines[2].translation.as_deref(), Some("第3行"));
    }

    fn pieces(line: &LyricLine) -> Vec<(f64, &str)> {
        let words = line.words.as_ref().expect("words");
        words.iter().map(|w| (w.time, w.text.as_str())).collect()
    }

    #[test]
    fn word_timings_follow_the_phrasing_of_the_line_lyrics() {
        // 逐字这份按停顿加空格，把词拆开，还把两句并成一行；时间、括号和大小写也略有出入。
        let lrc = "[00:10.00]海边的灯塔亮着 没有人说晚安\n[00:15.00]雨停以后 (oh yeah)\n[00:18.00]街灯亮起\n[00:22.00]没有逐字的一句\n";
        let yrc = "[10300,4000](10300,500,0)海边(10800,500,0)的灯 (11300,500,0)塔亮着  (12000,500,0)没有(12500,500,0)人 说(13000,500,0)晚安\n\
                   [14700,5000](14700,500,0)雨停(15200,300,0)以 后(15800,300,0)（Oh (16100,300,0)Yeah） (17900,500,0)街灯(18500,500,0)亮起\n";
        let trans = "[00:15.00]After the rain\n";
        let lines = parse(lrc, trans, yrc);
        assert_lines(
            &lines,
            &[
                (10.3, "海边的灯塔亮着 没有人说晚安"),
                (14.7, "雨停以后 (oh yeah)"),
                (17.9, "街灯亮起"),
                (22.0, "没有逐字的一句"),
            ],
        );
        assert_eq!(
            pieces(&lines[0]),
            [
                (10.3, "海边"),
                (10.8, "的灯"),
                (11.3, "塔亮着 "),
                (12.0, "没有"),
                (12.5, "人说"),
                (13.0, "晚安")
            ]
        );
        assert_eq!(
            pieces(&lines[1]),
            [
                (14.7, "雨停"),
                (15.2, "以后 "),
                (15.8, "(oh "),
                (16.1, "yeah)")
            ]
        );
        assert_eq!(pieces(&lines[2]), [(17.9, "街灯"), (18.5, "亮起")]);
        // 译文按逐行时间对应，不受逐字起点影响。
        assert_eq!(lines[1].translation.as_deref(), Some("After the rain"));
        assert!(lines[3].words.is_none());
    }

    #[test]
    fn word_boundaries_never_split_one_lowercased_character() {
        let lines = parse(
            "[00:01]İstanbul",
            "",
            "[1000,5000](1000,200,0)i(1200,400,0)istanbul",
        );
        assert_lines(&lines, &[(1., "İstanbul")]);
        assert!(lines[0].words.is_none());
    }

    #[test]
    fn truncated_word_lyrics_do_not_replace_the_whole_song() {
        let lrc = "[00:01]甲乙丙丁\n[00:05]戊己庚辛\n[00:09]壬癸子丑\n[00:13]寅卯辰巳";
        let yrc = "[1000,1000](1000,500,0)甲乙(1500,500,0)丙";
        assert_eq!(parse(lrc, "", yrc), parse(lrc, "", ""));
    }

    #[test]
    fn merged_words_check_each_line_and_never_borrow_the_next_word() {
        let lines = parse(
            "[00:01]甲乙\n[00:20]丙丁",
            "",
            "[1000,4000](1000,500,0)甲(1500,500,0)乙(2000,500,0)丙(2500,500,0)丁",
        );
        assert_eq!(lines[1].time, 20.);
        assert!(lines[1].words.is_none());
        assert_eq!(pieces(&lines[0]), [(1., "甲"), (1.5, "乙")]);
        let lines = parse(
            "[00:01]甲乙\n[00:03]丙丁\n[00:05]戊己庚",
            "",
            "[1000,6000](1000,500,0)甲(1500,2000,0)乙丙(3500,1500,0)丁(5000,400,0)戊(5400,400,0)己(5800,400,0)庚",
        );
        assert!(lines[1].words.is_none());
        assert_eq!(pieces(&lines[2]), [(5., "戊"), (5.4, "己"), (5.8, "庚")]);
    }

    #[test]
    fn mismatched_word_lyrics_keep_their_own_lines_unless_there_is_a_translation() {
        let lrc = "[00:10.00]完全不同的一句\n[00:20.00]另一个版本的歌词\n";
        let yrc =
            "[1000,900](1000,400,0)灯塔(1400,400,0)下\n[3000,900](3000,400,0)街灯(3400,400,0)亮\n";
        let lines = parse(lrc, "", yrc);
        assert_lines(&lines, &[(1.0, "灯塔下"), (3.0, "街灯亮")]);
        assert!(lines.iter().all(|line| line.words.is_some()));
        let lines = parse(lrc, "[00:10.00]A line\n", yrc);
        assert_lines(
            &lines,
            &[(10.0, "完全不同的一句"), (20.0, "另一个版本的歌词")],
        );
    }

    #[test]
    fn repeated_spaces_collapse_everywhere() {
        let lines = parse("[00:01.00]你好\u{3000}  世界 ", "", "");
        assert_eq!(lines[0].text, "你好 世界");
        let lines = parse(
            "",
            "",
            "[1000,900](1000,300,0) 你好 (1300,300,0) (1600,300,0)  世界 ",
        );
        assert_eq!(lines[0].text, "你好 世界");
        assert_eq!(pieces(&lines[0]), [(1.0, "你好 "), (1.6, "世界")]);
    }
}
