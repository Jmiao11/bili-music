import type { DeepReadonly } from "../../store/state-store.ts";
import { normalizeTrack } from "../../shared/track-utils.ts";

const DEFAULT_MUSIC_TIDS = 3;
const SEARCH_PAGE_SIZE = 20;
const MUSIC_HOT_KEYWORD = "音乐";
const SEARCH_RESTRICTION_ERROR = "SEARCH_TEMPORARILY_RESTRICTED";
const SEARCH_RESTRICTION_FALLBACK_SECONDS = 60;
const SEARCH_FAILURE_MESSAGE = "搜索失败，请稍后重试";
const LOAD_MORE_FAILURE_MESSAGE = "加载更多失败，请稍后重试";

type SearchState = {
  results: ReturnType<typeof normalizeTrack>[];
  userKeyword: string; requestKeyword: string; tids: number; order: string | null;
  rerank: boolean; sortMode: string; page: number; isLoadingMore: boolean; hasMore: boolean; requestVersion: number;
  searchBusy: boolean; playbackBusy: boolean;
  loadMoreFailed: boolean; cooldownRemaining: number;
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

function searchRestrictionSeconds(error: unknown): number | null {
  const text = errorMessageText(error).trim();
  if (text === SEARCH_RESTRICTION_ERROR) return SEARCH_RESTRICTION_FALLBACK_SECONDS;
  const match = new RegExp("^" + SEARCH_RESTRICTION_ERROR + ":(\\d+)$").exec(text);
  if (!match) return null;
  const seconds = Number.parseInt(match[1], 10);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function searchRestrictionMessage(seconds: number): string {
  return `B 站暂时限制了搜索，请约 ${seconds} 秒后再试`;
}

function initialSearchState(): SearchState {
  return { results: [], userKeyword: "", requestKeyword: "", tids: DEFAULT_MUSIC_TIDS, order: null, rerank: true, sortMode: "all", page: 0, isLoadingMore: false, hasMore: false, requestVersion: 0,
    searchBusy: false, playbackBusy: false, loadMoreFailed: false, cooldownRemaining: 0,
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
      userKeyword: keyword, requestKeyword: keyword || MUSIC_HOT_KEYWORD, tids, sortMode,
      order: keyword ? null : "click", rerank: Boolean(keyword), results: items.map(normalizeTrack),
      page, hasMore, restoredAt: savedAt, loadMoreFailed: false, cooldownRemaining: 0,
    }, { rowsVersion: rows(), resultVisible: true, alert: null });
  }
  function savePage(page: number, items: readonly SearchSnapshot["results"][number][], saveResult?: SaveSearchPage): void {
    if (!saveResult) return;
    const { userKeyword, tids, sortMode, hasMore } = read();
    saveResult({ keyword: userKeyword, tids, sortMode, hasMore, page, items: items.slice(0, 100) });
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

  async function searchNow({ userKeyword, recordHistory = false, saveKeyword, saveResult }: { userKeyword: string; recordHistory?: boolean; saveKeyword?: (keyword: string) => void; saveResult?: SaveSearchPage }): Promise<void> {
    const trimmed = userKeyword.trim();
    const version = read().requestVersion + 1;
    updateSearch({ userKeyword: trimmed, requestKeyword: trimmed || MUSIC_HOT_KEYWORD, order: trimmed ? null : "click", rerank: !!trimmed,
      ...closedHistory, restoredAt: null, loadMoreFailed: false,
      page: 1, hasMore: false, isLoadingMore: false, requestVersion: version, searchBusy: true }, {
      buttonDisabled: true, buttonSource: "search", status: trimmed ? "正在搜索…" : "正在加载该分区热门…", alert: null,
    });
    try {
      const state = read();
      const startedEpoch = adapter.cooldown?.epoch() ?? 0;
      const payload: CommandMap["search_videos"]["args"] = { keyword: state.requestKeyword, page: 1, tids: state.tids, rerank: state.rerank };
      if (state.order) payload.order = state.order;
      if (state.rerank) payload.sortMode = state.sortMode;
      const videos = await adapter.invoke("search_videos", payload);
      if (version !== read().requestVersion) return;
      const activeCooldown = adapter.cooldown ? adapter.cooldown.clear(startedEpoch) : 0;
      if (activeCooldown > 0) countdownEpoch = adapter.cooldown?.epoch() ?? countdownEpoch;
      if (recordHistory && state.userKeyword) adapter.invoke("record_search_history", { keyword: state.userKeyword }).catch(error => adapter.report("warn", "record_search_history failed:", error));
      const hasMore = videos.length >= SEARCH_PAGE_SIZE;
      if (read().userKeyword) saveKeyword?.(read().userKeyword);
      const modeLabel = read().userKeyword ? "" : "（分区热门）";
      const found = videos.length ? `找到 ${videos.length} 个普通视频${modeLabel}。${hasMore ? "" : "没有更多了"}` : "没有找到普通视频。";
      updateSearch({ results: videos.map(normalizeTrack), hasMore, searchBusy: false, loadMoreFailed: false, cooldownRemaining: activeCooldown }, {
        rowsVersion: rows(), resultVisible: true, buttonDisabled: false, buttonSource: "search",
        status: found, alert: null,
      });
      if (read().requestVersion === version) savePage(1, read().results, saveResult);
    } catch (error) {
      const restricted = searchRestrictionSeconds(error);
      const effective = restricted !== null ? (adapter.cooldown?.restrict(restricted) ?? restricted) : null;
      if (version !== read().requestVersion) return;
      if (effective !== null) {
        countdownEpoch = adapter.cooldown?.epoch() ?? countdownEpoch;
      }
      const status = effective !== null ? searchRestrictionMessage(effective) : SEARCH_FAILURE_MESSAGE;
      adapter.report("warn", "search failed:", error);
      updateSearch({ searchBusy: false, ...(effective !== null ? { cooldownRemaining: effective } : {}) }, {
        buttonDisabled: false, buttonSource: "search", status, alert: status,
      });
    }
  }

  async function loadNextPage(readDraft: () => string, appendPage?: (videos: readonly CommandContract.SearchVideo[], page: SearchPageCommit) => number, saveResult?: SaveSearchPage, options: { retry?: boolean } = {}): Promise<void> {
    const start = read();
    if (start.loadMoreFailed && options.retry !== true) return;
    if (!start.requestKeyword || !start.hasMore || start.isLoadingMore) return;
    const activeRestriction = adapter.cooldown ? adapter.cooldown.remaining() : start.cooldownRemaining;
    if (activeRestriction > 0) {
      countdownEpoch = adapter.cooldown?.epoch() ?? countdownEpoch;
      const status = searchRestrictionMessage(activeRestriction);
      updateSearch({ isLoadingMore: false, loadMoreFailed: true, cooldownRemaining: activeRestriction }, { status, alert: status });
      return;
    }
    const nextPage = start.page + 1;
    const version = start.requestVersion;
    updateSearch({ isLoadingMore: true, loadMoreFailed: false }, { status: `正在加载第 ${nextPage} 页…`, alert: null });
    try {
      const state = read();
      const startedEpoch = adapter.cooldown?.epoch() ?? 0;
      const payload: CommandMap["search_videos"]["args"] = { keyword: state.requestKeyword, page: nextPage, tids: state.tids, order: state.order, rerank: state.rerank };
      if (state.rerank) payload.sortMode = state.sortMode;
      const videos = await adapter.invoke("search_videos", payload);
      if (version !== read().requestVersion) return;
      const activeCooldown = adapter.cooldown ? adapter.cooldown.clear(startedEpoch) : 0;
      if (activeCooldown > 0) countdownEpoch = adapter.cooldown?.epoch() ?? countdownEpoch;
      if (readDraft().trim() !== read().userKeyword) {
        updateSearch({ isLoadingMore: false, cooldownRemaining: activeCooldown }, !read().hasMore && read().results.length > 0 ? { status: "没有更多了", alert: null } : { alert: null }); return;
      }
      const page = { page: nextPage, responseLength: videos.length, cooldownRemaining: activeCooldown };
      const count = read().results.length;
      if (appendPage) appendPage(videos, page); else appendResults(videos, undefined, page);
      if (count < 100 && read().requestVersion === version && read().page === nextPage) {
        savePage(nextPage, read().results.slice(count), saveResult);
      }
    } catch (error) {
      const restricted = searchRestrictionSeconds(error);
      const effective = restricted !== null ? (adapter.cooldown?.restrict(restricted) ?? restricted) : null;
      if (version !== read().requestVersion) return;
      if (!read().hasMore && read().results.length > 0) {
        updateSearch({ isLoadingMore: false }, { status: "没有更多了" }); return;
      }
      if (effective !== null) {
        countdownEpoch = adapter.cooldown?.epoch() ?? countdownEpoch;
      }
      const status = effective !== null ? searchRestrictionMessage(effective) : LOAD_MORE_FAILURE_MESSAGE;
      adapter.report("warn", "search pagination failed:", error);
      updateSearch({ isLoadingMore: false, loadMoreFailed: true, ...(effective !== null ? { cooldownRemaining: effective } : {}) }, { status, alert: status });
    }
  }
  function tickCooldown(): void {
    const state = read();
    if (state.cooldownRemaining <= 0) return;
    const next = adapter.cooldown
      ? adapter.cooldown.tick(countdownEpoch, state.cooldownRemaining)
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
    const state = read();
    const current = state.cooldownRemaining;
    const shared = adapter.cooldown?.remaining() ?? 0;
    if (adapter.cooldown?.hasClock && shared === 0) {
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
    const epochChanged = adapter.cooldown !== undefined && adapter.cooldown.epoch() !== countdownEpoch && shared > 0;
    const remaining = epochChanged || current <= 0 ? shared : current;
    if (remaining <= 0) return false;
    if (epochChanged || current <= 0) countdownEpoch = adapter.cooldown?.epoch() ?? countdownEpoch;
    const message = searchRestrictionMessage(remaining);
    updateSearch(epochChanged || current <= 0 ? { cooldownRemaining: remaining } : {}, { status: message, alert: message });
    return true;
  }

  function syncSharedCooldown(): void {
    if (!adapter.cooldown) return;
    const state = read();
    const shared = adapter.cooldown.remaining();
    if (adapter.cooldown.hasClock && shared === 0) {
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
    if (shared > 0 && (state.cooldownRemaining <= 0 || adapter.cooldown.epoch() !== countdownEpoch)) {
      countdownEpoch = adapter.cooldown.epoch();
      const previousNotice = state.cooldownRemaining > 0 ? searchRestrictionMessage(state.cooldownRemaining) : null;
      const nextNotice = searchRestrictionMessage(shared);
      updateSearch({ cooldownRemaining: shared }, {
        ...(previousNotice && state.view.status === previousNotice ? { status: nextNotice } : {}),
        ...(previousNotice && state.view.alert === previousNotice ? { alert: nextNotice } : {}),
      });
    }
  }

  function resetForBv(): number {
    const version = read().requestVersion + 1;
    updateSearch({ userKeyword: "", requestKeyword: "", order: null, rerank: true, page: 0, hasMore: false, isLoadingMore: false, searchBusy: false, requestVersion: version, results: [], restoredAt: null, loadMoreFailed: false, ...closedHistory }, { rowsVersion: rows(), alert: null });
    return version;
  }
  function updateMetadata(index: number, version: number, metadata: Pick<CommandContract.AudioResponse, "title" | "uploader" | "thumbnailUrl" | "durationSeconds">): void {
    const state = read();
    if (version !== state.requestVersion || !state.results[index]) return;
    updateSearch({ results: state.results.map((video, current) => current === index ? { ...video, ...metadata } : video) });
  }
  function playbackButtonBusy(busy: boolean): void { updateSearch({ playbackBusy: busy }, { buttonDisabled: busy, buttonSource: "playback" }); }
  function recognizeBv(bvid: string): void { updateSearch({}, { status: `已识别 BV 号：${bvid}` }); }
  function refreshResults(): void { updateSearch({}, { rowsVersion: rows() }); }
  function refreshDivision(): void { updateSearch({}, { musicVersion: (read().view.musicVersion ?? 0) + 1 }); }
  function refreshSort(): void { updateSearch({}, { sortVersion: (read().view.sortVersion ?? 0) + 1 }); }
  function chooseDivision(tids: number): void { updateSearch({ tids, loadMoreFailed: false }, { musicVersion: (read().view.musicVersion ?? 0) + 1, alert: null }); }
  function chooseSort(sortMode: string): void { updateSearch({ sortMode: read().sortMode === sortMode ? "all" : sortMode, loadMoreFailed: false }, { sortVersion: (read().view.sortVersion ?? 0) + 1, alert: null }); }
  return { appendResults, chooseDivision, chooseSort, closeHistory, loadMoreSearchResults: loadNextPage, moveHistory, recognizeBv, refreshDivision, refreshResults, refreshSort, resetForBv, restoreResult, runSearch: searchNow, setHistory, setPlaybackBusy: playbackButtonBusy, showHistory, showRestrictionNotice, syncSharedCooldown, tickCooldown, updateMetadata };
}

export { DEFAULT_MUSIC_TIDS, createSearchActions, initialSearchState, matchingSearchHistory, searchRestrictionMessage, searchRestrictionSeconds };
export type { SearchCooldownPort, SearchSnapshot, SearchPageCommit };
