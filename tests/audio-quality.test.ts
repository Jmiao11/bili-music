import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import vm from "node:vm";
import { createApplicationStore } from "../ui/store/app-state.ts";
import { createControllerContext } from "./helpers/controller-context.ts";
import { sourceSlice } from "./helpers/source-slice.ts";
import { createPremiumGuard, premiumFailureNotice, shouldRecoverAudio } from "../ui/features/playback/playback-policy.ts";
import { createMediaAdapter } from "../ui/platform/media-adapter.ts";

test("audio quality defaults, restores and persists only its own preference without changing active media", () => {
  const values = new Map<string, string>();
  const calls: string[] = [];
  const store = createApplicationStore({ invoke: async () => { calls.push("invoke"); throw Error("Unexpected IPC"); }, setTimeout: () => 0, clearTimeout() {}, report() {}, settings: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem() {}, cancelCacheNotice() {}, scheduleCacheNotice() {},
  } }, { freeze: true });
  const key = "bilibili-music.audio-quality";
  assert.equal(store.getState().settings.audioQuality, "highest");
  store.actions.playbackDisplay.setAudioQuality({ preference: "192k", audioId: 30280, isFallback: false });
  const active = store.getState().playbackDisplay;
  for (const quality of ["highest", "192k", "132k", "64k"] as const) {
    store.actions.settings.setAudioQuality(quality);
    assert.equal(values.get(key), quality);
    store.actions.settings.restoreAudioQuality();
    assert.equal(store.getState().settings.audioQuality, quality);
    assert.equal(store.getState().playbackDisplay, active);
  }
  for (const invalid of ["", "unknown", "30280"]) {
    values.set(key, invalid);
    store.actions.settings.restoreAudioQuality();
    assert.equal(store.getState().settings.audioQuality, "highest");
    assert.equal(values.get(key), invalid);
  }
  values.delete(key);
  store.actions.settings.restoreAudioQuality();
  assert.equal(store.getState().settings.audioQuality, "highest");
  assert.deepEqual([...values.keys()], []);
  assert.deepEqual(calls, []);
});

test("audio quality storage failure is reported without touching the active media", () => {
  const store = createApplicationStore({ invoke: async () => { throw Error("Unexpected IPC"); }, setTimeout: () => 0, clearTimeout() {}, report() {}, settings: {
    getItem() { throw Error("read"); }, setItem() { throw Error("write"); }, removeItem() {}, cancelCacheNotice() {}, scheduleCacheNotice() {},
  } });
  store.actions.settings.restoreAudioQuality();
  const before = store.getState().playbackDisplay;
  store.actions.settings.setAudioQuality("64k");
  assert.match(store.getState().settings.view.notice!.text, /音质设置保存失败/);
  assert.equal(store.getState().playbackDisplay, before);
});

test("recovery uses the active actual audio ID despite a changed global preference", async () => {
  const source = readFileSync(new URL("../ui/features/playback/playback-core.ts", import.meta.url), "utf8");
  const recover = sourceSlice(source, "ui/features/playback/playback-core.ts", "async function replaceAudioAndSeek(", "function getQualitySourceSwap(");
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  const context = createControllerContext({
    playerState: { requestVersion: 1, activeAudioUrl: "http://local/audio/old", currentIndex: 0, queue: [{ bvid: "BV1xx411c7mD" }] },
    audio: { duration: 120, currentTime: 30, load() {}, play: async () => {}, addEventListener() {}, removeEventListener() {} },
    currentVideoPage: () => ({ cid: 42, page: 1, part: "P1", durationSeconds: 120 }), currentAudioCacheCid: () => 42,
    window: { recordPlaybackDiag() {} }, performance: { now: () => 10 }, waitForRecoveryMetadata: async () => true,
    refundRecoveryAttempt() {}, showPlaybackNotice() {},
    invoke: async (command: string, args: Record<string, unknown>) => { calls.push({ command, args }); return { audioUrl: "http://local/audio/new", audioId: 30232, isFallback: false }; },
  });
  context.getApplicationStore().actions.playbackDisplay.setAudioQuality({ preference: "highest", audioId: 30232, isFallback: false });
  context.getApplicationStore().actions.settings.setAudioQuality("64k", false);
  vm.runInContext(recover, context);
  await vm.runInContext('recoverCurrentAudio(1, "http://local/audio/old", 30, true)', context);
  assert.equal(calls[0].args.audioId, 30232);
  assert.equal(calls[0].args.quality, undefined);
  assert.equal(context.getApplicationStore().getState().playbackDisplay.audioQuality.audioId, 30232);
  assert.equal(context.getApplicationStore().getState().settings.audioQuality, "64k");
});

test("a late loudness result for a replaced audio variant cannot change the current gain", async () => {
  const source = readFileSync(new URL("../ui/features/playback/playback-core.ts", import.meta.url), "utf8");
  const analyze = sourceSlice(source, "ui/features/playback/playback-core.ts", "function refreshTrackLoudness(", "async function loadCurrentTrack(");
  let resolve!: (value: { lufs: number; complete: boolean }) => void;
  const result = new Promise<{ lufs: number; complete: boolean }>(yes => { resolve = yes; });
  const gains: number[] = [], calls: Record<string, unknown>[] = [];
  const context = createControllerContext({
    playerState: { requestVersion: 1, activeAudioUrl: "http://local/audio/old", currentIndex: 0, queue: [{ bvid: "BV1xx411c7mD" }] },
    audio: { duration: 60, currentTime: 31, currentSrc: "http://local/audio/old", played: { length: 1, start: () => 0, end: () => 31 } }, currentVideoPage: () => ({ cid: 42 }), cacheRequestPromise: null,
    isLoudnessEnabled: () => true, setNormalizationGain: (gain: number) => gains.push(gain), lufsToGain: () => 0.5,
    invoke: async (_command: string, args: Record<string, unknown>) => { if (args.phase !== "next") return null; calls.push(args); return result; },
    console: { warn() {} },
  });
  context.getApplicationStore().actions.playbackDisplay.setAudioQuality({ preference: "highest", audioId: 30280, isFallback: false });
  vm.runInContext(analyze, context);
  context.refreshTrackLoudness();
  gains.length = 0;
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(calls[0].audioId, 30280);
  context.getRequestActions().replaceAudio("http://local/audio/new", 0);
  resolve({ lufs: -12, complete: true });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(gains, []);
});

const qualitySource = readFileSync(new URL("../ui/features/playback/playback-core.ts", import.meta.url), "utf8");
const coreFile = "ui/features/playback/playback-core.ts";
const qualityFlow = sourceSlice(qualitySource, coreFile, "let recoveryPromise", "function getRequestSnapshot(")
  + sourceSlice(qualitySource, coreFile, "function recoveryAttemptsFor(", "function refreshTrackLoudness(");
const oldUrl = "http://127.0.0.1/audio/first-quality";
const qualityInfo = (audioId: number | null, audioUrl = "http://127.0.0.1/audio/other-quality", isFallback = false) => ({ audioId, audioUrl, isFallback });

function qualityFixture({ audioId = 30280 as number | null, fallback = false, codecs = null as readonly string[] | null } = {}) {
  const calls: { args: Record<string, unknown>; resolve(value: unknown): void; reject(error: unknown): void }[] = [];
  const notices: string[] = [], loads: string[] = [], gains: (number | null)[] = [];
  const search = { playbackBusy: false };
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let plays = 0, timerId = 0;
  const audio = Object.assign(new EventTarget(), {
    src: oldUrl, currentTime: 19, duration: 100, paused: true, ended: false, readyState: 1,
    error: null as { code: number } | null,
    load() {
      loads.push(this.src);
      this.currentTime = 0;
      this.readyState = 0;
      this.error = null;
      this.dispatchEvent(new Event("emptied"));
    },
    async play() { ++plays; this.paused = false; },
    pause() { this.paused = true; },
    ...(codecs ? { canPlayType: (type: string) => codecs.some(codec => type.includes(`"${codec}"`)) ? "probably" : "" } : {}),
  });
  const output = { channels: 2, open: 0 };
  Object.defineProperty(audio, "currentSrc", { get: () => audio.src });
  const context = createControllerContext({
    audio, Event, DOMException, AudioContext: class { destination = { maxChannelCount: output.channels }; constructor() { ++output.open; } async close() { --output.open; } }, createMediaAdapter, HTMLMediaElement: { HAVE_METADATA: 1 }, MAX_AUDIO_RECOVERIES: 2,
    playerState: { requestVersion: 7, activeAudioVersion: 7, activeAudioUrl: oldUrl, audioActivatedAt: 0, currentIndex: 0, queue: [{ bvid: "BV1xx411c7mD" }] },
    recoveryVersion: 7, recoveryAttempts: 1, playingAudioVersion: 7,
    playRecordedForCurrentTrack: true, cacheRequestedForCurrentTrack: true, loudnessAnalyzedForCurrentTrack: true,
    currentVideoPage: () => ({ cid: 42, page: 2, part: "P2", durationSeconds: 100 }),
    currentAudioCacheCid: () => 42, getSearchSnapshot: () => search,
    window: {
      recordPlaybackDiag() {},
      setTimeout(callback: () => void, delay: number) { timers.set(++timerId, { callback, delay }); return timerId; },
      clearTimeout(id: number) { timers.delete(id); },
    }, performance: { now: () => 0 },
    refreshTrackLoudness: () => gains.push(context.getApplicationStore().getState().playbackDisplay.audioQuality.audioId),
    showPlaybackNotice: (message: string) => notices.push(message),
    shouldRecoverAudio,
    invoke(command: string, args: Record<string, unknown>) {
      assert.equal(command, "prepare_audio");
      return new Promise<unknown>((resolve, reject) => calls.push({ args, resolve, reject }));
    },
  });
  const store = context.getApplicationStore() as ReturnType<typeof createApplicationStore>;
  store.actions.playbackDisplay.setAudioQuality({ preference: "highest", audioId, isFallback: fallback });
  vm.runInContext(qualityFlow, context);
  audio.addEventListener("error", context.handleAudioRecoveryError);
  const signIn = () => store.actions.account.applyView({ generation: 1, status: "authenticated", profile: null, health: "ok", notice: null, activePlaybackSource: "account", cookiesFileState: "missing", checkedAt: null });
  const flush = async () => { for (let index = 0; index < 16; index++) await Promise.resolve(); };
  const metadata = () => { audio.readyState = 1; audio.dispatchEvent(new Event("loadedmetadata")); };
  const error = () => { audio.error = { code: 2 }; audio.dispatchEvent(new Event("error")); };
  const choose = (quality: CommandContract.AudioQuality): Promise<void> => {
    store.actions.settings.setAudioQuality(quality);
    return context.switchCurrentAudioQuality(quality);
  };
  const expire = () => {
    const timer = [...timers.values()][0];
    assert.equal(timer?.delay, 10_000);
    timer.callback();
  };
  const intent = () => context.getQualitySwitchIntent();
  const toggle = (): Promise<void> => context.getPlaybackCommands().togglePlayPause();
  return { signIn, output, calls, notices, loads, audio, gainIds: gains, search, store, flush, metadata, error, choose, timers, expire, intent, toggle, playCount: () => plays };
}

for (const [name, audioId, isFallback] of [["yt-dlp", null, true], ["durl", null, false]] as const) {
  test(`active ${name} only saves the quality preference`, async () => {
    const h = qualityFixture({ audioId, fallback: isFallback });
    await h.choose("64k");
    assert.equal(h.store.getState().settings.audioQuality, "64k");
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.loads, []);
  });
}

for (const [name, audioId, isFallback] of [["same actual ID", 30280, false], ["empty ID", null, true]] as const) {
  test(`a quality result with ${name} leaves the current source and marks in place`, async () => {
    const h = qualityFixture();
    const switching = h.choose("64k");
    h.calls[0].resolve(qualityInfo(audioId, undefined, isFallback));
    await switching;
    assert.equal(h.store.getState().settings.audioQuality, "64k");
    assert.equal(h.audio.src, oldUrl);
    assert.deepEqual(h.loads, []);
    assert.equal(h.store.getState().playbackSession.cacheRequestedForCurrentTrack, true);
    assert.equal(h.store.getState().playbackSession.loudnessAnalyzedForCurrentTrack, true);
  });
}

test("the same track under a new choice updates the preference, list and bitrates shown", async () => {
  const h = qualityFixture();
  const switching = h.choose("64k");
  h.calls[0].resolve({ audioUrl: "http://127.0.0.1/audio/same", audioId: 30280, isFallback: false, availableAudioIds: [30280], audioBitrates: { 30280: 129 } });
  await switching;
  const shown = h.store.getState().playbackDisplay.audioQuality;
  assert.deepEqual([shown.preference, shown.availableAudioIds, shown.audioBitrates], ["64k", [30280], { 30280: 129 }]);
});

test("choosing the same quality again retries a track that was downgraded", async () => {
  const h = qualityFixture({ audioId: 30251, codecs: ["mp4a.40.2", "flac"] });
  const hires = { preference: "hires", isFallback: false, availableAudioIds: [30251, 30280] } as const;
  h.store.actions.playbackDisplay.setAudioQuality({ ...hires, audioId: 30251 });
  await h.choose("hires");
  assert.equal(h.calls.length, 0, "already playing what was asked for");
  h.audio.paused = false;
  h.audio.error = { code: 3 };
  h.audio.dispatchEvent(new Event("error")); await h.flush();
  h.calls[0].resolve({ audioUrl: "http://127.0.0.1/audio/aac", audioId: 30280, isFallback: false, availableAudioIds: [30251, 30280] });
  await h.flush(); h.metadata(); await h.flush();
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30280);
  h.audio.error = null;
  const retry = h.choose("hires"); await h.flush();
  assert.equal("allowHires" in h.calls[1].args, false, "the failure record no longer applies");
  h.calls[1].resolve({ audioUrl: "http://127.0.0.1/audio/lossless", audioId: 30251, isFallback: false, availableAudioIds: [30251, 30280] });
  await h.flush(); h.metadata(); await retry;
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30251);
});

for (const [playing, ids, channels, retry] of [
  [30250, [30251, 30250], 8, true],
  [30250, [30250, 30280], 8, false],
  [30251, [30250, 30251], 8, false],
  [30280, [30250, 30280], 2, false],
  [30280, [30250, 30280], 8, true],
] as const) test(`再选自动只重试可用且更优的音轨：${playing} / ${ids} / ${channels} 声道`, async () => {
  const h = qualityFixture({ audioId: playing, codecs: ["mp4a.40.2", "flac", "ec-3"] });
  h.signIn(); h.output.channels = channels;
  h.store.actions.playbackDisplay.setAudioQuality({ preference: "highest", audioId: playing, availableAudioIds: ids, isFallback: false });
  const switching = h.choose("highest"); await h.flush();
  assert.equal(h.calls.length, Number(retry));
  if (retry) h.calls[0].resolve(qualityInfo(playing));
  await switching;
});

test("loading, pending resume and recovery only save quality, with no delayed switch", async () => {
  const h = qualityFixture();
  h.search.playbackBusy = true;
  await h.choose("64k");
  h.search.playbackBusy = false;
  h.store.actions.playbackSession.setPendingResume({ positionSeconds: 19, page: 2, cid: 42 });
  await h.choose("132k");
  assert.equal(h.store.getState().settings.audioQuality, "132k");
  h.store.actions.playbackSession.setPendingResume(null);
  await h.flush();
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.loads, []);

  h.error();
  await h.flush();
  assert.equal(h.calls.length, 1);
  await h.choose("192k");
  assert.equal(h.store.getState().settings.audioQuality, "192k");
  h.calls[0].resolve(qualityInfo(30280)); await h.flush();
  h.metadata(); await h.flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30280);
});

test("selecting the current preference invalidates a pending request, and only the latest result applies", async () => {
  const h = qualityFixture();
  const oldest = h.choose("64k");
  await h.choose("highest");
  h.calls[0].resolve(qualityInfo(30216));
  await oldest;
  assert.deepEqual(h.loads, []);

  const older = h.choose("64k");
  const latest = h.choose("132k");
  const latestUrl = "http://127.0.0.1/audio/latest-quality";
  h.calls[2].resolve(qualityInfo(30232, latestUrl)); await h.flush();
  h.metadata(); await latest;
  h.calls[1].resolve(qualityInfo(30216)); await older;
  assert.deepEqual(h.loads, [latestUrl]);
});

test("a second media handoff waits for the one already started and keeps the paused position", async () => {
  const h = qualityFixture();
  const first = h.choose("132k");
  h.calls[0].resolve(qualityInfo(30232)); await h.flush();
  const last = h.choose("64k");
  assert.equal(h.calls.length, 1);
  h.metadata(); await first; await h.flush();
  assert.equal(h.audio.currentTime, 19);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].args.quality, "64k");
  h.calls[1].resolve(qualityInfo(30216, "http://127.0.0.1/audio/last-quality")); await h.flush();
  h.metadata(); await last;
  assert.equal(h.audio.currentTime, 19);
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30216);
  assert.equal(h.playCount(), 0);
});

test("navigation during a media handoff prevents late metadata from seeking or resuming", async () => {
  const h = qualityFixture();
  h.audio.paused = false;
  const switching = h.choose("64k");
  h.calls[0].resolve(qualityInfo(30216)); await h.flush();
  assert.equal(h.timers.size, 1);
  const version = h.store.actions.playbackRequest.beginRequest();
  assert.equal(h.timers.size, 0);
  assert.equal(getEventListeners(h.audio, "loadedmetadata").length, 0);
  const other = "http://127.0.0.1/audio/next-track";
  h.store.actions.playbackRequest.activateAudio(version, other, 0);
  h.audio.src = other;
  h.audio.load();
  h.audio.currentTime = 4;
  h.metadata(); await switching;
  assert.equal(h.audio.src, other);
  assert.equal(h.audio.currentTime, 4);
  assert.equal(h.playCount(), 0);
  assert.deepEqual(h.notices, []);
});

test("a failed quality resolve keeps the old source and never consumes recovery attempts", async () => {
  const h = qualityFixture();
  const switching = h.choose("64k");
  h.calls[0].reject("resolution failed");
  await switching;
  assert.equal(h.audio.src, oldUrl);
  assert.deepEqual(h.loads, []);
  assert.deepEqual(h.notices, ["切换音质失败，继续使用当前音质"]);
  assert.equal(h.store.getState().playbackSession.recoveryAttempts, 1);
});

for (const restored of [true, false]) {
  test(`new media failure tries the old address once and reports ${restored ? "restoration" : "interruption"}`, async () => {
    const h = qualityFixture();
    const switching = h.choose("64k");
    const next = qualityInfo(30216);
    h.calls[0].resolve(next); await h.flush();
    h.error(); await h.flush();
    assert.deepEqual(h.loads, [next.audioUrl, oldUrl]);
    if (restored) h.metadata();
    else h.error();
    await switching;
    assert.deepEqual(h.notices, [restored ? "切换音质失败，已恢复原音质" : "切换音质失败，播放已中断。"]);
    assert.equal(h.calls.length, 1);
    assert.equal(h.store.getState().playbackSession.recoveryAttempts, 1);
    assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30280);
    if (restored) assert.equal(h.audio.currentTime, 19);
  });
}

for (const restored of [true, false]) {
  test(`metadata timeout falls back once and releases the controls after ${restored ? "recovery" : "the second timeout"}`, async () => {
    const h = qualityFixture();
    const switching = h.choose("64k");
    const next = qualityInfo(30216);
    h.calls[0].resolve(next); await h.flush();
    assert.equal(h.timers.size, 1);
    h.expire(); await h.flush();
    assert.deepEqual(h.loads, [next.audioUrl, oldUrl]);
    assert.equal(h.timers.size, 1);
    assert.ok(h.intent());
    if (restored) h.metadata(); else h.expire();
    await switching;
    await h.toggle();
    assert.equal(h.playCount(), 1, "control must play the actual audio after metadata timeout");
    assert.equal(h.intent(), null);
    assert.equal(h.timers.size, 0);
    assert.equal(getEventListeners(h.audio, "loadedmetadata").length, 0);
    assert.equal(getEventListeners(h.audio, "emptied").length, 0);
    assert.equal(getEventListeners(h.audio, "error").length, 1);
    assert.deepEqual(h.notices, [restored ? "切换音质失败，已恢复原音质" : "切换音质失败，播放已中断。"]);
    assert.equal(h.store.getState().playbackSession.recoveryAttempts, 1);
  });
}

test("audit: late metadata after both quality timeouts does not lose the paused position", async () => {
  const h = qualityFixture();
  const position = h.audio.currentTime;
  const switching = h.choose("64k");
  h.calls[0].resolve(qualityInfo(30216)); await h.flush();
  h.expire(); await h.flush();
  h.expire(); await switching;
  h.metadata();
  await h.toggle();
  assert.equal(h.audio.currentTime, position);
});

test("a newer switch takes over a handoff that times out without inheriting its failure notice", async () => {
  const h = qualityFixture();
  const first = h.choose("132k");
  h.calls[0].resolve(qualityInfo(30232)); await h.flush();
  const latest = h.choose("64k");
  h.expire(); await h.flush();
  h.metadata(); await first; await h.flush();
  assert.equal(h.calls[1].args.quality, "64k");
  h.calls[1].resolve(qualityInfo(30216)); await h.flush();
  h.metadata(); await latest;
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30216);
  assert.deepEqual(h.notices, []);
  assert.equal(h.timers.size, 0);
});

test("switching to a cached variant still leaves the last automatic recovery available", async () => {
  const h = qualityFixture();
  const switching = h.choose("64k");
  const cached = qualityInfo(30216, "http://127.0.0.1/audio/cached-quality");
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0].args)), {
    quality: "64k", bvId: "BV1xx411c7mD", cid: 42, cacheCid: 42, page: 2, part: "P2", durationSeconds: 100,
  });
  h.calls[0].resolve(cached); await h.flush();
  h.metadata(); await switching;
  const session = h.store.getState().playbackSession;
  assert.equal(h.audio.src, cached.audioUrl);
  assert.equal(h.audio.currentTime, 19);
  assert.equal(h.audio.paused, true);
  assert.equal(session.playRecordedForCurrentTrack, true);
  assert.equal(session.cacheRequestedForCurrentTrack, false);
  assert.equal(session.loudnessAnalyzedForCurrentTrack, false);
  assert.deepEqual(h.gainIds, [30216]);

  h.error(); await h.flush();
  assert.equal(h.calls.length, 2, "the last automatic recovery must still run");
  assert.equal(h.calls[1].args.audioId, 30216);
  h.calls[1].resolve(qualityInfo(30216)); await h.flush();
  h.metadata(); await h.flush();
  assert.equal(h.store.getState().playbackSession.recoveryAttempts, 2);
  assert.deepEqual(h.notices, []);
});

test("hires preference persists and restores cleanly alongside AAC tiers", () => {
  const values = new Map<string, string>();
  const store = createApplicationStore({
    invoke: async () => { throw Error("Unexpected IPC"); },
    setTimeout: () => 0,
    clearTimeout() {},
    report() {},
    settings: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
      removeItem() {},
      cancelCacheNotice() {},
      scheduleCacheNotice() {},
    },
  }, { freeze: true });
  store.actions.settings.setAudioQuality("hires");
  assert.equal(values.get("bilibili-music.audio-quality"), "hires");
  store.actions.settings.restoreAudioQuality();
  assert.equal(store.getState().settings.audioQuality, "hires");
});

for (const errorCode of [3, 4] as const) {
  test(`Hi-Res decode error (code ${errorCode}) falls back with allowHires=false for this song only, without consuming recovery attempts`, async () => {
    const h = qualityFixture({ audioId: 30251 });
    h.audio.paused = false;
    h.store.actions.playbackSession.setPlaybackIntended(true);
    h.audio.error = { code: errorCode };
    h.audio.dispatchEvent(new Event("error"));
    await h.flush();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].args.allowHires, false);
    assert.equal("quality" in h.calls[0].args, false);
    assert.equal("allowDolby" in h.calls[0].args, false);
    assert.equal("audioId" in h.calls[0].args, false);

    h.calls[0].resolve({
      audioUrl: "http://127.0.0.1/audio/fallback-aac",
      audioId: 30280,
      isFallback: false,
      availableAudioIds: [30251, 30280, 30232, 30216],
    });
    await h.flush();
    h.metadata();
    await h.flush();

    assert.equal(h.audio.src, "http://127.0.0.1/audio/fallback-aac");
    assert.equal(h.audio.currentTime, 19);
    assert.equal(h.playCount(), 1);
    assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30280);
    assert.deepEqual(h.store.getState().playbackDisplay.audioQuality.availableAudioIds, [30251, 30280, 30232, 30216], "the broken track stays listed so it can be retried");
    assert.equal(h.store.getState().playbackSession.recoveryAttempts, 1);
    assert.equal(h.store.getState().playbackRequest.consecutiveResolveFailures, 0);
    assert.deepEqual(h.notices, ["这首歌的 Hi-Res 音轨无法播放，已改用其他音质"]);
  });
}

test("manual switch to Hi-Res that fails decode restores previous AAC source and skips Hi-Res for this song", async () => {
  const h = qualityFixture({ audioId: 30280 });
  const switching = h.choose("hires");
  h.calls[0].resolve({
    audioUrl: "http://127.0.0.1/audio/hires-broken",
    audioId: 30251,
    isFallback: false,
    availableAudioIds: [30251, 30280, 30232, 30216],
  });
  await h.flush();
  h.audio.error = { code: 4 };
  h.audio.dispatchEvent(new Event("error"));
  await h.flush();
  h.metadata();
  await switching;

  assert.equal(h.audio.src, oldUrl);
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30280);
  assert.deepEqual(h.notices, ["这首歌的 Hi-Res 音轨无法播放，已恢复原音质"]);

  const followUp = h.choose("132k");
  assert.equal(h.calls[1].args.allowHires, false);
  h.calls[1].resolve({ audioUrl: "http://127.0.0.1/audio/132k", audioId: 30232, isFallback: false, availableAudioIds: [30280, 30232, 30216] });
  await h.flush();
  h.metadata();
  await followUp;
});

test("one broken premium track never disables the rest until three songs fail in a row", () => {
  const guard = createPremiumGuard();
  assert.equal(guard.fail("hires", "a:1"), false);
  assert.equal(guard.fail("hires", "a:1"), false, "the same song must not count twice");
  assert.deepEqual([guard.allows("hires", "a:1"), guard.allows("hires", "b:1"), guard.allows("dolby", "a:1")], [false, true, true]);
  guard.fail("hires", "b:1");
  guard.works("hires");
  assert.equal(guard.fail("hires", "c:1"), false, "a song that played well clears the streak");
  guard.fail("hires", "d:1");
  guard.undo("hires", "d:1");
  assert.equal(guard.allows("hires", "d:1"), true, "an outage must not count as a decode failure");
  guard.fail("hires", "d:1");
  assert.equal(guard.fail("hires", "e:1"), true);
  assert.equal(guard.allows("hires", "f:1"), false);
  guard.retry("hires", "a:1");
  assert.deepEqual([guard.allows("hires", "a:1"), guard.allows("hires", "f:1"), guard.allows("hires", "b:1")], [true, true, false]);
  assert.match(premiumFailureNotice("dolby", true), /连续几首杜比音轨/);
});

test("a disabled premium format is tried again after a rest that grows with each failure", () => {
  let now = 0;
  const minutes = (count: number) => { now += count * 60_000; };
  const guard = createPremiumGuard(() => now);
  for (const track of ["a:1", "b:1", "c:1"]) guard.fail("hires", track);
  minutes(9);
  assert.equal(guard.allows("hires", "d:1"), false);
  minutes(1);
  assert.equal(guard.allows("hires", "d:1"), true);
  assert.equal(guard.allows("hires", "a:1"), false, "known broken songs are still skipped");
  guard.fail("hires", "d:1");
  minutes(10);
  assert.equal(guard.allows("hires", "e:1"), false);
  minutes(10);
  assert.equal(guard.allows("hires", "e:1"), true);
  guard.works("hires");
  assert.equal(guard.fail("hires", "e:1"), false);
});

test("Dolby is requested when chosen, and automatically only for signed-in users with multichannel output", async () => {
  const h = qualityFixture({ codecs: ["mp4a.40.2", "flac", "ec-3"] });
  const ask = async (quality: CommandContract.AudioQuality) => {
    void h.choose(quality); await h.flush();
    const { allowDolby, allowHires } = h.calls.at(-1)!.args;
    return [allowDolby, allowHires];
  };
  assert.deepEqual(await ask("dolby"), [undefined, undefined], "guests have no account-only tracks");
  h.signIn();
  h.output.channels = 2;
  assert.deepEqual(await ask("hires"), [undefined, undefined]);
  assert.deepEqual(await ask("dolby"), [true, undefined]);
  h.output.channels = 8;
  assert.deepEqual(await ask("hires"), [true, undefined]);
  assert.deepEqual(await ask("192k"), [undefined, undefined]);
  assert.equal(h.output.open, 0, "probing must release the audio device");
});

test("a system without the decoder never asks for Dolby", async () => {
  const h = qualityFixture({ codecs: ["mp4a.40.2", "flac"] });
  h.signIn();
  void h.choose("dolby"); await h.flush();
  assert.equal("allowDolby" in h.calls[0].args, false);
});

test("a broken Dolby track moves on to the next format and stays listed for a retry", async () => {
  const h = qualityFixture({ audioId: 30250, codecs: ["mp4a.40.2", "flac", "ec-3"] });
  h.signIn();
  h.store.actions.playbackDisplay.setAudioQuality({ preference: "dolby", audioId: 30250, isFallback: false });
  h.audio.paused = false;
  h.audio.error = { code: 3 };
  h.audio.dispatchEvent(new Event("error")); await h.flush();
  const { quality, allowDolby, allowHires } = h.calls[0].args;
  assert.deepEqual([quality, allowDolby, allowHires], ["dolby", undefined, undefined]);
  h.calls[0].resolve({ audioUrl: "http://127.0.0.1/audio/lossless", audioId: 30251, isFallback: false, availableAudioIds: [30251, 30250, 30280], audioBitrates: { 30251: 1857 } });
  await h.flush(); h.metadata(); await h.flush();
  const shown = h.store.getState().playbackDisplay.audioQuality;
  assert.deepEqual([shown.audioId, shown.availableAudioIds, shown.audioBitrates], [30251, [30251, 30250, 30280], { 30251: 1857 }]);
  assert.deepEqual(h.notices, ["这首歌的杜比音轨无法播放，已改用其他音质"]);
});

test("when both premium formats are broken the song still ends up on AAC without skipping", async () => {
  const h = qualityFixture({ audioId: 30250, codecs: ["mp4a.40.2", "flac", "ec-3"] });
  h.signIn();
  h.store.actions.playbackDisplay.setAudioQuality({ preference: "dolby", audioId: 30250, isFallback: false });
  h.audio.paused = false;
  const fail = async (code: number) => { h.audio.error = { code }; h.audio.dispatchEvent(new Event("error")); await h.flush(); };
  await fail(3);
  h.calls[0].resolve({ audioUrl: "http://127.0.0.1/audio/broken-lossless", audioId: 30251, isFallback: false, availableAudioIds: [30251, 30250, 30280] });
  await h.flush();
  await fail(4);
  assert.deepEqual([h.calls[1].args.allowHires, h.calls[1].args.allowDolby], [false, undefined]);
  h.calls[1].resolve({ audioUrl: "http://127.0.0.1/audio/aac", audioId: 30280, isFallback: false, availableAudioIds: [30251, 30250, 30280] });
  await h.flush(); h.metadata(); await h.flush();
  const shown = h.store.getState().playbackDisplay.audioQuality;
  assert.deepEqual([shown.audioId, shown.availableAudioIds, h.audio.currentTime], [30280, [30251, 30250, 30280], 19]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.store.getState().playbackRequest.consecutiveResolveFailures, 0);
});
