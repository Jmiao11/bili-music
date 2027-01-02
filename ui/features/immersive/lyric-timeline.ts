import { displaySongTitle, normalizeDisplayTitle, normalizeMatchKey, stripMvLabel, trimEdgeMarkers } from "../../shared/track-utils.ts";
import { lyricDisplayTime, normalizeTimeScale } from "./lyric-clock.ts";

type LyricSourceKind = "vkeys" | "lrclib" | "netease" | "import" | "unknown";
type MergedLyricsCandidate = {
  songId: string; songIds: string[]; name: string; rawName: string; singer: string; duration: number;
  versionTags: string[]; sources: LyricSourceKind[]; sourceLabels: string[]; metadata: string;
};
export type TimedWordRange = { start: number; end: number; text: string };

function detectLyricSource(songId: string, explicitSource?: string | null): LyricSourceKind {
  const source = explicitSource?.trim().toLowerCase();
  if (source === "lrclib" || /^lrclib-/i.test(songId.trim())) return "lrclib";
  if (source === "netease" || /^netease-/i.test(songId.trim())) return "netease";
  if (source === "import") return "import";
  return source === "vkeys" || songId.trim() ? "vkeys" : "unknown";
}

function lyricSourceLabel(source: LyricSourceKind): string {
  return { vkeys: "QQ 音乐", lrclib: "LRCLIB", netease: "网易云音乐", import: "导入", unknown: "" }[source];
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

const cjk = /[\u3040-\u30ff\u3400-\u9fff]/u;
const opening = /[(（[【「『《“‘]$/u;
const segmenters = new Map<string, Intl.Segmenter>();
/** 最窄的手机一行也放得下这么多字，更短的短句不会从中间断。 */
const PHRASE_FITS = 9;

const particle = /^[的了着过得地吗呢吧啊呀嘛们么]$/u;
/** 这些字前面多半是词的边界。 */
const starter = /[我你他她它这那谁在把被让给和与跟就都也却还又再才而但若如想要会能可不没别是有像从向对为只多更最很太当]/u;
/** 例外：和前一个字合成一个词。 */
const fixed = /^(?:[现存自实所内正]在|[只还也就都要可不却又总]是|[我你他她它]们|[这那]些|如此|[只没还]有|[不只才可]能|[不只想需重]要|[不学体机]会|再也|[好就]像|[因成认以作]为|多[少么]|而[且是]|可[以爱]|从来)$/u;

/** 安卓的 Chromium 不带中文词典，只会切成单字。改按虚词的位置分块，绝大多数时候不会断在词中间。 */
function chineseUnits(phrase: string): string[] {
  const units: string[] = [];
  let last = "";
  for (const character of phrase) {
    const before = units.at(-1);
    const joins = before !== undefined && (opening.test(last) || particle.test(character) || /[^\p{L}\p{N}]/u.test(character) && !opening.test(character)
      || !opening.test(character) && !(starter.test(character) && !fixed.test(last + character)) && !/[的了着吗呢吧\p{P}]$/u.test(before) && [...before].length < PHRASE_FITS);
    if (joins) units[units.length - 1] = before + character; else units.push(character);
    last = character;
  }
  return units;
}

/** 长短句再分成词，只在词之间换行。助词跟着前面的词，标点不落在行首，左括号不落在行尾。 */
function wrapUnits(phrase: string): string[] {
  if ([...phrase.trimEnd()].length <= PHRASE_FITS || typeof Intl.Segmenter !== "function") return [phrase];
  const locale = /[\u3040-\u30ff]/u.test(phrase) ? "ja" : "zh";
  let segmenter = segmenters.get(locale);
  if (!segmenter) segmenters.set(locale, segmenter = new Intl.Segmenter(locale, { granularity: "word" }));
  const segments = [...segmenter.segment(phrase)].map(({ segment }) => segment);
  if (locale === "zh" && segments.every(segment => !/[\u3400-\u9fff]{2}/u.test(segment))) return chineseUnits(phrase);
  const units: string[] = [];
  for (const segment of segments) {
    const before = units.at(-1);
    const joins = before !== undefined && (opening.test(before) || !/[\p{L}\p{N}]/u.test(segment) && !opening.test(segment)
      || particle.test(segment) || /^[\u3040-\u309fー]+$/u.test(segment) && (segment.length <= 2 || before.length + segment.length <= 6));
    if (joins) units[units.length - 1] = before + segment; else units.push(segment);
  }
  return units;
}

/** 中文和日文按空格分成短句，短句里再分词。其他文字本来就在空格处换行，整句不分。 */
function lyricPhrases(text: string): string[][] {
  return cjk.test(text) ? (text.match(/\S+\s*/gu) ?? []).map(wrapUnits) : [[text]];
}

/** 逐字的每个字归到哪个短句、哪个词，值是它的序号。换行位置和没在唱时一样，轮到这一句时不会跳动。 */
function groupTimedWords(texts: readonly string[]): number[][][] {
  const text = texts.join("");
  const phrases = cjk.test(text) ? lyricPhrases(text) : (text.match(/\S+\s*/gu) ?? []).map(token => [token]);
  const groups: number[][][] = [];
  let at = 0, index = 0;
  for (const phrase of phrases) {
    const units: number[][] = [];
    let start = at;
    for (const unit of phrase) {
      const inside: number[] = [];
      start += unit.length;
      for (; index < texts.length && at < start; at += texts[index++].length) inside.push(index);
      if (inside.length) units.push(inside);
    }
    if (units.length) groups.push(units);
  }
  return groups;
}

type PlainLine = Readonly<{ time: number; text: string; words?: readonly Readonly<{ time: number }>[] }>;
type LyricRow = Readonly<{ /** 制作信息，不是歌词。 */ credit: boolean; /** 唱完一段以后的第一句。 */ stanza: boolean }>;
const roles = /词|曲|编|唱|制作|监制|录音|混音|母带|和声|合声|和音|吉他|贝斯|贝司|鼓|键盘|钢琴|弦乐|提琴|笛|箫|筝|二胡|琵琶|唢呐|打击|演奏|人声|配器|策划|统筹|企划|出品|发行|版权|推广|营销|封面|设计|宣传|经纪|\b(?:OP|SP|ISRC)\b|lyric|compos|arrang|produc|record|mix|master|engineer|guitar|bass|drum|keyboard|piano|string|percussion|vocal|coordinat|publish/iu;

function isCredit(text: string): boolean {
  const colon = text.search(/[:：]/u);
  return colon > 0 && colon <= 32 && roles.test(text.slice(0, colon)) || /^(?:lyrics|music|produced|written|composed|arranged|mixed|mastered|recorded) by\b/iu.test(text);
}

/** 停顿超过这么多秒，才算换了一段。 */
const STANZA_PAUSE = 4;

/** 一句大约什么时候唱完：有逐字时间看最后一个字，没有就按字数估。 */
function sungUntil({ time, text, words }: PlainLine): number {
  const last = words?.at(-1);
  if (last) return last.time + .8;
  const characters = [...text.replace(/\s/gu, "")], wide = characters.filter(character => cjk.test(character)).length;
  return time + 1 + wide * .45 + (characters.length - wide) * .12;
}

/** 开头的歌名、词曲和结尾的制作名单按次要信息排，隔了一段间奏的地方留白。中间的歌词不动。 */
function lyricRows(lines: readonly PlainLine[]): LyricRow[] {
  const titled = lines.length > 1 && lines[0].text.includes(" - ");
  let head = titled ? 1 : 0, tail = lines.length;
  while (head < lines.length && isCredit(lines[head].text)) head++;
  while (tail > head && isCredit(lines[tail - 1].text)) tail--;
  return lines.map((line, index) => {
    const credit = index < head || index >= tail;
    return { credit, stanza: index > 0 && (index === head || index === tail || !credit && line.time - sungUntil(lines[index - 1]) > STANZA_PAUSE) };
  });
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

export { detectLyricSource, lyricSourceLabel, extractCandidateDisplay, formatCandidateDuration, mergeLyricsCandidates, resolveEffectiveMatchInfo, isWordSyncReliable, activeLineIndexAt, buildLineWordRanges, chineseUnits, computeWordProgress, groupTimedWords, lyricPhrases, lyricRows, splitPlainLyrics, formatLyricsSearchKeyword };
