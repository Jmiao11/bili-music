<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef, watch } from "vue";
import DsSelect from "../../../shared/DsSelect.vue";
import { choiceId } from "../subtitles.ts";
import Icon from "../../../app/components/Icon.vue";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { LyricsDisplaySnapshot } from "../lyrics-display-state.ts";
import { readLyricFrame, subscribeLyricFrame } from "../lyric-frame.ts";
import { formatCandidateDuration } from "../lyric-timeline.ts";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";
import LyricsMatchPanel from "./LyricsMatchPanel.vue";

const props = defineProps<{
  draftBindings: typeof draftBindings;
  model: LyricsDisplaySnapshot;
  callbacks: PlaybackCallbacks;
  visible: boolean;
  playing: boolean;
}>();

const frameProgress = shallowRef<readonly number[]>(readLyricFrame().wordProgress);
const frameActiveIndex = shallowRef<number>(readLyricFrame().activeIndex);

let stopFrameSubscription: (() => void) | null = null;
onMounted(() => {
  stopFrameSubscription = subscribeLyricFrame(() => {
    const next = readLyricFrame();
    frameActiveIndex.value = next.activeIndex;
    frameProgress.value = next.wordProgress;
  });
});
onUnmounted(() => {
  stopFrameSubscription?.();
  stopFrameSubscription = null;
});

const hasSyncedLyrics = computed(() => props.model.lines.length > 0);
const hasPlainLyrics = computed(() => !hasSyncedLyrics.value && props.model.plainLines.length > 0);
const showWordSync = computed(() =>
  hasSyncedLyrics.value &&
  !props.model.full &&
  props.model.wordSyncReliable &&
  props.model.wordSyncEnabled,
);
const showDeviationBanner = computed(() =>
  props.visible &&
  hasSyncedLyrics.value &&
  !props.model.matchPanelOpen &&
  !props.model.tapCalibrateMode &&
  props.model.matchInfo?.recording === "originalSong" &&
  !props.model.userCalibrated && props.model.matchInfo.timelineSource !== "subtitle",
);
const showPendingCard = computed(() =>
  props.visible &&
  !hasSyncedLyrics.value &&
  !hasPlainLyrics.value &&
  !props.model.matchPanelOpen &&
  Boolean(props.model.bestCandidate),
);
const showEmptyActions = computed(() =>
  props.visible &&
  !hasSyncedLyrics.value &&
  !hasPlainLyrics.value &&
  !props.model.matchPanelOpen &&
  !showPendingCard.value &&
  props.model.status !== "loading" &&
  props.model.status !== "idle",
);
const offsetActive = computed(() => props.model.offsetMs !== 0);

const subtitles = computed(() => props.model.subtitles);
const aiEntry = computed(() => !subtitles.value.hasMusic && !subtitles.value.active &&
  subtitles.value.choices.every(choice => choice.ai) ? subtitles.value.choices[0] : undefined);
const sources = computed(() => {
  const { choices, hasMusic } = subtitles.value;
  return [
    { value: "auto", label: "自动" },
    ...(hasMusic ? [{ value: "music", label: "音乐平台歌词" }] : []),
    ...choices.map(c => ({ value: choiceId(c), label: `B 站${c.ai ? " AI" : ""} 字幕 · ${c.label}` })),
  ];
});
const timingSource = computed(() => {
  const { userCalibrated, matchInfo, timeScale } = props.model;
  if (userCalibrated) return "手动";
  if (matchInfo?.timelineSource === "subtitle") return "字幕自动校准";
  return timeScale === 1 ? "原始" : "版本倍率";
});
const locked = computed(() => props.model.userCalibrated || props.model.matchInfo?.originalTiming);
const details = computed(() => {
  const { alignment: a, reference, versionScale, reason, busy } = subtitles.value;
  const { matchInfo, timeScale, offsetMs } = props.model;
  const source = matchInfo?.source;
  const language = reference && /^[a-zA-Z0-9_-]{1,32}$/.test(reference.language) ? reference.language : "";
  const platform = source === "lrclib" ? "LRCLIB" : source === "vkeys" ? "vkeys" : source === "import" ? "导入" : "未知";
  const outcome = busy ? "正在校准" : locked.value ? "已锁定当前时间轴" : reason || (a ? "已采用" : "未启用自动校准");
  return [
    `歌词来源　${platform} · ${timingSource.value}`,
    `字幕　${reference ? (reference.ai ? "AI" : "人工") + " " + language : "无"}`,
    `匹配　${a?.matchedLines ?? 0} 句 · 覆盖率 ${((a?.coverage ?? 0) * 100).toFixed(1)}% · 跨度 ${((a?.spanMs ?? 0) / 1000).toFixed(1)} 秒`,
    `原始倍率 ${versionScale.toFixed(5)} · 最终倍率 ${timeScale.toFixed(5)} · 偏移 ${offsetMs} ms`,
    `误差中位数（校准前 / 后）　${a?.matchedLines ? Math.round(a.beforeMs) + " / " + Math.round(a.afterMs) + " ms" : "无有效样本"}`,
    `结果　${outcome}`,
  ].join("\n");
});
const copyNotice = shallowRef("");
watch(details, () => { copyNotice.value = ""; });
async function copyDetails() {
  try {
    await navigator.clipboard.writeText(details.value);
    copyNotice.value = "已复制";
  } catch {
    copyNotice.value = "复制失败，请手动选择详情";
  }
}

function distanceBand(index: number): string {
  if (props.model.full || props.model.activeIndex < 0) return "none";
  const diff = Math.abs(index - props.model.activeIndex);
  if (diff === 0) return "0";
  if (diff === 1) return "1";
  if (diff === 2) return "2";
  return "far";
}

function wordProgressAt(lineIndex: number, wordIndex: number): number {
  if (frameActiveIndex.value !== lineIndex) return 0;
  return frameProgress.value[wordIndex] ?? 0;
}

function wordStyle(lineIndex: number, wordIndex: number): Record<string, string> {
  const progress = wordProgressAt(lineIndex, wordIndex);
  const lift = progress > 0 && progress < 1 ? Math.sin(progress * Math.PI) : 0;
  return {
    "--word-p": progress.toFixed(4),
    "--word-lift": lift.toFixed(3),
  };
}

function handleLineActivate(index: number): void {
  if (props.model.full && !props.model.tapCalibrateMode) return;
  props.callbacks.seekLyricLine(index);
}
</script>
<template>
  <div class="lyrics-pane" :class="{ 'is-panel-open': model.matchPanelOpen, 'has-plain': hasPlainLyrics }">
    <LyricsMatchPanel
      :draft-bindings="draftBindings"
      :model="model"
      :callbacks="callbacks"
      :visible="visible"
    />

    <div v-if="visible && !model.matchPanelOpen && (subtitles.choices.length || subtitles.hasMusic || subtitles.message)" class="lyrics-source-row">
      <DsSelect v-if="subtitles.choices.length || subtitles.hasMusic" id="lyrics-source" aria-label="歌词来源"
        :value="subtitles.selected" :options="sources" @change="callbacks.chooseLyricsSource" />
      <span v-if="subtitles.active && subtitles.selected === 'auto'">B 站{{ subtitles.active.ai ? ' AI' : '' }} 字幕 · {{ subtitles.active.label }}</span>
      <span v-if="subtitles.message" role="status">{{ subtitles.message }}</span>
      <button v-if="aiEntry" id="lyrics-ai-subtitle" type="button" class="imm-pill-btn" @click="callbacks.chooseLyricsSource(choiceId(aiEntry))">暂无歌词，查看 AI 字幕</button>
    </div>
    <div v-if="showDeviationBanner" class="lyrics-status-banner" role="note">
      <Icon name="info" :size="14" />
      <span>复用原曲歌词，时间轴可能存在偏差</span>
      <button type="button" class="lyrics-banner-action" @click="callbacks.toggleLyricsTapCalibrate()">点句校准</button>
    </div>

    <div v-if="visible && model.tapCalibrateMode && !model.matchPanelOpen" class="lyrics-status-banner lyrics-status-banner--accent" role="status">
      <Icon name="target" :size="14" />
      <span>点句校准中 · 点击此刻正在唱到的歌词</span>
      <button type="button" class="lyrics-banner-action" @click="callbacks.toggleLyricsTapCalibrate()">退出</button>
    </div>
    <div v-else-if="visible && model.calibrationNotice && !model.matchPanelOpen" class="lyrics-status-banner lyrics-status-banner--success" role="status">
      <Icon name="check" :size="14" />
      <span>{{ model.calibrationNotice }}</span>
    </div>

    <div
      class="immersive-lyrics"
      :class="{
        'has-lyrics': hasSyncedLyrics,
        'has-plain-lyrics': hasPlainLyrics,
        'is-hidden-by-panel': model.matchPanelOpen,
      }"
      aria-label="歌词"
    >
      <div
        id="lyrics-lines"
        class="lyrics-lines"
        :class="{
          'mode-full': model.full,
          'is-tap-calibrating': model.tapCalibrateMode,
          'is-word-sync': showWordSync,
          'is-user-scrolling': model.userScrolling,
        }"
      >
        <p
          v-for="(line, index) in model.lines"
          :key="`${model.generation}:${index}`"
          class="lyrics-line"
          :class="{
            'is-active': model.activeIndex === index,
            'is-past': !model.full && model.activeIndex >= 0 && index < model.activeIndex,
            'is-interactive': !model.full || model.tapCalibrateMode,
          }"
          :data-index="index"
          :data-distance="distanceBand(index)"
          :role="(!model.full || model.tapCalibrateMode) ? 'button' : undefined"
          :tabindex="(!model.full || model.tapCalibrateMode) ? 0 : undefined"
          @click="handleLineActivate(index)"
          @keydown.enter.prevent="handleLineActivate(index)"
          @keydown.space.prevent="handleLineActivate(index)"
        >
          <span v-if="showWordSync && model.activeIndex === index && line.words?.length" class="lyrics-line-text lyrics-line-words">
            <span
              v-for="(word, wordIndex) in line.words"
              :key="wordIndex"
              class="lyric-word"
              :class="{
                'is-sung': wordProgressAt(index, wordIndex) >= 1,
                'is-singing': wordProgressAt(index, wordIndex) > 0 && wordProgressAt(index, wordIndex) < 1,
              }"
              :style="wordStyle(index, wordIndex)"
            >{{ word.text }}</span>
          </span>
          <span v-else class="lyrics-line-text">{{ line.text }}</span>
          <span v-if="line.translation && model.translationEnabled" class="lyrics-line-translation">{{ line.translation }}</span>
        </p>
      </div>

      <div v-if="hasPlainLyrics" class="lyrics-plain-view">
        <div class="lyrics-plain-header">
          <span class="lyrics-plain-badge">纯文本歌词 · 仅支持阅读</span>
          <button v-if="visible" type="button" class="lyrics-banner-action" @click="callbacks.openLyricsMatchPanel(false)">切换匹配</button>
        </div>
        <div class="lyrics-plain-scroll">
          <p v-for="(line, index) in model.plainLines" :key="index" class="lyrics-plain-line">{{ line }}</p>
        </div>
      </div>

      <div v-if="showPendingCard && model.bestCandidate" class="lyrics-pending-card">
        <span class="lyrics-pending-eyebrow">待确认最佳候选</span>
        <div class="lyrics-pending-info">
          <strong class="lyrics-pending-title">
            {{ model.bestCandidate.name }}
            <span v-for="tag in model.bestCandidate.versionTags" :key="tag" class="lyrics-version-chip">{{ tag }}</span>
          </strong>
          <p class="lyrics-pending-meta">
            <span v-if="model.bestCandidate.singer">{{ model.bestCandidate.singer }}</span>
            <span v-if="formatCandidateDuration(model.bestCandidate.duration)"> · {{ formatCandidateDuration(model.bestCandidate.duration) }}</span>
            <span v-for="source in model.bestCandidate.sourceLabels" :key="source" class="lyrics-source-chip">{{ source }}</span>
          </p>
        </div>
        <div class="lyrics-pending-buttons">
          <button type="button" class="imm-pill-btn imm-pill-btn--primary" @click="callbacks.confirmBestLyricsCandidate()">
            <Icon name="check" :size="14" />
            <span>一键确认</span>
          </button>
          <button type="button" class="imm-pill-btn" @click="callbacks.previewLyricsCandidate(model.bestCandidate)">
            <Icon name="eye" :size="14" />
            <span>预览</span>
          </button>
          <button type="button" class="imm-pill-btn" @click="callbacks.openLyricsMatchPanel(false)">全部候选</button>
          <button type="button" class="imm-pill-btn imm-pill-btn--ghost" @click="callbacks.rejectLyrics()">都不是</button>
        </div>
      </div>

      <p
        id="lyrics-placeholder"
        class="lyrics-placeholder"
        :class="{
          'is-loading': model.status === 'loading',
          'is-plain-label': hasPlainLyrics,
          'is-suppressed': showPendingCard,
        }"
      >{{ model.placeholder }}</p>

      <div v-if="showEmptyActions" class="lyrics-empty-actions">
        <button type="button" class="imm-pill-btn" @click="callbacks.openLyricsMatchPanel(true)">
          <Icon name="search" :size="14" />
          <span>手动匹配</span>
        </button>
        <button type="button" class="imm-pill-btn imm-pill-btn--ghost" @click="callbacks.rematchLyrics()">
          <Icon name="refresh" :size="13" />
          <span>重新匹配</span>
        </button>
        <button v-if="!model.aiRetryHidden" type="button" class="imm-pill-btn imm-pill-btn--ghost" @click="callbacks.retryLyricsAi()">
          <Icon name="sparkles" :size="13" />
          <span>用 AI 再试</span>
        </button>
      </div>

      <button
        v-if="visible && hasSyncedLyrics && !model.full && model.userScrolling && !model.matchPanelOpen"
        type="button"
        class="lyrics-resume-follow"
        @click="callbacks.resumeLyricsAutoScroll()"
      >
        <Icon name="target" :size="13" />
        <span>回到当前句</span>
      </button>
    </div>

    <div
      class="lyrics-controls"
      :class="{
        'is-visible-bar': hasSyncedLyrics || hasPlainLyrics,
        'is-calibration-open': model.calibrationOpen,
        'is-idle': model.idle && !model.calibrationOpen && !model.tapCalibrateMode && !model.matchPanelOpen,
      }"
      aria-label="歌词控制"
    >
      <div
        class="lyrics-calibration-tray"
        :class="{ 'is-open': visible && model.calibrationOpen && hasSyncedLyrics }"
        role="group"
        aria-label="歌词时间轴校准"
      >
        <span class="lyrics-controls-label sr-only">歌词校准</span>
        <div v-if="visible && model.calibrationOpen" class="lyrics-timing-summary">
          <strong>{{ timingSource }} · ×{{ model.timeScale.toFixed(4) }} · {{ model.offsetMs }} ms</strong>
          <span v-if="subtitles.busy">正在校准…</span>
          <span v-else-if="!locked && subtitles.reason">{{ subtitles.reason }}</span>
        </div>
        <button id="lyrics-offset-minus" class="imm-pill-btn imm-pill-btn--compact" type="button" aria-label="歌词提前 0.5 秒">−0.5s</button>
        <button v-if="visible" type="button" class="imm-pill-btn imm-pill-btn--compact" aria-label="歌词提前 0.1 秒" @click="callbacks.adjustLyricsOffset(-100)">−0.1s</button>
        <span id="lyrics-offset-value" class="lyrics-offset-value">{{ model.offset }}</span>
        <button v-if="visible" type="button" class="imm-pill-btn imm-pill-btn--compact" aria-label="歌词延后 0.1 秒" @click="callbacks.adjustLyricsOffset(100)">+0.1s</button>
        <button id="lyrics-offset-plus" class="imm-pill-btn imm-pill-btn--compact" type="button" aria-label="歌词延后 0.5 秒">+0.5s</button>
        <span v-if="visible" class="lyrics-tray-divider" aria-hidden="true"></span>
        <button
          v-if="visible"
          type="button"
          class="imm-pill-btn imm-pill-btn--compact"
          :class="{ 'is-active': model.tapCalibrateMode }"
          @click="callbacks.toggleLyricsTapCalibrate()"
        >
          <Icon name="target" :size="13" />
          <span>点句</span>
        </button>
        <button
          v-if="visible"
          type="button"
          class="imm-pill-btn imm-pill-btn--compact imm-pill-btn--ghost"
          :disabled="model.matchInfo?.originalTiming"
          aria-label="恢复默认时间轴偏移"
          title="保留版本倍率，停止自动校准"
          @click="callbacks.resetLyricsOffset()"
        >
          <Icon name="rotateCcw" :size="13" />
          <span>恢复原始时间轴</span>
        </button>
        <template v-if="visible && model.calibrationOpen">
          <button type="button" class="imm-pill-btn imm-pill-btn--compact" @click="callbacks.adjustLyricsOffset(-model.offsetMs)">手动设为 0</button>
          <button type="button" class="imm-pill-btn imm-pill-btn--compact" :disabled="subtitles.busy || !!locked" @click="callbacks.recalibrateLyrics(false)">重新校准</button>
          <button type="button" class="imm-pill-btn imm-pill-btn--compact" :disabled="!locked" @click="callbacks.recalibrateLyrics(true)">恢复自动校准</button>
          <details class="lyrics-tech" :key="model.generation">
            <summary>技术详情</summary>
            <div>{{ details }}</div>
            <button type="button" class="imm-pill-btn imm-pill-btn--compact" @click="copyDetails">复制详情</button>
            <span role="status">{{ copyNotice }}</span>
          </details>
        </template>
      </div>

      <div class="lyrics-toolbar-row">
        <div class="lyrics-toolbar-pills">
          <button
            v-if="visible && hasSyncedLyrics && !subtitles.active"
            type="button"
            class="imm-pill-btn imm-pill-btn--compact"
            :class="{ 'is-active': model.calibrationOpen || model.tapCalibrateMode || offsetActive }"
            :aria-expanded="model.calibrationOpen"
            @click="callbacks.toggleLyricsCalibration()"
          >
            <Icon name="sliders" :size="13" />
            <span>{{ offsetActive ? model.offset : '校准' }}</span>
          </button>

          <button
            v-if="visible && hasSyncedLyrics && model.wordSyncReliable && !model.full"
            type="button"
            class="imm-pill-btn imm-pill-btn--compact"
            :class="{ 'is-active': model.wordSyncEnabled }"
            :aria-pressed="model.wordSyncEnabled"
            title="切换逐字高亮"
            @click="callbacks.toggleLyricsWordSync()"
          >
            <span>逐字</span>
          </button>

          <button
            v-if="visible && hasSyncedLyrics && model.hasTranslation"
            type="button"
            class="imm-pill-btn imm-pill-btn--compact"
            :class="{ 'is-active': model.translationEnabled }"
            :aria-pressed="model.translationEnabled"
            title="切换翻译歌词"
            @click="callbacks.toggleLyricsTranslation()"
          >
            <Icon name="languages" :size="13" />
            <span>译</span>
          </button>

          <button
            id="lyrics-mode-toggle"
            class="imm-pill-btn imm-pill-btn--compact"
            :class="{ 'is-active': model.full }"
            type="button"
          >{{ model.full ? '同步' : '全文' }}</button>

          <button
            v-if="visible"
            type="button"
            class="imm-pill-btn imm-pill-btn--compact"
            :class="{ 'is-active': model.matchPanelOpen }"
            @click="model.matchPanelOpen ? callbacks.closeLyricsMatchPanel() : callbacks.openLyricsMatchPanel(false)"
          >
            <Icon name="search" :size="13" />
            <span>匹配</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
