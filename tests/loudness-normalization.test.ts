import { attachPlaybackVolumeVm } from "./helpers/playback-volume-fixture.ts";
import { createControllerContext as createQueueContext } from "./helpers/controller-context.ts";
import { sourceSlice } from "./helpers/source-slice.ts";
import assert from "node:assert/strict";
import { readFileSync } from "./helpers/module-syntax.ts";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const appearance = readFileSync(path.join(import.meta.dirname, "../ui/features/settings/appearance.ts"), "utf8");
const main = readFileSync(path.join(import.meta.dirname, "../ui/app/main.ts"), "utf8");
const core = readFileSync(path.join(import.meta.dirname, "../ui/features/playback/playback-core.ts"), "utf8").replace(/\r\n/g, "\n");
const policy = readFileSync(path.join(import.meta.dirname, "../ui/features/playback/playback-policy.ts"), "utf8");
const code = sourceSlice(core, "ui/features/playback/playback-core.ts", "let cacheRequestPromise", "let recoveryPromise")
  + sourceSlice(appearance, "ui/features/settings/appearance.ts", "const VOLUME_KEY", "const root =")
  + sourceSlice(appearance, "ui/features/settings/appearance.ts", "function clampNumber(", "function isShortcutModifierCode(")
  + sourceSlice(appearance, "ui/features/settings/appearance.ts", "function applyVolume(", "function startAppearance()", {"endAfterStart":true})
  + sourceSlice(core, "ui/features/playback/playback-core.ts", "function emitCurrentTrackChanged(", "function resetRandomRemaining(")
  + sourceSlice(policy, "ui/features/playback/playback-policy.ts", "// 与 src-tauri/", "\n}", { endAfterStart: true, includeEnd: true }) + "\n\n"
  + sourceSlice(core, "ui/features/playback/playback-core.ts", "function refreshTrackLoudness(", "async function loadCurrentTrack(");
const cacheListenerCode = sourceSlice(core, "ui/features/playback/playback-core.ts", "audio.addEventListener(\"timeupdate\"", "\n}\n", { startLastBefore: "if (getSessionSnapshot().cacheRequestedForCurrentTrack) return;", endAfterStart: true }) + "\n\n"
  + sourceSlice(main, "ui/app/main.ts", "audio.addEventListener(\"timeupdate\", analyzeCurrentTrackAtThreshold);", ";", { endAfterStart: true, includeEnd: true });
const endedHandlerCode = sourceSlice(main, "ui/app/main.ts", "audio.addEventListener(\"ended\", (event) => {", "initPlaybackPersistenceAndCache();", {"endAfterStart":true});
const settingKey = "bilibili-music.loudness-normalization";
const volumeKey = "bilibili-music.volume";
const applyNormalizationCode = "let playbackSettingsMounted = false, playbackSettingsMedia = null;\n" + sourceSlice(appearance, "ui/features/settings/appearance.ts", "function getPlaybackSettingsActions(", "function startAppearance()") + sourceSlice(appearance, "ui/features/settings/appearance.ts", "function isLoudnessEnabled(", "function initializeLoudness(");
const loudnessToggleListeners = sourceSlice(appearance, "ui/features/settings/appearance.ts", "installSettingsCallbacks({loudness:", "getPlaybackMedia().subscribe(\"timeupdate\"");

type Query = { command: string; args: Record<string, unknown>; resolve(value: unknown): void; reject(reason?: unknown): void };
type Animation = { callbacks: Map<number, (timestamp: number) => void>; cancelled: number[]; nextId: number; now: number; runNext(now: number): number };
function setup(stored?: Map<string, unknown>, options?: { controlledAnimation?: boolean }): { app: import("node:vm").Context; queries: Query[]; warnings: unknown[][]; progress: unknown[]; stored: Map<string, unknown>; state: { requestVersion: number; queue: { bvid: string }[]; currentIndex: number; currentPages: { cid: number }[]; activeAudioVersion: number; activeAudioUrl: string; audioActivatedAt: number }; animation: Animation; emitTimeUpdate(): void; emitEnded(): void };
function setup(stored = new Map(), { controlledAnimation = false } = {}) {
  const queries: { command: string; args: Record<string, unknown>; resolve(value: unknown): void; reject(reason?: unknown): void }[] = [];
  const warnings: unknown[][] = [];
  const progress: unknown[] = [];
  const state = {
    requestVersion: 1,
    queue: [{ bvid: "BV1GF4X6MEb1" }],
    currentIndex: 0,
    currentPages: [{ cid: 1 }],
    activeAudioVersion: 1,
    activeAudioUrl: "http://127.0.0.1/audio/11111111111111111111111111111111",
    audioActivatedAt: 0,
  };
  const timeupdateListeners: ((...args: unknown[]) => unknown)[] = [];
  const endedListeners: ((...args: unknown[]) => unknown)[] = [];
  const playerAudio = {
    volume: 1, duration: 100, currentTime: 0, currentSrc: state.activeAudioUrl, ended: false,
    played: { length: 1, start: () => 0, end: (): number => playerAudio.currentTime },
    addEventListener: (type: string, listener: (...args: unknown[]) => unknown) => {
      if (type === "timeupdate") timeupdateListeners.push(listener);
      if (type === "ended") endedListeners.push(listener);
    },
  };
  const animation: { callbacks: Map<number, (timestamp: number) => void>; cancelled: number[]; nextId: number; now: number; runNext?: (now: number) => number } = { callbacks: new Map(), cancelled: [], nextId: 1, now: 0 };
  const requestAnimationFrame: (callback: (timestamp: number) => void) => number = controlledAnimation
    ? callback => {
        const id = animation.nextId++;
        animation.callbacks.set(id, callback);
        return id;
      }
    : callback => {
        const id = animation.nextId++;
        animation.now += 250;
        callback(animation.now);
        return id;
      };
  const cancelAnimationFrame: (id: number) => void = id => {
    animation.cancelled.push(id);
    animation.callbacks.delete(id);
  };
  animation.runNext = now => {
    const entry = animation.callbacks.entries().next().value;
    if (entry === undefined) throw new Error("Scheduled animation frame is missing");
    const [id, callback] = entry;
    animation.callbacks.delete(id);
    animation.now = now;
    callback(now);
    return id;
  };
  const context = createQueueContext({
    playerAudio, audio: playerAudio, volumeSlider: { value: "1" }, loudnessModeSelect: { value: "" },
    playerState: state, currentVideoPage: () => state.currentPages[0], currentAudioCacheCid: () => state.currentPages[0]?.cid,
    currentTrackSnapshot: () => ({
      bvid: state.queue[state.currentIndex]?.bvid ?? "", title: "test", uploader: "test",
      thumbnailUrl: "https://example.test/cover.jpg", durationSeconds: 100,
    }),
    advancePageWithinCurrentBv: () => false, playNext() {},
    window: { dispatchEvent() {}, setTimeout: requestAnimationFrame, clearTimeout: cancelAnimationFrame }, Event, CustomEvent: class { declare type: string; declare detail: unknown; constructor(type: string, init: { detail?: unknown }) { this.type = type; this.detail = init.detail; } },
    updateRangeProgress: (_: unknown, value: unknown) => progress.push(value),
    localStorage: { getItem: (key => stored.get(key) ?? null) as (key: string) => string | null, setItem: (key: string, value: unknown) => stored.set(key, value) },
    console: { warn: (...args: unknown[]) => warnings.push(args), debug() {} },
    invoke: (command: string, args: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => queries.push({ command, args, resolve, reject })),
    performance: { now: () => animation.now },
  });
  attachPlaybackVolumeVm(context);
  vm.runInContext(code, context);
  vm.runInContext(cacheListenerCode, context);
  vm.runInContext(endedHandlerCode, context);
  context.initializeLoudness();
  return {
    app: context, queries, warnings, progress, stored, state, animation,
    emitTimeUpdate: () => timeupdateListeners.forEach(listener => listener()),
    emitEnded: () => endedListeners.forEach(listener => listener({ timeStamp: 1 })),
  };
}

async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function setupLoudnessDialogToggle(checked: boolean) {
  const listeners: ((...args: unknown[]) => unknown)[] = [];
  const calls: string[] = [];
  const loudnessModeSelect = {
    value: checked ? "standard" : "off",
    addEventListener(type: string, listener: (...args: unknown[]) => unknown) {
      if (type === "change") listeners.push(listener);
    },
  };
  const context = createQueueContext({
    LOUDNESS_KEY: settingKey,
    loudnessModeSelect,
    setNormalizationGain: () => calls.push("gain"),
    refreshTrackLoudness() { calls.push("gain"); },
    localStorage: { setItem() {} },
    console: { warn() {} },
    showLoudnessDialog: () => calls.push("dialog"),
  });
  attachPlaybackVolumeVm(context);
  if (checked) context.getApplicationStore().actions.playbackSettings.setLoudnessMode("off");
  vm.runInContext(
    `${applyNormalizationCode}\n${loudnessToggleListeners}`,
    context,
  );
  return {
    calls,
    toggle: loudnessModeSelect,
    dispatchChange() {
      loudnessModeSelect.value = checked ? "standard" : "off";
      for (const listener of listeners) listener();
    },
  };
}

test("LUFS formula matches Rust target, attenuation, floor and absent values", () => {
  const { app } = setup();
  const floor = 10 ** (-12 / 20);
  assert.equal(app.lufsToGain(-14), 1);
  assert.equal(app.lufsToGain(-12), 10 ** (-2 / 20));
  assert.equal(app.lufsToGain(-30), 1);
  assert.equal(app.lufsToGain(0), floor);
  for (const value of [null, undefined, NaN, Infinity, -Infinity]) assert.equal(app.lufsToGain(value), 1);
  for (let lufs = -200; lufs <= 200; lufs += 0.5) {
    const gain = app.lufsToGain(lufs);
    assert.ok(gain >= floor && gain <= 1);
    // -12 dB 精确为 0.251188643…；四位小数才是 0.2512。
    assert.ok(Number(gain.toFixed(4)) >= 0.2512);
  }
});

test("effective volume multiplies gain without moving or persisting the slider", () => {
  const { app, stored, progress } = setup();
  app.applyVolume(0.8);
  app.applyLoudnessMode("standard");
  const before = [...stored];
  const progressCount = progress.length;
  app.setNormalizationGain(0.5);
  assert.equal(app.playerAudio.volume, 0.4);
  assert.equal(app.volumeSlider.value, "0.8");
  assert.equal(stored.get(volumeKey), "0.8");
  assert.deepEqual([...stored], before);
  assert.equal(progress.length, progressCount);
  app.applyVolume(0.6);
  assert.equal(app.playerAudio.volume, 0.3);
  assert.equal(app.volumeSlider.value, "0.6");
  assert.equal(stored.get(volumeKey), "0.6");
});

test("loudness defaults to standard and disabled refresh never queries", () => {
  const { app, queries, stored } = setup();
  assert.equal(app.isLoudnessEnabled(), true);
  assert.equal(stored.has(settingKey), false);
  app.applyLoudnessMode("off");
  const before = queries.length;
  app.applyVolume(0.7);
  app.setNormalizationGain(0.3);
  app.refreshTrackLoudness();
  assert.equal(app.playerAudio.volume, 0.7);
  assert.equal(queries.length, before);
});

test("toggle applies current cached loudness and disabling restores user volume", async () => {
  const { app, queries, stored } = setup();
  app.applyVolume(0.8);
  app.applyLoudnessMode("standard");
  assert.equal(queries[0].command, "get_track_loudness");
  assert.equal(queries[0].args.key, "BV1GF4X6MEb1:1");
  queries[0].resolve(-8);
  await settle();
  assert.equal(app.playerAudio.volume, 0.8 * 10 ** (-6 / 20));
  app.applyLoudnessMode("off");
  assert.equal(app.playerAudio.volume, 0.8);
  assert.equal(app.volumeSlider.value, "0.8");
  assert.equal(stored.get(settingKey), "off");
});

test("playurl loudness applies once before playback and skips both local measurements", async () => {
  const { app, queries, animation, emitEnded } = setup(new Map(), { controlledAnimation: true });
  app.applyVolume(0.8);
  app.applyLoudnessMode("standard");
  const display = app.getApplicationStore().actions.playbackDisplay;
  for (const [audioId, measuredLufs] of [[30280, -8], [30251, -20]]) {
    display.setAudioQuality({ preference: "highest", audioId, isFallback: false, measuredLufs });
    app.refreshTrackLoudness();
    app.refreshTrackLoudness();
    queries[0].resolve(-12);
    await settle();
    assert.equal(animation.callbacks.size, 0);
    assert.equal(app.playerAudio.volume, 0.8 * (measuredLufs > -14 ? 10 ** (-6 / 20) : 1));
    app.audio.currentTime = 30;
    app.analyzeCurrentTrackAtThreshold();
    app.audio.ended = true;
    emitEnded();
  }
  assert.deepEqual(queries.map(q => q.command), ["get_track_loudness"]);
});

test("rapid track changes discard late results, including while next track is resolving", async () => {
  const { app, queries, state } = setup();
  app.applyLoudnessMode("standard");
  app.getRequestActions().beginRequest();
  app.getSessionActions().setCurrentPages([{ cid: 2 }]);
  app.refreshTrackLoudness();
  queries[1].resolve(-12);
  await settle();
  const current = app.playerAudio.volume;
  queries[0].resolve(0);
  await settle();
  assert.equal(app.playerAudio.volume, current);
  app.refreshTrackLoudness();
  app.getRequestActions().beginRequest();
  queries[2].resolve(0);
  await settle();
  assert.equal(app.playerAudio.volume, 1);
});

test("disabling invalidates pending queries even when enabled again", async () => {
  const { app, queries } = setup();
  app.applyLoudnessMode("standard");
  app.applyLoudnessMode("off");
  queries[0].resolve(0);
  await settle();
  assert.equal(app.playerAudio.volume, 1);
  app.applyLoudnessMode("standard");
  app.applyLoudnessMode("off");
  app.applyLoudnessMode("standard");
  queries[2].resolve(-12);
  await settle();
  queries[1].resolve(0);
  await settle();
  assert.equal(app.playerAudio.volume, 10 ** (-2 / 20));
});

test("startup without a track neither warns nor queries", () => {
  const { app, queries, warnings } = setup(new Map([[settingKey, "off"]]));
  app.seedQueue({ queue: [], currentIndex: -1 });
  app.applyLoudnessMode("standard");
  assert.deepEqual(warnings, []);
  assert.deepEqual(queries, []);
});

test("missing cid and query failure warn, a source without audio ID stays quiet, all keep unity gain", async () => {
  const { app, queries, state, warnings } = setup(new Map([[settingKey, "off"]]));
  app.getSessionActions().setCurrentPages([]);
  app.applyLoudnessMode("standard");
  assert.equal(queries.length, 0);
  app.getSessionActions().setCurrentPages([{ cid: 1 }]);
  app.refreshTrackLoudness();
  queries[0].resolve(null);
  await settle();
  assert.equal(app.playerAudio.volume, 1);
  app.refreshTrackLoudness();
  queries[1].reject(Error("synthetic read failure"));
  await settle();
  assert.equal(app.playerAudio.volume, 1);
  assert.equal(warnings.length, 2);
});

test("startup reads old switches, three modes and missing or invalid settings", () => {
  for (const [value, mode] of [["false", "off"], ["off", "off"], ["light", "light"], ["true", "standard"], ["standard", "standard"], ["invalid", "standard"], ["1", "standard"], ["", "standard"]]) {
    const { app, queries } = setup(value ? new Map([[settingKey, value]]) : new Map());
    assert.equal(app.loudnessModeSelect.value, mode);
    assert.equal(app.isLoudnessEnabled(), mode !== "off");
    assert.equal(app.playerAudio.volume, mode === "light" ? 10 ** (-5 / 20) : 1);
    assert.equal(queries.length, mode === "off" ? 0 : 1);
  }
});

async function measuring() {
  const h = setup();
  h.app.getApplicationStore().actions.playbackDisplay.setAudioQuality({ preference: "highest", audioId: 30280, isFallback: false });
  h.app.refreshTrackLoudness();
  h.queries.at(-1)!.resolve(null);
  await settle();
  assert.equal(h.queries.at(-1)!.args.phase, "capture");
  h.queries.at(-1)!.resolve(null);
  await settle();
  return { ...h, analyses: () => h.queries.filter(q => q.command === "analyze_track_loudness" && q.args.phase === "next") };
}

test("threshold analysis starts once after three played seconds, even after seeking", async () => {
  const { app, analyses } = await measuring();
  app.audio.currentTime = 50;
  app.audio.played.end = () => 2.99;
  app.analyzeCurrentTrackAtThreshold();
  assert.equal(analyses().length, 0);
  app.audio.played.end = () => 3;
  app.analyzeCurrentTrackAtThreshold();
  app.analyzeCurrentTrackAtThreshold();
  assert.equal(analyses().length, 1);
});

test("threshold analysis starts before cache completion and retries an interrupted prefix only on success", async () => {
  for (const succeeds of [true, false]) {
    const { app, queries, analyses, emitTimeUpdate } = await measuring();
    app.audio.currentTime = 30;
    emitTimeUpdate();
    const cache = queries.find(query => query.command === "cache_track_audio");
    assert.ok(cache);
    assert.equal(analyses().length, 1);
    analyses()[0].resolve(null);
    await settle();
    if (succeeds) cache.resolve("cached");
    else cache.reject(Error("synthetic cache failure"));
    await settle();
    assert.equal(analyses().length, succeeds ? 2 : 1);
  }
});

test("an earlier cache completion only retries an incomplete analysis", async () => {
  for (const complete of [false, true]) {
    const { app, analyses, queries, emitTimeUpdate } = await measuring();
    app.audio.currentTime = 30;
    emitTimeUpdate();
    queries.find(q => q.command === "cache_track_audio")!.resolve("cached");
    await settle();
    assert.equal(analyses().length, 1);
    analyses()[0].resolve(complete ? { lufs: -9, complete } : null);
    await settle();
    assert.equal(analyses().length, complete ? 1 : 2);
    if (!complete) analyses()[1].resolve({ lufs: -9, complete: true });
    await settle();
    assert.equal(app.playerAudio.volume, app.lufsToGain(-9));
  }
});

test("enabling during a settled track starts analysis immediately, with no repeat on mode changes", async () => {
  const { app, queries } = setup(new Map([[settingKey, "off"]]));
  app.getApplicationStore().actions.playbackDisplay.setAudioQuality({ preference: "highest", audioId: 30280, isFallback: false });
  app.audio.currentTime = 12;
  app.applyLoudnessMode("light");
  queries[0].resolve(null);
  await settle();
  assert.equal(queries[1].args.phase, "capture");
  queries[1].resolve(null);
  await settle();
  assert.equal(queries[2].args.phase, "next");
  app.applyLoudnessMode("standard");
  assert.equal(queries.length, 3);
  app.applyLoudnessMode("off");
  assert.equal(queries[3].args.phase, "cancel");
  queries[2].resolve({ lufs: -5, complete: false });
  await settle();
  assert.equal(app.playerAudio.volume, 1);
  assert.equal(queries.length, 4);
});

test("threshold analysis starts immediately without a cache request", async () => {
  const { app, analyses, queries, emitTimeUpdate } = await measuring();
  app.audio.currentTime = 3;
  emitTimeUpdate();
  assert.equal(queries.filter(query => query.command === "cache_track_audio").length, 0);
  assert.equal(analyses().length, 1);
});

for (const action of ["switch", "disable"]) test(action + " while cache is pending drops the old analysis", async () => {
  const { app, analyses, queries, emitTimeUpdate } = await measuring();
  app.audio.currentTime = 30;
  emitTimeUpdate();
  const cache = queries.find(query => query.command === "cache_track_audio");
  assert.ok(cache);
  assert.equal(analyses().length, 1);
  if (action === "switch") {
    app.getRequestActions().beginRequest();
    app.emitCurrentTrackChanged();
  } else app.applyLoudnessMode("off");
  cache.resolve("cached");
  analyses()[0].resolve({ lufs: -6, complete: true });
  await settle();
  assert.equal(analyses().length, 1);
  assert.equal(app.playerAudio.volume, 1);
});

test("threshold analysis stays off when normalization is disabled", () => {
  const { app, queries } = setup(new Map([[settingKey, "off"]]));
  app.audio.currentTime = 30;
  app.analyzeCurrentTrackAtThreshold();
  assert.equal(queries.filter(query => query.command === "analyze_track_loudness").length, 0);
});

test("ended skips loudness analysis when normalization is disabled", () => {
  const { app, queries, emitEnded } = setup(new Map([[settingKey, "off"]]));
  app.audio.ended = true;
  emitEnded();
  assert.equal(queries.filter(query => query.command === "analyze_track_loudness").length, 0);
});

test("ended analyzes loudness when normalization is enabled", () => {
  const { app, queries, emitEnded } = setup(new Map([[settingKey, "true"]]));
  app.audio.ended = true;
  emitEnded();
  const analysis = queries.find(query => query.command === "analyze_track_loudness");
  if (analysis === undefined) throw new Error("Expected analysis is missing");
  assert.equal(analysis.args.key, "BV1GF4X6MEb1:1");
  assert.equal(analysis.args.audioUrl, app.playerState.activeAudioUrl);
});

test("natural navigation hands a short track to ended without cancelling its prefix", async () => {
  const { app, queries, emitEnded } = await measuring();
  app.audio.currentTime = 2;
  app.audio.ended = true;
  app.playNext = () => app.cancelLoudness(app.audio.ended);
  emitEnded();
  assert.deepEqual(queries.filter(q => q.command === "analyze_track_loudness").map(q => q.args.phase), ["capture", "ended"]);
});

test("ended passes the finished audio ID even when navigation selects another variant", () => {
  const { app, queries, emitEnded } = setup(new Map([[settingKey, "true"]]));
  const display = app.getApplicationStore().actions.playbackDisplay;
  display.setAudioQuality({ preference: "highest", audioId: 30280, isFallback: false });
  app.playNext = () => display.setAudioQuality({ preference: "64k", audioId: 30216, isFallback: false });
  app.audio.ended = true;
  emitEnded();
  const analysis = queries.find(query => query.command === "analyze_track_loudness");
  assert.equal(analysis?.args.audioId, 30280);
  assert.equal(analysis?.args.key, "BV1GF4X6MEb1:1");
});

test("track change resets threshold analysis for the new track", async () => {
  const { app, queries, analyses } = await measuring();
  app.audio.currentTime = 3;
  app.analyzeCurrentTrackAtThreshold();
  app.getRequestActions().beginRequest();
  app.seedQueue({queue:[{ bvid: "BV1NNY96LEwD" }]});
  app.getSessionActions().setCurrentPages([{ cid: 41821209264 }]);
  app.emitCurrentTrackChanged();
  app.refreshTrackLoudness();
  queries.at(-1)!.resolve(null);
  await settle();
  queries.at(-1)!.resolve(null);
  await settle();
  app.analyzeCurrentTrackAtThreshold();
  assert.equal(analyses().length, 2);
});

test("late threshold analysis result does not change gain", async () => {
  const { app, analyses } = await measuring();
  app.audio.currentTime = 3;
  app.analyzeCurrentTrackAtThreshold();
  app.getRequestActions().beginRequest();
  analyses()[0].resolve({ lufs: -5, complete: false });
  await settle();
  assert.equal(app.playerAudio.volume, 1);
  assert.equal(analyses().length, 1);
});

test("estimates only attenuate by at least 1 dB, final corrects and mode changes reuse the same analysis", async () => {
  const { app, analyses, queries, stored } = await measuring();
  app.audio.currentTime = 3;
  app.analyzeCurrentTrackAtThreshold();
  const update = async (lufs: number, complete = false) => {
    analyses().at(-1)!.resolve({ lufs, complete });
    await settle();
  };
  await update(-13.2);
  assert.equal(app.playerAudio.volume, 1);
  await update(-13);
  assert.equal(app.playerAudio.volume, app.lufsToGain(-13));
  await update(-8);
  const gain = app.lufsToGain(-8);
  assert.equal(app.playerAudio.volume, gain);
  await update(-7.5);
  await update(-11);
  assert.equal(app.playerAudio.volume, gain);
  assert.equal(stored.size, 0);
  const count = queries.length;
  app.applyLoudnessMode("light");
  assert.equal(app.playerAudio.volume, gain * 10 ** (-5 / 20));
  app.applyLoudnessMode("standard");
  assert.equal(queries.length, count);
  await update(-11, true);
  assert.equal(app.playerAudio.volume, app.lufsToGain(-11));
  assert.equal(queries.length, count);
});

test("new normalization fade cancels the old fade and reaches the new target", () => {
  const { app, animation } = setup(new Map([[settingKey, "true"]]), { controlledAnimation: true });
  app.setNormalizationGain(0.5);
  animation.runNext(0);
  animation.runNext(125);
  const oldFrame = animation.callbacks.keys().next().value;
  if (oldFrame === undefined) throw new Error("Expected oldFrame is missing");
  app.setNormalizationGain(0.25);
  assert.ok(animation.cancelled.includes(oldFrame));
  animation.runNext(125);
  animation.runNext(375);
  assert.equal(app.playerAudio.volume, 0.25);
});

test("volume slider applies immediately and continues the same fade", () => {
  const { app, animation, stored } = setup(new Map([[settingKey, "true"]]), { controlledAnimation: true });
  app.setNormalizationGain(0.5);
  const pendingFrame = animation.callbacks.keys().next().value;
  if (pendingFrame === undefined) throw new Error("Expected pendingFrame is missing");
  const nextId = animation.nextId;
  app.applyVolume(0.6);
  assert.ok(animation.callbacks.has(pendingFrame));
  assert.equal(animation.nextId, nextId);
  assert.equal(app.playerAudio.volume, 0.6);
  animation.runNext(250);
  assert.equal(app.playerAudio.volume, 0.3);
  assert.equal(stored.get(volumeKey), "0.6");
});

test("checking normalization opens the explanation and unchecking does not", () => {
  const enabled = setupLoudnessDialogToggle(true);
  enabled.dispatchChange();
  assert.equal(enabled.calls.filter(call => call === "dialog").length, 1);

  const disabled = setupLoudnessDialogToggle(false);
  disabled.dispatchChange();
  assert.equal(disabled.calls.includes("dialog"), false);
});

test("normalization gain still applies before the explanation is shown", () => {
  const enabled = setupLoudnessDialogToggle(true);
  enabled.dispatchChange();
  assert.deepEqual(enabled.calls, ["gain", "dialog"]);

  const disabled = setupLoudnessDialogToggle(false);
  disabled.dispatchChange();
  assert.deepEqual(disabled.calls, ["gain"]);
});
