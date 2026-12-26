<script setup lang="ts">
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from "reka-ui";
import Icon from "../../../app/components/Icon.vue";
import DsMenu from "../../../shared/DsMenu.vue";
import type { VideoCallbacks } from "../video-port.ts";
import { videoQualityLabel, type VideoSnapshot } from "../video-state.ts";

const props = defineProps<{ anchor: HTMLElement; video: VideoSnapshot; callbacks: VideoCallbacks }>();
const options = () => [
  { id: 0, label: "自动", available: true, reason: props.video.source ? `现在是 ${videoQualityLabel(props.video)}` : "优先流畅，最高 1080P" },
  ...props.video.source?.qualities ?? [],
];
</script>
<template>
  <DsMenu anchored id="video-quality-menu" label="清晰度" heading="清晰度" menu-class="player-quality-menu" :anchor="anchor" :on-close="() => callbacks.menu(false)">
    <DropdownMenuRadioGroup :model-value="String(video.preference)">
      <DropdownMenuRadioItem v-for="option in options()" :key="option.id" as="button" type="button" :value="String(option.id)" :disabled="!option.available" @select="callbacks.choose(option.id)">
        <span class="quality-menu-check"><Icon v-if="video.preference === option.id" name="checked" /></span>
        <span class="quality-menu-copy"><span>{{ option.label }}</span><small v-if="option.reason">{{ option.reason }}</small></span>
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
    <p>只影响画面，声音不变</p>
  </DsMenu>
</template>
