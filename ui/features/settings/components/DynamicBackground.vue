<script setup lang="ts">
import type { DynamicBackgroundPresentation } from "../dynamic-background.ts";
defineProps<{ model: DynamicBackgroundPresentation; sticky?: boolean }>();
</script>
<template>
  <div v-if="sticky" class="library-sticky-backdrop" aria-hidden="true">
    <div class="library-sticky-image"></div>
    <div class="window-background-overlay"></div>
    <DynamicBackground :model="model" />
  </div>
  <div v-else class="dynamic-background" aria-hidden="true" :class="{'is-paused':model.paused}">
    <div v-for="(palette,index) in model.palettes" :key="index" class="dynamic-background-layer" :class="{'is-visible':index === model.front}" :style="{ '--dynamic-color-1': palette?.[0], '--dynamic-artwork': model.artworks?.[index] ? 'url(' + model.artworks[index]?.dataUrl + ')' : undefined, '--dynamic-scrim': model.artworks?.[index]?.opacity }"></div>
  </div>
</template>
