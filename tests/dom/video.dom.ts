import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { playbackFixture, track } from "./playback-ui-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import { deferred, fixture, responses } from "./tracks-fixture.ts";

const songs = [track(1), track(2)];
const source = (name: string) => ({ videoUrl: `http://127.0.0.1/video/${name}`, qualityId: 80, muxed: false, qualities: [
  { id: 120, label: "4K", available: false, reason: "需要大会员" }, { id: 80, label: "1080P", available: true, reason: "" }, { id: 64, label: "720P", available: true, reason: "" }] });

/** 打开播放页，放第一首；声音还没有真正播出来。 */
async function player(t: TestContext, prepare: () => Promise<unknown>) {
  const h = await playbackFixture(); t.after(h.dispose);
  // jsdom 默认当作看不见的窗口。
  Object.defineProperty(h.doc, "hidden", { configurable: true, get: () => false });
  Object.defineProperty(h.audio, "currentSrc", { configurable: true, get: () => h.audio.src });
  h.reply(async command => command === "prepare_video" ? prepare() : command === "release_video" ? null : responses(songs)(command));
  h.core.playListItem("search", songs, 0); await h.microtasks();
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
  const count = (command: string) => h.calls.filter(call => call.command === command).length;
  const layer = () => h.doc.querySelector<HTMLVideoElement>(".video-layer");
  const hear = async () => { h.media.paused = false; h.media.currentTime = 1; h.dispatch(h.audio, "play"); h.dispatch(h.audio, "playing"); await h.microtasks(); };
  const press = async (selector: string) => { const node = h.doc.querySelector<HTMLElement>(selector); assert.ok(node, selector); await h.fire(node, "click"); };
  const soundCalls = () => h.platform.filter(entry => entry.target === h.audio && ["play", "pause", "load"].includes(entry.operation)).length;
  return { ...h, count, layer, hear, press, soundCalls };
}

test("声音播出来才取画面；切歌、隐藏、关掉都马上放掉", async t => {
  let serial = 0;
  const late = deferred();
  const h = await player(t, async () => ++serial === 2 ? late.promise : source(String(serial)));
  assert.equal(h.count("prepare_video"), 0, "默认关闭");
  await h.press("#immersive-video-button");
  assert.equal(h.count("prepare_video"), 0, "声音还没出来");
  await h.hear();
  assert.equal(h.count("prepare_video"), 1);
  const first = h.layer();
  assert.ok(first);
  assert.match(first.src, /video\/1$/);
  assert.equal(first.muted, true);

  // 窗口最小化：画面卸载、地址保留，回来时不用再请求。
  h.doc.documentElement.dataset.windowHidden = "true"; await h.microtasks();
  assert.equal(h.layer(), null);
  assert.equal(first.getAttribute("src"), null, "放掉解码器和连接");
  h.doc.documentElement.dataset.windowHidden = "false"; await h.microtasks();
  assert.ok(h.layer());
  assert.equal(h.count("prepare_video"), 1);

  // 切歌：上一首立刻撤掉，第二首的地址还没回来时又切走，迟到的结果不用。
  await h.press("#immersive-next-button");
  assert.equal(h.layer(), null);
  assert.equal(h.count("release_video"), 1);
  await h.hear();
  assert.equal(h.count("prepare_video"), 2);
  await h.press("#immersive-previous-button");
  late.resolve(source("late")); await h.microtasks();
  assert.equal(h.layer(), null);
  await h.hear();
  assert.match(h.layer()?.src ?? "", /video\/3$/);

  await h.press("#immersive-video-button");
  assert.equal(h.layer(), null);
  assert.equal(h.store.getState().video.source, null);
  assert.equal(h.count("release_video"), 3);
});

test("画面失败只露出封面，不碰声音，也不自己重试；断网时按钮说明原因", async t => {
  let fail = true;
  const h = await player(t, async () => { if (fail) throw new Error("Bilibili playurl returned HTTP 412 or restricted response"); return source("ok"); });
  await h.hear();
  const queue = h.store.getState().playbackQueue, before = h.soundCalls();
  await h.press("#immersive-video-button"); await h.microtasks();
  assert.match(h.doc.querySelector(".video-hint")?.textContent ?? "", /暂时限制了访问/);
  h.store.actions.playbackDisplay.observeProgress({ ...h.media, currentTime: 2 }); await h.microtasks();
  assert.equal(h.count("prepare_video"), 1, "风控后不重试");
  assert.equal(h.soundCalls(), before);
  assert.equal(h.store.getState().playbackQueue, queue);
  assert.equal(h.store.getState().playbackDisplay.buttonPlaying, true);
  let online = false;
  Object.defineProperty(h.window.navigator, "onLine", { configurable: true, get: () => online });
  await h.fire(h.window, "offline");
  online = true; await h.fire(h.window, "online");
  assert.equal(h.count("prepare_video"), 1, "受限时恢复网络不重试");
  h.store.actions.account.applyView({ ...h.store.getState().account, generation: 2 });
  await h.microtasks();
  assert.equal(h.count("prepare_video"), 1, "同一分 P 不换身份重试");
  fail = false;
  await h.press(".video-hint button"); await h.microtasks();
  assert.ok(h.layer());

  await h.press("#immersive-video-button");
  h.store.actions.video.update({ online: false });
  assert.match(h.node("immersive-video-button").title, /没有网络/);
  await h.press("#immersive-video-button");
  assert.equal(h.store.getState().video.enabled, false);
  assert.match(h.store.getState().playbackMessages.notice.text, /没有网络/);
});

test("Esc 一层一层退：全屏、大画面、播放页；换档、关掉视频都不重建画面，也不重新取流", async t => {
  const h = await player(t, async () => source("full"));
  await h.hear();
  await h.press("#immersive-video-button"); await h.microtasks();
  const layer = h.layer(), sound = h.soundCalls(), tier = () => h.node("immersive-player").dataset.tier, escape = () => h.fire(h.window, "keydown", { key: "Escape" });
  assert.ok(layer);
  await h.press('.immersive-picture-tools [aria-label="大画面"]');
  assert.equal(tier(), "large");
  await h.press(".immersive-picture-full");
  assert.equal(tier(), "full");
  assert.ok(h.doc.querySelector(".stage-overlay"));
  await h.press("#immersive-next-button"); await h.hear();
  assert.equal(tier(), "full", "切歌不退出全屏");
  const next = h.layer(), asked = h.count("prepare_video");
  await escape(); assert.equal(tier(), "large");
  await escape(); assert.equal(tier(), "normal");
  assert.equal(h.layer(), next);
  assert.equal(h.count("prepare_video"), asked);
  assert.ok(h.soundCalls() >= sound);

  await h.press(".immersive-picture-full");
  await h.press('.stage-tools [aria-label="关闭视频"]');
  assert.equal(tier(), "full", "关掉视频仍在全屏，换成封面和歌词");
  assert.equal(h.layer(), null);
  await escape(); await escape();
  assert.equal(h.store.getState().playbackDisplay.presentation.immersiveOpen, false);
});

test("安卓静音跟随远程播放，流量换曲等点击，锁屏和离场释放代理，全屏退出恢复竖屏", async t => {
  const h = await fixture({ playback: true, android: true, innerWidth: 390 });
  t.after(h.dispose);
  Object.defineProperty(h.doc, "hidden", { configurable: true, get: () => false });
  const at = (index: number, revision: number): CommandContract.RemotePlaybackSnapshot => ({
    state: { audioId: 30280, availableAudioIds: [30280], queueRevision: revision, journalSeq: 0, phase: "playing", playWhenReady: true, positionMs: 5000, durationMs: 60_000, at: Date.now(), speed: 1, bvid: songs[index].bvid, cid: index + 1, notice: null, frozenAt: null },
    queue: { ...h.store.getState().playbackQueue, queue: songs, queueSource: "favorites", currentIndex: index, currentPageIndex: 0 } as CommandContract.RemoteQueue,
    pages: [{ page: 1, cid: index + 1, part: "", durationSeconds: 60 }], pagesBvid: songs[index].bvid,
  });
  let snapshot = at(0, 1), metered = true;
  let prepare: () => Promise<unknown> = async () => source("phone");
  h.reply(async command => command === "playback_snapshot" ? snapshot
    : command === "merge_playback_journal" ? { merged: 0 }
    : command === "video_network_metered" ? metered
    : command === "prepare_video" ? prepare()
    : responses(songs)(command));
  const requested = () => h.calls.filter(call => call.command === "prepare_video").map(call => [call.args.cid, call.args.metered]);
  const settle = async () => { await h.microtasks(); await nextDomEventTurn(); };
  const tap = async (selector: string) => {
    const node = h.doc.querySelector<HTMLElement>(selector);
    assert.ok(node, selector);
    await h.fire(node, "click", { detail: 1 });
    await settle();
  };
  const event = async (name: string) => {
    h.window.dispatchEvent(new h.window.Event(name, { cancelable: true }));
    await settle();
  };
  const next = async (index: number) => {
    snapshot = at(index, snapshot.state.queueRevision + 1);
    h.ipcListeners.get("playback-remote")?.({ payload: snapshot.state });
    await settle();
  };
  const toggle = '.immersive-dock [aria-label="视频"]';
  await h.core.restorePlaybackState();
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
  await settle();
  assert.deepEqual(requested(), []);
  await tap(toggle);
  assert.equal(h.doc.querySelector("video")?.muted, true);
  assert.deepEqual(requested(), [[1, true]]);
  await tap(".immersive-picture-full");
  await event("bili-back");
  assert.deepEqual(h.calls.filter(c => c.command === "set_stage_fullscreen").map(c => c.args.full), [true, false]);
  await event("bili-pause");
  assert.equal(h.doc.querySelector("video"), null);
  assert.equal(h.calls.filter(c => c.command === "release_video").length, 1);
  await event("bili-resume");
  assert.ok(h.doc.querySelector("video"));
  await next(1);
  assert.equal(h.store.getState().video.enabled, false);
  assert.deepEqual(requested(), [[1, true], [1, true]]);
  await tap(toggle);
  assert.deepEqual(requested().at(-1), [2, true]);
  metered = false;
  await next(0);
  assert.deepEqual(requested().at(-1), [1, undefined]);
  h.store.actions.playbackDisplay.setImmersiveOpen(false);
  await settle();
  assert.equal(h.store.getState().video.source, null);
  await tap('[data-tab="me"]');
  await tap('.me-settings [data-settings-category="playback"]');
  await tap("#metered-video-auto");
  assert.equal(h.window.localStorage.getItem("bilibili-music.metered-video-auto"), "true");
  metered = true;
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
  await settle();
  await next(1);
  assert.deepEqual(requested().at(-1), [2, true]);

  // 关闭流量连播后，账号变化仍要刷新同一首的清晰度，不接受退出前的地址。
  h.store.actions.settings.setMeteredVideoAuto(false);
  const identity = async (generation: number, status: CommandContract.AccountAuthStatus) => {
    h.store.actions.account.applyView({ generation, status, profile: null, health: "ok", notice: null, cookiesFileState: "missing", checkedAt: null,
      activePlaybackSource: status === "authenticated" ? "account" : "guest" });
    await settle();
  };
  const late = deferred();
  prepare = () => late.promise;
  await identity(1, "authenticated");
  assert.equal(h.doc.querySelector("video"), null);
  prepare = async () => source("other");
  await identity(2, "authenticated");
  assert.match(h.doc.querySelector("video")?.src ?? "", /video\/other$/);
  prepare = async () => source("guest");
  await identity(3, "guest");
  late.resolve(source("late")); await settle();
  assert.match(h.doc.querySelector("video")?.src ?? "", /video\/guest$/);
  const before = requested().length;
  prepare = async () => { throw new Error("Bilibili playurl returned HTTP 412"); };
  await identity(4, "authenticated");
  await identity(5, "guest");
  Object.defineProperty(h.window.navigator, "onLine", { configurable: true, value: false });
  await event("offline");
  Object.defineProperty(h.window.navigator, "onLine", { configurable: true, value: true });
  await event("online");
  assert.equal(requested().length, before + 1, "风控后不换身份重试");
  h.store.actions.playbackDisplay.setImmersiveOpen(false);
  await settle();
  assert.equal(h.store.getState().video.source, null);
  assert.equal(h.doc.querySelector("audio")?.paused, false);
});

test("安卓平板竖屏已出画面，反复展开歌词再还原后能收起播放页", async t => {
  const h = await fixture({ playback: true, android: true, innerWidth: 800 });
  t.after(h.dispose);
  h.reply(responses(songs));
  Object.defineProperty(h.doc, "hidden", { configurable: true, value: false });
  const { playbackDisplay, video } = h.store.actions;
  // 无歌词时封面保持居中，本用例需要进入可展开歌词的布局。
  h.store.actions.lyricsDisplay.setPlainLines(["合成歌词"]);
  playbackDisplay.showImmersive();
  playbackDisplay.setImmersiveOpen(true);
  video.update({ enabled: true, source: source("tablet") });
  const tap = async (selector: string) => {
    const node = h.doc.querySelector(selector);
    assert.ok(node, selector);
    await h.fire(node, "click", { detail: 1 });
  };
  for (let i = 0; i < 3; i++) {
    // jsdom 不解码视频，模拟每次恢复后第一帧已对齐声音。
    video.update({ status: "shown" });
    const layer = h.doc.querySelector(".video-stage.is-shown video");
    assert.ok(layer);
    await tap(".immersive-art-box");
    assert.ok(h.doc.querySelector("#immersive-player.is-mobile-lyrics"));
    assert.equal(h.doc.querySelector(".video-stage.is-shown"), null);
    assert.equal(h.doc.querySelector("video"), layer);
    await tap(".immersive-art-box");
    assert.ok(h.doc.querySelector("#immersive-player:not(.is-mobile-lyrics) .immersive-picture-full"));
    assert.equal(h.doc.querySelector("video"), layer);
  }
  await tap("#close-immersive-button");
  assert.equal(h.doc.querySelector("video"), null);
  assert.equal(h.doc.querySelector("#immersive-player.is-open, .app-shell.immersive-open"), null);
  assert.ok(h.doc.querySelector("#view-home:not([hidden])"));
});

test("画面接口返回空值后退出加载并给出重试", async t => {
  const h = await player(t, async () => null);
  await h.hear();
  await nextDomEventTurn();
  await h.press("#immersive-video-button");
  await h.microtasks();
  assert.equal(h.count("prepare_video"), 1);
  assert.equal(h.store.getState().video.status, "failed");
  assert.ok(h.doc.querySelector(".video-hint button"));
});
