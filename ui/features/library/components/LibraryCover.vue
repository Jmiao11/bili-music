<script setup lang="ts">
import { computed } from "vue";
import type { TrackRowModel } from "../../tracks/track-list-model.ts";
import { coverWindow, type CoverTone } from "../cover-art.ts";
import StackedCover from "./StackedCover.vue";
import { localLibraryArtwork } from "../library-entry.ts";

const props = defineProps<{ rows: readonly TrackRowModel[]; tone: CoverTone; shown: boolean; localArtwork?: boolean }>();
let coverKey = "", coverTracks: ReturnType<typeof coverWindow> = [];
const tracks = computed(() => {
  const active = props.rows.findIndex(row => row.active);
  const nextKey = `${active}|${props.localArtwork ? 1 : 0}|${props.rows.map(row => row.key + "\u0001" + row.video.thumbnailUrl).join("\u0002")}`;
  if (nextKey !== coverKey) {
    coverKey = nextKey;
    coverTracks = coverWindow(props.rows, active,
      row => ({ key: row.key, url: props.localArtwork ? localLibraryArtwork(row.video.thumbnailUrl) : row.video.thumbnailUrl }));
  }
  return coverTracks;
});
</script>

<template>
  <StackedCover :tracks="tracks" :tone="tone" :shown="shown" :nominal-side="160" />
</template>
