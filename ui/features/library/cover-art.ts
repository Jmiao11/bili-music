import { displayThumbnailUrl } from "../../shared/track-utils.ts";

const tones = ["coral", "teal", "purple", "green"] as const;
type CoverTone = "pink" | "blue" | typeof tones[number];
type CoverBucket = "thumb" | "square" | "wide" | "large" | "original";

const COVER_CACHE_MAX = 500;
const COVER_FAILURE_TTL_MS = 300_000;
const COVER_RETRY_DELAY_MS = 350;

const loadedCovers = new Set<string>();
const failedCovers = new Map<string, number>();
const inFlightRetries = new Map<string, Promise<void>>();

function playlistTone(id: string): CoverTone {
  let hash = 0;
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return tones[hash % tones.length];
}

type CoverTrack = Readonly<{ key: string; url: string; width?: number; height?: number }>;

function coverWindow<T>(items: readonly T[], start: number, read: (item: T) => CoverTrack): CoverTrack[] {
  return Array.from({ length: Math.min(items.length, 10) }, (_, offset) =>
    read(items[(Math.max(0, start) + offset) % items.length]));
}

function coverTier(side: number, ratio: number): number {
  const pixels = side * ratio;
  return pixels <= 320 ? 320 : pixels <= 480 ? 480 : 720;
}

const bucketSuffix: Record<Exclude<CoverBucket, "original">, string> = {
  thumb: "@64w_64h_1c.webp",
  square: "@320w_320h_1c.webp",
  wide: "@384w_240h_1c.webp",
  large: "@640w_400h_1c.webp",
};

function coverBucketUrl(url: string, bucket: CoverBucket): string {
  const normalized = displayThumbnailUrl(url);
  if (!normalized || bucket === "original") return normalized;
  const end = normalized.search(/[?#]/);
  const path = end < 0 ? normalized : normalized.slice(0, end);
  if (!/^https?:\/\/i\d+\.hdslb\.com\//i.test(path)) return normalized;
  return path + bucketSuffix[bucket] + (end < 0 ? "" : normalized.slice(end));
}

function coverFallbackChain(url: string, bucket: CoverBucket = "original"): string[] {
  const original = displayThumbnailUrl(url);
  if (!original) return [];
  const preferred = coverBucketUrl(original, bucket);
  return preferred && preferred !== original ? [preferred, original] : [original];
}

function isCoverLoaded(url: string): boolean {
  return Boolean(url) && loadedCovers.has(url);
}

function markCoverLoaded(url: string): void {
  if (!url) return;
  failedCovers.delete(url);
  loadedCovers.delete(url);
  loadedCovers.add(url);
  if (loadedCovers.size > COVER_CACHE_MAX) {
    const oldest = loadedCovers.values().next().value;
    if (oldest !== undefined) loadedCovers.delete(oldest);
  }
}

function isCoverFailed(url: string, now = Date.now()): boolean {
  if (!url) return false;
  const failedAt = failedCovers.get(url);
  if (failedAt === undefined) return false;
  if (now - failedAt >= COVER_FAILURE_TTL_MS) {
    failedCovers.delete(url);
    return false;
  }
  return true;
}

function markCoverFailed(url: string, now = Date.now()): void {
  if (!url) return;
  loadedCovers.delete(url);
  failedCovers.delete(url);
  failedCovers.set(url, now);
  if (failedCovers.size > COVER_CACHE_MAX) {
    const oldest = failedCovers.keys().next().value;
    if (oldest !== undefined) failedCovers.delete(oldest);
  }
}

function waitCoverRetry(url: string, delayMs = COVER_RETRY_DELAY_MS): Promise<void> {
  const existing = inFlightRetries.get(url);
  if (existing) return existing;
  const pending = new Promise<void>(resolve => {
    globalThis.setTimeout(() => {
      inFlightRetries.delete(url);
      resolve();
    }, delayMs);
  });
  inFlightRetries.set(url, pending);
  return pending;
}

function resetCoverImageCache(): void {
  loadedCovers.clear();
  failedCovers.clear();
  inFlightRetries.clear();
}

function coverCandidates(tracks: readonly CoverTrack[], tier: number, wide = false): CoverTrack[] {
  const seen = new Set<string>();
  const result: CoverTrack[] = [];
  for (const track of tracks) {
    const url = track.url.trim().replace(/^\/\//, "https://");
    if (!url) continue;
    const end = url.search(/[?#]/);
    const path = displayThumbnailUrl(end < 0 ? url : url.slice(0, end));
    const identity = path.replace(/^https?:\/\//i, "//");
    if (seen.has(identity)) continue;
    seen.add(identity);
    const size = track.width && track.height ? Math.min(tier, track.width, track.height) : tier;
    const thumbnail = /^https?:\/\/i\d+\.hdslb\.com\//i.test(path)
      ? path + `@${size}w_${wide ? Math.round(size / 1.6) : size}h_1c.webp` + (end < 0 ? "" : url.slice(end)) : url;
    result.push({ key: track.key, url: thumbnail });
  }
  return result;
}

function coverSlots(candidates: readonly CoverTrack[], failed: ReadonlySet<string>): CoverTrack[] {
  return candidates.filter(track => !failed.has(track.url)).slice(0, 3);
}

export {
  coverBucketUrl,
  coverCandidates,
  coverFallbackChain,
  coverSlots,
  coverTier,
  coverWindow,
  isCoverFailed,
  isCoverLoaded,
  markCoverFailed,
  markCoverLoaded,
  playlistTone,
  resetCoverImageCache,
  waitCoverRetry,
};
export type { CoverBucket, CoverTone, CoverTrack };
