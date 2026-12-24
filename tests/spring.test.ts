import assert from "node:assert/strict";
import { test } from "node:test";
import { createSpring, stepSpring } from "../ui/shared/spring.ts";

const smooth = { duration: .42, bounce: .16 };

test("弹簧收敛到目标，分步计算和一步计算一致", () => {
  let state: readonly [number, number] = [-1, 0];
  for (let i = 0; i < 30; i++) state = stepSpring(smooth, state[0], state[1], .01);
  const once = stepSpring(smooth, -1, 0, .3);
  assert.ok(Math.abs(state[0] - once[0]) < 1e-9 && Math.abs(state[1] - once[1]) < 1e-9);
  assert.ok(Math.abs(stepSpring(smooth, -1, 0, 1)[0]) < .002);
});

test("中途反向从当前位置接着走，不跳也不停顿", t => {
  let now = 0, id = 0, rests = 0;
  const frames = new Map<number, (time: number) => void>(), values: number[] = [];
  t.mock.method(performance, "now", () => now);
  Object.assign(globalThis, { requestAnimationFrame: (run: (time: number) => void) => (frames.set(++id, run), id), cancelAnimationFrame: (key: number) => frames.delete(key) });
  t.after(() => { Reflect.deleteProperty(globalThis, "requestAnimationFrame"); Reflect.deleteProperty(globalThis, "cancelAnimationFrame"); });
  const run = (count: number) => { while (count-- && frames.size) { now += 16; const [[key, frame]] = frames; frames.delete(key); frame(now); } };
  const spring = createSpring(value => values.push(value), () => rests++);
  spring.to(1); run(8);
  const before = values.at(-1)! - values.at(-2)!;
  spring.to(0);
  assert.equal(values.at(-1), values.at(-2));
  run(1);
  const after = values.at(-1)! - values.at(-2)!;
  assert.ok(before > 0 && after > 0 && after < before, "反向后第一帧仍带着原来的速度");
  run(200);
  assert.equal(values.at(-1), 0);
  assert.equal(rests, 1);
});
