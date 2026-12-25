<script setup lang="ts">
import { computed, shallowRef, watch } from "vue";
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
  /** 这一组可以换的歌，包含当前这首。 */
  choices: readonly DiscoveryEntry[];
  /** 「换一首」按顺序的下一首。 */
  next?: DiscoveryEntry;
  favorite: boolean;
  callbacks: PageCallbacks;
  onPlay: () => void;
  onMenu: (track: DiscoveryEntry["track"], play: () => void, anchor: HTMLElement) => void;
}>();
const track = computed(() => props.entry.track);
const display = computed(() => parseDisplayTitle(songTitle(track.value)));
const facts = computed(() => [formatHomeTrackDuration(track.value.durationSeconds), Number(track.value.playCount) > 0 && `${formatPlayCount(track.value.playCount)}播放`].filter(Boolean).join(" · "));

/** 右侧的小封面。点一张，它换到大图，原来的大图回到它的位置，其余不动。 */
const others = shallowRef<readonly DiscoveryEntry[]>([]);
watch(() => [props.entry, props.choices] as const, ([entry, choices], before) => {
  const pool = choices.filter(item => item.track.bvid !== entry.track.bvid);
  const kept = others.value.map(item => pool.find(({ track }) => track.bvid === (item.track.bvid === entry.track.bvid ? before?.[0].track.bvid : item.track.bvid)));
  others.value = kept.length === pool.length && kept.every(Boolean) ? kept as DiscoveryEntry[] : pool;
}, { immediate: true });
// 插槽里的内容要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <CoverStrip v-sync class="home-spotlight" :url="track.thumbnailUrl" tone="dark" aria-labelledby="home-spotlight-title">
    <Transition v-sync name="cover-strip"><div :key="track.bvid" class="home-spotlight-cover"><CoverImage class="cover-strip-art" :src="track.thumbnailUrl" bucket="large" :lazy="false" :icon-size="32" /></div></Transition>
    <DsHit class="home-spotlight-hit" :label="`播放${songTitle(track)}`" @click="onPlay" />
    <div :key="track.bvid" class="home-spotlight-copy">
      <p class="ds-caption"><b>今日精选</b><span class="home-spotlight-source">{{ homeFeeds[entry.source].title }}</span></p>
      <h2 id="home-spotlight-title" :title="songTitle(track)">{{ display.title }}</h2>
      <p class="home-spotlight-facts ds-body"><span><span class="home-spotlight-artist">{{ songArtist(track) }}</span>{{ songArtist(track) && facts ? " · " : "" }}{{ facts }}</span><span v-for="tag in display.tags" :key="tag" class="home-tag ds-micro">{{ tag }}</span></p>
      <div class="home-spotlight-actions">
        <DsButton variant="solid" class="home-spotlight-play" @click="onPlay"><Icon name="play" class="is-solid" :size="14" />播放</DsButton>
        <DsIconButton icon="heart" :class="{ 'is-active': favorite }" :aria-pressed="favorite" :label="favorite ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(track)" />
        <DsIconButton icon="plus" label="加入歌单" @click="callbacks.addToPlaylist(track)" />
        <DsIconButton icon="ellipsis" label="更多操作" aria-haspopup="menu" @click="onMenu(track, onPlay, $event.currentTarget as HTMLElement)" />
      </div>
    </div>
    <div v-if="others.length" class="home-spotlight-more" role="group" aria-label="换一首精选">
      <DsIconButton v-if="next" size="sm" class="home-spotlight-next" icon="refresh" label="换一首" @click="callbacks.nextSpotlight(next.track.bvid)" />
      <span v-for="(other, index) in others" :key="index" class="home-spotlight-thumb">
        <Transition v-sync name="cover-strip"><span :key="other.track.bvid"><CoverImage :src="other.track.thumbnailUrl" bucket="wide" :icon-size="14" /></span></Transition>
        <DsHit :label="`换成${songTitle(other.track)}`" :title="songTitle(other.track)" @click="callbacks.nextSpotlight(other.track.bvid)" />
      </span>
    </div>
  </CoverStrip>
</template>
