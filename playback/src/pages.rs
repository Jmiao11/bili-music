use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VideoPage {
    pub page: u32,
    pub cid: u64,
    pub part: String,
    pub duration_seconds: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_title: Option<String>,
}

pub type DisabledPages = HashMap<String, HashSet<u64>>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Preferences {
    pub order: String,
    pub limit: usize,
}

pub fn normalize_shuffle_collection_prefs(order: Option<&str>, limit: Option<&str>) -> Preferences {
    Preferences {
        order: if order == Some("sequential") {
            "sequential"
        } else {
            "random"
        }
        .into(),
        limit: match limit {
            Some("1") => 1,
            Some("3") => 3,
            Some("5") => 5,
            Some("10") => 10,
            _ => 0,
        },
    }
}

pub fn is_page_disabled(disabled: &DisabledPages, bvid: &str, cid: u64) -> bool {
    disabled
        .get(&bvid.to_ascii_lowercase())
        .is_some_and(|ids| ids.contains(&cid))
}

pub fn find_enabled_page_index(
    pages: &[VideoPage],
    mut start: isize,
    direction: isize,
    disabled: impl Fn(&VideoPage) -> bool,
) -> Option<usize> {
    while let Some(page) = pages.get(start as usize) {
        if !disabled(page) {
            return Some(start as usize);
        }
        start += direction;
    }
    None
}

pub fn pick_random_enabled_page_index(
    pages: &[VideoPage],
    disabled: impl Fn(&VideoPage) -> bool,
    random: &mut dyn FnMut() -> f64,
) -> Option<usize> {
    let enabled = build_random_page_round(pages, pages.len(), disabled);
    enabled
        .get((random() * enabled.len() as f64) as usize)
        .copied()
}

pub fn build_random_page_round(
    pages: &[VideoPage],
    current: usize,
    disabled: impl Fn(&VideoPage) -> bool,
) -> Vec<usize> {
    (0..pages.len())
        .filter(|&i| i != current && !disabled(&pages[i]))
        .collect()
}

pub fn take_random_page_from_round(
    remaining: &mut Vec<usize>,
    disabled: impl Fn(usize) -> bool,
    random: &mut dyn FnMut() -> f64,
) -> Option<usize> {
    remaining.retain(|&i| !disabled(i));
    if remaining.is_empty() {
        return None;
    }
    Some(remaining.remove((random() * remaining.len() as f64) as usize))
}
