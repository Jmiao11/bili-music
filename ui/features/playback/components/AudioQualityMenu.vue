<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import DsMenu from "../../../shared/DsMenu.vue";
import type { mainWindowRefs } from "../../../platform/main-window-refs.ts";
import type { DynamicBackgroundPresentation } from "../../settings/dynamic-background.ts";
import { projectQualityMenuOptions } from "../playback-display-view.ts";

const props = defineProps<{
  mainWindowRefs: typeof mainWindowRefs;
  preference: CommandContract.AudioQuality;
  availableAudioIds: readonly number[];
  position: { readonly left: number; readonly bottom: number };
  theme: string | null;
  background: DynamicBackgroundPresentation;
  onGeometry: (element: HTMLElement) => () => void;
  onChoose: (quality: CommandContract.AudioQuality) => void;
}>();
const options = () => projectQualityMenuOptions(props.availableAudioIds);
</script>
<template>
  <DsMenu
    id="player-quality-menu"
    label="音质"
    menu-class="player-quality-menu"
    :position="position"
    :surface-style="background.surfaces?.quality"
    :show-backdrop="theme === 'image' || theme === 'dynamic'"
    :background="background"
    :on-geometry="onGeometry"
    :menu-ref="mainWindowRefs.playerQualityMenu"
    :revision="preference"
  >
    <button v-for="option in options()" :key="option.value" type="button" role="menuitemradio" :aria-checked="preference === option.value" :data-quality="option.value" tabindex="-1" @click="props.onChoose(option.value)">
      <span class="quality-menu-check"><Icon v-if="preference === option.value" name="check" /></span>
      <span class="quality-menu-copy"><span>{{ option.label }}</span><small>{{ option.description }}</small></span>
    </button>
    <p>切换后立即生效</p>
  </DsMenu>
</template>
