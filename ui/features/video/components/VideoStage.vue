<script setup lang="ts">
import { computed, nextTick, onUnmounted, shallowRef, useTemplateRef, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import { projectPlaybackProgress } from "../../playback/playback-display-view.ts";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";
import { markBackwards } from "../../playback/track-direction.ts";
import type { VideoCallbacks } from "../video-port.ts";
import { videoQualityLabel, type VideoSnapshot } from "../video-state.ts";
import DanmakuVideo from "../../danmaku/components/DanmakuVideo.vue";
import type { DanmakuComment } from "../../danmaku/danmaku-list.ts";
import type { DanmakuSnapshot } from "../../danmaku/danmaku-state.ts";
import VideoLayer from "./VideoLayer.vue";

/** 平时贴在封面上，全屏时整块搬到播放页最上面。搬动不重建 video，画面不断。 */
const props = defineProps<{
  video: VideoSnapshot;
  callbacks: VideoCallbacks;
  playback: PlaybackCallbacks;
  display: ApplicationSnapshot["playbackDisplay"];
  title: string;
  artist: string;
  poster: string;
  /** 当前这句歌词。 */
  line: string;
  /** 手机展开了整屏歌词，封面缩得很小，先不加载画面。 */
  suspended: boolean;
  danmaku: DanmakuSnapshot;
  /** 要画在画面里的弹幕；画在歌词页时是空的。 */
  comments: readonly DanmakuComment[];
}>();
const emit = defineEmits<{ quality: [anchor: HTMLElement]; danmaku: [anchor: HTMLElement] }>();

const stage = useTemplateRef<HTMLElement>("stage");
const timeline = computed(() => projectPlaybackProgress(props.display));
const source = computed(() => props.display.presentation.immersiveOpen && props.video.online && props.video.windowShown && !props.suspended ? props.video.source : null);
const hint = computed(() => props.suspended ? "" : !props.video.online ? "没有网络，恢复后继续显示画面" : props.video.status === "loading" ? "正在加载画面"
  : props.video.status === "idle" && !props.display.buttonPlaying ? "播放后显示画面" : "");

/* 控制栏：几秒没有操作就收起，暂停、菜单打开或键盘停在上面时一直显示。 */
const IDLE_MS = 2600;
const idle = shallowRef(false), keyboard = shallowRef(false);
const hidden = computed(() => idle.value && props.display.buttonPlaying && !props.video.menu && !props.danmaku.menu && !keyboard.value && !props.display.isSeeking);
let timer: ReturnType<typeof setTimeout> | undefined;
function wake(): void {
  idle.value = false;
  clearTimeout(timer);
  if (props.video.full) timer = setTimeout(() => { idle.value = true; }, IDLE_MS);
}
function moved(event: PointerEvent): void { if (event.pointerType !== "touch") wake(); }
/** 触屏点一下显示，再点一下收起；鼠标移动就会显示，点击不收起。 */
function tapped(event: PointerEvent): void {
  if (!props.video.full || event.pointerType !== "touch" || (event.target as HTMLElement).closest(".video-bar")) return;
  if (hidden.value) wake(); else { clearTimeout(timer); idle.value = true; }
}
function focused(event: FocusEvent): void { keyboard.value = event.target !== stage.value && (event.target as HTMLElement).matches(":focus-visible"); wake(); }
function doubled(event: MouseEvent): void {
  if (props.video.full && !(event.target as HTMLElement).closest(".video-bar")) props.callbacks.full(false);
}
watch(() => props.video.full, async full => {
  wake();
  keyboard.value = false;
  await nextTick();
  // 播放页正在收起时焦点归播放条，不抢回来。
  if (props.display.presentation.immersiveOpen) (full ? stage.value : stage.value?.querySelector<HTMLElement>(".video-full-button"))?.focus({ preventScroll: true });
}, { flush: "post" });
onUnmounted(() => clearTimeout(timer));
</script>
<template>
  <Teleport to="#immersive-player" :disabled="!video.full">
    <div ref="stage" class="video-stage" :class="{ 'is-full': video.full, 'is-shown': source && video.status === 'shown', 'is-idle': video.full && hidden }"
      :role="video.full ? 'dialog' : undefined" :aria-modal="video.full || undefined" :aria-label="video.full ? '全屏视频' : undefined" :tabindex="video.full ? -1 : undefined"
      @pointermove="moved" @pointerup="tapped" @focusin="focused" @focusout="keyboard = false" @dblclick="doubled">
      <img v-if="video.full && poster" class="video-poster" :src="poster" referrerpolicy="no-referrer" alt="" />
      <VideoLayer v-if="source" :key="source.videoUrl" :src="source.videoUrl" :playing="display.buttonPlaying" :pulse="display.view.progressVersion" :callbacks="callbacks" />
      <DanmakuVideo v-if="comments.length" :comments="comments" :settings="danmaku.video" :full="video.full" :playing="display.buttonPlaying" :pulse="display.view.progressVersion" :audio="callbacks.audio" />

      <p v-if="hint" :key="hint" class="video-hint" role="status">{{ hint }}</p>
      <div v-else-if="video.status === 'failed' && !suspended" class="video-hint" role="status">
        {{ video.error }}
        <DsButton size="sm" variant="quiet" @click.stop="callbacks.retry()"><Icon name="refresh" />重试</DsButton>
      </div>

      <DsIconButton v-if="!video.full && !suspended" class="video-full-button" label="全屏" icon="videoFull" @click.stop="callbacks.full(true)" @dblclick.stop />

      <template v-if="video.full">
        <p v-if="video.captions && line" :key="line" class="video-caption">{{ line }}</p>
        <div class="video-bar">
          <input class="ds-range ds-range--line" type="range" min="0" step="0.01" aria-label="播放进度" :max="timeline.max" :value="timeline.value" :style="{ '--progress': timeline.progress }"
            @pointerdown="playback.seekStart()"
            @input="playback.preview(($event.target as HTMLInputElement).value)"
            @pointerup="display.isSeeking && playback.seek(($event.target as HTMLInputElement).value)"
            @pointercancel="display.isSeeking && playback.seek(($event.target as HTMLInputElement).value)"
            @lostpointercapture="display.isSeeking && playback.seek(($event.target as HTMLInputElement).value)"
            @change="display.isSeeking && playback.seek(($event.target as HTMLInputElement).value)" />
          <div class="video-title"><strong>{{ title }}</strong><small>{{ artist }}</small></div>
          <div class="video-keys" role="group" aria-label="播放控制">
            <DsIconButton label="上一首" @click="markBackwards(); playback.previousImmersive()"><Icon name="previous" size="xl" /></DsIconButton>
            <DsIconButton :label="display.buttonPlaying ? '暂停' : '播放'" @click="playback.toggleImmersive()"><Icon :key="String(display.buttonPlaying)" name="play" :active="display.buttonPlaying" class="ds-icon-swap" size="2xl" /></DsIconButton>
            <DsIconButton label="下一首" @click="playback.nextImmersive()"><Icon name="next" size="xl" /></DsIconButton>
          </div>
          <div class="video-tools">
            <span class="video-time">{{ timeline.currentTime }} / {{ timeline.duration }}</span>
            <DsButton v-if="video.source" size="sm" variant="quiet" :aria-label="`清晰度：${videoQualityLabel(video)}`" aria-haspopup="menu" :aria-expanded="video.menu" @click="emit('quality', $event.currentTarget as HTMLElement)">{{ videoQualityLabel(video) }}</DsButton>
            <DsIconButton label="弹幕" icon="danmaku" :class="{ 'is-active': danmaku.enabled, 'is-off': !danmaku.enabled }" aria-haspopup="menu" :aria-expanded="danmaku.menu" @click="emit('danmaku', $event.currentTarget as HTMLElement)" />
            <DsIconButton label="歌词" :title="video.captions ? '关闭歌词' : '显示歌词'" :aria-pressed="video.captions" :class="{ 'is-active': video.captions }" icon="lyrics" @click="callbacks.captions()" />
            <DsIconButton label="退出全屏" icon="videoFull" active @click="callbacks.full(false)" />
          </div>
        </div>
      </template>
    </div>
  </Teleport>
</template>
