<script setup lang="ts">
import { ref, onMounted, onUnmounted } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type {mainWindowRefs} from "../../../platform/main-window-refs.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { PlaybackCallbacks, PlaybackControls } from "../root-playback.ts";
import { compatibilityQualityHint, projectAudioQualityLabel, projectPlaybackProgress, audioQualityOptions } from "../playback-display-view.ts";
import type { QueueDrawerView } from "../queue-drawer-view.ts";
import type { queueDrawerCallbacks } from "../queue-drawer.ts";
const props = defineProps<{drawer:QueueDrawerView; drawerCallbacks:typeof queueDrawerCallbacks;mainWindowRefs:typeof mainWindowRefs; display: ApplicationSnapshot["playbackDisplay"]; settings: ApplicationSnapshot["playbackSettings"]; queue: ApplicationSnapshot["playbackQueue"]; controls: PlaybackControls; callbacks: PlaybackCallbacks; status: string }>();
const sheetOpen = ref(false);
let sheetCloseHandler: ((event: MouseEvent) => void) | null = null;
let sheetPointerStart: { outside: boolean; x: number; y: number } | null = null;
const SHEET_SWIPE_CLOSE_PX = 10;
onMounted(() => {
  sheetCloseHandler = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (target && target.closest("#player-more-sheet, #player-more-button")) return;
    sheetOpen.value = false;
  };
  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Element | null;
    sheetPointerStart = { outside: !(target && target.closest("#player-more-sheet, #player-more-button")), x: event.clientX, y: event.clientY };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!sheetPointerStart || !sheetPointerStart.outside) return;
    const dx = event.clientX - sheetPointerStart.x;
    const dy = event.clientY - sheetPointerStart.y;
    if (Math.hypot(dx, dy) >= SHEET_SWIPE_CLOSE_PX) {
      sheetOpen.value = false;
      sheetPointerStart = null;
    }
  };
  document.addEventListener("click", sheetCloseHandler, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointermove", onPointerMove, true);
});
onUnmounted(() => {
  if (sheetCloseHandler) document.removeEventListener("click", sheetCloseHandler, true);
  sheetCloseHandler = null;
  sheetPointerStart = null;
});
const closeSheet = () => { sheetOpen.value = false; };
const timeline = () => projectPlaybackProgress(props.display);
const entry = () => props.queue.queue[props.queue.currentIndex];
const group = () => entry()?.collection;
const playing = () => props.display.view.buttonVersion ? String(props.display.buttonPlaying) : undefined;
const qualityLabel = () => projectAudioQualityLabel(props.display.audioQuality);
const qualityAriaLabel = () => {
  const label = qualityLabel();
  return label === "音质" ? label : `音质：${label}`;
};
</script>
<template>
<footer id="result" :ref="element => mainWindowRefs.result(element as HTMLElement|null)" class="player-bar panel" aria-label="当前播放">
      <div class="now-playing">
        <button id="open-immersive-cover-button" class="player-cover-button" type="button" aria-label="打开沉浸页与歌词" @click="callbacks.openImmersive()"><img id="thumbnail" alt="视频封面" width="40" height="40" referrerpolicy="no-referrer"  :src="display.presentation.thumbnailSet ? display.renderedTrack.thumbnailUrl : undefined" /><Icon name="lyrics" class="player-cover-hint" /></button>
        <div class="track-copy">
          <strong id="title">{{ display.renderedTrack.title }}</strong>
          <span class="player-subtitle">
            <span class="player-byline"><span id="uploader">{{ display.renderedTrack.uploader }}</span><span v-if="display.renderedTrack.videoTitle && display.renderedTrack.videoTitle !== display.renderedTrack.title" class="player-video-title"> · {{ display.renderedTrack.videoTitle }}</span></span>
            <span v-if="!controls.pagesHidden || group()" class="player-position-separator" aria-hidden="true">·</span>
            <span class="player-pages-group" :hidden="controls.pagesHidden && !group()">
              <span v-if="group()" class="player-collection-position">合集 {{ group()!.memberIndex + 1 }}/{{ group()!.data.snapshot.items.length }}</span>
              <button id="player-pages-button" :ref="element => mainWindowRefs.playerPagesButton(element as HTMLButtonElement|null)" class="page-count-badge player-pages-button" type="button" title="查看分P" :hidden="controls.pagesHidden" :aria-label="controls.pagesLabel" @click="callbacks.pages()" >{{ controls.pagesText }}</button>
              <button id="skip-video-button" class="player-skip-video-button" type="button" title="跳过本次合集" aria-label="跳过本次合集，播放下一首" @click="callbacks.skip()" >
                <Icon name="skip" />
              </button>
            </span>
          </span>
        </div>
      </div>

      <div class="transport-area">
        <div class="transport-controls" aria-label="播放控制">
          <button id="loop-mode-button" class="mode-button icon-mode" type="button" :data-loop-mode="controls.loopMode" :title="controls.loopLabel ?? undefined" :aria-label="controls.loopLabel ?? undefined" :class="{ 'is-active': controls.loopActive }" @click="callbacks.loop()" >
            <Icon name="repeat" class="icon-repeat" />
            <Icon name="repeatOne" class="icon-repeat-one" />
          </button>
          <button id="previous-button" class="icon-button" type="button" aria-label="上一首" @click="callbacks.previous()" >
            <Icon name="previous" />
          </button>
          <button id="play-pause-button" :ref="element => mainWindowRefs.resumePlayPauseButton(element as HTMLButtonElement|null)" class="play-button" type="button" @click="callbacks.toggle()"  :data-playing="playing()" :aria-label="display.buttonPlaying ? '暂停' : '播放'" >
            <Icon :name="display.buttonPlaying ? 'pause' : 'play'" :class="display.buttonPlaying ? 'icon-pause' : 'icon-play'" />
          </button>
          <button id="next-button" class="icon-button" type="button" aria-label="下一首" @click="callbacks.next()" >
            <Icon name="next" />
          </button>
          <label class="shuffle-control" aria-label="随机播放">
            <input id="shuffle-toggle" type="checkbox"  :checked="controls.shuffle" @change="callbacks.shuffle(($event.target as HTMLInputElement).checked)" />
            <span title="随机播放">
              <Icon name="shuffle" />
            </span>
          </label>
        </div>

        <div class="timeline">
          <span id="current-time">{{ timeline().currentTime }}</span>
          <input id="progress-slider" type="range" min="0" step="0.01" aria-label="播放进度"  :max="timeline().max" :value="timeline().value" :style="timeline().styled ? { '--progress': timeline().progress } : undefined" @pointerdown="callbacks.seekStart()" @input="callbacks.preview(($event.target as HTMLInputElement).value)" @pointerup="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" @pointercancel="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" @lostpointercapture="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" @change="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" />
          <span id="duration">{{ timeline().duration }}</span>
        </div>
      </div>

      <div class="right-tools">
        <div class="player-tool-group player-library-tools">
          <button id="favorite-current-button" class="tool-button favorite-current-button" type="button" aria-label="收藏当前歌曲" :disabled="!display.renderedTrack.actionTrack" :data-favorite-bvid="display.renderedTrack.actionTrack?.bvid ?? ''" :class="{ 'is-favorited': controls.barFavorited }" :title="controls.barFavorited ? '取消收藏当前歌曲' : '收藏当前歌曲'" @click="callbacks.favorite(display.renderedTrack.actionTrack)" ><span class="sr-only" aria-hidden="true">{{ controls.barFavorited ? '♥' : '♡' }}</span><Icon name="heart" /></button>
          <button id="add-playlist-current-button" class="tool-button" type="button" aria-label="加入歌单" title="加入歌单" @click="callbacks.addPlaylist(display.renderedTrack.actionTrack)" :disabled="!display.renderedTrack.actionTrack" >
            <Icon name="plus" />
          </button>
        </div>
        <div class="player-tool-group player-navigation-tools">
          <button id="open-immersive-button" class="tool-button player-immersive-button" type="button" aria-label="打开沉浸播放页" @click="callbacks.openImmersive()" >
            <Icon name="lyrics" />
          </button>
          <button id="open-bilibili-bar-button" class="tool-button" type="button" aria-label="在 B站打开" @click="callbacks.openVideo(display.renderedTrack.actionTrack?.bvid ?? '')" :disabled="!display.renderedTrack.actionTrack" >
            <Icon name="external" />
          </button>
          <button id="player-more-button" class="tool-button player-more-button" type="button" aria-label="更多播放控制" :aria-expanded="sheetOpen" aria-haspopup="dialog" @click="sheetOpen = !sheetOpen" ><Icon name="sliders" /></button>
          <button id="queue-position" :ref="element => mainWindowRefs.queueButton(element as HTMLButtonElement|null)" class="queue-position" type="button" aria-label="播放队列" aria-controls="queue-drawer" :aria-expanded="drawer.stage.open" :disabled="drawer.count === 0" @click="drawerCallbacks.toggle"><Icon name="queue" />{{ controls.queuePosition }}</button>
        </div>
        <div class="player-tool-group player-sound-tools">
          <button id="player-audio-quality" :ref="element => mainWindowRefs.playerQualityButton(element as HTMLButtonElement|null)" class="player-quality-button" type="button" :aria-label="qualityAriaLabel()" :title="display.audioQuality.isFallback ? compatibilityQualityHint : undefined" aria-haspopup="menu" aria-controls="player-quality-menu" :aria-expanded="!!display.audioQualityMenu" :disabled="!display.currentTrack.hasCurrent" :onClick="display.currentTrack.hasCurrent ? callbacks.qualityToggle : undefined" :onKeydown="display.currentTrack.hasCurrent ? callbacks.qualityKeydown : undefined"><span>{{ qualityLabel() }}</span><Icon name="chevronDown" :size="12" /></button>
          <label class="volume-control" aria-label="音量">
            <Icon name="volume" />
            <input id="volume-slider" type="range" min="0" max="1" step="0.01"  :value="settings.userVolume" :style="settings.view.volumeVersion ? { '--progress': `${settings.userVolume * 100}%` } : undefined" @input="callbacks.volume(($event.target as HTMLInputElement).value)" />
          </label>
        </div>
      </div>
      <Teleport to="body">
        <div id="player-more-backdrop" class="player-more-backdrop" :hidden="!sheetOpen" aria-hidden="true" @click="sheetOpen = false"></div>
      </Teleport>
      <div id="player-more-sheet" class="player-more-sheet" :hidden="!sheetOpen" role="dialog" aria-label="更多播放控制">
        <div class="player-more-sheet-row">
          <button type="button" class="mode-button sheet-mode-button" :class="{ 'is-active': controls.loopActive }" :data-loop-mode="controls.loopMode" :title="controls.loopLabel ?? undefined" :aria-label="controls.loopLabel ?? undefined" @click="callbacks.loop()">
            <Icon :name="controls.loopMode === 'single' ? 'repeatOne' : 'repeat'" />
            <span class="sheet-control-label">循环</span>
          </button>
          <button type="button" class="mode-button sheet-shuffle" :class="{ 'is-active': controls.shuffle }" :aria-pressed="controls.shuffle" aria-label="随机播放" @click="callbacks.shuffle(!controls.shuffle)">
            <Icon name="shuffle" />
            <span class="sheet-control-label">随机</span>
          </button>
        </div>
        <div class="player-more-sheet-row row-action-mode-row" role="group" aria-label="曲目行操作模式">
          <button type="button" class="mode-button sheet-mode-button" :class="{ 'is-active': controls.rowActionMode === 'queue' }" :aria-pressed="controls.rowActionMode === 'queue'" aria-label="曲目行显示下一首播放" @click="callbacks.setRowActionMode('queue')">
            <Icon name="queueNext" />
            <span class="sheet-control-label">下一首</span>
          </button>
          <button type="button" class="mode-button sheet-mode-button" :class="{ 'is-active': controls.rowActionMode === 'favorite' }" :aria-pressed="controls.rowActionMode === 'favorite'" aria-label="曲目行显示收藏" @click="callbacks.setRowActionMode('favorite')">
            <Icon name="heart" />
            <span class="sheet-control-label">收藏</span>
          </button>
          <button type="button" class="mode-button sheet-mode-button" :class="{ 'is-active': controls.rowActionMode === 'remove' }" :aria-pressed="controls.rowActionMode === 'remove'" :disabled="!controls.rowActionRemoveEnabled" aria-label="曲目行显示从歌单删除" :title="controls.rowActionRemoveEnabled ? '从歌单删除曲目' : '仅歌单内可使用删除模式'" @click="callbacks.setRowActionMode('remove')">
            <Icon name="minus" />
            <span class="sheet-control-label">删除</span>
          </button>
        </div>
        <div class="player-more-sheet-row">
          <button type="button" class="mode-button sheet-action-button" :class="{ 'is-favorited': controls.barFavorited }" :disabled="!display.renderedTrack.actionTrack" :data-favorite-bvid="display.renderedTrack.actionTrack?.bvid ?? ''" :title="controls.barFavorited ? '♥ 已收藏' : '♡ 收藏'" :aria-label="controls.barFavorited ? '取消收藏当前歌曲' : '收藏当前歌曲'" @click="callbacks.favorite(display.renderedTrack.actionTrack)">
            <Icon name="heart" />
            <span class="sheet-control-label">{{ controls.barFavorited ? '♥ 已收藏' : '♡ 收藏' }}</span>
          </button>
          <button type="button" class="mode-button sheet-action-button" :disabled="!display.renderedTrack.actionTrack" aria-label="加入歌单" title="加入歌单" @click="closeSheet(); callbacks.addPlaylist(display.renderedTrack.actionTrack)">
            <Icon name="plus" />
            <span class="sheet-control-label">加入歌单</span>
          </button>
        </div>
        <div class="player-more-sheet-row">
          <span class="sheet-row-label">音质</span>
          <div class="player-more-quality-options">
            <button v-for="(option, value) in audioQualityOptions" :key="value" type="button" role="menuitemradio" :aria-checked="controls.audioQuality === value" :data-quality="value" :class="{ 'is-selected': controls.audioQuality === value }" @click="callbacks.qualityChoose(value)">{{ option.label }}</button>
          </div>
        </div>
        <div class="player-more-sheet-row">
          <span class="sheet-row-label">音量</span>
          <label class="volume-control sheet-volume">
            <Icon name="volume" />
            <input type="range" min="0" max="1" step="0.01" :value="settings.userVolume" @input="callbacks.volume(($event.target as HTMLInputElement).value)" />
          </label>
        </div>
      </div>
    </footer>
</template>
