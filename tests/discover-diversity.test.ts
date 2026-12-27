import assert from "node:assert/strict";
import { test } from "node:test";
import { homeContent, parseDisplayTitle } from "../ui/features/home/discover-content.ts";
import { normalizeTrack } from "../ui/shared/track-utils.ts";
import { createApplicationStore } from "../ui/store/app-state.ts";

test("display titles strip only complete edge labels in original order", () => {
  const examples: [string, string, string[]][] = [
    ["【Hi-Res】夜曲[4K]", "夜曲", ["Hi-Res", "4K"]],
    ["【4K60FPS】周杰伦《晴天》2004无与伦比演唱会现场版 Hi-Res", "周杰伦《晴天》2004无与伦比演唱会现场版", ["4K", "Hi-Res"]],
    ["米津玄师 - Lemon 管弦乐改编翻唱 (4K超清人声立体声)", "米津玄师 - Lemon 管弦乐改编翻唱", ["4K"]],
    ["【Hi-Res/无损】 夜曲 (FLAC) 4K", "夜曲", ["Hi-Res", "无损"]],
    ["【4K修复·纯享】夜曲", "夜曲", ["4K", "纯享"]],
    ["（ 动态歌词 | Official Music Video ）夜曲", "夜曲", ["歌词", "MV"]],
    ["[４Ｋ 60FPS] 夜曲 4K60fps", "夜曲", ["4K"]],
    ["【周杰伦 4K】【无损】夜曲 (官方MV)", "【周杰伦 4K】【无损】夜曲", ["MV"]],
    ["【HiRes】夜曲 (Live) [纯享版]", "夜曲 (Live)", ["Hi-Res", "纯享"]],
  ];
  for (const [raw, title, tags] of examples) {
    const parsed = parseDisplayTitle(raw);
    assert.equal(parsed.title, title, raw);
    assert.deepEqual(parsed.tags, tags, raw);
  }
  assert.equal(parseDisplayTitle("【无损】 ＡＢＣ -  歌名／Live（翻唱·混音版）").normalizedKey, "abc 歌名 live 翻唱 混音版");
});

test("display titles retain ambiguous, malformed, bracket-only and short bare-label titles", () => {
  for (const raw of ["【夜曲】", "【无损】【夜曲】", "【纯享】", "Home (Deluxe Edition)", "Home (feat. A)",
    "【4K]夜曲", "夜曲（无损)", "【周杰伦 4K】夜曲", "夜曲[4K]现场", "【MV】歌 4K", "... Hi-Res", "夜曲4K", ""]) {
    assert.equal(parseDisplayTitle(raw).title, raw);
    assert.deepEqual(parseDisplayTitle(raw).tags, []);
  }
});

function unexpected(): never { throw new Error("Unexpected store side effect"); }
const home = createApplicationStore({
  invoke: unexpected, setTimeout: unexpected, clearTimeout: unexpected, report: unexpected,
}, { freeze: true }).getState().home;
function song(id: number, uploader = "作者" + id, title = "歌曲" + id) {
  return normalizeTrack({ bvid: "BV" + String(id).padStart(10, "0"), title, uploader, playCount: id });
}
function songs(first: number, count: number) {
  return Array.from({ length: count }, (_, index) => song(first + index));
}

test("home previews preserve spotlight rotation and source indices", () => {
  const input = { ...home, forYou: songs(1, 20), ranking: songs(21, 12), newSongs: songs(33, 12), spotlightBvid: song(34).bvid };
  const result = homeContent(input);
  assert.deepEqual(result.spotlights, [{ source: "newSongs", index: 1, track: song(34) }, { source: "forYou", index: 3, track: song(4) }]);
  assert.deepEqual(result.nextSpotlight, { source: "ranking", index: 2, track: song(23) });
  assert.deepEqual(result.newSongs.map(row => row.index), [0, 2, 3, 4, 5, 6]);
  assert.deepEqual(result.ranking.map(row => row.index), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(result.recommended.rows.slice(0, 6), [song(1), song(40), song(2), song(3), song(27), song(5)]);
  assert.equal(result.recommended.rows.length, 12);
  assert.equal(result.recommended.canRotate, true);
  const next = homeContent({ ...input, recommendationOffset: result.recommended.next });
  assert.notDeepEqual(next.recommended.rows, result.recommended.rows);
  assert.equal(homeContent(home).spotlights.length, 0);
  assert.deepEqual(homeContent(home).recommended, { rows: [], next: 0, canRotate: false });
});

test("精选和推荐跳过对战、反问和 AI 梗，保留歌曲、原榜单及播放索引", () => {
  const ranking = ["做题王 你这招在哪学的？", "就你小子叫胖虎啊？【AI音乐MV】", "郭海皇vs皮克",
    "晴天", "歌手《你好吗？》现场", "【AI翻唱】夜曲", "悟吉塔VS贝吉特！超长版！", "甲 vs 乙 - 夏夜 (Remix)", "小猫又生气了【AI MV】", "【AI MV】《郭海皇vs皮克》太昂贵了"]
    .map((title, i) => song(i, undefined, title));
  const content = homeContent({ ...home, ranking });
  assert.deepEqual(content.ranking.map(row => row.track), ranking.slice(0, 6));
  assert.deepEqual(content.spotlights.map(row => row.index), [3, 4]);
  assert.equal(content.nextSpotlight?.index, 5);
  assert.deepEqual(content.recommended.rows, [ranking[7]]);
});

test("精选可以展示热门榜前六名，其他栏目仍让开榜单、精选和最近播放", () => {
  const input = { ...home, ranking: songs(1, 12), forYou: songs(5, 20), newSongs: songs(3, 12), following: songs(8, 12),
    channels: { ...home.channels, acg: { ...home.channels.acg, tracks: songs(1, 40) } } };
  const recent = new Set([10, 11, 30].map(id => song(id).bvid.toLowerCase()));
  const content = homeContent(input, recent);
  assert.deepEqual(content.ranking.map(row => row.track), songs(1, 6));
  assert.deepEqual(content.spotlights[0], content.ranking[0]);
  const shown = [...content.spotlights.slice(1), ...content.following, ...content.newSongs, ...content.ranking].map(row => row!.track)
    .concat(content.recommended.rows, content.batch.rows).map(track => track.bvid.toLowerCase());
  assert.equal(new Set(shown).size, shown.length);
  assert.ok(shown.every(bvid => !recent.has(bvid)));
  assert.deepEqual(content.following.map(row => row.index), [0, 1, 4, 5, 6, 7]);
  // 播不了的不再推荐，榜单照常显示。
  const blocked = homeContent(input, recent, new Set([song(1), content.spotlights[0].track].map(track => track.bvid.toLowerCase())));
  assert.deepEqual(blocked.ranking, content.ranking);
  assert.ok(!blocked.spotlights.some(entry => entry.track.bvid === content.spotlights[0].track.bvid));
  // 只剩榜单上的歌时，精选仍有内容。
  assert.deepEqual(homeContent({ ...home, ranking: songs(1, 3) }).spotlights[0].track, song(1));
});


test("soft title and uploader limits defer duplicates, never repeat BV or combine unknown uploaders", () => {
  const first = song(1, " A ", "【无损】歌手 - 夜曲");
  const duplicate = song(2, "B", "歌手／夜曲[4K]");
  const others = songs(5, 10).map((track, i) => ({ ...track, uploader: i % 2 ? "" : "未知 UP 主" }));
  const forYou = [song(0), song(99, "精选"), first, duplicate, song(3, "a"), song(4, "A"), { ...first, bvid: first.bvid.toLowerCase() }, ...others];
  const result = homeContent({ ...home, forYou });
  assert.deepEqual(result.recommended.rows, [first, ...others, duplicate]);
  assert.equal(first.title, "【无损】歌手 - 夜曲");
  const small = homeContent({ ...home, forYou: forYou.slice(0, 7), newSongs: [song(0), song(10, "Z"), song(11, "z"), song(12, "Z")] });
  assert.deepEqual(small.recommended.rows, [first, song(12, "Z"), duplicate, song(3, "a")]);
  assert.deepEqual(small.newSongs.map(row => row.index), [1, 2]);
});

test("channel reservations yield only for shortages and pagination uses the filtered pool", () => {
  const tracks = [song(1), song(2, "作者1"), ...songs(3, 5)];
  const channel = { ...home.channels.acg, tracks, pages: [2], order: "playCount" as const };
  const input = { ...home, channels: { ...home.channels, acg: channel }, forYou: [song(0), song(99), ...tracks.slice(0, 5), ...songs(20, 12)] };
  const result = homeContent(input);
  assert.deepEqual(result.recommended.rows, songs(20, 12));
  assert.equal(result.available, 7);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.sorted, [...tracks].reverse());
  assert.deepEqual(result.batch.rows, [song(1), ...songs(3, 5)]);
  assert.equal(result.batch.next, 1);
  const next = homeContent({ ...input, channels: { ...input.channels, acg: { ...channel, offset: 6 } } });
  assert.deepEqual(next.batch.rows[0], song(7));
  const scarce = homeContent({ ...input, forYou: [song(0), song(1)], ranking: [song(3)] });
  assert.deepEqual(scarce.recommended.rows, [song(1)]);
  assert.equal(scarce.available, 5);
});

test("rotation disables dead clicks when only reserved tracks remain and advances past deferred tracks", () => {
  const reservedTrack = song(2);
  const forYou = [song(1), song(99), reservedTrack, ...songs(3, 12)];
  const channel = { ...home.channels.acg, tracks: [reservedTrack] };
  const exact = homeContent({ ...home, forYou, channels: { ...home.channels, acg: channel } });
  assert.equal(exact.recommended.rows.length, 12);
  assert.equal(exact.recommended.canRotate, false);
  assert.equal(exact.recommended.next, 0);

  const deferred = song(31, "重复作者");
  const poolWithDeferred = [song(30, "重复作者"), deferred, ...songs(32, 11)];
  const firstBatch = homeContent({ ...home, forYou: [song(0), song(99), ...poolWithDeferred] });
  assert.equal(firstBatch.recommended.canRotate, true);
  assert.equal(firstBatch.recommended.next, 1);
  const secondBatch = homeContent({ ...home, forYou: [song(0), song(99), ...poolWithDeferred], recommendationOffset: firstBatch.recommended.next });
  assert.equal(secondBatch.recommended.rows[0].bvid, deferred.bvid);
});

test("每日精选轮换来源，推荐每批保留探索，候选用完前不重复也不补回已有歌曲", () => {
  const owned = new Set([1, 101, 107, 201].map(id => song(id).bvid.toLowerCase()));
  const input = { ...home, known: { ...home.known, videos: owned }, forYou: songs(1, 32), ranking: songs(101, 30), newSongs: songs(201, 8) };
  const preview = (offset: number, day = 0) => homeContent({ ...input, recommendationOffset: offset }, undefined, undefined, day);
  assert.deepEqual(preview(0).spotlights.map(entry => entry.track), [song(102), song(2)]);
  assert.deepEqual(preview(0, 1).spotlights.map(entry => entry.source), ["newSongs", "forYou"]);
  const seen = new Set<string>();
  let offset = 0;
  do {
    const { rows, next } = preview(offset).recommended;
    assert.equal(rows.filter(track => input.forYou.includes(track)).length, rows.length === 12 ? 7 : 2);
    assert.ok(rows.some(track => input.ranking.includes(track)));
    for (const track of rows) {
      assert.ok(!owned.has(track.bvid.toLowerCase()) && !seen.has(track.bvid));
      seen.add(track.bvid);
    }
    offset = next;
  } while (offset);
  assert.equal(seen.size, 55);
  assert.equal(homeContent({ ...home, known: input.known, ranking: [song(101)] }).spotlights.length, 0);
  assert.equal(homeContent({ ...input, forYou: [] }).recommended.rows.length, 12);
});
