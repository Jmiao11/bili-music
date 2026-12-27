<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { localLibraryArtwork } from "../library-entry.ts";
import Icon from "../../../app/components/Icon.vue";
import { folderMask } from "../../../shared/icons.ts";
import { isTouch } from "../../../platform/viewport.ts";
import { measureCoverTier } from "../../../platform/cover-size.ts";
import { coverCandidates, coverSlots, isCoverFailed, isCoverLoaded, markCoverFailed, markCoverLoaded, type CoverTrack } from "../cover-art.ts";

const folder = { "--folder": folderMask };
const props = defineProps<{ tracks: readonly CoverTrack[]; shown: boolean; localArtwork?: boolean; nominalSide: number; wash?: boolean }>();
const tier = ref(0);
let observer: ResizeObserver | undefined;
function measure(box: HTMLElement) {
  if (!observer) tier.value = measureCoverTier(props.shown ? box : null, props.nominalSide);
}
const vArtworkSize = {
  mounted(box: HTMLElement) {
    if (!isTouch() || typeof ResizeObserver !== "function") return measure(box);
    tier.value = measureCoverTier(null, props.nominalSide);
    observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) tier.value = measureCoverTier(null, entry.contentRect.width);
    });
    observer.observe(box);
  },
  updated: measure,
  unmounted() { observer?.disconnect(); },
};
const candidates = computed(() => {
  const tracks = tier.value ? coverCandidates(props.tracks, tier.value, true) : [];
  return props.localArtwork ? tracks.filter(({ url }) => localLibraryArtwork(url) || isCoverLoaded(url)) : tracks;
});
const failed = reactive(new Set<string>());
const loaded = reactive(new Set<string>());
watch(candidates, tracks => {
  const urls = tracks.map(track => track.url);
  for (const known of [failed, loaded]) for (const url of known) if (!urls.includes(url)) known.delete(url);
  for (const url of urls) {
    if (isCoverLoaded(url)) loaded.add(url);
    if (isCoverFailed(url)) failed.add(url);
  }
}, { immediate: true });
const slots = computed(() => coverSlots(candidates.value, failed));
const visible = computed(() => slots.value.filter(track => loaded.has(track.url)));
function onTileLoad(url: string) {
  markCoverLoaded(url);
  loaded.add(url);
}
function onTileError(url: string) {
  markCoverFailed(url);
  failed.add(url);
}
</script>

<template>
  <span v-artwork-size="shown" class="stacked-cover" :style="folder" :data-count="visible.length" aria-hidden="true">
    <Icon v-if="!visible.length" name="music" class="stacked-note" />
    <img v-for="track in slots" :key="track.key" class="stacked-tile" :data-layer="visible.indexOf(track)" :src="track.url"
      alt="" loading="lazy" decoding="async" draggable="false" referrerpolicy="no-referrer" @load="onTileLoad(track.url)" @error="onTileError(track.url)" />
    <span class="stacked-front"></span>
  </span>
  <img v-if="wash && visible.length" class="library-hero-wash" :src="visible[0].url" alt="" aria-hidden="true" draggable="false" referrerpolicy="no-referrer" />
</template>
