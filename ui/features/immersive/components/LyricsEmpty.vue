<script setup lang="ts">
import { computed } from "vue";
import DsButton from "../../../shared/DsButton.vue";
import DsSelect from "../../../shared/DsSelect.vue";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";
import { formatCandidateDuration } from "../lyric-timeline.ts";
import type { LyricsDisplaySnapshot } from "../lyrics-display-state.ts";
import { lyricsSources } from "../subtitles.ts";

/** 没有歌词时的一行提示和入口，居中和两栏共用。候选、重新匹配、AI 再试都在「匹配」里。 */
const props = defineProps<{ model: LyricsDisplaySnapshot; callbacks: PlaybackCallbacks; visible: boolean; textId?: string }>();
/** 歌词没把握、字幕还没有结论时，先不下「没有歌词」的结论。 */
const waiting = computed(() => props.visible && !props.model.subtitles.checked && !["idle", "loading", "blocked", "error"].includes(props.model.status));
const candidates = computed(() => props.model.mergedCandidates.length);
/** 最可能的一首，直接写出来，点一下就用。 */
const best = computed(() => props.model.status === "candidates" ? props.model.bestCandidate : null);
const bestLabel = computed(() => best.value ? [best.value.name, ...best.value.versionTags, best.value.singer, formatCandidateDuration(best.value.duration)].filter(Boolean).join(" · ") : "");
function useBest(): void {
  if (best.value) props.callbacks.bindLyrics({ songId: best.value.songId, name: best.value.rawName || best.value.name, singer: best.value.singer, duration: best.value.duration });
}
const sources = computed(() => lyricsSources(props.model.subtitles));
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <div class="lyrics-empty">
    <p :id="textId" class="lyrics-placeholder">{{ waiting ? "正在找歌词…" : model.placeholder }}</p>
    <div v-if="visible && !waiting && model.status !== 'loading' && model.status !== 'idle'" class="lyrics-empty-actions">
      <span v-if="model.subtitles.message" class="lyrics-empty-message ds-caption" role="status">{{ model.subtitles.message }}</span>
      <DsSelect v-if="sources.length" menu aria-label="歌词来源" placeholder="选择歌词来源"
        :value="model.subtitles.selected" :options="sources" @change="callbacks.chooseLyricsSource" @reselect="callbacks.chooseLyricsSource" />
      <DsButton v-sync v-if="best" size="sm" class="lyrics-best" :aria-label="`使用这份歌词：${bestLabel}`" :title="`使用这份歌词：${bestLabel}`" @click="useBest"><span>可能是 {{ bestLabel }}</span></DsButton>
      <DsButton v-sync size="sm" variant="quiet" class="lyrics-find" @click="callbacks.openLyricsMatchPanel(!candidates)">{{ best ? "看其他结果" : candidates ? `看看 ${candidates} 个可能的结果` : "找歌词" }}</DsButton>
    </div>
  </div>
</template>
