import assert from "node:assert/strict";
import { test } from "node:test";
import { createPictureClicks, createPictureFlight, fullBox, poseBox, type Box } from "../ui/features/immersive/picture.ts";
import { createStageActions, initialStageState, type StageSnapshot, type StageTier } from "../ui/features/immersive/stage-state.ts";

function stage() {
  let state: StageSnapshot = initialStageState();
  const actions = createStageActions(() => state, next => { state = next; }), path: StageTier[] = [];
  const clicks = createPictureClicks(() => state.tier, (tier, back) => { actions.go(tier, back); path.push(tier); }, () => { actions.retreat(); path.push(state.tier); });
  return { clicks, actions, path, tier: () => state.tier };
}

test("单击马上放大；双击一路到全屏，退出回到双击之前那一档", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { clicks, path } = stage();
  clicks.click(1);
  assert.deepEqual(path, ["large"], "不等双击");
  clicks.click(2);
  assert.deepEqual(path, ["large", "full"], "没有先缩回");
  clicks.click(3); clicks.click(4);
  assert.deepEqual(path, ["large", "full"], "多点的不算");
  t.mock.timers.tick(1000);
  clicks.click(1);
  assert.deepEqual(path, ["large", "full"], "全屏里单击不动画面");
  clicks.click(2);
  assert.deepEqual(path, ["large", "full", "normal"]);
});

test("从大画面缩回要等一下，等的时候双击就去全屏，回来还是大画面", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { clicks, path, actions, tier } = stage();
  actions.go("large");
  clicks.click(1);
  assert.deepEqual(path, []);
  clicks.click(2);
  t.mock.timers.tick(1000);
  assert.deepEqual(path, ["full"]);
  clicks.click(1); clicks.click(2);
  assert.equal(tier(), "large");
  clicks.click(1); t.mock.timers.tick(300);
  assert.equal(tier(), "normal");
  // 等的时候已经用别的方式换了档，迟到的缩回不算。
  actions.go("large"); clicks.click(1); actions.go("full"); t.mock.timers.tick(300);
  assert.equal(tier(), "full");
});

test("返回键每次退一层，标准档交给下一层处理", () => {
  const { actions, tier } = stage();
  actions.go("large"); actions.go("full");
  assert.equal(actions.retreat(), true); assert.equal(tier(), "large");
  assert.equal(actions.retreat(), true); assert.equal(tier(), "normal");
  assert.equal(actions.retreat(), false);
  actions.go("full"); actions.retreat();
  assert.equal(tier(), "normal", "直接进的全屏直接回标准");
});

test("画面中途改道从当前位置接着走；窗口自己挪了位置，画面在屏幕上不动", t => {
  let now = 0; const frames: FrameRequestCallback[] = [];
  t.mock.method(performance, "now", () => now);
  Object.assign(globalThis, { requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback), cancelAnimationFrame: () => { frames.length = 0; } });
  t.after(() => { Reflect.deleteProperty(globalThis, "requestAnimationFrame"); Reflect.deleteProperty(globalThis, "cancelAnimationFrame"); });
  const step = (count = 1) => { for (let i = 0; i < count; i++) { now += 16; for (const callback of frames.splice(0)) callback(now); } };
  const small: Box = { x: 50, y: 100, w: 400, h: 250, r: 16 }, full: Box = { x: 0, y: 0, w: 1280, h: 800, r: 0 }, seen: Box[] = [];
  let rested = 0;
  const flight = createPictureFlight(box => { seen.push(box); }, () => { rested++; });
  flight.set(small); flight.to({ ...small });
  assert.equal(flight.moving, false, "目标没变就不动，也不受窗口位置补偿影响");
  assert.equal(rested, 2); rested = 0;
  flight.to(full); step(8);
  const middle = flight.box!;
  assert.ok(middle.w > 420 && middle.w < 1280);
  seen.length = 0;
  flight.to(small);
  assert.ok(Math.abs(seen[0].w - middle.w) < 1, "没有跳");
  step(2);
  const before = flight.box!;
  seen.length = 0;
  flight.to(full, { x: 300, y: 120 });
  assert.ok(Math.abs(seen[0].x - before.x - 300) < 1 && Math.abs(seen[0].y - before.y - 120) < 1);
  step(200);
  assert.deepEqual(flight.box, full);
  assert.equal(flight.moving, false);
  assert.equal(rested, 1);
  assert.match(poseBox(full, full).transform, /^translate\(0\.00px, 0\.00px\) scale\(1\.00000\)$/);
});

test("全屏里视频占满，竖屏完整显示；没有视频时小封面不硬拉大", () => {
  const box = (width: number, height: number, more: Partial<Parameters<typeof fullBox>[2]>) => fullBox(width, height, { ratio: 16 / 9, words: true, video: true, shown: true, sharp: 2000, ...more });
  assert.deepEqual(box(1920, 1200, {}), { x: 0, y: 0, w: 1920, h: 1200, r: 0 }, "比例接近就裁一点占满");
  const upright = box(1920, 1080, { ratio: 9 / 16 });
  assert.equal(upright.h, 1080); assert.ok(Math.abs(upright.w - 607.5) < 1);
  assert.ok(box(1920, 1080, { video: false, ratio: 1.6, sharp: 480 }).w <= 480);
  assert.ok(box(1920, 1080, { video: false, words: false, ratio: 1.6 }).w > box(1920, 1080, { video: false, ratio: 1.6 }).w, "没有歌词时更大");
});
