<script setup lang="ts">
import { prepareTouchPage } from "../../../app/mobile-nav.ts";
import { openTrackContextMenu } from "../../tracks/track-context-menu.ts";
import { computed, onUnmounted, useTemplateRef, watch } from "vue";
import { playerSheet } from "../../immersive/player-sheet.ts";
import { isNarrow, isTouch, reducedMotion } from "../../../platform/viewport.ts";
import { bindDrag, flung } from "../../../shared/drag.ts";
import { createSpring } from "../../../shared/spring.ts";
import { songArtist, songTitle as trackTitle } from "../../../shared/track-utils.ts";
import { neighborTrack } from "../neighbors.ts";
import DsHit from "../../../shared/DsHit.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import Icon from "../../../app/components/Icon.vue";
import { showCoverColors } from "../cover-colors.ts";
import { markBackwards, trackDirection } from "../track-direction.ts";
import { normalizeDisplayTitle, playingIdentity } from "../../../shared/track-utils.ts";
import type {mainWindowRefs} from "../../../platform/main-window-refs.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { PlaybackCallbacks, PlaybackControls } from "../root-playback.ts";
import { compatibilityQualityHint, projectAudioQualityLabel, projectPlaybackProgress } from "../playback-display-view.ts";
import type { QueueDrawerView } from "../queue-drawer-view.ts";
import type { queueDrawerCallbacks } from "../queue-drawer.ts";
const props = defineProps<{ /** 手机：上滑展开播放页，左右滑切歌。 */ mobile?: boolean; resume?: boolean; drawer:QueueDrawerView; drawerCallbacks:typeof queueDrawerCallbacks;mainWindowRefs:typeof mainWindowRefs; display: ApplicationSnapshot["playbackDisplay"]; settings: ApplicationSnapshot["playbackSettings"]; queue: ApplicationSnapshot["playbackQueue"]; controls: PlaybackControls; callbacks: PlaybackCallbacks; status: string; matched: ApplicationSnapshot["lyricsDisplay"]["resolvedTrack"] }>();
const barStyle = computed(() => ({ "--dir": trackDirection(props.queue) }));
const timeline = () => projectPlaybackProgress(props.display);
const entry = () => props.queue.queue[props.queue.currentIndex];
const group = () => entry()?.collection;
const playing = () => props.display.view.buttonVersion ? String(props.display.buttonPlaying) : undefined;
const identity = () => playingIdentity(props.display.renderedTrack, !props.controls.pagesHidden, props.matched);
const artist = () => identity().artist;
const coverUrl = () => props.display.presentation.thumbnailSet ? props.display.renderedTrack.thumbnailUrl : undefined;
watch(coverUrl, url => { void showCoverColors(url ?? ""); }, { immediate: true });
const songTitle = () => identity().title;
const qualityLabel = () => projectAudioQualityLabel(props.display.audioQuality);
const qualityAriaLabel = () => {
  const label = qualityLabel();
  return label === "音质" ? label : `音质：${label}`;
};

/* ---- 手机：整条可以拖 ---- */
const strip = useTemplateRef<HTMLElement>("strip");
const neighbors = computed(() => props.mobile ? ([-1, 1] as const).map(side => ({ side, track: neighborTrack(props.queue, !props.controls.pagesHidden, side) })) : []);
const slide = createSpring(value => { if (strip.value) strip.value.style.transform = value ? `translateX(${(value * 100).toFixed(2)}%)` : ""; }, () => {});
function settleSwipe(speed: number): void {
  const host = strip.value;
  if (isTouch() && reducedMotion()) return slide.drag(0);
  if (!isTouch() || !host?.animate) return slide.to(0, speed);
  slide.to(0, speed, (values, options) => [host.animate(values.map(v => ({ transform: `translateX(${v * 100}%)` })), options)]);
}
function flick(velocity: number, width: number): void {
  const at = slide.value, side = Math.abs(velocity) > 320 ? velocity < 0 ? 1 : -1 : at < -.3 ? 1 : at > .3 ? -1 : 0;
  if (side && Math.sign(at) !== side) {
    const known = neighbors.value.find(item => item.side === side)?.track, before = props.queue.currentIndex;
    if (side < 0) { markBackwards(); props.callbacks.previous(); } else props.callbacks.next();
    if (known && props.queue.currentIndex !== before) slide.drag(at + side);
  }
  settleSwipe(velocity / width);
}
let stopDrag: (() => void) | undefined;
watch(() => props.mobile, on => {
  stopDrag?.();
  const host = document.getElementById("result");
  if (!on || !host) return;
  let from = 0;
  stopDrag = bindDrag(host, {
    axis: "xy",
    start(axis, delta, target) {
      // 宽播放条上还有别的按钮，只有歌名那一块能左右滑。
      if (axis === "x") { if (!isNarrow() && !target.closest(".now-playing")) return false; from = slide.value; return; }
      if (delta > 0 || !props.queue.queue.length) return false;
      from = playerSheet.grab();
      props.callbacks.openImmersive();
    },
    move(delta, axis) {
      if (axis === "x") slide.drag(from + delta / (strip.value?.offsetWidth || 1));
      else playerSheet.drag(from - delta / host.offsetTop);
    },
    end(_delta, velocity, axis) {
      if (axis === "x") { flick(velocity, strip.value?.offsetWidth || 1); return; }
      const open = flung(playerSheet.value, -velocity, .3);
      if (!open) props.callbacks.closeImmersive();
      playerSheet.release(open ? 1 : 0, -velocity / host.offsetTop);
    },
    cancel(axis) {
      if (axis === "x") { slide.to(0, 0); return; }
      props.callbacks.closeImmersive();
      playerSheet.release(0, 0);
    },
  });
}, { flush: "post" });
onUnmounted(() => { stopDrag?.(); slide.set(0); });
</script>
<template>
<footer id="result" :ref="element => mainWindowRefs.result(element as HTMLElement|null)" class="player-bar panel" :style="barStyle" aria-label="当前播放">
      <div class="now-playing">
        <button id="open-immersive-cover-button" :inert="mobile || undefined" class="player-cover-button" type="button" aria-label="打开沉浸页与歌词" @click="callbacks.openImmersive()"><img id="thumbnail" alt="视频封面" width="40" height="40" referrerpolicy="no-referrer" :src="coverUrl()" /><Icon name="lyrics" class="player-cover-hint" /></button>
        <div ref="strip" class="track-copy">
          <span v-for="{ side, track } in neighbors" :key="side" class="player-neighbor" :class="side < 0 ? 'is-previous' : 'is-next'" aria-hidden="true"><template v-if="track"><strong>{{ normalizeDisplayTitle(trackTitle(track)) }}</strong><small>{{ songArtist(track) }}</small></template></span>
          <strong id="title" :title="songTitle()"><span :key="songTitle()" class="ds-slide-in">{{ songTitle() }}</span></strong>
          <span class="player-subtitle">
            <span class="player-byline"><span :key="artist()" class="ds-slide-in"><span id="uploader">{{ artist() }}</span></span></span>
            <span class="player-pages-group" :hidden="controls.pagesHidden && !group()">
              <span v-if="group()" class="player-collection-position ds-chip">合集 {{ group()!.memberIndex + 1 }}/{{ group()!.data.snapshot.items.length }}</span>
              <button id="player-pages-button" :ref="element => mainWindowRefs.playerPagesButton(element as HTMLButtonElement|null)" class="player-pages-button ds-chip" type="button" title="查看分P" :hidden="controls.pagesHidden" :aria-label="controls.pagesLabel" @click="callbacks.pages()" >{{ controls.pagesText }}</button>
              <button id="skip-video-button" class="player-skip-video-button ds-chip" type="button" title="跳过剩下的，播放下一首" aria-label="跳过本次合集，播放下一首" @click="callbacks.skip()" >
                <Icon name="skipVideo" />
              </button>
            </span>
          </span>
        </div>
        <DsHit v-if="mobile" label="打开播放页" @pointerdown="prepareTouchPage($event, 'immersive-player')" @click="callbacks.openImmersive()" />
      </div>

      <div class="transport-area">
        <div class="transport-controls" aria-label="播放控制">
          <label class="shuffle-control" aria-label="随机播放">
            <input id="shuffle-toggle" type="checkbox"  :checked="controls.shuffle" @change="callbacks.shuffle(($event.target as HTMLInputElement).checked)" />
            <span class="ds-ib ds-ib--sm" title="随机播放">
              <Icon name="shuffle" :active="controls.shuffle" />
            </span>
          </label>
          <DsIconButton id="previous-button" size="sm" label="上一首" @click="markBackwards(); callbacks.previous()"><Icon name="previous" size="lg" /></DsIconButton>
          <DsIconButton id="play-pause-button" :button-ref="mainWindowRefs.resumePlayPauseButton" class="player-play" :data-playing="playing()" :label="display.buttonPlaying ? '暂停' : resume ? '继续播放' : '播放'" @click="callbacks.toggle()"><Icon :key="String(display.buttonPlaying)" name="play" :active="display.buttonPlaying" class="ds-icon-swap" size="2xl" /></DsIconButton>
          <DsIconButton id="next-button" size="sm" label="下一首" @click="callbacks.next()"><Icon name="next" size="lg" /></DsIconButton>
          <DsIconButton id="loop-mode-button" size="sm" :data-loop-mode="controls.loopMode" :label="controls.loopLabel ?? '循环方式'" :class="{ 'is-active': controls.loopActive }" @click="callbacks.loop()"><Icon :key="controls.loopMode" name="loop" :active="controls.loopMode === 'single'" class="ds-icon-swap" /></DsIconButton>
        </div>

        <div class="timeline">
          <span id="current-time">{{ timeline().currentTime }}</span>
          <input id="progress-slider" class="ds-range ds-range--line" type="range" min="0" step="0.01" aria-label="播放进度"  :max="timeline().max" :value="timeline().value" :style="timeline().styled ? { '--progress': timeline().progress } : undefined" @pointerdown="callbacks.seekStart()" @input="callbacks.preview(($event.target as HTMLInputElement).value)" @pointerup="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" @pointercancel="display.isSeeking && callbacks.cancelSeek($event)" @lostpointercapture="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" @change="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" />
          <span id="duration">{{ timeline().duration }}</span>
        </div>
      </div>

      <div class="right-tools">
        <div class="player-tool-group player-library-tools">
          <button id="player-audio-quality" :ref="element => mainWindowRefs.playerQualityButton(element as HTMLButtonElement|null)" class="player-quality-button ds-micro" type="button" :aria-label="qualityAriaLabel()" :title="display.audioQuality.isFallback ? compatibilityQualityHint : '当前音质'" aria-haspopup="menu" aria-controls="player-quality-menu" :aria-expanded="display.audioQualityMenu" :disabled="!display.currentTrack.hasCurrent" :onClick="display.currentTrack.hasCurrent ? callbacks.qualityToggle : undefined" :onKeydown="display.currentTrack.hasCurrent ? callbacks.qualityKeydown : undefined">{{ qualityLabel() }}</button>
          <DsIconButton id="favorite-current-button" class="favorite-current-button" label="喜欢当前歌曲" :disabled="!display.renderedTrack.actionTrack" :data-favorite-bvid="display.renderedTrack.actionTrack?.bvid ?? ''" :class="{ 'is-favorited': controls.barFavorited }" :title="controls.barFavorited ? '取消喜欢当前歌曲' : '喜欢当前歌曲'" @click="callbacks.favorite(display.renderedTrack.actionTrack)"><span class="sr-only" aria-hidden="true">{{ controls.barFavorited ? '♥' : '♡' }}</span><Icon :key="String(controls.barFavorited)" name="playerFavorite" class="ds-icon-swap" :active="controls.barFavorited" /></DsIconButton>
          <DsIconButton id="add-playlist-current-button" icon="add" icon-size="lg" label="加入歌单" :disabled="!display.renderedTrack.actionTrack" @click="callbacks.addPlaylist(display.renderedTrack.actionTrack)" />
          <DsIconButton id="open-bilibili-bar-button" icon="more" label="更多操作" aria-haspopup="menu" :disabled="!display.renderedTrack.actionTrack" @click="openTrackContextMenu({kind: 'player', title: songTitle(), videoTitle: normalizeDisplayTitle(display.renderedTrack.videoTitle)}, $event.currentTarget as HTMLElement)" />
        </div>
        <div class="player-tool-group player-navigation-tools">
          <DsIconButton id="open-immersive-button" class="player-immersive-button" icon="lyrics" label="打开沉浸播放页" title="歌词" @click="callbacks.openImmersive()" />
          <button id="queue-position" :ref="element => mainWindowRefs.queueButton(element as HTMLButtonElement|null)" class="queue-position ds-micro" type="button" aria-label="播放队列" title="播放队列" aria-controls="queue-drawer" :aria-expanded="drawer.stage.open" :disabled="drawer.count === 0" @click="drawerCallbacks.toggle"><Icon name="queue" />{{ controls.queuePosition }}</button>
        </div>
        <div class="player-tool-group player-sound-tools">
          <label class="volume-control" aria-label="音量">
            <Icon name="volume" />
            <input id="volume-slider" class="ds-range ds-range--line" type="range" min="0" max="1" step="0.01"  :value="settings.userVolume" :style="settings.view.volumeVersion ? { '--progress': `${settings.userVolume * 100}%` } : undefined" @input="callbacks.volume(($event.target as HTMLInputElement).value)" />
          </label>
        </div>
      </div>
    </footer>
</template>
