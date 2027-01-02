// Output Option fields are nullable unless serde omits None. Input Option fields
// may be omitted. Numbers describe JSON representation, not u64 validation.
declare namespace CommandContract {
  /* 安卓播放服务。队列用界面同一个形状，规则由 playback/src/queue.rs 移植，两边跑同一组用例。 */
  type RemoteQueue = import("../ui/features/playback/playback-queue-state.ts").PlaybackQueueSnapshot;
  type RemoteQueueEntry = import("../ui/features/playback/playback-queue-state.ts").QueueInput;
  type RemotePlaybackPhase = "idle" | "loading" | "buffering" | "playing" | "paused" | "interrupted" | "offline" | "restricted" | "failed";
  interface RemotePlaybackState {
    cacheUpdated?: boolean;
    queueRevision: number; journalSeq: number; phase: RemotePlaybackPhase; playWhenReady: boolean;
    /** at 是取样时刻（毫秒时间戳），播放中界面据此推算进度。 */
    positionMs: number; durationMs: number; at: number; speed: number;
    bvid: string; cid: number | null; notice: { id: number; text: string; kind: "error" | "info" } | null;
    /** 上次发现播放中被系统冻结的时刻（毫秒时间戳），没发生过为 null。 */
    frozenAt: number | null;
    audioId: number | null; availableAudioIds: readonly number[]; audioBitrates?: AudioBitrates;
  }
  interface RemotePlaybackSnapshot { state: RemotePlaybackState; queue: RemoteQueue; pages: VideoPage[]; pagesBvid: string }
  type RemotePlaybackCommand =
    | { kind: "play" | "pause" | "next" | "previous" | "skipGroup" | "clear" }
    | { kind: "configure"; disabledPages: Record<string, number[]>; order: string; limit: number; quality: AudioQuality; loudness: LoudnessMode; accountExpired: boolean }
    | { kind: "playList"; entries: readonly RemoteQueueEntry[]; source: string; searchVersion: number | null; playlistId: string | null; index: number; startPage: { cid: number | null; page: number | null } | null;
        /** 从最近播放点进来时，每首歌上次听到的分 P。 */ recentPages: Record<string, { cid: number | null; page: number | null }> | null }
    /** 再次选中当前的音质，刚才降级了就重新尝试。 */
    | { kind: "retryQuality" }
    | { kind: "playIndex"; index: number }
    | { kind: "seek"; positionMs: number }
    | { kind: "selectPage"; cid: number }
    | { kind: "insertNext"; entry: RemoteQueueEntry }
    | { kind: "append"; entries: readonly RemoteQueueEntry[] }
    | { kind: "appendSearch"; entries: readonly TrackSnapshotInput[]; version: number; source: string }
    | { kind: "remove"; indexes: readonly number[] }
    | { kind: "move"; from: number; to: number }
    | { kind: "restore"; before: RemoteQueue; indexes: readonly number[] }
    | { kind: "setLoop"; mode: string }
    | { kind: "setShuffle"; on: boolean };
  interface MusicMetadata { title: string; artist: string; }
  interface SavedRecommendations { version: number; items: SearchVideo[]; generated_at: number; description?: string }

  /** 响度平衡：关闭、标准、较轻。 */
  type LoudnessMode = "off" | "standard" | "light";
  type AudioBitrates = Readonly<Record<number, number>>;
  type AudioQuality = "highest" | "hires" | "dolby" | "192k" | "132k" | "64k";
  interface AvailableUpdate {
    version: string;
    status: "ready" | "pending";
    size: number | null;
    installable: boolean;
    downloaded: boolean;
    blocked: string | null;
  }
  interface AudioResponse { audioUrl: string; measuredLufs?: number; audioId: number | null; isFallback: boolean; availableAudioIds: number[];
    /** 音轨 ID → 标称码率（kbps）。接口没给时缺少对应项。 */ audioBitrates?: AudioBitrates; title: string; uploader: string; thumbnailUrl: string; durationSeconds: number; }
  interface Danmaku { time: number; mode: number; size: number; color: number; weight: number; text: string }
  interface VideoQualityOption { id: number; label: string; available: boolean; reason: string }
  interface VideoResponse { videoUrl: string; qualityId: number; qualities: VideoQualityOption[]; muxed: boolean }
  interface AccountProfile { mid: number; uname: string; avatarUrl: string; level: number; levelExp: number | null; levelMinExp: number | null; levelNextExp: number | null; coins: number | null; seniorMember: boolean; vipActive: boolean; vipType: number; vipLabel: string | null; vipTheme: string | null; vipDueDate: number | null; }
  type AccountAuthStatus = "guest" | "authenticated" | "expired" | "locked";
  type AccountSyncHealth = "idle" | "ok" | "network_error" | "restricted";
  type CookiesFileState = "missing" | "valid" | "expired" | "invalid";
  interface AccountStatusView { generation: number; status: AccountAuthStatus; profile: AccountProfile | null; health: AccountSyncHealth; notice: string | null; activePlaybackSource: string; cookiesFileState: CookiesFileState; checkedAt: number | null; }
  interface QrLoginSession { key: string; qrSize: number; qrPath: string; }
  type QrPollStatus = "waiting" | "scanned" | "authenticated" | "expired" | "restricted" | "error";
  interface QrPollResult { status: QrPollStatus; message: string; account: AccountStatusView | null; }
  interface VideoPage { page: number; cid: number; part: string; durationSeconds: number; videoTitle?: string; }
  interface SearchVideo { bvid: string; title: string; uploader: string; thumbnailUrl: string; durationSeconds: number; playCount: number | null; pubdate: number | null; skipChannel?: boolean; collectionRank?: number; }
  interface SearchStatePage { keyword: string; tids: number; sortMode: string; items: SearchVideo[]; page: number; hasMore: boolean; }
  interface SearchStateHistoryItem { keyword: string; searchedAt: number; }
  interface SavedSearchState { version: number; history: SearchStateHistoryItem[]; lastResult: (SearchStatePage & { savedAt: number }) | null; }
  interface RankingTrack { musicMetadata?: MusicMetadata; bvid: string; title: string; uploader: string; thumbnailUrl: string; durationSeconds: number; playCount: number | null; pubdate?: number; }
  interface YtDlpAvailability { available: boolean; path: string; }
  interface BackgroundImage { path: string; displayName: string; dataUrl: string; width: number; height: number; }
  interface AudioCacheSettings { enabled: boolean; maxBytes: number; }
  interface AudioCacheUsage { bytes: number; items: number; }
  interface TrackSnapshot { musicMetadata?: MusicMetadata; bvid: string; title: string; uploader: string; thumbnailUrl: string; durationSeconds: number; addedAt: string; }
  interface TrackSnapshotInput { musicMetadata?: MusicMetadata; bvid: string; title: string; uploader: string; thumbnailUrl: string; durationSeconds: number; }
  interface CollectionSnapshot { fetchedAt: string; items: TrackSnapshot[]; }
  interface LibraryCollection { collectionId: number; anchorBvid: string; title: string; thumbnailUrl: string; videoCount: number; addedAt: string; snapshot: CollectionSnapshot; sourceStatus: "active" | "invalid"; }
  type LibraryEntry = { kind: "video"; entryId: string; video: TrackSnapshot } | ({ kind: "collection"; entryId: string } & LibraryCollection);
  interface RestoredEntry { index: number; entry: LibraryEntry; }
  interface FavoriteToggleResult { favorited: boolean; items: LibraryEntry[]; }
  interface PlaylistSource { kind: string; mediaId: string; url: string; importedAt: string; }
  type LinkedSourceKind = "bili-fav" | "bili-season" | "bili-series" | "bili-toview";
  type LinkedTrackDecision = "excluded" | "manual";
  type LinkedTrackPresence = "active" | "removed";

  interface LinkedSource {
    linkId: string;
    kind: LinkedSourceKind;
    mediaId?: string;
    targetMid?: number;
    collectionId?: string;
    accountMid?: number;
    isPrivate: boolean;
    url?: string;
    sourceTitle?: string;
    linkedAt: number;
    lastRefreshedAt?: number;
    sourceTracks?: Record<string, LinkedTrackPresence>;
    trackDecisions?: Record<string, LinkedTrackDecision>;
  }

  interface InteractionVideo {
    aid: string; uid: string; name: string; avatar: string | null; limit: number;
    plays: number | null; likes: number | null; coins: number | null; favorites: number | null; replies: number | null; published: number | null;
  }
  interface InteractionStatus { liked: boolean; coins: number; saved: boolean; following: boolean }
  interface BiliComment {
    parent: string | null; dialog: string | null;
    id: string; uid: string; name: string; avatar: string | null; message: string; emotes: Record<string, string>;
    pictures: string[]; likes: number; replies: number; liked: boolean; mine: boolean; pinned: boolean; featured: boolean; time: number;
  }
  type InteractionWrite =
    | { kind: "like"; active: boolean }
    | { kind: "follow"; uid: string; active: boolean }
    | { kind: "coin"; amount: number; previous: number; liked: boolean }
    | { kind: "save"; add: string[]; remove: string[] }
    | { kind: "send"; message: string; root: string | null; parent: string | null }
    | { kind: "commentLike"; rpid: string; active: boolean }
    | { kind: "delete"; rpid: string };
  interface AccountFavoriteFolder {
    kind: "bili-fav" | "bili-season";
    mediaId: string | null;
    targetMid: number | null;
    collectionId: string | null;
    title: string;
    count: number;
    isPrivate: boolean;
    coverUrl: string | null;
    url: string;
  }

  interface AccountFavoriteFoldersResponse {
    created: AccountFavoriteFolder[];
    collected: AccountFavoriteFolder[];
  }

  interface LinkedPlaylistResult {
    playlist: Playlist;
    playlists: Playlist[];
    added: number;
    skipped: number;
    complete: boolean;
    warning: string | null;
  }

  type LinkedRefreshStatus =
    | "updated"
    | "up_to_date"
    | "needs_login"
    | "restricted"
    | "permission_denied"
    | "incomplete"
    | "error";

  interface LinkedPlaylistRefreshResult {
    status: LinkedRefreshStatus;
    playlist: Playlist | null;
    playlists: Playlist[] | null;
    added: number;
    markedRemoved: number;
    restored: number;
    message: string | null;
  }

  type FollowingFeedStatus = "ok" | "empty" | "unauthenticated" | "restricted" | "error";

  interface FollowingMusicFeedResponse {
    status: FollowingFeedStatus;
    items: RankingTrack[];
    fetchedAt: number | null;
    error: string | null;
  }
  interface Playlist { id: string; name: string; createdAt: string; items: LibraryEntry[]; source?: PlaylistSource | null; linkedSource?: LinkedSource; }
  interface BatchAddResult { playlists: Playlist[]; added: number; duplicates: number; }
  interface ImportPage { mediaId: string; title: string; total: number; items: TrackSnapshot[]; skipped: number; duplicates: number; scanned: number; hasMore: boolean; truncated: boolean; }
  interface SearchHistoryItem { keyword: string; searchedAt: string; count: number; }
  interface PlayHistoryItem { musicMetadata?: MusicMetadata; lastCid: number | null; lastPage: number | null; lastPartName: string | null; bvid: string; title: string; uploader: string; thumbnailUrl: string; durationSeconds: number; lastPlayedAt: string; count: number; }
  interface PlaybackCollection { data: LibraryCollection; memberIndex: number; remaining: number[]; playedCount: number; unitCharged: boolean; chargedUnits: string[]; historyTrack?: TrackSnapshot; }
  interface PlaybackQueueEntry extends TrackSnapshot { entryId?: string; collection?: PlaybackCollection; }
  interface PlaybackHistory { index: number; cid: number | null; pageLevel?: boolean; entryId?: string; bvid?: string; track?: TrackSnapshot; }
  interface PlaybackTraversal { randomRemaining: number[]; history: PlaybackHistory[]; randomPageRound: { bvid: string; playedCount: number; remaining: number[] } | null; shuffle: boolean; loopMode: string; }
  interface PlaybackState { version: number; queue: PlaybackQueueEntry[]; currentIndex: number; positionSeconds: number; page: number | null; cid: number | null; savedAt: number; traversal?: PlaybackTraversal; }
  type PlaybackStateInput = Omit<PlaybackState, "page" | "cid"> & { page?: number | null; cid?: number | null; };
  interface UnavailableTrack { bvid: string; reason: string; markedAt: number; }
  interface PurgeResult { removedFavorites: number; removedPlaylistItems: number; clearedMarks: number; }
  interface ShortcutBindings { previous: string | null; playPause: string | null; next: string | null; volumeUp: string | null; volumeDown: string | null; }
  type ShortcutBindingsInput = Partial<ShortcutBindings>;
  interface Shortcuts { version: number; bindings: ShortcutBindings; }
  interface AiConfigView { apiFormat: string; baseUrl: string; model: string; hasKey: boolean; keyHint: string | null; }
  interface AiConnectionTestResult { ok: boolean; message: string; }
  type SyncCheckInterval = 5 | 10 | 30;
  type SyncScheduleStatus = "unconfigured" | "synced" | "syncing" | "dirty" | "error" | "paused_auth";
  interface SyncConfigView {
    url: string;
    remoteDir: string;
    username: string;
    hasPassword: boolean;
    configured: boolean;
    deviceId: string;
    lastSyncedAt: number | null;
    lastResult: "idle" | "ok" | "error";
    lastError: string;
    autoSync: boolean;
    checkIntervalMinutes: SyncCheckInterval;
    status: SyncScheduleStatus;
    hasPendingChanges: boolean;
    nextCheckAt: number | null;
  }
  interface SyncStatusEvent { view: SyncConfigView; libraryUpdated: boolean; }
  interface SyncExitNotice { active: boolean; }
  interface SyncConnectionTestResult { ok: boolean; message: string; }
  interface SyncReport { downloaded: boolean; uploaded: boolean; favorites: number; playlists: number; history: number; lastSyncedAt: number; }
  interface LyricWord { time: number; text: string; }
  interface LyricLine { time: number; text: string; translation?: string; words?: LyricWord[]; }
  interface Lyrics { lrc: string; trans: string; hasLyric: boolean; lines: LyricLine[]; plainText?: string; }
  interface LyricsOptions { musicMetadata?: MusicMetadata; vkeys: boolean; lrclib: boolean; netease: boolean; autoAi: boolean; useAi: boolean; more?: boolean; title: string; part: string; duration: number; recommendation?: { title: string; artist: string }; }
  interface PageMeta { cid: number; page: number; part: string; duration: number; }
  interface CachedVideoPages { musicMetadata?: MusicMetadata; videos: number; pages: PageMeta[]; cached_at: number; owner?: { mid: number }; }
  interface HomeFeedSeed { bvid: string; title: string; }
  interface CollectionSummary { id: number; title: string; total: number; }
  interface CollectionPage { items: SearchVideo[]; total: number; hasMore: boolean; snapshot: LibraryCollection | null; }
  interface VideoMeta { musicMetadata?: MusicMetadata; title: string; desc: string; duration: number; videos: number; bgm_name: string | null; pages: PageMeta[]; collection: CollectionSummary | null; }
  interface LyricsBinding { song_id: string; song_name: string; singer: string; source: string; confidence: number; checked_at: number; }
  type SongIdentity =
    | { state: "pending"; bestCandidate: Candidate }
    | { state: "confirmed" | "unknown"; bestCandidate?: never };
  type LyricVersion = "mv" | "live" | "cover" | "aiCover" | "speedChanged" | "instrumental" | "backing" | "remix" | "piano" | "guitar" | "acapella" | "orchestral" | "remaster" | "acoustic" | "clip" | "mandarin" | "cantonese" | "japanese" | "korean" | "english";
  interface SubtitleScope { bvid: string; cid: number; generation: number; loggedIn: boolean; }
  interface SubtitleChoice { language: string; label: string; ai: boolean; }
  interface SubtitleCue { time: number; end: number; text: string; }
  interface AlignmentTarget {
    bvid: string; cid: number; songId: string; source: string; versionScale: number; duration: number;
    language: string; ai: boolean; lyrics: LyricLine[];
  }
  interface LyricAlignment {
    reason: string | null; timingConflict?: boolean; biasMs: number; scale: number; matchedLines: number; coverage: number;
    spanMs: number; spreadMs: number; beforeMs: number; afterMs: number;
  }
  interface LyricMatchInfo {
    timelineSource?: "original" | "version" | "subtitle" | "manual";
    originalTiming?: boolean;
    identity: SongIdentity;
    recording: "sameRecording" | "originalSong" | "unknown";
    sync: "word" | "line" | "plain" | "unknown";
    timeScale: number;
    userCalibrated: boolean;
    versionTags: LyricVersion[];
    source: string | null;
    evidence: ("platformMetadata" | "title" | "lexicon" | "ai" | "manualBinding")[];
  }
  interface ResolveOutcome { status: string; song_id: string; song_name: string; singer: string; lyrics: Lyrics | null; offset_ms: number; used_keyword: string; candidates: ScoredCandidate[]; matchInfo?: LyricMatchInfo; /** 后台还可以再查一次更好的。 */ more?: boolean; /** 本次匹配因临时网络或服务器故障失败。 */ retryable?: boolean; }
  interface Candidate { song_id: string; name: string; singer: string; duration: number; }
  interface ScoredCandidate { candidate: Candidate; score: number; }
}

interface CommandMap {
  check_for_update: { args: undefined; result: CommandContract.AvailableUpdate | null };
  open_update_download: { args: undefined; result: null };
  open_update_permission: { args: undefined; result: null };
  open_update_notes: { args: { version: string }; result: null };
  download_update: { args: { version: string; id: number }; result: boolean };
  cancel_update_download: { args: { id: number }; result: null };
  install_update: { args: { force: boolean }; result: "unsaved" | "restarting" | "system" | "permission" };
  main_window_ready: { args: undefined; result: null };
  close_request_seen: { args: { ask: boolean }; result: null };
  hide_to_tray: { args: undefined; result: null };
  request_exit: { args: undefined; result: null };
  exit_ready: { args: { id: number; saved: boolean }; result: null };
  interaction_video: { args: { bvid: string }; result: CommandContract.InteractionVideo };
  interaction_status: { args: { aid: string; generation: number }; result: CommandContract.InteractionStatus };
  interaction_balance: { args: { generation: number }; result: number };
  interaction_folders: { args: { aid: string; generation: number }; result: (CommandContract.AccountFavoriteFolder & { selected: boolean; mediaId: string })[] };
  interaction_emotes: { args: { generation: number; loggedIn: boolean }; result: { name: string; items: { text: string; url: string | null }[] }[] };
  interaction_comments: { args: { query: { aid: string; generation: number; loggedIn: boolean; latest: boolean; page: number; root: string | null } }; result: { items: CommandContract.BiliComment[]; total: number; more: boolean } };
  interaction_write: { args: { bvid: string; aid: string; generation: number; action: CommandContract.InteractionWrite }; result: boolean | null };
  open_comment_link: { args: { url: string }; result: null };
  list_account_favorite_folders: { args: undefined; result: CommandContract.AccountFavoriteFoldersResponse };
  read_account_favorite_page: { args: { mediaId: string; page: number; existing: string[] }; result: CommandContract.ImportPage };
  create_linked_playlist: { args: { kind?: CommandContract.LinkedSourceKind | null; url?: string | null; mediaId?: string | null; targetMid?: number | null; collectionId?: string | null; isPrivate?: boolean | null; name?: string | null }; result: CommandContract.LinkedPlaylistResult };
  refresh_linked_playlist: { args: { playlistId: string; manual?: boolean | null }; result: CommandContract.LinkedPlaylistRefreshResult };
  unlink_playlist: { args: { playlistId: string }; result: CommandContract.Playlist[] };
  open_bilibili_source_url: { args: { url: string }; result: null };
  get_following_music_feed: { args: { mode: "cache" | "auto" | "retry" | "refresh" }; result: CommandContract.FollowingMusicFeedResponse };
  read_public_favorite_page: { args: { link: string; page: number; existing: string[] }; result: CommandContract.ImportPage };
  create_imported_playlist: { args: { name: string; tracks: CommandContract.TrackSnapshotInput[]; sourceUrl?: string | null }; result: CommandContract.Playlist };
  set_taskbar_playback_state: { args: { isPlaying: boolean }; result: null };
  video_network_metered: { args: undefined; result: boolean };
  set_stage_fullscreen: { args: { full: boolean }; result: null };
  set_system_bars: { args: { light: boolean }; result: null };
  open_background_settings: { args: undefined; result: null };
  playback_remote: { args: { command: CommandContract.RemotePlaybackCommand }; result: null };
  playback_snapshot: { args: undefined; result: CommandContract.RemotePlaybackSnapshot | null };
  playback_watch: { args: undefined; result: null };
  merge_playback_journal: { args: undefined; result: { merged: number } };
  open_mini_player: { args: undefined; result: null };
  mini_player_ready: { args: undefined; result: null };
  exit_mini_player: { args: undefined; result: null };
  prepare_audio: { args: { bvId: string; cid?: number | null; cacheCid?: number | null; page?: number | null; part?: string | null; durationSeconds?: number | null; quality?: CommandContract.AudioQuality; audioId?: number | null; allowHires?: boolean | null; allowDolby?: boolean | null }; result: CommandContract.AudioResponse };
  prepare_video: { args: { metered?: boolean; bvId: string; cid?: number | null; quality?: number | null; codecs: ("avc" | "hevc" | "av1")[] }; result: CommandContract.VideoResponse };
  get_danmaku: { args: { cid: number }; result: CommandContract.Danmaku[] };
  release_video: { args: undefined; result: null };
  analyze_track_loudness: { args: { audioUrl: string; key: string; audioId?: number | null; phase: "capture" | "next" | "ended" | "cancel" }; result: { lufs: number; complete: boolean } | null };
  cache_track_audio: { args: { audioUrl: string; bvid: string; cid?: number | null; audioId?: number | null; title: string; uploader: string; thumbnailUrl: string; durationSeconds: number }; result: string };
  get_audio_cache_settings: { args: undefined; result: CommandContract.AudioCacheSettings };
  set_audio_cache_settings: { args: { enabled: boolean; maxBytes: number }; result: CommandContract.AudioCacheSettings };
  list_cached_bvids: { args: undefined; result: string[] };
  get_audio_cache_usage: { args: undefined; result: CommandContract.AudioCacheUsage };
  clear_audio_cache: { args: undefined; result: number };
  get_track_loudness: { args: { key: string; audioId?: number | null }; result: number | null };
  get_video_pages: { args: { bvId: string }; result: CommandContract.VideoPage[] };
  get_video_meta: { args: { bvid: string }; result: CommandContract.VideoMeta };
  get_collection_page: { args: { bvid: string; collectionId: number; page: number; refresh?: boolean | null }; result: CommandContract.CollectionPage };
  get_cached_video_pages: { args: { bvids: string[] }; result: Record<string, CommandContract.CachedVideoPages> };
  cancel_prepare_audio: { args: undefined; result: null };
  debug_register_local_stream: { args: { path: string }; result: string };
  search_videos: { args: { keyword: string; page?: number | null; tids?: number | null; order?: string | null; sortMode?: string | null; rerank: boolean; source?: "suggest" | "channel" | null; manual?: boolean | null; account?: boolean | null }; result: CommandContract.SearchVideo[] };
  get_search_state: { args: undefined; result: CommandContract.SavedSearchState };
  write_search_state: { args: { page: CommandContract.SearchStatePage }; result: CommandContract.SearchStateHistoryItem[] };
  delete_search_state_history: { args: { keyword: string }; result: CommandContract.SearchStateHistoryItem[] };
  clear_search_state_history: { args: undefined; result: CommandContract.SearchStateHistoryItem[] };
  restore_search_state_history: { args: { items: CommandContract.SearchStateHistoryItem[] }; result: CommandContract.SearchStateHistoryItem[] };
  get_music_ranking: { args: { source: "ranking" | "newSongs" | "forYou"; mode: "cache" | "auto" | "retry" | "refresh"; today: string }; result: { section: { date: string; fetchedAt: number; items: CommandContract.RankingTrack[]; seeds?: CommandContract.HomeFeedSeed[]; noSeedsDate?: string }; newSongs: CommandContract.RankingTrack[]; sequence: number; restricted: boolean; error: string | null; requestAt: number | null; available?: boolean } };
  get_stream_source: { args: undefined; result: string };
  get_yt_dlp_availability: { args: undefined; result: CommandContract.YtDlpAvailability };
  set_stream_source: { args: { source: string }; result: string };
  open_bilibili_video: { args: { bvId: string }; result: null };
  open_bilibili_favorite: { args: { url: string }; result: null };
  choose_background_image: { args: undefined; result: CommandContract.BackgroundImage | null };
  load_background_image: { args: { path: string }; result: CommandContract.BackgroundImage };
  list_favorites: { args: undefined; result: CommandContract.LibraryEntry[] };
  restore_favorites: { args: { items: CommandContract.RestoredEntry[] }; result: CommandContract.LibraryEntry[] };
  toggle_favorite: { args: { track: CommandContract.TrackSnapshotInput }; result: CommandContract.FavoriteToggleResult };
  reorder_favorite: { args: { fromIndex: number; toIndex: number }; result: CommandContract.LibraryEntry[] };
  toggle_collection_favorite: { args: { collection: CommandContract.LibraryCollection }; result: CommandContract.FavoriteToggleResult };
  add_collection_to_playlist: { args: { id: string; collection: CommandContract.LibraryCollection }; result: CommandContract.Playlist[] };
  add_collection_videos_to_playlist: { args: { id: string; collection: CommandContract.LibraryCollection }; result: CommandContract.BatchAddResult };
  update_collection_entry: { args: { entryId: string; playlistId?: string | null; collection: CommandContract.LibraryCollection }; result: boolean };
  remove_collection_entry: { args: { entryId: string; playlistId?: string | null }; result: null };
  list_playlists: { args: undefined; result: CommandContract.Playlist[] };
  create_playlist: { args: { name: string }; result: CommandContract.Playlist[] };
  rename_playlist: { args: { id: string; name: string }; result: CommandContract.Playlist[] };
  delete_playlist: { args: { id: string }; result: CommandContract.Playlist[] };
  add_to_playlist: { args: { id: string; track: CommandContract.TrackSnapshotInput }; result: CommandContract.Playlist[] };
  restore_playlist_items: { args: { id: string; items: CommandContract.RestoredEntry[] }; result: CommandContract.Playlist[] };
  remove_from_playlist: { args: { id: string; bvid: string }; result: CommandContract.Playlist[] };
  reorder_playlist_item: { args: { id: string; fromIndex: number; toIndex: number }; result: CommandContract.Playlist[] };
  reorder_playlist: { args: { fromIndex: number; toIndex: number }; result: CommandContract.Playlist[] };
  record_search_history: { args: { keyword: string }; result: null };
  clear_search_history: { args: undefined; result: CommandContract.SearchHistoryItem[] };
  restore_search_history: { args: { items: CommandContract.SearchHistoryItem[] }; result: null };
  get_shortcuts: { args: undefined; result: CommandContract.Shortcuts };
  set_shortcuts: { args: { bindings: CommandContract.ShortcutBindingsInput }; result: null };
  record_play: { args: { track: CommandContract.TrackSnapshotInput; lastCid?: number | null; lastPage?: number | null; lastPartName?: string | null }; result: null };
  get_play_history: { args: undefined; result: CommandContract.PlayHistoryItem[] };
  delete_play_history: { args: { bvids: string[] }; result: CommandContract.PlayHistoryItem[] };
  restore_play_history: { args: { items: CommandContract.PlayHistoryItem[] }; result: CommandContract.PlayHistoryItem[] };
  get_playback_state: { args: undefined; result: CommandContract.PlaybackState | null };
  save_playback_state: { args: { state: CommandContract.PlaybackStateInput }; result: null };
  clear_playback_state: { args: undefined; result: null };
  mark_track_unavailable: { args: { bvid: string; reason: string }; result: null };
  clear_track_unavailable: { args: { bvid: string }; result: null };
  list_unavailable_tracks: { args: undefined; result: CommandContract.UnavailableTrack[] };
  list_disabled_pages: { args: undefined; result: Record<string, number[]> };
  set_page_disabled: { args: { bvid: string; cid: number; disabled: boolean }; result: null };
  clear_disabled_pages: { args: { bvid: string }; result: null };
  purge_unavailable_tracks: { args: { bvids: string[] }; result: CommandContract.PurgeResult };
  get_ai_config: { args: undefined; result: CommandContract.AiConfigView };
  set_ai_config: { args: { apiFormat: string; baseUrl: string; model: string; apiKey: string }; result: CommandContract.AiConfigView };
  test_ai_connection: { args: { apiFormat?: string | null; baseUrl?: string | null; model?: string | null; apiKey?: string | null }; result: CommandContract.AiConnectionTestResult };
  delete_ai_key: { args: undefined; result: CommandContract.AiConfigView };
  get_saved_recommendations: { args: undefined; result: CommandContract.SavedRecommendations };
  get_lyrics_by_id: { args: { songId: string }; result: CommandContract.Lyrics };
  search_lyrics_songs: { args: { keyword: string; options: CommandContract.LyricsOptions }; result: CommandContract.Candidate[] };
  list_subtitles: { args: CommandContract.SubtitleScope; result: { needLogin: boolean; choices: CommandContract.SubtitleChoice[] } };
  get_subtitle_lines: { args: CommandContract.SubtitleScope & { language: string; ai: boolean }; result: CommandContract.SubtitleCue[] };
  align_lyrics: { args: { generation: number; loggedIn: boolean; target: CommandContract.AlignmentTarget; captions?: CommandContract.LyricLine[] | null; force: boolean }; result: CommandContract.LyricAlignment | null };
  restore_lyrics_timing: { args: { bvid: string; cid: number; automatic: boolean }; result: null };
  get_lyrics_offset: { args: { bvid: string; cid: number }; result: number };
  set_lyrics_offset: { args: { bvid: string; cid: number; offsetMs: number }; result: null };
  resolve_lyrics: { args: { bvid: string; cid: number; force?: boolean | null; options: CommandContract.LyricsOptions }; result: CommandContract.ResolveOutcome & { matchInfo: CommandContract.LyricMatchInfo } };
  verify_lyrics_candidate: { args: { bvid: string; cid: number; candidate: CommandContract.Candidate; lyrics: CommandContract.LyricLine[]; captions: CommandContract.LyricLine[]; duration: number }; result: boolean };
  set_lyrics_binding: { args: { bvid: string; cid: number; songId: string; songName: string; singer: string }; result: null };
  reject_lyrics_candidates: { args: { bvid: string; cid: number; songIds: string[] }; result: null };
  get_recommendations: { args: { userHint?: string | null }; result: CommandContract.SavedRecommendations };
  export_data: { args: undefined; result: string | null };
  export_diagnostics: { args: undefined; result: string | null };
  record_frontend_error: { args: { message: string }; result: null };
  import_data: { args: undefined; result: string | { message: string; backgroundPath: string | null } | null };
  get_sync_config: { args: undefined; result: CommandContract.SyncConfigView };
  get_sync_status: { args: undefined; result: CommandContract.SyncConfigView };
  save_sync_config: { args: { url: string; remoteDir: string; username: string; password?: string | null; autoSync?: boolean | null; checkIntervalMinutes?: CommandContract.SyncCheckInterval | null }; result: CommandContract.SyncConfigView };
  set_sync_auto_settings: { args: { autoSync: boolean; checkIntervalMinutes: CommandContract.SyncCheckInterval }; result: CommandContract.SyncConfigView };
  test_sync_connection: { args: { url: string; remoteDir: string; username: string; password?: string | null }; result: CommandContract.SyncConnectionTestResult };
  sync_now: { args: undefined; result: CommandContract.SyncReport };
  clear_sync_credentials: { args: undefined; result: CommandContract.SyncConfigView };
  get_account_status: { args: undefined; result: CommandContract.AccountStatusView };
  refresh_account_profile: { args: undefined; result: CommandContract.AccountStatusView };
  account_qr_generate: { args: undefined; result: CommandContract.QrLoginSession };
  account_qr_poll: { args: { key: string; replaceLocked?: boolean }; result: CommandContract.QrPollResult };
  account_web_login: { args: { replaceLocked?: boolean }; result: CommandContract.AccountStatusView | null };
  account_logout: { args: undefined; result: CommandContract.AccountStatusView };
}

type CommandArguments<K extends keyof CommandMap> = CommandMap[K]["args"] extends undefined
  ? [args?: undefined]
  : {} extends CommandMap[K]["args"]
    ? [args?: CommandMap[K]["args"]]
    : [args: CommandMap[K]["args"]];
type CommandInvoke = <K extends keyof CommandMap>(command: K, ...args: CommandArguments<K>) => Promise<CommandMap[K]["result"]>;
