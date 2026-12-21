use super::*;
use crate::lyrics::Lyrics;

const CHINESE: u32 = TAG_MANDARIN | TAG_CANTONESE;
pub(super) const LANGUAGES: u32 = CHINESE | TAG_JAPANESE | TAG_KOREAN | TAG_ENGLISH;

// 来源可能省略语种，留到拿到歌词正文时核验，其他版本条件仍须一致。
pub(super) fn same_edition(wanted: u32, actual: u32) -> bool {
    // 汉字无法区分粤语与国语，保留原有的版本标签要求。
    wanted == actual || wanted & CHINESE == 0 && actual == wanted & !LANGUAGES
}

pub(in crate::lyrics) fn language_conflict(input: &MatchInput, name: &str) -> bool {
    let wanted = input_version_tags(input) & LANGUAGES;
    let actual = version_tags(name) & LANGUAGES;
    wanted != 0 && actual != 0 && wanted & actual == 0
}

impl Identity {
    pub(in crate::lyrics) fn lyrics_conflict(&self, lyrics: &Lyrics) -> bool {
        // 英文歌名、纯汉字歌名都不能单独证明演唱语言。混合版不做单语判定。
        let language = self.tags & LANGUAGES;
        if language.count_ones() != 1 {
            return false;
        }
        let mut han = 0;
        let mut kana = 0;
        let mut hangul = 0;
        let mut latin = 0;
        // 只统计原文；已有的逐行翻译不参与。
        for ch in lyrics
            .lines
            .iter()
            .flat_map(|line| line.text.chars())
            .chain(lyrics.plain_text.as_deref().unwrap_or_default().chars())
        {
            match ch {
                '㐀'..='䶿' | '一'..='鿿' => han += 1,
                'ぁ'..='ゖ' | 'ァ'..='ヺ' | 'ｦ'..='ﾝ' => kana += 1,
                '가'..='힣' | 'ㄱ'..='ㅣ' => hangul += 1,
                'a'..='z' | 'A'..='Z' => latin += 1,
                _ => {}
            }
        }
        let total = han + kana + hangul + latin;
        let expected = match language {
            TAG_KOREAN => hangul,
            TAG_JAPANESE => kana,
            TAG_ENGLISH => latin,
            _ => han,
        };
        // 短句、夹杂外语和同轴双语歌词不作强判。日文正文通常同时含假名与汉字。
        let dominant = (han + kana).max(hangul).max(latin);
        let missing = if language == TAG_JAPANESE {
            kana == 0
        } else {
            expected * 10 < total
        };
        total >= 8
            && dominant * 5 >= total * 4
            && (missing || language & CHINESE != 0 && kana * 4 >= total)
    }
}
