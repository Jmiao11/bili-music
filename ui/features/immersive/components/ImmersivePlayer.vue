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
import DsHit from "../../../shared/DsHit.vue";
import { reducedMotion as reduced, screenOrigin, watchResize } from "../../../platform/viewport.ts";
import { bindDrag, flung } from "../../../shared/drag.ts";
import { registerSheet, vScrim } from "../../../shared/sheet.ts";
import { createSpring } from "../../../shared/spring.ts";
import CoverImage from "../../library/components/CoverImage.vue";
import { neighborTrack } from "../../playback/neighbors.ts";
import { createPictureClicks, createPictureFlight, fullBox, mix, mixBox as between, poseBox, type Box } from "../picture.ts";
import { playerSheet } from "../player-sheet.ts";
import type { StageCallbacks } from "../stage-port.ts";
import type { StageSnapshot } from "../stage-state.ts";
import StageOverlay from "./StageOverlay.vue";
import { formatPlayCount, formatPubdate, normalizeDisplayTitle, parseLocalTrackIdentity, playingIdentity } from "../../../shared/track-utils.ts";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { PlaybackCallbacks, PlaybackControls } from "../../playback/root-playback.ts";
import { readCoverField } from "../../playback/cover-colors.ts";
import { projectAudioQualityHint, projectAudioQualityLabel, projectPlaybackProgress } from "../../playback/playback-display-view.ts";
import { markBackwards, trackDirection } from "../../playback/track-direction.ts";
import { openTrackContextMenu } from "../../tracks/track-context-menu.ts";
import type { mainWindowRefs } from "../../../platform/main-window-refs.ts";
import VideoQualityMenu from "../../video/components/VideoQualityMenu.vue";
import VideoStage from "../../video/components/VideoStage.vue";
import DanmakuMenu from "../../danmaku/components/DanmakuMenu.vue";
import DanmakuPage from "../../danmaku/components/DanmakuPage.vue";
import { readableDanmaku } from "../../danmaku/danmaku-list.ts";
import type { DanmakuCallbacks } from "../../danmaku/danmaku-port.ts";
import type { DanmakuSnapshot } from "../../danmaku/danmaku-state.ts";
import type { VideoCallbacks } from "../../video/video-port.ts";
import { videoQualityLabel, type VideoSnapshot } from "../../video/video-state.ts";

const props = defineProps<{
  /** 竖版：从播放条长成整屏，手势见下面「手机」一节。 */
  mobile?: boolean;
  /** 触屏系统或窄窗口，和横竖无关。横版用电脑的左右分栏，手势照样有。 */
  touch?: boolean;
  /** 触屏系统的评论和队列共用播放页内的一栏。 */
  embedded?: boolean;
  queueOpen?: boolean;
  sourceLabel?: string;
  onQueue?: () => void;
  onCloseQueue?: () => void;
  interactions: InteractionSnapshot;
  account: AccountCallbacks;
  mid?: number;
  pageNumber: number;
  theme: ApplicationSnapshot["settings"]["theme"];
  queue: ApplicationSnapshot["playbackQueue"];
  refs: typeof mainWindowRefs;
  audioReady: boolean;
  /** 正在取流。这时没有声音，但不是用户暂停，画面不缩小、背景不变暗。 */
  loading?: boolean;
  draftBindings: typeof draftBindings;
  display: ApplicationSnapshot["playbackDisplay"];
  controls: PlaybackControls;
  lyrics: ApplicationSnapshot["lyricsDisplay"];
  callbacks: PlaybackCallbacks;
  videoMode: VideoSnapshot;
  videoCallbacks: VideoCallbacks;
  danmaku: DanmakuSnapshot;
  danmakuCallbacks: DanmakuCallbacks;
  stage: StageSnapshot;
  stageCallbacks: StageCallbacks;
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
const wordsOpen = shallowRef(false);
const inQueue = computed(() => !!props.embedded && !!props.queueOpen);
const panelOpen = computed(() => showing.value || inQueue.value);
const folded = computed(() => props.embedded && props.mobile && panelOpen.value);
function comments(open: boolean) {
  props.account.interactions.comments(bv.value, open);
  if (open && inQueue.value) props.onQueue?.();
}
function selectQueue(): void {
  if (inQueue.value) return;
  props.onQueue?.();
  if (showing.value && props.embedded) comments(false);
}
function closePanel(): void {
  if (inQueue.value) props.onCloseQueue?.();
  else if (showing.value) comments(false);
}
function showLyrics(): void {
  if (inQueue.value) props.onQueue?.();
  else if (showing.value) comments(false);
}
function seek(time: number) {
  if (props.audioReady && time >= 0 && time < props.display.duration) props.callbacks.seek(String(time));
}
const originOpen = shallowRef(false);
watch(originOpen, (open, _, cleanup) => {
  if (open && props.touch) cleanup(registerSheet(() => { originOpen.value = false; }));
});

const moving = shallowRef(false);
const visible = computed(() => !props.display.presentation.immersiveHidden);
// 触屏选歌后就准备常用按钮。视频、评论和邻曲封面仍只在打开时挂载。
const prepared = computed(() => visible.value || props.embedded && !!bv.value);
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
    isMultiPage: props.controls.pagesHidden === false && current.title !== current.actionTrack?.title,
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

/* 触屏初次打开先居中，播放页内切歌沿用上一首的版式，等歌词和字幕有结论再变。
   两栏里偶尔一首没有歌词时不变回居中，连着两首都没有才变，免得画面来回换大小。竖版的封面大小不随它变，照旧。 */
const hasWords = computed(() => props.lyrics.lines.length > 0 || props.lyrics.plainLines.length > 0);
const sideFilled = computed(() => panelOpen.value || props.lyrics.matchPanelOpen || hasWords.value);
const lyricsSettled = computed(() => !props.display.currentTrack.hasCurrent || props.lyrics.status === "blocked" ||
  props.lyrics.status !== "loading" && props.lyrics.status !== "idle" && props.lyrics.subtitles.checked);
type Layout = Readonly<{ centered: boolean; /** 视频和第几 P。 */ track: string; /** 打开以后显示过歌词。 */ worded: boolean; /** 最近一首确定没有歌词的。 */ wordless: string }>;
const layout = computed<Layout>(old => {
  const track = `${bv.value}:${props.pageNumber}`;
  const settled = lyricsSettled.value && !hasWords.value, worded = visible.value && (hasWords.value || Boolean(old?.worded));
  const stay = !props.mobile && worded && Boolean(old) && !old!.centered && (!old!.wordless || old!.wordless === track);
  return {
    track, worded,
    wordless: hasWords.value ? "" : settled ? track : old?.wordless ?? "",
    centered: !sideFilled.value && (settled ? !stay : props.embedded
      ? !visible.value || (old?.centered ?? true)
      : Boolean(old?.centered) && (visible.value || old?.track === track)),
  };
});
// 展开和横滑都按起手时的版式计算位移，等封面停稳再应用新歌词的版式。
const sheetLayout = shallowRef<{ centered: boolean; footer: typeof props.lyrics }>();
const swipeCentered = shallowRef<boolean>();
const isCenteredMode = computed(() => sheetLayout.value?.centered ?? swipeCentered.value ?? layout.value.centered);
const expanded = computed(() => wordsOpen.value && !folded.value && (!props.embedded || !isCenteredMode.value));

/** 电脑窄窗保留当前句和下一句。 */
const briefLines = computed(() => {
  const { lines, plainLines, activeIndex } = props.lyrics, at = Math.max(0, activeIndex);
  return lines.length ? lines.slice(at, at + 2).map((line, index) => ({ key: at + index, text: line.text, active: index === 0 && activeIndex >= 0 }))
    : plainLines.slice(0, 2).map((text, index) => ({ key: index, text, active: false }));
});

watch([() => props.display.presentation.immersiveOpen, panelOpen], ([open, commentsOpen]) => {
  // 面板没有歌词，回到歌词时恢复跟随。
  props.callbacks.lyricsSurface(open && !commentsOpen, true);
});
watch(() => props.display.currentTrack.bvid, () => {
  originOpen.value = false;
});
watch(() => props.display.presentation.immersiveOpen, open => {
  if (!open) {
    if (inQueue.value) props.onQueue?.();
    originOpen.value = false;
  }
});
watch(() => props.lyrics.matchPanelOpen, open => {
  if (open) { showLyrics(); setWords(true); }
  else if (props.embedded && isCenteredMode.value) wordsOpen.value = false;
});

/* 视频：默认关闭，没有网络时按钮说明原因。清晰度菜单从哪个按钮打开就挂在哪个按钮上。 */
const videoOffline = computed(() => !props.videoMode.enabled && !props.videoMode.online);
const videoLabel = computed(() => videoOffline.value ? "没有网络，看不了视频" : props.videoMode.enabled ? "关闭视频" : "视频");
const qualityAnchor = shallowRef<HTMLElement | null>(null);
function chooseVideoQuality(anchor: EventTarget | null): void {
  qualityAnchor.value = anchor as HTMLElement;
  props.videoCallbacks.menu(!props.videoMode.menu);
}

/* 弹幕：数据和过滤只有一份，开着视频时画在画面里，否则画在歌词页的背景上。
   几个中间值分开算，换句、报时不会让整份弹幕重新过滤。 */
const danmakuAnchor = shallowRef<HTMLElement | null>(null);
function openDanmakuMenu(anchor: EventTarget | null): void {
  danmakuAnchor.value = anchor as HTMLElement;
  props.danmakuCallbacks.menu(!props.danmaku.menu);
}
const danmakuPlace = computed(() => {
  const { enabled, source, status } = props.videoMode;
  if ((props.embedded && moving.value) || !props.danmaku.enabled || !props.display.presentation.immersiveOpen || !props.videoMode.windowShown || props.mobile && (expanded.value || folded.value && !enabled)) return "";
  return enabled && source ? "video" : enabled && status === "loading" ? "" : "page";
});
const danmakuItems = computed(() => props.danmaku.items), lyricLines = computed(() => props.lyrics.lines), hideLyrics = computed(() => props.danmaku.hideLyrics);
const danmakuDrawn = computed(() => danmakuPlace.value !== "");
const danmakuComments = computed(() => danmakuDrawn.value ? readableDanmaku(danmakuItems.value, lyricLines.value, hideLyrics.value) : []);

function toggleOriginInfo(): void {
  originOpen.value = !originOpen.value;
}

const group = computed(() => props.queue.queue[props.queue.currentIndex]?.collection);
const qualityLabel = computed(() => projectAudioQualityLabel(props.display.audioQuality));

type Layer = Readonly<{ id: number; url: string; entering: boolean; /** 同一首歌换成更准的封面，只淡入。 */ refined?: boolean; style?: Record<string, string> }>;
const root = useTemplateRef<HTMLElement>("root");
const art = useTemplateRef<HTMLElement>("art");
let layer = 0;

/** 手机左右滑：相邻封面已经跟着手指进来了，换歌时直接替上，不再播一次进场。 */
let swiped = false;
/* 封面：新图读完再盖上去，旧图留在下面垫着；连续切歌只留最后一首。 */
const covers = shallowRef<readonly Layer[]>([]);
let coverOf = "", fieldOf = "", loadedCover = 0;
watch(() => props.display.currentTrack.thumbnailUrl, url => {
  const refined = coverOf === bv.value;
  coverOf = bv.value;
  if (swiped && url) { covers.value = [{ id: ++layer, url, entering: false }]; return; }
  covers.value = url ? [...covers.value.filter(cover => cover.id === loadedCover), { id: ++layer, url, entering: false, refined }] : [];
}, { immediate: true });
function coverReady(id: number, image: HTMLImageElement): void {
  const top = covers.value.at(-1);
  if (top?.id !== id) return;
  loadedCover = id;
  if (image.naturalHeight) coverPixels.value = image.naturalWidth;
  covers.value = visible.value && covers.value.length > 1 ? [...covers.value.slice(0, -1), { ...top, entering: true }] : [top];
}
function coverFailed(id: number): void {
  if (covers.value.at(-1)?.id === id) covers.value = [];
}
function settleCover(id: number): void {
  const top = covers.value.at(-1);
  if (top?.id === id) covers.value = [{ ...top, entering: false }];
}

/* 背景色场：每首歌的颜色从封面往外漫开，走完再撤掉下面几层。 */
const fields = shallowRef<readonly Layer[]>([]);
let fieldKey = "";
/** 全屏看视频时四周总是深色，浅色主题也一样。 */
const cinema = computed(() => props.stage.tier === "full" && props.videoMode.enabled);
watch([() => props.display.currentTrack.thumbnailUrl, visible, () => props.theme, cinema], async ([url, , theme, dark]) => {
  const light = !dark && (theme === "light" || theme === "image" && document.documentElement.dataset.imageScheme === "light");
  const scheme = theme === "dynamic" && !dark ? "dynamic" : light ? "light" : "dark";
  const key = `${scheme}:${url}`;
  if (key === fieldKey) return;
  fieldKey = key;
  const field = url ? await readCoverField(url, scheme) : "";
  if (key !== fieldKey) return;
  const image = { backgroundImage: `url(${field})` };
  const box = art.value?.getBoundingClientRect(), same = fieldOf === bv.value;
  fieldOf = bv.value;
  if (!field) fields.value = [];
  else if (same || !props.display.presentation.immersiveOpen || !fields.value.length || !box?.width) fields.value = [{ id: ++layer, url: field, entering: false, style: image }];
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

/* 桌面侧栏能同时移动，飞行封面仍要实时跟踪。触屏直接移动原画面。 */
const flying = computed(() => !props.embedded && !props.mobile && moving.value && covers.value.length > 0);
function drawFlight(value: number): void {
  const host = root.value;
  if (!host) return;
  const from = document.getElementById("thumbnail")?.getBoundingClientRect(), to = art.value?.getBoundingClientRect();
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
  if (props.embedded) {
    clearSheet();
    if (geometry && props.display.presentation.immersiveOpen && tier.value !== "full") flight.set(geometry.crop);
  }
  root.value?.style.removeProperty("--imm-v");
  props.callbacks.immersiveSettled();
}
const unbind = playerSheet.bind(value => {
  if (props.embedded) touchSheet([value]);
  else if (props.mobile) paintPhone();
  else drawFlight(value);
}, settleFlight, (values, options) => props.embedded && root.value?.animate && !reduced() ? touchSheet(values, options) : []);
watch(() => props.display.presentation.immersiveOpen, open => {
  if (playerSheet.held) { moving.value = true; return; }
  const target = open ? 1 : 0;
  if (props.mobile && !props.embedded) measureSheet();
  if (reduced()) {
    playerSheet.set(target);
    if (props.embedded) clearSheet();
    else if (props.mobile) paintPhone();
    moving.value = false;
    root.value?.style.removeProperty("--imm-v");
    return;
  }
  moving.value = true;
  if (!props.embedded) playerSheet.to(target);
});
onUnmounted(unbind);
watch(() => props.display.presentation.immersiveOpen, open => {
  // 展开前先让 Vue 落好最终布局。过程中不读排版。
  if (props.embedded && moving.value && !playerSheet.held) {
    if (open) sheetArt = null;
    resetSwipe();
    measureSheet();
    playerSheet.to(open ? 1 : 0);
  }
  if (open && !root.value?.contains(document.activeElement)) root.value?.querySelector<HTMLElement>(".immersive-sheet")?.focus({ preventScroll: true });
}, { flush: "post" });

/* ---- 手机 ----
   播放页只有一张封面，位置由两个进度决定：展开了多少（playerSheet）和歌词展开了多少（words）。
   触屏的歌词、评论、队列共用换档动画；电脑窄窗单独推 words。 */
let geometry: Readonly<{ width: number; height: number; bar: Box; slot: Box; art: Box; crop: Box; small: Box; metaUp: number }> | null = null;
/** 手机上封面现在的位置；全屏从这里开始展开。 */
let phoneBox: Box | null = null, sheetArt: Box | null = null;
const words = createSpring(paintPhone, paintPhone), slide = createSpring(paintPhone, () => { swipeCentered.value = undefined; });
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const part = (selector: string) => root.value?.querySelector<HTMLElement>(selector) ?? null;

const neighbors = computed(() => props.touch && visible.value ? ([-1, 1] as const).map(side => ({ side, track: neighborTrack(props.queue, !props.controls.pagesHidden, side) })) : []);

function measureSheet(): void {
  const host = root.value, box = part(".immersive-art-box"), track = part(".immersive-track"), header = part(".immersive-header");
  const bar = document.getElementById("result")?.getBoundingClientRect(), thumb = document.getElementById("thumbnail")?.parentElement?.getBoundingClientRect();
  if (!host?.offsetWidth || !box?.offsetWidth || !track || !header || !bar?.width || !thumb) return;
  const style = props.embedded ? getComputedStyle(box) : null;
  const art = props.mobile ? { x: box.offsetLeft, y: box.offsetTop, w: box.offsetWidth, h: box.offsetHeight, r: style ? parseFloat(style.borderTopLeftRadius) : 16 } : wideBox(host, box);
  if (!art) return;
  // 小封面保留原图比例，只改变裁剪框。
  const crop = style?.getPropertyValue("--square-art") ? { ...art, x: art.x + (art.w - art.h) / 2, w: art.h } : art;
  const small = { x: track.offsetLeft, y: header.offsetTop + header.offsetHeight + 6, w: 56, h: 56, r: 10 };
  geometry = {
    width: host.offsetWidth, height: host.offsetHeight, small,
    bar: { x: bar.x, y: bar.y, w: bar.width, h: bar.height, r: 18 }, slot: { x: thumb.x, y: thumb.y, w: thumb.width, h: thumb.height, r: 10 },
    art, crop,
    metaUp: small.y + small.h / 2 - track.offsetTop - track.offsetHeight / 2,
  };
}
// 外框按两个方向分别变到目标大小，内部反向补偿，圆角裁切由 overflow 完成。封面和视频始终等比。
function frameAt(box: Box, target: Box) {
  const x = box.w / target.w, y = box.h / target.h, scale = Math.max(x, y);
  return {
    frame: `translate(${box.x - target.x + (box.w - target.w) / 2}px,${box.y - target.y + (box.h - target.h) / 2}px) scale(${x},${y})`,
    content: `scale(${scale / x},${scale / y})`,
  };
}
type Pose = { transform?: string; opacity?: number };
// 同一组几何用于跟手和松手。跟手只有一个采样点，松手后不再逐帧写样式。
function motion(options?: KeyframeAnimationOptions) {
  const frames: Animation[] = [];
  function apply(node: HTMLElement | null, poses: Pose[]) {
    if (!node) return;
    if (options) frames.push(node.animate(poses, options));
    else {
      const { transform, opacity } = poses[0];
      if (transform !== undefined) node.style.transform = transform;
      if (opacity !== undefined) node.style.opacity = String(opacity);
    }
  }
  function picture(boxes: Box[], target: Box) {
    const poses = boxes.map(box => frameAt(box, target));
    apply(part(".immersive-art-box"), poses.map(pose => ({ transform: pose.frame })));
    apply(art.value, poses.map(pose => ({ transform: pose.content })));
  }
  return { frames, apply, picture };
}
const panels = [".immersive-header", ".immersive-controls", ".immersive-track", ".lyrics-pane", ".player-panel"];
const compact = [".immersive-timeline", ".immersive-keys", ".bili-actions"];
function touchSheet(values: number[], options?: KeyframeAnimationOptions): Animation[] {
  const g = geometry;
  if (!g) return [];
  // 横屏底部的歌词提示也占高度，按钮中途出现会顶起画框。
  sheetLayout.value ??= { centered: isCenteredMode.value, footer: props.lyrics };
  const { frames, apply, picture } = motion(options);
  const screen = { x: 0, y: 0, w: g.width, h: g.height, r: 0 };
  apply(part(".immersive-backdrop"), values.map(v => props.mobile ? {
    transform: frameAt(between(g.bar, screen, clamp(v)), screen).frame, opacity: clamp(v / .12),
  } : { opacity: clamp(v / .48) }));
  const content = values.map(v => ({
    transform: `translateY(${(1 - clamp(v)) * (props.mobile ? g.bar.y : 22)}px)`,
    opacity: props.mobile ? clamp((v - .3) / .45) : clamp((v - .48) / .52),
  }));
  for (const selector of folded.value ? [...panels, ...compact] : panels) {
    if (props.mobile && selector === (folded.value ? ".lyrics-pane" : ".player-panel")) continue;
    apply(part(selector), content);
  }
  if (tier.value !== "full") {
    if (flight.moving) {
      sheetArt = flight.box;
      flight.stop();
      shifting.value = false;
    }
    const boxes = values.map(v => between(g.slot, sheetArt ?? g.crop, v));
    picture(boxes, g.art);
    if (!options) phoneBox = boxes[0];
  }
  return frames;
}
function clearSheet(): void {
  sheetLayout.value = undefined;
  sheetArt = null;
  for (const node of [...panels, ...compact, ".immersive-backdrop"].map(part)) {
    node?.style.removeProperty("transform");
    node?.style.removeProperty("opacity");
  }
  if (!flight.moving) restPicture();
}
function paintPhone(): void {
  const host = root.value, g = geometry, box = part(".immersive-art-box");
  // 横版左右滑切歌：画面跟着手指挪一点，松手弹回，新封面照常从那一侧进来。
  if (!props.mobile && box) box.style.transform = slide.value ? `translateX(${slide.value * 100}%)` : "";
  if (!props.mobile || !host || !g || !box) return;
  if (props.embedded) {
    if (tier.value === "full" || flight.moving || moving.value) return;
    phoneBox = { ...g.crop, x: g.crop.x + slide.value * g.width };
    if (slide.value || g.crop !== g.art) motion().picture([phoneBox], g.art);
    else restPicture();
    for (const ghost of host.querySelectorAll<HTMLElement>(".immersive-ghost")) ghost.style.visibility = slide.value ? "visible" : "hidden";
    return;
  }
  const open = playerSheet.value, p = clamp(open), q = words.value, wide = clamp(q), rise = Math.max(0, mix(g.bar.y, 0, open)), fade = clamp((p - .3) / .45);
  // 面板从播放条的位置长成整屏，内容跟着面板的上边走。
  host.style.clipPath = open === 1 ? "" : `inset(${mix(g.bar.y, 0, open).toFixed(1)}px ${mix(g.bar.x, 0, open).toFixed(1)}px ${mix(g.height - g.bar.y - g.bar.h, 0, open).toFixed(1)}px round ${mix(g.bar.r, 0, p).toFixed(1)}px)`;
  host.style.opacity = String(clamp(p / .12));
  const place = (selector: string, y: number, opacity: number, extra = "") => {
    const element = part(selector);
    if (!element) return;
    element.style.transform = `translateY(${(rise + y).toFixed(1)}px)${extra}`;
    element.style.opacity = opacity.toFixed(3);
    element.style.visibility = opacity > .01 ? "visible" : "hidden";
  };
  place(".immersive-header", 0, fade);
  place(".immersive-controls", 0, fade);
  place(".immersive-track", g.metaUp * q, fade);
  place(".immersive-brief", -28 * wide, fade * clamp(1 - wide * 2.4));
  place(".lyrics-pane", (1 - wide) * 44, fade * clamp((wide - .3) / .55));
  const copy = part(".immersive-track-copy");
  if (copy) copy.style.transform = wide ? `translateX(${((g.small.w + 12) * q).toFixed(1)}px) scale(${mix(1, .74, wide).toFixed(4)})` : "";
  // 全屏和进出全屏的途中，封面由 flight 决定。
  if (tier.value === "full" || flight.moving) return;
  const to = between(g.slot, q ? between(g.art, g.small, q) : g.crop, open);
  phoneBox = { ...to, x: to.x + slide.value * g.width * p };
  posePicture(phoneBox, g.art);
  for (const ghost of host.querySelectorAll<HTMLElement>(".immersive-ghost")) ghost.style.visibility = slide.value ? "visible" : "hidden";
  const shade = part(".immersive-shade");
  if (shade) shade.style.opacity = String(p * mix(1, .35, wide));
}
function setWords(open: boolean): void {
  if (!props.mobile) return;
  if (!open && props.lyrics.matchPanelOpen) props.callbacks.closeLyricsMatchPanel();
  wordsOpen.value = open;
  if (props.embedded) return;
  measureSheet();
  if (reduced()) words.drag(Number(open)); else words.to(Number(open));
}
function toggleWords(): void { if (!props.lyrics.matchPanelOpen && !(props.embedded && isCenteredMode.value)) setWords(!wordsOpen.value); }
function resetSwipe(): void {
  if (slide.value || swipeCentered.value !== undefined) slide.drag(0);
  swipeCentered.value = undefined;
}
/** 松手后切歌：歌立刻切，封面从手指松开的位置接着滑完。 */
function settleSwipe(speed: number): void {
  const host = part(".immersive-art-box");
  if (props.embedded && reduced()) return resetSwipe();
  if (!props.embedded || !host?.animate || !geometry) return slide.to(0, speed);
  const unit = props.mobile ? "vw" : "%";
  slide.to(0, speed, (values, options) => [host.animate(values.map(v => ({ transform: `translateX(${v * 100}${unit})` })), options)]);
}
function flick(velocity: number, width: number): void {
  const at = slide.value, speed = velocity / width;
  const side = Math.abs(velocity) > 320 ? velocity < 0 ? 1 : -1 : at < -.28 ? 1 : at > .28 ? -1 : 0;
  if (!side || Math.sign(at) === side) { settleSwipe(speed); return; }
  const known = neighbors.value.find(item => item.side === side)?.track, before = bv.value;
  swiped = Boolean(known);
  if (side < 0) { markBackwards(); props.callbacks.previousImmersive(); } else props.callbacks.nextImmersive();
  if (known && bv.value !== before) slide.drag(at + side);
  swiped = false;
  settleSwipe(speed);
}
// 列表在顶端时下拉只关闭这一栏，外层播放页不接管。
const panel = useTemplateRef<HTMLElement>("panel");
watch([panel, folded], ([node, active], _, cleanup) => {
  if (!node || !active) return;
  let height = 0, from = 0;
  const pull = createSpring(y => { node.style.transform = y ? `translateY(${y}px)` : ""; }, () => {});
  const release = (speed: number) => {
    if (reduced() || !node.animate) return pull.drag(0);
    pull.to(0, speed, (values, options) => [node.animate(values.map(y => ({ transform: `translateY(${y}px)` })), options)]);
  };
  const unbindPanel = bindDrag(node, {
    axis: "y",
    start(_axis, delta, target) {
      if (delta < 0 || target.closest("[data-grip]")) return false;
      for (let el: Element | null = target; el && el !== node; el = el.parentElement) if (el.scrollTop > 0) return false;
      height = node.offsetHeight;
      from = pull.value;
    },
    move(delta) { pull.drag(Math.max(0, from + delta)); },
    end(_delta, velocity) {
      if (flung(pull.value / height, velocity, .32)) closePanel();
      else release(velocity);
    },
    cancel() { release(0); },
  });
  cleanup(() => { unbindPanel(); pull.drag(0); });
}, { flush: "post" });
let stopDrag: (() => void) | null = null;
const PULL_SKIPS = ".player-panel, .bili-comments, .sheet-scrim, .lyrics-match, .lyrics-toolbar-row, .lyrics-calibration-tray";
/** 收起时下拉多远算完：竖版是到播放条的距离，横版也一样，用播放条的位置量。 */
const travel = () => geometry && props.mobile ? geometry.bar.y : document.getElementById("result")?.offsetTop || root.value?.offsetHeight || 1;
function bindTouch(host: HTMLElement): void {
  let from = 0, width = 1, height = 1;
  stopDrag = bindDrag(host, {
    axis: "xy",
    start(axis, delta, target) {
      if (tier.value === "full" || target.closest(PULL_SKIPS)) return false;
      if (props.mobile || props.embedded) measureSheet();
      if (axis === "x") {
        if (props.mobile && (expanded.value || folded.value) || !target.closest(".immersive-art-box, .immersive-track-copy")) return false;
        if (props.embedded) swipeCentered.value = isCenteredMode.value;
        width = props.mobile ? host.offsetWidth || 1 : part(".immersive-art-box")?.offsetWidth || 1;
        from = slide.value;
        return;
      }
      if (delta < 0 || target.closest(".immersive-lyrics")) return false;
      height = travel();
      moving.value = true;
      from = playerSheet.grab();
    },
    move(delta, axis) {
      if (axis === "y") playerSheet.drag(from - delta / height);
      else {
        const next = from + delta / width, known = neighbors.value.find(item => item.side === (next < 0 ? 1 : -1))?.track;
        slide.drag(known ? next : next * .3);
      }
    },
    end(_delta, velocity, axis) {
      if (axis === "x") { flick(velocity, width); return; }
      const speed = -velocity / height, open = !flung(1 - playerSheet.value, velocity, .4);
      if (!open) props.callbacks.closeImmersive();
      playerSheet.release(open ? 1 : 0, speed);
    },
    cancel(axis) {
      if (axis === "x") settleSwipe(0);
      else playerSheet.release(props.display.presentation.immersiveOpen ? 1 : 0, 0);
    },
  });
}
function unbindTouch(): void {
  stopDrag?.();
  stopDrag = null;
}
/** 换成横版后没人再写竖版的行内样式，不清掉的话播放页停在收起时的透明，再打开是空白。歌词有没有展开留着，转回来还是原样。 */
function clearPhone(): void {
  slide.set(0);
  phoneBox = null;
  for (const element of [root.value, ...[".immersive-header", ".immersive-controls", ".immersive-track", ".immersive-track-copy", ".immersive-brief", ".lyrics-pane", ".player-panel", ".immersive-timeline", ".immersive-keys", ".bili-actions"].map(part)])
    for (const property of ["clip-path", "opacity", "transform", "visibility"]) element?.style.removeProperty(property);
  if (!flight.moving) restPicture();
}
// 根组件先按桌面挂载，手机导航接上以后才有 touch 和 mobile。
watch(() => props.touch, on => { unbindTouch(); if (on && root.value) bindTouch(root.value); }, { flush: "post" });
// 开着播放页转屏：换成另一种版式，直接到位，歌、进度、档位和歌词都不动。
watch(() => props.mobile, (on, before) => {
  swipeCentered.value = undefined;
  if (props.embedded && moving.value) finishSheet();
  if (!on && before) clearPhone(); else if (on) slide.set(0);
  if (!visible.value || on === undefined) return;
  if (on && props.lyrics.matchPanelOpen) { wordsOpen.value = true; words.set(1); }
  if (on) restPicture();
  movePicture(false);
}, { flush: "post" });
onUnmounted(() => { unbindTouch(); words.set(0); slide.set(0); });
// 打开时的第一次测量在下面的 movePicture 里，只排一次版。
watch(visible, shown => { if (!shown) { wordsOpen.value = false; words.set(0); } }, { flush: "post" });

/* ---- 画面的三档 ----
   换档时版式一步到位，画面从现在的位置用弹簧变过去，中途可以改道；歌词和按钮只在新位置淡入，不跟着反复换行。 */
/** 手机没有大画面这一档。 */
const tier = computed(() => props.mobile && props.stage.tier === "large" ? "normal" : props.stage.tier);
/** 全屏时下面的版式停在来处那一档，退出时画面有地方可回。 */
const base = computed(() => tier.value === "full" ? props.mobile ? "normal" : props.stage.back : tier.value);
const coverPixels = shallowRef(1200), videoRatio = shallowRef(0), shownRatio = shallowRef(0);
const videoShown = computed(() => props.videoMode.enabled && !!props.videoMode.source && props.videoMode.status === "shown");
/* 封面一律放进 16:9 的框，和多数视频一样大，换歌、换图时框不动。视频有了画面才跟着它的比例，
   竖屏和超宽都不留大块空边；看视频时切歌先沿用上一首的比例，关掉或放不出来才回到 16:9。 */
watch([videoShown, videoRatio, () => props.videoMode.enabled && props.videoMode.status !== "failed"], ([shown, value, on]) => {
  if (!on) shownRatio.value = 0; else if (shown && value) shownRatio.value = value;
});
const ratio = computed(() => Math.min(2.6, Math.max(.5, shownRatio.value || 16 / 9)));
/** 小封面不硬拉大：最多放到原图的 1.3 倍。视频不限。 */
const sharp = computed(() => videoShown.value ? 9999 : Math.max(360, coverPixels.value * 1.3));
const stageWords = computed(() => props.stage.captions && (props.lyrics.lines.length > 0 && !(props.videoMode.enabled && props.lyrics.full) || !props.videoMode.enabled && props.lyrics.plainLines.length > 0));
const shifting = shallowRef(false);
let changedAt = -Infinity, screenAt = { x: 0, y: 0 };

function posePicture(box: Box, target: Box): void {
  if (props.embedded) {
    motion().picture([box], geometry && target === geometry.crop ? geometry.art : target);
    return;
  }
  const host = part(".immersive-art-box"), shade = part(".immersive-shade");
  const pose = poseBox(geometry && target === geometry.crop ? geometry.art : target, box);
  if (host) host.style.transform = pose.transform;
  if (art.value) art.value.style.clipPath = `inset(${pose.inset} round ${pose.round})`;
  if (shade) { shade.style.inset = pose.inset; shade.style.borderRadius = pose.round; }
}
function restPicture(): void {
  part(".immersive-art-box")?.style.removeProperty("transform");
  art.value?.style.removeProperty("transform");
  art.value?.style.removeProperty("clip-path");
  const shade = part(".immersive-shade");
  for (const property of ["inset", "border-radius", "opacity"]) shade?.style.removeProperty(property);
}
const flight = createPictureFlight(posePicture, () => {
  shifting.value = false;
  if (props.mobile && tier.value !== "full") { paintPhone(); return; }
  restPicture();
}, followWindow, (from, to) => {
  if (!props.embedded || !root.value?.animate) return;
  const target = geometry && to === geometry.crop ? geometry.art : to;
  return (values, options) => {
    const { frames, picture } = motion(options);
    picture(values.map(v => between(from, to, v)), target);
    return frames;
  };
});
/** Windows 进出全屏时先挪窗口再改大小，两步之间没有事件，所以途中每帧都核对。 */
function followWindow(): void {
  const at = screenOrigin();
  if (at.x === screenAt.x && at.y === screenAt.y) return;
  flight.nudge({ x: screenAt.x - at.x, y: screenAt.y - at.y });
  screenAt = at;
}
/** 画面排好版之后的位置，不算正在进行的变形。 */
function pictureTarget(): Box | null {
  const host = root.value, box = part(".immersive-art-box");
  if (!host || !box) return null;
  if (tier.value === "full") {
    const next = fullBox(host.offsetWidth, host.offsetHeight, { ratio: ratio.value, words: stageWords.value, video: props.videoMode.enabled, shown: videoShown.value, sharp: sharp.value });
    for (const [name, value] of [["x", next.x], ["y", next.y], ["w", next.w], ["h", next.h], ["r", next.r]] as const) box.style.setProperty(`--full-${name}`, `${value.toFixed(1)}px`);
    return next;
  }
  if (props.mobile) { measureSheet(); return geometry?.crop ?? null; }
  return wideBox(host, box);
}
function wideBox(host: HTMLElement, box: HTMLElement): Box | null {
  let x = 0, y = 0;
  for (let node: Element | null = box; node instanceof HTMLElement; node = node.offsetParent) { x += node.offsetLeft; y += node.offsetTop; }
  host.style.setProperty("--picture-x", `${x}px`);
  host.style.setProperty("--picture-y", `${y}px`);
  return box.offsetWidth ? { x, y, w: box.offsetWidth, h: box.offsetHeight, r: Number.parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0 } : null;
}
function movePicture(animated: boolean, shift?: { x: number; y: number }): void {
  if (!visible.value) return;
  const from = props.mobile && !flight.moving && tier.value === "full" ? phoneBox : null, target = pictureTarget();
  if (!target) return;
  if (from && !flight.box) flight.set(from);
  // 补偿只算这次移动开始以后窗口挪了多少，之前拖动窗口的不算。
  if (!shift && !flight.moving && performance.now() - changedAt > 50) screenAt = screenOrigin();
  if (animated && !reduced() && !moving.value && props.display.presentation.immersiveOpen) flight.to(target, shift); else flight.set(target);
}
/** 停着的画面可能正被暂停、悬停或按下缩放着，换档要从看到的大小出发，不能跳一下。 */
function seenBox(box: Box): Box {
  const host = part(".immersive-art-box"), size = host ? Number.parseFloat(getComputedStyle(host).scale) || 1 : 1;
  return { x: box.x + box.w * (1 - size) / 2, y: box.y + box.h * (1 - size) / 2, w: box.w * size, h: box.h * size, r: box.r * size };
}
watch(tier, (now, before) => {
  changedAt = performance.now();
  screenAt = screenOrigin();
  const box = props.mobile && before !== "full" ? phoneBox : flight.box;
  if (box && !flight.moving && !reduced()) flight.place(seenBox(box));
  shifting.value = !reduced();
  if (now === "full") { showLyrics(); if (props.lyrics.matchPanelOpen) props.callbacks.closeLyricsMatchPanel(); }
  clicks.cancel();
  wake();
}, { flush: "sync" });
// 先排好新布局，再把同一张画面从眼前的位置移过去。中途反向沿用飞行速度。
watch([expanded, folded, isCenteredMode, () => props.videoMode.enabled, () => props.lyrics.matchPanelOpen], () => {
  if (!props.embedded || !props.mobile || !visible.value || tier.value === "full") return;
  resetSwipe();
  if (moving.value) {
    if (!playerSheet.held) { measureSheet(); playerSheet.to(props.display.presentation.immersiveOpen ? 1 : 0); }
    return;
  }
  if (phoneBox && !flight.moving) flight.place(seenBox(phoneBox));
  movePicture(true);
  shifting.value = flight.moving;
  // 歌词区大小变化由 ResizeObserver 直接对齐，别再给每一行启动一次换句动画。
  if (!panelOpen.value && !props.lyrics.matchPanelOpen && props.lyrics.userScrolling) props.callbacks.resumeLyricsAutoScroll();
}, { flush: "post" });
watch(() => [tier.value, base.value, ratio.value, sharp.value, isCenteredMode.value, stageWords.value, props.videoMode.enabled, videoShown.value], () => {
  if (swipeCentered.value !== undefined && tier.value !== "full") return;
  if (props.mobile && tier.value !== "full" && performance.now() - changedAt > 50 && (props.embedded || !flight.moving)) return;
  movePicture(true);
}, { flush: "post" });
// 电脑和横屏在居中和两栏之间变化时，文字也在新位置淡入，不从旧位置跳过去。
watch(isCenteredMode, () => { if (!props.mobile && tier.value !== "full") shifting.value = flight.moving; }, { flush: "post" });
watch(tier, (now, before) => {
  props.callbacks.resumeLyricsAutoScroll();
  if (before === "full" && now !== "full" && props.display.presentation.immersiveOpen) part(".immersive-picture-full")?.focus({ preventScroll: true });
}, { flush: "post" });
/** 进出系统全屏时窗口会突然变大并挪位置：画面在屏幕上的位置不变，从那里接着走。 */
function finishSheet(): void {
  playerSheet.set(props.display.presentation.immersiveOpen ? 1 : 0);
  settleFlight();
}
function resized(): void {
  if (!visible.value) return;
  if (props.embedded && moving.value && !playerSheet.held) finishSheet();
  const at = screenOrigin(), shift = { x: screenAt.x - at.x, y: screenAt.y - at.y }, changing = flight.moving || performance.now() - changedAt < 900;
  screenAt = at;
  if (props.mobile && tier.value !== "full" && !flight.moving) { measureSheet(); paintPhone(); return; }
  movePicture(changing, changing ? shift : undefined);
  props.callbacks.resumeLyricsAutoScroll();
}
let stopResize: (() => void) | null = null;
watch(visible, shown => {
  stopResize?.();
  stopResize = shown ? watchResize(resized) : null;
  if (!shown) flight.stop();
  else if (!props.embedded || !moving.value) movePicture(false);
  else if (playerSheet.held) measureSheet();
}, { flush: "post" });
onUnmounted(() => { stopResize?.(); flight.stop(); clicks.cancel(); clearTimeout(quietTimer); });

const clicks = createPictureClicks(() => tier.value, (next, back) => props.stageCallbacks.go(next, back), () => { props.stageCallbacks.retreat(); });
function pictureClicked(event: MouseEvent): void {
  if ((event.target as HTMLElement).closest("button, input, a")) return;
  if (folded.value) closePanel();
  else if (props.mobile && tier.value !== "full") toggleWords(); else clicks.click(event.detail);
}
/** 双击画面时不选中旁边的歌词。 */
function pressed(event: MouseEvent): void {
  const target = event.target as HTMLElement;
  if (event.detail > 1 && (tier.value === "full" || target.closest(".immersive-art-box")) && !target.closest("input, button")) event.preventDefault();
}
/** 全屏时画面以外的空白处也能双击退出。 */
function rootClicked(event: MouseEvent): void {
  if (props.touch && originOpen.value && !(event.target as Element).closest(".immersive-origin-trigger, .immersive-origin-card")) originOpen.value = false;
  props.callbacks.immersiveBackdrop(event);
  if (tier.value === "full" && !(event.target as HTMLElement).closest("button, input, a, .stage-bar, .immersive-art-box")) clicks.click(event.detail);
}

/* 久未操作：全屏的按钮和大画面的次要按钮收起。暂停、菜单打开、键盘停在上面或正在拖进度时一直显示。 */
const QUIET_MS = 2600;
const idle = shallowRef(false), keyboard = shallowRef(false);
let quietTimer: ReturnType<typeof setTimeout> | undefined;
const quiet = computed(() => tier.value !== "normal" && idle.value && props.display.buttonPlaying && !keyboard.value && !props.display.isSeeking && !originOpen.value &&
  !props.videoMode.menu && !props.danmaku.menu && !props.display.audioQualityMenu);
function wake(): void {
  idle.value = false;
  clearTimeout(quietTimer);
  if (tier.value !== "normal") quietTimer = setTimeout(() => { idle.value = true; }, QUIET_MS);
}
function pointed(event: PointerEvent): void { if (tier.value !== "normal" && event.pointerType !== "touch") wake(); }
/** 触屏全屏：点一下显示，再点一下收起。 */
function tapped(event: PointerEvent): void {
  if (tier.value === "normal" || event.pointerType !== "touch" || (event.target as HTMLElement).closest(".stage-bar")) return;
  if (tier.value === "large" || quiet.value) wake(); else { clearTimeout(quietTimer); idle.value = true; }
}
function focused(event: FocusEvent): void {
  const target = event.target as HTMLElement;
  keyboard.value = target.matches("button, input") && target.matches(":focus-visible");
  wake();
}
const danmakuLayout = computed(() => [showing.value, props.lyrics.matchPanelOpen, isCenteredMode.value, moving.value, tier.value, stageWords.value, props.videoMode.enabled].join());
// 报时只改进度条，不把相同的继承变量重新写给整棵播放页。
const playerStyle = computed(() => ({ "--dir": trackDirection(props.queue), "--ratio": ratio.value.toFixed(4) }));
const pictureNow = () => tier.value === "full" || flight.moving || !props.mobile ? flight.box : phoneBox;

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
      'uses-panels': embedded,
      'is-open': display.presentation.immersiveOpen,
      'is-playing': display.buttonPlaying,
      'is-resting': !display.buttonPlaying && !loading,
      'is-centered-mode': isCenteredMode,
      'is-mobile-lyrics': mobile && expanded,
      'is-folded': folded,
      'is-matching': lyrics.matchPanelOpen,
      'is-moving': moving,
      'is-flying': flying,
      'has-video': videoMode.enabled,
      'has-words': stageWords,
      'is-quiet': quiet,
      'is-shifting': shifting,
    }"
    :data-tier="tier"
    :data-base="base"
    :style="playerStyle"
    :aria-hidden="!display.presentation.immersiveOpen"
    @transitionend.self="callbacks.immersiveSettled()"
    @mousedown="pressed"
    @click="rootClicked"
    @pointermove="pointed"
    @pointerup="tapped"
    @focusin="focused"
    @focusout="keyboard = false"
  >
    <div class="immersive-backdrop" data-close-immersive="true" aria-hidden="true">
      <!-- 底图有十几万字符，Vue 每次更新都会重写行内样式，没换图就跳过。 -->
      <div v-for="field in fields" :key="field.id" v-memo="[field]" class="immersive-field" :class="{ 'is-spreading': field.entering }" :style="field.style" @animationend="settleField(field.id)"></div>
      <div class="immersive-dim"></div>
    </div>

    <div class="immersive-sheet" role="dialog" aria-modal="true" aria-labelledby="immersive-title" tabindex="-1">
      <header class="immersive-header" :inert="tier === 'full' || undefined">
        <DsButton id="close-immersive-button" class="immersive-close" aria-label="收起沉浸播放页" @click="callbacks.closeImmersive()">
          <Icon name="collapse" />{{ embedded && mobile ? "" : "收起" }}
        </DsButton>
        <div v-if="embedded && mobile" class="player-source ds-caption">正在播放<strong v-if="sourceLabel">{{ sourceLabel }}</strong></div>
        <DsIconButton v-if="embedded && mobile && prepared" id="immersive-more-button" label="更多操作" aria-haspopup="menu" :disabled="!display.currentTrack.actionTrack" @click="openTrackContextMenu({ kind: 'player', title: primaryTitle, videoTitle: rawVideoTitle }, $event.currentTarget as HTMLElement)"><Icon name="more" size="xl" /></DsIconButton>
      </header>

      <div class="immersive-content" :class="{ 'is-centered': isCenteredMode }">
        <div class="immersive-stage">
          <div class="immersive-slot">
          <div class="immersive-art-box" @click="pictureClicked">
            <div v-if="!embedded && (mobile || visible)" class="immersive-shade" aria-hidden="true"></div>
            <div v-for="{ side, track } in mobile && tier !== 'full' ? neighbors : []" :key="side" class="immersive-ghost" :class="side < 0 ? 'is-previous' : 'is-next'" aria-hidden="true"><CoverImage v-if="track" :src="track.thumbnailUrl" /></div>
            <div ref="art" class="immersive-art" :class="{ 'is-empty': !covers.length }">
              <img
                v-for="(cover, index) in covers"
                :id="index === covers.length - 1 ? 'immersive-cover' : undefined"
                :key="cover.id"
                class="immersive-cover"
                :class="{ 'is-entering': cover.entering, 'is-refined': cover.refined, 'is-waiting': index > 0 && !cover.entering }"
                :alt="index === covers.length - 1 ? '当前歌曲封面' : ''"
                referrerpolicy="no-referrer"
                :src="cover.url"
                @load="coverReady(cover.id, $event.currentTarget as HTMLImageElement)"
                @error="coverFailed(cover.id)"
                @animationend="settleCover(cover.id)"
              />
              <div v-if="!covers.length" class="immersive-cover-fallback" aria-hidden="true">
                <Icon name="music" />
              </div>
              <VideoStage v-if="visible && videoMode.enabled" :video="videoMode" :callbacks="videoCallbacks" :display="display" :suspended="!!mobile && expanded" :fixed="!!mobile && tier !== 'full'" :mobile="!!mobile"
                :danmaku="danmaku" :comments="danmakuPlace === 'video' ? danmakuComments : []" :reserve="tier === 'full' && stageWords && !mobile ? .27 : 0" @ratio="videoRatio = $event" />
            </div>
            <div v-if="prepared && !(mobile && expanded) && (!folded || videoMode.enabled) && tier !== 'full'" class="immersive-picture-tools">
              <DsIconButton v-if="!mobile" :label="tier === 'large' ? '缩回标准大小' : '大画面'" icon="stageLarge" :active="tier === 'large'" :aria-pressed="tier === 'large'" @click="stageCallbacks.go(tier === 'large' ? 'normal' : 'large')" />
              <DsIconButton class="immersive-picture-full" label="全屏" icon="stageFull" @click="stageCallbacks.go('full')" />
            </div>
          </div>
          </div>

          <div class="immersive-track" :inert="tier === 'full' || undefined">
            <div class="immersive-track-copy">
              <h2 id="immersive-title" :title="primaryTitle"><span :key="primaryTitle" class="ds-slide-in">{{ primaryTitle }}</span></h2>
              <div class="immersive-byline">
                <p id="immersive-uploader"><span :key="primaryArtist" class="ds-slide-in">{{ primaryArtist }}</span></p>
                <small v-if="embedded && mobile && (expanded || folded) && video?.plays != null" class="ds-caption">· {{ big(video.plays) }} 播放</small>
                <template v-if="prepared && !(embedded && mobile && (expanded || folded))">
                  <span v-if="group" class="ds-chip">合集 {{ group.memberIndex + 1 }}/{{ group.data.snapshot.items.length }}</span>
                  <button v-if="!controls.pagesHidden" type="button" class="ds-chip" title="查看分P" :aria-label="controls.pagesLabel" @click="callbacks.pages()">{{ controls.pagesText }}</button>
                  <button v-if="group || !controls.pagesHidden" type="button" class="ds-chip" title="跳过剩下的，播放下一首" aria-label="跳过剩下的，播放下一首" @click="callbacks.skip()"><Icon name="skipVideo" /></button>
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
            ><Icon :key="String(controls.immersiveFavorited)" name="playerFavorite" class="ds-icon-swap" :active="controls.immersiveFavorited" size="xl" /></DsIconButton>
            <DsIconButton id="immersive-add-playlist-button" label="加入歌单" :disabled="!display.currentTrack.actionTrack" @click="callbacks.addPlaylistImmersive(display.currentTrack.actionTrack)"><Icon name="add" size="xl" /></DsIconButton>
            <DsIconButton v-if="visible && !mobile && (!embedded || base === 'large')" id="immersive-video-button" :label="videoLabel" :class="{ 'is-active': videoMode.enabled }" :aria-pressed="videoMode.enabled" :aria-disabled="videoOffline || undefined" :disabled="!display.currentTrack.hasCurrent" @click="videoCallbacks.toggle()"><Icon name="video" :active="videoMode.enabled" size="xl" /></DsIconButton>
            <DsIconButton v-if="visible && !mobile && (!embedded || base === 'large')" id="immersive-danmaku-button" :label="danmaku.enabled ? '关闭弹幕' : '弹幕'" :class="{ 'is-active': danmaku.enabled }" :aria-pressed="danmaku.enabled" @click="danmakuCallbacks.toggle()"><Icon name="danmaku" size="xl" /></DsIconButton>
            <DsIconButton v-if="!embedded || !mobile" id="immersive-more-button" label="更多操作" aria-haspopup="menu" :disabled="!display.currentTrack.actionTrack" @click="openTrackContextMenu({ kind: 'player', title: primaryTitle, videoTitle: rawVideoTitle }, $event.currentTarget as HTMLElement)"><Icon name="more" size="xl" /></DsIconButton>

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
                <DsButton id="open-bilibili-button" size="sm" variant="quiet" title="在 B 站打开原视频" @click="callbacks.openVideo(display.currentTrack.bvid)"><Icon name="openExternal" />在 B 站打开</DsButton>
              </p>
            </div>
          </div>

          <div v-if="mobile && !embedded" class="immersive-brief">
            <template v-if="briefLines.length">
              <p v-for="line in briefLines" :key="line.key" :class="{ 'is-active': line.active }">{{ line.text }}</p>
              <DsHit label="展开歌词" @click="setWords(true)" />
            </template>
            <LyricsEmpty v-else-if="visible" :model="lyrics" :callbacks="callbacks" visible />
          </div>

          <div class="immersive-controls" :inert="tier === 'full' || undefined">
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
                @pointercancel="display.isSeeking && callbacks.cancelSeek($event)"
                @lostpointercapture="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)"
                @change="display.isSeeking && callbacks.seek(($event.target as HTMLInputElement).value)"
              />
              <div class="immersive-time-row">
                <span id="immersive-current-time">{{ timeline.currentTime }}</span>
                <button v-if="prepared" :ref="element => refs.immersiveQualityButton(element as HTMLButtonElement | null)" class="player-quality-button ds-micro" type="button" :aria-label="`音质：${qualityLabel}`" :title="projectAudioQualityHint(display.audioQuality)" aria-haspopup="menu" :aria-expanded="display.audioQualityMenu" :disabled="!display.currentTrack.hasCurrent" @click="callbacks.qualityToggle()" @keydown="callbacks.qualityKeydown($event)">{{ qualityLabel }}</button>
                <DsButton v-if="visible && videoMode.enabled && videoMode.source" size="sm" variant="quiet" class="player-quality-button video-quality-button" :aria-label="`清晰度：${videoQualityLabel(videoMode)}`" title="当前清晰度" aria-haspopup="menu" :aria-expanded="videoMode.menu" @click="chooseVideoQuality($event.currentTarget)">{{ videoQualityLabel(videoMode) }}</DsButton>
                <DsButton v-if="prepared && (embedded || danmaku.enabled)" size="sm" variant="quiet" class="player-quality-button video-quality-button" aria-label="弹幕设置" title="弹幕设置" aria-haspopup="menu" :aria-expanded="danmaku.menu" @click="openDanmakuMenu($event.currentTarget)">{{ embedded ? '弹幕设置' : '弹幕' }}</DsButton>
                <span id="immersive-duration">{{ timeline.duration }}</span>
              </div>
            </div>

            <div class="immersive-keys" role="group" aria-label="沉浸播放控制">
              <DsIconButton v-if="prepared" class="immersive-mode" :class="{ 'is-active': controls.shuffle }" :aria-pressed="controls.shuffle" label="随机播放" icon="shuffle" :active="controls.shuffle" @click="callbacks.shuffle(!controls.shuffle)" />
              <DsIconButton id="immersive-previous-button" class="immersive-step" label="上一首" @click="markBackwards(); callbacks.previousImmersive()"><Icon name="previous" :size="folded ? 'xl' : '3xl'" /></DsIconButton>
              <DsIconButton id="immersive-play-pause-button" class="immersive-play" :data-playing="playingAttr" :label="display.buttonPlaying ? '暂停' : '播放'" @click="callbacks.toggleImmersive()"><Icon :key="String(display.buttonPlaying)" name="play" :active="display.buttonPlaying" class="ds-icon-swap" :size="folded ? '2xl' : '4xl'" /></DsIconButton>
              <DsIconButton id="immersive-next-button" class="immersive-step" label="下一首" @click="callbacks.nextImmersive()"><Icon name="next" :size="folded ? 'xl' : '3xl'" /></DsIconButton>
              <DsIconButton v-if="prepared" class="immersive-mode" :class="{ 'is-active': controls.loopActive }" :label="controls.loopLabel ?? '循环方式'" @click="callbacks.loop()"><Icon :key="controls.loopMode" name="loop" :active="controls.loopMode === 'single'" class="ds-icon-swap" /></DsIconButton>
            </div>

            <div v-if="prepared && bv && (!mobile || embedded)" class="bili-actions" role="group" aria-label="B 站互动">
              <button type="button" v-bind="spoken(status?.liked ? '已点赞' : '点赞', counts.likes)" :aria-pressed="status?.liked" :disabled="blocked"
                @click="account.interactions.write(bv, { kind: 'like', active: !status?.liked })">
                <Icon :key="String(status?.liked)" name="like" class="ds-icon-swap" :active="status?.liked" />{{ big(counts.likes) || (status?.liked ? '已点赞' : '点赞') }}
              </button>
              <button type="button" v-bind="spoken(status?.coins ? `${video && status.coins >= video.limit ? '已投满' : '已投'} ${status.coins} 枚硬币` : '投币', counts.coins)" :disabled="blocked || video?.uid === String(mid)" :aria-pressed="!!status?.coins"
                @click="account.interactions.dialog(bv, 'coin')">
                <Icon name="coin" />{{ big(counts.coins) || (status?.coins ? '已投 ' + status.coins : '投币') }}
              </button>
              <button type="button" v-bind="spoken(status?.saved ? '已收藏到 B 站' : '收藏到 B 站', counts.favorites)" :aria-pressed="status?.saved" :disabled="blocked"
                @click="account.interactions.dialog(bv, 'save')">
                <Icon :key="String(status?.saved)" name="save" class="ds-icon-swap" :active="status?.saved" />{{ big(counts.favorites) || (status?.saved ? '已收藏' : '收藏') }}
              </button>
              <DsIconButton v-if="embedded && !mobile && base !== 'large'" :label="videoLabel" icon="video" :active="videoMode.enabled" :aria-pressed="videoMode.enabled" :aria-disabled="videoOffline || undefined" @click="videoCallbacks.toggle()" />
              <DsIconButton v-if="embedded && !mobile && base !== 'large'" :label="danmaku.enabled ? '关闭弹幕' : '弹幕'" icon="danmaku" :active="danmaku.enabled" :aria-pressed="danmaku.enabled" @click="danmakuCallbacks.toggle()" />
              <button v-if="!embedded || folded" type="button" v-bind="spoken('评论', replies)" :aria-pressed="showing" @click="comments(folded || !showing)"><Icon name="comment" :active="showing" />{{ big(replies) || '评论' }}</button>
            </div>
            <div v-if="mobile" class="immersive-dock" role="group" aria-label="歌词、视频、弹幕、评论和队列">
              <DsIconButton :class="{ 'is-on': expanded }" :aria-pressed="expanded" :disabled="embedded && isCenteredMode && !lyrics.matchPanelOpen" label="歌词" @click="setWords(!wordsOpen)"><Icon name="lyrics" :active="expanded" /></DsIconButton>
              <DsIconButton :class="{ 'is-on': videoMode.enabled }" :label="videoLabel" :aria-pressed="videoMode.enabled" :aria-disabled="videoOffline || undefined" :disabled="!bv" @click="videoCallbacks.toggle()"><Icon name="video" :active="videoMode.enabled" /></DsIconButton>
              <DsIconButton :class="{ 'is-on': danmaku.enabled }" :label="danmaku.enabled ? '关闭弹幕' : '弹幕'" :aria-pressed="danmaku.enabled" @click="danmakuCallbacks.toggle()"><Icon name="danmaku" /></DsIconButton>
              <DsIconButton :label="spoken('评论', replies)['aria-label']" :disabled="!bv" @click="comments(true)"><Icon name="comment" /><small v-if="replies" class="ds-micro">{{ big(replies) }}</small></DsIconButton>
              <DsIconButton :id="embedded ? 'immersive-queue-button' : undefined" label="播放队列" @click="selectQueue"><Icon name="queue" /><i v-if="controls.shuffle || controls.loopMode === 'single'" class="immersive-mode-mark"><Icon :name="controls.shuffle ? 'shuffleMark' : 'loopOneMark'" /></i></DsIconButton>
            </div>
            <div v-if="visible && entry?.error && !showing && (!mobile || embedded && !folded)" class="ds-caption" role="status">
              {{ entry.error }}
              <DsButton v-if="mid || !video" variant="quiet" @click="account.interactions.inspect(bv, true)">刷新状态</DsButton>
            </div>
            <LyricsEmpty v-if="visible && isCenteredMode && !mobile" class="immersive-centered-footer" :model="sheetLayout?.footer ?? lyrics" :callbacks="callbacks" :on-login="embedded ? account.open : undefined" visible />
          </div>

        </div>

        <DanmakuPage v-if="danmakuPlace === 'page' && danmakuComments.length" :comments="danmakuComments" :density="danmaku.page.density" :mobile="!!mobile" :playing="display.buttonPlaying" :pulse="display.view.progressVersion" :audio="videoCallbacks.audio" :picture="pictureNow" :full="tier === 'full'" :layout="danmakuLayout" />

        <div v-if="!embedded && mobile && showing" v-scrim="() => comments(false)" class="sheet-scrim is-open" @click="comments(false)"></div>
        <div v-if="embedded" id="player-panel" ref="panel" class="player-panel" :hidden="mobile && !panelOpen">
          <div v-if="prepared" class="player-tabs" role="group" aria-label="播放内容">
            <DsButton v-if="!mobile" variant="quiet" :aria-pressed="!panelOpen" @click="showLyrics">歌词</DsButton>
            <DsButton v-sync variant="quiet" :disabled="!bv" :aria-pressed="showing" @click="!showing && comments(true)">评论<small v-if="replies">{{ big(replies) }}</small></DsButton>
            <DsButton v-sync :id="!mobile ? 'immersive-queue-button' : undefined" variant="quiet" :aria-pressed="inQueue" :disabled="!queue.queue.length && !inQueue" @click="selectQueue">队列<small>{{ queue.queue.length }}</small></DsButton>
            <DsIconButton v-if="mobile" icon="close" label="收起面板" @click="closePanel" />
          </div>
        </div>
        <Teleport v-if="visible && bv && interactions.bvid === bv && (showing || interactions.pages[''])" to="#player-panel" :disabled="!embedded">
          <CommentPanel
            :key="bv" :hidden="!showing" :state="interactions" :on-interact="account.interactions" :mid="mid"
            :duration="audioReady ? display.duration : 0" :page-number="pageNumber" :seek="seek" />
        </Teleport>
        <LyricsDisplay
          :covered="panelOpen"
          :compact="embedded && mobile"
          :on-login="embedded ? account.open : undefined"
          :on-expand="embedded && mobile && !expanded && tier !== 'full' ? toggleWords : undefined"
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
    <StageOverlay v-if="visible && tier === 'full'" :title="primaryTitle" :artist="primaryArtist" :track="`${bv}:${pageNumber}`" :quiet="quiet" :captions="stage.captions" :display="display" :playback="callbacks" :stage="stageCallbacks"
      :video="videoMode" :video-callbacks="videoCallbacks" :video-label="videoLabel" :danmaku="danmaku" @quality="chooseVideoQuality" @danmaku="openDanmakuMenu" />
    <DanmakuMenu v-if="danmaku.menu && danmakuAnchor?.isConnected" :anchor="danmakuAnchor" :danmaku="danmaku" :video="videoMode.enabled" :callbacks="danmakuCallbacks" />
    <VideoQualityMenu v-if="videoMode.menu && qualityAnchor?.isConnected" :anchor="qualityAnchor" :video="videoMode" :callbacks="videoCallbacks" />
  </section>
</template>
