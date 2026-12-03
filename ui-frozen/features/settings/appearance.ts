import { installPageCallbacks, pageCallbacks } from "../../app/root-controls.ts";
import { clearSavedSearchHistory } from "../search/search.ts";
import { installSettingsCallbacks, initializeTrackColumnPreferences, notifySyncCompleted } from "./root-settings.ts";
import { clearAiKeyDraft, clearSyncPasswordDraft, readAiKeyDraft, readSyncPasswordDraft } from "../../platform/draft-ports.ts";
import { installPlaybackCallbacks } from "../playback/root-playback.ts";
import { createPlaybackCommands } from "../playback/playback-commands.ts";
import { effectivePlaybackVolume } from "../playback/playback-settings-state.ts";
import { createMediaAdapter, createMediaSessionAdapter } from "../../platform/media-adapter.ts";
import { androidMediaSession, getBatteryOptimizationStatus, isAndroidMediaBridgeAvailable, openBatterySettings, requestBatteryExemption } from "../../platform/android-media-session.ts";
import { normalizeSettingsAccent } from "./settings-state.ts";
import type { SettingsSnapshot } from "./settings-state.ts";
import { readSettingsPreference } from "./settings-adapter.ts";
import { readShuffleCollectionPrefs } from "../playback/playback-policy.ts";
import { clearPlaybackNotice } from "../playback/playback-notice.ts";
import { getApplicationStore } from "../home/home.ts";
import { choosePlaylistAndAdd } from "../library/library-ui.ts";
import { advancePageWithinCurrentBv, clearPendingResume, getQualitySwitchIntent, getQueueSnapshot, getSessionSnapshot, playNext, playPrevious, refreshTrackLoudness, resumePendingPlayback, retreatPageWithinCurrentBv, showLoudnessNormalizationDialog, switchCurrentAudioQuality } from "../playback/playback-core.ts";
import { finishSettingsPanelTransition, prepareSettingsPanel, renderSettingsSnapshot } from "./settings-view.ts";
import { renderPlaybackSettingsSnapshot } from "../playback/playback-settings-view.ts";
import { renderPlaybackMediaSession } from "../playback/playback-display-view.ts";
import { setPlaybackStatus } from "../playback/playback-messages.ts";
type ShortcutAction = keyof CommandContract.ShortcutBindings;
type Unlisten = Awaited<ReturnType<TauriEventApi["listen"]>>;




















const { invoke: invokeAppearance } = window.__TAURI__.core;

const THEME_KEY = "bilibili-music.theme";
const ACCENT_COLOR_KEY = "bilibili-music.accent-color";
const VOLUME_KEY = "bilibili-music.volume";
// 全局快捷键步长独立于滑块，方便 live 调整每次按键的幅度。
const GLOBAL_SHORTCUT_VOLUME_STEP = 0.05;
const LOUDNESS_NORMALIZATION_KEY = "bilibili-music.loudness-normalization";
let playbackSettingsMounted = false;
let playbackSettingsMedia: ReturnType<typeof createMediaAdapter> | null = null;
let normalizationAnimationFrame: number | null = null;

const root = document.documentElement;
const navItems = [...document.querySelectorAll<HTMLButtonElement & { dataset: DOMStringMap & { view: string } }>(".nav-item[data-view]")];
const homeView = document.querySelector<HTMLElement>("#view-home")!;
const searchView = document.querySelector<HTMLElement>("#view-search")!;
const favoritesView = document.querySelector<HTMLElement>("#view-favorites")!;
const playlistsView = document.querySelector<HTMLElement>("#view-playlists")!;
const settingsModal = document.querySelector<HTMLDivElement>("#settings-modal")!;
const openSettingsButton = document.querySelector<HTMLButtonElement>("#open-settings-button")!;
const closeSettingsButton = document.querySelector<HTMLButtonElement>("#close-settings-button")!;
const streamSourceSelect = document.querySelector<HTMLSelectElement>("#stream-source-select")!;
const audioCacheEnabled = document.querySelector<HTMLInputElement>("#audio-cache-enabled")!;
const audioCacheCapacity = document.querySelector<HTMLSelectElement>("#audio-cache-capacity")!;
const aiApiFormatSelect = document.querySelector<HTMLSelectElement>("#ai-api-format-select")!;
const aiBaseUrlInput = document.querySelector<HTMLInputElement>("#ai-base-url-input")!;
const aiModelInput = document.querySelector<HTMLInputElement>("#ai-model-input")!;
const aiApiKeyInput = document.querySelector<HTMLInputElement>("#ai-api-key-input")!;
const saveAiConfigButton = document.querySelector<HTMLButtonElement>("#save-ai-config-button")!;
const testAiConnectionButton = document.querySelector<HTMLButtonElement>("#test-ai-connection-button")!;
const aiConfigStatus = document.querySelector<HTMLElement>("#ai-config-status")!;
const syncUrlInput = document.querySelector<HTMLInputElement>("#sync-url-input")!;
const syncRemoteDirInput = document.querySelector<HTMLInputElement>("#sync-remote-dir-input")!;
const syncUsernameInput = document.querySelector<HTMLInputElement>("#sync-username-input")!;
const shortcutRecordButtons = [...document.querySelectorAll<HTMLButtonElement & { dataset: DOMStringMap & { shortcutAction: ShortcutAction } }>("[data-shortcut-action]")];

const playerAudio = document.querySelector<HTMLAudioElement>("#audio")!;
const openImmersiveButton = document.querySelector<HTMLButtonElement>("#open-immersive-button")!;
const immersivePlayer = document.querySelector<HTMLElement>("#immersive-player")!;
const loudnessNormalizationToggle = document.querySelector<HTMLInputElement>("#loudness-normalization-toggle")!;

// 起播旧会话清理时插件可能补发一条迟到的 pause；在新曲 play 后的短窗口内忽略第一条，
// 避免它打断刚建立的播放意图。窗口外、已抑制后、或播放器本就暂停的 pause 照常转发。
const STALE_PAUSE_WINDOW_MS = 1500;
let lastAudioPlayAt = 0;
let stalePauseSuppressed = false;
let staleGuardBound = false;
function bindAudioPlayStaleGuard(): void {
  if (staleGuardBound || !playerAudio) return;
  staleGuardBound = true;
  playerAudio.addEventListener("play", () => {
    lastAudioPlayAt = Date.now();
    stalePauseSuppressed = false;
  });
}

let playbackDisplayMounted = false;



function settingsDom() { return {root,navItems,homeView,searchView,favoritesView,playlistsView,settingsModal,openSettingsButton}; }
type SettingsDom = ReturnType<typeof settingsDom>;

let settingsMounted = false;
function getSettingsSnapshot() { return getApplicationStore().getState().settings; }
function getSettingsActions() {
  const store = getApplicationStore();
  if (!settingsMounted) {
    settingsMounted = true;
    let previous: SettingsSnapshot | null = null;
    const render = () => { const current = store.getState().settings; if (current === previous) return; renderSettingsSnapshot(current, previous, settingsDom()); if (current.view.ai.clearKeyVersion && current.view.ai.clearKeyVersion !== previous?.view.ai.clearKeyVersion) clearAiKeyDraft(); if (current.view.sync.clearPasswordVersion && current.view.sync.clearPasswordVersion !== previous?.view.sync.clearPasswordVersion) clearSyncPasswordDraft(); previous = current; };
    store.subscribe(render);
    render();
  }
  return store.actions.settings;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number) {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(Math.max(number, min), max);
}

function isShortcutModifierCode(code: string) {
  return /^(Control|Alt|Shift|Meta)(Left|Right)$/.test(code);
}

function shortcutFromKeyboardEvent(event: KeyboardEvent) {
  const code = event.code || "";
  if (isShortcutModifierCode(code) || code === "Escape") {
    return null;
  }

  const namedKeys = new Set([
    "Backquote", "Backslash", "BracketLeft", "BracketRight", "Pause", "Comma", "Equal",
    "Minus", "Period", "Quote", "Semicolon", "Slash", "Backspace", "CapsLock", "Enter",
    "Space", "Tab", "Delete", "End", "Home", "Insert", "PageDown", "PageUp", "PrintScreen",
    "ScrollLock", "NumLock", "AudioVolumeDown", "AudioVolumeUp", "AudioVolumeMute", "MediaPlay",
    "MediaPause", "MediaPlayPause", "MediaStop", "MediaTrackNext", "MediaTrackPrevious",
  ]);
  let key = null;
  if (/^Key[A-Z]$/.test(code)) {
    key = code.slice(3);
  } else if (/^Digit[0-9]$/.test(code)) {
    key = code.slice(5);
  } else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(code)) {
    key = code;
  } else if (/^Numpad(?:[0-9]|Add|Decimal|Divide|Enter|Equal|Multiply|Subtract)$/.test(code)) {
    key = code;
  } else if (code.startsWith("Arrow")) {
    key = code.slice(5);
  } else if (namedKeys.has(code)) {
    key = code;
  }

  const modifiers = [];
  if (event.ctrlKey) modifiers.push("Ctrl");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.metaKey) modifiers.push("Super");
  if (!key || modifiers.length === 0) {
    return null;
  }
  return [...modifiers, key].join("+");
}



function shortcutButtonFor(action: ShortcutAction) {
  return shortcutRecordButtons.find((button) => button.dataset.shortcutAction === action);
}


function handleShortcutRecordingPointerDown(event: PointerEvent) {
  if (!(event.target as Element).closest?.("[data-shortcut-action]")) {
    cancelShortcutRecording();
  }
}

function handleShortcutRecordingKeydown(event: KeyboardEvent) {
  const recordingShortcutAction = getSettingsSnapshot().recordingShortcutAction;
  if (!recordingShortcutAction) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.code === "Escape") {
    cancelShortcutRecording();
    return;
  }
  if (isShortcutModifierCode(event.code)) {
    return;
  }
  const shortcut = shortcutFromKeyboardEvent(event);
  if (!shortcut) {
    getSettingsActions().setNotice("请使用组合键");
    return;
  }
  const action = recordingShortcutAction;
  cancelShortcutRecording();
  void saveShortcutBinding(action, shortcut);
}

function cancelShortcutRecording() {
  if (!getSettingsSnapshot().recordingShortcutAction) return;
  getSettingsActions().cancelRecording();
  window.removeEventListener("keydown", handleShortcutRecordingKeydown, true);
  window.removeEventListener("pointerdown", handleShortcutRecordingPointerDown, true);
  window.removeEventListener("blur", cancelShortcutRecording);
}

function startShortcutRecording(action: ShortcutAction) {
  cancelShortcutRecording();
  getSettingsActions().beginRecording(action);
  const button = shortcutButtonFor(action);
  if (!button) return;
  window.addEventListener("keydown", handleShortcutRecordingKeydown, true);
  window.addEventListener("pointerdown", handleShortcutRecordingPointerDown, true);
  window.addEventListener("blur", cancelShortcutRecording);
}

async function saveShortcutBinding(action: ShortcutAction, value: string | null) { await getSettingsActions().saveShortcut(action, value); }

async function initializeShortcutSettings() {
  await getSettingsActions().loadShortcuts();
  installSettingsCallbacks({
    shortcut: action => startShortcutRecording(action),
    clearShortcut: action => { cancelShortcutRecording(); void saveShortcutBinding(action, null); },
  });
}

function getPlaybackDisplayActions() {
  const store = getApplicationStore();
  if (!playbackDisplayMounted) {
    playbackDisplayMounted = true;
    let previous: ReturnType<typeof store.getState>["playbackDisplay"] | null = null;
    const render = () => {
      const state = store.getState().playbackDisplay;
      if (state === previous) return;
      const androidBridge = isAndroidMediaBridgeAvailable();
      renderPlaybackMediaSession(state, previous, {
        setTrack: track => {
          if (androidBridge) androidMediaSession.setTrack(track);
          else withMediaSession(session => createMediaSessionAdapter(session, init => new MediaMetadata(init)).setTrack(track));
        },
        setPlaybackState: state => {
          if (androidBridge) androidMediaSession.setPlaybackState(state);
          else withMediaSession(session => createMediaSessionAdapter(session, init => new MediaMetadata(init)).setPlaybackState(state));
        },
        setPosition: position => {
          if (androidBridge) androidMediaSession.setPosition(position);
          else withMediaSession(session => createMediaSessionAdapter(session, init => new MediaMetadata(init)).setPosition(position));
        },
      });
      previous = state;
    };
    store.subscribe(render); render();
  }
  return store.actions.playbackDisplay;
}

function getPlaybackDisplaySnapshot() {
  getPlaybackDisplayActions();
  return getApplicationStore().getState().playbackDisplay;
}

function readPlaybackMediaSnapshot() {
  getPlaybackDisplayActions().observeMedia(getPlaybackMedia().getObservation());
  return getPlaybackDisplaySnapshot();
}

function updateProgress(value?: number | string) {
  const media = getPlaybackMedia().getObservation();
  const intent = getQualitySwitchIntent();
  getPlaybackDisplayActions().observeProgress(
    intent ? { ...media, duration: intent.duration, currentTime: intent.position } : media, value,
  );
}

function updatePlayPauseButton() {
  const media = getPlaybackMedia().getObservation();
  const intent = getQualitySwitchIntent();
  getPlaybackDisplayActions().observePlaying(intent ? { ...media, paused: !intent.playing } : media);
}

function withMediaSession(callback: (mediaSession: MediaSession) => void) {
  try {
    if (!("mediaSession" in navigator)) {
      return;
    }
    callback(navigator.mediaSession);
  } catch {
    // Media Session is only a probe path; unsupported WebView2 builds must stay silent.
  }
}

function syncMediaSessionTrack(track: CurrentTrackDetail) {
  getPlaybackDisplayActions().setTrack(track);
}

function syncMediaSessionPlaybackState(state: MediaSessionPlaybackState) {
  getPlaybackDisplayActions().setSessionState(state);
}

function syncMediaSessionPosition() {
  getPlaybackDisplayActions().observePosition(getPlaybackMedia().getObservation());
}

function changeAudioQuality(value: string) {
  getSettingsActions().setAudioQuality(value);
  void switchCurrentAudioQuality(getApplicationStore().getState().settings.audioQuality);
}

function getPlaybackCommands() {
  return createPlaybackCommands({
    session: () => getSessionSnapshot(), resume: () => resumePendingPlayback(),
    shuffle: () => getQueueSnapshot().shuffle,
    retreat: () => retreatPageWithinCurrentBv(), advance: () => advancePageWithinCurrentBv(),
    previous: () => playPrevious(), next: () => playNext(), clearResume: () => clearPendingResume(), clearNotice: () => clearPlaybackNotice(),
    media: getPlaybackMedia, observe: readPlaybackMediaSnapshot, switchIntent: getQualitySwitchIntent,
    setSeeking: value => getPlaybackDisplayActions().setSeeking(value), syncPosition: syncMediaSessionPosition,
    syncPlaybackIntent: updatePlayPauseButton,
    diagnostic: (kind, message) => window.recordPlaybackDiag?.(kind, message),
    status: message => { setPlaybackStatus(message); },
  });
}

function shouldForwardMediaSessionAction(action: string, paused: boolean) {
  return action === "play" ? paused : action === "pause" && !paused;
}

function registerMediaSessionActionHandlers() {
  bindAudioPlayStaleGuard();
  if (isAndroidMediaBridgeAvailable()) {
    androidMediaSession.onAction((event) => {
      window.recordPlaybackDiag?.("external-control", `Android Media Session ${event.action}`);
      try {
        switch (event.action) {
          case "play": {
            const pausedForPlay = getPlaybackCommands().isPaused();
            if (shouldForwardMediaSessionAction("play", pausedForPlay)) {
              void getPlaybackCommands().togglePlayPause("android-media");
            } else {
              window.recordPlaybackDiag?.("external-control", "play ignored by guard (already playing)");
            }
            break;
          }
          case "pause": {
            const pausedForPause = getPlaybackCommands().isPaused();
            const sincePlay = lastAudioPlayAt > 0 ? Date.now() - lastAudioPlayAt : Number.POSITIVE_INFINITY;
            if (!stalePauseSuppressed && !pausedForPause && sincePlay >= 0 && sincePlay < STALE_PAUSE_WINDOW_MS) {
              stalePauseSuppressed = true;
              window.recordPlaybackDiag?.("external-control", `pause suppressed: stale ${sincePlay}ms after play`);
              break;
            }
            if (shouldForwardMediaSessionAction("pause", pausedForPause)) {
              void getPlaybackCommands().togglePlayPause("android-media");
            } else {
              window.recordPlaybackDiag?.("external-control", "pause ignored by guard (already paused)");
            }
            break;
          }
          case "next":
            getPlaybackCommands().next();
            window.recordPlaybackDiag?.("external-control", "next dispatched");
            break;
          case "previous":
            getPlaybackCommands().previous();
            window.recordPlaybackDiag?.("external-control", "previous dispatched");
            break;
          case "seek":
            if (typeof event.seekPosition === "number") getPlaybackCommands().seekTo(event.seekPosition);
            break;
          case "stop":
            if (!getPlaybackCommands().isPaused()) void getPlaybackCommands().togglePlayPause("android-stop");
            break;
        }
      } catch (error) {
        window.recordPlaybackDiag?.("external-control-error", error instanceof Error ? error.message : String(error));
      }
    });
    return;
  }
  withMediaSession((mediaSession) => {
    const controls = createMediaSessionAdapter(mediaSession, init => new MediaMetadata(init));
    controls.setActionHandler("play", () => {
      window.recordPlaybackDiag?.("external-control", "Media Session play");
      if (shouldForwardMediaSessionAction("play", getPlaybackCommands().isPaused())) {
        void getPlaybackCommands().togglePlayPause("desktop-media");
      } else {
        window.recordPlaybackDiag?.("external-control", "Media Session play ignored: already playing");
      }
    });
    controls.setActionHandler("pause", () => {
      window.recordPlaybackDiag?.("external-control", "Media Session pause");
      if (shouldForwardMediaSessionAction("pause", getPlaybackCommands().isPaused())) {
        void getPlaybackCommands().togglePlayPause("desktop-media");
      } else {
        window.recordPlaybackDiag?.("external-control", "Media Session pause ignored: already paused");
      }
    });
    controls.setActionHandler("previoustrack", () => getPlaybackCommands().previous());
    controls.setActionHandler("nexttrack", () => getPlaybackCommands().next());
    controls.setActionHandler("seekto", details => { withMediaSession(() => getPlaybackCommands().seekTo(details.seekTime)); });
    controls.setActionHandler("seekbackward", details => { withMediaSession(() => getPlaybackCommands().seekBy(-1, details.seekOffset)); });
    controls.setActionHandler("seekforward", details => { withMediaSession(() => getPlaybackCommands().seekBy(1, details.seekOffset)); });
  });
}

function initializeTaskbarControls() {
  let disposed = false;
  let unlisten: Unlisten | null = null;
  let lastReported: boolean | null = null;
  let reports: Promise<void | null | undefined> = Promise.resolve();
  const events = ["play", "pause", "ended", "emptied", "error"];

  const reportPlaybackState = () => {
    const isPlaying = Boolean(
      playerAudio.currentSrc && !playerAudio.paused && !playerAudio.ended && !playerAudio.error,
    );
    if (disposed || isPlaying === lastReported) {
      return;
    }
    lastReported = isPlaying;
    // Serialize only this reporting channel; never await it in playback handlers.
    reports = reports.then(() => {
      if (!disposed) {
        return invokeAppearance("set_taskbar_playback_state", { isPlaying });
      }
    }).catch((error) => {
      console.warn("[taskbar] playback state report failed:", error);
    });
  };

  const stopListening = (stop: Unlisten) => {
    Promise.resolve(stop()).catch((error) => {
      console.warn("[taskbar] event cleanup failed:", error);
    });
  };
  window.__TAURI__.event.listen("taskbar-media-control", ({ payload }) => {
    if (disposed) {
      return;
    }
    if (payload === "play_pause") {
      window.recordPlaybackDiag?.("external-control", "taskbar play_pause");
      void getPlaybackCommands().togglePlayPause("taskbar");
    } else if (payload === "previous") {
      getPlaybackCommands().previous();
    } else if (payload === "next") {
      getPlaybackCommands().next();
    }
  }).then((stop) => {
    if (disposed) {
      stopListening(stop);
    } else {
      unlisten = stop;
    }
  }).catch((error) => {
    console.warn("[taskbar] media control listener failed:", error);
  });

  for (const event of events) {
    playerAudio.addEventListener(event, reportPlaybackState);
  }
  reportPlaybackState();
  window.addEventListener("beforeunload", () => {
    disposed = true;
    for (const event of events) {
      playerAudio.removeEventListener(event, reportPlaybackState);
    }
    if (unlisten) {
      stopListening(unlisten);
    }
  }, { once: true });
}

function initializeGlobalShortcutControls() {
  let disposed = false;
  let unlisten: Unlisten | null = null;

  const stopListening = (stop: Unlisten) => {
    Promise.resolve(stop()).catch((error) => {
      console.warn("[shortcut] event cleanup failed:", error);
    });
  };

  window.__TAURI__.event.listen("global-shortcut", ({ payload }) => {
    if (disposed) return;
    if (payload === "previous") {
      getPlaybackCommands().previous();
    } else if (payload === "play_pause") {
      window.recordPlaybackDiag?.("external-control", "global shortcut play_pause");
      void getPlaybackCommands().togglePlayPause("shortcut");
    } else if (payload === "next") {
      getPlaybackCommands().next();
    } else if (payload === "volume_up") {
      adjustVolumeByStep(1);
    } else if (payload === "volume_down") {
      adjustVolumeByStep(-1);
    }
  }).then((stop) => {
    if (disposed) stopListening(stop);
    else unlisten = stop;
  }).catch((error) => {
    console.warn("[shortcut] event listener failed:", error);
  });

  window.addEventListener("beforeunload", () => {
    disposed = true;
    if (unlisten) stopListening(unlisten);
  }, { once: true });
}

function syncImmersiveTrack() {
  updateProgress();
}

function openImmersive() {
  const currentTrack = getApplicationStore().getState().playbackDisplay.currentTrack;
  if (!currentTrack.hasCurrent && !playerAudio.currentSrc) {
    setPlaybackStatus("请先从队列中选择一首歌曲。");
    return;
  }
  syncImmersiveTrack();
  getPlaybackDisplayActions().showImmersive();
  requestAnimationFrame(() => {
    getPlaybackDisplayActions().setImmersiveOpen(true);
  });
}

function closeImmersive() {
  if (immersivePlayer.contains(document.activeElement)) {
    openImmersiveButton.focus({ preventScroll: true });
  }
  getPlaybackDisplayActions().setImmersiveOpen(false);
}

function openSettings() {
  prepareSettingsPanel(settingsDom());
  restoreStreamSource();
  restoreAudioCacheSettings();
  refreshAudioCacheUsage();
  const { order, limit } = readShuffleCollectionPrefs();
  getSettingsActions().restoreCollection(order, limit === 0 ? "all" : String(limit));
  restoreAiConfig();
  restoreSyncConfig();
  getSettingsActions().panel(true);
}

async function restoreAudioCacheSettings() { await getSettingsActions().restoreCache(); }

async function refreshAudioCacheUsage() { await getSettingsActions().refreshCacheUsage(); }

async function saveAudioCacheSettings() { await getSettingsActions().saveCache(audioCacheEnabled.checked, Number(audioCacheCapacity.value)); }

function closeSettings() { getSettingsActions().panel(false); }

function setActiveView(view: string) {
  if (getApplicationStore().getState().collection.active) getApplicationStore().actions.collection.close();
  getSettingsActions().navigate(view);
  window.dispatchEvent(new CustomEvent("bilibili-music-viewchange", { detail: { view } }));
}

function readAccentColor() {
  try {
    return normalizeSettingsAccent(readSettingsPreference(ACCENT_COLOR_KEY));
  } catch {
    return "pink";
  }
}

function applyAccentColor(value: unknown, persist = true) { getSettingsActions().setAccent(value, root.dataset.theme, persist); }

function initializeAccentColor() {
  installSettingsCallbacks({accent: value => applyAccentColor(value)});
  applyAccentColor(readAccentColor(), false);
  // data-theme 的变更在下一次绘制前同步变体，不改主题切换与动态背景逻辑。
  new MutationObserver(() => applyAccentColor(getSettingsSnapshot().accentColor, false))
    .observe(root, { attributes: true, attributeFilter: ["data-theme"] });
}

function applyTheme(theme: string | null, persist = true) { getSettingsActions().setTheme(theme, persist); }

function setGlassBlur(value: unknown, persist = true) { getSettingsActions().setSlider("blur", value, persist); }


function setBackgroundDim(value: unknown, persist = true) { getSettingsActions().setSlider("dim", value, persist); }

function resetBackground({ clearStorage = true } = {}) { getSettingsActions().resetBackground({ clearStorage }); }

async function restoreBackground() { await getSettingsActions().restoreBackground(); }

async function restoreStreamSource() { if (streamSourceSelect) await getSettingsActions().restoreSource(); }




function updateAiBaseUrlPlaceholder() { if (aiBaseUrlInput && aiApiFormatSelect) getSettingsActions().setAiFormat(aiApiFormatSelect.value); }

function selectedAiApiFormat() {
  return aiApiFormatSelect?.value ?? "openai-chat-completions";
}

async function restoreAiConfig() {
  if (!aiApiFormatSelect || !aiBaseUrlInput || !aiModelInput || !aiApiKeyInput || !aiConfigStatus) return;
  await getSettingsActions().restoreAi();
}

async function saveAiConfig() {
  if (!aiApiFormatSelect || !aiBaseUrlInput || !aiModelInput || !aiApiKeyInput || !saveAiConfigButton || !aiConfigStatus) return;
  const input = () => ({ apiFormat: selectedAiApiFormat(), baseUrl: aiBaseUrlInput.value, model: aiModelInput.value, apiKey: readAiKeyDraft() });
  await getSettingsActions().saveAi(input(), input, () => window.dispatchEvent(new Event("ai-config-updated")));
}

async function testAiConnection() {
  if (!testAiConnectionButton || !aiConfigStatus || !aiApiFormatSelect || !aiBaseUrlInput || !aiModelInput || !aiApiKeyInput) return;
  await getSettingsActions().testAi({ apiFormat: selectedAiApiFormat(), baseUrl: aiBaseUrlInput.value, model: aiModelInput.value, apiKey: readAiKeyDraft() });
}

function readSyncInput() {
  return { url: syncUrlInput?.value ?? "", remoteDir: syncRemoteDirInput?.value ?? "", username: syncUsernameInput?.value ?? "", password: readSyncPasswordDraft() };
}

async function restoreSyncConfig() {
  if (!syncUrlInput || !syncRemoteDirInput || !syncUsernameInput) return;
  await getSettingsActions().restoreSync();
}

async function saveSyncConfig() {
  if (!syncUrlInput || !syncRemoteDirInput || !syncUsernameInput) return;
  await getSettingsActions().saveSync(readSyncInput());
}

async function testSyncConnection() {
  if (!syncUrlInput || !syncRemoteDirInput || !syncUsernameInput) return;
  await getSettingsActions().testSync(readSyncInput());
}

async function runSyncNow() {
  await getSettingsActions().syncNow(() => notifySyncCompleted());
}

async function clearSyncConfig() {
  await getSettingsActions().clearSyncCredentials();
}

async function openBilibiliVideo(bvid: string) {
  if (!bvid) {
    setPlaybackStatus("当前没有可打开的 B 站视频。");
    return;
  }
  try {
    await invokeAppearance("open_bilibili_video", { bvId: bvid });
  } catch (error) {
    setPlaybackStatus(`打开 B站失败：${error}`);
  }
}

function applyVolume(value: unknown, persist = true) {
  const safeValue = clampNumber(value, 0, 1, 1);
  if (normalizationAnimationFrame !== null) {
    cancelAnimationFrame(normalizationAnimationFrame);
    normalizationAnimationFrame = null;
  }
  getPlaybackSettingsActions().setUserVolume(safeValue);
  if (persist) {
    localStorage.setItem(VOLUME_KEY, String(safeValue));
  }
}

function adjustVolumeByStep(direction: number) {
  const nextVolume = Math.min(
    1,
    Math.max(0, getPlaybackSettingsSnapshot().userVolume + direction * GLOBAL_SHORTCUT_VOLUME_STEP),
  );
  applyVolume(nextVolume);
}

function updateEffectiveVolume(volume: number) {
  getPlaybackMedia().setVolume(volume);
}

function setNormalizationGain(gain: unknown) {
  if (normalizationAnimationFrame !== null) {
    cancelAnimationFrame(normalizationAnimationFrame);
    normalizationAnimationFrame = null;
  }
  const startVolume = getPlaybackMedia().getVolume();
  getPlaybackSettingsActions().setGain(gain);
  const targetVolume = effectivePlaybackVolume(getPlaybackSettingsSnapshot());
  if (startVolume === targetVolume) return;

  let startedAt: number | null = null;
  const step = (now: number) => {
    startedAt ??= now;
    const progress = Math.min(1, (now - startedAt) / 250);
    getPlaybackSettingsActions().applyEffectiveVolume(startVolume + (targetVolume - startVolume) * progress);
    if (progress < 1) {
      normalizationAnimationFrame = requestAnimationFrame(step);
    } else {
      normalizationAnimationFrame = null;
    }
  };
  normalizationAnimationFrame = requestAnimationFrame(step);
}

function isLoudnessNormalizationEnabled() {
  return getPlaybackSettingsSnapshot().normalizationEnabled;
}

function applyLoudnessNormalization(enabled: unknown, persist = true) {
  getPlaybackSettingsActions().setNormalizationEnabled(enabled);
  setNormalizationGain(1);
  if (persist) {
    try {
      localStorage.setItem(LOUDNESS_NORMALIZATION_KEY, String(isLoudnessNormalizationEnabled()));
    } catch (error) {
      console.warn("loudness normalization setting save failed:", error);
    }
  }
  refreshTrackLoudness();
}

function initializeLoudnessNormalization() {
  let enabled = false;
  try {
    enabled = localStorage.getItem(LOUDNESS_NORMALIZATION_KEY) === "true";
  } catch (error) {
    console.warn("loudness normalization setting read failed:", error);
  }
  applyLoudnessNormalization(enabled, false);
}

function getPlaybackSettingsActions() {
  const store = getApplicationStore();
  if (!playbackSettingsMounted) {
    playbackSettingsMounted = true;
    let previous: ReturnType<typeof store.getState>["playbackSettings"] | null = null;
    const render = () => {
      const state = store.getState().playbackSettings;
      renderPlaybackSettingsSnapshot(state, previous, {
        setMediaVolume: volume => updateEffectiveVolume(volume),
        setVolumeControl: () => {},
        setNormalizationControl: () => {},
      });
      previous = state;
    };
    store.subscribe(render);
    render();
  }
  return store.actions.playbackSettings;
}

function getPlaybackSettingsSnapshot() {
  getPlaybackSettingsActions();
  return getApplicationStore().getState().playbackSettings;
}

function getPlaybackMedia() {
  return playbackSettingsMedia ??= createMediaAdapter(playerAudio);
}

function startAppearance() {
installPageCallbacks({ playlist: id => { setActiveView("playlists"); getApplicationStore().actions.library.choosePlaylist(id); }, playlistOverview: () => getApplicationStore().actions.library.showPlaylistOverview() });
for (const item of navItems) {
  item.addEventListener("click", () => {
    const state = getApplicationStore().getState();
    if (item.dataset.view === "search" && state.settings.session.currentView === "search" && !state.collection.active) {
      pageCallbacks.refreshSearch();
      return;
    }
    if (item.dataset.view === "playlists") getApplicationStore().actions.library.showPlaylistOverview();
    setActiveView(item.dataset.view);
  });
}

openSettingsButton.addEventListener("click", openSettings);
closeSettingsButton.addEventListener("click", closeSettings);
settingsModal.addEventListener("transitionend", (event) => finishSettingsPanelTransition(event, settingsDom()));
settingsModal.addEventListener("click", (event) => {
  if (event.target === settingsModal) {
    closeSettings();
  }
});

installSettingsCallbacks({
  theme: value => applyTheme(value), slider: (kind,value) => { if(kind === "blur") setGlassBlur(value); else setBackgroundDim(value); },
  chooseBackground: async () => { await getSettingsActions().chooseBackground(); }, resetBackground: () => resetBackground(),
  deleteAiKey: () => {
    if (window.confirm("确定删除已保存的 API Key？服务地址、模型配置与历史推荐将保留。")) {
      void getSettingsActions().deleteAiKey(() => window.dispatchEvent(new Event("ai-config-updated")));
    }
  },
  saveAi: saveAiConfig, testAi: testAiConnection, aiFormat: updateAiBaseUrlPlaceholder,
  saveSync: saveSyncConfig, testSync: testSyncConnection, syncNow: runSyncNow, clearSync: clearSyncConfig,
  setAutoSync: enabled => { void getSettingsActions().setAutoSync(enabled); },
  source: async value => { await getSettingsActions().changeSource(value); }, quality: changeAudioQuality, cache: saveAudioCacheSettings,
  collection: (kind,value) => getSettingsActions().saveCollection(kind,value), clearCache: async () => { await getSettingsActions().clearCache(); },
});
window.addEventListener("bilibili-music-audio-cache-updated", () => {
  if (settingsModal.classList.contains("is-open")) refreshAudioCacheUsage();
});

installSettingsCallbacks({clearHistory: async () => {
  getSettingsActions().setDataBusy("history", true);
  getSettingsActions().setNotice("正在清空搜索历史…");
  try {
    await invokeAppearance("clear_search_history");
    await clearSavedSearchHistory();
    getSettingsActions().setNotice("搜索历史已清空。");
  } catch (error) {
    getSettingsActions().setNotice(`清空搜索历史失败：${error}`);
  } finally {
    getSettingsActions().setDataBusy("history", false);
  }
}});

installSettingsCallbacks({exportData: async () => {
  getSettingsActions().setDataBusy("backupExport", true);
  try {
    const saved = await invokeAppearance("export_data");
    getSettingsActions().setNotice(saved ? `已导出到：${saved}` : "");
  } catch (error) {
    getSettingsActions().setNotice(`导出失败：${error}`);
  } finally {
    getSettingsActions().setDataBusy("backupExport", false);
  }
}});

installSettingsCallbacks({importData: async () => {
  const syncConfigured = getSettingsSnapshot().sync.configured;
  const ok = window.confirm(syncConfigured
    ? "导入会把资料库恢复成备份的样子，下次同步时也会同步到其他设备。导入会覆盖当前的收藏、歌单、听歌记录、AI 配置与背景，且不可撤销。确定继续？"
    : "导入会用所选备份覆盖当前的收藏、歌单、听歌记录、AI 配置与背景，且不可撤销。确定继续？");
  if (!ok) return;
  getSettingsActions().setDataBusy("backupImport", true);
  try {
    const result = await invokeAppearance("import_data");
    if (result) {
      try { sessionStorage.setItem("bili-music-import-result", result); } catch {}
      getSettingsActions().setNotice(`${result} 正在刷新…`);
      window.location.reload();
      return;
    }
    getSettingsActions().setNotice("");
  } catch (error) {
    getSettingsActions().setNotice(String(error));
  }
  getSettingsActions().setDataBusy("backupImport", false);
}});

installPlaybackCallbacks({
  openImmersive, closeImmersive,
  immersiveTransition: event => {
    if (event.target === immersivePlayer && !immersivePlayer.classList.contains("is-open")) getPlaybackDisplayActions().hideImmersive();
  },
  immersiveBackdrop: event => {
    if ((event.target as HTMLElement).dataset.closeImmersive === "true") closeImmersive();
  },
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (immersivePlayer.classList.contains("is-open")) {
      closeImmersive();
    }
    if (settingsModal.classList.contains("is-open")) {
      closeSettings();
    }
  }
});
window.addEventListener("bilibili-music-trackchange", (event) => {
  const { actions } = getApplicationStore();
  actions.playbackDisplay.setCurrentTrack(event.detail, actions.playbackQueue.activeTrack());
  syncImmersiveTrack();
  syncMediaSessionTrack(event.detail);
});

installPlaybackCallbacks({
  qualityChoose: changeAudioQuality,
  toggle: () => { void getPlaybackCommands().togglePlayPause("play-button"); },
  toggleImmersive: () => {
    window.recordPlaybackDiag?.("external-control", "immersive button");
    void getPlaybackCommands().togglePlayPause("immersive");
  },
  previousImmersive: () => { getPlaybackCommands().previous(); },
  nextImmersive: () => { getPlaybackCommands().next(); },
  openVideo: openBilibiliVideo,
  addPlaylist: track => { if (track) choosePlaylistAndAdd(track); },
  volume: value => applyVolume(value),
  seekStart: () => getPlaybackDisplayActions().setSeeking(true),
  preview: value => { getPlaybackDisplayActions().setSeeking(true); updateProgress(Number(value)); },
  seek: value => getPlaybackCommands().seekSlider(Number(value)),
});
installSettingsCallbacks({normalization: enabled => {
  try {
    applyLoudnessNormalization(enabled);
  } finally {
    if (loudnessNormalizationToggle.checked) showLoudnessNormalizationDialog();
  }
}});

getPlaybackMedia().subscribe("timeupdate", () => {
  if (!getPlaybackDisplaySnapshot().isSeeking) {
    updateProgress();
    syncMediaSessionPosition();
  } else {
    getPlaybackDisplayActions().observeMedia(getPlaybackMedia().getObservation());
  }
});
getPlaybackMedia().subscribe("durationchange", () => {
  updateProgress();
  syncMediaSessionPosition();
});
getPlaybackMedia().subscribe("loadedmetadata", () => {
  updateProgress();
  syncMediaSessionPosition();
});
getPlaybackMedia().subscribe("play", () => {
  updatePlayPauseButton();
  syncMediaSessionPlaybackState("playing");
});
getPlaybackMedia().subscribe("pause", () => {
  updatePlayPauseButton();
  syncMediaSessionPlaybackState("paused");
});
getPlaybackMedia().subscribe("ended", () => {
  updatePlayPauseButton();
  syncMediaSessionPlaybackState("none");
});
getPlaybackMedia().subscribe("emptied", () => {
  getPlaybackDisplayActions().setSeeking(false);
  updateProgress(getQualitySwitchIntent()?.position ?? 0);
  updatePlayPauseButton();
  syncMediaSessionPlaybackState("none");
});

initializeAccentColor();
initializeTrackColumnPreferences();
initializeShortcutSettings();
getSettingsActions().restoreAudioQuality();
applyTheme(readSettingsPreference(THEME_KEY), false);
applyVolume(localStorage.getItem(VOLUME_KEY), false);
initializeLoudnessNormalization();
updateProgress(0);
updatePlayPauseButton();
syncImmersiveTrack();
registerMediaSessionActionHandlers();
installSettingsCallbacks({
  batteryStatus: () => getBatteryOptimizationStatus(),
  requestBattery: () => { void requestBatteryExemption(); },
  openBatterySettings: () => { void openBatterySettings(); },
});
initializeTaskbarControls();
initializeGlobalShortcutControls();
void restoreBackground().finally(() => {
  try {
    const importResult = sessionStorage.getItem("bili-music-import-result");
    if (importResult) {
      sessionStorage.removeItem("bili-music-import-result");
      getSettingsActions().setNotice(importResult);
    }
  } catch {}
});
restoreStreamSource();
}

export { getPlaybackCommands, isLoudnessNormalizationEnabled, setActiveView, setNormalizationGain, startAppearance };

export type { SettingsDom };
