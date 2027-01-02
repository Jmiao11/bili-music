import { createUpdateInstall, type UpdateCommand, type UpdateInstall } from "../features/home/update-install.ts";
import { createInteractionActions, initialInteractions, type InteractionCommand } from "../features/interactions/interaction-state.ts";
import { accountIdentity, createAccountActions, initialAccountState } from "../features/account/account-state.ts";
import type { AccountCommand } from "../features/account/account-state.ts";
import { createLyricsDisplayActions, initialLyricsDisplayState } from "../features/immersive/lyrics-display-state.ts";
import { createPlaybackMessagesActions, initialPlaybackMessagesState, messagesWithStatus } from "../features/playback/playback-messages-state.ts";
import { createPlaybackRequestActions, initialPlaybackRequestState } from "../features/playback/playback-request-state.ts";
import type { PlaybackRequestState } from "../features/playback/playback-request-state.ts";
import { createPlaybackSessionActions, initialPlaybackSessionState } from "../features/playback/playback-session-state.ts";
import type { PlaybackSessionState } from "../features/playback/playback-session-state.ts";
import { createPlaybackQueueActions, initialPlaybackQueueState } from "../features/playback/playback-queue-state.ts";
import { createPlaybackDisplayActions, initialPlaybackDisplayState } from "../features/playback/playback-display-state.ts";
import { createPlaybackSettingsActions, initialPlaybackSettingsState } from "../features/playback/playback-settings-state.ts";
import { createSettingsActions, initialSettingsState } from "../features/settings/settings-state.ts";
import type { SettingsCommand, SettingsPlatform } from "../features/settings/settings-state.ts";
import { createPagesActions, initialPagesState, pagesWithDisabledError } from "../features/pages/pages-state.ts";
import { createRecentActions, initialRecentState } from "../features/recent/recent-state.ts";
import { createStageActions, initialStageState } from "../features/immersive/stage-state.ts";
import { createDanmakuActions, initialDanmakuState } from "../features/danmaku/danmaku-state.ts";
import { createVideoActions, initialVideoState } from "../features/video/video-state.ts";
import { createStateStore } from "./state-store.ts";
import type { DeepReadonly, StoreOptions } from "./state-store.ts";
import { isSongPick, normalizeTrack, songArtist } from "../shared/track-utils.ts";
import { parseTimestampMs } from "../shared/timestamp.ts";
import { createSearchActions, createSearchCooldown, DEFAULT_MUSIC_TIDS, initialSearchState, searchRestrictionMessage, searchRestrictionSeconds } from "../features/search/search-state.ts";
import { createHeaderSearchActions, initialHeaderSearch } from "../features/search/header-search-state.ts";
import { createLibraryActions, initialLibraryState } from "../features/library/library-state.ts";
import { knownSongs, owns, type KnownSongs } from "../features/library/library-entry.ts";
import { createCollectionActions, initialCollectionState } from "../features/collections/collection-state.ts";
import type { LibraryCommand } from "../features/library/library-state.ts";

type FeedSource = CommandMap["get_music_ranking"]["args"]["source"];
type FeedMode = CommandMap["get_music_ranking"]["args"]["mode"];
const musicChannels = [
  { id: "acg", title: "ACG 音乐", tids: 3, terms: ["动漫主题曲", "游戏原声", "ACG 音乐"] },
  { id: "original", title: "原创音乐", tids: 28, terms: ["原创音乐"] },
  { id: "live", title: "现场 Live", tids: 3, terms: ["音乐现场 Live", "演唱会 现场", "音乐节 现场"] },
  { id: "cover", title: "翻唱", tids: 31, terms: ["翻唱"] },
  { id: "instrument", title: "演奏", tids: 59, terms: ["演奏"] },
  { id: "vocaloid", title: "VOCALOID", tids: 30, terms: ["VOCALOID"] },
  { id: "radio", title: "音乐电台", tids: 267, terms: ["音乐电台"] },
  { id: "folk", title: "民谣", tids: 3, terms: ["民谣"] },
  { id: "instrumental", title: "纯音乐", tids: 3, terms: ["纯音乐"] },
  { id: "classical", title: "古风", tids: 3, terms: ["古风音乐"] },
] as const;

type ChannelId = typeof musicChannels[number]["id"];
type ChannelOrder = "default" | "pubdate" | "playCount";
type ChannelRequest = "auto" | "refresh" | "more";
const CHANNEL_FRESH_TTL_MS = 600_000;
const CHANNEL_PERSIST_MAX_AGE_MS = 86_400_000;
const CHANNEL_PERSIST_TRACK_LIMIT = 60;
const CHANNEL_MIN_NEW_TRACKS = 10;
const UPDATE_CHECK_TTL_MS = 21_600_000;
type StoredChannelEntry = {
  tracks: readonly CommandContract.SearchVideo[];
  pages: readonly number[];
  fetchedAt: number;
  order?: ChannelOrder;
};
type StoredChannelCache = {
  version: 1;
  channels: Partial<Record<ChannelId, StoredChannelEntry>>;
};
type StoredUpdateCheck = {
  version: 1;
  checkedAt: number;
  versionFound: string | null;
};
type ChannelPage = {
  tracks: ReturnType<typeof normalizeTrack>[];
  pages: number[];
  fetchedAt: number;
  busy: boolean;
  error: string;
  retry: "refresh" | "more";
  retryOffset?: number;
  order: ChannelOrder;
  offset: number;
};
function emptyChannel(): ChannelPage {
  return { tracks: [], pages: [], fetchedAt: 0, busy: false, error: "", retry: "refresh", order: "default", offset: 0 };
}
type FeedView = { fetchedAt: number; date: string; timestamp: string; busy: boolean; notice: string; restricted: boolean };
const emptyFeed = (): FeedView => ({ fetchedAt: 0, date: "", timestamp: "", busy: false, notice: "", restricted: false });
type HomeState = {
  channel: ChannelId;
  channels: Record<ChannelId, ChannelPage>;
  channelDetail: boolean;
  recommendationOffset: number;
  spotlightBvid: string;
  known: KnownSongs;
  /** 本次运行里播放失败的视频（BV 小写），首页不再推荐。 */
  unplayable: ReadonlySet<string>;
  feed: Record<FeedSource | "following", FeedView>;
  following: ReturnType<typeof normalizeTrack>[];
  newSongs: ReturnType<typeof normalizeTrack>[];
  forYou: ReturnType<typeof normalizeTrack>[];
  forYouAvailable: boolean;
  forYouSeeds: CommandContract.HomeFeedSeed[];
  forYouNoSeedsDate: string;
  cooling: boolean;
  intro: { kind: "welcome" | "news"; from: string | null; page: 1 | 2 } | null;
  update: { version: string | null; opening: boolean; error: boolean; checking: boolean; checked: boolean; checkError: string; size: number | null; blocked: string | null; installable: boolean; install: Readonly<UpdateInstall> | null };
  ranking: ReturnType<typeof normalizeTrack>[];
  recommendations: ReturnType<typeof normalizeTrack>[];
  loaded: boolean;
  loading: boolean;
  error: string;
  generatedAt: number;
  description: string;
  recommendationLoaded: boolean;
  recommendationLoading: boolean;
  recommendationError: string;
  userHint: string;
  aiHasKey: boolean | null;
  view: {
    section: FeedSource | "following" | "ai" | null;

    content: { kind: "mode" | "ranking" | "recommendations" };
    status: string | null;
    rankingError: { text: string } | null;
    hintDisabled: boolean | null;
    hintText: string | null;
    refreshDisabled: boolean | null;
  };
};
type HomeSnapshot = DeepReadonly<HomeState>;
type ApplicationStoreOptions = StoreOptions & { playbackRequest?: PlaybackRequestState; playbackSession?: PlaybackSessionState };

type HomeAdapter = {
  android?: boolean;
  now?: () => number;
  settings?: SettingsPlatform;
  channelCache?: {
    read: () => StoredChannelCache | null;
    write: (cache: StoredChannelCache) => void;
  };
  updateCache?: {
    read: () => StoredUpdateCheck | null;
    write: (entry: StoredUpdateCheck) => void;
  };
  invoke: <K extends "check_for_update" | "open_update_download" | UpdateCommand | "get_ai_config" | "get_music_ranking" | "get_following_music_feed" | "get_saved_recommendations" | "get_recommendations" | "search_videos" | "record_search_history" | LibraryCommand | SettingsCommand | AccountCommand | InteractionCommand | "get_video_meta" | "get_cached_video_pages" | "get_collection_page" | "get_play_history" | "delete_play_history" | "restore_play_history" | "list_cached_bvids">(command: K, ...args: CommandArguments<K>) => Promise<CommandMap[K]["result"]>;
  setTimeout: (callback: () => void, delay: number) => number;
  clearTimeout: (id: number) => void;
  report: (level: "warn" | "error", message: string, error: unknown) => void;
};

function hydrateChannels(adapter: HomeAdapter): Record<ChannelId, ChannelPage> {
  const base = Object.fromEntries(musicChannels.map(channel => [channel.id, emptyChannel()])) as Record<ChannelId, ChannelPage>;
  if (!adapter.channelCache || !adapter.now) return base;
  try {
    const stored = adapter.channelCache.read();
    if (!stored || stored.version !== 1 || !stored.channels || typeof stored.channels !== "object") return base;
    const now = adapter.now();
    for (const channel of musicChannels) {
      const entry = stored.channels[channel.id];
      if (!entry || typeof entry !== "object" || typeof entry.fetchedAt !== "number" || !Number.isFinite(entry.fetchedAt) || entry.fetchedAt <= 0) continue;
      if (entry.fetchedAt > now || now - entry.fetchedAt >= CHANNEL_PERSIST_MAX_AGE_MS) continue;
      if (!Array.isArray(entry.tracks) || entry.tracks.length === 0) continue;
      const seen = new Set<string>();
      const tracks: ReturnType<typeof normalizeTrack>[] = [];
      for (const raw of entry.tracks) {
        if (tracks.length >= CHANNEL_PERSIST_TRACK_LIMIT) break;
        if (!raw || typeof raw !== "object") continue;
        const key = typeof raw.bvid === "string" ? raw.bvid.trim().toLowerCase() : "";
        if (!key || seen.has(key)) continue;
        seen.add(key);
        tracks.push(normalizeTrack(raw));
      }
      if (!tracks.length) continue;
      const pages = Array.isArray(entry.pages) && entry.pages.length === channel.terms.length && entry.pages.every(n => typeof n === "number" && Number.isInteger(n) && n >= 0)
        ? [...entry.pages]
        : channel.terms.map(() => 0);
      const order: ChannelOrder = entry.order === "pubdate" || entry.order === "playCount" ? entry.order : "default";
      base[channel.id] = { ...emptyChannel(), tracks, pages, fetchedAt: entry.fetchedAt, order };
    }
  } catch {
    return base;
  }
  return base;
}

function isHomePopular(home: HomeSnapshot): boolean {
  return home.aiHasKey !== null;
}

function createApplicationStore(adapter: HomeAdapter, options: ApplicationStoreOptions = {}) {
  const initial: { interactions: ReturnType<typeof initialInteractions>; account: ReturnType<typeof initialAccountState>; recent: ReturnType<typeof initialRecentState>; lyricsDisplay: ReturnType<typeof initialLyricsDisplayState>; playbackMessages: ReturnType<typeof initialPlaybackMessagesState>; playbackSession: PlaybackSessionState; playbackRequest: PlaybackRequestState; playbackQueue: ReturnType<typeof initialPlaybackQueueState>; playbackDisplay: ReturnType<typeof initialPlaybackDisplayState>; playbackSettings: ReturnType<typeof initialPlaybackSettingsState>; settings: ReturnType<typeof initialSettingsState>; pages: ReturnType<typeof initialPagesState>; home: HomeState; header: ReturnType<typeof initialHeaderSearch>; search: ReturnType<typeof initialSearchState>; library: ReturnType<typeof initialLibraryState>; collection: ReturnType<typeof initialCollectionState>; video: ReturnType<typeof initialVideoState>; danmaku: ReturnType<typeof initialDanmakuState>; stage: ReturnType<typeof initialStageState> } = { stage: initialStageState(), danmaku: initialDanmakuState(), video: initialVideoState(), interactions: initialInteractions(), account: initialAccountState(), recent: initialRecentState(), lyricsDisplay: initialLyricsDisplayState(), playbackMessages: initialPlaybackMessagesState(), collection: initialCollectionState(), home: {
    channel: "acg", channelDetail: false, recommendationOffset: 0, spotlightBvid: "", unplayable: new Set<string>(),
    known: { videos: new Set(), recordings: new Set(), artists: new Set() },
    channels: hydrateChannels(adapter), intro: null,
    update: { version: null, opening: false, error: false, checking: false, checked: false, checkError: "", size: null, blocked: null, installable: false, install: null },
    following: [], feed: {following: emptyFeed(),ranking: emptyFeed(),newSongs: emptyFeed(),forYou: emptyFeed()}, cooling:false,newSongs:[], forYou:[], forYouAvailable: false, forYouSeeds: [], forYouNoSeedsDate: "", ranking: [], recommendations: [], loaded: false, loading: false,
    error: "", generatedAt: 0, description: "", recommendationLoaded: false, recommendationLoading: false, recommendationError: "",
    userHint: "", aiHasKey: null,
    view: { section: null, content: { kind: "mode" }, status: null, rankingError: null, hintDisabled: null, hintText: null, refreshDisabled: null },
  }, header: initialHeaderSearch(), search: initialSearchState(), library: initialLibraryState(), pages: initialPagesState(), settings: initialSettingsState(), playbackSettings: initialPlaybackSettingsState(), playbackDisplay: initialPlaybackDisplayState(), playbackQueue: initialPlaybackQueueState(), playbackRequest: options.playbackRequest ?? initialPlaybackRequestState(), playbackSession: options.playbackSession ?? initialPlaybackSessionState() };
  return createStateStore(initial, (getState, commit) => {
    let recommendationRequestVersion = 0;
    const home = () => getState().home;
    let knownInputs: readonly object[] = [];
    // 只在进入、刷新或首次读到资料库时重算，喜欢和播放不会改变眼前这一批。
    function withKnownSongs({ home, library, recent }: ReturnType<typeof getState>, now = recent.now) {
      const played = recent.items.filter(track => {
        const time = parseTimestampMs(track.lastPlayedAt);
        return track.count >= 3 || time !== null && time <= now && now - time <= 7 * 86400000;
      });
      // 同一份记录也会跨过七天的界线，所以比较筛选后的条目，跳过整库的歌名归一化。
      const inputs = [library.favorites, library.playlists, recent.items, home.forYou, home.recommendations, ...played];
      if (inputs.length === knownInputs.length && inputs.every((value, i) => value === knownInputs[i])) return home;
      knownInputs = inputs;
      const known = knownSongs(library, played);
      for (const track of recent.items) known.artists.add(songArtist(track).trim().toLowerCase());
      const unseen = (tracks: HomeSnapshot["ranking"]) => tracks.some(t => owns(known, t))
        ? tracks.filter(t => !owns(known, t)) : tracks;
      return { ...home, known, forYou: unseen(home.forYou), recommendations: unseen(home.recommendations) };
    }
    const update = (fields: Partial<HomeSnapshot>, view: Partial<HomeSnapshot["view"]> = {}) => {
      const current = getState();
      commit({ ...current, home: { ...current.home, ...fields, view: Object.keys(view).length ? { ...current.home.view, ...view } : current.home.view } });
    };
    const content = (kind: "mode" | "ranking" | "recommendations") => ({ kind });
    function openHomeSection(section: FeedSource | "following" | "ai" | null) {
      if (section === "following" && !accountIdentity(getState().account)) return;
      if (home().view.section === section || (section === "ai" && !home().aiHasKey)) return;
      if (section === null || home().aiHasKey !== null) update({}, { section, content: content(section === "ai" ? "recommendations" : "ranking") });
    }
    const recommendationVisible = () => home().view.section === "ai" || home().aiHasKey === null;

    const clock = () => {
      if (!adapter.now) throw new Error("首页缺少时钟适配器");
      return adapter.now();
    };
    let cooldownTimer = 0;
    let cooldownUntil = 0;
    let feedSequence = -1;

    const searchCooldown = createSearchCooldown(adapter.now, () => getState().search.cooldownRemaining);

    function persistChannels(): void {
      if (!adapter.channelCache) return;
      const snapshot = home().channels;
      const channels: Partial<Record<ChannelId, StoredChannelEntry>> = {};
      for (const channel of musicChannels) {
        const page = snapshot[channel.id];
        if (!page.tracks.length || page.fetchedAt <= 0) continue;
        const truncated = page.tracks.length > CHANNEL_PERSIST_TRACK_LIMIT;
        channels[channel.id] = {
          tracks: page.tracks.slice(0, CHANNEL_PERSIST_TRACK_LIMIT),
          pages: truncated ? channel.terms.map(() => 0) : [...page.pages],
          fetchedAt: page.fetchedAt,
          order: page.order,
        };
      }
      try {
        adapter.channelCache.write({ version: 1, channels });
      } catch {
        // 持久化缓存写入失败不阻断频道展示。
      }
    }
    function mergeChannelBatches(base: readonly ReturnType<typeof normalizeTrack>[], batches: readonly CommandContract.SearchVideo[][]) {
      const tracks = [...base];
      const seen = new Set(tracks.map(track => track.bvid.toLowerCase()));
      const longest = batches.length ? Math.max(...batches.map(batch => batch.length)) : 0;
      for (let i = 0; i < longest; i++) {
        for (const batch of batches) {
          const row = batch[i];
          const key = row?.bvid?.trim().toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          if (!row.skipChannel) tracks.push(normalizeTrack(row));
        }
      }
      return { tracks, received: seen.size - base.length };
    }
    function patchChannel(id: ChannelId, fields: Partial<HomeSnapshot["channels"][ChannelId]>) {
      const { channels } = home();
      update({ channels: { ...channels, [id]: { ...channels[id], ...fields } } });
    }

    async function loadChannel(mode: ChannelRequest = "auto", nextOffset?: number): Promise<void> {
      const id = home().channel;
      const previous = home().channels[id];
      if (previous.busy) return;
      const now = clock();
      if (mode === "auto" && previous.fetchedAt && now - previous.fetchedAt < CHANNEL_FRESH_TTL_MS && !previous.error) return;
      // 详情翻页保持预览位置，首页跨页换批重试时仍需前进到新批次。
      const retryOffset = mode === "more" ? nextOffset ?? previous.retryOffset : undefined;
      const retry = mode === "more" ? "more" : "refresh";
      const remaining = searchCooldown.remaining();
      if (remaining > 0) {
        patchChannel(id, { retry, retryOffset, error: searchRestrictionMessage(remaining) });
        return;
      }

      const channel = musicChannels.find(item => item.id === id);
      if (!channel) return;
      const append = mode === "more";
      const pages = append ? [...previous.pages] : channel.terms.map(() => 1);
      const queue = pages.flatMap((page, index) => page ? [index] : []).sort((a, b) => pages[a] - pages[b]);
      if (!queue.length) return;
      const base = append ? previous.tracks : [];
      patchChannel(id, { busy: true, error: "" });
      const batches: CommandContract.SearchVideo[][] = [];
      let midRestriction = 0;
      try {
        // 按过滤前新增的 BV 数判断是否补搜，避免跳过不适合推荐的曲目后增加请求。
        for (const index of queue) {
          if (batches.length > 0) {
            if (home().channel !== id || mergeChannelBatches(base, batches).received >= CHANNEL_MIN_NEW_TRACKS) break;
            const restricted = searchCooldown.remaining();
            if (restricted > 0) { midRestriction = restricted; break; }
          }
          const startedEpoch = searchCooldown.epoch();
          const rows = await adapter.invoke("search_videos", {
            keyword: channel.terms[index], page: pages[index], tids: channel.tids, rerank: false, source: "channel",
            ...(mode !== "auto" && batches.length === 0 ? { manual: true } : {}),
          });
          searchCooldown.clear(startedEpoch);
          batches.push(rows);
          pages[index] = rows.length >= 20 ? pages[index] + 1 : 0;
        }
        if (midRestriction > 0) {
          const partial = !append && previous.tracks.length === 0 && batches.length > 0 ? mergeChannelBatches([], batches).tracks : null;
          patchChannel(id, {
            ...(partial ? { tracks: partial, pages } : {}),
            busy: false, retry, retryOffset, error: searchRestrictionMessage(midRestriction),
          });
          return;
        }
        const { tracks, received } = mergeChannelBatches(base, batches);
        if (append && batches.length === queue.length && received === 0) pages.fill(0);
        patchChannel(id, {
          tracks, pages, busy: false, fetchedAt: append ? previous.fetchedAt : clock(),
          offset: append ? retryOffset ?? previous.offset : 0, retryOffset: undefined,
        });
        if (tracks.length > 0) persistChannels();
      } catch (error) {
        const seconds = searchRestrictionSeconds(error);
        const effective = seconds !== null ? searchCooldown.restrict(seconds) : null;
        const partial = !append && previous.tracks.length === 0 && batches.length > 0 ? mergeChannelBatches([], batches).tracks : null;
        patchChannel(id, {
          ...(partial ? { tracks: partial, pages } : {}),
          busy: false, retry, retryOffset, error: effective !== null ? searchRestrictionMessage(effective) : "频道加载失败，请重试",
        });
      }
    }

    const discovery = {
      load: loadChannel,
      select(id: ChannelId) {
        if (home().channel !== id) update({ channel: id });
        return loadChannel();
      },
      detail(open: boolean) {
        if (home().channelDetail !== open) update({ channelDetail: open });
      },
      sort(order: ChannelOrder) { patchChannel(home().channel, { order }); persistChannels(); },
      batch(offset: number, more: boolean) {
        if (more) return loadChannel("more", offset);
        patchChannel(home().channel, { offset });
      },
      recommend(offset: number) { update({ recommendationOffset: offset }); },
      spotlight(bvid: string) { update({ spotlightBvid: bvid }); },
      unplayable(bvid: string) { update({ unplayable: new Set(home().unplayable).add(bvid.toLowerCase()) }); },
    };

    function localDate(ms: number) {
      const d = new Date(ms);
      return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
    }

    function markRequest(start: number) {
      const deadline = start + 60_000;
      if (deadline <= cooldownUntil || deadline <= clock()) return;
      cooldownUntil = deadline;
      adapter.clearTimeout(cooldownTimer);
      update({ cooling: true });
      cooldownTimer = adapter.setTimeout(() => {
        cooldownUntil = 0;
        const { aiHasKey, feed } = home();
        update({ cooling: false }, aiHasKey === true ? {} : { refreshDisabled: Object.values(feed).some(section => section.busy) });
      }, deadline - clock());
    }

    function sourceNotice(mode: FeedMode, hasItems: boolean) {
      if (!hasItems) return "拉取失败，点击重试";
      return mode === "retry" || mode === "refresh" ? "更新失败，点击重试" : "";
    }

    let identityVersion = 0;
    async function loadFollowing(mode: FeedMode): Promise<void> {
      const previous = home().feed.following;
      if (!accountIdentity(getState().account) || previous.busy) return;
      const version = identityVersion;
      const setFeed = (fields: Partial<FeedView>, following = home().following) => {
        if (version !== identityVersion) return;
        update({ following, feed: { ...home().feed, following: { ...previous, ...fields } } });
      };
      setFeed({ busy: true, notice: "" });
      try {
        const reply = await adapter.invoke("get_following_music_feed", { mode });
        if (reply.status === "ok" || reply.status === "empty") {
          setFeed({ fetchedAt: reply.fetchedAt ?? 0, notice: "", restricted: false }, reply.items.map(normalizeTrack));
        } else if (reply.status === "unauthenticated") {
          setFeed({ notice: "需要重新登录", fetchedAt: 0 }, []);
        } else {
          const restricted = reply.status === "restricted";
          setFeed({ notice: restricted ? "请求受限，请稍后重试" : "新作加载失败，点击重试", restricted });
        }
      } catch {
        setFeed({ notice: "新作加载失败，点击重试" });
      }
    }

    async function loadSection(source: FeedSource, mode: FeedMode, start = clock()): Promise<void> {
      const today = localDate(start);
      const previous = home().feed[source];
      const oldItems = home()[source];
      const isForYou = source === "forYou";
      const version = identityVersion;
      const stale = () => isForYou && version !== identityVersion;
      if (previous.busy || (mode === "retry" && previous.restricted && cooldownUntil > start)) return;
      if (mode === "auto" && isForYou && home().forYouNoSeedsDate === today) return;
      if (mode === "auto" && previous.date === today && (oldItems.length || isForYou && home().forYouSeeds.length)) return;

      const isRanking = source === "ranking";
      const patchSection = (fields: Partial<FeedView>) => ({
        ...home().feed, [source]: { ...home().feed[source], ...fields },
      });
      const contentView = () => home().view.section === "ai" ? {} : { content: content("ranking") };
      const refreshDisabled = (feed: HomeSnapshot["feed"]) => home().aiHasKey === true
        ? home().view.refreshDisabled : home().cooling || Object.values(feed).some(section => section.busy);
      update({
        feed: patchSection({ busy: true, notice: "" }),
        ...(isRanking ? { loading: true, error: "" } : {}),
      }, {
        ...contentView(), refreshDisabled: true,
        ...(isRanking ? { status: mode === "refresh" ? "正在刷新音乐热门…" : "正在加载音乐热门…" } : {}),
      });
      if (!isForYou && (mode === "refresh" || mode === "retry")) markRequest(start);
      try {
        const reply = await adapter.invoke("get_music_ranking", { source, mode, today });
        if (stale()) return;
        if (reply.requestAt !== null) markRequest(isForYou ? reply.requestAt : Math.min(start,reply.requestAt));
        const { section } = reply;
        const time = new Date(section.fetchedAt).toTimeString().slice(0, 5);
        const timestamp = section.fetchedAt ? (section.date === today ? "" : section.date + " ") + time : "";
        const notice = reply.error ? sourceNotice(mode, section.items.length > 0) : "";
        const feed = patchSection({ busy: false, fetchedAt: section.fetchedAt, date: section.date, timestamp, notice, restricted: reply.restricted });

        const replaceRanking = isRanking && (!reply.error || section.fetchedAt !== previous.fetchedAt || !home().loaded);
        const ranking = replaceRanking ? section.items.map(normalizeTrack) : home().ranking;
        const sameSongs = reply.newSongs.length === home().newSongs.length && reply.newSongs.every((row, i) => {
          const prior = home().newSongs[i];
          return row.bvid === prior.bvid && row.title === prior.title && row.uploader === prior.uploader &&
            row.musicMetadata?.title === prior.musicMetadata?.title && row.musicMetadata?.artist === prior.musicMetadata?.artist &&
            row.durationSeconds === prior.durationSeconds && row.thumbnailUrl === prior.thumbnailUrl;
        });
        const newSongs = reply.sequence >= feedSequence && !sameSongs ? reply.newSongs.map(normalizeTrack) : home().newSongs;
        feedSequence = Math.max(feedSequence, reply.sequence);
        update({
          feed, newSongs,
          ...(isForYou ? {
            forYouAvailable: reply.available === true,
            forYouNoSeedsDate: section.noSeedsDate ?? "",
            ...(accountIdentity(getState().account) || section.fetchedAt !== previous.fetchedAt ? { forYou: section.items.filter(t => isSongPick(t) && !owns(home().known, t)).map(normalizeTrack), forYouSeeds: section.seeds ?? [] } : {}),
          } : {}),
          ...(isRanking ? { ranking, loaded: true, loading: false, error: ranking.length ? "" : notice } : {}),
        }, {
          ...contentView(), refreshDisabled: refreshDisabled(feed),
          ...(isRanking ? { status: reply.error ? "" : "已加载 " + ranking.length + " 首音乐区热门视频。", rankingError: { text: notice } } : {}),
        });
      } catch (error) {
        if (stale()) return;
        if (!isForYou && mode !== "cache") markRequest(start);
        const notice = sourceNotice(mode, oldItems.length > 0);
        const feed = patchSection({ busy: false, notice, restricted: false });
        update({
          feed, ...(isRanking ? { loading: false, error: oldItems.length ? "" : notice } : {}),
        }, {
          ...contentView(), refreshDisabled: refreshDisabled(feed),
          ...(isRanking ? { status: oldItems.length ? "" : "音乐热门拉取失败。", rankingError: { text: notice } } : {}),
        });
        adapter.report("error", "homepage section failed", error);
      }
    }

    async function loadRanking({ forceRefresh = false, cacheOnly = false }: { forceRefresh?: boolean; cacheOnly?: boolean } = {}) {
      const start = clock();
      if (forceRefresh && (cooldownUntil > start || Object.values(home().feed).some(section => section.busy))) return;
      const mode = cacheOnly ? "cache" : forceRefresh ? "refresh" : "auto";
      if (home().loaded ? !cacheOnly : getState().library.view.rowsVersion !== null || getState().recent.items.length) {
        const refreshed = withKnownSongs(getState(), start);
        if (refreshed.feed.ranking.date !== localDate(start)) update({ ...refreshed, spotlightBvid: "", recommendationOffset: 0 });
        else if (refreshed !== home()) update(refreshed);
      }
      const sources: FeedSource[] = isHomePopular(home()) ? ["ranking", "newSongs", "forYou"] : ["ranking", "newSongs"];
      const requests = sources.map(source => loadSection(source, mode, start));
      if (forceRefresh && accountIdentity(getState().account)) requests.push(loadFollowing("refresh"));
      await Promise.all(requests);
    }

    async function loadSavedRecommendations(): Promise<void> {
      if (home().recommendationLoaded || home().recommendationLoading) {
        update({}, { content: content("recommendations") }); return;
      }
      const version = ++recommendationRequestVersion;
      update({ recommendationLoading: true, recommendationError: "" }, {
        hintDisabled: true, refreshDisabled: true, status: "正在读取上次推荐…", content: content("recommendations"),
      });
      try {
        const saved = await adapter.invoke("get_saved_recommendations");
        const recommendations = saved.items.filter(t => !owns(home().known, t)).map(normalizeTrack);
        if (version !== recommendationRequestVersion) return;
        update({ recommendations, generatedAt: saved.generated_at * 1000, description: saved.description ?? "", recommendationLoaded: true, recommendationLoading: false }, {
          status: recommendations.length > 0 ? `已加载 ${recommendations.length} 首上次推荐。` : "点击「生成推荐」获取你的专属推荐",
          hintDisabled: false, refreshDisabled: false,
          ...(recommendationVisible() ? { content: content("recommendations") } : {}),
        });
      } catch (_error) {
        if (version !== recommendationRequestVersion) return;
        update({ recommendationLoaded: true, recommendationError: "", recommendationLoading: false }, {
          status: "", hintDisabled: false, refreshDisabled: false,
          ...(recommendationVisible() ? { content: content("recommendations") } : {}),
        });
      }
    }

    function loadRecommendation(): Promise<void> {
      if (home().aiHasKey === null) return loadSavedRecommendations();
      return Promise.all([loadRanking(), ...(home().aiHasKey ? [loadSavedRecommendations()] : [])]).then(() => {});
    }

    let keyVersion = 0;
    async function refreshKey(cacheOnly = false): Promise<void> {
      const version = ++keyVersion;
      ++recommendationRequestVersion;
      let aiHasKey = false;
      try {
        aiHasKey = !!(await adapter.invoke("get_ai_config")).hasKey;
      } catch {
        adapter.report("warn", "无法读取 AI 配置，继续加载发现音乐。", null);
      }
      if (version !== keyVersion) return;
      ++recommendationRequestVersion;
      update({ aiHasKey, recommendationLoaded: false, recommendationLoading: false, recommendationError: "" }, {
        section: home().view.section === "ai" && !aiHasKey ? null : home().view.section,
        hintDisabled: false, hintText: "生成推荐",
      });
      await Promise.all([loadRanking({cacheOnly}), ...(aiHasKey ? [loadSavedRecommendations()] : [])]);
    }

    async function generateRecommendations({ forceRefresh = false, userHint = home().userHint }: { forceRefresh?: boolean; userHint?: string } = {}): Promise<void> {
      if (home().recommendationLoading) return;
      if (!forceRefresh && home().recommendationLoaded) {
        update({ userHint }, { content: content("recommendations") }); return;
      }
      const restricted = searchCooldown.remaining();
      if (restricted > 0) {
        const message = searchRestrictionMessage(restricted);
        update({ userHint, recommendationError: message, recommendationLoading: false }, {
          status: message, refreshDisabled: false, hintDisabled: false, hintText: "生成推荐", content: content("recommendations"),
        });
        return;
      }
      const version = ++recommendationRequestVersion;
      const startedEpoch = searchCooldown.epoch();
      update({ userHint, recommendationLoading: true, recommendationError: "" }, {
        hintDisabled: true, hintText: "生成中…", refreshDisabled: true,
        status: forceRefresh ? "正在重新生成推荐…" : "正在根据搜索与收藏生成推荐…",
        content: content("recommendations"),
      });
      let timeoutId = 0;
      try {
        const hint = home().userHint.trim();
        const timeout: Promise<never> = new Promise((_, reject) => {
          timeoutId = adapter.setTimeout(() => reject(new Error("推荐耗时较长，请稍后重试。")), 95000);
        });
        const saved = await Promise.race([adapter.invoke("get_recommendations", hint ? { userHint: hint } : {}), timeout])
          .finally(() => adapter.clearTimeout(timeoutId));
        searchCooldown.clear(startedEpoch);
        if (version !== recommendationRequestVersion) return;
        const recommendations = saved.items.map(normalizeTrack);
        update({ recommendations, generatedAt: saved.generated_at * 1000, description: saved.description ?? "", recommendationLoaded: true, recommendationError: "", recommendationLoading: false }, {
          status: recommendations.length > 0 ? `已生成 ${recommendations.length} 首推荐。` : "暂无推荐结果。",
          refreshDisabled: false, hintDisabled: false, hintText: "生成推荐", content: content("recommendations"),
        });
      } catch (error) {
        if (version !== recommendationRequestVersion) return;
        const restriction = searchRestrictionSeconds(error);
        const effective = restriction !== null ? searchCooldown.restrict(restriction) : null;
        const message = effective !== null ? searchRestrictionMessage(effective) : String((error as { message?: unknown } | null | undefined)?.message ?? error);
        update({ recommendationError: message, recommendationLoading: false }, {
          status: effective !== null ? message : "为你推荐生成失败。", refreshDisabled: false, hintDisabled: false, hintText: "生成推荐", content: content("recommendations"),
        });
        adapter.report("warn", "recommendations load failed:", error);
      }
    }

    function changeHint(userHint: string): void { update({ userHint }); }
    let updateChecked = false, updateVersion = 0;
    async function checkForUpdate(options: { manual?: boolean } = {}): Promise<void> {
      const manual = options.manual === true;
      if (!manual) {
        if (updateChecked) return;
        updateChecked = true;
        if (adapter.updateCache && adapter.now) {
          try {
            const cached = adapter.updateCache.read();
            const now = adapter.now();
            if (cached && cached.version === 1 && cached.versionFound === null && typeof cached.checkedAt === "number" && Number.isFinite(cached.checkedAt) && cached.checkedAt <= now && now - cached.checkedAt < UPDATE_CHECK_TTL_MS) {
              return;
            }
          } catch {
            // 损坏的更新检查缓存不影响正常检查。
          }
        }
      } else {
        if (home().update.checking || home().update.install?.visible) return;
        update({ update: { ...home().update, checking: true, checkError: "" } });
      }
      const version = ++updateVersion;
      try {
        const result = await adapter.invoke("check_for_update");
        if (version !== updateVersion) return;
        const versionFound = result?.version ?? null;
        const pending = result?.status === "pending";
        if (manual || (result && !pending)) {
          const previous = home().update;
          const installable = result?.installable === true;
          update({ update: {
            version: pending ? null : versionFound, size: result?.size ?? null, blocked: result?.blocked ?? null, installable,
            install: result?.downloaded ? updateInstall.ready(result.size) :
              !adapter.android && installable && versionFound === previous.version ? previous.install : null,
            opening: false, error: false, checking: false, checked: true,
            checkError: pending ? `v${versionFound} 已发布，这个平台的安装包还没准备好，请稍后再试` : "",
          } });
        }
        if (adapter.updateCache && adapter.now) {
          try {
            // 仅节流“已是最新”结果，有更新时下次重启复查以避免升级后残留旧提示。
            adapter.updateCache.write({ version: 1, checkedAt: adapter.now(), versionFound });
          } catch {
            // 写入缓存失败不影响更新提示。
          }
        }
      } catch (error) {
        if (version !== updateVersion) return;
        if (manual) {
          update({ update: { ...home().update, checking: false, checked: true, checkError: "检查更新失败。可以换个网络，或打开代理后重试。" } });
        }
        adapter.report("warn", "update check failed:", error);
      }
    }
    const updateInstall = createUpdateInstall(() => home().update, install => update({ update: { ...home().update, install } }), adapter);
    /** 安装版在应用内更新，其他的打开下载页。 */
    async function openUpdateDownload(): Promise<void> {
      if (home().update.checking) return;
      if (home().update.version && (home().update.installable || home().update.blocked)) await updateInstall.open();
      else await openUpdatePage();
    }
    async function openUpdatePage(): Promise<void> {
      if (!home().update.version || home().update.opening) return;
      update({ update: { ...home().update, opening: true, error: false } });
      try {
        await adapter.invoke("open_update_download");
        update({ update: { ...home().update, opening: false } });
      } catch (error) {
        update({ update: { ...home().update, opening: false, error: true } });
        adapter.report("warn", "update download page open failed:", error);
      }
    }
    const interactions = createInteractionActions(() => getState().interactions,
      next => commit({ ...getState(), interactions: next }), () => getState().account, adapter, clock);
    const account = createAccountActions(() => getState().account, next => {
      const current = getState();
      if (accountIdentity(current.account) === accountIdentity(next)) {
        commit({ ...current, account: next, interactions: current.account.generation === next.generation ? current.interactions : interactions.reset() });
        return;
      }
      identityVersion++;
      const { view, feed } = current.home;
      commit({ ...current, account: next, interactions: interactions.reset(), library: library.resetAccount(), search: search.resetAccount(), home: {
        ...current.home, following: [], forYou: [], forYouSeeds: [], forYouNoSeedsDate: "", forYouAvailable: false,
        feed: { ...feed, following: emptyFeed(), forYou: emptyFeed() },
        view: view.section === "following" ? { ...view, section: null } : view,
      } });
    }, adapter);
    const recent = createRecentActions(() => getState().recent, next => {
      const current = getState(), state = { ...current, recent: next };
      commit(current.home.aiHasKey !== null && !current.recent.items.length && next.items.length
        ? { ...state, home: withKnownSongs(state) } : state);
    }, adapter);
    const lyricsDisplay = createLyricsDisplayActions(() => getState().lyricsDisplay, next => commit({ ...getState(), lyricsDisplay: next }));
    const playbackSession = createPlaybackSessionActions(() => getState().playbackSession, next => commit({ ...getState(), playbackSession: next }));
    const playbackRequest = createPlaybackRequestActions(() => getState().playbackRequest, next => commit({ ...getState(), playbackRequest: next }));
    const search = createSearchActions(() => getState().search, next => commit({ ...getState(), search: next }), { ...adapter, cooldown: searchCooldown, pageCounts: () => getState().pages.videoPageCounts });
    const header = createHeaderSearchActions(() => getState().header, next => commit({ ...getState(), header: next }), {
      now: clock,
      setTimeout: adapter.setTimeout,
      clearTimeout: adapter.clearTimeout,
      search: keyword => adapter.invoke("search_videos", { keyword, page: 1, tids: DEFAULT_MUSIC_TIDS, rerank: true, sortMode: "all", source: "suggest" }),
      cooldown: searchCooldown,
    });
    const collection = createCollectionActions(() => getState().collection, next => commit({ ...getState(), collection: next }), adapter, (reference, snapshot) => library.refreshCollectionEntry(reference, snapshot));
    const playbackQueue = createPlaybackQueueActions(() => getState().playbackQueue, next => commit({ ...getState(), playbackQueue: next }));
    const playbackDisplay = createPlaybackDisplayActions(() => getState().playbackDisplay, next => commit({ ...getState(), playbackDisplay: next }));
    const playbackSettings = createPlaybackSettingsActions(() => getState().playbackSettings, next => commit({ ...getState(), playbackSettings: next }));
    const settings = createSettingsActions(() => getState().settings, next => commit({ ...getState(), settings: next }), adapter);
    const pages = createPagesActions(() => getState().pages, next => {
      const current = getState();
      commit({ ...current, pages: next, playbackMessages: next.view.status && next.view.status !== current.pages.view.status
        ? messagesWithStatus(current.playbackMessages, next.view.status.text ?? "") : current.playbackMessages });
    });
    const library = createLibraryActions(() => getState().library, (next, disabledResult) => {
      const current = getState();
      commit({ ...current, library: next,
        ...(current.home.aiHasKey !== null && current.library.view.rowsVersion === null && next.view.rowsVersion !== null
          ? { home: withKnownSongs({ ...current, library: next }) } : {}),
        playbackMessages: next.view.playbackVersion !== current.library.view.playbackVersion && next.view.playbackStatus !== null
          ? messagesWithStatus(current.playbackMessages, next.view.playbackStatus) : current.playbackMessages,
        ...(disabledResult ? { pages: pagesWithDisabledError(current.pages, disabledResult.bvid, disabledResult.error) } : {}) });
    }, adapter, () => getState().account, () => getState().settings.session);
    const playbackMessages = createPlaybackMessagesActions(() => getState().playbackMessages, next => commit({ ...getState(), playbackMessages: next }));
    const video = createVideoActions(() => getState().video, next => commit({ ...getState(), video: next }));
    const danmaku = createDanmakuActions(() => getState().danmaku, next => commit({ ...getState(), danmaku: next }));
    const stage = createStageActions(() => getState().stage, next => commit({ ...getState(), stage: next }));
    const setIntro = (intro: HomeSnapshot["intro"]) => update({ intro });
    return { setIntro, stage, danmaku, video, interactions, account, recent, lyricsDisplay, playbackMessages, playbackSession, playbackRequest, playbackQueue, playbackDisplay, playbackSettings, settings, pages, library, search, header, collection, checkForUpdate, openUpdateDownload, openUpdatePage, updateInstall, openHomeSection, discovery, loadHomeRanking: loadRanking, loadFollowing, retryHomeSection: (source:FeedSource | "following") => source === "following" ? loadFollowing(home().feed.following.notice ? "retry" : "refresh") : loadSection(source,"retry"), loadAccountRecommendations: () => loadSection("forYou", "auto"), loadRecommendationHome: loadRecommendation, loadRecommendations: generateRecommendations, refreshAiKeyState: refreshKey, setHomeHint: changeHint };
  }, options);
}

export { CHANNEL_FRESH_TTL_MS, CHANNEL_PERSIST_MAX_AGE_MS, UPDATE_CHECK_TTL_MS, createApplicationStore, isHomePopular, musicChannels };
export type { ChannelId, ChannelOrder, ChannelRequest, HomeAdapter, HomeSnapshot, StoredChannelCache, StoredChannelEntry, StoredUpdateCheck };
