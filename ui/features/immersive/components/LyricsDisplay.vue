<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import { computed, shallowRef, watch } from "vue";
import DsSelect from "../../../shared/DsSelect.vue";
import { lyricsSources } from "../subtitles.ts";
import Icon from "../../../app/components/Icon.vue";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { LyricsDisplaySnapshot } from "../lyrics-display-state.ts";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";
import { lyricPhrases, lyricRows } from "../lyric-timeline.ts";
import LyricText from "./LyricText.vue";
import LyricWords from "./LyricWords.vue";
import LyricsEmpty from "./LyricsEmpty.vue";
import LyricsMatchPanel from "./LyricsMatchPanel.vue";

const props = defineProps<{
  draftBindings: typeof draftBindings;
  model: LyricsDisplaySnapshot;
  callbacks: PlaybackCallbacks;
  visible: boolean;
  playing: boolean;
  /** 评论盖在歌词的位置。写在里面而不是在外面用 v-show：带指令的组件每次报时都会整个重画。 */
  covered: boolean;
  compact?: boolean;
  onLogin?: () => void;
  onExpand?: () => void;
}>();

const hasSyncedLyrics = computed(() => props.model.lines.length > 0);
const hasPlainLyrics = computed(() => !hasSyncedLyrics.value && props.model.plainLines.length > 0);
// 每次换句 model 都是新的。单独取出这两项，分句和分词只在歌词或语言变了才重算，没变的行也不重画。
const lines = computed(() => props.model.lines), translationMode = computed(() => props.model.translationMode);
const rows = computed(() => {
  const layout = lyricRows(lines.value), mode = translationMode.value;
  return lines.value.map((line, index) => {
    // 制作信息不需要译文，平台常在这里塞版权声明。
    const translation = layout[index].credit ? "" : line.translation?.trim(), only = mode === "zh" ? translation : "";
    return {
      ...layout[index], text: lyricPhrases(only || line.text), words: only ? undefined : line.words,
      translation: translation && mode === "both" ? lyricPhrases(translation) : null,
    };
  });
});
const languages = [{ value: "original", label: "原文" }, { value: "zh", label: "中文" }, { value: "both", label: "双语" }];
/** 全文：和同步歌词一样分句、缩小制作信息，空行当作段落。 */
const plainRows = computed(() => {
  const texts = props.model.plainLines, layout = lyricRows(texts.map(text => ({ text, time: 0 })));
  return texts.map((text, index) => ({ credit: layout[index].credit, stanza: layout[index].stanza || index > 0 && !texts[index - 1], text: lyricPhrases(text), blank: !text })).filter(row => !row.blank);
});
const untimed = computed(() => props.model.status === "untimed" ? props.model.mergedCandidates[0] : undefined);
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
const isEmpty = computed(() => !hasSyncedLyrics.value && !hasPlainLyrics.value);
const offsetActive = computed(() => props.model.offsetMs !== 0);

const subtitles = computed(() => props.model.subtitles);
const sources = computed(() => lyricsSources(subtitles.value));
const panelSource = computed(() => props.compact && isEmpty.value && props.model.matchPanelOpen && !props.model.preview && sources.value.some(source => !source.disabled));
const showSources = computed(() => props.visible && (panelSource.value || !isEmpty.value && !props.model.matchPanelOpen) && sources.value.length > 0);
function chooseSource(value: string) {
  if (panelSource.value) props.callbacks.closeLyricsMatchPanel();
  props.callbacks.chooseLyricsSource(value);
}
const timingSource = computed(() => {
  const { userCalibrated, matchInfo, timeScale } = props.model;
  if (userCalibrated) return "手动";
  if (matchInfo?.timelineSource === "subtitle") return "字幕自动校准";
  return timeScale === 1 ? "原始" : "版本倍率";
});
const locked = computed(() => props.model.userCalibrated || props.model.matchInfo?.originalTiming);
const details = computed(() => {
  const { alignment: a, reference, versionScale, reason, busy } = subtitles.value;
  const { timeScale, offsetMs } = props.model;
  const language = reference && /^[a-zA-Z0-9_-]{1,32}$/.test(reference.language) ? reference.language : "";
  const outcome = busy ? "正在校准" : locked.value ? "已锁定当前时间轴" : reason || (a ? "已采用" : "未启用自动校准");
  return [
    `歌词来源　${subtitles.value.musicLabel || "未知"} · ${timingSource.value}`,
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

function handleLineActivate(index: number): void {
  if (props.onExpand) return props.onExpand();
  if (props.model.full && !props.model.tapCalibrateMode) return;
  props.callbacks.seekLyricLine(index);
}
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <div v-show="!covered" class="lyrics-pane" :class="{ 'is-panel-open': model.matchPanelOpen, 'has-plain': hasPlainLyrics }">
    <LyricsMatchPanel
      :draft-bindings="draftBindings"
      :model="model"
      :callbacks="callbacks"
      :visible="visible"
    />

    <div v-if="visible && !isEmpty && !model.matchPanelOpen && subtitles.message" class="lyrics-status-banner" role="status">{{ subtitles.message }}</div>
    <div v-if="showDeviationBanner" class="lyrics-status-banner" role="note">
      <Icon name="info" />
      <span>复用原曲歌词，时间轴可能存在偏差</span>
      <DsButton size="sm" variant="quiet" class="lyrics-banner-action" @click="callbacks.toggleLyricsTapCalibrate()">点句校准</DsButton>
    </div>

    <div v-if="visible && model.tapCalibrateMode && !model.matchPanelOpen" class="lyrics-status-banner lyrics-status-banner--accent" role="status">
      <Icon name="calibrate" />
      <span>点句校准中 · 点击此刻正在唱到的歌词</span>
      <DsButton size="sm" variant="quiet" class="lyrics-banner-action" @click="callbacks.toggleLyricsTapCalibrate()">退出</DsButton>
    </div>
    <div v-else-if="visible && model.calibrationNotice && !model.matchPanelOpen" class="lyrics-status-banner lyrics-status-banner--success" role="status">
      <Icon name="checked" />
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
      :onClick="onExpand && !isEmpty ? onExpand : undefined"
    >
      <div
        id="lyrics-lines"
        class="lyrics-lines"
        :class="{
          'mode-full': model.full,
          'is-tap-calibrating': model.tapCalibrateMode,
          'is-word-sync': showWordSync,
          'is-user-scrolling': model.userScrolling,
          'is-momentum-held': model.momentumHeld,
        }"
      >
        <p
          v-for="(row, index) in rows"
          :key="`${model.generation}:${index}`"
          v-memo="[row, distanceBand(index), index === model.activeIndex, index < model.activeIndex, model.full, model.tapCalibrateMode, showWordSync]"
          class="lyrics-line"
          :class="{
            'is-active': model.activeIndex === index,
            'is-past': !model.full && model.activeIndex >= 0 && index < model.activeIndex,
            'is-interactive': !model.full || model.tapCalibrateMode,
            'is-credit': row.credit,
            'is-stanza': row.stanza,
          }"
          :data-index="index"
          :data-distance="distanceBand(index)"
          :role="(!model.full || model.tapCalibrateMode) ? 'button' : undefined"
          :tabindex="(!model.full || model.tapCalibrateMode) ? 0 : undefined"
          @click.stop="handleLineActivate(index)"
          @keydown.enter.prevent="handleLineActivate(index)"
          @keydown.space.prevent="handleLineActivate(index)"
        >
          <LyricWords v-if="showWordSync && model.activeIndex === index && row.words?.length" :words="row.words" :index="index" />
          <span v-else class="lyrics-line-text"><LyricText :phrases="row.text" /></span>
          <span v-if="row.translation" class="lyrics-line-translation"><LyricText :phrases="row.translation" /></span>
        </p>
      </div>

      <div v-if="hasPlainLyrics" class="lyrics-plain-view">
        <div class="lyrics-plain-header">
          <span class="lyrics-plain-badge">{{ model.status === "untimed" ? "时间未核对，先显示全文" : "这份歌词没有时间轴" }}</span>
          <DsButton v-if="visible && untimed" size="sm" variant="quiet" class="lyrics-banner-action lyrics-plain-follow" title="按歌词的时间滚动，再点一下正在唱的那句对齐" @click.stop="callbacks.bindLyrics(untimed)"><Icon name="lyricsTiming" />跟随播放</DsButton>
          <DsButton v-if="visible" size="sm" variant="quiet" class="lyrics-banner-action" @click.stop="callbacks.openLyricsMatchPanel(false)">找歌词</DsButton>
        </div>
        <div class="lyrics-plain-scroll">
          <p v-for="(row, index) in plainRows" :key="index" class="lyrics-plain-line" :class="{ 'is-credit': row.credit, 'is-stanza': row.stanza }"><LyricText :phrases="row.text" /></p>
        </div>
      </div>

      <LyricsEmpty v-show="isEmpty" text-id="lyrics-placeholder" :model="model" :callbacks="callbacks" :compact="compact" :on-login="onLogin" :visible="visible && isEmpty && !model.matchPanelOpen" />

      <DsButton size="sm"
        v-if="visible && hasSyncedLyrics && !model.full && model.userScrolling && !model.matchPanelOpen"
        class="lyrics-resume-follow"
        @click="callbacks.resumeLyricsAutoScroll()"
      >
        <Icon name="currentLine" />
        <span>回到当前句</span>
      </DsButton>
    </div>

    <div
      class="lyrics-controls"
      :class="{
        'is-visible-bar': hasSyncedLyrics || hasPlainLyrics || showSources,
        'is-panel-source': panelSource,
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
        <DsButton size="sm" variant="quiet" id="lyrics-offset-minus" aria-label="歌词提前 0.5 秒">−0.5s</DsButton>
        <DsButton size="sm" variant="quiet" v-if="visible" aria-label="歌词提前 0.1 秒" @click="callbacks.adjustLyricsOffset(-100)">−0.1s</DsButton>
        <span id="lyrics-offset-value" class="lyrics-offset-value">{{ model.offset }}</span>
        <DsButton size="sm" variant="quiet" v-if="visible" aria-label="歌词延后 0.1 秒" @click="callbacks.adjustLyricsOffset(100)">+0.1s</DsButton>
        <DsButton size="sm" variant="quiet" id="lyrics-offset-plus" aria-label="歌词延后 0.5 秒">+0.5s</DsButton>
        <span v-if="visible" class="lyrics-tray-divider" aria-hidden="true"></span>
        <DsButton size="sm" variant="quiet"
          v-if="visible"
          :class="{ 'is-active': model.tapCalibrateMode }"
          @click="callbacks.toggleLyricsTapCalibrate()"
        >
          <Icon name="calibrate" :active="model.tapCalibrateMode" />
          <span>点句</span>
        </DsButton>
        <DsButton size="sm" variant="quiet"
          v-if="visible"
          :disabled="model.matchInfo?.originalTiming"
          aria-label="恢复默认时间轴偏移"
          title="保留版本倍率，停止自动校准"
          @click="callbacks.resetLyricsOffset()"
        >
          <Icon name="reset" />
          <span>恢复原始时间轴</span>
        </DsButton>
        <template v-if="visible && model.calibrationOpen">
          <DsButton size="sm" variant="quiet" @click="callbacks.adjustLyricsOffset(-model.offsetMs)">手动设为 0</DsButton>
          <DsButton size="sm" variant="quiet" :disabled="subtitles.busy || !!locked" @click="callbacks.recalibrateLyrics(false)">重新校准</DsButton>
          <DsButton size="sm" variant="quiet" :disabled="!locked" @click="callbacks.recalibrateLyrics(true)">恢复自动校准</DsButton>
          <details class="lyrics-tech" :key="model.generation">
            <summary>技术详情</summary>
            <div>{{ details }}</div>
            <DsButton size="sm" variant="quiet" @click="copyDetails">复制详情</DsButton>
            <span role="status">{{ copyNotice }}</span>
          </details>
        </template>
      </div>

      <div class="lyrics-toolbar-row">
        <DsSelect menu v-if="showSources" id="lyrics-source" aria-label="歌词来源" placeholder="选择歌词来源"
          :value="subtitles.selected" :options="sources" @change="chooseSource" @reselect="chooseSource">
          <template #badge><small v-if="subtitles.selected && !subtitles.manual" class="lyrics-auto-badge">自动</small></template>
        </DsSelect>
        <div class="lyrics-toolbar-pills">
          <DsButton v-sync size="sm" variant="quiet"
            v-if="visible && hasSyncedLyrics && !subtitles.active"
            :class="{ 'is-active': model.calibrationOpen || model.tapCalibrateMode || offsetActive }"
            :aria-expanded="model.calibrationOpen"
            @click="callbacks.toggleLyricsCalibration()"
          >
            <Icon name="lyricsTiming" :active="model.calibrationOpen || model.tapCalibrateMode || offsetActive" />
            <span>{{ offsetActive ? model.offset : '校准' }}</span>
          </DsButton>

          <DsButton size="sm" variant="quiet"
            v-if="visible && hasSyncedLyrics && model.wordSyncReliable && !model.full"
            :class="{ 'is-active': model.wordSyncEnabled }"
            :aria-pressed="model.wordSyncEnabled"
            title="切换逐字高亮"
            @click="callbacks.toggleLyricsWordSync()"
          >
            <span>逐字</span>
          </DsButton>

          <DsSelect menu v-if="visible && hasSyncedLyrics && model.hasTranslation" aria-label="歌词语言"
            :value="model.translationMode" :options="languages" @change="callbacks.chooseLyricsTranslation">
            <template #badge><Icon name="translation" size="sm" /></template>
          </DsSelect>

          <DsButton v-sync v-show="hasSyncedLyrics" size="sm" variant="quiet"
            id="lyrics-mode-toggle"
            :class="{ 'is-active': model.full }"
          ><Icon name="lyrics" /><span>{{ model.full ? '同步' : '全文' }}</span></DsButton>

          <DsButton size="sm" variant="quiet"
            v-if="visible"
            :class="{ 'is-active': model.matchPanelOpen }"
            @click="model.matchPanelOpen ? callbacks.closeLyricsMatchPanel() : callbacks.openLyricsMatchPanel(false)"
          >
            <Icon name="search" />
            <span>匹配</span>
          </DsButton>
        </div>
      </div>
    </div>
  </div>
</template>
