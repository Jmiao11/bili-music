import type { ApplicationSnapshot } from "../../store/application-store.ts";
import { projectPlaybackControls } from "./playback-display-view.ts";
import type { LyricsCandidate, MergedLyricsCandidate } from "../immersive/lyrics-display-state.ts";
import { readApplicationStore } from "../../store/application-store.ts";

type PlaybackControls = ReturnType<typeof projectPlaybackControls> & { barFavorited: boolean; immersiveFavorited: boolean };
let rootPlaybackControls: PlaybackControls | null = null;
let dependencies: readonly unknown[] = [];
function projectRootPlayback(state: ApplicationSnapshot): PlaybackControls {
  const barBvid = state.playbackDisplay.renderedTrack.actionTrack?.bvid ?? "";
  const immersiveBvid = state.playbackDisplay.currentTrack.actionTrack?.bvid ?? "";
  const next = [state.playbackQueue, state.playbackSession.currentPages, state.library.favoriteBvids, barBvid, immersiveBvid];
  if (rootPlaybackControls && next.every((value, index) => value === dependencies[index])) return rootPlaybackControls;
  const projected = projectPlaybackControls(state.playbackQueue, state.playbackSession, state.library.favoriteBvids);
  rootPlaybackControls = { ...projected,
    barFavorited: state.library.favoriteBvids.has(barBvid.toLowerCase()),
    immersiveFavorited: state.library.favoriteBvids.has(immersiveBvid.toLowerCase()),
    ...(projected.pagesHidden && rootPlaybackControls ? { pagesText: rootPlaybackControls.pagesText, pagesLabel: rootPlaybackControls.pagesLabel } : {}),
    ...(projected.loopLabel === null && rootPlaybackControls ? { loopLabel: rootPlaybackControls.loopLabel, loopActive: rootPlaybackControls.loopActive, shuffle: rootPlaybackControls.shuffle } : {}),
  };
  dependencies = next;
  return rootPlaybackControls;
}

type PlaybackCallbacks = {
  toggle(): void; toggleImmersive(): void; previous(): void; next(): void;
  previousImmersive(): void; nextImmersive(): void; loop(): void; shuffle(checked: boolean): void;
  seekStart(): void; preview(value: string): void; seek(value: string): void; cancelSeek(event: PointerEvent): void; volume(value: string): void;
  favorite(track: CommandContract.TrackSnapshotInput | null): void; addPlaylist(track: CommandContract.TrackSnapshotInput | null): void; addPlaylistImmersive(track: CommandContract.TrackSnapshotInput | null): void; openVideo(bvid: string): void;
  undo(): void; frozenClose(): void; frozenSettings(): void; pages(): void; skip(): void; openImmersive(): void; closeImmersive(): void;
  qualityToggle(): void; qualityKeydown(event: KeyboardEvent): void; qualityChoose(quality: CommandContract.AudioQuality): void; qualityClose(): void;
  immersiveSettled(): void; immersiveBackdrop(event: MouseEvent): void;
  bindLyrics(candidate: LyricsCandidate): void; rejectLyrics(): void; bindManualLyrics(candidate: LyricsCandidate): void; retryLyricsAi(): void;
  seekLyricLine(index: number): void;
  adjustLyricsOffset(deltaMs: number): void;
  resetLyricsOffset(): void;
  chooseLyricsSource(value: string): void;
  recalibrateLyrics(restore: boolean): void;
  lyricsSurface(visible: boolean, lyricsTab: boolean): void;
  toggleLyricsCalibration(): void;
  toggleLyricsTapCalibrate(): void;
  toggleLyricsWordSync(): void;
  chooseLyricsTranslation(value: string): void;
  openLyricsMatchPanel(focusSearch?: boolean): void;
  closeLyricsMatchPanel(): void;
  previewLyricsCandidate(candidate: MergedLyricsCandidate): void;
  closeLyricsPreview(): void;
  confirmLyricsPreview(): void;
  notifyLyricsUserScroll(): void;
  resumeLyricsAutoScroll(): void;
  retryLyrics(): void;
  rematchLyrics(): void;
};

// The root mounts before controllers evaluate; forwarding keeps its callbacks stable.
const playbackHandlers: Partial<PlaybackCallbacks> = {};
const playbackCallbacks = Object.freeze<PlaybackCallbacks>({
  toggle: () => playbackHandlers.toggle?.(), toggleImmersive: () => playbackHandlers.toggleImmersive?.(),
  previous: () => playbackHandlers.previous?.(), next: () => playbackHandlers.next?.(),
  previousImmersive: () => playbackHandlers.previousImmersive?.(), nextImmersive: () => playbackHandlers.nextImmersive?.(),
  loop: () => playbackHandlers.loop?.(), shuffle: checked => playbackHandlers.shuffle?.(checked),
  seekStart: () => playbackHandlers.seekStart?.(), preview: value => playbackHandlers.preview?.(value),
  seek: value => playbackHandlers.seek?.(value), cancelSeek: event => playbackHandlers.cancelSeek?.(event), volume: value => playbackHandlers.volume?.(value),
  favorite: track => playbackHandlers.favorite?.(track), addPlaylist: track => playbackHandlers.addPlaylist?.(track),
  addPlaylistImmersive: track => playbackHandlers.addPlaylistImmersive?.(track), openVideo: bvid => playbackHandlers.openVideo?.(bvid),
  undo: () => playbackHandlers.undo?.(),
  frozenClose: () => playbackHandlers.frozenClose?.(), frozenSettings: () => playbackHandlers.frozenSettings?.(),
  pages: () => playbackHandlers.pages?.(), skip: () => playbackHandlers.skip?.(),
  qualityToggle: toggleAudioQualityMenu, qualityKeydown: audioQualityButtonKeydown, qualityChoose: chooseAudioQuality, qualityClose: closeAudioQualityMenu,
  openImmersive: () => playbackHandlers.openImmersive?.(), closeImmersive: () => playbackHandlers.closeImmersive?.(),
  immersiveSettled: () => playbackHandlers.immersiveSettled?.(), immersiveBackdrop: event => playbackHandlers.immersiveBackdrop?.(event),
  bindLyrics: candidate => playbackHandlers.bindLyrics?.(candidate), rejectLyrics: () => playbackHandlers.rejectLyrics?.(),
  bindManualLyrics: candidate => playbackHandlers.bindManualLyrics?.(candidate),
  retryLyricsAi: () => playbackHandlers.retryLyricsAi?.(),
  seekLyricLine: index => playbackHandlers.seekLyricLine?.(index),
  adjustLyricsOffset: deltaMs => playbackHandlers.adjustLyricsOffset?.(deltaMs),
  resetLyricsOffset: () => playbackHandlers.resetLyricsOffset?.(),
  chooseLyricsSource: value => playbackHandlers.chooseLyricsSource?.(value),
  recalibrateLyrics: restore => playbackHandlers.recalibrateLyrics?.(restore),
  lyricsSurface: (visible, tab) => playbackHandlers.lyricsSurface?.(visible, tab),
  toggleLyricsCalibration: () => playbackHandlers.toggleLyricsCalibration?.(),
  toggleLyricsTapCalibrate: () => playbackHandlers.toggleLyricsTapCalibrate?.(),
  toggleLyricsWordSync: () => playbackHandlers.toggleLyricsWordSync?.(),
  chooseLyricsTranslation: value => playbackHandlers.chooseLyricsTranslation?.(value),
  openLyricsMatchPanel: focusSearch => playbackHandlers.openLyricsMatchPanel?.(focusSearch),
  closeLyricsMatchPanel: () => playbackHandlers.closeLyricsMatchPanel?.(),
  previewLyricsCandidate: candidate => playbackHandlers.previewLyricsCandidate?.(candidate),
  closeLyricsPreview: () => playbackHandlers.closeLyricsPreview?.(),
  confirmLyricsPreview: () => playbackHandlers.confirmLyricsPreview?.(),
  notifyLyricsUserScroll: () => playbackHandlers.notifyLyricsUserScroll?.(),
  resumeLyricsAutoScroll: () => playbackHandlers.resumeLyricsAutoScroll?.(),
  retryLyrics: () => playbackHandlers.retryLyrics?.(),
  rematchLyrics: () => playbackHandlers.rematchLyrics?.(),
});
function installPlaybackCallbacks(callbacks: Partial<PlaybackCallbacks>): void { Object.assign(playbackHandlers, callbacks); }

export { installPlaybackCallbacks, playbackCallbacks, projectRootPlayback };
export type { PlaybackCallbacks, PlaybackControls };

function closeAudioQualityMenu(): void {
  readApplicationStore().actions.playbackDisplay.setAudioQualityMenu(false);
}
function toggleAudioQualityMenu(): void {
  const store = readApplicationStore(), display = store.getState().playbackDisplay;
  store.actions.playbackDisplay.setAudioQualityMenu(!display.audioQualityMenu && display.currentTrack.hasCurrent);
}
function audioQualityButtonKeydown(event: KeyboardEvent): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault(); toggleAudioQualityMenu();
}
function chooseAudioQuality(quality: CommandContract.AudioQuality): void {
  playbackHandlers.qualityChoose?.(quality);
  closeAudioQualityMenu();
}
