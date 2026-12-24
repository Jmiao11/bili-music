<script setup lang="ts">
import { openTrackContextMenu } from "../../tracks/track-context-menu.ts";
import { watch } from "vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import Icon from "../../../app/components/Icon.vue";
import { showCoverColors } from "../cover-colors.ts";
import { markBackwards, trackDirection } from "../track-direction.ts";
import { normalizeDisplayTitle, playingSongTitle, songArtist } from "../../../shared/track-utils.ts";
import type {mainWindowRefs} from "../../../platform/main-window-refs.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { PlaybackCallbacks, PlaybackControls } from "../root-playback.ts";
import { compatibilityQualityHint, projectAudioQualityLabel, projectPlaybackProgress } from "../playback-display-view.ts";
import type { QueueDrawerView } from "../queue-drawer-view.ts";
import type { queueDrawerCallbacks } from "../queue-drawer.ts";
const props = defineProps<{drawer:QueueDrawerView; drawerCallbacks:typeof queueDrawerCallbacks;mainWindowRefs:typeof mainWindowRefs; display: ApplicationSnapshot["playbackDisplay"]; settings: ApplicationSnapshot["playbackSettings"]; queue: ApplicationSnapshot["playbackQueue"]; controls: PlaybackControls; callbacks: PlaybackCallbacks; status: string }>();
const timeline = () => projectPlaybackProgress(props.display);
const entry = () => props.queue.queue[props.queue.currentIndex];
const group = () => entry()?.collection;
const playing = () => props.display.view.buttonVersion ? String(props.display.buttonPlaying) : undefined;
const artist = () => {
  const { uploader, actionTrack } = props.display.renderedTrack;
  return songArtist({ uploader, musicMetadata: actionTrack?.musicMetadata });
};
const coverUrl = () => props.display.presentation.thumbnailSet ? props.display.renderedTrack.thumbnailUrl : undefined;
watch(coverUrl, url => { void showCoverColors(url ?? ""); }, { immediate: true });
const songTitle = () => playingSongTitle(props.display.renderedTrack, !props.controls.pagesHidden);
const qualityLabel = () => projectAudioQualityLabel(props.display.audioQuality);
const qualityAriaLabel = () => {
  const label = qualityLabel();
  return label === "音质" ? label : `音质：${label}`;
};
</script>
<template>
<footer id="result" :ref="element => mainWindowRefs.result(element as HTMLElement|null)" class="player-bar panel" :style="{ '--dir': trackDirection(queue) }" aria-label="当前播放">
      <div class="now-playing">
        <button id="open-immersive-cover-button" class="player-cover-button" type="button" aria-label="打开沉浸页与歌词" @click="callbacks.openImmersive()"><img id="thumbnail" alt="视频封面" width="40" height="40" referrerpolicy="no-referrer" :src="coverUrl()" /><Icon name="lyrics" class="player-cover-hint" :size="16" /></button>
        <div class="track-copy">
          <strong id="title" :title="songTitle()"><span :key="songTitle()" class="ds-slide-in">{{ songTitle() }}</span></strong>
          <span class="player-subtitle">
            <span class="player-byline"><span :key="artist()" class="ds-slide-in"><span id="uploader">{{ artist() }}</span><span v-if="display.renderedTrack.videoTitle && display.renderedTrack.videoTitle !== display.renderedTrack.title" class="player-video-title"> · {{ normalizeDisplayTitle(display.renderedTrack.videoTitle) }}</span></span></span>
            <span class="player-pages-group" :hidden="controls.pagesHidden && !group()">
              <span v-if="group()" class="player-collection-position ds-chip">合集 {{ group()!.memberIndex + 1 }}/{{ group()!.data.snapshot.items.length }}</span>
              <button id="player-pages-button" :ref="element => mainWindowRefs.playerPagesButton(element as HTMLButtonElement|null)" class="player-pages-button ds-chip" type="button" title="查看分P" :hidden="controls.pagesHidden" :aria-label="controls.pagesLabel" @click="callbacks.pages()" >{{ controls.pagesText }}</button>
              <button id="skip-video-button" class="player-skip-video-button ds-chip" type="button" title="跳过剩下的，播放下一首" aria-label="跳过本次合集，播放下一首" @click="callbacks.skip()" >
                <Icon name="skip" :size="12" />
              </button>
            </span>
          </span>
        </div>
      </div>

      <div class="transport-area">
        <div class="transport-controls" aria-label="播放控制">
          <label class="shuffle-control" aria-label="随机播放">
            <input id="shuffle-toggle" type="checkbox"  :checked="controls.shuffle" @change="callbacks.shuffle(($event.target as HTMLInputElement).checked)" />
            <span class="ds-ib ds-ib--sm" title="随机播放">
              <Icon name="shuffle" :size="16" />
            </span>
          </label>
          <DsIconButton id="previous-button" size="sm" label="上一首" @click="markBackwards(); callbacks.previous()"><Icon name="previous" class="is-solid is-glyph" :size="18" /></DsIconButton>
          <DsIconButton id="play-pause-button" :button-ref="mainWindowRefs.resumePlayPauseButton" class="player-play" :data-playing="playing()" :label="display.buttonPlaying ? '暂停' : '播放'" @click="callbacks.toggle()"><Icon :key="String(display.buttonPlaying)" :name="display.buttonPlaying ? 'pause' : 'play'" class="is-solid ds-icon-swap" :size="24" /></DsIconButton>
          <DsIconButton id="next-button" size="sm" label="下一首" @click="callbacks.next()"><Icon name="next" class="is-solid is-glyph" :size="18" /></DsIconButton>
          <DsIconButton id="loop-mode-button" size="sm" :data-loop-mode="controls.loopMode" :label="controls.loopLabel ?? '循环方式'" :class="{ 'is-active': controls.loopActive }" @click="callbacks.loop()"><Icon :key="controls.loopMode" :name="controls.loopMode === 'single' ? 'repeatOne' : 'repeat'" class="ds-icon-swap" :size="16" /></DsIconButton>
        </div>

        <div class="timeline">
          <span id="current-time">{{ timeline().currentTime }}</span>
          <input id="progress-slider" class="ds-range ds-range--line" type="range" min="0" step="0.01" aria-label="播放进度"  :max="timeline().max" :value="timeline().value" :style="timeline().styled ? { '--progress': timeline().progress } : undefined" @pointerdown="callbacks.seekStart()" @input="callbacks.preview(($event.target as HTMLInputElement).value)" @pointerup="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" @pointercancel="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" @lostpointercapture="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" @change="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)" />
          <span id="duration">{{ timeline().duration }}</span>
        </div>
      </div>

      <div class="right-tools">
        <div class="player-tool-group player-library-tools">
          <button id="player-audio-quality" :ref="element => mainWindowRefs.playerQualityButton(element as HTMLButtonElement|null)" class="player-quality-button ds-micro" type="button" :aria-label="qualityAriaLabel()" :title="display.audioQuality.isFallback ? compatibilityQualityHint : '当前音质'" aria-haspopup="menu" aria-controls="player-quality-menu" :aria-expanded="display.audioQualityMenu" :disabled="!display.currentTrack.hasCurrent" :onClick="display.currentTrack.hasCurrent ? callbacks.qualityToggle : undefined" :onKeydown="display.currentTrack.hasCurrent ? callbacks.qualityKeydown : undefined">{{ qualityLabel() }}</button>
          <DsIconButton id="favorite-current-button" class="favorite-current-button" label="喜欢当前歌曲" :disabled="!display.renderedTrack.actionTrack" :data-favorite-bvid="display.renderedTrack.actionTrack?.bvid ?? ''" :class="{ 'is-favorited': controls.barFavorited }" :title="controls.barFavorited ? '取消喜欢当前歌曲' : '喜欢当前歌曲'" @click="callbacks.favorite(display.renderedTrack.actionTrack)"><span class="sr-only" aria-hidden="true">{{ controls.barFavorited ? '♥' : '♡' }}</span><Icon :key="String(controls.barFavorited)" name="heart" class="ds-icon-swap" :class="{ 'is-solid': controls.barFavorited }" :size="16" /></DsIconButton>
          <DsIconButton id="add-playlist-current-button" icon="plus" label="加入歌单" :disabled="!display.renderedTrack.actionTrack" @click="callbacks.addPlaylist(display.renderedTrack.actionTrack)" />
          <DsIconButton id="open-bilibili-bar-button" icon="ellipsis" label="更多操作" aria-haspopup="menu" :disabled="!display.renderedTrack.actionTrack" @click="openTrackContextMenu({kind: 'player', title: songTitle()}, $event.currentTarget as HTMLElement)" />
        </div>
        <div class="player-tool-group player-navigation-tools">
          <DsIconButton id="open-immersive-button" class="player-immersive-button" icon="lyrics" label="打开沉浸播放页" title="歌词" @click="callbacks.openImmersive()" />
          <button id="queue-position" :ref="element => mainWindowRefs.queueButton(element as HTMLButtonElement|null)" class="queue-position ds-micro" type="button" aria-label="播放队列" title="播放队列" aria-controls="queue-drawer" :aria-expanded="drawer.stage.open" :disabled="drawer.count === 0" @click="drawerCallbacks.toggle"><Icon name="queue" :size="16" />{{ controls.queuePosition }}</button>
        </div>
        <div class="player-tool-group player-sound-tools">
          <label class="volume-control" aria-label="音量">
            <Icon name="volume" :size="16" />
            <input id="volume-slider" class="ds-range ds-range--line" type="range" min="0" max="1" step="0.01"  :value="settings.userVolume" :style="settings.view.volumeVersion ? { '--progress': `${settings.userVolume * 100}%` } : undefined" @input="callbacks.volume(($event.target as HTMLInputElement).value)" />
          </label>
        </div>
      </div>
    </footer>
</template>
