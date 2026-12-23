import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calibrationOffsetMsForLine, createLyricClock, lyricDisplayTime, lyricRawTimeAt,
  normalizeTimeScale, seekTimeForLyricLine,
} from "../ui/features/immersive/lyric-clock.ts";

test("display and seek apply scale before offset, and calibration is their inverse", () => {
  for (const value of [undefined, null, 0, -1, Infinity, NaN]) assert.equal(normalizeTimeScale(value), 1);
  assert.equal(lyricDisplayTime(10, 1.25, -250), 12.25);
  assert.equal(lyricRawTimeAt(12.25, 1.25, -250), 10);
  assert.equal(seekTimeForLyricLine(10, 1.25, 250, 12), 12);
  assert.equal(seekTimeForLyricLine(0, 1, -500), 0);
  for (const duration of [0, -1, NaN, Infinity, undefined]) assert.equal(seekTimeForLyricLine(10, 1.25, 250, duration), 12.75);
  assert.deepEqual(calibrationOffsetMsForLine(12.2504, 10, 1.25), { offsetMs: -250, clamped: false });
  assert.deepEqual(calibrationOffsetMsForLine(0, 31), { offsetMs: -30000, clamped: true });
  assert.deepEqual(calibrationOffsetMsForLine(31, 1), { offsetMs: 30000, clamped: false });
  assert.deepEqual(calibrationOffsetMsForLine(5, 1, 2, -500, 500), { offsetMs: 500, clamped: true });
});

test("clock interpolates small drift but immediately follows seeks, pause and rate changes", () => {
  const clock = createLyricClock();
  const sync = (audioTime: number, nowMs: number, force = false) => clock.sync({ audioTime, nowMs, playing: true, force });
  assert.equal(sync(10, 0), 10);
  assert.equal(clock.now(250), 10.25);
  assert.equal(sync(10.26, 250), 10.25);
  assert.ok(Math.abs(sync(10.6, 500) - 10.535) < 1e-9);
  assert.ok(Math.abs(sync(10.685, 750) - 10.75) < 1e-9);
  assert.equal(sync(10.68, 760), 10.68);
  assert.equal(sync(11, 770), 11);
  assert.equal(sync(11.01, 800, true), 11.01);
  clock.sync({ audioTime: 12, nowMs: 1000, playing: false });
  assert.equal(clock.now(2000), 12);
  clock.sync({ audioTime: 12, nowMs: 2000, playing: true, playbackRate: 2 });
  assert.equal(clock.now(2250), 12.5);
  clock.reset();
  assert.equal(clock.now(3000), 0);
});

test("clock stops extrapolating when playback stalls without new media samples", () => {
  const clock = createLyricClock();
  clock.sync({ audioTime: 10, nowMs: 0, playing: true, playbackRate: 1.5 });
  assert.equal(clock.now(800), 11.2);
  assert.equal(clock.now(30_000), 11.5);
});

test("invalid media samples cannot poison subsequent frames", () => {
  const clock = createLyricClock();
  for (const playbackRate of [NaN, Infinity, 0, -2]) {
    assert.equal(clock.sync({ audioTime: NaN, nowMs: Infinity, playing: true, playbackRate }), 0);
    assert.equal(clock.now(1000), 1);
    assert.equal(clock.now(-1000), 0);
  }
});
