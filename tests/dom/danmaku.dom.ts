import { nextDomEventTurn } from "./event-turn.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { playbackFixture, track } from "./playback-ui-fixture.ts";
import { deferred, responses } from "./tracks-fixture.ts";

const songs = [track(1), track(2)], pageOf = (cid: number) => [{ page: 1, cid, part: "一", durationSeconds: 60, videoTitle: "一" }];
const line = (text: string) => [{ time: 1, mode: 1, size: 25, color: 0xffffff, weight: 9, text }];

/** 播放页打开、第一首已经出声。 */
async function player(t: TestContext, danmaku: (cid: number) => Promise<unknown>) {
  const h = await playbackFixture(); t.after(h.dispose);
  Object.defineProperty(h.doc, "hidden", { configurable: true, get: () => false });
  Object.defineProperty(h.audio, "currentSrc", { configurable: true, get: () => h.audio.src });
  h.reply(async (command, args) => command === "get_danmaku" ? danmaku(Number(args.cid)) : command === "get_video_pages" ? pageOf(args.bvId === songs[0].bvid ? 11 : 22)
    : command === "prepare_video" ? { videoUrl: "http://127.0.0.1/video/1", qualityId: 64, muxed: false, qualities: [{ id: 64, label: "720P", available: true, reason: "" }] } : command === "release_video" ? null : responses(songs)(command));
  h.core.playListItem("search", songs, 0); await h.microtasks();
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
  const press = async (selector: string) => { const node = h.doc.querySelector<HTMLElement>(selector); assert.ok(node, selector); await h.fire(node, "click"); await h.microtasks(); };
  const hear = async () => { h.media.paused = false; h.media.currentTime = 1; h.dispatch(h.audio, "play"); h.dispatch(h.audio, "playing"); await h.microtasks(); };
  await hear();
  const asked = () => h.calls.filter(call => call.command === "get_danmaku").map(call => call.args.cid);
  const items = () => h.store.getState().danmaku.items.map(item => item.text);
  return { ...h, press, hear, asked, items, find: (selector: string) => h.doc.querySelector(selector) };
}

test("打开才取，每个分 P 只取一次；开关视频和全屏共用一份；切歌丢掉旧的", async t => {
  const late = deferred();
  const h = await player(t, async cid => cid === 22 ? late.promise : line("第一首"));
  assert.deepEqual(h.asked(), [], "默认关闭");
  await h.press("#immersive-danmaku-button");
  assert.deepEqual(h.asked(), [11]);
  assert.ok(h.find(".danmaku-page"));

  await h.press("#immersive-video-button");
  assert.ok(h.find(".immersive-art .danmaku-video"));
  assert.equal(h.find(".danmaku-page"), null);
  const drawn = h.find(".danmaku-video");
  await h.press(".immersive-picture-full");
  assert.equal(h.find(".danmaku-video"), drawn, "全屏还是同一块画布");
  await h.fire(h.window, "keydown", { key: "Escape" });
  await h.press("#immersive-video-button");
  assert.ok(h.find(".danmaku-page"));

  // 第二首还没取回来又切回第一首：旧结果不显示，第一首直接用内存里的。
  await h.press("#immersive-next-button");
  assert.deepEqual(h.items(), []);
  await h.hear();
  assert.deepEqual(h.asked(), [11, 22]);
  await h.press("#immersive-previous-button"); await h.hear();
  late.resolve(line("第二首")); await h.microtasks();
  assert.deepEqual(h.items(), ["第一首"]);
  assert.deepEqual(h.asked(), [11, 22]);

  // 窗口隐藏、收起播放页、关掉都会卸载画布。
  h.doc.documentElement.dataset.windowHidden = "true"; await h.microtasks();
  assert.equal(h.find(".danmaku-page"), null);
  h.doc.documentElement.dataset.windowHidden = "false"; await h.microtasks();
  assert.ok(h.find(".danmaku-page"));
  await h.press("#immersive-danmaku-button");
  assert.equal(h.find(".danmaku-page"), null);
  assert.equal(JSON.parse(h.window.localStorage.getItem("bilibili-music.danmaku") ?? "{}").enabled, false);
});

test("遇到风控安静地停下，不再请求，也不碰声音", async t => {
  const h = await player(t, async () => { throw new Error("Bilibili playurl returned HTTP 412 or restricted response"); });
  const notice = h.store.getState().playbackMessages, sound = () => h.platform.filter(entry => entry.target === h.audio && ["play", "pause", "load"].includes(entry.operation)).length, before = sound();
  await h.press("#immersive-danmaku-button");
  assert.deepEqual(h.asked(), [11]);
  assert.equal(h.find(".danmaku-page"), null);
  assert.equal(h.store.getState().playbackMessages, notice);
  assert.equal(sound(), before);
  await h.press("#immersive-next-button"); await h.hear();
  assert.deepEqual(h.asked(), [11], "别的歌也不再请求");
});

test("旧弹幕请求悬挂时切歌并重新开启仍能加载", async t => {
  const h = await player(t, async cid => cid === 11 ? new Promise<never>(() => {}) : line("第二首"));
  await nextDomEventTurn();
  await h.press("#immersive-danmaku-button");
  assert.deepEqual(h.asked(), [11]);
  await nextDomEventTurn();
  await h.press("#immersive-next-button");
  await h.hear();
  await nextDomEventTurn();
  await h.press("#immersive-danmaku-button");
  await nextDomEventTurn();
  await h.press("#immersive-danmaku-button");
  assert.deepEqual(h.asked(), [11, 22]);
  assert.deepEqual(h.items(), ["第二首"]);
});

test("弹幕超时后加载下一首，迟到的结果不覆盖当前歌曲", async t => {
  const late = deferred();
  const h = await player(t, async cid => cid === 11 ? late.promise : line("第二首"));
  await nextDomEventTurn();
  await h.press("#immersive-danmaku-button");
  await nextDomEventTurn();
  await h.press("#immersive-next-button");
  await h.hear();
  await h.advance(30_000);
  assert.deepEqual(h.asked(), [11, 22]);
  late.resolve(line("第一首"));
  await h.microtasks();
  assert.deepEqual(h.items(), ["第二首"]);
});
