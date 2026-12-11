import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, track } from "./library-lists-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

const tracks = [track(1), track(2)];
const pages = [1, 2].map(page => ({ page, cid: page * 11, part: `P${page}`, durationSeconds: 100 }));
const points = pages.map(({ page, cid }) => ({ page, cid, positionSeconds: 30 + page * 5, durationSeconds: 100, updatedAt: 1 }));
const saved = { lastPage: 2, lastCid: 22, updatedAt: 1, pages: points };

async function harness(source = "guest", seekable = true) {
  const h = await fixture({ playback: true });
  const audio = h.doc.querySelector<HTMLAudioElement>("audio")!;
  let position = 0;
  let ended = false;
  Object.defineProperties(audio, {
    currentSrc: { get: () => audio.src },
    currentTime: { get: () => position, set: (value: number) => {
      if (value > 0 && !seekable) throw Error("unsupported seek");
      position = value;
    } },
    readyState: { value: 1 },
    seekable: { value: { length: 1, start: () => 0, end: () => 100 } },
    duration: { value: 100 },
    paused: { value: false },
    ended: { get: () => ended },
    load: { value: () => { position = 0; ended = false; } },
  });
  const restore = { version: 1, queue: tracks, currentIndex: 0, page: 1, cid: 11, positionSeconds: 57 };
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return pages;
    if (command === "get_playback_progress") return saved;
    if (command === "get_playback_state") return restore;
    if (command === "prepare_audio") return { audioUrl: `http://127.0.0.1/audio/${source}/${args.bvId}/${args.cid}`, title: tracks[0].title, uploader: "作者", thumbnailUrl: "", durationSeconds: 100 };
    return null;
  });
  const start = () => h.core.playListItem("favorites", tracks, 0);
  const prepared = () => h.calls.filter(call => call.command === "prepare_audio").map(call => [call.args.bvId, call.args.cid]);
  const writes = () => h.calls.filter(call => call.command === "update_playback_progress").map(call => call.args.change);
  return { ...h, audio, prepared, start, writes, end: async () => { ended = true; await h.fire(audio, "ended"); } };
}

for (const source of ["cache", "guest", "yt-dlp"]) {
  test(`video activation resumes the remembered P for the ${source} audio response`, async () => {
    const h = await harness(source);
    try {
      h.start(); await h.microtasks();
      assert.deepEqual(h.prepared(), [[tracks[0].bvid, 22]]);
      assert.equal(h.audio.currentTime, 40);
      const notice = h.doc.querySelector("#playback-notice")!;
      assert.match(notice.textContent!, /从 00:40 继续/);
      if (source === "cache") {
        await h.advance(4999);
        assert.equal(notice.querySelector("button")?.textContent, "从头播放");
        await nextDomEventTurn();
        await h.fire(notice.querySelector("button")!, "click");
        assert.equal(h.audio.currentTime, 0);
        assert.deepEqual(h.writes(), [{ kind: "restart", bvid: tracks[0].bvid, page: { page: 2, cid: 22 } }]);
      } else {
        await h.advance(5000);
        assert.equal(notice.querySelector("button"), null);
      }
    } finally { h.dispose(); }
  });
}

test("manual P selection and startup restore resume only their chosen part", async () => {
  const h = await harness();
  try {
    await h.core.restorePlaybackState();
    assert.equal(h.core.getSessionSnapshot().pendingResume?.positionSeconds, 57);
    await h.core.resumePendingPlayback();
    assert.deepEqual(h.prepared(), [[tracks[0].bvid, 11]]);
    assert.equal(h.audio.currentTime, 35);
    h.core.playCurrentVideoPage(pages[1]); await h.microtasks();
    assert.deepEqual(h.prepared(), [[tracks[0].bvid, 11], [tracks[0].bvid, 22]]);
    assert.equal(h.audio.currentTime, 40);
    assert.deepEqual(h.writes(), [{ kind: "checkpoint", bvid: tracks[0].bvid, page: { page: 1, cid: 11 }, positionSeconds: 35, durationSeconds: 100 }]);
  } finally { h.dispose(); }
});

test("ended advances at the existing queue boundary and the next BV resumes its last P", async () => {
  const h = await harness();
  try {
    h.start(); await h.microtasks();
    await h.end();
    assert.deepEqual(h.prepared(), [[tracks[0].bvid, 22], [tracks[1].bvid, 22]]);
    assert.equal(h.audio.currentTime, 40);
    assert.deepEqual(h.writes(), [{ kind: "complete", bvid: tracks[0].bvid, page: { page: 2, cid: 22 }, next: null }]);
  } finally { h.dispose(); }
});

test("rejected seek plays from zero once without showing a resume notice or resolving again", async () => {
  const h = await harness("yt-dlp", false);
  try {
    h.start(); await h.microtasks();
    assert.deepEqual(h.prepared(), [[tracks[0].bvid, 22]]);
    assert.equal(h.audio.currentTime, 0);
    assert.equal(h.doc.querySelector("#playback-notice button"), null);
    assert.equal(h.platform.filter(event => event.operation === "play").length, 1);
    assert.deepEqual(h.warnings.find(args => args[0] === "[playback-progress] seek skipped:"), ["[playback-progress] seek skipped:", "seek-rejected"]);
  } finally { h.dispose(); }
});
