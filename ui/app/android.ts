import { installAccountCallbacks } from "../features/account/account-port.ts";
import { notReady } from "../features/playback/playback-notice.ts";
import { installPlaybackCallbacks } from "../features/playback/root-playback.ts";
import { installSettingsCallbacks } from "../features/settings/root-settings.ts";
import { invoke } from "../platform/runtime-api.ts";
import { isAndroid } from "../platform/viewport.ts";
import { readApplicationStore } from "../store/application-store.ts";
import { installPageCallbacks } from "./root-controls.ts";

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

/** 安卓才做的事。没做完的功能在这里换成说明，做完一项删一项；播放的入口在 playback-core.ts 里拦。 */
function initializeAndroid(): void {
  if (!isAndroid()) return;
  const explain = (feature: Parameters<typeof notReady>[0]) => () => { notReady(feature); };
  const play = explain("play"), sync = explain("sync"), file = explain("file"), login = explain("login");
  installPlaybackCallbacks({ toggle: play, toggleImmersive: play, previous: play, next: play, previousImmersive: play, nextImmersive: play });
  installPageCallbacks({ togglePlay: play });
  installAccountCallbacks({ open: login });
  installSettingsCallbacks({
    saveSync: sync, testSync: sync, syncNow: sync, clearSync: sync, syncAutoSettings: sync,
    exportData: file, importData: file, exportDiagnostics: file, chooseBackground: explain("image"), checkUpdate: explain("update"),
  });
  followTheme();
}

export { initializeAndroid };
