import { installPageCallbacks, pageCallbacks } from "../../app/root-controls.ts";
import { clearSavedSearchHistory } from "../search/search.ts";
import { IMPORT_RESULT_KEY, installSettingsCallbacks, initializeTrackColumnPreferences, notifySyncCompleted } from "./root-settings.ts";
import { isAndroid, isTouch } from "../../platform/viewport.ts";
import { mobileBack, showMobileTab, showSidebarPage } from "../../app/mobile-nav.ts";
import { accountCallbacks } from "../account/account-port.ts";
import { clearAiKeyDraft, clearSyncPasswordDraft, readAiKeyDraft, readSyncPasswordDraft } from "../../platform/draft-ports.ts";
import { installPlaybackCallbacks } from "../playback/root-playback.ts";
import { createPlaybackCommands } from "../playback/playback-commands.ts";
import { effectivePlaybackVolume } from "../playback/playback-settings-state.ts";
import { createMediaAdapter, createMediaSessionAdapter } from "../../platform/media-adapter.ts";
import { normalizeSettingsAccent } from "./settings-state.ts";
import type { SettingsCategory, SettingsSnapshot } from "./settings-state.ts";
import { readSettingsPreference } from "./settings-adapter.ts";
import { readShuffleCollectionPrefs } from "../playback/playback-policy.ts";
import { clearPlaybackNotice } from "../playback/playback-notice.ts";
import { remote } from "../playback/remote-playback.ts";
import { markIntroSeen, reviewFrom } from "../home/intro-startup.ts";
import { getApplicationStore } from "../home/home.ts";
import { choosePlaylistAndAdd, confirmAiKeyDeletion } from "../library/library-ui.ts";
import { advancePageWithinCurrentBv, clearPendingResume, getQualitySwitchIntent, getQueueSnapshot, getSessionSnapshot, holdPlaybackState, playNext, playPrevious, refreshTrackLoudness, resumePendingPlayback, retreatPageWithinCurrentBv, setRecoveryIntent, showLoudnessDialog, switchCurrentAudioQuality } from "../playback/playback-core.ts";
import { refreshPresentation } from "../../app/presentation-refresh.ts";
import { cancelDynamicThemePreparation, prepareDynamicTheme, prepareImageTheme } from "./dynamic-background.ts";
import { finishSettingsPanelTransition, prepareSettingsPanel, renderSettingsSnapshot } from "./settings-view.ts";
import { renderPlaybackSettingsSnapshot } from "../playback/playback-settings-view.ts";
import { renderPlaybackMediaSession } from "../playback/playback-display-view.ts";
import { setPlaybackStatus } from "../playback/playback-messages.ts";
import { playingIdentity } from "../../shared/track-utils.ts";
import { stageCallbacks } from "../immersive/stage-port.ts";
type ShortcutAction = keyof CommandContract.ShortcutBindings;
type Unlisten = Awaited<ReturnType<TauriEventApi["listen"]>>;




















const { invoke: invokeAppearance } = window.__TAURI__.core;

const THEME_KEY = "bilibili-music.theme";
const ACCENT_COLOR_KEY = "bilibili-music.accent-color";
const VOLUME_KEY = "bilibili-music.volume";
// 全局快捷键步长独立于滑块，方便 live 调整每次按键的幅度。
const GLOBAL_SHORTCUT_VOLUME_STEP = 0.05;
/** 旧版在这里存 true 或 false，现在存 off、standard、light。 */
const LOUDNESS_KEY = "bilibili-music.loudness-normalization";
let playbackSettingsMounted = false;
let playbackSettingsMedia: ReturnType<typeof createMediaAdapter> | null = null;
let normalizationFade: { timer: number; gain: number } | null = null;

const root = document.documentElement;
const navItems = [...document.querySelectorAll<HTMLButtonElement & { dataset: DOMStringMap & { view: string } }>(".nav-item[data-view]")];
const homeView = document.querySelector<HTMLElement>("#view-home")!;
const searchView = document.querySelector<HTMLElement>("#view-search")!;
const favoritesView = document.querySelector<HTMLElement>("#view-favorites")!;
const playlistsView = document.querySelector<HTMLElement>("#view-playlists")!;
const settingsView = document.querySelector<HTMLElement>("#view-settings");
const settingsModal = document.querySelector<HTMLDivElement>("#settings-modal");
const openSettingsButton = document.querySelector<HTMLButtonElement>("#open-settings-button")!;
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

let playbackDisplayMounted = false;



function settingsHost() { return document.querySelector<HTMLElement>("#view-settings") ?? settingsView ?? settingsModal; }
function settingsDom() { return {root,navItems,homeView,searchView,favoritesView,playlistsView,settingsView:settingsHost(),settingsModal,openSettingsButton}; }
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
  return document.querySelector?.<HTMLButtonElement>(`[data-shortcut-action="${action}"]`)
    ?? shortcutRecordButtons.find((button) => button.dataset.shortcutAction === action);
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
    let matched = store.getState().lyricsDisplay.resolvedTrack;
    const render = () => {
      // 歌词播了一会儿才认出歌手，或换歌撤下时，系统媒体跟着改。
      const { resolvedTrack } = store.getState().lyricsDisplay;
      if (resolvedTrack !== matched) { matched = resolvedTrack; syncMediaSessionTrack(store.getState().playbackDisplay.currentTrack, true); }
      const state = store.getState().playbackDisplay;
      if (state === previous) return;
      renderPlaybackMediaSession(state, previous, {
        setTrack: track => withMediaSession(session => createMediaSessionAdapter(session, init => new MediaMetadata(init)).setTrack(track)),
        setPlaybackState: state => withMediaSession(session => createMediaSessionAdapter(session, init => new MediaMetadata(init)).setPlaybackState(state)),
        setPosition: position => withMediaSession(session => createMediaSessionAdapter(session, init => new MediaMetadata(init)).setPosition(position)),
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

function syncMediaSessionTrack(track: CurrentTrackDetail, onlyChanged = false) {
  const { lyricsDisplay, playbackDisplay, playbackSession } = getApplicationStore().getState();
  const { title, artist } = playingIdentity({ ...track, actionTrack: playbackDisplay.currentTrack.actionTrack }, playbackSession.currentPages.length > 1, lyricsDisplay.resolvedTrack);
  if (onlyChanged && playbackDisplay.track?.title === title && playbackDisplay.track.uploader === artist) return;
  getPlaybackDisplayActions().setTrack({ ...track, title, uploader: artist });
}

function syncMediaSessionPlaybackState(state: MediaSessionPlaybackState) {
  getPlaybackDisplayActions().setSessionState(state);
}

function syncMediaSessionPosition() {
  // 安卓系统进度由 Media3 发布，网页只提交一次进度显示。
  if (isAndroid()) return;
  getPlaybackDisplayActions().observePosition(getPlaybackMedia().getObservation());
}

function changeAudioQuality(value: string) {
  const before = getApplicationStore().getState().settings.audioQuality;
  getSettingsActions().setAudioQuality(value);
  // 安卓改了偏好会自动同步过去，没改就是要重试刚才降级的那一档。
  if (isAndroid()) { if (value === before) remote({ kind: "retryQuality" }); }
  else void switchCurrentAudioQuality(getApplicationStore().getState().settings.audioQuality);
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
    setRecoveryIntent,
    waitingForNetwork: () => getPlaybackDisplaySnapshot().waitingForNetwork,
    diagnostic: (kind, message) => window.recordPlaybackDiag?.(kind, message),
    status: message => { setPlaybackStatus(message); },
  });
}

function shouldForwardMediaSessionAction(action: string, paused: boolean) {
  return action === "play" ? paused : action === "pause" && !paused;
}

function registerMediaSessionActionHandlers() {
  withMediaSession((mediaSession) => {
    const controls = createMediaSessionAdapter(mediaSession, init => new MediaMetadata(init));
    controls.setActionHandler("play", () => {
      window.recordPlaybackDiag?.("external-control", "Media Session play");
      if (shouldForwardMediaSessionAction("play", getPlaybackCommands().isPaused())) {
        void getPlaybackCommands().togglePlayPause();
      } else {
        window.recordPlaybackDiag?.("external-control", "Media Session play ignored: already playing");
      }
    });
    controls.setActionHandler("pause", () => {
      window.recordPlaybackDiag?.("external-control", "Media Session pause");
      if (shouldForwardMediaSessionAction("pause", getPlaybackCommands().isPaused())) {
        void getPlaybackCommands().togglePlayPause();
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
      void getPlaybackCommands().togglePlayPause();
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
      void getPlaybackCommands().togglePlayPause();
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

let immersiveFrame: number | null = null;
function openImmersive() {
  if (immersiveFrame !== null) return;
  const currentTrack = getApplicationStore().getState().playbackDisplay.currentTrack;
  if (!currentTrack.hasCurrent && !playerAudio.currentSrc && !(isTouch() && getApplicationStore().getState().playbackQueue.queue.length)) {
    setPlaybackStatus("请先从队列中选择一首歌曲。");
    return;
  }
  // 触屏由弹簧画首帧，进度沿用播放条的同一份快照，无需先排出一版隐藏页面。
  if (isTouch()) return getPlaybackDisplayActions().showImmersive(true);
  syncImmersiveTrack();
  getPlaybackDisplayActions().showImmersive();
  immersiveFrame = requestAnimationFrame(() => {
    immersiveFrame = null;
    getPlaybackDisplayActions().setImmersiveOpen(true);
  });
}

function closeImmersive() {
  if (immersiveFrame !== null) { cancelAnimationFrame(immersiveFrame); immersiveFrame = null; }
  const focused = immersivePlayer.contains(document.activeElement);
  getPlaybackDisplayActions().setImmersiveOpen(false);
  if (focused) openImmersiveButton.focus({ preventScroll: true });
}

function openSettings(category?: SettingsCategory) {
  const session = getSettingsSnapshot().session;
  if (session.panelOpen && !category && session.mobileDetailOpen) {
    cancelShortcutRecording();
  }
  prepareSettingsPanel(settingsDom());
  restoreStreamSource();
  restoreAudioCacheSettings();
  refreshAudioCacheUsage();
  const { order, limit } = readShuffleCollectionPrefs();
  getSettingsActions().restoreCollection(order, limit === 0 ? "all" : String(limit));
  restoreAiConfig();
  restoreSyncConfig();
  if (category) {
    getSettingsActions().openCategory(category, true);
  } else {
    getSettingsActions().openCategory(undefined, false);
  }
}

async function restoreAudioCacheSettings() { await getSettingsActions().restoreCache(); }

async function refreshAudioCacheUsage() { await getSettingsActions().refreshCacheUsage(); }

function closeSettings() {
  cancelShortcutRecording();
  getSettingsActions().panel(false);
}

function setActiveView(view: string) {
  cancelShortcutRecording();
  if (getApplicationStore().getState().collection.active) getApplicationStore().actions.collection.close();
  getSettingsActions().navigate(view);
  window.dispatchEvent(new CustomEvent("bilibili-music-viewchange", { detail: { view } }));
}

function readAccentColor() {
  return normalizeSettingsAccent(readSettingsPreference(ACCENT_COLOR_KEY));
}

function applyAccentColor(value: unknown, persist = true) { getSettingsActions().setAccent(value, root.dataset.theme, persist); }

function initializeAccentColor() {
  installSettingsCallbacks({accent: value => applyAccentColor(value)});
  applyAccentColor(readAccentColor(), false);
  // 背景图解码或重新取样可能在主题提交之后改变亮暗方案。
  new MutationObserver(() => applyAccentColor(getSettingsSnapshot().accentColor, false))
    .observe(root, { attributes: true, attributeFilter: ["data-theme", "data-image-scheme"] });
}

function applyTheme(theme: string | null, persist = true) { getSettingsActions().setTheme(theme, persist); }

function setGlassBlur(value: unknown, persist = true) { getSettingsActions().setSlider("blur", value, persist); }


function setBackgroundDim(value: unknown, persist = true) { getSettingsActions().setSlider("dim", value, persist); }

function resetBackground({ clearStorage = true } = {}) { getSettingsActions().resetBackground({ clearStorage }); }

async function restoreBackground() { await getSettingsActions().restoreBackground(); }

async function restoreStreamSource() { await getSettingsActions().restoreSource(); }




function selectedAiApiFormat() {
  return getSettingsSnapshot().ai.apiFormat;
}

async function restoreAiConfig() {
  if (!aiBaseUrlInput || !aiModelInput || !aiApiKeyInput || !aiConfigStatus) return;
  await getSettingsActions().restoreAi();
}

async function saveAiConfig() {
  if (!aiBaseUrlInput || !aiModelInput || !aiApiKeyInput || !saveAiConfigButton || !aiConfigStatus) return;
  const input = () => ({ apiFormat: selectedAiApiFormat(), baseUrl: aiBaseUrlInput.value, model: aiModelInput.value, apiKey: readAiKeyDraft() });
  await getSettingsActions().saveAi(input(), input, () => window.dispatchEvent(new Event("ai-config-updated")));
}

async function testAiConnection() {
  if (!testAiConnectionButton || !aiConfigStatus || !aiBaseUrlInput || !aiModelInput || !aiApiKeyInput) return;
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
  getPlaybackSettingsActions().setUserVolume(safeValue, normalizationFade?.gain);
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

function setNormalizationGain(gain: unknown, fadeMs = 250) {
  const { userVolume } = getPlaybackSettingsSnapshot();
  const from = normalizationFade?.gain ?? (userVolume > 0 ? Math.min(1, getPlaybackMedia().getVolume() / userVolume) : 1);
  if (normalizationFade) window.clearTimeout(normalizationFade.timer);
  normalizationFade = null;
  getPlaybackSettingsActions().setGain(gain);
  const target = effectivePlaybackVolume({ ...getPlaybackSettingsSnapshot(), userVolume: 1 });
  if (from === target || !userVolume) return;
  if (fadeMs <= 0 || (fadeMs <= 250 && document.visibilityState === "hidden")) {
    getPlaybackSettingsActions().applyEffectiveVolume(userVolume * target);
    return;
  }

  // 托盘中动画帧会暂停。按倍率过渡，每步使用滑块的最新值。
  const fade = { gain: from, timer: 0 };
  normalizationFade = fade;
  let previous = performance.now(), elapsed = 0;
  const step = () => {
    const now = performance.now();
    // 后台定时器可能被节流，避免一次跨过整个长渐变。
    elapsed += Math.min(now - previous, Math.max(250, fadeMs / 5));
    previous = now;
    const done = elapsed >= fadeMs;
    fade.gain = done ? target : from + (target - from) * (elapsed / fadeMs);
    getPlaybackSettingsActions().applyEffectiveVolume(getPlaybackSettingsSnapshot().userVolume * fade.gain);
    if (done) normalizationFade = null;
    else fade.timer = window.setTimeout(step, 40);
  };
  fade.timer = window.setTimeout(step, 40);
}

function isLoudnessEnabled() {
  return getPlaybackSettingsSnapshot().loudnessMode !== "off";
}

function applyLoudnessMode(mode: CommandContract.LoudnessMode) {
  const before = getPlaybackSettingsSnapshot().loudnessMode;
  getPlaybackSettingsActions().setLoudnessMode(mode);
  // 标准和较轻共用当前歌曲的响度结果，只换算音量，不重新查询。
  if (!isAndroid() && (before === "off" || mode === "off")) refreshTrackLoudness(250);
  else setNormalizationGain(getPlaybackSettingsSnapshot().normalizationGain, 250);
  try {
    localStorage.setItem(LOUDNESS_KEY, mode);
  } catch (error) {
    console.warn("loudness setting save failed:", error);
  }
}

function initializeLoudness() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(LOUDNESS_KEY);
  } catch (error) {
    console.warn("loudness setting read failed:", error);
  }
  getPlaybackSettingsActions().setLoudnessMode(saved === "off" || saved === "false" ? "off" : saved === "light" ? "light" : "standard");
  setNormalizationGain(1, 0);
  if (!isAndroid()) refreshTrackLoudness();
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
installPageCallbacks({ playlist: id => { setActiveView("playlists"); getApplicationStore().actions.library.choosePlaylist(id); } });
for (const item of navItems) {
  item.addEventListener("click", () => {
    if (isTouch()) return showSidebarPage(item.dataset.view === "playlists" ? "library" : item.dataset.view);
    const state = getApplicationStore().getState();
    if (item.dataset.view === "search" && state.settings.session.currentView === "search" && !state.collection.active) {
      pageCallbacks.scrollSearchToTop();
      return;
    }
    if (item.dataset.view === "playlists") getApplicationStore().actions.library.showPlaylistOverview();
    setActiveView(item.dataset.view);
  });
}

openSettingsButton.addEventListener("click", () => {
  openSettings();
  void getApplicationStore().actions.account.hydrateStatus();
});

let backgroundRestoration: Promise<void> | undefined;
let themeSwitchVersion = 0;
let themeSwitchFrame: number | null = null;

function changeThemeWithArrow(event: KeyboardEvent) {
  const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
    : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!direction) return;
  const group = event.currentTarget as HTMLElement;
  const choices = [...group.querySelectorAll<HTMLButtonElement & { dataset: { themeOption: string } }>("[data-theme-option]")];
  const index = choices.findIndex(choice => choice === event.target);
  if (index < 0) return;
  event.preventDefault();
  const choice = choices[(index + direction + choices.length) % choices.length];
  choice.focus();
  void switchTheme(choice.dataset.themeOption);
}

async function switchTheme(theme: string) {
  const ticket = ++themeSwitchVersion;
  cancelDynamicThemePreparation();
  if (theme === getSettingsSnapshot().theme) {
    getSettingsActions().setTheme(theme);
    return;
  }
  let image: ((dim: number) => void) | undefined;
  if (theme === "image") {
    await backgroundRestoration;
    if (ticket !== themeSwitchVersion) return;
    let source = getSettingsSnapshot().background?.dataUrl ?? "";
    while (true) {
      const prepare = await prepareImageTheme(source);
      if (ticket !== themeSwitchVersion) return;
      const current = getSettingsSnapshot();
      const next = current.background?.dataUrl ?? "";
      if (source === next) {
        image = prepare;
        break;
      }
      source = next;
    }
  }
  if (theme === "dynamic") {
    while (true) {
      const prepare = await prepareDynamicTheme();
      if (!prepare || ticket !== themeSwitchVersion) return;
      if (prepare()) break;
    }
  }
  if (themeSwitchFrame !== null) cancelAnimationFrame(themeSwitchFrame);
  root.classList.add("theme-switching");
  themeSwitchFrame = requestAnimationFrame(() => {
    themeSwitchFrame = requestAnimationFrame(() => {
      themeSwitchFrame = null;
      root.classList.remove("theme-switching");
    });
  });
  getSettingsActions().setTheme(theme, true, image);
  // Measure the new surface layout after the synchronous settings projection.
  refreshPresentation();
}

installSettingsCallbacks({
  selectCategory: (category, mobileDetail) => {
    cancelShortcutRecording();
    getSettingsActions().selectCategory(category, mobileDetail);
    if (category === "playback") void getApplicationStore().actions.account.hydrateStatus();
  },
  mobileBack: () => {
    cancelShortcutRecording();
    getSettingsActions().setMobileDetailOpen(false);
  },
  closeSettings: () => closeSettings(),
  openAccount: () => accountCallbacks.open(),
  showIntro(kind) {
    markIntroSeen();
    getApplicationStore().actions.setIntro({ kind, from: kind === "news" ? reviewFrom() : null, page: 1 });
  },
  introPage(page) {
    const store = getApplicationStore(), intro = store.getState().home.intro;
    if (intro) store.actions.setIntro(page ? { ...intro, page } : null);
  },
  async introLink(target) {
    const url = "https://github.com/Jmiao11/bili-music/" + (target === "notes" ? "blob/master/CHANGELOG.md" : "issues");
    try { await invokeAppearance("open_comment_link", { url }); }
    catch (error) { setPlaybackStatus("无法打开链接：" + String(error)); }
  },
  checkUpdate: () => { void getApplicationStore().actions.checkForUpdate({ manual: true }); },
  openUpdateDownload: () => { void getApplicationStore().actions.openUpdateDownload(); },
  theme: switchTheme, themeKey: changeThemeWithArrow, slider: (kind,value) => { if(kind === "blur") setGlassBlur(value); else setBackgroundDim(value); },
  chooseBackground: async () => { await getSettingsActions().chooseBackground(() => switchTheme("image")); }, resetBackground: () => resetBackground(),
  deleteAiKey: () => confirmAiKeyDeletion(() => {
    void getSettingsActions().deleteAiKey(() => window.dispatchEvent(new Event("ai-config-updated")));
  }),
  saveAi: saveAiConfig, testAi: testAiConnection, aiFormat: value => getSettingsActions().setAiFormat(value),
  aiProvider: value => getSettingsActions().setAiProvider(value), aiBaseUrl: value => getSettingsActions().setAiBaseUrl(value),
  saveSync: saveSyncConfig, testSync: testSyncConnection, syncNow: runSyncNow, clearSync: clearSyncConfig,
  syncAutoSettings: (enabled, minutes) => getSettingsActions().setSyncAutoSettings(enabled, minutes),
  source: async value => { await getSettingsActions().changeSource(value); }, quality: changeAudioQuality, cache: (enabled, maxBytes) => getSettingsActions().saveCache(enabled, maxBytes),
  collection: (kind,value) => getSettingsActions().saveCollection(kind,value), clearCache: async () => { await getSettingsActions().clearCache(); },
});
window.addEventListener("bilibili-music-audio-cache-updated", () => {
  void getApplicationStore().actions.recent.refreshCache();
  if (getSettingsSnapshot().session.panelOpen) refreshAudioCacheUsage();
});
installSettingsCallbacks({ lyricsSource: (name, value) => getSettingsActions().setLyricsPreference(name, value) });

installSettingsCallbacks({clearHistory: async () => {
  getSettingsActions().setDataBusy("history", true);
  getSettingsActions().setNotice("正在清空搜索历史…", "progress");
  try {
    const items = await invokeAppearance("clear_search_history");
    await clearSavedSearchHistory(items.length ? async () => {
      await invokeAppearance("restore_search_history", { items });
      getSettingsActions().setNotice("搜索历史已恢复。", "success");
    } : undefined);
    getSettingsActions().setNotice("搜索历史已清空。", "success");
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
    getSettingsActions().setNotice(saved ? `已导出到：${saved}` : "", "success", true);
  } catch (error) {
    getSettingsActions().setNotice(`导出失败：${error}`);
  } finally {
    getSettingsActions().setDataBusy("backupExport", false);
  }
}});

let exportingDiagnostics = false;
installSettingsCallbacks({exportDiagnostics: async () => {
  if (exportingDiagnostics) return;
  exportingDiagnostics = true;
  try {
    const saved = await invokeAppearance("export_diagnostics");
    getSettingsActions().setNotice(saved ? `已导出到：${saved}` : "", "success", true);
  } catch (error) {
    getSettingsActions().setNotice(`导出失败：${error}`);
  } finally {
    exportingDiagnostics = false;
  }
}});

let importPendingRestart = false;
installSettingsCallbacks({importData: async () => {
  const syncConfigured = getSettingsSnapshot().sync.configured;
  const queue = isAndroid() ? "" : "播放队列、";
  const ok = window.confirm(syncConfigured
    ? `导入会把资料库恢复成备份的样子，下次同步时也会同步到其他设备。导入会覆盖当前的收藏、歌单、听歌记录、${queue}AI 配置与背景，且不可撤销。确定继续？`
    : `导入会用所选备份覆盖当前的收藏、歌单、听歌记录、${queue}AI 配置与背景，且不可撤销。确定继续？`);
  if (!ok) return;
  getSettingsActions().setDataBusy("backupImport", true);
  await holdPlaybackState(true);
  try {
    const result = await invokeAppearance("import_data");
    if (result) {
      let message = typeof result === "string" ? result : result.message;
      if (typeof result !== "string" && result.backgroundPath) {
        try { localStorage.setItem("bilibili-music.background-path", result.backgroundPath); }
        catch { message += " 背景已导入，但未能保存显示设置。"; }
      }
      try { sessionStorage.setItem(IMPORT_RESULT_KEY, message); } catch {}
      getSettingsActions().setNotice(`${message} 正在刷新…`, "progress");
      window.location.reload();
      return;
    }
    getSettingsActions().setNotice("");
  } catch (error) {
    const message = String(error);
    if (message.includes("稍后会自动完成")) importPendingRestart = true;
    getSettingsActions().setNotice(importPendingRestart ? `${message} 请重新打开应用。` : message, importPendingRestart ? "restart" : "error");
  }
  if (!importPendingRestart) holdPlaybackState(false);
  getSettingsActions().setDataBusy("backupImport", false);
}});

installPlaybackCallbacks({
  openImmersive, closeImmersive,
  immersiveSettled: () => {
    if (!getApplicationStore().getState().playbackDisplay.presentation.immersiveOpen) getPlaybackDisplayActions().hideImmersive();
  },
  immersiveBackdrop: event => {
    if ((event.target as HTMLElement).dataset.closeImmersive === "true") closeImmersive();
  },
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !event.defaultPrevented) {
    if (event.target instanceof Element && event.target.closest('.ds-listbox, button[role="combobox"][aria-expanded="true"]')) return;
    if (immersivePlayer.classList.contains("is-open")) {
      if (!stageCallbacks.retreat()) closeImmersive();
      return;
    }
    const state = getApplicationStore().getState();
    if (state.library.session.open || state.pages.modal !== null) return;
    if (state.settings.session.panelOpen) {
      if (isTouch()) {
        if (!mobileBack()) showMobileTab("home");
        return;
      }
      const mobile = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 760px)").matches;
      if (mobile && state.settings.session.mobileDetailOpen) {
        cancelShortcutRecording();
        getSettingsActions().setMobileDetailOpen(false);
      } else {
        closeSettings();
      }
    }
  }
});
window.addEventListener("bilibili-music-trackchange", (event) => {
  const { actions } = getApplicationStore();
  actions.playbackDisplay.setCurrentTrack(event.detail, actions.playbackQueue.activeTrack());
  syncImmersiveTrack();
  syncMediaSessionTrack(event.detail);
});

// 安卓的 currentSrc 按 BV 和分 P 区分曲目，电脑换音质会换地址但播放请求不变。
const seekTarget = () => isAndroid() ? getPlaybackMedia().getCurrentSource() : getApplicationStore().getState().playbackRequest.requestVersion;
let pressedTarget: string | number | undefined;
const seekChanged = () => pressedTarget !== undefined && pressedTarget !== seekTarget();
function restoreSeekProgress() {
  if (getPlaybackDisplaySnapshot().isSeeking) getPlaybackDisplayActions().setSeeking(false);
  updateProgress();
}
function finishSeek(time?: number) {
  const changed = seekChanged();
  pressedTarget = undefined;
  if (changed) return restoreSeekProgress();
  if (!getPlaybackDisplaySnapshot().isSeeking) return;
  if (time === undefined) return restoreSeekProgress();
  getPlaybackCommands().seekSlider(time);
}

installPlaybackCallbacks({
  qualityChoose: changeAudioQuality,
  toggle: () => { void getPlaybackCommands().togglePlayPause(); },
  toggleImmersive: () => {
    window.recordPlaybackDiag?.("external-control", "immersive button");
    void getPlaybackCommands().togglePlayPause();
  },
  previousImmersive: () => { getPlaybackCommands().previous(); },
  nextImmersive: () => { getPlaybackCommands().next(); },
  openVideo: openBilibiliVideo,
  addPlaylist: track => { if (track) choosePlaylistAndAdd(track); },
  volume: value => applyVolume(value),
  seekStart: () => { pressedTarget = seekTarget(); getPlaybackDisplayActions().setSeeking(true); },
  preview: value => {
    if (seekChanged()) return restoreSeekProgress();
    getPlaybackDisplayActions().setSeeking(true);
    updateProgress(Number(value));
  },
  seek: value => finishSeek(Number(value)),
  cancelSeek: event => finishSeek(event.pointerType === "touch" ? undefined : (event.target as HTMLInputElement).valueAsNumber),
});
installSettingsCallbacks({loudness: mode => {
  const wasOff = !isLoudnessEnabled();
  try {
    applyLoudnessMode(mode);
  } finally {
    if (wasOff && mode !== "off") showLoudnessDialog();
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
getSettingsActions().restoreLyricsPreferences();
applyTheme(readSettingsPreference(THEME_KEY), false);
applyVolume(readSettingsPreference(VOLUME_KEY), false);
initializeLoudness();
updateProgress(0);
updatePlayPauseButton();
syncImmersiveTrack();
registerMediaSessionActionHandlers();
initializeTaskbarControls();
initializeGlobalShortcutControls();
backgroundRestoration = restoreBackground();
void backgroundRestoration.finally(() => {
  try {
    const importResult = sessionStorage.getItem(IMPORT_RESULT_KEY);
    if (importResult) {
      sessionStorage.removeItem(IMPORT_RESULT_KEY);
      getSettingsActions().setNotice(importResult, importResult.includes("未能保存显示设置") ? "error" : "success");
    }
  } catch {}
});
restoreStreamSource();
}

export { getPlaybackCommands, isLoudnessEnabled, openSettings, setActiveView, setNormalizationGain, startAppearance };

export type { SettingsDom };
