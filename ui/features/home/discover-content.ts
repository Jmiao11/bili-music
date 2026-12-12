import type { DiscoverySection, HomeSnapshot } from "../../store/app-state.ts";
import type { HomeFeed } from "./home-view.ts";

type DiscoveryTrack = HomeSnapshot["ranking"][number];
type DiscoveryEntry = { source: HomeFeed; index: number; track: DiscoveryTrack };
const discoverySections = [
  { id: "featured", label: "精选" }, { id: "playlists", label: "歌单" }, { id: "charts", label: "排行榜" },
  { id: "artists", label: "歌手" }, { id: "new", label: "新歌速递" },
] as const satisfies readonly { id: DiscoverySection; label: string }[];

const genres = ["民谣", "流行", "ACG", "古风", "说唱", "摇滚", "电子", "纯音乐", "爵士", "影视原声"];
const themes = [
  { title: "民谣与吉他", keyword: "民谣 吉他", pattern: /民谣|吉他|guitar/i },
  { title: "ACG 音乐", keyword: "ACG 音乐", pattern: /acg|动画|动漫|vocaloid|niconico/i },
  { title: "原创与现场", keyword: "原创音乐 现场", pattern: /原创|现场|live|演唱会/i },
  { title: "音乐电台", keyword: "音乐电台", pattern: /电台|radio/i, tids: 267 },
];

function feedTracks(home: HomeSnapshot, source: HomeFeed): readonly DiscoveryTrack[] {
  return source === "ai" ? home.recommendations : home[source];
}

function entries(home: HomeSnapshot, source: HomeFeed): DiscoveryEntry[] {
  return feedTracks(home, source).map((track, index) => ({ source, index, track }));
}

function discoveryContent(home: HomeSnapshot) {
  const ranking = entries(home, "ranking");
  const newSongs = entries(home, "newSongs");
  const recommendations = entries(home, "forYou");
  const all = [...recommendations, ...ranking, ...newSongs];
  const spotlight = recommendations[0] ?? newSongs[0] ?? ranking[0];
  const rankedByPlays = [...ranking.filter(({ track }) => Number(track.playCount) > 0)]
    .sort((left, right) => Number(right.track.playCount) - Number(left.track.playCount));
  const charts = [
    { title: "音乐区排行", entries: ranking.slice(0, 4), badge: "热" },
    { title: "新歌速递", entries: newSongs.slice(0, 4), badge: "新" },
    { title: recommendations.length ? "为你推荐" : "播放较多", entries: (recommendations.length ? recommendations : rankedByPlays).slice(0, 4), badge: "" },
  ];
  const mv = all.filter(({ track }, index) =>
    /(?:\bmv\b|\blive\b|现场|演唱会|音乐节)/i.test(track.title)
      && all.findIndex(entry => entry.track.bvid === track.bvid) === index,
  ).slice(0, 4);
  const artists = all.filter(({ track }, index) => track.uploader.trim() && all.findIndex(entry => entry.track.uploader === track.uploader) === index).slice(0, 6);
  return {
    spotlight,
    newSongs: newSongs.slice(0, 4),
    charts,
    mv,
    artists,
    themes: themes.map(theme => ({ ...theme, cover: all.find(({ track }) => theme.pattern.test(track.title))?.track.thumbnailUrl ?? "" })),
  };
}

export { discoveryContent, discoverySections, feedTracks, genres };
export type { DiscoveryEntry, DiscoveryTrack };
