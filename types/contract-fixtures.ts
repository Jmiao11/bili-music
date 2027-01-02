import interactionInput from "../tests/fixtures/contract/input-interaction.json";
import fixtureStatus from "../tests/fixtures/contract/interaction-status.json";
import fixtureAvatar from "../tests/fixtures/contract/interaction-video-avatar.json";
import fixtureComments from "../tests/fixtures/contract/interaction-comments.json";
import fixtureVideo from "../tests/fixtures/contract/interaction-video.json";
// Compile-only checks; these JSON files are also checked by Rust tests.
import fixtureAvailableUpdate from "../tests/fixtures/contract/available-update.json";
import fixtureAiConfigViewNone from "../tests/fixtures/contract/ai-config-view-none.json";
import fixtureAiConfigViewSome from "../tests/fixtures/contract/ai-config-view-some.json";
import fixtureAiConnectionTestResult from "../tests/fixtures/contract/ai-connection-test-result.json";
import fixtureAudioCacheSettings from "../tests/fixtures/contract/audio-cache-settings.json";
import fixtureAudioCacheUsage from "../tests/fixtures/contract/audio-cache-usage.json";
import fixtureAudioResponse from "../tests/fixtures/contract/audio-response.json";
import fixtureDanmaku from "../tests/fixtures/contract/danmaku.json";
import fixtureVideoResponse from "../tests/fixtures/contract/video-response.json";
import fixtureBackgroundImage from "../tests/fixtures/contract/background-image.json";
import fixtureCachedVideoPages from "../tests/fixtures/contract/cached-video-pages.json";
import fixtureCandidate from "../tests/fixtures/contract/candidate.json";
import rawFavoriteToggleResult from "../tests/fixtures/contract/favorite-toggle-result.json";
import fixtureImportPage from "../tests/fixtures/contract/import-page.json";
import fixtureInputTrackSnapshot from "../tests/fixtures/contract/input-track-snapshot.json";
import fixtureLyricsBinding from "../tests/fixtures/contract/lyrics-binding.json";
import fixtureLyrics from "../tests/fixtures/contract/lyrics.json";
import fixturePageMeta from "../tests/fixtures/contract/page-meta.json";
import fixturePlayHistoryItem from "../tests/fixtures/contract/play-history-item.json";
import fixturePlaybackStateNone from "../tests/fixtures/contract/playback-state-none.json";
import fixturePlaybackStateSome from "../tests/fixtures/contract/playback-state-some.json";
import rawCollectionPlayback from "../tests/fixtures/contract/playback-state-collection.json";
import rawLinked from "../tests/fixtures/contract/playlist-linked.json";
import rawFolders from "../tests/fixtures/contract/account-favorite-folders.json";
import rawLinkSome from "../tests/fixtures/contract/linked-playlist-result-some.json";
import rawLinkNone from "../tests/fixtures/contract/linked-playlist-result-none.json";
import rawRefreshSome from "../tests/fixtures/contract/linked-playlist-refresh-result-some.json";
import rawRefreshNone from "../tests/fixtures/contract/linked-playlist-refresh-result-none.json";
import rawFollowingSome from "../tests/fixtures/contract/following-music-feed-some.json";
import rawFollowingNone from "../tests/fixtures/contract/following-music-feed-none.json";
import rawPlaylist from "../tests/fixtures/contract/playlist.json";
import fixturePurgeResult from "../tests/fixtures/contract/purge-result.json";
import fixtureRankingTrackNone from "../tests/fixtures/contract/ranking-track-none.json";
import fixtureRankingTrackSome from "../tests/fixtures/contract/ranking-track-some.json";
import fixtureResolveOutcomeNone from "../tests/fixtures/contract/resolve-outcome-none.json";
import rawResolveOutcomeSome from "../tests/fixtures/contract/resolve-outcome-some.json";
import rawResolveOutcomePending from "../tests/fixtures/contract/resolve-outcome-pending.json";
import fixtureScoredCandidate from "../tests/fixtures/contract/scored-candidate.json";
import fixtureSearchHistoryItem from "../tests/fixtures/contract/search-history-item.json";
import fixtureSearchVideoNone from "../tests/fixtures/contract/search-video-none.json";
import fixtureSearchVideoSome from "../tests/fixtures/contract/search-video-some.json";
import fixtureShortcutBindingsNone from "../tests/fixtures/contract/shortcut-bindings-none.json";
import fixtureShortcutBindingsSome from "../tests/fixtures/contract/shortcut-bindings-some.json";
import fixtureShortcutsNone from "../tests/fixtures/contract/shortcuts-none.json";
import fixtureShortcutsSome from "../tests/fixtures/contract/shortcuts-some.json";
import fixtureTrackSnapshot from "../tests/fixtures/contract/track-snapshot.json";
import fixtureUnavailableTrack from "../tests/fixtures/contract/unavailable-track.json";
import fixtureVideoMetaNone from "../tests/fixtures/contract/video-meta-none.json";
import fixtureVideoMetaSome from "../tests/fixtures/contract/video-meta-some.json";
import fixtureVideoPage from "../tests/fixtures/contract/video-page.json";
import fixtureYtDlpAvailability from "../tests/fixtures/contract/yt-dlp-availability.json";
import rawLibraryVideo from "../tests/fixtures/contract/library-entry-video.json";
import rawLibraryCollection from "../tests/fixtures/contract/library-collection.json";
import rawLibraryCollectionEntry from "../tests/fixtures/contract/library-entry-collection.json";
import rawCollectionPage from "../tests/fixtures/contract/collection-page.json";
import rawAccountStatusNone from "../tests/fixtures/contract/account-status-view-none.json";
import rawAccountStatusSome from "../tests/fixtures/contract/account-status-view-some.json";
import fixtureQrLoginSession from "../tests/fixtures/contract/qr-login-session.json";
import rawQrPollNone from "../tests/fixtures/contract/qr-poll-result-none.json";
import rawQrPollSome from "../tests/fixtures/contract/qr-poll-result-some.json";
// JSON modules widen discriminants to string; validate the literal instead of casting the payload.
function fixtureLiteral<T extends string>(value: string, expected: T): T {
  if (value !== expected) throw Error("Unexpected contract fixture discriminant");
  return expected;
}
const fixtureLibraryVideo = { ...rawLibraryVideo, kind: fixtureLiteral(rawLibraryVideo.kind, "video") };
const fixtureLibraryCollection: CommandContract.LibraryCollection = { ...rawLibraryCollection, sourceStatus: fixtureLiteral(rawLibraryCollection.sourceStatus, "active") };
const fixtureLibraryCollectionEntry: CommandContract.LibraryEntry = { ...rawLibraryCollectionEntry, kind: fixtureLiteral(rawLibraryCollectionEntry.kind, "collection"), sourceStatus: fixtureLiteral(rawLibraryCollectionEntry.sourceStatus, "active") };
const fixtureFavoriteToggleResult = { ...rawFavoriteToggleResult, items: rawFavoriteToggleResult.items.map(item => ({ ...item, kind: fixtureLiteral(item.kind, "video") })) };
const fixturePlaylist = { ...rawPlaylist, items: rawPlaylist.items.map(item => ({ ...item, kind: fixtureLiteral(item.kind, "video") })) };
function linkedPlaylist(raw: typeof rawLinked): CommandContract.Playlist {
  const source = raw.linkedSource;
  return {
    ...raw, items: raw.items.map(item => ({ ...item, kind: fixtureLiteral(item.kind, "video") })),
    linkedSource: {
      ...source, kind: fixtureLiteral(source.kind, "bili-fav"),
      sourceTracks: Object.fromEntries(Object.entries(source.sourceTracks).map(([key, value]) => [key, fixtureLiteral(value, "active")])),
      trackDecisions: Object.fromEntries(Object.entries(source.trackDecisions).map(([key, value]) => [key, fixtureLiteral(value, "excluded")])),
    },
  };
}
const fixtureFolders: CommandContract.AccountFavoriteFoldersResponse = {
  created: rawFolders.created.map(row => ({ ...row, kind: fixtureLiteral(row.kind, "bili-fav") })),
  collected: rawFolders.collected.map(row => ({ ...row, kind: fixtureLiteral(row.kind, "bili-season") })),
};
const fixtureLinks: CommandContract.LinkedPlaylistResult[] = [rawLinkSome, rawLinkNone].map(row => ({
  ...row, playlist: linkedPlaylist(row.playlist), playlists: row.playlists.map(linkedPlaylist),
}));
const fixtureRefreshSome: CommandContract.LinkedPlaylistRefreshResult = {
  ...rawRefreshSome, status: fixtureLiteral(rawRefreshSome.status, "incomplete"),
  playlist: linkedPlaylist(rawRefreshSome.playlist), playlists: rawRefreshSome.playlists.map(linkedPlaylist),
};
const fixtureRefreshNone: CommandContract.LinkedPlaylistRefreshResult = { ...rawRefreshNone, status: fixtureLiteral(rawRefreshNone.status, "up_to_date") };
const fixtureFollowingSome: CommandContract.FollowingMusicFeedResponse = { ...rawFollowingSome, status: fixtureLiteral(rawFollowingSome.status, "restricted") };
const fixtureFollowingNone: CommandContract.FollowingMusicFeedResponse = { ...rawFollowingNone, status: fixtureLiteral(rawFollowingNone.status, "empty") };
const fixtureCollectionPage: CommandContract.CollectionPage = { ...rawCollectionPage, snapshot: { ...rawCollectionPage.snapshot, sourceStatus: fixtureLiteral(rawCollectionPage.snapshot.sourceStatus, "active") } };
const fixtureAccountStatusNone: CommandContract.AccountStatusView = {
  ...rawAccountStatusNone,
  status: fixtureLiteral(rawAccountStatusNone.status, "guest"),
  health: fixtureLiteral(rawAccountStatusNone.health, "idle"),
  cookiesFileState: fixtureLiteral(rawAccountStatusNone.cookiesFileState, "missing"),
};
const fixtureAccountStatusSome: CommandContract.AccountStatusView = {
  ...rawAccountStatusSome,
  status: fixtureLiteral(rawAccountStatusSome.status, "authenticated"),
  health: fixtureLiteral(rawAccountStatusSome.health, "restricted"),
  cookiesFileState: fixtureLiteral(rawAccountStatusSome.cookiesFileState, "valid"),
};
const fixtureQrLoginSessionOutput: CommandContract.QrLoginSession = fixtureQrLoginSession;
const fixtureQrPollNone: CommandContract.QrPollResult = {
  ...rawQrPollNone,
  status: fixtureLiteral(rawQrPollNone.status, "waiting"),
};
const fixtureQrPollSome: CommandContract.QrPollResult = {
  ...rawQrPollSome,
  status: fixtureLiteral(rawQrPollSome.status, "authenticated"),
  account: {
    ...rawQrPollSome.account,
    status: fixtureLiteral(rawQrPollSome.account.status, "authenticated"),
    health: fixtureLiteral(rawQrPollSome.account.health, "ok"),
    cookiesFileState: fixtureLiteral(rawQrPollSome.account.cookiesFileState, "valid"),
  },
};
const fixtureAiConfigViewNoneOutput: CommandContract.AiConfigView = fixtureAiConfigViewNone;
const fixtureAiConfigViewSomeOutput: CommandContract.AiConfigView = fixtureAiConfigViewSome;
const fixtureAiConnectionTestResultOutput: CommandContract.AiConnectionTestResult = fixtureAiConnectionTestResult;
const fixtureAudioCacheSettingsOutput: CommandContract.AudioCacheSettings = fixtureAudioCacheSettings;
const fixtureAudioCacheUsageOutput: CommandContract.AudioCacheUsage = fixtureAudioCacheUsage;
const fixtureAudioResponseOutput: CommandContract.AudioResponse = fixtureAudioResponse;
const fixtureBackgroundImageOutput: CommandContract.BackgroundImage = fixtureBackgroundImage;
const fixtureCachedVideoPagesOutput: CommandContract.CachedVideoPages = fixtureCachedVideoPages;
const fixtureCandidateOutput: CommandContract.Candidate = fixtureCandidate;
const fixtureFavoriteToggleResultOutput: CommandContract.FavoriteToggleResult = fixtureFavoriteToggleResult;
const fixtureImportPageOutput: CommandContract.ImportPage = fixtureImportPage;
const fixtureLyricsBindingOutput: CommandContract.LyricsBinding = fixtureLyricsBinding;
const fixtureLyricsOutput: CommandContract.Lyrics = fixtureLyrics;
const fixturePageMetaOutput: CommandContract.PageMeta = fixturePageMeta;
const fixturePlayHistoryItemOutput: CommandContract.PlayHistoryItem = fixturePlayHistoryItem;
const fixturePlaybackStateNoneOutput: CommandContract.PlaybackState = fixturePlaybackStateNone;
const fixturePlaybackStateSomeOutput: CommandContract.PlaybackState = fixturePlaybackStateSome;
const fixtureCollectionPlaybackOutput: CommandContract.PlaybackState = { ...rawCollectionPlayback, queue: rawCollectionPlayback.queue.map(entry => ({ ...entry, collection: { ...entry.collection, data: { ...entry.collection.data, sourceStatus: "active" } } })) };
const collectionPlaybackInput: CommandMap["save_playback_state"]["args"] = { state: fixtureCollectionPlaybackOutput };
const fixturePlaylistOutput: CommandContract.Playlist = fixturePlaylist;
const fixturePurgeResultOutput: CommandContract.PurgeResult = fixturePurgeResult;
const fixtureRankingTrackNoneOutput: CommandContract.RankingTrack = fixtureRankingTrackNone;
const fixtureRankingTrackSomeOutput: CommandContract.RankingTrack = fixtureRankingTrackSome;
const fixtureResolveOutcomeNoneOutput: CommandContract.ResolveOutcome = fixtureResolveOutcomeNone;
// @ts-expect-error Legacy responses remain readable but current resolutions always include matchInfo.
const missingMatchInfo: CommandMap["resolve_lyrics"]["result"] = fixtureResolveOutcomeNone;
const lyricSources: CommandContract.LyricMatchInfo["source"][] = ["vkeys", "lrclib", "import", "future-source", null];
const confirmed = rawResolveOutcomeSome.matchInfo;
const fixtureResolveOutcomeSome: CommandMap["resolve_lyrics"]["result"] = {
  ...rawResolveOutcomeSome,
  matchInfo: {
    ...confirmed,
    identity: { ...confirmed.identity, state: fixtureLiteral(confirmed.identity.state, "confirmed") },
    recording: fixtureLiteral(confirmed.recording, "originalSong"),
    sync: fixtureLiteral(confirmed.sync, "line"),
    versionTags: [fixtureLiteral(confirmed.versionTags[0], "cover"), fixtureLiteral(confirmed.versionTags[1], "speedChanged")],
    source: fixtureLiteral(confirmed.source, "vkeys"),
    evidence: confirmed.evidence.map(value => fixtureLiteral(value, "title")),
  },
};
const pending = rawResolveOutcomePending.matchInfo;
const fixtureResolveOutcomePendingOutput: CommandMap["resolve_lyrics"]["result"] = {
  ...rawResolveOutcomePending,
  matchInfo: {
    ...pending,
    identity: { ...pending.identity, state: fixtureLiteral(pending.identity.state, "pending") },
    recording: fixtureLiteral(pending.recording, "unknown"),
    sync: fixtureLiteral(pending.sync, "unknown"),
    versionTags: pending.versionTags.map(value => fixtureLiteral(value, "live")),
    source: fixtureLiteral(pending.source, "vkeys"),
    evidence: pending.evidence.map(value => fixtureLiteral(value, "title")),
  },
};
// @ts-expect-error A pending match must carry a candidate for confirmation.
const missingBestCandidate: CommandContract.SongIdentity = { state: "pending" };
const fixtureResolveOutcomeSomeOutput: CommandContract.ResolveOutcome = fixtureResolveOutcomeSome;
const fixtureScoredCandidateOutput: CommandContract.ScoredCandidate = fixtureScoredCandidate;
const fixtureSearchHistoryItemOutput: CommandContract.SearchHistoryItem = fixtureSearchHistoryItem;
const fixtureSearchVideoNoneOutput: CommandContract.SearchVideo = fixtureSearchVideoNone;
const fixtureSearchVideoSomeOutput: CommandContract.SearchVideo = fixtureSearchVideoSome;
const fixtureShortcutBindingsNoneOutput: CommandContract.ShortcutBindings = fixtureShortcutBindingsNone;
const fixtureShortcutBindingsSomeOutput: CommandContract.ShortcutBindings = fixtureShortcutBindingsSome;
const fixtureShortcutsNoneOutput: CommandContract.Shortcuts = fixtureShortcutsNone;
const fixtureShortcutsSomeOutput: CommandContract.Shortcuts = fixtureShortcutsSome;
const fixtureTrackSnapshotOutput: CommandContract.TrackSnapshot = fixtureTrackSnapshot;
const fixtureUnavailableTrackOutput: CommandContract.UnavailableTrack = fixtureUnavailableTrack;
const fixtureVideoMetaNoneOutput: CommandContract.VideoMeta = fixtureVideoMetaNone;
const fixtureVideoMetaSomeOutput: CommandContract.VideoMeta = fixtureVideoMetaSome;
const fixtureVideoPageOutput: CommandContract.VideoPage = fixtureVideoPage;
const fixtureYtDlpAvailabilityOutput: CommandContract.YtDlpAvailability = fixtureYtDlpAvailability;
const downloadInput: CommandMap["download_update"]["args"] = { version: "2.1.0", id: 1 };
const cancelDownloadInput: CommandMap["cancel_update_download"]["args"] = { id: downloadInput.id };
const installInput: CommandMap["install_update"]["args"] = { force: false };
const installUnsaved: CommandMap["install_update"]["result"] = "unsaved";
const exitReadyInput: CommandMap["exit_ready"]["args"] = { id: 1, saved: false };
const trackInput: CommandMap["record_play"]["args"] = { track: fixtureInputTrackSnapshot };
const playbackSomeInput: CommandMap["save_playback_state"]["args"] = { state: fixturePlaybackStateSome };
const playbackNoneInput: CommandMap["save_playback_state"]["args"] = { state: fixturePlaybackStateNone };
const bindingsSomeInput: CommandMap["set_shortcuts"]["args"] = { bindings: fixtureShortcutBindingsSome };
const bindingsNoneInput: CommandMap["set_shortcuts"]["args"] = { bindings: fixtureShortcutBindingsNone };
const bindingsOmittedInput: CommandMap["set_shortcuts"]["args"] = { bindings: {} };
const fixtureSyncConfig: CommandContract.SyncConfigView = {
  url: "https://dav.jianguoyun.com/dav", remoteDir: "bili-music-sync", username: "user",
  hasPassword: true, configured: true, deviceId: "device-1", lastSyncedAt: 1700000000000,
  lastResult: "ok", lastError: "", autoSync: true, checkIntervalMinutes: 10,
  status: "synced", hasPendingChanges: false, nextCheckAt: 1700000600000,
};
const commandResults: { [K in keyof CommandMap]: CommandMap[K]["result"] } = {
  check_for_update: { ...fixtureAvailableUpdate, status: fixtureLiteral(fixtureAvailableUpdate.status, "ready") },
  open_update_download: null, open_update_notes: null, open_update_permission: null,
  download_update: true, cancel_update_download: null, install_update: "restarting",
  // src-tauri/src/main_window.rs:37 returns Result<(), String>; success serializes to null.
  main_window_ready: null,
  close_request_seen: null, hide_to_tray: null, request_exit: null, exit_ready: null,
  interaction_video: fixtureVideo,
  interaction_status: fixtureStatus,
  interaction_balance: 3.5,
  interaction_folders: [{ ...fixtureFolders.created[0], mediaId: "42", selected: true }],
  interaction_comments: fixtureComments,
  interaction_emotes: [{ name: "默认", items: [{ text: "[微笑]", url: null }] }],
  interaction_write: null,
  open_comment_link: null,
  list_account_favorite_folders: fixtureFolders,
  read_account_favorite_page: fixtureImportPage,
  create_linked_playlist: fixtureLinks[0],
  refresh_linked_playlist: fixtureRefreshSome,
  unlink_playlist: [fixturePlaylist],
  open_bilibili_source_url: null,
  get_following_music_feed: fixtureFollowingSome,
  read_public_favorite_page: fixtureImportPage,
  create_imported_playlist: fixturePlaylist,
  set_taskbar_playback_state: null,
  video_network_metered: false,
  set_stage_fullscreen: null,
  set_system_bars: null,
  open_background_settings: null,
  playback_remote: null,
  playback_snapshot: null,
  playback_watch: null,
  merge_playback_journal: { merged: 0 },
  open_mini_player: null,
  mini_player_ready: null,
  exit_mini_player: null,
  prepare_audio: fixtureAudioResponse,
  prepare_video: fixtureVideoResponse,
  release_video: null,
  get_danmaku: fixtureDanmaku,
  analyze_track_loudness: { lufs: -9, complete: false },
  cache_track_audio: "sample",
  get_audio_cache_settings: fixtureAudioCacheSettings,
  set_audio_cache_settings: fixtureAudioCacheSettings,
  get_audio_cache_usage: fixtureAudioCacheUsage,
  clear_audio_cache: 1,
  list_cached_bvids: ["BV1234567890"],
  get_track_loudness: 1,
  get_video_pages: [fixtureVideoPage],
  get_video_meta: fixtureVideoMetaSome,
  get_collection_page: fixtureCollectionPage,
  get_cached_video_pages: { BV1234567890: fixtureCachedVideoPages },
  cancel_prepare_audio: null,
  debug_register_local_stream: "sample",
  search_videos: [fixtureSearchVideoSome],
  get_search_state: { version: 1, history: [], lastResult: null },
  write_search_state: [{ keyword: "合成关键词", searchedAt: 1700000000000 }],
  delete_search_state_history: [],
  clear_search_state_history: [],
  restore_search_state_history: [{ keyword: "合成关键词", searchedAt: 1700000000000 }],
  get_music_ranking: { section: { date: "2026-11-23", fetchedAt: 1795392000000, items: [fixtureRankingTrackSome] }, newSongs: [], sequence: 1, restricted: false, error: null, requestAt: null },
  get_stream_source: "sample",
  get_yt_dlp_availability: fixtureYtDlpAvailability,
  set_stream_source: "sample",
  open_bilibili_video: null,
  open_bilibili_favorite: null,
  choose_background_image: fixtureBackgroundImage,
  load_background_image: fixtureBackgroundImage,
  list_favorites: [fixtureLibraryVideo, fixtureLibraryCollectionEntry],
  restore_favorites: [fixtureLibraryVideo, fixtureLibraryCollectionEntry],
  toggle_favorite: fixtureFavoriteToggleResult,
  reorder_favorite: [fixtureLibraryVideo],
  toggle_collection_favorite: fixtureFavoriteToggleResult,
  add_collection_to_playlist: [fixturePlaylist],
  add_collection_videos_to_playlist: { playlists: [fixturePlaylist], added: 1, duplicates: 0 },
  update_collection_entry: true,
  remove_collection_entry: null,
  list_playlists: [fixturePlaylist],
  create_playlist: [fixturePlaylist],
  rename_playlist: [fixturePlaylist],
  delete_playlist: [fixturePlaylist],
  add_to_playlist: [fixturePlaylist],
  restore_playlist_items: [fixturePlaylist],
  remove_from_playlist: [fixturePlaylist],
  reorder_playlist_item: [fixturePlaylist],
  reorder_playlist: [fixturePlaylist],
  record_search_history: null,
  clear_search_history: [fixtureSearchHistoryItem],
  restore_search_history: null,
  get_shortcuts: fixtureShortcutsSome,
  set_shortcuts: null,
  record_play: null,
  get_play_history: [fixturePlayHistoryItem],
  delete_play_history: [fixturePlayHistoryItem],
  restore_play_history: [fixturePlayHistoryItem],
  get_playback_state: fixturePlaybackStateSome,
  save_playback_state: null,
  clear_playback_state: null,
  mark_track_unavailable: null,
  clear_track_unavailable: null,
  list_unavailable_tracks: [fixtureUnavailableTrack],
  list_disabled_pages: { BV1234567890: [123] },
  set_page_disabled: null,
  clear_disabled_pages: null,
  purge_unavailable_tracks: fixturePurgeResult,
  get_ai_config: fixtureAiConfigViewSome,
  set_ai_config: fixtureAiConfigViewSome,
  test_ai_connection: fixtureAiConnectionTestResult,
  delete_ai_key: fixtureAiConfigViewNone,
  get_saved_recommendations: {version:1,items:[fixtureSearchVideoSome],generated_at:1},
  get_lyrics_by_id: fixtureLyrics,
  search_lyrics_songs: [fixtureCandidate],
  list_subtitles: { needLogin: false, choices: [{ language: "ai-zh", label: "中文", ai: true }] },
  get_subtitle_lines: [{ time: 1, end: 2, text: "合成字幕" }],
  align_lyrics: { reason: null, biasMs: 100, scale: 1, matchedLines: 8, coverage: 1, spanMs: 80000, spreadMs: 30, beforeMs: 100, afterMs: 10 },
  restore_lyrics_timing: null,
  get_lyrics_offset: 1,
  set_lyrics_offset: null,
  resolve_lyrics: fixtureResolveOutcomeSome,
  verify_lyrics_candidate: true,
  set_lyrics_binding: null,
  reject_lyrics_candidates: null,
  get_recommendations: {version:1,items:[fixtureSearchVideoSome],generated_at:1,description:"合成"},
  export_data: "sample",
  export_diagnostics: "sample",
  record_frontend_error: null,
  import_data: "sample",
  get_sync_config: fixtureSyncConfig,
  get_sync_status: fixtureSyncConfig,
  save_sync_config: fixtureSyncConfig,
  set_sync_auto_settings: { ...fixtureSyncConfig, autoSync: false, nextCheckAt: null },
  test_sync_connection: { ok: true, message: "WebDAV 连接成功。" },
  sync_now: { downloaded: true, uploaded: false, favorites: 1, playlists: 1, history: 1, lastSyncedAt: 1700000000000 },
  clear_sync_credentials: {
    ...fixtureSyncConfig, url: "", remoteDir: "", username: "", hasPassword: false,
    configured: false, deviceId: "", lastSyncedAt: null, lastResult: "idle",
    status: "unconfigured", nextCheckAt: null,
  },
  get_account_status: fixtureAccountStatusNone,
  refresh_account_profile: fixtureAccountStatusSome,
  account_qr_generate: fixtureQrLoginSessionOutput,
  account_qr_poll: fixtureQrPollSome,
  account_web_login: fixtureAccountStatusSome,
  account_logout: fixtureAccountStatusNone,
} satisfies { [K in keyof CommandMap]: CommandMap[K]["result"] };
declare const invoke: CommandInvoke;
const avatarVideo: CommandContract.InteractionVideo = fixtureAvatar;
invoke("interaction_comments", { query: interactionInput.query });
invoke("interaction_emotes", { generation: 0, loggedIn: false });
invoke("interaction_write", { generation: 1, aid: avatarVideo.aid, bvid: "BV0000000001",
  action: { ...interactionInput.action, kind: fixtureLiteral(interactionInput.action.kind, "commentLike") } });
invoke("interaction_video", { bvid: "BV0000000001" });
invoke("interaction_status", { generation: 1, aid: "123" });
invoke("interaction_balance", { generation: 1 });
invoke("interaction_folders", { generation: 1, aid: "123" });
invoke("interaction_comments", { query: { generation: 1, aid: "123", loggedIn: true, latest: false, page: 1, root: null } });
invoke("interaction_write", { generation: 1, aid: "123", bvid: "BV0000000001", action: { kind: "delete", rpid: "9007199254740993" } });
invoke("open_comment_link", { url: "https://example.org/" });
invoke("purge_unavailable_tracks", { bvids: [fixtureUnavailableTrack.bvid] });
// @ts-expect-error 必须指定用户确认的 BV 清单。
invoke("purge_unavailable_tracks");
invoke("list_account_favorite_folders");
invoke("read_account_favorite_page", { mediaId: "42", page: 1, existing: [] });
invoke("create_linked_playlist", { kind: "bili-toview" });
invoke("refresh_linked_playlist", { playlistId: linkedPlaylist(rawLinked).id, manual: true });
invoke("unlink_playlist", { playlistId: rawLinked.id });
invoke("open_bilibili_source_url", { url: rawLinked.linkedSource.url });
invoke("get_following_music_feed", { mode: "auto" });
// @ts-expect-error Account folders require mediaId.
invoke("read_account_favorite_page", { page: 1, existing: [] });
// @ts-expect-error Refresh requires the playlist ID.
invoke("refresh_linked_playlist", { manual: true });
// @ts-expect-error Only declared source kinds are accepted.
invoke("create_linked_playlist", { kind: "video" });
invoke("toggle_collection_favorite", { collection: fixtureLibraryCollection });
invoke("add_collection_to_playlist", { id: "p", collection: fixtureLibraryCollection });
invoke("add_collection_videos_to_playlist", { id: "p", collection: fixtureLibraryCollection });
invoke("update_collection_entry", { entryId: "reference", playlistId: null, collection: fixtureLibraryCollection });
invoke("remove_collection_entry", { entryId: "reference", playlistId: "p" });
// @ts-expect-error A summary cannot replace a complete collection snapshot.
invoke("toggle_collection_favorite", { collection: { collectionId: 31, title: "summary only" } });
invoke("get_ai_config");
invoke("prepare_video", { bvId: "BV1234567890", cid: null, quality: 80, codecs: ["avc", "hevc", "av1"] });
invoke("release_video");
// @ts-expect-error 只允许播放器能探测的三种视频编码
invoke("prepare_video", { bvId: "BV1234567890", codecs: ["vp9"] });
invoke("record_play", trackInput);
invoke("save_playback_state", playbackSomeInput);
invoke("set_shortcuts", bindingsSomeInput);
invoke("get_recommendations");
invoke("get_account_status");
invoke("refresh_account_profile");
invoke("account_qr_generate");
invoke("account_qr_poll", { key: fixtureQrLoginSessionOutput.key });
invoke("account_logout");
// @ts-expect-error account_qr_poll requires key.
invoke("account_qr_poll");
const qrPollNoneOutput: CommandContract.QrPollResult = fixtureQrPollNone;
// @ts-expect-error Unknown command names must be rejected.
invoke("get_ai_confi");
// @ts-expect-error Rust bv_id uses bvId at the top-level boundary.
invoke("get_video_pages", { bv_id: "BV1234567890" });
// @ts-expect-error Required parameters must not be omitted.
invoke("record_play");
// @ts-expect-error Parameter types must be checked.
invoke("set_stream_source", { source: false });
// @ts-expect-error Output nullable fields are present, not optional.
const missingNullableField: CommandContract.AiConfigView = { apiFormat: "format", baseUrl: "url", model: "model", hasKey: false };

declare const eventApi: TauriEventApi;
eventApi.listen("global-shortcut", ({ payload }) => payload.toUpperCase());
eventApi.emit("taskbar-media-control", "play_pause");
eventApi.emit("mini-player-command", { action: "toggle_play" });
eventApi.emit("mini-player-ready");
eventApi.listen("tauri://resize", ({ payload }) => { const frameworkPayload: unknown = payload; });
// @ts-expect-error Wrong known action must not fall through to framework overloads.
eventApi.emit("taskbar-media-control", "toggle_play");
// @ts-expect-error Known events require their payload.
eventApi.emit("mini-player-command");
// @ts-expect-error Mini commands have a different action vocabulary.
eventApi.emit("mini-player-command", { action: "play_pause" });
// @ts-expect-error Unknown app events need an explicit external declaration.
eventApi.listen("mini-player-unknown", () => {});
