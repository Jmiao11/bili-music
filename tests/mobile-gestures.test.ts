import assert from "node:assert/strict";
import { test } from "node:test";
import { neighborTrack } from "../ui/features/playback/neighbors.ts";
import { initialPlaybackQueueState, type PlaybackQueueSnapshot } from "../ui/features/playback/playback-queue-state.ts";
import { bindDrag, flung } from "../ui/shared/drag.ts";
import { createSpring } from "../ui/shared/spring.ts";
import { computeVirtualRange } from "../ui/features/tracks/virtual-window.ts";
import { readPageAnchor, restorePageAnchor } from "../ui/app/page-anchor.ts";

const queue = (fields: Partial<PlaybackQueueSnapshot>): PlaybackQueueSnapshot => ({ ...initialPlaybackQueueState(),
  queue: ["A", "B", "C"].map(bvid => ({ bvid, title: bvid, uploader: "", thumbnailUrl: "", durationSeconds: 1, addedAt: "", playCount: null, pubdate: null })), currentIndex: 0, ...fields });

test("相邻歌曲只在说得准时给出", () => {
  assert.equal(neighborTrack(queue({}), false, 1)?.bvid, "B");
  assert.equal(neighborTrack(queue({}), false, -1), null, "顺序播放的第一首前面没有");
  assert.equal(neighborTrack(queue({ loopMode: "list" }), false, -1)?.bvid, "C");
  assert.equal(neighborTrack(queue({ currentIndex: 2 }), false, 1), null);
  assert.equal(neighborTrack(queue({ currentIndex: 2, loopMode: "list" }), false, 1)?.bvid, "A");
  assert.equal(neighborTrack(queue({ shuffle: true, randomRemaining: [1, 2] }), false, 1)?.bvid, "C", "随机时读已经排好的顺序");
  assert.equal(neighborTrack(queue({ shuffle: true }), false, 1), null, "随机一轮放完时说不准");
  assert.equal(neighborTrack(queue({ currentIndex: 1, history: [{ index: 2, cid: null }] }), false, -1)?.bvid, "C", "上一首以播放历史为准");
  assert.equal(neighborTrack(queue({}), true, 1), null, "多 P 先切分 P");
});

test("长列表已到底时，分屏后仍看得到末项", () => {
  const page = Object.assign(new EventTarget(), { scrollTop: 9199.5, scrollHeight: 10000, clientHeight: 800 }) as HTMLElement;
  const anchor = readPageAnchor(page);
  assert.ok(anchor);
  Object.defineProperty(page, "clientHeight", { value: 480 });
  restorePageAnchor(page, anchor);
  assert.equal(page.scrollTop, 9520);
});

test("触屏短列表扣除页头再算首屏，滑到底能看到最后一首", t => {
  Object.assign(globalThis, { document: { documentElement: { dataset: { touch: "" } } } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  let top = 432;
  const row = { getBoundingClientRect: () => ({ height: 62 }) };
  const host = { querySelector: () => row, getBoundingClientRect: () => ({ top }) } as unknown as HTMLElement;
  const page = { clientHeight: 640, getBoundingClientRect: () => ({ top: 0 }) } as unknown as HTMLElement;
  assert.deepEqual(computeVirtualRange(host, page, 22), { start: 0, end: 6, rowHeight: 62 });
  top = 640 - 22 * 62;
  assert.equal(computeVirtualRange(host, page, 22)?.end, 22);
});

test("松手先看速度，速度不明显再看位置", () => {
  assert.equal(flung(.1, 900), true);
  assert.equal(flung(.9, -900), false);
  assert.equal(flung(.6, 100), true);
  assert.equal(flung(.4, -100), false);
});

test("跟手后带着松手速度继续走，回弹档不影响终点", t => {
  let now = 0, id = 0;
  const frames = new Map<number, (time: number) => void>(), values: number[] = [];
  t.mock.method(performance, "now", () => now);
  Object.assign(globalThis, { requestAnimationFrame: (run: (time: number) => void) => (frames.set(++id, run), id), cancelAnimationFrame: (key: number) => frames.delete(key) });
  t.after(() => { Reflect.deleteProperty(globalThis, "requestAnimationFrame"); Reflect.deleteProperty(globalThis, "cancelAnimationFrame"); });
  const run = (count: number) => { while (count-- && frames.size) { now += 16; const [[key, frame]] = frames; frames.delete(key); frame(now); } };
  const spring = createSpring(value => values.push(value), () => {});
  spring.drag(.5);
  assert.equal(values.at(-1), .5);
  assert.equal(frames.size, 0, "按着时没有动画");
  spring.to(0, 4); run(1);
  assert.ok(spring.value > .5, "先顺着手指的方向再走一点");
  run(3);
  spring.drag(.3);
  assert.equal(frames.size, 0, "动画途中按住就停下");
  spring.to(0); run(300);
  assert.equal(spring.value, 0);
});

test("认准方向后才接管，拒绝的方向放给滚动，拖过不算点击", t => {
  const target = new EventTarget(), element = Object.assign(target, { closest: () => null });
  const fake = (type: string, clientX: number, clientY: number) => Object.assign(new Event(type, { cancelable: true }), { clientX, clientY, pointerId: 1, isPrimary: true, button: 0 });
  const page = Object.assign(new EventTarget(), { setTimeout });
  Object.assign(globalThis, { window: page, Element: EventTarget });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); Reflect.deleteProperty(globalThis, "Element"); });
  const log: string[] = [];
  bindDrag(element as unknown as HTMLElement, { axis: "xy", start: axis => { log.push("start " + axis); return axis === "x"; }, move: delta => log.push("move " + delta), end: delta => log.push("end " + delta), cancel: axis => log.push("cancel " + axis) });
  const gesture = (points: [number, number][], last = "pointerup") => { element.dispatchEvent(fake("pointerdown", ...points[0])); for (const point of points.slice(1)) page.dispatchEvent(fake("pointermove", ...point)); page.dispatchEvent(fake(last, ...points.at(-1)!)); };
  gesture([[0, 0], [3, 2]]);
  assert.deepEqual(log.splice(0), [], "没移动够不算拖");
  gesture([[0, 0], [1, 20], [1, 60]]);
  assert.deepEqual(log.splice(0), ["start y"]);
  gesture([[0, 0], [20, 1], [50, 1]]);
  assert.deepEqual(log.splice(0), ["start x", "move 0", "move 30", "end 30"]);
  gesture([[0, 0], [20, 1], [300, 1]], "pointercancel");
  assert.deepEqual(log.splice(0), ["start x", "move 0", "move 280", "cancel x"], "被系统取消不算松手，拖得再远也一样");
  gesture([[0, 0], [3, 2]], "pointercancel");
  assert.deepEqual(log.splice(0), [], "还没接管就没有可撤的");
  element.dispatchEvent(fake("pointerdown", 0, 0));
  page.dispatchEvent(fake("pointermove", 20, 1));
  page.dispatchEvent(Object.assign(fake("pointerdown", 90, 120), { pointerId: 2, isPrimary: false }));
  page.dispatchEvent(fake("pointermove", 300, 1));
  page.dispatchEvent(fake("pointerup", 300, 1));
  assert.deepEqual(log.splice(0), ["start x", "move 0", "cancel x"], "第二指在组件外落下也取消拖动，不等系统发 pointercancel");
  gesture([[0, 0], [20, 1], [50, 1]]);
  assert.deepEqual(log.splice(0), ["start x", "move 0", "move 30", "end 30"], "取消以后还能接着用");
  const click = new Event("click", { cancelable: true });
  element.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true);
});

test("触屏按起点和方向让出系统手势区，三键导航的零宽度和电脑窄窗不拦", t => {
  const element = Object.assign(new EventTarget(), { closest: () => null });
  const page = Object.assign(new EventTarget(), { innerWidth: 400, innerHeight: 800, setTimeout });
  const edges = new Map<string, string>(), dataset: { touch?: string } = { touch: "" };
  const style = { getPropertyValue: (key: string) => edges.get(key) ?? "" };
  Object.assign(globalThis, { window: page, Element: EventTarget, document: { documentElement: { dataset, style } } });
  t.after(() => { for (const key of ["window", "Element", "document"]) Reflect.deleteProperty(globalThis, key); });
  let started = false;
  bindDrag(element as unknown as HTMLElement, { axis: "xy", start() { started = true; }, move() {}, end() {}, cancel() {} });
  function drag(x: number, y: number, dx: number, dy: number): boolean {
    started = false;
    const pointer = (type: string) => Object.assign(new Event(type), { pointerId: 1, isPrimary: true, button: 0 });
    element.dispatchEvent(Object.assign(pointer("pointerdown"), { clientX: x, clientY: y }));
    page.dispatchEvent(Object.assign(pointer("pointermove"), { clientX: x + dx, clientY: y + dy }));
    page.dispatchEvent(pointer("pointerup"));
    return started;
  }
  assert.equal(drag(23, 100, 60, 0), false);
  assert.equal(drag(377, 100, -60, 0), false);
  assert.equal(drag(100, 777, 0, -60), false);
  assert.equal(drag(10, 100, 0, 60), true);
  assert.equal(drag(100, 790, 60, 0), true);
  assert.equal(drag(30, 100, -25, 0), true);
  edges.set("--edge-left", "40.5px");
  edges.set("--edge-right", "0px");
  edges.set("--edge-bottom", "10px");
  assert.equal(drag(40, 100, 60, 0), false);
  assert.equal(drag(399, 100, -60, 0), true);
  assert.equal(drag(100, 780, 0, -60), true);
  assert.equal(drag(100, 795, 0, -60), false);
  delete dataset.touch;
  assert.equal(drag(0, 100, 60, 0), true);
  assert.equal(drag(100, 795, 0, -60), true);
});
