<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import Icon from "../../../app/components/Icon.vue";
import { isTouch } from "../../../platform/viewport.ts";
import { projectPlaybackMessages } from "../playback-messages-projection.ts";
import type { PlaybackMessagesSnapshot } from "../playback-messages-state.ts";
const props = defineProps<{ messages: PlaybackMessagesSnapshot; prompt: { bvid: string; summary: CommandContract.CollectionSummary } | null; onExpand: () => void; onRestart?: () => void; onUndo?: () => void }>();
const model = () => projectPlaybackMessages(props.messages);
</script>
<template>
  <p id="playback-notice" class="playback-notice" :class="{ 'is-visible': model().visible || !!prompt, 'has-action': !!prompt || !!messages.notice.action }" :data-kind="model().kind ?? undefined" :style="model().x === null ? undefined : { '--playback-notice-x': `${model().x}px` }" role="status" aria-live="polite">
    <Icon v-if="isTouch() && !prompt && model().visible" :name="model().kind === 'error' ? 'warning' : 'success'" size="sm" />
    <template v-if="prompt">该视频属于共 {{ prompt.summary.total }} 个视频的合集「{{ prompt.summary.title }}」 <DsButton size="sm" @click="onExpand">展开合集</DsButton></template>
    <template v-if="messages.notice.action">{{ model().notice }} <DsButton size="sm" @click="messages.notice.action === 'undo' ? onUndo?.() : onRestart?.()">{{ messages.notice.action === "undo" ? "撤销" : "从头播放" }}</DsButton></template>
    <template v-else-if="!prompt">{{ model().notice }}</template>
  </p>
</template>
