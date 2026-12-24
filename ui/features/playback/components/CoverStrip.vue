<script setup lang="ts">
import { shallowRef, watch } from "vue";
import { readCoverStrip, type CoverStrip, type StripTone } from "../cover-colors.ts";

/** 封面自然延伸成整块底图，里面的文字和按钮跟着底图换深浅。 */
const props = defineProps<{ url: string; tone: StripTone }>();
const strip = shallowRef<CoverStrip | null>(null);
watch([() => props.url, () => props.tone], async ([url, tone]) => {
  const next = await readCoverStrip(url, tone);
  if (url === props.url && tone === props.tone) strip.value = next;
}, { immediate: true });
</script>
<template>
  <div class="cover-strip" :data-ink="strip?.ink ?? (tone === 'light' ? 'dark' : 'light')">
    <div class="cover-strip-field" aria-hidden="true"><Transition name="cover-strip"><span v-if="strip" :key="strip.url" :style="{ backgroundImage: `url(${strip.url})` }"></span></Transition></div>
    <slot />
  </div>
</template>
