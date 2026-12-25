// 视频里的分行和不追尾判断移植自 https://github.com/licpp/BiliMusic-Desktop 的 danmakuLayout.ts。
// MIT License, Copyright (c) 2026 BiliMusic Contributors.
import type { DanmakuComment } from "./danmaku-list.ts";
import type { DanmakuDensity } from "./danmaku-state.ts";

/** 一条弹幕什么时候、在哪里出现。位置只由声音时间算出，拖动、换大小、换地方都不会错位。 */
type PlacedDanmaku = Readonly<{
  text: string; color: number; size: number; width: number; alpha: number;
  start: number; end: number;
  /** start 时左边的位置，和每秒移动多少（往左是负的，0 是停在原地）。 */
  x: number; y: number; velocity: number;
}>;
type PageLane = Readonly<{ y: number; size: number; speed: number; alpha: number; /** 静态显示时居中的位置。 */ center: number }>;

const SCROLL_SECONDS = 8, FIXED_SECONDS = 4, STILL_SECONDS = 7;

/** 估算宽度，不逐条量字；宁可略宽。 */
function textWidth(text: string, size: number): number {
  let em = 0;
  for (const char of text) { const code = char.codePointAt(0) ?? 0; em += code > 0xffff ? 1.35 : code > 0x2e7f ? 1 : code > 0xff ? .9 : code >= 65 && code <= 90 ? .72 : .58; }
  return em * size + size * .3;
}
const positionAt = (item: PlacedDanmaku, time: number) => item.x + item.velocity * (time - item.start);

/** 第一条 start 晚于 time 的序号；placed 按 start 排好。 */
function firstAfter(placed: readonly PlacedDanmaku[], time: number): number {
  let low = 0, high = placed.length;
  while (low < high) { const middle = (low + high) >>> 1; if (placed[middle].start <= time) low = middle + 1; else high = middle; }
  return low;
}

const videoDensity = { low: { weight: 8, gap: 3.5, most: 16 }, mid: { weight: 4, gap: 1.6, most: 40 }, high: { weight: 0, gap: .7, most: 90 } } as const;

function planVideo(comments: readonly DanmakuComment[], options: Readonly<{ width: number; height: number; scale: number; area: number; density: DanmakuDensity; /** 减少动态：滚动的改成停在顶部。 */ still: boolean }>): PlacedDanmaku[] {
  const { width, height, still } = options, { weight, gap, most } = videoDensity[options.density];
  const base = Math.min(30, Math.max(13, height * .042)) * options.scale, row = base * 1.62, pad = base * .3;
  const rows = Math.max(1, Math.floor((height * options.area - pad) / row)), low = Math.min(3, Math.max(1, Math.floor(height * .22 / row)));
  if (width <= 0 || height < row) return [];
  const top: PlacedDanmaku[][] = Array.from({ length: still ? Math.min(rows, 3) : rows }, () => []), bottom: PlacedDanmaku[][] = Array.from({ length: low }, () => []);
  const placed: PlacedDanmaku[] = [];
  let live: number[] = [], room = most / 4, last = 0;
  // 弹幕少的视频不按权重挑。
  const floor = comments.length < 120 ? 0 : weight;
  for (const { time, mode, size: original, color, text, count, weight: score } of comments) {
    if (score < floor) continue;
    live = live.filter(end => end > time);
    // 按匀速放行，一下子来很多时不会先挤满再空一大段。
    room = Math.min(most / 4, room + (time - last) * most / SCROLL_SECONDS);
    last = time;
    if (live.length >= most || room < 1) continue;
    const size = base * Math.min(1.25, Math.max(.72, original / 25)), label = count > 2 ? `${text} ×${count}` : text;
    const wide = textWidth(label, size), fixed = still || mode === 4 || mode === 5, reverse = mode === 6;
    const speed = (width + wide) / SCROLL_SECONDS;
    const next = { text: label, color, size, width: wide, alpha: 1, start: time, end: time + (fixed ? FIXED_SECONDS : SCROLL_SECONDS),
      x: fixed ? (width - wide) / 2 : reverse ? -wide : width, velocity: fixed ? 0 : reverse ? speed : -speed };
    const lanes = mode === 4 ? bottom : top;
    const at = lanes.findIndex((lane, index) => { lanes[index] = lane.filter(item => item.end > time); return lanes[index].every(item => follows(item, next, width, gap * size)); });
    if (at < 0) continue;
    const item = { ...next, y: mode === 4 ? height - pad - (at + 1) * row : pad + at * row };
    lanes[at].push(item);
    placed.push(item);
    live.push(item.end);
    room -= 1;
  }
  return placed;
}
/** 前一条的尾巴已经进来，而且后一条在它离开之前追不上。 */
function follows(before: PlacedDanmaku, next: Omit<PlacedDanmaku, "y">, width: number, gap: number): boolean {
  if (!before.velocity || Math.sign(before.velocity) !== Math.sign(next.velocity)) return false;
  const speed = Math.abs(before.velocity), faster = Math.abs(next.velocity);
  return speed * (next.start - before.start) >= before.width + gap && (faster <= speed || width - faster * (before.end - next.start) >= gap);
}

const pageDensity = { low: { weight: 8, gap: 420 }, mid: { weight: 6, gap: 240 }, high: { weight: 3, gap: 110 } } as const;
/** 每隔这么久挑一次最值得显示的。 */
const PICK_SECONDS = 3;

/** 氛围弹幕：匀速慢飘，每行速度固定所以不会追尾。只要滚动弹幕，太长的和只有数字符号的不要。 */
function planPage(comments: readonly DanmakuComment[], options: Readonly<{ width: number; lanes: readonly PageLane[]; density: DanmakuDensity; still: boolean }>): PlacedDanmaku[] {
  const { width, lanes, still } = options, { weight } = pageDensity[options.density], gap = Math.min(pageDensity[options.density].gap, width * .4);
  const usable = comments.filter(item => (item.mode === 1 || item.mode === 6) && [...item.text].length <= 24 && /[^\d\p{P}\p{S}\s]/u.test(item.text) && [...item.text].length > 1);
  const floor = usable.length < 80 ? 0 : weight, score = (item: DanmakuComment) => item.weight + Math.min(3, item.count - 1);
  const picked = usable.filter(item => item.weight >= floor)
    .map(item => ({ item, bucket: Math.floor(item.time / PICK_SECONDS), rank: score(item) }))
    .sort((a, b) => a.bucket - b.bucket || b.rank - a.rank || a.item.time - b.item.time);
  const free = lanes.map(() => -Infinity), placed: PlacedDanmaku[] = [];
  for (const { item: { text, time, color } } of picked) {
    // 选最早空出来的那行，几行之间自然错开。
    let best = -1;
    lanes.forEach((lane, index) => {
      if (free[index] <= time - (still ? 0 : lead(width, lane)) && (best < 0 || free[index] < free[best])) best = index;
    });
    if (best < 0) continue;
    const { size, speed, alpha, center, y } = lanes[best], wide = textWidth(text, size);
    const start = still ? time : time - lead(width, lanes[best]);
    placed.push(still ? { text, color, size, alpha, width: wide, y, start, end: start + STILL_SECONDS, x: center - wide / 2, velocity: 0 }
      : { text, color, size, alpha, width: wide, y, start, end: start + (width + wide) / speed, x: width, velocity: -speed });
    free[best] = still ? start + STILL_SECONDS + gap / 60 : start + (wide + gap) / speed;
  }
  return placed.sort((a, b) => a.start - b.start);
}
/** 飘得慢，提前出发，到它的时间时已经走进来一截，看得清。 */
const lead = (width: number, lane: PageLane) => width * .22 / lane.speed;

export { firstAfter, planPage, planVideo, positionAt, textWidth };
export type { PageLane, PlacedDanmaku };
