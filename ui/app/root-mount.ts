import {pagesModalList,pagesModalRestoreAll,pagesModalClose,mainWindowRefs} from "../platform/main-window-refs.ts";
import {draftBindings} from "../platform/draft-ports.ts";
import {createShellProjection} from "./shell-projection.ts";
import {readShellStages,readSidebarPresentation,readMaximizedPresentation} from "./shell-stages.ts";
import { beforeMobileRender, readMobile } from "./mobile-nav.ts";
import { installPresentationRender } from "./presentation-refresh.ts";
import { readDynamicBackgroundPresentation, readImageForegroundPresentation } from "../features/settings/dynamic-background.ts";
import { pageCallbacks, projectHomeControls } from "./root-controls.ts";
import { createModalProjection, libraryCallbacks, pagesCallbacks } from "./root-modals.ts";
import { settingsCallbacks } from "../features/settings/root-settings.ts";
import { createSettingsControlsProjection } from "../features/settings/settings-controls.ts";
import App from "./components/App.vue";
import { playbackCallbacks, projectRootPlayback } from "../features/playback/root-playback.ts";
import { h, render } from "vue";
import { isAndroid } from "../platform/viewport.ts";
import { initializeStartupPlatform } from "./startup-platform.ts";
import { initializeApplicationStore, readApplicationStore } from "../store/application-store.ts";
import type { ApplicationSnapshot } from "../store/application-store.ts";
import type { StoredChannelCache, StoredUpdateCheck } from "../store/app-state.ts";
import { installRootRefresh, projectBatchBar, projectRootLists, readLibraryFilter } from "../features/tracks/root-lists.ts";
import { readTrackContextMenu } from "../features/tracks/track-context-menu.ts";
import { readTrackSelection } from "../features/tracks/track-selection.ts";
import { createSettingsPlatform } from "../features/settings/settings-adapter.ts";
import { invoke } from "../platform/runtime-api.ts";
import { installErrorLog } from "../platform/error-log.ts";
import { collectionCallbacks } from "../features/collections/collection-port.ts";
import { accountCallbacks } from "../features/account/account-port.ts";
import { createQueueDrawerProjection } from "../features/playback/queue-drawer-view.ts";
import { queueDrawerCallbacks, readQueueDrawerStage, syncQueueDrawer } from "../features/playback/queue-drawer.ts";
const projectDrawer = createQueueDrawerProjection();
const projectShell=createShellProjection();
const projectSettingsControls=createSettingsControlsProjection();
const projectModals = createModalProjection();
let lastPages: ReturnType<typeof projectModals>["pages"] = null;
// Removing a focused node can synchronously commit again through native focus handlers.
let renderingRoot = false, pendingRender = false;
function renderRoot(snapshot: ApplicationSnapshot): void {
  if (renderingRoot) { pendingRender = true; return; }
  renderingRoot = true;
  try {
    do {
      pendingRender = false;
      renderSnapshot(snapshot);
      if (pendingRender) snapshot = readApplicationStore().getState();
    } while (pendingRender);
  } finally {
    renderingRoot = false;
  }
}
function renderSnapshot(snapshot: ApplicationSnapshot): void {
  const host = document.querySelector("#app");
  if (!host) throw new Error("Application root host is missing");
  beforeMobileRender(snapshot);
  const lists = projectRootLists(snapshot);
  const modals = projectModals(snapshot);
  const pageFocus = snapshot.pages.modal && modals.pages !== lastPages &&
    (pagesModalList?.contains(document.activeElement) || document.activeElement === pagesModalRestoreAll);
  lastPages = modals.pages;
  const drawer = projectDrawer(snapshot.playbackQueue, readQueueDrawerStage(), readTrackSelection("queue"), snapshot.playbackDisplay.sessionState === "playing");
  const contextMenu = readTrackContextMenu();
  const batchBar = projectBatchBar(snapshot);
  render(h(App, { mobile: readMobile(), drawer, drawerCallbacks:queueDrawerCallbacks, contextMenu, batchBar, mainWindowRefs,draftBindings,shell:projectShell(snapshot, window.Date.now(), readLibraryFilter(snapshot)), stages:readShellStages(),sidebar:readSidebarPresentation(),maximized:readMaximizedPresentation(),background:readDynamicBackgroundPresentation(),foreground:readImageForegroundPresentation(drawer.stage.open), modals, libraryCallbacks, pagesCallbacks, settingsCallbacks, settingsControls:projectSettingsControls(snapshot.settings,document.documentElement.dataset.platform),homeControls: projectHomeControls(snapshot.home), pageCallbacks, snapshot, callbacks: playbackCallbacks, collectionCallbacks, accountCallbacks, lists, playback: projectRootPlayback(snapshot) }), host);
  syncQueueDrawer(drawer);
  if (pageFocus) pagesModalClose?.focus({preventScroll:true});
}
const DISCOVERY_CHANNEL_CACHE_KEY = "bilibili-music.discovery-channels.v1";
const UPDATE_CHECK_CACHE_KEY = "bilibili-music.update-check.v1";

function createLocalStorageJsonPort<T>(key: string): { read: () => T | null; write: (value: T) => void } {
  return {
    read() {
      try {
        const raw = window.localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
      } catch {
        return null;
      }
    },
    write(value: T) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // localStorage 不可用或配额满时静默忽略。
      }
    },
  };
}

function mountApplication(): void {
  initializeStartupPlatform();
  installErrorLog(window, invoke);
  initializeApplicationStore({
    settings: createSettingsPlatform(), android: isAndroid(),
    channelCache: createLocalStorageJsonPort<StoredChannelCache>(DISCOVERY_CHANNEL_CACHE_KEY),
    updateCache: createLocalStorageJsonPort<StoredUpdateCheck>(UPDATE_CHECK_CACHE_KEY),
    now: () => window.Date.now(), invoke, setTimeout: (callback, delay) => window.setTimeout(callback, delay),
    clearTimeout: id => window.clearTimeout(id), report: (level, message, error) => console[level](message, error),
  }, renderRoot);
  installRootRefresh(() => renderRoot(readApplicationStore().getState()));
  installPresentationRender(() => renderRoot(readApplicationStore().getState()));
}

mountApplication();

export {};
