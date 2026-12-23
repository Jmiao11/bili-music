<script setup lang="ts">
import { computed, inject, shallowRef, watch, type ComputedRef } from "vue";
import DynamicBackground from "./DynamicBackground.vue";
import { observeFloatingSurface, type DynamicBackgroundPresentation } from "../dynamic-background.ts";
const props = defineProps<{ surface?: string; model?: DynamicBackgroundPresentation; onGeometry?: (element: HTMLElement) => () => void }>();
const artwork = inject<ComputedRef<"image" | "dynamic" | undefined>>("floatingArtwork");
const popover = inject<ComputedRef<DynamicBackgroundPresentation | undefined>>("popoverBackground");
const background = computed(() => props.model ?? popover?.value);
const backdrop = shallowRef<HTMLElement | null>(null);
watch(backdrop, (element, _, cleanup) => {
  if (element) cleanup((props.onGeometry ?? observeFloatingSurface)(element));
});
</script>
<template>
  <span v-if="background" ref="backdrop" :style="surface ? background.surfaces?.[surface] : undefined" class="floating-backdrop" aria-hidden="true">
    <span v-if="artwork === 'image'" class="floating-image"></span>
    <DynamicBackground v-else-if="artwork === 'dynamic'" :model="background" />
  </span>
</template>
