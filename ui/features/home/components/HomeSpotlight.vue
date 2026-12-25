<script setup lang="ts">
import { computed } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import DsButton from "../../../shared/DsButton.vue";
import DsHit from "../../../shared/DsHit.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import { formatDuration, formatPlayCount, songArtist, songTitle } from "../../../shared/track-utils.ts";
import CoverImage from "../../library/components/CoverImage.vue";
import { coverBucketUrl } from "../../library/cover-art.ts";
import CoverStrip from "../../playback/components/CoverStrip.vue";
import { parseDisplayTitle, type DiscoveryEntry } from "../discover-content.ts";
import { homeFeeds } from "../home-view.ts";

/** 今日精选里的一张卡片：封面完整显示，颜色从右缘接着延伸。 */
const props = defineProps<{
  entry: DiscoveryEntry;
  favorite: boolean;
  current: boolean;
  playing?: boolean;
  callbacks: PageCallbacks;
  onPlay: () => void;
  onMenu: (track: DiscoveryEntry["track"], play: () => void, anchor: HTMLElement) => void;
}>();
const track = computed(() => props.entry.track);
const display = computed(() => parseDisplayTitle(songTitle(track.value)));
const facts = computed(() => [track.value.durationSeconds > 0 && formatDuration(track.value.durationSeconds), Number(track.value.playCount) > 0 && `${formatPlayCount(track.value.playCount)}播放`].filter(Boolean).join(" · "));
// 插槽里的内容要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <CoverStrip v-sync class="home-spotlight" :class="{ 'is-current': current }" role="group" :aria-label="songTitle(track)" :url="track.thumbnailUrl" :mirror="coverBucketUrl(track.thumbnailUrl, 'large')" tone="dark">
    <template #art><div class="home-spotlight-cover"><CoverImage :src="track.thumbnailUrl" bucket="large" :lazy="false" :icon-size="32" /></div></template>
    <DsHit class="home-spotlight-hit" :label="`${current && playing ? '暂停' : '播放'}${songTitle(track)}`" :current="current" @click="onPlay" />
    <div :key="track.bvid" class="home-spotlight-copy">
      <p class="home-spotlight-source ds-caption"><span v-if="current" class="eq" :class="{ 'is-paused': !playing }" aria-hidden="true"><span></span><span></span><span></span></span>{{ current ? playing ? "正在播放" : "已暂停" : homeFeeds[entry.source].title }}</p>
      <h3 class="home-spotlight-title" :title="songTitle(track)">{{ display.title }}</h3>
      <p class="home-spotlight-facts ds-caption"><span><span class="home-spotlight-artist">{{ songArtist(track) }}</span>{{ songArtist(track) && facts ? " · " : "" }}{{ facts }}</span><span v-for="tag in display.tags" :key="tag" class="home-tag ds-micro">{{ tag }}</span></p>
      <div class="home-spotlight-actions">
        <DsButton v-sync size="sm" variant="solid" class="home-spotlight-play" @click="onPlay"><Icon :key="String(current && playing)" :name="current && playing ? 'pause' : 'play'" class="is-solid ds-icon-swap" :size="12" />{{ current && playing ? "暂停" : "播放" }}</DsButton>
        <DsIconButton size="sm" icon="heart" :class="{ 'is-active': favorite }" :aria-pressed="favorite" :label="favorite ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(track)" />
        <DsIconButton size="sm" class="home-spotlight-add" icon="plus" label="加入歌单" @click="callbacks.addToPlaylist(track)" />
        <DsIconButton size="sm" icon="ellipsis" label="更多操作" aria-haspopup="menu" @click="onMenu(track, onPlay, $event.currentTarget as HTMLElement)" />
      </div>
    </div>
  </CoverStrip>
</template>
