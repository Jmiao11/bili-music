<script setup lang="ts">
import { computed } from "vue";
import type { TrackRowModel } from "../../tracks/track-list-model.ts";
import { coverWindow } from "../cover-art.ts";
import StackedCover from "./StackedCover.vue";

const props = defineProps<{ rows: readonly TrackRowModel[]; shown: boolean; localArtwork?: boolean }>();
let coverTracks: ReturnType<typeof coverWindow> = [];
const tracks = computed(() => {
  const active = props.rows.findIndex(row => row.active);
  const next = coverWindow(props.rows, active, row => ({ key: row.key, url: row.video.thumbnailUrl }));
  if (next.length !== coverTracks.length || next.some(({ key, url }, i) => key !== coverTracks[i].key || url !== coverTracks[i].url)) coverTracks = next;
  return coverTracks;
});
</script>

<template>
  <StackedCover :tracks="tracks" wash :local-artwork="localArtwork" :shown="shown" :nominal-side="216" />
</template>
