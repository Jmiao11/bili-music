<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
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
  /** 三张封面叠放，只有「我喜欢的」用。 */
  coverStacked?: boolean;
  statusId?: string;
  statusText?: string;
  statusHidden?: boolean;
}>();
</script>
<template>
  <header class="library-hero" :class="headClass">
    <LibraryCover :shown="coverShown" :rows="coverRows" :local-artwork="coverLocalArtwork" :tone="coverTone" :stacked="coverStacked" />
    <div class="library-hero-copy">
      <p class="library-hero-source ds-caption">{{ source }}</p>
      <component :is="titleTag ?? 'h1'" :id="titleId" class="ds-list-title" :title="title">{{ title }}</component>
      <p v-if="countText" :id="countId" class="library-hero-meta ds-body">{{ countText }}</p>
      <slot name="meta" />
      <p v-if="statusText !== undefined || statusId" :id="statusId" class="library-hero-status ds-caption" role="status" :hidden="statusHidden">{{ statusText }}</p>
      <div class="library-hero-actions">
        <DsButton variant="solid" :disabled="!canPlay" @click="onPlayAll">
          <Icon name="play" class="is-solid" :size="14" /><span>播放</span>
        </DsButton>
        <DsButton class="library-shuffle" title="随机播放" :disabled="!canPlay" @click="onShufflePlay">
          <Icon name="shuffle" :size="14" /><span>随机播放</span>
        </DsButton>
        <slot name="extra-actions" />
      </div>
    </div>
  </header>
</template>
