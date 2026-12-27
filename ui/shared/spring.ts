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

/** 等间隔采样，浏览器在相邻关键帧间按屏幕刷新率插值。 */
function sampleSpring(spring: Spring, from: number, target: number, velocity: number) {
  const duration = spring.duration * 1500, count = Math.ceil(duration * .06);
  const values = Array.from({ length: count + 1 }, (_, i) => i === count ? target :
    target + stepSpring(spring, from - target, velocity, duration * i / count / 1000)[0]);
  return { values, duration };
}

type SpringAnimation = (values: number[], options: KeyframeAnimationOptions) => Animation[];

/** 手势直接画，松手可一次交出整组关键帧。只在接手或改道时读回动画时钟。 */
function createSpring(step: (value: number) => void, rest: () => void, spring = SMOOTH) {
  let value = 0, target = 0, velocity = 0, frame = 0, last = 0;
  let playing: { motions: Animation[]; values: number[]; duration: number } | undefined;
  function position(): readonly [number, number] {
    if (!playing) return [value, velocity];
    const { motions, values, duration } = playing, ms = Number(motions[0].currentTime);
    if (ms >= duration) return [target, 0];
    // 浏览器在相邻关键帧间线性插值。接手时对齐实际位置，改道的速度仍取弹簧解。
    const at = ms / duration * (values.length - 1), left = Math.floor(at);
    const current = values[left] + (values[left + 1] - values[left]) * (at - left);
    return [current, stepSpring(spring, value - target, velocity, ms / 1000)[1]];
  }
  function stop(): void {
    if (playing) for (const motion of playing.motions) motion.cancel();
    playing = undefined;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }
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
    get value(): number { return position()[0]; },
    get velocity(): number { return position()[1]; },
    get target(): number { return target; },
    /** speed 是松手时的速度，接着手势的惯性走；不传就保留当前速度。 */
    to(next: number, speed?: number, animate?: SpringAnimation): void {
      if (playing) [value, velocity] = position();
      if (playing || animate) stop();
      target = next;
      velocity = speed ?? velocity;
      if (animate) {
        const { values, duration } = sampleSpring(spring, value, target, velocity);
        const motions = animate(values, { duration, fill: "both" });
        if (motions.length) {
          playing = { motions, values, duration };
          motions[0].onfinish = () => {
            if (playing?.motions !== motions) return;
            stop();
            value = target;
            velocity = 0;
            step(value);
            rest();
          };
          return;
        }
      }
      step(value);
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    },
    /** 跟手：停下动画，直接移到手指的位置。 */
    drag(next: number): void {
      stop();
      velocity = 0;
      value = target = next;
      step(value);
    },
    /** 直接到位，不走动画。 */
    set(next: number): void {
      stop();
      velocity = 0;
      value = target = next;
    },
  };
}

export { SETTLE, createSpring, stepSpring };
export type { SpringAnimation };
export type SpringValue = ReturnType<typeof createSpring>;
