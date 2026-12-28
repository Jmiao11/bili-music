import { playbackFailureMessage } from "../../shared/track-utils.ts";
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

// 分 P 可能重新排序，只有旧快照缺 CID 时才按页码找。
function progressPageMatches(saved: { page?: number | null; cid?: number | null }, candidate: Pick<CommandContract.VideoPage, "page" | "cid">): boolean {
  return saved.cid != null ? saved.cid === candidate.cid : saved.page === candidate.page;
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
  if (/HTTP 412|failed with code -(?:412|352)\b|failed with code -403: 受限/.test(message)) return "B 站暂时限制了访问";
  // CDN 业务响应沿用歌曲级失败，接口异常保留断点。
  if (message.includes("probe returned")) return "";
  if (message.includes("HTTP 429")) return "B 站暂时限制了访问";
  if (/Bilibili (?:view|playurl) returned HTTP 5\d\d|invalid (?:Bilibili (?:view|playurl)|WBI key) response|rejected the refreshed WBI signature|WBI key response has no data/.test(message)) return "音频源暂时连不上";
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

export { HIRES_AUDIO_ID, audioFailure, environmentFailure, isHiresDecodeError, lufsToGain, playUntilError, progressPageMatches, readShuffleCollectionPrefs, shouldRecoverAudio, sourceUnloadable };
