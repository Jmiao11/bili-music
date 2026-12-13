import { readApplicationStore } from "../store/application-store.ts";
import type { ApplicationSnapshot } from "../store/application-store.ts";
import { visibleHeaderTracks } from "../features/search/header-search-state.ts";
import type { PillEvent, SearchTab } from "../features/search/header-search-state.ts";
import { clearSavedSearchHistory } from "../features/search/search.ts";
import { playListItem, queueVideoNext } from "../features/playback/playback-core.ts";
import { getPlaybackCommands } from "../features/settings/appearance.ts";
import { isBvId } from "../shared/track-utils.ts";
import { pageCallbacks } from "./root-controls.ts";
import { toggleSidebarPanel } from "./sidebar.ts";
import { toggleMainWindowMaximize } from "./window-controls.ts";

const blocked = (state: ApplicationSnapshot) => state.playbackDisplay.presentation.immersiveOpen
  || state.settings.session.panelOpen || state.library.session.open || state.pages.modal !== null;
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
  pageCallbacks.playDiscoveryBv(bvid);
}

function play(tracks: readonly CommandContract.SearchVideo[], index: number): void {
  if (!tracks[index]) return;
  close();
  playListItem("instant-search", tracks, index);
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
        if (rows.length) play(rows, Math.max(0, header.selected));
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
  headerActions().open();
  panelInput()?.focus();
  return true;
}

function initializeDiscoveryHeader(): void {
  const current = store();
  const actions = current.actions.header;
  let lastVersion = -1;
  let lastResume: ApplicationSnapshot["playbackSession"]["pendingResume"] = null;
  let lastLoading = "";
  let lastRecommendationLoading = false;
  const signals = (state: ApplicationSnapshot) => {
    if (state.header.open && blocked(state)) { close(); return; }
    const resume = state.playbackSession.pendingResume;
    const newResume = resume && resume !== lastResume;
    lastResume = resume;
    const newStatus = state.playbackMessages.statusVersion !== lastVersion;
    lastVersion = state.playbackMessages.statusVersion;
    const recommendationFailed = lastRecommendationLoading && !state.home.recommendationLoading && state.home.recommendationError;
    lastRecommendationLoading = state.home.recommendationLoading;
    const matching = state.lyricsDisplay.manualBusy || /^正在(?:匹配|加载)歌词/.test(state.lyricsDisplay.placeholder);
    const loading = matching ? "正在匹配云端歌词…"
      : state.home.recommendationLoading ? "正在生成推荐…"
        : Object.values(state.home.feed).some(feed => feed.busy) ? "正在刷新推荐…" : "";
    const oldLoading = lastLoading;
    lastLoading = loading;
    const feedback = state.playbackMessages.status;
    let pill: PillEvent | null | undefined;
    if (newResume) pill = { kind: "resume", text: "已恢复上次播放，点击播放继续", duration: 6000, action: "resume" };
    else if (recommendationFailed) pill = { kind: "warning", text: "推荐生成失败，详情见 AI 推荐", duration: 6000 };
    else if (resume && state.header.pill?.kind === "resume") return;
    else if (newStatus && feedback && !feedback.startsWith("已恢复上次播放")) {
      pill = { kind: /失败|异常|不可用/.test(feedback) ? "warning" : "success", text: feedback, duration: 3000 };
    } else if (loading !== oldLoading) {
      if (loading) pill = { kind: "loading", text: loading, duration: 0 };
      else if (oldLoading === "正在刷新推荐…" && Object.values(state.home.feed).some(feed => feed.notice)) {
        pill = { kind: "warning", text: "部分推荐更新失败，点击重试", duration: 6000, action: "retry" };
      } else if (state.header.pill?.kind === "loading") {
        pill = { kind: "success", text: oldLoading === "正在匹配云端歌词…" ? "歌词匹配已完成" : "发现音乐已更新", duration: 3000 };
      }
    } else if (!resume && state.header.pill?.kind === "resume") pill = null;
    else if (loading && !state.header.pill) pill = { kind: "loading", text: loading, duration: 0 };
    if (pill !== undefined) actions.showPill(pill);
  };
  actions.enable();
  current.subscribe(signals);
  signals(current.getState());
}

const headerCallbacks = Object.freeze({
  open: () => headerActions().open(),
  query: (value: string) => headerActions().query(value),
  bindDraft: (port: HeaderDraft | null) => { draft = port; },
  useKeyword: (value: string) => {
    headerActions().query(value);
    draft?.write(store().getState().header.query);
    panelInput()?.focus();
  },
  playBv,
  close,
  keywordSearch,
  inputKey,
  selectTab: (tab: SearchTab) => headerActions().selectTab(tab),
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
    if (action === "retry") {
      for (const source of ["ranking", "newSongs", "forYou"] as const) {
        if (current.getState().home.feed[source].notice) void current.actions.retryHomeSection(source);
      }
    }
  },
  maximize: toggleMainWindowMaximize,
  sidebar: toggleSidebarPanel,
});

export { headerCallbacks, headerShortcut, initializeDiscoveryHeader };
