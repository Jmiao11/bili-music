import type { DeepReadonly } from "../../store/state-store.ts";

type MergedLyricsCandidateValue = {
  songId: string; songIds: string[]; name: string; rawName: string; singer: string; duration: number;
  versionTags: string[]; sources: string[]; sourceLabels: string[]; metadata: string;
};
type MergedLyricsCandidate = DeepReadonly<MergedLyricsCandidateValue>;
type LyricsOutcomeStatus = "idle" | "loading" | "auto" | "bound" | "candidates" | /** 是这首歌，时间没核对过，只显示全文。 */ "untimed" | "plain" | "skip" | "none" | "error" | "blocked";
type ResolvedTrackIdentity = { songName: string; singer: string; confirmed: boolean };
type LyricsPreviewState = {
  songId: string; candidate: MergedLyricsCandidate; status: "loading" | "ready" | "plain" | "empty" | "error";
  lines: LyricsLine[]; plainLines: string[]; sync: CommandContract.LyricMatchInfo["sync"]; message: string;
};

type LyricsLine = CommandContract.LyricLine;
type LyricsCandidate = { songId: string; name: string; singer: string; duration: number };
type ManualLyricsResult = LyricsCandidate & { metadata: string };
function initialSubtitles() {
  return { choices: [] as CommandContract.SubtitleChoice[], /** 字幕列表已有结论，之后布局不再变。 */ checked: false, selected: "", manual: false, active: null as CommandContract.SubtitleChoice | null,
    musicLabel: "", message: "", versionScale: 1, busy: false, reason: "", alignment: null as CommandContract.LyricAlignment | null,
    reference: null as CommandContract.SubtitleChoice | null };
}
function initialLyricsDisplayState() {
  return { lines: [] as LyricsLine[], generation: 0, activeIndex: -1, full: false, offset: "0.0s", placeholder: "暂无歌词",
    matchHidden: true, idle: false, hint: "", hintHidden: false, aiRetryHidden: true,
    candidates: [] as LyricsCandidate[], candidatesHidden: false, rejectCandidate: false,
    manualHidden: true, manualBusy: false, resultsHidden: true, results: [] as ManualLyricsResult[], resultMessage: null as string | null,
    status: "idle" as LyricsOutcomeStatus, plainLines: [] as string[], matchInfo: null as CommandContract.LyricMatchInfo | null,
    timeScale: 1, offsetMs: 0, userCalibrated: false, hasTranslation: false, hasWords: false, wordSyncReliable: false,
    wordSyncEnabled: true, translationEnabled: true, resolvedTrack: null as ResolvedTrackIdentity | null,
    bestCandidate: null as MergedLyricsCandidate | null, mergedCandidates: [] as MergedLyricsCandidate[], mergedResults: [] as MergedLyricsCandidate[],
    matchPanelOpen: false, calibrationOpen: false, tapCalibrateMode: false, calibrationNotice: "", userScrolling: false, /** 已经回到当前句，触控板的惯性还没停，先不让它滚。 */ momentumHeld: false,
    subtitles: initialSubtitles(), preview: null as LyricsPreviewState | null };
}
type LyricsDisplaySnapshot = DeepReadonly<ReturnType<typeof initialLyricsDisplayState>>;
type MatchMeta = Pick<LyricsDisplaySnapshot, "matchInfo" | "timeScale" | "userCalibrated" | "wordSyncReliable" | "resolvedTrack" | "bestCandidate">;
function createLyricsDisplayActions(read: () => LyricsDisplaySnapshot, commit: (state: LyricsDisplaySnapshot) => void) {
  function update(fields: Partial<LyricsDisplaySnapshot>) {
    const state = read();
    const changed = Object.entries(fields).filter(([key, value]) => state[key as keyof LyricsDisplaySnapshot] !== value);
    if (changed.length) commit({ ...state, ...structuredClone(Object.fromEntries(changed)) });
  }
  return {
    showLines(lines: readonly LyricsLine[]) {
      update({ lines, plainLines: [], generation: read().generation + 1, activeIndex: -1,
        hasTranslation: lines.some(line => line.translation?.trim()), hasWords: lines.some(line => line.words?.length) });
    },
    /** 同一批句子补上翻译：不重建节点，也不动当前句。 */
    amendLines(lines: readonly LyricsLine[]) { update({ lines, hasTranslation: lines.some(line => line.translation?.trim()) }); },
    clearLines() {
      const state = read();
      if (state.lines.length || state.plainLines.length || state.activeIndex !== -1) {
        update({ lines: [], plainLines: [], activeIndex: -1, hasTranslation: false, hasWords: false, wordSyncReliable: false });
      }
    },
    subtitles(patch: Partial<LyricsDisplaySnapshot["subtitles"]> | null) {
      update({ subtitles: patch ? { ...read().subtitles, ...patch } : initialSubtitles() });
    },
    setStatus(status: LyricsOutcomeStatus) { update({ status }); },
    setPlainLines(plainLines: readonly string[]) {
      if (plainLines.length || read().plainLines.length || read().lines.length) {
        update({ plainLines, lines: [], activeIndex: -1, hasTranslation: false, hasWords: false, wordSyncReliable: false });
      }
    },
    setMatchMeta(meta: MatchMeta) { update(meta); },
    setOffsetMs(offsetMs: number, offset: string, userCalibrated = read().userCalibrated) { update({ offsetMs, offset, userCalibrated }); },
    setPreferences(prefs: { wordSyncEnabled?: boolean; translationEnabled?: boolean }) {
      const state = read();
      update({ wordSyncEnabled: prefs.wordSyncEnabled ?? state.wordSyncEnabled, translationEnabled: prefs.translationEnabled ?? state.translationEnabled });
    },
    setMergedCandidates(mergedCandidates: readonly MergedLyricsCandidate[], bestCandidate: MergedLyricsCandidate | null) {
      update({ mergedCandidates, bestCandidate });
    },
    setMergedResults(mergedResults: readonly MergedLyricsCandidate[]) { update({ mergedResults }); },
    setMatchPanelOpen(matchPanelOpen: boolean) { update({ matchPanelOpen }); },
    setCalibrationOpen(calibrationOpen: boolean) { update({ calibrationOpen }); },
    setTapCalibrateMode(tapCalibrateMode: boolean) { update({ tapCalibrateMode }); },
    setCalibrationNotice(calibrationNotice: string) { update({ calibrationNotice }); },
    setUserScrolling(userScrolling: boolean) { update({ userScrolling }); },
    setMomentumHeld(momentumHeld: boolean) { update({ momentumHeld }); },
    setPreview(preview: LyricsPreviewState | null) { update({ preview }); },
    setActive(activeIndex: number) { const state = read(); if (state.activeIndex !== activeIndex) commit({ ...state, activeIndex }); },
    setMode(full: boolean) { const state = read(); if (state.full !== full) commit({ ...state, full }); },
    setOffset(offset: string) { const state = read(); if (state.offset !== offset) commit({ ...state, offset }); },
    setPlaceholder(placeholder: string) { const state = read(); if (state.placeholder !== placeholder) commit({ ...state, placeholder }); },
    setMatchHidden(matchHidden: boolean) { const state = read(); if (state.matchHidden !== matchHidden) commit({ ...state, matchHidden }); },
    setIdle(idle: boolean) { const state = read(); if (state.idle !== idle) commit({ ...state, idle }); },
    setHint(hint: string) { const state = read(); if (state.hint !== hint || state.hintHidden !== !hint) commit({ ...state, hint, hintHidden: !hint }); },
    setAiRetryHidden(aiRetryHidden: boolean) { const state = read(); if (state.aiRetryHidden !== aiRetryHidden) commit({ ...state, aiRetryHidden }); },
    showCandidates(candidates: readonly LyricsCandidate[]) { commit({ ...read(), candidates: candidates.map(candidate => ({ ...candidate })), candidatesHidden: false, rejectCandidate: true }); },
    clearCandidates() { const state = read(); if (state.candidates.length || state.mergedCandidates.length || state.bestCandidate || !state.candidatesHidden || state.rejectCandidate) commit({ ...state, candidates: [], mergedCandidates: [], bestCandidate: null, candidatesHidden: true, rejectCandidate: false }); },
    setManualHidden(manualHidden: boolean) { const state = read(); if (state.manualHidden !== manualHidden) commit({ ...state, manualHidden }); },
    setManualBusy(manualBusy: boolean) { const state = read(); if (state.manualBusy !== manualBusy) commit({ ...state, manualBusy }); },
    clearResults() { const state = read(); if (state.results.length || state.mergedResults.length || state.resultMessage !== null || !state.resultsHidden) commit({ ...state, results: [], mergedResults: [], resultMessage: null, resultsHidden: true }); },
    showResults(results: readonly ManualLyricsResult[]) { commit({ ...read(), results: results.map(entry => ({ ...entry })), resultMessage: null, resultsHidden: false }); },
    showResultMessage(resultMessage: string) { const state = read(); if (state.results.length || state.mergedResults.length || state.resultMessage !== resultMessage || state.resultsHidden) commit({ ...state, results: [], mergedResults: [], resultMessage, resultsHidden: false }); },
  };
}
export { createLyricsDisplayActions, initialLyricsDisplayState };
export type { LyricsCandidate, LyricsDisplaySnapshot, LyricsOutcomeStatus, LyricsPreviewState, MergedLyricsCandidate, ResolvedTrackIdentity };
