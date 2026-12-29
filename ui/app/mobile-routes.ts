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
import { settingsCallbacks } from "../features/settings/root-settings.ts";
import type { SettingsCategory } from "../features/settings/settings-state.ts";
import { closeTrackContextMenu, readTrackContextMenu } from "../features/tracks/track-context-menu.ts";
import { clearTrackSelection, readTrackSelection } from "../features/tracks/track-selection.ts";
import { closeTopSheet } from "../shared/sheet.ts";
import { isAndroid, isNarrow } from "../platform/viewport.ts";
import { readApplicationStore } from "../store/application-store.ts";
import { headerCallbacks } from "./header-discovery.ts";
import { installMobileNav, mobileBack, readMobile, showMobileTab } from "./mobile-nav.ts";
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
function closeTopLayer(): boolean {
  const state = readApplicationStore().getState(), modalStages = readShellStages(), queue = readQueueDrawerStage();
  const { presentation, audioQualityMenu } = state.playbackDisplay;
  const layers: readonly (readonly [open: boolean, close: () => void])[] = [
    [state.playbackMessages.frozen, playbackCallbacks.frozenClose],
    [Boolean(state.home.update.install?.visible), () => pageCallbacks.updateStep("close")],
    [Boolean(state.home.intro), () => settingsCallbacks.introPage(state.home.intro?.page === 2 ? 1 : null)],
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
    // 竖版播放页没有大画面这一档；横屏开着转过来时看起来就是标准，不能让返回键空按一次。
    [presentation.immersiveOpen && state.stage.tier === "large" && !isNarrow(), stageCallbacks.retreat],
    [presentation.immersiveOpen, playbackCallbacks.closeImmersive],
  ];
  if (closeTopSheet()) return true;
  const layer = layers.find(([open]) => open);
  if (layer) { layer[1](); return true; }
  if (mobileBack()) return true;
  if (readMobile()?.tab === "home") return false;
  showMobileTab("home");
  return true;
}

function initializeMobileRoutes(): void {
  installMobileNav(readApplicationStore().getState, {
    open: openPage,
    leave() {
      const view = readApplicationStore().getState().settings.session.currentView;
      if (view === "library") setActiveView("playlists");
    },
  });
  // 安卓按下返回键时 MainActivity 发来这个事件：拦下表示关掉了一层，没拦就退到后台。
  if (isAndroid()) window.addEventListener("bili-back", event => { if (closeTopLayer()) event.preventDefault(); });
}

export { closeTopLayer, initializeMobileRoutes };
