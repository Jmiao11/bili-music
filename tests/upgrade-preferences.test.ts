import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlaybackSettingsActions, initialPlaybackSettingsState } from "../ui/features/playback/playback-settings-state.ts";
import type { PlaybackSettingsSnapshot } from "../ui/features/playback/playback-settings-state.ts";
import { createSettingsActions, initialSettingsState } from "../ui/features/settings/settings-state.ts";
import type { SettingsSnapshot } from "../ui/features/settings/settings-state.ts";
import { parseTrackColumnWidths } from "../ui/features/tracks/track-column-state.ts";

test("v1.1.0 local preferences restore unchanged and newer settings use defaults", () => {
  const stored: Record<string, string> = {
    theme: "image", "accent-color": "cyan", volume: "0.4", "glass-blur": "30", "background-dim": "70",
    "audio-quality": "192k", "shuffle-collection-order": "sequential", "shuffle-collection-limit": "3",
    "track-columns": '{"title":"auto","uploader":200,"pages":72,"plays":80,"duration":72}',
  };
  const read = (name: string) => stored[name] ?? null;
  let state: SettingsSnapshot = initialSettingsState();
  const writes: string[] = [];
  const actions = createSettingsActions(() => state, next => { state = next; }, {
    invoke: () => { throw Error("Restoring preferences must not call IPC"); },
    report(_level, message) { throw Error(message); },
    settings: {
      getItem: key => read(key.replace("bilibili-music.", "")),
      setItem: key => { writes.push(key); }, removeItem: key => { writes.push(key); },
      cancelCacheNotice() {}, scheduleCacheNotice() {},
    },
  });
  actions.setTheme(read("theme"), false);
  actions.setAccent(read("accent-color"), "image", false);
  actions.restoreAudioQuality();
  actions.restoreCollection(read("shuffle-collection-order"), read("shuffle-collection-limit"));
  actions.restoreLyricsPreferences();
  assert.deepEqual({
    theme: state.theme, accent: state.accentColor, blur: state.glassBlur, dim: state.backgroundDim,
    quality: state.audioQuality, collection: state.collection,
  }, { theme: "image", accent: "cyan", blur: 30, dim: 70, quality: "192k", collection: { order: "sequential", limit: 3 } });
  assert.equal("playbackProgressMode" in state, false);
  assert.deepEqual(state.lyrics, { vkeys: true, lrclib: true, autoAi: false, autoAlign: true });

  let playback: PlaybackSettingsSnapshot = initialPlaybackSettingsState();
  createPlaybackSettingsActions(() => playback, next => { playback = next; }).setUserVolume(read("volume"));
  assert.equal(playback.userVolume, 0.4);
  assert.equal(parseTrackColumnWidths(read("track-columns")).uploader, 200);
  assert.deepEqual(writes, []);

  // 选过的音质在各平台都保留，没选过的用平台默认值。
  actions.restoreAudioQuality("192k"); assert.equal(state.audioQuality, "192k");
  stored["audio-quality"] = "highest"; actions.restoreAudioQuality("192k"); assert.equal(state.audioQuality, "highest");
  delete stored["audio-quality"]; actions.restoreAudioQuality("192k"); assert.equal(state.audioQuality, "192k");
  actions.restoreAudioQuality(); assert.equal(state.audioQuality, "highest");
  assert.deepEqual(writes, []);
});
