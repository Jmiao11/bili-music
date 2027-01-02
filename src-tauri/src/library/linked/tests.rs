use super::*;
use crate::home_feed::{
    personal::{following, mix_account, FollowingFeedStatus},
    HomeFeed, Mode, Source,
};
use crate::library::{collections, entries, playlists, unavailable};
use axum::{
    http::{HeaderMap, Uri},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};
use std::{collections::VecDeque, fs, path::PathBuf, sync::Mutex as StdMutex};

struct Mock {
    account: AccountService,
    guest: FavoriteImportClient,
    ranking: crate::RankingClient,
    requests: Arc<StdMutex<Vec<(String, bool)>>>,
    root: PathBuf,
}

impl Drop for Mock {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap()
    }
}

impl Mock {
    async fn new(responses: Vec<Value>) -> Self {
        let requests = Arc::new(StdMutex::new(Vec::new()));
        let received = requests.clone();
        let queue = Arc::new(StdMutex::new(VecDeque::from(responses)));
        let app = Router::new().fallback(get(move |uri: Uri, headers: HeaderMap| {
            let queue = queue.clone();
            let received = received.clone();
            async move {
                received
                    .lock()
                    .unwrap()
                    .push((uri.to_string(), headers.contains_key("cookie")));
                Json(
                    queue
                        .lock()
                        .unwrap()
                        .pop_front()
                        .expect("unexpected request"),
                )
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let root = std::env::temp_dir().join(format!("linked-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        storage::set_test_root(root.clone());
        let guard = storage::lock_storage().unwrap();
        storage::write_bytes_atomic(
            &guard,
            &root.join(PLAYLISTS_FILE),
            br#"{"version":1,"playlists":[]}"#,
        )
        .unwrap();
        for file in [
            "favorites.json",
            "play-history.json",
            "unavailable-tracks.json",
        ] {
            storage::write_bytes_atomic(&guard, &root.join(file), br#"{"version":1,"items":[]}"#)
                .unwrap();
        }
        drop(guard);
        let client = Arc::new(crate::GuestPlayurlClient::new().unwrap());
        let mut guest = FavoriteImportClient::new(client.clone()).unwrap();
        guest.test_api = Some(base.clone());
        let account = AccountService::test(&base);
        account.set_test_authenticated(42).await;
        let ranking = crate::RankingClient::new(client).unwrap();
        Self {
            account,
            guest,
            ranking,
            requests,
            root,
        }
    }

    async fn create(&self, target: Target, private: bool) -> LinkedPlaylistResult {
        create(&self.account, &self.guest, target, private, None)
            .await
            .unwrap()
    }
    async fn refresh(&self, id: &str, manual: bool) -> LinkedPlaylistRefreshResult {
        refresh(&self.account, &self.guest, id, manual)
            .await
            .unwrap()
    }
    fn file(&self) -> PlaylistsFile {
        read_playlists(&storage::lock_storage().unwrap()).unwrap()
    }
}

fn ok(data: Value) -> Value {
    json!({"code":0,"data":data})
}
fn video(n: u32) -> Value {
    json!({"bvid":format!("BV{n:010}"),"title":format!("音乐{n}"),"attr":0,"type":2,"duration":120,"owner":{"mid":n,"name":"作者"}})
}
fn fav(rows: Vec<Value>, total: usize, more: bool) -> Value {
    ok(
        json!({"info":{"id":8,"upper":{"mid":42},"media_count":total,"title":"收藏夹"},"medias":rows,"has_more":more}),
    )
}

fn my_folders(count: u64) -> Value {
    ok(json!({"count":count,"list":[{"id":8,"mid":42,"title":"自建","media_count":1,"attr":1}]}))
}

#[tokio::test]
async fn visible_folders_survive_hidden_rows_and_partial_last_page() {
    let m = Mock::new(vec![
        my_folders(3),
        ok(json!({"count":5,"has_more":true,"list":[
            {"id":20,"type":11,"title":"订阅","media_count":2,"attr":0}
        ]})),
        ok(json!({"count":5,"has_more":false,"list":[
            {"id":21,"type":21,"mid":7,"title":"合集","media_count":1}
        ]})),
        my_folders(0),
    ])
    .await;
    let folders = fetch::list(&m.account).await.unwrap();
    assert_eq!(folders.created.len(), 1);
    assert_eq!(folders.collected.len(), 2);
    assert!(m.requests.lock().unwrap()[2].0.contains("pn=2"));
    assert!(matches!(
        fetch::list(&m.account).await,
        Err(ApiError::Invalid)
    ));
}

#[tokio::test]
async fn collected_errors_keep_created_except_for_login_and_restriction() {
    for (response, expected) in [
        (ok(json!({"count":2,"list":null})), None),
        (json!({"code":-500}), None),
        (json!({"code":-403}), None),
        (json!({"code":-101}), Some(ApiError::Login)),
        (json!({"code":-352}), Some(ApiError::Restricted)),
    ] {
        let m = Mock::new(vec![my_folders(1), response]).await;
        let result = fetch::list(&m.account).await;
        if let Some(error) = expected {
            assert_eq!(result.err(), Some(error));
        } else {
            let folders = result.unwrap();
            assert_eq!(folders.created.len(), 1);
            assert!(folders.collected.is_empty());
        }
    }
}

#[tokio::test]
async fn guest_data_is_paced_after_failure_and_never_uses_account() {
    let m = Mock::new(vec![json!({"code":-352}), ok(json!({}))]).await;
    assert_eq!(
        m.guest.public_data("/x/series/archives").await,
        Err(ApiError::Restricted)
    );
    let start = std::time::Instant::now();
    m.guest.public_data("/x/web-interface/view").await.unwrap();
    assert!(start.elapsed() >= std::time::Duration::from_millis(150));
    assert_eq!(
        *m.requests.lock().unwrap(),
        [
            ("/x/series/archives".into(), false),
            ("/x/web-interface/view".into(), false)
        ]
    );
}

#[tokio::test]
async fn unchanged_presence_keeps_seen_clock_and_private_fallback_checks_session() {
    use LinkedRefreshStatus::*;
    let full = fav(vec![video(1)], 1, false);
    let empty = fav(vec![], 0, false);
    let m = Mock::new(vec![
        full.clone(),
        full.clone(),
        empty.clone(),
        empty,
        full,
        json!({"code":-403}),
        json!({"code":-403}),
    ])
    .await;
    let pl = m.create(Target::Favorite(8), false).await.playlist;
    let id = &pl.id;
    let key = link_time_key(
        id,
        &pl.linked_source.unwrap().link_id,
        "seen",
        "video:bv0000000001",
    );
    let initial = m.file().times[&key];
    assert_eq!(m.refresh(id, true).await.status, UpToDate);
    assert_eq!(m.file().times[&key], initial);
    assert_eq!(m.refresh(id, true).await.marked_removed, 1);
    let removed = m.file().times[&key];
    assert!(removed > initial);
    assert_eq!(m.refresh(id, true).await.status, UpToDate);
    assert_eq!(m.file().times[&key], removed);
    assert_eq!(m.refresh(id, true).await.restored, 1);
    let before = m.file();
    assert!(before.times[&key] > removed);
    m.account.logout().await.unwrap();
    assert_eq!(m.refresh(id, true).await.status, NeedsLogin);
    m.account.set_test_authenticated(7).await;
    assert_eq!(m.refresh(id, true).await.status, PermissionDenied);
    assert_eq!(m.file(), before);
    assert!(m
        .requests
        .lock()
        .unwrap()
        .iter()
        .all(|(_, cookie)| !*cookie));
}

#[test]
fn source_url_allowlist_and_interval() {
    for target in [
        Target::Favorite(1),
        Target::Season(1, 2),
        Target::Series(1, 3),
        Target::ToView,
    ] {
        assert_eq!(fetch::parse_source(&target.url()), Ok(target))
    }
    for (name, target) in [
        ("collectiondetail", Target::Season(1, 2)),
        ("seriesdetail", Target::Series(1, 2)),
    ] {
        assert_eq!(
            fetch::parse_source(&format!(
                "https://space.bilibili.com/1/channel/{name}?sid=2"
            )),
            Ok(target)
        )
    }
    for bad in [
        "https://b23.tv/s",
        "http://www.bilibili.com/list/ml1",
        "https://user@www.bilibili.com/list/ml1",
        "https://www.bilibili.com:443/list/ml1",
        "https://space.bilibili.com/1/lists/2?type=season&type=series",
        "https://www.bilibili.com/video/BV0000000001",
        "https://www.bilibili.com.evil.test/list/ml1",
        "https://space.bilibili.com/1/channel/seriesdetail?sid=0",
    ] {
        assert!(fetch::parse_source(bad).is_err())
    }
    let mut link = LinkedSource::new(Target::Favorite(1), false, None);
    let now = now_millis_u64();
    for (at, recent) in [
        (now + 60001, false),
        (now + 60000, true),
        (now - 21_600_000, false),
        (now - 21_599_999, true),
    ] {
        link.last_refreshed_at = Some(at);
        assert_eq!(link.recent(now), recent)
    }
}

#[tokio::test]
async fn private_folders_import_refresh_reorder_decisions_and_unlink() {
    use LinkedRefreshStatus::*;
    let mut invalid = video(2);
    invalid["attr"] = json!(9);
    let m=Mock::new(vec![
        ok(json!({"count":1,"list":[{"id":8,"mid":42,"title":"私密","media_count":2,"attr":3}]})),
        ok(json!({"count":3,"list":[{"id":11,"type":11,"title":"公开","media_count":1,"attr":2},{"id":12,"type":21,"mid":13,"title":"合集","media_count":4},{"id":13,"type":99}]})),
        fav(vec![video(1),video(2)],3,true),
        fav(vec![video(1),video(2)],2,false),
        fav(vec![invalid,video(3)],2,false),
        fav(vec![video(1),video(2),video(3)],3,false),
        fav(vec![video(1),video(2),video(3)],3,false),
    ]).await;
    let folders = fetch::list(&m.account).await.unwrap();
    assert!(folders.created[0].is_private);
    assert_eq!(folders.collected.len(), 2);
    assert_eq!(folders.collected[1].kind, LinkedSourceKind::Season);
    let existing = (100..299).map(|n| format!("BV{n:010}")).collect();
    let page = crate::fav_import::account_page(&m.account, "8".into(), 1, existing)
        .await
        .unwrap();
    let page = serde_json::to_value(page).unwrap();
    assert_eq!(page["truncated"], true);
    assert_eq!(page["hasMore"], false);
    let created = m.create(Target::Favorite(8), true).await;
    assert!(created.complete);
    let id = created.playlist.id;
    assert_eq!(m.refresh(&id, false).await.status, UpToDate);
    assert_eq!(m.requests.lock().unwrap().len(), 4);
    playlists::reorder_playlist_item(id.clone(), 1, 0).unwrap();
    let manual = || {
        serde_json::from_value(json!({"bvid":"BV0000000004","title":"手动","uploader":"歌手","thumbnailUrl":"","durationSeconds":98})).unwrap()
    };
    playlists::add_to_playlist(id.clone(), manual()).unwrap();
    let r = m.refresh(&id, true).await;
    assert_eq!((r.added, r.marked_removed, r.restored), (1, 1, 0));
    let pl = r.playlist.unwrap();
    assert_eq!(
        pl.items
            .iter()
            .map(|e| e.video().unwrap().bvid.clone())
            .collect::<Vec<_>>(),
        [2, 1, 4, 3].map(|n| format!("BV{n:010}"))
    );
    let link = pl.linked_source.unwrap();
    assert_eq!(link.account_mid, Some(42));
    assert_eq!(
        link.source_tracks["video:bv0000000002"],
        LinkedTrackPresence::Active
    );
    assert_eq!(
        link.track_decisions["video:bv0000000004"],
        LinkedTrackDecision::Manual
    );
    assert_eq!(m.refresh(&id, true).await.restored, 1);
    let removed = serde_json::to_value(
        m.file().playlists[0]
            .items
            .iter()
            .find(|e| e.is_video("BV0000000001"))
            .unwrap(),
    )
    .unwrap();
    playlists::remove_from_playlist(id.clone(), "BV0000000001".into()).unwrap();
    unavailable::mark_track_unavailable("BV0000000002".into(), "不可用".into()).unwrap();
    unavailable::purge_unavailable_tracks(vec!["BV0000000002".into()]).unwrap();
    assert_eq!(m.refresh(&id, true).await.added, 0);
    let link = current(&m.file(), &id).unwrap();
    for k in ["video:bv0000000001", "video:bv0000000002"] {
        assert_eq!(link.track_decisions[k], LinkedTrackDecision::Excluded)
    }
    // 撤销移出后不再算手动排除，再移出仍可重新加入。
    playlists::restore_playlist_items(
        id.clone(),
        vec![entries::RestoredEntry {
            index: 0,
            entry: removed,
        }],
    )
    .unwrap();
    assert_eq!(
        current(&m.file(), &id).unwrap().track_decisions["video:bv0000000001"],
        LinkedTrackDecision::Manual
    );
    playlists::remove_from_playlist(id.clone(), "BV0000000001".into()).unwrap();
    let mut readd = manual();
    readd.bvid = "BV0000000001".into();
    playlists::add_to_playlist(id.clone(), readd).unwrap();
    collections::add_collection_videos_to_playlist(id.clone(), entries::tests::collection())
        .unwrap();
    let file = m.file();
    let link = current(&file, &id).unwrap();
    assert_eq!(
        link.track_decisions["video:bv0000000001"],
        LinkedTrackDecision::Manual
    );
    assert_eq!(
        link.track_decisions["video:bv1rw4y1q7o7"],
        LinkedTrackDecision::Manual
    );
    assert!(m.requests.lock().unwrap().iter().all(|(_, auth)| *auth));
    m.account.set_test_authenticated(7).await;
    assert_eq!(m.refresh(&id, true).await.status, NeedsLogin);
    m.account.logout().await.unwrap();
    assert_eq!(m.refresh(&id, true).await.status, NeedsLogin);
    assert_eq!(m.requests.lock().unwrap().len(), 7);
    let before = &file.playlists[0];
    let after = unlink_playlist(id.clone()).unwrap().remove(0);
    assert_eq!(before.items, after.items);
    assert_eq!(before.name, after.name);
    assert!(after.linked_source.is_none());
    assert!(m.file().times.contains_key(&playlist_link_key(&id)));
}

#[tokio::test]
async fn ordinary_archive_import_uses_guest_and_keeps_legacy_playlist() {
    let m = Mock::new(vec![ok(
        json!({"page":{"num":1,"size":20,"total":3},"archives":[video(1),video(2),video(2)]}),
    )])
    .await;
    let url = Target::Series(12, 34).url();
    let page = m
        .guest
        .page(&url, 1, vec!["BV0000000001".into()])
        .await
        .unwrap();
    assert_eq!((page.scanned, page.duplicates, page.items.len()), (3, 2, 1));
    let input = serde_json::from_value(serde_json::to_value(page.items).unwrap()).unwrap();
    let playlist = playlists::create_imported_playlist("普通".into(), input, Some(url)).unwrap();
    assert!(playlist.source.is_none() && playlist.linked_source.is_none());
    assert_eq!(playlist.items.len(), 1);
    assert!(!m.requests.lock().unwrap()[0].1);
}

#[tokio::test]
async fn same_source_auto_is_serialized_and_detach_blocks_late_commit() {
    let m = Mock::new(vec![
        fav(vec![video(1)], 2, false),
        fav(vec![video(1)], 1, false),
        fav(vec![video(1)], 2, true),
        fav(vec![video(2)], 2, false),
    ])
    .await;
    let id = m.create(Target::Favorite(8), false).await.playlist.id;
    let (a, b) = tokio::join!(m.refresh(&id, false), m.refresh(&id, false));
    assert_eq!(a.status, LinkedRefreshStatus::UpToDate);
    assert_eq!(b.status, LinkedRefreshStatus::UpToDate);
    assert_eq!(m.requests.lock().unwrap().len(), 2);
    let (late, _) = tokio::join!(refresh(&m.account, &m.guest, &id, true), async {
        while m.requests.lock().unwrap().len() < 3 {
            tokio::task::yield_now().await
        }
        unlink_playlist(id.clone()).unwrap();
    });
    assert!(late.is_err());
    let file = m.file();
    assert!(file.playlists[0].linked_source.is_none());
    assert_eq!(file.playlists[0].items.len(), 1);
}

#[tokio::test]
async fn incomplete_source_is_not_requested_on_every_automatic_refresh() {
    use LinkedRefreshStatus::*;
    let partial = fav(vec![video(1)], 2, false);
    let m = Mock::new(vec![
        partial.clone(),
        partial,
        fav(vec![video(1)], 1, false),
    ])
    .await;
    let id = m.create(Target::Favorite(8), false).await.playlist.id;
    for _ in 0..3 {
        let result = m.refresh(&id, false).await;
        assert_eq!(result.status, Incomplete);
        assert!(result.message.is_some());
    }
    assert_eq!(m.requests.lock().unwrap().len(), 2);
    assert_eq!(m.refresh(&id, true).await.status, UpToDate);
    assert_eq!(m.requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn guest_lists_and_private_watch_later_use_separate_requests_and_detect_drift() {
    let season = |page, total| {
        ok(
            json!({"page":{"page_num":page,"page_size":1,"total":total},"meta":{"mid":12,"name":"测试"},"archives":[video(page)]}),
        )
    };
    let m=Mock::new(vec![season(1,2),season(2,2),
        ok(json!({"page":{"num":1,"size":20,"total":1},"meta":{"name":"测试"},"archives":[video(1)]})),
        ok(json!({"count":1001,"list":(1..=1001).map(video).collect::<Vec<_>>()})),
        season(1,2),season(2,3)]).await;
    let season = m.create(Target::Season(12, 34), false).await;
    assert!(season.complete);
    assert_eq!(season.added, 2);
    let series = m.create(Target::Series(12, 34), false).await;
    assert_eq!(series.playlist.name, "测试 (2)");
    let watch = m.create(Target::ToView, false).await;
    assert!(!watch.complete);
    assert_eq!(watch.added, 1000);
    let link = watch.playlist.linked_source.unwrap();
    assert!(link.is_private && link.last_refreshed_at.is_none());
    assert_eq!(
        m.refresh(&season.playlist.id, true).await.status,
        LinkedRefreshStatus::Incomplete
    );
    let requests = m.requests.lock().unwrap();
    assert!(requests[0]
        .0
        .contains("/web-space/seasons_archives_list?mid=12&season_id=34"));
    assert!(requests[2]
        .0
        .contains("/x/series/archives?mid=12&series_id=34"));
    assert_eq!(requests[3], ("/x/v2/history/toview".into(), true));
    assert_eq!(
        requests.iter().map(|r| r.1).collect::<Vec<_>>(),
        [false, false, false, true, false, false]
    );
}

#[tokio::test]
async fn incomplete_restricted_failed_and_permission_errors_never_mark_removed() {
    use LinkedRefreshStatus::*;
    let m = Mock::new(vec![
        fav(vec![video(1)], 1, false),
        fav(vec![], 1, false),
        json!({"code":-352}),
        json!({"code":-403}),
        json!({"code":-403}),
        json!({"code":-101}),
        json!({"code":0,"data":{"captcha":"challenge"}}),
        json!({"code":-403}),
        fav(vec![video(1)], 1, false),
    ])
    .await;
    let id = m.create(Target::Favorite(8), false).await.playlist.id;
    let before = current(&m.file(), &id).unwrap();
    for expected in [
        Incomplete,
        Restricted,
        PermissionDenied,
        NeedsLogin,
        Restricted,
    ] {
        let r = m.refresh(&id, true).await;
        assert_eq!(r.status, expected);
        assert_eq!(r.marked_removed, 0);
        assert_eq!(current(&m.file(), &id).unwrap(), before);
    }
    assert_eq!(m.refresh(&id, true).await.status, UpToDate);
    assert!(current(&m.file(), &id).unwrap().is_private);
    assert_eq!(
        m.requests
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1)
            .collect::<Vec<_>>(),
        [false, false, false, false, true, false, false, false, true]
    );
    let account = AccountService::test("http://127.0.0.1:0");
    account.set_test_authenticated(42).await;
    let before = m.file();
    assert_eq!(
        refresh(&account, &m.guest, &id, true).await.unwrap().status,
        Error
    );
    assert_eq!(m.file(), before);
}

fn dynamic(n: u32, ts: u64) -> Value {
    json!({"type":"DYNAMIC_TYPE_AV","modules":{"module_author":{"mid":n,"name":"UP","pub_ts":ts},
      "module_dynamic":{"major":{"archive":{"bvid":format!("BV{n:010}"),"title":"音乐","duration_text":"02:00"}}}}})
}

fn music_dynamic(n: u32, ts: u64) -> Value {
    let mut row = dynamic(n, ts);
    row["modules"]["module_dynamic"]["major"]["archive"]["tid"] = json!(28);
    row
}

fn feed_page(items: Vec<Value>, offset: &str) -> Value {
    ok(json!({"items":items,"has_more":true,"offset":offset}))
}

#[tokio::test]
async fn following_pages_encode_offsets_deduplicate_and_keep_newest_first() {
    let mut short = dynamic(11, 99);
    short["modules"]["module_dynamic"]["major"]["archive"]["duration_text"] = json!("00:59");
    let mut negative = dynamic(12, 98);
    negative["modules"]["module_dynamic"]["major"]["archive"]["title"] = json!("音乐教学");
    let m = Mock::new(vec![
        feed_page(
            vec![short, negative, music_dynamic(1, 1), music_dynamic(2, 2)],
            "a&b",
        ),
        feed_page(vec![music_dynamic(3, 3), music_dynamic(1, 4)], "next"),
        feed_page(vec![music_dynamic(4, 2)], "fourth"),
    ])
    .await;
    let response = following(&m.account, &m.guest, Mode::Auto).await;
    assert_eq!(response.status, FollowingFeedStatus::Ok);
    assert_eq!(
        response
            .items
            .iter()
            .map(|t| t.bvid.as_str())
            .collect::<Vec<_>>(),
        [
            "BV0000000001",
            "BV0000000003",
            "BV0000000002",
            "BV0000000004"
        ]
    );
    let requests = m.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests.iter().all(|(_, auth)| *auth));
    assert!(requests[1].0.ends_with("&offset=a%26b"));
    assert!(requests[2].0.ends_with("&offset=next"));
}

#[tokio::test]
async fn following_stops_at_empty_repeated_cursor_capacity_or_restriction() {
    let m = Mock::new(vec![
        feed_page(vec![music_dynamic(1, 1)], ""),
        feed_page(vec![music_dynamic(2, 2)], "loop"),
        feed_page(vec![music_dynamic(3, 3)], "loop"),
        feed_page(
            (1..=21).map(|n| music_dynamic(n, n as u64)).collect(),
            "more",
        ),
        feed_page(vec![music_dynamic(4, 4)], "risk"),
        json!({"code":-412}),
    ])
    .await;
    for (length, requests) in [(1, 1), (2, 3), (20, 4)] {
        let response = following(&m.account, &m.guest, Mode::Refresh).await;
        assert_eq!(response.items.len(), length);
        assert_eq!(m.requests.lock().unwrap().len(), requests);
    }
    assert_eq!(
        following(&m.account, &m.guest, Mode::Refresh).await.status,
        FollowingFeedStatus::Restricted
    );
    assert_eq!(m.requests.lock().unwrap().len(), 6);
}

#[tokio::test]
async fn recommendations_skip_long_and_negative_cards_before_public_details() {
    let m = Mock::new(vec![
        ok(json!({"isLogin":true,"mid":42,"uname":"UP","wbi_img":{
            "img_url":"https://example.invalid/0123456789abcdef0123456789abcdef.png",
            "sub_url":"https://example.invalid/abcdef0123456789abcdef0123456789.png"
        }})),
        ok(json!({"item":[
            {"goto":"av","bvid":"BV0000000001","title":"音乐","duration":601},
            {"goto":"av","bvid":"BV0000000002","title":"乐评","duration":100},
            {"goto":"av","bvid":"BV0000000003","title":"音乐","duration":600}
        ]})),
        ok(json!({"bvid":"BV0000000003","duration":600,"tid":28,"owner":{"mid":3}})),
    ])
    .await;
    let mut feed = HomeFeed::default()
        .load(&m.ranking, Source::ForYou, Mode::Cache, "2026-12-22".into())
        .await
        .unwrap();
    mix_account(&m.account, &m.guest, Mode::Refresh, &mut feed)
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(feed).unwrap()["section"]["items"][0]["bvid"],
        "BV0000000003"
    );
    let requests = m.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert_eq!(
        requests[2],
        ("/x/web-interface/view?bvid=BV0000000003".into(), false)
    );
}

#[tokio::test]
async fn following_cache_is_scoped_music_only_and_stops_on_challenge() {
    use FollowingFeedStatus::*;
    let feed = ok(json!({"items":[dynamic(3,1),dynamic(2,2),dynamic(1,2),dynamic(1,1)]}));
    let m = Mock::new(vec![
        feed.clone(),
        ok(json!({"bvid":"BV0000000001","pid_v2":1003,"owner":{"mid":1},"duration":60})),
        ok(json!({"bvid":"BV0000000002","tid":28,"owner":{"mid":2},"duration":600})),
        ok(json!({"bvid":"BV0000000003","tid":1,"owner":{"mid":3},"duration":60})),
        feed,
        ok(json!({"items":[dynamic(4,4),dynamic(5,5)]})),
        json!({"code":0,"data":{"ga_data":1}}),
    ])
    .await;
    for mode in [Mode::Auto, Mode::Cache, Mode::Refresh] {
        let r = following(&m.account, &m.guest, mode).await;
        assert_eq!(r.status, Ok);
        assert_eq!(
            r.items.iter().map(|t| t.bvid.as_str()).collect::<Vec<_>>(),
            ["BV0000000001", "BV0000000002"]
        );
    }
    assert_eq!(
        following(&m.account, &m.guest, Mode::Refresh).await.status,
        Restricted
    );
    assert_eq!(
        m.requests
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1)
            .collect::<Vec<_>>(),
        [true, false, false, false, true, true, false]
    );
    m.account.logout().await.unwrap();
    assert_eq!(
        following(&m.account, &m.guest, Mode::Auto).await.status,
        Unauthenticated
    );
    m.account.set_test_authenticated(42).await;
    assert!(following(&m.account, &m.guest, Mode::Cache)
        .await
        .items
        .is_empty());
    assert_eq!(m.requests.lock().unwrap().len(), 7);
    assert!(!m.root.join("home_feed.json").exists());
}

#[tokio::test]
async fn login_rejection_clears_following_and_details_and_budget_is_bounded() {
    let mut responses = vec![ok(
        json!({"items":(1..=24).map(|n|dynamic(n,1)).collect::<Vec<_>>()}),
    )];
    for n in 1..=16 {
        responses.push(ok(json!({"bvid":format!("BV{n:010}"),"title":"音乐","duration":120,"tid":28,"owner":{"mid":n}})))
    }
    responses.push(json!({"code":-101}));
    let m = Mock::new(responses).await;
    let first = following(&m.account, &m.guest, Mode::Auto).await;
    assert_eq!(first.items.len(), 16);
    assert_eq!(m.requests.lock().unwrap().len(), 17);
    let old = m.account.session().await.unwrap();
    let rejected = following(&m.account, &m.guest, Mode::Refresh).await;
    assert_eq!(rejected.status, FollowingFeedStatus::Unauthenticated);
    assert!(rejected.items.is_empty());
    assert!(m.account.authenticated(old).await.is_err());
    assert!(following(&m.account, &m.guest, Mode::Cache)
        .await
        .items
        .is_empty());
}

#[tokio::test]
async fn no_seed_account_music_is_returned_only_in_memory_and_failure_keeps_guest() {
    let m=Mock::new(vec![ok(json!({"isLogin":true,"mid":42,"uname":"UP","vipStatus":0,"vipType":0,"vipDueDate":0,
      "wbi_img":{"img_url":"https://example.invalid/0123456789abcdef0123456789abcdef.png","sub_url":"https://example.invalid/abcdef0123456789abcdef0123456789.png"}})),
      ok(json!({"item":[{"goto":"av","bvid":"BV0000000001","title":"账号候选","duration":100,"tid":28,"owner":{"mid":1}},
      {"goto":"live","bvid":"BV0000000002"}]})),json!({"code":-412})]).await;
    let home = HomeFeed::default();
    let mut feed = home
        .load(&m.ranking, Source::ForYou, Mode::Auto, "2026-12-22".into())
        .await
        .unwrap();
    mix_account(&m.account, &m.guest, Mode::Auto, &mut feed)
        .await
        .unwrap();
    let result = serde_json::to_value(&feed).unwrap();
    assert_eq!(result["available"], true);
    assert_eq!(result["section"]["items"][0]["title"], "账号候选");
    assert!(!storage::read_to_string(
        &storage::lock_storage().unwrap(),
        m.root.join("home_feed.json")
    )
    .unwrap()
    .contains("账号候选"));
    let mut plain = home
        .load(&m.ranking, Source::ForYou, Mode::Cache, "2026-12-22".into())
        .await
        .unwrap();
    let original = serde_json::to_value(&plain).unwrap();
    mix_account(&m.account, &m.guest, Mode::Refresh, &mut plain)
        .await
        .unwrap();
    assert_eq!(serde_json::to_value(&plain).unwrap(), original);
    m.account.logout().await.unwrap();
    mix_account(&m.account, &m.guest, Mode::Auto, &mut plain)
        .await
        .unwrap();
    assert_eq!(m.requests.lock().unwrap().len(), 3);
}
