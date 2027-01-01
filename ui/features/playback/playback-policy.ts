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

/** 高规格音轨：只有登录后才拿得到，设备也不一定能解码。 */
type PremiumKind = "hires" | "dolby";
const premiumNames: Record<PremiumKind, string> = { hires: " Hi-Res ", dolby: "杜比" };

function premiumKind(audioId: number | null | undefined): PremiumKind | null {
  return audioId === 30251 ? "hires" : audioId === 30250 || audioId === 30255 ? "dolby" : null;
}

function isPremiumDecodeError(audioId: number | null | undefined, errorCode: number | undefined): boolean {
  return premiumKind(audioId) !== null && (errorCode === 3 || errorCode === 4);
}

const PREMIUM_FAILURE_LIMIT = 3, PREMIUM_REST_MS = 10 * 60_000;

/**
 * 坏的只是这一首就只避开这一首，连续几首都解不开才先停用这一类。
 * 停用 10 分钟后自动再试一首，还不行就翻倍，最多歇 16 倍。安卓的同一规则在 playback/src/engine.rs。
 */
function createPremiumGuard(now: () => number = () => performance.now()) {
  const failed = new Set<string>();
  const streak: Record<PremiumKind, number> = { hires: 0, dolby: 0 }, failedAt: Record<PremiumKind, number> = { hires: 0, dolby: 0 };
  const id = (kind: PremiumKind, track: string) => `${kind}:${track}`;
  const resting = (kind: PremiumKind) => {
    const over = streak[kind] - PREMIUM_FAILURE_LIMIT;
    return over >= 0 && now() - failedAt[kind] < PREMIUM_REST_MS * 2 ** Math.min(over, 4);
  };
  return {
    allows: (kind: PremiumKind, track: string) => !resting(kind) && !failed.has(id(kind, track)),
    /** 返回是否先停用这一类。 */
    fail(kind: PremiumKind, track: string): boolean {
      if (!failed.has(id(kind, track))) { failed.add(id(kind, track)); ++streak[kind]; failedAt[kind] = now(); }
      return streak[kind] >= PREMIUM_FAILURE_LIMIT;
    },
    /** 误判时撤回，比如其实是断网。 */
    undo(kind: PremiumKind, track: string): void {
      if (failed.delete(id(kind, track)) && streak[kind] > 0) --streak[kind];
    },
    /** 稳定播放过，说明系统没问题。 */
    works(kind: PremiumKind): void { streak[kind] = 0; },
    /** 用户主动选这一档时重新试。 */
    retry(kind: PremiumKind, track: string): void { streak[kind] = 0; failed.delete(id(kind, track)); },
  };
}

/** 这一档会优先选哪些高规格音轨。 */
function preferredPremium(quality: CommandContract.AudioQuality): readonly PremiumKind[] {
  return quality === "highest" ? ["hires", "dolby"] : quality === "hires" || quality === "dolby" ? [quality] : [];
}

function premiumFailureNotice(kind: PremiumKind, unsupported: boolean): string {
  return unsupported ? `连续几首${premiumNames[kind]}音轨都无法播放，已先改用其他音质` : `这首歌的${premiumNames[kind]}音轨无法播放，已改用其他音质`;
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

export { audioFailure, createPremiumGuard, environmentFailure, isPremiumDecodeError, lufsToGain, playUntilError, preferredPremium, premiumFailureNotice, premiumKind, premiumNames, progressPageMatches, readShuffleCollectionPrefs, shouldRecoverAudio, sourceUnloadable };
export type { PremiumKind };
