import { showPlaybackNotice } from "../features/playback/playback-notice.ts";
import { closeFrozen } from "../features/playback/remote-playback.ts";
import { installPlaybackCallbacks } from "../features/playback/root-playback.ts";
import { installSettingsCallbacks } from "../features/settings/root-settings.ts";
import { invoke } from "../platform/runtime-api.ts";
import { isAndroid } from "../platform/viewport.ts";
import { readApplicationStore } from "../store/application-store.ts";

/** 状态栏和手势条的图标跟着界面深浅走。 */
function followTheme(): void {
  const store = readApplicationStore();
  let shown: boolean | null = null;
  const update = () => {
    const { theme } = store.getState().settings;
    const light = theme === "light" || theme === "dynamic" || theme === "image" && document.documentElement.dataset.imageScheme === "light";
    if (light === shown) return;
    shown = light;
    void invoke("set_system_bars", { light }).catch(error => { console.warn("system bars failed:", error); });
  };
  store.subscribe(update);
  update();
}

/** 安卓的系统设置。播放走 remote-playback.ts。 */
function initializeAndroid(): void {
  if (!isAndroid()) return;
  const { settings, updateInstall } = readApplicationStore().actions;
  window.updateProgress = updateInstall.progress;
  window.addEventListener("bili-resume", updateInstall.resume);
  settings.restoreMeteredVideoAuto();
  installPlaybackCallbacks({
    frozenClose: closeFrozen,
    frozenSettings() {
      closeFrozen();
      void invoke("open_background_settings").catch(error => { showPlaybackNotice(String(error)); });
    },
  });
  installSettingsCallbacks({ meteredVideoAuto: settings.setMeteredVideoAuto });
  followTheme();
}

export { initializeAndroid };
