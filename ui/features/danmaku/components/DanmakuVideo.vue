<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from "vue";
import { reducedMotion } from "../../../platform/viewport.ts";
import type { VideoCallbacks } from "../../video/video-port.ts";
import { leftAt, planVideo } from "../danmaku-layout.ts";
import type { DanmakuComment } from "../danmaku-list.ts";
import { startDanmakuPainter } from "../danmaku-painter.ts";
import type { DanmakuSnapshot } from "../danmaku-state.ts";

/** 画面里的弹幕：B 站原来的颜色和三种位置。换档时画布跟着画面变大变小，行不变。 */
const props = defineProps<{
  comments: readonly DanmakuComment[]; settings: DanmakuSnapshot["video"]; playing: boolean; /** 声音每次报时都会变。 */ pulse: number; audio: () => ReturnType<VideoCallbacks["audio"]>;
  /** 画面的宽高比；同一个视频在各档里不变。 */
  aspect: number;
  mobile: boolean;
  /** 底部有歌词时让出这么多（占画面高度），固定在底部的弹幕挪到它上面。 */
  reserve: number;
}>();
const canvas = useTemplateRef<HTMLCanvasElement>("canvas");
const scales = { small: .8, normal: 1, large: 1.25 }, shares = { quarter: .25, half: .5, full: .76 };
/** 基准字号占画面高度的多少，和实际画多大。大屏上字不再跟着长，只会更疏。 */
const unit = () => (props.mobile ? .062 : .045) * scales[props.settings.size];
let painter: ReturnType<typeof startDanmakuPainter> | null = null, observer: ResizeObserver | null = null;
let width = 0, height = 0, lift = 0, drawnAt = 0;

function plan(): void {
  const { area, density } = props.settings;
  painter?.show(planVideo(props.comments, { aspect: props.aspect, unit: unit(), area: shares[area], density, still: reducedMotion() }));
}
function measure(): void {
  const host = canvas.value;
  if (!host) return;
  width = host.clientWidth;
  height = host.clientHeight;
  painter?.resize(width, height);
}
onMounted(() => {
  if (!canvas.value) return;
  lift = props.reserve;
  painter = startDanmakuPainter(canvas.value, {
    audio: props.audio,
    before() {
      const now = performance.now(), step = Math.min(1, (now - drawnAt) / 160);
      drawnAt = now;
      lift = Math.abs(props.reserve - lift) < .002 ? props.reserve : lift + (props.reserve - lift) * step;
      return lift !== props.reserve;
    },
    size: item => Math.min(34, Math.max(11.5, height * unit())) * item.size,
    spot: (item, time, own) => ({ x: leftAt(item, time, width, own), y: item.low ? height * (1 - lift - item.y) : height * item.y, alpha: 1 }),
  });
  painter.fade(props.settings.opacity / 100);
  plan();
  observer = new ResizeObserver(measure);
  observer.observe(canvas.value);
  measure();
});
watch(() => [props.comments, props.settings.size, props.settings.area, props.settings.density, props.aspect, props.mobile], plan, { flush: "post" });
watch(() => props.settings.opacity, opacity => painter?.fade(opacity / 100), { flush: "post" });
watch(() => [props.playing, props.pulse, props.reserve], () => painter?.check(), { flush: "post" });
onBeforeUnmount(() => { observer?.disconnect(); painter?.dispose(); });
</script>
<template>
  <canvas ref="canvas" class="danmaku-video" aria-hidden="true"></canvas>
</template>
