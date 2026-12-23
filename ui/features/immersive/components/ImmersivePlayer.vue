<script setup lang="ts">
import { computed, shallowRef, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import CommentPanel from "../../interactions/CommentPanel.vue";
import type { InteractionSnapshot } from "../../interactions/interaction-state.ts";
import type { AccountCallbacks } from "../../account/account-port.ts";
import LyricsDisplay from "./LyricsDisplay.vue";
import { displaySongTitle, normalizeDisplayTitle } from "../../../shared/track-utils.ts";
import { parseLocalTrackIdentity } from "../lyric-timeline.ts";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { PlaybackCallbacks, PlaybackControls } from "../../playback/root-playback.ts";
import { projectPlaybackProgress } from "../../playback/playback-display-view.ts";

const props = defineProps<{
  interactions: InteractionSnapshot;
  account: AccountCallbacks;
  mid?: number;
  pageNumber: number;
  audioReady: boolean;
  draftBindings: typeof draftBindings;
  display: ApplicationSnapshot["playbackDisplay"];
  controls: PlaybackControls;
  lyrics: ApplicationSnapshot["lyricsDisplay"];
  callbacks: PlaybackCallbacks;
}>();

const bv = computed(() => props.display.currentTrack.bvid);
const entry = computed(() => props.interactions.videos[bv.value]);
const video = computed(() => entry.value?.video);
const status = computed(() => entry.value?.status);
const blocked = computed(() => !!props.mid && (!status.value || entry.value.loading || entry.value.busy));
const showing = computed(() => props.interactions.open && props.interactions.bvid === bv.value);
function comments(open: boolean) {
  props.account.interactions.comments(bv.value, open);
}
function seek(time: number) {
  if (props.audioReady && time >= 0 && time < props.display.duration) props.callbacks.seek(String(time));
}
const mobileTab = shallowRef<"player" | "lyrics">("player");
const originOpen = shallowRef(false);

const visible = computed(() => !props.display.presentation.immersiveHidden);
const timeline = computed(() => projectPlaybackProgress(props.display));
const playingAttr = computed(() => props.display.view.buttonVersion ? String(props.display.buttonPlaying) : undefined);

// 从首帧开始即优先展示可靠的 musicMetadata 或本地标题识别结果，避免等待歌词匹配后再跳变；同时保留查看原视频信息的能力。
const isMultiPagePart = computed(() => {
  const actionTrack = props.display.currentTrack.actionTrack;
  return props.controls.pagesHidden === false && Boolean(actionTrack?.title) && props.display.currentTrack.title !== actionTrack?.title;
});

const localIdentity = computed(() => {
  const current = props.display.currentTrack;
  if (!current.hasCurrent && !current.title) return { title: "", artist: "", source: "raw" as const };
  const metadata = isMultiPagePart.value ? null : current.actionTrack?.musicMetadata ?? null;
  return parseLocalTrackIdentity({
    title: current.title,
    uploader: current.uploader,
    musicMetadata: metadata,
    isMultiPage: isMultiPagePart.value,
  });
});

const primaryTitle = computed(() => {
  if (!props.display.currentTrack.hasCurrent && !props.display.currentTrack.title) return "尚未播放";
  if (localIdentity.value.source !== "raw" && localIdentity.value.title) {
    return localIdentity.value.title;
  }
  if (props.lyrics.status === "bound" && props.lyrics.resolvedTrack?.confirmed && props.lyrics.resolvedTrack.songName) {
    return displaySongTitle(props.lyrics.resolvedTrack.songName) || localIdentity.value.title || "尚未播放";
  }
  return localIdentity.value.title || displaySongTitle(props.display.currentTrack.title) || "尚未播放";
});

const primaryArtist = computed(() => {
  if (localIdentity.value.artist) {
    return localIdentity.value.artist;
  }
  if (props.lyrics.resolvedTrack?.confirmed && props.lyrics.resolvedTrack.singer) {
    return props.lyrics.resolvedTrack.singer;
  }
  return props.display.currentTrack.uploader || "—";
});

const rawVideoTitle = computed(() => {
  const raw = props.display.currentTrack.actionTrack?.title || props.display.renderedTrack.videoTitle || props.display.currentTrack.title;
  return normalizeDisplayTitle(raw || "");
});

const rawUploader = computed(() => props.display.currentTrack.actionTrack?.uploader || props.display.currentTrack.uploader || "");

const partTitle = computed(() => {
  const currentTitle = normalizeDisplayTitle(props.display.currentTrack.title || "");
  if (props.controls.pagesHidden === false && currentTitle && currentTitle !== rawVideoTitle.value) {
    return currentTitle;
  }
  return "";
});

const hasOriginDiff = computed(() =>
  Boolean(props.display.currentTrack.bvid) && (
    (rawVideoTitle.value && rawVideoTitle.value !== primaryTitle.value) ||
    (rawUploader.value && rawUploader.value !== primaryArtist.value) ||
    Boolean(partTitle.value)
  ),
);

const isCenteredMode = computed(() => !showing.value &&
  props.lyrics.lines.length === 0 &&
  props.lyrics.plainLines.length === 0 &&
  !props.lyrics.matchPanelOpen &&
  !props.lyrics.bestCandidate && !props.lyrics.subtitles.choices.length && !props.lyrics.subtitles.message &&
  (props.lyrics.status === "skip" || props.lyrics.status === "none" || props.lyrics.status === "idle"),
);

const mobilePreviewLyric = computed(() => {
  if (props.lyrics.lines.length > 0) {
    const active = props.lyrics.activeIndex >= 0 ? props.lyrics.lines[props.lyrics.activeIndex] : props.lyrics.lines[0];
    return active?.text ?? "";
  }
  if (props.lyrics.plainLines.length > 0) return props.lyrics.plainLines[0];
  if (props.lyrics.bestCandidate) return `待确认歌词：${props.lyrics.bestCandidate.name}`;
  return props.lyrics.placeholder || "暂无歌词";
});

watch([() => props.display.presentation.immersiveOpen, showing, mobileTab], ([open, commentsOpen, tab]) => {
  props.callbacks.lyricsSurface(open && !commentsOpen, tab === "lyrics");
});
watch(() => props.display.currentTrack.bvid, () => {
  originOpen.value = false;
});
watch(() => props.display.presentation.immersiveOpen, open => {
  if (!open) {
    originOpen.value = false;
    mobileTab.value = "player";
  }
});
watch(() => props.lyrics.matchPanelOpen, open => {
  if (open) { comments(false); mobileTab.value = "lyrics"; }
});

function toggleOriginInfo(): void {
  originOpen.value = !originOpen.value;
}
</script>
<template>
  <section
    id="immersive-player"
    class="immersive-player"
    aria-label="沉浸播放页"
    :hidden="display.presentation.immersiveHidden"
    :class="{
      'is-open': display.presentation.immersiveOpen,
      'is-playing': display.buttonPlaying,
      'is-centered-mode': isCenteredMode,
      'is-mobile-lyrics': mobileTab === 'lyrics',
    }"
    :aria-hidden="!display.presentation.immersiveOpen"
    @transitionend="callbacks.immersiveTransition($event)"
    @click="callbacks.immersiveBackdrop($event)"
  >
    <div
      class="immersive-backdrop"
      data-close-immersive="true"
      :style="display.currentTrack.thumbnailUrl ? { backgroundImage: `url(${JSON.stringify(display.currentTrack.thumbnailUrl)})` } : undefined"
    ></div>

    <div class="immersive-sheet panel" role="dialog" aria-modal="true" aria-labelledby="immersive-title">
      <header class="immersive-header">
        <button id="close-immersive-button" class="imm-close-btn" type="button" aria-label="收起沉浸播放页" @click="callbacks.closeImmersive()">
          <Icon name="chevronDown" :size="16" />
          <span>收起</span>
        </button>

        <div v-if="visible" class="immersive-mobile-tabs" role="tablist" aria-label="视图切换">
          <button
            type="button"
            role="tab"
            :aria-selected="!showing && mobileTab === 'player'"
            class="immersive-mobile-tab"
            :class="{ 'is-active': !showing && mobileTab === 'player' }"
            @click="comments(false); mobileTab = 'player'"
          >歌曲</button>
          <button
            type="button"
            role="tab"
            :aria-selected="!showing && mobileTab === 'lyrics'"
            class="immersive-mobile-tab"
            :class="{ 'is-active': !showing && mobileTab === 'lyrics' }"
            @click="comments(false); mobileTab = 'lyrics'"
          >歌词</button>
          <button v-if="bv" type="button" role="tab" :aria-selected="showing" class="immersive-mobile-tab" :class="{ 'is-active': showing }" @click="comments(true)">评论</button>
        </div>

        <div v-if="visible && bv" class="bili-tabs" role="group" aria-label="歌词与评论">
          <button type="button" :aria-pressed="!showing" @click="comments(false)">歌词</button>
          <button type="button" :aria-pressed="showing" @click="comments(true)">评论</button>
        </div>
        <div class="immersive-header-spacer" aria-hidden="true"></div>
      </header>

      <div class="immersive-content" :class="{ 'is-centered': isCenteredMode }">
        <div class="immersive-stage">
          <div class="immersive-art" :class="{ 'is-empty': !display.currentTrack.thumbnailUrl }">
            <img
              id="immersive-cover"
              alt="当前歌曲封面"
              referrerpolicy="no-referrer"
              :src="display.currentTrack.thumbnailUrl || undefined"
            />
            <div v-if="!display.currentTrack.thumbnailUrl" class="immersive-cover-fallback" aria-hidden="true">
              <Icon name="disc" :size="48" />
            </div>
          </div>

          <div class="immersive-track">
            <h2 id="immersive-title">{{ primaryTitle }}</h2>
            <div class="immersive-byline">
              <p id="immersive-uploader">{{ primaryArtist }}</p>
              <button
                v-if="visible && (hasOriginDiff || video)"
                type="button"
                class="immersive-origin-trigger"
                :aria-expanded="originOpen"
                aria-label="查看原视频标题与 UP 主"
                title="查看原视频信息"
                @click="toggleOriginInfo"
              >
                <Icon name="tv" :size="12" />
                <span>原视频</span>
              </button>
            </div>

            <div v-if="visible && originOpen && (hasOriginDiff || video)" class="immersive-origin-card" role="region" aria-label="原始视频信息">
              <p class="immersive-origin-title">{{ rawVideoTitle }}</p>
              <p class="immersive-origin-meta">
                <img v-if="video?.avatar" class="bili-avatar" :src="video.avatar" referrerpolicy="no-referrer" alt="" />
                <span>UP 主：{{ video?.name || rawUploader || '—' }}</span>
                <button v-if="video && video.uid !== String(mid)" type="button" class="ds-btn ds-btn--sm ds-label" :aria-pressed="status?.following"
                  :disabled="blocked" @click="account.interactions.write(bv, { kind: 'follow', uid: video.uid, active: !status?.following })">
                  {{ status?.following ? '已关注' : '+ 关注' }}
                </button>
                <span v-if="partTitle"> · 分 P：{{ partTitle }}</span>
              </p>
            </div>
          </div>

          <button
            v-if="visible"
            type="button"
            class="immersive-mobile-lyric-preview"
            aria-label="展开全屏歌词"
            @click="comments(false); mobileTab = 'lyrics'"
          >
            <span>{{ mobilePreviewLyric }}</span>
          </button>

          <div class="immersive-controls">
            <div class="transport-controls" aria-label="沉浸播放控制">
              <button
                v-if="visible"
                type="button"
                class="imm-mode-btn"
                :class="{ 'is-active': controls.shuffle }"
                :aria-pressed="controls.shuffle"
                aria-label="随机播放"
                title="随机播放"
                @click="callbacks.shuffle(!controls.shuffle)"
              >
                <Icon name="shuffle" :size="16" />
              </button>

              <button id="immersive-previous-button" class="icon-button imm-transport-btn" type="button" aria-label="上一首" @click="callbacks.previousImmersive()">
                <Icon name="previous" :size="20" />
              </button>
              <button
                id="immersive-play-pause-button"
                class="play-button imm-play-btn"
                type="button"
                @click="callbacks.toggleImmersive()"
                :data-playing="playingAttr"
                :aria-label="display.buttonPlaying ? '暂停' : '播放'"
              >
                <Icon :name="display.buttonPlaying ? 'pause' : 'play'" :size="22" :class="display.buttonPlaying ? 'icon-pause' : 'icon-play'" />
              </button>
              <button id="immersive-next-button" class="icon-button imm-transport-btn" type="button" aria-label="下一首" @click="callbacks.nextImmersive()">
                <Icon name="next" :size="20" />
              </button>

              <button
                v-if="visible"
                type="button"
                class="imm-mode-btn"
                :class="{ 'is-active': controls.loopActive }"
                :title="controls.loopLabel ?? undefined"
                :aria-label="controls.loopLabel ?? '循环模式'"
                @click="callbacks.loop()"
              >
                <Icon :name="controls.loopMode === 'single' ? 'repeatOne' : 'repeat'" :size="16" />
              </button>
            </div>

            <div class="timeline immersive-timeline">
              <input
                id="immersive-progress-slider"
                type="range"
                min="0"
                step="0.01"
                aria-label="沉浸播放进度"
                :max="timeline.max"
                :value="timeline.value"
                :style="timeline.styled ? { '--progress': timeline.progress } : undefined"
                @pointerdown="callbacks.seekStart()"
                @input="callbacks.preview(($event.target as HTMLInputElement).value)"
                @pointerup="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)"
                @pointercancel="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)"
                @lostpointercapture="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)"
                @change="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)"
              />
              <div class="immersive-time-row">
                <span id="immersive-current-time">{{ timeline.currentTime }}</span>
                <span id="immersive-duration">{{ timeline.duration }}</span>
              </div>
            </div>

            <div v-if="visible && bv" class="bili-actions" role="group" aria-label="B 站互动">
              <button type="button" :aria-pressed="status?.liked" :disabled="blocked"
                @click="account.interactions.write(bv, { kind: 'like', active: !status?.liked })">
                <Icon name="thumbsUp" :size="16" />{{ status?.liked ? '已点赞' : '点赞' }}
              </button>
              <button type="button" :disabled="blocked || video?.uid === String(mid) || (status && video && status.coins >= video.limit)" :aria-pressed="!!status?.coins"
                @click="account.interactions.dialog(bv, 'coin')">
                <Icon name="coins" :size="16" />{{ status?.coins ? '已投 ' + status.coins : '投币' }}
              </button>
              <button type="button" aria-label="收藏到 B 站" :aria-pressed="status?.saved" :disabled="blocked"
                @click="account.interactions.dialog(bv, 'save')">
                <Icon name="star" :size="16" />{{ status?.saved ? '已收藏' : '收藏到 B 站' }}
              </button>
              <button type="button" :aria-pressed="showing" @click="comments(!showing)"><Icon name="message" :size="16" />评论</button>
            </div>
            <div v-if="visible && entry?.error && !showing" class="ds-caption" role="status">
              {{ entry.error }}
              <button v-if="mid || !video" class="ds-btn ds-btn--quiet ds-caption" type="button" @click="account.interactions.inspect(bv, true)">刷新状态</button>
            </div>
            <div class="immersive-utility-bar" aria-label="歌曲操作">
              <button
                id="open-bilibili-button"
                class="imm-utility-btn imm-utility-btn--bilibili"
                type="button"
                title="在 B 站打开原视频"
                @click="callbacks.openVideo(display.currentTrack.bvid)"
                :disabled="!display.currentTrack.bvid"
              >
                <Icon name="external" :size="16" />
                <span>在 B 站打开</span>
              </button>
              <button
                id="immersive-favorite-button"
                class="imm-utility-btn imm-utility-btn--favorite favorite-current-button"
                type="button"
                aria-label="喜欢当前歌曲"
                :disabled="!display.currentTrack.actionTrack"
                :data-favorite-bvid="display.currentTrack.actionTrack?.bvid ?? ''"
                :class="{ 'is-favorited': controls.immersiveFavorited }"
                :title="controls.immersiveFavorited ? '取消喜欢当前歌曲' : '喜欢当前歌曲'"
                @click="callbacks.favorite(display.currentTrack.actionTrack)"
              >
                <Icon name="heart" :size="16" />
                <span>{{ controls.immersiveFavorited ? '已喜欢' : '喜欢' }}</span>
              </button>
              <button
                id="immersive-add-playlist-button"
                class="imm-utility-btn imm-utility-btn--playlist"
                type="button"
                title="加入歌单"
                @click="callbacks.addPlaylistImmersive(display.currentTrack.actionTrack)"
                :disabled="!display.currentTrack.actionTrack"
              >
                <Icon name="listMusic" :size="16" />
                <span>加入歌单</span>
              </button>
            </div>
          </div>

          <div v-if="visible && isCenteredMode" class="immersive-centered-footer">
            <span class="immersive-centered-status">{{ lyrics.placeholder }}</span>
            <div v-if="lyrics.status !== 'loading'" class="immersive-centered-actions">
              <button
                type="button"
                class="imm-pill-btn imm-pill-btn--compact"
                @click="callbacks.openLyricsMatchPanel(true)"
              >
                <Icon name="search" :size="13" />
                <span>手动匹配歌词</span>
              </button>
              <button
                v-if="!lyrics.aiRetryHidden"
                type="button"
                class="imm-pill-btn imm-pill-btn--compact imm-pill-btn--ghost"
                @click="callbacks.retryLyricsAi()"
              >
                <Icon name="sparkles" :size="13" />
                <span>用 AI 再试</span>
              </button>
            </div>
          </div>
        </div>

        <CommentPanel v-if="visible && bv && interactions.bvid === bv && (showing || interactions.pages[''])"
          :key="bv" :hidden="!showing" :state="interactions" :on-interact="account.interactions" :mid="mid"
          :duration="audioReady ? display.duration : 0" :page-number="pageNumber" :seek="seek" />
        <LyricsDisplay v-show="!showing"
          :draft-bindings="draftBindings"
          :model="lyrics"
          :callbacks="callbacks"
          :visible="visible"
          :playing="display.buttonPlaying"
        />
      </div>
    </div>
  </section>
</template>
