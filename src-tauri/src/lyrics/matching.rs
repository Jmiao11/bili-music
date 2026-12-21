// Adapted from licpp/BiliMusic-Desktop ed51a63c (songIdentity.ts, musicLexicon.ts,
// song-recognition, automatic-lyrics and lyric-query tests). See BILIMUSIC-DESKTOP-LICENSE.
use super::SongSearchResponse;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seed {
    artists: Vec<String>,
    aliases: HashMap<String, String>,
    hot_songs: HashMap<String, String>,
    artist_songs: HashMap<usize, Vec<String>>,
}

struct Lexicon {
    artists: HashMap<String, String>,
    songs: HashMap<String, String>,
}

static LEXICON: LazyLock<Lexicon> = LazyLock::new(|| {
    let seed: Seed =
        serde_json::from_str(include_str!("musicLexiconSeed.json")).expect("bundled song lexicon");
    let mut artists = HashMap::new();
    for name in &seed.artists {
        artists.insert(normalize(name), normalize(name));
    }
    for (alias, name) in seed.aliases {
        artists.insert(normalize(&alias), normalize(&name));
    }
    let mut songs = seed.hot_songs;
    for (index, titles) in seed.artist_songs {
        for title in titles {
            let name = &seed.artists[index];
            songs
                .entry(normalize(&title))
                .and_modify(|old| {
                    if old != name {
                        old.clear();
                    }
                })
                .or_insert_with(|| name.clone());
        }
    }
    Lexicon { artists, songs }
});

fn artist_key(value: &str) -> String {
    let key = normalize(value);
    LEXICON.artists.get(&key).cloned().unwrap_or(key)
}

fn credits(value: &str) -> HashSet<String> {
    value
        .to_lowercase()
        .replace("feat.", "/")
        .replace("ft.", "/")
        .split(['/', '、', ',', '，', '&', '×'])
        .map(artist_key)
        .filter(|key| !key.is_empty())
        .collect()
}

// 裸曲名的词库歌手可以限定候选，但不能放宽时长容差。
pub(super) fn queries(input: &MatchInput) -> Vec<(String, String)> {
    let (title, mut artist) = track_artist(input);
    if normalize(&artist).is_empty() {
        artist.clear();
    }
    let caption = input.page_part.as_ref().unwrap_or(&input.title);
    let ambiguous = !artist.is_empty()
        && !caption.contains(['《', '「', '“'])
        && !artist.contains([',', '、', '&', '/'])
        && !LEXICON.artists.contains_key(&normalize(&artist))
        && !LEXICON.artists.contains_key(&normalize(&title))
        && caption.contains(['-', '—', '–']);
    if artist.is_empty() && input_version_tags(input) & TAG_COVER == 0 {
        artist = LEXICON
            .songs
            .get(&normalize(&title))
            .cloned()
            .unwrap_or_default();
    }
    let mut pairs = vec![(title.clone(), artist.clone())];
    if ambiguous {
        pairs.push((artist.clone(), title.clone()));
    }
    pairs
}

const NOISE_WORDS: &[&str] = &[
    "杜比全景声",
    "逐字歌词",
    "SQ无损音质",
    "无损音质",
    "4k",
    "中字",
    "60fps",
    "1080p",
    "高清",
    "无损",
    "hi-res",
    "hires",
    "高音质",
    "完整版",
    "官方",
    "mv",
    "mv版",
    "中文cc字幕",
    "字幕",
    "动态歌词",
    "動態歌詞",
    "歌词版",
    "收藏级",
    "珍藏",
    "神级",
    "付费",
    "付费歌曲",
    "超清",
    "母带",
    "剪辑版",
    "铃声",
];

const TAG_LIVE: u32 = 1 << 0;
const TAG_COVER: u32 = 1 << 1;
const TAG_INSTRUMENTAL: u32 = 1 << 2;
const TAG_BACKING: u32 = 1 << 3;
const TAG_REMIX: u32 = 1 << 4;
const TAG_SPEED: u32 = 1 << 5;
const TAG_PIANO: u32 = 1 << 6;
const TAG_GUITAR: u32 = 1 << 7;
const TAG_ACAPPELLA: u32 = 1 << 8;

// 版本标记在搜索关键词中去掉，但打分时按组严格区分；英文标记按整词边界匹配。
const VERSION_GROUPS: &[(u32, &[&str])] = &[
    (
        TAG_LIVE,
        &[
            "现场版",
            "现场",
            "live版",
            "live",
            "演唱会",
            "音乐会",
            "concert",
            "the first take",
        ],
    ),
    (
        TAG_COVER,
        &[
            "翻唱版",
            "翻唱",
            "翻弹",
            "歌ってみた",
            "弾いてみた",
            "cover版",
            "cover",
            "covered",
        ],
    ),
    (
        TAG_INSTRUMENTAL,
        &[
            "纯音乐",
            "instrumental",
            "(instrument)",
            "无人声",
            "消音",
            "karaoke",
            "inst",
        ],
    ),
    (TAG_BACKING, &["伴奏版", "伴奏"]),
    (TAG_REMIX, &["remix", "混音", "dj版", "dj"]),
    (
        TAG_SPEED,
        &[
            "加速版",
            "加速",
            "nightcore",
            "sped-up",
            "sped up",
            "变调",
            "变速",
            "倍速",
            "升调",
            "降调",
        ],
    ),
    (1 << 15, &["降速", "慢速", "slowed"]),
    (1 << 16, &["国语版", "国语", "國語", "普通话", "mandarin"]),
    (
        1 << 9,
        &["管弦乐版", "管弦", "交响", "orchestral", "orchestra"],
    ),
    (1 << 10, &["重制版", "remastered", "remaster"]),
    (1 << 11, &["粤语版", "粤语", "粵語", "cantonese"]),
    (1 << 12, &["日语版", "japanese version"]),
    (
        1 << 13,
        &[
            "片段",
            "循环版",
            "loop",
            "short version",
            "tv size",
            "short ver",
            "剪辑版",
        ],
    ),
    (1 << 14, &["acoustic", "不插电"]),
    (TAG_PIANO, &["钢琴版"]),
    (TAG_GUITAR, &["吉他版"]),
    (TAG_ACAPPELLA, &["清唱", "无伴奏", "acapella"]),
];

pub struct MatchInput {
    pub title: String,
    pub desc: String,
    pub bgm_name: Option<String>,
    pub videos: i64,
    pub page_part: Option<String>,
    pub page_duration: i64,
}

#[derive(Clone, serde::Deserialize, Serialize)]
pub struct Candidate {
    #[serde(skip)]
    pub(crate) instrumental: bool,
    pub song_id: String,
    pub name: String,
    pub singer: String,
    pub duration: i64,
}

#[derive(serde::Deserialize, Serialize)]
pub struct ScoredCandidate {
    pub candidate: Candidate,
    pub score: f64,
}

pub(super) fn normalize(value: &str) -> String {
    value
        .chars()
        .map(|character| fold_math_alphanumeric(to_halfwidth(character)))
        .flat_map(char::to_lowercase)
        .filter(|character| character.is_alphanumeric())
        .collect()
}

fn fold_text(value: &str) -> String {
    value
        .chars()
        .map(|character| fold_math_alphanumeric(to_halfwidth(character)))
        .flat_map(char::to_lowercase)
        .collect()
}

fn to_halfwidth(character: char) -> char {
    match character {
        '\u{3000}' => ' ',
        '\u{FF01}'..='\u{FF5E}' => char::from_u32(character as u32 - 0xFEE0).unwrap_or(character),
        _ => character,
    }
}

// 与前端 normalizeDisplayTitle 一致：折叠 Unicode 数学字母数字块（U+1D400..=U+1D7FF）。
fn fold_math_alphanumeric(character: char) -> char {
    let code = character as u32;
    let (base, alphabet) = match code {
        // The original letters for these holes are outside this Unicode block.
        0x1D455 | 0x1D49D | 0x1D4A0 | 0x1D4A1 | 0x1D4A3 | 0x1D4A4 | 0x1D4A7 | 0x1D4A8 | 0x1D4AD
        | 0x1D4BA | 0x1D4BC | 0x1D4C4 | 0x1D506 | 0x1D50B | 0x1D50C | 0x1D515 | 0x1D51D
        | 0x1D53A | 0x1D53F | 0x1D545 | 0x1D547 | 0x1D548 | 0x1D549 | 0x1D551 => {
            return character;
        }
        0x1D7CE..=0x1D7FF => return char::from(b'0' + ((code - 0x1D7CE) % 10) as u8),
        0x1D6A8..=0x1D7C9 => {
            return "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΘΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂εθκφρπ"
                .chars()
                .nth(((code - 0x1D6A8) % 58) as usize)
                .unwrap()
        }
        0x1D7CA => return 'Ϝ',
        0x1D7CB => return 'ϝ',
        0x1D6A4 => return 'ı',
        0x1D6A5 => return 'ȷ',
        0x1D400..=0x1D6A3 => {
            let offset = code - 0x1D400;
            if offset % 52 < 26 {
                (code - offset % 52, b'A')
            } else {
                (code - offset % 52 + 26, b'a')
            }
        }
        _ => return character,
    };
    char::from(alphabet + (code - base) as u8)
}

fn is_ascii_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn marker_boundaries_ok(text: &str, start: usize, marker: &str) -> bool {
    // “无伴奏”是否定标记，不能被当作“伴奏”版本或器乐证据。
    if marker.starts_with("伴奏") && text[..start].chars().next_back() == Some('无') {
        return false;
    }
    let marker_bytes = marker.as_bytes();
    let text_bytes = text.as_bytes();
    let left_word = marker_bytes
        .first()
        .is_some_and(|byte| is_ascii_word_byte(*byte));
    if left_word && start > 0 && is_ascii_word_byte(text_bytes[start - 1]) {
        return false;
    }
    let right_word = marker_bytes
        .last()
        .is_some_and(|byte| is_ascii_word_byte(*byte));
    let end = start + marker.len();
    if right_word
        && text_bytes
            .get(end)
            .is_some_and(|byte| is_ascii_word_byte(*byte))
    {
        return false;
    }
    true
}

fn contains_marker(text: &str, marker: &str) -> bool {
    !marker.is_empty()
        && text
            .match_indices(marker)
            .any(|(start, _)| marker_boundaries_ok(text, start, marker))
}

fn version_tags(value: &str) -> u32 {
    let folded = fold_text(value);
    let mut tags = 0_u32;
    for &(tag, markers) in VERSION_GROUPS {
        if markers
            .iter()
            .any(|&marker| contains_marker(&folded, marker))
        {
            tags |= tag;
        }
    }
    tags
}

// 简介可能提到钢琴、伴奏等编曲/试听信息，这些弱信号不能造成版本错配封顶。
const STRONG_VERSION_TAGS: u32 = TAG_LIVE | TAG_COVER | TAG_REMIX | TAG_SPEED | TAG_ACAPPELLA;

fn input_version_tags(input: &MatchInput) -> u32 {
    let strong_fields = [
        Some(input.title.as_str()),
        input.bgm_name.as_deref(),
        input.page_part.as_deref(),
    ]
    .into_iter()
    .flatten()
    .fold(0_u32, |tags, value| tags | version_tags(value));
    strong_fields | (version_tags(&input.desc) & STRONG_VERSION_TAGS)
}

fn similarity(left: &str, right: &str) -> f64 {
    let left: Vec<_> = normalize(left).chars().collect();
    let right: Vec<_> = normalize(right).chars().collect();
    if left.len() < 2 || right.len() < 2 {
        return if left == right { 1.0 } else { 0.0 };
    }

    let left: HashSet<_> = left.windows(2).map(|pair| (pair[0], pair[1])).collect();
    let right: HashSet<_> = right.windows(2).map(|pair| (pair[0], pair[1])).collect();
    2.0 * left.intersection(&right).count() as f64 / (left.len() + right.len()) as f64
}

#[cfg(test)]
fn extract_keywords(input: &MatchInput) -> Vec<String> {
    let mut keywords = Vec::new();
    let mut seen = HashSet::new();

    if input.videos > 1 {
        if let Some(part) = input.page_part.as_deref() {
            let title_singer = extract_title_singer(&input.title);
            let (part_title, part_artist) = split_title_artist(part, title_singer.as_deref());
            let part_title = if part_title.is_empty() {
                trim_markers(&clean_keyword(part)).to_owned()
            } else {
                part_title
            };
            if !part_title.is_empty() {
                push_keyword(&mut keywords, &mut seen, part_title.clone());
                let part_artist = if part_artist.is_empty() {
                    title_singer.as_deref().unwrap_or_default().to_owned()
                } else {
                    part_artist
                };
                if !part_artist.is_empty() {
                    push_keyword(
                        &mut keywords,
                        &mut seen,
                        format!("{part_title} {part_artist}"),
                    );
                }
                if let Some(singer) = title_singer.as_deref() {
                    let singer_key = normalize(singer);
                    if !singer_key.is_empty()
                        && !normalize(&part_title).contains(&singer_key)
                        && !normalize(&part_artist).contains(&singer_key)
                    {
                        push_keyword(
                            &mut keywords,
                            &mut seen,
                            format!("{part_title} {}", clean_keyword(singer)),
                        );
                    }
                }
            }
        }
        return keywords;
    }

    if let Some(bgm_name) = input.bgm_name.as_deref() {
        push_keyword(&mut keywords, &mut seen, clean_keyword(bgm_name));
    }
    for field in ["歌曲", "歌名", "曲名", "演唱", "原唱", "原曲", "BGM"] {
        for value in extract_field_values(&input.desc, field) {
            push_keyword(&mut keywords, &mut seen, value);
        }
    }
    push_keyword(&mut keywords, &mut seen, clean_keyword(&input.title));
    keywords
}

#[cfg(test)]
fn push_keyword(keywords: &mut Vec<String>, seen: &mut HashSet<String>, keyword: String) {
    let key = normalize(&keyword);
    if !key.is_empty() && seen.insert(key) {
        keywords.push(keyword);
    }
}

fn book_title(value: &str) -> Option<&str> {
    if !value.contains('《') && !value.contains(['｜', '|']) {
        for (open, close) in [('「', '」'), ('“', '”')] {
            if let Some((_, rest)) = value.split_once(open) {
                if let Some((title, tail)) = rest.split_once(close) {
                    if value.starts_with(open)
                        && !tail.trim().is_empty()
                        && (clean_keyword(title).is_empty() || tail.contains(" - "))
                    {
                        return None;
                    }
                    return Some(title);
                }
            }
        }
    }
    let start = value.rfind('《')?;
    let rest = &value[start + '《'.len_utf8()..];
    let end = rest.find('》')?;
    Some(&rest[..end])
}

fn trim_markers(value: &str) -> &str {
    value.trim_matches(|character: char| {
        character.is_whitespace()
            || matches!(
                character,
                '-' | '—' | '–' | '|' | '｜' | '/' | '／' | ':' | '：'
            )
    })
}

fn clean_keyword(value: &str) -> String {
    let value = book_title(value).unwrap_or(value);
    let value = if value.starts_with(['「', '“', '『']) && value.contains(" - ") {
        value
            .split_once(['」', '”', '』'])
            .map_or(value, |(_, tail)| tail)
    } else {
        value
    };
    let value = html_escape::decode_html_entities(value);
    let value: String = value
        .chars()
        .map(|character| fold_math_alphanumeric(to_halfwidth(character)))
        .collect();
    let stripped = remove_enclosed(&remove_enclosed(&value, '【', '】'), '[', ']');
    let value = if stripped.trim().is_empty() {
        value
    } else {
        stripped
    };
    let value = remove_noise_words(value);
    trim_markers(strip_leading_sequence(&value)).to_owned()
}

fn remove_enclosed(value: &str, open: char, close: char) -> String {
    let mut depth = 0;
    value
        .chars()
        .filter(|character| {
            if *character == open {
                depth += 1;
                false
            } else if *character == close && depth > 0 {
                depth -= 1;
                false
            } else {
                depth == 0
            }
        })
        .collect()
}

fn collect_best_match(lowered: &str, marker: &str, best: &mut Option<(usize, usize)>) {
    for (start, matched) in lowered.match_indices(marker) {
        if !marker_boundaries_ok(lowered, start, matched) {
            continue;
        }
        let length = matched.len();
        if best.as_ref().is_none_or(|(_, current)| length > *current) {
            *best = Some((start, length));
        }
    }
}

fn remove_noise_words(mut value: String) -> String {
    loop {
        let lowered = value.to_ascii_lowercase();
        let mut best: Option<(usize, usize)> = None;
        for &word in NOISE_WORDS {
            collect_best_match(&lowered, word, &mut best);
        }
        for &(_, markers) in VERSION_GROUPS {
            for &marker in markers {
                collect_best_match(&lowered, marker, &mut best);
            }
        }
        let Some((start, length)) = best else {
            return remove_empty_brackets(value);
        };
        value.replace_range(start..start + length, "");
    }
}

fn remove_empty_brackets(mut value: String) -> String {
    loop {
        let pair = ["()", "（）"]
            .into_iter()
            .find_map(|pair| value.find(pair).map(|index| (index, pair.len())));
        let Some((start, length)) = pair else {
            return value;
        };
        value.replace_range(start..start + length, "");
    }
}

fn strip_leading_sequence(value: &str) -> &str {
    let value = value.trim_start();
    let digit_bytes = value
        .char_indices()
        .take_while(|(_, character)| character.is_ascii_digit())
        .map(|(index, character)| index + character.len_utf8())
        .last()
        .unwrap_or(0);
    if digit_bytes == 0 {
        return value;
    }

    let rest = value[digit_bytes..].trim_start();
    match rest.chars().next() {
        Some(marker) if matches!(marker, '.' | '、' | '-') => {
            rest[marker.len_utf8()..].trim_start()
        }
        _ => value,
    }
}

fn extract_field_values(value: &str, field: &str) -> Vec<String> {
    let field = normalize(field);
    value
        .split(|character| matches!(character, '\n' | '\r' | ';' | '；'))
        .filter_map(|line| {
            let (colon, marker) = line
                .char_indices()
                .find(|(_, character)| matches!(character, ':' | '：'))?;
            normalize(&line[..colon])
                .ends_with(&field)
                .then(|| clean_keyword(&line[colon + marker.len_utf8()..]))
        })
        .filter(|value| !value.is_empty())
        .collect()
}

fn first_field_value(value: &str, fields: &[&str]) -> Option<String> {
    fields
        .iter()
        .find_map(|field| extract_field_values(value, field).into_iter().next())
        .map(|value| trim_markers(&value).to_owned())
        .filter(|value| !value.is_empty())
}

fn split_title_artist(value: &str, known_singer: Option<&str>) -> (String, String) {
    if let Some(inner) = book_title(value) {
        let title = trim_markers(&clean_keyword(inner)).to_owned();
        if !title.is_empty() {
            let (prefix, tail) = value.rsplit_once(inner).unwrap();
            let before = prefix
                .trim_end_matches(['《', '「', '“'])
                .trim()
                .trim_end_matches("演唱的")
                .trim_end_matches('的');
            let mut artist = clean_keyword(
                before
                    .rsplit(['听', '：', ':', '|', '｜', '丨'])
                    .next()
                    .unwrap_or("")
                    .trim_start_matches("原唱"),
            );
            if let Some(label) = prefix
                .strip_prefix('【')
                .and_then(|s| s.split_once('】'))
                .map(|p| p.0)
                .filter(|label| LEXICON.artists.contains_key(&normalize(label)))
            {
                artist = label.to_owned();
            } else if let Some((work, series)) = prefix.split_once("》") {
                let credit = work.rsplit_once('《').map_or("", |p| p.1);
                if let Some((series, _)) = series.split_once("EP") {
                    artist = format!("{}{}", credit, series.trim());
                }
            } else if artist.is_empty() || artist.starts_with('【') {
                let after = tail.trim_start_matches(['》', '」', '”']).trim();
                let credit = after
                    .trim_start_matches(['-', '—', '–'])
                    .trim()
                    .split(" -")
                    .next()
                    .unwrap();
                let named = credit.split_whitespace().next().unwrap_or("");
                if after.starts_with(['-', '—', '–'])
                    || credit.contains('/')
                    || credit.contains("完整版")
                    || LEXICON.artists.contains_key(&normalize(named))
                {
                    artist = clean_keyword(if credit.contains("完整版") {
                        named
                    } else {
                        credit
                    });
                }
            }
            return (title, artist);
        }
    }
    let cleaned = clean_keyword(value);
    if let Some((song, suffix)) = cleaned.strip_suffix(')').and_then(|s| s.rsplit_once('(')) {
        if LEXICON.artists.contains_key(&normalize(suffix)) {
            return (song.trim().to_owned(), suffix.trim().to_owned());
        }
    }
    let primary = cleaned.contains(" - ");
    let segments: Vec<&str> = if primary {
        cleaned.split(" - ").map(str::trim).collect()
    } else {
        cleaned
            .split(|character: char| {
                matches!(
                    character,
                    '-' | '—' | '–' | '|' | '｜' | '/' | '／' | ':' | '：'
                )
            })
            .map(str::trim)
            .filter(|segment| !segment.is_empty())
            .collect()
    };
    let known = known_singer
        .map(normalize)
        .filter(|singer| !singer.is_empty());
    match segments.as_slice() {
        [] => (String::new(), String::new()),
        [single] => (trim_markers(single).to_owned(), String::new()),
        [left, right] => {
            let left_matches = known
                .as_ref()
                .is_some_and(|singer| normalize(left).contains(singer.as_str()));
            let right_matches = known
                .as_ref()
                .is_some_and(|singer| normalize(right).contains(singer.as_str()));
            let right_artist = LEXICON.artists.contains_key(&normalize(right));
            let left_artist = LEXICON.artists.contains_key(&normalize(left));
            let numbered = strip_leading_sequence(value) != value.trim_start();
            let right_credit = right.contains([',', '、', '_'])
                || right.ends_with("电台")
                || (primary
                    && left.contains(' ')
                    && !right.contains(' ')
                    && right.chars().any(|c| c.is_ascii_digit()));
            if !left_matches
                && (right_matches
                    || (!left_artist && (right_artist || right_credit || numbered && primary)))
            {
                (
                    trim_markers(left).to_owned(),
                    trim_markers(right).to_owned(),
                )
            } else {
                (
                    trim_markers(right).to_owned(),
                    trim_markers(left).to_owned(),
                )
            }
        }
        [first, rest @ ..] => (
            trim_markers(&rest.join(" ")).to_owned(),
            trim_markers(first).to_owned(),
        ),
    }
}

fn extract_title_singer(title: &str) -> Option<String> {
    for field in ["演唱", "翻唱"] {
        if let Some(singer) = extract_field_values(title, field).into_iter().next() {
            return Some(singer);
        }
    }

    let prefix = title.rsplit_once('《')?.0;
    let singer = clean_keyword(prefix)
        .trim_matches(|character: char| {
            character.is_whitespace() || matches!(character, '-' | '—' | '|' | '/' | ':' | '：')
        })
        .to_string();
    (!singer.is_empty()).then_some(singer)
}

/// 供 LRCLIB 查找使用的 (曲名, 歌手)；分P优先，其余取 BGM 标签、简介字段与标题。
pub(super) fn track_artist(input: &MatchInput) -> (String, String) {
    let title_singer = extract_title_singer(&input.title);
    let desc_artist = first_field_value(&input.desc, &["演唱", "翻唱", "歌手"]).or_else(|| {
        if input_version_tags(input) & TAG_COVER == 0 {
            first_field_value(&input.desc, &["原唱"])
        } else {
            None
        }
    });
    let known_singer = title_singer.as_deref().or(desc_artist.as_deref());
    let (input_title, input_artist) = split_title_artist(&input.title, known_singer);

    let mut title = String::new();
    let mut artist = String::new();

    if input.videos > 1 {
        if let Some(part) = input.page_part.as_deref() {
            let (part_title, part_artist) = split_title_artist(part, known_singer);
            title = part_title;
            artist = part_artist;
        }
    }
    if title.is_empty() {
        if let Some(bgm_name) = input.bgm_name.as_deref() {
            title = trim_markers(&clean_keyword(bgm_name)).to_owned();
        }
    }
    if title.is_empty() {
        if let Some(value) = first_field_value(&input.desc, &["歌名", "曲名", "歌曲"]) {
            title = value;
        }
    }
    if title.is_empty() {
        title = input_title;
    }
    if artist.is_empty() {
        if let Some(value) = desc_artist {
            artist = value;
        }
    }
    if artist.is_empty() {
        artist = input_artist;
    }
    (
        trim_markers(&title).to_owned(),
        trim_markers(&artist).to_owned(),
    )
}

/// 供 AI 二次提取关键词：用提示覆盖检索焦点，同时保留原标题/简介/分P中的版本证据。
pub(super) fn with_hint(
    input: &MatchInput,
    title: &str,
    artist: &str,
    version: &str,
) -> MatchInput {
    let title = title.trim();
    let artist = artist.trim();
    let version = version.trim();
    let mut hinted = MatchInput {
        title: input.title.clone(),
        desc: input.desc.clone(),
        bgm_name: input.bgm_name.clone(),
        videos: input.videos,
        page_part: input.page_part.clone(),
        page_duration: input.page_duration,
    };
    if !title.is_empty() {
        if input.videos > 1 {
            if let Some(original) = input
                .page_part
                .as_deref()
                .map(str::trim)
                .filter(|part| !part.is_empty())
            {
                append_desc_line(&mut hinted.desc, &format!("原始分P：{original}"));
            }
            hinted.page_part = Some(if artist.is_empty() {
                title.to_owned()
            } else {
                format!("{artist}-{title}")
            });
        } else {
            if let Some(original) = input
                .bgm_name
                .as_deref()
                .map(str::trim)
                .filter(|bgm| !bgm.is_empty())
            {
                if !original.eq_ignore_ascii_case(title) {
                    append_desc_line(&mut hinted.desc, &format!("原始标签：{original}"));
                }
            }
            hinted.bgm_name = Some(title.to_owned());
        }
        append_desc_line(&mut hinted.desc, &format!("歌名：{title}"));
    }
    if !artist.is_empty() {
        append_desc_line(&mut hinted.desc, &format!("演唱：{artist}"));
    }
    if !version.is_empty() {
        append_desc_line(&mut hinted.desc, &format!("版本：{version}"));
    }
    hinted
}

fn append_desc_line(desc: &mut String, line: &str) {
    if line.is_empty() {
        return;
    }
    if !desc.is_empty() && !desc.ends_with('\n') {
        desc.push('\n');
    }
    desc.push_str(line);
    desc.push('\n');
}

const INSTRUMENTAL_MARKERS: &[&str] = &[
    "纯音乐",
    "纯音版",
    "纯器乐",
    "钢琴曲",
    "钢琴独奏",
    "轻音乐",
    "雨声",
    "白噪音",
    "助眠",
    "安眠",
    "无人声",
    "伴奏",
    "instrumental",
    "(instrument)",
    "piano solo",
    "piano-solo",
    "solo piano",
    "solo-piano",
    "off vocal",
    "off-vocal",
    "offvocal",
];

pub(super) fn has_instrumental_evidence(value: &str) -> bool {
    let folded = fold_text(value);
    INSTRUMENTAL_MARKERS
        .iter()
        .any(|&marker| contains_marker(&folded, marker))
}

pub(super) fn is_instrumental(input: &MatchInput) -> bool {
    // 只看当前曲目/分P的明确器乐证据；简介里的钢琴、伴奏等弱信号不否决。
    has_instrumental_evidence(&input.title)
        || input
            .bgm_name
            .as_deref()
            .is_some_and(has_instrumental_evidence)
        || input
            .page_part
            .as_deref()
            .is_some_and(has_instrumental_evidence)
}

pub(super) fn should_skip_auto(input: &MatchInput) -> bool {
    const COLLECTION_WORDS: &[&str] = &["合集", "playlist", "歌单", "精选", "串烧"];

    let current = input.page_part.as_ref().unwrap_or(&input.title);
    if current.matches('《').count() > 1 && !current.contains("EP") || is_instrumental(input) {
        return true;
    }
    if input.videos > 1 {
        return false;
    }
    (input.page_duration > 600 && timestamp_count(&input.desc) >= 3)
        || contains_any(&input.title, COLLECTION_WORDS)
}

fn contains_any(value: &str, words: &[&str]) -> bool {
    let value = normalize(value);
    words.iter().any(|word| value.contains(&normalize(word)))
}

fn timestamp_count(value: &str) -> usize {
    let bytes = value.as_bytes();
    let mut count = 0;
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index].is_ascii_digit() && (index == 0 || !bytes[index - 1].is_ascii_digit()) {
            let start = index;
            while index < bytes.len() && bytes[index].is_ascii_digit() {
                index += 1;
            }
            let minute_digits = index - start;
            if (1..=2).contains(&minute_digits)
                && bytes.get(index) == Some(&b':')
                && bytes.get(index + 1).is_some_and(u8::is_ascii_digit)
                && bytes.get(index + 2).is_some_and(u8::is_ascii_digit)
                && bytes
                    .get(index + 3)
                    .is_none_or(|byte| !byte.is_ascii_digit())
            {
                count += 1;
                index += 3;
            }
        } else {
            index += 1;
        }
    }
    count
}

// 仅用于手选列表排序。
fn score_candidate(input: &MatchInput, candidate: &Candidate) -> f64 {
    let (track_title, input_artist) = track_artist(input);
    let candidate_name = candidate.name.trim();
    let candidate_cleaned = clean_keyword(candidate_name);
    let comparison_name = if candidate_cleaned.is_empty() {
        candidate_name
    } else {
        candidate_cleaned.as_str()
    };

    let title_similarity = similarity(&track_title, comparison_name);
    let singer = credits(&candidate.singer);
    let artist = credits(&input_artist);
    let singer_match = !artist.is_disjoint(&singer)
        && !(input_version_tags(input) & TAG_COVER != 0
            && first_field_value(&input.desc, &["原唱"])
                .is_some_and(|original| !credits(&original).is_disjoint(&singer)));
    let singer_conflict = !artist.is_empty() && !singer.is_empty() && !singer_match;

    let duration_difference = if input.page_duration <= 0 || candidate.duration <= 0 {
        None
    } else {
        Some(candidate.duration.abs_diff(input.page_duration))
    };
    let duration_score = match duration_difference {
        None => 0.5,
        Some(0..=5) => 1.0,
        Some(6..=15) => 0.6,
        Some(16..=30) => 0.3,
        Some(_) => 0.0,
    };

    let bgm_bonus = input
        .bgm_name
        .as_deref()
        .map(clean_keyword)
        .filter(|bgm| !bgm.is_empty())
        .is_some_and(|bgm| similarity(&bgm, comparison_name) >= 0.9);

    let mut score = 0.55 * title_similarity
        + 0.25 * if singer_match { 1.0 } else { 0.0 }
        + 0.20 * duration_score
        + if bgm_bonus { 0.08 } else { 0.0 };

    let mut cap = 1.0_f64;
    // 错配防护：曲名对不上、歌手冲突、时长差过大或版本不一致时不允许自动高置信。
    if !candidate_name.is_empty() && title_similarity < 0.34 {
        cap = cap.min(0.45);
    }
    if title_similarity < 0.9 || !singer_match {
        cap = cap.min(0.81);
    }
    if singer_conflict {
        score -= 0.10;
        cap = cap.min(0.74);
    }
    if duration_difference.is_some_and(|difference| difference > 15) {
        cap = cap.min(0.74);
    }
    let input_tags = input_version_tags(input);
    let candidate_tags = version_tags(candidate_name);
    if input_tags != 0 || candidate_tags != 0 {
        if input_tags == candidate_tags {
            score += 0.03;
        } else {
            score -= 0.15;
            cap = cap.min(0.74);
        }
    }
    score.clamp(0.0, cap)
}

pub(super) fn rank_candidates(
    input: &MatchInput,
    candidates: Vec<Candidate>,
) -> Vec<ScoredCandidate> {
    let mut ranked: Vec<_> = candidates
        .into_iter()
        .map(|candidate| ScoredCandidate {
            score: score_candidate(input, &candidate),
            candidate,
        })
        .collect();
    ranked.sort_by(|left, right| right.score.total_cmp(&left.score));
    ranked
}

// Port of chooseAutomaticLyrics (licpp/BiliMusic-Desktop ed51a63c).
// Queries may be inferred, while timing and edition checks always use the video.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(super) enum Eligibility {
    Exact,
    PerformerSuffix,
}

pub(super) struct Identity {
    pub pairs: Vec<(String, String)>,
    tags: u32,
    credited: bool,
    original: Option<String>,
    pub seconds: i64,
}

pub(super) fn recommendation_query(
    input: &MatchInput,
    title: &str,
    artist: &str,
) -> Option<(String, String)> {
    let (song, parsed) = split_title_artist(title, None);
    let credit = if artist.is_empty() {
        parsed
    } else {
        artist.to_owned()
    };
    let raw = normalize(&input.title);
    if normalize(&song).is_empty() || !raw.contains(&normalize(&song)) {
        return None;
    }
    let credit = if credit.is_empty() || !raw.contains(&normalize(&credit)) {
        track_artist(input).1
    } else {
        credit
    };
    Some((song, credit))
}

fn primary_title(title: &str) -> String {
    let folded = fold_text(title);
    let mut base = folded.trim();
    while let Some((main, label)) = base.strip_suffix(')').and_then(|s| s.rsplit_once('(')) {
        let label = label.trim();
        let ost = ["主题曲", "片头曲", "片尾曲", "插曲", "ost"]
            .iter()
            .any(|s| label.ends_with(s));
        let bilingual = main.is_ascii() != label.is_ascii()
            && !label.contains('版')
            && ![
                "loop", "demo", "edit", "mix", "part", "chapter", "take", "vol", "version",
            ]
            .iter()
            .any(|word| contains_marker(label, word));
        if ost
            || bilingual
            || label.starts_with("feat.")
            || label.starts_with("ft.")
            || version_tags(label) != 0
        {
            base = main.trim_end();
        } else {
            break;
        }
    }
    normalize(&clean_keyword(base))
}

fn strip_performer(title: &str, artists: &HashSet<String>) -> String {
    let folded = fold_text(title);
    if let Some((main, artist)) = folded.strip_suffix("版)").and_then(|s| s.rsplit_once('(')) {
        if version_tags(artist) == 0 && artists.contains(&artist_key(artist)) {
            return primary_title(main);
        }
    }
    primary_title(title)
}

pub(super) fn delta(seconds: i64, row: &Candidate) -> u64 {
    if seconds > 0 && row.duration > 0 {
        seconds.abs_diff(row.duration)
    } else {
        0
    }
}

impl Identity {
    pub fn new(input: &MatchInput, verified: Option<(&str, &str)>) -> Self {
        let mut tags = input_version_tags(input);
        let (pairs, credited) = if let Some((song, artist)) = verified {
            tags |= version_tags(song);
            (vec![(song.to_owned(), artist.to_owned())], true)
        } else {
            (
                queries(input),
                !normalize(&track_artist(input).1).is_empty(),
            )
        };
        let original = if tags & TAG_COVER != 0 {
            first_field_value(&input.desc, &["原唱"])
        } else {
            None
        };
        Self {
            pairs,
            tags,
            credited,
            original,
            seconds: input.page_duration,
        }
    }

    pub fn eligible(&self, row: &Candidate) -> Option<Eligibility> {
        let difference = delta(self.seconds, row);
        let tolerance = if self.credited {
            25.max(self.seconds * 12 / 100)
        } else {
            15.max(self.seconds * 8 / 100)
        };
        if difference > tolerance as u64 || self.tags != version_tags(&row.name) {
            return None;
        }
        let actual = credits(&row.singer);
        if self
            .original
            .as_ref()
            .is_some_and(|a| !credits(a).is_disjoint(&actual))
        {
            return None;
        }
        let title = primary_title(&row.name);
        if title.is_empty() {
            return None;
        }
        let mut fallback = None;
        for (song, singer) in &self.pairs {
            let wanted = credits(singer);
            if !wanted.is_empty() && wanted.is_disjoint(&actual) {
                continue;
            }
            if title == primary_title(song) {
                return Some(Eligibility::Exact);
            }
            if !wanted.is_empty()
                && row.duration > 0
                && self.seconds > 0
                && difference <= 8.max(self.seconds * 4 / 100) as u64
                && strip_performer(song, &actual) == strip_performer(&row.name, &wanted)
            {
                fallback = Some(Eligibility::PerformerSuffix);
            }
        }
        fallback
    }
}

pub(super) fn same_recording(a: &Candidate, b: &Candidate) -> bool {
    a.song_id == b.song_id
        || (a.duration.abs_diff(b.duration) <= 3
            && primary_title(&a.name) == primary_title(&b.name)
            && version_tags(&a.name) == version_tags(&b.name)
            && credits(&a.singer) == credits(&b.singer))
}

fn parse_interval(text: &str) -> i64 {
    let mut total = 0_i64;
    let mut number = 0_i64;
    let mut has_number = false;
    let mut matched_unit = false;
    let mut characters = text.chars().peekable();

    while let Some(character) = characters.next() {
        let character = to_halfwidth(character);
        if let Some(digit) = character.to_digit(10) {
            number = number.saturating_mul(10).saturating_add(i64::from(digit));
            has_number = true;
            continue;
        }

        let multiplier = match character {
            '小' if characters.peek() == Some(&'时') => {
                characters.next();
                Some(3600)
            }
            '分' => Some(60),
            '秒' => Some(1),
            _ => None,
        };
        if let Some(multiplier) = multiplier {
            if has_number {
                total = total.saturating_add(number.saturating_mul(multiplier));
                matched_unit = true;
            }
            number = 0;
            has_number = false;
        }
    }

    if matched_unit {
        total
    } else {
        0
    }
}

pub(super) fn candidates_from_search_response(response: SongSearchResponse) -> Vec<Candidate> {
    if response.code != Some(200) {
        return Vec::new();
    }

    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    for mut item in response.data.unwrap_or_default() {
        let grouped = item.grp.take().unwrap_or_default();
        for item in std::iter::once(item).chain(grouped) {
            let Some(id) = item.id.filter(|id| *id != 0) else {
                continue;
            };
            let Some(name) = item.song.filter(|name| !name.trim().is_empty()) else {
                continue;
            };
            let song_id = id.to_string();
            if !seen.insert(song_id.clone()) {
                continue;
            }
            candidates.push(Candidate {
                instrumental: item.instrumental,
                song_id,
                name,
                singer: item.singer.unwrap_or_default(),
                duration: parse_interval(item.interval.as_deref().unwrap_or_default()),
            });
            if candidates.len() == 20 {
                return candidates;
            }
        }
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    fn match_input() -> MatchInput {
        MatchInput {
            title: "周杰伦《告白气球》".to_string(),
            desc: String::new(),
            bgm_name: None,
            videos: 1,
            page_part: None,
            page_duration: 120,
        }
    }

    fn candidate(id: &str, name: &str, singer: &str, duration: i64) -> Candidate {
        Candidate {
            instrumental: false,
            song_id: id.to_string(),
            name: name.to_string(),
            singer: singer.to_string(),
            duration,
        }
    }

    #[test]
    fn recording_markers_do_not_turn_into_bilingual_subtitles() {
        let mut input = match_input();
        input.title = "《鸣潮》先约电台EP3.4——洛瑟菈《Replay（重映）》".into();
        let identity = Identity::new(&input, None);
        let song = |name| candidate("1", name, "鸣潮先约电台/Adam Gubman", 120);
        assert_eq!(
            identity.eligible(&song("Replay (重映)")),
            Some(Eligibility::Exact)
        );
        assert_eq!(identity.eligible(&song("Replay (重映) (instrument)")), None);
    }

    #[test]
    fn automatic_lyrics_use_explicit_and_bare_title_tolerances() {
        let mut input = match_input();
        input.title = "晴天".into();
        input.page_duration = 200;
        let accepts = |input: &MatchInput, name: &str, duration| {
            Identity::new(input, None)
                .eligible(&candidate("1", name, "Jay Chou", duration))
                .is_some()
        };
        assert!(accepts(&input, "晴天 (Sunny Day)", 216));
        assert!(!accepts(&input, "晴天", 217));
        input.title = "周杰伦《晴天》".into();
        assert!(accepts(&input, "晴天 (电视剧插曲)", 225));
        assert!(!accepts(&input, "晴天", 226));
        input.page_duration = 300;
        assert!(accepts(&input, "晴天", 336));
        assert!(!accepts(&input, "晴天", 337));
        for edition in [
            "Live",
            "Cover",
            "Remix",
            "Orchestral",
            "Instrumental",
            "instrument",
            "粤语",
            "Part II",
            "1 Hour Loop",
            "Remastered",
            "Acoustic",
            "Sped Up",
            "Slowed",
        ] {
            assert!(
                !accepts(&input, &format!("晴天 ({edition})"), 300),
                "{edition}"
            );
        }
        input.title = "周杰伦《晴天》 Slowed".into();
        assert!(!accepts(&input, "晴天 (Sped Up)", 300));
        assert!(accepts(&input, "晴天 (Slowed)", 300));
        input.title = "苏打绿《再遇见 (苏打绿版)》".into();
        let identity = Identity::new(&input, None);
        assert_eq!(
            identity.eligible(&candidate("1", "再遇见", "苏打绿", 312)),
            Some(Eligibility::PerformerSuffix)
        );
        assert!(identity
            .eligible(&candidate("2", "再遇见", "苏打绿", 313))
            .is_none());
    }

    #[test]
    fn lyric_query_recognizes_credits_without_destroying_titles() {
        for (caption, song, artist) in [
            ("在百万豪装录音棚听王菲《红豆》", "红豆", "王菲"),
            ("【私藏馆】孙燕姿 《遇见》 爆火神曲！", "遇见", "孙燕姿"),
            ("陈奕迅「十年」！经典重温", "十年", "陈奕迅"),
            ("周杰伦演唱的《晴天》", "晴天", "周杰伦"),
            ("《红豆》- 王菲", "红豆", "王菲"),
            ("红豆（王菲）", "红豆", "王菲"),
            ("《红豆》真好听", "红豆", ""),
            ("001.晴天 - 周杰伦", "晴天", "周杰伦"),
            ("The Beatles - Let It Be", "Let It Be", "The Beatles"),
            (
                "My Would-Be Savior - 8stops7",
                "My Would-Be Savior",
                "8stops7",
            ),
            ("杜比全景声 | 陈绮贞 - 太聪明", "太聪明", "陈绮贞"),
            ("003. Faded - Alan Walker", "Faded", "Alan Walker"),
            ("听妈妈的话", "听妈妈的话", ""),
            ("“栏目”｜FUNK MANDALA （slowed）", "FUNK MANDALA", "“栏目”"),
            ("听海", "听海", ""),
            ("1979", "1979", ""),
        ] {
            let mut input = match_input();
            input.title = caption.into();
            assert_eq!(
                track_artist(&input),
                (song.into(), artist.into()),
                "{caption}"
            );
        }
        let mut input = match_input();
        input.title = "甲乙 - 丙丁".into();
        assert_eq!(
            queries(&input),
            vec![
                ("丙丁".into(), "甲乙".into()),
                ("甲乙".into(), "丙丁".into())
            ]
        );
        input.title = "《红豆》《遇见》双曲连播".into();
        assert!(should_skip_auto(&input));
    }

    #[test]
    fn automatic_lyrics_use_aliases_and_separate_original_from_cover() {
        let mut input = match_input();
        for (name, credit) in [
            ("王菲", "Faye Wong"),
            ("周杰伦", "梁心颐、Jay Chou"),
            ("G.E.M.", "邓紫棋"),
            ("林俊杰", "JJ Lin"),
        ] {
            input.title = format!("{name}《测试曲》");
            assert_eq!(
                Identity::new(&input, None).eligible(&candidate("1", "测试曲", credit, 120)),
                Some(Eligibility::Exact)
            );
        }
        input.title = "晴天".into();
        let studio = candidate("1", "晴天", "周杰伦", 120);
        let identity = Identity::new(&input, None);
        assert_eq!(identity.pairs[0].1, "周杰伦");
        assert_eq!(identity.eligible(&studio), Some(Eligibility::Exact));
        let hint = with_hint(&input, "晴天", "其他歌手", "");
        assert_eq!(queries(&hint)[0].1, "其他歌手");
        assert!(identity
            .eligible(&candidate("4", "晴天", "其他歌手", 120))
            .is_none());
        input.title = "翻唱《晴天》".into();
        input.desc = "原唱：周杰伦\n演唱：小明".into();
        let cover = Identity::new(&input, None);
        assert!(cover.eligible(&studio).is_none());
        assert!(cover
            .eligible(&candidate("2", "晴天 (Cover)", "周杰伦", 120))
            .is_none());
        assert_eq!(
            cover.eligible(&candidate("3", "晴天 (Cover)", "小明", 120)),
            Some(Eligibility::Exact)
        );
        let original = Identity::new(&match_input(), None);
        for marker in ["Remastered", "Live", "管弦乐版", "粤语版", "片段", "伴奏"] {
            assert!(
                original
                    .eligible(&candidate(
                        "1",
                        &format!("告白气球 ({marker})"),
                        "周杰伦",
                        120
                    ))
                    .is_none(),
                "{marker}"
            );
        }
    }

    #[test]
    fn reversed_title_matches_only_with_artist_and_duration() {
        let mut input = match_input();
        input.title = "告白气球 - 周杰伦".into();
        let identity = Identity::new(&input, None);
        assert_eq!(
            identity.eligible(&candidate("1", "告白气球", "周杰伦", 120)),
            Some(Eligibility::Exact)
        );
        assert!(identity
            .eligible(&candidate("2", "告白气球", "周杰伦", 175))
            .is_none());
        assert_eq!(clean_keyword("《游戏》EP《主题曲》"), "主题曲");
        assert_eq!(normalize("𝜶𝟙"), "α1");
        assert!(identity
            .eligible(&candidate("3", "告白气球雨", "周杰伦", 120))
            .is_none());
    }

    #[test]
    fn normalization_and_bigram_similarity_ignore_width_and_punctuation() {
        assert_eq!(similarity("告白气球", "告白气球"), 1.0);
        assert!(similarity("告白气球", "晴天") < 0.01);
        assert_eq!(normalize("ＡＢＣ《１２３》"), normalize("abc-123"));
        assert_eq!(similarity("ＡＢＣ《１２３》", "abc-123"), 1.0);
    }

    #[test]
    fn math_alphanumeric_folding_matches_frontend_and_keeps_english_words_intact() {
        assert_eq!(normalize("𝐀𝐁𝐂𝟏𝟐𝟑"), normalize("abc123"));
        assert_eq!(similarity("𝒍𝒊𝒗𝒆 晴天", "live 晴天"), 1.0);
        assert_eq!(clean_keyword("𝐃𝐢𝐬𝐜𝐨𝐯𝐞𝐫𝐲"), "Discovery");
        assert_eq!(clean_keyword("Discovery"), "Discovery");
        assert_eq!(clean_keyword("Oliver"), "Oliver");
        assert_eq!(clean_keyword("告白气球 Live"), "告白气球");
        assert_eq!(clean_keyword("晴天（现场版）"), "晴天");
        assert_eq!(version_tags("Discovery"), 0);
        assert_eq!(version_tags("Oliver"), 0);
        assert_eq!(version_tags("翻唱：晴天"), TAG_COVER);
    }

    #[test]
    fn title_keyword_prefers_book_title_and_extracts_desc_fields() {
        let mut input = match_input();
        input.title = "【4K60FPS】周杰伦《告白气球》".to_string();
        input.desc = "歌名：稻香".to_string();
        let keywords = extract_keywords(&input);
        assert!(keywords.iter().any(|keyword| keyword == "告白气球"));
        assert!(keywords.iter().any(|keyword| keyword == "稻香"));
    }

    #[test]
    fn part_keyword_removes_leading_sequence() {
        let mut input = match_input();
        input.videos = 9;
        input.page_part = Some("001.周杰伦-晴天".to_string());
        let keywords = extract_keywords(&input);
        assert!(keywords
            .first()
            .is_some_and(|keyword| keyword.contains("晴天")));
    }

    #[test]
    fn multipart_keyword_starts_with_part_and_does_not_promote_bgm() {
        let mut input = match_input();
        input.videos = 9;
        input.page_part = Some("001.晴天".to_string());
        input.bgm_name = Some("错误歌名".to_string());
        let keywords = extract_keywords(&input);
        assert_eq!(keywords.first().map(String::as_str), Some("晴天"));
        assert!(!keywords.iter().any(|keyword| keyword == "错误歌名"));
    }

    #[test]
    fn multipart_prefers_page_part_and_tracks_artist() {
        let mut input = match_input();
        input.videos = 9;
        input.page_part = Some("001.周杰伦-晴天".to_string());
        input.bgm_name = Some("错误歌名".to_string());
        let keywords = extract_keywords(&input);
        assert_eq!(keywords.first().map(String::as_str), Some("晴天"));
        assert!(keywords.iter().any(|keyword| keyword == "晴天 周杰伦"));
        assert!(!keywords.iter().any(|keyword| keyword == "错误歌名"));
        assert_eq!(
            track_artist(&input),
            ("晴天".to_string(), "周杰伦".to_string())
        );
        assert_eq!(
            track_artist(&match_input()),
            ("告白气球".to_string(), "周杰伦".to_string())
        );

        let mut described = match_input();
        described.title = "随便标题".to_string();
        described.desc = "歌名：稻香\n演唱：周杰伦".to_string();
        assert_eq!(
            track_artist(&described),
            ("稻香".to_string(), "周杰伦".to_string())
        );

        let mut bgm = match_input();
        bgm.bgm_name = Some("晴天".to_string());
        assert_eq!(
            track_artist(&bgm),
            ("晴天".to_string(), "周杰伦".to_string())
        );

        let mut reversed = match_input();
        reversed.videos = 4;
        reversed.page_part = Some("002.晴天-周杰伦".to_string());
        assert_eq!(
            track_artist(&reversed),
            ("晴天".to_string(), "周杰伦".to_string())
        );
    }

    #[test]
    fn auto_skip_handles_instrumentals_long_single_parts_and_real_multipart() {
        let mut input = match_input();
        input.title = "纯音乐助眠".to_string();
        assert!(should_skip_auto(&input));

        input.title = "九首歌曲合集".to_string();
        input.videos = 9;
        assert!(!should_skip_auto(&input));

        input.title = "长视频".to_string();
        input.videos = 1;
        input.page_duration = 1698;
        input.desc = "00:00 第一首\n03:15 第二首\n07:42 第三首".to_string();
        assert!(should_skip_auto(&input));
    }

    #[test]
    fn duplicate_recordings_remain_eligible_without_competing_with_each_other() {
        let input = match_input();
        let identity = Identity::new(&input, None);
        let first = candidate("1", "告白气球", "周杰伦", 120);
        let copy = candidate("2", "告白气球", "Jay Chou", 122);
        assert!(same_recording(&first, &copy));
        assert_eq!(identity.eligible(&first), Some(Eligibility::Exact));
        assert_eq!(identity.eligible(&copy), Some(Eligibility::Exact));
        assert!(identity
            .eligible(&candidate("3", "告白气球", "其他歌手", 120))
            .is_none());
        assert!(identity
            .eligible(&candidate("4", "其他歌曲", "其他歌手", 120))
            .is_none());
        let mut skipped = match_input();
        skipped.title = "无人声纯音乐".into();
        assert!(should_skip_auto(&skipped));
    }

    #[test]
    fn bgm_identity_and_manual_order_agree_for_distinct_songs() {
        let mut input = match_input();
        input.bgm_name = Some("告白气球".into());
        let identity = Identity::new(&input, None);
        let wrong = candidate("wrong", "晴天", "其他歌手", 200);
        let best = candidate("best", "告白气球", "周杰伦", 120);
        assert_eq!(identity.eligible(&best), Some(Eligibility::Exact));
        assert!(identity.eligible(&wrong).is_none());
        let ranked = rank_candidates(&input, vec![wrong, best]);
        assert_eq!(ranked[0].candidate.song_id, "best");
        assert_eq!(ranked[1].candidate.song_id, "wrong");
    }

    #[test]
    fn live_and_studio_are_mutually_exclusive() {
        let mut input = match_input();
        input.page_duration = 240;
        let studio = candidate("studio", "告白气球", "周杰伦", 240);
        let live = candidate("live", "告白气球 (Live)", "周杰伦", 245);
        let original = Identity::new(&input, None);
        assert_eq!(original.eligible(&studio), Some(Eligibility::Exact));
        assert!(original.eligible(&live).is_none());
        assert!(!same_recording(&studio, &live));
        input.title = "周杰伦《告白气球》Live".into();
        let concert = Identity::new(&input, None);
        assert_eq!(concert.eligible(&live), Some(Eligibility::Exact));
        assert!(concert.eligible(&studio).is_none());
    }

    #[test]
    fn instrumental_evidence_skips_only_with_strong_title_or_part_signals() {
        for title in [
            "梦中的婚礼 钢琴独奏",
            "《梦中的婚礼》纯音乐",
            "梦中的婚礼 (Piano Solo)",
            "梦中的婚礼 伴奏",
            "River Flows in You (Instrumental)",
            "River Flows in You - piano solo",
            "River Flows in You off-vocal",
        ] {
            let mut input = match_input();
            input.title = title.to_string();
            assert!(should_skip_auto(&input), "{title}");
            assert!(is_instrumental(&input), "{title}");
        }

        let mut multipart = match_input();
        multipart.videos = 4;
        multipart.title = "钢琴与流行合集".to_string();
        multipart.page_part = Some("2. River Flows in You (Piano Solo)".to_string());
        assert!(should_skip_auto(&multipart));

        for title in [
            "梦中的婚礼",
            "River Flows in You",
            "无伴奏合唱《梦中的婚礼》",
            "River Flows in You (Instrumentalist Edition)",
            "Noninstrumental River Flows in You",
        ] {
            let mut input = match_input();
            input.title = title.to_string();
            assert!(!should_skip_auto(&input), "{title}");
        }
        assert_eq!(version_tags("无伴奏合唱《梦中的婚礼》"), TAG_ACAPPELLA);
        assert_eq!(clean_keyword("梦中的婚礼 无伴奏"), "梦中的婚礼");
    }

    #[test]
    fn weak_piano_and_backing_words_in_desc_do_not_veto_or_cap() {
        let mut wedding = match_input();
        wedding.title = "理查德·克莱德曼《梦中的婚礼》".to_string();
        wedding.desc = "钢琴：理查德\n伴奏：管弦乐团\n钢琴版 纯音乐 试听".to_string();
        wedding.page_duration = 150;
        assert!(!should_skip_auto(&wedding));
        assert_eq!(input_version_tags(&wedding), 0);
        let song = candidate("wedding", "梦中的婚礼", "理查德·克莱德曼", 150);
        assert_eq!(
            Identity::new(&wedding, None).eligible(&song),
            Some(Eligibility::Exact)
        );

        let mut river = match_input();
        river.title = "Yiruma《River Flows in You》".to_string();
        river.desc = "钢琴 伴奏 纯音乐 钢琴版 试听".to_string();
        river.page_duration = 200;
        assert!(!should_skip_auto(&river));
        assert_eq!(input_version_tags(&river), 0);
        let song = candidate("river", "River Flows in You", "Yiruma", 200);
        assert_eq!(
            Identity::new(&river, None).eligible(&song),
            Some(Eligibility::Exact)
        );
    }

    #[test]
    fn mismatch_guards_reject_wrong_song_artist_and_duration() {
        let mut input = match_input();
        input.page_duration = 240;
        let identity = Identity::new(&input, None);
        let wrong_song = candidate("same-artist", "晴天", "周杰伦", 240);
        let wrong_artist = candidate("other-artist", "告白气球", "林俊杰", 240);
        let wrong_duration = candidate("wrong-duration", "告白气球", "周杰伦", 400);
        assert!(identity.eligible(&wrong_song).is_none());
        assert!(identity.eligible(&wrong_artist).is_none());
        assert!(identity.eligible(&wrong_duration).is_none());
        let manual = rank_candidates(&input, vec![wrong_song, wrong_artist, wrong_duration]);
        assert_eq!(manual.len(), 3);
        assert_eq!(manual.last().unwrap().candidate.song_id, "same-artist");
    }

    #[test]
    fn with_hint_preserves_original_version_evidence_and_improves_keywords() {
        let mut input = match_input();
        input.title = "【4K】某UP《告白气球》现场".to_string();
        input.desc = "原简介".to_string();
        input.page_duration = 240;
        let hinted = with_hint(&input, "告白气球", "周杰伦", "live");
        assert_eq!(hinted.title, input.title);
        assert!(hinted.desc.starts_with("原简介\n"));
        assert!(hinted.desc.contains("演唱：周杰伦"));
        assert!(hinted.desc.contains("版本：live"));
        assert_eq!(hinted.bgm_name.as_deref(), Some("告白气球"));
        let keywords = extract_keywords(&hinted);
        assert_eq!(keywords.first().map(String::as_str), Some("告白气球"));
        assert!(keywords.iter().any(|keyword| keyword == "周杰伦"));
        assert_eq!(
            track_artist(&hinted),
            ("告白气球".to_string(), "周杰伦".to_string())
        );
        assert_eq!(
            version_tags(&hinted.title) | version_tags(&hinted.desc),
            TAG_LIVE
        );

        let empty_hint = with_hint(&input, "  ", "", " ");
        assert_eq!(empty_hint.title, input.title);
        assert_eq!(empty_hint.desc, input.desc);
        assert_eq!(empty_hint.bgm_name, input.bgm_name);
        assert_eq!(empty_hint.page_part, input.page_part);

        let mut multipart = match_input();
        multipart.videos = 9;
        multipart.page_part = Some("001.未知 (Live)".to_string());
        let hinted = with_hint(&multipart, "晴天", "周杰伦", "");
        assert_eq!(hinted.page_part.as_deref(), Some("周杰伦-晴天"));
        assert!(hinted.desc.contains("原始分P：001.未知 (Live)"));
        assert_eq!(
            extract_keywords(&hinted).first().map(String::as_str),
            Some("晴天")
        );
        let (title, artist) = track_artist(&hinted);
        assert_eq!((title.as_str(), artist.as_str()), ("晴天", "周杰伦"));
        assert_eq!(version_tags(&hinted.desc), TAG_LIVE);
        assert_eq!(hinted.videos, 9);
        assert_eq!(hinted.page_duration, multipart.page_duration);
    }

    #[test]
    fn parses_chinese_interval_text() {
        assert_eq!(parse_interval("3分35秒"), 215);
        assert_eq!(parse_interval("45秒"), 45);
        assert_eq!(parse_interval("1小时2分3秒"), 3723);
        assert_eq!(parse_interval(""), 0);
        assert_eq!(parse_interval("abc"), 0);
    }

    #[test]
    fn flattens_one_grp_level_and_deduplicates_song_ids() {
        let response = serde_json::from_str::<SongSearchResponse>(
            r#"{
                "code": 200,
                "data": [
                    {
                        "id": 1,
                        "song": "告白气球",
                        "singer": "周杰伦",
                        "interval": "3分35秒",
                        "grp": [
                            {
                                "id": 2,
                                "song": "告白气球 Live",
                                "singer": "周杰伦",
                                "interval": "4分",
                                "grp": [
                                    {"id": 3, "song": "不应递归摊平", "interval": "1分"}
                                ]
                            },
                            {"id": 1, "song": "重复版本", "interval": "45秒"}
                        ]
                    },
                    {"id": 2, "song": "再次重复", "interval": "45秒"},
                    {"id": 0, "song": "无效 ID", "interval": "45秒"},
                    {"id": 4, "song": "", "interval": "45秒"}
                ]
            }"#,
        )
        .unwrap();
        let candidates = candidates_from_search_response(response);
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].song_id, "1");
        assert_eq!(candidates[0].duration, 215);
        assert_eq!(candidates[1].song_id, "2");
        assert_eq!(candidates[1].duration, 240);
    }
}
