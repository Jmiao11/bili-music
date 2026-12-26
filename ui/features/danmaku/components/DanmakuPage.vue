<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from "vue";
import { reducedMotion } from "../../../platform/viewport.ts";
import type { Box } from "../../immersive/picture.ts";
import type { VideoCallbacks } from "../../video/video-port.ts";
import { leftAt, planPage } from "../danmaku-layout.ts";
import type { DanmakuComment } from "../danmaku-list.ts";
import { startDanmakuPainter } from "../danmaku-painter.ts";
import type { DanmakuDensity } from "../danmaku-state.ts";

/** 没有视频画面时的氛围弹幕：从封面上和它周围的空白处飘过，不进歌词一栏，不压歌名和按钮。 */
const props = defineProps<{
  comments: readonly DanmakuComment[]; density: DanmakuDensity; mobile: boolean; playing: boolean; pulse: number; audio: () => ReturnType<VideoCallbacks["audio"]>;
  /** 封面现在的位置，换档途中每帧都在变。 */
  picture: () => Box | null;
  full: boolean;
  /** 版式的样子；变了就重新量歌词一栏从哪里开始。 */
  layout: string;
}>();
const canvas = useTemplateRef<HTMLCanvasElement>("canvas");
/** 靠近边界这么宽的一段里，整条一起淡掉，不把字切断。 */
const SOFT = 90;
let painter: ReturnType<typeof startDanmakuPainter> | null = null, observer: ResizeObserver | null = null;
/** 可以飘的范围：右边到歌词为止，上下从标题栏到封面底部。goal 是版式定下来的，area 每帧往它靠。 */
type Area = { right: number; top: number; bottom: number };
let width = 0, height = 0, right = 0, ceiling = 54, area: Area | null = null, drawnAt = 0, movedAt = 0, seen: Box | null = null;

function goal(): Area {
  const box = props.picture(), top = props.full && props.mobile && box ? box.y : ceiling;
  return { right, top, bottom: Math.max(top + 60, (box ? box.y + box.h : height) - (props.mobile ? 58 : 50)) };
}
function before(): boolean {
  const now = performance.now(), next = goal(), step = Math.min(1, (now - drawnAt) / 140);
  drawnAt = now;
  // 换档途中封面一直在动；暂停时也要跟到它停稳。
  const box = props.picture();
  if (box !== seen) { seen = box; movedAt = now; }
  if (!area) { area = next; return true; }
  const last = area, near = (key: keyof Area) => Math.abs(next[key] - last[key]) < .5 ? next[key] : last[key] + (next[key] - last[key]) * step;
  area = { right: near("right"), top: near("top"), bottom: near("bottom") };
  return now - movedAt < 250 || area.right !== next.right || area.bottom !== next.bottom;
}
function measure(): void {
  const host = canvas.value;
  if (!host) return;
  const origin = host.getBoundingClientRect(), box = props.picture();
  width = host.clientWidth;
  height = host.clientHeight;
  const handle = props.mobile ? host.closest("#immersive-player")?.querySelector(".immersive-header")?.getBoundingClientRect() : null;
  // 全屏时左上角是歌名。
  ceiling = handle?.height ? handle.bottom - origin.top + 4 : props.full ? 116 : 54;
  // 歌词、评论和匹配面板在右边时到它为止；在下面时（窄窗、手机）整个宽度都能用。
  const beside = [...host.closest("#immersive-player")?.querySelectorAll<HTMLElement>(".lyrics-pane, .bili-comments:not([hidden])") ?? []]
    .map(pane => pane.getBoundingClientRect()).filter(pane => pane.width > 0 && pane.left - origin.left > width * .35 && (!box || pane.top - origin.top < box.y + box.h * .7));
  right = Math.min(width, ...beside.map(pane => pane.left - origin.left - 12));
  movedAt = performance.now();
  painter?.resize(width, height);
}
function spot(item: Parameters<typeof leftAt>[0], time: number, own: number) {
  const { right: end, top, bottom } = area ?? goal(), x = leftAt(item, time, end, own), y = top + (bottom - top) * item.y - 14;
  // 左上角是「收起」，那几行提前淡出。
  const left = y < 92 && !props.mobile ? 122 : 6, clamp = (value: number) => Math.min(1, Math.max(0, value));
  return { x, y, alpha: item.move === "still" ? 1 : clamp((end - x - own) / SOFT) * clamp((x - left) / SOFT) };
}
function plan(): void { painter?.show(planPage(props.comments, { density: props.density, mobile: props.mobile, still: reducedMotion() })); }
onMounted(() => {
  if (!canvas.value) return;
  painter = startDanmakuPainter(canvas.value, {
    audio: props.audio, before, spot, cover: props.picture,
    size: item => (props.mobile ? 15 : Math.min(26, Math.max(16, width * .0128))) * item.size,
  });
  measure();
  plan();
  observer = new ResizeObserver(measure);
  observer.observe(canvas.value);
});
watch(() => [props.comments, props.density, props.mobile], plan, { flush: "post" });
watch(() => props.layout, measure, { flush: "post" });
watch(() => [props.playing, props.pulse], () => painter?.check(), { flush: "post" });
onBeforeUnmount(() => { observer?.disconnect(); painter?.dispose(); });
</script>
<template>
  <canvas ref="canvas" class="danmaku-page" aria-hidden="true"></canvas>
</template>
