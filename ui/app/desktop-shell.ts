import { flushPlaybackState } from "../features/playback/playback-core.ts";
import { queueDrawerCallbacks, readQueueDrawerStage } from "../features/playback/queue-drawer.ts";
import { playbackCallbacks } from "../features/playback/root-playback.ts";
import { openSettings } from "../features/settings/appearance.ts";
import { installSettingsCallbacks } from "../features/settings/root-settings.ts";
import type { CloseAction } from "../features/settings/settings-state.ts";
import { openMiniPlayerWindow } from "../mini/mini-player-host.ts";
import { invoke } from "../platform/runtime-api.ts";
import { isAndroid, isMacOS } from "../platform/viewport.ts";
import { readApplicationStore } from "../store/application-store.ts";
import { refreshMainWindowHidden } from "./window-controls.ts";

const warn = (action: string) => (error: unknown) => { console.warn(action + " failed:", error); };

/** 电脑的关闭、托盘和退出。Rust 直接调用 window.desktopShell，不用再加启动监听。 */
function initializeDesktopShell(): void {
  if (isAndroid()) return;
  const store = readApplicationStore();
  const { settings } = store.actions;
  settings.restoreCloseAction(isMacOS() ? "tray" : "ask");

  function close(action: Exclude<CloseAction, "ask">): void {
    if (action === "tray") void invoke("hide_to_tray").catch(warn("hide to tray"));
    else void invoke("request_exit").catch(warn("exit"));
  }
  installSettingsCallbacks({
    closeAction: settings.setCloseAction,
    chooseClose(action) {
      settings.askClose(false);
      if (!action) return;
      settings.setCloseAction(action);
      close(action);
    },
  });
  window.desktopShell = {
    refreshHidden: refreshMainWindowHidden,
    closeRequested() {
      const { closeAction } = store.getState().settings;
      const ask = closeAction === "ask";
      void invoke("close_request_seen", { ask }).catch(warn("close request"));
      if (ask) settings.askClose(true);
      else close(closeAction);
    },
    prepareExit() {
      void flushPlaybackState().then(() => invoke("exit_ready")).catch(warn("exit preparation"));
    },
    updateProgress: (received, total) => { store.actions.updateInstall.progress(received, total); },
    openMini: openMiniPlayerWindow,
    openSettings(category) {
      if (readQueueDrawerStage().open) queueDrawerCallbacks.close();
      playbackCallbacks.closeImmersive();
      openSettings(category);
      void store.actions.account.hydrateStatus();
    },
  };
}

export { initializeDesktopShell };
