import type { PlaybackDisplaySnapshot, PlaybackSessionTrack } from "./playback-display-state.ts";
import { formatPlaybackTime } from "./playback-display-state.ts";
import type { PlaybackQueueSnapshot } from "./playback-queue-state.ts";
import { activeQueueTrack } from "./playback-queue-state.ts";
import type { PlaybackSessionState } from "./playback-session-state.ts";
import type { DeepReadonly } from "../../store/state-store.ts";

const audioQualityOptions = {
  highest: { label: "自动", description: "按可用的最高音质" },
  hires: { label: "Hi-Res 无损", description: "FLAC · 需大会员及视频支持" },
  dolby: { label: "杜比", description: "E-AC-3 · 需大会员、视频和设备支持" },
  "192k": { label: "高品质", description: "AAC · 码率随视频变化" },
  "132k": { label: "标准", description: "AAC · 中等码率" },
  "64k": { label: "省流", description: "AAC · 低码率" },
} satisfies Record<CommandContract.AudioQuality, { label: string; description: string }>;

const compatibilityQualityHint = "通过兼容通道播放，音质以实际为准";
type AudioQualityDisplay = PlaybackDisplaySnapshot["audioQuality"];
/** 按从高到低排。name 是这条音轨的称呼；能放杜比音轨不代表设备能输出全景声。 */
const audioTracks: readonly Readonly<{ id: number; quality: Exclude<CommandContract.AudioQuality, "highest">; codec: string; label: string; name: string }>[] = [
  { id: 30251, quality: "hires", codec: "FLAC", label: "Hi-Res", name: "Hi-Res 无损" },
  { id: 30250, quality: "dolby", codec: "E-AC-3", label: "杜比", name: "杜比全景声" },
  { id: 30255, quality: "dolby", codec: "E-AC-3", label: "杜比", name: "杜比音频" },
  { id: 30280, quality: "192k", codec: "AAC", label: "高品质", name: "高品质" },
  { id: 30232, quality: "132k", codec: "AAC", label: "标准", name: "标准" },
  { id: 30216, quality: "64k", codec: "AAC", label: "省流", name: "省流" },
];

/** 编码和标称码率。接口没给码率时只写编码。 */
function trackSpec(track: (typeof audioTracks)[number], bitrates: AudioQualityDisplay["audioBitrates"]): string {
  const kbps = bitrates?.[track.id];
  return kbps ? `${track.codec} · ${kbps} kbps` : track.codec;
}

function projectAudioQualityLabel({ audioId, isFallback }: AudioQualityDisplay): string {
  if (isFallback) return "兼容";
  return audioTracks.find(track => track.id === audioId)?.label ?? "音质";
}

/** 实际在放的音轨，与用户选的偏好分开。 */
function projectActualQuality({ audioId, isFallback, audioBitrates }: AudioQualityDisplay): string {
  const track = isFallback ? undefined : audioTracks.find(track => track.id === audioId);
  return track ? `${track.name} · ${trackSpec(track, audioBitrates)}` : "";
}

function projectAudioQualityHint(quality: AudioQualityDisplay): string {
  return quality.isFallback ? compatibilityQualityHint : projectActualQuality(quality) || "当前音质";
}

function projectQualityMenuOptions(
  { availableAudioIds, audioBitrates }: Pick<AudioQualityDisplay, "availableAudioIds" | "audioBitrates">,
): readonly Readonly<{ value: CommandContract.AudioQuality; label: string; description: string }>[] {
  const result: { value: CommandContract.AudioQuality; label: string; description: string }[] = [
    { value: "highest", ...audioQualityOptions.highest },
  ];
  if (availableAudioIds.length === 0) {
    for (const value of ["192k", "132k", "64k"] as const) {
      result.push({ value, ...audioQualityOptions[value] });
    }
    return result;
  }
  const available = new Set(availableAudioIds);
  for (const track of audioTracks) {
    if (!available.has(track.id) || result.some(option => option.value === track.quality)) continue;
    const spec = trackSpec(track, audioBitrates);
    result.push({ value: track.quality, label: track.name, description: track.id === 30250 ? `${spec} · 效果取决于设备` : spec });
  }
  return result;
}

function projectPlaybackControls(queue: PlaybackQueueSnapshot, session: DeepReadonly<PlaybackSessionState>, favorites: ReadonlySet<string>) {
  const current = activeQueueTrack(queue), bvid = current?.bvid ?? "";
  const favorited = favorites.has(bvid.toLowerCase());
  const pageCount = session.currentPages.length, page = Math.min(queue.currentPageIndex + 1, pageCount);
  const pagesHidden = !current || pageCount <= 1;
  const loopLabel = queue.loopMode === "sequence" ? "关闭循环" : queue.loopMode === "list" ? "列表循环" : queue.loopMode === "single" ? "单曲循环" : null;
  return { bvid, hasCurrent: Boolean(current), favorited, favoriteDisabled: !bvid, favoriteTitle: favorited ? "取消喜欢当前歌曲" : "喜欢当前歌曲",
    favoriteText: favorited ? "♥" : "♡", immersiveFavoriteText: favorited ? "♥ 已喜欢" : "♡ 喜欢",
    queuePosition: `${current ? queue.currentIndex + 1 : 0}/${queue.queue.length}`, pagesHidden,
    pagesText: pagesHidden ? "" : `P${page}/${pageCount}`, pagesLabel: pagesHidden ? "查看分P" : `查看分P，当前第 ${page} 个，共 ${pageCount} 个`,
    loopLabel, loopMode: queue.loopMode, loopActive: queue.loopMode !== "sequence", shuffle: queue.shuffle };
}

function projectPlaybackProgress(state: PlaybackDisplaySnapshot) {
  const position = state.presentation.restoredPosition ?? state.progress.position;
  const max = state.presentation.restoredPosition !== null ? state.presentation.restoredMax : state.view.progressVersion ? state.progress.duration : 100;
  return { max, value: position, progress: `${max > 0 ? position / max * 100 : 0}%`,
    styled: state.view.progressVersion > 0 || state.presentation.restoredPosition !== null,
    currentTime: formatPlaybackTime(position), duration: state.presentation.duration };
}

function renderPlaybackMediaSession(state: PlaybackDisplaySnapshot, previous: PlaybackDisplaySnapshot | null, bindings: {
  setTrack(track: PlaybackSessionTrack | null): void;
  setPlaybackState(state: "none" | "paused" | "playing"): void;
  setPosition(position: PlaybackDisplaySnapshot["position"]): void;
}): void {
  if (state.view.trackVersion && state.view.trackVersion !== previous?.view.trackVersion) bindings.setTrack(state.track);
  if (state.view.sessionVersion && state.view.sessionVersion !== previous?.view.sessionVersion) bindings.setPlaybackState(state.sessionState);
  if (state.view.positionVersion && state.view.positionVersion !== previous?.view.positionVersion) bindings.setPosition(state.position);
}
export { audioQualityOptions, compatibilityQualityHint, projectActualQuality, projectAudioQualityHint, projectAudioQualityLabel, projectPlaybackControls, projectPlaybackProgress, projectQualityMenuOptions, renderPlaybackMediaSession };
