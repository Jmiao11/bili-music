use super::{
    classify_search_content, duration_score, fold_math_latin, keyword_containment, ContentType,
    RawSearchVideo, SearchVideo,
};
use crate::lyrics::normalize_song;

#[derive(Clone, Copy, PartialEq)]
enum Format {
    Loop,
    Collection,
    Teach,
    Sheet,
    Piano,
    Guitar,
    Cover,
    Female,
    Live,
    Instrumental,
    Backing,
    Quality,
}

const SHEET: &[&str] = &[
    "tab谱",
    "tab譜",
    "贝斯谱",
    "笛谱",
    "附谱",
    "动态谱",
    "谱面",
    "旋律谱",
    "鼓谱",
    "总谱",
    "简谱",
    "曲谱",
    "吉他谱",
    "五线谱",
    "六线谱",
    "乐谱",
    "扒谱",
    "指弹谱",
    "管谱",
    "琴谱",
];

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
    (Format::Sheet, SHEET),
    (Format::Piano, &["钢琴版", "钢琴"]),
    (Format::Guitar, &["吉他"]),
    (Format::Cover, &["女声翻唱", "翻唱", "翻弹", "弹唱"]),
    (Format::Female, &["女声"]),
    (Format::Live, &["现场版", "现场", "演唱会", "音乐会"]),
    (Format::Instrumental, &["纯音乐"]),
    (Format::Backing, &["伴奏版", "伴奏"]),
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
    ch.is_ascii_alphanumeric() || ch == '_'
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

// 只豁免落在曲名中的那一次命中，曲名之外的教学、曲谱和 Reaction 仍单独判断。
fn song_use(text: &str, i: usize, marker: &str) -> bool {
    let left = text[..i].trim_end();
    let right = text[i + marker.len()..].trim_start();
    let quoted = left.ends_with(['《', '「', '『']) && right.starts_with(['》', '」', '』']);
    let separator = ['-', '–', '—'];
    if marker == "reaction" {
        if word_at(text, i, marker).is_none() {
            return true;
        }
        // 英文多词曲名允许以 Reaction 结尾，单独的标签或 MV Reaction 仍过滤。
        let prefix = left
            .rsplit(['-', '–', '—', '《', '「', '『'])
            .next()
            .unwrap()
            .trim();
        return quoted
            || (!prefix.is_empty()
                && prefix.chars().all(|c| c.is_ascii_alphabetic() || c == ' ')
                && !has(prefix, &["first time", "music video"])
                && !word(prefix, "mv")
                && !left.contains("reaction")
                && (right.starts_with(separator)
                    || right.starts_with(['》', '」', '』'])
                    || (left.contains(separator)
                        && (right.is_empty() || right.starts_with("(official")))));
    }
    if marker == "教会"
        && right
            .strip_prefix('我')
            .is_some_and(|rest| !rest.starts_with(['弹', '唱', '学']))
    {
        return true;
    }
    quoted
        || (left.is_empty() || left.ends_with(separator))
            && (right.is_empty()
                || right.starts_with(separator)
                || right.starts_with("完整版")
                || (marker == "学不会"
                    && matches!(right, "现场" | "翻唱" | "伴奏" | "演唱" | "mv" | "官方mv")))
}

pub(super) fn negative_marker(text: &str, query: &str, markers: &[&str]) -> bool {
    markers.iter().any(|&marker| {
        text.match_indices(marker).any(|(i, _)| {
            // 同名歌曲后面还可能另加一次 Reaction 标签。
            if query.contains(marker)
                && text.matches(marker).count() <= query.matches(marker).count()
            {
                return false;
            }
            match marker {
                "解析" => !text[..i].ends_with('高'),
                "学不会" | "教会" | "教你" | "八卦" | "采访" | "开箱" | "reaction" => {
                    !song_use(text, i, marker)
                }
                _ => true,
            }
        })
    })
}

fn teach(text: &str, query: &str) -> bool {
    negative_marker(text, query, super::NEGATIVE_TITLE_WORDS)
        || negative_marker(
            text,
            query,
            &[
                "零基础也能",
                "零基础学",
                "零基础自学",
                "乐理课",
                "怎么学",
                "教你",
                "如何弹",
                "带练",
                "学不会",
                "学唱",
                "和声分析",
                "曲式分析",
                "锐评",
                "音高测量",
                "音高完整测量",
                "逐帧拆解",
            ],
        )
        || text.lines().any(|line| {
            ["原速", "指法"].iter().any(|key| {
                line.split_once(key)
                    .is_some_and(|(_, rest)| rest.contains("慢速"))
                    && !(query.contains(key) && query.contains("慢速"))
            })
        })
}

fn nonmusic(text: &str, query: &str) -> bool {
    negative_marker(
        text,
        query,
        &[
            "酥饼",
            "reaction",
            "听后感",
            "热度排行",
            "前瞻",
            "乐器测评",
            "歌曲盘点",
            "采访",
            "幕后花絮",
            "游戏实况",
            "游戏攻略",
            "游戏流程",
            "拍摄花絮",
            "通关攻略",
            "剧情分析",
            "剧情向剪辑",
            "抽卡记录",
            "开箱",
            "搞笑配音",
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
        line.split_once("盘点").is_some_and(|(_, rest)| {
            ["播放量", "观看次数"].iter().any(|word| {
                rest.contains(word) && !(query.contains("盘点") && query.contains(word))
            })
        })
    })
}

pub(crate) fn unsuitable_title(title: &str) -> bool {
    let text = title.to_ascii_lowercase();
    teach(&text, "") || nonmusic(&text, "") || has(&text, SHEET)
}

pub(crate) fn music_division(id: u64) -> bool {
    matches!(id, 28 | 29 | 30 | 31 | 59 | 130 | 193 | 265 | 266 | 267)
}

pub(crate) fn music_title(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    has(
        &text,
        &[
            "游戏音乐",
            "动漫音乐",
            "原声",
            "印象曲",
            "ep合集",
            "原曲",
            "伴奏",
            "主题曲",
            "片头曲",
            "片尾曲",
            "插曲",
            "配乐",
            "音乐视频",
            "歌词",
            "翻唱",
            "演奏",
            "纯音乐",
            "原创曲",
            "vocaloid",
            "soundtrack",
        ],
    ) || text
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .any(|word| {
            matches!(
                word,
                "ep" | "ost" | "bgm" | "mv" | "mad" | "amv" | "op" | "ed" | "cover" | "lyrics"
            )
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
        Format::Teach => teach(text, "") || has(text, &["测评", "分析"]),
        Format::Sheet => has(text, SHEET),
        Format::Piano => has(text, &["钢琴", "piano", "键盘"]),
        Format::Guitar => has(text, &["吉他", "指弹"]) || word(text, "guitar"),
        Format::Cover => {
            has(
                text,
                &["翻唱", "翻弹", "弹唱", "歌切", "女声版", "歌ってみた"],
            ) || word(text, "cover")
        }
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
            (!text.contains("无伴奏") && has(text, &["伴奏", "karaoke", "卡拉ok"]))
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

pub(super) fn single_character_phrase(display: &str, core: &str) -> bool {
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
        let beginning =
            before.is_empty() || before.trim_end().ends_with(['-', '–', '—', '】', ']']);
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

pub(super) struct Intent<'a> {
    query: &'a str,
    flags: Vec<Format>,
    prefer_original: bool,
}

impl<'a> Intent<'a> {
    pub(super) fn new(query: &'a str) -> Self {
        let flags: Vec<_> = FORMATS
            .iter()
            .filter_map(|&(format, literals)| {
                query
                    .char_indices()
                    .any(|(i, _)| query_marker(format, query, i, literals).is_some())
                    .then_some(format)
            })
            .collect();
        let prefer_original = flags.iter().all(|f| matches!(f, Format::Quality))
            && !crate::lyrics::alternate_recording(query);
        Self {
            query,
            flags,
            prefer_original,
        }
    }

    pub(super) fn penalty(&self, title: &str, id: Option<u64>, division: &str) -> f64 {
        if nonmusic(title, self.query)
            || (!self.flags.contains(&Format::Sheet)
                && !self.flags.contains(&Format::Teach)
                && (has(title, SHEET) || teach(title, self.query)))
        {
            return 0.35;
        }
        // 有明确版本时让标题证据优先，分区可能标错。
        if self.flags.is_empty() {
            if matches!(id, Some(243 | 244)) || matches!(division, "音乐教学" | "乐评盘点")
            {
                return 0.18;
            }
            if id.is_some_and(|id| !music_division(id) && id != 24) && !music_title(title) {
                return 0.13;
            }
        }
        if self.prefer_original {
            if crate::lyrics::alternate_recording(title)
                || negative_marker(
                    title,
                    self.query,
                    &[
                        "弹唱",
                        "指弹",
                        "女声版",
                        "男声版",
                        "饭拍",
                        "改编版",
                        "纯音乐版",
                        "串烧",
                    ],
                )
            {
                return 0.10;
            }
            if matches!(id, Some(29 | 31 | 59)) {
                return 0.06;
            }
        }
        0.0
    }
}

struct Artist {
    name: String,
    songs: Vec<String>,
    counts: [usize; 3],
}

impl Artist {
    fn detect<'a>(core: &str, videos: impl Iterator<Item = &'a SearchVideo>) -> Option<Self> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Seed {
            artists: Vec<String>,
            aliases: std::collections::HashMap<String, String>,
            artist_songs: std::collections::HashMap<usize, Vec<String>>,
        }
        static SEED: std::sync::LazyLock<Seed> = std::sync::LazyLock::new(|| {
            let mut seed: Seed =
                serde_json::from_str(include_str!("../lyrics/musicLexiconSeed.json"))
                    .expect("bundled artist lexicon");
            for name in &mut seed.artists {
                *name = normalize_song(name);
            }
            seed
        });

        if core.chars().count() < 2 {
            return None;
        }
        let name = normalize_song(SEED.aliases.get(core).map_or(core, String::as_str));
        let index = SEED.artists.iter().position(|s| *s == name);
        let mut titles = std::collections::HashSet::new();
        let mut same = 0;
        for video in videos.filter(|v| super::SINGLE_SECONDS.contains(&v.duration_seconds)) {
            if let Some((before, rest)) = video.title.split_once('《') {
                if let Some((song, after)) = rest.split_once('》') {
                    let song = normalize_song(song);
                    if song.contains(&name) {
                        same += 1;
                    } else if !song.is_empty()
                        && (normalize_song(before).ends_with(&name)
                            || normalize_song(after).starts_with(&name))
                    {
                        titles.insert(song);
                    }
                }
            } else if let Some((left, right)) = video.title.split_once(" - ") {
                if normalize_song(left) == name {
                    titles.insert(normalize_song(right));
                }
            }
        }
        // 同名曲占主导时仍按歌名排；词表外的名字需有多首不同的署名作品。
        if (same >= 2 && same >= titles.len()) || (index.is_none() && titles.len() < 3) {
            return None;
        }
        let songs = index
            .and_then(|i| SEED.artist_songs.get(&i))
            .into_iter()
            .flatten()
            .map(|s| normalize_song(s))
            .collect();
        Some(Self {
            name,
            songs,
            counts: [0; 3],
        })
    }

    fn adjustment(
        &mut self,
        display: &str,
        title: &str,
        kind: ContentType,
        id: Option<u64>,
        penalty: f64,
    ) -> f64 {
        if penalty > 0.10
            || id == Some(31)
            || format_matches(Format::Cover, display)
            || format_matches(Format::Backing, display)
        {
            return -penalty;
        }
        let stage = id == Some(29) || format_matches(Format::Live, display);
        let single = kind == ContentType::Single;
        let representative = single && self.songs.iter().any(|song| title.contains(song));
        let strong = if single {
            representative
                || display.contains('《')
                || music_title(display)
                || id == Some(193)
                || display.contains(" - ")
                || format_matches(Format::Quality, display)
        } else {
            kind == ContentType::Collection
                || (stage && format_matches(Format::Collection, display))
        };
        if !strong || (penalty > 0.0 && !stage) {
            return -penalty - 0.08;
        }
        // 按平台顺序对现场、单曲、合集分别递减加分，不给任何类型硬留名额。
        let category = if stage && (single || self.counts[0] <= self.counts[2]) {
            0
        } else if single {
            1
        } else {
            2
        };
        self.counts[category] += 1;
        0.16 / self.counts[category] as f64 + f64::from(representative) * 0.08
    }
}

pub(super) fn rank(keyword: &str, raw: Vec<RawSearchVideo>, mix_artists: bool) -> Vec<SearchVideo> {
    let entries: Vec<_> = raw
        .into_iter()
        .filter_map(|mut item| {
            let tag = item.tag.take();
            let description = item.description.take();
            let typeid = item.typeid;
            let division = item.typename.take().unwrap_or_default();
            SearchVideo::from_raw(item).map(|video| (video, tag, description, typeid, division))
        })
        .collect();
    #[cfg(debug_assertions)]
    eprintln!("[search-diag] filtered result count={}", entries.len());
    let query = flat(keyword);
    let intent = Intent::new(&query);
    let flags = &intent.flags;
    let mut core_text = query.clone();
    for &(format, literals) in FORMATS {
        if flags.contains(&format) {
            core_text = strip_marker(format, &core_text, literals);
        }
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
    let live = flags.contains(&Format::Live);
    let cover = flags.contains(&Format::Cover);
    let mut artist = if mix_artists && flags.is_empty() {
        Artist::detect(&core, entries.iter().map(|entry| &entry.0))
    } else {
        None
    };
    let (duration, position) = if artist.is_some() {
        (0.10, 0.20)
    } else {
        (0.20, 0.10)
    };
    let total = entries.len() as f64;
    let mut scored: Vec<_> = entries
        .into_iter()
        .enumerate()
        .map(|(index, (video, tag, description, typeid, division))| {
            let display = flat(&video.title);
            let title = if artist.is_some() {
                normalize_song(&display)
            } else {
                alphanumeric(&display)
            };
            let description = description.as_deref().unwrap_or_default();
            let term_hit = if artist.as_ref().is_some_and(|a| title.contains(&a.name)) {
                1.0
            } else {
                terms
                    .iter()
                    .filter(|term| title.contains(term.as_str()))
                    .count() as f64
                    / terms.len() as f64
            };
            let penalty = intent.penalty(&display, typeid, &division);
            let adjustment = match &mut artist {
                Some(a) if term_hit == 1.0 => {
                    let kind = classify_search_content(
                        &video,
                        description,
                        tag.as_deref().unwrap_or_default(),
                        typeid,
                        &division,
                    );
                    a.adjustment(&display, &title, kind, typeid, penalty)
                }
                _ => -penalty,
            };
            // 普通歌曲标题命中且没指定版本时，不必再扫描标签和整段歌词。
            let tag = if term_hit < 0.6 || !flags.is_empty() {
                flat(tag.as_deref().unwrap_or_default())
            } else {
                String::new()
            };
            let desc = if term_hit < 0.6 {
                flat(description)
            } else if flags.is_empty() {
                String::new()
            } else {
                flat(first_chars(description, 200))
            };
            let metadata_only = term_hit < 0.6 && {
                let metadata = alphanumeric(&tag) + &alphanumeric(&desc);
                terms.iter().any(|term| metadata.contains(term))
            };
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
            // 歌名和歌手可以前后互换，完整命中的词项不因拼接处缺一个二元组扣分。
            let containment = if (terms.len() > 1 || artist.is_some()) && term_hit == 1.0 {
                1.0
            } else {
                keyword_containment(&core, &title)
            };
            let features = [
                containment,
                title_strength,
                duration_score(video.duration_seconds, long),
                1.0 - index as f64 / total,
                modifier,
                -f64::from(metadata_only),
                adjustment,
                f64::from((live && typeid == Some(29)) || (cover && typeid == Some(31))),
            ];
            let weights = [0.55, 0.15, duration, position, 0.25, 0.10, 1.0, 0.05];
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
