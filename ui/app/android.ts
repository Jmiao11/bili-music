import { notReady, showPlaybackNotice } from "../features/playback/playback-notice.ts";
import { closeFrozen } from "../features/playback/remote-playback.ts";
import { installPlaybackCallbacks } from "../features/playback/root-playback.ts";
import { installSettingsCallbacks } from "../features/settings/root-settings.ts";
import { installVideoCallbacks } from "../features/video/video-port.ts";
import { invoke } from "../platform/runtime-api.ts";
import { isAndroid } from "../platform/viewport.ts";
import { readApplicationStore } from "../store/application-store.ts";

/** 状态栏和手势条的图标跟着界面深浅走。 */
function followTheme(): void {
  const store = readApplicationStore();
  let shown: boolean | null = null;
  const update = () => {
    const { theme } = store.getState().settings;
    const light = theme === "light" || theme === "image" && document.documentElement.dataset.imageScheme === "light";
    if (light === shown) return;
    shown = light;
    void invoke("set_system_bars", { light }).catch(error => { console.warn("system bars failed:", error); });
  };
  store.subscribe(update);
  update();
}

/** 安卓才做的事。没做完的功能在这里换成说明，做完一项删一项；播放走 remote-playback.ts。 */
function initializeAndroid(): void {
  if (!isAndroid()) return;
  const explain = (feature: Parameters<typeof notReady>[0]) => () => { notReady(feature); };
  const sync = explain("sync"), file = explain("file");
  installVideoCallbacks({ toggle: explain("video") });
  installPlaybackCallbacks({
    qualityChoose: explain("quality"),
    frozenClose: closeFrozen,
    frozenSettings() {
      closeFrozen();
      void invoke("open_background_settings").catch(error => { showPlaybackNotice(String(error)); });
    },
  });
  installSettingsCallbacks({
    saveSync: sync, testSync: sync, syncNow: sync, clearSync: sync, syncAutoSettings: sync,
    exportData: file, importData: file, exportDiagnostics: file, chooseBackground: explain("image"), checkUpdate: explain("update"),
    quality: explain("quality"), cache: explain("cache"), normalization: explain("loudness"),
  });
  followTheme();
}

export { initializeAndroid };
