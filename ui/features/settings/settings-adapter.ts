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
function backgroundUrl(data: string): string {
  const comma = data.indexOf(",");
  const header = data.slice(0, comma);
  const type = header.slice(5).split(";")[0];
  const payload = data.slice(comma + 1);
  if (!header.endsWith(";base64")) return URL.createObjectURL(new Blob([decodeURIComponent(payload)], { type }));
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type }));
}
function scheduleSettingsNotice(clear: () => void, path = false) {
  const timer = window.setTimeout(clear, path ? 8000 : 4000);
  return () => window.clearTimeout(timer);
}
function trackSlider(target: EventTarget, finish: () => void) {
  const events = new window.AbortController();
  const options = { signal: events.signal };
  target.addEventListener("change", finish, options);
  document.addEventListener("visibilitychange", finish, options);
  window.addEventListener("pagehide", finish, options);
  window.addEventListener("beforeunload", finish, options);
  window.addEventListener("click", finish, { ...options, capture: true });
  let sliderTimer = 0;
  return {
    delay() {
      window.clearTimeout(sliderTimer);
      sliderTimer = window.setTimeout(finish, 180);
    },
    stop() {
      events.abort();
      window.clearTimeout(sliderTimer);
    }
  };
}
function createSettingsPlatform(): SettingsPlatform {
  let noticeTimer: ReturnType<typeof window.setTimeout> | null = null;
  return {
    backgroundUrl,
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
export { createSettingsPlatform, readSettingsCollectionPrefs, readSettingsPreference, scheduleSettingsNotice, trackSlider };
