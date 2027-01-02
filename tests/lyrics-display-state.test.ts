import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationStore } from "../ui/store/app-state.ts";
import { mergeLyricsCandidates, resolveEffectiveMatchInfo } from "../ui/features/immersive/lyric-timeline.ts";

test("lyrics display copies external rows and candidates without changing playback domains", () => {
  const store = createApplicationStore({ invoke: async () => null, setTimeout: () => 0, clearTimeout() {}, report() {} }, { freeze: true });
  const before = store.getState(), lines = [{ time: 1, text: "歌词" }], candidates = [{ songId: "one", name: "曲目", singer: "作者", duration: 60 }];
  store.actions.lyricsDisplay.showLines(lines); store.actions.lyricsDisplay.showCandidates(candidates);
  lines[0].text = "外部写入"; candidates[0].name = "外部写入";
  assert.equal(store.getState().lyricsDisplay.lines[0].text, "歌词"); assert.equal(store.getState().lyricsDisplay.candidates[0].name, "曲目");
  assert.throws(() => { (store.getState().lyricsDisplay.lines[0] as { text: string }).text = "违规"; }, TypeError);
  for (const domain of ["home", "search", "library", "playbackQueue", "playbackSession", "playbackRequest", "playbackSettings", "playbackDisplay"] as const) assert.equal(store.getState()[domain], before[domain]);
  const rendered = store.getState().lyricsDisplay.lines;
  store.actions.lyricsDisplay.setActive(0); store.actions.lyricsDisplay.setOffset("+0.5s");
  assert.equal(store.getState().lyricsDisplay.lines, rendered);
  assert.deepEqual(before.lyricsDisplay.lines, []);
});

test("unchanged lyric scalars preserve the snapshot while changes notify synchronously", () => {
  const store = createApplicationStore({ invoke: async () => null, setTimeout: () => 0, clearTimeout() {}, report() {} }, { freeze: true });
  const a = store.actions.lyricsDisplay;
  let notifications = 0;
  store.subscribe(() => { notifications++; });
  const cases = [
    { same: () => a.setIdle(false), change: () => a.setIdle(true) },
    { same: () => a.setMatchHidden(true), change: () => a.setMatchHidden(false) },
    { same: () => a.setManualHidden(true), change: () => a.setManualHidden(false) },
    { same: () => a.setManualBusy(false), change: () => a.setManualBusy(true) },
    { same: () => a.setActive(-1), change: () => a.setActive(0) },
    { same: () => a.setMode(false), change: () => a.setMode(true) },
    { same: () => a.setOffset("0.0s"), change: () => a.setOffset("+0.5s") },
    { same: () => a.setPlaceholder("暂无歌词"), change: () => a.setPlaceholder("正在匹配") },
    { same: () => a.setStatus("idle"), change: () => a.setStatus("loading") },
    { same: () => a.setOffsetMs(0, "+0.5s"), change: () => a.setOffsetMs(100, "+0.1s", true) },
    { same: () => a.setPreferences({ wordSyncEnabled: true }), change: () => a.setPreferences({ wordSyncEnabled: false }) },
    { same: () => a.setPreferences({ translationMode: "both" }), change: () => a.setPreferences({ translationMode: "original" }) },
    { same: () => a.setMatchPanelOpen(false), change: () => a.setMatchPanelOpen(true) },
    { same: () => a.setCalibrationOpen(false), change: () => a.setCalibrationOpen(true) },
    { same: () => a.setTapCalibrateMode(false), change: () => a.setTapCalibrateMode(true) },
    { same: () => a.setCalibrationNotice(""), change: () => a.setCalibrationNotice("已对齐") },
    { same: () => a.setUserScrolling(false), change: () => a.setUserScrolling(true) },
  ];
  for (const item of cases) {
    const before = store.getState(), count = notifications;
    item.same(); assert.equal(store.getState(), before); assert.equal(notifications, count);
    item.change(); assert.equal(notifications, count + 1); assert.notEqual(store.getState(), before);
    const changed = store.getState();
    item.change(); assert.equal(store.getState(), changed); assert.equal(notifications, count + 1);
  }
});

test("lyric reset short circuits still apply changed companion flags and preserve line generations", () => {
  const store = createApplicationStore({ invoke: async () => null, setTimeout: () => 0, clearTimeout() {}, report() {} }, { freeze: true });
  const a = store.actions.lyricsDisplay;
  let notifications = 0; store.subscribe(() => { notifications++; });
  a.clearLines(); a.clearResults(); assert.equal(notifications, 0);
  a.setHint(""); assert.equal(store.getState().lyricsDisplay.hintHidden, true); assert.equal(notifications, 1);
  a.setHint(""); assert.equal(notifications, 1);
  a.clearCandidates(); assert.equal(store.getState().lyricsDisplay.candidatesHidden, true); assert.equal(notifications, 2);
  a.clearCandidates(); assert.equal(notifications, 2);
  a.showResultMessage("没有结果"); assert.equal(notifications, 3);
  a.showResultMessage("没有结果"); assert.equal(notifications, 3);
  a.clearResults(); assert.equal(store.getState().lyricsDisplay.resultMessage, null); assert.equal(notifications, 4);
  a.clearResults(); assert.equal(notifications, 4);
  const lines = [{ time: 0, text: "歌词" }];
  a.showLines(lines); a.showLines(lines); assert.equal(store.getState().lyricsDisplay.generation, 2);
  a.clearLines(); const cleared = store.getState(); a.clearLines(); assert.equal(store.getState(), cleared);
});

test("timed, plain and preview lyrics own their nested data and clear companion flags", () => {
  const store = createApplicationStore({ invoke: async () => null, setTimeout: () => 0, clearTimeout() {}, report() {} }, { freeze: true });
  const model = () => store.getState().lyricsDisplay;
  const a = store.actions.lyricsDisplay;
  assert.equal(model().candidatesHidden, false);
  assert.equal(model().preview, null);
  assert.equal(model().timeScale, 1);
  const plain = ["歌词"];
  a.setPlainLines(plain);
  plain[0] = "外部";
  assert.deepEqual(model().plainLines, ["歌词"]);
  const lines = [{ text: "你", time: 1, translation: "you", words: [{ time: 1, text: "你" }] }];
  a.showLines(lines);
  assert.equal(model().hasWords, true);
  assert.equal(model().hasTranslation, true);
  assert.deepEqual(model().plainLines, []);
  const candidates = mergeLyricsCandidates([{ songId: "1", name: "歌", singer: "甲", duration: 80 }]);
  const best = candidates[0];
  const info = resolveEffectiveMatchInfo(null);
  info.identity = { state: "pending", bestCandidate: { name: "歌", song_id: "1", singer: "甲", duration: 80 } };
  const resolvedTrack = { songName: "歌", singer: "甲", confirmed: false, recording: "unknown" as const };
  a.setMatchMeta({ matchInfo: info, timeScale: 1, userCalibrated: false, wordSyncReliable: true, resolvedTrack, bestCandidate: best });
  a.setMergedCandidates(candidates, best);
  a.setMergedResults(candidates);
  a.setPreview({ songId: "1", candidate: best, status: "ready", lines, plainLines: [], sync: "word", message: "" });
  best.songIds.push("2");
  info.identity.bestCandidate.name = resolvedTrack.songName = lines[0].words[0].text = "外部";
  assert.equal(model().matchInfo?.identity.bestCandidate?.name, "歌");
  assert.equal(model().resolvedTrack?.songName, "歌");
  assert.equal(model().lines[0].words?.[0].text, "你");
  assert.equal(model().preview?.lines[0].words?.[0].text, "你");
  for (const copy of [model().bestCandidate, model().mergedCandidates[0], model().mergedResults[0], model().preview?.candidate]) {
    assert.deepEqual(copy?.songIds, ["1"]);
  }
  a.setPreview(null);
  a.clearCandidates();
  a.clearResults();
  a.setPlainLines(["原文"]);
  assert.equal(model().hasWords || model().hasTranslation || model().wordSyncReliable, false);
  assert.equal(model().bestCandidate, null);
  assert.deepEqual(model().mergedResults, []);
  assert.deepEqual(model().mergedCandidates, []);
  assert.deepEqual(model().lines, []);
  a.clearLines();
  assert.deepEqual(model().plainLines, []);
});
