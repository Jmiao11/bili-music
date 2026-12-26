import { accountCallbacks } from "../features/account/account-port.ts";
import { resumeCollection } from "../features/collections/collection-controller.ts";
import type { HomeFeed } from "../features/home/home-view.ts";
import { closeLibraryModal } from "../features/library/library-ui.ts";
import { closePagesModal } from "../features/pages/video-pages.ts";
import { queueDrawerCallbacks, readQueueDrawerStage } from "../features/playback/queue-drawer.ts";
import { playbackCallbacks } from "../features/playback/root-playback.ts";
import { danmakuCallbacks } from "../features/danmaku/danmaku-port.ts";
import { stageCallbacks } from "../features/immersive/stage-port.ts";
import { videoCallbacks } from "../features/video/video-port.ts";
import { openSettings, setActiveView } from "../features/settings/appearance.ts";
import type { SettingsCategory } from "../features/settings/settings-state.ts";
import { closeTrackContextMenu, readTrackContextMenu } from "../features/tracks/track-context-menu.ts";
import { clearTrackSelection, readTrackSelection } from "../features/tracks/track-selection.ts";
import { closeTopSheet } from "../shared/sheet.ts";
import { readApplicationStore } from "../store/application-store.ts";
import { headerCallbacks } from "./header-discovery.ts";
import { installMobileNav, mobileBack, readMobile, showMobileTab } from "./mobile-nav.ts";
import { installPresentationWatcher } from "./presentation-refresh.ts";
import { pageCallbacks } from "./root-controls.ts";
import { readShellStages } from "./shell-stages.ts";

/** 按页面键打开一页，全部走桌面已有的入口。 */
function openPage({ key, collection }: Readonly<{ key: string; collection?: ReturnType<ReturnType<typeof readApplicationStore>["getState"]>["collection"] }>): void {
  const store = readApplicationStore(), { settings: { session }, home } = store.getState();
  const kind = key.split(":", 1)[0], id = key.slice(kind.length + 1);
  if (key === "me") return openSettings();
  if (kind === "settings") return openSettings(id as SettingsCategory);
  if (kind === "collection" && collection) {
    if (session.panelOpen) setActiveView(collection.previousView);
    return resumeCollection(collection);
  }
  if (key === "home" && session.currentView === "home" && !session.panelOpen && !store.getState().collection.active) {
    if (home.channelDetail) pageCallbacks.channelDetail(false); else pageCallbacks.openFeed(null);
    return;
  }
  if (kind === "home") {
    setActiveView("home");
    if (id === "channel") pageCallbacks.channelDetail(true);
    else if (id) pageCallbacks.openFeed(id as HomeFeed);
  } else if (kind === "playlist") pageCallbacks.playlist(id);
  else if (key === "playlists") pageCallbacks.openPlaylists();
  else if (key === "folders") pageCallbacks.browseFolders();
  else setActiveView(key);
}

/** 从最上面的一层开始关，关掉一层就停。返回 false 说明已经没有可以返回的了。 */
function closeTopLayer(run = true): boolean {
  const state = readApplicationStore().getState(), modalStages = readShellStages(), queue = readQueueDrawerStage();
  const { presentation, audioQualityMenu } = state.playbackDisplay;
  const layers: readonly (readonly [open: boolean, close: () => void])[] = [
    [Boolean(readTrackContextMenu()), closeTrackContextMenu],
    [state.header.open, headerCallbacks.close],
    [audioQualityMenu, playbackCallbacks.qualityClose],
    [state.danmaku.menu, () => danmakuCallbacks.menu(false)],
    [state.video.menu, () => videoCallbacks.menu(false)],
    [state.stage.tier === "full", stageCallbacks.retreat],
    [modalStages.pages.open, closePagesModal],
    [modalStages.library.open, closeLibraryModal],
    [Boolean(state.interactions.dialog), () => state.interactions.dialog && accountCallbacks.interactions.closeDialog()],
    [state.account.dialogOpen, accountCallbacks.close],
    [Boolean(queue.confirming), queueDrawerCallbacks.dismissClear],
    [readTrackSelection().keys.size > 0 && readTrackSelection().mode === "mobile", clearTrackSelection],
    [queue.open, queueDrawerCallbacks.close],
    [presentation.immersiveOpen && state.interactions.open, () => accountCallbacks.interactions.comments(state.interactions.bvid, false)],
    [presentation.immersiveOpen && state.lyricsDisplay.matchPanelOpen, playbackCallbacks.closeLyricsMatchPanel],
    [presentation.immersiveOpen && state.stage.tier === "large", stageCallbacks.retreat],
    [presentation.immersiveOpen, playbackCallbacks.closeImmersive],
  ];
  if (closeTopSheet(run)) return true;
  const layer = layers.find(([open]) => open);
  if (layer) { if (run) layer[1](); return true; }
  const nav = readMobile();
  if (!nav || nav.depth === 1 && nav.tab === "home") return false;
  if (run && !mobileBack()) showMobileTab("home");
  return true;
}

/* 系统返回键和浏览器后退走同一条路：只要还有能返回的，就在历史里垫一条记录；
   按下返回时先关一层，再补上。安卓里网页没有历史可退时由系统处理，正好退出。 */
let guarded = false, skipping = false;
function syncHistory(): void {
  if (skipping) return;
  const needed = Boolean(readMobile()) && closeTopLayer(false);
  if (needed === guarded) return;
  if (needed) { guarded = true; window.history.pushState({ mobileBack: true }, ""); }
  else { skipping = true; window.history.back(); }
}
function onPopState(): void {
  guarded = false;
  if (skipping) skipping = false;
  else closeTopLayer();
  syncHistory();
}

function initializeMobileRoutes(): void {
  let watching = false;
  installMobileNav(readApplicationStore().getState, {
    open: openPage,
    leave() {
      const view = readApplicationStore().getState().settings.session.currentView;
      if (view === "library") setActiveView("playlists");
    },
  });
  installPresentationWatcher(() => {
    if (!readMobile()) return;
    if (!watching) { watching = true; window.addEventListener("popstate", onPopState); }
    queueMicrotask(syncHistory);
  });
}

export { closeTopLayer, initializeMobileRoutes };
