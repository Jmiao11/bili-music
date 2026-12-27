<script setup lang="ts">
import DsHit from "../../../shared/DsHit.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import { formatHomeTrackDuration, formatPlayCount, songArtist, songTitle } from "../../../shared/track-utils.ts";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import CoverImage from "../../library/components/CoverImage.vue";
import { parseDisplayTitle, type DiscoveryTrack } from "../discover-content.ts";

/** 首页的多列歌曲：为你推荐、热门、新歌、频道预览共用。 */
defineProps<{
  tracks: readonly DiscoveryTrack[];
  ranked?: boolean;
  currentBvid: string;
  playing?: boolean;
  favorites: ReadonlySet<string>;
  callbacks: PageCallbacks;
  onPlay: (index: number) => void;
  onMenu: (track: DiscoveryTrack, play: () => void, anchor: HTMLElement | { x: number; y: number }) => void;
}>();

function plays(track: DiscoveryTrack): string {
  return Number(track.playCount) > 0 ? `${formatPlayCount(track.playCount)}播放` : "";
}
</script>
<template>
  <ol class="home-songs" :class="{ 'is-ranked': ranked }">
    <li v-for="(track, index) in tracks" :key="track.bvid"
      v-memo="[track, index, ranked, currentBvid === track.bvid, playing, favorites.has(track.bvid.toLowerCase())]"
      class="home-song" :class="{ 'is-current': currentBvid === track.bvid }"
      @contextmenu.prevent="onMenu(track, () => onPlay(index), { x: $event.clientX, y: $event.clientY })">
      <DsHit :label="`播放${songTitle(track)}`" :title="songTitle(track)" :current="currentBvid === track.bvid" @click="onPlay(index)" />
      <span v-if="ranked" class="home-rank">{{ index + 1 }}</span>
      <span class="home-cover">
        <CoverImage :src="track.thumbnailUrl" bucket="wide" />
        <span v-if="currentBvid === track.bvid" class="eq" :class="{ 'is-paused': !playing }" role="img" aria-label="正在播放"><span></span><span></span><span></span></span>
      </span>
      <span class="home-song-copy">
        <strong class="ds-body">{{ parseDisplayTitle(songTitle(track)).title }}</strong>
        <small class="ds-caption"><span>{{ [songArtist(track), plays(track)].filter(Boolean).join(" · ") }}</span><span v-for="tag in parseDisplayTitle(songTitle(track)).tags" :key="tag" class="home-tag ds-micro">{{ tag }}</span></small>
      </span>
      <time class="ds-caption">{{ formatHomeTrackDuration(track.durationSeconds) }}</time>
      <span class="home-song-actions">
        <DsIconButton size="sm" icon="queueNext" label="下一首播放" @click="callbacks.queueNext(track)" />
        <DsIconButton size="sm" icon="add" label="加入歌单" @click="callbacks.addToPlaylist(track)" />
        <DsIconButton size="sm" icon="favorite" :active="favorites.has(track.bvid.toLowerCase())" :class="{ 'is-active': favorites.has(track.bvid.toLowerCase()) }" :aria-pressed="favorites.has(track.bvid.toLowerCase())" :label="favorites.has(track.bvid.toLowerCase()) ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(track)" />
        <DsIconButton size="sm" icon="more" label="更多操作" aria-haspopup="menu" @click="onMenu(track, () => onPlay(index), $event.currentTarget as HTMLElement)" />
      </span>
    </li>
  </ol>
</template>
