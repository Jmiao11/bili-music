<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import { computed, onUnmounted, shallowRef, useTemplateRef, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import CommentPanel from "../../interactions/CommentPanel.vue";
import { interactionCounts, type InteractionSnapshot } from "../../interactions/interaction-state.ts";
import type { AccountCallbacks } from "../../account/account-port.ts";
import LyricsDisplay from "./LyricsDisplay.vue";
import LyricsEmpty from "./LyricsEmpty.vue";
import { createSpring } from "../../../shared/spring.ts";
import { formatPlayCount, formatPubdate, normalizeDisplayTitle, parseLocalTrackIdentity, playingIdentity } from "../../../shared/track-utils.ts";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { PlaybackCallbacks, PlaybackControls } from "../../playback/root-playback.ts";
import { readCoverField } from "../../playback/cover-colors.ts";
import { compatibilityQualityHint, projectAudioQualityLabel, projectPlaybackProgress } from "../../playback/playback-display-view.ts";
import { markBackwards, trackDirection } from "../../playback/track-direction.ts";
import { openTrackContextMenu } from "../../tracks/track-context-menu.ts";
import type { mainWindowRefs } from "../../../platform/main-window-refs.ts";

const props = defineProps<{
  interactions: InteractionSnapshot;
  account: AccountCallbacks;
  mid?: number;
  pageNumber: number;
  theme: ApplicationSnapshot["settings"]["theme"];
  queue: ApplicationSnapshot["playbackQueue"];
  refs: typeof mainWindowRefs;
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
const counts = computed(() => interactionCounts(entry.value));
// 评论打开后以列表给的总数为准，自己发出或删掉的也算在内。
const replies = computed(() => (props.interactions.bvid === bv.value && props.interactions.pages[""]?.page ? props.interactions.pages[""].total : video.value?.replies) ?? undefined);
const big = (value?: number) => value === undefined ? "" : formatPlayCount(value);
function spoken(name: string, value?: number) {
  const label = value === undefined ? name : `${name}，${big(value)}`;
  return { "aria-label": label, title: label };
}
const videoFacts = computed(() => [
  video.value?.plays != null && `${big(video.value.plays)} 次播放`,
  video.value?.published && formatPubdate(video.value.published),
].filter(Boolean).join(" · "));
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
const localIdentity = computed(() => {
  const current = props.display.currentTrack;
  if (!current.hasCurrent && !current.title) return { title: "", artist: "", source: "raw" as const };
  return parseLocalTrackIdentity({
    title: current.title,
    uploader: current.uploader,
    musicMetadata: current.actionTrack?.musicMetadata,
    isMultiPage: props.controls.pagesHidden === false,
  });
});

// 与播放栏、迷你窗和系统媒体卡一致，不随歌词匹配结果改名。
const primaryTitle = computed(() => playingIdentity(props.display.currentTrack, props.controls.pagesHidden === false, props.lyrics.resolvedTrack).title || "尚未播放");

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

/* 左栏居中还是让出右栏：右侧有内容时马上让位；没有内容时，等歌词和字幕都有结论才居中，之前保持原样，不来回切。 */
const sideFilled = computed(() => showing.value || props.lyrics.matchPanelOpen || props.lyrics.lines.length > 0 ||
  props.lyrics.plainLines.length > 0 || Boolean(props.lyrics.bestCandidate));
const lyricsSettled = computed(() => !props.display.currentTrack.hasCurrent || props.lyrics.status === "blocked" ||
  props.lyrics.status !== "loading" && props.lyrics.status !== "idle" && props.lyrics.subtitles.checked);
const layout = computed<Readonly<{ bvid: string; centered: boolean }>>(old => ({
  bvid: bv.value,
  centered: !sideFilled.value && (lyricsSettled.value || Boolean(old?.centered) && (visible.value || old?.bvid === bv.value)),
}));
const isCenteredMode = computed(() => layout.value.centered);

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

const group = computed(() => props.queue.queue[props.queue.currentIndex]?.collection);
const qualityLabel = computed(() => projectAudioQualityLabel(props.display.audioQuality));

type Layer = Readonly<{ id: number; url: string; entering: boolean; style?: Record<string, string> }>;
const root = useTemplateRef<HTMLElement>("root");
const art = useTemplateRef<HTMLElement>("art");
let layer = 0;

/* 封面：新图读完再盖上去，旧图留在下面垫着；连续切歌只留最后一首。 */
const covers = shallowRef<readonly Layer[]>([]);
watch(() => props.display.currentTrack.thumbnailUrl, url => {
  covers.value = url ? [...covers.value.slice(-1), { id: ++layer, url, entering: false }] : [];
}, { immediate: true });
function coverReady(id: number): void {
  const top = covers.value.at(-1);
  if (top?.id !== id) return;
  covers.value = visible.value && covers.value.length > 1 ? [...covers.value.slice(0, -1), { ...top, entering: true }] : [top];
}
function coverFailed(id: number): void {
  if (covers.value.at(-1)?.id === id) covers.value = [];
}
function settleCover(): void { covers.value = covers.value.slice(-1).map(cover => ({ ...cover, entering: false })); }

/* 背景色场：每首歌的颜色从封面往外漫开，走完再撤掉下面几层。 */
const fields = shallowRef<readonly Layer[]>([]);
let fieldKey = "";
watch([() => props.display.currentTrack.thumbnailUrl, visible, () => props.theme], async ([url, , theme]) => {
  const light = theme === "light" || theme === "image" && document.documentElement.dataset.imageScheme === "light";
  const key = `${light}:${url}`;
  if (key === fieldKey) return;
  fieldKey = key;
  const field = url ? await readCoverField(url, light ? "light" : "dark") : "";
  if (key !== fieldKey) return;
  const image = { backgroundImage: `url(${field})` };
  const box = art.value?.getBoundingClientRect();
  if (!field) fields.value = [];
  else if (!props.display.presentation.immersiveOpen || !fields.value.length || !box?.width) fields.value = [{ id: ++layer, url: field, entering: false, style: image }];
  else {
    const { clientWidth, clientHeight } = document.documentElement;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const far = Math.hypot(Math.max(x, clientWidth - x), Math.max(y, clientHeight - y));
    fields.value = [...fields.value.slice(-2), { id: ++layer, url: field, entering: true, style: { ...image, "--x": `${x}px`, "--y": `${y}px`, "--far": `${far}px` } }];
  }
}, { immediate: true });
function settleField(id: number): void {
  if (fields.value.at(-1)?.id === id) fields.value = fields.value.slice(-1).map(field => ({ ...field, entering: false }));
}

/* 展开和收起：--imm-v 由弹簧推动，中途反向保留速度。封面每帧重新量起点和落点，左栏移动时跟着转向，不会跳。 */
const moving = shallowRef(false);
const flying = computed(() => moving.value && covers.value.length > 0);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function drawFlight(value: number): void {
  const host = root.value, from = document.getElementById("thumbnail")?.getBoundingClientRect(), to = art.value?.getBoundingClientRect();
  if (!host) return;
  host.style.setProperty("--imm-v", value.toFixed(5));
  if (!from?.width || !to?.width) return;
  for (const [name, box] of [["a", from], ["b", to]] as const) {
    host.style.setProperty(`--${name}x`, (box.x + box.width / 2).toFixed(2));
    host.style.setProperty(`--${name}y`, (box.y + box.height / 2).toFixed(2));
    host.style.setProperty(`--${name}w`, box.width.toFixed(2));
    host.style.setProperty(`--${name}h`, box.height.toFixed(2));
  }
}
function settleFlight(): void {
  moving.value = false;
  root.value?.style.removeProperty("--imm-v");
  props.callbacks.immersiveSettled();
}
const flight = createSpring(drawFlight, settleFlight);
watch(() => props.display.presentation.immersiveOpen, open => {
  const target = Number(open);
  if (reduced()) {
    flight.set(target);
    moving.value = false;
    root.value?.style.removeProperty("--imm-v");
    return;
  }
  moving.value = true;
  flight.to(target);
});
onUnmounted(() => flight.set(0));
watch(() => props.display.presentation.immersiveOpen, open => {
  if (open && !root.value?.contains(document.activeElement)) root.value?.querySelector<HTMLElement>(".immersive-sheet")?.focus({ preventScroll: true });
}, { flush: "post" });
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <section
    id="immersive-player"
    ref="root"
    class="immersive-player"
    aria-label="沉浸播放页"
    :hidden="display.presentation.immersiveHidden"
    :class="{
      'is-open': display.presentation.immersiveOpen,
      'is-playing': display.buttonPlaying,
      'is-centered-mode': isCenteredMode,
      'is-mobile-lyrics': mobileTab === 'lyrics',
      'is-moving': moving,
      'is-flying': flying,
      'is-long': primaryTitle.length > 17,
    }"
    :style="{ '--dir': trackDirection(queue) }"
    :aria-hidden="!display.presentation.immersiveOpen"
    @transitionend.self="callbacks.immersiveSettled()"
    @click="callbacks.immersiveBackdrop($event)"
  >
    <div class="immersive-backdrop" data-close-immersive="true" aria-hidden="true">
      <div v-for="field in fields" :key="field.id" class="immersive-field" :class="{ 'is-spreading': field.entering }" :style="field.style" @animationend="settleField(field.id)"></div>
      <div class="immersive-dim"></div>
    </div>

    <div class="immersive-sheet" role="dialog" aria-modal="true" aria-labelledby="immersive-title" tabindex="-1">
      <header class="immersive-header">
        <DsButton id="close-immersive-button" class="immersive-close" aria-label="收起沉浸播放页" @click="callbacks.closeImmersive()">
          <Icon name="chevronDown" :size="16" />收起
        </DsButton>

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

      </header>

      <div class="immersive-content" :class="{ 'is-centered': isCenteredMode }">
        <div class="immersive-stage">
          <div class="immersive-art-box">
            <div ref="art" class="immersive-art" :class="{ 'is-empty': !covers.length }">
              <img
                v-for="(cover, index) in covers"
                :id="index === covers.length - 1 ? 'immersive-cover' : undefined"
                :key="cover.id"
                class="immersive-cover"
                :class="{ 'is-entering': cover.entering, 'is-waiting': index > 0 && !cover.entering }"
                :alt="index === covers.length - 1 ? '当前歌曲封面' : ''"
                referrerpolicy="no-referrer"
                :src="cover.url"
                @load="coverReady(cover.id)"
                @error="coverFailed(cover.id)"
                @animationend="settleCover"
              />
              <div v-if="!covers.length" class="immersive-cover-fallback" aria-hidden="true">
                <Icon name="note" :size="56" />
              </div>
            </div>
          </div>

          <div class="immersive-track">
            <div class="immersive-track-copy">
              <h2 id="immersive-title" :title="primaryTitle"><span :key="primaryTitle" class="ds-slide-in">{{ primaryTitle }}</span></h2>
              <div class="immersive-byline">
                <p id="immersive-uploader"><span :key="primaryArtist" class="ds-slide-in">{{ primaryArtist }}</span></p>
                <template v-if="visible">
                  <span v-if="group" class="ds-chip">合集 {{ group.memberIndex + 1 }}/{{ group.data.snapshot.items.length }}</span>
                  <button v-if="!controls.pagesHidden" type="button" class="ds-chip" title="查看分P" :aria-label="controls.pagesLabel" @click="callbacks.pages()">{{ controls.pagesText }}</button>
                  <button v-if="group || !controls.pagesHidden" type="button" class="ds-chip" title="跳过剩下的，播放下一首" aria-label="跳过剩下的，播放下一首" @click="callbacks.skip()"><Icon name="skip" :size="12" /></button>
                  <button
                    v-if="hasOriginDiff || video"
                    type="button"
                    class="immersive-origin-trigger ds-chip"
                    :aria-expanded="originOpen"
                    aria-label="查看原视频标题与 UP 主"
                    title="查看原视频信息"
                    @click="toggleOriginInfo"
                  >原视频</button>
                </template>
              </div>
            </div>
            <DsIconButton
              id="immersive-favorite-button"
              class="favorite-current-button"
              label="喜欢当前歌曲"
              :disabled="!display.currentTrack.actionTrack"
              :data-favorite-bvid="display.currentTrack.actionTrack?.bvid ?? ''"
              :class="{ 'is-favorited': controls.immersiveFavorited }"
              :aria-pressed="controls.immersiveFavorited"
              :title="controls.immersiveFavorited ? '取消喜欢当前歌曲' : '喜欢当前歌曲'"
              @click="callbacks.favorite(display.currentTrack.actionTrack)"
            ><Icon :key="String(controls.immersiveFavorited)" name="heart" class="ds-icon-swap" :class="{ 'is-solid': controls.immersiveFavorited }" :size="20" /></DsIconButton>
            <DsIconButton id="immersive-add-playlist-button" label="加入歌单" :disabled="!display.currentTrack.actionTrack" @click="callbacks.addPlaylistImmersive(display.currentTrack.actionTrack)"><Icon name="plus" :size="20" /></DsIconButton>
            <DsIconButton id="immersive-more-button" label="更多操作" aria-haspopup="menu" :disabled="!display.currentTrack.actionTrack" @click="openTrackContextMenu({ kind: 'player', title: primaryTitle, videoTitle: rawVideoTitle }, $event.currentTarget as HTMLElement)"><Icon name="ellipsis" :size="20" /></DsIconButton>

            <div v-if="visible && originOpen && (hasOriginDiff || video)" class="immersive-origin-card" role="region" aria-label="原始视频信息">
              <p class="immersive-origin-title">{{ rawVideoTitle }}</p>
              <p v-if="partTitle" class="immersive-origin-part">分 P：{{ partTitle }}</p>
              <p v-if="videoFacts" class="immersive-origin-part">{{ videoFacts }}</p>
              <p class="immersive-origin-meta">
                <img v-if="video?.avatar" class="bili-avatar" :src="video.avatar" referrerpolicy="no-referrer" alt="" />
                <span>UP 主：{{ video?.name || rawUploader || '—' }}</span>
                <DsButton v-sync v-if="video && video.uid !== String(mid)" size="sm" :aria-pressed="status?.following"
                  :disabled="blocked" @click="account.interactions.write(bv, { kind: 'follow', uid: video.uid, active: !status?.following })">
                  {{ status?.following ? '已关注' : '+ 关注' }}
                </DsButton>
                <DsButton id="open-bilibili-button" size="sm" variant="quiet" title="在 B 站打开原视频" @click="callbacks.openVideo(display.currentTrack.bvid)"><Icon name="external" :size="14" />在 B 站打开</DsButton>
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
            <div class="immersive-timeline">
              <input
                id="immersive-progress-slider"
                class="ds-range ds-range--line"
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
                <button v-if="visible" :ref="element => refs.immersiveQualityButton(element as HTMLButtonElement | null)" class="player-quality-button ds-micro" type="button" :aria-label="`音质：${qualityLabel}`" :title="display.audioQuality.isFallback ? compatibilityQualityHint : '当前音质'" aria-haspopup="menu" :aria-expanded="display.audioQualityMenu" :disabled="!display.currentTrack.hasCurrent" @click="callbacks.qualityToggle()" @keydown="callbacks.qualityKeydown($event)">{{ qualityLabel }}</button>
                <span id="immersive-duration">{{ timeline.duration }}</span>
              </div>
            </div>

            <div class="immersive-keys" role="group" aria-label="沉浸播放控制">
              <DsIconButton v-if="visible" class="immersive-mode" :class="{ 'is-active': controls.shuffle }" :aria-pressed="controls.shuffle" label="随机播放" icon="shuffle" @click="callbacks.shuffle(!controls.shuffle)" />
              <DsIconButton id="immersive-previous-button" class="immersive-step" label="上一首" @click="markBackwards(); callbacks.previousImmersive()"><Icon name="previous" class="is-solid is-glyph" :size="28" /></DsIconButton>
              <DsIconButton id="immersive-play-pause-button" class="immersive-play" :data-playing="playingAttr" :label="display.buttonPlaying ? '暂停' : '播放'" @click="callbacks.toggleImmersive()"><Icon :key="String(display.buttonPlaying)" :name="display.buttonPlaying ? 'pause' : 'play'" class="is-solid ds-icon-swap" :size="40" /></DsIconButton>
              <DsIconButton id="immersive-next-button" class="immersive-step" label="下一首" @click="callbacks.nextImmersive()"><Icon name="next" class="is-solid is-glyph" :size="28" /></DsIconButton>
              <DsIconButton v-if="visible" class="immersive-mode" :class="{ 'is-active': controls.loopActive }" :label="controls.loopLabel ?? '循环方式'" @click="callbacks.loop()"><Icon :key="controls.loopMode" :name="controls.loopMode === 'single' ? 'repeatOne' : 'repeat'" class="ds-icon-swap" :size="16" /></DsIconButton>
            </div>

            <div v-if="visible && bv" class="bili-actions" role="group" aria-label="B 站互动">
              <button type="button" v-bind="spoken(status?.liked ? '已点赞' : '点赞', counts.likes)" :aria-pressed="status?.liked" :disabled="blocked"
                @click="account.interactions.write(bv, { kind: 'like', active: !status?.liked })">
                <Icon :key="String(status?.liked)" name="thumbsUp" class="ds-icon-swap" :class="{ 'is-solid': status?.liked }" :size="18" />{{ big(counts.likes) || (status?.liked ? '已点赞' : '点赞') }}
              </button>
              <button type="button" v-bind="spoken(status?.coins ? `${video && status.coins >= video.limit ? '已投满' : '已投'} ${status.coins} 枚硬币` : '投币', counts.coins)" :disabled="blocked || video?.uid === String(mid)" :aria-pressed="!!status?.coins"
                @click="account.interactions.dialog(bv, 'coin')">
                <Icon name="coins" :size="18" />{{ big(counts.coins) || (status?.coins ? '已投 ' + status.coins : '投币') }}
              </button>
              <button type="button" v-bind="spoken(status?.saved ? '已收藏到 B 站' : '收藏到 B 站', counts.favorites)" :aria-pressed="status?.saved" :disabled="blocked"
                @click="account.interactions.dialog(bv, 'save')">
                <Icon :key="String(status?.saved)" name="star" class="ds-icon-swap" :class="{ 'is-solid': status?.saved }" :size="18" />{{ big(counts.favorites) || (status?.saved ? '已收藏' : '收藏') }}
              </button>
              <button type="button" v-bind="spoken('评论', replies)" :aria-pressed="showing" @click="comments(!showing)"><Icon name="message" :class="{ 'is-solid': showing }" :size="18" />{{ big(replies) || '评论' }}</button>
            </div>
            <div v-if="visible && entry?.error && !showing" class="ds-caption" role="status">
              {{ entry.error }}
              <DsButton v-if="mid || !video" variant="quiet" @click="account.interactions.inspect(bv, true)">刷新状态</DsButton>
            </div>
            <LyricsEmpty v-if="visible && isCenteredMode" class="immersive-centered-footer" :model="lyrics" :callbacks="callbacks" visible />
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

    <div v-if="flying" class="immersive-hero" aria-hidden="true">
      <div class="immersive-hero-shadow"></div>
      <img class="immersive-hero-cover" referrerpolicy="no-referrer" :src="covers.at(-1)?.url" alt="" />
    </div>
  </section>
</template>
