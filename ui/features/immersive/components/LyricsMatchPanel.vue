<script setup lang="ts">
import { computed, type ComponentPublicInstance } from "vue";
import Icon from "../../../app/components/Icon.vue";
import { displaySongTitle } from "../../../shared/track-utils.ts";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { LyricsDisplaySnapshot, MergedLyricsCandidate } from "../lyrics-display-state.ts";
import { formatCandidateDuration } from "../lyric-timeline.ts";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";

const props = defineProps<{
  draftBindings: typeof draftBindings;
  model: LyricsDisplaySnapshot;
  callbacks: PlaybackCallbacks;
  visible: boolean;
}>();

function draftRef(value: Element | ComponentPublicInstance | null): void {
  const input = value as HTMLInputElement | null;
  props.draftBindings.lyrics(input ? { read: () => input.value, write: next => { input.value = next; } } : null);
}

const hasLyricsContent = computed(() => props.model.lines.length > 0 || props.model.plainLines.length > 0);
const panelOpen = computed(() => props.model.matchPanelOpen);
const isCompact = computed(() => !panelOpen.value && (hasLyricsContent.value || Boolean(props.model.bestCandidate) || props.model.manualHidden));
const preview = computed(() => props.visible ? props.model.preview : null);
const showCandidateList = computed(() => props.model.mergedCandidates.length > 0 || props.model.candidates.length > 0);
const hasSearchOutput = computed(() =>
  !props.model.resultsHidden && (props.model.mergedResults.length > 0 || props.model.results.length > 0 || props.model.resultMessage !== null),
);
const candidatesHidden = computed(() => {
  if (!showCandidateList.value) return true;
  if (panelOpen.value) return hasSearchOutput.value;
  return props.model.candidatesHidden;
});
const showEmptyGuide = computed(() =>
  props.visible &&
  panelOpen.value &&
  !preview.value &&
  !hasSearchOutput.value &&
  !showCandidateList.value,
);

const displayCandidates = computed<readonly MergedLyricsCandidate[]>(() => {
  if (props.model.mergedCandidates.length > 0) return props.model.mergedCandidates;
  return props.model.candidates.map(item => ({
    songId: item.songId,
    songIds: [item.songId],
    name: displaySongTitle(item.name),
    rawName: item.name,
    singer: item.singer,
    duration: item.duration,
    versionTags: [],
    sources: [],
    sourceLabels: [],
    metadata: "",
  }));
});

const displayResults = computed<readonly MergedLyricsCandidate[]>(() => {
  if (props.model.mergedResults.length > 0) return props.model.mergedResults;
  return props.model.results.map(item => ({
    songId: item.songId,
    songIds: [item.songId],
    name: displaySongTitle(item.name),
    rawName: item.name,
    singer: item.singer,
    duration: item.duration,
    versionTags: [],
    sources: [],
    sourceLabels: [],
    metadata: item.metadata,
  }));
});

function toLegacyCandidate(item: MergedLyricsCandidate) {
  return { songId: item.songId, name: item.rawName || item.name, singer: item.singer, duration: item.duration };
}

function durationText(seconds: number): string {
  return formatCandidateDuration(seconds);
}

function previewSyncLabel(sync: "word" | "line" | "plain" | "unknown"): string {
  if (sync === "word") return "逐字同步";
  if (sync === "line") return "逐行同步";
  if (sync === "plain") return "无时间轴";
  return "";
}
</script>
<template>
  <div
    id="lyrics-match"
    class="lyrics-match"
    :hidden="model.matchHidden && !panelOpen"
    :class="{
      'is-idle': model.idle && !panelOpen,
      'is-panel-open': panelOpen,
      'is-previewing': Boolean(preview),
      'is-compact': isCompact,
    }"
  >
    <div v-if="visible && panelOpen" class="lyrics-match-header">
      <div class="lyrics-match-header-copy">
        <h3 class="lyrics-match-title">{{ preview ? '歌词预览' : '匹配歌词' }}</h3>
        <span v-if="!preview && model.resolvedTrack?.confirmed" class="lyrics-match-current">
          当前：{{ displaySongTitle(model.resolvedTrack.songName) }}<template v-if="model.resolvedTrack.singer"> · {{ model.resolvedTrack.singer }}</template>
        </span>
      </div>
      <button
        type="button"
        class="imm-pill-btn lyrics-match-close"
        aria-label="返回歌词"
        @click="preview ? callbacks.closeLyricsPreview() : callbacks.closeLyricsMatchPanel()"
      >
        <Icon :name="preview ? 'arrowLeft' : 'x'" :size="14" />
        <span>{{ preview ? '返回候选' : '返回歌词' }}</span>
      </button>
    </div>

    <p id="lyrics-match-hint" class="lyrics-match-hint" :hidden="model.hintHidden || Boolean(preview) || (panelOpen && Boolean(model.resolvedTrack?.confirmed) && model.hint.startsWith('已匹配'))">{{ model.hint }}</p>

    <div v-if="preview" class="lyrics-preview-pane" aria-label="歌词预览内容">
      <div class="lyrics-preview-head">
        <div class="lyrics-preview-meta">
          <strong class="lyrics-preview-name">
            {{ preview.candidate.name }}
            <span v-for="tag in preview.candidate.versionTags" :key="tag" class="lyrics-version-chip">{{ tag }}</span>
          </strong>
          <span class="lyrics-preview-sub">
            <template v-if="preview.candidate.singer">{{ preview.candidate.singer }}</template>
            <template v-if="durationText(preview.candidate.duration)"> · {{ durationText(preview.candidate.duration) }}</template>
            <template v-if="preview.candidate.sourceLabels.length"> · {{ preview.candidate.sourceLabels.join(' / ') }}</template>
          </span>
        </div>
        <span v-if="previewSyncLabel(preview.sync)" class="lyrics-source-chip">{{ previewSyncLabel(preview.sync) }}</span>
      </div>

      <div class="lyrics-preview-body">
        <p v-if="preview.status === 'loading'" class="lyrics-preview-status">正在加载歌词预览…</p>
        <p v-else-if="preview.status === 'error' || preview.status === 'empty'" class="lyrics-preview-status">{{ preview.message || '暂无可预览的歌词' }}</p>
        <template v-else-if="preview.status === 'plain'">
          <p class="lyrics-preview-note">此版本仅有无时间轴纯文本歌词，暂不支持同步绑定</p>
          <p v-for="(line, idx) in preview.plainLines" :key="idx" class="lyrics-preview-line">{{ line }}</p>
        </template>
        <template v-else>
          <div v-for="(line, idx) in preview.lines" :key="idx" class="lyrics-preview-line-group">
            <p class="lyrics-preview-line">{{ line.text }}</p>
            <p v-if="line.translation" class="lyrics-preview-trans">{{ line.translation }}</p>
          </div>
        </template>
      </div>

      <div class="lyrics-preview-footer">
        <button type="button" class="imm-pill-btn" @click="callbacks.closeLyricsPreview()">返回列表</button>
        <button
          type="button"
          class="imm-pill-btn imm-pill-btn--primary"
          :disabled="preview.status !== 'ready'"
          @click="callbacks.confirmLyricsPreview()"
        >
          <Icon name="check" :size="14" />
          <span>确认使用此歌词</span>
        </button>
      </div>
    </div>

    <div class="lyrics-match-body" :hidden="Boolean(preview)">
      <div id="lyrics-manual-row" class="lyrics-manual-row" :hidden="model.manualHidden && !panelOpen">
        <div class="lyrics-search-field">
          <Icon name="search" :size="15" />
          <input id="lyrics-manual-input" :ref="draftRef" type="text" placeholder="搜索歌名或歌手，如：晴天 周杰伦" aria-label="搜索歌词关键词" />
        </div>
        <button id="lyrics-manual-search" class="imm-pill-btn imm-pill-btn--primary lyrics-search-submit" type="button" :disabled="model.manualBusy">
          {{ model.manualBusy ? '搜索中…' : '搜索' }}
        </button>
      </div>

      <div class="lyrics-match-actions">
        <button id="lyrics-match-manual" class="imm-pill-btn" type="button">手动匹配</button>
        <button id="lyrics-match-rematch" class="imm-pill-btn" type="button">
          <Icon name="refresh" :size="13" />
          <span>重新匹配</span>
        </button>
        <button v-if="!model.aiRetryHidden" id="lyrics-match-ai-retry" class="imm-pill-btn" type="button" @click="callbacks.retryLyricsAi()">
          <Icon name="sparkles" :size="13" />
          <span>用 AI 再试</span>
        </button>
      </div>

      <div id="lyrics-manual-results" class="lyrics-manual-results" :hidden="model.resultsHidden">
        <p v-if="model.resultMessage !== null" class="lyrics-manual-empty">{{ model.resultMessage }}</p>
        <div v-for="(candidate, index) in displayResults" :key="`${candidate.songId}:${index}`" class="lyrics-candidate-row">
          <button
            type="button"
            class="lyrics-manual-result"
            @click="callbacks.bindManualLyrics(toLegacyCandidate(candidate))"
          >
            <span class="lyrics-candidate-main">
              <span class="lyrics-candidate-title">{{ candidate.name }}</span>
              <span v-for="tag in candidate.versionTags" :key="tag" class="lyrics-version-chip"> {{ tag }}</span>
            </span>
            <span class="lyrics-candidate-meta">
              <span v-if="candidate.singer" class="lyrics-candidate-singer">{{ candidate.singer }}</span>
              <span v-if="durationText(candidate.duration)" class="lyrics-candidate-duration"><template v-if="candidate.singer"> · </template>{{ durationText(candidate.duration) }}</span>
              <span v-for="source in candidate.sourceLabels" :key="source" class="lyrics-source-chip">{{ source }}</span>
            </span>
          </button>
          <button
            v-if="visible"
            type="button"
            class="imm-icon-btn lyrics-preview-trigger"
            title="预览歌词"
            aria-label="预览歌词"
            @click="callbacks.previewLyricsCandidate(candidate)"
          >
            <Icon name="eye" :size="15" />
          </button>
        </div>
      </div>

      <div id="lyrics-candidates" class="lyrics-candidates" :hidden="candidatesHidden">
        <p v-if="visible && panelOpen && displayCandidates.length > 0" class="lyrics-section-label">
          {{ model.status === 'candidates' ? '推荐候选' : '上次候选' }}
        </p>
        <div v-for="(candidate, index) in displayCandidates" :key="`${candidate.songId}:${index}`" class="lyrics-candidate-row">
          <button
            type="button"
            class="lyrics-candidate"
            @click="callbacks.bindLyrics(toLegacyCandidate(candidate))"
          >
            <span class="lyrics-candidate-main">
              <span class="lyrics-candidate-title">{{ candidate.name }}</span>
              <span v-for="tag in candidate.versionTags" :key="tag" class="lyrics-version-chip"> {{ tag }}</span>
            </span>
            <span class="lyrics-candidate-meta">
              <span v-if="candidate.singer" class="lyrics-candidate-singer">{{ candidate.singer }}</span>
              <span v-if="durationText(candidate.duration)" class="lyrics-candidate-duration"><template v-if="candidate.singer"> · </template>{{ durationText(candidate.duration) }}</span>
              <span v-for="source in candidate.sourceLabels" :key="source" class="lyrics-source-chip">{{ source }}</span>
            </span>
          </button>
          <button
            v-if="visible"
            type="button"
            class="imm-icon-btn lyrics-preview-trigger"
            title="预览歌词"
            aria-label="预览歌词"
            @click="callbacks.previewLyricsCandidate(candidate)"
          >
            <Icon name="eye" :size="15" />
          </button>
        </div>
        <button
          v-if="model.rejectCandidate"
          type="button"
          class="lyrics-candidate lyrics-candidate-none"
          @click="callbacks.rejectLyrics()"
        >都不是</button>
      </div>

      <p v-if="showEmptyGuide" class="lyrics-match-empty">
        {{ model.manualBusy ? '正在搜索候选歌词…' : '输入歌名或歌手点击搜索，也可使用上方重新匹配' }}
      </p>
    </div>
  </div>
</template>
