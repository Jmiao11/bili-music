import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startVideoSync } from "../ui/features/video/video-sync.ts";

function setup(t: TestContext, frames = false) {
  Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  t.mock.method(performance, "now", () => Date.now());
  const audio = { currentTime: 0, paused: false, ended: false, playbackRate: 1 };
  const visible: boolean[] = [], errors: number[] = [], seeks: number[] = [];
  let time = 0, healthy = 0, reads = 0;
  let frame: VideoFrameRequestCallback | undefined;
  const video = Object.assign(new EventTarget(), {
    muted: false, paused: true, seeking: false, readyState: 4, duration: 120,
    playbackRate: 1, src: "", error: null as { code: number } | null,
    buffered: { length: 0, start: () => 0, end: () => 120 },
    load: t.mock.fn(), pause() { video.paused = true; },
    async play() { video.paused = false; },
    removeAttribute(name: string) { assert.equal(name, "src"); video.src = ""; },
    requestVideoFrameCallback: frames ? (fn: VideoFrameRequestCallback) => { frame = fn; return 1; } : undefined,
    cancelVideoFrameCallback(id: number) { assert.equal(id, 1); frame = undefined; },
  });
  Object.defineProperty(video, "currentTime", {
    get: () => time, set: (target: number) => { time = target; seeks.push(target); video.seeking = true; },
  });
  const sync = startVideoSync(video as unknown as HTMLVideoElement, "sample", {
    audio: () => { reads++; return Object.freeze({ ...audio }); },
    onVisible: value => visible.push(value), onFailed: code => errors.push(code), onHealthy: () => healthy++,
  });
  t.after(() => { sync.dispose(); Reflect.deleteProperty(globalThis, "window"); });
  return {
    audio, video, visible, errors, seeks, sync, frame: () => frame, reads: () => reads, healthy: () => healthy,
    step(seconds: number, videoTime = seconds) { audio.currentTime = seconds; time = videoTime; t.mock.timers.tick(250); },
    seeked() { video.seeking = false; video.dispatchEvent(new Event("seeked")); },
  };
}

test("video tracks audio rate and drift, recovers from stalls and reports stable playback once", t => {
  const { video, audio, step, healthy, seeks, visible } = setup(t);
  assert.equal(video.muted, true);
  assert.equal(video.src, "sample");
  audio.playbackRate = 1.5;
  step(.375, .2);
  assert.ok(video.playbackRate > 1.5);
  step(.75, .9);
  assert.ok(video.playbackRate < 1.5);
  step(1.125, 1.1);
  assert.equal(video.playbackRate, 1.5);
  assert.deepEqual(seeks, []);
  t.mock.timers.tick(500);
  assert.equal(video.paused, true);
  for (let i = 4; i <= 90; i++) step(i * .375);
  assert.equal(video.paused, false);
  assert.equal(healthy(), 1);
  assert.deepEqual(visible, [true]);
});

test("unbuffered seeks are throttled, dragging lands on the latest paused position and the last frame holds", t => {
  const { audio, video, seeks, sync, seeked, errors, visible } = setup(t);
  audio.currentTime = 25;
  sync.check();
  assert.deepEqual(seeks, [25]);
  audio.paused = true;
  audio.currentTime = 40;
  sync.check();
  audio.currentTime = 50;
  sync.check();
  assert.equal(video.paused, true);
  t.mock.timers.tick(1500);
  assert.deepEqual(seeks, [25]);
  assert.deepEqual(visible, [true, false]);
  seeked();
  assert.deepEqual(seeks, [25, 50]);
  seeked();
  assert.deepEqual(visible, [true, false, true]);
  audio.paused = false;
  video.readyState = 1;
  for (let i = 1; i <= 6; i++) {
    audio.currentTime = 50 + i * .25;
    t.mock.timers.tick(250);
  }
  assert.deepEqual(seeks, [25, 50]);
  audio.currentTime = 125;
  sync.check();
  seeked();
  assert.equal(video.paused, true);
  assert.equal(seeks.at(-1), 119.99);
  assert.deepEqual(errors, []);
});

test("only aligned frames reveal video, failure is reported once and never changes audio", async t => {
  const { audio, video, frame, visible, errors, sync } = setup(t, true);
  frame()!(0, { mediaTime: 1 } as VideoFrameCallbackMetadata);
  assert.deepEqual(visible, []);
  frame()!(0, { mediaTime: 0 } as VideoFrameCallbackMetadata);
  assert.deepEqual(visible, [true]);
  audio.paused = true;
  sync.check();
  audio.paused = false;
  const original = { ...audio };
  video.play = async () => { video.error = { code: 3 }; throw new Error("decode failed"); };
  sync.check();
  await Promise.resolve();
  video.dispatchEvent(new Event("error"));
  video.dispatchEvent(new Event("error"));
  sync.check();
  assert.deepEqual(visible, [true, false]);
  assert.deepEqual(errors, [3]);
  assert.deepEqual(audio, original);
});

test("展开歌词时暂停视频，恢复时保留已对齐的暂停帧或追到最新声音位置", t => {
  const { video, audio, sync, frame, visible, seeks, reads } = setup(t, true);
  frame()!(0, { mediaTime: 0 } as VideoFrameCallbackMetadata);
  audio.paused = true;
  sync.suspend(true);
  const before = reads();
  assert.equal(video.paused, true);
  t.mock.timers.tick(2500);
  sync.check();
  assert.equal(reads(), before);
  sync.suspend(false);
  assert.deepEqual(visible, [true]);
  sync.suspend(true);
  audio.paused = false;
  audio.currentTime = 8;
  sync.suspend(false);
  assert.deepEqual(visible, [true, false]);
  assert.deepEqual(seeks, [8]);
  assert.equal(video.paused, false);
  assert.equal(video.load.mock.callCount(), 1);
});

test("dispose releases source, timer, events and even an already queued frame", t => {
  const { video, frame, sync, visible, errors, reads } = setup(t, true);
  const staleFrame = frame()!, before = reads();
  sync.dispose();
  assert.equal(video.paused, true);
  assert.equal(video.src, "");
  assert.equal(video.load.mock.callCount(), 2);
  assert.equal(frame(), undefined);
  staleFrame(0, { mediaTime: 0 } as VideoFrameCallbackMetadata);
  video.dispatchEvent(new Event("canplay"));
  video.error = { code: 2 };
  video.dispatchEvent(new Event("error"));
  t.mock.timers.tick(2000);
  sync.check(true);
  assert.equal(reads(), before);
  assert.deepEqual([visible, errors], [[], []]);
});
