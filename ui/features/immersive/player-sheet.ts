import { reducedMotion } from "../../platform/viewport.ts";
import { createSpring, type SpringAnimation } from "../../shared/spring.ts";

/* 播放页展开了多少：0 是播放条，1 是整屏。点击、播放条上滑、播放页下拉推动的是同一个值，中途可以随时接手。 */
let paint: ((value: number) => void) | null = null, settle: (() => void) | null = null;
let held = false, animate: SpringAnimation | undefined;
const flight = createSpring(value => paint?.(value), () => settle?.());

const playerSheet = {
  /** 手指正按着：开关状态的变化不再自己触发动画。 */
  get held(): boolean { return held; },
  get value(): number { return flight.value; },
  bind(draw: (value: number) => void, rest: () => void, play?: SpringAnimation): () => void {
    animate = play;
    paint = draw;
    settle = rest;
    return () => { flight.set(0); held = false; animate = undefined; paint = settle = null; };
  },
  grab(): number { held = true; flight.set(flight.value); return flight.value; },
  /** 拖过头时越拉越紧。 */
  drag(value: number): void { flight.drag(value > 1 ? 1 + (value - 1) * .12 : value < 0 ? value * .12 : value); },
  release(target: 0 | 1, speed?: number): void {
    held = false;
    if (reducedMotion()) { flight.drag(target); settle?.(); }
    else flight.to(target, speed, animate);
  },
  to(target: 0 | 1): void { flight.to(target, undefined, animate); },
  set(target: 0 | 1): void { flight.set(target); },
};

export { playerSheet };
