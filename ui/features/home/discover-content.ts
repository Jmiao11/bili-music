import type { HomeSnapshot } from "../../store/app-state.ts";
import { songArtist, songTitle, splitTitleTags } from "../../shared/track-utils.ts";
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

type DisplayTitle = Readonly<{ title: string; tags: readonly string[]; normalizedKey: string }>;

function parseDisplayTitle(rawTitle: string): DisplayTitle {
  const { title, tags } = splitTitleTags(rawTitle);
  const normalizedKey = title.normalize("NFKC").toLowerCase().replace(/[\s\p{P}|~]+/gu, " ").trim();
  return { title, tags, normalizedKey };
}

// 轮换只影响首页预览，完整列表保留全部作品和原始顺序。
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

const PREVIEW = { ranking: 6, following: 6, newSongs: 6, recommended: 12, channel: 6 } as const;

/** 同一首歌在首页只出现一次：最近播放（recent，BV 小写）和热门榜按原样显示，其他栏目让开它们，也互相让开。blocked 是播不了的，只留在榜单里。 */
function homeContent(home: HomeSnapshot, recent: ReadonlySet<string> = new Set(), blocked: ReadonlySet<string> = new Set()) {
  const ranking = entries(home, "ranking").slice(0, PREVIEW.ranking);
  const used = new Set([...recent, ...blocked, ...ranking.map(entry => entry.track.bvid.toLowerCase())]);
  const use = (rows: readonly DiscoveryTrack[]) => { for (const { bvid } of rows) used.add(bvid.toLowerCase()); };

  const unique = firstOccurrence();
  const all = [...entries(home, "forYou"), ...entries(home, "newSongs"), ...entries(home, "ranking")].filter(entry => !blocked.has(entry.track.bvid.toLowerCase()) && unique(entry.track));
  const fresh = all.filter(entry => !used.has(entry.track.bvid.toLowerCase()));
  // 歌太少、全都在别处出现过时，精选仍要有内容。
  const candidates = fresh.length ? fresh : all;
  const selected = Math.max(0, candidates.findIndex(entry => entry.track.bvid === home.spotlightBvid));
  const spotlight = candidates[selected];
  // 两首一组，「换一组」按顺序往后走，走到头接着从头来。
  const spotlights = candidates.length > 1 ? [spotlight, candidates[(selected + 1) % candidates.length]] : candidates;
  const nextSpotlight = candidates.length > 2 ? candidates[(selected + 2) % candidates.length] : undefined;
  use(spotlights.map(entry => entry.track));

  const isFollowing = firstOccurrence(used);
  const following = entries(home, "following").filter(entry => isFollowing(entry.track)).slice(0, PREVIEW.following);
  use(following.map(entry => entry.track));
  const releases = diversePreview(home.newSongs.filter(firstOccurrence(used)), 0, PREVIEW.newSongs).rows;
  use(releases);
  const newSongs = entries(home, "newSongs").filter(entry => releases.includes(entry.track));

  const channel = home.channels[home.channel];
  const reserved = new Set(channel.tracks.filter(firstOccurrence(used)).slice(0, PREVIEW.channel).map(track => track.bvid.toLowerCase()));
  const sources = [home.forYou, home.ranking.slice(PREVIEW.ranking), home.newSongs].map(source => source.filter(firstOccurrence(used)));
  const isNew = firstOccurrence();
  const pool: DiscoveryTrack[] = [];
  for (let i = 0; i < Math.max(...sources.map(source => source.length)); i++) {
    for (const source of sources) {
      if (source[i] && isNew(source[i])) pool.push(source[i]);
    }
  }
  const recommended = diversePreview(pool, home.recommendationOffset, PREVIEW.recommended, reserved);
  use(recommended.rows);

  const choices = channel.tracks.filter(firstOccurrence(used));
  const batch = diversePreview(choices, channel.offset, PREVIEW.channel);
  return { spotlights, nextSpotlight, following, recommended, newSongs, ranking, channel, sorted: sortedChannel(channel), batch, available: choices.length, hasMore: channel.pages.some(Boolean) };
}

function sortedChannel({ order, tracks }: HomeSnapshot["channels"][HomeSnapshot["channel"]]): readonly DiscoveryTrack[] {
  return order === "default" ? tracks : [...tracks].sort((a, b) => (b[order] ?? 0) - (a[order] ?? 0));
}

export { feedTracks, homeContent, parseDisplayTitle, sortedChannel };
export type { DiscoveryEntry, DiscoveryTrack, DisplayTitle };
