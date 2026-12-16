<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import { formatHomeTrackDuration, formatPlayCount, homeTrackThumbnail } from "../../../shared/track-utils.ts";
import type { DiscoveryTrack } from "../discover-content.ts";

defineProps<{ track: DiscoveryTrack; rank?: number; badge?: string; showPlays?: boolean; active?: boolean }>();
</script>

<template>
  <button type="button" class="discover-song" :class="{ 'discover-song--ranked': rank !== undefined }"
    :aria-current="active ? 'true' : undefined" :aria-label="`播放${track.title}`" :title="track.title">
    <span v-if="rank !== undefined" class="discover-rank" :data-rank="rank">{{ rank }}</span>
    <span class="discover-song-cover">
      <img v-if="track.thumbnailUrl" :src="homeTrackThumbnail(track.thumbnailUrl)" alt="" loading="lazy" referrerpolicy="no-referrer" />
      <Icon v-else name="note" :size="14" />
    </span>
    <span class="discover-song-copy">
      <strong>{{ track.title }}</strong><span v-if="track.uploader">{{ track.uploader }}</span>
    </span>
    <span v-if="badge" class="discover-track-badge" :data-kind="badge">{{ badge }}</span>
    <span v-if="showPlays" class="discover-song-plays">{{ Number(track.playCount) > 0 ? formatPlayCount(track.playCount) : '—' }}</span>
    <span class="discover-song-time">{{ formatHomeTrackDuration(track.durationSeconds) }}</span>
    <span v-if="rank === undefined" class="discover-song-play" aria-hidden="true"><Icon name="play" :size="14" /></span>
  </button>
</template>
