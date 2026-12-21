<script setup lang="ts">
import { computed } from "vue";
import Icon from "../../../app/components/Icon.vue";
import { formatHomeTrackDuration, formatPlayCount, songArtist, songTitle } from "../../../shared/track-utils.ts";
import { parseDisplayTitle } from "../discover-content.ts";
import type { DiscoveryTrack } from "../discover-content.ts";
import CoverImage from "../../library/components/CoverImage.vue";

const props = defineProps<{ track: DiscoveryTrack; rank?: number; showPlays?: boolean; active?: boolean; playing?: boolean; hideCoverEq?: boolean }>();
const display = computed(() => parseDisplayTitle(songTitle(props.track)));
</script>

<template>
  <button type="button" class="discover-song" :class="{ 'discover-song--ranked': rank !== undefined }"
    :aria-current="active ? 'true' : undefined" :aria-label="`播放${songTitle(track)}`" :title="songTitle(track)">
    <span v-if="rank !== undefined" class="discover-rank" :data-rank="rank">
      <span v-if="active" class="eq" :class="{ 'is-paused': !playing }" role="img" aria-label="正在播放"><span></span><span></span><span></span></span>
      <template v-else>{{ String(rank).padStart(2, '0') }}</template>
    </span>
    <span class="discover-song-cover">
      <CoverImage :src="track.thumbnailUrl" bucket="thumb" :icon-size="15" />
      <span v-if="active && rank === undefined && !hideCoverEq" class="discover-song-play discover-song-eq" aria-hidden="true">
        <span class="eq" :class="{ 'is-paused': !playing }"><span></span><span></span><span></span></span>
      </span>
      <span v-else class="discover-song-play" aria-hidden="true"><Icon name="play" :size="13" /></span>
    </span>
    <span class="discover-song-copy">
      <strong>{{ display.title }}</strong>
      <span class="discover-song-sub">
        <span v-if="songArtist(track)" class="discover-song-up" :title="songArtist(track)">{{ songArtist(track) }}</span>
        <span v-for="tag in display.tags" :key="tag" class="discover-micro-tag">{{ tag }}</span>
      </span>
    </span>
    <span v-if="showPlays" class="discover-song-plays">{{ Number(track.playCount) > 0 ? formatPlayCount(track.playCount) : '—' }}</span>
    <span class="discover-song-time">{{ formatHomeTrackDuration(track.durationSeconds) }}</span>
  </button>
</template>
