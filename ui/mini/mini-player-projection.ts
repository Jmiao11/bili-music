import { accentChannels } from "../features/settings/settings-state.ts";
import type { createApplicationStore } from "../store/app-state.ts";
import { activeQueueTrack } from "../features/playback/playback-queue-state.ts";
import { playingIdentity } from "../shared/track-utils.ts";

function selectMiniPlayerSnapshot(state: ReturnType<ReturnType<typeof createApplicationStore>["getState"]>, dynamicColors?: readonly string[], imageScheme: "light"|"dark" = "dark", dynamicArtwork: DynamicArtwork | null = null) {
  const current = activeQueueTrack(state.playbackQueue);
  const accent = accentChannels(state.settings.accentColor, state.settings.view.accent ? state.settings.view.accent.theme : state.settings.theme);
  const track = state.playbackDisplay.renderedTrack;
  const { title, artist } = playingIdentity(track, state.playbackSession.currentPages.length > 1, state.lyricsDisplay.resolvedTrack);
  const favoriteBvid = track.actionTrack?.bvid;
  return {
    title: title || "尚未播放", uploader: artist || "—", thumbnailUrl: track.thumbnailUrl || "",
    hasCurrent: Boolean(current?.bvid), canPrevious: true, canNext: true,
    isPlaying: state.playbackDisplay.buttonPlaying,
    isFavorited: Boolean(favoriteBvid && state.library.favoriteBvids.has(favoriteBvid.toLowerCase())),
    ...(favoriteBvid ? { favoriteBvid } : {}),
    ...(state.settings.theme === "image" ? { imageScheme, backgroundPath: state.settings.background?.path ?? null, backgroundDim: state.settings.backgroundDim, backgroundVersion: state.settings.view.backgroundVersion } : {}),
    ...(state.settings.theme === "dynamic" && dynamicColors ? { dynamicColors, ...(dynamicArtwork ? { dynamicArtwork } : {}) } : {}),
    theme: state.settings.theme || "dark", accent: { r: accent[0], g: accent[1], b: accent[2] },
  };
}
function selectMiniPlayerMessages(state: ReturnType<ReturnType<typeof createApplicationStore>["getState"]>) {
  const { status, notice } = state.playbackMessages;
  // 撤销只能在主窗点，小窗不用显示。
  return { status, notice: notice.action === "undo" ? "" : notice.text };
}
export { selectMiniPlayerMessages, selectMiniPlayerSnapshot };
