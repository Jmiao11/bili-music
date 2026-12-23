use super::Candidate;
use serde::{Deserialize, Serialize};

#[derive(Default, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SongIdentity {
    #[default]
    Unknown,
    Confirmed,
    Pending {
        #[serde(rename = "bestCandidate")]
        best_candidate: Candidate,
    },
}

#[derive(Clone, Debug, PartialEq, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Recording {
    #[default]
    Unknown,
    SameRecording,
    OriginalSong,
}

#[derive(Clone, Debug, PartialEq, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Synchronization {
    #[default]
    Unknown,
    Word,
    Line,
    Plain,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum VersionTag {
    Mv,
    Live,
    Cover,
    AiCover,
    SpeedChanged,
    Instrumental,
    Backing,
    Remix,
    Piano,
    Guitar,
    Acapella,
    Orchestral,
    Remaster,
    Acoustic,
    Clip,
    Mandarin,
    Cantonese,
    Japanese,
    Korean,
    English,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Evidence {
    PlatformMetadata,
    Title,
    Lexicon,
    Ai,
    ManualBinding,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TimelineSource {
    Original,
    Version,
    Subtitle,
    Manual,
}

#[derive(Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MatchInfo {
    pub identity: SongIdentity,
    pub recording: Recording,
    pub sync: Synchronization,
    // 偏移始终沿用 ResolveOutcome.offset_ms，缩放和用户校准均不改变录音关系。
    pub time_scale: f64,
    pub user_calibrated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeline_source: Option<TimelineSource>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub original_timing: bool,
    pub version_tags: Vec<VersionTag>,
    pub source: Option<String>,
    pub evidence: Vec<Evidence>,
}

impl Default for MatchInfo {
    fn default() -> Self {
        Self {
            identity: SongIdentity::Unknown,
            recording: Recording::Unknown,
            sync: Synchronization::Unknown,
            time_scale: 1.0,
            user_calibrated: false,
            timeline_source: None,
            original_timing: false,
            version_tags: vec![],
            source: None,
            evidence: vec![],
        }
    }
}
