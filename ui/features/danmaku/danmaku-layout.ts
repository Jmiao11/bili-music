// 视频里的分行和不追尾判断移植自 https://github.com/licpp/BiliMusic-Desktop 的 danmakuLayout.ts。
// MIT License, Copyright (c) 2026 BiliMusic Contributors.
import type { DanmakuComment } from "./danmaku-list.ts";
import type { DanmakuDensity } from "./danmaku-state.ts";

/** 一条弹幕什么时候出现、走哪一行。只记比例，不记像素：换档、换窗口大小只是重新换算，不会换行或重来。 */
type PlacedDanmaku = Readonly<{
  text: string; color: number; start: number; end: number;
  /** 往左、往右，或停在原地。 */
  move: "left" | "right" | "still";
  /** 相对基准字号。 */
  size: number;
  /** 这一行在可用高度里的位置，0 到 1；low 是从底部往上数。 */
  y: number; low: boolean;
  alpha: number;
  /** 歌词页：每秒走过整个宽度的几分之几。视频里固定 8 秒走完，不用它。 */
  speed: number;
}>;

const SCROLL_SECONDS = 8, FIXED_SECONDS = 4, STILL_SECONDS = 7;

/** 估算宽度，不逐条量字；宁可略宽。 */
function textWidth(text: string, size: number): number {
  let em = 0;
  for (const char of text) { const code = char.codePointAt(0) ?? 0; em += code > 0xffff ? 1.35 : code > 0x2e7f ? 1 : code > 0xff ? .9 : code >= 65 && code <= 90 ? .72 : .58; }
  return em * size + size * .3;
}

/** 第一条 start 晚于 time 的序号；placed 按 start 排好。 */
function firstAfter(placed: readonly PlacedDanmaku[], time: number): number {
  let low = 0, high = placed.length;
  while (low < high) { const middle = (low + high) >>> 1; if (placed[middle].start <= time) low = middle + 1; else high = middle; }
  return low;
}

const videoDensity = { low: { weight: 8, gap: 3.5, most: 16 }, mid: { weight: 4, gap: 1.6, most: 40 }, high: { weight: 0, gap: .7, most: 90 } } as const;
/** 滚动弹幕最少隔这么久进来一条，最多推迟这么久；一起来的错开，不挤在一角。 */
const STAGGER_SECONDS = .22, LATE_SECONDS = 1.4;

type Moving = { start: number; end: number; width: number; right: boolean };
/** 前一条的尾巴已经进来，而且后一条在它离开之前追不上。 */
function follows(before: Moving, next: Moving, width: number, gap: number): boolean {
  if (before.right !== next.right) return false;
  const speed = (width + before.width) / SCROLL_SECONDS, faster = (width + next.width) / SCROLL_SECONDS;
  return speed * (next.start - before.start) >= before.width + gap && (faster <= speed || width - faster * (before.end - next.start) >= gap);
}

/** 画面里的弹幕。按高 1、宽 aspect 的画面排，unit 是基准字号占画面高度的多少。 */
function planVideo(comments: readonly DanmakuComment[], options: Readonly<{ aspect: number; unit: number; area: number; density: DanmakuDensity; /** 减少动态：滚动的改成停在顶部。 */ still: boolean }>): PlacedDanmaku[] {
  const { aspect, unit, area, still } = options, { weight, gap, most } = videoDensity[options.density];
  const row = unit * 1.62, pad = unit * .3, rows = Math.max(1, Math.floor((area - pad) / row));
  const count = still ? Math.min(rows, 3) : rows, lanes = Array.from({ length: count }, () => ({ moving: [] as Moving[], until: -Infinity, used: -Infinity }));
  const bottom = Array.from({ length: Math.min(3, Math.max(1, Math.floor(.22 / row))) }, () => -Infinity);
  const placed: PlacedDanmaku[] = [];
  let live: number[] = [], room = most / 4, last = 0, entered = -Infinity, recent = -9;
  // 弹幕少的视频不按权重挑。
  const floor = comments.length < 120 ? 0 : weight;
  for (const { time, mode, size: original, color, text, count: same, weight: score } of comments) {
    if (score < floor) continue;
    live = live.filter(end => end > time);
    // 按匀速放行，一下子来很多时不会先挤满再空一大段。
    room = Math.min(most / 4, room + (time - last) * most / SCROLL_SECONDS);
    last = time;
    if (live.length >= most || room < 1) continue;
    const size = Math.min(1.25, Math.max(.72, original / 25)), label = same > 2 ? `${text} ×${same}` : text, wide = textWidth(label, unit * size);
    const fixed = still || mode === 4 || mode === 5, start = fixed ? time : Math.max(time, entered + STAGGER_SECONDS), end = start + (fixed ? FIXED_SECONDS : SCROLL_SECONDS);
    if (start - time > LATE_SECONDS) continue;
    let at = -1;
    if (mode === 4) {
      at = bottom.findIndex(until => until <= start);
      if (at >= 0) bottom[at] = end;
    } else {
      const next = { start, end, width: wide, right: mode === 6 };
      let best = Infinity;
      lanes.forEach((lane, index) => {
        lane.moving = lane.moving.filter(item => item.end > start);
        if (lane.until > start || (fixed ? lane.moving.length > 0 : !lane.moving.every(item => follows(item, next, aspect, gap * unit * size)))) return;
        // 空得久的优先，空得差不多就靠上；刚进过一条的那行上下先让开。
        const cost = Math.max(lane.used, start - 4) + index * .25 + (Math.abs(index - recent) <= 1 && start - entered < .9 ? 1.6 : 0);
        if (cost < best) { best = cost; at = index; }
      });
      if (at >= 0) {
        lanes[at].used = start;
        if (fixed) lanes[at].until = end; else { lanes[at].moving.push(next); entered = start; recent = at; }
      }
    }
    if (at < 0) continue;
    placed.push({ text: label, color, start, end, move: fixed ? "still" : mode === 6 ? "right" : "left", size, y: mode === 4 ? pad + (at + 1) * row : pad + at * row, low: mode === 4, alpha: 1, speed: 0 });
    live.push(end);
    room -= 1;
  }
  return placed.sort((a, b) => a.start - b.start);
}

/** 近处的大、亮、快，远处的小、淡、慢。 */
const depths = [{ size: 1.18, speed: .064, alpha: .96 }, { size: 1, speed: .052, alpha: .8 }, { size: .84, speed: .042, alpha: .6 }] as const;
/** 每一行的远近，相邻的不一样。 */
const depthOrder = [0, 2, 1, 2, 0, 1, 2, 1] as const;
const pageDensity = { low: { rows: 3, weight: 8, gap: .75 }, mid: { rows: 5, weight: 6, gap: .42 }, high: { rows: 8, weight: 3, gap: .2 } } as const;
/** 每隔这么久挑一次最值得显示的。 */
const PICK_SECONDS = 3;
/** 估算间距时按这么宽算；实际更宽时只会更疏。 */
const PAGE_WIDTH = 560, PAGE_FONT = 17;
/** 飘得慢，提前出发，到它的时间时已经整条走进来。 */
const PAGE_LEAD = .3;

/** 歌词页的氛围弹幕：匀速慢飘，每行速度固定所以不会追尾。只要滚动弹幕，太长的和只有数字符号的不要。 */
function planPage(comments: readonly DanmakuComment[], options: Readonly<{ density: DanmakuDensity; /** 手机上行数少一些。 */ mobile: boolean; still: boolean }>): PlacedDanmaku[] {
  const { mobile, still } = options, { rows: most, weight, gap } = pageDensity[options.density], rows = still ? Math.min(3, most) : mobile ? Math.ceil(most * .6) : most;
  const usable = comments.filter(item => (item.mode === 1 || item.mode === 6) && [...item.text].length <= 24 && /[^\d\p{P}\p{S}\s]/u.test(item.text) && [...item.text].length > 1);
  const floor = usable.length < 80 ? 0 : weight, score = (item: DanmakuComment) => item.weight + Math.min(3, item.count - 1);
  const picked = usable.filter(item => item.weight >= floor)
    .map(item => ({ item, bucket: Math.floor(item.time / PICK_SECONDS), rank: score(item) }))
    .sort((a, b) => a.bucket - b.bucket || b.rank - a.rank || a.item.time - b.item.time);
  const free = Array.from({ length: rows }, () => -Infinity), placed: PlacedDanmaku[] = [];
  picked.forEach(({ item: { text, time, color } }, order) => {
    // 选最早空出来的那行，几行之间自然错开。
    let best = -1;
    free.forEach((until, index) => { if (until <= time - (still ? 0 : PAGE_LEAD / depths[depthOrder[index]].speed) && (best < 0 || until < free[best])) best = index; });
    if (best < 0) return;
    const { size, speed, alpha } = depths[depthOrder[best]], wide = textWidth(text, PAGE_FONT * size) / PAGE_WIDTH;
    // 间距忽大忽小，才像自然飘过来的。
    const loose = gap * (.55 + .9 * (order * .618 % 1)), start = still ? time : time - PAGE_LEAD / speed;
    placed.push({ text, color, start, end: still ? start + STILL_SECONDS : start + (1 + wide) / speed, move: still ? "still" : "left", size, y: (best + .5 + (best % 2 ? .14 : -.1)) / rows, low: false, alpha, speed });
    free[best] = start + (still ? STILL_SECONDS + 3 : (wide + loose) / speed);
  });
  return placed.sort((a, b) => a.start - b.start);
}

/** 这时候左边在哪里。width 是可用宽度，own 是这条实际多宽。 */
function leftAt({ move, start, speed }: PlacedDanmaku, time: number, width: number, own: number): number {
  if (move === "still") return (width - own) / 2;
  const gone = speed ? (time - start) * speed * width : (time - start) / SCROLL_SECONDS * (width + own);
  return move === "right" ? gone - own : width - gone;
}

export { firstAfter, leftAt, planPage, planVideo, textWidth };
export type { PlacedDanmaku };
