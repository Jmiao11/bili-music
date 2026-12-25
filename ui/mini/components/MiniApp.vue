<script setup lang="ts">
import Icon from "../../app/components/Icon.vue";
import DsIconButton from "../../shared/DsIconButton.vue";
import CoverStrip from "../../features/playback/components/CoverStrip.vue";
import type { MiniCallbacks, MiniView } from "../view-model.ts";

defineProps<{ view: MiniView; callbacks: MiniCallbacks }>();
/** 有歌词又没有提示要显示时，歌词是主角，歌名退到上面一行小字。 */
const shown = (view: MiniView) => view.snapshot.notice ? null : view.lyric;
/** 两行放不下的长句用小一号的字，多排一行。 */
const isLong = (text: string) => [...text].reduce((width, char) => width + (char > "\u2e80" ? 1 : .55), 0) > 20;
// 插槽里的内容要跟这一层同步更新。
const vSync = {};
</script>
<template>
  <main id="mini-drag-region" class="mini-shell" :class="{ 'is-quiet': view.autoHide && view.snapshot.isPlaying && !view.snapshot.notice, 'is-hovered': view.hovering }" aria-label="迷你播放器" @pointerdown="callbacks.drag">
    <CoverStrip v-sync :url="view.snapshot.thumbnailUrl || ''" tone="cover">
      <Icon v-if="!view.snapshot.thumbnailUrl" class="mini-cover-empty" name="note" :size="28" />
      <img id="mini-cover" :key="view.snapshot.thumbnailUrl" class="mini-cover" alt="" draggable="false" :src="view.snapshot.thumbnailUrl || undefined" :hidden="!view.snapshot.thumbnailUrl" referrerpolicy="no-referrer" />
      <div class="mini-copy">
        <template v-if="shown(view)">
          <div class="mini-line"><span class="mini-artist" :title="view.snapshot.title">{{ [view.snapshot.title, view.snapshot.uploader].filter(Boolean).join(" · ") }}</span><span v-if="shown(view)!.ai" class="mini-ai" title="来自 B 站 AI 字幕">AI</span></div>
          <p :key="shown(view)!.index" class="mini-lyric" :class="{ 'is-long': isLong(shown(view)!.text) }" :title="shown(view)!.text"><span>{{ shown(view)!.text }}</span></p>
        </template>
        <div id="mini-title-viewport" :hidden="!!shown(view)" class="mini-title-viewport" :class="{ 'has-scrolling-title': view.scrolling }">
          <strong id="mini-title" class="mini-title" :class="{ 'is-scrolling': view.scrolling }" :title="view.hasSnapshot ? view.snapshot.title || '尚未播放' : undefined" :style="{ '--mini-title-distance': view.distance || undefined, '--mini-title-duration': view.duration || undefined }">{{ view.snapshot.title || "尚未播放" }}</strong>
        </div>
        <div class="mini-line" :hidden="!!shown(view)">
          <span class="mini-artist" :hidden="!!view.snapshot.notice" :title="view.snapshot.uploader">{{ view.snapshot.hasCurrent ? view.snapshot.uploader : "" }}</span>
          <p id="mini-notice" role="status" aria-live="polite" :hidden="!view.snapshot.notice">{{ view.snapshot.notice || "" }}</p>
          <button id="mini-notice-more" class="mini-notice-more" type="button" aria-controls="mini-notice-full" :aria-expanded="view.expanded" :hidden="!view.snapshot.notice" @click="callbacks.more">全文</button>
        </div>
      </div>
      <div class="mini-controls" role="group" aria-label="播放控制">
        <button id="mini-previous" class="mini-icon-button" type="button" aria-label="上一首" title="上一首" :disabled="!view.snapshot.canPrevious" @click="callbacks.command('previous')"><Icon class="is-solid" name="previous" :size="16" /></button>
        <button id="mini-play-pause" class="mini-icon-button mini-play-button" type="button" title="播放/暂停" :data-playing="view.hasSnapshot ? String(Boolean(view.snapshot.isPlaying)) : undefined" :aria-label="view.snapshot.isPlaying ? '暂停' : '播放'" :disabled="!view.snapshot.hasCurrent" @click="callbacks.command('toggle_play')"><Icon class="is-solid" :name="view.snapshot.isPlaying ? 'pause' : 'play'" :size="20" /></button>
        <button id="mini-next" class="mini-icon-button" type="button" aria-label="下一首" title="下一首" :disabled="!view.snapshot.canNext" @click="callbacks.command('next')"><Icon class="is-solid" name="next" :size="16" /></button>
        <button id="mini-favorite" class="mini-icon-button mini-favorite" :class="{ 'is-favorited': Boolean(view.snapshot.isFavorited) }" type="button" title="喜欢" :aria-label="view.snapshot.isFavorited ? '取消喜欢' : '喜欢'" :disabled="!view.snapshot.favoriteBvid" @click="callbacks.command('toggle_favorite')"><Icon name="heart" :size="16" /></button>
        <DsIconButton id="mini-lyrics" class="mini-icon-button mini-lyrics-button" icon="lyrics" :icon-size="15" label="歌词" :aria-pressed="view.lyricsOn" @click="callbacks.lyrics" />
        <button id="mini-restore" class="mini-icon-button" type="button" aria-label="还原主窗口" title="还原主窗口" @click="callbacks.restore"><Icon name="expand" :size="15" /></button>
      </div>
      <div id="mini-notice-full" class="mini-notice-full" role="region" aria-label="提醒全文" tabindex="0" :hidden="!view.expanded" @keydown="callbacks.noticeKey">{{ view.expanded ? view.snapshot.notice || "" : "" }}</div>
      <div v-if="view.progress" class="mini-progress" aria-hidden="true">
        <div :key="view.progress.seq" class="mini-progress-fill" :class="{ 'is-advancing': view.progress.duration > 0 }"
          :style="{ '--mini-progress-start': view.progress.start, '--mini-progress-sample': view.progress.sample, '--mini-progress-duration': view.progress.duration + 's' }"></div>
      </div>
    </CoverStrip>
  </main>
</template>
