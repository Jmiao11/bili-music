import type { HomeSnapshot } from "../../store/app-state.ts";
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
    const name = track.uploader.trim().toLowerCase();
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

export { discoveryContent, feedTracks };
export type { DiscoveryEntry, DiscoveryTrack };
