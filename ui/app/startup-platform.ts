import { adaptTouchStyles } from "../platform/touch-styles.ts";
import { isAndroid, isTouch } from "../platform/viewport.ts";
import { initializeSidebar } from "./sidebar.ts";

function initializeStartupPlatform(): void {
  if (document.documentElement.dataset.platform !== "preview") {
    document.documentElement.dataset.platform = /Android/i.test(navigator.userAgent) ? "android" : /Macintosh|Mac OS X/i.test(navigator.userAgent) ? "macos" : "windows";
  }
  // 预览可以先写好 data-touch，在电脑上看触屏的样子。
  if (isAndroid()) document.documentElement.dataset.touch = "";
  if (isTouch()) adaptTouchStyles();
  window.onerror = () => {
    document.documentElement.dataset.startupFailed = "true";
  };
  initializeSidebar();
}

export { initializeStartupPlatform };
