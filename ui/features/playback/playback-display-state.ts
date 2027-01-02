import type { DeepReadonly } from "../../store/state-store.ts";
import { snapshotForLibrary } from "../../shared/track-utils.ts";

type PlaybackMediaObservation = { currentTime: number; duration: number; paused: boolean; ended: boolean; playbackRate: number };
type PlaybackSessionTrack = { hasCurrent: boolean; title: string; uploader: string; thumbnailUrl: string };
function initialPlaybackDisplayState() {
  const audioQuality: Pick<CommandContract.AudioResponse, "audioId" | "availableAudioIds" | "isFallback" | "measuredLufs" | "audioBitrates"> & { preference: CommandContract.AudioQuality } =
    { preference: "highest", audioId: null, isFallback: false, availableAudioIds: [] };
  return { currentTime: 0, duration: NaN, paused: true, ended: false, playbackRate: 1, isPlaying: false, buttonPlaying: false, isSeeking: false,
    waitingForNetwork: false,
    audioQuality, audioQualityMenu: false, renderedTrack: { title: "尚未播放", uploader: "—", thumbnailUrl: "", videoTitle: "", actionTrack: null as CommandContract.TrackSnapshotInput | null },
    currentTrack: { bvid: "", title: "尚未播放", uploader: "—", thumbnailUrl: "", durationSeconds: 0, hasCurrent: false, actionTrack: null as CommandContract.TrackSnapshotInput | null },
    progress: { position: 0, duration: 0 }, track: null as PlaybackSessionTrack | null,
    presentation: { duration: "0:00", restoredPosition: null as number | null, restoredMax: 0,
      immersiveHidden: true, immersiveOpen: false, thumbnailSet: false },
    sessionState: "none" as "none" | "paused" | "playing",
    position: null as { duration: number; playbackRate: number; position: number } | null,
    view: { progressVersion: 0, buttonVersion: 0, trackVersion: 0, sessionVersion: 0, positionVersion: 0 } };
}
type PlaybackDisplaySnapshot = DeepReadonly<ReturnType<typeof initialPlaybackDisplayState>>;
function createPlaybackDisplayActions(read: () => PlaybackDisplaySnapshot, commit: (state: PlaybackDisplaySnapshot) => void) {
  const observed = (media: PlaybackMediaObservation) => ({ ...read(), ...media, isPlaying: !media.paused && !media.ended });
  return {
    setAudioQuality(audioQuality: Omit<PlaybackDisplaySnapshot["audioQuality"], "availableAudioIds"> & { availableAudioIds?: readonly number[] }) {
      commit({ ...read(), audioQuality: { ...audioQuality, availableAudioIds: [...(audioQuality.availableAudioIds ?? [])] } });
    },
    setAudioQualityMenu(audioQualityMenu: boolean) { commit({ ...read(), audioQualityMenu }); },
    setTrackDuration(durationText: string) {
      const state = read(); commit({ ...state, presentation: { ...state.presentation, duration: durationText } });
    },
    restoreProgress(position: number, max: number, durationText: string) {
      const state = read(); commit({ ...state, presentation: { ...state.presentation, duration: durationText, restoredPosition: position, restoredMax: max } });
    },
    clearRestoredProgress() {
      const state = read();
      if (state.presentation.restoredPosition === null) return;
      commit({ ...state, progress: { position: 0, duration: 0 },
        presentation: { ...state.presentation, duration: "0:00", restoredPosition: null, restoredMax: 0 },
        view: { ...state.view, progressVersion: state.view.progressVersion + 1 } });
    },
    showImmersive(open = false) {
      const state = read(); commit({ ...state, presentation: { ...state.presentation, immersiveHidden: false, immersiveOpen: open || state.presentation.immersiveOpen } });
    },
    setImmersiveOpen(immersiveOpen: boolean) {
      const state = read(); commit({ ...state, presentation: { ...state.presentation, immersiveOpen } });
    },
    hideImmersive() {
      const state = read(); commit({ ...state, presentation: { ...state.presentation, immersiveHidden: true } });
    },
    clearRenderedPlayback() {
      const state = read(), blank = initialPlaybackDisplayState();
      commit({ ...blank,
        audioQuality: { ...blank.audioQuality, preference: state.audioQuality.preference },
        presentation: { ...blank.presentation, immersiveHidden: state.presentation.immersiveHidden, immersiveOpen: state.presentation.immersiveOpen },
        view: { ...state.view, progressVersion: state.view.progressVersion + 1, buttonVersion: state.view.buttonVersion + 1,
          trackVersion: state.view.trackVersion + 1, sessionVersion: state.view.sessionVersion + 1,
          positionVersion: state.view.positionVersion + Number(state.position !== null) },
      });
    },
    setRenderedTrack(track: { title: string; uploader: string; thumbnailUrl: string; videoTitle?: string; actionTrack?: CommandContract.TrackSnapshotInput | null }) {
      const state = read();
      commit({ ...state, presentation: { ...state.presentation, thumbnailSet: true }, renderedTrack: {
        title: track.title, uploader: track.uploader, thumbnailUrl: track.thumbnailUrl, videoTitle: track.videoTitle ?? "",
        actionTrack: track.actionTrack ? snapshotForLibrary(track.actionTrack) : null,
      } });
    },
    setCurrentTrack(track: Partial<Omit<PlaybackDisplaySnapshot["currentTrack"], "actionTrack">>, activeTrack?: CommandContract.TrackSnapshotInput) {
      const before = read(), next = { ...before.currentTrack, ...track };
      const target = activeTrack?.bvid === next.bvid ? activeTrack : next;
      commit({ ...before, currentTrack: {
        bvid: next.bvid, title: next.title, uploader: next.uploader, thumbnailUrl: next.thumbnailUrl,
        durationSeconds: next.durationSeconds, hasCurrent: next.hasCurrent,
        actionTrack: next.bvid ? snapshotForLibrary(target) : null,
      } });
    },
    observeMedia(media: PlaybackMediaObservation) { commit(observed(media)); },
    setSeeking(isSeeking: boolean) { commit({ ...read(), isSeeking }); },
    observeProgress(media: PlaybackMediaObservation, value?: number | string) {
      const state = observed(media), mediaDuration = Number.isFinite(media.duration) ? media.duration : 0;
      // 还没有音源时一直停在上次的位置，拖动或换源清零都不算数。
      if (!mediaDuration && state.presentation.restoredPosition !== null) return commit(state);
      const position = Math.min(Math.max(Number(value ?? media.currentTime) || 0, 0), mediaDuration || 0);
      commit({ ...state, progress: { position, duration: mediaDuration },
        presentation: { ...state.presentation, duration: formatPlaybackTime(mediaDuration), restoredPosition: null },
        view: { ...state.view, progressVersion: state.view.progressVersion + 1 } });
    },
    observePlaying(media: PlaybackMediaObservation) {
      const state = observed(media);
      commit({ ...state, buttonPlaying: state.waitingForNetwork || state.isPlaying, view: { ...state.view, buttonVersion: state.view.buttonVersion + 1 } });
    },
    setWaitingForNetwork(waitingForNetwork: boolean) {
      const state = read();
      if (state.waitingForNetwork === waitingForNetwork) return;
      commit({ ...state, waitingForNetwork, buttonPlaying: waitingForNetwork || state.isPlaying,
        view: { ...state.view, buttonVersion: state.view.buttonVersion + 1 } });
    },
    setTrack(track: PlaybackSessionTrack | null | undefined) {
      const state = read();
      commit({ ...state, track: track?.hasCurrent ? { hasCurrent: track.hasCurrent, title: track.title, uploader: track.uploader, thumbnailUrl: track.thumbnailUrl } : null,
        view: { ...state.view, trackVersion: state.view.trackVersion + 1 } });
    },
    setSessionState(sessionState: "none" | "paused" | "playing") {
      const state = read();
      const clearPosition = sessionState === "none" && state.position !== null;
      commit({ ...state, sessionState, position: clearPosition ? null : state.position,
        view: { ...state.view, sessionVersion: state.view.sessionVersion + 1, positionVersion: state.view.positionVersion + Number(clearPosition) } });
    },
    observePosition(media: PlaybackMediaObservation) {
      const state = observed(media);
      if (!Number.isFinite(media.duration) || media.duration <= 0) { commit(state); return; }
      const position = { duration: media.duration, playbackRate: Number.isFinite(media.playbackRate) && media.playbackRate > 0 ? media.playbackRate : 1,
        position: Math.min(Math.max(media.currentTime, 0), media.duration) };
      commit({ ...state, position, view: { ...state.view, positionVersion: state.view.positionVersion + 1 } });
    },
  };
}
function formatPlaybackTime(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  const hours = Math.floor(safe / 3600), minutes = Math.floor((safe % 3600) / 60), seconds = safe % 60;
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : `${minutes}:${String(seconds).padStart(2, "0")}`;
}
export { createPlaybackDisplayActions, formatPlaybackTime, initialPlaybackDisplayState };
export type { PlaybackDisplaySnapshot, PlaybackMediaObservation, PlaybackSessionTrack };
