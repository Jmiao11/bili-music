import {revealPlaybackBar} from "../../app/shell-stages.ts";
import { recentPage } from "../recent/recent-state.ts";
import { installPageCallbacks } from "../../app/root-controls.ts";
import { readSearchDraft } from "../../platform/draft-ports.ts";
import { installPlaybackCallbacks } from "./root-playback.ts";
import { findEnabledPageIndex, isPageDisabled, pickRandomEnabledPageIndex } from "../pages/page-selection.ts";
import { buildDisplayTrack, displaySongTitle, displayThumbnailUrl, formatDuration, isBvId, isVideoFault, normalizeTrack, normalizeVideoPage, playbackFailureMessage, playbackTrackSnapshot, shouldOpenPastedBvPages, songTitle, unavailableTrackReason } from "../../shared/track-utils.ts";
import type { SearchPageCommit } from "../search/search-state.ts";
import { invoke } from "../../platform/runtime-api.ts";
import { audio, resumePlayPauseButton } from "../../platform/main-window-refs.ts";
import { LOOP_MODES, MAX_AUDIO_RECOVERIES, MAX_CONSECUTIVE_RESOLVE_FAILURES, PLAYBACK_STATE_SAVE_INTERVAL_MS } from "../../shared/controller-runtime.ts";
import { HIRES_AUDIO_ID, audioFailure, createProgressRecorder, environmentFailure, isHiresDecodeError, lufsToGain, playUntilError, progressPageMatches, readShuffleCollectionPrefs, remembersProgress, shouldRecoverAudio, sourceUnloadable } from "./playback-policy.ts";
import { clearPlaybackNotice, offerUndo, showPlaybackNotice } from "./playback-notice.ts";
import { connectRemotePlayback, remote } from "./remote-playback.ts";
import { isAndroid } from "../../platform/viewport.ts";
import type { PageSelection } from "../tracks/track-list-model.ts";
import { activeQueueTrack, sameQueue } from "./playback-queue-state.ts";
import type { QueueInput } from "./playback-queue-state.ts";
import { getApplicationStore } from "../home/home.ts";
import { clearLibraryUnavailable, getLibrarySnapshot, markLibraryUnavailable, openLoudnessModal, renderLibraryViews } from "../library/library-ui.ts";
import { openCurrentPagesModal } from "../pages/video-pages.ts";
import { appendSearchDisplay, fillSearchMetadata, getSearchSnapshot, recognizeSearchBv, renderSearchResults, resetSearchForBv, runSearch, setSearchPlaybackBusy } from "../search/search.ts";
import { getPlaybackCommands, isLoudnessNormalizationEnabled, setNormalizationGain } from "../settings/appearance.ts";
import { seekToRememberedProgress } from "../../platform/media-adapter.ts";
import { setPlaybackStatus } from "./playback-messages.ts";
type PlaybackStartPage = Partial<Omit<CommandContract.VideoPage, "page" | "cid"> & Pick<CommandContract.PlaybackState, "page" | "cid">>;

let cacheRequestPromise: Promise<void> | null = null;
let recoveryPromise: Promise<void> | null = null;
let recoveredAt = 0;

type AudioSource = Pick<CommandContract.AudioResponse, "audioUrl" | "audioId" | "isFallback"> & {
  availableAudioIds?: readonly number[];
};
type SourcePosition = { position: number; playing: boolean };
type QualitySourceSwap = {
  version: number;
  choice: number;
  sourceUrl: string;
  intent: SourcePosition & { duration: number };
  waitingForPosition: boolean;
  done: Promise<void>;
};
let qualityChoice = 0;
let qualitySourceSwap: QualitySourceSwap | null = null;


function getRequestSnapshot() { return getApplicationStore().getState().playbackRequest; }
function getRequestActions() { return getApplicationStore().actions.playbackRequest; }

function getSessionSnapshot() { return getApplicationStore().getState().playbackSession; }
function getSessionActions() { return getApplicationStore().actions.playbackSession; }

function getQueueSnapshot() { return getApplicationStore().getState().playbackQueue; }
function getQueueActions() { return getApplicationStore().actions.playbackQueue; }

function currentTrackSnapshot() {
  const displayTrack = getQueueSnapshot().currentDisplayTrack;
  if (
    displayTrack &&
    getSessionSnapshot().currentPages.length > 1 &&
    getQueueSnapshot().currentIndex >= 0 &&
    getQueueSnapshot().currentIndex < getQueueSnapshot().queue.length
  ) {
    return {
      ...displayTrack,
      hasCurrent: true,
    };
  }

  const video = getQueueActions().activeTrack();
  return {
    bvid: video?.bvid ?? "",
    title: video?.title ?? "尚未播放",
    uploader: video?.uploader ?? "—",
    thumbnailUrl: displayThumbnailUrl(video?.thumbnailUrl ?? ""),
    durationSeconds: Number(video?.durationSeconds) || 0,
    hasCurrent:
      getQueueSnapshot().currentIndex >= 0 &&
      getQueueSnapshot().currentIndex < getQueueSnapshot().queue.length,
  };
}

function currentPlayableTrack(): CommandContract.TrackSnapshotInput | null {
  if (
    getQueueSnapshot().currentIndex < 0 ||
    getQueueSnapshot().currentIndex >= getQueueSnapshot().queue.length
  ) {
    return null;
  }
  const track = normalizeTrack(getQueueActions().activeTrack());
  return track.bvid ? track : null;
}

function resetCurrentPageState() {
  getSessionActions().setCurrentPages([]);
  getQueueActions().resetPage();

}

function hasMultipleCurrentPages() {
  return getSessionSnapshot().currentPages.length > 1;
}

function currentVideoPage() {
  if (!hasMultipleCurrentPages()) {
    return null;
  }
  return getSessionSnapshot().currentPages[getQueueSnapshot().currentPageIndex] ?? null;
}

function currentAudioCacheCid() {
  return currentVideoPage()?.cid ?? getSessionSnapshot().currentPages[0]?.cid ?? null;
}


async function loadPagesForCurrentVideo(video: CommandContract.TrackSnapshotInput, requestVersion: number, knownPage: PlaybackStartPage | null = null) {
  resetCurrentPageState();
  try {
    const pages = await invoke("get_video_pages", { bvId: video.bvid });
    if (!getRequestActions().isCurrent(requestVersion)) {
      return false;
    }
    getSessionActions().setCurrentPages((Array.isArray(pages) ? pages : [])
      .map(normalizeVideoPage)
      .filter((page) => page.cid > 0));
    getQueueActions().selectPage(0);
    // 队列里存的可能是上次播放那一 P 的名字，用这次读到的原视频标题更正。
    const title = pages?.[0]?.videoTitle?.trim();
    if (hasMultipleCurrentPages() && title) getQueueActions().fillTrackMetadata(getQueueSnapshot().currentIndex, { title });

  } catch (error) {
    let fallback: CommandContract.VideoPage[] = [];
    try {
      const cached = await invoke("get_cached_video_pages", { bvids: [video.bvid] });
      fallback = (cached?.[video.bvid]?.pages ?? []).map((page, index) => normalizeVideoPage({ ...page, durationSeconds: page.duration }, index)).filter(page => page.cid > 0);
    } catch { /* 磁盘缓存不可用时继续尝试已知分P。 */ }
    if (getRequestActions().isCurrent(requestVersion)) {
      if (!fallback.length && knownPage?.cid) {
        fallback = [normalizeVideoPage({ cid: knownPage.cid, page: knownPage.page ?? 1, part: knownPage.part ?? video.title, durationSeconds: knownPage.durationSeconds ?? video.durationSeconds }, 0)];
      }
      if (fallback.length) {
        getSessionActions().setCurrentPages(fallback);
        getQueueActions().selectPage(0);
        return true;
      }
      console.warn(`get_video_pages failed for ${video.bvid}; treating as single-P:`, error);
      resetCurrentPageState();
      showPlaybackNotice("分P列表获取失败，暂按单个视频播放。");
    }
  }
  return getRequestActions().isCurrent(requestVersion);
}

function emitCurrentTrackChanged() {
  const snapshot = currentTrackSnapshot();
  const cid = currentAudioCacheCid();
  const identity = JSON.stringify([snapshot.bvid, cid === null ? "page" : "cid", cid ?? getQueueSnapshot().currentPageIndex]);
  if (identity !== getSessionSnapshot().lastEmittedTrackIdentity) {
    getSessionActions().setTrackIdentity(identity);
    getSessionActions().setPlayRecorded(false);
    getSessionActions().setLoudnessAnalyzed(false);
    getSessionActions().setCacheRequested(false);
    cacheRequestPromise = null;
  }
  window.dispatchEvent(
    new CustomEvent("bilibili-music-trackchange", {
      detail: snapshot,
    }),
  );
}

function resetRandomRemaining() { getQueueActions().resetRandom(Math.random); }

function markRandomIndexPlayed(index: number) { getQueueActions().markPlayed(index); }

function stopAudioElement() {
  window.recordPlaybackDiag("stopAudioElement", String(new Error().stack ?? "").split("\n").slice(1, 5).join(" | "));
  saveRememberedProgress("flush", undefined, true);
  if (progressMedia && getApplicationStore().getState().playbackMessages.notice.action === "restart") clearPlaybackNotice();
  progressMedia = null;
  getRequestActions().invalidateAudio();
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}

async function cancelCurrentPlayback() {
  getRequestActions().beginRequest();
  stopAudioElement();
  setSearchPlaybackBusy(false);
  try {
    await invoke("cancel_prepare_audio");
  } catch {
    // There may be no active resolver to cancel.
  }
}

let playbackStateWrite: Promise<void> | null = null;
let pendingPlaybackClears = 0;
let closeSaveVersion = 0;
function enqueuePlaybackStateWrite(write: () => Promise<unknown>, errorMessage: string, immediate = false) {
  const previous = playbackStateWrite;
  const operation = previous && !immediate ? previous.then(write) : write();
  const handled = operation.then(
    () => {}, error => console.warn(errorMessage, error),
  );
  // A later clear must wait for both saves, even if the close save finishes first.
  const pending = previous && immediate ? Promise.all([previous, handled]).then(() => {}) : handled;
  playbackStateWrite = pending;
  void pending.then(() => { if (playbackStateWrite === pending) playbackStateWrite = null; });
  return pending;
}

function clearPendingResume() {
  getSessionActions().setPendingResume(null);
  getSessionActions().setResumeInProgress(false);
}

// 停在当前歌曲并记住位置；播放键、快捷键和点击当前歌曲都会从这里重新取流。
function holdForRetry(positionSeconds: number) {
  audio.pause();
  if (getSessionSnapshot().pendingResume) return;
  const page = currentVideoPage();
  const { page: number = null, cid = null } = page ?? getSessionSnapshot().currentPages[0] ?? {};
  getSessionActions().setPendingResume({ positionSeconds, page: number, cid, ...(page || positionSeconds > 0 ? {} : { startNewTrack: true }) });
}

function savePlaybackState() {
  persistPlaybackState(false);
}

function savePlaybackStateOnUnload() {
  saveRememberedProgress("flush");
  persistPlaybackState(true);
}

let progressMedia: { version: number; recorder: ReturnType<typeof createProgressRecorder> } | null = null;
let progressWrite: Promise<unknown> | null = null;
let progressRevision = 0;

function queueProgressChange(change: CommandContract.PlaybackProgressChange) {
  const write = () => invoke("update_playback_progress", { change });
  const operation = progressWrite ? progressWrite.then(write, write) : write();
  progressWrite = operation;
  const release = () => { if (progressWrite === operation) progressWrite = null; };
  void operation.then(release, () => { release(); console.warn("[playback-progress] write failed"); });
  return operation;
}

function readRememberedProgress(bvid: string) {
  const revision = progressRevision;
  const read = () => invoke("get_playback_progress", { bvid });
  const lookup = progressWrite ? progressWrite.then(read, read) : read();
  return lookup.then(
    value => revision === progressRevision ? value : null,
    () => { console.warn("[playback-progress] read failed"); return null; },
  );
}

function ownsProgressMedia(version: number, event?: Event, switching = false): boolean {
  const request = getRequestSnapshot();
  return request.activeAudioVersion === version &&
    (switching || request.requestVersion === version) &&
    request.activeAudioUrl === audio.currentSrc &&
    (!event || event.timeStamp >= request.audioActivatedAt);
}

function saveRememberedProgress(trigger: "tick" | "flush" | "ended", event?: Event, switching = false): void {
  if (!progressMedia || !ownsProgressMedia(progressMedia.version, event, switching)) return;
  const intent = getQualitySwitchIntent();
  if (intent && !switching) return;
  const change = progressMedia.recorder.sample({
    position: intent?.position ?? audio.currentTime,
    duration: intent?.duration ?? audio.duration,
    paused: audio.paused,
  }, getApplicationStore().getState().settings.playbackProgressMode, performance.now(), trigger);
  if (change) void queueProgressChange(change);
}

function flushPlaybackProgressOnClose(): Promise<void> | undefined {
  saveRememberedProgress("flush");
  const pending = progressWrite;
  if (!pending) return;
  return new Promise(resolve => {
    const timer = window.setTimeout(resolve, 500);
    const finish = () => { window.clearTimeout(timer); resolve(); };
    void pending.then(finish, finish);
  });
}

function clearRememberedProgress(): Promise<unknown> {
  remote({ kind: "clearProgress" });
  progressRevision++;
  if (progressMedia && ownsProgressMedia(progressMedia.version)) {
    progressMedia.recorder.discardAt(audio.currentTime);
    if (getApplicationStore().getState().playbackMessages.notice.action === "restart") clearPlaybackNotice();
  }
  return queueProgressChange({ kind: "clear" });
}

function restartRememberedPlayback(): void {
  if (remote({ kind: "restart" })) { clearPlaybackNotice(); return; }
  if (!progressMedia || !ownsProgressMedia(progressMedia.version) || getQualitySwitchIntent()) return;
  getPlaybackCommands().seekTo(0);
  void queueProgressChange(progressMedia.recorder.restart());
  clearPlaybackNotice();
}

// 导入备份期间保留磁盘上的播放状态；成功后页面随即刷新，当前队列不能再写回。
let playbackStateHeld = false;
function holdPlaybackState(held: boolean) {
  playbackStateHeld = held;
}

function persistPlaybackState(onUnload: boolean) {
  // 安卓由播放服务保存自己的队列和进度。
  if (playbackStateHeld || isAndroid()) return;
  getSessionActions().setLastSavedAt(Date.now());
  if (getQueueSnapshot().queue.length === 0) {
    pendingPlaybackClears++;
    void enqueuePlaybackStateWrite(() => invoke("clear_playback_state"), "clear playback state failed:")
      .then(() => { pendingPlaybackClears--; });
    return;
  }

  const page = currentVideoPage();
  const resume = getSessionSnapshot().pendingResume;
  const currentTime = getQualitySwitchIntent()?.position ?? Number(audio.currentTime);
  const hasCollections = getQueueSnapshot().queue.some(entry => entry.collection);
  const state: CommandContract.PlaybackState = {
    version: hasCollections ? 2 : 1,
    queue: hasCollections ? getQueueActions().persistedQueue() : getQueueSnapshot().queue.map(playbackTrackSnapshot),
    ...(hasCollections ? { traversal: getQueueActions().persistedTraversal() } : {}),
    currentIndex: Math.max(
      0,
      Math.min(getQueueSnapshot().currentIndex, getQueueSnapshot().queue.length - 1),
    ),
    positionSeconds: resume?.positionSeconds ??
      (getQueueSnapshot().queue[getQueueSnapshot().currentIndex]?.collection && getRequestSnapshot().activeAudioVersion !== getRequestSnapshot().requestVersion ? 0 : Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0),
    page: resume?.page ?? page?.page ?? null,
    cid: resume?.cid ?? page?.cid ?? null,
    savedAt: Math.floor(Date.now() / 1000),
  };
  const immediate = onUnload && pendingPlaybackClears === 0;
  if (immediate) closeSaveVersion++;
  const version = closeSaveVersion;
  enqueuePlaybackStateWrite(async () => {
    // An immediate close save supersedes snapshots still waiting to be sent.
    if (version === closeSaveVersion) await invoke("save_playback_state", { state });
  }, "save playback state failed:", immediate);
}

function renderPlaybackTrack(track: Pick<CommandContract.TrackSnapshotInput, "title" | "uploader" | "thumbnailUrl">) {
  const { queue, currentIndex } = getQueueSnapshot();
  const entry = queue[currentIndex], collection = entry?.collection;
  const videoTitle = collection ? collection.data.snapshot.items[collection.memberIndex]?.title ?? "" : entry?.title ?? "";
  getApplicationStore().actions.playbackDisplay.setRenderedTrack({
    title: track.title, uploader: track.uploader, thumbnailUrl: displayThumbnailUrl(track.thumbnailUrl), videoTitle,
    actionTrack: currentPlayableTrack(),
  });
}

function renderRestoredPlaybackUi(track: CommandContract.TrackSnapshotInput, positionSeconds: number, status = "已恢复上次播放，点击播放继续。") {
  const totalSeconds = Math.max(0, Number(track.durationSeconds) || 0);
  const safePosition = Math.max(
    0,
    Math.min(Number(positionSeconds) || 0, totalSeconds || Number(positionSeconds) || 0),
  );
  const sliderMax = Math.max(totalSeconds, safePosition);
  renderPlaybackTrack(track);
  getApplicationStore().actions.playbackDisplay.restoreProgress(safePosition, sliderMax, formatDuration(totalSeconds));
  setPlaybackStatus(status);
}

/** 播放服务记下的播放次数、进度和失效曲目并进资料库以后，重读受影响的两份。 */
function refreshAfterMerge(): void {
  void getApplicationStore().actions.recent.load(Date.now());
  void getApplicationStore().actions.library.loadLibrary();
}

let remoteIdentity = "", pastedBvid = "";
/** 播放服务的队列变了：换上它的队列和分 P，再走和电脑一样的换歌通知。 */
function showRemotePlayback({ queue, pages, state }: CommandContract.RemotePlaybackSnapshot): void {
  getQueueActions().restoreQueue(queue);
  getSessionActions().setCurrentPages(pages);
  const video = getQueueActions().activeTrack(), page = currentVideoPage(), cid = currentAudioCacheCid();
  getQueueActions().setDisplayTrack(video ? buildDisplayTrack(video, video, page) : null);
  updateQueueUi();
  renderLibraryViews();
  const track = currentTrackSnapshot();
  if (track.hasCurrent) {
    revealPlaybackBar();
    renderPlaybackTrack(track);
    // 重新打开时声音还没加载，进度条先停在上次的位置。
    if (!state.durationMs) getApplicationStore().actions.playbackDisplay.restoreProgress(state.positionMs / 1000, Math.max(track.durationSeconds, state.positionMs / 1000), formatDuration(track.durationSeconds));
    else getApplicationStore().actions.playbackDisplay.setTrackDuration(formatDuration(track.durationSeconds));
  } else getApplicationStore().actions.playbackDisplay.clearRenderedPlayback();
  emitCurrentTrackChanged();
  // 歌词等分 P 编号确定了再找。
  const identity = track.hasCurrent ? cid ? `${track.bvid}:${cid}` : remoteIdentity : "";
  if (identity !== remoteIdentity) {
    remoteIdentity = identity;
    window.dispatchEvent(new CustomEvent("bili-track-changed", { detail: identity && cid ? { bvid: track.bvid, cid } : { bvid: "", cid: 0 } }));
  }
  if (pastedBvid && track.bvid.toLowerCase() !== pastedBvid.toLowerCase()) pastedBvid = "";
  else if (pastedBvid && pages.length > 1) { pastedBvid = ""; openCurrentPagesModal(); }
}
const remoteStatus: Partial<Record<CommandContract.RemotePlaybackPhase, string>> = { loading: "正在解析音频…", playing: "在线播放中。", idle: "" };
function showRemotePhase(phase: CommandContract.RemotePlaybackPhase): void {
  setSearchPlaybackBusy(phase === "loading");
  const status = remoteStatus[phase];
  if (status !== undefined) setPlaybackStatus(status);
}

async function restorePlaybackState() {
  if (isAndroid()) {
    await connectRemotePlayback({ show: showRemotePlayback, phase: showRemotePhase, merged: refreshAfterMerge });
    return;
  }
  const version = getRequestSnapshot().requestVersion;
  try {
    const state = await invoke("get_playback_state");
    if (
      !getRequestActions().isCurrent(version) ||
      !state ||
      !Array.isArray(state.queue) ||
      state.queue.length === 0 ||
      getQueueSnapshot().queue.length > 0 ||
      getQueueSnapshot().currentIndex >= 0 ||
      audio.currentSrc
    ) {
      return;
    }

    setQueue(state.queue, { save: false });
    getQueueActions().restoreSelection(state.currentIndex);
    if (state.version === 2 && state.traversal) getQueueActions().restoreTraversal(state.traversal);
    else resetRandomRemaining();
    updateQueueUi();
    renderLibraryViews();
    const track = currentPlayableTrack();
    if (!track) {
      return;
    }
    const resume = {
      positionSeconds: Math.max(0, Number(state.positionSeconds) || 0),
      page: state.page == null ? null : Math.max(1, Math.round(Number(state.page) || 1)),
      cid: state.cid == null ? null : Math.max(0, Math.round(Number(state.cid) || 0)),
    };
    getSessionActions().setPendingResume(resume);
    renderRestoredPlaybackUi(track, resume.positionSeconds);
    emitCurrentTrackChanged();
  } catch (error) {
    console.warn("restore playback state failed:", error);
  }
}

function setQueue(videos: readonly QueueInput[], { save = true } = {}) {
  clearPendingResume();
  getQueueActions().replaceQueue(videos);
  getRequestActions().resetFailures();
  resetCurrentPageState();
  clearPlaybackNotice();
  resetRandomRemaining();
  updateQueueUi();
  renderLibraryViews();
  emitCurrentTrackChanged();
  if (save) {
    savePlaybackState();
  }
}

/** 新一页接进正在播放的列表；安卓交给播放服务，不是同一个列表时它会忽略。 */
function extendRemoteQueue(entries: readonly CommandContract.TrackSnapshotInput[], version: number, source: "search" | "collection"): boolean {
  return remote({ kind: "appendSearch", entries, version, source });
}

function appendSearchResults(videos: readonly CommandContract.SearchVideo[], page?: SearchPageCommit) {
  const uniqueVideos = appendSearchDisplay(videos, (unique) => {
    if (extendRemoteQueue(unique, getSearchSnapshot().requestVersion, "search")) return;
    if (getQueueActions().appendSearchQueue(unique, getSearchSnapshot().requestVersion, Math.random)) {
      savePlaybackState();
    }
  }, page);
  if (uniqueVideos.length === 0) {
    updateQueueUi();
    return 0;
  }
  updateQueueUi();
  emitCurrentTrackChanged();
  return uniqueVideos.length;
}

function updateQueueUi() {
  void getSearchSnapshot();
}


function playCurrentVideoPage(page: CommandContract.VideoPage) {
  if (remote({ kind: "selectPage", cid: page.cid })) return;
  clearPendingResume();
  const pageIndex = getSessionSnapshot().currentPages.findIndex(
    (candidate) => candidate.cid === page.cid || candidate.page === page.page,
  );
  if (pageIndex < 0 || pageIndex === getQueueSnapshot().currentPageIndex) {
    return;
  }
  if (getQueueSnapshot().queue[getQueueSnapshot().currentIndex]?.collection) {
    getQueueActions().selectCollectionPage(pageIndex, currentAudioCacheCid(), getRequestSnapshot().activeAudioVersion === getRequestSnapshot().requestVersion);
  } else getQueueActions().selectPage(pageIndex);

  loadCurrentTrack({ keepPage: true });
}


function showLoudnessNormalizationDialog() {
  openLoudnessModal();
}

function waitForAudioMetadata() {
  return waitForRecoveryMetadata(getRequestSnapshot().requestVersion);
}

function recoveryAttemptsFor(version: number) {
  if (getSessionSnapshot().recoveryVersion !== version) {
    getSessionActions().setRecoveryVersion(version);
    getSessionActions().setRecoveryAttempts(0);
  }
  return getSessionSnapshot().recoveryAttempts;
}

function refundRecoveryAttempt(version: number) {
  if (getSessionSnapshot().recoveryVersion === version) getSessionActions().setRecoveryAttempts(getSessionSnapshot().recoveryAttempts - 1);
}

function waitForRecoveryMetadata(version: number, sourceUrl?: string) {
  const hasSource = () => sourceUrl === undefined || audio.currentSrc === sourceUrl;
  if (audio.readyState >= HTMLMediaElement.HAVE_METADATA && hasSource()) return Promise.resolve(true);
  return new Promise<boolean>((resolve, reject) => {
    const cleanup = () => {
      audio.removeEventListener("loadedmetadata", loaded);
      audio.removeEventListener("error", failed);
      audio.removeEventListener("emptied", emptied);
      if (timer !== undefined) window.clearTimeout(timer);
      unsubscribe?.();
    };
    const loaded = () => {
      if (hasSource()) { cleanup(); resolve(true); }
    };
    const failed = (event: Event) => {
      if (sourceUrl !== undefined && (audio.src !== sourceUrl || !audio.error ||
          (audio.currentSrc && !hasSource()) || event.timeStamp < getRequestSnapshot().audioActivatedAt)) return;
      cleanup();
      reject(audio.error ?? new Error("audio metadata load failed"));
    };
    const emptied = () => {
      if (!getRequestActions().isCurrent(version)) { cleanup(); resolve(false); }
    };
    const unsubscribe = sourceUrl === undefined ? undefined : getApplicationStore().subscribe(emptied);
    const timer = sourceUrl === undefined ? undefined : window.setTimeout(() => {
      cleanup();
      reject(new Error("audio metadata load timed out"));
    }, 10_000);
    audio.addEventListener("loadedmetadata", loaded);
    audio.addEventListener("error", failed);
    audio.addEventListener("emptied", emptied);
  });
}

async function replaceAudioAndSeek(
  version: number,
  info: AudioSource,
  preference: CommandContract.AudioQuality,
  resumeAt: () => SourcePosition,
  ownsSource?: () => boolean,
) {
  const isCurrent = ownsSource ?? (() => getRequestActions().isCurrent(version));
  const previousId = getApplicationStore().getState().playbackDisplay.audioQuality.audioId;
  getRequestActions().replaceAudio(info.audioUrl, performance.now());
  getApplicationStore().actions.playbackDisplay.setAudioQuality({
    preference,
    audioId: info.audioId ?? null,
    isFallback: info.isFallback ?? false,
    availableAudioIds: visibleAvailableAudioIds(info.availableAudioIds),
  });
  if (previousId !== (info.audioId ?? null)) {
    getSessionActions().setCacheRequested(false);
    getSessionActions().setLoudnessAnalyzed(false);
    refreshTrackLoudness();
  }
  audio.src = info.audioUrl;
  audio.load();
  const loaded = await waitForRecoveryMetadata(version, ownsSource ? info.audioUrl : undefined);
  if (!loaded || !isCurrent()) return "while loading metadata";
  const { position, playing } = resumeAt();
  const endPadding = ownsSource ? 0 : 1;
  const maxPosition = Number.isFinite(audio.duration) ? Math.max(0, audio.duration - endPadding) : position;
  audio.currentTime = Math.min(Math.max(0, position), maxPosition);
  if (playing) await playUntilError(audio);
  return isCurrent() ? null : "after play";
}

async function recoverCurrentAudio(version: number, sourceUrl: string, position: number, wasPlaying: boolean) {
  if (!getRequestActions().isCurrent(version) || sourceUrl !== getRequestSnapshot().activeAudioUrl) {
    window.recordPlaybackDiag("audio-recovery", "abandoned before prepare_audio");
    return;
  }
  const video = getQueueActions().activeTrack();
  if (!video) return;
  const page = currentVideoPage();
  const quality = getApplicationStore().getState().playbackDisplay.audioQuality;
  const startedAccount = getApplicationStore().getState().account;
  const startedAuthenticated = startedAccount?.status === "authenticated";
  const startedAccountEpoch = startedAccount?.epoch ?? 0;
  const accountStale = () =>
    startedAuthenticated && (getApplicationStore().getState().account?.epoch ?? 0) !== startedAccountEpoch;
  getSessionActions().setRecoveryAttempts(getSessionSnapshot().recoveryAttempts + 1);
  window.recordPlaybackDiag("audio-recovery", `start attempt=${getSessionSnapshot().recoveryAttempts} position=${position}`);
  try {
    const info = await invoke("prepare_audio", {
      ...(quality.preference !== "highest" ? { quality: quality.preference } : {}),
      ...(quality.audioId !== null && (startedAuthenticated || quality.audioId !== HIRES_AUDIO_ID) ? { audioId: quality.audioId } : {}),
      ...(supportsHiresPlayback() ? {} : { allowHires: false }),
      bvId: video.bvid,
      cid: page?.cid ?? null,
      cacheCid: currentAudioCacheCid(),
      page: page?.page ?? null,
      part: page?.part ?? null,
      durationSeconds: page?.durationSeconds ?? null,
    });
    if (!getRequestActions().isCurrent(version) || sourceUrl !== getRequestSnapshot().activeAudioUrl || accountStale()) {
      refundRecoveryAttempt(version);
      window.recordPlaybackDiag("audio-recovery", "abandoned after prepare_audio");
      if (getRequestActions().isCurrent(version) && accountStale()) {
        holdForRetry(position);
        setPlaybackStatus("账号状态已变更，请重新播放。");
      }
      return;
    }
    const abandoned = await replaceAudioAndSeek(version, info, quality.preference, () => ({ position, playing: wasPlaying }));
    if (abandoned) {
      refundRecoveryAttempt(version);
      window.recordPlaybackDiag("audio-recovery", `abandoned ${abandoned}`);
      return;
    }
    recoveredAt = performance.now();
    window.recordPlaybackDiag("audio-recovery", `success attempt=${getSessionSnapshot().recoveryAttempts}`);
  } catch (error) {
    if (!getRequestActions().isCurrent(version) || String(error).includes("audio resolution was cancelled")) {
      refundRecoveryAttempt(version);
      window.recordPlaybackDiag("audio-recovery", `abandoned: ${error}`);
      return;
    }
    // 用户在缓冲时暂停，音源仍可用。
    if (audio.paused && error instanceof DOMException && error.name === "AbortError") return;
    window.recordPlaybackDiag("audio-recovery", `failed: ${error}`);
    holdForRetry(position);
    showPlaybackNotice(`${playbackFailureMessage(error)}，播放已中断。`, { persistent: true });
  }
}

async function fallbackFromHiresDecodeError(version: number, sourceUrl: string, position: number, wasPlaying: boolean) {
  if (!getRequestActions().isCurrent(version) || sourceUrl !== getRequestSnapshot().activeAudioUrl) {
    window.recordPlaybackDiag("audio-hires-fallback", "abandoned before prepare_audio");
    return;
  }
  const video = getQueueActions().activeTrack();
  if (!video) return;
  const page = currentVideoPage();
  const currentQuality = getApplicationStore().getState().playbackDisplay.audioQuality;
  const startedAccount = getApplicationStore().getState().account;
  const startedAuthenticated = startedAccount?.status === "authenticated";
  const startedAccountEpoch = startedAccount?.epoch ?? 0;
  const accountStale = () =>
    startedAuthenticated && (getApplicationStore().getState().account?.epoch ?? 0) !== startedAccountEpoch;
  const fallbackQuality: CommandContract.AudioQuality =
    currentQuality.preference === "highest" || currentQuality.preference === "hires" ? "192k" : currentQuality.preference;
  window.recordPlaybackDiag("audio-hires-fallback", `start position=${position} preference=${currentQuality.preference}`);
  try {
    const info = await invoke("prepare_audio", {
      quality: fallbackQuality,
      allowHires: false,
      bvId: video.bvid,
      cid: page?.cid ?? null,
      cacheCid: currentAudioCacheCid(),
      page: page?.page ?? null,
      part: page?.part ?? null,
      durationSeconds: page?.durationSeconds ?? null,
    });
    if (!getRequestActions().isCurrent(version) || sourceUrl !== getRequestSnapshot().activeAudioUrl || accountStale()) {
      window.recordPlaybackDiag("audio-hires-fallback", "abandoned after prepare_audio");
      if (getRequestActions().isCurrent(version) && accountStale()) {
        holdForRetry(position);
        setPlaybackStatus("账号状态已变更，请重新播放。");
      }
      return;
    }
    hiresRuntimeUnsupported = true;
    const abandoned = await replaceAudioAndSeek(version, info, currentQuality.preference, () => ({ position, playing: wasPlaying }));
    if (abandoned) {
      window.recordPlaybackDiag("audio-hires-fallback", `abandoned ${abandoned}`);
      return;
    }
    window.recordPlaybackDiag("audio-hires-fallback", `success audioId=${info.audioId ?? "none"}`);
    showPlaybackNotice("当前系统无法解码 Hi-Res 无损，已自动切换为高品质音轨", { kind: "info" });
  } catch (error) {
    if (!getRequestActions().isCurrent(version) || accountStale() || String(error).includes("audio resolution was cancelled")) {
      window.recordPlaybackDiag("audio-hires-fallback", `abandoned: ${error}`);
      return;
    }
    if (audio.paused && error instanceof DOMException && error.name === "AbortError") return;
    window.recordPlaybackDiag("audio-hires-fallback", `failed: ${error}`);
    holdForRetry(position);
    showPlaybackNotice(`${playbackFailureMessage(error)}，播放已中断。`, { persistent: true });
  }
}

let hiresRuntimeUnsupported = false;

function supportsHiresPlayback(): boolean {
  if (hiresRuntimeUnsupported) return false;
  if (typeof audio.canPlayType !== "function") return true;
  const aacSupport = audio.canPlayType('audio/mp4; codecs="mp4a.40.2"');
  if (!aacSupport) return true;
  return Boolean(
    audio.canPlayType('audio/mp4; codecs="flac"') ||
    audio.canPlayType('audio/mp4; codecs="fLaC"'),
  );
}

function visibleAvailableAudioIds(ids?: readonly number[]): number[] {
  const list = Array.isArray(ids) ? [...ids] : [];
  return supportsHiresPlayback() ? list : list.filter(id => id !== HIRES_AUDIO_ID);
}

function getQualitySourceSwap() {
  return qualitySourceSwap && getRequestActions().isCurrent(qualitySourceSwap.version) ? qualitySourceSwap : null;
}

function getQualitySwitchIntent() {
  const swap = getQualitySourceSwap();
  return swap?.waitingForPosition ? swap.intent : null;
}

async function switchCurrentAudioQuality(quality: CommandContract.AudioQuality) {
  const choice = ++qualityChoice;
  const { requestVersion: version } = getRequestSnapshot();
  const previousSwap = getQualitySourceSwap();
  if (previousSwap) {
    // The latest choice owns the already-started media handoff until it settles.
    previousSwap.choice = choice;
    await previousSwap.done;
    if (choice !== qualityChoice || !getRequestActions().isCurrent(version)) return;
  }
  const { activeAudioVersion, activeAudioUrl: sourceUrl } = getRequestSnapshot();
  const previousQuality = getApplicationStore().getState().playbackDisplay.audioQuality;
  const session = getSessionSnapshot();
  if (recoveryPromise || session.pendingResume || session.resumeInProgress ||
      getSearchSnapshot().playbackBusy || activeAudioVersion !== version ||
      !sourceUrl || audio.currentSrc !== sourceUrl || audio.ended ||
      audio.readyState < HTMLMediaElement.HAVE_METADATA || previousQuality.audioId == null || previousQuality.isFallback || quality === previousQuality.preference) return;

  const video = getQueueActions().activeTrack();
  if (!video) return;
  const page = currentVideoPage();
  const startedAccount = getApplicationStore().getState().account;
  const startedAuthenticated = startedAccount?.status === "authenticated";
  const startedAccountEpoch = startedAccount?.epoch ?? 0;
  const accountStale = () =>
    startedAuthenticated && (getApplicationStore().getState().account?.epoch ?? 0) !== startedAccountEpoch;
  const isSameAudio = () => getRequestActions().isCurrent(version) &&
    getRequestSnapshot().activeAudioUrl === sourceUrl && audio.currentSrc === sourceUrl && !audio.ended;
  const stillSelected = () => choice === qualityChoice && !recoveryPromise && !accountStale();
  let info: CommandContract.AudioResponse;
  try {
    info = await invoke("prepare_audio", {
      quality,
      ...(supportsHiresPlayback() ? {} : { allowHires: false }),
      bvId: video.bvid,
      cid: page?.cid ?? null,
      cacheCid: currentAudioCacheCid(),
      page: page?.page ?? null,
      part: page?.part ?? null,
      durationSeconds: page?.durationSeconds ?? null,
    });
  } catch (error) {
    if (stillSelected() && isSameAudio() && !String(error).includes("audio resolution was cancelled")) {
      showPlaybackNotice("切换音质失败，继续使用当前音质");
    }
    return;
  }
  if (!stillSelected() || info.audioId == null || info.audioId === previousQuality.audioId) return;
  if (getApplicationStore().getState().playbackDisplay.isSeeking) {
    await new Promise<void>(resolve => {
      const unsubscribe = getApplicationStore().subscribe(state => {
        if (state.playbackDisplay.isSeeking && isSameAudio() && stillSelected()) return;
        unsubscribe();
        resolve();
      });
    });
  }
  if (!stillSelected() || !isSameAudio()) return;

  const swap: QualitySourceSwap = {
    version, choice, sourceUrl: info.audioUrl,
    intent: { position: audio.currentTime, playing: !audio.paused, duration: audio.duration },
    waitingForPosition: true,
    done: Promise.resolve(),
  };
  const ownsSource = () => swap.choice === qualityChoice && getRequestActions().isCurrent(version) &&
    getRequestSnapshot().activeAudioUrl === swap.sourceUrl && audio.src === swap.sourceUrl;
  const seekAndResume = () => {
    swap.waitingForPosition = false;
    return swap.intent;
  };
  const changeSource = async () => {
    try {
      await replaceAudioAndSeek(version, info, quality, seekAndResume, ownsSource);
    } catch (error) {
      if (!ownsSource()) return;
      if (!swap.waitingForPosition && audio.paused && error instanceof DOMException && error.name === "AbortError") return;
      const hiresFailed = isHiresDecodeError(info.audioId, audio.error?.code) ||
        (info.audioId === HIRES_AUDIO_ID && error instanceof DOMException && error.name === "NotSupportedError");
      if (hiresFailed) hiresRuntimeUnsupported = true;
      swap.sourceUrl = sourceUrl;
      swap.waitingForPosition = true;
      try {
        const abandoned = await replaceAudioAndSeek(version, { ...previousQuality, audioUrl: sourceUrl }, previousQuality.preference, seekAndResume, ownsSource);
        if (!abandoned && choice === qualityChoice) {
          showPlaybackNotice(hiresFailed ? "当前系统无法解码 Hi-Res 无损，已恢复原音质" : "切换音质失败，已恢复原音质", hiresFailed ? { kind: "info" } : undefined);
        }
      } catch {
        // 原音源也连不上，不能认定是解码失败。
        if (hiresFailed) hiresRuntimeUnsupported = false;
        if (ownsSource() && audio.error) holdForRetry(swap.intent.position);
        if (ownsSource() && choice === qualityChoice) showPlaybackNotice("切换音质失败，播放已中断。", { persistent: true });
      }
    } finally {
      if (qualitySourceSwap === swap) qualitySourceSwap = null;
    }
  };
  qualitySourceSwap = swap;
  swap.done = changeSource();
  await swap.done;
}

function handleAudioRecoveryError(event: Event) {
  if (getQualitySourceSwap()) return;
  const version = getRequestSnapshot().requestVersion;
  const isCurrent = getRequestSnapshot().activeAudioVersion === version &&
    getRequestSnapshot().activeAudioUrl === audio.currentSrc &&
    event.timeStamp >= getRequestSnapshot().audioActivatedAt;
  if (!isCurrent) return;
  const activeQuality = getApplicationStore().getState().playbackDisplay.audioQuality;
  if (isHiresDecodeError(activeQuality.audioId, audio.error?.code) && !hiresRuntimeUnsupported) {
    // 首次加载时音源不可用，由 loadCurrentTrack 先重新取流再判断。
    if (recoveryPromise || (audio.error?.code === 4 && getSearchSnapshot().playbackBusy)) return;
    const sourceUrl = audio.currentSrc;
    const position = audio.currentTime;
    const wasPlaying = getSessionSnapshot().playbackIntended || getSessionSnapshot().playingAudioVersion !== version;
    ++qualityChoice;
    const fallback = Promise.resolve().then(() => fallbackFromHiresDecodeError(version, sourceUrl, position, wasPlaying));
    recoveryPromise = fallback;
    const clear = () => { if (recoveryPromise === fallback) recoveryPromise = null; };
    void fallback.then(clear, clear);
    return;
  }
  const attempts = recoveryAttemptsFor(version);
  if (recoveryPromise) {
    if (audio.error?.code === 2 && isCurrent) {
      window.recordPlaybackDiag("audio-recovery", "abandoned: recovery already running");
    }
    return;
  }
  if (!shouldRecoverAudio(audio.error?.code, isCurrent, getSessionSnapshot().playingAudioVersion === version, attempts)) {
    // 加载期间的错误由 loadCurrentTrack 处理。
    if (!audio.error || getSearchSnapshot().playbackBusy) return;
    if (audio.error.code === 2 && attempts >= MAX_AUDIO_RECOVERIES) window.recordPlaybackDiag("audio-recovery", "limit reached");
    const message = `${playbackFailureMessage(audioFailure(audio.error.code))}，播放已中断。`;
    holdForRetry(audio.currentTime);
    showPlaybackNotice(message, { persistent: true });
    return;
  }
  const sourceUrl = audio.currentSrc;
  const position = audio.currentTime;
  const wasPlaying = getSessionSnapshot().playbackIntended;
  ++qualityChoice;
  const recovery = Promise.resolve().then(() => recoverCurrentAudio(version, sourceUrl, position, wasPlaying));
  recoveryPromise = recovery;
  const clear = () => { if (recoveryPromise === recovery) recoveryPromise = null; };
  void recovery.then(clear, clear);
}


function refreshTrackLoudness() {
  const queryVersion = getSessionActions().nextLoudnessQuery();
  const requestVersion = getRequestSnapshot().requestVersion;
  setNormalizationGain(1);
  if (!isLoudnessNormalizationEnabled()) return;
  const bvid = getQueueActions().activeTrack()?.bvid;
  const cid = currentVideoPage()?.cid ?? getSessionSnapshot().currentPages[0]?.cid;
  if (!bvid || !cid) {
    console.warn("track loudness unavailable: missing bvid/cid");
    return;
  }
  const audioId = getApplicationStore().getState().playbackDisplay.audioQuality.audioId;
  invoke("get_track_loudness", { key: `${bvid}:${cid}`, ...(audioId !== null ? { audioId } : {}) }).then((lufs) => {
    if (queryVersion !== getSessionSnapshot().loudnessQueryVersion || !getRequestActions().isCurrent(requestVersion)) return;
    if (lufs === null || !Number.isFinite(lufs)) {
      console.warn("track loudness unavailable:", `${bvid}:${cid}`);
    }
    setNormalizationGain(lufsToGain(lufs));
  }).catch((error) => {
    if (queryVersion !== getSessionSnapshot().loudnessQueryVersion || !getRequestActions().isCurrent(requestVersion)) return;
    setNormalizationGain(1);
    console.warn("get_track_loudness failed:", error);
  });
}

function analyzeCurrentTrackAtThreshold() {
  if (isAndroid()) return;
  if (getSessionSnapshot().loudnessAnalyzedForCurrentTrack || !isLoudnessNormalizationEnabled()) return;
  const dur = Number(audio.duration);
  const threshold = dur > 0 ? Math.min(30, dur * 0.9) : 30;
  if (audio.currentTime < threshold) return;
  const bvid = getQueueActions().activeTrack()?.bvid;
  const cid = currentVideoPage()?.cid ?? getSessionSnapshot().currentPages[0]?.cid;
  const audioUrl = getRequestSnapshot().activeAudioUrl;
  const audioId = getApplicationStore().getState().playbackDisplay.audioQuality.audioId;
  if (!bvid || !cid || !audioUrl) return;

  getSessionActions().setLoudnessAnalyzed(true);
  const requestVersion = getRequestSnapshot().requestVersion;
  const startAnalysis = () => {
    if (!getRequestActions().isCurrent(requestVersion) || audioUrl !== getRequestSnapshot().activeAudioUrl || !isLoudnessNormalizationEnabled()) return;
    invoke("analyze_track_loudness", { audioUrl, key: `${bvid}:${cid}`, ...(audioId !== null ? { audioId } : {}) }).then((lufs) => {
      if (!getRequestActions().isCurrent(requestVersion) || audioUrl !== getRequestSnapshot().activeAudioUrl) return;
      if (lufs === null || !Number.isFinite(lufs)) {
        console.warn("track loudness analysis unavailable:", `${bvid}:${cid}`);
        return;
      }
      setNormalizationGain(lufsToGain(lufs));
    }).catch((error) => {
      console.warn("analyze_track_loudness failed:", error);
    });
  };
  if (cacheRequestPromise) {
    void cacheRequestPromise.then(startAnalysis);
  } else {
    startAnalysis();
  }
}

async function loadCurrentTrack({
  keepPage = false,
  startPage = null,
  resumePosition = null,
  randomStartPage = false,
  sourceRetried = false,
  onRequestStarted,
}: { sourceRetried?: boolean; onRequestStarted?: (version: number) => void; keepPage?: boolean; startPage?: PlaybackStartPage | null; resumePosition?: number | null; randomStartPage?: boolean } = {}) {
  if (isAndroid()) return;
  let owner = getQueueSnapshot().queue[getQueueSnapshot().currentIndex];
  let video = getQueueActions().activeTrack();
  if (!video) {
    return;
  }

  const requestVersion = getRequestActions().beginRequest();
  onRequestStarted?.(requestVersion);
  const quality = getApplicationStore().getState().settings.audioQuality;
  const previousAudioId = getApplicationStore().getState().playbackDisplay.audioQuality.audioId;
  getApplicationStore().actions.playbackDisplay.setAudioQuality({ preference: quality, audioId: null, isFallback: false });
  stopAudioElement();
  setSearchPlaybackBusy(true);
  revealPlaybackBar();
  setPlaybackStatus("正在解析音频…");
  let isAccountStale = () => false;

  try {
    const entry = owner;
    if (entry.collection && getQueueSnapshot().collectionNeedsRefresh) {
      const reference = entry.entryId && (getQueueSnapshot().queueSource === "favorites" || getQueueSnapshot().queueSource === "playlist")
        ? { entryId: entry.entryId, playlistId: getQueueSnapshot().playlistId } : null;
      const result = await getApplicationStore().actions.collection.resolveForPlayback(entry.collection.data, reference, () => getRequestActions().isCurrent(requestVersion));
      if (!result) return;
      const sameOwner = getQueueSnapshot().queue[getQueueSnapshot().currentIndex] === owner;
      getQueueActions().freezeCollection(result.snapshot, readShuffleCollectionPrefs().order, Math.random);
      if (sameOwner) owner = getQueueSnapshot().queue[getQueueSnapshot().currentIndex];
      if (result.notice) showPlaybackNotice(result.notice);
      video = getQueueActions().activeTrack();
      if (!video) return;
      randomStartPage = getQueueSnapshot().shuffle && readShuffleCollectionPrefs().order === "random";
    }
    const hasFixedPage = keepPage || startPage !== null;
    startPage ??= !keepPage && getQueueSnapshot().queueSource === "recent"
      ? recentPage(getApplicationStore().getState().recent.items.find(item => item.bvid.toLowerCase() === video.bvid.toLowerCase()))
      : null;
    if (!keepPage) {
      const stillCurrent = await loadPagesForCurrentVideo(video, requestVersion, startPage);
      if (!stillCurrent) {
        return;
      }
    }

    const selectDefaultPage = (random = false) => {
      const isDisabled = (page: CommandContract.VideoPage) => isPageDisabled(getLibrarySnapshot().disabledPages, video.bvid, page.cid);
      const pageIndex = random
        ? pickRandomEnabledPageIndex(getSessionSnapshot().currentPages, isDisabled, Math.random)
        : findEnabledPageIndex(getSessionSnapshot().currentPages, 0, 1, isDisabled);
      if (pageIndex < 0) throw new Error("all pages disabled by user");
      getQueueActions().selectPage(pageIndex);

    };

    const pages = getSessionSnapshot().currentPages;
    const progressMode = () => getApplicationStore().getState().settings.playbackProgressMode;
    const duration = Math.max(video.durationSeconds, ...pages.map(page => page.durationSeconds));
    const progressReadRevision = progressRevision;
    const loadedProgress = isBvId(video.bvid) && remembersProgress(progressMode(), duration, pages.length);
    let remembered = loadedProgress ? await readRememberedProgress(video.bvid) : null;
    if (!getRequestActions().isCurrent(requestVersion)) return;
    if (!remembersProgress(progressMode(), duration, pages.length)) remembered = null;
    const lastPart = remembered && { page: remembered.lastPage, cid: remembered.lastCid };
    const rememberedPage = lastPart && !hasFixedPage
      ? pages.find(candidate => progressPageMatches(lastPart, candidate) &&
        !isPageDisabled(getLibrarySnapshot().disabledPages, video.bvid, candidate.cid))
      : null;
    if (rememberedPage) startPage = rememberedPage;

    if (!startPage && !keepPage && resumePosition === null && hasMultipleCurrentPages()) {
      selectDefaultPage(randomStartPage);
    }

    const requestedPage = startPage;
    if (requestedPage) {
      const startPageIndex = getSessionSnapshot().currentPages.findIndex(
        (page) => page.cid === requestedPage.cid || page.page === requestedPage.page,
      );
      if (startPageIndex >= 0) {
        getQueueActions().selectPage(startPageIndex);

      } else if (hasMultipleCurrentPages()) {
        selectDefaultPage();
      }
    }

    const page = currentVideoPage();
    if (recoveryPromise) {
      const recovery = recoveryPromise;
      void invoke("cancel_prepare_audio").catch(() => {});
      await recovery.catch(() => {});
      if (!getRequestActions().isCurrent(requestVersion)) return;
    }
    const startedAccount = getApplicationStore().getState().account;
    const startedAuthenticated = startedAccount?.status === "authenticated";
    const startedAccountEpoch = startedAccount?.epoch ?? 0;
    isAccountStale = () =>
      startedAuthenticated && (getApplicationStore().getState().account?.epoch ?? 0) !== startedAccountEpoch;
    const info = await invoke("prepare_audio", {
      ...(quality !== "highest" ? { quality } : {}),
      ...(supportsHiresPlayback() ? {} : { allowHires: false }),
      bvId: video.bvid,
      cid: page?.cid ?? null,
      cacheCid: currentAudioCacheCid(),
      page: page?.page ?? null,
      part: page?.part ?? null,
      durationSeconds: page?.durationSeconds ?? null,
    });
    if (!getRequestActions().isCurrent(requestVersion)) {
      return;
    }
    if (isAccountStale()) {
      holdForRetry(resumePosition ?? 0);
      setPlaybackStatus("账号状态已变更，请重新播放。");
      return;
    }

    if (!loadedProgress && isBvId(video.bvid) && remembersProgress(progressMode(), info.durationSeconds, pages.length)) {
      remembered = await readRememberedProgress(video.bvid);
      if (!getRequestActions().isCurrent(requestVersion)) return;
      if (isAccountStale()) {
        holdForRetry(resumePosition ?? 0);
        setPlaybackStatus("账号状态已变更，请重新播放。");
        return;
      }
    }
    const selectedPage = page ?? pages[0];
    const progressPage = { page: selectedPage?.page ?? 1, cid: selectedPage?.cid ?? null };
    const nextPart = pages.find(candidate => candidate.page === progressPage.page + 1);
    const nextProgressPage = nextPart ? { page: nextPart.page, cid: nextPart.cid } : null;
    const rememberedPosition = progressReadRevision === progressRevision && remembersProgress(progressMode(), Math.max(duration, info.durationSeconds), pages.length)
      ? remembered?.pages.find(point => progressPageMatches(progressPage, point))?.positionSeconds
      : undefined;

    if (previousAudioId !== (info.audioId ?? null)) {
      getSessionActions().setCacheRequested(false);
      getSessionActions().setLoudnessAnalyzed(false);
    }
    getApplicationStore().actions.playbackDisplay.setAudioQuality({
      preference: quality,
      audioId: info.audioId ?? null,
      isFallback: info.isFallback ?? false,
      availableAudioIds: visibleAvailableAudioIds(info.availableAudioIds),
    });
    const unavailableKey = video.bvid.toLowerCase();
    if (clearLibraryUnavailable(unavailableKey)) {
      invoke("clear_track_unavailable", { bvid: video.bvid })
        .catch((error) => console.warn("unavailable track clear failed:", error));
      renderLibraryViews();
    }

    const displayTrack = buildDisplayTrack(video, info, page);
    getQueueActions().setDisplayTrack(displayTrack);
    const index = getQueueSnapshot().currentIndex;
    if (!displayTrack && getQueueSnapshot().queue[index] === owner) {
      getQueueActions().fillTrackMetadata(index, {
        title: info.title,
        uploader: info.uploader,
        thumbnailUrl: displayThumbnailUrl(info.thumbnailUrl),
        durationSeconds: info.durationSeconds,
      });
      if (
        getQueueSnapshot().queueSearchVersion === getSearchSnapshot().requestVersion &&
        getSearchSnapshot().results[index]
      ) {
        fillSearchMetadata(index, getSearchSnapshot().requestVersion, {
          title: info.title,
          uploader: info.uploader,
          thumbnailUrl: displayThumbnailUrl(info.thumbnailUrl),
          durationSeconds: info.durationSeconds,
        });
      }
    }
    const visibleTrack = displayTrack ?? {
      title: info.title,
      uploader: info.uploader,
      thumbnailUrl: displayThumbnailUrl(info.thumbnailUrl),
      durationSeconds: info.durationSeconds,
    };
    renderPlaybackTrack(visibleTrack);
    getApplicationStore().actions.playbackDisplay.setTrackDuration(formatDuration(visibleTrack.durationSeconds));
    emitCurrentTrackChanged();
    (page?.cid ?? getSessionSnapshot().currentPages[0]?.cid) && window.dispatchEvent(new CustomEvent("bili-track-changed", { detail: { bvid: video.bvid, cid: page?.cid ?? getSessionSnapshot().currentPages[0].cid } }));
    refreshTrackLoudness();
    getRequestActions().activateAudio(requestVersion, info.audioUrl, performance.now());
    audio.src = info.audioUrl;
    audio.load();
    const ownsAudio = () => getRequestActions().isCurrent(requestVersion) &&
      getRequestSnapshot().activeAudioUrl === info.audioUrl && audio.src === info.audioUrl;
    let resumedAt: number | null = null;
    if (rememberedPosition !== undefined) {
      if (rememberedPosition > 0) {
        const result = await seekToRememberedProgress(audio, rememberedPosition, ownsAudio, getApplicationStore().subscribe);
        if (!ownsAudio()) return;
        if (result === "success" && progressMode() !== "off" && progressReadRevision === progressRevision) resumedAt = audio.currentTime;
        else {
          if (result !== "success") console.warn("[playback-progress] seek skipped:", result);
          if (audio.currentTime > 0) {
            try { getPlaybackCommands().seekTo(0); }
            catch { console.warn("[playback-progress] could not reset rejected seek"); }
          }
        }
      }
      if (resumePosition !== null) clearPendingResume();
    } else if (resumePosition !== null) {
      await waitForAudioMetadata();
      if (!getRequestActions().isCurrent(requestVersion)) {
        return;
      }
      try {
        const maxPosition = Math.max(0, Number(audio.duration) - 1);
        audio.currentTime = Math.min(
          Math.max(0, Number(resumePosition) || 0),
          Number.isFinite(maxPosition) ? maxPosition : 0,
        );
      } catch (error) {
        console.warn("restore playback seek failed:", error);
      }
      clearPendingResume();
    }
    if (!displayTrack) {
      renderSearchResults();
      renderLibraryViews();
    }
    savePlaybackState();
    if (isBvId(video.bvid)) {
      progressMedia = { version: requestVersion, recorder: createProgressRecorder(video.bvid, progressPage, nextProgressPage, pages.length, performance.now()) };
    }

    try {
      await playUntilError(audio);
      if (getRequestActions().isCurrent(requestVersion)) {
        getRequestActions().resetFailures();
        setPlaybackStatus("在线播放中。");
        if (resumedAt !== null && progressMode() !== "off") {
          const [seconds, minutes, hours] = [Math.floor(resumedAt) % 60, Math.floor(resumedAt / 60) % 60, Math.floor(resumedAt / 3600)];
          const position = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
          showPlaybackNotice(`从 ${hours > 0 ? `${hours}:${position}` : position} 继续`, { kind: "info", action: "restart" });
        }
      }
    } catch (error) {
      if (getRequestActions().isCurrent(requestVersion)) {
        if (info.audioId === HIRES_AUDIO_ID && !hiresRuntimeUnsupported && (
          audio.error?.code === 3 || (sourceRetried && sourceUnloadable(audio, error))
        )) {
          if (!recoveryPromise) {
            const sourceUrl = info.audioUrl;
            const position = resumedAt ?? (resumePosition ?? 0);
            ++qualityChoice;
            const fallback = Promise.resolve().then(() => fallbackFromHiresDecodeError(requestVersion, sourceUrl, position, true));
            recoveryPromise = fallback;
            const clear = () => { if (recoveryPromise === fallback) recoveryPromise = null; };
            void fallback.then(clear, clear);
          }
          return;
        }
        if (recoveryPromise) return;
        if (audio.error || (error instanceof DOMException && error.name === "NotSupportedError")) throw error;
        getRequestActions().resetFailures();
        setPlaybackStatus("音频已就绪，点击播放。");
      }
      if (resumePosition !== null) {
        console.warn("restored audio could not start playing:", error);
      }
    }
  } catch (cause) {
    if (!getRequestActions().isCurrent(requestVersion)) {
      return;
    }
    // 本次加载开始时已清除旧的媒体错误，此处的错误必属于当前音源。
    const error = audio.error ? audioFailure(audio.error.code) : cause;

    if (isAccountStale()) {
      holdForRetry(resumePosition ?? 0);
      setPlaybackStatus("账号状态已变更，请重新播放。");
      return;
    }
    if (String(error).includes("audio resolution was cancelled")) return;
    // 重新取流一次：断网或受限会在取流时报出，仍无法加载才是音源本身的问题。
    if (!sourceRetried && sourceUnloadable(audio, cause)) {
      await loadCurrentTrack({ keepPage: currentVideoPage() !== null, resumePosition, sourceRetried: true, onRequestStarted });
      return;
    }
    const environment = audio.error
      ? (audio.error.code === 2 ? playbackFailureMessage(error) : "")
      : environmentFailure(error);
    const failure = playbackFailureMessage(error);
    const reason = environment || (resumePosition !== null && failure.includes("暂时") ? failure : "");
    if (reason) {
      const reached = getRequestSnapshot().activeAudioVersion === requestVersion ? audio.currentTime : 0;
      const position = reached || (resumePosition ?? 0);
      holdForRetry(position);
      const message = `${reason}，${position > 0 ? "已保留播放进度" : "已停在当前歌曲"}，点击播放重试。`;
      setPlaybackStatus(message);
      showPlaybackNotice(message, { persistent: true });
      return;
    }
    if (resumePosition !== null) {
      clearPendingResume();
      console.warn(`restore playback failed for ${video.bvid}:`, error);
      void loadCurrentTrack({ keepPage: currentVideoPage() !== null });
      return;
    }

    console.error(`prepare_audio failed for ${video.bvid}:`, error);
    if (isVideoFault(error)) getApplicationStore().actions.discovery.unplayable(video.bvid);

    const unavailableReason = unavailableTrackReason(error);
    if (unavailableReason) {
      markLibraryUnavailable(video.bvid.toLowerCase(), unavailableReason);
      invoke("mark_track_unavailable", { bvid: video.bvid, reason: unavailableReason })
        .catch((markError) => console.warn("unavailable track mark failed:", markError));
      renderLibraryViews();
    }

    getQueueActions().settleCollectionUnit(currentAudioCacheCid());
    getRequestActions().recordFailure();
    if (
      getRequestSnapshot().consecutiveResolveFailures >=
      MAX_CONSECUTIVE_RESOLVE_FAILURES
    ) {
      const message = "队列中多首无法播放，已停止。";
      holdForRetry(0);
      setPlaybackStatus(message);
      showPlaybackNotice(message, { persistent: true });
      return;
    }

    if (advancePageWithinCurrentBv({ automatic: true, skipFailed: true })) {
      showPlaybackNotice(`${playbackFailureMessage(error, true)}，已自动跳过。`);
      return;
    }

    const advanced = playNext({ automatic: true, skipFailed: true });
    if (advanced) {
      showPlaybackNotice(`${playbackFailureMessage(error)}，已自动跳过。`);
    } else {
      const message = `${playbackFailureMessage(error)}，队列中没有可继续播放的内容。`;
      holdForRetry(0);
      setPlaybackStatus(message);
      showPlaybackNotice(message, { persistent: true });
    }
  } finally {
    if (getRequestActions().isCurrent(requestVersion)) {
      setSearchPlaybackBusy(false);
    }
  }
}

async function resumePendingPlayback() {
  if (remote({ kind: "play" })) return;
  if (!getSessionSnapshot().pendingResume || getSessionSnapshot().resumeInProgress || (audio.src && !audio.error)) {
    return;
  }
  getRequestActions().resetFailures();
  clearPlaybackNotice();
  const resume = { ...getSessionSnapshot().pendingResume };
  if (resume.startNewTrack) {
    clearPendingResume();
    await loadCurrentTrack({ randomStartPage: getQueueSnapshot().shuffle && readShuffleCollectionPrefs().order === "random" });
    return;
  }
  let version = getRequestSnapshot().requestVersion;
  getSessionActions().setResumeInProgress(true);
  try {
    await loadCurrentTrack({
      startPage: resume, resumePosition: resume.positionSeconds,
      onRequestStarted: actualVersion => { version = actualVersion; },
    });
  } catch (error) {
    if (getRequestActions().isCurrent(version)) {
      clearPendingResume();
      console.warn("resume playback failed:", error);
    }
  } finally {
    if (getRequestActions().isCurrent(version)) getSessionActions().setResumeInProgress(false);
  }
}

function playBvId(bvId: string) {
  const queueIndex = getQueueSnapshot().queue.findIndex(
    (video) => !video.collection && video.bvid.toLowerCase() === bvId.toLowerCase(),
  );
  if (queueIndex >= 0) {
    playQueueIndex(queueIndex);
    return;
  }

  setQueue([
    {
      bvid: bvId,
      title: bvId,
      uploader: "",
      thumbnailUrl: "",
      durationSeconds: 0,
    },
  ]);
  playQueueIndex(0);
}

function playSearchResult(index: number, pageSelection: PageSelection | null = null) {
  if (index < 0 || index >= getSearchSnapshot().results.length) {
    return;
  }

  playListItem("search", getSearchSnapshot().results, index, {
    searchVersion: getSearchSnapshot().requestVersion,
    ...(pageSelection ?? {}),
  });
}

function playListItem(
  source: string,
  videos: readonly QueueInput[],
  index: number,
  { searchVersion = null, playlistId = null, startPage = null, pages = [] }: { searchVersion?: number | null; playlistId?: string | null; startPage?: PlaybackStartPage | null; pages?: CommandContract.VideoPage[] } = {},
) {
  if (index < 0 || index >= videos.length) {
    return;
  }

  if (remote({ kind: "playList", entries: videos, source, searchVersion, playlistId, index, startPage: startPage ? { cid: startPage.cid ?? null, page: startPage.page ?? null } : null,
    recentPages: source === "recent" ? Object.fromEntries(getApplicationStore().getState().recent.items.flatMap(item => {
      const page = recentPage(item);
      return page ? [[item.bvid.toLowerCase(), { cid: page.cid ?? null, page: page.page ?? null }]] : [];
    })) : null })) return;
  const currentVideo = getQueueSnapshot().queue[getQueueSnapshot().currentIndex];
  const targetBvid = String(videos[index]?.bvid ?? "").toLowerCase();
  const isCurrentQueueItem =
    !startPage &&
    targetBvid &&
    getQueueSnapshot().queueSource === source &&
    getQueueSnapshot().currentIndex === index &&
    String(currentVideo?.bvid ?? "").toLowerCase() === targetBvid &&
    currentVideo?.entryId === videos[index]?.entryId &&
    (source !== "search" && source !== "collection" || getQueueSnapshot().queueSearchVersion === searchVersion) &&
    (source !== "playlist" || getQueueSnapshot().playlistId === playlistId);
  if (isCurrentQueueItem) {
    if (getSessionSnapshot().pendingResume) {
      void resumePendingPlayback();
    } else if (audio.paused) {
      void audio.play().catch(() => {});
    }
    return;
  }

  getQueueActions().replaceQueue(videos, source, searchVersion, playlistId);
  getRequestActions().resetFailures();
  resetCurrentPageState();
  clearPlaybackNotice();
  resetRandomRemaining();
  playQueueIndex(index, { recordCurrent: false, startPage, pages });
}

function resetEditedPlaybackSelection() {
  clearPendingResume();
  getSessionActions().setPendingPastedPages(null);
  getSessionActions().setCurrentPages([]);
  getRequestActions().resetFailures();
  getApplicationStore().actions.collection.setPrompt("", null);
  clearPlaybackNotice();
}

function stopEditedQueue() {
  void cancelCurrentPlayback();
  getApplicationStore().actions.playbackDisplay.clearRenderedPlayback();
  setNormalizationGain(1);
  setPlaybackStatus("");
  window.dispatchEvent(new CustomEvent("bili-track-changed", { detail: { bvid: "", cid: 0 } }));
}

function playbackWanted(): boolean {
  const session = getSessionSnapshot();
  return getQualitySwitchIntent()?.playing ??
    (getSearchSnapshot().playbackBusy || session.resumeInProgress || (!session.pendingResume && !audio.paused));
}

/** 在移除或清空之前调用，返回的函数在完成后给出撤销提示。indexes 从小到大。 */
function prepareQueueUndo(indexes: readonly number[]): (message: string) => void {
  const before = getQueueSnapshot(), playing = before.currentIndex >= 0 && playbackWanted();
  const { page = null, cid = null } = currentVideoPage() ?? getSessionSnapshot().currentPages[0] ?? {};
  const resume = getSessionSnapshot().pendingResume ?? { positionSeconds: audio.src ? audio.currentTime : 0, page, cid };
  return message => {
    const after = getQueueSnapshot();
    offerUndo(message, () => {
      const now = getQueueSnapshot(), sameSong = now.currentIndex === after.currentIndex && activeQueueTrack(now)?.bvid === activeQueueTrack(after)?.bvid;
      // 正在播放的没动过，或者之后换了歌、换了队列，就只把条目放回，不打断现在的播放。
      if (!indexes.includes(before.currentIndex) || !sameSong || !sameQueue(now, after)) {
        getQueueActions().reinsert(before, indexes);
        savePlaybackState();
        return;
      }
      resetEditedPlaybackSelection();
      if (playing) { getRequestActions().beginRequest(); stopAudioElement(); }
      else stopEditedQueue();
      getQueueActions().restoreQueue(before);
      const track = currentPlayableTrack();
      if (track) {
        getSessionActions().setPendingResume(resume);
        renderRestoredPlaybackUi(track, resume.positionSeconds, "已恢复播放队列，点击播放继续。");
      }
      emitCurrentTrackChanged();
      savePlaybackState();
      if (track && playing) void resumePendingPlayback();
    });
  };
}

/** 安卓的队列在播放服务里，撤销也由它放回。 */
function removeRemotely(command: CommandContract.RemotePlaybackCommand, indexes: readonly number[], message: string): boolean {
  const before = getQueueSnapshot();
  if (!remote(command)) return false;
  if (indexes.length) offerUndo(message, () => { remote({ kind: "restore", before, indexes }); });
  return true;
}

function clearPlaybackQueue(): void {
  if (removeRemotely({ kind: "clear" }, getQueueSnapshot().queue.map((_, index) => index), "已清空播放队列")) return;
  const { queue } = getQueueSnapshot(), offer = queue.length ? prepareQueueUndo(queue.map((_, index) => index)) : null;
  getQueueActions().clearQueue();
  resetEditedPlaybackSelection();
  stopEditedQueue();
  emitCurrentTrackChanged();
  savePlaybackState();
  offer?.("已清空播放队列");
}

function dropQueueEntry(index: number): void {
  const queue = getQueueSnapshot();
  if (index !== queue.currentIndex) {
    if (getQueueActions().removeNonCurrentEntry(index)) savePlaybackState();
    return;
  }
  if (index < 0) return;
  const play = playbackWanted();
  const order = readShuffleCollectionPrefs().order;
  getQueueActions().removeCurrentEntry(Math.random);
  resetEditedPlaybackSelection();
  const { queue: entries, currentIndex } = getQueueSnapshot();
  const next = entries[currentIndex];
  if (next && play) {
    emitCurrentTrackChanged();
    void loadCurrentTrack({ randomStartPage: queue.shuffle && order === "random" });
    return;
  }
  stopEditedQueue();
  if (next) {
    if (next.collection) getQueueActions().freezeCollection(next.collection.data, order, Math.random);
    const track = currentPlayableTrack();
    if (track) {
      getSessionActions().setPendingResume({ positionSeconds: 0, cid: null, page: null, startNewTrack: true });
      renderRestoredPlaybackUi(track, 0, "已选中下一首，点击播放继续。");
    } else {
      getQueueActions().selectIndex(-1, false, null);
    }
  }
  emitCurrentTrackChanged();
  savePlaybackState();
}

function queueVideoNext(video: QueueInput): void {
  const state = getQueueSnapshot();
  if (!state.queue.length) {
    playListItem("direct", [video], 0);
    return;
  }

  const inserted = !remote({ kind: "insertNext", entry: video }) && getQueueActions().insertNextVideo(video);
  if (state.currentIndex < 0) playQueueIndex(0, { recordCurrent: false });
  if (inserted) savePlaybackState();
  if (state.currentIndex < 0) return;

  const message = state.queue[state.currentIndex].collection ? "已加入，将在当前合集播完后播放"
    : hasMultipleCurrentPages() ? "已加入，将在当前视频播完后播放" : "已加入下一首播放";
  showPlaybackNotice(message, { kind: "info" });
}

function appendVideosToQueue(videos: readonly QueueInput[]): void {
  if (!videos.length) return;
  const state = getQueueSnapshot();
  if (!state.queue.length || state.currentIndex < 0) {
    playListItem("direct", videos, 0);
    return;
  }
  const added = remote({ kind: "append", entries: videos }) ? videos.length : getQueueActions().appendVideos(videos, Math.random);
  if (!added) return;
  savePlaybackState();
  updateQueueUi();
  showPlaybackNotice(`已将 ${added} 首加入播放队列`, { kind: "info" });
}

function removeQueueEntries(indexes: readonly number[]): void {
  const { queue } = getQueueSnapshot();
  const removed = [...new Set(indexes)].filter(index => queue[index]).sort((a, b) => a - b);
  if (!removed.length) return;
  const message = removed.length > 1 ? `已移出队列 ${removed.length} 首` : `已移出队列「${displaySongTitle(songTitle(queue[removed[0]]))}」`;
  if (removeRemotely({ kind: "remove", indexes: removed }, removed, message)) return;
  const offer = prepareQueueUndo(removed);
  for (const index of [...removed].reverse()) dropQueueEntry(index);
  offer(message);
}

function removeQueueEntry(index: number): void { removeQueueEntries([index]); }

function moveQueueEntry(from: number, to: number): void {
  if (!remote({ kind: "move", from, to }) && getQueueActions().moveParent(from, to)) savePlaybackState();
}

function playQueueIndex(
  index: number,
  {
    recordCurrent = true,
    preserveFailureStreak = false,
    startPage = null,
    pages = [],
    randomStartPage = false,
    historyCid = null,
    historySelection = false,
  }: { recordCurrent?: boolean; preserveFailureStreak?: boolean; startPage?: PlaybackStartPage | null; pages?: CommandContract.VideoPage[]; randomStartPage?: boolean; historyCid?: number | null; historySelection?: boolean } = {},
) {
  if (index < 0 || index >= getQueueSnapshot().queue.length) {
    return;
  }
  if (remote({ kind: "playIndex", index })) return;
  getApplicationStore().actions.collection.setPrompt("", null);
  clearPendingResume();

  if (!preserveFailureStreak) {
    getRequestActions().resetFailures();
    clearPlaybackNotice();
  }

  const current = getQueueSnapshot().queue[getQueueSnapshot().currentIndex];
  const recordAudio = !current?.collection || getRequestSnapshot().activeAudioVersion === getRequestSnapshot().requestVersion;
  const cid = currentVideoPage()?.cid ?? (getQueueSnapshot().queue.some(entry => entry.collection) ? getSessionSnapshot().currentPages[0]?.cid ?? null : null);
  getQueueActions().selectIndex(index, recordCurrent && recordAudio, cid, !historySelection && historyCid == null);
  resetCurrentPageState();
  if (startPage) {
    const normalizedPages = pages.map(normalizeVideoPage).filter((page) => page.cid > 0);
    const startPageIndex = normalizedPages.findIndex(
      (page) => page.cid === startPage.cid || page.page === startPage.page,
    );
    if (normalizedPages.length > 1 && startPageIndex >= 0) {
      getSessionActions().setCurrentPages(normalizedPages);
      getQueueActions().selectPage(startPageIndex);
    }
  }

  markRandomIndexPlayed(index);
  updateQueueUi();
  emitCurrentTrackChanged();
  if (currentVideoPage()) {
    loadCurrentTrack({ keepPage: true });
  } else {
    loadCurrentTrack({ randomStartPage, ...(startPage ? { startPage } : historyCid != null ? { startPage: { cid: historyCid } } : {}) });
  }
}

function takeRandomNext() { return getQueueActions().takeRandomNext(Math.random); }

function advancePageWithinCurrentBv({ automatic = false, skipFailed = false } = {}) {
  // 先换分 P 还是先换歌由播放服务决定，这里算已经处理。
  if (remote({ kind: "next" })) return true;
  if (getQueueSnapshot().queue[getQueueSnapshot().currentIndex]?.collection) {
    if (automatic && getQueueSnapshot().loopMode === "single" && !skipFailed) {
      loadCurrentTrack({ keepPage: true }); return true;
    }
    if (automatic) getQueueActions().settleCollectionUnit(getSessionSnapshot().currentPages[getQueueSnapshot().currentPageIndex]?.cid ?? null);
    const recordCurrent = getRequestSnapshot().activeAudioVersion === getRequestSnapshot().requestVersion;
    const navigation = getQueueActions().advanceCollection(getSessionSnapshot().currentPages, getLibrarySnapshot().disabledPages, Math.random, readShuffleCollectionPrefs(), getSessionSnapshot().currentPages[getQueueSnapshot().currentPageIndex]?.cid ?? null, recordCurrent);
    if (!navigation) return false;
    loadCurrentTrack({ keepPage: navigation === "page", ...(navigation === "member" ? { randomStartPage: getQueueSnapshot().shuffle && readShuffleCollectionPrefs().order === "random" } : {}) }); return true;
  }
  if (!hasMultipleCurrentPages()) return false;
  if (automatic && getQueueSnapshot().loopMode === "single" && !skipFailed) {
    loadCurrentTrack({ keepPage: true }); return true;
  }
  if (!getQueueActions().advancePage(getSessionSnapshot().currentPages, getLibrarySnapshot().disabledPages, Math.random, readShuffleCollectionPrefs)) return false;

  loadCurrentTrack({ keepPage: true });
  return true;
}

function retreatPageWithinCurrentBv() {
  if (remote({ kind: "previous" })) return true;
  if (getQueueSnapshot().queue[getQueueSnapshot().currentIndex]?.collection) {
    if (!getQueueSnapshot().history.length) return false;
    playPrevious(); return true;
  }
  if (!getQueueActions().retreatPage(getSessionSnapshot().currentPages, getLibrarySnapshot().disabledPages)) return false;

  loadCurrentTrack({ keepPage: true });
  return true;
}

function playNext({ automatic = false, skipFailed = false } = {}) {
  if (remote({ kind: "skipGroup" })) return true;
  if (getQueueSnapshot().queue[getQueueSnapshot().currentIndex]?.collection) {
    const recordCurrent = getRequestSnapshot().activeAudioVersion === getRequestSnapshot().requestVersion;
    if (getQueueActions().advanceCollection([], getLibrarySnapshot().disabledPages, Math.random, readShuffleCollectionPrefs(), getSessionSnapshot().currentPages[getQueueSnapshot().currentPageIndex]?.cid ?? null, recordCurrent)) {
      loadCurrentTrack({ randomStartPage: getQueueSnapshot().shuffle && readShuffleCollectionPrefs().order === "random" }); return true;
    }
  }
  const navigation = getQueueActions().nextNavigation(automatic, skipFailed, Math.random);
  if (navigation.kind === "empty") {
    if (!automatic) showPlaybackNotice("暂无可播放的歌曲", { kind: "info" });
    return false;
  }
  if (navigation.kind === "queue" && navigation.repeat) {
    playQueueIndex(navigation.index, { recordCurrent: false });
    return true;
  }
  if (navigation.kind === "end") {
    if (automatic) setPlaybackStatus("队列播放完毕。");
    else showPlaybackNotice(getQueueSnapshot().shuffle ? "本轮随机播放已结束" : "已经是最后一首了", { kind: "info" });
    return false;
  }
  playQueueIndex(navigation.index, {
    preserveFailureStreak: skipFailed,
    ...(getQueueSnapshot().shuffle && readShuffleCollectionPrefs().order === "random" ? { randomStartPage: true } : {}),
  });
  return true;
}

function playPrevious() {
  if (remote({ kind: "previous" })) return;
  const navigation = getQueueActions().previousNavigation(getSessionSnapshot().currentPages);
  if (navigation.kind === "empty") {
    showPlaybackNotice("暂无可播放的歌曲", { kind: "info" }); return;
  }
  if (navigation.kind === "page") {
     loadCurrentTrack({ keepPage: true }); return;
  }
  if (navigation.kind === "queue") {
    playQueueIndex(navigation.index, { recordCurrent: false, ...("cid" in navigation ? { historyCid: navigation.cid, historySelection: true } : {}) }); return;
  }
  showPlaybackNotice(getQueueSnapshot().shuffle ? "暂无上一首播放记录" : "已经是第一首了", { kind: "info" });
}

function initPlaybackSearch() {
installPageCallbacks({submit: async event => {
  event.preventDefault();
  const query = readSearchDraft().trim();
  if (!query) {
    return;
  }

  if (isBvId(query)) {
    getApplicationStore().actions.collection.setPrompt(query, null);
    if (isAndroid()) {
      resetSearchForBv();
      pastedBvid = query;
      playBvId(query);
      recognizeSearchBv(query);
      void invoke("get_video_meta", { bvid: query }).then(meta => {
        if (currentPlayableTrack()?.bvid.toLowerCase() === query.toLowerCase()) getApplicationStore().actions.collection.setPrompt(query, meta.collection);
      }).catch(() => {});
      return;
    }
    getSessionActions().setPendingPastedPages(null);
    const pasteVersion = resetSearchForBv();
    const cancellation = cancelCurrentPlayback();
    const stopVersion = getRequestSnapshot().requestVersion;
    await cancellation;
    if (pasteVersion !== getSearchSnapshot().requestVersion || !getRequestActions().isCurrent(stopVersion)) return;
    if (pasteVersion === getSearchSnapshot().requestVersion) {
      getSessionActions().setPendingPastedPages({ bvid: query, requestVersion: getRequestSnapshot().requestVersion + 1 });
    }
    playBvId(query);
    recognizeSearchBv(query);
    const requestVersion = getRequestSnapshot().requestVersion;
    void invoke("get_video_meta", { bvid: query }).then(meta => {
      if (getRequestSnapshot().requestVersion === requestVersion && currentPlayableTrack()?.bvid.toLowerCase() === query.toLowerCase()) {
        getApplicationStore().actions.collection.setPrompt(query, meta.collection);
      }
    }).catch(() => {});
    return;
  }

  await runSearch({ userKeyword: query, recordHistory: true });
  return;
}});
}

function initPastedBvPages() {
window.addEventListener("bili-track-changed", (event) => {
  const pending = getSessionSnapshot().pendingPastedBvPages;
  if (!pending) return;
  const shouldOpen = shouldOpenPastedBvPages(
    getSessionSnapshot().pendingPastedBvPages,
    event.detail?.bvid,
    currentPlayableTrack()?.bvid,
    getRequestSnapshot().requestVersion,
    getSessionSnapshot().currentPages.length,
  );
  getSessionActions().setPendingPastedPages(null);
  if (shouldOpen) openCurrentPagesModal();
});

window.addEventListener("bilibili-music-trackchange", () => {
  const pending = getSessionSnapshot().pendingPastedBvPages;
  if (!pending) return;
  const current = currentPlayableTrack();
  if (current && (
    current.bvid.toLowerCase() !== pending.bvid.toLowerCase() ||
    getRequestSnapshot().requestVersion > pending.requestVersion ||
    (getRequestSnapshot().requestVersion === pending.requestVersion && getSessionSnapshot().currentPages.length <= 1)
  )) getSessionActions().setPendingPastedPages(null);
});

window.addEventListener("bilibili-music-notice-change", () => {
  if (getSessionSnapshot().pendingPastedBvPages && getRequestSnapshot().consecutiveResolveFailures > 0) getSessionActions().setPendingPastedPages(null);
});
}

function initPlaybackResume() {
resumePlayPauseButton?.addEventListener("click", (event) => {
  if (!getPlaybackCommands().hasPendingResume()) {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  void getPlaybackCommands().togglePlayPause();
}, true);
}

function initPlaybackPersistenceAndCache() {
audio.addEventListener("timeupdate", event => {
  saveRememberedProgress("tick", event);
  // 恢复后稳定播放 30 秒即归还次数，长视频可多次应对链接过期。
  if (getSessionSnapshot().recoveryAttempts > 0 && !recoveryPromise && !audio.paused && performance.now() - recoveredAt >= 30_000) getSessionActions().setRecoveryAttempts(0);
  const now = Date.now();
  if (now - getSessionSnapshot().lastPlaybackStateSavedAt >= PLAYBACK_STATE_SAVE_INTERVAL_MS) {
    savePlaybackState();
  }
});

audio.addEventListener("timeupdate", () => {
  if (getSessionSnapshot().cacheRequestedForCurrentTrack) return;
  const dur = Number(audio.duration);
  const threshold = dur > 0 ? Math.min(30, dur * 0.9) : 30;
  if (audio.currentTime < threshold) return;
  const snapshot = currentTrackSnapshot();
  const bvid = snapshot.bvid;
  const cid = currentAudioCacheCid();
  const audioUrl = getRequestSnapshot().activeAudioUrl;
  if (
    !bvid || !cid || !audioUrl || !snapshot.title || !snapshot.uploader ||
    !snapshot.thumbnailUrl || !snapshot.durationSeconds ||
    !getRequestActions().isCurrent(getRequestSnapshot().activeAudioVersion) ||
    audioUrl !== audio.currentSrc
  ) return;
  getSessionActions().setCacheRequested(true);
  const request = invoke("cache_track_audio", {
    audioUrl, bvid, cid,
    audioId: getApplicationStore().getState().playbackDisplay.audioQuality.audioId,
    title: snapshot.title,
    uploader: snapshot.uploader,
    thumbnailUrl: snapshot.thumbnailUrl,
    durationSeconds: Math.round(Number(snapshot.durationSeconds)),
  }).then((result) => {
    console.debug("cache_track_audio:", result);
    if (result === "cached") window.dispatchEvent(new Event("bilibili-music-audio-cache-updated"));
  }).catch((error) => console.warn("cache_track_audio failed:", error));
  cacheRequestPromise = request;
  void request.then(() => {
    if (cacheRequestPromise === request) cacheRequestPromise = null;
  });
});
}

function initPlaybackRecord() {
audio.addEventListener("timeupdate", event => {
  const request = getRequestSnapshot();
  if (request.activeAudioVersion !== request.requestVersion || request.activeAudioUrl !== audio.currentSrc ||
      event.timeStamp < request.audioActivatedAt || getSessionSnapshot().playRecordedForCurrentTrack) return;
  const dur = Number(audio.duration);
  const threshold = dur > 0 ? Math.min(30, dur * 0.9) : 30;
  if (audio.currentTime < threshold) return;
  const snapshot = currentTrackSnapshot();
  if (!snapshot.bvid) return;
  getSessionActions().setPlayRecorded(true);
  const page = currentVideoPage() ?? getSessionSnapshot().currentPages[0];
  const active = getQueueActions().activeTrack(), musicMetadata = active?.musicMetadata;
  // 记录里存原视频标题，这一 P 的名字在 lastPartName。
  const track = { ...snapshot, title: active?.title || snapshot.title, ...(musicMetadata ? { musicMetadata } : {}) };
  invoke("record_play", { track, lastCid: page?.cid ?? null, lastPage: page?.page ?? null, lastPartName: page?.part ?? null }).catch(() => {});
});
}

function initPlaybackAudioIdentity() {
audio.addEventListener("play", () => { getSessionActions().setPlaybackIntended(true); });
audio.addEventListener("pause", () => { getSessionActions().setPlaybackIntended(false); });
audio.addEventListener("playing", () => {
  if (getRequestActions().isCurrent(getRequestSnapshot().activeAudioVersion) &&
      getRequestSnapshot().activeAudioUrl === audio.currentSrc) {
    getSessionActions().setPlayingVersion(getRequestSnapshot().activeAudioVersion);
  }
});
}

function initPlaybackModes() {
installPlaybackCallbacks({
  loop: () => {
    const mode = LOOP_MODES[(LOOP_MODES.findIndex(({ id }) => id === getQueueSnapshot().loopMode) + 1) % LOOP_MODES.length].id;
    if (!remote({ kind: "setLoop", mode })) getQueueActions().cycleLoop(LOOP_MODES);
    updateQueueUi();
  },
  shuffle: checked => { if (!remote({ kind: "setShuffle", on: checked })) getQueueActions().changeShuffle(checked, Math.random); updateQueueUi(); },
});
}


export { moveQueueEntry, extendRemoteQueue, appendVideosToQueue, clearRememberedProgress, flushPlaybackProgressOnClose, removeQueueEntries, restartRememberedPlayback, saveRememberedProgress, clearPlaybackQueue, removeQueueEntry, queueVideoNext, playQueueIndex, advancePageWithinCurrentBv, analyzeCurrentTrackAtThreshold, appendSearchResults, clearPendingResume, currentPlayableTrack, currentVideoPage, emitCurrentTrackChanged, getQueueSnapshot, getQualitySwitchIntent, getRequestSnapshot, getSessionSnapshot, handleAudioRecoveryError, hasMultipleCurrentPages, holdPlaybackState, initPastedBvPages, initPlaybackAudioIdentity, initPlaybackModes, initPlaybackPersistenceAndCache, initPlaybackRecord, initPlaybackResume, initPlaybackSearch, playCurrentVideoPage, playBvId, playListItem, playNext, playPrevious, playSearchResult, refreshTrackLoudness, restorePlaybackState, resumePendingPlayback, retreatPageWithinCurrentBv, savePlaybackState, savePlaybackStateOnUnload, showLoudnessNormalizationDialog, switchCurrentAudioQuality, updateQueueUi };
