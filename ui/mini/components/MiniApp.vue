<script setup lang="ts">
import Icon from "../../app/components/Icon.vue";
import DsIconButton from "../../shared/DsIconButton.vue";
import CoverStrip from "../../features/playback/components/CoverStrip.vue";
import type { MiniCallbacks, MiniView } from "../view-model.ts";

defineProps<{ view: MiniView; callbacks: MiniCallbacks }>();
/** 平时只有一样东西：刚换歌时是歌名和歌手，之后是当前这句歌词。 */
const shown = (view: MiniView) => view.introducing ? null : view.lyric;
/** 歌词始终一行：先缩小，缩到最小仍放不下就平移到句尾。窗口变大变小时重新算。 */
const MIN_FIT = .74;
function fitLine(line: HTMLElement): void {
  const text = line.firstElementChild as HTMLElement, room = line.clientWidth;
  line.classList.remove("is-panning");
  line.style.setProperty("--fit", "1");
  const width = text.offsetWidth;
  if (!room || !width) return;
  const fit = Math.max(MIN_FIT, Math.min(1, room / width)), rest = width * fit - room;
  line.style.setProperty("--fit", String(fit));
  line.classList.toggle("is-panning", rest > 1);
  line.style.setProperty("--pan", `${-Math.ceil(Math.max(0, rest))}px`);
}
/** 拖动边缘调大小；名字就是系统接口的方向。 */
const edges = ["North", "South", "West", "East", "NorthWest", "NorthEast", "SouthWest", "SouthEast"];
/** 平移要在这句唱完之前走到头。 */
const panSeconds = (seconds: number) => Math.max(1, Math.min(6, seconds * .6));
const observers = new WeakMap<HTMLElement, ResizeObserver>();
const vFit = {
  mounted(line: HTMLElement) {
    fitLine(line);
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => fitLine(line));
    observer.observe(line);
    observers.set(line, observer);
  },
  unmounted(line: HTMLElement) { observers.get(line)?.disconnect(); },
};
// 插槽里的内容要跟这一层同步更新。
const vSync = {};
</script>
<template>
  <main id="mini-drag-region" class="mini-shell" :class="{ 'is-quiet': view.autoHide && view.snapshot.isPlaying && !view.snapshot.notice, 'is-hovered': view.hovering }" aria-label="迷你播放器" @pointerdown="callbacks.drag">
    <CoverStrip v-sync :url="view.snapshot.thumbnailUrl || ''" tone="cover">
      <span v-if="!view.snapshot.thumbnailUrl" class="mini-cover-empty"><Icon name="music" /></span>
      <template #art><img id="mini-cover" class="mini-cover" alt="" draggable="false" :src="view.snapshot.thumbnailUrl" referrerpolicy="no-referrer" /></template>
      <div class="mini-now">
        <Transition v-sync name="mini-swap"><p v-if="shown(view)" :key="shown(view)!.index" v-fit class="mini-lyric" :style="{ '--pan-time': `${panSeconds(shown(view)!.seconds)}s` }"><span>{{ shown(view)!.text }}</span></p></Transition>
        <div class="mini-song" :class="{ 'is-away': shown(view) }" :aria-hidden="shown(view) ? 'true' : undefined">
          <div id="mini-title-viewport" class="mini-title-viewport" :class="{ 'has-scrolling-title': view.scrolling }">
            <strong id="mini-title" class="mini-title" :class="{ 'is-scrolling': view.scrolling }" :title="view.hasSnapshot ? view.snapshot.title || '尚未播放' : undefined" :style="{ '--mini-title-distance': view.distance || undefined, '--mini-title-duration': view.duration || undefined }">{{ view.snapshot.title || "尚未播放" }}</strong>
          </div>
          <span class="mini-artist">{{ view.snapshot.hasCurrent ? view.snapshot.uploader : "" }}</span>
        </div>
      </div>
      <div class="mini-panel">
        <div class="mini-line">
          <p class="mini-heading" :hidden="!!view.snapshot.notice" :title="[view.snapshot.title, view.snapshot.uploader].filter(Boolean).join(' · ')"><strong>{{ view.snapshot.title || "尚未播放" }}</strong><span>{{ view.snapshot.hasCurrent ? view.snapshot.uploader : "" }}</span></p>
          <p id="mini-notice" role="status" aria-live="polite" :hidden="!view.snapshot.notice">{{ view.snapshot.notice || "" }}</p>
          <button id="mini-notice-more" class="mini-notice-more" type="button" aria-controls="mini-notice-full" :aria-expanded="view.expanded" :hidden="!view.snapshot.notice" @click="callbacks.more">全文</button>
          <button id="mini-restore" class="mini-icon-button mini-restore" type="button" aria-label="还原主窗口" title="还原主窗口" @click="callbacks.restore"><Icon name="restoreWindow" /></button>
        </div>
        <div class="mini-controls" role="group" aria-label="播放控制">
          <button id="mini-previous" class="mini-icon-button" type="button" aria-label="上一首" title="上一首" :disabled="!view.snapshot.canPrevious" @click="callbacks.command('previous')"><Icon name="previous" /></button>
          <button id="mini-play-pause" class="mini-icon-button mini-play-button" type="button" title="播放/暂停" :data-playing="view.hasSnapshot ? String(Boolean(view.snapshot.isPlaying)) : undefined" :aria-label="view.snapshot.isPlaying ? '暂停' : '播放'" :disabled="!view.snapshot.hasCurrent" @click="callbacks.command('toggle_play')"><Icon name="miniPlay" :active="Boolean(view.snapshot.isPlaying)" /></button>
          <button id="mini-next" class="mini-icon-button" type="button" aria-label="下一首" title="下一首" :disabled="!view.snapshot.canNext" @click="callbacks.command('next')"><Icon name="next" /></button>
          <button id="mini-favorite" class="mini-icon-button mini-favorite" :class="{ 'is-favorited': Boolean(view.snapshot.isFavorited) }" type="button" title="喜欢" :aria-label="view.snapshot.isFavorited ? '取消喜欢' : '喜欢'" :disabled="!view.snapshot.favoriteBvid" @click="callbacks.command('toggle_favorite')"><Icon name="favorite" :active="Boolean(view.snapshot.isFavorited)" /></button>
          <DsIconButton id="mini-lyrics" v-sync class="mini-icon-button mini-lyrics-button" :label="view.lyric?.ai ? '歌词（来自 B 站 AI 字幕）' : '歌词'" :aria-pressed="view.lyricsOn" @click="callbacks.lyrics"><Icon name="lyrics" :active="view.lyricsOn" /><span v-if="view.lyric?.ai" class="mini-ai" aria-hidden="true">AI</span></DsIconButton>
        </div>
      </div>
      <div id="mini-notice-full" class="mini-notice-full" role="region" aria-label="提醒全文" tabindex="0" :hidden="!view.expanded" @keydown="callbacks.noticeKey">{{ view.expanded ? view.snapshot.notice || "" : "" }}</div>
      <div v-if="view.progress" class="mini-progress" aria-hidden="true">
        <div :key="view.progress.seq" class="mini-progress-fill" :class="{ 'is-advancing': view.progress.duration > 0 }"
          :style="{ '--mini-progress-start': view.progress.start, '--mini-progress-sample': view.progress.sample, '--mini-progress-duration': view.progress.duration + 's' }"></div>
      </div>
    </CoverStrip>
    <span v-for="edge in edges" :key="edge" class="mini-edge" :class="`is-${edge.toLowerCase()}`" :data-resize-direction="edge" aria-hidden="true"></span>
  </main>
</template>
