import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, track } from "./library-lists-fixture.ts";
import { deferred, fixture as player, seed } from "./tracks-fixture.ts";

const tracks = [track(1), track(2)];
const pages = [1, 2].map(page => ({ page, cid: page * 11, part: `P${page}`, durationSeconds: 100 }));

for (const action of ["下一首", "上一首", "列表"]) test(`待恢复时显示曲目时长，切歌不沿用，断网再打开播放页仍保留新时长：${action}`, async t => {
  const h = await player({ playback: true }); t.after(h.dispose);
  const next = deferred(), queue = [{ ...track(1), durationSeconds: 235 }, track(2), { ...track(3), durationSeconds: 235 }];
  const target = action === "列表" ? (await seed(h, "ranking", queue)).querySelector("button.track")!
    : h.doc.querySelector(action === "下一首" ? "#next-button" : "#previous-button")!;
  h.reply(async command => {
    if (command === "get_playback_state") return { version: 1, queue, currentIndex: 1, positionSeconds: 0 };
    if (command === "get_video_pages") return [];
    if (command === "prepare_audio") return next.promise;
    return null;
  });
  await h.core.restorePlaybackState();
  const slider = h.doc.querySelector<HTMLInputElement>("#progress-slider")!;
  assert.deepEqual([slider.value, slider.max], ["0", "60"]);
  await h.fire(target, "click");
  assert.equal(h.core.getQueueSnapshot().currentIndex, action === "下一首" ? 2 : 0);
  assert.equal(slider.max, "0");
  next.reject(Error("Bilibili view request failed: connection closed")); await h.microtasks();
  assert.equal(slider.max, "235");
  await h.fire(h.doc.querySelector("#open-immersive-cover-button")!, "click");
  assert.equal(slider.max, "235");
  assert.equal(h.doc.querySelector("#duration")?.textContent, "3:55");
  assert.equal(h.doc.querySelector<HTMLInputElement>("#immersive-progress-slider")?.max, "235");
});

test("恢复成功时以媒体的实际时长为准", async t => {
  const h = await player({ playback: true }); t.after(h.dispose);
  h.reply(async command => {
    if (command === "get_playback_state") return { version: 1, queue: tracks, currentIndex: 0, positionSeconds: 0 };
    if (command === "get_video_pages") return [];
    if (command === "prepare_audio") return { ...tracks[0], audioUrl: "http://127.0.0.1/audio/resume" };
    return null;
  });
  await h.core.restorePlaybackState();
  const audio = h.doc.querySelector("audio")!;
  const resuming = h.core.resumePendingPlayback(); await h.microtasks();
  Object.defineProperties(audio, { duration: { value: 55 }, readyState: { value: 1 } });
  await h.fire(audio, "loadedmetadata"); await resuming;
  assert.equal(h.core.getSessionSnapshot().pendingResume, null);
  assert.equal(h.doc.querySelector<HTMLInputElement>("#progress-slider")?.max, "55");
});

async function harness(source = "guest") {
  const h = await fixture({ playback: true });
  const audio = h.doc.querySelector<HTMLAudioElement>("audio")!;
  let position = 0;
  let ended = false;
  Object.defineProperties(audio, {
    currentSrc: { get: () => audio.src },
    currentTime: { get: () => position, set: (value: number) => {
      position = value;
    } },
    readyState: { value: 1 },
    seekable: { value: { length: 1, start: () => 0, end: () => 100 } },
    duration: { value: 100 },
    paused: { value: false },
    ended: { get: () => ended },
    load: { value: () => { position = 0; ended = false; } },
  });
  const restore = { version: 1, queue: tracks, currentIndex: 0, page: 2, cid: 22, positionSeconds: 57 };
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return pages;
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
  test(`startup restores the selected P at zero for ${source}, without per-video reads or writes`, async () => {
    const h = await harness(source);
    try {
      await h.core.restorePlaybackState();
      assert.equal(h.core.getSessionSnapshot().pendingResume?.positionSeconds, 0);
      await h.core.resumePendingPlayback();
      assert.deepEqual(h.prepared(), [[tracks[0].bvid, 22]]);
      assert.equal(h.audio.currentTime, 0);
      h.audio.currentTime = 41;
      await h.fire(h.audio, "pause");
      await h.end();
      assert.deepEqual(h.prepared(), [[tracks[0].bvid, 22], [tracks[1].bvid, 11]]);
      assert.equal(h.audio.currentTime, 0);
      assert.equal(h.calls.some(call => call.command === "get_playback_progress"), false);
      assert.deepEqual(h.writes(), []);
    } finally { h.dispose(); }
  });
}
