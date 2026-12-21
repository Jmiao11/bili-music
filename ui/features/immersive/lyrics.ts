import {readLyricsDraft,writeLyricsDraft} from "../../platform/draft-ports.ts";
import { installPlaybackCallbacks } from "../playback/root-playback.ts";
import { getApplicationStore } from "../home/home.ts";
import { displaySongTitle, normalizeDisplayTitle } from "../../shared/track-utils.ts";
function initializeLyrics() {
  "use strict";

  type LyricsLine = CommandContract.LyricLine;
  type LyricsCandidateInput = Partial<CommandContract.Candidate> & { songId?: string };
  type LyricsOutcome = CommandContract.ResolveOutcome & { usedKeyword?: string; songName?: string; offsetMs?: number; lyrics: (CommandContract.Lyrics & { has_lyric?: boolean }) | null };

    const container = document.querySelector<HTMLElement>(".immersive-lyrics");
    const linesElement = document.querySelector<HTMLDivElement>("#lyrics-lines");
    const offsetMinusButton = document.querySelector<HTMLButtonElement>("#lyrics-offset-minus");
    const offsetValueElement = document.querySelector<HTMLSpanElement>("#lyrics-offset-value");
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
    const immersiveTitleElement = document.querySelector<HTMLElement>("#immersive-title");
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

  function showPlaceholder() {
    lines = [];
    lineElements = [];
    lastActiveIndex = -1;
    setAiRetryEligible(false);
    display.clearLines();
  }

  function render(nextLines: LyricsLine[]) {
    setAiRetryEligible(false);
    if (!container || !linesElement || !nextLines.length) {
      showPlaceholder();
      return;
    }

    lines = nextLines;
    lastActiveIndex = -1;
    display.showLines(nextLines);
    lineElements = [...linesElement.querySelectorAll<HTMLParagraphElement>(".lyrics-line")];
    linesElement.scrollTop = 0;
    updateActiveLine();
  }

  function activeIndexAt(time: number) {
    let low = 0;
    let high = lines.length - 1;
    let result = -1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (lines[middle].time <= time) {
        result = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return result;
  }

  function updateOffsetValue() {
    if (!offsetValueElement) return;
    const seconds = currentOffsetMs / 1000;
    display.setOffset(`${seconds > 0 ? "+" : ""}${seconds.toFixed(1)}s`);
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
      await invoke("set_lyrics_offset", { bvid: pending.bvid, cid: pending.cid, offsetMs: pending.offsetMs });
    });
    offsetSaveChain = task.catch((error) => {
      console.warn("歌词偏移保存失败：", error);
    });
    return offsetSaveChain;
  }

  function scheduleOffsetSave() {
    if (!invoke || !currentBvid || currentCid <= 0) return;

    pendingOffsetSave = { bvid: currentBvid, cid: currentCid, offsetMs: currentOffsetMs };
    window.clearTimeout(offsetSaveTimer);
    offsetSaveTimer = window.setTimeout(() => {
      offsetSaveTimer = 0;
      void flushOffsetSave();
    }, 400);
  }

  function scrollActiveIntoCenter(scrollContainer: HTMLElement | null, lineElement: HTMLElement | null) {
    if (!scrollContainer || !lineElement) return;

    const target =
      lineElement.offsetTop -
      scrollContainer.clientHeight / 2 +
      lineElement.offsetHeight / 2;
    const top = Math.max(
      0,
      Math.min(
        target,
        scrollContainer.scrollHeight - scrollContainer.clientHeight,
      ),
    );
    scrollContainer.scrollTo?.({
      top,
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
        ? "auto"
        : "smooth",
    });
  }

  function updateActiveLine() {
    if (
      displayMode !== "synced" ||
      !audio ||
      !Number.isFinite(audio.currentTime)
    ) {
      return;
    }

    const effective = audio.currentTime - currentOffsetMs / 1000;
    const index = activeIndexAt(effective);
    if (index === lastActiveIndex) return;

    lastActiveIndex = index;
    display.setActive(index);
    const activeLine = lineElements[index];
    if (!activeLine || !linesElement) return;

    scrollActiveIntoCenter(linesElement, activeLine);
  }

  function adjustOffset(deltaMs: number) {
    currentOffsetMs = clampOffset(currentOffsetMs + deltaMs);
    offsetRevision++;
    updateOffsetValue();
    updateActiveLine();
    scheduleOffsetSave();
  }

  function toggleDisplayMode() {
    displayMode = displayMode === "synced" ? "full" : "synced";
    updateModeUi();
    if (displayMode === "full") {
      display.setActive(-1);
      lastActiveIndex = -1;
      return;
    }
    updateActiveLine();
  }

  function setPlaceholder(message: string) {
    if (placeholderElement) display.setPlaceholder(message);
    showPlaceholder();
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

  function candidateDetails(value: LyricsCandidateInput & { candidate?: LyricsCandidateInput }) {
    const candidate: LyricsCandidateInput = value?.candidate ?? value ?? {};
    return {
      songId: String(candidate.songId ?? candidate.song_id ?? "").trim(),
      name: String(candidate.name ?? "").trim(),
      singer: String(candidate.singer ?? "").trim(),
      duration: Number(candidate.duration) || 0,
    };
  }

  function showCandidates(result: LyricsOutcome, message: string) {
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
    display.showCandidates(result.candidates.map(candidateDetails).filter(candidate => candidate.songId && candidate.name));
  }

  function showResolvedActions(songName = "", singer = "") {
    showMatchActions(
      songName
        ? `已匹配：${displaySongTitle(songName)}${singer ? ` - ${singer}` : ""}`
        : "歌词已匹配",
    );
    setAiRetryEligible(true);
    matchCanIdle = true;
    scheduleMatchIdle(3000);
  }

  function currentTrackKey() {
    return currentBvid && currentCid > 0 ? `${currentBvid}:${currentCid}` : "";
  }

  function applyOutcome(result: LyricsOutcome | null | undefined, revision: number) {
    const status = String(result?.status ?? "");
    const rawOffset = result?.offsetMs ?? result?.offset_ms;
    if (revision === offsetRevision && rawOffset !== undefined && rawOffset !== null && Number.isFinite(Number(rawOffset))) {
      currentOffsetMs = clampOffset(Number(rawOffset));
      updateOffsetValue();
    }
    if (status === "bound" || status === "auto") {
      const lyric = result?.lyrics;
      const hasLyric = lyric?.hasLyric ?? lyric?.has_lyric;
      const parsed = hasLyric ? lyric?.lines ?? [] : [];
      if (parsed.length) {
        render(parsed);
        updateActiveLine();
        showResolvedActions(result?.songName ?? result?.song_name, result?.singer);
        loadedTrackKey = currentTrackKey();
        return;
      }
      showNoLyrics("暂无歌词", true);
      loadedTrackKey = currentTrackKey();
      return;
    }
    if (status === "plain" || status === "error" || status === "blocked" || status === "candidates") {
      const message = status === "plain" ? "歌词暂无时间轴"
        : status === "error" ? "歌词服务暂时不可用"
        : status === "blocked" ? "歌词请求受限，请稍后再试"
        : "未自动匹配到歌词";
      if (result?.candidates?.length) showCandidates(result, message);
      else showNoLyrics(message, status !== "blocked");
      loadedTrackKey = status === "error" ? "" : currentTrackKey();
      return;
    }
    if (status === "skip") {
      showNoLyrics("纯音乐或合集 · 未自动匹配");
      loadedTrackKey = currentTrackKey();
      return;
    }
    if (status !== "none") {
      console.warn("未知歌词匹配状态：", status);
    }
    showNoLyrics("暂无歌词", true);
    loadedTrackKey = currentTrackKey();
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

  function lyricsOptions(useAi: boolean): CommandContract.LyricsOptions {
    const state = store.getState();
    const current = state.playbackDisplay.currentTrack;
    const queue = state.playbackQueue;
    const active = queue.currentIndex >= 0 ? queue.queue[queue.currentIndex] : undefined;
    const pages = state.playbackSession.currentPages;
    const cached = state.pages.videoPagesByBvid.get(currentBvid);
    const page = pages.find(entry => entry.cid === currentCid);
    const cachedPage = cached?.pages.find(entry => entry.cid === currentCid);
    const multi = pages.length > 1 || (cached?.videos ?? 0) > 1 || (page?.page ?? cachedPage?.page ?? 1) > 1;
    // 多分 P 播放时 current.title 是分 P 标题，actionTrack 保留视频原标题。
    const original = multi && current.actionTrack?.bvid === currentBvid ? current.actionTrack.title : "";
    const rawTitle = original || (current.hasCurrent ? current.title : active?.title ?? "");
    const durationValue = page?.durationSeconds || cachedPage?.durationSeconds || (current.hasCurrent ? current.durationSeconds : active?.durationSeconds) || 0;
    // 推荐只标识视频，不能代替某一分 P 的信息；首页副标题是 UP 主，不是演唱者。
    const suggested = multi ? undefined : state.home.recommendations.find(item => item.bvid === currentBvid);
    const musicMetadata = multi ? undefined : current.actionTrack?.bvid === currentBvid ? current.actionTrack.musicMetadata
      : active?.bvid === currentBvid ? active.musicMetadata : undefined;
    return {
      vkeys: state.settings.lyrics.vkeys,
      lrclib: state.settings.lyrics.lrclib,
      autoAi: state.home.aiHasKey === true && state.settings.lyrics.autoAi,
      useAi,
      title: normalizeDisplayTitle(rawTitle).trim(),
      ...(musicMetadata ? { musicMetadata } : {}),
      ...(suggested?.title ? { recommendation: { title: normalizeDisplayTitle(suggested.title).trim(), artist: "" } } : {}),
      part: multi ? page?.part || cachedPage?.part || rawTitle : "",
      duration: Math.max(0, Math.round(Number(durationValue) || 0)),
    };
  }

  async function resolveAt(version: number, bvid: string, cid: number, force = false, useAi = false) {
    if (!invoke) throw new Error("Tauri invoke 不可用");
    for (let attempt = 0; ; attempt++) {
      const revision = offsetRevision;
      await flushOffsetSave();
      if (!isCurrentRequest(version, bvid, cid)) return;
      try {
        const result = await invoke("resolve_lyrics", { bvid, cid, force, options: lyricsOptions(useAi) });
        if (!isCurrentRequest(version, bvid, cid)) return;
        applyOutcome(result, revision);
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

  function startTrackResolve(version: number, bvid: string, cid: number) {
    setPlaceholder("正在匹配歌词…");
    resetMatchUi();
    loadedTrackKey = "";
    void resolveAt(version, bvid, cid).catch((error) => {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn("歌词自动匹配失败：", error);
      showNoLyrics("暂无歌词", true);
    });
  }

  function enterImmersive() {
    if (!currentBvid || currentCid <= 0) return;
    if (loadedTrackKey === currentTrackKey()) return;
    const version = ++lyricsRequestVersion;
    startTrackResolve(version, currentBvid, currentCid);
  }

  function leaveImmersive() {
    ++lyricsRequestVersion;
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
      showPlaceholder();
      resetMatchUi();
      return;
    }
    startTrackResolve(version, bvid, cid);
  }

  async function bindSong(candidate: ReturnType<typeof candidateDetails>) {
    const bvid = currentBvid;
    const cid = currentCid;
    if (!invoke || !bvid || cid <= 0 || !candidate.songId) return;

    const version = ++lyricsRequestVersion;
    disableMatchIdle();
    setMatchHint("正在加载歌词…");
    loadedTrackKey = "";
    try {
      const lyrics = await invoke("get_lyrics_by_id", { songId: candidate.songId });
      if (!isCurrentRequest(version, bvid, cid)) return;
      if (!lyrics.hasLyric || !lyrics.lines.length) {
        setMatchHint(lyrics.plainText ? "歌词暂无时间轴，未更改绑定" : "此版本暂无歌词，未更改绑定");
        return;
      }
      await writeBinding(version, bvid, cid, {
        songId: candidate.songId,
        songName: candidate.name || candidate.songId,
        singer: candidate.singer || "",
      });
      if (!isCurrentRequest(version, bvid, cid)) return;
      render(lyrics.lines);
      showResolvedActions(candidate.name, candidate.singer);
      loadedTrackKey = currentTrackKey();
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn("加载已选歌词失败：", error);
      setMatchHint("加载歌词失败，未更改绑定");
    }
  }

  async function rejectCandidates() {
    const bvid = currentBvid;
    const cid = currentCid;
    const songIds = store.getState().lyricsDisplay.candidates.map(candidate => candidate.songId);
    if (!invoke || !bvid || cid <= 0 || !songIds.length) return;
    const version = ++lyricsRequestVersion;
    showNoLyrics("未自动匹配到歌词", true);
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

  function formatDuration(duration: number) {
    const seconds = Math.max(0, Math.floor(Number(duration) || 0));
    if (!seconds) return "";
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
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

    display.showResults(candidates.map(candidate => {
      const duration = formatDuration(candidate.duration);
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
      const result = await invoke("search_lyrics_songs", { keyword, options: lyricsOptions(false) });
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
    if (!invoke || !bvid || cid <= 0) return;

    const version = ++lyricsRequestVersion;
    setPlaceholder("正在重新匹配…");
    resetMatchUi();
    loadedTrackKey = "";
    try {
      await resolveAt(version, bvid, cid, true);
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn("歌词重新匹配失败：", error);
      showNoLyrics("暂无歌词", true);
    }
  }

  async function retryWithAi() {
    const bvid = currentBvid;
    const cid = currentCid;
    if (!invoke || !bvid || cid <= 0) return;

    const version = ++lyricsRequestVersion;
    setPlaceholder("正在匹配歌词…");
    resetMatchUi();
    loadedTrackKey = "";
    try {
      await resolveAt(version, bvid, cid, false, true);
    } catch (error) {
      if (!isCurrentRequest(version, bvid, cid)) return;
      console.warn("歌词 AI 匹配失败：", error);
      showNoLyrics("暂无歌词", true);
    }
  }

  installPlaybackCallbacks({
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
  function syncLyricsEnvironment() {
    const state = store.getState();
    const presentation = state.playbackDisplay.presentation;
    const visible = presentation.immersiveOpen && !presentation.immersiveHidden;
    const configured = state.home.aiHasKey === true;
    if (configured !== lastAiConfigured) {
      lastAiConfigured = configured;
      display.setAiRetryHidden(!(aiRetryEligible && configured));
    }
    if (lastSources !== state.settings.lyrics) {
      lastSources = state.settings.lyrics;
      loadedTrackKey = "";
      if (visible && lastVisible) enterImmersive();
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
      resetManualSearchUi();
      return;
    }
    display.setManualHidden(false);
    if (manualInputElement) {
      manualDraft.write(String(
        immersiveTitleElement?.textContent ?? "",
      )
        .replace(/【[^】]*】|\[[^\]]*\]/g, " ")
        .replace(/\s+/g, " ")
        .trim());
      manualInputElement.focus();
      manualInputElement.select();
    }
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
      const version = ++lyricsRequestVersion;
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
          console.warn("未找到歌词");
          showPlaceholder();
          return;
        }

        const parsed = result.lines;
        if (!parsed.length) {
          console.warn("歌词中没有可显示的时间行");
          showPlaceholder();
          return;
        }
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
              updateActiveLine();
            }
          } catch (error) {
            currentOffsetMs = 0;
            console.warn("歌词偏移读取失败：", error);
          }
        }
      } catch (error) {
        if (version !== lyricsRequestVersion) return;
        console.warn("歌词加载失败：", error);
        showPlaceholder();
      }
    },
    clear: showPlaceholder,
  };
}

export { initializeLyrics };
