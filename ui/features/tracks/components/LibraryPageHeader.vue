<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import LibraryCover from "../../library/components/LibraryCover.vue";
import type { CoverTone } from "../../library/cover-art.ts";
import type { TrackRowModel } from "../track-list-model.ts";

defineProps<{
  source: string;
  title: string;
  titleId?: string;
  titleTag?: "h1" | "h2";
  countText?: string;
  countId?: string;
  canPlay: boolean;
  onPlayAll: () => void;
  onShufflePlay: () => void;
  headClass?: string;
  coverShown: boolean;
  coverRows: readonly TrackRowModel[];
  coverLocalArtwork?: boolean;
  coverTone: CoverTone;
  statusId?: string;
  statusText?: string;
  statusHidden?: boolean;
}>();
</script>
<template>
  <header class="list-head library-hero" :class="headClass">
    <LibraryCover :shown="coverShown" :rows="coverRows" :local-artwork="coverLocalArtwork" :tone="coverTone" />
    <div class="library-hero-copy">
      <p class="library-hero-source">{{ source }}</p>
      <component :is="titleTag ?? 'h1'" :id="titleId">{{ title }}</component>
      <p v-if="countText" :id="countId" class="queue-count library-hero-count">{{ countText }}</p>
      <slot name="meta" />
      <div class="library-hero-actions">
        <button type="button" class="ds-btn ds-btn--primary ds-label" :disabled="!canPlay" @click="onPlayAll">
          <Icon name="play" :size="14" /><span>播放全部</span>
        </button>
        <button type="button" class="ds-btn ds-body" :disabled="!canPlay" @click="onShufflePlay">
          <Icon name="shuffle" :size="14" /><span>随机播放</span>
        </button>
        <slot name="extra-actions" />
      </div>
      <p v-if="statusText !== undefined || statusId" :id="statusId" class="search-status" role="status" :hidden="statusHidden">{{ statusText }}</p>
    </div>
  </header>
</template>
