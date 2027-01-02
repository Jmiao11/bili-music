import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixture as realFixture, deferred, responses } from "./tracks-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
const track = (index: number) => ({ bvid: "BV" + String(index).padStart(10, "0"), title: "曲目" + index, uploader: "作者", thumbnailUrl: "", durationSeconds: 60, playCount: 1, pubdate: 1 });
const batch = (start = 1) => Array.from({ length: 20 }, (_, i) => track(start + i));

test("首屏受限到期仍提示手动重试，补搜失败可见，真正空结果才显示无匹配", async t => {
  const h = await realFixture(); t.after(h.dispose);
  const actions = h.store.actions.search;
  h.reply(async () => { throw "SEARCH_TEMPORARILY_RESTRICTED:1"; });
  await actions.runSearch({ userKeyword: "受限" });
  await h.advance(1001); actions.syncSharedCooldown();
  const panel = h.doc.querySelector(".search-results-panel")!;
  assert.match(panel.querySelector("#search-alert")?.textContent ?? "", /手动重试/);
  assert.doesNotMatch(panel.textContent, /没有找到相关/);
  h.reply(async (_, args) => { if (args.account) throw "ACCOUNT_SEARCH_LOGIN_REQUIRED"; return []; });
  await actions.runSearch({ userKeyword: "补搜", loggedIn: true });
  assert.match(panel.querySelector("#search-alert")?.textContent ?? "", /请重新登录/);
  assert.doesNotMatch(panel.textContent, /没有找到相关/);
  await actions.runSearch({ userKeyword: "空" });
  assert.equal(panel.querySelector("#search-alert"), null);
  assert.match(panel.textContent, /没有找到相关/);
});
type Snapshot = { results: ReturnType<typeof track>[]; requestVersion: number; page: number; isLoadingMore: boolean; hasMore: boolean; tids: number; sortMode: string; rerank: boolean; userKeyword: string; requestKeyword: string };

type FixtureNode = HTMLElement & { readonly children: HTMLCollectionOf<FixtureNode>; fire(type: string, detail?: unknown): Promise<void> };
async function fixture(saved = "", draft = "") {
  const h = await realFixture({ saved, draft, legacySortTabs: true });
  const dispatch = async (target: EventTarget, type: string, detail?: unknown) => {
    if (type === "bilibili-music-viewchange") { target.dispatchEvent(new h.window.CustomEvent(type, { detail })); await h.microtasks(); }
    else await h.fire(target, type, type === "click" ? { detail: 0 } : {});
  };
  for (const node of [h.doc, h.window, h.window.HTMLElement.prototype]) Object.defineProperty(node, "fire", { configurable: true, value: function(this: EventTarget, type: string, detail?: unknown) { return dispatch(this, type, detail); } });
  const source = path.resolve(import.meta.dirname, "../../ui");
  const names = /export\s*\{([^}]+)\};/.exec(fs.readFileSync(path.join(source, "platform/main-window-refs.ts"), "utf8"))?.[1].split(",").map(x => x.trim()).filter(Boolean);
  assert.ok(names);
  for (const name of ["features/library/library-ui.ts", "features/pages/video-pages.ts", "features/settings/appearance.ts", "features/playback/playback-notice.ts", "features/playback/playback-diagnostics.ts"]) {
    const exports = /export\s*\{([^}]+)\};/.exec(fs.readFileSync(path.join(source, name), "utf8"))?.[1].split(",").map(x => x.trim()).filter(Boolean); assert.ok(exports);
  }
  const nodes = h.nodes as unknown as { [K in keyof typeof h.nodes]: typeof h.nodes[K] extends HTMLElement ? FixtureNode & Omit<typeof h.nodes[K], "children"> : typeof h.nodes[K] };
  return { ...h, nodes, musicTabs: h.nodes.musicTabs as unknown as FixtureNode[], sortModeTabs: h.nodes.sortModeTabs as unknown as FixtureNode[], windowNode: h.window as typeof h.window & FixtureNode, storage: { get: (key: string) => h.window.localStorage.getItem(key) },
    queueActions: h.store.actions.playbackQueue, get player() { return h.store.getState().playbackQueue; }, state: () => h.search.getSearchSnapshot(), flush: h.microtasks };
}

test("新词等待时播放旧行，重合的 BV 不回填新列表，翻页也不串队列", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const next = deferred(), audio = deferred();
  h.reply(async (command, args) => {
    if (command === "search_videos") return args.keyword === "甲" ? [track(1)] : args.page === 1 ? next.promise : [track(21)];
    if (command === "prepare_audio") return audio.promise;
    if (command === "get_video_pages" || command === "write_search_state") return [];
    return responses()(command);
  });
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  h.nodes.searchKeyword.value = "甲"; await h.search.runSearch();
  const first = h.store.getState().search.requestVersion;
  h.nodes.searchKeyword.value = "乙";
  const pending = h.search.runSearch();
  await h.fire(h.nodes.searchResults.querySelector(".track")!, "click");
  const queue = () => h.store.getState().playbackQueue;
  assert.equal(queue().queueSearchVersion, first);
  assert.equal(h.nodes.searchResults.querySelector(".track")?.getAttribute("aria-current"), "true");
  next.resolve(batch()); await pending;
  audio.resolve({ ...track(1), title: "旧标题", audioUrl: "http://127.0.0.1/audio/fixture" });
  await h.microtasks();
  assert.equal(queue().queue[0].title, "旧标题");
  assert.equal(h.nodes.searchResults.querySelector(".track-title")?.textContent, "曲目1");
  assert.equal(h.nodes.searchResults.querySelector('[aria-current="true"]'), null);
  await h.search.loadMoreSearchResults();
  assert.equal(h.store.getState().search.results.length, 21);
  assert.equal(queue().queue.length, 1);
});

test("search ignores late old search success and failure while retaining the latest button state", async () => {
  const h = await fixture(); try {
    const old = deferred(); const current = deferred(); h.reply((_c, args) => args.keyword === "旧" ? old.promise : current.promise);
    const p = h.search.runSearch({ userKeyword: "旧" }); const q = h.search.runSearch({ userKeyword: "新" });
    old.resolve([track(1)]); await p; assert.equal(h.nodes.searchButton.disabled, true); assert.equal(h.state().results.length, 0);
    current.resolve([track(2)]); await q; assert.equal(h.state().results[0].bvid, track(2).bvid); assert.equal(h.nodes.searchButton.disabled, false);
    const failed = deferred(); h.reply((_c, args) => args.keyword === "坏" ? failed.promise : Promise.resolve([track(3)]));
    const r = h.search.runSearch({ userKeyword: "坏" }); await h.search.runSearch({ userKeyword: "好" }); failed.reject(new Error("late")); await r;
    assert.equal(h.state().results[0].bvid, track(3).bvid); assert.doesNotMatch(h.nodes.searchStatus.textContent, /late/);
  } finally { h.dispose(); }
});

test("search discards late pagination and edited draft results without changing the current list", async () => {
  const h = await fixture(); try {
    h.nodes.searchKeyword.value = "甲"; h.reply(async () => batch()); await h.search.runSearch();
    const old = deferred(); h.reply(() => old.promise); const p = h.search.loadMoreSearchResults();
    h.reply(async () => [track(50)]); await h.search.runSearch({ userKeyword: "乙" }); old.resolve(batch(21)); await p;
    assert.equal(h.state().results.length, 1); assert.equal(h.state().results[0].bvid, track(50).bvid);
    h.nodes.searchKeyword.value = "甲"; h.reply(async () => batch()); await h.search.runSearch();
    const draft = deferred(); h.reply(() => draft.promise); const q = h.search.loadMoreSearchResults(); h.nodes.searchKeyword.value = "草稿"; draft.resolve(batch(21)); await q;
    assert.equal(h.state().results.length, 20); assert.equal(h.state().page, 1); assert.equal(h.state().isLoadingMore, false);
  } finally { h.dispose(); }
});

test("search deduplicates pagination and extends only the queue with its matching source version", async () => {
  const h = await fixture(); try {
    h.nodes.searchKeyword.value = "甲"; h.reply(async () => batch()); await h.search.runSearch();
    h.queueActions.replaceQueue([track(1)], "search", h.state().requestVersion); h.queueActions.selectIndex(0, false, null); h.queueActions.changeShuffle(true, Math.random);
    h.reply(async () => [track(1), track(21), track(21), ...batch(22)]); await h.search.loadMoreSearchResults();
    assert.equal(h.state().results.length, 41); assert.equal(h.player.queue.length, 22); assert.equal(h.player.randomRemaining.length, 21);
    h.queueActions.replaceQueue(h.player.queue, "search", -1); h.reply(async () => batch(80)); await h.search.loadMoreSearchResults(); assert.equal(h.player.queue.length, 22);
    h.reply(async () => [track(1), track(1)]); await h.search.loadMoreSearchResults(); assert.equal(h.state().hasMore, false); assert.equal(h.nodes.searchStatus.textContent, "没有更多了");
  } finally { h.dispose(); }
});

test("search division and sort clicks preserve hot versus keyword reranking parameters and draft", async () => {
  const h = await fixture(); try {
    h.reply(async () => [track(1)]); await h.musicTabs[1].fire("click"); await h.flush();
    let request = h.calls.filter(c => c.command === "search_videos").at(-1)!;
    assert.deepEqual(request.args, { keyword: "音乐", page: 1, tids: 28, rerank: false, order: "click" }); assert.equal(h.nodes.searchKeyword.value, "");
    assert.equal(h.calls.some(c => c.command === "record_search_history"), false);
    h.nodes.searchKeyword.value = " 输入 "; await h.musicTabs[2].fire("click"); await h.flush(); await h.sortModeTabs[1].fire("click"); await h.flush();
    request = h.calls.filter(c => c.command === "search_videos").at(-1)!; assert.deepEqual(request.args, { keyword: "输入", page: 1, tids: 31, rerank: true, sortMode: "title" });
    const count = h.calls.filter(c => c.command === "search_videos").length;
    await h.sortModeTabs[1].fire("click"); await h.flush();
    assert.equal(h.calls.filter(c => c.command === "search_videos").length, count);
    await h.sortModeTabs[0].fire("click"); await h.flush(); assert.equal(h.state().sortMode, "all"); assert.equal(h.nodes.searchKeyword.value, " 输入 ");
  } finally { h.dispose(); }
});

test("search history is fire and forget and restored search skips history while persisting only success", async () => {
  const h = await fixture("  上次  "); try {
    assert.equal(h.nodes.searchKeyword.value, "上次"); assert.equal(h.search.readLastSearchKeyword(), "上次");
    h.reply(async command => command === "record_search_history" ? new Promise(() => {}) : [track(1)]);
    await h.windowNode.fire("bilibili-music-viewchange", { view: "search" }); await h.flush();
    assert.equal(h.calls.some(c => c.command === "record_search_history"), false);
    assert.equal(h.nodes.searchStatus.textContent, "搜索结果会显示在这里。");
    await h.search.runSearch({ userKeyword: "新", recordHistory: true }); assert.equal(h.nodes.searchButton.disabled, false); assert.equal(h.storage.get("bilibili-music.last-search"), "新");
    assert.equal(h.calls.filter(c => c.command === "record_search_history").length, 1);
    h.reply(async () => { throw new Error("failed"); }); await h.search.runSearch({ userKeyword: "失败" }); assert.equal(h.storage.get("bilibili-music.last-search"), "新");
  } finally { h.dispose(); }
});

test("search BV submit races discard the cancelled paste and preserve last-writer busy button semantics", async () => {
  const h = await fixture(); try {
    const cancel = deferred(); const search = deferred(); const prepare = deferred();
    h.reply(async command => command === "cancel_prepare_audio" ? cancel.promise : command === "search_videos" ? search.promise : command === "prepare_audio" ? prepare.promise : [{ page: 1, cid: 1, part: "P1", durationSeconds: 60 }]);
    h.nodes.searchKeyword.value = track(7).bvid; const paste = h.nodes.searchForm.fire("submit");
    h.nodes.searchKeyword.value = "新搜索"; const p = h.search.runSearch(); cancel.resolve(null); await paste;
    assert.equal(h.calls.some(c => c.command === "prepare_audio"), false); search.resolve([track(8)]); await p;
    assert.equal(h.state().results[0].bvid, track(8).bvid);
    h.nodes.searchKeyword.value = track(9).bvid; await h.nodes.searchForm.fire("submit"); await h.flush();
    assert.equal(h.state().results.length, 0); assert.equal(h.nodes.searchButton.disabled, true); assert.match(h.nodes.searchStatus.textContent, /已识别 BV 号/);
    h.reply(async command => command === "search_videos" ? [track(10)] : []); await h.search.runSearch({ userKeyword: "并行搜索" });
    assert.equal(h.nodes.searchButton.disabled, false, "search completion enables the shared button even while BV prepare is pending");
    prepare.resolve({ audioUrl: "http://127.0.0.1/audio/fixture", title: "播放", uploader: "作者", thumbnailUrl: "", durationSeconds: 90 }); await h.flush(); assert.equal(h.nodes.searchButton.disabled, false);
  } finally { h.dispose(); }
});

test("search playback metadata fills the display and queue consistently without rewriting the keyword", async () => {
  const h = await fixture(); try {
    const prepare = deferred(); h.nodes.searchKeyword.value = "搜索原值";
    h.reply(async command => command === "search_videos" ? [track(1)] : command === "prepare_audio" ? prepare.promise : [{ page: 1, cid: 1, part: "P1", durationSeconds: 60 }]);
    await h.search.runSearch(); const row = h.nodes.searchResults.children[0]; await (row.querySelector("button.track") as FixtureNode).fire("click"); await h.flush();
    assert.equal(h.nodes.searchButton.disabled, true);
    prepare.resolve({ audioUrl: "http://127.0.0.1/audio/fixture", title: "回填", uploader: "新作者", thumbnailUrl: "", durationSeconds: 90 }); await h.flush();
    assert.equal(h.state().results[0].title, "回填"); assert.equal(h.player.queue[0].title, "回填"); assert.equal(h.state().results[0].durationSeconds, 90);
    assert.equal(h.nodes.searchResults.children[0].querySelector(".track-title")?.textContent, "回填");
    assert.equal(h.nodes.searchKeyword.value, "搜索原值"); assert.equal(h.nodes.searchButton.disabled, false);
  } finally { h.dispose(); }
});

test("search filter groups combine parameters, support keyboard selection and ignore the active choice", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  h.reply(responses([{ ...track(1), addedAt: "" }]));
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  h.nodes.searchKeyword.value = "组合测试";
  const tabs = [...h.doc.querySelectorAll<HTMLElement>('#view-search [role="tablist"]')];
  assert.deepEqual(tabs.map(group => group.getAttribute("aria-label")), ["音乐分区", "搜索类型"]);
  assert.deepEqual(tabs.map(group => group.querySelector('[aria-selected="true"]')?.textContent), ["全部", "全部"]);
  await h.fire(tabs[0].querySelector('[data-tids="28"]')!, "click");
  const current = tabs[1].querySelector<HTMLButtonElement>('[data-sort-mode="all"]')!;
  current.focus();
  await nextDomEventTurn();
  await h.fire(current, "keydown", { key: "ArrowRight" });
  const single = tabs[1].querySelector('[data-sort-mode="single"]')!;
  assert.equal(h.doc.activeElement, single);
  assert.equal(single.getAttribute("aria-selected"), "true");
  await h.fire(single, "click");
  await h.fire(tabs[0].querySelector('[data-tids="28"]')!, "click");
  await h.fire(tabs[0].querySelector('[data-tids="31"]')!, "click");
  await h.fire(current, "click");
  assert.deepEqual(h.calls.filter(call => call.command === "search_videos").map(call => call.args), [
    { keyword: "组合测试", page: 1, tids: 28, rerank: true, sortMode: "all" },
    { keyword: "组合测试", page: 1, tids: 28, rerank: true, sortMode: "single" },
    { keyword: "组合测试", page: 1, tids: 31, rerank: true, sortMode: "single" },
    { keyword: "组合测试", page: 1, tids: 31, rerank: true, sortMode: "all" },
  ]);
  assert.equal(h.doc.querySelector("#search-results .track-up")?.getAttribute("title"), "作者");
  assert.equal(h.doc.querySelector("#search-results .track-pubdate")?.textContent, "1970-01-01");
});

test("search return, theme and resize preserve the list and ignore stationary or layout scroll events", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const base = responses();
  h.reply(async (command, args) => command === "search_videos" ? batch(1 + 20 * (Number(args.page) - 1)) : base(command));
  const results = h.nodes.searchResults;
  let height = 300, content = 1000;
  Object.defineProperties(results, {
    clientWidth: { get: () => 750 },
    clientHeight: { get: () => height },
    scrollHeight: { get: () => content },
  });
  const navigate = (view: string) => h.fire(h.doc.querySelector(`#sidebar [data-view="${view}"]`)!, "click");
  const requests = () => h.calls.filter(call => call.command === "search_videos");
  await navigate("search");
  h.nodes.searchKeyword.value = "合成曲目";
  await h.fire(h.doc.querySelector('[data-tids="28"]')!, "click");
  await h.fire(h.doc.querySelector('[data-sort-mode="collection"]')!, "click");
  const first = results.children[0];
  await h.fire(first.querySelector("button.track")!, "click", { detail: 0 });
  results.scrollTop = 680;
  await h.fire(results, "scroll");
  assert.equal(requests().at(-1)?.args.page, 2);
  assert.equal(requests().at(-1)?.args.sortMode, "collection");
  assert.equal(results.children.length, 40);
  assert.equal(results.children[0], first);
  assert.equal(results.children[20].querySelector("button.track")?.getAttribute("data-bvid"), track(21).bvid);
  assert.equal(h.store.getState().playbackQueue.queue.length, 40);
  assert.equal(results.scrollTop, 680);
  const count = requests().length;
  await navigate("home");
  await h.fire(results, "scroll");
  await navigate("search");
  await h.fire(results, "scroll");
  const nextTheme = h.store.getState().settings.theme === "dark" ? "light" : "dark";
  h.store.actions.settings.setTheme(nextTheme, false);
  assert.equal(h.store.getState().settings.theme, nextTheme);
  await h.fire(results, "scroll");
  height = 310;
  h.window.dispatchEvent(new h.window.Event("resize"));
  await h.fire(results, "scroll");
  assert.equal(requests().length, count);
  assert.equal(results.scrollTop, 680);
  assert.equal(results.children[0], first);
  assert.equal(h.nodes.searchKeyword.value, "合成曲目");
  assert.equal(h.doc.querySelector('[data-tids="28"]')?.getAttribute("aria-selected"), "true");
  assert.equal(h.doc.querySelector('[data-sort-mode="collection"]')?.getAttribute("aria-selected"), "true");
  height = 320;
  results.scrollTop = 684;
  await h.fire(results, "scroll");
  assert.equal(requests().length, count, "layout-induced offset changes do not load the next page");
  content = 1800;
  results.scrollTop = 1480;
  await h.fire(results, "scroll");
  assert.equal(requests().length, count + 1);
  assert.equal(requests().at(-1)?.args.page, 3);
  assert.equal(results.children[40].querySelector("button.track")?.getAttribute("data-bvid"), track(41).bvid);
});

function fakeIntervals(h: { window: Awaited<ReturnType<typeof realFixture>>["window"] }) {
  const intervals = new Map<number, () => void>();
  let nextId = 0;
  Object.defineProperty(h.window, "setInterval", { configurable: true, writable: true, value: (callback: () => void) => { intervals.set(++nextId, callback); return nextId; } });
  Object.defineProperty(h.window, "clearInterval", { configurable: true, writable: true, value: (id: number) => { intervals.delete(id); } });
  return {
    size: () => intervals.size,
    tick(times = 1) { for (let index = 0; index < times; index++) for (const callback of [...intervals.values()]) callback(); },
  };
}

test("即时预览面板保持打开时冷却提示到期自动消失，不重新请求", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const intervals = fakeIntervals(h);
  h.initializeDiscoveryHeader();
  h.reply(async command => {
    if (command === "search_videos") throw "SEARCH_TEMPORARILY_RESTRICTED:3";
    return null;
  });
  h.store.actions.header.query("受限");
  await h.advance(450);
  assert.match(h.store.getState().header.error, /3 秒/);
  await h.advance(3000);
  intervals.tick();
  assert.equal(h.store.getState().header.error, "");
  assert.equal(intervals.size(), 0);
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, 1);
});

test("restricted search shows the shared Chinese notice without leaking the backend error", async () => {
  const h = await fixture(); try {
    fakeIntervals(h);
    h.reply(async () => { throw "SEARCH_TEMPORARILY_RESTRICTED:60"; });
    await h.search.runSearch({ userKeyword: "受限" });
    assert.equal(h.nodes.searchStatus.textContent, "B 站暂时限制了搜索，请约 60 秒后再试");
    assert.equal(h.doc.querySelector("#search-alert")?.textContent, "B 站暂时限制了搜索，请约 60 秒后再试");
    assert.doesNotMatch(h.doc.body.textContent ?? "", /SEARCH_TEMPORARILY_RESTRICTED/);
    assert.ok(h.warnings.some(args => args.some(arg => String(arg) === "SEARCH_TEMPORARILY_RESTRICTED:60")));
  } finally { h.dispose(); }
});

test("ordinary search failures log the raw error and show only the friendly copy", async () => {
  const h = await fixture(); try {
    h.reply(async () => { throw "Bilibili search request failed: timeout"; });
    await h.search.runSearch({ userKeyword: "失败" });
    assert.equal(h.nodes.searchStatus.textContent, "搜索失败，请稍后重试");
    assert.equal(h.doc.querySelector("#search-alert")?.textContent, "搜索失败，请稍后重试");
    assert.doesNotMatch(h.doc.body.textContent ?? "", /timeout|Bilibili/);
    assert.ok(h.warnings.some(args => args.some(arg => String(arg).includes("timeout"))));
  } finally { h.dispose(); }
});

test("failed pagination pauses automatic loading until the retry button is clicked", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const list = h.nodes.searchResults;
  Object.defineProperties(list, { clientWidth: { value: 750 }, clientHeight: { value: 300 }, scrollHeight: { value: 1000 } });
  h.reply(async (command, args) => {
    if (command !== "search_videos") return null;
    if (args.page === 1) return batch();
    if (args.page === 2) throw new Error("Bilibili search request failed: timeout");
    return [track(50)];
  });
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  h.nodes.searchKeyword.value = "分页";
  await h.fire(h.nodes.searchForm, "submit");
  list.scrollTop = 690; await h.fire(list, "scroll");
  assert.equal(h.search.getSearchSnapshot().loadMoreFailed, true);
  assert.equal(h.nodes.searchStatus.textContent, "加载更多失败，请稍后重试");
  const button = h.doc.querySelector<HTMLButtonElement>("#search-retry-button")!;
  assert.equal(button.textContent, "加载失败，点击重试");
  assert.equal(button.disabled, false);
  const count = h.calls.filter(call => call.command === "search_videos").length;
  list.scrollTop = 700; await h.fire(list, "scroll");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, count, "auto loading stays paused");
  h.reply(async (command, args) => command === "search_videos" && args.page === 2 ? [track(50)] : null);
  await h.fire(button, "click");
  await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, count + 1);
  assert.equal(h.search.getSearchSnapshot().loadMoreFailed, false);
  assert.equal(h.doc.querySelector("#search-retry-button"), null);
});

test("restricted pagination disables the retry button until the visible countdown ends", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const intervals = fakeIntervals(h);
  const list = h.nodes.searchResults;
  let restricted = true;
  Object.defineProperties(list, { clientWidth: { value: 750 }, clientHeight: { value: 300 }, scrollHeight: { value: 1000 } });
  h.reply(async (command, args) => {
    if (command !== "search_videos") return null;
    if (args.page === 1) return batch();
    if (args.page === 2 && restricted) throw "SEARCH_TEMPORARILY_RESTRICTED:2";
    return [track(50)];
  });
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  h.nodes.searchKeyword.value = "冷却";
  await h.fire(h.nodes.searchForm, "submit");
  list.scrollTop = 690; await h.fire(list, "scroll");
  const button = h.doc.querySelector<HTMLButtonElement>("#search-retry-button")!;
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "加载失败，请约 2 秒后重试");
  assert.equal(h.doc.querySelector("#search-alert")?.textContent, "B 站暂时限制了搜索，请约 2 秒后再试");
  assert.equal(intervals.size(), 1);
  const count = h.calls.filter(call => call.command === "search_videos").length;
  await h.fire(button, "click");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, count, "disabled retry does not request");
  intervals.tick();
  assert.equal(button.textContent, "加载失败，请约 1 秒后重试");
  intervals.tick();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "加载失败，点击重试");
  assert.equal(h.doc.querySelector("#search-alert")?.textContent, "加载更多失败，请稍后重试");
  assert.equal(intervals.size(), 0);
  restricted = false;
  await h.fire(button, "click");
  await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, count + 1);
  assert.equal(h.doc.querySelector("#search-retry-button"), null);
});

test("clicking the active search sidebar item during cooldown only refreshes the notice", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const intervals = fakeIntervals(h);
  h.reply(async command => command === "search_videos" ? (() => { throw "SEARCH_TEMPORARILY_RESTRICTED:60"; })() : null);
  const sidebar = h.doc.querySelector<HTMLButtonElement>('#sidebar [data-view="search"]')!;
  await h.fire(sidebar, "click");
  h.nodes.searchKeyword.value = "受限";
  await h.search.runSearch({ userKeyword: "受限" });
  const count = h.calls.filter(call => call.command === "search_videos").length;
  await h.advance(3000);
  await h.fire(sidebar, "click");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, count, "冷却中点击侧栏不发请求");
  assert.equal(h.nodes.searchStatus.textContent, "B 站暂时限制了搜索，请约 60 秒后再试");
  intervals.tick();
  assert.equal(h.nodes.searchStatus.textContent, "B 站暂时限制了搜索，请约 59 秒后再试");
  h.reply(async () => [track(1)]);
  intervals.tick(59);
  assert.equal(intervals.size(), 0);
  await h.advance(3000);
  await h.fire(sidebar, "click");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, count, "冷却结束后点击侧栏也不发请求");
  await h.fire(h.nodes.searchForm, "submit");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, count + 1);
});

test("合集先显示，100 毫秒后移入列表仍复用缓存并合并优先查询结果", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const base = responses();
  const videos = batch().map((row, i) => ({ ...row, durationSeconds: i < 9 ? 900 : 180, collectionRank: i + 1 }));
  const counts = (videos: number) => ({ videos, pages: [] });
  const calls: string[] = [];
  h.reply(async (command, args) => {
    if (command === "search_videos") return videos;
    if (command === "get_cached_video_pages") return { [track(4).bvid]: counts(3) };
    if (command === "get_video_meta") {
      calls.push(String(args.bvid));
      return counts(args.bvid === track(2).bvid ? 4 : 1);
    }
    return base(command);
  });
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  h.nodes.searchKeyword.value = "曲目";
  await h.fire(h.doc.querySelector('[data-sort-mode="collection"]')!, "click");
  const ids = () => h.store.getState().search.results.slice(0, 3).map(v => v.bvid);
  assert.deepEqual(ids(), [1, 2, 3].map(i => track(i).bvid));
  await h.advance(0);
  assert.deepEqual(ids(), [4, 1, 2].map(i => track(i).bvid));
  const first = h.doc.querySelectorAll("#search-results .track-row");
  for (const i of [1, 7, 2, 3, 4, 5, 6]) h.visible(first[i]);
  await h.advance(100);
  await nextDomEventTurn();
  await h.fire(first[1], "pointerover");
  assert.equal(h.store.actions.search.isPageOrderOpen(), true);
  await h.advance(1399);
  assert.equal(ids()[0], track(4).bvid);
  await h.advance(1);
  assert.deepEqual(ids(), [2, 4, 1].map(i => track(i).bvid));
  assert.deepEqual(calls, [1, 2, 3, 5, 6, 7].map(i => track(i).bvid));
  await h.advance(300);
  assert.deepEqual(calls, [1, 2, 3, 5, 6, 7, 8].map(i => track(i).bvid));
});

test("按下合集行后顺序固定，当前页和翻页仍显示分P角标", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const base = responses();
  const videos = batch().map((row, i) => ({ ...row, durationSeconds: 900, collectionRank: i + 1 }));
  h.reply(async (command, args) => {
    if (command === "search_videos") return args.page === 2 ? [track(21)] : videos;
    if (command === "get_cached_video_pages") return {};
    if (command === "get_video_meta") return { videos: 5, pages: [] };
    return base(command);
  });
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  h.nodes.searchKeyword.value = "曲目";
  await h.fire(h.doc.querySelector('[data-sort-mode="collection"]')!, "click");
  const rows = () => h.doc.querySelectorAll("#search-results .track-row");
  await nextDomEventTurn();
  await h.fire(rows()[7], "pointerdown");
  assert.equal(h.store.actions.search.isPageOrderOpen(), false);
  await h.advance(0);
  h.visible(rows()[7]);
  await h.advance(3000);
  assert.equal(rows()[7].querySelector(".page-count-badge")?.textContent, "5P");
  assert.deepEqual(h.store.getState().search.results.map(row => row.bvid), videos.map(row => row.bvid));
  await h.search.loadMoreSearchResults();
  await h.advance(0);
  h.visible(rows()[20]);
  await h.advance(300);
  assert.equal(rows()[20].querySelector(".page-count-badge")?.textContent, "5P");
  assert.deepEqual(h.calls.filter(call => call.command === "get_video_meta").map(call => call.args.bvid), [track(8).bvid, track(21).bvid]);
});
