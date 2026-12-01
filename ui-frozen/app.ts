import "./app/root-mount.ts";
import "./app/startup-before-main.ts";
import "./app/main.ts";
import { startAppearance } from "./features/settings/appearance.ts";
import { installMediaDiagnosticPanel } from "./platform/media-diagnostic-panel.ts";
import { initializeLyrics } from "./features/immersive/lyrics.ts";
import { startMiniPlayerHost } from "./mini/mini-player-host.ts";
import { initializeMainWindowReady } from "./app/main-window-ready.ts";
startAppearance();
// 安卓媒体诊断面板开关：干净/正式包保持 false（不挂载左上角“媒体诊断”悬浮入口）。
// 下次真机测试改为 true，重新 vite build + tauri android build + 签名即可恢复；
// 面板源码保留在 platform/media-diagnostic-panel.ts，媒体事件桥接保留在
// platform/android-media-session.ts（onAction/setTrack/setPlaybackState 等），不受此开关影响。
const ENABLE_MEDIA_DIAGNOSTIC_PANEL = false;
if (ENABLE_MEDIA_DIAGNOSTIC_PANEL) {
  installMediaDiagnosticPanel();
}
initializeLyrics();
startMiniPlayerHost();
initializeMainWindowReady();
