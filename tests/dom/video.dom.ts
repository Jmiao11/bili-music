import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { playbackFixture, track } from "./playback-ui-fixture.ts";
import { deferred, responses } from "./tracks-fixture.ts";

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
