/** 可以随时改道的弹簧值：中途换目标时保留当前位置和速度。给手势和需要反向的展开用，一次性的动画仍用 CSS 的四档弹簧。 */
type Spring = Readonly<{ duration: number; bounce: number }>;
/** 和 --ds-spring-smooth 同一档。 */
const SMOOTH: Spring = { duration: .42, bounce: .16 };
/** 翻页和抽屉收回：不回弹，过了终点会露出背后的内容。 */
const SETTLE: Spring = { duration: .42, bounce: .02 };

/** 给定离目标的距离和速度，返回 t 秒后的距离和速度（欠阻尼弹簧的精确解）。 */
function stepSpring({ duration, bounce }: Spring, distance: number, velocity: number, t: number): readonly [number, number] {
  const w = 2 * Math.PI / duration, z = 1 - bounce, wd = w * Math.sqrt(1 - z * z);
  const e = Math.exp(-z * w * t), c = Math.cos(wd * t), s = Math.sin(wd * t);
  return [
    e * (distance * c + (velocity + z * w * distance) / wd * s),
    e * (velocity * c - (z * w * velocity + w * w * distance) / wd * s),
  ];
}

/** step 在每次取值后调用；停稳后调用 rest。 */
function createSpring(step: (value: number) => void, rest: () => void, spring = SMOOTH) {
  let value = 0, target = 0, velocity = 0, frame = 0, last = 0;
  function tick(now: number): void {
    const [distance, speed] = stepSpring(spring, value - target, velocity, Math.min(.064, Math.max(.001, (now - last) / 1000)));
    last = now;
    const settled = Math.abs(distance) < .0006 && Math.abs(speed) < .012;
    value = settled ? target : target + distance;
    velocity = settled ? 0 : speed;
    frame = settled ? 0 : requestAnimationFrame(tick);
    step(value);
    if (settled) rest();
  }
  return {
    get value(): number { return value; },
    get target(): number { return target; },
    /** speed 是松手时的速度，接着手势的惯性走；不传就保留当前速度。 */
    to(next: number, speed = velocity): void {
      target = next;
      velocity = speed;
      step(value);
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    },
    /** 跟手：停下动画，直接移到手指的位置。 */
    drag(next: number): void {
      cancelAnimationFrame(frame);
      frame = velocity = 0;
      value = target = next;
      step(value);
    },
    /** 直接到位，不走动画。 */
    set(next: number): void {
      cancelAnimationFrame(frame);
      frame = velocity = 0;
      value = target = next;
    },
  };
}

export { SETTLE, createSpring, stepSpring };
export type SpringValue = ReturnType<typeof createSpring>;
