<script setup lang="ts">
import { onBeforeUnmount, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from "vue";
import type { VideoCallbacks } from "../video-port.ts";
import { startVideoSync } from "../video-sync.ts";

/** 静音画面，只跟着声音走。地址变了由外面换 key 重建；卸载就是停止加载并释放解码器。 */
const props = defineProps<{ src: string; suspended: boolean; playing: boolean; /** 声音每次报时都会变。 */ pulse: number; /** 外面的框比例固定，和画面不一定相同。 */ fixed: boolean; callbacks: VideoCallbacks }>();
const emit = defineEmits<{ ratio: [ratio: number] }>();
const element = useTemplateRef<HTMLVideoElement>("element");
/** 和封面差不多宽的画面铺满；竖屏和老的 4:3 完整显示。 */
const fills = shallowRef(true);
let sync: ReturnType<typeof startVideoSync> | null = null;

function measure(): void {
  const { videoWidth = 0, videoHeight = 0 } = element.value ?? {};
  if (!videoHeight) return;
  fills.value = videoWidth / videoHeight > 1.45 && videoWidth / videoHeight < 1.95;
  emit("ratio", videoWidth / videoHeight);
}
onMounted(() => {
  if (!element.value) return;
  const { audio, shown, failed, healthy } = props.callbacks;
  sync = startVideoSync(element.value, props.src, { audio, onVisible: shown, onFailed: failed, onHealthy: healthy });
});
watch(() => props.suspended, suspended => sync?.suspend(suspended), { flush: "post" });
watch(() => [props.playing, props.pulse], () => sync?.check(), { flush: "post" });
onBeforeUnmount(() => sync?.dispose());
// 展开歌词会局部卸载画面。等 Vue 更新完子树再改 store，避免同步根渲染重入。
onUnmounted(() => props.callbacks.shown(false));
</script>
<template>
  <video ref="element" class="video-layer" :class="{ 'is-filling': fills || !fixed }" muted playsinline disablepictureinpicture preload="auto" tabindex="-1" aria-hidden="true" @resize="measure"></video>
</template>
