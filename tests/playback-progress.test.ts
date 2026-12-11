import assert from "node:assert/strict";
import { test } from "node:test";
import { createProgressRecorder, remembersProgress } from "../ui/features/playback/playback-policy.ts";
import { seekToRememberedProgress } from "../ui/platform/media-adapter.ts";

const bvid = "BV0000000001";
const page = { page: 1, cid: 11 };
const next = { page: 2, cid: 22 };
const sample = (position: number, duration = 400) => ({ position, duration, paused: false });

test("periodic checkpoints are at least ten seconds apart and require thirty seconds position", () => {
  const recorder = createProgressRecorder(bvid, page, next, 2, 0);
  assert.equal(recorder.sample(sample(29.9), "all", 10_000, "tick"), null);
  assert.equal(recorder.sample(sample(31), "all", 9_999, "tick"), null);
  assert.equal(recorder.sample(sample(32), "all", 10_000, "tick")?.kind, "checkpoint");
  assert.equal(recorder.sample(sample(33), "all", 11_000, "tick"), null);
  assert.equal(recorder.sample(sample(41), "all", 19_999, "tick"), null);
  assert.equal(recorder.sample(sample(42), "all", 20_000, "tick")?.kind, "checkpoint");
  assert.equal(recorder.sample(sample(43), "all", 20_500, "flush")?.kind, "checkpoint");
  assert.equal(recorder.sample(sample(43), "all", 20_501, "flush"), null);
});

test("completion detects 95 percent or under fifteen seconds, once per playback", () => {
  const recorder = createProgressRecorder(bvid, page, next, 2, 0);
  assert.equal(recorder.sample(sample(379.9), "all", 1, "flush")?.kind, "checkpoint");
  assert.deepEqual(recorder.sample(sample(380), "all", 2, "tick"), { kind: "complete", bvid, page, next });
  assert.equal(recorder.sample(sample(400), "all", 3, "ended"), null);
  const last = createProgressRecorder(bvid, next, null, 2, 0);
  assert.equal(last.sample(sample(185, 200), "all", 1, "flush")?.kind, "checkpoint");
  assert.deepEqual(last.sample(sample(185.1, 200), "all", 2, "flush"), { kind: "complete", bvid, page: next, next: null });
  const short = createProgressRecorder(bvid, page, null, 1, 0);
  assert.equal(short.sample(sample(7, 30), "all", 1, "ended")?.kind, "complete");
});

test("default, all and off apply the same eligibility rules to restore and checkpoint", () => {
  assert.equal(remembersProgress("long_or_multipart", 599, 1), false);
  assert.equal(remembersProgress("long_or_multipart", 600, 1), true);
  assert.equal(remembersProgress("long_or_multipart", 30, 2), true);
  assert.equal(remembersProgress("all", 31, 1), true);
  assert.equal(remembersProgress("off", 600, 2), false);
  const recorder = createProgressRecorder(bvid, page, null, 1, 0);
  assert.equal(recorder.sample(sample(40), "off", 15_000, "flush"), null);
  assert.equal(recorder.sample(sample(40), "long_or_multipart", 15_000, "flush"), null);
  assert.equal(recorder.sample(sample(40), "all", 15_000, "flush")?.kind, "checkpoint");
});

test("a remembered seek is cancellable and requires metadata and a seekable range", async () => {
  const media = Object.assign(new EventTarget(), {
    currentTime: 0, readyState: 0, seeking: false, seekable: { length: 0, start: () => 0, end: () => 200 },
  });
  let ownsAudio = true;
  let notify: (() => void) | undefined;
  const subscribe = (check: () => void) => { notify = check; return () => { notify = undefined; }; };
  const cancelled = seekToRememberedProgress(media, 40, () => ownsAudio, subscribe);
  ownsAudio = false;
  notify?.();
  assert.equal(await cancelled, "cancelled");
  assert.equal(media.currentTime, 0);
  ownsAudio = true;
  media.readyState = 1;
  assert.equal(await seekToRememberedProgress(media, 40, () => ownsAudio, subscribe, 0), "outside-seekable");
  media.seekable.length = 1;
  media.seeking = true;
  const pending = seekToRememberedProgress(media, 40, () => ownsAudio, subscribe);
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  media.seeking = false;
  media.dispatchEvent(new Event("seeked"));
  assert.equal(await pending, "success");
  assert.equal(media.currentTime, 40);
});
