<script setup lang="ts">
import { computed } from "vue";
import Icon from "../../../app/components/Icon.vue";
import { formatHomeTrackDuration, formatPlayCount } from "../../../shared/track-utils.ts";
import { parseDisplayTitle } from "../discover-content.ts";
import type { DiscoveryTrack } from "../discover-content.ts";
import CoverImage from "../../library/components/CoverImage.vue";

const props = defineProps<{ track: DiscoveryTrack; rank?: number; showPlays?: boolean; active?: boolean }>();
const display = computed(() => parseDisplayTitle(props.track.title));
</script>

<template>
  <button type="button" class="discover-song" :class="{ 'discover-song--ranked': rank !== undefined }"
    :aria-current="active ? 'true' : undefined" :aria-label="`播放${track.title}`" :title="track.title">
    <span v-if="rank !== undefined" class="discover-rank" :data-rank="rank">{{ String(rank).padStart(2, '0') }}</span>
    <span class="discover-song-cover">
      <CoverImage :src="track.thumbnailUrl" bucket="wide" :icon-size="15" />
      <span class="discover-song-play" aria-hidden="true"><Icon name="play" :size="13" /></span>
    </span>
    <span class="discover-song-copy">
      <strong>{{ display.title }}</strong>
      <span class="discover-song-sub">
        <span v-if="track.uploader" class="discover-song-up">{{ track.uploader }}</span>
        <span v-for="tag in display.tags" :key="tag" class="discover-micro-tag">{{ tag }}</span>
      </span>
    </span>
    <span v-if="showPlays" class="discover-song-plays">{{ Number(track.playCount) > 0 ? formatPlayCount(track.playCount) : '—' }}</span>
    <span class="discover-song-time">{{ formatHomeTrackDuration(track.durationSeconds) }}</span>
  </button>
</template>
