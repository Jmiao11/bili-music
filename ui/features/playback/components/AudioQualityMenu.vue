<script setup lang="ts">
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from "reka-ui";
import Icon from "../../../app/components/Icon.vue";
import DsMenu from "../../../shared/DsMenu.vue";
import type { PlaybackDisplaySnapshot } from "../playback-display-state.ts";
import { projectActualQuality, projectQualityMenuOptions } from "../playback-display-view.ts";

const props = defineProps<{
  anchor: HTMLElement;
  preference: CommandContract.AudioQuality;
  quality: PlaybackDisplaySnapshot["audioQuality"];
  onChoose: (quality: CommandContract.AudioQuality) => void;
  onClose: () => void;
}>();
const options = () => projectQualityMenuOptions(props.quality);
const actual = () => projectActualQuality(props.quality);
</script>
<template>
  <DsMenu anchored id="player-quality-menu" label="音质" heading="音质" menu-class="player-quality-menu" :anchor="anchor" :on-close="onClose">
    <DropdownMenuRadioGroup :model-value="preference">
      <DropdownMenuRadioItem v-for="option in options()" :key="option.value" as="button" type="button" :value="option.value" :data-quality="option.value" @select="props.onChoose(option.value)">
        <span class="quality-menu-check"><Icon v-if="preference === option.value" name="checked" /></span>
        <span class="quality-menu-copy"><span>{{ option.label }}</span><small>{{ option.description }}</small></span>
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
    <p>{{ actual() ? `当前播放：${actual()}` : "切换后立即生效" }}</p>
  </DsMenu>
</template>
