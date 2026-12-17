import assert from "node:assert/strict";
import { test } from "node:test";
import { discoveryContent, diverseDiscoveryContent, parseDisplayTitle } from "../ui/features/home/discover-content.ts";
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

test("home discovery previews preserve spotlight rotation, source indices and the default projection", () => {
  const input = { ...home, forYou: songs(1, 20), ranking: songs(21, 12), newSongs: songs(33, 12), spotlightBvid: song(34).bvid };
  const before = discoveryContent(input);
  const result = diverseDiscoveryContent(input);
  assert.deepEqual(result.spotlight, before.spotlight);
  assert.deepEqual(result.nextSpotlight, before.nextSpotlight);
  assert.deepEqual(result.newSongs.map(row => row.index), [0, 2, 3, 4, 5, 6]);
  assert.deepEqual(result.ranking.map(row => row.index), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(result.recommended.rows.slice(0, 6), [song(1), song(27), song(40), song(2), song(28), song(41)]);
  assert.equal(result.recommended.rows.length, 12);
  assert.equal(result.recommended.canRotate, true);
  const next = diverseDiscoveryContent({ ...input, recommendationOffset: result.recommended.next });
  assert.notDeepEqual(next.recommended.rows, result.recommended.rows);
  assert.deepEqual(discoveryContent(input), before);
  assert.equal(diverseDiscoveryContent(home).spotlight, undefined);
  assert.deepEqual(diverseDiscoveryContent(home).recommended, { rows: [], next: 0, canRotate: false });
});

test("soft title and uploader limits defer duplicates, never repeat BV or combine unknown uploaders", () => {
  const first = song(1, " A ", "【无损】歌手 - 夜曲");
  const duplicate = song(2, "B", "歌手／夜曲[4K]");
  const others = songs(5, 10).map((track, i) => ({ ...track, uploader: i % 2 ? "" : "未知 UP 主" }));
  const forYou = [song(0), first, duplicate, song(3, "a"), song(4, "A"), { ...first, bvid: first.bvid.toLowerCase() }, ...others];
  const result = diverseDiscoveryContent({ ...home, forYou });
  assert.deepEqual(result.recommended.rows, [first, ...others, duplicate]);
  assert.equal(first.title, "【无损】歌手 - 夜曲");
  const small = diverseDiscoveryContent({ ...home, forYou: forYou.slice(0, 6), newSongs: [song(10, "Z"), song(11, "z"), song(12, "Z")] });
  assert.deepEqual(small.recommended.rows, [first, song(12, "Z"), duplicate, song(3, "a")]);
  assert.deepEqual(small.newSongs.map(row => row.index), [0, 1]);
});

test("channel reservations yield only for shortages and pagination uses the filtered pool", () => {
  const tracks = [song(1), song(2, "作者1"), ...songs(3, 5)];
  const channel = { ...home.channels.acg, tracks, pages: [2], order: "playCount" as const };
  const input = { ...home, channels: { ...home.channels, acg: channel }, forYou: [song(0), ...tracks.slice(0, 5), ...songs(20, 12)] };
  const result = diverseDiscoveryContent(input);
  assert.deepEqual(result.recommended.rows, songs(20, 12));
  assert.equal(result.available, 7);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.sorted, [...tracks].reverse());
  assert.deepEqual(result.batch.rows, [song(1), ...songs(3, 4)]);
  assert.equal(result.batch.next, 6);
  const next = diverseDiscoveryContent({ ...input, channels: { ...input.channels, acg: { ...channel, offset: 6 } } });
  assert.deepEqual(next.batch.rows[0], song(7));
  assert.equal(next.batch.next, 0);
  const scarce = diverseDiscoveryContent({ ...input, forYou: [song(0), song(1)], ranking: [song(3)] });
  assert.deepEqual(scarce.recommended.rows, [song(1), song(3)]);
  assert.equal(scarce.available, 5);
});

test("rotation disables dead clicks when only reserved tracks remain and advances past deferred tracks", () => {
  const reservedTrack = song(2);
  const forYou = [song(1), reservedTrack, ...songs(3, 12)];
  const channel = { ...home.channels.acg, tracks: [reservedTrack] };
  const exact = diverseDiscoveryContent({ ...home, forYou, channels: { ...home.channels, acg: channel } });
  assert.equal(exact.recommended.rows.length, 12);
  assert.equal(exact.recommended.canRotate, false);
  assert.equal(exact.recommended.next, 0);

  const deferred = song(31, "重复作者");
  const poolWithDeferred = [song(30, "重复作者"), deferred, ...songs(32, 11)];
  const firstBatch = diverseDiscoveryContent({ ...home, forYou: [song(0), ...poolWithDeferred] });
  assert.equal(firstBatch.recommended.canRotate, true);
  assert.equal(firstBatch.recommended.next, 1);
  const secondBatch = diverseDiscoveryContent({ ...home, forYou: [song(0), ...poolWithDeferred], recommendationOffset: firstBatch.recommended.next });
  assert.equal(secondBatch.recommended.rows[0].bvid, deferred.bvid);
});
