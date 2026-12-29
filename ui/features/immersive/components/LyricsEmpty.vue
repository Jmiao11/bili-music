<script setup lang="ts">
import { computed } from "vue";
import DsButton from "../../../shared/DsButton.vue";
import DsSelect from "../../../shared/DsSelect.vue";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";
import type { LyricsDisplaySnapshot } from "../lyrics-display-state.ts";
import { lyricsSources, subtitleRestricted } from "../subtitles.ts";

/** 没有歌词时的一行提示和入口，居中和两栏共用。候选、重新匹配、AI 再试都在「匹配」里。 */
const props = defineProps<{ model: LyricsDisplaySnapshot; callbacks: PlaybackCallbacks; visible: boolean; textId?: string; compact?: boolean; onLogin?: () => void }>();
/** 歌词没把握、字幕还没有结论时，先不下「没有歌词」的结论。 */
const waiting = computed(() => props.visible && !props.model.subtitles.checked && !["idle", "loading", "blocked"].includes(props.model.status));
const candidates = computed(() => props.model.mergedCandidates.length);
const problem = computed(() => {
  const { status, subtitles, bestCandidate, lines, plainLines } = props.model;
  if (lines.length || plainLines.length || status === "idle" || status === "loading") return;
  if (status === "blocked") return { text: "歌词请求受限，请稍后再试" };
  if (candidates.value || bestCandidate) return;
  if (subtitles.needLogin) return { text: "查看字幕需要登录" };
  const reason = subtitles.message || subtitles.reason;
  if (subtitleRestricted(reason)) return { text: reason };
  if (status === "error" || subtitles.failed) return { text: "歌词加载失败", retry: true };
});
const sources = computed(() => lyricsSources(props.model.subtitles));
</script>
<template>
  <div class="lyrics-empty">
    <p :id="textId" class="lyrics-placeholder">{{ waiting ? "正在找歌词…" : problem?.text ?? model.placeholder }}</p>
    <div v-if="visible && !waiting && model.status !== 'loading' && model.status !== 'idle'" class="lyrics-empty-actions">
      <DsButton v-if="problem?.retry" size="sm" variant="quiet" class="lyrics-retry" @click="callbacks.retryLyrics">重试</DsButton>
      <DsButton v-else-if="onLogin && model.subtitles.needLogin" size="sm" variant="quiet" class="lyrics-login" @click="onLogin">登录看字幕</DsButton>
      <span v-else-if="model.subtitles.message && !problem" class="lyrics-empty-message ds-caption" role="status">{{ model.subtitles.message }}</span>
      <DsSelect v-if="!compact && sources.length && (!onLogin || sources.some(source => !source.disabled))" menu aria-label="歌词来源" placeholder="选择歌词来源"
        :value="model.subtitles.selected" :options="sources" @change="callbacks.chooseLyricsSource" @reselect="callbacks.chooseLyricsSource" />
      <DsButton size="sm" variant="quiet" class="lyrics-find" @click="callbacks.openLyricsMatchPanel(!compact && !candidates)">找歌词</DsButton>
    </div>
  </div>
</template>
