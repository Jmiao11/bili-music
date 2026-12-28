import type { HomeSnapshot } from "../../store/app-state.ts";
import { isSongPick, songArtist, songTitle, splitTitleTags } from "../../shared/track-utils.ts";
import type { HomeFeed } from "./home-view.ts";
import { owns } from "../library/library-entry.ts";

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

function alternate(first: DiscoveryEntry[], second: DiscoveryEntry[]) {
  const mixed: DiscoveryEntry[] = [];
  const unique = firstOccurrence();
  while (first.length || second.length) {
    for (const source of [first, second]) {
      for (let entry = source.shift(); entry; entry = source.shift()) {
        if (!unique(entry.track)) continue;
        mixed.push(entry);
        break;
      }
    }
  }
  return mixed;
}

// 按两组候选的实际数量均匀穿插，少的那组也留到后面的批次。
function spread(first: DiscoveryTrack[], second: DiscoveryTrack[], minShare = 0) {
  if (!first.length || !second.length) return first.length ? first : second;
  const rows: DiscoveryTrack[] = [];
  const total = first.length + second.length;
  const share = Math.max(first.length / total, minShare);
  let i = 0, j = 0;
  while (rows.length < total) {
    const target = Math.round((rows.length + 1) * share);
    rows.push(i < first.length && (i === 0 || i < target) ? first[i++] : second[j++]);
  }
  return rows;
}

function recommendations(pool: DiscoveryTrack[], offset: number, reserved: ReadonlySet<string>) {
  // 游标按批计数。每轮只移除实际展示的歌曲，给同一 UP 主等被推迟的候选留机会。
  for (let batch = 0; ; batch++) {
    const { rows, canRotate } = diversePreview(pool, 0, PREVIEW.recommended, reserved);
    if (batch === offset || !canRotate) {
      return { rows, next: canRotate ? batch + 1 : 0, canRotate: batch > 0 || canRotate };
    }
    pool = pool.filter(track => !rows.includes(track));
  }
}

function homeContent(home: HomeSnapshot, recent: ReadonlySet<string> = new Set(), blocked: ReadonlySet<string> = new Set(), day = 0) {
  const ranking = entries(home, "ranking").slice(0, PREVIEW.ranking);
  const used = new Set([...recent, ...blocked]);
  const use = (rows: readonly DiscoveryTrack[]) => { for (const { bvid } of rows) used.add(bvid.toLowerCase()); };
  const eligible = (track: DiscoveryTrack) => !used.has(track.bvid.toLowerCase()) && isSongPick(track) && !owns(home.known, track);
  const featured = (source: HomeFeed) => {
    const rows = entries(home, source).filter(entry => eligible(entry.track));
    const start = rows.length ? day % Math.min(5, rows.length) : 0;
    return [...rows.slice(start), ...rows.slice(0, start)];
  };
  const popular = featured("ranking");
  use(ranking.map(entry => entry.track));
  const releasesToday = featured("newSongs");
  const mainstream = day % 2 ? alternate(releasesToday, popular) : alternate(popular, releasesToday);
  const candidates = alternate(mainstream, featured("forYou"));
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
  const isNew = firstOccurrence();
  const include = (track: DiscoveryTrack) => eligible(track) && isNew(track);
  const taste = home.forYou.filter(include);
  const explore = spread(home.newSongs.filter(include), home.ranking.filter(include));
  const familiar = (track: DiscoveryTrack) => home.known.artists.has(songArtist(track).trim().toLowerCase());
  const discovery = spread(explore.filter(track => !familiar(track)), explore.filter(familiar));
  const recommended = recommendations(spread(taste, discovery, 7 / PREVIEW.recommended), home.recommendationOffset, reserved);
  use(recommended.rows);

  const choices = channel.tracks.filter(firstOccurrence(used));
  const batch = diversePreview(choices, channel.offset, PREVIEW.channel);
  return { spotlights, nextSpotlight, following, recommended, newSongs, ranking, channel, sorted: sortedChannel(channel), batch, available: choices.length, hasMore: channel.pages.some(Boolean) };
}

function sortedChannel({ order, tracks }: HomeSnapshot["channels"][HomeSnapshot["channel"]]): readonly DiscoveryTrack[] {
  return order === "default" ? tracks : [...tracks].sort((a, b) => (b[order] ?? 0) - (a[order] ?? 0));
}

function spotlightActions(width: number, play: number, icon: number, gap: number, margin: number): number {
  const room = width - play - margin;
  return room >= 3 * (icon + gap) ? 4 : room >= 2 * (icon + gap) ? 3 : 2;
}

export { feedTracks, homeContent, parseDisplayTitle, sortedChannel, spotlightActions };
export type { DiscoveryEntry, DiscoveryTrack, DisplayTitle };
