import { displaySongTitle, normalizeDisplayTitle } from "../../shared/track-utils.ts";
import { lyricDisplayTime, normalizeTimeScale } from "./lyric-clock.ts";

export type LyricSourceKind = "vkeys" | "lrclib" | "import" | "unknown";
export type MergedLyricsCandidate = {
  songId: string; songIds: string[]; name: string; rawName: string; singer: string; duration: number;
  versionTags: string[]; sources: LyricSourceKind[]; sourceLabels: string[]; metadata: string;
};
export type TimedWordRange = { start: number; end: number; text: string };
export type LocalTrackIdentityInput = {
  title: string;
  uploader?: string;
  musicMetadata?: { readonly title?: string; readonly artist?: string } | null;
  isMultiPage?: boolean;
};
export type LocalTrackIdentity = {
  title: string;
  artist: string;
  source: "metadata" | "parsed" | "raw";
};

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
  const title = displaySongTitle(rawName).trim();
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

const EDGE_MARKERS_RE = /^[\s\-—–|｜丨/／:：·•~～]+|[\s\-—–|｜丨/／:：·•~～]+$/gu;
const LEADING_SEQ_RE = /^\d{1,3}\s*[.、．]\s*/u;
const BRACKET_BLOCK_RE = /【[^【】]*】|\[[^\[\]]*\]|『[^『』]*』|「[^「」]*」|（[^（）]*）|\([^()]*\)/gu;
const NOISE_ATOM_RE = /^(?:4k|8k|1080p|60fps|120fps|hdr|hi-?res|flac|mp3|320k|dts|dolby|atmos|5\.1(?:声道)?|声道|环绕|全景声|杜比|无损(?:音质)?|高音质|音质|画质|臻品(?:母带)?|母带|立体声|人声|超清|高清|蓝光|修复版?|官方|official|mv版?|video|audio|music|lyrics?|动态歌词|滚动歌词|歌词版?|歌词|中字|中文字幕|中英(?:字幕)?|中日(?:字幕)?|双语(?:字幕)?|字幕|纯享版?|完整版?|试听|试音|音频|音频可视化|可视化|纯音乐|bgm|单曲|精选|现场版|动态鼓谱|空耳教学|20\d{2}|19\d{2})$/iu;
const STRONG_NOISE_RE = /(?:dts|dolby|atmos|hi-?res|无损|高音质|动态歌词|滚动歌词|官方\s*mv|official\s*(?:mv|video|audio|music\s*video|lyrics?)|中文字幕|中英字幕|中日字幕|双语字幕|4k\s*60fps|5\.1声道|杜比环绕|全景声|音频可视化|纯享版|空耳教学|动态鼓谱)/iu;
const TRAILING_NOISE_RE = /(?:\s*(?:官方\s*mv版?|official\s*(?:music\s*video|mv|video|audio)|4k(?:60fps|超清|纯享|修复版?)?|hi-?res(?:无损)?|无损音质|高音质版?|320k高音质版?|完整版|纯享版|动态歌词|滚动歌词|歌词版|中英字幕|中文字幕|双语字幕|动态鼓谱|空耳教学))+\s*$/iu;
const BAD_ARTIST_TAIL_RE = /(?:的|了|吧|吗|啊|演唱会|音乐会|巡演|现场|合集|歌单|混剪|纯享|教学|剪辑|盘点|主题曲|插曲|片头曲|片尾曲|原声|ep\d*(?:\.\d+)?)$/iu;
const GENERIC_ARTIST_RE = /^(?:音乐|歌曲|歌单|合集|现场|歌词|推荐|每日推荐|宝藏歌曲|循环|单曲|纯音乐|伴奏|原唱|翻唱|未知\s*up\s*主|作者|mv|bgm)$/iu;
const VERSION_ONLY_SEGMENT_RE = /^(?:live|现场|cover|翻唱|remix|混音|acoustic|slowed|sped\s*up|nightcore|伴奏|instrumental|dj|纯音乐|变速)$/iu;
const FEAT_OR_EDITION_RE = /(?:[(（]\s*(?:feat\.|ft\.|live|cover|acoustic|remix)|\bfeat\.|\bft\.|伴奏)/iu;

function trimEdgeMarkers(value: string): string {
  return value.replace(EDGE_MARKERS_RE, "").trim();
}

function isNoiseSegment(value: string): boolean {
  const normalized = normalizeDisplayTitle(value).normalize("NFKC").trim();
  if (!normalized) return true;
  if (STRONG_NOISE_RE.test(normalized)) return true;
  const atoms = normalized.split(/[\s/|｜丨·•+&、,，+]+/u).filter(Boolean);
  return atoms.length > 0 && atoms.every(atom => NOISE_ATOM_RE.test(atom));
}

function stripNoiseBrackets(value: string): string {
  return value.replace(BRACKET_BLOCK_RE, block => {
    const inner = block.slice(1, -1).trim();
    return isNoiseSegment(inner) ? " " : block;
  }).replace(/\s+/gu, " ").trim();
}

function stripTrailingNoise(value: string): string {
  return value.replace(TRAILING_NOISE_RE, "").trim();
}

function isPlausibleArtist(value: string): boolean {
  const clean = trimEdgeMarkers(value);
  if (!clean || clean.length > 26) return false;
  if (isNoiseSegment(clean) || GENERIC_ARTIST_RE.test(clean)) return false;
  if (/[！!？?。；;《》【】\[\]]/u.test(clean)) return false;
  if (BAD_ARTIST_TAIL_RE.test(clean)) return false;
  return true;
}

function cleanArtistCredit(value: string): string {
  const stripped = stripTrailingNoise(stripNoiseBrackets(value));
  const lastPipe = stripped.split(/[|｜丨:：]/u).map(part => trimEdgeMarkers(part)).filter(part => part && !isNoiseSegment(part)).at(-1) ?? "";
  return isPlausibleArtist(lastPipe) ? lastPipe : "";
}

function normalizeMatchKey(value: string): string {
  return normalizeDisplayTitle(value).normalize("NFKC").toLowerCase().replace(/[\s·•\-—–_/／]+/gu, "");
}

function parseBookQuotedIdentity(normalized: string): { title: string; artist: string } | null {
  const open = normalized.lastIndexOf("《");
  if (open < 0) return null;
  const close = normalized.indexOf("》", open + 1);
  if (close <= open + 1) return null;
  const inner = trimEdgeMarkers(displaySongTitle(normalized.slice(open + 1, close)));
  if (!inner) return null;
  const before = normalized.slice(0, open).trim();
  const after = normalized.slice(close + 1).trim();
  let artist = "";
  if (before && !before.includes("》")) {
    artist = cleanArtistCredit(before);
  }
  if (!artist && after) {
    const afterClean = stripTrailingNoise(stripNoiseBrackets(after));
    const dashMatch = afterClean.match(/^(?:[-—–/／]|by\s+)\s*([^|｜丨]+?)(?:\s+[-—–]\s+.*)?$/iu);
    if (dashMatch) {
      const candidate = trimEdgeMarkers(dashMatch[1]);
      if (isPlausibleArtist(candidate)) artist = candidate;
    }
  }
  return { title: inner, artist };
}

function parseLocalTrackIdentity(input: LocalTrackIdentityInput): LocalTrackIdentity {
  if (!input.isMultiPage && input.musicMetadata?.title?.trim()) {
    const title = trimEdgeMarkers(displaySongTitle(input.musicMetadata.title)) || displaySongTitle(input.musicMetadata.title).trim();
    const artist = trimEdgeMarkers(normalizeDisplayTitle(input.musicMetadata.artist ?? ""));
    return { title, artist, source: "metadata" };
  }
  const normalized = normalizeDisplayTitle(input.title ?? "").trim();
  if (!normalized) return { title: "", artist: "", source: "raw" };

  const book = parseBookQuotedIdentity(normalized);
  if (book) {
    return { title: book.title, artist: book.artist, source: "parsed" };
  }

  let working = normalized;
  let changed = false;
  const withoutSeq = working.replace(LEADING_SEQ_RE, "");
  if (withoutSeq !== working && withoutSeq.trim()) {
    working = withoutSeq.trim();
    changed = true;
  }
  const withoutBrackets = stripNoiseBrackets(working);
  if (withoutBrackets && withoutBrackets !== working) {
    working = withoutBrackets;
    changed = true;
  }
  const pipeSegments = working.split(/[|｜丨]/u).map(part => trimEdgeMarkers(part)).filter(part => part && !isNoiseSegment(part));
  if (pipeSegments.length > 0 && (working.includes("|") || working.includes("｜") || working.includes("丨"))) {
    const preferred = pipeSegments.find(part => /\s+[-—–]\s+/u.test(part)) ??
      pipeSegments.find(part => !/^[\[【『「（(][^\]】』」）)]*[\]】』」）)]$/u.test(part)) ??
      pipeSegments[0];
    working = preferred;
    changed = true;
  }
  const withoutTrailing = stripTrailingNoise(working);
  if (withoutTrailing && withoutTrailing !== working) {
    working = withoutTrailing;
    changed = true;
  }
  const cleaned = trimEdgeMarkers(displaySongTitle(working));
  if (cleaned && cleaned !== normalized) changed = true;

  const dashParts = (cleaned || working).split(/\s+[-—–]\s+/u).map(part => trimEdgeMarkers(part)).filter(Boolean);
  const filteredDash = dashParts.length >= 3
    ? dashParts.filter((part, index) => index === 0 || index === dashParts.length - 1 || !VERSION_ONLY_SEGMENT_RE.test(part))
    : dashParts;

  if (filteredDash.length === 2) {
    const [left, right] = filteredDash;
    const uploaderKey = normalizeMatchKey(input.uploader ?? "");
    const ignoreUploader = !uploaderKey || uploaderKey === "未知up主" || uploaderKey === "作者";
    const leftMatchesUploader = !ignoreUploader && (normalizeMatchKey(left) === uploaderKey || uploaderKey.includes(normalizeMatchKey(left)));
    const rightMatchesUploader = !ignoreUploader && (normalizeMatchKey(right) === uploaderKey || uploaderKey.includes(normalizeMatchKey(right)));

    if (/原曲$/u.test(left)) {
      return { title: stripTrailingNoise(right) || right, artist: "", source: "parsed" };
    }
    const artistFirst = (leftMatchesUploader && !rightMatchesUploader) ||
      (!rightMatchesUploader && FEAT_OR_EDITION_RE.test(right) && !FEAT_OR_EDITION_RE.test(left));
    const song = artistFirst ? right : left;
    const rawArtist = artistFirst ? left : right;
    const cleanSong = trimEdgeMarkers(stripTrailingNoise(displaySongTitle(song))) || song;
    const cleanArtist = isPlausibleArtist(rawArtist) ? trimEdgeMarkers(rawArtist) : "";
    if (cleanSong && (cleanArtist || cleanSong !== normalized)) {
      return { title: cleanSong, artist: cleanArtist, source: "parsed" };
    }
  }

  if (pipeSegments.length === 2 && dashParts.length < 2) {
    const [left, right] = pipeSegments;
    const cleanLeft = trimEdgeMarkers(stripTrailingNoise(displaySongTitle(left)));
    if (cleanLeft && isPlausibleArtist(right) && !/^[\[【『「]/u.test(cleanLeft)) {
      return { title: cleanLeft, artist: trimEdgeMarkers(right), source: "parsed" };
    }
  }

  const finalTitle = cleaned || displaySongTitle(normalized).trim() || normalized;
  return { title: finalTitle, artist: "", source: changed ? "parsed" : "raw" };
}

function formatLyricsSearchKeyword(song: string, artist = ""): string {
  const cleanSong = trimEdgeMarkers(displaySongTitle(normalizeDisplayTitle(song)));
  const cleanArtist = trimEdgeMarkers(normalizeDisplayTitle(artist));
  if (!cleanSong) return cleanArtist;
  if (!cleanArtist) return cleanSong;
  if (normalizeMatchKey(cleanSong).includes(normalizeMatchKey(cleanArtist))) return cleanSong;
  return `${cleanSong} ${cleanArtist}`;
}

export { detectLyricSource, lyricSourceLabel, extractCandidateDisplay, formatCandidateDuration, mergeLyricsCandidates, resolveEffectiveMatchInfo, isWordSyncReliable, activeLineIndexAt, buildLineWordRanges, computeWordProgress, splitPlainLyrics, parseLocalTrackIdentity, formatLyricsSearchKeyword };
