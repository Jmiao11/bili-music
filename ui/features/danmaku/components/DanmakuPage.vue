<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from "vue";
import { reducedMotion } from "../../../platform/viewport.ts";
import type { VideoCallbacks } from "../../video/video-port.ts";
import { planPage, textWidth, type PageLane } from "../danmaku-layout.ts";
import type { DanmakuComment } from "../danmaku-list.ts";
import { startDanmakuPainter, type Zone } from "../danmaku-painter.ts";
import type { DanmakuDensity } from "../danmaku-state.ts";

/** 歌词页的氛围弹幕：画在背景和内容之间，只走最空的几行，从文字背后经过时隐去，正在唱的那句附近完全不放。 */
const props = defineProps<{
  comments: readonly DanmakuComment[]; density: DanmakuDensity; mobile: boolean; playing: boolean; pulse: number; audio: VideoCallbacks["audio"];
  /** 版式的样子：评论、匹配面板、居中等变了就重新量。 */
  layout: string;
}>();
const canvas = useTemplateRef<HTMLCanvasElement>("canvas");
let painter: ReturnType<typeof startDanmakuPainter> | null = null, observer: ResizeObserver | null = null, settled: ReturnType<typeof setTimeout> | undefined;

/** 当前句在歌词区里停住的高度，和 lyrics.ts 的 lineAnchor 一致。 */
const LINE_ANCHOR = .42;
const lines = { low: 2, mid: 3, high: 5 }, STEP = 38;
const near = { size: 16, speed: 46, alpha: .5 }, far = { size: 13.5, speed: 33, alpha: .34 };

function rects(selector: string): DOMRect[] {
  const host = canvas.value, origin = host?.getBoundingClientRect();
  if (!host || !origin) return [];
  return [...host.closest("#app")?.querySelectorAll<HTMLElement>(selector) ?? []].filter(node => node.offsetParent !== null || node.getClientRects().length > 0)
    .map(node => node.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0).map(box => new DOMRect(box.x - origin.x, box.y - origin.y, box.width, box.height));
}
const around = (box: DOMRect, space: number, hide: number): Zone => ({ x: box.x - space, y: box.y - space, width: box.width + space * 2, height: box.height + space * 2, hide });

function measure(width: number, height: number): { zones: Zone[]; lanes: PageLane[] } {
  const [cover] = rects(".immersive-art-box"), centre = (y: number) => ({ y, center: width / 2 });
  if (props.mobile) {
    // 手机只在封面上方留一两行，位置由封面和把手之间的空当决定。
    const [handle] = rects(".immersive-header"), top = (handle?.bottom ?? 0) + 4, room = (cover?.top ?? 0) - 6 - top, count = Math.max(1, Math.min(props.density === "low" ? 1 : 2, Math.floor(room / 28)));
    return { zones: [], lanes: Array.from({ length: count }, (_, index) => ({ ...centre((cover?.top ?? 0) - 4 - (index + 1) * 28), ...(index ? far : near) })) };
  }
  const zones = [
    ...rects(".immersive-track, .immersive-controls, #close-immersive-button, .window-controls, .lyrics-toolbar-row, .immersive-centered-footer").map(box => around(box, 16, 1)),
    ...rects(".bili-comments:not([hidden]), .lyrics-match.is-panel-open, .lyrics-status-banner").map(box => around(box, 16, 1)),
    ...rects(".lyrics-plain-view, .lyrics-lines.mode-full, .lyrics-empty").map(box => around(box, 16, 1)),
    ...cover ? [around(cover, 14, 1)] : [],
  ];
  const [words] = rects(".lyrics-lines:not(.mode-full)");
  if (words) zones.push({ x: words.x - 28, y: words.y - 30, width: Math.min(words.width, longestLine()) + 72, height: words.height + 60, hide: 1 });
  const sung = words && { from: words.y + words.height * LINE_ANCHOR - 62, to: words.y + words.height * LINE_ANCHOR + 62 };
  // 每个高度看有多宽是真正空着的，挑最空的几行；一样空时离已选的越远越好，上下都有。
  const rows: { y: number; open: number; center: number }[] = [];
  for (let y = 52; y + 30 < height; y += 6) {
    if (sung && y + 28 > sung.from && y < sung.to) continue;
    let open = 0, best = 0, center = width / 2, run = 0;
    for (let x = 12; x < width; x += 24) {
      const clear = 1 - zones.reduce((most, zone) => x > zone.x && x < zone.x + zone.width && y + 24 > zone.y && y < zone.y + zone.height ? Math.max(most, zone.hide) : most, 0);
      open += clear;
      run = clear > .3 ? run + 1 : 0;
      if (run > best) { best = run; center = x - run * 12; }
    }
    rows.push({ y, open: open / (width / 24), center });
  }
  const lanes: PageLane[] = [];
  while (lanes.length < lines[props.density]) {
    const apart = (row: { y: number }) => lanes.reduce((least, lane) => Math.min(least, Math.abs(lane.y - row.y)), height);
    const [row] = rows.filter(row => row.open >= .34 && apart(row) >= STEP).sort((a, b) => Math.round(b.open * 8) - Math.round(a.open * 8) || apart(b) - apart(a) || a.y - b.y);
    if (!row) break;
    lanes.push({ y: row.y, center: row.center, ...(lanes.length % 2 ? far : near) });
  }
  return { zones, lanes };
}
/** 最长一句大约多宽。歌词靠左排，右边空着的地方可以放弹幕；字号取当前句的，估算偏宽。 */
function longestLine(): number {
  const nodes = [...canvas.value?.closest("#app")?.querySelectorAll<HTMLElement>(".lyrics-line") ?? []];
  if (!nodes.length) return 0;
  const size = Number.parseFloat(getComputedStyle(nodes[0]).fontSize) || 26;
  return Math.max(...nodes.flatMap(node => [...node.children].map(part => textWidth(part.textContent ?? "", part.className.includes("translation") ? size * .62 : size))));
}
/** 当前句换行时会滑过来，一路都让开。 */
function sungLine(): Zone | null {
  const [line] = props.mobile ? [] : rects(".lyrics-lines:not(.mode-full) .lyrics-line.is-active");
  return line ? { x: line.x - 24, y: line.y - 16, width: line.width + 24, height: line.height + 32, hide: 1 } : null;
}
function plan(): void {
  const host = canvas.value;
  if (!host || !painter) return;
  const { clientWidth: width, clientHeight: height } = host, { zones, lanes } = measure(width, height);
  painter.show({ placed: planPage(props.comments, { width, lanes, density: props.density, still: reducedMotion() }), width, height, opacity: 1, zones });
}
/** 版式变化有过渡，停稳后再量一次。 */
function replan(): void {
  plan();
  clearTimeout(settled);
  settled = setTimeout(plan, 750);
}
onMounted(() => {
  if (!canvas.value) return;
  painter = startDanmakuPainter(canvas.value, { audio: props.audio, original: false, focus: sungLine });
  observer = new ResizeObserver(replan);
  observer.observe(canvas.value);
  replan();
});
watch(() => [props.comments, props.density, props.layout, props.mobile], replan, { flush: "post" });
watch(() => [props.playing, props.pulse], () => painter?.check(), { flush: "post" });
onBeforeUnmount(() => { clearTimeout(settled); observer?.disconnect(); painter?.dispose(); });
</script>
<template>
  <canvas ref="canvas" class="danmaku-page" aria-hidden="true"></canvas>
</template>
