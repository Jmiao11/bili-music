<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from "vue";
import DsHit from "../../../shared/DsHit.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import { formatHomeTrackDuration, songArtist, songTitle } from "../../../shared/track-utils.ts";
import CoverImage from "../../library/components/CoverImage.vue";
import { parseDisplayTitle } from "../discover-content.ts";
import HomeSection from "./HomeSection.vue";

type ShelfTrack = Readonly<CommandContract.TrackSnapshotInput>;
/** 一排可以左右滑的封面：最近播放、关注的 UP 主新作。 */
const props = defineProps<{
  title: string;
  note?: string;
  openLabel: string;
  onOpen: () => void;
  openRef?: (node: HTMLButtonElement | null) => void;
  tracks: readonly ShelfTrack[];
  /** 歌手后面的补充，例如播放时间。 */
  detail?: (track: ShelfTrack, index: number) => string;
  wide?: boolean;
  currentBvid: string;
  playing?: boolean;
  onPlay: (index: number) => void;
  onMenu: (track: ShelfTrack, play: () => void, anchor: HTMLElement | { x: number; y: number }) => void;
}>();

const strip = useTemplateRef<HTMLUListElement>("strip");
const canLeft = shallowRef(false);
const canRight = shallowRef(false);
let observer: ResizeObserver | undefined;

function syncBounds(): void {
  const node = strip.value;
  if (!node) return;
  // 还没排版时按数量估计，避免箭头先消失再出现。
  if (!node.clientWidth) { canLeft.value = false; canRight.value = props.tracks.length > 4; return; }
  canLeft.value = node.scrollLeft > 2;
  canRight.value = node.scrollLeft + node.clientWidth < node.scrollWidth - 2;
}
function scroll(direction: -1 | 1): void {
  const node = strip.value;
  node?.scrollBy?.({ left: direction * Math.max(260, node.clientWidth) });
  syncBounds();
}
function artist(track: ShelfTrack, index: number): string {
  return [songArtist(track) || "Bilibili", props.detail?.(track, index)].filter(Boolean).join(" · ");
}
onMounted(() => {
  syncBounds();
  if (typeof ResizeObserver !== "function" || !strip.value) return;
  observer = new ResizeObserver(syncBounds);
  observer.observe(strip.value);
});
onBeforeUnmount(() => observer?.disconnect());
watch(() => props.tracks.length, () => { void nextTick(syncBounds); });
// 插槽里的内容要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <HomeSection v-sync :title="title" :note="note" :open-label="openLabel" :on-open="onOpen" :open-ref="openRef">
    <template #tools>
      <slot name="tools" />
      <template v-if="canLeft || canRight">
        <DsIconButton size="sm" icon="previousItem" :label="`向左滚动${title}`" :disabled="!canLeft" @click="scroll(-1)" />
        <DsIconButton size="sm" icon="nextItem" :label="`向右滚动${title}`" :disabled="!canRight" @click="scroll(1)" />
      </template>
    </template>
    <slot name="notice" />
    <ul v-if="tracks.length" ref="strip" class="home-shelf" :class="{ 'is-wide': wide }" @scroll.passive="syncBounds">
      <li v-for="(track, index) in tracks" :key="track.bvid" class="home-card" :class="{ 'is-current': currentBvid === track.bvid }"
        v-memo="[track, index, currentBvid === track.bvid, playing, detail?.(track, index)]"
        @contextmenu.prevent="onMenu(track, () => onPlay(index), { x: $event.clientX, y: $event.clientY })">
        <DsHit :label="`播放${songTitle(track)}`" :title="songTitle(track)" :current="currentBvid === track.bvid" @click="onPlay(index)" />
        <span class="home-cover">
          <CoverImage :src="track.thumbnailUrl" bucket="wide" />
          <span v-if="currentBvid === track.bvid" class="eq" :class="{ 'is-paused': !playing }" aria-hidden="true"><span></span><span></span><span></span></span>
          <span v-if="track.durationSeconds" class="home-cover-length ds-micro">{{ formatHomeTrackDuration(track.durationSeconds) }}</span>
        </span>
        <strong class="ds-body">{{ parseDisplayTitle(songTitle(track)).title }}</strong>
        <small class="ds-caption">{{ artist(track, index) }}</small>
        <DsIconButton size="sm" class="home-card-more" icon="more" label="更多操作" aria-haspopup="menu" @click="onMenu(track, () => onPlay(index), $event.currentTarget as HTMLElement)" />
      </li>
    </ul>
  </HomeSection>
</template>
