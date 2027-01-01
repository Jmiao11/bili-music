pub(crate) use tests::assert_fixture;

#[cfg(test)]
mod tests {
    use serde::Serialize;
    use std::path::PathBuf;

    pub(crate) fn assert_fixture<T: Serialize>(name: &str, value: &T) {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/contract")
            .join(format!("{name}.json"));
        // Compact JSON has no line endings for core.autocrlf to change.
        let actual = serde_json::to_vec(value).unwrap();
        if std::env::var("UPDATE_CONTRACT_FIXTURES").as_deref() == Ok("1") {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, &actual).unwrap();
        }
        assert_eq!(actual, std::fs::read(&path).unwrap(), "{}", path.display());
    }

    fn track() -> crate::library::TrackSnapshot {
        crate::library::TrackSnapshot {
            music_metadata: None,
            bvid: "BV1234567890".into(),
            title: "曲目".into(),
            uploader: "作者".into(),
            thumbnail_url: "https://example.com/cover.jpg".into(),
            duration_seconds: 120,
            added_at: "1700000000000".into(),
        }
    }

    #[test]
    fn linked_contract_fixtures() {
        use crate::home_feed::personal::{FollowingFeedStatus, FollowingMusicFeedResponse};
        use crate::library::{linked::*, playlists::Playlist};
        use fetch::{AccountFavoriteFolder, AccountFavoriteFoldersResponse, Target};
        let mut link = LinkedSource::new(Target::Favorite(42), true, Some(7));
        link.link_id = "link-1".into();
        link.source_title = Some("私密收藏夹".into());
        link.linked_at = 1700000000000;
        link.last_refreshed_at = Some(1700000001000);
        link.source_tracks
            .insert("video:bv1234567890".into(), LinkedTrackPresence::Active);
        link.track_decisions
            .insert("video:bv0000000001".into(), LinkedTrackDecision::Excluded);
        let playlist = Playlist {
            id: "playlist-1".into(),
            name: "关联歌单".into(),
            created_at: link.linked_at.to_string(),
            items: vec![track().into()],
            source: None,
            linked_source: Some(link),
        };
        assert_fixture("playlist-linked", &playlist);
        assert_fixture(
            "account-favorite-folders",
            &AccountFavoriteFoldersResponse {
                created: vec![AccountFavoriteFolder {
                    selected: None,
                    kind: LinkedSourceKind::Fav,
                    media_id: Some("42".into()),
                    target_mid: None,
                    collection_id: None,
                    title: "私密收藏夹".into(),
                    count: 1,
                    is_private: true,
                    cover_url: None,
                    url: Target::Favorite(42).url(),
                }],
                collected: vec![AccountFavoriteFolder {
                    selected: None,
                    kind: LinkedSourceKind::Season,
                    media_id: None,
                    target_mid: Some(11),
                    collection_id: Some("12".into()),
                    title: "合集".into(),
                    count: 2,
                    is_private: false,
                    cover_url: Some("https://example.com/cover.jpg".into()),
                    url: Target::Season(11, 12).url(),
                }],
            },
        );
        for (some, suffix) in [(true, "some"), (false, "none")] {
            assert_fixture(
                &format!("linked-playlist-result-{suffix}"),
                &LinkedPlaylistResult {
                    playlist: playlist.clone(),
                    playlists: vec![playlist.clone()],
                    added: 1,
                    skipped: 0,
                    complete: !some,
                    warning: some.then(|| "读取不完整".into()),
                },
            );
            let mut result = LinkedPlaylistRefreshResult::empty(
                if some {
                    LinkedRefreshStatus::Incomplete
                } else {
                    LinkedRefreshStatus::UpToDate
                },
                some.then(|| "读取不完整".into()),
            );
            result.playlist = some.then(|| playlist.clone());
            result.playlists = some.then(|| vec![playlist.clone()]);
            assert_fixture(&format!("linked-playlist-refresh-result-{suffix}"), &result);
            assert_fixture(
                &format!("following-music-feed-{suffix}"),
                &FollowingMusicFeedResponse {
                    status: if some {
                        FollowingFeedStatus::Restricted
                    } else {
                        FollowingFeedStatus::Empty
                    },
                    items: if some {
                        vec![crate::ranking::RankingTrack {
                            owner_mid: Some(7),
                            music_metadata: None,
                            bvid: "BV1234567890".into(),
                            title: "曲目".into(),
                            uploader: "作者".into(),
                            thumbnail_url: "https://example.com/cover.jpg".into(),
                            duration_seconds: 120,
                            play_count: Some(42),
                            pubdate: Some(1700000000),
                        }]
                    } else {
                        vec![]
                    },
                    fetched_at: some.then_some(1700000001000),
                    error: some.then(|| "请求受限".into()),
                },
            );
        }
    }

    fn bindings(some: bool) -> crate::library::shortcut_config::ShortcutBindings {
        let value = some.then(|| "Ctrl+Alt+P".to_owned());
        crate::library::shortcut_config::ShortcutBindings {
            previous: value.clone(),
            play_pause: value.clone(),
            next: value.clone(),
            volume_up: value.clone(),
            volume_down: value,
        }
    }

    #[test]
    fn account_contract_fixtures() {
        use crate::account::*;
        use bilibili_music_core::CookieFileStatus;
        let account = AccountStatusView {
            generation: 1,
            status: AccountAuthStatus::Authenticated,
            profile: Some(AccountProfile {
                mid: 12345,
                uname: "示例用户".into(),
                avatar_url: "https://example.com/avatar.jpg".into(),
                level: 5,
                level_exp: Some(15000),
                level_min_exp: Some(10800),
                level_next_exp: Some(28800),
                coins: Some(123.5),
                senior_member: true,
                vip_active: true,
                vip_type: 2,
                vip_label: Some("年度大会员".into()),
                vip_theme: Some("annual".into()),
                vip_due_date: Some(1800000000000),
            }),
            health: AccountSyncHealth::Restricted,
            notice: Some("账号状态刷新暂时受限，请稍后再试".into()),
            active_playback_source: "account".into(),
            cookies_file_state: CookieFileStatus::Valid,
            checked_at: Some(1700000000000),
        };
        assert_fixture("account-status-view-some", &account);
        assert_fixture(
            "account-status-view-none",
            &AccountStatusView {
                generation: 0,
                status: AccountAuthStatus::Guest,
                profile: None,
                health: AccountSyncHealth::Idle,
                notice: None,
                active_playback_source: "guest".into(),
                cookies_file_state: CookieFileStatus::Missing,
                checked_at: None,
            },
        );
        assert_fixture(
            "qr-login-session",
            &QrLoginSession {
                key: "example-qr".into(),
                qr_size: 25,
                qr_path: "M2 2h7v1h-7z".into(),
            },
        );
        assert_fixture(
            "qr-poll-result-some",
            &QrPollResult {
                status: QrPollStatus::Authenticated,
                message: "登录成功".into(),
                account: Some(AccountStatusView {
                    health: AccountSyncHealth::Ok,
                    notice: None,
                    ..account
                }),
            },
        );
        assert_fixture(
            "qr-poll-result-none",
            &QrPollResult {
                status: QrPollStatus::Waiting,
                message: "请使用哔哩哔哩 App 扫码".into(),
                account: None,
            },
        );
    }

    #[test]
    fn public_dto_output_contract_fixtures() {
        use crate::library::{
            favorites, history, playback_state, playlists, shortcut_config, unavailable,
        };
        use crate::lyrics::match_info::{
            Evidence, MatchInfo, Recording, SongIdentity, Synchronization, VersionTag,
        };
        use crate::lyrics::{Candidate, ScoredCandidate};

        assert_fixture(
            "audio-response",
            &crate::resolve::AudioResponse {
                measured_lufs: Some(-9.5),
                audio_id: Some(30280),
                available_audio_ids: vec![30280, 30232, 30216],
                audio_bitrates: [(30280, 319), (30232, 133), (30216, 67)].into(),
                is_fallback: false,
                audio_url: "http://127.0.0.1:1234/audio/token".into(),
                title: "曲目".into(),
                uploader: "作者".into(),
                thumbnail_url: "https://example.com/cover.jpg".into(),
                duration_seconds: 120.5,
            },
        );
        assert_fixture(
            "video-page",
            &crate::guest_playurl::VideoPage {
                page: 1,
                cid: 123,
                part: "分P".into(),
                duration_seconds: 120,
                video_title: "原视频标题".into(),
            },
        );
        assert_fixture("track-snapshot", &track());
        assert_fixture(
            "library-entry-video",
            &crate::library::entries::LibraryEntry::from(track()),
        );
        assert_fixture(
            "library-collection",
            &crate::library::entries::tests::collection(),
        );
        assert_fixture(
            "library-entry-collection",
            &crate::library::entries::LibraryEntry::Collection {
                entry_id: "collection-reference-31".to_owned(),
                collection: crate::library::entries::tests::collection(),
            },
        );
        assert_fixture(
            "collection-page",
            &crate::lyrics::CollectionPage {
                items: Vec::new(),
                total: 2,
                has_more: false,
                snapshot: Some(crate::library::entries::tests::collection()),
            },
        );
        assert_fixture(
            "favorite-toggle-result",
            &favorites::FavoriteToggleResult {
                favorited: true,
                items: vec![track().into()],
            },
        );
        assert_fixture(
            "playlist",
            &playlists::Playlist {
                id: "playlist-1".into(),
                name: "歌单".into(),
                created_at: "1700000000000".into(),
                linked_source: None,
                source: None,
                items: vec![track().into()],
            },
        );
        assert_fixture(
            "search-history-item",
            &history::SearchHistoryItem {
                keyword: "音乐".into(),
                searched_at: "1700000000000".into(),
                count: 2,
            },
        );
        assert_fixture(
            "play-history-item",
            &history::PlayHistoryItem {
                music_metadata: None,
                bvid: "BV1234567890".into(),
                title: "曲目".into(),
                uploader: "作者".into(),
                thumbnail_url: "https://example.com/cover.jpg".into(),
                duration_seconds: 120,
                last_played_at: "1700000000000".into(),
                count: 2,
                last_cid: None,
                last_page: None,
                last_part_name: None,
            },
        );
        assert_fixture(
            "unavailable-track",
            &unavailable::UnavailableTrack {
                bvid: "BV1234567890".into(),
                reason: "不可用".into(),
                marked_at: 1700000000000,
            },
        );
        assert_fixture(
            "purge-result",
            &unavailable::PurgeResult {
                removed_favorites: 1,
                removed_playlist_items: 2,
                cleared_marks: 1,
            },
        );
        for some in [true, false] {
            let suffix = if some { "some" } else { "none" };
            assert_fixture(
                &format!("search-video-{suffix}"),
                &crate::search::SearchVideo {
                    bvid: "BV1234567890".into(),
                    title: "曲目".into(),
                    uploader: "作者".into(),
                    thumbnail_url: "https://example.com/cover.jpg".into(),
                    duration_seconds: 120,
                    play_count: some.then_some(42),
                    pubdate: some.then_some(1700000000),
                    skip_channel: some,
                    collection_rank: some.then_some(1),
                },
            );
            assert_fixture(
                &format!("ranking-track-{suffix}"),
                &crate::ranking::RankingTrack {
                    owner_mid: None,
                    music_metadata: None,
                    bvid: "BV1234567890".into(),
                    title: "曲目".into(),
                    uploader: "作者".into(),
                    thumbnail_url: "https://example.com/cover.jpg".into(),
                    duration_seconds: 120,
                    play_count: some.then_some(42),
                    pubdate: some.then_some(1700000000),
                },
            );
            assert_fixture(
                &format!("playback-state-{suffix}"),
                &playback_state::PlaybackState {
                    version: 1,
                    queue: vec![track().into()],
                    current_index: 0,
                    position_seconds: 12.5,
                    page: some.then_some(1),
                    cid: some.then_some(123),
                    saved_at: 1700000000000,
                    traversal: None,
                },
            );
            assert_fixture(&format!("shortcut-bindings-{suffix}"), &bindings(some));
            let mut shortcuts = shortcut_config::Shortcuts::default();
            shortcuts.bindings = bindings(some);
            assert_fixture(&format!("shortcuts-{suffix}"), &shortcuts);
            assert_fixture(
                &format!("ai-config-view-{suffix}"),
                &crate::ai::AiConfigView {
                    api_format: "openai-chat-completions".into(),
                    base_url: "https://example.com/v1".into(),
                    model: "model".into(),
                    has_key: some,
                    key_hint: some.then(|| "***1234".into()),
                },
            );
            assert_fixture(
                &format!("video-meta-{suffix}"),
                &crate::lyrics::VideoMeta {
                    music_metadata: None,
                    title: "视频".into(),
                    desc: "说明".into(),
                    duration: 120,
                    videos: 1,
                    bgm_name: some.then(|| "音乐".into()),
                    pages: vec![page_meta()],
                    collection: some.then(|| crate::lyrics::CollectionSummary {
                        id: 42,
                        title: "合集".into(),
                        total: 2,
                    }),
                    owner: some.then_some(crate::lyrics::VideoOwner { mid: 42 }),
                },
            );
            assert_fixture(
                &format!("resolve-outcome-{suffix}"),
                &crate::lyrics::ResolveOutcome {
                    more: false,
                    retryable: false,
                    status: if some { "bound" } else { "matched" }.into(),
                    song_id: "song-1".into(),
                    song_name: "歌曲".into(),
                    singer: "歌手".into(),
                    lyrics: some.then(lyrics),
                    offset_ms: 100,
                    used_keyword: "歌曲".into(),
                    candidates: vec![scored_candidate()],
                    match_info: some.then(|| MatchInfo {
                        identity: SongIdentity::Confirmed,
                        recording: Recording::OriginalSong,
                        sync: Synchronization::Line,
                        time_scale: 1.05,
                        timeline_source: None,
                        original_timing: false,
                        user_calibrated: true,
                        version_tags: vec![VersionTag::Cover, VersionTag::SpeedChanged],
                        source: Some("vkeys".into()),
                        evidence: vec![Evidence::Title],
                    }),
                },
            );
        }
        assert_fixture(
            "resolve-outcome-pending",
            &crate::lyrics::ResolveOutcome {
                more: false,
                retryable: false,
                status: "candidates".into(),
                song_id: String::new(),
                song_name: String::new(),
                singer: String::new(),
                lyrics: None,
                offset_ms: 0,
                used_keyword: "歌曲".into(),
                candidates: vec![scored_candidate()],
                match_info: Some(MatchInfo {
                    identity: SongIdentity::Pending {
                        best_candidate: candidate(),
                    },
                    version_tags: vec![VersionTag::Live],
                    source: Some("vkeys".into()),
                    evidence: vec![Evidence::Title],
                    ..MatchInfo::default()
                }),
            },
        );
        assert_fixture(
            "ai-connection-test-result",
            &crate::ai::AiConnectionTestResult {
                ok: true,
                message: "连接成功".into(),
            },
        );
        assert_fixture("lyrics", &lyrics());
        assert_fixture("page-meta", &page_meta());
        assert_fixture(
            "cached-video-pages",
            &crate::lyrics::CachedVideoPages {
                music_metadata: None,
                videos: 1,
                pages: vec![page_meta()],
                cached_at: 1700000000000,
                owner: None,
            },
        );
        assert_fixture(
            "lyrics-binding",
            &crate::lyrics::LyricsBinding {
                song_id: "song-1".into(),
                song_name: "歌曲".into(),
                singer: "歌手".into(),
                source: "manual".into(),
                confidence: 0.9,
                checked_at: 1700000000000,
            },
        );
        assert_fixture("candidate", &candidate());
        assert_fixture("scored-candidate", &scored_candidate());

        fn lyrics() -> crate::lyrics::Lyrics {
            crate::lyrics::Lyrics::parse("[00:01.00]歌词".into(), "译文".into(), "")
        }
        fn page_meta() -> crate::lyrics::PageMeta {
            crate::lyrics::PageMeta {
                cid: 123,
                page: 1,
                part: "分P".into(),
                duration: 120,
            }
        }
        fn candidate() -> Candidate {
            Candidate {
                instrumental: false,
                song_id: "song-1".into(),
                name: "歌曲".into(),
                singer: "歌手".into(),
                duration: 120,
            }
        }
        fn scored_candidate() -> ScoredCandidate {
            ScoredCandidate {
                candidate: candidate(),
                score: 0.9,
            }
        }
    }

    #[test]
    fn lyrics_match_contract_defaults_and_pending_candidate() {
        use crate::lyrics::match_info::{Recording, SongIdentity, Synchronization};
        use crate::lyrics::ResolveOutcome;
        let legacy: ResolveOutcome = serde_json::from_str(include_str!(
            "../../tests/fixtures/contract/resolve-outcome-none.json"
        ))
        .unwrap();
        assert_eq!(legacy.offset_ms, 100);
        assert!(legacy.match_info.is_none());
        let unknown = legacy.match_info.unwrap_or_default();
        assert!(matches!(unknown.identity, SongIdentity::Unknown));
        assert!(matches!(unknown.recording, Recording::Unknown));
        assert!(matches!(unknown.sync, Synchronization::Unknown));
        assert_eq!(unknown.time_scale, 1.0);
        assert!(!unknown.user_calibrated);
        assert!(
            unknown.source.is_none()
                && unknown.evidence.is_empty()
                && unknown.version_tags.is_empty()
        );

        let calibrated: ResolveOutcome = serde_json::from_str(include_str!(
            "../../tests/fixtures/contract/resolve-outcome-some.json"
        ))
        .unwrap();
        let info = calibrated.match_info.unwrap();
        assert!(matches!(info.identity, SongIdentity::Confirmed));
        assert!(matches!(info.recording, Recording::OriginalSong));
        assert!(info.user_calibrated);
        assert_eq!((info.time_scale, calibrated.offset_ms), (1.05, 100));

        let mut pending: serde_json::Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/contract/resolve-outcome-pending.json"
        ))
        .unwrap();
        let result: ResolveOutcome = serde_json::from_value(pending.clone()).unwrap();
        let SongIdentity::Pending { best_candidate } = result.match_info.unwrap().identity else {
            panic!("expected pending identity");
        };
        assert_eq!(
            best_candidate.song_id,
            result.candidates[0].candidate.song_id
        );
        assert!(result.lyrics.is_none() && result.song_id.is_empty());
        pending["matchInfo"]["identity"]
            .as_object_mut()
            .unwrap()
            .remove("bestCandidate");
        assert!(serde_json::from_value::<ResolveOutcome>(pending).is_err());
    }

    #[test]
    fn lyrics_match_sources_round_trip_without_a_provider_enum() {
        use crate::lyrics::match_info::MatchInfo;
        for source in ["vkeys", "lrclib", "import", "future-source"] {
            let info: MatchInfo =
                serde_json::from_value(serde_json::json!({ "source": source })).unwrap();
            assert_eq!(info.source.as_deref(), Some(source));
            assert_eq!(serde_json::to_value(info).unwrap()["source"], source);
        }
        assert!(serde_json::to_value(MatchInfo::default()).unwrap()["source"].is_null());
    }

    #[test]
    fn partial_match_info_defaults_only_missing_fields() {
        use crate::lyrics::match_info::{MatchInfo, Recording, SongIdentity, Synchronization};
        for (json, original) in [("{}", false), (r#"{"recording":"originalSong"}"#, true)] {
            let info: MatchInfo = serde_json::from_str(json).unwrap();
            assert!(matches!(info.identity, SongIdentity::Unknown));
            assert!(matches!(info.sync, Synchronization::Unknown));
            assert_eq!(matches!(info.recording, Recording::OriginalSong), original);
            assert_eq!(info.time_scale, 1.0);
            assert!(!info.user_calibrated);
        }
        assert!(serde_json::from_str::<MatchInfo>(r#"{"identity":{"state":"pending"}}"#).is_err());
    }

    #[test]
    fn command_input_contract_fixtures_deserialize() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/contract");
        let input: crate::library::TrackSnapshotInput =
            serde_json::from_slice(&std::fs::read(root.join("input-track-snapshot.json")).unwrap())
                .unwrap();
        assert_eq!(input.duration_seconds, 120);
        let _: crate::library::TrackSnapshot =
            serde_json::from_slice(&std::fs::read(root.join("track-snapshot.json")).unwrap())
                .unwrap();
        for suffix in ["some", "none"] {
            let _: crate::library::playback_state::PlaybackState = serde_json::from_slice(
                &std::fs::read(root.join(format!("playback-state-{suffix}.json"))).unwrap(),
            )
            .unwrap();
            let _: crate::library::shortcut_config::ShortcutBindings = serde_json::from_slice(
                &std::fs::read(root.join(format!("shortcut-bindings-{suffix}.json"))).unwrap(),
            )
            .unwrap();
        }
        let _: crate::library::shortcut_config::ShortcutBindings =
            serde_json::from_str("{}").unwrap();
    }

    fn input_duration(
        value: &str,
    ) -> Result<crate::library::TrackSnapshotInput, serde_json::Error> {
        serde_json::from_str(
            &include_str!("../../tests/fixtures/contract/input-track-snapshot.json").replace(
                "\"durationSeconds\":120",
                &format!("\"durationSeconds\":{value}"),
            ),
        )
    }

    #[test]
    fn contract_duration_accepts_and_rounds_without_losing_integer_precision() {
        for (value, expected) in [
            ("0", 0),
            ("-0", 0),
            ("-0.0", 0),
            ("0.4", 0),
            ("0.5", 1),
            ("120.5", 121),
            ("9007199254740993", 9007199254740993),
            ("18446744073709551615", u64::MAX),
            ("18446744073709549568.0", 18446744073709549568),
        ] {
            assert_eq!(
                input_duration(value).unwrap().duration_seconds,
                expected,
                "{value}"
            );
        }
    }

    #[test]
    fn contract_duration_rejects_negative_and_out_of_range_numbers() {
        for value in [
            "-0.1",
            "-0.4",
            "-1",
            "18446744073709551616",
            "18446744073709551616.0",
            "18446744073709551615.9",
            "1e100",
        ] {
            assert!(input_duration(value).is_err(), "{value}");
        }
    }

    #[test]
    fn contract_stored_tracks_and_playback_state_remain_strict() {
        let track = include_str!("../../tests/fixtures/contract/track-snapshot.json")
            .replace("\"durationSeconds\":120", "\"durationSeconds\":120.5");
        assert!(serde_json::from_str::<crate::library::TrackSnapshot>(&track).is_err());
        let state = include_str!("../../tests/fixtures/contract/playback-state-some.json")
            .replace("\"durationSeconds\":120", "\"durationSeconds\":120.5");
        assert!(
            serde_json::from_str::<crate::library::playback_state::PlaybackState>(&state).is_err()
        );
    }
}
