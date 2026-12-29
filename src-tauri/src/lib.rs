#[macro_use]
mod diagnostics;

mod account;
mod ai;
mod appearance;
mod audio_cache;
mod commands;
mod danmaku;
mod desktop_shell;
mod fav_import;
mod guest_playurl;
mod home_feed;
mod http;
mod library;
mod loudness;
mod lyrics;
mod main_window;
#[cfg(target_os = "macos")]
mod mini_hover;
mod mini_player;
mod mobile;
mod playback_android;
mod proxy;
mod ranking;
mod resolve;
mod search;
mod search_state;
mod shortcuts;
#[cfg(desktop)]
mod single_instance;
mod state;
mod storage;
mod taskbar;
mod video;
mod wbi;
mod ytdlp_adapter;

use axum::routing::get;
use axum::Router;
use bilibili_music_core::{bilibili_cookie_path, yt_dlp_path};
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
#[cfg(desktop)]
use tauri::Manager;
use tokio::sync::RwLock;

use appearance::{choose_background_image, load_background_image};
use guest_playurl::GuestPlayurlClient;
use loudness::analyze_track_loudness;
use proxy::{bind_browser_safe_loopback, build_proxy_client, proxy_audio, ProxyState};
use ranking::RankingClient;
use resolve::ResolveCoordinator;
use search::SearchClient;
use state::{AppState, StreamSource};

#[cfg(desktop)]
fn is_nsis() -> bool {
    matches!(
        tauri::utils::platform::bundle_type(),
        Some(tauri::utils::config::BundleType::Nsis)
    )
}

/// 桌面从 main.rs 进来，手机由系统加载动态库后调用。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    diagnostics::install_panic_hook();
    #[cfg(desktop)]
    let Some((_instance_lock, wake)) = single_instance::start() else {
        return;
    };
    // 本地音频代理只给桌面的网页播放器用；安卓的画面代理按需启动。
    let listener = cfg!(desktop).then(|| {
        let listener = bind_browser_safe_loopback().expect("failed to bind the local audio proxy");
        listener
            .set_nonblocking(true)
            .expect("failed to configure the local audio proxy");
        listener
    });
    let port = listener.as_ref().map_or(0, |listener| {
        listener
            .local_addr()
            .expect("failed to read the local audio proxy address")
            .port()
    });

    let proxy = ProxyState {
        client: build_proxy_client().expect("failed to create the audio proxy client"),
        streams: Arc::new(RwLock::new(HashMap::new())),
    };
    let server_proxy = proxy.clone();
    let video_proxy = ProxyState {
        client: proxy.client.clone(),
        streams: Default::default(),
    };
    let root = library::library_root();
    #[cfg(desktop)]
    if let Ok(root) = &root {
        bilibili_music_core::set_desktop_resources(root.clone(), is_nsis());
    }
    let cookie_path = bilibili_cookie_path();
    let yt_dlp = yt_dlp_path();
    eprintln!(
        "[runtime] cwd={} cookie={} yt-dlp={}",
        std::env::current_dir()
            .map(|path| path.display().to_string())
            .unwrap_or_else(|error| format!("<unavailable: {error}>")),
        cookie_path.display(),
        yt_dlp.display()
    );
    if let Ok(root) = root {
        if let Ok(guard) = storage::lock_storage() {
            if let Err(error) = storage::startup(&guard, &root) {
                #[cfg(desktop)]
                std::thread::spawn(move || {
                    rfd::MessageDialog::new()
                        .set_title("资料库恢复")
                        .set_description(error)
                        .set_level(rfd::MessageLevel::Warning)
                        .show();
                });
                #[cfg(target_os = "android")]
                {
                    *storage::STARTUP_WARNING.lock().unwrap() = Some(error);
                }
            }
        }
    }
    let guest =
        Arc::new(GuestPlayurlClient::new().expect("failed to create the guest playurl client"));
    let account = account::AccountService::new(cookie_path.clone())
        .expect("failed to create the account client");
    let search = SearchClient::new(cookie_path, Arc::clone(&guest))
        .expect("failed to create the search client");
    let ranking =
        RankingClient::new(Arc::clone(&guest)).expect("failed to create the ranking client");
    let favorite_import = fav_import::FavoriteImportClient::new(Arc::clone(&guest))
        .expect("failed to create the favorite import client");

    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(mobile::android::plugin())
        .plugin(playback_android::android::plugin())
        .on_window_event(|_, event| match event {
            tauri::WindowEvent::Suspended => library::sync::set_foreground(false),
            tauri::WindowEvent::Resumed => library::sync::set_foreground(true),
            _ => {}
        });
    #[cfg(target_os = "macos")]
    let builder = builder.menu(desktop_shell::macos::menu);
    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            match window.label() {
                "main" => desktop_shell::on_main_close(window.app_handle(), api),
                mini_player::MINI_WINDOW_LABEL => {
                    if let Err(error) = mini_player::restore_main_window(window.app_handle()) {
                        log_failure!("[mini-player] close recovery failed: {error}");
                    }
                }
                _ => {}
            }
        }
    });
    builder
        .manage(std::sync::Mutex::new(main_window::ReadyGate::default()))
        .manage(video::VideoState::new(video_proxy.clone()))
        .manage(AppState {
            account,
            loudness_busy: Arc::new(AtomicBool::new(false)),
            cache_busy: Arc::new(AtomicBool::new(false)),
            proxy,
            proxy_base_url: format!("http://127.0.0.1:{port}"),
            search,
            ranking,
            favorite_import,
            home_feed: Default::default(),
            guest,
            collection_cache: Arc::new(RwLock::new(None)),
            resolver: Arc::new(ResolveCoordinator::default()),
            stream_source: Arc::new(RwLock::new(StreamSource::Guest)),
        })
        .setup(move |app| {
            main_window::install_watchdog(app.handle().clone());
            #[cfg(desktop)]
            single_instance::listen(app.handle().clone(), wake)?;
            #[cfg(windows)]
            commands::updates::installer::register(app.handle(), is_nsis())?;
            #[cfg(target_os = "macos")]
            commands::updates::installer::register(app.handle(), true)?;
            taskbar::install(app);
            #[cfg(target_os = "macos")]
            if let Err(error) = desktop_shell::macos::install(app) {
                log_failure!("[desktop] 安装 macOS 窗口处理失败：{error}");
            }
            #[cfg(any(windows, target_os = "macos"))]
            if let Err(error) = desktop_shell::install_tray(app) {
                log_failure!("[tray] 创建托盘失败：{error}");
            }
            shortcuts::install(app);
            if cfg!(any(desktop, target_os = "android")) {
                library::sync::start_scheduler(app.handle().clone());
            }
            let Some(listener) = listener else {
                return Ok(());
            };
            tauri::async_runtime::spawn(async move {
                let listener = tokio::net::TcpListener::from_std(listener)
                    .expect("failed to start the local audio proxy listener");
                let router = Router::new()
                    .route("/audio/{token}", get(proxy_audio).head(proxy_audio))
                    .with_state(server_proxy)
                    .route(
                        "/video/{token}",
                        get(proxy::proxy_video).with_state(video_proxy),
                    );
                if let Err(error) = axum::serve(listener, router).await {
                    log_failure!("local audio proxy stopped: {error}");
                }
            });
            Ok(())
        })
        .invoke_handler(mobile::restrict_unready(
            mini_player::restrict_mini_commands(tauri::generate_handler![
                main_window::main_window_ready,
                desktop_shell::close_request_seen,
                desktop_shell::hide_to_tray,
                desktop_shell::request_exit,
                desktop_shell::exit_ready,
                mobile::set_system_bars,
                mobile::video_network_metered,
                mobile::set_stage_fullscreen,
                mobile::open_background_settings,
                playback_android::playback_remote,
                playback_android::playback_snapshot,
                playback_android::playback_watch,
                playback_android::merge_playback_journal,
                diagnostics::record_frontend_error,
                diagnostics::export_diagnostics,
                fav_import::read_public_favorite_page,
                library::linked::fetch::list_account_favorite_folders,
                fav_import::read_account_favorite_page,
                library::linked::create_linked_playlist,
                library::linked::refresh_linked_playlist,
                library::linked::unlink_playlist,
                commands::runtime::open_bilibili_source_url,
                commands::discovery::get_following_music_feed,
                library::playlists::create_imported_playlist,
                taskbar::set_taskbar_playback_state,
                mini_player::open_mini_player,
                mini_player::mini_player_ready,
                mini_player::exit_mini_player,
                account::get_account_status,
                account::refresh_account_profile,
                account::account_qr_generate,
                account::account_qr_poll,
                account::account_web_login,
                account::account_logout,
                account::interactions::interaction_video,
                account::interactions::interaction_status,
                account::interactions::interaction_balance,
                account::interactions::interaction_folders,
                account::interactions::interaction_comments,
                account::interactions::interaction_emotes,
                account::interactions::interaction_write,
                commands::runtime::open_comment_link,
                resolve::prepare_audio,
                video::prepare_video,
                video::release_video,
                danmaku::get_danmaku,
                analyze_track_loudness,
                commands::media::cache_track_audio,
                audio_cache::get_audio_cache_settings,
                audio_cache::set_audio_cache_settings,
                audio_cache::get_audio_cache_usage,
                audio_cache::list_cached_bvids,
                audio_cache::clear_audio_cache,
                library::loudness_store::get_track_loudness,
                commands::media::get_video_pages,
                commands::media::get_video_meta,
                commands::media::get_collection_page,
                lyrics::get_cached_video_pages,
                resolve::cancel_prepare_audio,
                #[cfg(debug_assertions)]
                resolve::debug_register_local_stream,
                commands::discovery::search_videos,
                commands::discovery::get_music_ranking,
                commands::runtime::get_stream_source,
                commands::runtime::get_yt_dlp_availability,
                commands::runtime::set_stream_source,
                commands::runtime::open_bilibili_video,
                commands::runtime::open_bilibili_favorite,
                commands::updates::check_for_update,
                commands::updates::open_update_download,
                commands::updates::open_update_notes,
                commands::updates::open_update_permission,
                commands::updates::download_update,
                commands::updates::cancel_update_download,
                commands::updates::install_update,
                choose_background_image,
                load_background_image,
                library::favorites::list_favorites,
                library::collections::toggle_collection_favorite,
                library::collections::add_collection_to_playlist,
                library::collections::add_collection_videos_to_playlist,
                library::collections::update_collection_entry,
                library::collections::remove_collection_entry,
                library::favorites::toggle_favorite,
                library::favorites::reorder_favorite,
                library::favorites::restore_favorites,
                library::playlists::list_playlists,
                library::playlists::create_playlist,
                library::playlists::rename_playlist,
                library::playlists::delete_playlist,
                library::playlists::add_to_playlist,
                library::playlists::remove_from_playlist,
                library::playlists::restore_playlist_items,
                library::playlists::reorder_playlist_item,
                library::playlists::reorder_playlist,
                library::history::record_search_history,
                library::history::clear_search_history,
                library::history::restore_search_history,
                search_state::get_search_state,
                search_state::write_search_state,
                search_state::delete_search_state_history,
                search_state::clear_search_state_history,
                search_state::restore_search_state_history,
                library::shortcut_config::get_shortcuts,
                library::shortcut_config::set_shortcuts,
                library::history::record_play,
                library::history::get_play_history,
                library::history::delete_play_history,
                library::history::restore_play_history,
                library::playback_state::get_playback_state,
                library::playback_state::save_playback_state,
                library::playback_state::clear_playback_state,
                library::unavailable::mark_track_unavailable,
                library::unavailable::clear_track_unavailable,
                library::unavailable::list_unavailable_tracks,
                library::disabled_pages::list_disabled_pages,
                library::disabled_pages::set_page_disabled,
                library::disabled_pages::clear_disabled_pages,
                library::unavailable::purge_unavailable_tracks,
                ai::get_ai_config,
                ai::set_ai_config,
                ai::test_ai_connection,
                ai::get_saved_recommendations,
                ai::delete_ai_key,
                lyrics::get_lyrics_by_id,
                lyrics::search_lyrics_songs,
                account::subtitles::list_subtitles,
                account::subtitles::get_subtitle_lines,
                lyrics::timing::restore_lyrics_timing,
                lyrics::timing::align_lyrics,
                lyrics::timing::verify_lyrics_candidate,
                lyrics::get_lyrics_offset,
                lyrics::set_lyrics_offset,
                commands::media::resolve_lyrics,
                lyrics::set_lyrics_binding,
                lyrics::reject_lyrics_candidates,
                commands::discovery::get_recommendations,
                library::backup::export_data,
                library::backup::import_data,
                library::sync::get_sync_config,
                library::sync::save_sync_config,
                library::sync::set_sync_auto_settings,
                library::sync::get_sync_status,
                library::sync::test_sync_connection,
                library::sync::sync_now,
                library::sync::clear_sync_credentials
            ]),
        ))
        .build(tauri::generate_context!())
        .expect("failed to run Tauri application")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if matches!(_event, tauri::RunEvent::Reopen { .. }) {
                main_window::wake(_app);
            }
            // 界面被划掉后 Tauri 会用 exit() 结束进程，图形驱动还有线程在用，析构时会崩溃。资料都是即时写盘的，直接结束即可。
            #[cfg(target_os = "android")]
            if matches!(_event, tauri::RunEvent::Exit) {
                mobile::android::quit();
            }
        });
}

#[cfg(test)]
pub(crate) mod tests {
    // Test-only Rust lexical scan: blank comments without changing byte offsets or newlines.
    pub(crate) fn without_rust_comments(source: &str) -> String {
        let bytes = source.as_bytes();
        let mut output = bytes.to_vec();
        let mut i = 0;
        while i < bytes.len() {
            let start = i;
            if bytes[i..].starts_with(b"//") {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
            } else if bytes[i..].starts_with(b"/*") {
                let mut depth = 1;
                i += 2;
                while i < bytes.len() && depth > 0 {
                    if bytes[i..].starts_with(b"/*") {
                        depth += 1;
                        i += 2;
                    } else if bytes[i..].starts_with(b"*/") {
                        depth -= 1;
                        i += 2;
                    } else {
                        i += 1;
                    }
                }
            } else {
                if bytes[i] == b'r' {
                    let mut quote = i + 1;
                    while bytes.get(quote) == Some(&b'#') {
                        quote += 1;
                    }
                    if bytes.get(quote) == Some(&b'"') {
                        let hashes = quote - i - 1;
                        i = quote + 1;
                        while i < bytes.len() {
                            if bytes[i] == b'"'
                                && bytes.get(i + 1..i + 1 + hashes)
                                    == Some(&bytes[start + 1..quote])
                            {
                                i += 1 + hashes;
                                break;
                            }
                            i += 1;
                        }
                        continue;
                    }
                }
                // An apostrophe starts a char only if followed by an escape or one
                // Unicode scalar and a closing quote; otherwise it is a lifetime.
                let is_char = bytes[i] == b'\''
                    && (bytes.get(i + 1) == Some(&b'\\')
                        || source
                            .get(i + 1..)
                            .and_then(|tail| tail.chars().next())
                            .is_some_and(|c| bytes.get(i + 1 + c.len_utf8()) == Some(&b'\'')));
                if bytes[i] == b'"' || is_char {
                    let quote = bytes[i];
                    i += 1;
                    while i < bytes.len() {
                        if bytes[i] == b'\\' {
                            i = (i + 2).min(bytes.len());
                        } else if bytes[i] == quote {
                            i += 1;
                            break;
                        } else {
                            i += 1;
                        }
                    }
                } else {
                    i += 1;
                }
                continue;
            }
            for byte in &mut output[start..i] {
                if *byte != b'\n' && *byte != b'\r' {
                    *byte = b' ';
                }
            }
        }
        String::from_utf8(output).unwrap()
    }

    #[test]
    fn comment_scan_preserves_literals_lifetimes_and_newlines() {
        let source = r###"// real comment "keyword"
let a = "https://example.com";
let b = "/* not comment */";
let c = r#"// not comment"#;
let e = r"/* raw */";
let f = r##"// raw with " and #"##;
/* outer /* inner */ outer */
fn f<'a>(x: &'a str) -> char { '"' }
let d = '\'';
let escaped = "\"// still a string";
let unicode = '中'; // 中文 comment
"###;
        let clean = without_rust_comments(source);
        assert_eq!(source.len(), clean.len());
        assert_eq!(
            source
                .match_indices('\n')
                .map(|(i, _)| i)
                .collect::<Vec<_>>(),
            clean
                .match_indices('\n')
                .map(|(i, _)| i)
                .collect::<Vec<_>>()
        );
        for comment in ["keyword", "outer", "inner", "中文 comment"] {
            assert!(!clean.contains(comment), "{comment}");
        }
        for line in source
            .lines()
            .filter(|line| line.starts_with("let ") || line.starts_with("fn "))
        {
            let code = line.split("; // 中文 comment").next().unwrap();
            assert!(clean.contains(code), "{code}");
        }
        assert_eq!(
            without_rust_comments("a/* x\r\ny */b//z\r\n"),
            "a    \r\n    b   \r\n"
        );
    }

    #[test]
    fn playback_error_keywords_remain_in_rust_sources() {
        let entries: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/playback-error-contract.json")).unwrap();
        for entry in entries {
            let Some(path) = entry["rustSource"].as_str() else {
                continue;
            };
            let source = match path {
                "src/lib.rs" => include_str!("../../src/lib.rs"),
                "src-tauri/src/guest_playurl.rs" => include_str!("guest_playurl.rs"),
                "src-tauri/src/proxy.rs" => include_str!("proxy.rs"),
                other => panic!("unexpected Rust source: {other}"),
            };
            let source = without_rust_comments(source);
            let keyword = entry["keyword"].as_str().unwrap();
            if let Some(template) = entry["rustTemplate"].as_str() {
                assert!(
                    source.contains(template),
                    "{path} no longer contains {template:?}"
                );
                let sample = entry["sampleError"].as_str().unwrap();
                let mut segments = template.split("{}");
                let first = segments.next().unwrap();
                let mut rest = sample
                    .strip_prefix(first)
                    .expect("sample must start with template prefix");
                for segment in segments {
                    let position = rest
                        .find(segment)
                        .expect("sample must contain template segments in order");
                    rest = &rest[position + segment.len()..];
                }
                assert!(
                    sample.contains(keyword),
                    "{sample:?} does not contain {keyword:?}"
                );
            } else {
                assert!(
                    source.contains(keyword),
                    "{path} no longer contains {keyword:?}"
                );
            }
        }
    }
}

#[cfg(test)]
mod contract_tests;
