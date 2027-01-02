import { installQueueDrawerPlayback } from "../features/playback/queue-drawer.ts";
import { readTrackContextMenu } from "../features/tracks/track-context-menu.ts";
import { accountMid, accountIdentity } from "../features/account/account-state.ts";
import { initializeAccountOnStartup, installAccountController } from "../features/account/account-controller.ts";
import { clearPlaybackQueue, playListItem, queueVideoNext, playQueueIndex, removeQueueEntries, removeQueueEntry } from "../features/playback/playback-core.ts";
import { installRecentController } from "../features/recent/recent-controller.ts";
import { captureIntroStartup, showStartupIntro } from "../features/home/intro-startup.ts";
import { focusLibraryFilter, installLibraryFilter } from "../features/tracks/root-lists.ts";
import { clearTrackSelection, installTrackSelection, readTrackSelection } from "../features/tracks/track-selection.ts";
import { readApplicationStore } from "../store/application-store.ts";
import {finishPagesTransition} from "../features/pages/pages-view.ts";
import { isAndroid, isMobile, isTouch } from "../platform/viewport.ts";
import { closeTopLayer, initializeMobileRoutes } from "./mobile-routes.ts";
import { installPageCallbacks, pageCallbacks } from "./root-controls.ts";
import { installSettingsCallbacks, installSyncCompletedCallback } from "../features/settings/root-settings.ts";
import { readHomeHintDraft, readSearchDraft, writeSearchDraft } from "../platform/draft-ports.ts";
import { installPlaybackCallbacks, playbackCallbacks } from "../features/playback/root-playback.ts";
import { DEFAULT_MUSIC_TIDS } from "../features/search/search-state.ts";
import { invoke } from "../platform/runtime-api.ts";
import { windowReady } from "./main-window-ready.ts";
import { headerCallbacks, headerShortcut, initializeDiscoveryHeader } from "./header-discovery.ts";
import { installHeaderDiscovery } from "./header-discovery-port.ts";
import { audio, closeLibraryModalButton, homeFeedRefs, homeHintApply, installChannelPreviewWatcher, installHomeRankingRetry, libraryModal, pagesModal, pagesModalClose, pagesModalRestoreAll, refreshRankingButton, searchResults } from "../platform/main-window-refs.ts";
import { clearPlaybackNotice, initPlaybackNotice, runUndo } from "../features/playback/playback-notice.ts";
import { isBvId } from "../shared/track-utils.ts";
import { initPlaybackDiagnostics } from "../features/playback/playback-diagnostics.ts";
import { initializeRootLists, playFavoritesAll, playHomeTrack, playPlaylistAll, playRecentAll } from "../features/tracks/track-list-ui.ts";
import { checkForUpdate, openUpdateDownload, getApplicationStore, getHomeSnapshot, loadHomeRanking, loadRecommendationHome, loadRecommendations, refreshAiKeyState, setHomeHint } from "../features/home/home.ts";
import { keepFocusInPagesModal } from "../features/pages/pages-view.ts";
import { finishLibraryModalTransition, keepFocusInLibraryModal } from "../features/library/library-view.ts";
import { cancelLibraryFilterDrag, choosePlaylistAndAdd, choosePlaylistAndAddBatch, choosePlaylistAndAddCollection, closeLibraryModal, copySelectedPlaylistSource, createPlaylist, deleteSelectedPlaylist, importFavoritePlaylist, loadLibrary, openPurgeUnavailableTracksModal, openSelectedPlaylistSource, renameSelectedPlaylist, toggleFavorite, toggleFavoriteCollection } from "../features/library/library-ui.ts";
import { changeDisabledPages, closePagesModal, getPagesSnapshot, openCurrentPagesModal } from "../features/pages/video-pages.ts";
import { clearSavedSearchHistory, closeSearchHistory, closeSearchHistoryFromOutside, deleteSearchHistory, enterSearchView, getSearchSnapshot, initializeSearchState, onSearchFilterKey, onSearchHistoryKey, onSearchScroll, readLastSearchKeyword, scrollSearchToTop, retryLoadMoreSearchResults, runSearch, selectSearchHistory, setSearchDivision, setSearchSort, showSearchHistory, updateMusicTabs } from "../features/search/search.ts";
import { moveQueueEntry, advancePageWithinCurrentBv, analyzeCurrentTrackAtThreshold, clearPendingResume, currentPlayableTrack, currentVideoPage, emitCurrentTrackChanged, ensurePlaybackStateSaved, getQueueSnapshot, getRequestSnapshot, getSessionSnapshot, handleAudioRecoveryError, initPastedBvPages, initPlaybackAudioIdentity, initPlaybackModes, initPlaybackPersistenceAndCache, initPlaybackRecord, initPlaybackResume, initPlaybackSearch, playNext, restorePlaybackState, savePlaybackState, savePlaybackStateOnUnload, updateQueueUi } from "../features/playback/playback-core.ts";
import { getPlaybackCommands, isLoudnessEnabled, openSettings, setActiveView } from "../features/settings/appearance.ts";
const startupIntro = captureIntroStartup();
initializeRootLists();
installAccountController();
{
  const store = readApplicationStore();
  const actions = store.actions.interactions;
  let visible = "", player = "", identity = "", track = "";
  store.subscribe(({ playbackDisplay: display, account, interactions }) => {
    if (account.loggingOut) return;
    if (track !== display.currentTrack.bvid) {
      // 弹窗可能是从列表里为别的歌打开的，自动切歌时不能关掉它。
      if (interactions.dialog?.bvid === track) actions.closeDialog();
      track = display.currentTrack.bvid;
    }
    const current = display.presentation.immersiveOpen ? display.currentTrack.bvid : "";
    const menu = readTrackContextMenu()?.payload;
    const bar = menu?.kind === "player" ? display.renderedTrack.actionTrack?.bvid ?? "" : "";
    const next = accountIdentity(account) + "/" + account.generation;
    const changed = next !== identity;
    if (!changed && visible === current && player === bar) return;
    const refresh = changed || visible !== current;
    const refreshBar = changed || bar !== player;
    identity = next;
    visible = current;
    player = bar;
    if (refresh && current) {
      actions.comments(current, interactions.open);
      void actions.inspect(current);
    } else if (!current && interactions.open) actions.comments(interactions.bvid, false);
    if (bar && refreshBar) void actions.inspect(bar);
    if (changed && menu?.kind === "row" && !menu.collection) void actions.inspect(menu.bvid);
  });
}
installRecentController(readApplicationStore(), window);
installLibraryFilter(readApplicationStore(), cancelLibraryFilterDrag);
installTrackSelection(readApplicationStore());
initPlaybackDiagnostics();
initPlaybackNotice();

initPlaybackSearch();

searchResults.addEventListener("scroll", onSearchScroll);

initPastedBvPages();

installPlaybackCallbacks({
  pages: () => openCurrentPagesModal(),
  undo: () => void runUndo(),
  skip: () => { if (playNext({ skipGroup: true })) { clearPendingResume(); clearPlaybackNotice(); } },
  previous: () => { getPlaybackCommands().previous(); }, next: () => { getPlaybackCommands().next(); },
});
initPlaybackResume();

audio.addEventListener("ended", (event) => {
  const belongsToCurrentAudio =
    getRequestSnapshot().activeAudioVersion === getRequestSnapshot().requestVersion &&
    getRequestSnapshot().activeAudioUrl === audio.currentSrc &&
    event.timeStamp >= getRequestSnapshot().audioActivatedAt;
  if (belongsToCurrentAudio && audio.ended) {
    const bvid = currentPlayableTrack()?.bvid;
    const cid = currentVideoPage()?.cid ?? getSessionSnapshot().currentPages[0]?.cid;
    const audioUrl = getRequestSnapshot().activeAudioUrl;
    const { audioId, measuredLufs } = readApplicationStore().getState().playbackDisplay.audioQuality;
    if (!advancePageWithinCurrentBv({ automatic: true })) {
      playNext({ automatic: true });
    }
    if (measuredLufs === undefined && bvid && cid && isLoudnessEnabled()) {
      invoke("analyze_track_loudness", { phase: "ended", audioUrl, key: `${bvid}:${cid}`, ...(audioId !== null ? { audioId } : {}) }).catch((error) => {
        console.warn("analyze_track_loudness failed:", error);
      });
    }
  }
});

initPlaybackPersistenceAndCache();

audio.addEventListener("timeupdate", analyzeCurrentTrackAtThreshold);

initPlaybackRecord();

audio.addEventListener("pause", () => {
  savePlaybackState();
});
initPlaybackAudioIdentity();

audio.addEventListener("error", handleAudioRecoveryError);
for (const eventName of ["play", "pause", "ended", "error", "stalled", "waiting"]) {
  audio.addEventListener(eventName, () => {
    const error = eventName === "error"
      ? ` code=${audio.error?.code ?? "none"} message=${audio.error?.message ?? ""}`
      : "";
    window.recordPlaybackDiag("audio-event", `${eventName}${error}`);
  });
}
document.addEventListener("visibilitychange", () => {
  window.recordPlaybackDiag("visibilitychange", `hidden=${document.hidden}`);
});
window.addEventListener("beforeunload", savePlaybackStateOnUnload);

installQueueDrawerPlayback(index => {
  const state = readApplicationStore().getState();
  if (index === state.playbackQueue.currentIndex) {
    if (state.playbackDisplay.sessionState === "paused" || state.playbackSession.pendingResume) playbackCallbacks.toggle();
    return;
  }
  playQueueIndex(index);
}, removeQueueEntry, clearPlaybackQueue, moveQueueEntry, removeQueueEntries, {
  toggleFavorite: track => toggleFavorite(track),
  toggleFavoriteCollection,
  addToPlaylist: track => choosePlaylistAndAdd(track),
  addCollectionToPlaylist: choosePlaylistAndAddCollection,
  addBatchToPlaylist: choosePlaylistAndAddBatch,
});
initPlaybackModes();

installPlaybackCallbacks({ favorite: track => { if (track) void toggleFavorite(track); }, addPlaylistImmersive: track => { if (track) choosePlaylistAndAdd(track); } });




refreshRankingButton?.addEventListener("click", () => {
  const current = getHomeSnapshot();
  if (current.aiHasKey === null || current.cooling) return;
  void loadHomeRanking({ forceRefresh: true }).finally(() => {
    const { discovery } = getApplicationStore().actions;
    const { channel, channels } = getHomeSnapshot();
    // 频道尚未打开过时不随首页刷新发起搜索。
    if (channels[channel].fetchedAt) void discovery.load("refresh");
  });
});
function openDiscoverSearch(keyword: string, tids = DEFAULT_MUSIC_TIDS): void {
  const draft = keyword.trim();
  if (!draft) return;
  setActiveView("search");
  writeSearchDraft(draft);
  setSearchDivision(tids);
  void runSearch({ userKeyword: draft, recordHistory: true });
}

function searchAfterFilterChange(): void {
  const { header } = getApplicationStore().getState();
  // 手机只在主动筛选时提交可见草稿。此前完整搜索的关键词仍供原列表翻页。
  if (isMobile() && header.ready) writeSearchDraft(header.query);
  void runSearch();
}

let folderScroll = 0;
let folderTrigger: HTMLElement | null = null;
function browseFolders(): void {
  const store = getApplicationStore();
  const state = store.getState();
  if (!accountMid(state.account)) { importFavoritePlaylist(); return; }
  if (state.settings.session.currentView !== "playlists" || state.settings.session.panelOpen || state.collection.active) setActiveView("playlists");
  const viewport = document.getElementById("view-playlists");
  if (!state.library.view.biliFavoritesOpen) {
    folderTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    folderScroll = state.library.view.playlistDetail ? 0 : viewport?.scrollTop ?? 0;
  }
  void store.actions.library.browseFolders();
  viewport?.scrollTo?.({ top: 0 });
  document.getElementById("bili-favorites-back")?.focus({ preventScroll: true });
}

function closeFolders(): void {
  getApplicationStore().actions.library.closeFolders();
  document.getElementById("view-playlists")?.scrollTo?.({ top: folderScroll });
  (folderTrigger?.isConnected ? folderTrigger : document.getElementById("import-playlist-button"))?.focus({ preventScroll: true });
  folderTrigger = null;
}

let discoveryScroll = 0;
let discoveryQueueVersion = 0;
function restoreDiscoveryFocus(button: HTMLButtonElement | null, top: number) {
  homeFeedRefs.viewport?.scrollTo?.({ top, behavior: "instant" });
  button?.focus({ preventScroll: true });
}

installPageCallbacks({
  retryFeed: source => { void getApplicationStore().actions.retryHomeSection(source); },
  openFeed: source => {
    const store = getApplicationStore();
    const previous = store.getState().home.view.section;
    if (source) {
      stopChannelObserver();
      discoveryScroll = homeFeedRefs.viewport?.scrollTop ?? 0;
    }
    store.actions.openHomeSection(source);
    if (source) restoreDiscoveryFocus(homeFeedRefs.back, 0);
    else {
      if (previous) restoreDiscoveryFocus(homeFeedRefs.open[previous], discoveryScroll);
      scheduleVisibleChannel();
    }
  },
  playFeed: (source, index = 0) => playHomeTrack(source, index),
  selectChannel: id => { void getApplicationStore().actions.discovery.select(id); },
  loadChannel: mode => { void getApplicationStore().actions.discovery.load(mode); },
  channelDetail: open => {
    if (open) {
      stopChannelObserver();
      discoveryScroll = homeFeedRefs.viewport?.scrollTop ?? 0;
    }
    const { discovery } = getApplicationStore().actions;
    discovery.detail(open);
    restoreDiscoveryFocus(open ? homeFeedRefs.back : homeFeedRefs.channel, open ? 0 : discoveryScroll);
    if (open) void discovery.load();
    else scheduleVisibleChannel();
  },
  sortChannel: order => getApplicationStore().actions.discovery.sort(order),
  channelBatch: (offset, more) => { void getApplicationStore().actions.discovery.batch(offset, more); },
  recommendationBatch: offset => getApplicationStore().actions.discovery.recommend(offset),
  nextSpotlight: bvid => getApplicationStore().actions.discovery.spotlight(bvid),
  togglePlay: () => { void getPlaybackCommands().togglePlayPause(); },
  playDiscovery: (tracks, index, shuffle, selection) => {
    if (!tracks.length) return;
    if (shuffle) {
      playbackCallbacks.shuffle(true);
      index = Math.floor(Math.random() * tracks.length);
    }
    // 同首同索引也可能来自换批后的新列表，只有完整顺序一致才复用播放来源。
    const playback = getQueueSnapshot();
    const sameList = playback.queueSource.startsWith("discovery:") && playback.queue.length === tracks.length
      && tracks.every((track, i) => track.bvid === playback.queue[i].bvid);
    const source = sameList ? playback.queueSource : "discovery:" + ++discoveryQueueVersion;
    playListItem(source, tracks, index, selection);
  },
  queueNext: queueVideoNext,
  addToPlaylist: choosePlaylistAndAdd,
  discoverSearch: openDiscoverSearch,
  favoriteTrack: track => { void toggleFavorite(track); },
  shareTrack: bvid => {
    if (!isBvId(bvid)) return;
    const report = getApplicationStore().actions.playbackMessages.setStatus;
    if (!navigator.clipboard?.writeText) { report("剪贴板不可用"); return; }
    void navigator.clipboard.writeText(`https://www.bilibili.com/video/${bvid}`).then(
      () => report("已复制 B 站视频链接"), () => report("复制链接失败"),
    );
  },
  openVideo: bvid => {
    if (isBvId(bvid)) void invoke("open_bilibili_video", { bvId: bvid }).catch(() => getApplicationStore().actions.playbackMessages.setStatus("无法打开 B 站视频"));
  },
  openRecent: () => setActiveView("recent"),
  openFavorites: () => setActiveView("favorites"),
  openPlaylists: () => { getApplicationStore().actions.library.closeFolders(); getApplicationStore().actions.library.showPlaylistOverview(); setActiveView("playlists"); },
  playRecent: index => playListItem("recent", getApplicationStore().getState().recent.items, index),
  playFavorites: (shuffle = false) => playFavoritesAll(getApplicationStore().getState(), shuffle),
  playPlaylist: (shuffle = false) => playPlaylistAll(getApplicationStore().getState(), shuffle),
  playRecentAll: (shuffle = false) => playRecentAll(getApplicationStore().getState(), shuffle),
  update: () => { void openUpdateDownload(); },
  updateStep: step => {
    const { updateInstall, openUpdatePage } = getApplicationStore().actions;
    if (step === "page") { updateInstall.close(); void openUpdatePage(); }
    else if (step === "install") void updateInstall.install(ensurePlaybackStateSaved);
    else void updateInstall[step]();
  },
  browseFolders, closeFolders, importPlaylist: browseFolders,
  reloadFolders: () => { void getApplicationStore().actions.library.browseFolders(); },
  importFolder: folder => getApplicationStore().actions.library.showImport(folder),
  createLinked: folder => { void getApplicationStore().actions.library.createLinked(folder); },
  refreshLink: () => {
    const store = getApplicationStore();
    void store.actions.library.refreshLink(store.getState().library.selectedPlaylistId, true);
  },
  unlink: id => getApplicationStore().actions.library.showUnlink(id),
  createPlaylist, renamePlaylist: renameSelectedPlaylist, deletePlaylist: deleteSelectedPlaylist, copyPlaylistSource: copySelectedPlaylistSource, openPlaylistSource: openSelectedPlaylistSource,
  hint: () => {
  if (getHomeSnapshot().view.section !== "ai" || !getHomeSnapshot().aiHasKey) return;
  setHomeHint(readHomeHintDraft());
  loadRecommendations({ forceRefresh: true });
  },
  hintKey: event => {
  if (event.key !== "Enter") {
    return;
  }
  event.preventDefault();
  homeHintApply?.click();
  },
  setup: () => {
  openSettings("ai");
  },
});
installPageCallbacks({
  showSearchHistory, closeSearchHistory: closeSearchHistoryFromOutside, deleteSearchHistory,
  selectSearchHistory: keyword => {
    headerCallbacks.setMobileDraft(keyword);
    selectSearchHistory(keyword);
  },
  clearSearchHistory: () => { void clearSavedSearchHistory(); },
  scrollSearchToTop,
  retrySearch: retryLoadMoreSearchResults,
  division: value => {
    const tids = Number(value) || DEFAULT_MUSIC_TIDS;
    if (getSearchSnapshot().tids === tids) return;
    setSearchDivision(tids);
    searchAfterFilterChange();
  },
  sort: mode => {
    if (getSearchSnapshot().sortMode === mode) return;
    setSearchSort(mode);
    searchAfterFilterChange();
  },
  searchWithAccount: () => { void runSearch({ account: true, userKeyword: getSearchSnapshot().userKeyword }); },
});
installHomeRankingRetry(() => {
  if (getHomeSnapshot().error) {
    void getApplicationStore().actions.retryHomeSection("ranking");
  }
});
closeLibraryModalButton?.addEventListener("click", closeLibraryModal);
installSettingsCallbacks({purge:openPurgeUnavailableTracksModal});
libraryModal?.addEventListener("click", (event) => {
  if (event.target === libraryModal) {
    closeLibraryModal();
  }
});
libraryModal?.addEventListener("transitionend", (event) => {
  finishLibraryModalTransition(event);
});
pagesModalClose?.addEventListener("click", closePagesModal);
pagesModalRestoreAll?.addEventListener("click", (event) => {
  event.stopPropagation();
  const context = getPagesSnapshot().modal;
  if (context) void changeDisabledPages(context.video.bvid, null);
});
pagesModal?.addEventListener("click", (event) => {
  if (event.target === pagesModal) {
    closePagesModal();
  }
});
pagesModal?.addEventListener("keydown", keepFocusInPagesModal);
pagesModal?.addEventListener("transitionend", (event) => {
  if (event.target === pagesModal && !pagesModal.classList.contains("is-open")) {
    finishPagesTransition();
  }
});
function setPointerFocus(pointer: boolean): void {
  document.documentElement.toggleAttribute("data-pointer-focus", pointer);
}
let watchingPointerFocus = false;
window.addEventListener("keydown", (event) => {
  setPointerFocus(false);
  // Chromium can carry keyboard focus visibility through a click on the focused card.
  if (!watchingPointerFocus) {
    watchingPointerFocus = true;
    window.addEventListener("pointerdown", () => setPointerFocus(true), { capture: true, passive: true });
  }
  if (headerShortcut(event)) return;
  keepFocusInLibraryModal(event);
  if (focusLibraryFilter(event)) return;
  if (onSearchHistoryKey(event)) return;
  onSearchFilterKey(event, pageCallbacks);
  if (event.key === "Escape") {
    // 播放页上的返回先处理可见层，不能被底下的列表选中项吃掉。
    if (isTouch() && getApplicationStore().getState().playbackDisplay.presentation.immersiveOpen) {
      // 下拉菜单由 Reka 处理 Escape，系统返回已被 DsSelect 转成一次 Escape。
      if (document.querySelector(".ds-listbox")) return;
      if (!event.defaultPrevented && closeTopLayer()) event.preventDefault();
      return;
    }
    if (pagesModal?.classList.contains("is-open")) {
      event.preventDefault();
      closePagesModal();
    } else if (libraryModal?.classList.contains("is-open")) {
      event.preventDefault();
      closeLibraryModal();
    } else if (getApplicationStore().getState().library.view.biliFavoritesOpen && !getApplicationStore().getState().settings.session.panelOpen) {
      event.preventDefault();
      closeFolders();
    } else if (readTrackSelection().keys.size) {
      event.preventDefault();
      clearTrackSelection();
    }
  }
});

window.addEventListener("bilibili-music-viewchange", (event) => {
  getApplicationStore().actions.library.closeFolders();
  if (event.detail?.view === "home") {
    getApplicationStore().actions.openHomeSection(null);
    getApplicationStore().actions.discovery.detail(false);
    const homeRefresh = getHomeSnapshot().aiHasKey !== null ? loadRecommendationHome() : Promise.resolve();
    void Promise.all([windowReady, homeRefresh]).then(scheduleVisibleChannel);
  } else {
    stopChannelObserver();
  }
  if (["favorites", "playlists"].includes(event.detail?.view)) {
    // 安卓的资料变更、同步和播放日志合并都会刷新列表，切页不再重读整库。
    const store = getApplicationStore(), { library } = store.getState();
    if (!isAndroid() || library.view.rowsVersion === null || library.loadError) loadLibrary();
  }
  if (event.detail?.view === "search") enterSearchView();
  else {
    getApplicationStore().actions.search.freezePageOrder();
    closeSearchHistory();
  }
});
window.addEventListener("ai-config-updated", refreshAiKeyState);

getApplicationStore();
void checkForUpdate();
const initialHome = getApplicationStore().actions.refreshAiKeyState(true);
installHeaderDiscovery(headerCallbacks);
const initialAccount = windowReady.then(() => {
  window.requestAnimationFrame(initializeDiscoveryHeader);
  return initializeAccountOnStartup();
});
let channelObserver: IntersectionObserver | null = null;
let channelObservationPending = false;
function stopChannelObserver(): void {
  channelObservationPending = false;
  channelObserver?.disconnect();
  channelObserver = null;
}
installChannelPreviewWatcher(node => {
  if (!channelObservationPending) return;
  if (!node) {
    channelObserver?.disconnect();
    channelObserver = null;
    return;
  }
  scheduleVisibleChannel();
});
function loadVisibleChannel() {
  stopChannelObserver();
  const store = getApplicationStore();
  const { home, settings } = store.getState();
  if (home.aiHasKey !== null && settings.session.currentView === "home" && !home.view.section) {
    void store.actions.discovery.load();
  }
}
function scheduleVisibleChannel(): void {
  stopChannelObserver();
  const store = getApplicationStore();
  const { home, settings } = store.getState();
  if (home.aiHasKey === null || settings.session.currentView !== "home" || home.view.section) return;
  const active = home.channels[home.channel];
  if (active.busy || (active.fetchedAt > 0 && window.Date.now() - active.fetchedAt < 600_000 && !active.error)) return;
  const target = homeFeedRefs.channelPreview;
  if (!target) return; // 探索区没停在频道上时不请求。
  if (typeof window.IntersectionObserver === "function") {
    channelObservationPending = true;
    channelObserver = new window.IntersectionObserver(entries => {
      if (!target.hidden && entries.some(entry => entry.isIntersecting)) loadVisibleChannel();
    }, { root: homeFeedRefs.viewport, rootMargin: "200px 0px" });
    channelObserver.observe(target);
    return;
  }
  loadVisibleChannel();
}
void Promise.all([initialHome,windowReady]).then(() => {
  if (getHomeSnapshot().aiHasKey !== null && getApplicationStore().getState().settings.session.currentView === "home") {
    void loadHomeRanking().finally(scheduleVisibleChannel);
  }
});
window.addEventListener("DOMContentLoaded", restorePlaybackState, { once: true });
const restoreKeyword = readLastSearchKeyword();
if (restoreKeyword && !readSearchDraft().trim()) {
  writeSearchDraft(restoreKeyword);
}
const initialLibrary = loadLibrary();
void Promise.all([initialAccount, initialLibrary]).then(async () => {
  const store = getApplicationStore();
  const { account } = store.getState();
  let identity = accountIdentity(account);
  store.subscribe(state => {
    const next = accountIdentity(state.account);
    if (next === identity) return;
    identity = next;
    if (next && state.library.view.playlistDetail) {
      queueMicrotask(() => {
        const current = store.getState();
        if (current.library.view.playlistDetail && next === accountIdentity(current.account))
          void store.actions.library.refreshLink(current.library.selectedPlaylistId, false);
      });
    }
  });
  if (account.loaded) await store.actions.library.refreshLinkedOnStartup();
});
installSyncCompletedCallback(() => {
  loadLibrary();
  const state = getApplicationStore().getState();
  if (state.settings.session.currentView === "recent") {
    void getApplicationStore().actions.recent.load(Date.now());
  }
});
updateMusicTabs();
updateQueueUi();
const initialSearch = Promise.resolve().then(() => initializeSearchState(headerCallbacks.restoreMobileDraft));
if (startupIntro) void Promise.all([windowReady, initialHome, initialLibrary, initialSearch, startupIntro.splash]).then(() => {
  window.requestAnimationFrame(() => showStartupIntro(readApplicationStore(), startupIntro));
});

function installSyncEvents(): void {
  const store = readApplicationStore();
  const { settings, recent } = store.actions;
  type SyncRegistration = { stopped: boolean; unlisten: (() => void)[] };
  let registration: SyncRegistration | null = null;
  let pendingRefresh = false, refreshQueued = false, refreshing = false;

  function refreshBlocked(): boolean {
    const { library, pages, settings } = store.getState();
    return library.session.open || pages.modal !== null || settings.session.panelOpen ||
      Object.values(library.drags).some(({ drag, saving }) => drag !== null || saving);
  }

  function scheduleRefresh(): void {
    if (!pendingRefresh || refreshQueued || refreshing || refreshBlocked()) return;
    refreshQueued = true;
    queueMicrotask(async () => {
      refreshQueued = false;
      if (!pendingRefresh || refreshBlocked()) return;
      pendingRefresh = false;
      refreshing = true;
      try {
        await Promise.all([
          loadLibrary(),
          recent.load(Date.now()),
        ]);
      } finally {
        refreshing = false;
        scheduleRefresh();
      }
    });
  }

  function subscribeSync(): void {
    if (!store.getState().settings.sync.configured) {
      pendingRefresh = false;
      if (registration) {
        registration.stopped = true;
        registration.unlisten.forEach(stop => stop());
        registration = null;
      }
      return;
    }
    if (registration) return;
    const current: SyncRegistration = { stopped: false, unlisten: [] };
    registration = current;
    const keep = async (listener: Promise<() => void>) => {
      const stop = await listener;
      if (current.stopped) stop();
      else current.unlisten.push(stop);
    };
    const events = window.__TAURI__.event;
    void Promise.all([
      keep(events.listen("sync-status-changed", ({ payload }) => {
        if (current.stopped) return;
        settings.applySyncStatus(payload.view);
        if (payload.view.configured && payload.libraryUpdated) {
          pendingRefresh = true;
          scheduleRefresh();
        }
      })),
      keep(events.listen("sync-exit-notice", ({ payload }) => {
        if (!current.stopped) settings.setExitSyncing(payload.active);
      })),
    ]).then(async () => {
      if (current.stopped) return;
      const before = store.getState().settings.sync;
      const view = await invoke("get_sync_status").catch(() => null);
      if (view && !current.stopped && before === store.getState().settings.sync) settings.applySyncStatus(view);
    }, () => {
      current.stopped = true;
      current.unlisten.splice(0).forEach(stop => stop());
      console.warn("无法订阅云同步状态。");
    });
  }

  store.subscribe(() => {
    subscribeSync();
    scheduleRefresh();
  });
  const before = store.getState().settings.sync;
  void invoke("get_sync_status").then(view => {
    if (view?.configured && before === store.getState().settings.sync) settings.applySyncStatus(view);
  }, () => {});
}

queueMicrotask(installSyncEvents);
initializeMobileRoutes();
emitCurrentTrackChanged();

export {};
