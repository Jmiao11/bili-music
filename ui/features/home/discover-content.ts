import type { HomeSnapshot } from "../../store/app-state.ts";
import { displaySongTitle, normalizeDisplayTitle, songArtist, songTitle } from "../../shared/track-utils.ts";
import type { HomeFeed } from "./home-view.ts";

type DiscoveryTrack = HomeSnapshot["ranking"][number];
type DiscoveryEntry = { source: HomeFeed; index: number; track: DiscoveryTrack };

function feedTracks(home: HomeSnapshot, source: HomeFeed): readonly DiscoveryTrack[] {
  return source === "ai" ? home.recommendations : home[source];
}

function entries(home: HomeSnapshot, source: HomeFeed): DiscoveryEntry[] {
  return feedTracks(home, source).map((track, index) => ({ source, index, track }));
}

function firstOccurrence(excluded?: ReadonlySet<string>) {
  const seen = new Set(excluded);
  return (track: DiscoveryTrack) => {
    const key = track.bvid.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  };
}

// 轮换只影响首页预览，完整列表保留全部作品和原始顺序。
function preview(tracks: readonly DiscoveryTrack[], offset: number, size: number) {
  const start = offset < tracks.length ? offset : 0;
  const artists = new Map<string, number>();
  const rows: DiscoveryTrack[] = [];
  let next = start;
  for (let i = 0; i < tracks.length && rows.length < size; i++) {
    const track = tracks[(start + i) % tracks.length];
    const name = songArtist(track).trim().toLowerCase();
    const count = artists.get(name) ?? 0;
    if (count >= 2) continue;
    artists.set(name, count + 1);
    rows.push(track);
    next = start + i + 1;
  }
  return { rows, next: next >= tracks.length ? 0 : next, canRotate: tracks.length > rows.length };
}

function discoveryContent(home: HomeSnapshot) {
  const ranking = entries(home, "ranking");
  const newSongs = entries(home, "newSongs");
  const unique = firstOccurrence();
  const candidates = [...entries(home, "forYou"), ...newSongs, ...ranking].filter(entry => unique(entry.track));
  const selected = Math.max(0, candidates.findIndex(entry => entry.track.bvid === home.spotlightBvid));
  const spotlight = candidates[selected];
  const nextSpotlight = candidates.length > 1 ? candidates[(selected + 1) % candidates.length] : undefined;
  const used = new Set<string>();
  if (spotlight) used.add(spotlight.track.bvid.toLowerCase());
  const releases = preview(home.newSongs.filter(firstOccurrence(used)), 0, 5).rows;
  for (const track of releases) used.add(track.bvid.toLowerCase());

  const suggestions = [...home.forYou, ...home.ranking.slice(5), ...home.newSongs, ...home.ranking.slice(0, 5)].filter(firstOccurrence(used));
  const recommended = preview(suggestions, home.recommendationOffset, 10);
  for (const track of recommended.rows) used.add(track.bvid.toLowerCase());

  const channel = home.channels[home.channel];
  const choices = channel.tracks.filter(firstOccurrence(used));
  const batch = preview(choices, channel.offset, 5);
  const order = channel.order;
  const sorted = order === "default" ? channel.tracks : [...channel.tracks].sort((a, b) => (b[order] ?? 0) - (a[order] ?? 0));
  return {
    spotlight, nextSpotlight, recommended,
    newSongs: newSongs.filter(entry => releases.includes(entry.track)),
    ranking: ranking.slice(0, 5),
    channel, sorted, batch, available: choices.length,
    hasMore: channel.pages.some(Boolean),
  };
}

type DisplayTitle = Readonly<{ title: string; tags: readonly string[]; normalizedKey: string }>;

const tagGroups = {
  "Hi-Res": ["hi-res", "hires", "hi-res无损"],
  "4K": ["4k", "4k60fps", "4k 60fps", "4k超清", "4k修复", "4k修复版", "4k超清人声立体声", "8k", "hdr"],
  "无损": ["无损", "无损音质", "高音质", "臻品母带", "flac", "杜比全景声", "立体声"],
  "歌词": ["动态歌词", "滚动歌词", "歌词版", "中日字幕", "中文字幕", "双语字幕"],
  "MV": ["官方mv", "official mv", "official video", "official music video", "mv", "完整版mv"],
  "纯享": ["纯享", "纯享版", "完整版"],
};
const tagWords = Object.entries(tagGroups).flatMap(([tag, words]) => words.map(word => ({ word, tag })))
  .sort((a, b) => b.word.length - a.word.length);

function blockTags(block: string) {
  let rest = block.slice(1, -1).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  const tags: string[] = [];
  while (rest) {
    const match = tagWords.find(({ word }) => rest.startsWith(word) && /^(?:$|[ /·|])/.test(rest.slice(word.length)));
    if (!match) return [];
    tags.push(match.tag);
    rest = rest.slice(match.word.length);
    if (rest && !/^ *(?:[/·|] *)?[^ /·|]/.test(rest)) return [];
    rest = rest.replace(/^ *(?:[/·|] *)?/, "");
  }
  return tags;
}

const edgeBlock = /【[^【】\[\]（）()]*】|\[[^【】\[\]（）()]*\]|（[^【】\[\]（）()]*）|\([^【】\[\]（）()]*\)/gu;

function parseDisplayTitle(rawTitle: string): DisplayTitle {
  const displayRaw = normalizeDisplayTitle(rawTitle);
  let title = displayRaw.trim();
  const leading: string[] = [], trailing: string[] = [];
  const blocks = [...title.matchAll(edgeBlock)];
  for (const match of blocks) {
    if (!title.startsWith(match[0])) break;
    const tags = blockTags(match[0]);
    if (!tags.length) break;
    leading.push(...tags);
    title = title.slice(match[0].length).trimStart();
  }
  let bare = false;
  while (title) {
    const tail = title.match(/\s+(hi-res|4k(?:60fps)?)$/i);
    if (tail) {
      bare = true;
      trailing.unshift(tail[1].toLowerCase() === "hi-res" ? "Hi-Res" : "4K");
      title = title.slice(0, tail.index).trimEnd();
      continue;
    }
    const block = blocks.pop()?.[0];
    if (!block || !title.endsWith(block)) break;
    const tags = blockTags(block);
    if (!tags.length) break;
    trailing.unshift(...tags);
    title = title.slice(0, -block.length).trimEnd();
  }
  const song = displaySongTitle(title);
  if (song !== title) {
    title = song;
    trailing.push("MV");
  }
  let tags = [...new Set([...leading, ...trailing])].slice(0, 2);
  if ((bare && [...title].length < 2) || !/[\p{L}\p{N}]/u.test(title.replace(edgeBlock, ""))) {
    title = displayRaw;
    tags = [];
  }
  const normalizedKey = title.normalize("NFKC").toLowerCase().replace(/[\s\p{P}|~]+/gu, " ").trim();
  return { title, tags, normalizedKey };
}

function diversePreview(tracks: readonly DiscoveryTrack[], offset: number, size: number, reserved?: ReadonlySet<string>) {
  const start = offset < tracks.length ? offset : 0;
  const artists = new Map<string, number>();
  const titles = new Set<string>();
  const rows: DiscoveryTrack[] = [];
  let next = start;
  // 先补普通候选，再动用频道和榜单预留。每轮都按同一游标环扫。
  for (const deferred of reserved ? [false, true] : [false]) {
    for (const limit of [1, 2]) {
      for (let i = 0; i < tracks.length && rows.length < size; i++) {
        const track = tracks[(start + i) % tracks.length];
        if (Boolean(reserved?.has(track.bvid.toLowerCase())) !== deferred || rows.includes(track)) continue;
        const artist = songArtist(track).trim().toLowerCase();
        const count = artists.get(artist) ?? 0;
        if (count >= limit) continue;
        if (reserved && limit === 1) {
          const key = parseDisplayTitle(songTitle(track)).normalizedKey;
          if (key.length >= 3 && titles.has(key)) continue;
          titles.add(key);
        }
        if (artist && artist !== "未知 up 主") artists.set(artist, count + 1);
        rows.push(track);
        next = Math.max(next, start + i + 1);
      }
    }
  }
  const primaryCount = reserved
    ? tracks.filter(track => !reserved.has(track.bvid.toLowerCase())).length
    : tracks.length;
  const primaryOnly = Boolean(reserved && primaryCount >= size);
  const eligibleCount = primaryOnly ? primaryCount : tracks.length;
  const canRotate = eligibleCount > rows.length;
  let wrappedNext = next >= tracks.length ? 0 : next;
  if (!canRotate) {
    wrappedNext = 0;
  } else if (wrappedNext === start) {
    for (let i = 1; i < tracks.length; i++) {
      const idx = (start + i) % tracks.length;
      const track = tracks[idx];
      if (primaryOnly && reserved?.has(track.bvid.toLowerCase())) continue;
      if (!rows.includes(track)) {
        wrappedNext = idx;
        break;
      }
    }
  }
  return { rows, next: wrappedNext, canRotate };
}

function diverseDiscoveryContent(home: HomeSnapshot) {
  const { spotlight, nextSpotlight, channel, sorted, hasMore } = discoveryContent(home);
  const ranking = entries(home, "ranking").slice(0, 6);
  const used = new Set<string>();
  if (spotlight) used.add(spotlight.track.bvid.toLowerCase());
  const releases = diversePreview(home.newSongs.filter(firstOccurrence(used)), 0, 6).rows;
  const newSongs = entries(home, "newSongs").filter(entry => releases.includes(entry.track));
  for (const track of releases) used.add(track.bvid.toLowerCase());

  const reserved = new Set(ranking.map(entry => entry.track.bvid.toLowerCase()));
  for (const track of channel.tracks.filter(firstOccurrence(used)).slice(0, 5)) reserved.add(track.bvid.toLowerCase());
  const sources = [home.forYou, home.ranking.slice(6), home.newSongs, home.ranking.slice(0, 6)]
    .map(source => source.filter(firstOccurrence(used)));
  const unique = firstOccurrence();
  const pool: DiscoveryTrack[] = [];
  for (let i = 0; i < Math.max(...sources.map(source => source.length)); i++) {
    for (const source of sources) {
      if (source[i] && unique(source[i])) pool.push(source[i]);
    }
  }
  const recommended = diversePreview(pool, home.recommendationOffset, 12, reserved);
  for (const track of recommended.rows) used.add(track.bvid.toLowerCase());
  for (const entry of ranking) used.add(entry.track.bvid.toLowerCase());
  const choices = channel.tracks.filter(firstOccurrence(used));
  const batch = diversePreview(choices, channel.offset, 5);
  return { spotlight, nextSpotlight, recommended, newSongs, ranking, channel, sorted: [...sorted], batch, available: choices.length, hasMore };
}

export { discoveryContent, feedTracks, parseDisplayTitle, diverseDiscoveryContent };
export type { DiscoveryEntry, DiscoveryTrack, DisplayTitle };
