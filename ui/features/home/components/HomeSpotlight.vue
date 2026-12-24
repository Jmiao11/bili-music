<script setup lang="ts">
import { computed } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import DsButton from "../../../shared/DsButton.vue";
import DsHit from "../../../shared/DsHit.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import { formatHomeTrackDuration, formatPlayCount, songArtist, songTitle } from "../../../shared/track-utils.ts";
import CoverImage from "../../library/components/CoverImage.vue";
import CoverStrip from "../../playback/components/CoverStrip.vue";
import { parseDisplayTitle, type DiscoveryEntry } from "../discover-content.ts";
import { homeFeeds } from "../home-view.ts";

const props = defineProps<{
  entry: DiscoveryEntry;
  next?: DiscoveryEntry;
  favorite: boolean;
  tone: "light" | "dark";
  callbacks: PageCallbacks;
  onPlay: () => void;
}>();
const track = computed(() => props.entry.track);
const display = computed(() => parseDisplayTitle(songTitle(track.value)));
const facts = computed(() => [formatHomeTrackDuration(track.value.durationSeconds), Number(track.value.playCount) > 0 && `${formatPlayCount(track.value.playCount)}播放`].filter(Boolean).join(" · "));
// 插槽里的内容要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <CoverStrip v-sync class="home-spotlight" :url="track.thumbnailUrl" :tone="tone" aria-labelledby="home-spotlight-title">
    <div class="home-spotlight-cover"><CoverImage :key="track.bvid" :src="track.thumbnailUrl" bucket="large" :lazy="false" :icon-size="40" /><DsHit :label="`播放${songTitle(track)}`" @click="onPlay" /></div>
    <DsButton v-if="next" class="home-spotlight-next" variant="quiet" size="sm" @click="callbacks.nextSpotlight(next.track.bvid)"><Icon name="refresh" :size="14" />换一首</DsButton>
    <div :key="track.bvid" class="home-spotlight-copy">
      <p class="ds-caption"><b>今日精选</b><span class="home-spotlight-source">{{ homeFeeds[entry.source].title }}</span></p>
      <h2 id="home-spotlight-title" class="ds-page-title" :title="songTitle(track)">{{ display.title }}</h2>
      <p v-if="songArtist(track)" class="home-spotlight-artist ds-body">{{ songArtist(track) }}</p>
      <p class="ds-body">{{ facts }}<span v-for="tag in display.tags" :key="tag" class="home-tag ds-micro">{{ tag }}</span></p>
      <div class="home-spotlight-actions">
        <DsButton variant="solid" class="home-spotlight-play" @click="onPlay"><Icon name="play" class="is-solid" :size="14" />立即播放</DsButton>
        <DsIconButton icon="heart" :class="{ 'is-active': favorite }" :aria-pressed="favorite" :label="favorite ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(track)" />
        <DsIconButton icon="plus" label="加入歌单" @click="callbacks.addToPlaylist(track)" />
        <DsIconButton icon="queueNext" label="下一首播放" @click="callbacks.queueNext(track)" />
        <DsIconButton icon="share" label="复制链接" @click="callbacks.shareTrack(track.bvid)" />
      </div>
    </div>
  </CoverStrip>
</template>
