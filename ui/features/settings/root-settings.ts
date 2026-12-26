
import type { LyricsPreference, SettingsCategory } from "./settings-state.ts";

type SettingsCallbacks = {
  selectCategory(category: SettingsCategory, mobileDetail?: boolean): void;
  mobileBack(): void;
  closeSettings(): void;
  openAccount(): void;
  checkUpdate(): void;
  openUpdateDownload(): void;
  exportDiagnostics(): void;
  quality(value: string): void;
  meteredVideoAuto(value: boolean): void;
  playbackProgressMode(value: string): void;
  playbackProgressClear(action: "ask" | "cancel" | "confirm"): void;
  theme(value: string): void; themeKey(event: KeyboardEvent): void; accent(value: string): void;
  slider(kind: "blur" | "dim", value: string): void;
  chooseBackground(): void; resetBackground(): void; saveAi(): void; deleteAiKey(): void; testAi(): void; aiFormat(value: string): void;
  saveSync(): void; testSync(): void; syncNow(): void; clearSync(): void;
  syncAutoSettings(autoSync: boolean, checkIntervalMinutes: CommandContract.SyncCheckInterval): void;
  source(value: string): void; cache(enabled: boolean, maxBytes: number): void; collection(kind: "order" | "limit", value: string): void;
  lyricsSource(name: LyricsPreference, value: boolean): void;
  clearCache(): void; clearHistory(): void; exportData(): void; importData(): void; purge(): void;
  shortcut(action: keyof CommandContract.ShortcutBindings): void; clearShortcut(action: keyof CommandContract.ShortcutBindings): void; normalization(enabled: boolean): void;
};
const settingsHandlers: Partial<SettingsCallbacks> = {};
const settingsCallbacks = Object.freeze<SettingsCallbacks>({
  selectCategory: (category, mobileDetail) => settingsHandlers.selectCategory?.(category, mobileDetail),
  mobileBack: () => settingsHandlers.mobileBack?.(),
  closeSettings: () => settingsHandlers.closeSettings?.(),
  openAccount: () => settingsHandlers.openAccount?.(),
  checkUpdate: () => settingsHandlers.checkUpdate?.(),
  openUpdateDownload: () => settingsHandlers.openUpdateDownload?.(),
  exportDiagnostics: () => settingsHandlers.exportDiagnostics?.(),
  quality: value => settingsHandlers.quality?.(value),
  meteredVideoAuto: value => settingsHandlers.meteredVideoAuto?.(value),
  playbackProgressMode: value => settingsHandlers.playbackProgressMode?.(value),
  playbackProgressClear: action => settingsHandlers.playbackProgressClear?.(action),
  theme: value => settingsHandlers.theme?.(value), themeKey: event => settingsHandlers.themeKey?.(event), accent: value => settingsHandlers.accent?.(value), slider: (kind, value) => settingsHandlers.slider?.(kind, value),
  chooseBackground: () => settingsHandlers.chooseBackground?.(), resetBackground: () => settingsHandlers.resetBackground?.(), saveAi: () => settingsHandlers.saveAi?.(), deleteAiKey: () => settingsHandlers.deleteAiKey?.(), testAi: () => settingsHandlers.testAi?.(), aiFormat: value => settingsHandlers.aiFormat?.(value),
  saveSync: () => settingsHandlers.saveSync?.(), testSync: () => settingsHandlers.testSync?.(), syncNow: () => settingsHandlers.syncNow?.(), clearSync: () => settingsHandlers.clearSync?.(),
  syncAutoSettings: (enabled, minutes) => settingsHandlers.syncAutoSettings?.(enabled, minutes),
  source: value => settingsHandlers.source?.(value), cache: (enabled, maxBytes) => settingsHandlers.cache?.(enabled, maxBytes), collection: (kind, value) => settingsHandlers.collection?.(kind, value), lyricsSource: (name, value) => settingsHandlers.lyricsSource?.(name, value), clearCache: () => settingsHandlers.clearCache?.(), clearHistory: () => settingsHandlers.clearHistory?.(),
  exportData: () => settingsHandlers.exportData?.(), importData: () => settingsHandlers.importData?.(), purge: () => settingsHandlers.purge?.(), shortcut: action => settingsHandlers.shortcut?.(action), clearShortcut: action => settingsHandlers.clearShortcut?.(action),
  normalization: enabled => settingsHandlers.normalization?.(enabled),
});
function installSettingsCallbacks(next: Partial<SettingsCallbacks>): void { Object.assign(settingsHandlers, next); }
let trackColumnInitialization = () => {};
function installTrackColumnInitialization(initialize: () => void): void { trackColumnInitialization = initialize; }
function initializeTrackColumnPreferences(): void { trackColumnInitialization(); }
let syncCompletedCallback = () => {};
function installSyncCompletedCallback(callback: () => void): void { syncCompletedCallback = callback; }
function notifySyncCompleted(): void { syncCompletedCallback(); }
export { installSettingsCallbacks, settingsCallbacks, installTrackColumnInitialization, initializeTrackColumnPreferences, installSyncCompletedCallback, notifySyncCompleted };
export type { SettingsCallbacks };
