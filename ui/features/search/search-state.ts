import type { DeepReadonly } from "../../store/state-store.ts";
import { normalizeTrack } from "../../shared/track-utils.ts";

const DEFAULT_MUSIC_TIDS = 3;
const SEARCH_PAGE_SIZE = 20;
const MUSIC_HOT_KEYWORD = "音乐";
const SEARCH_RESTRICTION_ERROR = "SEARCH_TEMPORARILY_RESTRICTED";
const SEARCH_LOGIN_ERROR = "ACCOUNT_SEARCH_LOGIN_REQUIRED";
const SEARCH_FAILURE_MESSAGE = "搜索失败，请稍后重试";
const LOAD_MORE_FAILURE_MESSAGE = "加载更多失败，请稍后重试";
const ACCOUNT_SEARCH_LOGIN_MESSAGE = "账号登录已失效，请重新登录";

type SearchState = {
  results: ReturnType<typeof normalizeTrack>[];
  /** 首屏成功才换列表，等待或失败时仍按原来的条件播放和翻页。 */
  displayed: { version: number; keyword: string; tids: number; sortMode: string; account: boolean };
  userKeyword: string; requestKeyword: string; tids: number; order: string | null;
  rerank: boolean; sortMode: string; page: number; isLoadingMore: boolean; hasMore: boolean; requestVersion: number;
  searchBusy: boolean; playbackBusy: boolean;
  loadMoreFailed: boolean; cooldownRemaining: number;
  account: boolean; restricted: boolean;
  history: CommandContract.SearchStateHistoryItem[];
  historyOpen: boolean; historyQuery: string; historyIndex: number;
  restoredAt: number | null;
  view: { rowsVersion: number | null; musicVersion: number | null; sortVersion: number | null; status: string | null; alert: string | null; buttonDisabled: boolean | null; buttonSource: "search" | "playback" | null; resultVisible: boolean | null };
};
type SearchSnapshot = DeepReadonly<SearchState>;
type SearchCooldownPort = {
  hasClock?: boolean;
  epoch: () => number;
  remaining: () => number;
  restrict: (seconds: number) => number;
  clear: (startedEpoch: number) => number;
  tick: (startedEpoch: number, currentRemaining: number) => { remaining: number; epoch: number };
};
type SearchAdapter = {
  pageCounts: () => ReadonlyMap<string, number>;
  setTimeout: (callback: () => void, delay: number) => number;
  clearTimeout: (id: number) => void;
  invoke: <K extends "search_videos" | "record_search_history">(command: K, ...args: CommandArguments<K>) => Promise<CommandMap[K]["result"]>;
  report: (level: "warn" | "error", message: string, error: unknown) => void;
  cooldown?: SearchCooldownPort;
};
type SearchPageCommit = { page: number; responseLength: number; cooldownRemaining?: number };
type SaveSearchPage = (page: CommandContract.SearchStatePage) => void;

function matchingSearchHistory(search: SearchSnapshot) {
  const query = search.historyQuery.trim().toLowerCase();
  return search.history.filter(item => item.keyword.toLowerCase().includes(query));
}

function errorMessageText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : "";
}

// 0 表示受限但平台没有给出等待时间，用户可以随时手动重试。
function searchRestrictionSeconds(error: unknown): number | null {
  const text = errorMessageText(error).trim();
  if (text === SEARCH_RESTRICTION_ERROR) return 0;
  const match = new RegExp("^" + SEARCH_RESTRICTION_ERROR + ":(\\d+)$").exec(text);
  if (!match) return null;
  const seconds = Number.parseInt(match[1], 10);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function searchRestrictionMessage(seconds: number): string {
  return seconds > 0 ? `B 站暂时限制了搜索，请约 ${seconds} 秒后再试` : "B 站暂时限制了搜索，可稍后手动重试";
}

function searchFailureMessage(error: unknown, restriction: number | null, fallback: string): string {
  if (restriction !== null) return searchRestrictionMessage(restriction);
  return errorMessageText(error).trim() === SEARCH_LOGIN_ERROR ? ACCOUNT_SEARCH_LOGIN_MESSAGE : fallback;
}

// 平台给出等待时间时的前端镜像，Rust 搜索客户端为权威状态源。epoch 防止旧请求晚归清除新的等待。
function createSearchCooldown(now: (() => number) | undefined, current: () => number): SearchCooldownPort {
  let until = 0;
  let epoch = 0;
  const remaining = () => now ? Math.max(0, Math.ceil((until - now()) / 1000)) : current();
  return {
    hasClock: Boolean(now),
    epoch: () => epoch,
    remaining,
    restrict(seconds) {
      if (seconds <= 0) return remaining();
      const nextUntil = now ? now() + seconds * 1000 : 0;
      if (!now || nextUntil > until) {
        epoch += 1;
        until = nextUntil;
      }
      return Math.max(seconds, remaining());
    },
    clear(startedEpoch) {
      if (startedEpoch !== epoch) return remaining();
      until = 0;
      return 0;
    },
    tick(startedEpoch, currentRemaining) {
      const timed = remaining();
      if (startedEpoch !== epoch) return { remaining: timed, epoch };
      const next = now && timed === 0 ? 0 : Math.max(0, currentRemaining - 1);
      if (next === 0) until = 0;
      return { remaining: next, epoch };
    },
  };
}

function initialSearchState(): SearchState {
  return { results: [], userKeyword: "", requestKeyword: "", tids: DEFAULT_MUSIC_TIDS, order: null, rerank: true, sortMode: "all", page: 0, isLoadingMore: false, hasMore: false, requestVersion: 0,
    displayed: { version: 0, keyword: "", tids: DEFAULT_MUSIC_TIDS, sortMode: "all", account: false },
    searchBusy: false, playbackBusy: false, loadMoreFailed: false, cooldownRemaining: 0, account: false, restricted: false,
    history: [], historyOpen: false, historyQuery: "", historyIndex: -1, restoredAt: null,
    view: { rowsVersion: null, musicVersion: null, sortVersion: null, status: null, alert: null, buttonDisabled: null, buttonSource: null, resultVisible: null } };
}

function createSearchActions(read: () => SearchSnapshot, commitSearch: (next: SearchSnapshot) => void, adapter: SearchAdapter) {
  const updateSearch = (fields: Partial<SearchSnapshot>, view: Partial<SearchSnapshot["view"]> = {}) => {
    const current = read();
    commitSearch({ ...current, ...fields, view: Object.keys(view).length ? { ...current.view, ...view } : current.view });
  };
  const rows = () => (read().view.rowsVersion ?? 0) + 1;
  const closedHistory = { historyOpen: false, historyIndex: -1 };
  let countdownEpoch = 0;
  let accountVersion = 0;
  // 仅首屏、交互前允许合并一次补查结果。页数始终由 pages 切片持有。
  let orderVersion = -1;
  let orderTimer: number | undefined;
  let pending: Set<string> | undefined;
  function freezePageOrder() {
    orderVersion = -1;
    pending = undefined;
    if (orderTimer !== undefined) adapter.clearTimeout(orderTimer);
    orderTimer = undefined;
  }
  function isPageOrderOpen() {
    const s = read();
    return orderVersion === s.displayed.version && s.page === 1 && !s.searchBusy && !s.restricted && !s.isLoadingMore;
  }
  function byPages<T extends Readonly<CommandContract.SearchVideo>>(videos: readonly T[], { keyword, sortMode } = read().displayed): readonly T[] {
    if (!keyword || (sortMode !== "single" && sortMode !== "collection")) return videos;
    const counts = adapter.pageCounts();
    const rank = (video: T) => {
      const multiple = (counts.get(video.bvid) ?? 0) > 1;
      if (sortMode === "single") return Number(multiple);
      return multiple && video.collectionRank !== undefined ? video.collectionRank : Number.MAX_SAFE_INTEGER;
    };
    return [...videos].sort((a, b) => rank(a) - rank(b));
  }
  function refinePageOrder() {
    if (!isPageOrderOpen()) return;
    const current = read().results;
    const results = byPages(current);
    if (results.some((row, i) => row !== current[i])) updateSearch({ results }, { rowsVersion: rows() });
  }
  function pageCacheReady(bvids: readonly string[]): void {
    if (!isPageOrderOpen() || pending || !read().results.some(row => bvids.includes(row.bvid))) return;
    refinePageOrder();
    if (read().displayed.sortMode === "single") { freezePageOrder(); return; }
    const counts = adapter.pageCounts();
    const parts = /分集|多p|分p|(?:^|[^a-z0-9])(?:[2-9]|[1-9]\d|[12]\d\d|300)\s*p\b/i;
    const candidates = read().results.filter(row => row.collectionRank !== undefined && bvids.includes(row.bvid)
      && !counts.has(row.bvid) && (row.durationSeconds >= 600 || parts.test(row.title) || /串烧|组曲/.test(row.title)));
    candidates.sort((a, b) => Number(parts.test(b.title)) - Number(parts.test(a.title)));
    pending = new Set(candidates.slice(0, 6).map(row => row.bvid));
    if (!pending.size) freezePageOrder();
  }
  function pageCountOrder(visible: ReadonlySet<string>): ReadonlySet<string> {
    if (!pending || !isPageOrderOpen()) return visible;
    // 优先级只调整可见行的查询顺序，不额外查询屏幕外的候选。
    const first = [...pending].filter(bvid => visible.has(bvid));
    return first.length ? new Set([...first, ...visible]) : visible;
  }
  function pageCountReady(bvid: string) {
    if (pending?.delete(bvid) && !pending.size) {
      refinePageOrder();
      freezePageOrder();
    }
  }
  // 游客与其他入口共享等待时间，账号搜索独立计时。
  const cooldown = () => read().account ? undefined : adapter.cooldown;

  function setHistory(history: CommandContract.SearchStateHistoryItem[]): void {
    updateSearch({ history, historyIndex: -1 });
  }
  function showHistory(historyQuery: string): void {
    updateSearch({ historyQuery, historyOpen: true, historyIndex: -1 });
  }
  function closeHistory(): void {
    if (read().historyOpen) updateSearch(closedHistory);
  }
  function moveHistory(direction: number): void {
    const state = read();
    const size = matchingSearchHistory(state).length;
    if (!size) return;
    const index = state.historyOpen ? state.historyIndex : -1;
    updateSearch({ historyOpen: true, historyIndex: index < 0 ? (direction > 0 ? 0 : size - 1) : (index + direction + size) % size });
  }
  function restoreResult(saved: NonNullable<CommandContract.SavedSearchState["lastResult"]>): void {
    const { keyword, tids, sortMode, items, page, hasMore, savedAt } = saved;
    updateSearch({
      displayed: { version: read().requestVersion, keyword, tids, sortMode, account: false },
      userKeyword: keyword, requestKeyword: keyword || MUSIC_HOT_KEYWORD, tids, sortMode,
      order: keyword ? null : "click", rerank: Boolean(keyword), results: items.map(normalizeTrack),
      page, hasMore, restoredAt: savedAt, loadMoreFailed: false, cooldownRemaining: 0,
    }, { rowsVersion: rows(), resultVisible: true, alert: null });
  }
  function savePage(page: number, items: readonly SearchSnapshot["results"][number][], saveResult?: SaveSearchPage): void {
    // 恢复的结果以游客身份翻页，账号结果不写入。
    const { displayed: { keyword, tids, sortMode, account }, hasMore } = read();
    if (!saveResult || account) return;
    saveResult({ keyword, tids, sortMode, hasMore, page, items: items.slice(0, 100) });
  }

  function appendResults(videos: readonly CommandContract.SearchVideo[], beforeCommit?: (unique: SearchSnapshot["results"]) => void, page?: SearchPageCommit): SearchSnapshot["results"] {
    const current = read();
    const known = new Set(current.results.map(video => video.bvid));
    const unique = videos.filter(video => {
      if (!video?.bvid || known.has(video.bvid)) return false;
      known.add(video.bvid); return true;
    }).map(normalizeTrack);
    if (unique.length > 0) beforeCommit?.(unique);
    if (unique.length > 0 || page) {
      const hasMore = page ? page.responseLength >= SEARCH_PAGE_SIZE && unique.length > 0 : current.hasMore;
      updateSearch({ ...(unique.length > 0 ? { results: [...current.results, ...unique] } : {}),
        ...(page ? { page: page.page, hasMore, isLoadingMore: false, loadMoreFailed: false, cooldownRemaining: page.cooldownRemaining ?? 0 } : {}) }, {
        ...(unique.length > 0 ? { rowsVersion: rows() } : {}),
        ...(page ? { status: !hasMore && current.results.length + unique.length > 0 ? "没有更多了" : unique.length > 0 ? `已加载第 ${page.page} 页，追加 ${unique.length} 个普通视频。` : "没有更多了", alert: null } : {}),
      });
    }
    return unique;
  }

  /** loggedIn：游客没搜到时可以用账号补搜一次；account：用户点了「用账号搜索」。 */
  async function searchNow({ userKeyword, recordHistory = false, account = false, loggedIn = false, saveKeyword, saveResult }: { userKeyword: string; recordHistory?: boolean; account?: boolean; loggedIn?: boolean; saveKeyword?: (keyword: string) => void; saveResult?: SaveSearchPage }): Promise<void> {
    const start = read();
    const retryPage = account && start.loadMoreFailed ? start.displayed : null;
    const { tids, sortMode } = retryPage ?? start;
    const trimmed = retryPage?.keyword ?? userKeyword.trim();
    const limit = account ? undefined : adapter.cooldown;
    const startedAccount = accountVersion;
    const version = start.requestVersion + 1;
    freezePageOrder();
    if (trimmed && ["single", "collection"].includes(sortMode)) orderVersion = version;
    updateSearch({ tids, sortMode, account, ...(account ? { cooldownRemaining: 0 } : {}), userKeyword: trimmed, requestKeyword: trimmed || MUSIC_HOT_KEYWORD, order: trimmed ? null : "click", rerank: !!trimmed,
      ...closedHistory, loadMoreFailed: false, restricted: false,
      isLoadingMore: false, requestVersion: version, searchBusy: true }, {
      buttonDisabled: true, buttonSource: "search", status: trimmed ? "正在搜索…" : "正在加载该分区热门…", alert: null,
    });
    try {
      const state = read();
      const startedEpoch = limit?.epoch() ?? 0;
      const payload: CommandMap["search_videos"]["args"] = { keyword: state.requestKeyword, page: 1, tids: state.tids, rerank: state.rerank };
      if (state.order) payload.order = state.order;
      if (state.rerank) payload.sortMode = state.sortMode;
      if (state.account) payload.account = true;
      let videos = await adapter.invoke("search_videos", payload), withAccount = state.account, accountError = "";
      if (version !== read().requestVersion) return;
      const activeCooldown = limit ? limit.clear(startedEpoch) : 0;
      if (activeCooldown > 0) countdownEpoch = limit?.epoch() ?? countdownEpoch;
      if (!videos.length && trimmed && loggedIn && !withAccount && startedAccount === accountVersion) {
        updateSearch({ account: true }, { status: "游客没有搜到，正在用账号再搜一次…" });
        try {
          videos = await adapter.invoke("search_videos", { ...payload, account: true });
          withAccount = videos.length > 0;
        } catch (error) {
          // 账号这次失败就停下，不重试；保留游客「没有找到」的结论。
          adapter.report("warn", "account search failed:", error);
          accountError = searchFailureMessage(error, searchRestrictionSeconds(error), SEARCH_FAILURE_MESSAGE);
        }
        if (version !== read().requestVersion) return;
      }
      if (recordHistory && state.userKeyword) adapter.invoke("record_search_history", { keyword: state.userKeyword }).catch(error => adapter.report("warn", "record_search_history failed:", error));
      const hasMore = videos.length >= SEARCH_PAGE_SIZE;
      if (read().userKeyword) saveKeyword?.(read().userKeyword);
      const modeLabel = read().userKeyword ? "" : "（分区热门）";
      const found = videos.length ? `找到 ${videos.length} 个普通视频${modeLabel}。${hasMore ? "" : "没有更多了"}` : accountError ? `没有找到普通视频。用账号再搜时：${accountError}` : "没有找到普通视频。";
      const displayed = { version, keyword: trimmed, tids, sortMode, account: withAccount };
      const results = byPages(videos, displayed).map(video => video.collectionRank === undefined
        ? normalizeTrack(video) : { ...normalizeTrack(video), collectionRank: video.collectionRank });
      if (orderVersion === version) orderTimer = adapter.setTimeout(() => {
        if (orderVersion !== version) return;
        refinePageOrder();
        freezePageOrder();
      }, 2500);
      updateSearch({ displayed, account: withAccount, results, page: 1, hasMore, restoredAt: null, searchBusy: false, loadMoreFailed: false, cooldownRemaining: activeCooldown }, {
        rowsVersion: rows(), resultVisible: true, buttonDisabled: false, buttonSource: "search",
        status: found, alert: accountError ? found : null,
      });
      if (read().requestVersion === version) savePage(1, read().results, saveResult);
    } catch (error) {
      if (orderVersion === version) freezePageOrder();
      const restricted = searchRestrictionSeconds(error);
      const effective = restricted !== null ? (limit?.restrict(restricted) ?? restricted) : null;
      if (version !== read().requestVersion) return;
      if (effective !== null) {
        countdownEpoch = limit?.epoch() ?? countdownEpoch;
      }
      const status = searchFailureMessage(error, effective, SEARCH_FAILURE_MESSAGE);
      adapter.report("warn", "search failed:", error);
      updateSearch({ searchBusy: false, ...(effective !== null ? { cooldownRemaining: effective, restricted: true } : {}) }, {
        buttonDisabled: false, buttonSource: "search", status, alert: status,
      });
    }
  }

  async function loadNextPage(readDraft: () => string, appendPage?: (videos: readonly CommandContract.SearchVideo[], page: SearchPageCommit) => number, saveResult?: SaveSearchPage, options: { retry?: boolean } = {}): Promise<void> {
    const start = read();
    // 新搜索被限制后旧列表还在，滚到底不能接着请求。
    if ((start.loadMoreFailed || start.restricted) && options.retry !== true) return;
    if (start.searchBusy || !start.hasMore || start.isLoadingMore) return;
    const { keyword, tids, sortMode, account } = start.displayed;
    const draft = readDraft().trim();
    if (!options.retry && draft !== start.userKeyword && draft !== keyword) return;
    const limit = account ? undefined : adapter.cooldown;
    const activeRestriction = limit ? limit.remaining() : account === start.account ? start.cooldownRemaining : 0;
    if (activeRestriction > 0) {
      countdownEpoch = limit?.epoch() ?? countdownEpoch;
      const status = searchRestrictionMessage(activeRestriction);
      updateSearch({ account, isLoadingMore: false, loadMoreFailed: true, restricted: true, cooldownRemaining: activeRestriction }, { status, alert: status });
      return;
    }
    freezePageOrder();
    const nextPage = start.page + 1;
    const version = start.requestVersion;
    updateSearch({ account, isLoadingMore: true, loadMoreFailed: false, restricted: false }, { status: `正在加载第 ${nextPage} 页…`, alert: null });
    try {
      const startedEpoch = limit?.epoch() ?? 0;
      const payload: CommandMap["search_videos"]["args"] = { keyword: keyword || MUSIC_HOT_KEYWORD, page: nextPage, tids, order: keyword ? null : "click", rerank: !!keyword };
      if (options.retry) payload.manual = true;
      if (keyword) payload.sortMode = sortMode;
      if (account) payload.account = true;
      const videos = await adapter.invoke("search_videos", payload);
      if (version !== read().requestVersion) return;
      const activeCooldown = limit ? limit.clear(startedEpoch) : 0;
      if (activeCooldown > 0) countdownEpoch = limit?.epoch() ?? countdownEpoch;
      if (readDraft().trim() !== draft) {
        updateSearch({ isLoadingMore: false, cooldownRemaining: activeCooldown }, !read().hasMore && read().results.length > 0 ? { status: "没有更多了", alert: null } : { status: start.view.status, alert: null }); return;
      }
      const page = { page: nextPage, responseLength: videos.length, cooldownRemaining: activeCooldown };
      const count = read().results.length;
      const ranked = byPages(videos);
      if (appendPage) appendPage(ranked, page); else appendResults(ranked, undefined, page);
      if (count < 100 && read().requestVersion === version && read().page === nextPage) {
        savePage(nextPage, read().results.slice(count), saveResult);
      }
    } catch (error) {
      const restricted = searchRestrictionSeconds(error);
      const effective = restricted !== null ? (limit?.restrict(restricted) ?? restricted) : null;
      if (version !== read().requestVersion) return;
      if (!read().hasMore && read().results.length > 0) {
        updateSearch({ isLoadingMore: false }, { status: "没有更多了" }); return;
      }
      if (effective !== null) {
        countdownEpoch = limit?.epoch() ?? countdownEpoch;
      }
      const status = searchFailureMessage(error, effective, LOAD_MORE_FAILURE_MESSAGE);
      adapter.report("warn", "search pagination failed:", error);
      updateSearch({ isLoadingMore: false, loadMoreFailed: true, ...(effective !== null ? { cooldownRemaining: effective, restricted: true } : {}) }, { status, alert: status });
    }
  }
  function tickCooldown(): void {
    const state = read();
    if (state.cooldownRemaining <= 0) return;
    const limit = cooldown();
    const next = limit
      ? limit.tick(countdownEpoch, state.cooldownRemaining)
      : { remaining: state.cooldownRemaining - 1, epoch: countdownEpoch };
    countdownEpoch = next.epoch;
    const remaining = next.remaining;
    const previousNotice = searchRestrictionMessage(state.cooldownRemaining);
    const nextNotice = remaining > 0 ? searchRestrictionMessage(remaining) : state.loadMoreFailed ? LOAD_MORE_FAILURE_MESSAGE : null;
    updateSearch({ cooldownRemaining: remaining }, {
      ...(state.view.status === previousNotice ? { status: nextNotice ?? "" } : {}),
      ...(state.view.alert === previousNotice ? { alert: nextNotice } : {}),
    });
  }
  function showRestrictionNotice(): boolean {
    const limit = cooldown();
    const state = read();
    const current = state.cooldownRemaining;
    const shared = limit?.remaining() ?? 0;
    if (limit?.hasClock && shared === 0) {
      if (current > 0) {
        const previousNotice = searchRestrictionMessage(current);
        const nextNotice = state.loadMoreFailed ? LOAD_MORE_FAILURE_MESSAGE : null;
        updateSearch({ cooldownRemaining: 0 }, {
          ...(state.view.status === previousNotice ? { status: nextNotice ?? "" } : {}),
          ...(state.view.alert === previousNotice ? { alert: nextNotice } : {}),
        });
      }
      return false;
    }
    const epochChanged = limit !== undefined && limit.epoch() !== countdownEpoch && shared > 0;
    const remaining = epochChanged || current <= 0 ? shared : current;
    if (remaining <= 0) return false;
    if (epochChanged || current <= 0) countdownEpoch = limit?.epoch() ?? countdownEpoch;
    const message = searchRestrictionMessage(remaining);
    updateSearch(epochChanged || current <= 0 ? { cooldownRemaining: remaining } : {}, { status: message, alert: message });
    return true;
  }

  function syncSharedCooldown(): void {
    const limit = cooldown();
    if (!limit) return;
    const state = read();
    const shared = limit.remaining();
    if (limit.hasClock && shared === 0) {
      if (state.cooldownRemaining > 0) {
        const previousNotice = searchRestrictionMessage(state.cooldownRemaining);
        const nextNotice = state.loadMoreFailed ? LOAD_MORE_FAILURE_MESSAGE : null;
        updateSearch({ cooldownRemaining: 0 }, {
          ...(state.view.status === previousNotice ? { status: nextNotice ?? "" } : {}),
          ...(state.view.alert === previousNotice ? { alert: nextNotice } : {}),
        });
      }
      return;
    }
    if (shared > 0 && (state.cooldownRemaining <= 0 || limit.epoch() !== countdownEpoch)) {
      countdownEpoch = limit.epoch();
      const previousNotice = state.cooldownRemaining > 0 ? searchRestrictionMessage(state.cooldownRemaining) : null;
      const nextNotice = searchRestrictionMessage(shared);
      updateSearch({ cooldownRemaining: shared }, {
        ...(previousNotice && state.view.status === previousNotice ? { status: nextNotice } : {}),
        ...(previousNotice && state.view.alert === previousNotice ? { alert: nextNotice } : {}),
      });
    }
  }

  // 账号身份变化时丢弃在途的账号搜索，由调用方随账号状态一并提交。
  function resetAccount(): SearchSnapshot {
    accountVersion++;
    const state = read();
    const displayed = state.displayed.account ? { ...state.displayed, account: false } : state.displayed;
    if (!state.account) return state.displayed.account ? { ...state, displayed, hasMore: false } : state;
    return { ...state, displayed, account: false, requestVersion: state.requestVersion + 1, hasMore: false, isLoadingMore: false, searchBusy: false,
      loadMoreFailed: false, restricted: false, cooldownRemaining: 0,
      view: { ...state.view, status: "账号已变更", alert: null, buttonDisabled: state.playbackBusy, buttonSource: "search" } };
  }

  function resetForBv(): number {
    const version = read().requestVersion + 1;
    const displayed = { version, keyword: "", tids: read().tids, sortMode: read().sortMode, account: false };
    updateSearch({ displayed, account: false, userKeyword: "", requestKeyword: "", order: null, rerank: true, page: 0, hasMore: false, isLoadingMore: false, searchBusy: false, requestVersion: version, results: [], restoredAt: null, loadMoreFailed: false, ...closedHistory }, { rowsVersion: rows(), alert: null });
    return version;
  }
  function updateMetadata(index: number, version: number, metadata: Pick<CommandContract.AudioResponse, "title" | "uploader" | "thumbnailUrl" | "durationSeconds">): void {
    const state = read();
    if (version !== state.displayed.version || !state.results[index]) return;
    updateSearch({ results: state.results.map((video, current) => current === index ? { ...video, ...metadata } : video) });
  }
  function playbackButtonBusy(busy: boolean): void { updateSearch({ playbackBusy: busy }, { buttonDisabled: busy, buttonSource: "playback" }); }
  function recognizeBv(bvid: string): void { updateSearch({}, { status: `已识别 BV 号：${bvid}` }); }
  function refreshResults(): void { updateSearch({}, { rowsVersion: rows() }); }
  function refreshDivision(): void { updateSearch({}, { musicVersion: (read().view.musicVersion ?? 0) + 1 }); }
  function refreshSort(): void { updateSearch({}, { sortVersion: (read().view.sortVersion ?? 0) + 1 }); }
  function chooseDivision(tids: number): void { updateSearch({ tids, loadMoreFailed: false }, { musicVersion: (read().view.musicVersion ?? 0) + 1, alert: null }); }
  function chooseSort(sortMode: string): void { updateSearch({ sortMode: read().sortMode === sortMode ? "all" : sortMode, loadMoreFailed: false }, { sortVersion: (read().view.sortVersion ?? 0) + 1, alert: null }); }
  return { freezePageOrder, isPageOrderOpen, pageCacheReady, pageCountOrder, pageCountReady, appendResults, chooseDivision, chooseSort, closeHistory, loadMoreSearchResults: loadNextPage, moveHistory, recognizeBv, refreshDivision, refreshResults, refreshSort, resetAccount, resetForBv, restoreResult, runSearch: searchNow, setHistory, setPlaybackBusy: playbackButtonBusy, showHistory, showRestrictionNotice, syncSharedCooldown, tickCooldown, updateMetadata };
}

export { DEFAULT_MUSIC_TIDS, createSearchActions, createSearchCooldown, initialSearchState, matchingSearchHistory, searchRestrictionMessage, searchRestrictionSeconds };
export type { SearchCooldownPort, SearchSnapshot, SearchPageCommit };
