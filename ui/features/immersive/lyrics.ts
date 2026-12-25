import { automaticSubtitle, choiceId, createSubtitleSession } from "./subtitles.ts";
import {readLyricsDraft,writeLyricsDraft} from "../../platform/draft-ports.ts";
import { installPlaybackCallbacks } from "../playback/root-playback.ts";
import { getApplicationStore } from "../home/home.ts";
import type { ApplicationSnapshot } from "../../store/application-store.ts";
import { normalizeDisplayTitle, parseLocalTrackIdentity, stripMvLabel } from "../../shared/track-utils.ts";
import { getPlaybackCommands } from "../settings/appearance.ts";
import { calibrationOffsetMsForLine, createLyricClock, seekTimeForLyricLine } from "./lyric-clock.ts";
import { publishLyricFrame, resetLyricFrame } from "./lyric-frame.ts";
import {
  activeLineIndexAt, buildLineWordRanges, computeWordProgress, detectLyricSource, formatCandidateDuration,
  formatLyricsSearchKeyword, isWordSyncReliable, mergeLyricsCandidates,
  resolveEffectiveMatchInfo, splitPlainLyrics, type TimedWordRange,
} from "./lyric-timeline.ts";
import type { LyricsPreviewState, MergedLyricsCandidate, ResolvedTrackIdentity } from "./lyrics-display-state.ts";
/** 某个视频（分 P）的歌词匹配条件，沉浸页和小窗共用。 */
function lyricsOptions(state: ApplicationSnapshot, bvid: string, cid: number, useAi: boolean, more = false): CommandContract.LyricsOptions {
  const current = state.playbackDisplay.currentTrack;
  const queue = state.playbackQueue;
  const active = queue.currentIndex >= 0 ? queue.queue[queue.currentIndex] : undefined;
  const pages = state.playbackSession.currentPages;
  const cached = state.pages.videoPagesByBvid.get(bvid);
  const page = pages.find(entry => entry.cid === cid);
  const cachedPage = cached?.pages.find(entry => entry.cid === cid);
  const multi = pages.length > 1 || (cached?.videos ?? 0) > 1 || (page?.page ?? cachedPage?.page ?? 1) > 1;
  // 多分 P 播放时 current.title 是分 P 标题，actionTrack 保留视频原标题。
  const original = multi && current.actionTrack?.bvid === bvid ? current.actionTrack.title : "";
  const rawTitle = original || (current.hasCurrent ? current.title : active?.title ?? "");
  const durationValue = page?.durationSeconds || cachedPage?.durationSeconds || (current.hasCurrent ? current.durationSeconds : active?.durationSeconds) || 0;
  // 推荐只标识视频，不能代替某一分 P 的信息；首页副标题是 UP 主，不是演唱者。
  const suggested = multi ? undefined : state.home.recommendations.find(item => item.bvid === bvid);
  const musicMetadata = multi ? undefined : current.actionTrack?.bvid === bvid ? current.actionTrack.musicMetadata
    : active?.bvid === bvid ? active.musicMetadata : undefined;
  return {
    vkeys: state.settings.lyrics.vkeys,
    lrclib: state.settings.lyrics.lrclib,
    autoAi: state.home.aiHasKey === true && state.settings.lyrics.autoAi,
    useAi,
    ...(more ? { more } : {}),
    title: normalizeDisplayTitle(rawTitle).trim(),
    ...(musicMetadata ? { musicMetadata } : {}),
    ...(suggested?.title ? { recommendation: { title: normalizeDisplayTitle(suggested.title).trim(), artist: "" } } : {}),
    part: multi ? page?.part || cachedPage?.part || rawTitle : "",
    duration: Math.max(0, Math.round(Number(durationValue) || 0)),
  };
}

/** 没把握、需要用字幕核对的候选；已经确认过的没有。 */
function identityCandidates(outcome: Partial<CommandContract.ResolveOutcome> | null | undefined): CommandContract.Candidate[] {
  const identity = outcome?.matchInfo?.identity;
  if (identity?.state === "confirmed" || outcome?.status === "skip" || outcome?.status === "blocked") return [];
  return [...(identity?.state === "pending" ? [identity.bestCandidate] : []), ...(outcome?.candidates ?? []).map(row => row.candidate)].filter(row => row?.song_id);
}

/** 小窗正在显示歌词。 */
let miniLyricsOn = false;
function setMiniLyricsOn(on: boolean): void { miniLyricsOn = on; }

/** 列表里确定的下一首。随机、单曲循环、合集、多 P 或播完就停时说不准，不返回。 */
function certainNext({ playbackQueue, playbackSession }: ApplicationSnapshot) {
  const { queue, currentIndex, shuffle, loopMode } = playbackQueue, playing = queue[currentIndex];
  if (!playing || playing.collection || shuffle || loopMode === "single" || playbackSession.currentPages.length > 1) return;
  const next = queue[currentIndex + 1] ?? (loopMode === "list" ? queue[0] : undefined);
  return next && !next.collection && next.bvid !== playing.bvid ? next : undefined;
}

/** 快放完时替下一首把歌词和字幕找好，放进后端已有的缓存；开始播放时直接显示。 */
function prepareNextLyrics(invoke: CommandInvoke, state: ApplicationSnapshot): Promise<void> {
  const next = certainNext(state), { account, settings } = state;
  if (!next) return Promise.resolve();
  const prepare = async () => {
    const { bvid } = next;
    const pages = state.pages.videoPagesByBvid.get(bvid) ?? (await invoke("get_cached_video_pages", { bvids: [bvid] }))[bvid];
    // 只用已经读过的分 P 信息；多 P 要从哪一 P 开始还不知道。
    if (!pages || pages.videos > 1 || pages.pages.length !== 1) return;
    const suggested = state.home.recommendations.find(item => item.bvid === bvid);
    const { cid, ...page } = pages.pages[0], duration = "durationSeconds" in page ? page.durationSeconds : page.duration;
    const options = { vkeys: settings.lyrics.vkeys, lrclib: settings.lyrics.lrclib, autoAi: false, useAi: false, title: normalizeDisplayTitle(next.title).trim(),
      ...(next.musicMetadata ? { musicMetadata: next.musicMetadata } : {}),
      ...(suggested?.title ? { recommendation: { title: normalizeDisplayTitle(suggested.title).trim(), artist: "" } } : {}), part: "", duration: Math.round(duration || next.durationSeconds) };
    const captions = async () => {
      if (account.loggingOut || account.health === "restricted") return;
      const scope = { bvid, cid, generation: account.generation, loggedIn: account.status === "authenticated" };
      const { choices } = await invoke("list_subtitles", scope), choice = automaticSubtitle(choices, "", true);
      if (choice) await invoke("get_subtitle_lines", { ...scope, language: choice.language, ai: choice.ai });
    };
    await Promise.allSettled([invoke("resolve_lyrics", { bvid, cid, force: false, options }), captions()]);
  };
  return prepare().catch(error => { console.warn("提前准备下一首的歌词失败：", error); });
}

type LyricsRequests = Map<string, Promise<CommandContract.ResolveOutcome>>;
let lyricsRequests: LyricsRequests | null = null;
/** 沉浸页和小窗同时要同一首时只请求一次。 */
function requestLyrics(invoke: CommandInvoke, state: ApplicationSnapshot, bvid: string, cid: number, force = false, useAi = false, more = false) {
  const args = { bvid, cid, force, options: lyricsOptions(state, bvid, cid, useAi, more) }, key = JSON.stringify(args);
  const requests: LyricsRequests = lyricsRequests ??= new Map();
  let result = requests.get(key);
  if (!result) {
    result = invoke("resolve_lyrics", args).finally(() => requests.delete(key));
    requests.set(key, result);
  }
  return result;
}

function initializeLyrics() {
  "use strict";

  type LyricsLine = CommandContract.LyricLine;
  type LyricsCandidateInput = Partial<CommandContract.Candidate> & { songId?: string };
  type LyricsOutcome = CommandContract.ResolveOutcome & { usedKeyword?: string; songName?: string; offsetMs?: number; lyrics: (CommandContract.Lyrics & { has_lyric?: boolean }) | null };

    const container = document.querySelector<HTMLElement>(".immersive-lyrics");
    const linesElement = document.querySelector<HTMLDivElement>("#lyrics-lines");
    const offsetMinusButton = document.querySelector<HTMLButtonElement>("#lyrics-offset-minus");
    const offsetPlusButton = document.querySelector<HTMLButtonElement>("#lyrics-offset-plus");
    const modeToggleButton = document.querySelector<HTMLButtonElement>("#lyrics-mode-toggle");
    const placeholderElement = document.querySelector<HTMLParagraphElement>("#lyrics-placeholder");
    const matchElement = document.querySelector<HTMLDivElement>("#lyrics-match");
    const matchHintElement = document.querySelector<HTMLParagraphElement>("#lyrics-match-hint");
    const candidatesElement = document.querySelector<HTMLDivElement>("#lyrics-candidates");
    const matchManualButton = document.querySelector<HTMLButtonElement>("#lyrics-match-manual");
    const matchRematchButton = document.querySelector<HTMLButtonElement>("#lyrics-match-rematch");
    const manualRowElement = document.querySelector<HTMLDivElement>("#lyrics-manual-row");
    const manualInputElement = document.querySelector<HTMLInputElement>("#lyrics-manual-input");
    const manualSearchButton = document.querySelector<HTMLButtonElement>("#lyrics-manual-search");
    const manualResultsElement = document.querySelector<HTMLDivElement>(
    "#lyrics-manual-results",
  );
    const audio = document.querySelector<HTMLAudioElement>("#audio");
  const invoke = window.__TAURI__?.core?.invoke;
  const store = getApplicationStore();

  let lines: LyricsLine[] = [];
  let lineElements: HTMLParagraphElement[] = [];
  let lastActiveIndex = -1;
  let currentOffsetMs = 0;
  let currentBvid = "";
  let currentCid = 0;
  let displayMode = "synced";
  let offsetSaveTimer = 0;
  let pendingOffsetSave: { bvid: string; cid: number; offsetMs: number } | null = null;
  let offsetSaveChain: Promise<void> = Promise.resolve();
  let offsetRevision = 0;
  let lyricsRequestVersion = 0;
  let lastTrackKey = "";
  let loadedTrackKey = "";
  let manualSearchVersion = 0;
  let bindingWriteQueue: Promise<void> = Promise.resolve();
  let aiRetryEligible = false;
  let matchIdleTimer = 0;
  let matchCanIdle = false;
  const display = store.actions.lyricsDisplay;
  const manualDraft = { read:readLyricsDraft,write:writeLyricsDraft };
  const model = () => store.getState().lyricsDisplay;
  const clock = createLyricClock();
  const clockEvents = ["play", "pause", "seeked", "ratechange"];
  const scrollIntentEvents = ["wheel", "touchstart", "pointerdown"];
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const wordKey = "bilibili-music.lyrics-word-sync";
  const translationKey = "bilibili-music.lyrics-translation";
  /** 当前句停在歌词区偏上一点的位置。 */
  const lineAnchor = .42;
  let frameId = 0;
  let ranges: TimedWordRange[] = [];
  let scrollTimer = 0;
  let ignoreScrollUntil = 0;
  let noticeTimer = 0;
  let previewVersion = 0;
  let matchInfo: CommandContract.LyricMatchInfo | null = null;
  let music: LyricsLine[] = [];
  let plain: string[] = [];
  let songId = "";
  let versionScale = 1;
  /** 没把握的候选，等字幕核对。 */
  let pending: CommandContract.Candidate[] = [];
  const mobile = window.matchMedia?.("(max-width: 760px)");
  let surfaceOpen = false;
  let lyricsTab = false;
  let lyricsSurface = false;
  function syncSurface() {
    const visible = surfaceOpen && document.visibilityState !== "hidden" && (!mobile?.matches || lyricsTab);
    if (visible === lyricsSurface) return;
    lyricsSurface = visible;
    if (visible) startSubtitles();
    else if (subtitles) resetAutomatic();
  }
  let subtitles: ReturnType<typeof createSubtitleSession> | null = null;
  /** 正式歌词已经有结论；在这之前字幕可以先显示。 */
  let musicReady = false;
  /** 正在显示字幕，歌词的结论只更新状态，不动屏幕上的句子。 */
  let keepLines = false;
  let lineWaiter: (() => void) | null = null;

  function showMusic() {
    updateOffsetValue(matchInfo?.userCalibrated ?? false);
    updateMatchMeta(music, matchInfo?.userCalibrated ?? false, model().resolvedTrack, model().bestCandidate);
    if (music.length) render(music);
    else {
      showPlaceholder();
      if (plain.length) display.setPlainLines(plain);
    }
  }

  function resetSubtitles() {
    subtitles = null;
    music = [];
    plain = [];
    songId = "";
    versionScale = 1;
    musicReady = false;
    display.subtitles(null);
  }

  function showCaptionMeta() {
    display.setMatchMeta({ matchInfo: null, userCalibrated: false, timeScale: 1, wordSyncReliable: false,
      resolvedTrack: model().resolvedTrack, bestCandidate: model().bestCandidate });
    display.setOffsetMs(0, "0.0s", false);
  }

  function labelMusic() {
    const hasMusic = Boolean(music.length || plain.length), source = matchInfo?.source;
    const platform = source === "vkeys" ? "QQ 音乐" : source === "lrclib" ? "LRCLIB" : source === "import" ? "导入" : "歌词";
    const sync = plain.length ? "纯文本" : matchInfo?.sync === "word" ? "逐字" : "逐行";
    display.subtitles({ musicLabel: hasMusic ? platform + " · " + sync : "", versionScale,
      ...(model().subtitles.active ? {} : { selected: hasMusic ? "music" : "" }) });
  }

  function startSubtitles(force = false) {
    if (!invoke || !currentBvid || !lyricsSurface || !immersiveVisible() || model().status === "blocked" || model().status === "idle" || subtitles) return;
    if (musicReady) labelMusic();
    const { account } = store.getState();
    if (account.loggingOut) return display.subtitles({ checked: true });
    if (account.health === "restricted") {
      display.subtitles({ checked: true, reason: "账号请求受限" });
      return;
    }
    const scope = { bvid: currentBvid, cid: currentCid, generation: account.generation, loggedIn: account.status === "authenticated" };
    const version = lyricsRequestVersion;
    const revision = offsetRevision;
    const session = createSubtitleSession({
      scope, invoke, display, shown: () => { const { active } = model().subtitles; return active ? choiceId(active) : ""; },
      music: () => ({ ready: musicReady, songId, source: matchInfo?.source ?? "unknown", versionScale, lines: music, hasMusic: Boolean(music.length || plain.length), candidates: pending, allowAi: model().status !== "skip" }),
      adopted: () => { if (isCurrentRequest(version, scope.bvid, scope.cid)) void resolveAt(version, scope.bvid, scope.cid).catch(error => console.warn("歌词重新读取失败：", error)); },
      duration: audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : lyricsOptions(store.getState(), currentBvid, currentCid, false).duration,
      enabled: force || store.getState().settings.lyrics.autoAlign,
      valid: () => session === subtitles && lyricsSurface && immersiveVisible() && isCurrentRequest(version, scope.bvid, scope.cid),
      canAlign: () => revision === offsetRevision && Boolean(songId) && !matchInfo?.userCalibrated && !matchInfo?.originalTiming,
      show(choice, rows) {
        if (!choice) {
          if (lines !== music) showMusic();
          return;
        }
        display.setCalibrationOpen(false);
        display.setTapCalibrateMode(false);
        showCaptionMeta();
        if (displayMode === "full") toggleDisplayMode();
        render(rows);
      },
      apply(result) {
        if (!matchInfo) return;
        currentOffsetMs = result.biasMs;
        matchInfo = { ...matchInfo, timelineSource: "subtitle", timeScale: versionScale * result.scale };
        if (!model().subtitles.active) {
          updateOffsetValue(false);
          updateMatchMeta(music, false, model().resolvedTrack, model().bestCandidate);
          syncClock();
        }
      },
    });
    subtitles = session;
    void session.start(force);
  }

  /** 正式歌词有了结论。字幕会话还在就接着用，已经显示的字幕不重来。 */
  function setMusic(id: string, rows: LyricsLine[], text: readonly string[], manual = false) {
    if (manual) resetSubtitles();
    songId = id;
    music = rows;
    plain = [...text];
    versionScale = matchInfo?.timeScale ?? 1;
    musicReady = true;
    if (model().status === "blocked") {
      subtitles?.halt();
      if (!model().subtitles.active) subtitles = null;
      return;
    }
    if (subtitles) { labelMusic(); void subtitles.settle(); } else startSubtitles();
    if (manual) void subtitles?.select("music");
  }

  /** 等到换句再把字幕换成歌词，不在一句中间跳。没在唱、停着或等太久就直接换。 */
  function nextLineChange(): Promise<void> {
    if (!audio || audio.paused || audio.ended || lastActiveIndex < 0 || displayMode === "full" || document.visibilityState === "hidden") return Promise.resolve();
    return new Promise(resolve => {
      const timer = window.setTimeout(() => lineWaiter?.(), 5000);
      lineWaiter?.();
      lineWaiter = () => { window.clearTimeout(timer); lineWaiter = null; resolve(); };
    });
  }

  /** 换来源后直接落在当前句，不从头滑过来，只轻轻淡入。 */
  function settleSwap() {
    for (const element of lineElements) for (const running of element.getAnimations?.() ?? []) if (running.id === "lyric-glide") running.cancel();
    if (!reducedMotion?.matches) linesElement?.animate?.([{ opacity: .4 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  }

  function resetAutomatic() {
    subtitles = null;
    if (matchInfo?.timelineSource === "subtitle") {
      currentOffsetMs = 0;
      matchInfo = { ...matchInfo, timeScale: versionScale, timelineSource: versionScale === 1 ? "original" : "version" };
    }
    const wasSubtitle = model().subtitles.active;
    display.subtitles(null);
    if (wasSubtitle || music.length) showMusic();
  }

  try {
    display.setPreferences({
      wordSyncEnabled: window.localStorage.getItem(wordKey) !== "false",
      translationEnabled: window.localStorage.getItem(translationKey) !== "false",
    });
  } catch (error) {
    console.warn("歌词偏好读取失败：", error);
  }

  function togglePreference(key: typeof wordKey | typeof translationKey) {
    const word = key === wordKey;
    const enabled = !(word ? model().wordSyncEnabled : model().translationEnabled);
    display.setPreferences(word ? { wordSyncEnabled: enabled } : { translationEnabled: enabled });
    if (word) syncClock();
    else centerActiveLine();
    try {
      window.localStorage.setItem(key, String(enabled));
    } catch (error) {
      console.warn("歌词偏好保存失败：", error);
    }
  }

  function showPlaceholder() {
    stopFrames();
    clearScrolling();
    lines = [];
    lineElements = [];
    lastActiveIndex = -1;
    display.clearLines();
  }

  function render(nextLines: LyricsLine[]) {
    if (!container || !linesElement || !nextLines.length) {
      showPlaceholder();
      return;
    }

    lines = nextLines;
    clearScrolling();
    lastActiveIndex = -1;
    display.showLines(nextLines);
    lineElements = [...linesElement.querySelectorAll<HTMLParagraphElement>(".lyrics-line")];
    linesElement.scrollTop = 0;
    syncClock();
  }

  function updateOffsetValue(userCalibrated = currentOffsetMs !== 0) {
    const seconds = currentOffsetMs / 1000;
    display.setOffsetMs(currentOffsetMs, `${seconds > 0 ? "+" : ""}${seconds.toFixed(1)}s`, userCalibrated);
  }

  function updateMatchMeta(parsed: LyricsLine[], userCalibrated: boolean, resolvedTrack: ResolvedTrackIdentity | null, bestCandidate: MergedLyricsCandidate | null) {
    if (matchInfo && matchInfo.userCalibrated !== userCalibrated) matchInfo = { ...matchInfo, userCalibrated };
    display.setMatchMeta({ matchInfo, timeScale: matchInfo?.timeScale ?? 1, userCalibrated, resolvedTrack, bestCandidate,
      wordSyncReliable: isWordSyncReliable(parsed, matchInfo, userCalibrated) });
  }

  function updateModeUi() {
    display.setMode(displayMode === "full");
  }

  function clampOffset(offsetMs: number) {
    return Math.max(-30000, Math.min(30000, offsetMs));
  }

  function flushOffsetSave(): Promise<void> {
    if (offsetSaveTimer) {
      window.clearTimeout(offsetSaveTimer);
      offsetSaveTimer = 0;
    }
    const pending = pendingOffsetSave;
    pendingOffsetSave = null;
    if (!invoke || !pending || !pending.bvid || pending.cid <= 0) return offsetSaveChain;
    const task = offsetSaveChain.then(async () => {
      await invoke("set_lyrics_offset", pending);
    });
    offsetSaveChain = task.catch((error) => {
      if (currentBvid === pending.bvid && currentCid === pending.cid) display.setCalibrationNotice("歌词偏移保存失败");
      console.warn("歌词偏移保存失败：", error);
    });
    return offsetSaveChain;
  }

  function scheduleOffsetSave(immediate: boolean) {
    if (!invoke || !currentBvid || currentCid <= 0) return;

    pendingOffsetSave = { bvid: currentBvid, cid: currentCid, offsetMs: currentOffsetMs };
    if (immediate) return void flushOffsetSave();
    window.clearTimeout(offsetSaveTimer);
    offsetSaveTimer = window.setTimeout(() => {
      offsetSaveTimer = 0;
      void flushOffsetSave();
    }, 400);
  }

  function centerActiveLine(step = 0) {
    const scrollContainer = linesElement;
    const lineElement = lineElements[lastActiveIndex];
    if (!scrollContainer || !lineElement || model().userScrolling) return;

    const target =
      lineElement.offsetTop -
      scrollContainer.clientHeight * lineAnchor +
      lineElement.offsetHeight / 2;
    const top = Math.max(
      0,
      Math.min(
        target,
        scrollContainer.scrollHeight - scrollContainer.clientHeight,
      ),
    );
    ignoreScrollUntil = performance.now() + 700;
    if (reducedMotion?.matches || typeof lineElement.animate !== "function") {
      scrollContainer.scrollTo?.({ top, behavior: reducedMotion?.matches ? "auto" : "smooth" });
      return;
    }
    glideLines(scrollContainer, top, step);
  }

  // 滚动位置一步到位，每行再从原来的位置各自滑过来：越靠后出发越晚；中途换句从当前位置接着走。
  function glideLines(host: HTMLElement, top: number, step: number) {
    const height = host.clientHeight;
    const before = host.scrollTop;
    const near = lineElements.map((element, index) => ({ element, index }))
      .filter(({ element }) => element.offsetTop < Math.max(top, before) + height * 1.2 && element.offsetTop + element.offsetHeight > Math.min(top, before) - height * .2);
    const offsets = near.map(({ element }) => Number.parseFloat(getComputedStyle(element).translate.split(" ")[1] ?? "") || 0);
    host.scrollTo({ top, behavior: "auto" });
    const moved = host.scrollTop - before;
    if (Math.abs(moved) > height * 1.2) return;
    const spring = Math.abs(step) > 3 ? "smooth" : "lyric";
    const tokens = getComputedStyle(document.documentElement);
    const duration = Number.parseFloat(tokens.getPropertyValue(`--ds-spring-${spring}-t`)) || 600;
    const easing = tokens.getPropertyValue(`--ds-spring-${spring}`).trim() || "ease-out";
    near.forEach(({ element, index }, order) => {
      const from = moved + offsets[order];
      for (const running of element.getAnimations()) if (running.id === "lyric-glide") running.cancel();
      if (Math.abs(from) < .5) return;
      const delay = spring === "smooth" ? 0 : Math.max(0, Math.min(8, index - lastActiveIndex + 2)) * 30;
      element.animate([{ translate: `0 ${from}px` }, { translate: "0 0" }], { id: "lyric-glide", duration, easing, delay, fill: "backwards" });
    });
  }

  function clearScrolling() {
    window.clearTimeout(scrollTimer);
    ignoreScrollUntil = 0;
    display.setUserScrolling(false);
  }

  function resumeLyricsAutoScroll() {
    clearScrolling();
    centerActiveLine();
  }

  function pauseAutoScrollForUser() {
    if (!lines.length || displayMode === "full") return;
    ignoreScrollUntil = 0;
    display.setUserScrolling(true);
    window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(resumeLyricsAutoScroll, 3500);
  }

  function notifyLyricsUserScroll() {
    if (!lines.length || displayMode === "full" || performance.now() < ignoreScrollUntil) return;
    pauseAutoScrollForUser();
  }

  function cancelFrame() {
    if (frameId) window.cancelAnimationFrame(frameId);
    frameId = 0;
  }

  function stopFrames() {
    cancelFrame();
    clock.reset();
    ranges = [];
    resetLyricFrame();
  }

  function updateFrame(audioTime: number, refreshRanges = false) {
    const { timeScale, wordSyncEnabled, wordSyncReliable } = model();
    const index = activeLineIndexAt(lines, audioTime, timeScale, model().offsetMs);
    const changed = index !== lastActiveIndex;
    if (changed) {
      const step = index - lastActiveIndex;
      lastActiveIndex = index;
      display.setActive(index);
      centerActiveLine(step);
      lineWaiter?.();
    }
    if (changed || refreshRanges) {
      ranges = wordSyncEnabled && wordSyncReliable ? buildLineWordRanges(lines, index, timeScale, currentOffsetMs) : [];
    }
    const playing = Boolean(audio && !audio.paused && !audio.ended);
    const wordProgress = ranges.length ? computeWordProgress(ranges, audioTime) : [];
    if (changed || refreshRanges || ranges.length) {
      publishLyricFrame({ audioTime, activeIndex: index, wordProgress, playing });
    }
    const hasMoreLines = index < lines.length - 1;
    const hasActiveWords = ranges.length > 0 && audioTime < ranges[ranges.length - 1].end;
    // 主窗不可见时停止逐帧更新；恢复后由下一次 timeupdate 接上。
    if (playing && document.documentElement.dataset.windowHidden !== "true" && !reducedMotion?.matches && lines.length > 0 && (hasActiveWords || hasMoreLines)) {
      if (!frameId) frameId = window.requestAnimationFrame(tick);
    } else cancelFrame();
  }

  function tick() {
    frameId = 0;
    updateFrame(clock.now(performance.now()));
  }

  function sampleClock(force: boolean) {
    if (!audio || !immersiveVisible() || !lines.length || displayMode === "full") return;
    const audioTime = clock.sync({ audioTime: audio.currentTime, playing: !audio.paused && !audio.ended,
      playbackRate: audio.playbackRate, nowMs: performance.now(), force });
    updateFrame(audioTime, force);
  }

  let preparedFor = "";
  /** 最后 30 秒替下一首提前找，每首只做一次；没有地方显示歌词时不找。 */
  function prepareNext() {
    const left = audio ? audio.duration - audio.currentTime : 0, key = `${currentBvid}:${currentCid}`;
    // 后端只认最新一次匹配，当前这首还在找时先不打断它。
    if (!invoke || !currentBvid || preparedFor === key || lyricsRequests?.size || !(left > 0 && left <= 30) || !(immersiveVisible() || miniLyricsOn)) return;
    preparedFor = key;
    void prepareNextLyrics(invoke, store.getState());
  }

  function updateActiveLine() { prepareNext(); sampleClock(false); }
  function syncClock() { sampleClock(true); }

  async function restoreTiming(automatic: boolean, force = false) {
    if (!invoke || !matchInfo || !currentBvid || model().subtitles.active) return;
    const bvid = currentBvid;
    const cid = currentCid;
    const version = lyricsRequestVersion;
    const revision = ++offsetRevision;
    subtitles = null;
    if (!force) {
      const save = flushOffsetSave().then(async () => {
        await invoke("restore_lyrics_timing", { bvid, cid, automatic });
      });
      let failed = false;
      offsetSaveChain = save.catch(() => {
        failed = true;
        if (isCurrentRequest(version, bvid, cid) && revision === offsetRevision) {
          display.setCalibrationNotice("恢复时间轴失败");
          startSubtitles();
        }
      });
      await offsetSaveChain;
      if (failed) return;
    }
    if (!isCurrentRequest(version, bvid, cid) || revision !== offsetRevision || !matchInfo) return;
    currentOffsetMs = 0;
    matchInfo = { ...matchInfo, userCalibrated: false, originalTiming: !automatic,
      timeScale: versionScale, timelineSource: versionScale === 1 ? "original" : "version" };
    display.subtitles(null);
    updateOffsetValue(false);
    updateMatchMeta(music, false, model().resolvedTrack, model().bestCandidate);
    syncClock();
    startSubtitles(force);
  }

  function applyOffset(offset: number, immediate: boolean) {
    if (model().subtitles.active) return;
    if (matchInfo) matchInfo = { ...matchInfo, originalTiming: false, timelineSource: "manual", timeScale: versionScale };
    display.subtitles({ busy: false, reason: "已手动校准", alignment: null, reference: null });
    currentOffsetMs = Math.abs(currentOffsetMs) > 30000 ? offset : clampOffset(offset);
    offsetRevision++;
    updateOffsetValue(true);
    updateMatchMeta(lines, true, model().resolvedTrack, model().bestCandidate);
    syncClock();
    scheduleOffsetSave(immediate);
  }

  function adjustOffset(deltaMs: number) {
    const offset = currentOffsetMs + deltaMs;
    applyOffset(offset, offset === 0);
  }

  function seekLyricLine(index: number) {
    const line = lines[index];
    if (!audio || !line) return;
    const previous = lastActiveIndex;
    clearScrolling();
    const { timeScale, tapCalibrateMode } = model();
    if (tapCalibrateMode) {
      const result = calibrationOffsetMsForLine(audio.currentTime, line.time, versionScale);
      display.setTapCalibrateMode(false);
      applyOffset(result.offsetMs, true);
      window.clearTimeout(noticeTimer);
      display.setCalibrationNotice(result.clamped ? "已达 ±30.0s 上限" : "已对齐当前播放位置");
      noticeTimer = window.setTimeout(() => display.setCalibrationNotice(""), 2500);
    } else if (displayMode === "synced") {
      getPlaybackCommands().seekTo(seekTimeForLyricLine(line.time, timeScale, model().offsetMs, audio.duration));
      syncClock();
    }
    if (previous === lastActiveIndex) centerActiveLine();
  }

  function toggleDisplayMode() {
    clearScrolling();
    displayMode = displayMode === "synced" ? "full" : "synced";
    updateModeUi();
    if (displayMode === "full") {
      stopFrames();
      display.setActive(-1);
      lastActiveIndex = -1;
      return;
    }
    syncClock();
  }

  function setPlaceholder(message: string) {
    if (placeholderElement) display.setPlaceholder(message);
    if (!keepLines) showPlaceholder();
  }

  function setMatchHint(message: string) {
    if (!matchHintElement) return;
    display.setHint(message);
  }

  function aiConfigured() {
    return store.getState().home.aiHasKey === true;
  }

  function setAiRetryEligible(eligible: boolean) {
    aiRetryEligible = eligible;
    display.setAiRetryHidden(!(eligible && aiConfigured()));
  }

  function keepMatchVisible() {
    window.clearTimeout(matchIdleTimer);
    matchIdleTimer = 0;
    display.setIdle(false);
  }

  function disableMatchIdle() {
    matchCanIdle = false;
    keepMatchVisible();
  }

  function isMatchInteractionActive() {
    return Boolean(
      matchElement?.matches(":hover") ||
        matchElement?.contains(document.activeElement),
    );
  }

  function scheduleMatchIdle(delayMs: number) {
    keepMatchVisible();
    if (
      !matchElement ||
      !matchCanIdle ||
      model().matchPanelOpen ||
      matchElement.hidden ||
      !manualRowElement?.hidden ||
      isMatchInteractionActive()
    ) {
      return;
    }
    matchIdleTimer = window.setTimeout(() => {
      matchIdleTimer = 0;
      if (
        matchElement &&
        matchCanIdle &&
        !model().matchPanelOpen &&
        !matchElement.hidden &&
        manualRowElement?.hidden &&
        !isMatchInteractionActive()
      ) {
        display.setIdle(true);
      }
    }, delayMs);
  }

  function resetManualSearchUi() {
    manualSearchVersion++;
    if (manualRowElement) display.setManualHidden(true);
    manualDraft.write("");
    if (manualResultsElement) {
      display.clearResults();
    }
    if (manualSearchButton) {
      display.setManualBusy(false);
    }
  }

  function resetMatchUi() {
    disableMatchIdle();
    clearInteraction();
    resetSubtitles();
    matchInfo = null;
    updateMatchMeta([], currentOffsetMs !== 0, null, null);
    if (matchElement) display.setMatchHidden(true);
    setMatchHint("");
    if (candidatesElement) {
      display.clearCandidates();
    }
    setAiRetryEligible(false);
    resetManualSearchUi();
  }

  function showMatchActions(message: string) {
    if (matchElement) display.setMatchHidden(false);
    setMatchHint(message);
    if (candidatesElement) {
      display.clearCandidates();
    }
    resetManualSearchUi();
  }

  function showNoLyrics(message: string, aiEligible = false) {
    disableMatchIdle();
    setPlaceholder(message);
    showMatchActions("");
    setAiRetryEligible(aiEligible);
  }

  function clearInteraction() {
    clearScrolling();
    window.clearTimeout(noticeTimer);
    display.setCalibrationNotice("");
    display.setTapCalibrateMode(false);
    display.setCalibrationOpen(false);
    display.setMatchPanelOpen(false);
    closeLyricsPreview();
  }

  function suggestedManualKeyword(): string {
    const state = store.getState();
    const current = state.playbackDisplay.currentTrack;
    const resolved = state.lyricsDisplay.resolvedTrack;
    const pages = state.playbackSession.currentPages;
    const cached = state.pages.videoPagesByBvid.get(currentBvid);
    const multi = pages.length > 1 || (cached?.videos ?? 0) > 1;
    const isMultiPart = multi && Boolean(current.actionTrack?.title) && current.title !== current.actionTrack?.title;
    const local = parseLocalTrackIdentity({
      title: current.hasCurrent ? current.title : "",
      uploader: current.uploader,
      musicMetadata: isMultiPart ? null : current.actionTrack?.musicMetadata ?? null,
      isMultiPage: isMultiPart,
    });
    const song = local.source === "metadata" ? local.title
      : resolved?.confirmed && resolved.songName ? stripMvLabel(resolved.songName)
      : local.title;
    const artist = local.source === "metadata" ? local.artist
      : local.artist || (resolved?.confirmed ? resolved.singer : "");
    return formatLyricsSearchKeyword(song, artist);
  }

  function prefillManualInput() {
    if (!manualInputElement) return;
    if (!manualDraft.read().trim()) {
      const keyword = suggestedManualKeyword();
      if (keyword) manualDraft.write(keyword);
    }
  }

  function openLyricsMatchPanel(focusSearch = false) {
    keepMatchVisible();
    display.setMatchPanelOpen(true);
    if (manualRowElement) display.setManualHidden(false);
    prefillManualInput();
    if (focusSearch && manualInputElement) {
      manualInputElement.focus();
      manualInputElement.select();
    }
  }

  function closeLyricsPreview() {
    previewVersion++;
    display.setPreview(null);
  }

  function closeLyricsMatchPanel() {
    closeLyricsPreview();
    manualSearchVersion++;
    if (manualSearchButton) display.setManualBusy(false);
    display.setMatchPanelOpen(false);
    if (manualRowElement) display.setManualHidden(true);
    scheduleMatchIdle(3000);
  }

  async function previewLyricsCandidate(candidate: MergedLyricsCandidate) {
    if (!invoke || !candidate.songId) return;
    const version = ++previewVersion;
    const preview: LyricsPreviewState = { songId: candidate.songId, candidate, status: "loading",
      lines: [], plainLines: [], sync: "unknown", message: "" };
    openLyricsMatchPanel();
    display.setPreview(preview);
    try {
      const lyrics = await invoke("get_lyrics_by_id", { songId: candidate.songId });
      if (version !== previewVersion) return;
      const plainLines = splitPlainLyrics(lyrics.plainText);
      const timed = lyrics.hasLyric && lyrics.lines.length > 0;
      display.setPreview({ ...preview, lines: timed ? lyrics.lines : [], plainLines,
        status: timed ? "ready" : plainLines.length ? "plain" : "empty",
        sync: resolveEffectiveMatchInfo({ lyrics }).sync, message: timed || plainLines.length ? "" : "暂无可预览的歌词" });
    } catch (error) {
      if (version !== previewVersion) return;
      console.warn("歌词预览失败：", error);
      display.setPreview({ ...preview, status: "error", message: "歌词预览失败，请稍后重试" });
    }
  }

  function candidateDetails(value: LyricsCandidateInput & { candidate?: LyricsCandidateInput }) {
    const candidate: LyricsCandidateInput = value?.candidate ?? value ?? {};
    return {
      songId: String(candidate.songId ?? candidate.song_id ?? "").trim(),
      name: String(candidate.name ?? "").trim(),
      singer: String(candidate.singer ?? "").trim(),
      duration: Number(candidate.duration) || 0,
    };
  }

  function showCandidates(result: LyricsOutcome, message: string, candidates: ReturnType<typeof candidateDetails>[]) {
    disableMatchIdle();
    setPlaceholder(message);

    display.setMatchHidden(false);
    const usedKeyword = String(
      result?.usedKeyword ?? result?.used_keyword ?? "",
    ).trim();
    setMatchHint(
      usedKeyword
        ? `“${usedKeyword}”有多个可能结果`
        : "请选择匹配的歌词版本",
    );

    setAiRetryEligible(result.status !== "blocked");
    display.showCandidates(candidates);
  }

  function showResolvedActions(songName = "", singer = "", preservedCandidates?: readonly MergedLyricsCandidate[]) {
    showMatchActions(
      songName
        ? `已匹配：${stripMvLabel(songName)}${singer ? ` - ${singer}` : ""}`
        : "歌词已匹配",
    );
    if (preservedCandidates?.length) {
      display.setMergedCandidates(preservedCandidates, null);
    }
    setAiRetryEligible(true);
    matchCanIdle = true;
    scheduleMatchIdle(3000);
  }

  function currentTrackKey() {
    return currentBvid && currentCid > 0 ? `${currentBvid}:${currentCid}` : "";
  }

  /** 更新匹配结果。keep 表示屏幕上的字幕要留着，只改状态。 */
  function applyOutcome(result: LyricsOutcome | null | undefined, revision: number, keep = false) {
    keepLines = keep;
    try { showOutcome(result, revision); } finally { keepLines = false; }
    if (keep) showCaptionMeta();
  }

  function showOutcome(result: LyricsOutcome | null | undefined, revision: number) {
    const status = result?.status;
    const rawOffset = result?.offsetMs ?? result?.offset_ms;
    if (revision === offsetRevision && rawOffset !== undefined && rawOffset !== null && Number.isFinite(Number(rawOffset))) {
      currentOffsetMs = result?.matchInfo?.timelineSource ? Number(rawOffset) : clampOffset(Number(rawOffset));
    }
    matchInfo = resolveEffectiveMatchInfo(result, currentOffsetMs);
    const userCalibrated = revision === offsetRevision ? matchInfo.userCalibrated : model().userCalibrated;
    if (userCalibrated) matchInfo.timelineSource = "manual";
    updateOffsetValue(userCalibrated);
    const songName = (result?.songName ?? result?.song_name ?? "").trim();
    const singer = result?.singer ?? "";
    pending = identityCandidates(result);
    const resolvedTrack = songName ? { songName, singer, confirmed: result?.matchInfo?.identity?.state === "confirmed" } : null;
    const candidates = (result?.candidates ?? []).map(candidateDetails).filter(candidate => candidate.songId && candidate.name);
    const merged = mergeLyricsCandidates(candidates);
    const identity = matchInfo.identity;
    const preferred = identity.state === "pending" ? candidateDetails(identity.bestCandidate) : null;
    const best = preferred ? mergeLyricsCandidates([preferred, ...candidates])[0] : status === "candidates" ? merged[0] ?? null : null;
    const lyric = result?.lyrics;
    const parsed = (lyric?.hasLyric ?? lyric?.has_lyric) === false ? [] : lyric?.lines ?? [];
    updateMatchMeta(parsed, userCalibrated, resolvedTrack, best);
    loadedTrackKey = status === "error" ? "" : currentTrackKey();
    if (status === "bound" || status === "auto") {
      display.setStatus(status);
      if (parsed.length) {
        if (!keepLines) render(parsed);
        showResolvedActions(songName, singer, merged);
        return;
      }
      showNoLyrics("暂无歌词", true);
      return;
    }
    if (status === "plain" || status === "error" || status === "blocked" || status === "candidates") {
      display.setStatus(status);
      const message = status === "plain" ? "歌词暂无时间轴"
        : status === "error" ? "歌词服务暂时不可用"
        : status === "blocked" ? "歌词请求受限，请稍后再试"
        : "未自动匹配到歌词";
      if (result && candidates.length) showCandidates(result, message, candidates);
      else showNoLyrics(message, status !== "blocked");
      display.setMergedCandidates(merged, best);
      if (status === "plain" && !keepLines) display.setPlainLines(splitPlainLyrics(lyric?.plainText));
      return;
    }
    if (status === "skip") {
      display.setStatus(status);
      showNoLyrics("纯音乐或合集 · 未自动匹配");
      return;
    }
    if (status !== "none") {
      console.warn("未知歌词匹配状态：", status);
    }
    display.setStatus("none");
    showNoLyrics("暂无歌词", true);
  }

  function isCurrentRequest(version: number, bvid: string, cid: number) {
    return (
      version === lyricsRequestVersion &&
      bvid === currentBvid &&
      cid === currentCid
    );
  }

  function immersiveVisible() {
    const presentation = store.getState().playbackDisplay.presentation;
    return presentation.immersiveOpen && !presentation.immersiveHidden;
  }

  async function showResult(version: number, bvid: string, cid: number, result: LyricsOutcome, revision: number) {
    const captioned = () => Boolean(model().subtitles.active);
    const lyric = result.lyrics, rows = (lyric?.hasLyric ?? lyric?.has_lyric) === false ? [] : lyric?.lines ?? [];
    const confident = (result.status === "auto" || result.status === "bound") && rows.length > 0;
    const sure = confident && !identityCandidates(result).length;
    const swapping = sure && captioned() && !model().subtitles.manual;
    if (swapping) {
      await nextLineChange();
      if (!isCurrentRequest(version, bvid, cid)) return;
    }
    // 用户自己选的字幕一直留着；没把握时，已经显示的字幕也留着，纯音乐的 AI 字幕除外。
    const { active, manual } = model().subtitles;
    const keep = Boolean(active) && (manual || !sure && !(result.status === "skip" && active?.ai));
    applyOutcome(result, revision, keep);
    setMusic(result.song_id, confident ? rows : [], result.status === "plain" ? splitPlainLyrics(lyric?.plainText) : []);
    if (swapping && !keep) settleSwap();
  }

  /** 后台补查：另一个来源更好的版本，或者自动 AI 识别。不挡显示，用户手动选过就不换。 */
  async function lookFurther(version: number, bvid: string, cid: number) {
    if (!invoke) return;
    try {
      const revision = offsetRevision, result = await requestLyrics(invoke, store.getState(), bvid, cid, false, false, true);
      if (!isCurrentRequest(version, bvid, cid) || model().subtitles.manual) return;
      const known = Boolean(songId) && music.length > 0;
      if (known ? !["auto", "bound"].includes(result.status) || result.song_id === songId : result.status === model().status && !result.candidates?.length) return;
      if (known && !model().subtitles.active) {
        await nextLineChange();
        if (!isCurrentRequest(version, bvid, cid) || model().subtitles.manual) return;
      }
      await showResult(version, bvid, cid, result, revision);
      if (known) settleSwap();
    } catch (error) {
      if (isCurrentRequest(version, bvid, cid)) console.warn("后台补查歌词失败：", error);
    }
  }

  async function resolveAt(version: number, bvid: string, cid: number, force = false, useAi = false) {
    if (!invoke) throw new Error("Tauri invoke 不可用");
    for (let attempt = 0; ; attempt++) {
      const revision = offsetRevision;
      await flushOffsetSave();
      if (!isCurrentRequest(version, bvid, cid)) return;
      try {
        const result = await requestLyrics(invoke, store.getState(), bvid, cid, force, useAi);
        if (!isCurrentRequest(version, bvid, cid)) return;
        await showResult(version, bvid, cid, result, revision);
        if (result.more) void lookFurther(version, bvid, cid);
        return;
      } catch (error) {
        if (attempt === 0 && isCurrentRequest(version, bvid, cid) && String(error).includes("歌词绑定或校准已变化")) continue;
        throw error;
      }
    }
  }

  function writeBinding(version: number, bvid: string, cid: number, binding: { songId: string; songName: string; singer: string }): Promise<void> {
    const task = bindingWriteQueue.then(async () => {
      if (!isCurrentRequest(version, bvid, cid) || !invoke) return;
      await invoke("set_lyrics_binding", { bvid, cid, ...binding });
    });
    bindingWriteQueue = task.catch(error => console.warn("歌词绑定保存失败：", error));
    return task;
  }

  /** 从头找一次：歌词和字幕同时开始。 */
  async function beginResolve(version: number, bvid: string, cid: number, message: string, failure: string, force = false, useAi = false) {
    lineWaiter?.();
    display.setStatus("loading");
    setPlaceholder(message);
    resetMatchUi();
    loadedTrackKey = "";
    startSubtitles();
    try {
      await resolveAt(version, bvid, cid, force, useAi);
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn(failure, error);
      display.setStatus("error");
      keepLines = Boolean(model().subtitles.active);
      showNoLyrics("暂无歌词", true);
      keepLines = false;
      setMusic("", [], []);
    }
  }

  function startTrackResolve(version: number, bvid: string, cid: number) {
    void beginResolve(version, bvid, cid, "正在匹配歌词…", "歌词自动匹配失败：");
  }

  function enterImmersive() {
    mobile?.addEventListener("change", syncSurface);
    document.addEventListener("visibilitychange", syncSurface);
    for (const event of clockEvents) audio?.addEventListener(event, syncClock);
    for (const event of scrollIntentEvents) linesElement?.addEventListener(event, pauseAutoScrollForUser, { passive: true });
    linesElement?.addEventListener("scroll", notifyLyricsUserScroll);
    syncClock();
    if (matchCanIdle) scheduleMatchIdle(3000);
    resolveCurrentTrack();
  }

  // 切歌时当前曲目先变，歌词身份要等取流成功才变；期间解析会把新歌标题用在旧视频上。
  function trackSwitching() {
    const { bvid } = store.getState().playbackDisplay.currentTrack;
    return Boolean(bvid) && bvid !== currentBvid;
  }

  function resolveCurrentTrack() {
    if (!currentBvid || currentCid <= 0 || trackSwitching()) return;
    if (loadedTrackKey === currentTrackKey()) return;
    const version = ++lyricsRequestVersion;
    startTrackResolve(version, currentBvid, currentCid);
  }

  function leaveImmersive() {
    mobile?.removeEventListener("change", syncSurface);
    document.removeEventListener("visibilitychange", syncSurface);
    for (const event of clockEvents) audio?.removeEventListener(event, syncClock);
    for (const event of scrollIntentEvents) linesElement?.removeEventListener(event, pauseAutoScrollForUser);
    linesElement?.removeEventListener("scroll", notifyLyricsUserScroll);
    stopFrames();
    clearInteraction();
    keepMatchVisible();
    ++lyricsRequestVersion;
    if (subtitles) resetAutomatic();
    ++manualSearchVersion;
    if (manualSearchButton) display.setManualBusy(false);
    void flushOffsetSave();
  }

  function handleTrackChanged(event: WindowEventMap["bili-track-changed"]) {
    const bvid =
      typeof event?.detail?.bvid === "string"
        ? event.detail.bvid.trim()
        : "";
    const cid = Number(event?.detail?.cid);
    if (event.detail?.bvid === "" && cid === 0) {
      void flushOffsetSave();
      ++lyricsRequestVersion;
      ++manualSearchVersion;
      lastTrackKey = currentBvid = "";
      currentCid = currentOffsetMs = 0;
      display.setStatus("idle");
      offsetRevision++;
      loadedTrackKey = "";
      updateOffsetValue();
      showPlaceholder();
      resetMatchUi();
      return;
    }
    if (!bvid || !Number.isSafeInteger(cid) || cid <= 0) return;

    const trackKey = `${bvid}:${cid}`;
    if (trackKey === lastTrackKey) return;
    void flushOffsetSave();
    lastTrackKey = trackKey;
    const version = ++lyricsRequestVersion;
    currentBvid = bvid;
    currentCid = cid;
    currentOffsetMs = 0;
    offsetRevision++;
    loadedTrackKey = "";
    updateOffsetValue();
    if (!immersiveVisible()) {
      display.setStatus("idle");
      showPlaceholder();
      resetMatchUi();
      return;
    }
    startTrackResolve(version, bvid, cid);
  }

  function confirmLyricsPreview() {
    const preview = model().preview;
    if (preview?.status !== "ready" || !preview.lines.length) return;
    const parsed = preview.lines.map(line => ({ ...line, words: line.words?.slice() }));
    void bindSong(preview.candidate, parsed);
  }

  async function bindSong(candidate: ReturnType<typeof candidateDetails> & { rawName?: string }, parsed?: LyricsLine[]) {
    const bvid = currentBvid;
    const cid = currentCid;
    if (!invoke || !bvid || cid <= 0 || !candidate.songId) return;

    const version = ++lyricsRequestVersion;
    subtitles = null;
    closeLyricsPreview();
    display.setManualBusy(false);
    disableMatchIdle();
    setMatchHint("正在加载歌词…");
    loadedTrackKey = "";
    try {
      if (!parsed) {
        const lyrics = await invoke("get_lyrics_by_id", { songId: candidate.songId });
        if (!isCurrentRequest(version, bvid, cid)) return;
        if (!lyrics.hasLyric || !lyrics.lines.length) {
          setMatchHint(lyrics.plainText ? "歌词暂无时间轴，未更改绑定" : "此版本暂无歌词，未更改绑定");
          return;
        }
        parsed = lyrics.lines;
      }
      const songName = candidate.rawName || candidate.name || candidate.songId;
      const singer = candidate.singer || "";
      await writeBinding(version, bvid, cid, { songId: candidate.songId, songName, singer });
      if (!isCurrentRequest(version, bvid, cid)) return;
      const previousCandidates = model().mergedResults.length ? model().mergedResults : model().mergedCandidates;
      clearInteraction();
      const userCalibrated = matchInfo?.userCalibrated ?? model().userCalibrated;
      if (!userCalibrated) currentOffsetMs = 0;
      updateOffsetValue(userCalibrated);
      matchInfo = { identity: { state: "confirmed" }, recording: "unknown", timeScale: 1, userCalibrated,
        timelineSource: userCalibrated ? "manual" : "original", originalTiming: matchInfo?.originalTiming,
        sync: parsed.some(line => line.words?.length) ? "word" : "line", versionTags: [],
        source: detectLyricSource(candidate.songId), evidence: ["manualBinding"] };
      pending = [];
      display.setStatus("bound");
      updateMatchMeta(parsed, userCalibrated, { songName, singer, confirmed: true }, null);
      render(parsed);
      showResolvedActions(songName, singer, previousCandidates);
      loadedTrackKey = currentTrackKey();
      setMusic(candidate.songId, parsed, [], true);
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn("加载已选歌词失败：", error);
      setMatchHint("加载歌词失败，未更改绑定");
    } finally {
      if (isCurrentRequest(version, bvid, cid) && !subtitles) startSubtitles();
    }
  }

  async function rejectCandidates() {
    const bvid = currentBvid;
    const cid = currentCid;
    const { mergedCandidates, bestCandidate } = model();
    const songIds = [...new Set([...mergedCandidates.flatMap(candidate => candidate.songIds), ...(bestCandidate?.songIds ?? [])])];
    if (!invoke || !bvid || cid <= 0 || !songIds.length) return;
    const version = ++lyricsRequestVersion;
    closeLyricsPreview();
    display.setStatus("none");
    pending = [];
    keepLines = Boolean(model().subtitles.active);
    showNoLyrics("未自动匹配到歌词", true);
    keepLines = false;
    setMusic("", [], []);
    try {
      await invoke("reject_lyrics_candidates", { bvid, cid, songIds });
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn("歌词候选排除失败：", error);
      setMatchHint("未能保存排除记录");
    }
  }

  function showManualMessage(message: string) {
    if (!manualResultsElement) return;
    display.showResultMessage(message);
  }

  function renderManualResults(result: CommandMap["search_lyrics_songs"]["result"] | null | undefined) {
    if (!manualResultsElement) return;
    const candidates = (Array.isArray(result) ? result : [])
      .map(candidateDetails)
      .filter((candidate) => candidate.songId && candidate.name)
      .slice(0, 10);
    if (!candidates.length) {
      showManualMessage("没有找到相关歌曲");
      return;
    }

    display.setMergedResults(mergeLyricsCandidates(candidates));
    display.showResults(candidates.map(candidate => {
      const duration = formatCandidateDuration(candidate.duration);
      const details = [candidate.singer ? `- ${candidate.singer}` : "", duration ? `· ${duration}` : ""].filter(Boolean);
      return { ...candidate, metadata: details.join(" ") };
    }));
  }

  function isCurrentManualSearch(requestVersion: number, searchVersion: number, bvid: string, cid: number) {
    return searchVersion === manualSearchVersion && isCurrentRequest(requestVersion, bvid, cid);
  }

  async function searchManualSongs() {
    if (manualSearchButton?.disabled) return;
    const keyword = manualDraft.read().trim();
    if (!keyword) {
      showManualMessage("请输入歌名或歌手");
      manualInputElement?.focus();
      return;
    }
    if (!invoke) {
      console.warn("歌词手动搜索失败：Tauri invoke 不可用");
      showManualMessage("搜索失败，请稍后重试");
      return;
    }

    const requestVersion = lyricsRequestVersion;
    const searchVersion = ++manualSearchVersion;
    const bvid = currentBvid;
    const cid = currentCid;
    if (manualSearchButton) {
      display.setManualBusy(true);
    }
    if (manualResultsElement) {
      display.clearResults();
    }
    try {
      const result = await invoke("search_lyrics_songs", { keyword, options: lyricsOptions(store.getState(), currentBvid, currentCid, false) });
      if (!isCurrentManualSearch(requestVersion, searchVersion, bvid, cid)) return;
      renderManualResults(result);
    } catch (error) {
      if (!isCurrentManualSearch(requestVersion, searchVersion, bvid, cid)) return;
      console.warn("歌词手动搜索失败：", error);
      showManualMessage("搜索失败，请稍后重试");
    } finally {
      if (isCurrentManualSearch(requestVersion, searchVersion, bvid, cid) && manualSearchButton) {
        display.setManualBusy(false);
      }
    }
  }

  async function rematchCurrentTrack() {
    const bvid = currentBvid;
    const cid = currentCid;
    if (!invoke || !bvid || cid <= 0 || trackSwitching()) return;

    await beginResolve(++lyricsRequestVersion, bvid, cid, "正在重新匹配…", "歌词重新匹配失败：", true);
  }

  async function retryWithAi() {
    const bvid = currentBvid;
    const cid = currentCid;
    if (!invoke || !bvid || cid <= 0 || trackSwitching()) return;

    await beginResolve(++lyricsRequestVersion, bvid, cid, "正在匹配歌词…", "歌词 AI 匹配失败：", false, true);
  }

  installPlaybackCallbacks({
    seekLyricLine,
    adjustLyricsOffset: adjustOffset,
    resetLyricsOffset: () => { void restoreTiming(false); },
    chooseLyricsSource: value => { void subtitles?.select(value); },
    recalibrateLyrics: restore => { void restoreTiming(true, !restore); },
    lyricsSurface: (visible, tab) => {
      surfaceOpen = visible;
      lyricsTab = tab;
      syncSurface();
    },
    toggleLyricsCalibration: () => {
      if (model().calibrationOpen) display.setTapCalibrateMode(false);
      display.setCalibrationOpen(!model().calibrationOpen);
    },
    toggleLyricsTapCalibrate: () => display.setTapCalibrateMode(!model().tapCalibrateMode),
    toggleLyricsWordSync: () => togglePreference(wordKey),
    toggleLyricsTranslation: () => togglePreference(translationKey),
    openLyricsMatchPanel, closeLyricsMatchPanel, previewLyricsCandidate, closeLyricsPreview,
    confirmLyricsPreview, notifyLyricsUserScroll, resumeLyricsAutoScroll,
    rematchLyrics: () => { void rematchCurrentTrack(); },
    bindLyrics: candidate => { void bindSong(candidate); },
    rejectLyrics: () => { void rejectCandidates(); },
    retryLyricsAi: () => { void retryWithAi(); },
    bindManualLyrics: candidate => {
      if (!currentBvid || currentCid <= 0) { showManualMessage("当前没有可绑定的播放曲目"); return; }
      void bindSong(candidate);
    },
  });

  let lastVisible = false;
  let lastAiConfigured = false;
  let lastSources = store.getState().settings.lyrics;
  const accountScope = () => {
    const { generation, epoch, status, loggingOut, health } = store.getState().account;
    return [generation, epoch, status, loggingOut, health === "restricted"].join(":");
  };
  let lastAccount = accountScope();
  function syncLyricsEnvironment() {
    const state = store.getState();
    const presentation = state.playbackDisplay.presentation;
    const visible = presentation.immersiveOpen && !presentation.immersiveHidden;
    const configured = state.home.aiHasKey === true;
    if (configured !== lastAiConfigured) {
      lastAiConfigured = configured;
      display.setAiRetryHidden(!(aiRetryEligible && configured));
    }
    const nextAccount = accountScope();
    if (nextAccount !== lastAccount) {
      lastAccount = nextAccount;
      if (subtitles) resetAutomatic();
      startSubtitles();
    }
    if (lastSources !== state.settings.lyrics) {
      const previous = lastSources;
      lastSources = state.settings.lyrics;
      if (previous.autoAlign !== lastSources.autoAlign) {
        if (subtitles) resetAutomatic();
        startSubtitles();
      }
      if (previous.vkeys !== lastSources.vkeys || previous.lrclib !== lastSources.lrclib || previous.autoAi !== lastSources.autoAi) {
        loadedTrackKey = "";
        if (visible && lastVisible) resolveCurrentTrack();
      }
    }
    if (visible !== lastVisible) {
      lastVisible = visible;
      if (visible) enterImmersive();
      else leaveImmersive();
    }
  }
  store.subscribe(syncLyricsEnvironment);
  syncLyricsEnvironment();

  audio?.addEventListener("timeupdate", updateActiveLine);
  offsetMinusButton?.addEventListener("click", () => adjustOffset(-500));
  offsetPlusButton?.addEventListener("click", () => adjustOffset(500));
  modeToggleButton?.addEventListener("click", toggleDisplayMode);
  window.addEventListener("bili-track-changed", (event) => {
    handleTrackChanged(event);
  });
  matchManualButton?.addEventListener("click", () => {
    if (!manualRowElement) return;
    keepMatchVisible();
    if (!manualRowElement.hidden) {
      display.setMatchPanelOpen(false);
      resetManualSearchUi();
      return;
    }
    openLyricsMatchPanel(true);
  });
  matchRematchButton?.addEventListener("click", () => {
    void rematchCurrentTrack();
  });
  manualSearchButton?.addEventListener("click", () => {
    void searchManualSongs();
  });
  manualInputElement?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void searchManualSongs();
  });
  matchElement?.addEventListener("mouseenter", keepMatchVisible);
  matchElement?.addEventListener("mouseleave", () => {
    scheduleMatchIdle(1500);
  });
  matchElement?.addEventListener("focusin", keepMatchVisible);
  matchElement?.addEventListener("focusout", (event) => {
    if (matchElement.contains((event.relatedTarget as Node | null))) return;
    scheduleMatchIdle(1500);
  });

  return {
    async loadBySongId(songId: string, context?: { bvid?: unknown; cid?: unknown }) {
      void flushOffsetSave();
      const version = ++lyricsRequestVersion;
      display.setStatus("loading");
      currentOffsetMs = 0;
      currentBvid = "";
      currentCid = 0;
      offsetRevision++;
      loadedTrackKey = "";
      displayMode = "synced";
      updateOffsetValue();
      updateModeUi();
      showPlaceholder();
      resetMatchUi();

      try {
        if (!invoke) throw new Error("Tauri invoke 不可用");
        const result = await invoke("get_lyrics_by_id", { songId });
        if (version !== lyricsRequestVersion) return;
        if (!result?.hasLyric) {
          display.setStatus("none");
          console.warn("未找到歌词");
          showPlaceholder();
          return;
        }

        const parsed = result.lines;
        matchInfo = resolveEffectiveMatchInfo({ song_id: songId, lyrics: result }, currentOffsetMs);
        updateMatchMeta(parsed, model().userCalibrated, null, null);
        if (!parsed.length) {
          const plain = splitPlainLyrics(result.plainText);
          display.setStatus(plain.length ? "plain" : "none");
          setPlaceholder(plain.length ? "歌词暂无时间轴" : "暂无歌词");
          display.setPlainLines(plain);
          return;
        }
        display.setStatus("bound");
        render(parsed);

        const bvid =
          typeof context?.bvid === "string" ? context.bvid.trim() : "";
        const cid = Number(context?.cid);
        if (bvid && Number.isSafeInteger(cid) && cid > 0) {
          currentBvid = bvid;
          currentCid = cid;
          const revision = offsetRevision;
          try {
            const offset = clampOffset(
              Number(await invoke("get_lyrics_offset", { bvid, cid })) || 0,
            );
            if (version === lyricsRequestVersion && revision === offsetRevision) {
              currentOffsetMs = offset;
              updateOffsetValue();
              updateMatchMeta(parsed, offset !== 0, null, null);
              syncClock();
            }
          } catch (error) {
            if (version !== lyricsRequestVersion || revision !== offsetRevision) return;
            console.warn("歌词偏移读取失败：", error);
          }
        }
      } catch (error) {
        if (version !== lyricsRequestVersion) return;
        console.warn("歌词加载失败：", error);
        display.setStatus("error");
        showPlaceholder();
      }
    },
    clear: showPlaceholder,
  };
}

export { certainNext, identityCandidates, initializeLyrics, lyricsOptions, prepareNextLyrics, requestLyrics, setMiniLyricsOn };
