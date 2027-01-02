import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, deferred, responses } from "./library-lists-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import { playbackFixture } from "./playback-ui-fixture.ts";
import { collection, collectionEntry, collectionPage, videoEntry } from "../helpers/collections.ts";
import { libraryQueueEntries } from "../../ui/features/playback/playback-queue-state.ts";
import { selectMiniPlayerSnapshot } from "../../ui/mini/mini-player-projection.ts";

async function setup(count = 12) {
  const h = await fixture({ playback: true }), data = collection(count), entry = collectionEntry(data);
  const entries = [entry, videoEntry({ ...data.snapshot.items[0], bvid: "BV9999999999", title: "独立视频" })];
  const pages = [1, 2].map(page => ({ page, cid: page * 11, part: `P${page}`, durationSeconds: 60 }));
  const reply = async (command: string, args: Record<string, unknown>): Promise<unknown> => {
    if (command === "list_favorites") return entries;
    if (["list_playlists", "list_unavailable_tracks"].includes(command)) return [];
    if (["list_disabled_pages", "get_cached_video_pages"].includes(command)) return {};
    if (command === "get_collection_page") return collectionPage(data);
    if (command === "update_collection_entry") return true;
    if (command === "get_video_pages") return pages;
    if (command === "prepare_audio") return { audioUrl: `http://127.0.0.1/audio/${args.bvId}-${args.cid}`, title: `音频${args.bvId}`, uploader: "真实作者", thumbnailUrl: "", durationSeconds: 60 };
    return responses()(command);
  };
  h.reply(reply); await h.library.loadLibrary();
  const audio = h.doc.querySelector<HTMLAudioElement>("audio")!;
  Object.defineProperties(audio, { currentSrc: { configurable: true, get: () => audio.src }, paused: { configurable: true, get: () => false }, ended: { configurable: true, get: () => true }, readyState: { configurable: true, value: 1 }, duration: { configurable: true, value: 60 } });
  const start = () => { h.core.playListItem("favorites", libraryQueueEntries(entries), 0); };
  const units = () => h.calls.filter(call => call.command === "prepare_audio").map(call => [call.args.bvId, call.args.cid]);
  return { ...h, data, entry, entries, pages, audio, start, units, baseReply: reply };
}

test("跳过本次合集直接进入下一父项，上一首仍返回实际成员", async t => {
  const h = await setup(3); t.after(h.dispose);
  h.start(); await h.microtasks();
  await h.fire(h.doc.querySelector("#skip-video-button")!, "click");
  assert.equal(h.core.getQueueSnapshot().currentIndex, 1);
  assert.equal(h.core.currentPlayableTrack()?.bvid, "BV9999999999");
  h.core.playPrevious(); await h.microtasks();
  assert.equal(h.core.currentPlayableTrack()?.bvid, h.data.snapshot.items[0].bvid);
  assert.equal(h.core.currentVideoPage()?.cid, 11);
});

test("合集切到下一个视频时当场通知换歌，取流没回来点喜欢也是这一首，记录、缓存、响度和歌词各归各的", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const data = collection(3), [first, second] = data.snapshot.items, gate = deferred();
  const cid = (bvid: unknown) => bvid === first.bvid ? 11 : 22;
  Object.defineProperties(h.audio, { currentSrc: { get: () => h.audio.src }, readyState: { get: () => 1 } });
  h.reply(async (command, args) => {
    if (command === "get_collection_page") return collectionPage(data);
    if (command === "update_collection_entry") return true;
    if (command === "get_video_pages") return [{ page: 1, cid: cid(args.bvId), part: "", durationSeconds: 100 }];
    if (command === "prepare_audio") {
      if (args.bvId === second.bvid) await gate.promise;
      return { audioUrl: `http://127.0.0.1/audio/${args.bvId}`, title: args.bvId === first.bvid ? "曲目1" : "曲目2", uploader: "作者", thumbnailUrl: "https://example.test/cover", durationSeconds: 100, audioId: 30280 };
    }
    if (command === "resolve_lyrics") return { status: "none", lyrics: null, offset_ms: 0 };
    return responses()(command);
  });
  const seen: string[] = [], state = h.store.getState;
  h.window.addEventListener("bili-track-changed", event => { const { bvid, cid } = (event as CustomEvent).detail; seen.push(`歌词 ${bvid}:${cid}`); });
  h.window.addEventListener("bilibili-music-trackchange", event => { seen.push(`换歌 ${(event as CustomEvent).detail.bvid} 分P${state().playbackSession.currentPages.map(page => page.cid).join()}`); });
  h.store.actions.playbackDisplay.showImmersive(true);
  h.core.playListItem("favorites", libraryQueueEntries([collectionEntry(data)]), 0); await h.microtasks();
  const play = async () => { h.media.paused = false; for (const time of [1, 2, 31, 32]) { h.media.currentTime = time; await nextDomEventTurn(); await h.fire(h.audio, "timeupdate"); await h.advance(800); } };
  await play();
  seen.length = 0;
  await nextDomEventTurn(); h.node("next-button").click();
  assert.deepEqual(seen, ["歌词 :0", `换歌 ${second.bvid} 分P`], "先撤上一首的歌词，再带着新视频通知一次，不带上一个视频的分 P");
  await h.microtasks();
  assert.equal(h.node("title").textContent, "曲目2");
  assert.equal(h.node("immersive-title").textContent, "曲目2");
  assert.equal(state().playbackDisplay.track?.title, "曲目2");
  await h.fire(h.node("immersive-favorite-button"), "click");
  assert.deepEqual(h.calls.filter(call => call.command === "toggle_favorite").map(call => (call.args.track as { bvid: string }).bvid), [second.bvid]);
  await h.fire(h.audio, "timeupdate");
  gate.resolve(null); await h.microtasks(); h.media.currentTime = 0;
  await play();
  assert.deepEqual(seen, ["歌词 :0", `换歌 ${second.bvid} 分P`, `换歌 ${second.bvid} 分P22`, `歌词 ${second.bvid}:22`]);
  const sent = (command: string, pick: (args: Record<string, unknown>) => unknown) => h.calls.filter(call => call.command === command).map(call => pick(call.args));
  assert.deepEqual(sent("record_play", args => [(args.track as { bvid: string }).bvid, args.lastCid]), [[first.bvid, 11], [second.bvid, 22]]);
  assert.deepEqual(sent("cache_track_audio", args => [args.bvid, args.cid]), [[first.bvid, 11], [second.bvid, 22]]);
  assert.deepEqual(sent("resolve_lyrics", args => [args.bvid, args.cid]), [[first.bvid, 11], [second.bvid, 22]]);
  assert.deepEqual(sent("get_track_loudness", args => args.key), [`${first.bvid}:11`, `${second.bvid}:22`]);
});

test("collection controller shares one quota across member pages and displays the real audio", async () => {
  const h = await setup();
  try {
    h.window.localStorage.setItem("bilibili-music.shuffle-collection-order", "sequential");
    h.window.localStorage.setItem("bilibili-music.shuffle-collection-limit", "3");
    h.store.actions.playbackQueue.changeShuffle(true, () => 0); h.start(); await h.microtasks();
    await h.fire(h.audio, "ended"); await h.fire(h.audio, "ended");
    assert.deepEqual(h.units(), [[h.data.snapshot.items[0].bvid, 11], [h.data.snapshot.items[0].bvid, 22], [h.data.snapshot.items[1].bvid, 11]]);
    assert.equal(h.core.currentPlayableTrack()?.bvid, h.data.snapshot.items[1].bvid);
    assert.equal(h.core.currentVideoPage()?.cid, 11);
    assert.equal(h.doc.querySelector("#title")?.textContent, "P1");
    assert.equal(h.store.getState().playbackQueue.queue[0].collection?.playedCount, 2);
    await h.fire(h.audio, "ended");
    assert.equal(h.core.currentPlayableTrack()?.bvid, "BV9999999999");
    assert.equal(h.store.getState().playbackQueue.queue[0].collection?.playedCount, 3);
    assert.equal(h.calls.filter(call => call.command === "get_collection_page").length, 1);
  } finally { h.dispose(); }
});

test("library collection single click selects and plays immediately and highlights the parent rather than its standalone member", async () => {
  const h = await setup(3);
  try {
    const entries = [h.entry, videoEntry(h.data.snapshot.items[0])];
    h.reply(async (command, args) => command === "list_favorites" ? entries : h.baseReply(command, args));
    await h.library.loadLibrary();
    const list = h.nodes.favoritesList;
    await h.fire(list.children[0].querySelector("button.track")!, "click", { detail: 1 });
    assert.equal(list.children[0].classList.contains("is-selected"), true);
    assert.equal(list.children[0].querySelector(".track-select-indicator"), null);
    assert.equal(h.doc.querySelector(".track-batch-bar"), null);
    assert.equal(h.units().length, 1);
    assert.equal(h.store.getState().playbackQueue.queue.length, 2);
    assert.ok(h.store.getState().playbackQueue.queue[0].collection);
    assert.equal(list.children[0].querySelector("button.track")?.getAttribute("aria-current"), "true");
    assert.notEqual(list.children[1].querySelector("button.track")?.getAttribute("aria-current"), "true");
    await h.fire(list.children[0].querySelector("button.track")!, "click", { detail: 2 });
    await h.fire(list.children[0], "dblclick", { detail: 2 });
    assert.equal(h.units().length, 1);
    const mini = selectMiniPlayerSnapshot(h.store.getState());
    assert.equal(mini.title, "P1");
    assert.equal(mini.isFavorited, true);
  } finally { h.dispose(); }
});

test("library collection badge opens without changing the queue", async () => {
  const h = await setup(3);
  try {
    const row = h.nodes.favoritesList.children[0];
    await h.fire(row.querySelector(".page-count-badge")!, "click", { detail: 1 });
    assert.equal(h.store.getState().collection.active, true);
    assert.equal(h.units().length, 0);
    assert.equal(h.store.getState().playbackQueue.queue.length, 0);
  } finally { h.dispose(); }
});

test("playlist keyboard activation includes collection parents and displays actual audio", async () => {
  const h = await setup(3);
  try {
    h.reply(async (command, args) => command === "list_playlists" ? [{ id: "a", name: "混排", createdAt: "1", items: h.entries }] : h.baseReply(command, args));
    await h.library.loadLibrary();
    await h.fire(h.nodes.playlistTracks.children[0].querySelector("button.track")!, "click", { detail: 0 });
    assert.equal(h.store.getState().playbackQueue.queueSource, "playlist");
    assert.equal(h.store.getState().playbackQueue.queue.length, 2);
    assert.equal(h.core.currentPlayableTrack()?.bvid, h.data.snapshot.items[0].bvid);
    assert.equal(h.nodes.playlistTracks.children[0].querySelector("button.track")?.getAttribute("aria-current"), "true");
  } finally { h.dispose(); }
});

test("collection previous returns to the actual member and CID without refreshing or charging again", async () => {
  const h = await setup();
  try {
    h.start(); await h.microtasks();
    await h.fire(h.audio, "ended"); await h.fire(h.audio, "ended");
    assert.equal(h.core.currentPlayableTrack()?.bvid, h.data.snapshot.items[1].bvid);
    h.core.playPrevious(); await h.microtasks();
    assert.equal(h.core.currentPlayableTrack()?.bvid, h.data.snapshot.items[0].bvid);
    assert.equal(h.core.currentVideoPage()?.cid, 22);
    const count = h.store.getState().playbackQueue.queue[0].collection?.playedCount;
    await h.fire(h.audio, "ended");
    assert.equal(h.store.getState().playbackQueue.queue[0].collection?.playedCount, count);
    assert.equal(h.calls.filter(call => call.command === "get_collection_page").length, 1);
  } finally { h.dispose(); }
});

test("collection refresh failure plays the dated snapshot and a later view refresh cannot reorder playback", async () => {
  const h = await setup(4);
  try {
    h.reply(async (command, args) => { if (command === "get_collection_page") throw Error("HTTP 412"); return h.baseReply(command, args); });
    h.start(); await h.microtasks();
    assert.equal(h.units()[0][0], h.data.snapshot.items[0].bvid);
    assert.equal(h.store.getState().playbackQueue.queue[0].collection?.data.snapshot.fetchedAt, h.data.snapshot.fetchedAt);
    assert.match(h.store.getState().playbackMessages.notice.text, /来源无法校验/);
    const frozen = h.store.getState().playbackQueue.queue[0].collection;
    const fresh = { ...h.data, snapshot: { fetchedAt: "1800000000000", items: [...h.data.snapshot.items].reverse() } };
    h.reply(async (command, args) => command === "get_collection_page" ? collectionPage(fresh) : h.baseReply(command, args));
    h.store.actions.collection.open({ kind: "collection", bvid: h.data.anchorBvid, id: h.data.collectionId }, h.data.title, h.data.videoCount, "favorites", 0, h.data, { entryId: h.entry.entryId, playlistId: null });
    await h.microtasks();
    assert.equal(h.store.getState().collection.fullSnapshot?.snapshot.fetchedAt, "1800000000000");
    assert.equal(h.store.getState().playbackQueue.queue[0].collection, frozen);
    await h.fire(h.audio, "ended"); await h.fire(h.audio, "ended");
    assert.equal(h.core.currentPlayableTrack()?.bvid, h.data.snapshot.items[1].bvid);
  } finally { h.dispose(); }
});

test("cancelled and late collection preparations consume no quota and cannot change the new audio", async () => {
  for (const outcome of ["success", "failure"]) {
    const h = await setup(), gate = deferred();
    try {
      let first = true;
      h.reply(async (command, args) => { if (command === "prepare_audio" && first) { first = false; return gate.promise; } return h.baseReply(command, args); });
      h.start(); await h.microtasks();
      h.core.playNext(); await h.microtasks();
      const current = h.core.currentPlayableTrack()?.bvid;
      if (outcome === "success") gate.resolve({ audioUrl: "http://127.0.0.1/audio/late", title: "迟到", uploader: "", thumbnailUrl: "", durationSeconds: 60 });
      else gate.reject(Error("late failure"));
      await h.microtasks();
      assert.equal(h.core.currentPlayableTrack()?.bvid, current);
      assert.equal(h.store.getState().playbackQueue.queue[0].collection?.playedCount, 0);
      assert.equal(h.store.getState().playbackRequest.consecutiveResolveFailures, 0);
      assert.equal(h.store.getState().playbackQueue.history.length, 0);
      assert.notEqual(h.audio.src, "http://127.0.0.1/audio/late");
    } finally { h.dispose(); }
  }
});

test("view and playback share one collection refresh and a cancelled late list cannot replace the new queue", async () => {
  const h = await setup(3), gate = deferred();
  try {
    h.reply(async (command, args) => command === "get_collection_page" ? gate.promise : h.baseReply(command, args));
    h.store.actions.collection.open({ kind: "collection", bvid: h.data.anchorBvid, id: h.data.collectionId }, h.data.title, h.data.videoCount, "favorites", 0, h.data, { entryId: h.entry.entryId, playlistId: null });
    h.start(); await h.microtasks();
    assert.equal(h.calls.filter(call => call.command === "get_collection_page").length, 1);
    h.core.playListItem("favorites", libraryQueueEntries(h.entries), 1); await h.microtasks();
    const queue = h.store.getState().playbackQueue.queue;
    gate.resolve(collectionPage(h.data)); await h.microtasks();
    assert.equal(h.store.getState().playbackQueue.queue, queue);
    assert.equal(h.core.currentPlayableTrack()?.bvid, "BV9999999999");
    assert.deepEqual(h.units().map(unit => unit[0]), ["BV9999999999"]);
    assert.equal(h.store.getState().playbackQueue.queue[0].collection?.playedCount, 0);
  } finally { h.dispose(); }
});

test("five real failed collection audio units consume five slots and apply the existing brake", async () => {
  const h = await setup();
  try {
    h.reply(async (command, args) => { if (command === "prepare_audio") throw Error("fixture resolution failed"); return h.baseReply(command, args); });
    h.start(); await h.microtasks();
    assert.equal(h.units().length, 5);
    assert.equal(h.store.getState().playbackQueue.queue[0].collection?.playedCount, 5);
    assert.equal(h.store.getState().playbackRequest.consecutiveResolveFailures, 5);
    assert.match(h.doc.querySelector("#status")?.textContent ?? "", /多首无法播放，已停止/);
    assert.equal(h.store.getState().playbackQueue.history.length, 0);
    // 说不清原因的失败不影响首页推荐，视频自身的问题才算。
    assert.equal(h.store.getState().home.unplayable.size, 0);
    h.reply(async (command, args) => { if (command === "prepare_audio") throw Error("Bilibili view failed with code 62002: 稿件不可见"); return h.baseReply(command, args); });
    h.start(); await h.microtasks();
    assert.ok(h.store.getState().home.unplayable.size > 0);
  } finally { h.dispose(); }
});

test("暂停移出后曾播放的合集用本地快照开启新一轮，同一成员可跨重启待恢复", async () => {
  const before = await setup(4);
  let saved: CommandContract.PlaybackState | undefined;
  let expectedMember = "";
  try {
    const queue = before.store.actions.playbackQueue;
    const [group, video] = libraryQueueEntries(before.entries);
    queue.replaceQueue([video, group], "favorites");
    queue.selectIndex(1, false, null);
    queue.freezeCollection(before.data, "sequential", () => 0);
    queue.settleCollectionUnit(11);
    queue.advanceCollection([], new Map(), () => 0, { order: "sequential", limit: 0 }, 11, false);
    assert.equal(queue.activeTrack()?.bvid, before.data.snapshot.items[1].bvid);
    queue.selectIndex(0, false, null);
    Object.defineProperty(before.audio, "paused", { configurable: true, value: true });
    before.core.removeQueueEntry(0); await before.microtasks();
    expectedMember = before.data.snapshot.items[0].bvid;
    const frozen = before.store.getState().playbackQueue.queue[0].collection;
    assert.equal(queue.activeTrack()?.bvid, expectedMember);
    assert.deepEqual(frozen?.remaining, [3, 2, 1]);
    assert.equal(frozen?.playedCount, 0);
    assert.deepEqual(frozen?.chargedUnits, []);
    assert.equal(before.store.getState().playbackSession.pendingResume?.positionSeconds, 0);
    assert.deepEqual(before.units(), []);
    saved = before.calls.find(call => call.command === "save_playback_state")?.args.state as CommandContract.PlaybackState;
    assert.equal(saved.version, 2);
    await before.core.resumePendingPlayback(); await before.microtasks();
    assert.equal(before.units()[0][0], expectedMember);
    assert.equal(before.calls.filter(call => call.command === "get_collection_page").length, 0);
  } finally { before.dispose(); }

  const restarted = await setup(4);
  try {
    restarted.reply(async (command, args) => command === "get_playback_state" ? saved : restarted.baseReply(command, args));
    await restarted.core.restorePlaybackState();
    assert.equal(restarted.core.currentPlayableTrack()?.bvid, expectedMember);
    await restarted.core.resumePendingPlayback();
    assert.equal(restarted.units()[0][0], expectedMember);
    assert.equal(restarted.store.getState().playbackQueue.queue[0].collection?.playedCount, 0);
    assert.equal(restarted.calls.filter(call => call.command === "get_collection_page").length, 0);
  } finally { restarted.dispose(); }
});

test("collection resume restores the frozen member page and round at zero without a fresh list request", async () => {
  const first = await setup(4);
  let saved: CommandContract.PlaybackState | undefined;
  try {
    first.start(); await first.microtasks();
    await first.fire(first.audio, "ended"); await first.fire(first.audio, "ended");
    first.audio.currentTime = 17; first.core.savePlaybackState(); await first.microtasks();
    saved = first.calls.filter(call => call.command === "save_playback_state").at(-1)?.args.state as CommandContract.PlaybackState;
    assert.equal(saved.version, 2);
    assert.equal(saved.positionSeconds, 0);
    saved = { ...saved, positionSeconds: 17 };
  } finally { first.dispose(); }
  const h = await setup(4);
  try {
    h.reply(async (command, args) => command === "get_playback_state" ? saved : h.baseReply(command, args));
    await h.core.restorePlaybackState();
    assert.equal(h.core.currentPlayableTrack()?.bvid, h.data.snapshot.items[1].bvid);
    await h.core.resumePendingPlayback(); await h.microtasks();
    assert.equal(h.core.currentPlayableTrack()?.bvid, h.data.snapshot.items[1].bvid);
    assert.equal(h.core.currentVideoPage()?.cid, 11);
    assert.equal(h.audio.currentTime, 0);
    assert.equal(h.store.getState().playbackQueue.queue[0].collection?.playedCount, 2);
    assert.equal(h.calls.filter(call => call.command === "get_collection_page").length, 0);
  } finally { h.dispose(); }
});

test("合集某页加载失败后点重试，新加载的歌接进正在播放的队列", async () => {
  const h = await setup(), all = collection(40);
  const page = (n: number) => ({ items: all.snapshot.items.slice((n - 1) * 20, n * 20).map(item => ({ ...item, playCount: null, pubdate: null })), total: 40, hasMore: n < 2, snapshot: null });
  let failing = true;
  try {
    h.reply(async (command, args) => {
      if (command !== "get_collection_page") return h.baseReply(command, args);
      if (args.page === 2 && failing) throw Error("offline");
      return page(Number(args.page));
    });
    h.store.actions.collection.open({ kind: "collection", bvid: all.anchorBvid, id: 31 }, "测试合集", 40, "search", 0); await h.microtasks();
    const view = h.doc.querySelector("#view-collection")!, button = (name: string) => [...view.querySelectorAll("button")].find(node => (node.textContent?.trim() || node.ariaLabel) === name)!;
    await h.fire(button("播放"), "click"); await h.microtasks();
    const queue = () => h.store.getState().playbackQueue.queue.length;
    assert.equal(queue(), 20);
    await h.fire(view.querySelector("#collection-results")!, "scroll"); await h.microtasks();
    assert.match(h.store.getState().collection.error, /加载失败/); assert.equal(queue(), 20);
    failing = false;
    await h.fire(button("重试"), "click"); await h.microtasks();
    assert.equal(h.store.getState().collection.items.length, 40);
    assert.equal(queue(), 40);
    assert.equal(h.core.currentPlayableTrack()?.bvid, all.snapshot.items[0].bvid, "正在播放的歌不变");
  } finally { h.dispose(); }
});
