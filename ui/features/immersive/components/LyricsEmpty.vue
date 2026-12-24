<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import DsSelect from "../../../shared/DsSelect.vue";
import Icon from "../../../app/components/Icon.vue";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";
import type { LyricsDisplaySnapshot } from "../lyrics-display-state.ts";
import { choiceId, lyricsSources } from "../subtitles.ts";

/** 没有歌词时的提示和所有出路，居中和两栏共用。 */
defineProps<{ model: LyricsDisplaySnapshot; callbacks: PlaybackCallbacks; visible: boolean; textId?: string }>();
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <div class="lyrics-empty">
    <p :id="textId" class="lyrics-placeholder">{{ model.placeholder }}</p>
    <p v-if="visible && model.subtitles.message" class="lyrics-empty-message ds-caption" role="status">{{ model.subtitles.message }}</p>
    <div v-if="visible && model.status !== 'loading' && model.status !== 'idle'" class="lyrics-empty-actions">
      <DsButton v-sync v-if="lyricsSources(model.subtitles).ai" class="lyrics-ai-subtitle" size="sm" variant="solid" @click="callbacks.chooseLyricsSource(choiceId(lyricsSources(model.subtitles).ai!))">查看 B 站 AI 字幕 · {{ lyricsSources(model.subtitles).ai!.label }}</DsButton>
      <DsSelect v-else-if="lyricsSources(model.subtitles).options.length" menu aria-label="歌词来源" placeholder="选择歌词来源"
        :value="model.subtitles.selected" :options="lyricsSources(model.subtitles).options" @change="callbacks.chooseLyricsSource" @reselect="callbacks.chooseLyricsSource" />
      <DsButton size="sm" @click="callbacks.openLyricsMatchPanel(true)"><Icon name="search" :size="14" /><span>手动匹配</span></DsButton>
      <DsButton size="sm" variant="quiet" @click="callbacks.rematchLyrics()"><Icon name="refresh" :size="14" /><span>重新匹配</span></DsButton>
      <DsButton v-if="!model.aiRetryHidden" size="sm" variant="quiet" @click="callbacks.retryLyricsAi()"><Icon name="sparkles" :size="14" /><span>用 AI 再试</span></DsButton>
    </div>
  </div>
</template>
