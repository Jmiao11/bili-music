import { readApplicationStore } from "../store/application-store.ts";
import type { ApplicationSnapshot } from "../store/application-store.ts";
import { visibleHeaderTracks } from "../features/search/header-search-state.ts";
import type { PillEvent, SearchTab } from "../features/search/header-search-state.ts";
import { clearSavedSearchHistory } from "../features/search/search.ts";
import { playBvId, queueVideoNext } from "../features/playback/playback-core.ts";
import { getPlaybackCommands, openSettings } from "../features/settings/appearance.ts";
import { isMobile, isTouch } from "../platform/viewport.ts";
import { writeSearchDraft } from "../platform/draft-ports.ts";
import { isBvId } from "../shared/track-utils.ts";
import { pageCallbacks } from "./root-controls.ts";
import { toggleSidebarPanel } from "./sidebar.ts";
import { toggleMainWindowMaximize } from "./window-controls.ts";

const blocked = (state: ApplicationSnapshot) => state.playbackDisplay.presentation.immersiveOpen
  || state.library.session.open || state.pages.modal !== null;
type HeaderDraft = { input: HTMLInputElement; write(value: string): void };
let draft: HeaderDraft | null = null;
const panelInput = () => draft?.input;
const store = readApplicationStore;
const headerActions = () => store().actions.header;

function close(): void {
  headerActions().close();
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused.closest(".header-discover-search")) focused.blur();
}

function keywordSearch(): void {
  const query = store().getState().header.query.trim();
  if (!query) return;
  close();
  pageCallbacks.discoverSearch(query);
}

function playBv(): void {
  const bvid = store().getState().header.query.trim();
  if (!isBvId(bvid)) return;
  close();
  if (!isMobile()) { playBvId(bvid); return; }
  // 手机没有单独的搜索表单，走它的提交流程，才有分 P 和合集的提示。
  writeSearchDraft(bvid);
  pageCallbacks.submit(new Event("submit", { cancelable: true }) as SubmitEvent);
}

function play(tracks: readonly CommandContract.SearchVideo[], index: number): void {
  if (!tracks[index]) return;
  close();
  pageCallbacks.playDiscovery(tracks, index);
}

function inputKey(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return;
  switch (event.key) {
    case "Escape":
      event.preventDefault();
      close();
      break;
    case "ArrowUp":
    case "ArrowDown": {
      event.preventDefault();
      headerActions().move(event.key === "ArrowDown" ? 1 : -1);
      panelInput()?.focus({ preventScroll: true });
      document.querySelector("#header-search-panel [data-preview-selected='true'].header-song-row")?.scrollIntoView({ block: "nearest" });
      break;
    }
    case "Enter": {
      if (!event.metaKey && !event.ctrlKey && event.target !== panelInput()) return;
      event.preventDefault();
      const { header } = store().getState();
      if (event.metaKey || event.ctrlKey) keywordSearch();
      else if (isBvId(header.query.trim())) playBv();
      else {
        const rows = visibleHeaderTracks(header);
        // 手机键盘上的「搜索」看完整结果，不直接播放第一首。
        if (isMobile()) keywordSearch();
        else if (rows.length) play(rows, Math.max(0, header.selected));
        else if (header.query.trim() && !header.hasPreview && !header.loading) headerActions().query(header.query, "select");
      }
      break;
    }
  }
}

function headerShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  const state = store().getState();
  if (event.key === "Escape" && state.header.open) {
    event.preventDefault();
    close();
    return true;
  }
  if (blocked(state) || !state.header.ready || event.altKey) return false;
  const commandK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
  const editing = event.target instanceof HTMLElement && (event.target.isContentEditable || Boolean(event.target.closest("input, textarea, select")));
  const slash = event.key === "/" && !event.metaKey && !event.ctrlKey && !editing;
  if (!commandK && !slash) return false;
  event.preventDefault();
  if (state.settings.session.currentView === "search" && !state.settings.session.panelOpen && !state.collection.active) {
    document.querySelector<HTMLInputElement>("#search-keyword")?.focus();
    return true;
  }
  headerActions().open();
  panelInput()?.focus();
  return true;
}

function initializeDiscoveryHeader(): void {
  const current = store();
  const actions = current.actions.header;
  let lastVersion = -1;
  let lastView = "";
  let lastResume: ApplicationSnapshot["playbackSession"]["pendingResume"] = null;
  let lastRecommendationLoading = false;
  let lastFeedBusy = false;
  let lastPlaybackLoading = false;
  const trimPeriod = (text: string) => text.replace(/。$/, "");
  const samePill = (current: PillEvent | null, next: PillEvent | null) =>
    current?.kind === next?.kind && current?.text === next?.text && current?.action === next?.action;
  const signals = (state: ApplicationSnapshot) => {
    const view = state.settings.session.panelOpen ? "settings" : state.collection.active ? "collection" : state.settings.session.currentView ?? "home";
    // 手机的即时搜索只在搜索页里，换到别的页还开着就会留一层看不见的遮罩。
    const switched = view !== lastView && (view === "search" || isMobile());
    lastView = view;
    if (state.header.open && (blocked(state) || switched)) { close(); return; }
    const resume = state.playbackSession.pendingResume;
    const newResume = resume && resume !== lastResume;
    lastResume = resume;
    const newStatus = state.playbackMessages.statusVersion !== lastVersion;
    lastVersion = state.playbackMessages.statusVersion;
    const recommendationFailed = lastRecommendationLoading && !state.home.recommendationLoading && state.home.recommendationError;
    lastRecommendationLoading = state.home.recommendationLoading;
    const feedBusy = Object.values(state.home.feed).some(feed => feed.busy);
    // 栏目页已有错误和重试，其他来源的失败仍要能从这里重试。
    const shownFeed = isTouch() && view === "home" ? state.home.view.section : null;
    const feedFailed = lastFeedBusy && !feedBusy && Object.entries(state.home.feed).some(([key, feed]) => key !== shownFeed && feed.notice);
    lastFeedBusy = feedBusy;
    const feedback = state.playbackMessages.status;
    let pill: PillEvent | null | undefined;
    if (newResume) {
      lastPlaybackLoading = false;
      pill = isTouch() ? null : { kind: "resume", text: state.playbackSession.lastEmittedTrackIdentity ? "点击继续播放" : "已恢复上次播放", duration: 6000, action: "resume" };
    } else if (recommendationFailed) {
      pill = { kind: "warning", text: "推荐生成失败，详情见 AI 推荐", duration: 6000, action: "ai-settings" };
    } else if (resume && state.header.pill?.kind === "resume") {
      return;
    } else if (newStatus) {
      const clean = trimPeriod(feedback);
      if (!clean) {
        if (lastPlaybackLoading && state.header.pill?.kind === "loading") pill = null;
        lastPlaybackLoading = false;
      } else if (!clean.startsWith("已恢复上次播放")) {
        if (/^正在|解析中|加载中|缓冲中/.test(clean)) {
          lastPlaybackLoading = true;
          pill = { kind: "loading", text: clean, duration: 0 };
        } else if (/失败|异常|不可用|错误|受限|无法/.test(clean)) {
          lastPlaybackLoading = false;
          pill = { kind: "warning", text: clean, duration: 4200 };
        } else if (clean === "在线播放中") {
          const fromLoading = lastPlaybackLoading;
          lastPlaybackLoading = false;
          if (fromLoading || state.header.pill?.kind === "loading") {
            // 触屏播放条已经切到暂停图标，不再用小岛重复播报。
            pill = isTouch() ? null : { kind: "success", text: "开始播放", duration: 1800 };
          }
        } else {
          lastPlaybackLoading = false;
          pill = { kind: "success", text: clean, duration: 2400 };
        }
      }
    } else if (feedFailed) {
      pill = { kind: "warning", text: "部分推荐更新失败", duration: 6000, action: "retry" };
    } else if (!resume && state.header.pill?.kind === "resume") pill = null;
    if (pill !== undefined && !samePill(state.header.pill, pill)) actions.showPill(pill);
  };
  actions.enable();
  current.subscribe(signals);
  signals(current.getState());
}

function applyKeyword(value: string, mode: "select" | "draft"): void {
  headerActions().query(value, mode);
  draft?.write(store().getState().header.query);
}

const headerCallbacks = Object.freeze({
  open: () => headerActions().open(),
  query: (value: string) => headerActions().query(value),
  bindDraft: (port: HeaderDraft | null) => { draft = port; },
  setMobileDraft: (keyword: string) => {
    if (isMobile()) applyKeyword(keyword, "draft");
  },
  restoreMobileDraft: (keyword: string) => {
    // 输入法正在拼字时还没有输入事件，以框里的内容为准。
    if (!isMobile() || draft?.input.value) return;
    headerActions().restore(keyword);
    draft?.write(store().getState().header.query);
  },
  useKeyword: (value: string) => {
    applyKeyword(value, "select");
    panelInput()?.focus();
  },
  playBv,
  close,
  keywordSearch,
  inputKey,
  selectTab: (tab: SearchTab) => headerActions().selectTab(tab),
  deleteHistory: pageCallbacks.deleteSearchHistory,
  clearHistory: () => { void clearSavedSearchHistory().catch(() => store().actions.playbackMessages.setStatus("清空搜索历史失败")); },
  play,
  favorite: (track: CommandContract.TrackSnapshotInput) => pageCallbacks.favoriteTrack(track),
  next: queueVideoNext,
  openPlaylist: (id: string) => { close(); pageCallbacks.playlist(id); },
  openVideo: (bvid: string) => { close(); pageCallbacks.openVideo(bvid); },
  pausePill: (source: "pointer" | "focus", pause: boolean) => headerActions().pausePill(source, pause),
  activatePill: () => {
    const current = store();
    const action = current.getState().header.pill?.action;
    if (action) current.actions.header.showPill(null);
    if (action === "resume" && current.getState().playbackSession.pendingResume) void getPlaybackCommands().togglePlayPause();
    if (action === "ai-settings") openSettings("ai");
    if (action === "retry") {
      for (const source of ["ranking", "newSongs", "forYou", "following"] as const) {
        if (current.getState().home.feed[source].notice) void current.actions.retryHomeSection(source);
      }
    }
  },
  maximize: toggleMainWindowMaximize,
  sidebar: toggleSidebarPanel,
});

export { headerCallbacks, headerShortcut, initializeDiscoveryHeader };
