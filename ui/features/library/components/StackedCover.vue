<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { localLibraryArtwork } from "../library-entry.ts";
import Icon from "../../../app/components/Icon.vue";
import { measureCoverTier } from "../../../platform/cover-size.ts";
import { coverCandidates, coverSlots, isCoverFailed, isCoverLoaded, markCoverFailed, markCoverLoaded, type CoverTone, type CoverTrack } from "../cover-art.ts";

const props = defineProps<{ tracks: readonly CoverTrack[]; tone: CoverTone; shown: boolean; localArtwork?: boolean; nominalSide: number; limit?: number; wide?: boolean; wash?: boolean }>();
const tier = ref(0);
function measure(box: HTMLElement) { tier.value = measureCoverTier(box, props.nominalSide); }
const vArtworkSize = { mounted: measure, updated: measure };
const candidates = computed(() => {
  const tracks = tier.value ? coverCandidates(props.tracks, tier.value, props.wide) : [];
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
const slots = computed(() => coverSlots(candidates.value, failed).slice(0, props.limit ?? 3));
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
  <span v-artwork-size="shown" class="stacked-cover" :data-tone="tone" :data-count="visible.length" aria-hidden="true">
    <Icon v-if="!visible.length" name="note" class="stacked-note" />
    <img v-for="track in slots" :key="track.key" class="stacked-tile" :data-layer="visible.indexOf(track)" :src="track.url"
      alt="" loading="lazy" decoding="async" draggable="false" referrerpolicy="no-referrer" @load="onTileLoad(track.url)" @error="onTileError(track.url)" />
  </span>
  <img v-if="wash && visible.length" class="library-hero-wash" :src="visible[0].url" alt="" aria-hidden="true" draggable="false" referrerpolicy="no-referrer" />
</template>
