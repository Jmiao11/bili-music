<script setup lang="ts">
import { computed } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { HomeSnapshot } from "../../../store/app-state.ts";
import DsButton from "../../../shared/DsButton.vue";
import CoverImage from "../../library/components/CoverImage.vue";
import { formatAiGeneratedDate } from "../home-view.ts";

/** AI 推荐：一行写着你的描述、数量和生成时间，可以直接播放。 */
const props = defineProps<{
  home: HomeSnapshot;
  day: number;
  onPlay: () => void;
  onOpen: () => void;
  openRef: (node: HTMLButtonElement | null) => void;
}>();
const count = computed(() => props.home.recommendations.length);
const covers = computed(() => props.home.recommendations.filter(track => track.thumbnailUrl).slice(0, 3).reverse());
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <section class="home-ai" data-feed="ai" aria-labelledby="home-ai-title">
    <div class="home-ai-art" aria-hidden="true">
      <span v-for="(track, index) in covers" :key="track.bvid" class="home-cover" :style="{ '--back': covers.length - 1 - index }"><CoverImage :src="track.thumbnailUrl" bucket="wide" /></span>
      <Icon v-if="!covers.length" name="sparkles" :size="22" />
    </div>
    <div class="home-ai-copy">
      <h2 id="home-ai-title" class="home-ai-title" :title="home.description || undefined">{{ count ? home.description || '按你的听歌记录挑的' : '现在想听点什么？' }}</h2>
      <p class="home-ai-meta ds-caption">{{ count ? `AI 推荐 · ${count} 首 · ${formatAiGeneratedDate(home.generatedAt, day)}生成` : 'AI 推荐 · 用一句话说说心情或场景，AI 帮你挑歌' }}</p>
    </div>
    <DsButton v-sync class="home-ai-open" :button-ref="openRef" :variant="count ? 'quiet' : undefined" @click="onOpen">{{ count ? '换个说法' : '去生成' }}</DsButton>
    <DsButton v-if="count" class="home-ai-play" @click="onPlay"><Icon name="play" class="is-solid" :size="14" />播放</DsButton>
  </section>
</template>
