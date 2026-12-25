import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { firstAfter, planPage, planVideo, positionAt, type PlacedDanmaku } from "../ui/features/danmaku/danmaku-layout.ts";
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

/** 同一时刻的任意两条都不重叠。 */
function assertApart(placed: readonly PlacedDanmaku[], width: number): void {
  for (let time = 0; time < 40; time += .25) {
    const live = placed.slice(0, firstAfter(placed, time)).filter(one => one.end > time);
    for (const [index, one] of live.entries()) for (const other of live.slice(index + 1)) {
      const a = positionAt(one, time), b = positionAt(other, time);
      if (Math.abs(one.y - other.y) < Math.min(one.size, other.size) && a < width && b < width) assert.ok(a + one.width <= b + .01 || b + other.width <= a + .01, `${time}s ${one.text} / ${other.text}`);
    }
  }
}
test("弹幕很多时也不追尾不重叠，密度越高越多，位置只由时间决定", () => {
  const crowd = Array.from({ length: 900 }, (_, index) => comment(index * .04, "弹幕".repeat(1 + index % 9), { mode: index % 17 === 0 ? 5 : index % 19 === 0 ? 4 : index % 23 === 0 ? 6 : 1, weight: index % 11 }));
  const video = (density: "low" | "mid" | "high", still = false) => planVideo(crowd, { width: 800, height: 450, scale: 1, area: .5, density, still });
  const counts = (["low", "mid", "high"] as const).map(density => { const placed = video(density); assertApart(placed, 800); return placed.length; });
  assert.ok(counts[0] < counts[1] && counts[1] < counts[2], counts.join());
  assert.ok(video("high", true).every(one => one.velocity === 0), "减少动态时不滚动");
  assert.deepEqual(video("mid"), video("mid"));

  const lanes = [{ y: 60, size: 16, speed: 46, alpha: .5, center: 400 }, { y: 110, size: 13, speed: 33, alpha: .3, center: 300 }];
  const page = planPage(crowd, { width: 1200, lanes, density: "mid", still: false });
  assertApart(page, 1200);
  assert.ok(page.length > 0 && page.every(one => lanes.some(lane => lane.y === one.y)));
  // 自己的时间到了，已经走进来一截。
  const alone = planPage([comment(100, "你好呀")], { width: 1200, lanes, density: "low", still: false })[0];
  assert.ok(alone.start < 100 && Math.abs(positionAt(alone, 100) - 1200 * .78) < 1);
});

/** 假画布：只记录画了什么，时钟和动画帧由测试推动。 */
function stage(t: TestContext) {
  let now = 0, serial = 0;
  const frames = new Map<number, FrameRequestCallback>(), drawn: string[] = [], canvases: { width: number; height: number }[] = [];
  const canvas = () => {
    let text = "";
    const made = { width: 0, height: 0, text: () => text, getContext: () => new Proxy({}, { set: () => true, get: (_, name) => name === "measureText" ? (value: string) => ({ width: value.length * 10 }) : name === "fillText" ? (value: string) => { text = value; } : name === "drawImage" ? (image: { text(): string }) => { drawn.push(image.text()); } : name === "createLinearGradient" ? () => ({ addColorStop() {} }) : () => {} }) };
    canvases.push(made);
    return made;
  };
  const globals = { window: { devicePixelRatio: 1 }, document: { createElement: canvas }, getComputedStyle: () => ({ fontFamily: "sans-serif", color: "white" }),
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++serial, callback); return serial; }, cancelAnimationFrame: (id: number) => { frames.delete(id); } };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  t.mock.method(performance, "now", () => now);
  const audio = { currentTime: 0, paused: false, ended: false, playbackRate: 1 }, host = canvas();
  const painter = startDanmakuPainter(host as unknown as HTMLCanvasElement, { audio: () => audio, original: true });
  const step = (milliseconds: number, time: number) => { now += milliseconds; audio.currentTime = time; drawn.length = 0; const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(now); return [...drawn]; };
  return { audio, painter, host, frames, canvases, step };
}
const placed = (text: string, start: number): PlacedDanmaku => ({ text, start, end: start + 8, x: 800, velocity: -100, y: 0, width: 100, size: 20, color: 0xffffff, alpha: 1 });

test("跟着声音画：暂停就停住，拖动后清屏从新位置接上，换地方接着飘", t => {
  const { audio, painter, step, frames } = stage(t), list = [placed("甲", 1), placed("乙", 5), placed("丙", 58), placed("丁", 61)];
  painter.show({ placed: list, width: 800, height: 400, opacity: 1 });
  assert.deepEqual(step(0, 0), []);
  for (let time = .5; time <= 6; time += .5) step(500, time);
  assert.deepEqual(step(250, 6.25), ["甲", "乙"]);
  painter.show({ placed: list, width: 1600, height: 900, opacity: 1 });
  assert.deepEqual(step(16, 6.27), ["甲", "乙"], "换大小不重新飘");
  audio.paused = true; painter.check();
  assert.deepEqual(step(16, 6.27), ["甲", "乙"]);
  assert.equal(frames.size, 0, "暂停后不再逐帧画");
  audio.paused = false; audio.currentTime = 60; painter.check();
  assert.deepEqual(step(16, 60.02), [], "拖过去之前就开始的不补画");
  for (let time = 60.5; time <= 61.5; time += .25) step(250, time);
  assert.deepEqual(step(16, 61.52), ["丁"]);
});

test("关闭后停止绘制并放掉全部画布", t => {
  const { painter, step, frames, canvases } = stage(t);
  painter.show({ placed: [placed("甲", 0)], width: 800, height: 400, opacity: 1, zones: [{ x: 0, y: 0, width: 80, height: 80, hide: 1 }] });
  step(250, 1);
  painter.dispose();
  assert.equal(frames.size, 0);
  assert.deepEqual(canvases.filter(one => one.width > 40), []);
  painter.check(); painter.show({ placed: [placed("乙", 0)], width: 800, height: 400, opacity: 1 });
  assert.equal(frames.size, 0, "关掉以后什么都不会再动");
});

test("存过的设置坏了一项，只有那一项回到默认", () => {
  const prefs = parseDanmakuPrefs(JSON.stringify({ enabled: true, hideLyrics: false, page: { density: "high" }, video: { opacity: 55, size: "large", area: null } }));
  assert.deepEqual(prefs, { enabled: true, hideLyrics: false, page: { density: "high" }, video: { opacity: 80, size: "large", area: "half", density: "mid" } });
  assert.equal(parseDanmakuPrefs("坏的").enabled, false);
  assert.equal(parseDanmakuPrefs("null").hideLyrics, true);
});
