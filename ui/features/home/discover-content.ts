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

function distinct(tracks: readonly DiscoveryTrack[], excluded: Set<string>) {
  const seen = new Set(excluded);
  return tracks.filter(track => {
    const key = track.bvid.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
  const candidates = [...entries(home, "forYou"), ...newSongs, ...ranking];
  const selected = candidates.findIndex(entry => entry.track.bvid === home.spotlightBvid);
  const spotlight = candidates[Math.max(0, selected)];
  const nextSpotlight = [...candidates.slice(selected + 1), ...candidates.slice(0, selected)]
    .find(entry => entry.track.bvid !== spotlight?.track.bvid);
  const used = new Set<string>();
  if (spotlight) used.add(spotlight.track.bvid.toLowerCase());
  const releases = preview(distinct(home.newSongs, used), 0, 5).rows;
  for (const track of releases) used.add(track.bvid.toLowerCase());

  const suggestions = distinct([...home.forYou, ...home.ranking.slice(5), ...home.newSongs, ...home.ranking.slice(0, 5)], used);
  const recommended = preview(suggestions, home.recommendationOffset, 10);
  for (const track of recommended.rows) used.add(track.bvid.toLowerCase());

  const channel = home.channels[home.channel];
  const choices = distinct(channel.tracks, used);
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
