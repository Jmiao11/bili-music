import { offerUndo } from "../playback/playback-notice.ts";
import { readSearchDraft, writeSearchDraft } from "../../platform/draft-ports.ts";
import type { SearchPageCommit } from "./search-state.ts";
import { matchingSearchHistory } from "./search-state.ts";
import type { PageCallbacks } from "../../app/root-controls.ts";
import { LAST_SEARCH_KEY, LOAD_MORE_THRESHOLD_PX } from "../../shared/controller-runtime.ts";
import { searchResults } from "../../platform/main-window-refs.ts";
import { invoke } from "../../platform/runtime-api.ts";
import { accountMid } from "../account/account-state.ts";
import { getApplicationStore } from "../home/home.ts";
import { renderSearchSnapshot } from "./search-view.ts";
import { appendSearchResults, updateQueueUi } from "../playback/playback-core.ts";
let searchMounted = false;
let scrollSample = { top: 0, width: 0, height: 0 };
let resizeTrackingStarted = false;
let searchStorage = Promise.resolve();
let lastSidebarSearch = -Infinity;
let searchCooldownTimer: number | null = null;

function stopCooldownTimer(): void {
  if (searchCooldownTimer === null) return;
  window.clearInterval(searchCooldownTimer);
  searchCooldownTimer = null;
}

function syncCooldownTimer(remaining: number): void {
  if (remaining <= 0) { stopCooldownTimer(); return; }
  if (searchCooldownTimer !== null) return;
  searchCooldownTimer = window.setInterval(() => {
    getSearchActions().tickCooldown();
    if (getSearchSnapshot().cooldownRemaining <= 0) stopCooldownTimer();
  }, 1000);
}

function readLastSearchKeyword(): string {
  try {
    const value = localStorage.getItem(LAST_SEARCH_KEY);
    return typeof value === "string" ? value.trim().slice(0, 100) : "";
  } catch {
    return "";
  }
}

function saveLastSearchKeyword(keyword: string): void {
  try {
    localStorage.setItem(LAST_SEARCH_KEY, keyword);
  } catch (error) {
    console.warn("last search keyword save failed:", error);
  }
}

function getSearchActions() {
  const store = getApplicationStore();
  if (!searchMounted) {
    searchMounted = true;
    let previous: ReturnType<typeof getSearchSnapshot> | null = null;
    const render = (state: ReturnType<typeof store.getState>) => {
      syncCooldownTimer(state.search.cooldownRemaining);
      const rendered = renderSearchSnapshot(state.search, previous, { renderRows: () => {} });
      previous = state.search;
      if (rendered) {
        if (state.settings.session.currentView === "search") syncSearchScroll();
        updateQueueUi();
      }
    };
    store.subscribe(render);
    render(store.getState());
  }
  return store.actions.search;
}
function getSearchSnapshot() { return getApplicationStore().getState().search; }
function renderSearchResults(): void { getSearchActions().refreshResults(); }
function updateMusicTabs(): void { getSearchActions().refreshDivision(); }
function setSearchDivision(tids: number): void { getSearchActions().chooseDivision(tids); }
function setSearchSort(sortMode: string): void { getSearchActions().chooseSort(sortMode); }
function resetSearchForBv(): number { return getSearchActions().resetForBv(); }
function setSearchPlaybackBusy(busy: boolean): void { getSearchActions().setPlaybackBusy(busy); }
function recognizeSearchBv(bvid: string): void { getSearchActions().recognizeBv(bvid); }
function fillSearchMetadata(index: number, version: number, metadata: Pick<CommandContract.AudioResponse, "title" | "uploader" | "thumbnailUrl" | "durationSeconds">): void {
  getSearchActions().updateMetadata(index, version, metadata);
}
function appendSearchDisplay(videos: readonly CommandContract.SearchVideo[], beforeCommit: (unique: ReturnType<typeof getSearchSnapshot>["results"]) => void, page?: SearchPageCommit) {
  return getSearchActions().appendResults(videos, beforeCommit, page);
}
function runSearch({ userKeyword = readSearchDraft().trim(), recordHistory = false, account = false }: { userKeyword?: string; recordHistory?: boolean; account?: boolean } = {}): Promise<void> {
  const loggedIn = Boolean(accountMid(getApplicationStore().getState().account));
  return getSearchActions().runSearch({ userKeyword, recordHistory, loggedIn, account: account && loggedIn, saveKeyword: saveLastSearchKeyword, saveResult: persistSearchPage });
}
function loadMoreSearchResults(): Promise<void> {
  return getSearchActions().loadMoreSearchResults(() => readSearchDraft(), (videos, page) => appendSearchResults(videos, page), persistSearchPage);
}

function retryLoadMoreSearchResults(): void {
  const actions = getSearchActions();
  actions.syncSharedCooldown();
  const state = getSearchSnapshot();
  if (!state.loadMoreFailed || state.cooldownRemaining > 0) return;
  void actions.loadMoreSearchResults(() => readSearchDraft(), (videos, page) => appendSearchResults(videos, page), persistSearchPage, { retry: true });
}

function persistHistoryChange(operation: () => Promise<CommandContract.SearchStateHistoryItem[]>): Promise<void> {
  const next = searchStorage.then(async () => {
    const history = await operation();
    if (Array.isArray(history) && history.every(item => typeof item?.keyword === "string" && typeof item.searchedAt === "number")) {
      getSearchActions().setHistory(history);
    }
  });
  searchStorage = next.catch(error => console.warn("search state write failed:", error));
  return next;
}

function persistSearchPage(page: CommandContract.SearchStatePage): void {
  void persistHistoryChange(() => invoke("write_search_state", { page }));
}

function initializeSearchState(): Promise<void> {
  const originalDraft = readSearchDraft();
  searchStorage = invoke("get_search_state").then(saved => {
    if (!Array.isArray(saved?.history)) return;
    const actions = getSearchActions();
    actions.setHistory(saved.history);
    if (saved.lastResult && getSearchSnapshot().requestVersion === 0 && readSearchDraft() === originalDraft) {
      writeSearchDraft(saved.lastResult.keyword);
      actions.restoreResult(saved.lastResult);
    }
  }).catch(error => console.warn("search state read failed:", error));
  return searchStorage;
}

function showSearchHistory(): void {
  getSearchActions().showHistory(readSearchDraft());
}

function closeSearchHistory(): void {
  getSearchActions().closeHistory();
}

function closeSearchHistoryFromOutside(target: EventTarget | null): void {
  if (!(target instanceof Element) || !target.closest("#search-form")) closeSearchHistory();
}

function selectSearchHistory(keyword: string): void {
  writeSearchDraft(keyword);
  void runSearch({ userKeyword: keyword, recordHistory: true });
}

function deleteSearchHistory(keyword: string): void {
  void persistHistoryChange(() => invoke("delete_search_state_history", { keyword }));
}

/** 清空后可以撤销。设置里的清空还会清掉另一份记录，由 restoreOthers 一起放回。 */
async function clearSavedSearchHistory(restoreOthers?: () => Promise<unknown>): Promise<void> {
  const items = getSearchSnapshot().history.map(item => ({ ...item }));
  await persistHistoryChange(() => invoke("clear_search_state_history"));
  if (!items.length && !restoreOthers) return;
  offerUndo("已清空搜索历史", async () => {
    await persistHistoryChange(() => invoke("restore_search_state_history", { items }));
    await restoreOthers?.();
  });
}

function refreshSearchFromSidebar(): void {
  const now = performance.now();
  const state = getSearchSnapshot();
  if (state.searchBusy || now - lastSidebarSearch < 3000) return;
  lastSidebarSearch = now;
  if (getSearchActions().showRestrictionNotice()) return;
  searchResults.scrollTop = 0;
  syncSearchScroll();
  void runSearch();
}

function syncSearchScroll(): void {
  scrollSample = { top: searchResults.scrollTop, width: searchResults.clientWidth, height: searchResults.clientHeight };
}

function enterSearchView(): void {
  getSearchActions().syncSharedCooldown();
  syncSearchScroll();
  if (!resizeTrackingStarted) {
    resizeTrackingStarted = true;
    window.addEventListener("resize", syncSearchScroll);
    const freeze = getSearchActions().freezePageOrder;
    for (const type of ["pointerdown", "focusin", "keydown", "wheel", "touchstart", "click"]) {
      searchResults.addEventListener(type, freeze, { capture: true, passive: true });
    }
    document.addEventListener("click", event => closeSearchHistoryFromOutside(event.target));
  }
}

function onSearchScroll(): void {
  const state = getApplicationStore().getState();
  if (state.settings.session.currentView !== "search" || state.search.loadMoreFailed) return;
  if (searchResults.scrollTop !== scrollSample.top) getSearchActions().freezePageOrder();
  const previous = scrollSample;
  syncSearchScroll();
  const { top, width, height } = scrollSample;
  if (top > previous.top && width === previous.width && height === previous.height &&
      searchResults.scrollHeight - top - height <= LOAD_MORE_THRESHOLD_PX) {
    void loadMoreSearchResults();
  }
}

function onSearchFilterKey(event: KeyboardEvent, callbacks: Pick<PageCallbacks, "division" | "sort">): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement)) return;
  const group = event.target.closest("#view-search .search-tab-group");
  if (!group) return;
  const tabs = [...group.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
  const index = tabs.findIndex(tab => tab === event.target);
  if (index < 0) return;
  let next: number;
  switch (event.key) {
    case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
    case "ArrowRight": next = (index + 1) % tabs.length; break;
    case "Home": next = 0; break;
    case "End": next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  const tab = tabs[next];
  tab.focus();
  if (tab.dataset.tids !== undefined) callbacks.division(tab.dataset.tids);
  else if (tab.dataset.sortMode !== undefined) callbacks.sort(tab.dataset.sortMode);
}

function onSearchHistoryKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || !(event.target instanceof HTMLElement) || event.target.id !== "search-keyword") return false;
  const state = getSearchSnapshot();
  const matches = matchingSearchHistory(state);
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length) {
    event.preventDefault();
    getSearchActions().moveHistory(event.key === "ArrowDown" ? 1 : -1);
    document.querySelector("#search-history-list [aria-selected='true']")?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter" && state.historyOpen && matches[state.historyIndex]) {
    event.preventDefault();
    selectSearchHistory(matches[state.historyIndex].keyword);
  } else if (event.key === "Escape" && state.historyOpen) {
    event.preventDefault();
    closeSearchHistory();
  } else return false;
  return true;
}

export { appendSearchDisplay, clearSavedSearchHistory, closeSearchHistory, closeSearchHistoryFromOutside, deleteSearchHistory, enterSearchView, fillSearchMetadata, getSearchSnapshot, initializeSearchState, loadMoreSearchResults, onSearchFilterKey, onSearchHistoryKey, onSearchScroll, readLastSearchKeyword, recognizeSearchBv, refreshSearchFromSidebar, renderSearchResults, resetSearchForBv, retryLoadMoreSearchResults, runSearch, selectSearchHistory, setSearchDivision, setSearchPlaybackBusy, setSearchSort, showSearchHistory, updateMusicTabs };
