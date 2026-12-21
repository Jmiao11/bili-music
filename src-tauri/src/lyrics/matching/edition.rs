use super::*;
use crate::lyrics::match_info::VersionTag;

const SPEED: u32 = TAG_SPEED | TAG_SLOWED;
const REUSABLE: u32 = TAG_LIVE | TAG_COVER | TAG_AI_COVER | SPEED;

impl Identity {
    pub(in crate::lyrics) fn labels(&self) -> Vec<VersionTag> {
        use VersionTag::*;
        [
            (TAG_LIVE, Live),
            (TAG_COVER, Cover),
            (TAG_AI_COVER, AiCover),
            (SPEED, SpeedChanged),
            (TAG_INSTRUMENTAL, Instrumental),
            (TAG_BACKING, Backing),
            (TAG_REMIX, Remix),
            (TAG_PIANO, Piano),
            (TAG_GUITAR, Guitar),
            (TAG_ACAPPELLA, Acapella),
            (TAG_ORCHESTRAL, Orchestral),
            (TAG_REMASTER, Remaster),
            (TAG_CLIP, Clip),
            (TAG_ACOUSTIC, Acoustic),
            (TAG_MANDARIN, Mandarin),
            (TAG_CANTONESE, Cantonese),
            (TAG_JAPANESE, Japanese),
            (TAG_KOREAN, Korean),
            (TAG_ENGLISH, English),
        ]
        .into_iter()
        .filter_map(|(bit, label)| (self.tags & bit != 0).then_some(label))
        .collect()
    }

    pub(in crate::lyrics) fn selection(&self, row: &Candidate) -> Option<Eligibility> {
        if self.tags & REUSABLE == 0 {
            if self.pairs[0].1.is_empty() && (self.seconds <= 0 || row.duration <= 0) {
                return None;
            }
            return self.eligible(row);
        }
        if self.performer.is_some() || self.tags & TAG_COVER == 0 && self.original.is_some() {
            if let Some(strict) = self.eligible(row) {
                return Some(strict);
            }
        }
        // 只移除允许复用的版本差异，不跨语种、混音或片段复用。
        if !same_edition(self.tags & !REUSABLE, version_tags(&row.name))
            || self.tags & TAG_CLIP != 0
        {
            return None;
        }
        let title = primary_title(&row.name);
        if title.is_empty() || title != primary_title(&self.pairs[0].0) {
            return None;
        }
        let artist = if self.tags & TAG_COVER != 0 {
            self.original.as_ref()
        } else {
            self.performer.as_ref().or(self.original.as_ref())
        }?;
        (!credits(artist).is_disjoint(&credits(&row.singer))).then_some(Eligibility::OriginalSong)
    }

    pub(in crate::lyrics) fn scale(&self, duration: i64) -> f64 {
        if let Some(rate) = self.speed_ratio {
            if self.seconds > 0 && duration > 0 {
                let actual = self.seconds as f64 / duration as f64;
                if (actual * rate - 1.0).abs() <= 0.03 + f64::EPSILON {
                    return actual;
                }
            }
        }
        1.0
    }
}
