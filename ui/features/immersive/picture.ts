import { createSpring, type SpringAnimation } from "../../shared/spring.ts";
import type { StageTier } from "./stage-state.ts";

/** 一块画面在页面上的位置、大小和圆角。 */
type Box = Readonly<{ x: number; y: number; w: number; h: number; r: number }>;

const mix = (from: number, to: number, value: number) => from + (to - from) * value;
const mixBox = (a: Box, b: Box, value: number): Box => ({ x: mix(a.x, b.x, value), y: mix(a.y, b.y, value), w: Math.max(1, mix(a.w, b.w, value)), h: Math.max(1, mix(a.h, b.h, value)), r: Math.max(0, mix(a.r, b.r, value)) });

/** 按 target 排好版的画面，怎样看起来正好在 box：只缩放和裁剪，图片和视频不拉伸。 */
function poseBox(target: Box, box: Box) {
  const scale = Math.max(box.h / target.h, box.w / target.w);
  return {
    transform: `translate(${(box.x + box.w / 2 - target.x - target.w / 2).toFixed(2)}px, ${(box.y + box.h / 2 - target.y - target.h / 2).toFixed(2)}px) scale(${scale.toFixed(5)})`,
    inset: `${((target.h - box.h / scale) / 2).toFixed(2)}px ${((target.w - box.w / scale) / 2).toFixed(2)}px`,
    round: `${(box.r / scale).toFixed(2)}px`,
  };
}

/** 画面从现在的样子走到新位置。中途改道时从当前位置接着走，并保留朝新方向的速度。 */
function createPictureFlight(paint: (box: Box, target: Box) => void, rest: () => void, before: () => void = () => {}, animate?: (from: Box, to: Box) => SpringAnimation | undefined) {
  let from: Box | null = null, target: Box | null = null, box: Box | null = null, moving = false;
  const spring = createSpring(next => {
    if (!from || !target) return;
    before();
    paint(box = mixBox(from, target, next), target);
  }, () => { moving = false; box = target; rest(); }, { duration: .46, bounce: .07 });
  const keys = ["x", "y", "w", "h"] as const;
  return {
    get box(): Box | null { return moving && from && target ? mixBox(from, target, spring.value) : box; },
    get moving(): boolean { return moving; },
    /** 直接到位。 */
    set(next: Box): void {
      spring.set(1);
      from = target = box = next;
      moving = false;
      rest();
    },
    /** shift 是窗口自己挪动造成的偏移（例如进出系统全屏），画面在屏幕上的位置不变。 */
    to(next: Box, shift: Readonly<{ x: number; y: number }> = { x: 0, y: 0 }): void {
      const current = this.box;
      // 本来就停在那里：不走动画，免得途中的窗口位置补偿把它推开再弹回来。
      if (!current || !moving && !shift.x && !shift.y && keys.every(key => Math.abs(next[key] - current[key]) < .5)) { this.set(next); return; }
      const start = { ...current, x: current.x + shift.x, y: current.y + shift.y }, before = moving && from && target ? { from, target } : null;
      const length = keys.reduce((sum, key) => sum + (next[key] - start[key]) ** 2, 0);
      const pace = spring.velocity;
      const carried = before && length > 1 ? keys.reduce((sum, key) => sum + (before.target[key] - before.from[key]) * pace * (next[key] - start[key]), 0) / length : 0;
      from = start;
      target = next;
      moving = true;
      spring.set(0);
      spring.to(1, Math.min(12, Math.max(-6, carried)), animate?.(start, next));
    },
    /** 记下现在的位置但不画，下一次从这里出发。 */
    place(next: Box): void { spring.set(1); box = next; moving = false; },
    /** 途中窗口自己挪了位置：现在这一帧就补回来，剩下的路上慢慢让掉。 */
    nudge(shift: Readonly<{ x: number; y: number }>): void {
      if (!moving || !from || !target) return;
      const left = Math.max(.12, 1 - spring.value);
      from = { ...from, x: from.x + shift.x / left, y: from.y + shift.y / left };
    },
    stop(): void { spring.set(1); moving = false; },
  };
}

/** 全屏时画面放在哪里。看视频时占满整屏，比例差得不多就裁掉一点；没有视频时封面留出呼吸，旁边或下面是歌词。 */
function fullBox(width: number, height: number, { ratio, words, video, shown, sharp }: Readonly<{ ratio: number; words: boolean; video: boolean; /** 视频已经有画面。 */ shown: boolean; sharp: number }>): Box {
  const at = (w: number, x: number, y: number, r: number): Box => ({ x: width * x - w / 2, y: height * y - w / ratio / 2, w, h: w / ratio, r }), upright = height > width;
  if (video && shown) {
    const screen = width / height;
    if (Math.min(ratio, screen) / Math.max(ratio, screen) > .86) return { x: 0, y: 0, w: width, h: height, r: 0 };
    return at(Math.min(width, height * ratio), .5, upright ? .42 : .5, 0);
  }
  if (video) return at(Math.min(width * (upright ? .84 : .56), height * .54 * ratio, sharp), .5, upright ? .42 : .45, 18);
  if (upright) {
    // 上面留出歌名的位置。
    const y = words ? .3 : .44, room = Math.max(height * .25, Math.min(height * .42, (height * y - 112) * 2));
    return at(Math.min(width - 48, room * ratio, sharp), .5, y, 18);
  }
  return words ? at(Math.min(width * .4, height * .64 * ratio, sharp), .27, .5, 18) : at(Math.min(width * .64, height * .7 * ratio, sharp), .5, .48, 18);
}

/** 从大画面缩回前等这么久，确认不是双击；放大不等。 */
const SECOND_CLICK_MS = 240;
/** 单击在标准和大画面之间切换，双击进出全屏。count 是连续点击的第几下，三下以上不理。 */
function createPictureClicks(tier: () => StageTier, go: (tier: StageTier, back?: "normal" | "large") => void, retreat: () => void) {
  let origin: "normal" | "large" = "normal", waiting: ReturnType<typeof setTimeout> | undefined;
  return {
    click(count: number): void {
      clearTimeout(waiting);
      const now = tier();
      if (count === 2) { if (now === "full") retreat(); else go("full", origin); return; }
      if (count !== 1 || now === "full") return;
      origin = now;
      if (now === "normal") go("large");
      else waiting = setTimeout(() => { if (tier() === "large") go("normal"); }, SECOND_CLICK_MS);
    },
    cancel(): void { clearTimeout(waiting); },
  };
}

export { createPictureClicks, createPictureFlight, fullBox, mix, mixBox, poseBox };
export type { Box };
