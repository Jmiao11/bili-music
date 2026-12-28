import { normalizeShuffleCollectionPrefs } from "../pages/page-selection.ts";
import type { SettingsPlatform } from "./settings-state.ts";
function readSettingsPreference(key: string): string | null {
  try { return localStorage.getItem(key); }
  catch {
    console.warn("无法读取本地设置，使用默认值。");
    return null;
  }
}
function readSettingsCollectionPrefs(): ReturnType<typeof normalizeShuffleCollectionPrefs> {
  try {
    return normalizeShuffleCollectionPrefs(localStorage.getItem("bilibili-music.shuffle-collection-order"), localStorage.getItem("bilibili-music.shuffle-collection-limit"));
  } catch {
    return normalizeShuffleCollectionPrefs(null, null);
  }
}
function createSettingsPlatform(): SettingsPlatform {
  let noticeTimer: ReturnType<typeof window.setTimeout> | null = null;
  return {
    getItem: readSettingsPreference, setItem: (key, value) => localStorage.setItem(key, value), removeItem: key => localStorage.removeItem(key), cancelCacheNotice() {
      if (noticeTimer !== null) clearTimeout(noticeTimer);
      noticeTimer = null;
    }, scheduleCacheNotice(callback) {
      noticeTimer = setTimeout(() => {
        callback();
        noticeTimer = null;
      }, 3000);
    }
  };
}
export { createSettingsPlatform, readSettingsCollectionPrefs, readSettingsPreference };
