import { isAndroid } from "../../platform/viewport.ts";
import { APP_VERSION } from "../../shared/app-info.ts";
import type { ApplicationStore } from "../../store/application-store.ts";
import { IMPORT_RESULT_KEY } from "../settings/root-settings.ts";
import { compare, hasHighlights } from "./highlights.ts";

const INTRO_VERSION = "bilibili-music.intro-version";

const INTRO_FROM = "bilibili-music.intro-from";

function previousVersion(key = INTRO_VERSION): string | null {
  const value = window.localStorage.getItem(key);
  return value && /^\d+\.\d+\.\d+$/.test(value) ? value : null;
}

/** 手动查看、导入刷新和自动展示共用本机记录，降级不回退。 */
function markIntroSeen(): boolean {
  try {
    const from = previousVersion();
    if (from && compare(from, APP_VERSION) >= 0) return false;
    window.localStorage.setItem(INTRO_FROM, from ?? "");
    window.localStorage.setItem(INTRO_VERSION, APP_VERSION);
    return true;
  } catch (error) {
    console.warn("无法保存欢迎与更新记录，跳过自动展示。", error);
    return false;
  }
}

/** 在「关于」重看上次的升级区间。 */
function reviewFrom(): string | null {
  try {
    const from = previousVersion(INTRO_FROM);
    return from && hasHighlights(from) ? from : null;
  } catch (error) {
    console.warn("无法读取上次升级区间，显示合并亮点。", error);
    return null;
  }
}

/** 必须早于启动时写入偏好和检查更新缓存。 */
function captureIntroStartup() {
  if (document.documentElement.dataset.platform === "preview") return null;
  try {
    const from = previousVersion();
    if (from && compare(from, APP_VERSION) >= 0) return null;
    if (window.sessionStorage.getItem(IMPORT_RESULT_KEY) !== null) {
      markIntroSeen();
      return null;
    }
    const returning = !!from || Object.keys(window.localStorage).some(key => key.startsWith("bilibili-music."));
    const splash = isAndroid() && !window.splashFinished ? new Promise<void>(resolve => {
      window.onSplashFinished = () => { delete window.onSplashFinished; resolve(); };
    }) : undefined;
    return { from, returning, splash };
  } catch (error) {
    console.warn("无法读取欢迎与更新记录，跳过自动展示。", error);
    return null;
  }
}

function showStartupIntro(store: ApplicationStore, startup: NonNullable<ReturnType<typeof captureIntroStartup>>): void {
  const check = () => {
    const { home, recent, library, search, settings, playbackMessages, playbackDisplay, playbackQueue, pages, account, interactions } = store.getState();
    if (home.intro) { stop(); return; }
    if (settings.session.currentView !== "home" || home.view.section || !recent.now || recent.loading ||
        settings.closeAsking || settings.controls.dataBusy.backupImport || home.update.install?.visible || playbackMessages.frozen ||
        library.session.open || pages.modal || account.dialogOpen || interactions.dialog || playbackDisplay.presentation.immersiveOpen) return;
    stop();
    const returning = startup.returning || library.loadError || recent.error || library.favorites.length || library.playlists.length ||
      library.unavailableBvids.size || library.disabledPages.size || recent.items.length || search.history.length ||
      search.restoredAt !== null || playbackQueue.queue.length || home.aiHasKey || settings.sync.configured || account.status !== "guest";
    if (!markIntroSeen() || (returning && !hasHighlights(startup.from))) return;
    store.actions.setIntro({ kind: returning ? "news" : "welcome", from: startup.from, page: 1 });
  };
  const stop = store.subscribe(check);
  check();
}

export { captureIntroStartup, markIntroSeen, reviewFrom, showStartupIntro };
