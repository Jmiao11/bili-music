
type SettingsCallbacks = {
  quality(value: string): void;
  theme(value: string): void; accent(value: string): void;
  slider(kind: "blur" | "dim", value: string): void;
  chooseBackground(): void; resetBackground(): void; saveAi(): void; deleteAiKey(): void; testAi(): void; aiFormat(): void;
  saveSync(): void; testSync(): void; syncNow(): void; clearSync(): void; setAutoSync(enabled: boolean): void;
  source(value: string): void; cache(): void; collection(kind: "order" | "limit", value: string): void;
  clearCache(): void; clearHistory(): void; exportData(): void; importData(): void; purge(): void;
  shortcut(action: keyof CommandContract.ShortcutBindings): void; clearShortcut(action: keyof CommandContract.ShortcutBindings): void; normalization(enabled: boolean): void;
  batteryStatus?(): Promise<{ isOptimized: boolean; isIgnoringOptimizations: boolean } | null> | void;
  requestBattery?(): void;
  openBatterySettings?(): void;
};
const settingsHandlers: Partial<SettingsCallbacks> = {};
const settingsCallbacks = Object.freeze<SettingsCallbacks>({
  quality: value => settingsHandlers.quality?.(value),
  theme: value => settingsHandlers.theme?.(value), accent: value => settingsHandlers.accent?.(value), slider: (kind, value) => settingsHandlers.slider?.(kind, value),
  chooseBackground: () => settingsHandlers.chooseBackground?.(), resetBackground: () => settingsHandlers.resetBackground?.(), saveAi: () => settingsHandlers.saveAi?.(), deleteAiKey: () => settingsHandlers.deleteAiKey?.(), testAi: () => settingsHandlers.testAi?.(), aiFormat: () => settingsHandlers.aiFormat?.(),
  saveSync: () => settingsHandlers.saveSync?.(), testSync: () => settingsHandlers.testSync?.(), syncNow: () => settingsHandlers.syncNow?.(), clearSync: () => settingsHandlers.clearSync?.(), setAutoSync: enabled => settingsHandlers.setAutoSync?.(enabled),
  source: value => settingsHandlers.source?.(value), cache: () => settingsHandlers.cache?.(), collection: (kind, value) => settingsHandlers.collection?.(kind, value), clearCache: () => settingsHandlers.clearCache?.(), clearHistory: () => settingsHandlers.clearHistory?.(),
  exportData: () => settingsHandlers.exportData?.(), importData: () => settingsHandlers.importData?.(), purge: () => settingsHandlers.purge?.(), shortcut: action => settingsHandlers.shortcut?.(action), clearShortcut: action => settingsHandlers.clearShortcut?.(action),
  normalization: enabled => settingsHandlers.normalization?.(enabled),
  batteryStatus: () => settingsHandlers.batteryStatus?.(),
  requestBattery: () => settingsHandlers.requestBattery?.(),
  openBatterySettings: () => settingsHandlers.openBatterySettings?.(),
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
