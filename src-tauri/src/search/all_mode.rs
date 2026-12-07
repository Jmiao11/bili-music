use super::{duration_score, fold_math_latin, keyword_containment, RawSearchVideo, SearchVideo};

#[derive(Clone, Copy)]
enum Format {
    Loop,
    Collection,
    Teach,
    Piano,
    Guitar,
    Cover,
    Female,
    Live,
    Instrumental,
    Backing,
    Quality,
}

const FORMATS: &[(Format, &[&str])] = &[
    (
        Format::Loop,
        &["单曲循环", "循环歌曲", "循环单曲", "循环", "一小时"],
    ),
    (
        Format::Collection,
        &["歌曲合集", "合集", "串烧", "精选", "歌单"],
    ),
    (
        Format::Teach,
        &["教程", "教学", "乐评", "解说", "解析", "讲解"],
    ),
    (Format::Piano, &["钢琴版", "钢琴"]),
    (Format::Guitar, &["吉他"]),
    (Format::Cover, &["女声翻唱", "翻唱"]),
    (Format::Female, &["女声"]),
    (Format::Live, &["现场"]),
    (Format::Instrumental, &["纯音乐"]),
    (Format::Backing, &["伴奏"]),
    (Format::Quality, &["无损"]),
];

const COMPATIBILITY: &[(char, &str)] = &[
    ('\u{a0}', " "),
    ('˙', " \u{307}"),
    ('ᵔ', "ᴖ"),
    ('ᵕ', "ᴗ"),
    ('…', "..."),
    ('⁾', ")"),
    ('Ⅱ', "ii"),
    ('｡', "。"),
    ('･', "・"),
    ('ﾉ', "ノ"),
    ('🈶', "有"),
];

// The scorer needs the compatibility forms used in search metadata and its format markers.
fn flat(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for character in text.chars() {
        if let Some((_, value)) = COMPATIBILITY.iter().find(|(from, _)| *from == character) {
            result.push_str(value);
        } else if ('①'..='⑳').contains(&character) {
            result.push_str(&(character as u32 - '①' as u32 + 1).to_string());
        } else {
            result.extend(fold_math_latin(super::search_to_halfwidth(character)).to_lowercase());
        }
    }
    result
}

fn alphanumeric(text: &str) -> String {
    text.chars().filter(|ch| ch.is_alphanumeric()).collect()
}

fn has(text: &str, literals: &[&str]) -> bool {
    literals.iter().any(|literal| text.contains(literal))
}

fn word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn word_at(text: &str, index: usize, word: &str) -> Option<usize> {
    let rest = text[index..].strip_prefix(word)?;
    (!text[..index].chars().next_back().is_some_and(word_char)
        && !rest.chars().next().is_some_and(word_char))
    .then_some(word.len())
}

fn word(text: &str, needle: &str) -> bool {
    text.match_indices(needle)
        .any(|(index, _)| word_at(text, index, needle).is_some())
}

fn joined_prefix(text: &str, left: &str, unit: &str) -> Option<usize> {
    let rest = text.strip_prefix(left)?.trim_start();
    rest.starts_with(unit)
        .then_some(text.len() - rest.len() + unit.len())
}

fn numbered_prefix(text: &str, unit: &str) -> Option<usize> {
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    (digits != 0)
        .then(|| joined_prefix(text, &text[..digits], unit))
        .flatten()
}

fn counted(text: &str, unit: &str) -> bool {
    text.char_indices()
        .any(|(index, _)| numbered_prefix(&text[index..], unit).is_some())
}

fn quality_at(text: &str) -> Option<usize> {
    let after = text
        .strip_prefix("hi")?
        .trim_start_matches(|ch: char| ch.is_whitespace() || matches!(ch, '-' | '‐' | '–'));
    after
        .starts_with("res")
        .then_some(text.len() - after.len() + 3)
}

fn query_marker(format: Format, text: &str, index: usize, literals: &[&str]) -> Option<usize> {
    let rest = &text[index..];
    literals
        .iter()
        .find(|literal| rest.starts_with(**literal))
        .map(|literal| literal.len())
        .or_else(|| match format {
            Format::Loop => numbered_prefix(rest, "小时"),
            Format::Collection => {
                word_at(text, index, "playlist").or_else(|| joined_prefix(rest, "多", "p"))
            }
            Format::Cover => word_at(text, index, "cover"),
            Format::Live => word_at(text, index, "live"),
            Format::Quality => quality_at(rest),
            _ => None,
        })
}

fn strip_marker(format: Format, text: &str, literals: &[&str]) -> String {
    let mut remaining = String::with_capacity(text.len());
    let mut position = 0;
    for (index, ch) in text.char_indices() {
        if index < position {
            continue;
        }
        if let Some(len) = query_marker(format, text, index, literals) {
            remaining.push(' ');
            position = index + len;
        } else {
            remaining.push(ch);
        }
    }
    remaining
}

fn starts_within(text: &str, limit: usize, predicate: impl Fn(&str) -> bool) -> bool {
    text.char_indices()
        .take(limit + 1)
        .take_while(|&(_, ch)| ch != '\n')
        .any(|(index, _)| predicate(&text[index..]))
}

fn after_within(text: &str, first: &str, limit: usize, second: impl Fn(&str) -> bool) -> bool {
    text.match_indices(first)
        .any(|(index, _)| starts_within(&text[index + first.len()..], limit, &second))
}

fn teach(text: &str) -> bool {
    has(
        text,
        &[
            "教学",
            "教程",
            "保姆级",
            "教会",
            "一节课",
            "怎么学",
            "如何弹",
            "带练",
            "讲解",
            "学不会",
            "学唱",
            "和声分析",
            "曲式分析",
            "乐评",
            "锐评",
            "音高测量",
            "逐帧拆解",
            "编曲解析",
        ],
    ) || text.match_indices("零基础").any(|(i, key)| {
        ["也能", "入门", "学", "自学"]
            .iter()
            .any(|suffix| text[i + key.len()..].starts_with(suffix))
    }) || text.lines().any(|line| {
        ["原速", "指法"].iter().any(|key| {
            line.split_once(key)
                .is_some_and(|(_, rest)| rest.contains("慢速"))
        })
    })
}

fn nonmusic(text: &str) -> bool {
    has(
        text,
        &[
            "酥饼",
            "游戏解说",
            "统计截止",
            "粉红噪音",
            "纯环境音",
            "无音乐",
            "治疗音乐",
            "风扇白噪音",
            "吹风机白噪音",
            "白噪音/环境音",
            "八卦",
            "萌新回忆录",
        ],
    ) || text.lines().any(|line| {
        line.split_once("盘点")
            .is_some_and(|(_, rest)| has(rest, &["播放量", "观看次数"]))
    })
}

fn format_matches(format: Format, text: &str) -> bool {
    match format {
        Format::Loop => {
            has(
                text,
                &[
                    "单曲循环",
                    "循环歌曲",
                    "循环单曲",
                    "循环歌单",
                    "循环版",
                    "无缝循环",
                    "单循",
                    "one hour",
                    "一小时",
                    "一个小时",
                ],
            ) || word(text, "loop")
                || counted(text, "小时")
        }
        Format::Collection => {
            has(
                text,
                &["合集", "精选", "串烧", "歌单", "playlist", "多首", "专辑"],
            ) || counted(text, "首")
                || text.char_indices().any(|(i, _)| {
                    let tail = &text[i..];
                    joined_prefix(tail, "多", "p").is_some()
                        || joined_prefix(tail, "分", "p").is_some()
                        || tail
                            .strip_prefix("全")
                            .is_some_and(|rest| numbered_prefix(rest.trim_start(), "p").is_some())
                })
        }
        Format::Teach => teach(text) || has(text, &["解说", "测评", "分析"]),
        Format::Piano => has(text, &["钢琴", "piano", "键盘"]),
        Format::Guitar => has(text, &["吉他", "指弹"]) || word(text, "guitar"),
        Format::Cover => has(text, &["翻唱", "弹唱", "歌切", "女声版"]) || word(text, "cover"),
        Format::Female => has(text, &["女声", "女版", "甜美女音"]),
        Format::Live => {
            has(
                text,
                &[
                    "现场",
                    "音乐会",
                    "演唱会",
                    "饭拍",
                    "录屏",
                    "官摄",
                    "直拍",
                    "舞台",
                    "晚会",
                    "十佳",
                ],
            ) || word(text, "live")
        }
        Format::Instrumental => {
            has(
                text,
                &["纯音乐", "纯音", "轻音乐", "钢琴曲", "器乐", "instrumental"],
            ) || word(text, "bgm")
        }
        Format::Backing => {
            has(text, &["伴奏", "和声", "karaoke", "卡拉ok"])
                || word(text, "mmo")
                || word(text, "mm0")
        }
        Format::Quality => {
            has(text, &["无损", "高解析"])
                || word(text, "flac")
                || text
                    .match_indices("hi")
                    .any(|(i, _)| quality_at(&text[i..]).is_some())
                || text
                    .match_indices("24")
                    .any(|(i, _)| joined_prefix(&text[i..], "24", "bit").is_some())
        }
    }
}

fn single_character_phrase(display: &str, core: &str) -> bool {
    display.match_indices(core).any(|(i, _)| {
        let before = &display[..i];
        let after = &display[i + core.len()..];
        let delimited = before
            .chars()
            .next_back()
            .is_some_and(|ch| "《「『【[(".contains(ch) || ch.is_whitespace())
            && after
                .chars()
                .next()
                .is_some_and(|ch| "》」』】])".contains(ch) || ch.is_whitespace());
        let beginning = before.is_empty() || before.trim_end().ends_with(['-', '–', '—']);
        let after = after.trim_start();
        delimited
            || (beginning
                && (after.is_empty()
                    || after.starts_with("mv")
                    || after.starts_with(['【', '[', '('])))
    })
}

fn loop_conflicts(display: &str) -> bool {
    let loop_starts = |tail: &str| tail.starts_with("循环") || tail.starts_with("loop");
    ["合集", "串烧", "专辑"]
        .into_iter()
        .any(|p| after_within(display, p, 15, loop_starts))
        || display.char_indices().any(|(i, _)| {
            numbered_prefix(&display[i..], "首")
                .is_some_and(|len| starts_within(&display[i + len..], 15, loop_starts))
        })
        || ["循环", "loop"]
            .into_iter()
            .any(|p| after_within(display, p, 10, |tail| numbered_prefix(tail, "首").is_some()))
}

fn first_chars(value: &str, count: usize) -> &str {
    &value[..value
        .char_indices()
        .nth(count)
        .map_or(value.len(), |(i, _)| i)]
}

// The frozen Python scorer uses compensated summation before the stable sort.
fn sum_scores(values: impl IntoIterator<Item = f64>) -> f64 {
    let mut sum = 0.0_f64;
    let mut error = 0.0;
    for value in values {
        let next = sum + value;
        error += if sum.abs() >= value.abs() {
            (sum - next) + value
        } else {
            (value - next) + sum
        };
        sum = next;
    }
    sum + error
}

fn format_score(
    format: Format,
    query: &str,
    title: &str,
    tag: &str,
    desc: &str,
    seconds: u64,
    typeid: Option<u64>,
) -> f64 {
    let mut hit = if format_matches(format, title) {
        1.0
    } else if format_matches(format, tag) {
        0.65
    } else if format_matches(format, first_chars(desc, 200)) {
        0.35
    } else {
        0.0_f64
    };
    if matches!(format, Format::Live) && typeid == Some(29) {
        hit = hit.max(0.65);
    }
    if matches!(format, Format::Cover | Format::Female) && typeid == Some(31) {
        hit = hit.max(0.25);
    }
    if matches!(format, Format::Loop) {
        hit *= (seconds as f64 / 900.0).min(1.0);
        if loop_conflicts(title) {
            hit = 0.0;
        }
        if (query.contains("一小时")
            || query
                .match_indices('1')
                .any(|(i, _)| joined_prefix(&query[i..], "1", "小时").is_some()))
            && !(3000..=4300).contains(&seconds)
        {
            hit *= 0.35;
        }
    }
    if matches!(format, Format::Collection)
        && seconds < 420
        && !counted(title, "首")
        && !title.char_indices().any(|(i, _)| {
            joined_prefix(&title[i..], "多", "p").is_some()
                || joined_prefix(&title[i..], "分", "p").is_some()
        })
    {
        hit *= 0.35;
    }
    hit
}

pub(super) fn rank(keyword: &str, raw: Vec<RawSearchVideo>) -> Vec<SearchVideo> {
    let entries: Vec<_> = raw
        .into_iter()
        .filter_map(|mut item| {
            let tag = item.tag.take();
            let description = item.description.take();
            let typeid = item.typeid;
            SearchVideo::from_raw(item).map(|video| (video, tag, description, typeid))
        })
        .collect();
    #[cfg(debug_assertions)]
    eprintln!("[search-diag] filtered result count={}", entries.len());
    let query = flat(keyword);
    let flags: Vec<_> = FORMATS
        .iter()
        .filter_map(|&(format, literals)| {
            query
                .char_indices()
                .any(|(i, _)| query_marker(format, &query, i, literals).is_some())
                .then_some(format)
        })
        .collect();
    let mut core_text = query.clone();
    for &(format, literals) in FORMATS {
        core_text = strip_marker(format, &core_text, literals);
    }
    let mut terms: Vec<_> = core_text
        .split_whitespace()
        .map(alphanumeric)
        .filter(|term| !term.is_empty())
        .collect();
    if terms.is_empty() {
        terms.push(alphanumeric(&query));
    }
    let core = terms.concat();
    let long = flags
        .iter()
        .any(|f| matches!(f, Format::Collection | Format::Loop | Format::Instrumental));
    let teaching = flags.iter().any(|f| matches!(f, Format::Teach));
    let live = flags.iter().any(|f| matches!(f, Format::Live));
    let cover = flags.iter().any(|f| matches!(f, Format::Cover));
    let total = entries.len() as f64;
    let mut scored: Vec<_> = entries
        .into_iter()
        .enumerate()
        .map(|(index, (video, tag, description, typeid))| {
            let display = flat(&video.title);
            let title = alphanumeric(&display);
            let tag = flat(tag.as_deref().unwrap_or_default());
            let desc = flat(description.as_deref().unwrap_or_default());
            let metadata = alphanumeric(&tag) + &alphanumeric(&desc);
            let term_hit = terms
                .iter()
                .filter(|term| title.contains(term.as_str()))
                .count() as f64
                / terms.len() as f64;
            let title_strength = if core.chars().count() == 1 {
                f64::from(single_character_phrase(&display, &core))
            } else {
                term_hit
            };
            let modifier = if flags.is_empty() {
                0.0
            } else {
                sum_scores(flags.iter().map(|f| {
                    format_score(
                        *f,
                        &query,
                        &display,
                        &tag,
                        &desc,
                        video.duration_seconds,
                        typeid,
                    )
                })) / flags.len() as f64
            };
            let features = [
                keyword_containment(&core, &title),
                title_strength,
                duration_score(video.duration_seconds, long),
                1.0 - index as f64 / total,
                modifier,
                -f64::from(term_hit < 0.6 && terms.iter().any(|term| metadata.contains(term))),
                -f64::from(teach(&display) && !teaching),
                -f64::from(nonmusic(&display)),
                f64::from((live && typeid == Some(29)) || (cover && typeid == Some(31))),
            ];
            let weights = [0.55, 0.15, 0.20, 0.10, 0.25, 0.10, 0.12, 0.08, 0.05];
            let score = sum_scores(
                features
                    .into_iter()
                    .zip(weights)
                    .map(|(feature, weight)| feature * weight),
            );
            (score, video)
        })
        .collect();
    scored.sort_by(|left, right| right.0.total_cmp(&left.0));
    scored.into_iter().map(|(_, video)| video).collect()
}
