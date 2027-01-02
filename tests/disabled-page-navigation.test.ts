import { createControllerContext as createQueueContext } from "./helpers/controller-context.ts";
const settingsAdapterSource = readFileSync(path.join(import.meta.dirname, "../ui/features/settings/settings-adapter.ts"), "utf8");
import nodePath from "node:path";
import { sourceSlice } from "./helpers/source-slice.ts";
import assert from "node:assert/strict";
import { readFileSync } from "./helpers/module-syntax.ts";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(path.join(import.meta.dirname, "../ui/app/main.ts"), "utf8");
const core = readFileSync(path.join(import.meta.dirname, "../ui/features/playback/playback-core.ts"), "utf8").replace(/\r\n/g, "\n");
const trackUtils = readFileSync(path.join(import.meta.dirname, "../ui/shared/track-utils.ts"), "utf8");
const policy = readFileSync(nodePath.join(import.meta.dirname, '../ui/features/playback/playback-policy.ts'), 'utf8');
const pageSelection = readFileSync(path.join(import.meta.dirname, "../ui/features/pages/page-selection.ts"), "utf8");
const lookupSource = pageSelection + settingsAdapterSource + sourceSlice(policy, "ui/features/playback/playback-policy.ts", "function readShuffleCollectionPrefs(", "function shouldRecoverAudio(");
const navigationSource = sourceSlice(core, "ui/features/playback/playback-core.ts", "function advancePageWithinCurrentBv(", "function playNext(");
const trackSource = sourceSlice(core, "ui/features/playback/playback-core.ts", "async function loadCurrentTrack(", "async function resumePendingPlayback(");
const bvid = "BV1GF4X6MEb1";
type Page = { cid: number; page: number; part: string; durationSeconds: number };
type History = { index: number; cid: number; pageLevel?: boolean };
type LoadOptions = { keepPage?: boolean; skipFailed?: boolean; randomStartPage?: boolean; preserveFailureStreak?: boolean };
const pages = [1, 2, 3, 4].map((cid) => ({ cid, page: cid, part: `P${cid}`, durationSeconds: 10 }));

test("page lookup includes its start index and scans in either direction", () => {
  const context = createQueueContext({});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + lookupSource, context);
  const find = vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "findEnabledPageIndex", context);
  assert.equal(find(pages, 0, 1, (page: Page) => page.cid === 1), 1);
  assert.equal(find(pages, 3, -1, (page: Page) => page.cid === 3), 3);
  assert.equal(find(pages, 1, 1, (page: Page) => page.cid === 2 || page.cid === 3), 3);
  assert.equal(find(pages, 0, 1, () => false), 0);
});

test("page lookup returns -1 at either edge and when every page is disabled", () => {
  const context = createQueueContext({});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + lookupSource, context);
  const find = vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "findEnabledPageIndex", context);
  assert.equal(find(pages, pages.length, 1, () => false), -1);
  assert.equal(find(pages, -1, -1, () => false), -1);
  assert.equal(find(pages, 0, 1, () => true), -1);
});

test("random page lookup selects uniformly among enabled pages", () => {
  const context = createQueueContext({});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + lookupSource, context);
  const pick = vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "pickRandomEnabledPageIndex", context);
  assert.equal(pick(pages, (page: Page) => page.cid === 2, () => 0), 0);
  assert.equal(pick(pages, (page: Page) => page.cid === 2, () => 0.9999), 3);
  assert.equal(pick(pages, (page: Page) => page.cid !== 2, () => 0.9999), 1);
  assert.equal(pick(pages, () => true, () => 0), -1);
  assert.equal(pick([], () => false, () => 0), -1);
  assert.equal(pick([pages[0]], () => false, () => 0.9999), 0);
});

test("random page round excludes current and disabled pages, including pages disabled later", () => {
  const context = createQueueContext({});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + lookupSource, context);
  const build = vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "buildRandomPageRound", context);
  const take = vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "takeRandomPageFromRound", context);
  const remaining = Array.from(build(pages, 0, (page: Page) => page.cid === 4));
  assert.deepEqual(remaining, [1, 2]);
  const first = take(remaining, () => false, () => 0);
  assert.equal(first.index, 1);
  assert.deepEqual(Array.from(first.remaining), [2]);
  const disabledLater = take(first.remaining, (index: number) => index === 2, () => 0.9999);
  assert.equal(disabledLater.index, -1);
  assert.deepEqual(Array.from(disabledLater.remaining), []);
  assert.equal(take([], () => false, () => 0).index, -1);
  assert.equal(take([1, 2, 3], () => false, () => 0.9999).index, 3);
});

test("shuffle collection preferences accept only exact stored values", () => {
  const context = createQueueContext({});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + lookupSource, context);
  const normalize = context.normalizeShuffleCollectionPrefs;
  assert.deepEqual({ ...normalize("random", "all") }, { order: "random", limit: 0 });
  for (const [stored, limit] of [["1", 1], ["3", 3], ["5", 5], ["10", 10]]) {
    assert.deepEqual({ ...normalize("sequential", stored) }, { order: "sequential", limit });
  }
  for (const value of [null, "", "RANDOM", "Sequential", "garbage"]) {
    assert.equal(normalize(value, "all").order, "random");
  }
  for (const value of [null, "", "ALL", "03", "2", 3]) {
    assert.equal(normalize("random", value).limit, 0);
  }
});

function navigationContext(disabledCids: Iterable<number>, loopMode = "sequence") {
  const loads: LoadOptions[] = [];
  const handlers: Record<string, (...args: unknown[]) => unknown> = {};
  const state: { queue: { bvid: string }[]; currentIndex: number; currentPages: Page[]; currentPageIndex: number; currentDisplayTrack: object | null; loopMode: string; history: History[]; activeAudioVersion: number; requestVersion: number; activeAudioUrl: string; audioActivatedAt: number; shuffle?: boolean } = {
    queue: [{ bvid }], currentIndex: 0, currentPages: pages,
    currentPageIndex: 0, currentDisplayTrack: {}, loopMode, history: [],
    activeAudioVersion: 7, requestVersion: 7, activeAudioUrl: "audio-url", audioActivatedAt: 0,
  };
  const context = createQueueContext({
    randomPageRound: null,
    playerState: state,
    libraryState: { disabledPages: new Map([[bvid.toLowerCase(), new Set(disabledCids)]]) },
    hasMultipleCurrentPages: () => true,
    loadCurrentTrack: (options: LoadOptions) => loads.push(options),

    clearPendingResume() {}, clearPlaybackNotice() {},
    playNext: () => { throw Error("unexpected queue navigation"); },
    playPrevious: () => { throw Error("unexpected queue navigation"); },
    previousButton: { addEventListener: (_: unknown, handler: (...args: unknown[]) => unknown) => { handlers.previous = handler; } },
    nextButton: { addEventListener: (_: unknown, handler: (...args: unknown[]) => unknown) => { handlers.next = handler; } },
    audio: { ended: true, currentSrc: "audio-url", addEventListener: (_: unknown, handler: (...args: unknown[]) => unknown) => { handlers.ended = handler; } },
    currentVideoPage: () => state.currentPages[state.currentPageIndex],
    isLoudnessEnabled: () => false,
  });
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + lookupSource + navigationSource, context);
  return { context, state, loads, handlers };
}

test("manual next and previous skip consecutive disabled pages", () => {
  const { context, state, loads, handlers } = navigationContext([2, 3]);
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + sourceSlice(source, "ui/app/main.ts", "installPlaybackCallbacks({", "initPlaybackResume();"), context);
  handlers.next();
  assert.equal(state.currentPageIndex, 3);
  handlers.previous();
  assert.equal(state.currentPageIndex, 0);
  assert.equal(loads.length, 2);
});

test("natural end skips disabled pages, while single loop repeats the current page", () => {
  const { context, state, loads, handlers } = navigationContext([1, 2, 3]);
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + sourceSlice(source, "ui/app/main.ts", "audio.addEventListener(\"ended\"", "initPlaybackPersistenceAndCache();"), context);
  handlers.ended({ timeStamp: 1 });
  assert.equal(state.currentPageIndex, 3);
  assert.equal(loads.length, 1);

  context.seedQueue({loopMode:"single"});
  handlers.ended({ timeStamp: 2 });
  assert.equal(state.currentPageIndex, 3);
  assert.equal(loads.length, 2);
});

test("failed-page advancement skips disabled pages even in single loop", () => {
  const { context, state } = navigationContext([2, 3], "single");
  assert.equal(context.advancePageWithinCurrentBv({ automatic: true, skipFailed: true }), true);
  assert.equal(state.currentPageIndex, 3);
});

test("random mode with multiple queue items plays every other page once before leaving", () => {
  const { context, state, loads } = navigationContext([]);
  context.seedQueue({shuffle:true});
  context.seedQueue({queue:[...state.queue,{ bvid: "BV1rW4y1Q7o7" }]});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0", context);
  assert.equal(context.advancePageWithinCurrentBv(), true);
  assert.equal(state.currentPageIndex, 1);
  assert.equal(context.advancePageWithinCurrentBv({ automatic: true }), true);
  assert.equal(state.currentPageIndex, 2);
  assert.equal(context.advancePageWithinCurrentBv({ automatic: true, skipFailed: true }), true);
  assert.equal(state.currentPageIndex, 3);
  assert.equal(context.advancePageWithinCurrentBv(), false);
  assert.equal(loads.length, 3);
});

test("a randomly selected start page stays out of its first page round", () => {
  const { context, state } = navigationContext([]);
  context.seedQueue({shuffle:true});
  context.seedQueue({queue:[...state.queue,{ bvid: "BV1rW4y1Q7o7" }]});
  context.seedQueue({currentPageIndex:context.pickRandomEnabledPageIndex(pages, () => false, () => 0.6)});
  assert.equal(state.currentPageIndex, 2);
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0", context);
  const visited: number[] = [];
  for (let step = 0; step < 3; step += 1) {
    assert.equal(context.advancePageWithinCurrentBv(), true);
    visited.push(state.currentPageIndex);
  }
  assert.deepEqual(visited, [0, 1, 3]);
  assert.equal(context.advancePageWithinCurrentBv(), false);
});

test("random mode still repeats the current page in automatic single loop", () => {
  const { context, state, loads } = navigationContext([], "single");
  context.seedQueue({shuffle:true});
  context.seedQueue({currentPageIndex:2});
  assert.equal(context.advancePageWithinCurrentBv({ automatic: true }), true);
  assert.equal(state.currentPageIndex, 2);
  assert.equal(loads.length, 1);
  assert.equal(loads[0].keepPage, true);
  context.seedQueue({queue:[...state.queue,{ bvid: "BV1rW4y1Q7o7" }]});
  assert.equal(context.advancePageWithinCurrentBv({ automatic: true }), true);
  assert.equal(state.currentPageIndex, 2);
  assert.equal(loads.length, 2);
});

test("single-item random queue advances each enabled page once, then exits the round", () => {
  const { context, state, loads } = navigationContext([]);
  context.seedQueue({shuffle:true});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0", context);
  assert.equal(context.advancePageWithinCurrentBv(), true);
  assert.equal(state.currentPageIndex, 1);
  context.seedQueue({currentDisplayTrack:{}});
  context.libraryState.disabledPages.get(bvid.toLowerCase()).add(3);
  assert.equal(context.advancePageWithinCurrentBv({ automatic: true, skipFailed: true }), true);
  assert.equal(state.currentPageIndex, 3);
  assert.equal(context.advancePageWithinCurrentBv(), false);
  assert.equal(state.currentPageIndex, 3);
  assert.equal(loads.length, 2);
  assert.equal(state.currentDisplayTrack, null);
});

test("single-item random queue discards a round belonging to another BV", () => {
  const { context, state } = navigationContext([]);
  context.seedQueue({shuffle:true});
  context.seedQueue({randomPageRound:{ bvid: "BV1rW4y1Q7o7", remaining: [] }});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0", context);
  assert.equal(context.advancePageWithinCurrentBv(), true);
  assert.equal(context.randomPageRound.bvid, bvid);
  assert.equal(state.currentPageIndex, 1);
});

test("random collection limit counts the opening page and stops after the chosen total", () => {
  for (const [limit, successfulMoves] of [["1", 0], ["3", 2], ["10", 3]] as [string, number][]) {
    const { context, state } = navigationContext([]);
    context.seedQueue({shuffle:true});
    context.localStorage = { getItem: (key: string) => key.endsWith("limit") ? limit : "random" };
    vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0", context);
    for (let step = 0; step < successfulMoves; step += 1) {
      assert.equal(context.advancePageWithinCurrentBv({ automatic: true, skipFailed: true }), true);
    }
    assert.equal(context.advancePageWithinCurrentBv(), false);
    assert.equal(state.history.length, successfulMoves);
  }
});

test("sequential collection order skips disabled pages, records history, and obeys the limit", () => {
  const { context, state } = navigationContext([2]);
  context.seedQueue({shuffle:true});
  context.localStorage = { getItem: (key: string) => key.endsWith("order") ? "sequential" : "3" };
  assert.equal(context.advancePageWithinCurrentBv(), true);
  assert.equal(state.currentPageIndex, 2);
  assert.equal(context.advancePageWithinCurrentBv({ automatic: true, skipFailed: true }), true);
  assert.equal(state.currentPageIndex, 3);
  assert.equal(context.advancePageWithinCurrentBv(), false);
  assert.deepEqual(Array.from(state.history, ({ cid, pageLevel }) => ({ cid, pageLevel })),
    [{ cid: 1, pageLevel: true }, { cid: 3, pageLevel: true }]);
});

test("a new BV resets the collection visit count", () => {
  const { context, state } = navigationContext([]);
  context.seedQueue({shuffle:true});
  context.seedQueue({queue:[...state.queue,{ bvid: "BV1rW4y1Q7o7" }]});
  context.localStorage = { getItem: (key: string) => key.endsWith("limit") ? "3" : "random" };
  context.resetCurrentPageState = () => { context.seedQueue({currentPageIndex:0}); };
  context.markRandomIndexPlayed = () => {};
  context.updateQueueUi = () => {};
  context.emitCurrentTrackChanged = () => {};
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0", context);
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + sourceSlice(core, "ui/features/playback/playback-core.ts", "function playQueueIndex(", "function takeRandomNext()"), context);
  assert.equal(context.advancePageWithinCurrentBv(), true);
  const pageRound = (context as { randomPageRound: { playedCount: number } | null }).randomPageRound;
  if (!pageRound) throw new Error("Random page round is missing");
  assert.equal(pageRound.playedCount, 2);
  context.playQueueIndex(1);
  assert.equal(context.randomPageRound, null);
  assert.equal(context.advancePageWithinCurrentBv(), true);
  const nextPageRound = (context as { randomPageRound: { playedCount: number } | null }).randomPageRound;
  if (!nextPageRound) throw new Error("Random page round is missing");
  assert.equal(nextPageRound.playedCount, 2);
});

test("previous within a BV leaves the collection visit count unchanged", () => {
  const { context, state } = navigationContext([]);
  context.seedQueue({shuffle:true});
  context.localStorage = { getItem: (key: string) => key.endsWith("limit") ? "3" : "random" };
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0", context);
  assert.equal(context.advancePageWithinCurrentBv(), true);
  context.seedQueue({history:[...state.history,{ index: 0, cid: 1, pageLevel: true }]});
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + sourceSlice(core, "ui/features/playback/playback-core.ts", "function playPrevious()", "function initPlaybackSearch("), context);
  context.playPrevious();
  assert.equal(state.currentPageIndex, 0);
  if (!context.randomPageRound) throw new Error("Random page round is missing");
  assert.equal(context.randomPageRound.playedCount, 2);
  context.localStorage.getItem = (key: string) => key.endsWith("limit") ? "1" : "random";
  assert.equal(context.advancePageWithinCurrentBv(), false);
});

test("storage read errors use the default random unlimited preference", () => {
  const { context, state } = navigationContext([]);
  context.seedQueue({shuffle:true});
  context.localStorage = { getItem() { throw Error("storage denied"); } };
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0", context);
  for (let step = 0; step < 3; step += 1) {
    assert.equal(context.advancePageWithinCurrentBv(), true);
  }
  assert.equal(context.advancePageWithinCurrentBv(), false);
  assert.equal(state.currentPageIndex, 3);
});

test("only a random next index requests a random start page", () => {
  const calls: { index: number; options: LoadOptions }[] = [];
  const state = { currentIndex: 0, shuffle: true, loopMode: "sequence", queue: [{}, {}], randomRemaining: [1] };
  const context = createQueueContext({
    playerState: state,
    playQueueIndex: (index: number, options: LoadOptions) => calls.push({ index, options }),
  });
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + lookupSource + sourceSlice(core, "ui/features/playback/playback-core.ts", "function playNext(", "function playPrevious("), context);
  assert.equal(context.playNext({ skipFailed: true }), true);
  assert.equal(calls[0].index, 1);
  assert.equal(calls[0].options.randomStartPage, true);
  assert.equal(calls[0].options.preserveFailureStreak, true);

  context.seedQueue({shuffle:false});
  context.playNext();
  assert.equal(calls[1].options.randomStartPage, undefined);

  context.seedQueue({shuffle:true});
  context.seedQueue({loopMode:"single"});
  context.playNext({ automatic: true });
  assert.equal(calls[2].options.randomStartPage, undefined);
});

test("random queue navigation starts at the first enabled page for sequential collections", () => {
  const calls: { index: number; options: LoadOptions }[] = [];
  const context = createQueueContext({
    playerState: { currentIndex: 0, shuffle: true, loopMode: "sequence", queue: [{}, {}], randomRemaining: [1] },
    localStorage: { getItem: (key: string) => key.endsWith("order") ? "sequential" : "all" },
    playQueueIndex: (index: number, options: LoadOptions) => calls.push({ index, options }),
  });
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + lookupSource + sourceSlice(core, "ui/features/playback/playback-core.ts", "function playNext(", "function playPrevious("), context);
  assert.equal(context.playNext(), true);
  assert.equal(calls[0].index, 1);
  assert.equal(calls[0].options.randomStartPage, undefined);
  context.localStorage.getItem = () => { throw Error("storage denied"); };
  context.seedQueue({randomRemaining:[1]});
  assert.equal(context.playNext(), true);
  assert.equal(calls[1].options.randomStartPage, true);
});

test("entering a queue item and toggling shuffle clear the page round", () => {
  const state = { queue: [{ bvid }, { bvid: "BV1rW4y1Q7o7" }], currentIndex: 0,
    history: [], consecutiveResolveFailures: 0, shuffle: false, randomRemaining: [1] };
  const context = createQueueContext({
    randomPageRound: { bvid, remaining: [1] }, playerState: state,
    clearPendingResume() {}, clearPlaybackNotice() {}, resetCurrentPageState() {},
    markRandomIndexPlayed() {}, updateQueueUi() {},
    emitCurrentTrackChanged() {}, currentVideoPage: () => null,
    loadCurrentTrack() {},
  });
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + sourceSlice(core, "ui/features/playback/playback-core.ts", "function playQueueIndex(", "function takeRandomNext()"), context);
  context.playQueueIndex(1);
  assert.equal(context.randomPageRound, null);

  let change: ((...args: unknown[]) => unknown) | undefined;
  context.seedQueue({randomPageRound:{ bvid, remaining: [1] }});
  context.shuffleToggle = { checked: true, addEventListener: (_: unknown, handler: (...args: unknown[]) => unknown) => { change = handler; } };
  context.resetRandomRemaining = () => {};
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + sourceSlice(core, "ui/features/playback/playback-core.ts", "function initPlaybackModes() {", "\n}\n", { endAfterStart: true, includeEnd: true }) + "\ninitPlaybackModes();" + "\n\n", context);
  if (!change) throw new Error("Shuffle change handler is missing");
  change();
  assert.equal(context.randomPageRound, null);
  context.seedQueue({randomPageRound:{ bvid, remaining: [1] }});
  context.shuffleToggle.checked = false;
  if (!change) throw new Error("Shuffle change handler is missing");
  change();
  assert.equal(context.randomPageRound, null);
});

function trackContext(disabledCids: Iterable<number>, videoPages = pages) {
  const prepares: Record<string, unknown>[] = [];
  const notices: string[] = [];
  const nextCalls: LoadOptions[] = [];
  const state = {
    currentIndex: 0, queue: [{ bvid }], requestVersion: 0,
    currentPages: [] as Page[], currentPageIndex: 0, consecutiveResolveFailures: 0,
  };
  const context = createQueueContext({
    playerState: state,
    libraryState: { disabledPages: new Map([[bvid.toLowerCase(), new Set(disabledCids)]]), unavailableBvids: new Map() },
    MAX_CONSECUTIVE_RESOLVE_FAILURES: 5, audio: { pause() {} },
    renderPlaybackTrack() {}, currentTrackSnapshot() {}, buildDisplayTrack: () => null, emitCurrentTrackChanged() {},
    stopAudioElement() {}, searchButton: { disabled: false }, setSearchPlaybackBusy() {}, result: { hidden: true },
    status: { textContent: "" }, console: ({ error() {} } as { error(...args: unknown[]): void }), recoveryPromise: null,
    loadPagesForCurrentVideo: async () => {
      context.getSessionActions().setCurrentPages(videoPages);
      context.seedQueue({currentPageIndex:0});
      return true;
    },
    hasMultipleCurrentPages: () => state.currentPages.length > 1,

    currentVideoPage: () => state.currentPages[state.currentPageIndex],
    currentAudioCacheCid: () => state.currentPages[state.currentPageIndex]?.cid,
    invoke: (command: string, args: Record<string, unknown>) => {
      if (command !== "prepare_audio") throw Error(`unexpected command: ${command}`);
      prepares.push(args);
      return new Promise(() => {});
    },
    advancePageWithinCurrentBv: () => false,
    playNext: (options: LoadOptions) => { nextCalls.push(options); return true; },
    showPlaybackNotice: (message: string) => notices.push(message),
  });
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + sourceSlice(trackUtils, "ui/shared/track-utils.ts", "function playbackFailureMessage(", "function unavailableTrackLocations(") + lookupSource + trackSource, context);
  return { context, state, prepares, notices, nextCalls };
}

test("default start skips disabled opening pages; explicit startPage still plays one", async () => {
  const { context, state, prepares } = trackContext([1, 2]);
  void context.loadCurrentTrack();
  await new Promise(setImmediate);
  assert.equal(state.currentPageIndex, 2);
  assert.equal(prepares[0].cid, 3);

  void context.loadCurrentTrack({ startPage: pages[0] });
  await new Promise(setImmediate);
  assert.equal(state.currentPageIndex, 0);
  assert.equal(prepares[1].cid, 1);
});

test("missing startPage cid falls back to the first enabled page", async () => {
  const { context, state, prepares } = trackContext([1]);
  void context.loadCurrentTrack({ startPage: { cid: 999 } });
  await new Promise(setImmediate);
  assert.equal(state.currentPageIndex, 1);
  assert.equal(prepares[0].cid, 2);
});

test("missing startPage cid with all pages disabled reports the existing error", async () => {
  const { context, prepares } = trackContext([1, 2, 3, 4]);
  let reportedError: unknown;
  context.console.error = (_: unknown, error: unknown) => { reportedError = error; };
  await context.loadCurrentTrack({ startPage: { cid: 999 } });
  assert.equal(prepares.length, 0);
  assert.match(String(reportedError), /all pages disabled by user/);
});

test("matched startPage still plays a disabled page", async () => {
  const { context, state, prepares } = trackContext([1]);
  void context.loadCurrentTrack({ startPage: { cid: 1 } });
  await new Promise(setImmediate);
  assert.equal(state.currentPageIndex, 0);
  assert.equal(prepares[0].cid, 1);
});

test("random start picks an enabled page while default start keeps the first enabled page", async () => {
  const { context, state, prepares } = trackContext([1, 3]);
  vm.runInContext("function getLibrarySnapshot() { return libraryState; }\n" + "Math.random = () => 0.9999", context);
  void context.loadCurrentTrack({ randomStartPage: true });
  await new Promise(setImmediate);
  assert.equal(state.currentPageIndex, 3);
  assert.equal(prepares[0].cid, 4);

  void context.loadCurrentTrack();
  await new Promise(setImmediate);
  assert.equal(state.currentPageIndex, 1);
  assert.equal(prepares[1].cid, 2);
});

test("resume position and missing page metadata bypass default disabled-page selection", async () => {
  const resume = trackContext([1, 2]);
  void resume.context.loadCurrentTrack({ resumePosition: 30 });
  await new Promise(setImmediate);
  assert.equal(resume.prepares[0].cid, 1);

  const missing = trackContext([1, 2, 3, 4], []);
  void missing.context.loadCurrentTrack();
  await new Promise(setImmediate);
  assert.equal(missing.prepares[0].cid, null);
});

test("all-disabled videos use the existing failure counter and stop at five", async () => {
  const { context, state, prepares, notices, nextCalls } = trackContext([1, 2, 3, 4]);
  for (let attempt = 0; attempt < 5; attempt += 1) await context.loadCurrentTrack();
  assert.equal(prepares.length, 0);
  assert.equal(state.consecutiveResolveFailures, 5);
  assert.equal(nextCalls.length, 4);
  assert.equal(nextCalls[0].skipFailed, true);
  assert.equal(notices[0], "该视频的分P都已设为不想听，已自动跳过。");
  assert.equal(notices.at(-1), "队列中多首无法播放，已停止。");
});
