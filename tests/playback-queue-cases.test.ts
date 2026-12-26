import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import {
  createPlaybackQueueActions, initialPlaybackQueueState, libraryQueueEntries, playbackQueueEntries, playbackTraversal, sameQueue,
  type PlaybackQueueSnapshot,
} from "../ui/features/playback/playback-queue-state.ts";
import * as selection from "../ui/features/pages/page-selection.ts";
import { collection, collectionEntry, videoEntry } from "./helpers/collections.ts";

// 仅在核对桌面规则改动后用 node tests/playback-queue-cases.test.ts --generate 更新。
const file = new URL("./fixtures/playback-queue-cases.json", import.meta.url);
const pages = [1, 2, 3, 4].map(page => ({ page, cid: page * 11, part: "P" + page, durationSeconds: 60 }));
const data = collection(3);
const [a, b, c] = data.snapshot.items;
const [group, video] = libraryQueueEntries([collectionEntry(data), videoEntry(b)]);
const blocked = (...ids: number[]) => new Map([[a.bvid.toLowerCase(), new Set(ids)]]);
const prefs = (limit = 0, order = "random") => ({ order, limit });
const modes = ["sequence", "list", "single"].map(id => ({ id }));
type Step = { action: string; args: unknown[]; random: number[]; result: unknown; state: PlaybackQueueSnapshot };
type Scenario = { name: string; initial: PlaybackQueueSnapshot; steps: Step[] };

function scenario(name: string, draw = () => 0) {
  const initial = initialPlaybackQueueState();
  let state: PlaybackQueueSnapshot = initial;
  const queue = createPlaybackQueueActions(() => state, next => { state = next; });
  const actions = {
    ...queue,
    sameQueue: (other: PlaybackQueueSnapshot) => sameQueue(state, other),
    replaceLibrary: (entries: CommandContract.LibraryEntry[]) => queue.replaceQueue(libraryQueueEntries(entries), "favorites"),
    normalizePrefs: selection.normalizeShuffleCollectionPrefs,
    findPage: (items: typeof pages, start: number, direction: number, ids: number[]) =>
      selection.findEnabledPageIndex(items, start, direction, page => ids.includes(page.cid)),
    pickPage: (items: typeof pages, ids: number[], random: () => number) =>
      selection.pickRandomEnabledPageIndex(items, page => ids.includes(page.cid), random),
  };
  const steps: Step[] = [];
  let random: number[] = [];
  const rng = () => { const value = draw(); random.push(value); return value; };
  function step<K extends keyof typeof actions>(action: K, ...args: Parameters<typeof actions[K]>) {
    const result: unknown = Reflect.apply(actions[action], undefined, args);
    // 只记录实际消耗的随机数，Rust 多抽或少抽一次都应失败。
    const inputs = args.filter(arg => arg !== rng).map(arg => {
      if (arg instanceof Map) return Object.fromEntries([...arg].map(([key, ids]) => [key, [...ids]]));
      return typeof arg === "function" ? arg() : arg;
    });
    steps.push({ action, args: inputs, random, result: result ?? null, state });
    random = [];
  }
  const done = (): Scenario => ({ name, initial, steps });
  return { step, rng, read: () => state, done };
}

function generate() {
  const cases: Scenario[] = [];
  {
    const { step, rng, done } = scenario("分 P 起点、边界、全部禁用和偏好精确值", () => 0.9999);
    for (const value of [null, "", "03", "2", "1", "3", "5", "10"]) step("normalizePrefs", "sequential", value);
    step("normalizePrefs", "Sequential", "all");
    step("normalizePrefs", null, null);
    for (const [start, direction] of [[0, 1], [3, -1], [-1, -1], [4, 1]]) step("findPage", pages, start, direction, [11, 22]);
    step("findPage", pages, 0, 1, [11, 22, 33, 44]);
    step("pickPage", [], [], rng);
    step("pickPage", pages, [11, 22, 33, 44], rng);
    step("pickPage", pages, [22, 44], rng);
    cases.push(done());
  }
  {
    const { step, rng, done } = scenario("空队列、来源、封面、统计数和保存格式");
    step("activeTrack");
    step("nextNavigation", false, false, rng);
    step("previousNavigation", []);
    step("appendVideos", [a], rng);
    step("takeRandomNext", rng);
    for (const source of ["search", "ranking", "recommendation", "favorites", "playlist", "collection", "direct"]) {
      step("replaceQueue", [a], source, 9, "list");
    }
    const input = { ...a, bvid: " BV0000000001 ", playCount: 1.5, pubdate: -2, durationSeconds: 2.5,
      entryId: "", thumbnailUrl: " HTTP://I0.HDSLB.COM/path@1/p@2@3?q=@2#hash ", musicMetadata: { title: "歌", artist: "歌手" } };
    const other = { ...b, playCount: -1, pubdate: 4.8, durationSeconds: -4, thumbnailUrl: "//i0.biliimg.com/p@90" };
    step("replaceQueue", [input, other, { ...c, thumbnailUrl: "http://test.invalid/path@a" }], "playlist", 8, "list");
    step("restoreSelection", -1);
    step("activeTrack");
    step("persistedQueue");
    step("restoreSelection", 0.5);
    step("restoreSelection", 99);
    step("fillTrackMetadata", 2, { title: "更新", uploader: "", durationSeconds: 0 });
    step("setDisplayTrack", { ...a, hasCurrent: true });
    step("resetPage");
    step("setDisplayTrack", null);
    step("replaceQueue", [{ bvid: " BV0000000001 " } as CommandContract.TrackSnapshotInput], "collection", 17);
    step("appendSearchQueue", [other], 17, rng, "collection");
    cases.push(done());
  }
  {
    const { step, rng, read, done } = scenario("数字历史、缺失 CID 和同 BV 分 P 历史");
    step("replaceQueue", [a, b, c]);
    step("selectIndex", 1, false, null);
    // 旧版的历史只保存下标。
    const legacy = { ...read(), shuffle: true, history: [2, { index: 1, cid: 999 }, { index: 1, cid: 11, pageLevel: true }] };
    step("restoreQueue", legacy as PlaybackQueueSnapshot);
    step("previousNavigation", pages);
    step("previousNavigation", pages);
    step("changeShuffle", false, rng);
    step("previousNavigation", pages);
    cases.push(done());
  }
  {
    const { step, rng, done } = scenario("搜索分页和随机耗尽、列表重抽、单曲失败");
    step("replaceQueue", [a, b, c], "search", 7);
    step("removeNonCurrentEntry", 0);
    step("selectIndex", 0, false, null);
    step("changeShuffle", true, rng);
    for (const i of [1, 2]) {
      step("nextNavigation", false, false, rng);
      step("selectIndex", i, true, null);
    }
    step("nextNavigation", false, false, rng);
    step("appendSearchQueue", [a], -1, rng);
    step("appendSearchQueue", [a], 7, rng, "collection");
    step("appendSearchQueue", [], 7, rng);
    step("appendSearchQueue", [video, c], 7, rng);
    step("markPlayed", 3);
    step("takeRandomNext", rng);
    step("cycleLoop", modes);
    step("nextNavigation", false, false, rng);
    step("resetRandom", rng);
    step("cycleLoop", modes);
    step("nextNavigation", true, false, rng);
    step("nextNavigation", true, true, rng);
    step("changeShuffle", false, rng);
    step("previousNavigation", []);
    step("previousNavigation", []);
    step("previousNavigation", []);
    step("clearQueue");
    step("replaceQueue", [a, b]);
    step("selectIndex", 0, false, null);
    step("nextNavigation", true, false, rng);
    step("nextNavigation", true, true, rng);
    step("nextNavigation", false, false, rng);
    step("cycleLoop", modes);
    step("cycleLoop", modes);
    step("previousNavigation", []);
    step("selectIndex", 1, false, null);
    step("nextNavigation", true, false, rng);
    step("removeCurrentEntry", rng);
    for (const shuffle of [false, true]) {
      step("changeShuffle", shuffle, rng);
      step("nextNavigation", true, false, rng);
      step("nextNavigation", true, true, rng);
    }
    step("removeCurrentEntry", rng);
    step("clearQueue");
    cases.push(done());
  }
  {
    const draws = [0.9, 0];
    const { step, rng, done } = scenario("分 P 禁用变化、回退、限额、切 BV 重开一轮", () => draws.shift() ?? 0);
    step("replaceQueue", [a, b]);
    step("selectIndex", 0, false, null);
    step("advancePage", pages, blocked(22, 33), rng, () => prefs());
    step("retreatPage", pages, blocked(11, 22, 33));
    step("retreatPage", pages, blocked(22, 33));
    step("retreatPage", pages, blocked());
    step("changeShuffle", true, rng);
    step("advancePage", pages, blocked(22), rng, () => prefs());
    step("previousNavigation", pages);
    step("advancePage", pages, blocked(22), rng, () => prefs(1));
    step("advancePage", pages, blocked(22), rng, () => prefs());
    step("advancePage", pages, blocked(), rng, () => prefs());
    step("selectIndex", 1, true, 33);
    step("selectPage", 2);
    for (let i = 0; i < 4; i++) step("advancePage", pages, blocked(), rng, () => prefs(10));
    step("changeShuffle", false, rng);
    step("previousNavigation", pages);
    step("selectIndex", 0, false, null);
    step("resetPage");
    step("changeShuffle", true, rng);
    step("advancePage", pages, blocked(), rng, () => prefs(), false);
    step("advancePage", pages, blocked(33, 44), rng, () => prefs());
    step("restoreTraversal", { loopMode: "single", shuffle: true, randomRemaining: [], history: [],
      randomPageRound: { bvid: b.bvid, remaining: [], playedCount: 9 } });
    step("resetPage");
    for (let i = 0; i < 3; i++) step("advancePage", pages, blocked(22), rng, () => prefs(3, "sequential"));
    cases.push(done());
  }
  for (const [shuffle, order, limit] of [[false, "random", 1], [false, "sequential", 0], [true, "random", 0],
    [true, "sequential", 1], [true, "sequential", 3], [true, "random", 5], [true, "sequential", 10]] as const) {
    const { step, rng, done } = scenario(`合集轮次 ${shuffle} ${order} ${limit}`);
    const frozen = collection(Math.max(3, limit + 1));
    step("replaceQueue", [group], "favorites");
    step("selectIndex", 0, false, null);
    step("changeShuffle", shuffle, rng);
    step("freezeCollection", frozen, order, rng);
    const count = shuffle && limit ? limit : frozen.videoCount;
    for (let i = 0; i < count; i++) {
      step("settleCollectionUnit");
      step("advanceCollection", [], blocked(), rng, prefs(limit, order), 11, true);
    }
    cases.push(done());
  }
  {
    const { step, rng, read, done } = scenario("合集成员、跨 BV 分 P 额度、历史与恢复");
    step("replaceLibrary", [collectionEntry(data), videoEntry(b)]);
    step("appendSearchQueue", [c], 1, rng);
    step("replaceQueue", [group, video, c], "favorites");
    step("selectIndex", 0, false, null);
    step("changeShuffle", true, rng);
    step("freezeCollection", data, "sequential", rng);
    step("fillTrackMetadata", 0, { title: "第一首" });
    step("settleCollectionUnit", 11);
    const next = () => step("advanceCollection", pages.slice(0, 3), blocked(22), rng, prefs(3, "sequential"), 11, true);
    next();
    step("settleCollectionUnit", 33);
    step("previousNavigation", pages);
    step("settleCollectionUnit", 11);
    next();
    step("settleCollectionUnit", 33);
    next();
    step("settleCollectionUnit", 11);
    next();
    step("selectCollectionPage", 1, 11, true);
    step("selectIndex", 1, true, 22);
    step("selectIndex", 2, true, null);
    step("selectIndex", 0, true, 44);
    const before = read();
    step("clearQueue");
    step("restoreQueue", before);
    step("persistedQueue");
    step("persistedTraversal");
    step("replaceQueue", playbackQueueEntries(before));
    step("restoreSelection", before.currentIndex);
    step("restoreTraversal", playbackTraversal(before));
    step("previousNavigation", []);
    step("previousNavigation", []);
    step("previousNavigation", []);
    step("selectIndex", 0, false, null, false);
    step("activeTrack");
    step("previousNavigation", pages);
    step("previousNavigation", pages);
    step("activeTrack");
    cases.push(done());
  }
  {
    const { step, rng, done } = scenario("合集刷新丢失成员、取消不入历史、失败只结算一次");
    step("replaceQueue", [group]);
    step("selectIndex", 0, false, null);
    step("changeShuffle", true, rng);
    step("advanceCollection", [], blocked(), rng, prefs(), 11, true);
    step("freezeCollection", { ...data, videoCount: 2, snapshot: { ...data.snapshot, items: [b, c] } }, "sequential", rng);
    step("previousNavigation", []);
    step("fillTrackMetadata", 0, { title: "历史曲目", thumbnailUrl: "", uploader: "更新", durationSeconds: 70 });
    step("activeTrack");
    step("advanceCollection", [], blocked(), rng, prefs(1), null, false);
    step("settleCollectionUnit");
    step("settleCollectionUnit");
    step("advanceCollection", [], blocked(), rng, prefs(1), null, false);
    cases.push(done());
  }
  {
    const { step, rng, done } = scenario("父项移动、合集和视频相邻去重、历史随位置调整");
    step("replaceQueue", [a, group, b, a], "search", 19);
    step("selectIndex", 1, false, null);
    const history = [0, 1, 2, 3].map(index => ({ index, cid: index + 1, track: b, pageLevel: index === 1 }));
    step("restoreTraversal", { shuffle: false, loopMode: "sequence", randomRemaining: [3, 0, 2], history, randomPageRound: null });
    for (const [from, to] of [[0, 0], [4, 1], [0, 3], [3, 0], [1, 2], [2, 1]]) step("moveParent", from, to);
    step("changeShuffle", true, rng);
    step("moveParent", 0, 1);
    step("selectIndex", 0, true, 22);
    step("markPlayed", 0);
    step("setDisplayTrack", { ...a, hasCurrent: true });
    step("insertNextVideo", group);
    step("insertNextVideo", a);
    step("insertNextVideo", { ...a, bvid: a.bvid.toLowerCase() });
    step("insertNextVideo", group);
    step("insertNextVideo", group);
    for (const i of [0, -1, 1.5, 7, 1, 3, 2]) step("removeNonCurrentEntry", i);
    step("appendVideos", [], rng);
    step("appendVideos", [a, b, group], rng);
    cases.push(done());
  }
  for (const [index, loopMode, shuffle, remaining] of [
    [1, "sequence", false, []], [1, "single", false, []], [3, "sequence", false, []],
    [3, "list", false, []], [1, "sequence", true, [2, 3, 0]], [1, "sequence", true, []], [1, "list", true, []],
  ] as const) {
    const { step, rng, done } = scenario(`移除当前项 ${index} ${loopMode} ${shuffle} [${remaining}]`);
    step("replaceQueue", [a, group, b, c], "search", 10);
    step("selectIndex", index, false, null);
    step("restoreTraversal", { loopMode, shuffle, randomRemaining: remaining, history: [{ index, cid: 11 }, { index: 2, cid: 22 }],
      randomPageRound: { bvid: a.bvid, playedCount: 1, remaining: [1] } });
    step("removeCurrentEntry", rng);
    cases.push(done());
  }
  {
    const { step, rng, read, done } = scenario("撤销保留期间的播放、随机切换与来源变化", () => 0.99);
    step("replaceQueue", collection(6).snapshot.items, "playlist", null, "list");
    step("selectIndex", 1, false, null);
    step("changeShuffle", true, rng);
    step("takeRandomNext", rng);
    step("selectIndex", 5, true, null);
    const before = read();
    step("removeNonCurrentEntry", 3);
    step("removeNonCurrentEntry", 1);
    step("takeRandomNext", rng);
    step("selectIndex", 2, true, null);
    step("reinsert", before, [1, 3]);
    step("sameQueue", before);
    step("changeShuffle", false, rng);
    const sequential = read();
    step("removeNonCurrentEntry", 0);
    step("insertNextVideo", a);
    step("changeShuffle", true, rng);
    step("reinsert", sequential, [0]);
    step("sameQueue", sequential);
    cases.push(done());
  }
  {
    let seed = 0x5eeda11;
    const draw = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const pick = (count: number) => Math.floor(draw() * count);
    const { step, rng, read, done } = scenario("固定种子 0x5eeda11 随机操作 320 步", draw);
    const entries = [a, b, c, group];
    for (let i = 0; i < 320; i++) {
      const { queue, currentIndex, shuffle, currentPageIndex } = read();
      if (!queue.length) { step("replaceQueue", [a, b, c]); continue; }
      const index = pick(queue.length), cid = pages[currentPageIndex].cid;
      if (currentIndex < 0) { step("selectIndex", index, false, null); continue; }
      switch (pick(17)) {
        case 0: step("changeShuffle", !shuffle, rng); break;
        case 1: step("cycleLoop", modes); break;
        case 2: step("markPlayed", index); break;
        case 3: step("moveParent", currentIndex, index); break;
        case 4: step("removeNonCurrentEntry", index); break;
        case 5: step("removeCurrentEntry", rng); break;
        case 6: step("insertNextVideo", entries[pick(4)]); break;
        case 7: step("appendVideos", [entries[pick(4)]], rng); break;
        case 8: step("previousNavigation", pages); break;
        case 9: step("nextNavigation", !!pick(2), !!pick(2), rng); break;
        case 10: step("selectPage", pick(4)); break;
        case 11: step("advancePage", pages, blocked(pages[pick(4)].cid), rng, () => prefs(3)); break;
        case 12: step("retreatPage", pages, blocked(22)); break;
        case 13: step("advanceCollection", pages, blocked(), rng, prefs(), cid, true); break;
        case 14: step("settleCollectionUnit", cid); break;
        case 15: step("resetRandom", rng); break;
        default: step("selectIndex", index, true, cid);
      }
    }
    cases.push(done());
  }
  return cases;
}

const generated = generate();
if (process.argv.includes("--generate")) {
  writeFileSync(file, "[\n" + generated.map(({ name, initial, steps }) =>
    `{"name":${JSON.stringify(name)},"initial":${JSON.stringify(initial)},"steps":[\n${steps.map(step => JSON.stringify(step)).join(",\n")}\n]}`
  ).join(",\n") + "\n]\n");
}
const expected: Scenario[] = JSON.parse(readFileSync(file, "utf8"));
test("共用用例覆盖全部队列操作", () => {
  assert.deepEqual(expected.map(c => c.name), generated.map(c => c.name));
  const actions = createPlaybackQueueActions(initialPlaybackQueueState, () => {});
  const covered = new Set(expected.flatMap(c => c.steps.map(s => s.action)));
  for (const action of Object.keys(actions)) assert.ok(covered.has(action), action);
});
for (const [i, { name, initial, steps }] of generated.entries()) {
  test(name, () => {
    assert.deepEqual(initial, expected[i].initial);
    assert.equal(steps.length, expected[i].steps.length);
    for (const [j, step] of steps.entries()) {
      assert.deepEqual(JSON.parse(JSON.stringify(step)), expected[i].steps[j], `第 ${j + 1} 步 ${step.action}`);
    }
  });
}
