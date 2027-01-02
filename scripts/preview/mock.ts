import { songs } from "./songs.ts";

/** 预览用的假后端：全部是编造的数据，只存在内存里，刷新就复原。不发任何对外请求，也不进正式包。 */
type Commands = CommandMap;
type Handlers = { [K in keyof Commands]?: (args: Commands[K]["args"]) => Commands[K]["result"] | Promise<Commands[K]["result"]> };
type Track = CommandContract.TrackSnapshot & { playCount: number; pubdate: number };
type VideoEntry = Extract<CommandContract.LibraryEntry, { kind: "video" }>;
type CollectionEntry = Extract<CommandContract.LibraryEntry, { kind: "collection" }>;

const options = new URLSearchParams(location.search);
const flag = (name: string) => options.get("state")?.split(",").includes(name) ?? false;
const empty = flag("empty"), guest = flag("guest"), offline = flag("offline"), many = flag("many");
const now = Date.now(), HOUR = 3_600_000, DAY = 24 * HOUR;

const bvid = (index: number) => `BV1${String(index).padStart(9, "0")}`;
const thumbnail = (index: number) => songs[index % songs.length][0] === "没有封面的歌" ? "" : `${location.origin}/__preview/cover/${index % songs.length}.svg`;
const tracks: readonly Track[] = songs.map(([title, artist, uploader, seconds], index) => {
  return {
    bvid: bvid(index), title: `【${["4K", "无损", "LIVE", "Hi-Res"][index % 4]}】${title}${artist ? ` - ${artist}` : ""}`, uploader,
    ...(artist ? { musicMetadata: { title, artist } } : {}), thumbnailUrl: thumbnail(index), durationSeconds: seconds,
    addedAt: String(now - index * 7 * HOUR), playCount: 1_286_000 - index * 21_000, pubdate: Math.round((now - index * 9 * DAY) / 1000),
  };
});
// 资料库只用前 28 首，400 首模式也留出没听过的歌供精选和推荐。
const saved = 28;
const library = Array.from({ length: many ? 400 : saved }, (_, i) => {
  const index = i % saved;
  return { ...tracks[index], bvid: bvid(Math.floor(i / saved) * songs.length + index) };
});
const indexOf = (id: string) => Number(id.slice(3)) % songs.length;
const pagesOf = (index: number): CommandContract.VideoPage[] => {
  const [title, , , seconds, pages = 1] = songs[index % songs.length];
  return Array.from({ length: pages }, (_, page) => ({ page: page + 1, cid: 1000 * index + page + 1, part: pages > 1 ? `${title.slice(0, 6)} 第 ${page + 1} 段` : title, durationSeconds: seconds + page }));
};
const entry = (track: Track): VideoEntry => ({ kind: "video", entryId: `video:${track.bvid.toLowerCase()}`, video: track });
const collection: CollectionEntry = {
  kind: "collection", entryId: "collection:31", collectionId: 31, anchorBvid: bvid(12), title: "山谷不插电 · 夏夜现场", thumbnailUrl: thumbnail(14), videoCount: 7,
  addedAt: String(now - 3 * DAY), snapshot: { fetchedAt: String(now - DAY), items: library.slice(12, 19) }, sourceStatus: "active",
};
const mixed: CommandContract.LibraryEntry[] = library.map(entry);
mixed.splice(4, 0, collection);
const linked: CommandContract.LinkedSource = {
  linkId: "link-1", kind: "bili-fav", mediaId: "42", accountMid: 7, isPrivate: false, url: "https://www.bilibili.com/list/ml42", sourceTitle: "夏天的歌",
  linkedAt: now - 30 * DAY, lastRefreshedAt: now - HOUR, sourceTracks: { [mixed[7].entryId]: "removed" }, trackDecisions: {},
};

let unavailable = empty ? [] : [{ bvid: bvid(9), reason: "该视频已被删除或设为私密", markedAt: now }];
let favorites: CommandContract.LibraryEntry[] = empty ? [] : mixed.slice(0, many ? 400 : 22);
let playlists: CommandContract.Playlist[] = empty ? [] : [
  { id: "p1", name: "夏夜驾驶", createdAt: String(now), items: mixed.slice(8, 24) },
  { id: "p2", name: "夏天的歌", createdAt: String(now), items: mixed.slice(), linkedSource: linked },
  { id: "p3", name: "睡前听的民谣和一些名字很长很长的现场录音合集", createdAt: String(now), items: mixed.slice(14, 27) },
  { id: "p4", name: "只有一首", createdAt: String(now), items: mixed.slice(9, 10) },
  { id: "p5", name: "空歌单", createdAt: String(now), items: [] },
];
let history: CommandContract.PlayHistoryItem[] = empty ? [] : library.slice(0, 200).map((track, index) => ({
  ...track, lastPlayedAt: String(now - index * 5 * HOUR), count: 3, lastCid: null, lastPage: null, lastPartName: null,
}));
let searches: CommandContract.SearchStateHistoryItem[] = empty ? [] : ["海盐与汽水", "三号月台", "雨声 白噪音", "钢琴 睡前", "晚风乐队"].map(keyword => ({ keyword, searchedAt: now }));
let shortcuts: CommandContract.ShortcutBindings = { previous: null, playPause: null, next: null, volumeUp: null, volumeDown: null };
let cache = { enabled: true, maxBytes: 2 * 1024 ** 3 };
const sync: CommandContract.SyncConfigView = {
  url: "https://dav.example.com", remoteDir: "/bili-music", username: "demo", hasPassword: true, configured: !empty, deviceId: "preview", lastSyncedAt: now - 10 * 60_000,
  lastResult: "ok", lastError: "", autoSync: true, checkIntervalMinutes: 10, status: empty ? "unconfigured" : "synced", hasPendingChanges: false, nextCheckAt: now + 10 * 60_000,
};
const account: CommandContract.AccountStatusView = {
  generation: 1, status: guest ? "guest" : "authenticated", health: "ok", notice: null, activePlaybackSource: "guest", cookiesFileState: "missing", checkedAt: now,
  profile: guest ? null : { mid: 7, uname: "预览用户", avatarUrl: "", level: 5, levelExp: 21_460, levelMinExp: 10_800, levelNextExp: 28_800, coins: 1284.5, seniorMember: false, vipActive: true, vipType: 2, vipLabel: "年度大会员", vipTheme: "annual_vip", vipDueDate: now + 212 * DAY },
};
const ai: CommandContract.AiConfigView = { apiFormat: "openai-chat-completions", baseUrl: "https://api.example.com/v1", model: "demo", hasKey: !empty, keyHint: empty ? "" : "••••abcd" } as CommandContract.AiConfigView;

const words = ["把口袋里的海风留到最后一站", "灯一盏一盏慢下来", "我们沿着没有名字的路", "数着对岸忽明忽暗的船", "你说晚一点也没关系", "反正夏天还很长很长", "汽水的泡沫升起来又散开", "像一句没说完的话",
  "把窗户再开大一点", "让整条街的蝉鸣进来", "如果明天刚好下雨", "就把歌调到最小声", "慢慢走 慢慢走", "影子在身后跟了一路", "等潮水退到很远的地方", "再把名字写在沙滩上"];
const translations = ["Keep the sea breeze until the last stop", "One by one the lights slow down", "Along a road without a name", "Counting boats across the bay"];
/** 序号 7 没有歌词，8 只有没把握的候选，10 带翻译，其余都有逐句歌词。 */
function lyricsOf(index: number): CommandContract.LyricLine[] {
  if (index === 7 || index === 8) return [];
  const seconds = songs[index][3];
  return Array.from({ length: Math.floor((seconds - 16) / 5) }, (_, line) => ({
    time: 8 + line * 5, end: 12.6 + line * 5, text: words[(line + index) % words.length], ...(index === 10 ? { translation: translations[line % translations.length] } : {}),
  } as CommandContract.LyricLine));
}

/** 背景图主题用的合成壁纸。 */
const wallpaper: CommandContract.BackgroundImage = { path: "preview/wallpaper.svg", displayName: "示例壁纸", width: 800, height: 1200, dataUrl: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#5c7fa3"/><stop offset=".55" stop-color="#d9a37c"/><stop offset="1" stop-color="#3a2b3d"/></linearGradient></defs><rect width="800" height="1200" fill="url(#g)"/><circle cx="560" cy="520" r="110" fill="#ffe9c9"/><path d="M0 760 200 640 420 780 640 660 800 740V1200H0Z" fill="#2c2536"/></svg>`)}` };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const video = (track: Track): CommandContract.SearchVideo => ({ ...track });
const withoutItem = (id: string, match: (item: CommandContract.LibraryEntry) => boolean) => playlists = playlists.map(playlist => playlist.id === id ? { ...playlist, items: playlist.items.filter(item => !match(item)) } : playlist);
const same = (item: CommandContract.LibraryEntry, id: string) => item.kind === "video" && item.video.bvid === id;
function restore(list: readonly CommandContract.LibraryEntry[], items: readonly CommandContract.RestoredEntry[]) {
  const next = list.slice();
  for (const { index, entry: item } of items) next.splice(index, 0, item);
  return next;
}
function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = list.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
const folder = (title: string, count: number, index: number, isPrivate = false): CommandContract.AccountFavoriteFolder => ({
  kind: "bili-fav", mediaId: String(42 + index), targetMid: 7, collectionId: null, title, count, isPrivate, coverUrl: thumbnail(index * 3 + 2), url: `https://www.bilibili.com/list/ml${42 + index}`,
} as CommandContract.AccountFavoriteFolder);

const handlers: Handlers = {
  main_window_ready: () => null, check_for_update: () => ({ version: "9.9.9", status: "ready", size: 1024, installable: false, downloaded: false, blocked: null }), record_frontend_error: () => null, set_taskbar_playback_state: () => null,
  get_sync_status: () => sync, get_sync_config: () => sync, sync_now: async () => { await wait(1200); throw new Error("预览里没有真的同步"); },
  get_search_state: () => ({ version: 1, history: searches, lastResult: null }), write_search_state: () => searches,
  delete_search_state_history: ({ keyword }) => searches = searches.filter(item => item.keyword !== keyword),
  clear_search_state_history: () => searches = [], restore_search_state_history: ({ items }) => searches = items, clear_search_history: () => [], restore_search_history: () => null, record_search_history: () => null,
  search_videos: async ({ page }) => {
    await wait(500);
    if (offline) throw new Error("网络连接失败");
    return (page ?? 1) > 2 ? [] : library.slice(((page ?? 1) - 1) * 14, (page ?? 1) * 14).map(video);
  },
  list_favorites: () => favorites, restore_favorites: ({ items }) => favorites = restore(favorites, items), reorder_favorite: ({ fromIndex, toIndex }) => favorites = moved(favorites, fromIndex, toIndex),
  toggle_favorite: ({ track }) => {
    const liked = favorites.some(item => same(item, track.bvid));
    favorites = liked ? favorites.filter(item => !same(item, track.bvid)) : [entry({ ...library[0], ...track, addedAt: String(Date.now()) }), ...favorites];
    return { favorited: !liked, items: favorites };
  },
  toggle_collection_favorite: () => {
    const liked = favorites.some(item => item.kind === "collection");
    favorites = liked ? favorites.filter(item => item.kind !== "collection") : [collection, ...favorites];
    return { favorited: !liked, items: favorites };
  },
  list_playlists: () => playlists, create_playlist: ({ name }) => playlists = [{ id: `p${Date.now()}`, name, createdAt: String(Date.now()), items: [] }, ...playlists],
  rename_playlist: ({ id, name }) => playlists = playlists.map(item => item.id === id ? { ...item, name } : item), delete_playlist: ({ id }) => playlists = playlists.filter(item => item.id !== id),
  add_to_playlist: ({ id, track }) => playlists = playlists.map(item => item.id === id ? { ...item, items: [...item.items, entry({ ...library[0], ...track, addedAt: String(Date.now()) })] } : item),
  remove_from_playlist: ({ id, bvid: target }) => withoutItem(id, item => same(item, target)), restore_playlist_items: ({ id, items }) => playlists = playlists.map(item => item.id === id ? { ...item, items: restore(item.items, items) } : item),
  remove_collection_entry: ({ entryId, playlistId }) => { if (playlistId) withoutItem(playlistId, item => item.entryId === entryId); else favorites = favorites.filter(item => item.entryId !== entryId); return null; },
  reorder_playlist_item: ({ id, fromIndex, toIndex }) => playlists = playlists.map(item => item.id === id ? { ...item, items: moved(item.items, fromIndex, toIndex) } : item), reorder_playlist: ({ fromIndex, toIndex }) => playlists = moved(playlists, fromIndex, toIndex),
  unlink_playlist: ({ playlistId }) => playlists = playlists.map(({ linkedSource, ...item }) => item.id === playlistId ? item : { ...item, ...(linkedSource ? { linkedSource } : {}) }),
  update_collection_entry: () => true, refresh_linked_playlist: async () => { await wait(800); throw new Error("预览里没有真的更新"); },
  list_unavailable_tracks: () => unavailable, list_disabled_pages: () => ({}), set_page_disabled: () => null, clear_disabled_pages: () => null,
  mark_track_unavailable: () => null, clear_track_unavailable: () => null, purge_unavailable_tracks: ({ bvids }) => {
    const confirmed = unavailable.filter(item => bvids.includes(item.bvid));
    const keep = (entry: CommandContract.LibraryEntry) => !confirmed.some(item => same(entry, item.bvid));
    const count = favorites.length;
    favorites = favorites.filter(keep);
    let removedPlaylistItems = 0;
    for (const playlist of playlists) {
      const before = playlist.items.length;
      playlist.items = playlist.items.filter(keep);
      removedPlaylistItems += before - playlist.items.length;
    }
    unavailable = unavailable.filter(item => !confirmed.includes(item));
    return { removedFavorites: count - favorites.length, removedPlaylistItems, clearedMarks: confirmed.length };
  },
  get_play_history: () => history, record_play: () => null, delete_play_history: ({ bvids }) => history = history.filter(item => !bvids.includes(item.bvid)),
  restore_play_history: ({ items }) => history = [...history, ...items].sort((a, b) => Number(b.lastPlayedAt) - Number(a.lastPlayedAt)),
  get_cached_video_pages: ({ bvids }) => Object.fromEntries(bvids.map(id => [id, { videos: pagesOf(indexOf(id)).length, cached_at: now, owner: { mid: 9 }, pages: pagesOf(indexOf(id)).map(page => ({ ...page, duration: page.durationSeconds })) }])) as unknown as Commands["get_cached_video_pages"]["result"],
  get_video_pages: ({ bvId }) => pagesOf(indexOf(bvId)),
  get_video_meta: ({ bvid: id }) => { const index = indexOf(id), pages = pagesOf(index); return { title: tracks[index].title, desc: "合成数据，仅供预览。", duration: songs[index][3], videos: pages.length, bgm_name: null, pages: pages.map(page => ({ ...page, duration: page.durationSeconds })), collection: index >= 12 && index < 19 ? { id: 31, title: collection.title, total: 7 } : null } as unknown as CommandContract.VideoMeta; },
  get_collection_page: async () => { await wait(300); return { items: collection.snapshot.items.map(item => ({ ...item, playCount: 1, pubdate: 1 })), total: 7, hasMore: false, snapshot: collection } as unknown as CommandContract.CollectionPage; },
  prepare_audio: async ({ bvId }) => {
    await wait(offline ? 600 : 160);
    if (offline) throw new Error("网络连接失败");
    const track = tracks[indexOf(bvId)];
    return { audioUrl: `${location.origin}/__preview/audio.wav?s=${track.durationSeconds}`, audioId: 30280, isFallback: false, availableAudioIds: [30280, 30232, 30216], title: track.title, uploader: track.uploader, thumbnailUrl: track.thumbnailUrl, durationSeconds: track.durationSeconds };
  },
  prepare_video: ({ quality }) => {
    if (offline) throw new Error("网络连接失败");
    const qualities = [
      { id: 112, label: "1080P 高码率", available: false, reason: "需要大会员" },
      { id: 80, label: "1080P", available: !guest, reason: guest ? "登录后可选" : "" },
      { id: 64, label: "720P", available: true, reason: "" },
      { id: 16, label: "360P", available: true, reason: "" },
    ];
    const selected = qualities.find(item => item.available && (!quality || item.id <= quality));
    if (!selected) throw new Error("这个视频暂时没有提供");
    // 3 秒静音变色样片，预览不访问外网。各档共用，播完停在末帧。
    const videoUrl = "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAPebW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAC7gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAwh0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAC7gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAACAAAAASAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAu4AAAAAAABAAAAAAKAbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAA8AAAAtABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACK21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAetzdGJsAAAAv3N0c2QAAAAAAAAAAQAAAK9hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAACAAEgBIAAAASAAAAAAAAAABFUxhdmM2My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANWF2Y0MBZAAK/+EAGGdkAAqsshL8RgIgAAADACAAAAMDweJEyQEABmjrw8siwP34+AAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAMkgAAAAAAAAAYc3R0cwAAAAAAAAABAAAALQAABAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAALQAAAAEAAADIc3RzegAAAAAAAAAAAAAALQAAAB0AAAAWAAAAGgAAABsAAAAbAAAAGwAAABsAAAAaAAAAGwAAABsAAAAbAAAAGgAAABsAAAAbAAAAGwAAABsAAAAbAAAAGwAAABsAAAAbAAAAGwAAABsAAAAcAAAAGwAAABsAAAAcAAAAGwAAABsAAAAbAAAAGgAAABsAAAAaAAAAGgAAABsAAAAaAAAAGwAAABsAAAAbAAAAHAAAABsAAAAbAAAAGwAAABsAAAAbAAAAGgAAABRzdGNvAAAAAAAAAAEAAAQOAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2My4xNi4xMDAAAAAIZnJlZQAABL9tZGF0AAAAGWWIhA7//uOr+BTRR0HPX/pHcUNGMKoTv4EAAAASQZo7EO+V4z7n1X8FlFTnU0s+AAAAFkGaTwhkymEO/5Bxn24mZeeukNTSz4EAAAAXQZpyeEPJlMCHf5Bxn24mYBPT9IamlnwAAAAXQZqSeEPJlMCHf5Bxn24mYBPT9Iamln0AAAAXQZqyeEPJlMCHf5Bxn24mYBPT9Iamln0AAAAXQZrSeEPJlMCHf5Bxn24mYBPT9Iamln0AAAAWQZryeEPJlMCHf5BxnMngHdrpDU0s+QAAABdBmxJ4Q8mUwId/kHGfbiZgE9P0hqaWfAAAABdBmzJ4Q8mUwId/kHGcyeBrVa6Q1NLPgAAAABdBm1J4Q8mUwId/kHGfcIRgE9P0hqaWfQAAABZBm3J4Q8mUwId/kHGcyeAd2ukNTSz4AAAAF0GbknhDyZTAh3+QcZ9whGAT0/SGppZ8AAAAF0GbsnhDyZTAh3+QcZ9whGAT0/SGppZ9AAAAF0Gb0nhDyZTAh3+QcZ9whGAT0/SGppZ9AAAAF0Gb8nhDyZTAh3+QcZ9whGAT0/SGppZ9AAAAF0GaEnhDyZTAh3+QcZ9whGXnrpDU0s+AAAAAF0GaMnhDyZTAh3+QcZ9z7r+CyipzqaWfAAAAF0GaUnhDyZTAh3+QcZ9z7r/XI/SGppZ9AAAAF0GacnhDyZTAh3+QcZ9z7r+CyipzqaWfAAAAF0GaknhDyZTAh3+QcZ9z7r/XI/SGppZ8AAAAF0GasnhDyZTAh3+QcZ9z7r/XI/SGppZ9AAAAGEGa0nhDyZTAh3+QcZ9z4DZ/ExU51NLPgAAAABdBmvJ4Q8mUwId/kHGfc+6/1yP0hqaWfQAAABdBmxJ4Q8mUwId/kHGfc+A2thipzqaWfQAAABhBmzJ4Q8mUwId/kHGfc+A2fxMVOdTSz4AAAAAXQZtSeEPJlMCHf5Bxn3PgNrYYqc6mln0AAAAXQZtyeEPJlMCHf5Bxn3PgNrYYqc6mlnwAAAAXQZuSeEPJlMCHf5Bxn3PgNrYYqc6mln0AAAAWQZuyeEPJlMCHf5Bxn3PgMhP0hqaWfQAAABdBm9J4Q8mUwId/kHGfc+A2thipzqaWfAAAABZBm/J4Q8mUwId/kHGfc+AyE/SGppZ8AAAAFkGaEnhDyZTAh3+QcZ9z4DIT9Iamln0AAAAXQZoyeEPJlMCHf5Bxn3PgNsH4qc6mlnwAAAAWQZpSeEPJlMCHf5Bxn3PgMhP0hqaWfQAAABdBmnJ4Q8mUwId/kHGfc+A2wfipzqaWfAAAABdBmpJ4Q8mUwId/kHGfc+A2wfipzqaWfQAAABdBmrJ4Q8mUwId/kHGfc+A2wfipzqaWfQAAABhBmtJ4Q8mUwId/kHGfc+A2gGcVOdTSz4EAAAAXQZryeEPJlMCHf5Bxn3PgNsH4qc6mln0AAAAXQZsSeEPJlMCHf5Bxn3Puv+kj9IamlnwAAAAXQZsyeEPJlMCG/4qnftfOqsM4VNNTKz4AAAAXQZtSeEPJlMCG/4qnftf8U2ZNvRVLE/EAAAAXQZtyeEPJlMCG/4qnftf8U2ZNvRVLE/AAAAAWQZuSeEPJlMCF/4fDP88XdRYeUnhvjg==";
    return { videoUrl, qualityId: selected.id, qualities, muxed: false };
  },
  release_video: () => null,
  get_danmaku: ({ cid }) => {
    if (offline) throw new Error("网络连接失败");
    const words = ["好听到循环一整天", "2026 年还有人在听吗", "前奏一响就起鸡皮疙瘩", "哈哈哈哈哈哈", "夏天的风吹过来了", "单曲循环第 100 遍", "这句真的绝了", "晚安", "打卡", "从电影那边过来的", "谁懂啊这个转音", "吉他好干净", "数着对岸忽明忽暗的船", "想起了高中的操场", "❤️❤️❤️", "UP 主快出下一首", "耳机党狂喜", "失恋的时候听哭了", "The bass line is so good", "给我也整一个"];
    const colors = [0xffffff, 0xffffff, 0xffffff, 0xfe0302, 0xffff00, 0x00cd00, 0x4266be, 0xcc0273];
    const pick = (index: number, size: number) => (index * 7919 + cid * 31) % size;
    return Array.from({ length: 2400 }, (_, index) => ({ time: index * .1, mode: index % 23 === 0 ? 5 : index % 31 === 0 ? 4 : 1, size: index % 9 ? 25 : 18, color: colors[pick(index, colors.length)], weight: pick(index, 11), text: words[pick(index, words.length)] }));
  },
  cancel_prepare_audio: () => null, cache_track_audio: () => null as never, list_cached_bvids: () => library.filter((_, index) => index % 3 === 0).map(track => track.bvid), get_track_loudness: () => null, analyze_track_loudness: () => null,
  get_playback_state: () => empty ? null : { version: 2, queue: library.slice(0, 14), currentIndex: 0, positionSeconds: 42, page: 1, cid: 1, savedAt: Math.round(now / 1000) } as unknown as CommandContract.PlaybackState,
  save_playback_state: () => null, clear_playback_state: () => null,
  get_account_status: () => account, refresh_account_profile: () => account, account_web_login: () => null, account_logout: () => ({ ...account, status: "guest", profile: null, generation: 2 }),
  account_qr_generate: () => ({ key: "preview", qrSize: 21, qrPath: "M0 0h7v7H0zM14 0h7v7h-7zM0 14h7v7H0zM9 9h3v3H9zM14 14h3v3h-3z" }), account_qr_poll: () => ({ status: "waiting", message: "", account: null }),
  get_music_ranking: async ({ source }) => {
    await wait(300);
    const items = tracks.slice(source === "newSongs" ? 6 : 0);
    return { section: { date: "2026-12-25", fetchedAt: now, items: offline ? [] : items }, newSongs: [], sequence: 1, restricted: false, error: offline ? "网络连接失败" : null, requestAt: now, available: true } as unknown as Commands["get_music_ranking"]["result"];
  },
  get_following_music_feed: () => ({ status: guest ? "guest" : "ok", items: guest || empty ? [] : library.slice(5, 20), fetchedAt: now, error: null }) as unknown as CommandContract.FollowingMusicFeedResponse,
  get_saved_recommendations: () => ({ version: 1, items: empty ? [] : library.slice(12, 24).map(video), generated_at: Math.round(now / 1000) - 3600, description: "傍晚下班路上，想听点松弛的" }),
  get_recommendations: async () => { await wait(1500); return { version: 1, items: library.slice(3, 15).map(video), generated_at: Math.round(Date.now() / 1000), description: "" }; },
  get_ai_config: () => ai, set_ai_config: () => ai, delete_ai_key: () => ai, get_shortcuts: () => ({ version: 1, bindings: shortcuts }), set_shortcuts: ({ bindings }) => { shortcuts = { ...shortcuts, ...bindings }; return null; },
  get_audio_cache_settings: () => cache, set_audio_cache_settings: settings => cache = settings, get_audio_cache_usage: () => ({ bytes: 1.3 * 1024 ** 3, items: 128 }), clear_audio_cache: () => 128,
  get_stream_source: () => "auto", set_stream_source: ({ source }) => source, get_yt_dlp_availability: () => ({ available: false, path: "" }),
  get_lyrics_offset: () => 0, set_lyrics_offset: () => null, restore_lyrics_timing: () => null, set_lyrics_binding: () => null, reject_lyrics_candidates: () => null, list_subtitles: () => ({ needLogin: false, choices: [] }), get_subtitle_lines: () => [],
  verify_lyrics_candidate: () => false, align_lyrics: () => null as never, get_lyrics_by_id: () => ({ lrc: "", trans: "", hasLyric: true, lines: lyricsOf(0) }),
  search_lyrics_songs: () => [{ song_id: "q2", name: "候选歌词", singer: "候选歌手", duration: 220 }] as unknown as CommandContract.Candidate[],
  resolve_lyrics: async ({ bvid: id }) => {
    await wait(400);
    const index = indexOf(id), [title, artist, uploader, seconds] = songs[index], lines = lyricsOf(index), found = lines.length > 0;
    const candidate = { song_id: "q1", name: title, singer: artist || uploader, duration: seconds };
    return { status: found ? "auto" : index === 8 ? "candidates" : "none", song_id: "q1", song_name: title, singer: artist || uploader, lyrics: found ? { lrc: "", trans: "", hasLyric: true, lines } : null, offset_ms: 0, used_keyword: title,
      candidates: index === 7 ? [] : [{ candidate, score: .9 }],
      matchInfo: { identity: found ? { state: "confirmed" } : index === 8 ? { state: "pending", bestCandidate: candidate } : { state: "unknown" }, recording: "sameRecording", sync: "line", timeScale: 1, userCalibrated: false, versionTags: [], source: "示例歌词", evidence: ["title"], timelineSource: "original" } } as unknown as Commands["resolve_lyrics"]["result"];
  },
  interaction_video: () => ({ aid: "1", uid: "9", name: "小岛广播站", avatar: null, limit: 2, plays: 1_286_000, likes: 52_000, coins: 8042, favorites: 12_345, replies: 328, published: Math.round((now - 200 * DAY) / 1000) }) as unknown as CommandContract.InteractionVideo,
  interaction_status: () => ({ liked: false, coins: 0, saved: false, following: false }) as unknown as CommandContract.InteractionStatus, interaction_balance: () => 236, interaction_write: () => null,
  interaction_folders: () => [folder("默认收藏夹", 120, 0, true), folder("夏天的歌", 34, 1)].map((item, index) => ({ ...item, mediaId: String(index), selected: !index })),
  interaction_emotes: () => [
    { name: "默认", items: ["[微笑]", "[喜欢]", "[鼓掌]"].map(text => ({ text, url: null })) },
    { name: "颜文字", items: [{ text: "(=・ω・=)", url: null }] },
  ],
  interaction_comments: ({ query: { root } }) => ({ items: Array.from({ length: root ? 3 : 12 }, (_, index) => ({
    id: root ? root + "0" + index : String(index + 1), parent: root && index === 1 ? root + "00" : root,
    dialog: root && root + (index === 2 ? "02" : "00"), uid: index === 2 ? "9" : "5", name: ["夏天的风", "薄荷糖", "路过的猫"][index % 3], avatar: null,
    message: ["1:12 那一句真好听，单曲循环一整晚。", "夏天的傍晚就该听这首，海风一下子就到了。这条写长一点，看看折行之后是不是还能好好对齐，不要溢出去。", "谢谢大家喜欢"][index % 3], emotes: {}, pictures: [], likes: 328 - index * 20, replies: !root && index % 2 ? 3 : 0, liked: !index, mine: index === 4, pinned: !root && !index, featured: false, time: Math.round(now / 1000) - index * 86_400 })), total: 6598, more: false }) as unknown as Commands["interaction_comments"]["result"],
  list_account_favorite_folders: async () => { await wait(400); return { created: empty ? [] : [folder("默认收藏夹", 14, 0, true), folder("夏天的歌", 28, 1), folder("写代码听", 26, 2, true), folder("想学的吉他谱和弹唱教程（慢慢看）", 9, 3)], collected: empty ? [] : [folder("一人一把吉他", 48, 4), folder("自习室白噪音", 210, 5)] } as unknown as CommandContract.AccountFavoriteFoldersResponse; },
  read_account_favorite_page: async () => { await wait(500); return { mediaId: "44", title: "写代码听", total: 20, items: library.slice(4, 24), skipped: 1, duplicates: 0, scanned: 21, hasMore: false, truncated: false } as unknown as CommandContract.ImportPage; },
  create_imported_playlist: ({ name, tracks }) => { const playlist: CommandContract.Playlist = { id: `p${Date.now()}`, name, createdAt: String(Date.now()), items: tracks.map(track => entry({ ...library[0], ...track, addedAt: String(Date.now()) })) }; playlists = [playlist, ...playlists]; return playlist; },
  choose_background_image: () => wallpaper, load_background_image: () => wallpaper,
  open_bilibili_video: () => null, open_bilibili_source_url: () => null, open_bilibili_favorite: () => null, open_comment_link: () => null, open_update_download: () => null, open_update_notes: () => null, open_update_permission: () => null,
};

const listeners = new Map<string, Set<(event: { payload: never }) => void>>();
const windowHandle = new Proxy({}, { get: (_, name) => async () => name === "isMaximized" || name === "isMinimized" ? false : name === "outerPosition" ? { x: 0, y: 0 } : name === "outerSize" ? { width: innerWidth, height: innerHeight } : () => {} });
window.__TAURI__ = {
  core: {
    invoke: async (command: keyof Commands, args?: unknown) => {
      const handler = handlers[command] as ((args: unknown) => unknown) | undefined;
      if (!handler) { console.info("[预览] 没有准备的命令", command); throw new Error("预览里用不了这个功能"); }
      return structuredClone(await handler(args ?? {}));
    },
  },
  event: {
    listen: async (name: string, handler: (event: { payload: never }) => void) => { const set = listeners.get(name) ?? new Set(); listeners.set(name, set.add(handler)); return () => { set.delete(handler); }; },
    emit: async () => {}, emitTo: async () => {},
  },
  window: { getCurrentWindow: () => windowHandle, availableMonitors: async () => [] },
  dpi: { PhysicalPosition: class { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }, LogicalSize: class { width: number; height: number; constructor(width: number, height: number) { this.width = width; this.height = height; } } },
} as unknown as Window["__TAURI__"];

// 真机浏览器也用预览的静音音频，没有安卓壳的原生播放服务。
document.documentElement.dataset.platform = "preview";
if (options.has("touch")) document.documentElement.dataset.touch = "";
const theme = options.get("theme");
if (theme) localStorage.setItem("bilibili-music.theme", theme);
if (theme === "image") localStorage.setItem("bilibili-music.background-path", wallpaper.path);
// 桌面浏览器没有刘海和手势条，按参数留出来。
const [top, bottom] = (options.get("safe") ?? "").split(",").map(Number);
if (top) document.documentElement.style.setProperty("--safe-top", `${top}px`);
if (bottom) document.documentElement.style.setProperty("--safe-bottom", `${bottom}px`);
