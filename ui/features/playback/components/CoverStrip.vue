<script setup lang="ts">
import { shallowRef, watch } from "vue";
import { readCoverStrip, type CoverStrip, type StripTone } from "../cover-colors.ts";

/** 封面自然延伸成整块底图，里面的文字和按钮跟着底图换深浅。 */
const props = defineProps<{ url: string; tone: StripTone; /** 贴着封面右缘的镜像，和封面用同一个地址，不多请求。 */ mirror?: string }>();
const strip = shallowRef<CoverStrip | null>(null);
watch([() => props.url, () => props.tone], async ([url, tone]) => {
  const next = await readCoverStrip(url, tone);
  if (url === props.url && tone === props.tone) strip.value = next;
}, { immediate: true });
// 插槽里的封面要跟这一层同步更新。
const vSync = {};
</script>
<template>
  <div class="cover-strip" :data-ink="strip?.ink ?? 'light'">
    <div class="cover-strip-field" aria-hidden="true"><Transition name="cover-strip"><span v-if="strip" :key="strip.url" :style="{ backgroundImage: `url(${strip.url})` }"></span></Transition></div>
    <Transition v-sync name="cover-strip"><div v-if="url" :key="url" class="cover-strip-art"><slot name="art" /><img class="cover-strip-mirror" :src="mirror || url" alt="" aria-hidden="true" draggable="false" referrerpolicy="no-referrer" /></div></Transition>
    <slot />
  </div>
</template>
