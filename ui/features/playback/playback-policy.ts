import type { PlaybackProgressMode } from "../settings/settings-state.ts";
import { isBvId, playbackFailureMessage } from "../../shared/track-utils.ts";
import { readSettingsCollectionPrefs } from "../settings/settings-adapter.ts";
import { MAX_AUDIO_RECOVERIES } from "../../shared/controller-runtime.ts";

function readShuffleCollectionPrefs(): ReturnType<typeof readSettingsCollectionPrefs> { return readSettingsCollectionPrefs(); }

function shouldRecoverAudio(errorCode: number | undefined, isCurrent: boolean, hasPlayed: boolean, attempts: number): boolean {
  return errorCode === 2 && isCurrent && hasPlayed && attempts < MAX_AUDIO_RECOVERIES;
}

// 与 src-tauri/src/loudness.rs::lufs_to_gain 有两份公式实现，改一处必须同步。
function lufsToGain(lufs: number | null | undefined): number {
  if (lufs === null || lufs === undefined || !Number.isFinite(lufs)) {
    return 1.0;
  }
  const gainDb = Math.min(0, Math.max(-12, -14 - lufs));
  return 10 ** (gainDb / 20);
}

type Page = CommandContract.PlaybackProgressPage;
type MediaSample = { position: number; duration: number; paused: boolean };

const PLAYBACK_PROGRESS_INTERVAL_MS = 10_000;

function remembersProgress(mode: PlaybackProgressMode, duration: number, pageCount: number): boolean {
  return mode === "all" || mode === "long_or_multipart" && (duration >= 600 || pageCount > 1);
}

function progressPageMatches(left: { page?: number | null; cid?: number | null }, right: Page): boolean {
  return left.cid != null && right.cid != null ? left.cid === right.cid : left.page === right.page;
}

function progressIsComplete(position: number, duration: number): boolean {
  return duration - position < 15 || position / duration >= 0.95;
}

function createProgressRecorder(bvid: string, page: Page, next: Page | null, pageCount: number, now: number) {
  let completed = false;
  let lastPosition: number | undefined;
  let lastWrite = now;

  return {
    sample(media: MediaSample, mode: PlaybackProgressMode, time: number, trigger: "tick" | "flush" | "ended"): CommandContract.PlaybackProgressChange | null {
      const { position, duration, paused } = media;
      if (completed || !isBvId(bvid) || !remembersProgress(mode, duration, pageCount) || (trigger === "tick" && paused)) return null;
      if (trigger === "ended" || Number.isFinite(duration) && duration > 0 && Number.isFinite(position) && progressIsComplete(position, duration)) {
        completed = true;
        return { kind: "complete", bvid, page, next };
      }
      if (!Number.isFinite(position) || !Number.isFinite(duration) || position < 30 || position > duration || position === lastPosition ||
          trigger === "tick" && time - lastWrite < PLAYBACK_PROGRESS_INTERVAL_MS) return null;
      lastWrite = time;
      lastPosition = position;
      return { kind: "checkpoint", bvid, page, positionSeconds: position, durationSeconds: duration };
    },
    discardAt(position: number): void { lastPosition = position; },
    restart(): CommandContract.PlaybackProgressChange {
      lastPosition = 0;
      completed = false;
      return { kind: "restart", bvid, page };
    },
  };
}

const HIRES_AUDIO_ID = 30251;

function isHiresDecodeError(audioId: number | null | undefined, errorCode: number | undefined): boolean {
  return audioId === HIRES_AUDIO_ID && (errorCode === 3 || errorCode === 4);
}

function audioFailure(code: number | undefined): Error {
  return new Error(code === 3 ? "audio decode failed" : "audio stream request failed");
}

// 音源无法加载：可能是代理连不上上游，也可能是音源损坏或系统不支持。
function sourceUnloadable(media: Pick<HTMLMediaElement, "error">, cause: unknown): boolean {
  return media.error ? media.error.code === 4 : cause instanceof DOMException && cause.name === "NotSupportedError";
}

// 断网、连接失败或访问受限的原因，换一首歌也不会好；歌曲自身的问题返回空串。
function environmentFailure(error: unknown): string {
  const message = String(error);
  if (/rejected the cookie \(HTTP 412\)|v_voucher/.test(message)) return playbackFailureMessage(error);
  if (/HTTP 412|failed with code -(?:412|352)\b/.test(message)) return "B 站暂时限制了访问";
  // 收到了 HTTP 响应说明网络可用。
  if (message.includes("probe returned")) return "";
  return /request failed|failed to (?:request|fetch WBI keys|read (?:audio probe bytes|Bilibili playurl response body))|getaddrinfo|name resolution|failed to resolve|timed out|connection (?:refused|reset|aborted)|unreachable/i.test(message)
    ? "音频源暂时连不上" : "";
}

// 取得元数据后断网时 play() 既不成功也不拒绝，只能靠 error 结束等待。
async function playUntilError(media: Pick<HTMLMediaElement, "play" | "error" | "addEventListener" | "removeEventListener">): Promise<void> {
  let failed = () => {};
  const broken = new Promise<never>((_resolve, reject) => {
    failed = () => { if (media.error) reject(audioFailure(media.error.code)); };
  });
  media.addEventListener("error", failed);
  try {
    const playing = media.play();
    failed();
    await Promise.race([playing, broken]);
  } finally { media.removeEventListener("error", failed); }
}

export { HIRES_AUDIO_ID, audioFailure, createProgressRecorder, environmentFailure, isHiresDecodeError, lufsToGain, playUntilError, progressPageMatches, readShuffleCollectionPrefs, remembersProgress, shouldRecoverAudio, sourceUnloadable };
export type { PlaybackProgressMode };
