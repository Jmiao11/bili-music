<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from "vue";
import { reducedMotion } from "../../../platform/viewport.ts";
import type { VideoCallbacks } from "../../video/video-port.ts";
import { planVideo } from "../danmaku-layout.ts";
import type { DanmakuComment } from "../danmaku-list.ts";
import { startDanmakuPainter } from "../danmaku-painter.ts";
import type { DanmakuSnapshot } from "../danmaku-state.ts";

/** 画面里的弹幕：B 站原来的颜色和三种位置。 */
const props = defineProps<{ comments: readonly DanmakuComment[]; settings: DanmakuSnapshot["video"]; full: boolean; playing: boolean; /** 声音每次报时都会变。 */ pulse: number; audio: VideoCallbacks["audio"] }>();
const canvas = useTemplateRef<HTMLCanvasElement>("canvas");
const scales = { small: .8, normal: 1, large: 1.25 }, shares = { quarter: .25, half: .5, full: 1 };
let painter: ReturnType<typeof startDanmakuPainter> | null = null, observer: ResizeObserver | null = null;

function plan(): void {
  const host = canvas.value;
  if (!host || !painter) return;
  const { clientWidth: width, clientHeight: height } = host, { size, area, density, opacity } = props.settings;
  painter.show({ placed: planVideo(props.comments, { width, height, scale: scales[size], area: shares[area], density, still: reducedMotion() }), width, height, opacity: opacity / 100 });
}
onMounted(() => {
  if (!canvas.value) return;
  painter = startDanmakuPainter(canvas.value, { audio: props.audio, original: true });
  observer = new ResizeObserver(plan);
  observer.observe(canvas.value);
  plan();
});
watch(() => [props.comments, props.settings, props.full], plan, { flush: "post" });
watch(() => [props.playing, props.pulse], () => painter?.check(), { flush: "post" });
onBeforeUnmount(() => { observer?.disconnect(); painter?.dispose(); });
</script>
<template>
  <canvas ref="canvas" class="danmaku-video" aria-hidden="true"></canvas>
</template>
