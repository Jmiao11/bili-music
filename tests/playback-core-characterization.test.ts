import { createControllerContext as createQueueContext } from "./helpers/controller-context.ts";
import { getEventListeners } from "node:events";
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { readFileSync } from "./helpers/module-syntax.ts";
import { sourceSlice } from "./helpers/source-slice.ts";

const read = (file: string) => readFileSync(path.join(import.meta.dirname, "../ui", file), "utf8");
const main = read("features/playback/playback-core.ts");
const search = read("features/search/search.ts");
const state = read("shared/controller-runtime.ts");
const policy = read("features/playback/playback-policy.ts");
const settingsAdapterSource = read("features/settings/settings-adapter.ts");
const slice = (start: string, end: string) => sourceSlice(main, "ui/features/playback/playback-core.ts", start, end);
const stateCode = "const libraryState = initialLibraryState();\n";
const functions = read("features/pages/page-selection.ts") + read("shared/track-utils.ts")
  + slice("function currentTrackSnapshot()", "function resetRandomRemaining(")
  + slice("function resetRandomRemaining(", "function stopAudioElement()")
  + slice("function stopAudioElement()", "function updateQueueUi()")
  + settingsAdapterSource + sourceSlice(policy, "ui/features/playback/playback-policy.ts", "function readShuffleCollectionPrefs(", "function shouldRecoverAudio(")
  + slice("function waitForAudioMetadata()", "function recoveryAttemptsFor(")
  + slice("function waitForRecoveryMetadata(", "async function recoverCurrentAudio(")
  + slice("async function loadCurrentTrack(", "function playBvId(")
  + slice("function playSearchResult(", "function advancePageWithinCurrentBv(")
  + slice("function playNext(", "function initPlaybackSearch(")
  + search.slice(search.indexOf("function runSearch(")) + "\n";
const searchFactory = read("features/search/search-state.ts");
const libraryFactory = read("features/library/library-state.ts");

function deferred() {
  let resolve: ((value?: unknown) => void) | undefined, reject: ((reason?: unknown) => void) | undefined;
  const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
  if (resolve === undefined || reject === undefined) throw new Error("Deferred completion callbacks are missing");
  return { promise, resolve, reject };
}

const track = (bvid: string) => ({ bvid, title: bvid, uploader: "作者", thumbnailUrl: "", durationSeconds: 80 });
const pages = (cid = 17) => [{ page: 1, cid, part: "P1", durationSeconds: 80 }];
const info = (name: string) => ({ audioUrl: `http://127.0.0.1/audio/${name}`, title: name, uploader: "作者", thumbnailUrl: "", durationSeconds: 80 });
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

type Gate = ReturnType<typeof deferred>;
type Call = { command: string; args?: Record<string, unknown>; resolve?: Gate["resolve"]; reject?: Gate["reject"] };
type MockAudio = EventTarget & { src: string; currentTime: number; duration: number; readyState: number; paused: boolean; readonly currentSrc: string; playGate?: Gate; pause(): void; load(): void; removeAttribute(this: MockAudio, name: string): void; play(): Promise<unknown> };
function setup({ manual = [] }: { manual?: string[] } = {}) {
  const calls: Call[] = [], waiters: { command: string; index: number; resolve: Gate["resolve"] }[] = [], notices: string[] = [], events: Event[] = [], warnings: unknown[][] = [];
  const record = (call: Call) => {
    calls.push(call);
    for (const waiter of [...waiters]) {
      const matches = calls.filter((item) => item.command === waiter.command);
      if (matches[waiter.index]) { waiter.resolve(matches[waiter.index]); waiters.splice(waiters.indexOf(waiter), 1); }
    }
  };
  const metadataRequested = deferred();
  const audio = (new EventTarget() as unknown as MockAudio);
  Object.assign(audio, {
    src: "", currentTime: 0, duration: 80, readyState: 0, paused: true,
    pause(this: MockAudio) { this.paused = true; record({ command: "pause" }); },
    load(this: MockAudio) { this.currentTime = 0; this.readyState = 0; record({ command: "load" }); },
    removeAttribute(this: MockAudio, name: string) { if (name === "src") this.src = ""; },
    play(this: MockAudio) { this.paused = false; record({ command: "play" }); return this.playGate?.promise ?? Promise.resolve(); },
  });
  Object.defineProperty(audio, "currentSrc", { get: () => audio.src });
  const addListener = audio.addEventListener.bind(audio);
  audio.addEventListener = (type, listener) => {
    addListener(type, listener);
    if (type === "loadedmetadata") metadataRequested.resolve();
  };
  const node = () => ({
    disabled: false, hidden: false, value: "", textContent: "", dataset: {},
    style: { setProperty() {} }, setAttribute() {},
  });
  const context = createQueueContext({
    Event, CustomEvent: class extends Event { declare detail: unknown; constructor(type: string, options: { detail?: unknown }) { super(type); this.detail = options.detail; } },
    audio, HTMLMediaElement: { HAVE_METADATA: 1 }, performance: { now: () => 100 },
    window: { recordPlaybackDiag() {}, dispatchEvent: (event: Event) => events.push(event) },
    console: { warn: (...args: unknown[]) => warnings.push(args), error() {} },
    localStorage: { getItem: () => null },
    DEFAULT_MUSIC_TIDS: 3, SEARCH_PAGE_SIZE: 20, MUSIC_HOT_KEYWORD: "音乐", MAX_CONSECUTIVE_RESOLVE_FAILURES: 5,
    pendingResume: null, resumeInProgress: false, lastPlaybackStateSavedAt: 0, recoveryPromise: null,
    randomPageRound: null, playRecordedForCurrentTrack: false, loudnessAnalyzedForCurrentTrack: false,
    cacheRequestedForCurrentTrack: false, cacheRequestPromise: null,
    clearPlaybackNotice() {}, showPlaybackNotice: (message: string) => notices.push(message),
    updateQueueUi() {}, renderLibraryViews() {}, renderSearchResults() {}, refreshTrackLoudness() {},
    advancePageWithinCurrentBv: () => false, accountMid: () => undefined, saveLastSearchKeyword() {}, recordSearchHistoryFireAndForget() {},
    invoke(command: string, args: Record<string, unknown>) {
      const gate = deferred();
      const call = { command, args, ...gate };
      record(call);
      if (!["prepare_audio", "get_video_pages", "get_playback_state", "search_videos", ...manual].includes(command)) gate.resolve(null);
      return gate.promise;
    },
  });
  for (const name of ["searchButton", "result", "status", "thumbnail", "title", "uploader", "duration", "playerPagesButton", "playerPagesGroup", "searchKeyword", "searchStatus", "resumeProgressSlider", "immersiveResumeProgressSlider", "resumeCurrentTimeLabel", "immersiveResumeCurrentTimeLabel", "immersiveResumeDurationLabel"]) context[name] = node();
  vm.runInContext(stateCode + searchFactory + libraryFactory + functions + `
    let searchState = initialSearchState();
    const searchActions = createSearchActions(() => searchState, next => {
      searchState = next;
      if (next.view.status !== null) searchStatus.textContent = next.view.status;
      if (next.view.buttonDisabled !== null) searchButton.disabled = next.view.buttonDisabled;
      if (next.view.resultVisible !== null) result.hidden = !next.view.resultVisible;
    }, { invoke: (...args) => invoke(...args), report: (level, message, error) => console[level](message, error) });
    function getSearchActions() { return searchActions; }
    function getSearchSnapshot() { return searchState; }
    function setSearchPlaybackBusy(busy) { searchActions.setPlaybackBusy(busy); }
    function appendSearchDisplay(videos, beforeCommit, page) { return searchActions.appendResults(videos, beforeCommit, page); }
    function fillSearchMetadata(index, version, metadata) { searchActions.updateMetadata(index, version, metadata); }
    Object.assign(libraryState, initialLibraryState());
    const libraryActions = createLibraryActions(() => libraryState, next => Object.assign(libraryState, next), { invoke: (...args) => invoke(...args), report: (level, message, error) => console[level](message, error) });
    function getLibrarySnapshot() { return libraryState; }
    function markLibraryUnavailable(bvid, reason) { libraryActions.markUnavailable(bvid, reason); }
    function clearLibraryUnavailable(bvid) { return libraryActions.clearUnavailable(bvid); }
    globalThis.states = { playerState, libraryState }; Math.random = () => 0;
  `, context);
  const request = (command: string, index = 0) => {
    const call = calls.filter((item) => item.command === command)[index];
    if (call) return Promise.resolve(call);
    const gate = deferred(); waiters.push({ command, index, resolve: gate.resolve }); return gate.promise;
  };
  return { context, ...context.states, get searchState() { return context.getSearchSnapshot(); }, audio, calls, request, notices, events, warnings, metadataRequested };
}

test("unchanged queue skips both rebuilding and writing, changed selection and pages persist", async () => {
  const h = setup();
  const queue = Array.from({ length: 1000 }, (_, index) => track("BV" + String(index).padStart(10, "0")));
  h.context.seedQueue({ queue, currentIndex: 0 });
  const snapshot = h.context.playbackTrackSnapshot;
  let mapped = 0;
  h.context.playbackTrackSnapshot = (item: unknown) => { mapped++; return snapshot(item); };
  const ensure = () => h.context.ensurePlaybackStateSaved();
  assert.equal(await ensure(), true);
  h.audio.currentTime = 20;
  assert.equal(await ensure(), true);
  assert.equal(mapped, 1000);
  h.context.seedQueue({ queue: queue.map(item => ({ ...item })) });
  await ensure();
  h.context.seedQueue({ currentIndex: 1 });
  await ensure();
  h.context.getSessionActions().setPendingResume({ page: 2, cid: 11, positionSeconds: 0 });
  await ensure();
  h.context.seedQueue({ queue: queue.slice(1) });
  await ensure();
  h.context.seedQueue({ queue: [] });
  await ensure();
  h.context.seedQueue({ queue: queue.slice(1) });
  await ensure();
  assert.deepEqual(h.calls.map(({ command, args }: Call) => {
    const state = args?.state as CommandContract.PlaybackState;
    return state ? [state.queue.length, state.currentIndex, state.page, state.cid] : command;
  }), [[1000, 0, null, null], [1000, 1, null, null], [1000, 1, 2, 11], [999, 1, 2, 11], "clear_playback_state", [999, 1, 2, 11]]);
});

test("save confirmation retries failures and compares queued snapshots only after previous writes settle", async () => {
  const h = setup({ manual: ["save_playback_state"] });
  const a = [track("BV0000000001")], b = [track("BV0000000002")];
  h.context.seedQueue({ queue: a, currentIndex: 0 });
  const failed = h.context.ensurePlaybackStateSaved();
  (await h.request("save_playback_state")).reject(new Error("busy"));
  assert.equal(await failed, false);
  const retry = h.context.ensurePlaybackStateSaved();
  (await h.request("save_playback_state", 1)).resolve();
  assert.equal(await retry, true);
  h.context.seedQueue({ queue: b });
  h.context.savePlaybackState();
  h.context.savePlaybackState();
  h.context.seedQueue({ queue: a });
  const back = h.context.ensurePlaybackStateSaved();
  (await h.request("save_playback_state", 2)).resolve();
  const last = await h.request("save_playback_state", 3);
  assert.equal(last.args.state.queue[0].bvid, a[0].bvid);
  last.resolve();
  assert.equal(await back, true);
  await h.context.holdPlaybackState(true);
  assert.equal(await h.context.ensurePlaybackStateSaved(), false);
  await h.context.holdPlaybackState(false);
  assert.equal(h.calls.length, 4);
});

test("读队列尚未返回时退出和卸载都不清空原件，也不能确认已保存", async () => {
  const h = setup();
  const restoring = h.context.restorePlaybackState();
  const pending = await h.request("get_playback_state");
  const saved = await h.context.flushPlaybackState();
  h.context.savePlaybackStateOnUnload();
  assert.equal(h.calls.some((call: Call) => call.command === "clear_playback_state"), false);
  assert.equal(saved, false);
  pending.resolve({ queue: [track("BV0000000001")], currentIndex: 0 });
  await restoring;
  assert.equal(await h.context.flushPlaybackState(), true);
  assert.equal((await h.request("save_playback_state")).args.state.queue.length, 1);
});

test("final save cannot acknowledge an earlier selection while the next track is loading", async () => {
  const h = setup({ manual: ["save_playback_state"] });
  h.context.seedQueue({ queue: [track("BV0000000001"), track("BV0000000002")], currentIndex: 0 });
  const saving = h.context.flushPlaybackState();
  h.context.seedQueue({ currentIndex: 1 });
  (await h.request("save_playback_state")).resolve();
  assert.equal(await saving, false);
  const retry = h.context.flushPlaybackState();
  const last = await h.request("save_playback_state", 1);
  assert.equal(last.args.state.currentIndex, 1);
  last.resolve();
  assert.equal(await retry, true);

  h.context.getSessionActions().setPendingResume({ page: 2, cid: 22, positionSeconds: 0 });
  const part = h.context.flushPlaybackState();
  h.context.getSessionActions().setPendingResume({ page: 3, cid: 33, positionSeconds: 0 });
  (await h.request("save_playback_state", 2)).resolve();
  assert.equal(await part, false);
});

test("backup hold drains the in-flight save and drops queued old snapshots", async () => {
  const h = setup({ manual: ["save_playback_state"] });
  h.context.seedQueue({ queue: [track("BV0000000001")], currentIndex: 0 });
  h.context.savePlaybackState();
  h.context.savePlaybackState();
  let done = false;
  const held = Promise.resolve(h.context.holdPlaybackState(true)).then(() => { done = true; });
  const first = await h.request("save_playback_state");
  assert.equal(done, false);
  first.resolve();
  await held;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.filter((c: Call) => c.command === "save_playback_state").length, 1);
});

test("a queued snapshot superseded by a close save does not need a post-import save", async () => {
  const h = setup({ manual: ["save_playback_state"] });
  h.context.seedQueue({ queue: [track("BV0000000001")], currentIndex: 0 });
  h.context.savePlaybackState();
  h.context.savePlaybackState();
  h.context.savePlaybackStateOnUnload();
  const held = h.context.holdPlaybackState(true);
  const writes = () => h.calls.filter((c: Call) => c.command === "save_playback_state");
  assert.equal(writes().length, 2);
  for (const write of writes()) write.resolve?.();
  await held;
  h.context.holdPlaybackState(false);
  assert.equal(writes().length, 2);
});

test("R01 removing a newly selected track before its first save is an explicit empty queue", async () => {
  const h = setup();
  const restoring = h.context.restorePlaybackState();
  (await h.request("get_playback_state")).reject(new Error("busy"));
  await restoring;
  const queue = h.context.getQueueActions();
  queue.replaceQueue([track("BV0000000001")]);
  queue.selectIndex(0, false, null);
  queue.removeCurrentEntry(() => 0);
  h.context.savePlaybackStateOnUnload();
  assert.equal(h.calls.filter((c: Call) => c.command === "clear_playback_state").length, 1);
});

test("queue read failure warns once even when later saves are rejected", async () => {
  const h = setup({ manual: ["save_playback_state"] });
  const restoring = h.context.restorePlaybackState();
  (await h.request("get_playback_state")).reject(new Error("bad file"));
  await restoring;
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0], /播放队列/);
  h.context.seedQueue({ queue: [track("BV0000000001")], currentIndex: 0 });
  for (let i = 0; i < 2; i++) {
    h.context.savePlaybackState();
    (await h.request("save_playback_state", i)).reject(new Error("read only"));
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.notices.length, 1);
});

for (const outcome of ["resolve", "reject"]) {
  test(`ordinary loading ignores an old ${outcome} after a newer prepare starts`, async () => {
    const h = setup();
    h.context.seedQueue({queue:[track("BV0000000001"), track("BV0000000002")]});
    h.context.seedQueue({currentIndex:0});
    const old = h.context.loadCurrentTrack();
    (await h.request("get_video_pages")).resolve(pages(11));
    const oldPrepare = await h.request("prepare_audio");
    h.context.seedQueue({currentIndex:1});
    const current = h.context.loadCurrentTrack();
    (await h.request("get_video_pages", 1)).resolve(pages(22));
    const newPrepare = await h.request("prepare_audio", 1);
    oldPrepare[outcome](outcome === "resolve" ? info("old") : "failed with code 62002");
    await old;
    assert.equal(h.audio.src, "");
    assert.equal(h.context.searchButton.disabled, true);
    assert.equal(h.playerState.consecutiveResolveFailures, 0);
    assert.equal(h.libraryState.unavailableBvids.size, 0);
    assert.deepEqual(h.notices, []);
    newPrepare.resolve(info("new"));
    await current;
    assert.equal(h.audio.src, info("new").audioUrl);
    assert.equal(h.playerState.activeAudioVersion, h.playerState.requestVersion);
    assert.equal(h.playerState.queue[0].title, "BV0000000001");
    assert.equal(h.playerState.queue[1].title, "new");
    assert.equal(h.context.searchButton.disabled, false);
  });
}

test("ordinary loading ignores old pages while the new page request is pending", async () => {
  const h = setup();
  h.context.seedQueue({queue:[track("BV0000000001"), track("BV0000000002")]});
  h.context.seedQueue({currentIndex:0});
  const old = h.context.loadCurrentTrack();
  const oldPages = await h.request("get_video_pages");
  h.context.seedQueue({currentIndex:1});
  const current = h.context.loadCurrentTrack();
  oldPages.resolve(pages(11));
  await old;
  assert.equal(h.calls.filter((call: Call) => call.command === "prepare_audio").length, 0);
  assert.equal(h.playerState.currentPages.length, 0);
  assert.equal(h.context.searchButton.disabled, true);
  (await h.request("get_video_pages", 1)).resolve(pages(22));
  const prepare = await h.request("prepare_audio");
  assert.equal(prepare.args.bvId, "BV0000000002");
  assert.equal(prepare.args.cacheCid, 22);
  prepare.resolve(info("new"));
  await current;
  assert.equal(h.playerState.currentPages[0].cid, 22);
});

test("an old play rejection cannot overwrite the newer loading status or release its button", async () => {
  const h = setup();
  h.context.seedQueue({queue:[track("BV0000000001"), track("BV0000000002")]}); h.context.seedQueue({currentIndex:0});
  h.audio.playGate = deferred();
  const playGate = h.audio.playGate;
  const old = h.context.loadCurrentTrack();
  (await h.request("get_video_pages")).resolve(pages(11));
  (await h.request("prepare_audio")).resolve(info("old"));
  await h.request("play");
  h.audio.playGate = null;
  h.context.seedQueue({currentIndex:1});
  const current = h.context.loadCurrentTrack();
  playGate.reject("play was interrupted");
  await old;
  assert.equal(h.context.status.textContent, "正在解析音频…");
  assert.equal(h.context.searchButton.disabled, true);
  (await h.request("get_video_pages", 1)).resolve(pages(22));
  (await h.request("prepare_audio", 1)).resolve(info("new"));
  await current;
  assert.equal(h.context.status.textContent, "在线播放中。");
  assert.equal(h.audio.currentSrc, info("new").audioUrl);
});

test("cancel invalidates the prepare immediately and ignores its rejection before backend acknowledgement", async () => {
  const h = setup({ manual: ["cancel_prepare_audio"] });
  h.context.seedQueue({queue:[track("BV0000000001")]}); h.context.seedQueue({currentIndex:0});
  const loading = h.context.loadCurrentTrack();
  (await h.request("get_video_pages")).resolve(pages());
  const prepare = await h.request("prepare_audio");
  const version = h.playerState.requestVersion;
  const cancelled = h.context.cancelCurrentPlayback();
  assert.equal(h.playerState.requestVersion, version + 1);
  assert.equal(h.playerState.activeAudioVersion, -1);
  assert.equal(h.playerState.activeAudioUrl, "");
  assert.equal(h.audio.currentSrc, "");
  assert.equal(h.audio.paused, true);
  assert.equal(h.context.searchButton.disabled, false);
  prepare.reject("audio resolution was cancelled");
  await loading;
  assert.equal(h.playerState.consecutiveResolveFailures, 0);
  assert.deepEqual(h.notices, []);
  (await h.request("cancel_prepare_audio")).reject("no active resolver");
  await cancelled;
  assert.equal(h.libraryState.unavailableBvids.size, 0);
});

for (const count of [0, 1, 3]) for (const loopMode of ["sequence", "list", "single"]) for (const shuffle of [false, true]) {
  test(`queue navigation matrix: ${count} tracks / ${loopMode} / shuffle=${shuffle}`, () => {
    for (const automatic of [false, true]) {
      const h = setup(), visited: number[] = [];
      h.context.seedQueue({ queue: Array.from({ length: count }, (_, index) => track(`BV${index}`)), currentIndex: count - 1, loopMode, shuffle });
      h.context.playQueueIndex = (index: number) => visited.push(index);
      h.context.resetRandomRemaining();
      assert.deepEqual([...h.playerState.randomRemaining].sort(), Array.from({ length: Math.max(0, count - 1) }, (_, index) => index));
      const repeated = count > 0 && automatic && loopMode === "single";
      const target = repeated ? count - 1 : count === 3 && shuffle ? 0 : count > 0 && loopMode === "list" ? 0 : null;
      assert.equal(h.context.playNext({ automatic }), target !== null);
      assert.deepEqual(visited, target === null ? [] : [target]);
      h.context.resetRandomRemaining();
      const drawn = Array.from({ length: Math.max(0, count - 1) }, () => h.context.takeRandomNext());
      assert.deepEqual([...drawn].sort(), Array.from({ length: Math.max(0, count - 1) }, (_, index) => index));
      const afterRound = h.context.takeRandomNext();
      assert.equal(afterRound, loopMode === "list" && count > 0 ? 0 : null);
    }
  });
}

test("restore, explicit resume, page selection, metadata seek and save form one chain", async () => {
  const h = setup();
  const restoring = h.context.restorePlaybackState();
  (await h.request("get_playback_state")).resolve({ queue: [track("BV0000000001")], currentIndex: 0, positionSeconds: 120, page: 2, cid: 22 });
  await restoring;
  assert.equal(h.playerState.queueSource, "restored");
  assert.equal(h.playerState.currentIndex, 0);
  assert.equal(h.audio.currentSrc, "");
  assert.equal(h.audio.paused, true);
  assert.equal(h.context.resumeProgressSlider.value, "0");
  assert.deepEqual(plain(h.context.pendingResume), { positionSeconds: 0, page: 2, cid: 22 });
  const resuming = h.context.resumePendingPlayback();
  await h.context.resumePendingPlayback();
  const pageRequest = await h.request("get_video_pages");
  assert.equal(h.calls.filter((call: Call) => call.command === "get_video_pages").length, 1);
  pageRequest.resolve([...pages(11), { page: 2, cid: 22, part: "P2", durationSeconds: 50 }]);
  const prepare = await h.request("prepare_audio");
  assert.equal(prepare.args.cid, 22);
  assert.equal(prepare.args.page, 2);
  prepare.resolve(info("restored"));
  await h.metadataRequested.promise;
  assert.equal(h.audio.currentTime, 0);
  h.audio.duration = 50;
  h.audio.dispatchEvent(new Event("loadedmetadata"));
  await resuming;
  assert.equal(h.audio.currentTime, 0);
  assert.equal(h.context.pendingResume, null);
  assert.equal(h.context.resumeInProgress, false);
  assert.equal(h.playerState.currentPageIndex, 1);
  assert.equal(h.context.title.textContent, "P2");
  const saved = await h.request("save_playback_state");
  assert.equal(saved.args.state.positionSeconds, 0);
  assert.equal(saved.args.state.cid, 22);
  assert.equal(saved.args.state.page, 2);
  assert.equal(h.context.status.textContent, "在线播放中。");
});

test("a late saved state cannot replace a queue selected while restore was pending", async () => {
  const h = setup();
  const restoring = h.context.restorePlaybackState();
  h.context.setQueue([track("BV0000000002")]);
  (await h.request("get_playback_state")).resolve({ queue: [track("BV0000000001")], currentIndex: 0, positionSeconds: 20 });
  await restoring;
  assert.equal(h.playerState.queue[0].bvid, "BV0000000002");
  assert.equal(h.playerState.queueSource, "direct");
  assert.equal(h.context.pendingResume, null);
});

test("unavailable marking, failure skip, successful clear and persistence errors keep playback progressing", async () => {
  const h = setup({ manual: ["mark_track_unavailable", "clear_track_unavailable"] });
  h.context.seedQueue({queue:[track("BV0000000001"), track("BV0000000002")]}); h.context.seedQueue({currentIndex:0});
  h.libraryState.unavailableBvids.set("bv0000000002", "旧标记");
  const failed = h.context.loadCurrentTrack();
  (await h.request("get_video_pages")).resolve(pages(11));
  (await h.request("prepare_audio")).reject("failed with code 62002");
  await failed;
  const mark = await h.request("mark_track_unavailable");
  assert.deepEqual(plain(mark.args), { bvid: "BV0000000001", reason: "该视频已被删除或设为私密" });
  assert.equal(h.libraryState.unavailableBvids.get("bv0000000001"), mark.args.reason);
  assert.equal(h.playerState.currentIndex, 1);
  assert.equal(h.playerState.consecutiveResolveFailures, 1);
  (await h.request("get_video_pages", 1)).resolve(pages(22));
  (await h.request("prepare_audio", 1)).resolve(info("next"));
  const cleared = await h.request("clear_track_unavailable");
  assert.equal(cleared.args.bvid, "BV0000000002");
  assert.equal(h.libraryState.unavailableBvids.has("bv0000000002"), false);
  mark.reject("mark write failed"); cleared.reject("clear write failed");
  await Promise.all([mark.promise.catch(() => {}), cleared.promise.catch(() => {})]);
  await h.request("play");
  assert.equal(h.audio.src, info("next").audioUrl);
  assert.equal(h.playerState.consecutiveResolveFailures, 0);
  assert.equal(h.warnings.length, 2);
});

for (const [source, sameBv] of [["collection", false], ["collection", true], ["search", false], ["search", true]] as const) {
  test(`仅搜索来源且 BV 相同才回填同版本搜索行：${source}，同 BV=${sameBv}`, async () => {
    const h = setup(), row = track("BV0000000001");
    h.searchState.results = [row];
    const song = sameBv ? row : track("BV0000000002");
    h.context.playListItem(source, [song], 0, { searchVersion: h.searchState.requestVersion });
    (await h.request("get_video_pages")).resolve(pages());
    (await h.request("prepare_audio")).resolve(info("resolved"));
    await h.request("play");
    assert.equal(h.playerState.queue[0].title, "resolved");
    assert.equal(h.searchState.results[0].title, source === "search" && sameBv ? "resolved" : row.bvid);
  });
}

test("new search and old pagination update only the display until an explicit result click", async () => {
  const h = setup();
  h.context.seedQueue({queue:[track("BV0000000001")]}); h.context.seedQueue({currentIndex:0}); h.context.seedQueue({queueSource:"favorites"});
  h.audio.src = "http://127.0.0.1/audio/current";
  const queue = h.playerState.queue, version = h.playerState.requestVersion;
  h.searchState.requestKeyword = "旧搜索"; h.searchState.userKeyword = "旧搜索"; h.searchState.page = 1; h.searchState.hasMore = true;
  h.searchState.displayed.keyword = "旧搜索";
  h.context.searchKeyword.value = "旧搜索";
  const pagination = h.context.loadMoreSearchResults();
  h.context.searchKeyword.value = "新搜索";
  const searching = h.context.runSearch();
  (await h.request("search_videos")).resolve([track("BV0000000003")]);
  await pagination;
  assert.equal(h.searchState.results.length, 0);
  (await h.request("search_videos", 1)).resolve([track("BV0000000002")]);
  await searching;
  assert.equal(h.playerState.queue, queue);
  assert.equal(h.playerState.requestVersion, version);
  assert.equal(h.audio.currentSrc, "http://127.0.0.1/audio/current");
  assert.equal(h.searchState.results[0].bvid, "BV0000000002");
  h.context.playSearchResult(0);
  assert.equal(h.playerState.queueSource, "search");
  assert.equal(h.playerState.queueSearchVersion, h.searchState.requestVersion);
  assert.equal(h.playerState.queue[0].bvid, "BV0000000002");
  (await h.request("get_video_pages")).resolve(pages());
  (await h.request("prepare_audio")).resolve(info("selected"));
  await h.request("play");
  assert.equal(h.audio.currentSrc, info("selected").audioUrl);
});

for (const outcome of ["resolve", "reject"]) {
  test(`an old search ${outcome} cannot replace the new results or interrupt playback`, async () => {
    const h = setup();
    h.context.seedQueue({queue:[track("BV0000000001")]}); h.context.seedQueue({currentIndex:0});
    h.audio.src = "http://127.0.0.1/audio/current";
    const queue = h.playerState.queue;
    const old = h.context.runSearch({ userKeyword: "旧搜索" });
    const current = h.context.runSearch({ userKeyword: "新搜索" });
    (await h.request("search_videos"))[outcome](outcome === "resolve" ? [track("BV0000000003")] : "old search failed");
    await old;
    assert.equal(h.searchState.results.length, 0);
    assert.equal(h.context.searchButton.disabled, true);
    (await h.request("search_videos", 1)).resolve([track("BV0000000002")]);
    await current;
    assert.equal(h.searchState.results[0].bvid, "BV0000000002");
    assert.equal(h.playerState.queue, queue);
    assert.equal(h.playerState.requestVersion, 0);
    assert.equal(h.audio.currentSrc, "http://127.0.0.1/audio/current");
  });
}

test("pagination extends the playback queue only when it belongs to this search", async () => {
  for (const sameSearch of [false, true]) {
    const h = setup();
    h.searchState.results = [track("BV0000000001")];
    h.searchState.requestVersion = 3; h.searchState.requestKeyword = "音乐"; h.searchState.userKeyword = "音乐";
    h.searchState.displayed = { ...h.searchState.displayed, version: 3, keyword: "音乐" };
    h.searchState.page = 1; h.searchState.hasMore = true; h.context.searchKeyword.value = "音乐";
    h.context.seedQueue({queue:[track("BV0000000001")]}); h.context.seedQueue({currentIndex:0}); h.context.seedQueue({shuffle:true});
    h.context.seedQueue({queueSource:"search",queueSearchVersion:sameSearch ? 3 : null});
    const loading = h.context.loadMoreSearchResults();
    (await h.request("search_videos")).resolve([track("BV0000000001"), track("BV0000000002")]);
    await loading;
    assert.equal(h.searchState.results.length, 2);
    assert.equal(h.playerState.queue.length, sameSearch ? 2 : 1);
    assert.deepEqual([...h.playerState.randomRemaining], sameSearch ? [1] : []);
    assert.equal(h.playerState.currentIndex, 0);
    assert.equal(h.playerState.requestVersion, 0);
  }
});

test("appending search results preserves per-track flags and still broadcasts", () => {
  const h = setup();
  h.context.seedQueue({queue:[track("BV0000000001")]});
  h.context.seedQueue({currentIndex:0});
  h.context.getSessionActions().setCurrentPages(pages(11));
  h.searchState.results = [...h.playerState.queue];
  h.context.seedQueue({queueSource:"search",queueSearchVersion:h.searchState.requestVersion});
  h.context.emitCurrentTrackChanged();
  const pendingCache = Promise.resolve();
  h.context.getSessionActions().setPlayRecorded(true); h.context.getSessionActions().setLoudnessAnalyzed(true); h.context.getSessionActions().setCacheRequested(true); h.context.cacheRequestPromise=pendingCache;
  assert.equal(h.context.appendSearchResults([track("BV0000000002")]), 1);
  assert.equal(h.context.playRecordedForCurrentTrack, true);
  assert.equal(h.context.loudnessAnalyzedForCurrentTrack, true);
  assert.equal(h.context.cacheRequestedForCurrentTrack, true);
  assert.equal(h.context.cacheRequestPromise, pendingCache);
  assert.equal(h.events.length, 2);
  assert.equal(h.events[1].detail.bvid, "BV0000000001");
  assert.equal(h.playerState.queue.length, 2);
});

for (const change of ["bvid", "cid", "page"]) {
  test(`changing the current ${change} resets per-track flags`, () => {
    const h = setup();
    h.context.seedQueue({queue:[track("BV0000000001"), track("BV0000000002")]});
    h.context.seedQueue({currentIndex:0});
    h.context.getSessionActions().setCurrentPages(change === "page" ? [] : pages(11));
    h.context.emitCurrentTrackChanged();
    h.context.getSessionActions().setPlayRecorded(true); h.context.getSessionActions().setLoudnessAnalyzed(true); h.context.getSessionActions().setCacheRequested(true); h.context.cacheRequestPromise=Promise.resolve();
    if (change === "bvid") h.context.seedQueue({currentIndex:1});
    else if (change === "cid") h.context.getSessionActions().setCurrentPages(pages(22));
    else h.context.seedQueue({currentPageIndex:1});
    h.context.emitCurrentTrackChanged();
    assert.equal(h.context.playRecordedForCurrentTrack, false);
    assert.equal(h.context.loudnessAnalyzedForCurrentTrack, false);
    assert.equal(h.context.cacheRequestedForCurrentTrack, false);
    assert.equal(h.context.cacheRequestPromise, null);
    assert.equal(h.events.length, 2);
  });
}

for (const action of ["cancel", "switch"]) {
  test(`ordinary metadata waiting ends after ${action} without affecting a newer load`, async () => {
    const h = setup();
    h.context.seedQueue({queue:[track("BV0000000001"), track("BV0000000002")]});
    h.context.seedQueue({currentIndex:0});
    let finished = false;
    const old = h.context.loadCurrentTrack({ resumePosition: 35 }).then(() => { finished = true; });
    (await h.request("get_video_pages")).resolve(pages(11));
    (await h.request("prepare_audio")).resolve(info("old"));
    await h.metadataRequested.promise;
    let current;
    if (action === "cancel") {
      const cancelling = h.context.cancelCurrentPlayback();
      h.audio.dispatchEvent(new Event("emptied"));
      await cancelling;
      await Promise.resolve();
      assert.equal(finished, true);
      assert.equal(h.audio.src, "");
      assert.equal(h.audio.currentTime, 0);
      assert.equal(h.playerState.activeAudioVersion, -1);
    }
    h.context.seedQueue({currentIndex:1});
    current = h.context.loadCurrentTrack();
    h.audio.dispatchEvent(new Event("emptied"));
    (await h.request("get_video_pages", 1)).resolve(pages(22));
    (await h.request("prepare_audio", 1)).resolve(info("new"));
    await current;
    assert.equal(finished, true);
    await old;
    assert.equal(h.audio.src, info("new").audioUrl);
    assert.equal(h.audio.currentTime, 0);
    assert.equal(h.playerState.activeAudioVersion, h.playerState.requestVersion);
    assert.equal(h.context.title.textContent, "new");
    assert.equal(h.context.status.textContent, "在线播放中。");
    assert.equal(h.calls.filter((call => call.command === "save_playback_state") as (call: Call) => boolean).length, 1);
    const listeners = getEventListeners;
    for (const event of ["loadedmetadata", "error", "emptied"]) {
      assert.equal(listeners(h.audio, event).length, 0);
    }
    h.audio.dispatchEvent(new Event("loadedmetadata"));
    assert.equal(h.audio.currentTime, 0);
  });
}
