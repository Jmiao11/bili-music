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
import { createStateStore } from "./state-store.ts";
import type { DeepReadonly, StoreOptions } from "./state-store.ts";
import { normalizeTrack } from "../shared/track-utils.ts";
import { createSearchActions, DEFAULT_MUSIC_TIDS, initialSearchState, searchRestrictionMessage, searchRestrictionSeconds } from "../features/search/search-state.ts";
import type { SearchCooldownPort } from "../features/search/search-state.ts";
import { createHeaderSearchActions, initialHeaderSearch } from "../features/search/header-search-state.ts";
import { createLibraryActions, initialLibraryState } from "../features/library/library-state.ts";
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
  feed: Record<FeedSource, FeedView>;
  newSongs: ReturnType<typeof normalizeTrack>[];
  forYou: ReturnType<typeof normalizeTrack>[];
  forYouAvailable: boolean;
  forYouSeeds: CommandContract.HomeFeedSeed[];
  forYouNoSeedsDate: string;
  cooling: boolean;
  update: { version: string | null; opening: boolean; error: boolean };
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
    section: FeedSource | "ai" | null;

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
  now?: () => number;
  settings?: SettingsPlatform;
  invoke: <K extends "check_for_update" | "open_update_download" | "get_ai_config" | "get_music_ranking" | "get_saved_recommendations" | "get_recommendations" | "search_videos" | "record_search_history" | LibraryCommand | SettingsCommand | "get_video_meta" | "get_cached_video_pages" | "get_collection_page" | "get_play_history" | "check_audio_cache">(command: K, ...args: CommandArguments<K>) => Promise<CommandMap[K]["result"]>;
  setTimeout: (callback: () => void, delay: number) => number;
  clearTimeout: (id: number) => void;
  report: (level: "warn" | "error", message: string, error: unknown) => void;
};

function isHomePopular(home: HomeSnapshot): boolean {
  return home.aiHasKey !== null;
}

function createApplicationStore(adapter: HomeAdapter, options: ApplicationStoreOptions = {}) {
  const initial: { recent: ReturnType<typeof initialRecentState>; lyricsDisplay: ReturnType<typeof initialLyricsDisplayState>; playbackMessages: ReturnType<typeof initialPlaybackMessagesState>; playbackSession: PlaybackSessionState; playbackRequest: PlaybackRequestState; playbackQueue: ReturnType<typeof initialPlaybackQueueState>; playbackDisplay: ReturnType<typeof initialPlaybackDisplayState>; playbackSettings: ReturnType<typeof initialPlaybackSettingsState>; settings: ReturnType<typeof initialSettingsState>; pages: ReturnType<typeof initialPagesState>; home: HomeState; header: ReturnType<typeof initialHeaderSearch>; search: ReturnType<typeof initialSearchState>; library: ReturnType<typeof initialLibraryState>; collection: ReturnType<typeof initialCollectionState> } = { recent: initialRecentState(), lyricsDisplay: initialLyricsDisplayState(), playbackMessages: initialPlaybackMessagesState(), collection: initialCollectionState(), home: {
    channel: "acg", channelDetail: false, recommendationOffset: 0, spotlightBvid: "",
    channels: Object.fromEntries(musicChannels.map(channel => [channel.id, emptyChannel()])) as Record<ChannelId, ChannelPage>,
    update: { version: null, opening: false, error: false },
    feed: {ranking: emptyFeed(),newSongs: emptyFeed(),forYou: emptyFeed()}, cooling:false,newSongs:[], forYou:[], forYouAvailable: false, forYouSeeds: [], forYouNoSeedsDate: "", ranking: [], recommendations: [], loaded: false, loading: false,
    error: "", generatedAt: 0, description: "", recommendationLoaded: false, recommendationLoading: false, recommendationError: "",
    userHint: "", aiHasKey: null,
    view: { section: null, content: { kind: "mode" }, status: null, rankingError: null, hintDisabled: null, hintText: null, refreshDisabled: null },
  }, header: initialHeaderSearch(), search: initialSearchState(), library: initialLibraryState(), pages: initialPagesState(), settings: initialSettingsState(), playbackSettings: initialPlaybackSettingsState(), playbackDisplay: initialPlaybackDisplayState(), playbackQueue: initialPlaybackQueueState(), playbackRequest: options.playbackRequest ?? initialPlaybackRequestState(), playbackSession: options.playbackSession ?? initialPlaybackSessionState() };
  return createStateStore(initial, (getState, commit) => {
    let recommendationRequestVersion = 0;
    const home = () => getState().home;
    const update = (fields: Partial<HomeSnapshot>, view: Partial<HomeSnapshot["view"]> = {}) => {
      const current = getState();
      commit({ ...current, home: { ...current.home, ...fields, view: Object.keys(view).length ? { ...current.home.view, ...view } : current.home.view } });
    };
    const content = (kind: "mode" | "ranking" | "recommendations") => ({ kind });
    function openHomeSection(section: FeedSource | "ai" | null) {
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

    // 单一前端共享搜索冷却镜像（后端 Rust SearchClient 为权威状态源）：有真实/模拟时钟时以 searchRestrictedUntil 为唯一时钟源，epoch 防止旧请求晚归清除新冷却。
    let searchRestrictedUntil = 0;
    let searchRestrictionEpoch = 0;
    const searchCooldown: SearchCooldownPort = {
      epoch: () => searchRestrictionEpoch,
      remaining() {
        if (adapter.now) return Math.max(0, Math.ceil((searchRestrictedUntil - adapter.now()) / 1000));
        return getState().search.cooldownRemaining;
      },
      restrict(seconds: number) {
        if (seconds <= 0) return;
        const nextUntil = adapter.now ? adapter.now() + seconds * 1000 : 0;
        if (!adapter.now || nextUntil > searchRestrictedUntil) {
          searchRestrictionEpoch += 1;
          if (adapter.now) searchRestrictedUntil = nextUntil;
        }
      },
      clear(startedEpoch: number) {
        const active = searchCooldown.remaining();
        if (startedEpoch !== searchRestrictionEpoch || (adapter.now && active > 0)) {
          return active;
        }
        searchRestrictedUntil = 0;
        return 0;
      },
      tick(startedEpoch: number, currentRemaining: number) {
        const timed = searchCooldown.remaining();
        if (startedEpoch !== searchRestrictionEpoch) {
          return { remaining: timed, epoch: searchRestrictionEpoch };
        }
        if (adapter.now && timed === 0) {
          searchRestrictedUntil = 0;
          return { remaining: 0, epoch: searchRestrictionEpoch };
        }
        const next = Math.max(0, currentRemaining - 1);
        if (next === 0) searchRestrictedUntil = 0;
        return { remaining: next, epoch: searchRestrictionEpoch };
      },
    };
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
          tracks.push(normalizeTrack(row));
        }
      }
      return tracks;
    }
    function patchChannel(id: ChannelId, fields: Partial<HomeSnapshot["channels"][ChannelId]>) {
      const { channels } = home();
      update({ channels: { ...channels, [id]: { ...channels[id], ...fields } } });
    }

    async function loadChannel(mode: ChannelRequest = "auto", nextOffset?: number) {
      const id = home().channel;
      const previous = home().channels[id];
      if (previous.busy) return;
      const now = clock();
      if (mode === "auto" && previous.fetchedAt && now - previous.fetchedAt < 600_000 && !previous.error) return;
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
      if (!pages.some(Boolean)) return;
      patchChannel(id, { busy: true, error: "" });
      const batches: CommandContract.SearchVideo[][] = [];
      let midRestriction = 0;
      try {
        // 多关键词逐个请求，按各自的原始页长判断是否还能翻页；切走频道或触发风控时停止后续补请求。
        for (const [index, keyword] of channel.terms.entries()) {
          const page = pages[index];
          if (!page) continue;
          if (batches.length > 0) {
            if (home().channel !== id) break;
            const restricted = searchCooldown.remaining();
            if (restricted > 0) { midRestriction = restricted; break; }
          }
          const startedEpoch = searchCooldown.epoch();
          const rows = await adapter.invoke("search_videos", { keyword, page, tids: channel.tids, rerank: false });
          searchCooldown.clear(startedEpoch);
          batches.push(rows);
          pages[index] = rows.length >= 20 ? page + 1 : 0;
          // 单个分区通常每页 20 条，首批补一页以覆盖约 30 首候选。
          if (!append && channel.terms.length === 1 && pages[index]) {
            if (home().channel !== id) break;
            const restricted = searchCooldown.remaining();
            if (restricted > 0) { midRestriction = restricted; break; }
            const extraEpoch = searchCooldown.epoch();
            const extra = await adapter.invoke("search_videos", { keyword, page: 2, tids: channel.tids, rerank: false });
            searchCooldown.clear(extraEpoch);
            batches[index] = [...rows, ...extra];
            pages[index] = extra.length >= 20 ? 3 : 0;
          }
        }
        if (midRestriction > 0) {
          const partial = !append && previous.tracks.length === 0 && batches.length > 0 ? mergeChannelBatches([], batches) : null;
          patchChannel(id, {
            ...(partial ? { tracks: partial, pages } : {}),
            busy: false, retry, retryOffset, error: searchRestrictionMessage(midRestriction),
          });
          return;
        }
        const tracks = mergeChannelBatches(append ? previous.tracks : [], batches);
        if (append && tracks.length === previous.tracks.length) pages.fill(0);
        patchChannel(id, {
          tracks, pages, busy: false, fetchedAt: append ? previous.fetchedAt : clock(),
          offset: append ? retryOffset ?? previous.offset : 0, retryOffset: undefined,
        });
      } catch (error) {
        const seconds = searchRestrictionSeconds(error);
        if (seconds) searchCooldown.restrict(seconds);
        const partial = !append && previous.tracks.length === 0 && batches.length > 0 ? mergeChannelBatches([], batches) : null;
        patchChannel(id, {
          ...(partial ? { tracks: partial, pages } : {}),
          busy: false, retry, retryOffset, error: seconds ? searchRestrictionMessage(seconds) : "频道加载失败，请重试",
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
      sort(order: ChannelOrder) { patchChannel(home().channel, { order }); },
      batch(offset: number, more: boolean) {
        if (more) return loadChannel("more", offset);
        patchChannel(home().channel, { offset });
      },
      recommend(offset: number) { update({ recommendationOffset: offset }); },
      spotlight(bvid: string) { update({ spotlightBvid: bvid }); },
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

    async function loadSection(source: FeedSource, mode: FeedMode, start = clock()) {
      const today = localDate(start);
      const previous = home().feed[source];
      const oldItems = home()[source];
      const isForYou = source === "forYou";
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
            row.durationSeconds === prior.durationSeconds && row.thumbnailUrl === prior.thumbnailUrl;
        });
        const newSongs = reply.sequence >= feedSequence && !sameSongs ? reply.newSongs.map(normalizeTrack) : home().newSongs;
        feedSequence = Math.max(feedSequence, reply.sequence);
        update({
          feed, newSongs,
          ...(isForYou ? {
            forYouAvailable: reply.available === true,
            forYouNoSeedsDate: section.noSeedsDate ?? "",
            ...(section.fetchedAt !== previous.fetchedAt ? { forYou: section.items.map(normalizeTrack), forYouSeeds: section.seeds ?? [] } : {}),
          } : {}),
          ...(isRanking ? { ranking, loaded: true, loading: false, error: ranking.length ? "" : notice } : {}),
        }, {
          ...contentView(), refreshDisabled: refreshDisabled(feed),
          ...(isRanking ? { status: reply.error ? "" : "已加载 " + ranking.length + " 首音乐区热门视频。", rankingError: { text: notice } } : {}),
        });
      } catch (error) {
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
      const sources: FeedSource[] = isHomePopular(home()) ? ["ranking", "newSongs", "forYou"] : ["ranking", "newSongs"];
      await Promise.all(sources.map(source => loadSection(source, mode, start)));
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
        const recommendations = saved.items.map(normalizeTrack);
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
      let aiHasKey: boolean | null;
      try {
        aiHasKey = !!(await adapter.invoke("get_ai_config")).hasKey;
      } catch {
        aiHasKey = null;
      }
      if (version !== keyVersion) return;
      ++recommendationRequestVersion;
      update({ aiHasKey, recommendationLoaded: false, recommendationLoading: false, recommendationError: "" }, {
        section: home().view.section === "ai" && !aiHasKey ? null : home().view.section,
        hintDisabled: false, hintText: "生成推荐",
      });
      if (aiHasKey === null) return;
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
        if (restriction !== null) searchCooldown.restrict(restriction);
        const message = restriction !== null ? searchRestrictionMessage(restriction) : String((error as { message?: unknown } | null | undefined)?.message ?? error);
        update({ recommendationError: message, recommendationLoading: false }, {
          status: restriction !== null ? message : "为你推荐生成失败。", refreshDisabled: false, hintDisabled: false, hintText: "生成推荐", content: content("recommendations"),
        });
        adapter.report("warn", "recommendations load failed:", error);
      }
    }

    function changeHint(userHint: string): void { update({ userHint }); }
    let updateChecked = false;
    async function checkForUpdate(): Promise<void> {
      if (updateChecked) return;
      updateChecked = true;
      try {
        const result = await adapter.invoke("check_for_update");
        if (result?.version) update({ update: { version: result.version, opening: false, error: false } });
      } catch (error) {
        adapter.report("warn", "update check failed:", error);
      }
    }
    async function openUpdateDownload(): Promise<void> {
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
    const recent = createRecentActions(() => getState().recent, next => commit({ ...getState(), recent: next }), adapter);
    const lyricsDisplay = createLyricsDisplayActions(() => getState().lyricsDisplay, next => commit({ ...getState(), lyricsDisplay: next }));
    const playbackSession = createPlaybackSessionActions(() => getState().playbackSession, next => commit({ ...getState(), playbackSession: next }));
    const playbackRequest = createPlaybackRequestActions(() => getState().playbackRequest, next => commit({ ...getState(), playbackRequest: next }));
    const search = createSearchActions(() => getState().search, next => commit({ ...getState(), search: next }), { ...adapter, cooldown: searchCooldown });
    const header = createHeaderSearchActions(() => getState().header, next => commit({ ...getState(), header: next }), {
      now: clock,
      setTimeout: adapter.setTimeout,
      clearTimeout: adapter.clearTimeout,
      search: keyword => adapter.invoke("search_videos", { keyword, page: 1, tids: DEFAULT_MUSIC_TIDS, rerank: true, sortMode: "all" }),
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
        playbackMessages: next.view.playbackVersion !== current.library.view.playbackVersion && next.view.playbackStatus !== null
          ? messagesWithStatus(current.playbackMessages, next.view.playbackStatus) : current.playbackMessages,
        ...(disabledResult ? { pages: pagesWithDisabledError(current.pages, disabledResult.bvid, disabledResult.error) } : {}) });
    }, adapter);
    const playbackMessages = createPlaybackMessagesActions(() => getState().playbackMessages, next => commit({ ...getState(), playbackMessages: next }));
    return { recent, lyricsDisplay, playbackMessages, playbackSession, playbackRequest, playbackQueue, playbackDisplay, playbackSettings, settings, pages, library, search, header, collection, checkForUpdate, openUpdateDownload, openHomeSection, discovery, loadHomeRanking: loadRanking, retryHomeSection: (source:FeedSource)=>loadSection(source,"retry"), loadRecommendationHome: loadRecommendation, loadRecommendations: generateRecommendations, refreshAiKeyState: refreshKey, setHomeHint: changeHint };
  }, options);
}

export { createApplicationStore, isHomePopular, musicChannels };
export type { ChannelId, ChannelOrder, ChannelRequest, HomeAdapter, HomeSnapshot };
