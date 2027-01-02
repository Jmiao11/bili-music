import { neighborTrack } from "../playback/neighbors.ts";
import { createLyricsRetries, lyricsExpired, lyricsSourceKey, subtitleLines, subtitleRestricted, type PreparedCaptions, displayLyrics, displayPlain, automaticSubtitle, chineseSubtitle, choiceId, createSubtitleSession, languageKey, type SongHint } from "./subtitles.ts";
import {readLyricsDraft,writeLyricsDraft} from "../../platform/draft-ports.ts";
import { installPlaybackCallbacks } from "../playback/root-playback.ts";
import { getApplicationStore } from "../home/home.ts";
import type { ApplicationSnapshot } from "../../store/application-store.ts";
import { isGenericPart, normalizeDisplayTitle, parseLocalTrackIdentity, stripMvLabel } from "../../shared/track-utils.ts";
import { getPlaybackCommands } from "../settings/appearance.ts";
import { calibrationOffsetMsForLine, createLyricClock, lyricDisplayTime, seekTimeForLyricLine } from "./lyric-clock.ts";
import { publishLyricFrame, resetLyricFrame } from "./lyric-frame.ts";
import {
  activeLineIndexAt, buildLineWordRanges, computeWordProgress, detectLyricSource, lyricSourceLabel, formatCandidateDuration,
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
  // 「无字幕原版」这样的分 P 就是整首歌，曲名在视频标题里。
  const multi = (pages.length > 1 || (cached?.videos ?? 0) > 1 || (page?.page ?? cachedPage?.page ?? 1) > 1) && !isGenericPart(page?.part || cachedPage?.part || "");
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
    netease: state.settings.lyrics.netease,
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

/** 判断这首歌唱什么语言的依据，沉浸页和小窗共用。 */
function songHint(title: string, lyrics: readonly string[] = []): SongHint {
  return { title: parseLocalTrackIdentity({ title }).title, lyrics };
}

/** 中、低把握及时间未核对的录音都可以再用字幕核对。 */
function identityCandidates(outcome: Partial<CommandContract.ResolveOutcome> | null | undefined): CommandContract.Candidate[] {
  const info = outcome?.matchInfo, identity = info?.identity;
  if (!outcome || outcome.status === "skip" || outcome.status === "blocked" || info?.userCalibrated || info?.originalTiming || info?.evidence?.includes("manualBinding")) return [];
  // 某个来源故障时，另一个来源仍可能给出可核对的候选。
  if ((outcome.status === "bound" || outcome.status === "auto") && identity?.state !== "pending") return [];
  return [...(identity?.state === "pending" ? [identity.bestCandidate] : []), ...(outcome.candidates ?? []).map(row => row.candidate)].filter(row => row?.song_id);
}

/** 小窗只在当前歌词、字幕和后台补查都结束后允许预取。 */
let miniLyricsReady: (() => boolean) | undefined;
function setMiniLyricsOn(ready?: () => boolean): void { miniLyricsReady = ready; }

function certainNext({ playbackQueue, playbackSession, pages }: ApplicationSnapshot) {
  const { queue, currentIndex, loopMode, queueSource } = playbackQueue;
  if (loopMode === "single" || queueSource === "collection") return;
  const next = neighborTrack(playbackQueue, playbackSession.currentPages.length > 1, 1);
  if (!next || next.bvid === queue[currentIndex].bvid || (pages.videoPageCounts.get(next.bvid) ?? 0) > 1) return;
  return next;
}

const SUBTITLE_TTL = 600_000;
type PreparedTrack = {
  scope: CommandContract.SubtitleScope;
  title: string;
  saved: string;
  blocked: boolean;
  lyrics?: Promise<CommandContract.ResolveOutcome>;
  captions?: PreparedCaptions;
};
// 只留一首。切到该分 P 时连在途请求一起交给播放页或小窗，原始文字仍用于校准。
let prepared: PreparedTrack | undefined;

function takePreparedCaptions(scope: CommandContract.SubtitleScope) {
  const item = prepared;
  if (!item || item.scope.bvid !== scope.bvid || item.scope.cid !== scope.cid ||
      item.scope.generation !== scope.generation || item.scope.loggedIn !== scope.loggedIn) return;
  const captions = item.captions;
  item.captions = undefined;
  if (captions && (item.blocked || performance.now() - captions.at < SUBTITLE_TTL)) return captions;
}

function prepareCaptions(invoke: CommandInvoke, item: PreparedTrack, current: () => boolean) {
  const { scope, saved } = item;
  const batch: PreparedCaptions = { at: performance.now(), list: invoke("list_subtitles", scope), lines: new Map() };
  item.captions = batch;
  function download(choice: CommandContract.SubtitleChoice) {
    const request = subtitleLines(invoke, scope, choice);
    batch.lines.set(choiceId(choice), request);
    return request;
  }
  return batch.list.then(async ({ choices }) => {
    const hint = songHint(item.title);
    while (!item.blocked && current()) {
      const choice = saved ? choices.find(c => choiceId(c) === saved) : automaticSubtitle(choices, hint);
      if (!choice) return;
      try {
        await download(choice);
      } catch (error) {
        if (saved || subtitleRestricted(error)) throw error;
        choices = choices.filter(row => row !== choice);
        continue;
      }
      const chinese = !saved && languageKey(choice.language) !== "zh" ? chineseSubtitle(choices) : undefined;
      if (chinese && !item.blocked && current()) await download(chinese);
      return;
    }
  }).catch(error => {
    if (subtitleRestricted(error)) item.blocked = true;
    else if (!batch.lines.size) item.captions = undefined;
    throw error;
  });
}

function prepareNextLyrics(invoke: CommandInvoke, state: ApplicationSnapshot, stillCurrent: () => boolean = () => true,
  storage?: Pick<Storage, "getItem">) {
  const next = certainNext(state), { account, settings } = state;
  if (!next || account.loggingOut || account.health === "restricted" || lyricsRequest || !stillCurrent()) return Promise.resolve();
  const { bvid, title: rawTitle, durationSeconds, musicMetadata } = next;
  async function prepare() {
    const cached = state.pages.videoPagesByBvid.get(bvid) ?? (await invoke("get_cached_video_pages", { bvids: [bvid] }))[bvid];
    if (!stillCurrent() || lyricsRequest) return;
    const pages = cached ?? await invoke("get_video_meta", { bvid });
    if (!stillCurrent() || lyricsRequest || pages.videos !== 1 || pages.pages.length !== 1) return;
    const page = pages.pages[0], { cid } = page;
    const duration = "durationSeconds" in page ? page.durationSeconds : page.duration;
    const saved = storage?.getItem(lyricsSourceKey(bvid, cid)) ?? "";
    const scope = { bvid, cid, generation: account.generation, loggedIn: account.status === "authenticated" };
    const title = normalizeDisplayTitle(rawTitle).trim();
    const item: PreparedTrack = { scope, saved, title, blocked: false };
    prepared = item;
    if (!saved || saved === "music") {
      const suggested = state.home.recommendations.find(entry => entry.bvid === bvid);
      const options = { vkeys: settings.lyrics.vkeys, lrclib: settings.lyrics.lrclib, netease: settings.lyrics.netease, autoAi: false, useAi: false, title,
        ...(musicMetadata ? { musicMetadata } : {}),
        ...(suggested?.title ? { recommendation: { title: normalizeDisplayTitle(suggested.title).trim(), artist: "" } } : {}),
        part: "", duration: Math.round(duration || durationSeconds) };
      item.lyrics = invoke("resolve_lyrics", { bvid, cid, force: false, options }).then(result => {
        if (result.status === "blocked") item.blocked = true;
        return result;
      }, error => {
        if (subtitleRestricted(error)) item.blocked = true;
        else item.lyrics = undefined;
        throw error;
      });
    }
    await Promise.all([item.lyrics, saved === "music" ? undefined : prepareCaptions(invoke, item, stillCurrent)]);
  }
  return prepare();
}

// 后端只认最后一次请求。A → B → A 时不能复用第一次 A 的在途结果。
let lyricsRequest: { key: string; result: Promise<CommandContract.ResolveOutcome> } | undefined;
function requestLyrics(invoke: CommandInvoke, state: ApplicationSnapshot, bvid: string, cid: number,
  { retries, valid, force = false, useAi = false, more = false }: {
    retries: ReturnType<typeof createLyricsRetries>; valid(): boolean; force?: boolean; useAi?: boolean; more?: boolean;
  }) {
  const options = lyricsOptions(state, bvid, cid, useAi, more);
  if (!state.playbackDisplay.presentation.immersiveOpen && !miniLyricsReady) options.autoAi = false;
  const args = { bvid, cid, force, options }, key = JSON.stringify(args);
  function fetch(): Promise<CommandContract.ResolveOutcome> {
    if (lyricsRequest?.key === key) return lyricsRequest.result;
    const result = invoke("resolve_lyrics", args).finally(() => {
      if (lyricsRequest?.result === result) lyricsRequest = undefined;
    });
    lyricsRequest = { key, result };
    return result;
  }
  const item = prepared?.scope.bvid === bvid && prepared.scope.cid === cid &&
    prepared.scope.generation === state.account.generation ? prepared : undefined;
  const ready = item?.lyrics;
  if (item) item.lyrics = undefined;
  // 强制重匹配、主动 AI 和补查都只执行一次。首轮标了 more 的错误已有补查负责。
  if (force || useAi || more) return fetch();
  return retries.get("music", fetch, valid, ready?.then(outcome => {
    if (outcome.status === "error") return;
    return options.autoAi && ["candidates", "none"].includes(outcome.status) ? { ...outcome, more: true } : outcome;
  }), result => result.status === "error" && result.retryable === true && !result.more);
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
  let retries = createLyricsRetries(window);
  let lastTrackKey = "";
  let loadedTrackKey = "";
  let firstProgress: { at: number; time: number } | null = null;
  /** 当前曲目已开始静默匹配，开关播放页不再重启这次查询。 */
  let silent = false;
  let aiPending = false;
  const foreground = () => document.visibilityState !== "hidden" && document.documentElement.dataset.windowHidden !== "true";
  let manualSearchVersion = 0;
  let bindingWriteQueue: Promise<void> = Promise.resolve();
  let aiRetryEligible = false;
  let matchIdleTimer = 0;
  let matchCanIdle = false;
  const display = store.actions.lyricsDisplay;
  const manualDraft = { read:readLyricsDraft,write:writeLyricsDraft };
  const model = () => store.getState().lyricsDisplay;
  const clock = createLyricClock();
  const clockEvents = ["play", "pause", "ratechange"];
  const scrollIntentEvents = ["wheel", "touchstart", "pointerdown", "keydown"];
  const scrollKeys = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Tab"];
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const wordKey = "bilibili-music.lyrics-word-sync";
  const translationKey = "bilibili-music.lyrics-translation";
  /** 当前句停在歌词区偏上一点的位置。 */
  const lineAnchor = .42;
  let frameId = 0;
  let ranges: TimedWordRange[] = [];
  let scrollTimer = 0;
  /** 最近一次滚轮或滚动的时刻和滚轮幅度，用来认出触控板松手后的惯性。 */
  let scrolledAt = -Infinity;
  let wheelSize = 0;
  let momentumTimer = 0;
  let layoutWatcher: ResizeObserver | null = null;
  let noticeTimer = 0;
  let previewVersion = 0;
  let matchInfo: CommandContract.LyricMatchInfo | null = null;
  let music: LyricsLine[] = [];
  /** 正式歌词实际显示的样子：可能补上了字幕里的中文。校准仍用原来的 music。 */
  let musicRows: LyricsLine[] = [];
  let plain: string[] = [];
  let songId = "";
  let versionScale = 1;
  let pending: CommandContract.Candidate[] = [];
  const mobile = window.matchMedia?.("(max-width: 760px)");
  let surfaceOpen = false;
  let lyricsTab = false;
  let lyricsSurface = false;
  function syncSurface(event?: Event) {
    const visible = surfaceOpen && foreground() && (!mobile?.matches || lyricsTab);
    if (visible === lyricsSurface) return;
    lyricsSurface = visible;
    if (visible) {
      if (event?.type === "visibilitychange" && model().status === "idle") resolveCurrentTrack();
      else startSubtitles();
      syncClock();
    } else {
      cancelFrame();
      if (subtitles && !subtitles.restricted && (!silent || !foreground())) resetAutomatic();
    }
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
    if (musicRows.length) render(musicRows);
    else {
      showPlaceholder();
      if (plain.length) display.setPlainLines(displayPlain(plain));
    }
  }

  function resetSubtitles() {
    subtitles = null;
    music = musicRows = [];
    plain = [];
    songId = "";
    versionScale = 1;
    musicReady = false;
    pending = [];
    display.subtitles(null);
  }

  function showCaptionMeta() {
    display.setMatchMeta({ matchInfo: null, userCalibrated: false, timeScale: 1, wordSyncReliable: false,
      resolvedTrack: model().resolvedTrack, bestCandidate: model().bestCandidate });
    display.setOffsetMs(0, "0.0s", false);
  }

  function labelMusic() {
    const hasMusic = Boolean(music.length || plain.length), source = matchInfo?.source;
    const platform = lyricSourceLabel(detectLyricSource("", source)) || "歌词";
    const sync = plain.length ? (model().status === "untimed" ? "全文" : "纯文本") : matchInfo?.sync === "word" ? "逐字" : "逐行";
    display.subtitles({ musicLabel: hasMusic ? platform + " · " + sync : "", versionScale,
      ...(model().subtitles.active ? {} : { selected: hasMusic ? "music" : "" }) });
  }

  // 歌词和字幕谁都可能先到。时间未核对时，等确认没有可用字幕再显示全文。
  function showPlainIfReady(checked: boolean) {
    const { status, subtitles, plainLines } = model();
    if (plain.length && !plainLines.length && !subtitles.active && (status === "plain" || checked)) display.setPlainLines(displayPlain(plain));
  }

  function subtitlesChecked(reason?: string) {
    showPlainIfReady(true);
    display.subtitles({ checked: true, ...(reason && { reason }) });
  }

  function expiredRequest() {
    if (model().status === "blocked") return;
    if (subtitles?.restricted || model().subtitles.active || music.length || plain.length || pending.length) {
      if (model().status === "loading") {
        display.setStatus("none");
        setMusic("", [], []);
      }
      return;
    }
    silent = false;
    firstProgress = null;
    loadedTrackKey = "";
    display.setStatus("idle");
    display.setPlaceholder("");
  }

  function startSubtitles(force = false) {
    if (!invoke || !currentBvid || !foreground() || (!silent && (!lyricsSurface || !immersiveVisible())) ||
        model().status === "blocked" || model().status === "idle" || subtitles) return;
    if (musicReady) labelMusic();
    const { account } = store.getState();
    if (account.loggingOut) return subtitlesChecked();
    if (account.health === "restricted") return subtitlesChecked("账号请求受限");
    const scope = { bvid: currentBvid, cid: currentCid, generation: account.generation, loggedIn: account.status === "authenticated" };
    const revision = offsetRevision;
    const track = lyricsOptions(store.getState(), currentBvid, currentCid, false);
    const session = createSubtitleSession({
      scope, invoke, display, retries, expired: expiredRequest, prepared: takePreparedCaptions(scope), checked: subtitlesChecked, shown: () => { const { active } = model().subtitles; return active ? choiceId(active) : ""; },
      music: () => ({ ready: musicReady, songId, source: matchInfo?.source ?? "unknown", versionScale, lines: music, hasMusic: Boolean(music.length || plain.length),
        candidates: pending, manualBinding: matchInfo?.evidence.includes("manualBinding") ?? false,
        hint: songHint(track.part || track.title, music.length ? music.map(line => line.text) : plain),
        // 翻唱、现场没校准过时，歌词的时间不可信，不拿它配翻译。
        shownAt: matchInfo && (matchInfo.recording !== "originalSong" || matchInfo.userCalibrated || matchInfo.timelineSource === "subtitle")
          ? (time: number) => lyricDisplayTime(time, matchInfo?.timeScale, currentOffsetMs) : null }),
      adopted: () => { void resolveAt(lyricsRequestVersion, scope.bvid, scope.cid).catch(error => console.warn("歌词重新读取失败：", error)); },
      duration: audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track.duration,
      enabled: force || store.getState().settings.lyrics.autoAlign,
      // 排除候选会让歌词请求过期，但不更换当前分 P 的字幕会话。
      valid: () => {
        if (session !== subtitles || currentBvid !== scope.bvid || currentCid !== scope.cid || trackSwitching()) return false;
        if (foreground()) return silent || lyricsSurface && immersiveVisible();
        // 静默查询中途退到后台，丢弃未完成的会话，回来才能继续取字幕。
        if (!session.restricted) subtitles = null;
        return false;
      },
      canAlign: () => revision === offsetRevision && Boolean(songId) && !matchInfo?.userCalibrated && !matchInfo?.originalTiming,
      show(choice, rows) {
        if (!choice) {
          if (lines !== musicRows) showMusic();
          return;
        }
        display.setCalibrationOpen(false);
        display.setTapCalibrateMode(false);
        showCaptionMeta();
        if (displayMode === "full") toggleDisplayMode();
        render(rows, choice);
        // 正式歌词请求过期后才到的字幕也是有效结果，别让下次进度更新清掉它。
        if (model().status === "idle") {
          display.setStatus("none");
          setMusic("", [], []);
        }
      },
      translated(rows, captioned) {
        if (!captioned) musicRows = rows;
        if (captioned === Boolean(model().subtitles.active)) amend(rows);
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
    music = musicRows = rows;
    plain = [...text];
    showPlainIfReady(model().subtitles.checked);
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
    if (!audio || audio.paused || audio.ended || lastActiveIndex < 0 || displayMode === "full" || !lyricsSurface || !foreground()) return Promise.resolve();
    return new Promise(resolve => {
      const timer = window.setTimeout(() => lineWaiter?.(), 5000);
      lineWaiter?.();
      lineWaiter = () => { window.clearTimeout(timer); lineWaiter = null; resolve(); };
    });
  }

  /** 换来源后直接落在当前句，不从头滑过来，只轻轻淡入。 */
  function settleSwap() {
    cancelGlides();
    if (!reducedMotion?.matches) linesElement?.animate?.([{ opacity: .4 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  }

  function resetAutomatic() {
    subtitles = null;
    const aligned = matchInfo?.timelineSource === "subtitle" ? matchInfo : null;
    if (aligned) {
      currentOffsetMs = 0;
      matchInfo = { ...aligned, timeScale: versionScale, timelineSource: versionScale === 1 ? "original" : "version" };
    }
    const wasSubtitle = model().subtitles.active;
    display.subtitles(null);
    // 仍在显示同一份正式歌词时保留行节点和位置，避免收起时重建、回顶再定位。
    if (wasSubtitle || music.length && (aligned || lines !== musicRows)) showMusic();
  }

  try {
    const translation = window.localStorage.getItem(translationKey);
    display.setPreferences({
      wordSyncEnabled: window.localStorage.getItem(wordKey) !== "false",
      translationMode: translation === "false" ? "original" : translation === "zh" ? "zh" : "both",
    });
  } catch (error) {
    console.warn("歌词偏好读取失败：", error);
  }

  function savePreference(key: string, value: string) {
    // 行高会变，马上回到当前句。
    resumeLyricsAutoScroll();
    try {
      window.localStorage.setItem(key, value);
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

  function render(nextLines: LyricsLine[], choice?: CommandContract.SubtitleChoice) {
    if (!container || !linesElement || !nextLines.length) {
      showPlaceholder();
      return;
    }

    lines = nextLines;
    clearScrolling();
    lastActiveIndex = -1;
    display.showLines(displayLyrics(nextLines, choice, model().subtitles.manual));
    readLineElements(linesElement);
    linesElement.scrollTop = 0;
    syncClock();
  }

  function amend(rows: LyricsLine[]) {
    lines = rows;
    const { active, manual } = model().subtitles;
    display.amendLines(displayLyrics(rows, active, manual));
    centerActiveLine(0, false);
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

  /** 开关评论这类操作会在页面渲染中途重建歌词，当时取到的是旧节点；用之前发现脱离了页面就重新取。 */
  function readLineElements(host: HTMLElement) {
    if (!lineElements[0]?.isConnected) lineElements = [...host.querySelectorAll<HTMLParagraphElement>(".lyrics-line")];
  }

  /** 这一句停好时的滚动位置；第一句之前是开头。 */
  function lineTop(host: HTMLElement, index: number) {
    const line = lineElements[index];
    if (!line) return 0;
    return Math.max(0, Math.min(line.offsetTop - host.clientHeight * lineAnchor + line.offsetHeight / 2, host.scrollHeight - host.clientHeight));
  }

  /** 让当前句回到它的位置。版式变了（animated 为 false）直接到位。 */
  function centerActiveLine(step = 0, animated = true) {
    const host = linesElement;
    if (host) readLineElements(host);
    if (!host?.clientHeight || !lineElements.length || displayMode === "full" || model().userScrolling) return;
    const top = lineTop(host, lastActiveIndex);
    // 已经在位置上，正在走的动画让它走完。
    if (Math.abs(top - host.scrollTop) < 1) return;
    if (!animated || reducedMotion?.matches) {
      cancelGlides();
      host.scrollTo?.({ top, behavior: "auto" });
    } else if (typeof lineElements[0].animate !== "function") host.scrollTo?.({ top, behavior: "smooth" });
    else glideLines(host, top, step);
  }

  let glides: Animation[] = [];
  function cancelGlides() {
    for (const glide of glides) glide.cancel();
    glides = [];
  }

  // 滚动位置一步到位，每行再从原来的位置各自滑过来：越靠后出发越晚；中途换句从当前位置接着走。
  // 先把位置读完，再统一改动画。一行读一行写会让浏览器给每一行都重算一次样式，换句时掉帧。
  function glideLines(host: HTMLElement, top: number, step: number) {
    const height = host.clientHeight;
    const before = host.scrollTop;
    const near = lineElements.map((element, index) => ({ element, index }))
      .filter(({ element }) => element.offsetTop < Math.max(top, before) + height * 1.2 && element.offsetTop + element.offsetHeight > Math.min(top, before) - height * .2)
      .map(line => ({ ...line, from: Number.parseFloat(getComputedStyle(line.element).translate.split(" ")[1] ?? "") || 0 }));
    const spring = Math.abs(step) > 3 ? "smooth" : "lyric";
    const tokens = getComputedStyle(document.documentElement);
    const duration = Number.parseFloat(tokens.getPropertyValue(`--ds-spring-${spring}-t`)) || 600;
    const easing = tokens.getPropertyValue(`--ds-spring-${spring}`).trim() || "ease-out";
    host.scrollTo({ top, behavior: "auto" });
    const moved = host.scrollTop - before;
    cancelGlides();
    if (Math.abs(moved) > height * 1.2) return;
    for (const { element, index, from } of near) {
      const distance = moved + from;
      if (Math.abs(distance) < .5) continue;
      const delay = spring === "smooth" ? 0 : Math.max(0, Math.min(8, index - Math.max(0, lastActiveIndex) + 2)) * 30;
      glides.push(element.animate([{ translate: `0 ${distance}px` }, { translate: "0 0" }], { duration, easing, delay, fill: "backwards" }));
    }
  }

  function clearScrolling() {
    window.clearTimeout(scrollTimer);
    display.setUserScrolling(false);
  }

  /** 按现在的播放位置重新找当前句，回到它并继续跟随。 */
  function resumeLyricsAutoScroll() {
    // 惯性还没停就先挡住，不然刚回来又被推走。
    if (model().userScrolling && performance.now() - scrolledAt < MOMENTUM_GAP) holdMomentum();
    clearScrolling();
    const previous = lastActiveIndex;
    syncClock();
    if (previous === lastActiveIndex) centerActiveLine();
  }

  /** 惯性的滚轮事件间隔不会超过这么久；停这么久就算结束。 */
  const MOMENTUM_GAP = 160;
  function holdMomentum() {
    display.setMomentumHeld(true);
    window.clearTimeout(momentumTimer);
    momentumTimer = window.setTimeout(() => display.setMomentumHeld(false), MOMENTUM_GAP);
  }

  function pauseAutoScrollForUser() {
    if (!lines.length || displayMode === "full") return;
    window.clearTimeout(momentumTimer);
    display.setMomentumHeld(false);
    display.setUserScrolling(true);
    window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(resumeLyricsAutoScroll, 3500);
  }

  function scrollIntent(event: Event) {
    if (event.type === "keydown" && !scrollKeys.includes((event as KeyboardEvent).key)) return;
    if (event.type === "wheel") {
      const size = Math.abs((event as WheelEvent).deltaY) || 0, fading = size <= wheelSize * 1.1 + 1;
      wheelSize = size;
      scrolledAt = performance.now();
      // 越来越弱的是惯性的尾巴；变强了才是用户又滚了一下。
      if (model().momentumHeld && fading) { holdMomentum(); return; }
    }
    pauseAutoScrollForUser();
  }

  /** 只有滚轮、触摸和键盘能开始暂停跟随；换版式、程序自己滚动引起的 scroll 不算，只用来延长已经开始的浏览。 */
  function notifyLyricsUserScroll() {
    if (!model().userScrolling) return;
    scrolledAt = performance.now();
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
    if (!audio || !lyricsSurface || !immersiveVisible() || !lines.length || displayMode === "full") return;
    const audioTime = clock.sync({ audioTime: audio.currentTime, playing: !audio.paused && !audio.ended,
      playbackRate: audio.playbackRate, nowMs: performance.now(), force });
    updateFrame(audioTime, force);
  }

  /** 用实际播放进度去抖。暂停、缓冲和快速切歌不启动查询。 */
  function prepareCurrent() {
    if (!audio || !currentBvid || silent || miniLyricsReady || model().status !== "idle") return;
    if (!foreground() || audio.paused || audio.ended || audio.seeking || trackSwitching()) {
      firstProgress = null;
      return;
    }
    const time = audio.currentTime, at = performance.now();
    if (!firstProgress || time < firstProgress.time) firstProgress = { at, time };
    if (time > firstProgress.time && at - firstProgress.at >= 750) {
      silent = !immersiveVisible();
      startTrackResolve(++lyricsRequestVersion, currentBvid, currentCid);
    }
  }

  // 用实际经过的时间和音频前进量中较小的一项计时。跳转、缓冲和暂停不计入。
  let progress: { at: number; time: number; played: number } | undefined;
  let attempt: { target: string; refreshed: boolean; busy: boolean } | undefined;
  let preloadBlocked = false;

  function prepareNext() {
    if (!invoke || !audio || !currentBvid || audio.paused || audio.ended || audio.seeking || trackSwitching()) {
      progress = undefined;
      return;
    }
    const at = performance.now(), time = audio.currentTime;
    const elapsed = progress ? (at - progress.at) / 1000 : 0;
    const advanced = progress ? (time - progress.time) / audio.playbackRate : 0;
    const played = progress && advanced > 0 && advanced <= elapsed + 1
      ? progress.played + Math.min(advanced, elapsed) : 0;
    progress = { at, time, played };
    if (played < 10 || preloadBlocked) return;

    const state = store.getState(), next = certainNext(state);
    if (!next || state.pages.queries.get(next.bvid)?.phase === "active") return;
    const key = currentTrackKey() + ":" + next.bvid;
    const refresh = attempt?.target === key;
    const left = audio.duration - time;
    if (refresh && (attempt?.busy || attempt?.refreshed || !prepared?.captions || prepared.blocked ||
        !(left > 0 && left <= 30) || at - prepared.captions.at < SUBTITLE_TTL)) return;

    // Rust 只认最后一次匹配。每个异步阶段都要给当前歌词、字幕核对与后台补查让路。
    const version = lyricsRequestVersion, account = lastAccount;
    const ready = () => version === lyricsRequestVersion && !trackSwitching() &&
      !audio.paused && !audio.ended && !audio.seeking && !lyricsRequest && !lineWaiter && !retries.pending &&
      lastAccount === account && !state.account.loggingOut && state.account.health !== "restricted" &&
      model().status !== "blocked" && model().status !== "loading" && !subtitles?.restricted && !subtitles?.pending &&
      (miniLyricsReady ? miniLyricsReady() : foreground() && immersiveVisible() && musicReady && model().subtitles.checked);
    if (!ready()) return;
    const started = { target: key, refreshed: refresh, busy: true };
    attempt = started;
    const current = () => started === attempt && ready() && certainNext(store.getState())?.bvid === next.bvid;
    let job: Promise<void>;
    if (refresh && prepared) {
      job = prepareCaptions(invoke, prepared, current);
    } else {
      prepared = undefined;
      job = prepareNextLyrics(invoke, state, current, { getItem: name => window.localStorage.getItem(name) });
    }
    void job.catch(error => {
      if (started !== attempt) return;
      if (subtitleRestricted(error)) preloadBlocked = true;
      console.warn("提前准备下一首的歌词失败：", error);
    }).finally(() => {
      if (started !== attempt) return;
      started.busy = false;
      if (prepared?.blocked) preloadBlocked = true;
      if (!current() && !prepared) attempt = undefined;
    });
  }

  function updateActiveLine() { prepareCurrent(); prepareNext(); sampleClock(false); }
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
    cancelGlides();
    displayMode = displayMode === "synced" ? "full" : "synced";
    updateModeUi();
    if (displayMode === "full") {
      const reading = lastActiveIndex;
      stopFrames();
      display.setActive(-1);
      lastActiveIndex = -1;
      // 从正在唱的那句接着看。
      if (linesElement) {
        readLineElements(linesElement);
        linesElement.scrollTo?.({ top: lineTop(linesElement, reading), behavior: "auto" });
      }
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
    aiPending = false;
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
    const resolvedTrack = songName ? { songName, singer, confirmed: result?.matchInfo?.identity?.state === "confirmed", recording: matchInfo.recording } : null;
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
    if (status === "untimed" || status === "plain" || status === "error" || status === "blocked" || status === "candidates") {
      display.setStatus(status);
      const message = status === "untimed" ? "未能核对歌词时间"
        : status === "plain" ? "歌词暂无时间轴"
        : status === "blocked" ? "歌词请求受限，请稍后再试"
        : identity.state === "pending" ? "找到可能的歌词，请确认"
        : status === "error" ? (candidates.length ? "歌词服务暂时不可用" : "歌词加载失败")
        : "还不能确定是哪一首";
      if (result && candidates.length) showCandidates(result, message, candidates);
      else showNoLyrics(message, status !== "blocked");
      display.setMergedCandidates(merged, best);
      if (status === "untimed") setMatchHint(`已找到：${stripMvLabel(songName)}${singer ? ` - ${singer}` : ""}。时间未核对，选中后按歌词时间滚动`);
      return;
    }
    if (status === "skip") {
      display.setStatus(status);
      showNoLyrics("暂无歌词");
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
    const sure = confident && result.matchInfo?.identity?.state !== "pending";
    const swapping = sure && captioned() && !model().subtitles.manual;
    if (swapping) {
      await nextLineChange();
      if (!isCurrentRequest(version, bvid, cid)) return;
    }
    const { active, manual } = model().subtitles;
    const keep = Boolean(active) && (manual || subtitles?.manualChoice || !sure);
    applyOutcome(result, revision, keep);
    const text = result.status === "untimed" ? rows.map(line => line.text)
      : result.status === "plain" ? splitPlainLyrics(lyric?.plainText) : [];
    setMusic(result.song_id, confident ? rows : [], text);
    if (swapping && !keep) settleSwap();
  }

  /** 后台补查：另一个来源更好的版本，或者自动 AI 识别。不挡显示，用户手动选过就不换。 */
  async function lookFurther(version: number, bvid: string, cid: number) {
    if (!invoke || !isCurrentRequest(version, bvid, cid) || trackSwitching() || !foreground() ||
        model().status === "blocked" || subtitles?.restricted || model().subtitles.manual || model().userCalibrated) return;
    const { status: previous, placeholder } = model();
    const waiting = !music.length && !plain.length && !pending.length && !model().subtitles.active;
    if (waiting) {
      display.setStatus("loading");
      display.setPlaceholder("正在找歌词…");
    }
    try {
      const revision = offsetRevision, result = await requestLyrics(invoke, store.getState(), bvid, cid, { retries, more: true, valid: () => isCurrentRequest(version, bvid, cid) });
      if (!isCurrentRequest(version, bvid, cid)) return;
      if (result.status === "blocked") {
        subtitles?.halt();
        display.setStatus("blocked");
        setAiRetryEligible(false);
        return;
      }
      if (model().subtitles.manual || revision !== offsetRevision) return;
      if (result.status === "error" && (music.length || plain.length || pending.length)) return;
      const known = Boolean(songId) && music.length > 0;
      // 已经在用歌词时还给出候选，说明查到了别的歌手的同名歌曲，刚才那份撤回。
      const doubted = known && result.status === "candidates";
      if (known ? !doubted && (!["auto", "bound"].includes(result.status) || result.song_id === songId)
        : result.status === model().status && (result.status === "untimed" ? result.song_id === songId : !result.candidates?.length)) return;
      if (known && !model().subtitles.active) {
        await nextLineChange();
        if (!isCurrentRequest(version, bvid, cid) || model().subtitles.manual || revision !== offsetRevision) return;
      }
      await showResult(version, bvid, cid, result, revision);
      if (known && !doubted && isCurrentRequest(version, bvid, cid)) settleSwap();
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      if (lyricsExpired(error)) return expiredRequest();
      console.warn("后台补查歌词失败：", error);
      if (subtitleRestricted(error)) {
        subtitles?.halt();
        display.setStatus("blocked");
        setAiRetryEligible(false);
      } else if (!music.length && !plain.length && !pending.length) display.setStatus("error");
    } finally {
      if (waiting && isCurrentRequest(version, bvid, cid) && model().status === "loading") {
        display.setStatus(previous);
        display.setPlaceholder(placeholder);
      }
    }
  }

  async function resolveAt(version: number, bvid: string, cid: number, force = false, useAi = false) {
    if (!invoke) throw new Error("Tauri invoke 不可用");
    for (let attempt = 0; ; attempt++) {
      const revision = offsetRevision;
      await flushOffsetSave();
      if (!isCurrentRequest(version, bvid, cid)) return;
      if (!foreground()) {
        if (model().status === "loading") {
          silent = false;
          display.setStatus("idle");
        }
        return;
      }
      try {
        const quiet = !immersiveVisible();
        const result = await requestLyrics(invoke, store.getState(), bvid, cid, {
          retries, force, useAi, valid: () => isCurrentRequest(version, bvid, cid) && foreground() && !trackSwitching() &&
            !subtitles?.restricted && !model().subtitles.manual && revision === offsetRevision,
        });
        if (!isCurrentRequest(version, bvid, cid)) return;
        await showResult(version, bvid, cid, result, revision);
        if (!isCurrentRequest(version, bvid, cid)) return;
        // 静默首轮禁用 AI，后端不会为这些结果置 more。只在展开时补一次。
        aiPending = quiet && ["none", "candidates", "error"].includes(result.status) && aiConfigured() && store.getState().settings.lyrics.autoAi;
        if (result.more || aiPending && immersiveVisible()) {
          aiPending = false;
          void lookFurther(version, bvid, cid);
        }
        return;
      } catch (error) {
        if (!isCurrentRequest(version, bvid, cid)) return;
        if (lyricsExpired(error)) return expiredRequest();
        if (attempt === 0 && !useAi && String(error).includes("歌词绑定或校准已变化")) continue;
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
    retries.cancel();
    display.setStatus("loading");
    setPlaceholder(message);
    resetMatchUi();
    loadedTrackKey = "";
    if (!prepared?.blocked || prepared.scope.bvid !== bvid || prepared.scope.cid !== cid) startSubtitles();
    try {
      await resolveAt(version, bvid, cid, force, useAi);
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn(failure, error);
      const blocked = subtitleRestricted(error);
      display.setStatus(blocked ? "blocked" : "error");
      keepLines = Boolean(model().subtitles.active);
      showNoLyrics(blocked ? "歌词请求受限，请稍后再试" : "歌词加载失败", !blocked);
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
    audio?.addEventListener("seeked", resumeLyricsAutoScroll);
    for (const event of scrollIntentEvents) linesElement?.addEventListener(event, scrollIntent, { passive: true });
    // 换档、开关面板、改窗口大小之后，歌词区的大小会变，直接落回当前句。
    if (linesElement && typeof ResizeObserver === "function") {
      layoutWatcher ??= new ResizeObserver(() => centerActiveLine(0, false));
      layoutWatcher.observe(linesElement);
    }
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
    if (!currentBvid || currentCid <= 0 || trackSwitching() || !foreground()) return;
    if (silent && aiPending) {
      aiPending = false;
      void lookFurther(lyricsRequestVersion, currentBvid, currentCid);
    }
    if (silent || loadedTrackKey === currentTrackKey()) return;
    const version = ++lyricsRequestVersion;
    startTrackResolve(version, currentBvid, currentCid);
  }

  function leaveImmersive() {
    mobile?.removeEventListener("change", syncSurface);
    document.removeEventListener("visibilitychange", syncSurface);
    for (const event of clockEvents) audio?.removeEventListener(event, syncClock);
    audio?.removeEventListener("seeked", resumeLyricsAutoScroll);
    for (const event of scrollIntentEvents) linesElement?.removeEventListener(event, scrollIntent);
    layoutWatcher?.disconnect();
    linesElement?.removeEventListener("scroll", notifyLyricsUserScroll);
    stopFrames();
    clearInteraction();
    keepMatchVisible();
    if (!silent) {
      retries.cancel();
      ++lyricsRequestVersion;
      if (subtitles && !subtitles.restricted) resetAutomatic();
      if (model().status === "loading") display.setStatus("idle");
    }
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
      retries.cancel();
      silent = false;
      firstProgress = null;
      void flushOffsetSave();
      ++lyricsRequestVersion;
      ++manualSearchVersion;
      // 提前准备好的可能正是要换的这一首，先留着，分 P 确定后对不上再丢。
      attempt = progress = undefined;
      lastTrackKey = currentBvid = "";
      currentCid = currentOffsetMs = 0;
      display.setStatus("idle");
      offsetRevision++;
      loadedTrackKey = "";
      updateOffsetValue();
      if (store.getState().playbackQueue.currentIndex < 0) showPlaceholder(); else setPlaceholder("正在匹配歌词…");
      resetMatchUi();
      return;
    }
    if (!bvid || !Number.isSafeInteger(cid) || cid <= 0) return;

    const trackKey = `${bvid}:${cid}`;
    if (trackKey === lastTrackKey) return;
    retries.cancel();
    retries = createLyricsRetries(window);
    attempt = progress = undefined;
    preloadBlocked = false;
    if (prepared?.scope.bvid !== bvid || prepared.scope.cid !== cid) prepared = undefined;
    silent = false;
    firstProgress = null;
    void flushOffsetSave();
    lastTrackKey = trackKey;
    const version = ++lyricsRequestVersion;
    currentBvid = bvid;
    currentCid = cid;
    currentOffsetMs = 0;
    offsetRevision++;
    loadedTrackKey = "";
    updateOffsetValue();
    const { playbackDisplay, search } = store.getState();
    if (!immersiveVisible() || !foreground() || (!prepared && (search.playbackBusy || playbackDisplay.sessionState === "playing"))) {
      display.setStatus("idle");
      setPlaceholder("正在匹配歌词…");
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

    const version = ++lyricsRequestVersion, unchecked = model().status === "untimed";
    const follow = unchecked && !model().matchPanelOpen;
    retries.cancel();
    subtitles = null;
    closeLyricsPreview();
    display.setManualBusy(false);
    disableMatchIdle();
    setMatchHint("正在加载歌词…");
    const placeholder = model().placeholder, empty = !lines.length && !model().plainLines.length;
    if (empty) display.setPlaceholder("正在加载歌词…");
    /** 没有改成，写明原因；是在歌词页直接点的，就打开匹配面板让人看到原因和其他结果。 */
    const refused = (reason: string) => {
      setMatchHint(reason);
      if (!empty && !follow) return;
      if (empty) display.setPlaceholder(placeholder);
      if (!model().matchPanelOpen) openLyricsMatchPanel(false);
    };
    loadedTrackKey = "";
    try {
      if (!parsed) {
        const lyrics = await invoke("get_lyrics_by_id", { songId: candidate.songId });
        if (!isCurrentRequest(version, bvid, cid)) return;
        if (!lyrics.hasLyric || !lyrics.lines.length) {
          refused(lyrics.plainText ? "歌词暂无时间轴，未更改绑定" : "此版本暂无歌词，未更改绑定");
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
      updateMatchMeta(parsed, userCalibrated, { songName, singer, confirmed: true, recording: matchInfo.recording }, null);
      if (follow && displayMode === "full") toggleDisplayMode();
      render(parsed);
      showResolvedActions(songName, singer, previousCandidates);
      loadedTrackKey = currentTrackKey();
      setMusic(candidate.songId, parsed, [], true);
      // 时长和视频对不上的，直接请用户点一下正在唱的那句。
      if (unchecked && !userCalibrated) display.setTapCalibrateMode(true);
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn("加载已选歌词失败：", error);
      refused("加载歌词失败，未更改绑定");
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
    chooseLyricsSource: value => { retries.cancel(); void subtitles?.select(value); },
    retryLyrics: () => {
      if (currentTrackKey() && !trackSwitching()) startTrackResolve(++lyricsRequestVersion, currentBvid, currentCid);
    },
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
    toggleLyricsWordSync() {
      const enabled = !model().wordSyncEnabled;
      display.setPreferences({ wordSyncEnabled: enabled });
      savePreference(wordKey, String(enabled));
    },
    chooseLyricsTranslation(value) {
      if (value !== "original" && value !== "both" && value !== "zh") return;
      display.setPreferences({ translationMode: value });
      savePreference(translationKey, value === "zh" ? value : String(value === "both"));
    },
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
  let lastPlaybackBusy = store.getState().search.playbackBusy;
  let lastWindowShown = store.getState().video.windowShown;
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
    // 切歌先清空歌词、再标记取流中，中间那一下不算停住；取流刚结束或等着点播放才算。
    const busy = state.search.playbackBusy, stopped = lastPlaybackBusy && !busy || state.playbackSession.pendingResume;
    lastPlaybackBusy = busy;
    if (!currentBvid && state.playbackQueue.currentIndex >= 0 && state.lyricsDisplay.status === "idle" && (busy || stopped)) {
      display.setPlaceholder(busy ? "正在匹配歌词…" : "暂无歌词");
    }
    // Windows 最小化没有 visibilitychange，恢复时接着查被丢弃的字幕。
    if (lastWindowShown !== state.video.windowShown) {
      lastWindowShown = state.video.windowShown;
      if (visible && lastWindowShown) {
        if (model().status === "idle") resolveCurrentTrack();
        else startSubtitles();
      }
    }
    const configured = state.home.aiHasKey === true;
    if (configured !== lastAiConfigured) {
      lastAiConfigured = configured;
      display.setAiRetryHidden(!(aiRetryEligible && configured));
    }
    const nextAccount = accountScope();
    if (nextAccount !== lastAccount) {
      lastAccount = nextAccount;
      retries.cancel();
      prepared = attempt = undefined;
      preloadBlocked = false;
      if (subtitles) resetAutomatic();
      startSubtitles();
    }
    if (lastSources !== state.settings.lyrics) {
      const previous = lastSources;
      lastSources = state.settings.lyrics;
      retries.cancel();
      prepared = attempt = undefined;
      if (previous.autoAlign !== lastSources.autoAlign && !subtitles?.restricted) {
        if (subtitles) resetAutomatic();
        startSubtitles();
      }
      if (previous.vkeys !== lastSources.vkeys || previous.lrclib !== lastSources.lrclib || previous.netease !== lastSources.netease || previous.autoAi !== lastSources.autoAi) {
        silent = false;
        ++lyricsRequestVersion;
        loadedTrackKey = "";
        if (visible && lastVisible) resolveCurrentTrack();
        else if (currentBvid && model().status !== "blocked") display.setStatus("idle");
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
          display.setPlainLines(displayPlain(plain));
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

export { takePreparedCaptions, certainNext, identityCandidates, initializeLyrics, lyricsOptions, prepareNextLyrics, requestLyrics, setMiniLyricsOn, songHint };
