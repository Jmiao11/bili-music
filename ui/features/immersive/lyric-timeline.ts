import { displaySongTitle, normalizeDisplayTitle, normalizeMatchKey, stripMvLabel, trimEdgeMarkers } from "../../shared/track-utils.ts";
import { lyricDisplayTime, normalizeTimeScale } from "./lyric-clock.ts";

export type LyricSourceKind = "vkeys" | "lrclib" | "import" | "unknown";
export type MergedLyricsCandidate = {
  songId: string; songIds: string[]; name: string; rawName: string; singer: string; duration: number;
  versionTags: string[]; sources: LyricSourceKind[]; sourceLabels: string[]; metadata: string;
};
export type TimedWordRange = { start: number; end: number; text: string };

function detectLyricSource(songId: string, explicitSource?: string | null): LyricSourceKind {
  const source = explicitSource?.trim().toLowerCase();
  if (source === "lrclib" || /^lrclib-/i.test(songId.trim())) return "lrclib";
  if (source === "import") return "import";
  return source === "vkeys" || songId.trim() ? "vkeys" : "unknown";
}

function lyricSourceLabel(source: LyricSourceKind): string {
  return { vkeys: "vkeys", lrclib: "LRCLIB", import: "导入", unknown: "" }[source];
}

const versions: [RegExp, string][] = [
  [/live|现场/iu, "Live"], [/ai\s*cover|ai翻唱/iu, "AI Cover"], [/翻唱|cover/iu, "翻唱"],
  [/remix|混音/iu, "Remix"], [/伴奏|instrumental/iu, "伴奏"], [/acoustic|木吉他/iu, "Acoustic"],
  [/dj/iu, "DJ"], [/纯音乐/u, "纯音乐"], [/钢琴版/u, "钢琴版"], [/吉他版/u, "吉他版"],
  [/变速/u, "变速"], [/nightcore/iu, "Nightcore"], [/slowed|慢速/iu, "Slowed"], [/sped\s*up|加速/iu, "加速"],
];
const versionPattern = new RegExp(
  "(?<![\\p{L}\\p{N}])(" + versions.map(([pattern]) => pattern.source).join("|") + ")(?:版)?(?![\\p{L}\\p{N}])", "giu",
);

function extractCandidateDisplay(rawName: string) {
  const title = stripMvLabel(rawName).trim();
  const tags = new Set<string>();
  const stripped = title.replace(versionPattern, (_, token: string) => {
    const version = versions.find(([pattern]) => pattern.test(token));
    if (version) tags.add(version[1]);
    return " ";
  });
  const cleanName = stripped.replace(/[\[【(（]\s*[\]】)）]/gu, " ")
    .replace(/^[\s\-–—|｜·]+|[\s\-–—|｜·]+$/gu, "").replace(/\s+/gu, " ");
  return { cleanName: cleanName || title, versionTags: [...tags] };
}

function formatCandidateDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

type Candidate = { songId: string; name: string; singer: string; duration: number };

function mergeLyricsCandidates(items: readonly Candidate[]): MergedLyricsCandidate[] {
  const groups: { key: string; members: Candidate[]; result: MergedLyricsCandidate }[] = [];
  for (const item of items) {
    const { cleanName, versionTags } = extractCandidateDisplay(item.name);
    const key = [cleanName, item.singer, ...[...versionTags].sort()].map(value =>
      value.normalize("NFKC").toLowerCase().replace(/\s+/gu, "")
    ).join("\0");
    const source = detectLyricSource(item.songId);
    const group = groups.find(entry => entry.key === key && entry.members.every(other =>
      item.duration && other.duration ? Math.abs(item.duration - other.duration) <= 3
        : item.songId === other.songId || source !== detectLyricSource(other.songId)
    ));
    if (!group) {
      groups.push({ key, members: [item], result: {
        ...item, name: cleanName, rawName: item.name, versionTags, songIds: [item.songId],
        sources: [source], sourceLabels: [], metadata: "",
      } });
      continue;
    }
    group.members.push(item);
    const result = group.result;
    if (!result.songIds.includes(item.songId)) result.songIds.push(item.songId);
    if (!result.sources.includes(source)) result.sources.push(source);
    if (!result.duration) result.duration = item.duration;
  }
  return groups.map(({ result }) => {
    result.sourceLabels = result.sources.map(lyricSourceLabel).filter(Boolean);
    result.metadata = [result.singer, formatCandidateDuration(result.duration), ...result.sourceLabels].filter(Boolean).join(" · ");
    return result;
  });
}

type MatchOutcome = {
  status?: string; song_id?: string; song_name?: string; singer?: string; offset_ms?: number; offsetMs?: number;
  lyrics?: (CommandContract.Lyrics & { has_lyric?: boolean }) | null; matchInfo?: CommandContract.LyricMatchInfo | null;
};

function resolveEffectiveMatchInfo(outcome: MatchOutcome | null | undefined, fallbackOffsetMs = 0): CommandContract.LyricMatchInfo {
  const info = outcome?.matchInfo;
  const lines = outcome?.lyrics?.lines ?? [];
  const source = detectLyricSource(outcome?.song_id ?? "");
  const offset = outcome?.offsetMs ?? outcome?.offset_ms ?? fallbackOffsetMs;
  return {
    identity: info?.identity ?? { state: "unknown" },
    recording: info?.recording ?? "unknown",
    sync: info?.sync ?? (lines.some(line => line.words?.length) ? "word" : lines.length ? "line"
      : outcome?.lyrics?.plainText?.trim() || outcome?.status === "plain" ? "plain" : "unknown"),
    timeScale: normalizeTimeScale(info?.timeScale),
    timelineSource: info?.timelineSource,
    originalTiming: info?.originalTiming,
    userCalibrated: info?.timelineSource ? info.timelineSource === "manual" : Boolean(info?.userCalibrated || (Number.isFinite(offset) && offset !== 0)),
    versionTags: info?.versionTags ?? [],
    source: info?.source !== undefined ? info.source : source === "unknown" ? null : source,
    evidence: info?.evidence ?? [],
  };
}

function isWordSyncReliable(lines: readonly CommandContract.LyricLine[], matchInfo: CommandContract.LyricMatchInfo | null, userCalibrated: boolean): boolean {
  if (!lines.some(line => line.words?.length)) return false;
  if (matchInfo?.recording !== "originalSong" || userCalibrated) return true;
  const scale = normalizeTimeScale(matchInfo.timeScale);
  return scale >= 0.99 && scale <= 1.01 && !matchInfo.versionTags.some(tag =>
    ["live", "cover", "aiCover", "speedChanged"].includes(tag));
}

function activeLineIndexAt(lines: readonly CommandContract.LyricLine[], audioTime: number, timeScale = 1, offsetMs = 0): number {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (lyricDisplayTime(lines[middle].time, timeScale, offsetMs) <= audioTime) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function buildLineWordRanges(lines: readonly CommandContract.LyricLine[], lineIndex: number, timeScale = 1, offsetMs = 0): TimedWordRange[] {
  const words = lines[lineIndex]?.words ?? [];
  const nextLine = lines[lineIndex + 1];
  const display = (raw: number) => lyricDisplayTime(raw, timeScale, offsetMs);
  return words.map(({ time, text }, index) => {
    const start = display(time);
    const nextWord = words[index + 1];
    if (nextWord) return { start, end: Math.max(start + 0.06, display(nextWord.time)), text };
    const chars = [...text.replace(/\s/gu, "")].length;
    const estimated = Math.min(1.8, Math.max(0.38, chars * 0.34));
    const end = Math.min(start + estimated, nextLine ? display(nextLine.time) : Infinity);
    return { start, end: Math.max(start, end), text };
  });
}

function computeWordProgress(ranges: readonly TimedWordRange[], audioTime: number): number[] {
  return ranges.map(({ start, end }) => audioTime <= start ? 0 : audioTime >= end ? 1 : (audioTime - start) / (end - start));
}

function splitPlainLyrics(plainText: string | null | undefined): string[] {
  const text = plainText?.trim();
  return text ? text.split(/\r\n?|\n/u).map(line => line.trim()) : [];
}

function formatLyricsSearchKeyword(song: string, artist = ""): string {
  // “晴天 - 周杰伦”整体保留时，搜索词仍只用空格分隔。
  const cleanSong = trimEdgeMarkers(displaySongTitle(normalizeDisplayTitle(song))).replace(/\s+[-–—|｜]\s+/g, " ");
  const cleanArtist = trimEdgeMarkers(normalizeDisplayTitle(artist));
  if (!cleanSong) return cleanArtist;
  if (!cleanArtist) return cleanSong;
  if (normalizeMatchKey(cleanSong).includes(normalizeMatchKey(cleanArtist))) return cleanSong;
  return `${cleanSong} ${cleanArtist}`;
}

export { detectLyricSource, lyricSourceLabel, extractCandidateDisplay, formatCandidateDuration, mergeLyricsCandidates, resolveEffectiveMatchInfo, isWordSyncReliable, activeLineIndexAt, buildLineWordRanges, computeWordProgress, splitPlainLyrics, formatLyricsSearchKeyword };
