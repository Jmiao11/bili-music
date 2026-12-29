import type { DeepReadonly } from "../../store/state-store.ts";

function normalizePlaybackVolume(value: unknown): number {
  if (value === null || value === undefined || value === "") return 1;
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(Math.max(number, 0), 1) : 1;
}

/** 较轻：在标准的结果上再降 5 dB，没有响度数据的歌也一样。与 playback/src/engine.rs 的 LoudnessMode 一致。 */
const LIGHT_GAIN = 10 ** (-5 / 20);
function initialPlaybackSettingsState() {
  return { userVolume: 1, loudnessMode: "standard" as CommandContract.LoudnessMode, normalizationGain: 1, targetVolume: 1, effectiveVolume: 1,
    view: { volumeVersion: 0, mediaVersion: 0 } };
}
type PlaybackSettingsSnapshot = DeepReadonly<ReturnType<typeof initialPlaybackSettingsState>>;
function effectivePlaybackVolume(state: PlaybackSettingsSnapshot): number {
  const { userVolume, loudnessMode, normalizationGain } = state;
  return normalizePlaybackVolume(userVolume * (loudnessMode === "off" ? 1 : loudnessMode === "light" ? normalizationGain * LIGHT_GAIN : normalizationGain));
}
function createPlaybackSettingsActions(read: () => PlaybackSettingsSnapshot, commit: (state: PlaybackSettingsSnapshot) => void) {
  return {
    setUserVolume(value: unknown, fadingGain?: number) {
      const state = read(), userVolume = normalizePlaybackVolume(value);
      const targetVolume = effectivePlaybackVolume({ ...state, userVolume });
      const effectiveVolume = fadingGain === undefined ? targetVolume : normalizePlaybackVolume(userVolume * fadingGain);
      commit({ ...state, userVolume, effectiveVolume, targetVolume,
        view: { ...state.view, volumeVersion: state.view.volumeVersion + 1, mediaVersion: state.view.mediaVersion + 1 } });
    },
    setLoudnessMode(loudnessMode: CommandContract.LoudnessMode) {
      if (read().loudnessMode !== loudnessMode) commit({ ...read(), loudnessMode });
    },
    setGain(gain: unknown) {
      const state = read(), normalizationGain = normalizePlaybackVolume(gain);
      const targetVolume = effectivePlaybackVolume({ ...state, normalizationGain });
      commit({ ...state, normalizationGain, targetVolume });
    },
    applyEffectiveVolume(volume: number) {
      const state = read();
      commit({ ...state, effectiveVolume: volume, view: { ...state.view, mediaVersion: state.view.mediaVersion + 1 } });
    },
  };
}
export { createPlaybackSettingsActions, effectivePlaybackVolume, initialPlaybackSettingsState };
export type { PlaybackSettingsSnapshot };
