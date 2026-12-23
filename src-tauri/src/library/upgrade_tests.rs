//! 用合成的 v1.1.0 数据目录验证升级。字段形状按 v1.1.0 标签的源码核对。
use super::{backup, favorites, history, playback_state, playlists, TrackSnapshotInput};
use crate::storage::{lock_storage, read, set_test_root, write_bytes_atomic};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};

pub(super) const A: &str = "BV1rW4y1Q7o7";
pub(super) const B: &str = "BV1GF4X6MEb1";
pub(super) const C: &str = "BV1gB7m6eEHm";
pub(super) const PLAYLIST: &str = "1764000000000-00000000000000000000000000000001";
const COLLECTION: &str = "6f1c1f0e-3c55-4b64-9b8a-0d8f6f0c1a11";
const T: u64 = 1_764_000_000_000;
const KEY: &str = "sk-synthetic-1234";
const PROTECTED_V1: &[u8] = b"{\"version\":1,\"items\":[]}";

fn track(bvid: &str, offset: u64) -> Value {
    json!({
        "bvid": bvid, "title": format!("标题 {bvid}"), "uploader": "UP",
        "thumbnailUrl": "https://example.test/cover.jpg", "durationSeconds": 240,
        "addedAt": (T + offset).to_string(),
    })
}

pub(super) fn input(bvid: &str) -> TrackSnapshotInput {
    TrackSnapshotInput {
        bvid: bvid.into(),
        title: format!("标题 {bvid}"),
        uploader: "UP".into(),
        music_metadata: None,
        thumbnail_url: "https://example.test/cover.jpg".into(),
        duration_seconds: 240,
    }
}

fn fixture() -> Vec<(&'static str, Value)> {
    let now = super::now_millis_u64();
    let binding = |id: &str, source: &str, confidence: f64| {
        json!({
            "song_id": id, "song_name": "晴天", "singer": "周杰伦",
            "source": source, "confidence": confidence, "checked_at": T / 1000,
        })
    };
    let search_items = |saved: &str| {
        json!({
            "keyword": "晴天", "tids": 0, "sortMode": "totalrank", "items": [],
            "page": 1, "hasMore": true, saved: T,
        })
    };
    vec![
        (
            "favorites.json",
            json!({"version": 1, "items": [track(A, 2), track(B, 1)]}),
        ),
        (
            "playlists.json",
            json!({"version": 1, "playlists": [
                {"id": PLAYLIST, "name": "通勤", "createdAt": T.to_string(),
                 "items": [track(B, 3), track(C, 4)]},
                {"id": "1764000000001-00000000000000000000000000000002", "name": "空歌单",
                 "createdAt": (T + 1).to_string(), "items": []},
            ]}),
        ),
        (
            "play-history.json",
            json!({"version": 1, "items": [
                {"bvid": A, "title": "标题 A", "uploader": "UP", "thumbnailUrl": "",
                 "durationSeconds": 240, "lastPlayedAt": (T + 9).to_string(), "count": 3,
                 "lastCid": 11, "lastPage": 2, "lastPartName": "第二P"},
                {"bvid": B, "title": "标题 B", "uploader": "UP", "thumbnailUrl": "",
                 "durationSeconds": 240, "lastPlayedAt": T.to_string(), "count": 1,
                 "lastCid": null, "lastPage": null, "lastPartName": null},
            ]}),
        ),
        (
            "search-history.json",
            json!({"version": 1, "items": [
                {"keyword": "晴天", "searchedAt": T.to_string(), "count": 2},
            ]}),
        ),
        (
            "search_state.json",
            json!({"version": 1, "history": [{"keyword": "晴天", "searchedAt": T}],
                   "lastResult": search_items("savedAt")}),
        ),
        (
            "playback-state.json",
            json!({"version": 1, "queue": [track(A, 2), track(B, 1)], "currentIndex": 1,
                   "positionSeconds": 42.5, "page": 2, "cid": 22, "savedAt": T / 1000}),
        ),
        (
            "unavailable-tracks.json",
            json!({"version": 1, "items": [{"bvid": C, "reason": "视频不存在", "markedAt": T}]}),
        ),
        (
            "disabled-pages.json",
            json!({"version": 1, "videos": {A: [22, 33]}}),
        ),
        (
            "shortcuts.json",
            json!({"version": 1, "bindings": {"previous": null, "playPause": "Ctrl+Alt+P",
                   "next": null, "volumeUp": null, "volumeDown": null}}),
        ),
        (
            "loudness.json",
            json!({"version": 1, "items": [
                {"key": format!("{A}:11:30280"), "lufs": -12.5, "measuredAt": T},
                {"key": format!("{A}:11"), "lufs": -9.0, "measuredAt": T},
            ]}),
        ),
        (
            "ai-config.json",
            json!({"version": 1, "api_format": "anthropic-messages",
                   "base_url": "https://example.test/v1", "model": "m", "api_key": KEY}),
        ),
        (
            "recommendations.json",
            json!({"version": 1, "generated_at": T / 1000, "description": "安静的歌", "items": [
                {"bvid": A, "title": "标题 A", "uploader": "UP", "thumbnailUrl": "",
                 "durationSeconds": 240, "playCount": 42, "pubdate": 123},
            ]}),
        ),
        (
            "lyrics-offsets.json",
            json!({"version": 1, "offsets": {format!("{A}:11"): -350, format!("{B}:22"): 0}}),
        ),
        (
            "lyrics-bindings.json",
            json!({"version": 1, "bindings": {
                format!("{A}:11"): binding("100", "manual", 1.0),
                format!("{B}:22"): binding("200", "auto", 0.93),
            }}),
        ),
        (
            "video-pages-cache.json",
            json!({"version": 1, "entries": {A: {"videos": 2, "cached_at": now / 1000,
                   "pages": [{"cid": 11, "page": 1, "part": "一", "duration": 120}],
                   "owner": {"mid": 42}}}}),
        ),
        (
            "cache/audio/index.json",
            json!({"version": 1, "maxBytes": 1_073_741_824u64, "enabled": true, "items": [],
                   "qualityMemos": {format!("{A}:11:highest"):
                       {"audioId": 30280, "recordedAt": now}}}),
        ),
    ]
}

/// 写入一份完整的 v1.1.0 数据目录。
pub(super) fn write_fixture(root: &Path) {
    let guard = lock_storage().unwrap();
    std::fs::create_dir_all(root.join("cache/audio")).unwrap();
    for (name, value) in fixture() {
        let mut bytes = serde_json::to_vec_pretty(&value).unwrap();
        bytes.push(b'\n');
        write_bytes_atomic(&guard, &root.join(name), &bytes).unwrap();
    }
}

fn collection_favorites() -> Value {
    json!({"version": 2, "items": [
        {"kind": "video", "entryId": format!("video:{}", A.to_lowercase()), "video": track(A, 2)},
        {"kind": "collection", "entryId": COLLECTION, "collectionId": 31, "anchorBvid": A,
         "title": "测试合集", "thumbnailUrl": "", "videoCount": 2, "addedAt": T.to_string(),
         "snapshot": {"fetchedAt": T.to_string(), "items": [track(A, 0), track(C, 0)]},
         "sourceStatus": "active"},
    ]})
}

struct Root(PathBuf);

impl Root {
    fn new() -> Self {
        let root = super::test_support::test_path().with_extension("dir");
        std::fs::create_dir_all(&root).unwrap();
        Self(root)
    }

    fn v1_1_0() -> Self {
        let root = Self::new();
        write_fixture(&root.0);
        set_test_root(root.0.clone());
        root
    }

    fn write(&self, name: &str, bytes: &[u8]) {
        write_bytes_atomic(&lock_storage().unwrap(), &self.0.join(name), bytes).unwrap();
    }

    fn bytes(&self, name: &str) -> Vec<u8> {
        read(&lock_storage().unwrap(), self.0.join(name)).unwrap()
    }

    fn json(&self, name: &str) -> Value {
        serde_json::from_slice(&self.bytes(name)).unwrap()
    }

    fn files(&self) -> BTreeMap<String, Vec<u8>> {
        let mut directories = vec![self.0.clone()];
        let mut files = BTreeMap::new();
        while let Some(directory) = directories.pop() {
            for entry in std::fs::read_dir(directory).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    directories.push(path);
                } else {
                    let name = path.strip_prefix(&self.0).unwrap();
                    let name = name.to_string_lossy().replace('\\', "/");
                    let bytes = self.bytes(&name);
                    files.insert(name, bytes);
                }
            }
        }
        files
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// 界面启动与打开各页面时读取的内容，经由正式命令。
async fn app_view() -> Value {
    json!({
        "favorites": favorites::list_favorites().unwrap(),
        "playlists": playlists::list_playlists().unwrap(),
        "history": history::get_play_history().unwrap(),
        "searchHistory": history::get_search_history().unwrap(),
        "playback": playback_state::get_playback_state().unwrap(),
        "unavailable": super::unavailable::list_unavailable_tracks().unwrap(),
        "disabledPages": super::disabled_pages::list_disabled_pages().unwrap(),
        "shortcuts": super::shortcut_config::get_shortcuts().unwrap(),
        "loudness": super::loudness_store::get_track_loudness(format!("{A}:11"), Some(30280))
            .unwrap(),
        "ai": crate::ai::get_ai_config().unwrap(),
        "recommendations": crate::ai::get_saved_recommendations().unwrap(),
        "offset": crate::lyrics::get_lyrics_offset(A.into(), 11).await.unwrap(),
        "manualBinding": crate::lyrics::get_lyrics_binding(A.into(), 11).await.unwrap(),
        "autoBinding": crate::lyrics::get_lyrics_binding(B.into(), 22).await.unwrap(),
        "videoPages": crate::lyrics::get_cached_video_pages(vec![A.into()]).unwrap(),
    })
}

#[tokio::test]
async fn upgrade_from_v1_1_0_reads_everything_without_rewriting_files() {
    let root = Root::v1_1_0();
    let before = root.files();
    let view = app_view().await;
    let source = |name: &str| {
        let (_, value) = fixture()
            .into_iter()
            .find(|(file, _)| *file == name)
            .unwrap();
        value
    };
    let bvids = |items: &Value| -> Vec<String> {
        let items = items.as_array().unwrap().iter();
        items
            .map(|item| item["video"]["bvid"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(bvids(&view["favorites"]), [A, B]);
    assert_eq!(view["favorites"][0]["video"], track(A, 2));
    assert_eq!(view["playlists"][0]["name"], "通勤");
    assert_eq!(bvids(&view["playlists"][0]["items"]), [B, C]);
    assert_eq!(view["playlists"][1]["items"], json!([]));
    assert_eq!(view["history"], source("play-history.json")["items"]);
    assert_eq!(
        view["searchHistory"],
        source("search-history.json")["items"]
    );
    assert_eq!(view["playback"], source("playback-state.json"));
    assert_eq!(
        view["unavailable"],
        source("unavailable-tracks.json")["items"]
    );
    assert_eq!(
        view["disabledPages"],
        source("disabled-pages.json")["videos"]
    );
    assert_eq!(view["shortcuts"], source("shortcuts.json"));
    assert_eq!(view["loudness"], -12.5);
    assert_eq!(view["ai"]["model"], "m");
    assert_eq!(view["ai"]["hasKey"], true);
    assert_eq!(view["recommendations"]["description"], "安静的歌");
    assert_eq!(view["recommendations"]["items"][0]["bvid"], A);
    assert_eq!(view["offset"], -350);
    let bindings = &source("lyrics-bindings.json")["bindings"];
    assert_eq!(view["manualBinding"], bindings[format!("{A}:11")]);
    assert_eq!(view["autoBinding"], bindings[format!("{B}:22")]);
    assert_eq!(view["videoPages"][A]["pages"][0]["cid"], 11);
    let search = serde_json::to_value(crate::search_state::get_search_state().unwrap()).unwrap();
    assert_eq!(search, source("search_state.json"));
    let audio = serde_json::to_value(crate::audio_cache::get_audio_cache_settings().unwrap());
    assert_eq!(
        audio.unwrap(),
        json!({"enabled": true, "maxBytes": 1_073_741_824u64})
    );
    assert_eq!(root.files(), before);
}

#[tokio::test]
async fn first_writes_after_upgrade_keep_v1_1_0_data() {
    let root = Root::v1_1_0();
    favorites::toggle_favorite(input(C)).unwrap();
    playlists::rename_playlist(PLAYLIST.into(), "上班".into()).unwrap();
    history::record_play(input(A), Some(33), Some(3), Some("第三P".into())).unwrap();
    crate::lyrics::set_lyrics_offset(B.into(), 22, 120)
        .await
        .unwrap();
    crate::lyrics::set_lyrics_binding(B.into(), 22, "300".into(), "稻香".into(), "周杰伦".into())
        .await
        .unwrap();

    let favorites = root.json("favorites.json");
    assert_eq!(favorites["version"], 1); // 没有合集时旧版仍可读取。
    assert_eq!(favorites["items"][0]["bvid"], C);
    assert_eq!(favorites["items"][1], track(A, 2));
    assert_eq!(favorites["items"][2], track(B, 1));
    let playlists = root.json("playlists.json");
    assert_eq!(playlists["version"], 1);
    assert_eq!(playlists["playlists"][0]["id"], PLAYLIST);
    assert_eq!(playlists["playlists"][0]["name"], "上班");
    assert_eq!(
        playlists["playlists"][0]["items"],
        json!([track(B, 3), track(C, 4)])
    );
    let history = root.json("play-history.json");
    assert_eq!(history["items"][0]["count"], 4);
    assert_eq!(history["items"][0]["lastPartName"], "第三P");
    assert_eq!(history["items"][1]["bvid"], B);
    let offsets = root.json("lyrics-offsets.json");
    assert_eq!(offsets["offsets"][format!("{A}:11")], -350);
    assert_eq!(offsets["modes"][format!("{A}:11")], "manual");
    let binding = crate::lyrics::get_lyrics_binding(A.into(), 11).await;
    assert_eq!(binding.unwrap().unwrap().song_id, "100");
}

#[test]
fn collections_and_their_protected_backup_survive_the_first_write() {
    let root = Root::v1_1_0();
    let before = collection_favorites();
    root.write("favorites.json", &serde_json::to_vec(&before).unwrap());
    root.write("favorites.v1.bak.json", PROTECTED_V1);
    favorites::toggle_favorite(input(B)).unwrap();
    let after = root.json("favorites.json");
    assert_eq!(after["version"], 2);
    assert_eq!(after["items"][1], before["items"][0]);
    assert_eq!(after["items"][2], before["items"][1]);
    assert_eq!(root.bytes("favorites.v1.bak.json"), PROTECTED_V1);
}

#[tokio::test]
async fn v1_1_0_data_survives_a_backup_round_trip() {
    let source = Root::v1_1_0();
    let mut expected = app_view().await;
    let output = backup::export_data_at(&source.0, Cursor::new(Vec::new())).unwrap();
    let mut archive = zip::ZipArchive::new(output).unwrap();
    for index in 0..archive.len() {
        let mut contents = Vec::new();
        let mut entry = archive.by_index(index).unwrap();
        entry.read_to_end(&mut contents).unwrap();
        assert!(!contents
            .windows(KEY.len())
            .any(|part| part == KEY.as_bytes()));
    }

    let target = Root::new();
    target.write(
        "ai-config.json",
        br#"{"version":1,"api_format":"openai-chat","base_url":"","model":"","api_key":"sk-local-9999"}"#,
    );
    set_test_root(target.0.clone());
    let zip = archive.into_inner();
    let (_, skipped) = backup::import_data_at(&target.0, zip, |guard, path, bytes| {
        write_bytes_atomic(guard, path, bytes)
    })
    .unwrap();
    assert_eq!(skipped, 0);
    let mut restored = app_view().await;
    assert_eq!(restored["ai"]["model"], "m");
    assert_eq!(target.json("ai-config.json")["api_key"], "sk-local-9999");
    for view in [&mut expected, &mut restored] {
        view["ai"].take(); // Key 只留在各自本机，掩码自然不同。
    }
    assert_eq!(restored, expected);
}
