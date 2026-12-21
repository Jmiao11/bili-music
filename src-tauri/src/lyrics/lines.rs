use serde::{Deserialize, Serialize};

const MATCH_EPSILON_SECS: f64 = 0.05;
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
}

struct YrcLine {
    start_ms: u64,
    text: String,
    words: Option<Vec<LyricWord>>,
}

pub(super) fn parse(lrc: &str, trans: &str, yrc: &str) -> Vec<LyricLine> {
    let lrc_lines = parse_lrc(lrc);
    let translations = parse_lrc(trans);
    let yrc_lines = parse_yrc(yrc);

    let mut lines: Vec<LyricLine> = if lrc_lines.is_empty() {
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
        let yrc_times: Vec<f64> = yrc_lines
            .iter()
            .map(|line| line.start_ms as f64 / 1000.0)
            .collect();
        lrc_lines
            .into_iter()
            .map(|line| LyricLine {
                time: line.time,
                text: line.text,
                translation: None,
                words: nearest_time(&yrc_times, line.time, MATCH_EPSILON_SECS)
                    .and_then(|index| yrc_lines[index].words.clone()),
            })
            .collect()
    };

    if !translations.is_empty() {
        let trans_times: Vec<f64> = translations.iter().map(|line| line.time).collect();
        for line in &mut lines {
            if let Some(index) = nearest_time(&trans_times, line.time, MATCH_EPSILON_SECS) {
                line.translation = Some(translations[index].text.clone());
            }
        }
    }
    lines
}

fn parse_lrc(input: &str) -> Vec<TimedText> {
    let mut parsed = Vec::new();
    for raw_line in input.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let timestamps = lrc_timestamps(line);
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
        let label = js_trim(&label);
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
                text: label.to_owned(),
            });
        }
    }
    parsed.sort_by(|left, right| left.time.total_cmp(&right.time));
    parsed
}

// Mirrors the legacy frontend timestamp pattern: [mm:ss], [mm:ss.ms], [mm:ss:cc].
fn lrc_timestamps(line: &str) -> Vec<(usize, usize, f64)> {
    let bytes = line.as_bytes();
    let mut matches = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'[' {
            if let Some((end, time)) = parse_lrc_timestamp(bytes, index) {
                matches.push((index, end, time));
                index = end;
                continue;
            }
        }
        index += 1;
    }
    matches
}

fn parse_lrc_timestamp(bytes: &[u8], start: usize) -> Option<(usize, f64)> {
    if bytes.get(start).copied() != Some(b'[') {
        return None;
    }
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
    if bytes.get(index).copied() != Some(b']') {
        return None;
    }
    let time = minutes as f64 * 60.0 + seconds as f64 + fraction;
    Some((index + 1, time))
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
        let body_text = js_trim(&body_text);
        if body_text.is_empty() {
            continue;
        }
        lines.push(YrcLine {
            start_ms,
            text: body_text.to_owned(),
            words,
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
}
