function normalizeTimeScale(timeScale?: number | null): number {
  return timeScale && timeScale > 0 && Number.isFinite(timeScale) ? timeScale : 1;
}

function lyricDisplayTime(rawTime: number, timeScale = 1, offsetMs = 0): number {
  return rawTime * normalizeTimeScale(timeScale) + offsetMs / 1000;
}

function lyricRawTimeAt(audioTime: number, timeScale = 1, offsetMs = 0): number {
  return (audioTime - offsetMs / 1000) / normalizeTimeScale(timeScale);
}

function seekTimeForLyricLine(rawLineTime: number, timeScale = 1, offsetMs = 0, duration?: number): number {
  const time = Math.max(0, lyricDisplayTime(rawLineTime, timeScale, offsetMs));
  return duration && duration > 0 && Number.isFinite(duration) ? Math.min(time, duration) : time;
}

function calibrationOffsetMsForLine(audioTime: number, rawLineTime: number, timeScale = 1, minMs = -30000, maxMs = 30000) {
  const raw = Math.round((audioTime - rawLineTime * normalizeTimeScale(timeScale)) * 1000);
  const offsetMs = Math.max(minMs, Math.min(raw, maxMs));
  return { offsetMs, clamped: raw !== offsetMs };
}

function createLyricClock() {
  let anchorAudioTime = 0;
  let anchorNowMs = 0;
  let playing = false;
  let playbackRate = 1;
  let lastReportedTime = 0;

  function now(nowMs: number): number {
    // 播放中约每 0.25 秒有一次 timeupdate；超过 1 秒没有新采样说明在缓冲，不再往前推。
    const elapsed = playing ? Math.min(((Number.isFinite(nowMs) ? nowMs : 0) - anchorNowMs) / 1000, 1) : 0;
    return Math.max(0, anchorAudioTime + elapsed * playbackRate);
  }

  function sync(sample: { audioTime: number; playing: boolean; playbackRate?: number; nowMs: number; force?: boolean }): number {
    const audioTime = Number.isFinite(sample.audioTime) ? Math.max(0, sample.audioTime) : 0;
    const nowMs = Number.isFinite(sample.nowMs) ? sample.nowMs : 0;
    const predicted = now(nowMs);
    const error = audioTime - predicted;
    const hard = sample.force || !playing || !sample.playing || audioTime < lastReportedTime || Math.abs(error) > 0.12;
    const correction = Math.abs(error) < 0.015 ? 0 : error * 0.35;
    anchorAudioTime = hard ? audioTime : Math.max(anchorAudioTime, predicted + correction);
    anchorNowMs = nowMs;
    lastReportedTime = audioTime;
    playbackRate = normalizeTimeScale(sample.playbackRate);
    playing = sample.playing;
    return anchorAudioTime;
  }

  return { now, sync, reset() { sync({ audioTime: 0, playing: false, nowMs: 0 }); } };
}

export { normalizeTimeScale, lyricDisplayTime, lyricRawTimeAt, seekTimeForLyricLine, calibrationOffsetMsForLine, createLyricClock };
