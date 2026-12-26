<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { DanmakuSnapshot } from "../../danmaku/danmaku-state.ts";
import { projectPlaybackProgress } from "../../playback/playback-display-view.ts";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";
import { markBackwards } from "../../playback/track-direction.ts";
import type { VideoCallbacks } from "../../video/video-port.ts";
import { videoQualityLabel, type VideoSnapshot } from "../../video/video-state.ts";
import type { StageCallbacks } from "../stage-port.ts";

/** 全屏时浮在画面上的东西：换歌时的歌名，和动一下才出现的一小组按钮。 */
const props = defineProps<{
  title: string;
  artist: string;
  /** 换歌、换分 P 就变。 */
  track: string;
  /** 一段时间没有操作，按钮收起。 */
  quiet: boolean;
  captions: boolean;
  display: ApplicationSnapshot["playbackDisplay"];
  playback: PlaybackCallbacks;
  stage: StageCallbacks;
  video: VideoSnapshot;
  videoCallbacks: VideoCallbacks;
  videoLabel: string;
  danmaku: DanmakuSnapshot;
}>();
const emit = defineEmits<{ quality: [anchor: HTMLElement]; danmaku: [anchor: HTMLElement] }>();
const timeline = computed(() => projectPlaybackProgress(props.display));

/** 换歌后歌名停留这么久。 */
const TITLE_MS = 3600;
const fresh = shallowRef(true), overlay = useTemplateRef<HTMLElement>("overlay");
let timer: ReturnType<typeof setTimeout> | undefined;
function announce(): void {
  fresh.value = true;
  clearTimeout(timer);
  timer = setTimeout(() => { fresh.value = false; }, TITLE_MS);
}
watch(() => [props.track, props.title], announce, { immediate: true });
onMounted(() => overlay.value?.focus({ preventScroll: true }));
onUnmounted(() => clearTimeout(timer));
</script>
<template>
  <div ref="overlay" class="stage-overlay" :class="{ 'is-quiet': quiet }" role="group" aria-label="全屏播放" tabindex="-1">
    <div class="stage-title" :class="{ 'is-away': quiet && !fresh }"><strong :key="title" class="ds-slide-in">{{ title }}</strong><span :key="artist" class="ds-slide-in">{{ artist }}</span></div>
    <div class="stage-bar">
      <div class="stage-keys" role="group" aria-label="播放控制">
        <DsIconButton label="上一首" @click="markBackwards(); playback.previousImmersive()"><Icon name="previous" size="xl" /></DsIconButton>
        <DsIconButton :label="display.buttonPlaying ? '暂停' : '播放'" @click="playback.toggleImmersive()"><Icon :key="String(display.buttonPlaying)" name="play" :active="display.buttonPlaying" class="ds-icon-swap" size="2xl" /></DsIconButton>
        <DsIconButton label="下一首" @click="playback.nextImmersive()"><Icon name="next" size="xl" /></DsIconButton>
      </div>
      <div class="stage-progress">
        <span>{{ timeline.currentTime }}</span>
        <input class="ds-range ds-range--line" type="range" min="0" step="0.01" aria-label="播放进度" :max="timeline.max" :value="timeline.value" :style="{ '--progress': timeline.progress }"
          @pointerdown="playback.seekStart()"
          @input="playback.preview(($event.target as HTMLInputElement).value)"
          @pointerup="display.isSeeking && playback.seek(($event.target as HTMLInputElement).value)"
          @pointercancel="display.isSeeking && playback.seek(($event.target as HTMLInputElement).value)"
          @lostpointercapture="display.isSeeking && playback.seek(($event.target as HTMLInputElement).value)"
          @change="display.isSeeking && playback.seek(($event.target as HTMLInputElement).value)" />
        <span>{{ timeline.duration }}</span>
      </div>
      <div class="stage-tools">
        <DsButton v-if="video.enabled && video.source" size="sm" variant="quiet" :aria-label="`清晰度：${videoQualityLabel(video)}`" aria-haspopup="menu" :aria-expanded="video.menu" @click="emit('quality', $event.currentTarget as HTMLElement)">{{ videoQualityLabel(video) }}</DsButton>
        <DsIconButton :label="videoLabel" :class="{ 'is-active': video.enabled }" :aria-pressed="video.enabled" @click="videoCallbacks.toggle()"><Icon name="video" :active="video.enabled" /></DsIconButton>
        <DsIconButton label="弹幕" icon="danmaku" :class="{ 'is-active': danmaku.enabled }" aria-haspopup="menu" :aria-expanded="danmaku.menu" @click="emit('danmaku', $event.currentTarget as HTMLElement)" />
        <DsIconButton label="歌词" :title="captions ? '关闭歌词' : '显示歌词'" :aria-pressed="captions" :class="{ 'is-active': captions }" icon="lyrics" @click="stage.captions()" />
        <DsIconButton label="退出全屏" icon="stageFull" active @click="stage.retreat()" />
      </div>
    </div>
  </div>
</template>
