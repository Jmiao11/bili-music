<script setup lang="ts">
import type { QueueDrawerRow } from "../queue-drawer-view.ts";
import { formatDuration, displaySongTitle, normalizeDisplayTitle, songArtist, songTitle } from "../../../shared/track-utils.ts";
import Icon from "../../../app/components/Icon.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import CoverImage from "../../library/components/CoverImage.vue";
defineProps<{ row: QueueDrawerRow; index: number; embedded?: boolean; expanded: boolean; playing?: boolean; cached?: boolean; batchSelection?: boolean; toggle: (row: QueueDrawerRow) => void; choose: (index: number, event?: MouseEvent) => void }>();
</script>
<template>
  <button type="button" class="queue-track" :data-queue-index="index" :aria-current="row.active ? 'true' : undefined" @click="choose(index, $event)">
    <template v-if="row.entry.collection"><span v-if="row.selected && batchSelection" class="track-select-indicator is-checked queue-collection-check" aria-hidden="true"><Icon name="checked" /></span><span class="queue-title" :title="normalizeDisplayTitle(row.entry.title)">{{ normalizeDisplayTitle(row.entry.title) }}</span><span class="queue-meta">合集 {{ row.entry.collection.data.videoCount }}</span></template>
    <template v-else>
      <span class="queue-index">
        <span v-if="row.selected && batchSelection" class="track-select-indicator is-checked" aria-hidden="true"><Icon name="checked" /></span>
        <span v-else-if="row.active" class="eq queue-eq" :class="{ 'is-paused': !playing }" role="img" aria-label="正在播放"><span></span><span></span><span></span></span>
        <span v-else class="queue-number">{{ index + 1 }}</span>
      </span>
      <CoverImage :src="row.entry.thumbnailUrl" bucket="thumb" :draggable="false" placeholder-class="queue-cover" />
      <span class="queue-text">
        <span class="queue-title" :title="displaySongTitle(songTitle(row.entry))">{{ displaySongTitle(songTitle(row.entry)) }}</span>
        <span class="queue-meta" :title="songArtist(row.entry)"><template v-if="embedded"><span class="queue-artist">{{ songArtist(row.entry) }}</span> · {{ formatDuration(row.entry.durationSeconds) }}</template><template v-else>{{ songArtist(row.entry) }}</template></span>
      </span>
      <span v-if="cached" class="track-cached" title="已缓存,可离线播放"><Icon name="cached" /></span>
      <span v-if="!embedded" class="queue-meta queue-duration">{{ formatDuration(row.entry.durationSeconds) }}</span>
    </template>
  </button>
  <DsIconButton v-if="row.entry.collection" size="sm" class="queue-expand" icon="expand" label="展开或收起合集" :aria-expanded="expanded" @click="toggle(row)" />
</template>
