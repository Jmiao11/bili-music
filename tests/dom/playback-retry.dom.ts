import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { deferred, fixture, track } from "./library-lists-fixture.ts";

const tracks = Array.from({ length: 7 }, (_, index) => track(index + 1));
const page = { page: 1, cid: 11, part: "P1", durationSeconds: 7200 };
const offline = "Bilibili view request failed: connection closed";

async function harness(t: TestContext) {
  const h = await fixture({ playback: true });
  t.after(h.dispose);
  const audio = h.doc.querySelector<HTMLAudioElement>("audio")!;
  // currentSrc 在移除 src 后保留旧值，与 HTML 规范一致。
  const media = { position: 0, paused: true, error: null as { code: number } | null, currentSrc: "" };
  const prepare = { error: null as string | null, audioId: 30280 };
  let play = async (): Promise<void> => {};
  Object.defineProperties(audio, {
    currentSrc: { get: () => media.currentSrc },
    currentTime: { get: () => media.position, set: (value: number) => { media.position = value; } },
    readyState: { value: 1 }, duration: { value: 7200 },
    paused: { get: () => media.paused }, error: { get: () => media.error }, ended: { value: false },
    load: { value: () => { media.position = 0; media.paused = true; media.error = null; if (audio.src) media.currentSrc = audio.src; } },
    play: { value: () => { media.paused = false; audio.dispatchEvent(new h.window.Event("play")); return play(); } },
    pause: { value: () => { if (!media.paused) { media.paused = true; audio.dispatchEvent(new h.window.Event("pause")); } } },
  });
  let urls = 0;
  h.reply(async command => {
    if (command === "get_video_pages") return [page];
    if (command === "prepare_audio") {
      if (prepare.error) throw prepare.error;
      return { audioUrl: `http://127.0.0.1/audio/${++urls}`, audioId: prepare.audioId, isFallback: false, availableAudioIds: [30251, 30280], title: "曲目", uploader: "作者", thumbnailUrl: "", durationSeconds: 7200 };
    }
    return null;
  });
  const prepared = () => h.calls.filter(call => call.command === "prepare_audio").map(call => call.args);
  return {
    ...h, audio, media, prepare, prepared,
    onPlay: (next: () => Promise<void>) => { play = next; },
    notice: () => h.doc.querySelector("#playback-notice")!.textContent!,
    start: async (index = 0) => { h.core.playListItem("favorites", tracks, index); await h.microtasks(); await h.fire(audio, "playing"); },
    fail: async (code: number) => { media.error = { code }; await h.fire(audio, "error"); await h.microtasks(); },
    toggle: async () => { await h.fire(h.doc.querySelector("#play-pause-button")!, "click"); await h.microtasks(); },
  };
}

for (const entry of ["play button", "current list row"]) {
  test(`an interrupted song is resolved again at its position from the ${entry}`, async t => {
    const h = await harness(t);
    await h.start(); h.media.position = 95;
    h.prepare.error = offline;
    await h.fail(2);
    assert.equal(h.notice(), "音频源暂时连不上，播放已中断。");
    assert.equal(h.prepared().length, 2);
    h.prepare.error = null;
    if (entry === "play button") await h.toggle();
    else { h.core.playListItem("favorites", tracks, 0); await h.microtasks(); }
    assert.equal(h.prepared().length, 3);
    assert.equal(h.media.position, 95);
    assert.equal(h.media.paused, false);
    assert.equal(h.core.getSessionSnapshot().pendingResume, null);
    assert.equal(h.notice(), "");
  });
}

test("a source that cannot be loaded is skipped, and five in a row still stop with a way to retry", async t => {
  const h = await harness(t);
  h.onPlay(async () => { h.media.error = { code: 4 }; throw new DOMException("no source", "NotSupportedError"); });
  await h.start();
  for (let i = 0; i < 12; i++) await h.microtasks();
  assert.equal(h.prepared().length, 10);
  assert.equal(h.core.getQueueSnapshot().currentIndex, 4);
  assert.equal(h.notice(), "队列中多首无法播放，已停止。");
  h.onPlay(async () => {});
  h.core.playListItem("favorites", tracks, 4); await h.microtasks();
  assert.equal(h.prepared().length, 11);
  assert.equal(h.media.paused, false);
});

test("autoplay refusal keeps the loaded source ready instead of skipping it", async t => {
  const h = await harness(t);
  h.onPlay(async () => { h.media.paused = true; throw new DOMException("blocked", "NotAllowedError"); });
  await h.start();
  assert.equal(h.core.getQueueSnapshot().currentIndex, 0);
  assert.equal(h.store.getState().playbackMessages.status, "音频已就绪，点击播放。");
  assert.equal(h.prepared().length, 1);
});

for (const code of [3, 4]) {
  test(`a decode failure (code ${code}) while playing is reported and can be retried`, async t => {
    const h = await harness(t);
    await h.start(); h.media.position = 40;
    await h.fail(code);
    assert.match(h.notice(), /播放已中断。$/);
    await h.toggle();
    assert.equal(h.prepared().length, 2);
    assert.equal(h.media.position, 40);
  });
}

test("a network error before the first frame ends the load instead of waiting on play forever", async t => {
  const h = await harness(t);
  h.onPlay(() => new Promise(() => {}));
  h.core.playListItem("favorites", tracks, 0); await h.microtasks();
  h.onPlay(async () => {});
  await h.fail(2);
  assert.equal(h.core.getQueueSnapshot().currentIndex, 0);
  assert.equal(h.notice(), "音频源暂时连不上，已停在当前歌曲，点击播放重试。");
  await h.toggle();
  assert.equal(h.core.getQueueSnapshot().currentIndex, 0);
  assert.equal(h.store.getState().playbackMessages.status, "在线播放中。");
});

for (const [error, reason] of [
  [offline, "音频源暂时连不上"],
  ["Bilibili playurl returned HTTP 412 or restricted response", "B 站暂时限制了访问"],
  ["Bilibili view failed with code -352: 风控校验失败", "B 站暂时限制了访问"],
  ["yt-dlp failed with exit code Some(1): <urlopen error [Errno 11001] getaddrinfo failed>", "音频源暂时连不上"],
]) test(`an environment failure stops on the chosen song: ${error.slice(0, 48)}`, async t => {
  const h = await harness(t);
  h.prepare.error = error;
  await h.start(2);
  assert.equal(h.prepared().length, 1);
  assert.equal(h.core.getQueueSnapshot().currentIndex, 2);
  assert.equal(h.core.getRequestSnapshot().consecutiveResolveFailures, 0);
  assert.equal(h.notice(), `${reason}，已停在当前歌曲，点击播放重试。`);
  h.prepare.error = null;
  await h.toggle();
  assert.equal(h.core.getQueueSnapshot().currentIndex, 2);
  assert.equal(h.media.paused, false);
});

test("a source that loses its upstream before loading stops instead of being skipped", async t => {
  const h = await harness(t);
  h.onPlay(async () => { h.media.error = { code: 4 }; h.prepare.error = offline; throw new DOMException("no source", "NotSupportedError"); });
  await h.start(); await h.microtasks();
  assert.equal(h.prepared().length, 2);
  assert.equal(h.core.getQueueSnapshot().currentIndex, 0);
  assert.match(h.notice(), /^音频源暂时连不上，已停在当前歌曲/);
});

for (const outage of ["lasting", "brief"]) test(`a ${outage} outage on the first Hi-Res load is not a decode failure`, async t => {
  const h = await harness(t);
  h.prepare.audioId = 30251;
  h.onPlay(async () => {
    h.onPlay(async () => {});
    if (outage === "lasting") h.prepare.error = offline;
    h.media.error = { code: 4 }; h.audio.dispatchEvent(new h.window.Event("error"));
    throw new DOMException("no source", "NotSupportedError");
  });
  h.core.playListItem("favorites", tracks, 0); await h.microtasks(); await h.microtasks();
  if (outage === "lasting") {
    assert.match(h.notice(), /^音频源暂时连不上，已停在当前歌曲/);
    h.prepare.error = null;
    await h.toggle();
  }
  assert.equal(h.prepared().length, outage === "lasting" ? 3 : 2);
  assert.ok(h.prepared().every(args => !("allowHires" in args) && !("quality" in args)));
  assert.equal(h.core.getQueueSnapshot().currentIndex, 0);
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30251);
  assert.equal(h.media.paused, false);
});

test("a Hi-Res source that still cannot be loaded after a new request falls back to AAC", async t => {
  const h = await harness(t);
  h.prepare.audioId = 30251;
  h.onPlay(async () => {
    if (h.prepared().length === 2) { h.prepare.audioId = 30280; h.onPlay(async () => {}); }
    h.media.error = { code: 4 }; h.audio.dispatchEvent(new h.window.Event("error"));
    throw new DOMException("no source", "NotSupportedError");
  });
  h.core.playListItem("favorites", tracks, 0); await h.microtasks(); await h.microtasks();
  assert.deepEqual(h.prepared().map(args => args.allowHires), [undefined, undefined, false]);
  assert.equal(h.core.getQueueSnapshot().currentIndex, 0);
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30280);
  assert.match(h.notice(), /这首歌的 Hi-Res 音轨无法播放/);
});

test("解码降级后成功起播打断连续失败计数，同视频下一 P 失败仍能跳过", async t => {
  const h = await harness(t);
  const pages = tracks.map((_, i) => ({ ...page, page: i + 1, cid: i + 1 }));
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return pages;
    if (command !== "prepare_audio") return null;
    if (args.page !== 5 && args.page !== 7) throw Error("bad page");
    const audioId = args.page === 5 && args.allowHires !== false ? 30251 : 30280;
    return { ...tracks[0], audioId, audioUrl: `http://127.0.0.1/audio/${h.prepared().length}` };
  });
  h.onPlay(async () => {
    h.onPlay(async () => {});
    h.media.error = { code: 3 };
    h.audio.dispatchEvent(new h.window.Event("error"));
    throw Error("decode failed");
  });
  await h.start(); await h.microtasks();
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30280);
  assert.equal(h.media.paused, false);
  assert.equal(h.core.getRequestSnapshot().consecutiveResolveFailures, 0);
  assert.equal(h.store.getState().playbackMessages.status, "在线播放中。");
  h.core.advancePageWithinCurrentBv({ automatic: true }); await h.microtasks();
  assert.deepEqual(h.prepared().map(args => args.page), [1, 2, 3, 4, 5, 5, 6, 7]);
});

test("断网后在分 P 弹窗重选当前页，播放键仍能重试", async t => {
  const h = await harness(t);
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return [page, { ...page, page: 2, cid: 22, part: "P2" }];
    if (command !== "prepare_audio") return null;
    if (h.prepared().length === 2) throw offline;
    return { ...tracks[0], audioUrl: `http://127.0.0.1/audio/${args.cid}` };
  });
  await h.start();
  await h.fire(h.doc.querySelector("#next-button")!, "click");
  assert.equal(h.core.getSessionSnapshot().pendingResume?.cid, 22);
  await h.fire(h.doc.querySelector("#player-pages-button")!, "click"); h.raf();
  await h.fire(h.doc.querySelector(".pages-row.is-current button")!, "click");
  await h.toggle();
  assert.deepEqual(h.prepared().map(args => args.cid), [11, 22, 22]);
  assert.equal(h.media.paused, false);
});

test("reopening offline keeps the selected page at zero and never skips ahead", async t => {
  const h = await harness(t);
  h.reply(async command => {
    if (command === "get_playback_state") return { version: 1, queue: tracks, currentIndex: 2, page: 1, cid: 11, positionSeconds: 57, savedAt: 0 };
    if (command === "prepare_audio") throw offline;
    if (command === "get_video_pages") throw offline;
    return null;
  });
  await h.core.restorePlaybackState();
  await h.toggle();
  assert.equal(h.prepared().length, 1);
  assert.equal(h.core.getQueueSnapshot().currentIndex, 2);
  const resume = h.core.getSessionSnapshot().pendingResume!;
  assert.deepEqual([resume.positionSeconds, resume.page, resume.cid], [0, 1, 11]);
  assert.equal(h.notice(), "音频源暂时连不上，已停在当前歌曲，点击播放重试。");
  h.core.savePlaybackStateOnUnload(); await h.microtasks();
  const saved = h.calls.filter(call => call.command === "save_playback_state").at(-1)!.args.state as CommandContract.PlaybackState;
  assert.deepEqual([saved.currentIndex, saved.positionSeconds], [2, 0]);
  await h.toggle();
  assert.equal(h.prepared().length, 2);
});

test("a restored song that is really gone still follows the existing skip", async t => {
  const h = await harness(t);
  h.store.actions.playbackQueue.replaceQueue(tracks); h.store.actions.playbackQueue.selectIndex(0, false, null);
  h.store.actions.playbackSession.setPendingResume({ positionSeconds: 57, page: 1, cid: 11 });
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return [page];
    if (command === "prepare_audio" && args.bvId === tracks[0].bvid) throw "Bilibili view failed with code -404: 啥都木有";
    if (command === "prepare_audio") return { audioUrl: "http://127.0.0.1/audio/next", title: "曲目", uploader: "作者", thumbnailUrl: "", durationSeconds: 7200 };
    return null;
  });
  await h.toggle(); await h.microtasks();
  assert.equal(h.core.getQueueSnapshot().currentIndex, 1);
  assert.equal(h.core.getSessionSnapshot().pendingResume, null);
});

test("a second outage while recovery is buffering ends the recovery and can be retried", async t => {
  const h = await harness(t);
  await h.start(); h.media.position = 95;
  h.onPlay(() => new Promise(() => {}));
  await h.fail(2);
  assert.equal(h.prepared().length, 2);
  await h.fail(2);
  assert.equal(h.notice(), "音频源暂时连不上，播放已中断。");
  h.onPlay(async () => {});
  await h.toggle();
  assert.equal(h.prepared().length, 3);
  assert.equal(h.media.position, 95);
});

test("recovery attempts are returned after thirty seconds of steady playback", async t => {
  const h = await harness(t);
  let played = 0;
  Object.defineProperty(h.audio, "played", { value: { length: 1, start: () => 0, end: () => played } });
  await h.start();
  for (let round = 0; round < 3; round++) {
    played = 0;
    await h.fail(2);
    assert.equal(h.prepared().length, round + 2);
    await h.fire(h.audio, "timeupdate");
    assert.equal(h.core.getSessionSnapshot().recoveryAttempts, 1);
    await h.advance(30_000);
    played = 30;
    await h.fire(h.audio, "timeupdate");
    assert.equal(h.core.getSessionSnapshot().recoveryAttempts, 0);
  }
});

test("暂停和拖动不归还断流恢复次数", async t => {
  const h = await harness(t);
  await h.start();
  await h.fail(2); await h.fail(2);
  h.audio.pause(); await h.advance(90_000);
  await h.audio.play(); h.media.position = 120;
  await h.fire(h.audio, "timeupdate");
  assert.equal(h.core.getSessionSnapshot().recoveryAttempts, 2);
  await h.fail(2);
  assert.equal(h.prepared().length, 3);
  assert.equal(h.core.getSessionSnapshot().pendingResume?.positionSeconds, 120);
});

test("recovering a Hi-Res song after logout no longer asks for the account-only track", async t => {
  const h = await harness(t);
  h.prepare.audioId = 30251;
  await h.start(); h.media.position = 20;
  h.prepare.audioId = 30280;
  await h.fail(2);
  assert.equal(h.prepared().length, 2);
  assert.equal("audioId" in h.prepared()[1], false);
  assert.equal(h.media.position, 20);
});

test("removing the paused current song leaves the play button working for its successor", async t => {
  const h = await harness(t);
  await h.start(); h.audio.pause();
  h.core.removeQueueEntry(0);
  assert.equal(h.audio.src, ""); assert.notEqual(h.media.currentSrc, "");
  await h.toggle();
  assert.equal(h.prepared().at(-1)!.bvId, tracks[1].bvid);
  assert.equal(h.media.paused, false);
});

test("after an interruption the capsule offers to continue and the queue drawer row retries", async t => {
  const h = await harness(t);
  h.initializeDiscoveryHeader();
  // 夹具不运行 startAppearance，播放键的处理函数在这里接上。
  h.installPlaybackCallbacks({ toggle: () => { void h.core.resumePendingPlayback(); } });
  await h.start(); h.media.position = 30;
  h.prepare.error = offline;
  await h.fail(2);
  assert.equal(h.store.getState().header.pill?.text, "点击继续播放");
  h.prepare.error = null;
  await h.fire(h.doc.querySelector("#queue-position")!, "click"); await h.microtasks();
  await h.fire(h.doc.querySelector("#queue-drawer .queue-parent.is-current button")!, "click"); await h.microtasks();
  assert.equal(h.prepared().length, 3);
  assert.equal(h.media.position, 30);
});

for (const error of [
  "Bilibili view returned HTTP 503 Service Unavailable",
  "Bilibili playurl returned HTTP 429 Too Many Requests",
  "invalid Bilibili view response: error decoding response body",
  "invalid Bilibili playurl response: EOF while parsing a value at line 1 column 0; content-encoding=<none>; first-bytes-hex=; first-text=",
  "Bilibili rejected the refreshed WBI signature: code -403: 签名失效; first error: code -403: wbi expired",
]) test(`audit: transient API failure preserves the selected track: ${error}`, async t => {
  const h = await harness(t);
  h.prepare.error = error;
  h.core.playListItem("favorites", tracks, 1);
  await h.microtasks();
  assert.equal(h.core.getQueueSnapshot().currentIndex, 1);
  assert.equal(h.core.getRequestSnapshot().consecutiveResolveFailures, 0);
});

test("audit: a transient view error during retry keeps the interrupted position", async t => {
  const h = await harness(t);
  await h.start();
  h.media.position = 95;
  h.prepare.error = offline;
  await h.fail(2);
  assert.equal(h.core.getSessionSnapshot().pendingResume?.positionSeconds, 95);
  h.prepare.error = "Bilibili view returned HTTP 503 Service Unavailable";
  await h.toggle();
  h.prepare.error = null;
  await h.toggle();
  assert.deepEqual([h.core.getQueueSnapshot().currentIndex, h.media.position], [0, 95]);
});

for (const number of [2, null]) test(`retry keeps an explicit CID without page lists, page=${number}`, async t => {
  const h = await harness(t);
  h.reply(async command => {
    if (command === "get_playback_state") return { version: 1, queue: tracks, currentIndex: 0, page: number, cid: 22, positionSeconds: 0, savedAt: 0 };
    if (command === "get_video_pages") throw offline;
    if (command === "get_cached_video_pages") return {};
    if (command === "prepare_audio") return { audioUrl: "http://127.0.0.1/audio/retry", title: "曲目", uploader: "作者", thumbnailUrl: "", durationSeconds: 7200 };
    return null;
  });
  await h.core.restorePlaybackState();
  await h.toggle();
  const { cid, page, cacheCid } = h.prepared()[0];
  assert.deepEqual([cid, page, cacheCid], [22, number ?? 1, 22]);
});

for (const [code, started] of [[2, true], [3, true], [3, false]] as const) test(`换源取流期间暂停后不自动续播（错误 ${code}，已出声=${started}）`, async t => {
  const h = await harness(t);
  if (code === 3) h.prepare.audioId = 30251;
  if (started) await h.start();
  else {
    h.onPlay(() => new Promise(() => {}));
    h.core.playListItem("favorites", tracks, 0); await h.microtasks();
    h.onPlay(async () => {});
  }
  h.media.position = 95;
  const recovery = deferred();
  h.reply(async command => {
    if (command !== "prepare_audio") return null;
    await recovery.promise;
    return { audioUrl: "http://127.0.0.1/audio/recovery", audioId: 30280 };
  });
  await h.fail(code);
  h.audio.pause();
  assert.equal(h.core.getSessionSnapshot().playbackIntended, false);
  recovery.resolve(null);
  await h.microtasks();
  assert.equal(h.media.position, 95);
  assert.equal(h.media.paused, true);
});

test("proxy read timeout reported by the media element retries at the interrupted position", async t => {
  const h = await harness(t);
  await h.start();
  h.media.position = 123;
  await h.fire(h.audio, "waiting");
  await h.advance(15_000);
  await h.fail(2);
  assert.equal(h.prepared().length, 2);
  assert.equal(h.media.position, 123);
  assert.equal(h.media.paused, false);
  assert.equal(h.search.getSearchSnapshot().playbackBusy, false);
});

function trackUpdates(h: Awaited<ReturnType<typeof harness>>) {
  const counts = { trackchange: 0, cover: 0, title: 0 };
  h.window.addEventListener("bilibili-music-trackchange", () => counts.trackchange++);
  const observer = new h.window.MutationObserver(records => {
    for (const record of records) {
      if (record.attributeName === "src") counts.cover++;
      if (record.attributeName === "title") counts.title++;
    }
  });
  for (const selector of ["#thumbnail", "#title"]) observer.observe(h.doc.querySelector(selector)!, { attributes: true });
  return counts;
}

for (const interrupted of [false, true]) test(`track updates on next, interrupted=${interrupted}`, async t => {
  const h = await harness(t);
  const songs = tracks.map((song, index) => ({ ...song, thumbnailUrl: `http://127.0.0.1/cover/${index}` }));
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return [page];
    if (command !== "prepare_audio") return null;
    if (interrupted && args.bvId === songs[1].bvid) throw offline;
    return { ...songs.find(s => s.bvid === args.bvId), audioUrl: `http://127.0.0.1/audio/${args.bvId}` };
  });
  h.core.playListItem("favorites", songs, 0);
  await h.microtasks();
  const counts = trackUpdates(h);
  h.core.playNext();
  await h.microtasks();
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(counts, { trackchange: interrupted ? 1 : 2, cover: 1, title: 1 });
});

test("audit: shuffle previous clears the interrupted page before playing its history", async t => {
  const h = await harness(t);
  h.window.localStorage.setItem("bilibili-music.shuffle-collection-limit", "all");
  h.reply(async command => {
    if (command === "get_video_pages") return [page, { ...page, cid: 22, page: 2, part: "P2" }];
    if (command === "prepare_audio") {
      if (h.prepare.error) throw h.prepare.error;
      return { audioUrl: `http://127.0.0.1/audio/${h.prepared().length}`, title: "曲目", uploader: "作者", thumbnailUrl: "", durationSeconds: 7200 };
    }
    return null;
  });
  await h.start();
  h.store.actions.playbackQueue.changeShuffle(true, () => 0);
  assert.equal(h.core.advancePageWithinCurrentBv(), true);
  await h.microtasks();
  await h.fire(h.audio, "playing");
  h.media.position = 95;
  h.prepare.error = offline;
  await h.fail(2);
  assert.equal(h.core.getSessionSnapshot().pendingResume?.cid, 22);
  h.prepare.error = null;
  const counts = trackUpdates(h);
  h.core.playPrevious();
  await h.microtasks();
  t.diagnostic(JSON.stringify(counts));
  // 先换成视频名，分 P 名一读到就换上，不等取流成功。
  assert.deepEqual(counts, { trackchange: 2, cover: 0, title: 2 });
  assert.equal(h.prepared().at(-1)!.cid, 11);
  assert.equal(h.media.paused, false);
  assert.equal(h.core.getSessionSnapshot().pendingResume, null);
});

test("audit: a challenged view must not mark songs unavailable", async t => {
  const h = await harness(t);
  h.prepare.error = "Bilibili view failed with code -403: 受限";
  h.core.playListItem("favorites", tracks, 0);
  await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "mark_track_unavailable").length, 0);
});

test("audit: going offline on next keeps bar actions on the song awaiting retry", async t => {
  const h = await harness(t);
  await h.start();
  h.prepare.error = offline;
  h.core.playNext();
  await h.microtasks();
  assert.equal(h.core.getQueueSnapshot().currentIndex, 1);
  assert.ok(h.core.getSessionSnapshot().pendingResume);
  assert.equal(h.store.getState().playbackDisplay.renderedTrack.actionTrack?.bvid, tracks[1].bvid);
});
