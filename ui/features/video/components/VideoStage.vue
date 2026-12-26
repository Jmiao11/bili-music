<script setup lang="ts">
import { computed, shallowRef } from "vue";
import { isAndroid } from "../../../platform/viewport.ts";
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import DanmakuVideo from "../../danmaku/components/DanmakuVideo.vue";
import type { DanmakuComment } from "../../danmaku/danmaku-list.ts";
import type { DanmakuSnapshot } from "../../danmaku/danmaku-state.ts";
import type { VideoCallbacks } from "../video-port.ts";
import type { VideoSnapshot } from "../video-state.ts";
import VideoLayer from "./VideoLayer.vue";

/** 盖在封面上的视频画面、画面里的弹幕和提示。一直在封面的框里，换档时跟着框变大变小。 */
const props = defineProps<{
  video: VideoSnapshot;
  callbacks: VideoCallbacks;
  display: ApplicationSnapshot["playbackDisplay"];
  /** 展开整屏歌词时，封面缩小，暂停画面。 */
  suspended: boolean;
  /** 框的比例固定（手机的标准档），竖屏和 4:3 要完整显示；其他时候框就是画面的比例。 */
  fixed: boolean;
  mobile: boolean;
  danmaku: DanmakuSnapshot;
  /** 要画在画面里的弹幕；画在歌词页时是空的。 */
  comments: readonly DanmakuComment[];
  /** 底部有歌词时给弹幕让出多少。 */
  reserve: number;
}>();
const emit = defineEmits<{ ratio: [ratio: number] }>();
const aspect = shallowRef(16 / 9);
function sized(ratio: number): void { aspect.value = ratio; emit("ratio", ratio); }

// 安卓展开歌词时只保留已有画面。切歌、后台和退出仍立即释放，不在歌词页新开解码器。
const source = computed<VideoSnapshot["source"]>(previous => {
  if (!props.display.presentation.immersiveOpen || !props.video.online || !props.video.windowShown) return null;
  if (props.suspended && (!isAndroid() || previous !== props.video.source)) return null;
  return props.video.source;
});
const hint = computed(() => props.suspended ? "" : !props.video.online ? "没有网络，恢复后继续显示画面" : props.video.status === "loading" ? "正在加载画面"
  : props.video.status === "idle" && !props.display.buttonPlaying ? "播放后显示画面" : "");
</script>
<template>
  <div class="video-stage" :class="{ 'is-shown': source && !suspended && video.status === 'shown' }">
    <VideoLayer v-if="source" :key="source.videoUrl" :src="source.videoUrl" :suspended="suspended" :fixed="fixed" :playing="display.buttonPlaying" :pulse="display.view.progressVersion" :callbacks="callbacks" @ratio="sized" />
    <DanmakuVideo v-if="comments.length" :comments="comments" :settings="danmaku.video" :aspect="fixed ? 1.6 : aspect" :mobile="mobile" :reserve="reserve" :playing="display.buttonPlaying" :pulse="display.view.progressVersion" :audio="callbacks.audio" />

    <p v-if="hint" :key="hint" class="video-hint" role="status">{{ hint }}</p>
    <div v-else-if="video.status === 'failed' && !suspended" class="video-hint" role="status">
      {{ video.error }}
      <DsButton size="sm" variant="quiet" @click.stop="callbacks.retry()"><Icon name="refresh" />重试</DsButton>
    </div>
  </div>
</template>
