
import type { CloseAction, LyricsPreference, SettingsCategory } from "./settings-state.ts";

const IMPORT_RESULT_KEY = "bili-music-import-result";

type SettingsCallbacks = {
  selectCategory(category: SettingsCategory, mobileDetail?: boolean): void;
  mobileBack(): void;
  closeSettings(): void;
  openAccount(): void;
  showIntro(kind: "welcome" | "news"): void;
  introPage(page: 1 | 2 | null): void;
  introLink(target: "notes" | "feedback"): void;
  checkUpdate(): void;
  openUpdateDownload(): void;
  exportDiagnostics(): void;
  quality(value: string): void;
  meteredVideoAuto(value: boolean): void;
  closeAction(value: string): void;
  /** 关闭询问的结果；null 是先不关。 */
  chooseClose(action: Exclude<CloseAction, "ask"> | null): void;
  theme(value: string): void; themeKey(event: KeyboardEvent): void; accent(value: string): void;
  slider(kind: "blur" | "dim", value: string): void;
  chooseBackground(): void; resetBackground(): void; saveAi(): void; deleteAiKey(): void; testAi(): void; aiFormat(value: string): void;
  aiProvider(value: string): void; aiBaseUrl(value: string): void;
  saveSync(): void; testSync(): void; syncNow(): void; clearSync(): void;
  syncAutoSettings(autoSync: boolean, checkIntervalMinutes: CommandContract.SyncCheckInterval): void;
  source(value: string): void; cache(enabled: boolean, maxBytes: number): void; collection(kind: "order" | "limit", value: string): void;
  lyricsSource(name: LyricsPreference, value: boolean): void;
  clearCache(): void; clearHistory(): void; exportData(): void; importData(): void; purge(): void;
  shortcut(action: keyof CommandContract.ShortcutBindings): void; clearShortcut(action: keyof CommandContract.ShortcutBindings): void; loudness(mode: CommandContract.LoudnessMode): void;
};
const settingsHandlers: Partial<SettingsCallbacks> = {};
const settingsCallbacks = Object.freeze<SettingsCallbacks>({
  selectCategory: (category, mobileDetail) => settingsHandlers.selectCategory?.(category, mobileDetail),
  mobileBack: () => settingsHandlers.mobileBack?.(),
  closeSettings: () => settingsHandlers.closeSettings?.(),
  openAccount: () => settingsHandlers.openAccount?.(),
  showIntro: kind => settingsHandlers.showIntro?.(kind),
  introPage: page => settingsHandlers.introPage?.(page),
  introLink: target => settingsHandlers.introLink?.(target),
  checkUpdate: () => settingsHandlers.checkUpdate?.(),
  openUpdateDownload: () => settingsHandlers.openUpdateDownload?.(),
  exportDiagnostics: () => settingsHandlers.exportDiagnostics?.(),
  quality: value => settingsHandlers.quality?.(value),
  meteredVideoAuto: value => settingsHandlers.meteredVideoAuto?.(value),
  closeAction: value => settingsHandlers.closeAction?.(value),
  chooseClose: action => settingsHandlers.chooseClose?.(action),
  theme: value => settingsHandlers.theme?.(value), themeKey: event => settingsHandlers.themeKey?.(event), accent: value => settingsHandlers.accent?.(value), slider: (kind, value) => settingsHandlers.slider?.(kind, value),
  chooseBackground: () => settingsHandlers.chooseBackground?.(), resetBackground: () => settingsHandlers.resetBackground?.(), saveAi: () => settingsHandlers.saveAi?.(), deleteAiKey: () => settingsHandlers.deleteAiKey?.(), testAi: () => settingsHandlers.testAi?.(), aiFormat: value => settingsHandlers.aiFormat?.(value),
  aiProvider: value => settingsHandlers.aiProvider?.(value), aiBaseUrl: value => settingsHandlers.aiBaseUrl?.(value),
  saveSync: () => settingsHandlers.saveSync?.(), testSync: () => settingsHandlers.testSync?.(), syncNow: () => settingsHandlers.syncNow?.(), clearSync: () => settingsHandlers.clearSync?.(),
  syncAutoSettings: (enabled, minutes) => settingsHandlers.syncAutoSettings?.(enabled, minutes),
  source: value => settingsHandlers.source?.(value), cache: (enabled, maxBytes) => settingsHandlers.cache?.(enabled, maxBytes), collection: (kind, value) => settingsHandlers.collection?.(kind, value), lyricsSource: (name, value) => settingsHandlers.lyricsSource?.(name, value), clearCache: () => settingsHandlers.clearCache?.(), clearHistory: () => settingsHandlers.clearHistory?.(),
  exportData: () => settingsHandlers.exportData?.(), importData: () => settingsHandlers.importData?.(), purge: () => settingsHandlers.purge?.(), shortcut: action => settingsHandlers.shortcut?.(action), clearShortcut: action => settingsHandlers.clearShortcut?.(action),
  loudness: mode => settingsHandlers.loudness?.(mode),
});
function installSettingsCallbacks(next: Partial<SettingsCallbacks>): void { Object.assign(settingsHandlers, next); }
let trackColumnInitialization = () => {};
function installTrackColumnInitialization(initialize: () => void): void { trackColumnInitialization = initialize; }
function initializeTrackColumnPreferences(): void { trackColumnInitialization(); }
let syncCompletedCallback = () => {};
function installSyncCompletedCallback(callback: () => void): void { syncCompletedCallback = callback; }
function notifySyncCompleted(): void { syncCompletedCallback(); }
export { IMPORT_RESULT_KEY, installSettingsCallbacks, settingsCallbacks, installTrackColumnInitialization, initializeTrackColumnPreferences, installSyncCompletedCallback, notifySyncCompleted };
export type { SettingsCallbacks };
