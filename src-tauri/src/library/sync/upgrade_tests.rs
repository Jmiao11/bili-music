use super::*;
use crate::library::upgrade_tests::{input, write_fixture, A, B, C, PLAYLIST};
use crate::library::{history, playlists};

fn upgraded(server: &DavServer) -> Device {
    let device = Device::new(server);
    write_fixture(&device.root);
    device
}

fn playlist_bvids(device: &Device) -> Vec<String> {
    let mut items: Vec<_> = device.read(PLAYLISTS_FILE)["playlists"][0]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["bvid"].as_str().unwrap().to_owned())
        .collect();
    items.sort();
    items
}

fn sorted_favorites(device: &Device) -> Vec<String> {
    let mut keys = device.favorites();
    keys.sort();
    keys
}

fn assert_library(device: &Device, favorites: &[&str], playlist: &[&str]) {
    let mut expected = expected_keys(favorites);
    expected.sort();
    assert_eq!(sorted_favorites(device), expected);
    let mut expected: Vec<_> = playlist.iter().map(|bvid| (*bvid).to_owned()).collect();
    expected.sort();
    assert_eq!(playlist_bvids(device), expected);
}

/// v1.1.0 回写时只保留它认识的字段，也不更新 sync-meta.json。
fn rewrite_as_v1_1_0(device: &Device, name: &str, change: impl FnOnce(&mut Value)) {
    let mut file = device.read(name);
    let fields = file.as_object_mut().unwrap();
    fields.remove("times");
    fields.remove("positions");
    change(&mut file);
    device.write_bytes(name, &serde_json::to_vec_pretty(&file).unwrap());
}

#[tokio::test]
async fn two_devices_upgraded_from_v1_1_0_merge_without_losing_items() {
    let server = DavServer::start().await;
    let (a, b) = (upgraded(&server), upgraded(&server));
    let offsets = a.read_bytes("lyrics-offsets.json");
    b.toggle_favorite(C);
    crate::storage::set_test_root(a.root.clone());
    playlists::add_to_playlist(PLAYLIST.into(), input(A)).unwrap();
    history::record_play(input(B), None, None, None).unwrap();

    for device in [&a, &b, &a] {
        device.sync().await.unwrap();
    }
    for device in [&a, &b] {
        assert_library(device, &[A, B, C], &[A, B, C]);
        assert_eq!(
            device.read(PLAYLISTS_FILE)["playlists"][1]["name"],
            "空歌单"
        );
        let history = device.read(PLAY_HISTORY_FILE);
        assert_eq!(history["items"][0]["bvid"], B);
        assert_eq!(history["items"][0]["count"], 2);
        assert_eq!(history["items"][1]["count"], 3);
        assert!(device.meta().tombstones.is_empty());
        assert_eq!(device.read_bytes("lyrics-offsets.json"), offsets);
    }
}

#[tokio::test]
async fn using_v1_1_0_between_syncs_does_not_lose_either_side() {
    let server = DavServer::start().await;
    let (a, b) = (upgraded(&server), upgraded(&server));
    for device in [&a, &b, &a] {
        device.sync().await.unwrap();
    }

    // 设备 a 退回 v1.1.0 收藏一首歌；同时设备 b 用新版删一首、加一首。
    wait_past_clock(&a).await;
    rewrite_as_v1_1_0(&a, FAVORITES_FILE, |file| {
        let mut item = file["items"][0].clone();
        item["bvid"] = C.into();
        item["addedAt"] = now_millis_u64().to_string().into();
        file["items"].as_array_mut().unwrap().insert(0, item);
    });
    rewrite_as_v1_1_0(&a, PLAYLISTS_FILE, |_| {});
    b.toggle_favorite(B);
    crate::storage::set_test_root(b.root.clone());
    playlists::add_to_playlist(PLAYLIST.into(), input(A)).unwrap();
    b.sync().await.unwrap();

    // 设备 a 重新升级后继续同步。
    for device in [&a, &b, &a] {
        device.sync().await.unwrap();
    }
    for device in [&a, &b] {
        assert_library(device, &[A, C], &[A, B, C]);
    }
}
