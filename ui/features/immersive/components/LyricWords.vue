<script setup lang="ts">
import { computed, onUnmounted, shallowRef } from "vue";
import { readLyricFrame, subscribeLyricFrame } from "../lyric-frame.ts";

/** 正在唱的这一句。逐帧进度只在这里读，每帧只重画这几个字，不带动整个歌词列表。 */
const props = defineProps<{ words: readonly { text: string }[]; index: number }>();
const frame = shallowRef(readLyricFrame());
onUnmounted(subscribeLyricFrame(() => { frame.value = readLyricFrame(); }));

const sung = computed(() => props.words.map((_, at) => frame.value.activeIndex === props.index ? frame.value.wordProgress[at] ?? 0 : 0));
function wordStyle(progress: number): Record<string, string> {
  return { "--word-p": progress.toFixed(4), "--word-lift": (progress > 0 && progress < 1 ? Math.sin(progress * Math.PI) : 0).toFixed(3) };
}
</script>
<template>
  <span class="lyrics-line-text lyrics-line-words">
    <span
      v-for="(word, at) in words"
      :key="at"
      class="lyric-word"
      :class="{ 'is-sung': sung[at] >= 1, 'is-singing': sung[at] > 0 && sung[at] < 1 }"
      :style="wordStyle(sung[at])"
    >{{ word.text }}</span>
  </span>
</template>
