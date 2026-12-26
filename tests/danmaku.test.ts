import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { firstAfter, leftAt, planPage, planVideo, textWidth, type PlacedDanmaku } from "../ui/features/danmaku/danmaku-layout.ts";
import { readableDanmaku } from "../ui/features/danmaku/danmaku-list.ts";
import { startDanmakuPainter } from "../ui/features/danmaku/danmaku-painter.ts";
import { parseDanmakuPrefs } from "../ui/features/danmaku/danmaku-state.ts";

const item = (time: number, text: string, more: Partial<CommandContract.Danmaku> = {}): CommandContract.Danmaku => ({ time, text, mode: 1, size: 25, color: 0xffffff, weight: 8, ...more });
const comment = (time: number, text: string, more: Partial<CommandContract.Danmaku> = {}) => ({ ...item(time, text, more), count: 1 });

test("和歌词相同的不显示，短时间内重复的合成一条", () => {
  const lines = [{ text: "数着对岸，忽明忽暗的船", translation: "Counting the ships" }, { text: "你说晚一点也没关系" }];
  const items = [item(1, "数着对岸忽明忽暗的船！"), item(2, "忽明忽暗"), item(3, "船你说晚一点"), item(4, "counting the SHIPS"), item(5, "这艘船"), item(6, "哈哈哈哈哈"), item(7, "哈哈哈", { weight: 10 }), item(8, "？？？"), item(30, "哈哈哈哈")];
  assert.deepEqual(readableDanmaku(items, lines, true).map(({ time, text, count, weight }) => [time, text, count, weight]),
    [[5, "这艘船", 1, 8], [6, "哈哈哈哈哈", 2, 10], [8, "？？？", 1, 8], [30, "哈哈哈哈", 1, 8]]);
  assert.equal(readableDanmaku(items, lines, false).length, 8, "关掉过滤后只合并");
});

/** 按某个画面大小画出来，同一时刻的任意两条都不重叠。 */
function assertApart(placed: readonly PlacedDanmaku[], width: number, height: number, font: number): void {
  for (let time = 0; time < 40; time += .25) {
    const live = placed.slice(0, firstAfter(placed, time)).filter(one => one.end > time).map(one => { const own = textWidth(one.text, font * one.size); return { one, own, left: leftAt(one, time, width, own), top: (one.low ? 1 - one.y : one.y) * height }; });
    for (const [index, a] of live.entries()) for (const b of live.slice(index + 1)) {
      if (Math.abs(a.top - b.top) < font * .7 && a.left < width && b.left < width) assert.ok(a.left + a.own <= b.left + .5 || b.left + b.own <= a.left + .5, `${time}s ${a.one.text} / ${b.one.text}`);
    }
  }
}
test("弹幕很多时也不追尾不重叠；换档只是换大小，行不变", () => {
  const crowd = Array.from({ length: 900 }, (_, index) => comment(index * .04, "弹幕".repeat(1 + index % 9), { mode: index % 17 === 0 ? 5 : index % 19 === 0 ? 4 : index % 23 === 0 ? 6 : 1, weight: index % 11 }));
  const video = (density: "low" | "mid" | "high", still = false) => planVideo(crowd, { aspect: 16 / 9, unit: .045, area: .5, density, still });
  const counts = (["low", "mid", "high"] as const).map(density => {
    const placed = video(density);
    assertApart(placed, 640, 360, 360 * .045); assertApart(placed, 1920, 1080, 34);
    return placed.length;
  });
  assert.ok(counts[0] < counts[1] && counts[1] < counts[2], counts.join());
  assert.ok(video("high", true).every(one => one.move === "still"), "减少动态时不滚动");

  const page = planPage(crowd, { density: "high", mobile: false, still: false });
  assert.ok(page.length > 0);
  assertApart(page, 560, 420, 17); assertApart(page, 1300, 700, 24);
  // 自己的时间到了，已经整条走进来。
  const alone = planPage([comment(100, "你好呀")], { density: "low", mobile: false, still: false })[0];
  assert.ok(alone.start < 100 && leftAt(alone, 100, 600, textWidth("你好呀", 20)) + textWidth("你好呀", 20) < 600);
});

test("同一瞬间来一堆，错开进场，相邻两条不挨在一起", () => {
  const burst = planVideo(Array.from({ length: 8 }, (_, index) => comment(10, `同时来的第${index}条`)), { aspect: 16 / 9, unit: .045, area: .5, density: "high", still: false });
  assert.ok(burst.length >= 4);
  burst.forEach((one, index) => { const before = burst[index - 1]; if (before) assert.ok(one.start - before.start >= .2 && Math.abs(one.y - before.y) > .08, `${one.y} ${before.y}`); });
});

/** 假画布：只记录画了什么，时钟和动画帧由测试推动。 */
function stage(t: TestContext, touch = false) {
  let now = 0, serial = 0;
  const frames = new Map<number, FrameRequestCallback>(), drawn: string[] = [], canvases: { width: number; height: number }[] = [];
  const canvas = () => {
    let text = "";
    const made = { width: 0, height: 0, text: () => text, getContext: () => new Proxy({}, { set: () => true, get: (_, name) => name === "measureText" ? (value: string) => ({ width: value.length * 10 }) : name === "fillText" ? (value: string) => { text = value; } : name === "drawImage" ? (image: { text(): string }) => { drawn.push(image.text()); } : name === "createLinearGradient" ? () => ({ addColorStop() {} }) : () => {} }) };
    canvases.push(made);
    return made;
  };
  const globals = { window: { devicePixelRatio: touch ? 3 : 1 }, document: { documentElement: { dataset: touch ? { touch: "" } : {} }, hidden: false, createElement: canvas }, getComputedStyle: () => ({ fontFamily: "sans-serif", color: "white" }),
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++serial, callback); return serial; }, cancelAnimationFrame: (id: number) => { frames.delete(id); } };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  t.mock.method(performance, "now", () => now);
  const audio = { currentTime: 0, paused: false, ended: false, playbackRate: 1 }, host = canvas();
  const painter = startDanmakuPainter(host as unknown as HTMLCanvasElement, { audio: () => audio, before: () => false, size: () => 20, spot: (one, time, own) => ({ x: leftAt(one, time, 800, own), y: 0, alpha: 1 }) });
  const step = (milliseconds: number, time: number) => { now += milliseconds; audio.currentTime = time; drawn.length = 0; const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(now); return [...drawn]; };
  return { audio, painter, host, frames, canvases, step, page: globals.document };
}
const placed = (text: string, start: number): PlacedDanmaku => ({ text, start, end: start + 8, move: "left", y: 0, low: false, size: 1, speed: 0, color: 0xffffff, alpha: 1 });

test("跟着声音画：暂停就停住，拖动后清屏从新位置接上，换地方接着飘", t => {
  const { audio, painter, step, frames } = stage(t), list = [placed("甲", 1), placed("乙", 5), placed("丙", 58), placed("丁", 61)];
  painter.resize(800, 400); painter.show(list);
  assert.deepEqual(step(0, 0), []);
  for (let time = .5; time <= 6; time += .5) step(500, time);
  assert.deepEqual(step(250, 6.25), ["甲", "乙"]);
  painter.resize(1600, 900);
  assert.deepEqual(step(16, 6.27), ["甲", "乙"], "换大小不重新飘");
  audio.paused = true; painter.check();
  assert.deepEqual(step(16, 6.27), ["甲", "乙"]);
  assert.equal(frames.size, 0, "暂停后不再逐帧画");
  audio.paused = false; audio.currentTime = 60; painter.check();
  assert.deepEqual(step(16, 60.02), [], "拖过去之前就开始的不补画");
  for (let time = 60.5; time <= 61.5; time += .25) step(250, time);
  assert.deepEqual(step(16, 61.52), ["丁"]);
});

test("触屏大画布限像素，空档、后台和空列表不跑帧，下一次报时能唤醒", t => {
  const { painter, host, frames, step, page, audio } = stage(t, true);
  painter.resize(1200, 800);
  assert.ok(host.width * host.height <= 1_010_000);
  painter.show([placed("甲", .5)]);
  assert.equal(frames.size, 0);
  audio.currentTime = .5;
  painter.check();
  assert.deepEqual(step(16, .516), ["甲"]);
  page.hidden = true;
  assert.deepEqual(step(16, .532), []);
  painter.check();
  assert.equal(frames.size, 0);
  page.hidden = false;
  painter.check();
  assert.deepEqual(step(16, .548), ["甲"]);
  painter.show([]);
  assert.equal(frames.size, 0);
  painter.show([placed("乙", .5)]);
  assert.deepEqual(step(16, .564), ["乙"]);
  step(8100, 8.664);
  assert.equal(frames.size, 0);
});

test("关闭后停止绘制并放掉全部画布", t => {
  const { painter, step, frames, canvases } = stage(t);
  painter.resize(800, 400); painter.show([placed("甲", 0)]);
  step(250, 1);
  painter.dispose();
  assert.equal(frames.size, 0);
  assert.deepEqual(canvases.filter(one => one.width > 40), []);
  painter.check(); painter.show([placed("乙", 0)]);
  assert.equal(frames.size, 0, "关掉以后什么都不会再动");
});

test("存过的设置坏了一项，只有那一项回到默认", () => {
  const prefs = parseDanmakuPrefs(JSON.stringify({ enabled: true, hideLyrics: false, page: { density: "high" }, video: { opacity: 55, size: "large", area: null } }));
  assert.deepEqual(prefs, { enabled: true, hideLyrics: false, page: { density: "high" }, video: { opacity: 80, size: "large", area: "half", density: "mid" } });
  assert.equal(parseDanmakuPrefs("坏的").enabled, false);
  assert.equal(parseDanmakuPrefs("null").hideLyrics, true);
});
