<script setup lang="ts">
import { computed } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { HomeSnapshot } from "../../../store/app-state.ts";
import DsButton from "../../../shared/DsButton.vue";
import CoverImage from "../../library/components/CoverImage.vue";
import CoverStrip from "../../playback/components/CoverStrip.vue";
import { formatAiGeneratedDate } from "../home-view.ts";

/** AI 推荐横幅：写着你的描述、数量和生成时间，可以直接播放。 */
const props = defineProps<{
  home: HomeSnapshot;
  day: number;
  tone: "light" | "dark";
  onPlay: () => void;
  onOpen: () => void;
  openRef: (node: HTMLButtonElement | null) => void;
}>();
const count = computed(() => props.home.recommendations.length);
const covers = computed(() => props.home.recommendations.filter(track => track.thumbnailUrl).slice(0, 4));
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <CoverStrip v-sync class="home-ai" data-feed="ai" :url="covers[0]?.thumbnailUrl ?? ''" :tone="tone">
    <div class="home-ai-copy">
      <p class="ds-caption"><Icon name="sparkles" :size="14" /><b>AI 推荐</b></p>
      <h2 class="home-ai-title" :title="home.description || undefined">{{ count ? home.description || '按你的听歌记录挑的' : '现在想听点什么？' }}</h2>
      <p class="home-ai-meta ds-caption">{{ count ? `${count} 首 · ${formatAiGeneratedDate(home.generatedAt, day)}生成` : '用一句话说说心情或场景，AI 帮你挑歌' }}</p>
      <div class="home-spotlight-actions">
        <DsButton v-if="count" variant="solid" @click="onPlay"><Icon name="play" class="is-solid" :size="14" />播放</DsButton>
        <DsButton v-sync :button-ref="openRef" :variant="count ? 'quiet' : 'solid'" @click="onOpen">{{ count ? '换个说法' : '去生成' }}</DsButton>
      </div>
    </div>
    <div class="home-ai-art" aria-hidden="true"><span v-for="track in covers" :key="track.bvid" class="home-cover"><CoverImage :src="track.thumbnailUrl" bucket="wide" /></span></div>
  </CoverStrip>
</template>
