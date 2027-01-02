import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationStore } from "../ui/store/app-state.ts";
import type { HomeAdapter } from "../ui/store/app-state.ts";
import type { SearchSnapshot } from "../ui/features/search/search-state.ts";

const track = (index: number) => ({ bvid: `BV${String(index).padStart(10, "0")}`, title: `曲目${index}`, uploader: "作者", thumbnailUrl: "", durationSeconds: 60, playCount: 0, pubdate: 0 });
const page = Array.from({ length: 20 }, (_, i) => track(i));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  const calls: { command: string; args: unknown }[] = [];
  const reports: unknown[][] = [];
  let reply: (command: string, args: unknown) => Promise<unknown> = async () => page;
  const adapter: HomeAdapter = {
    invoke: ((command: string, args: unknown) => { calls.push({ command, args }); return reply(command, args); }) as HomeAdapter["invoke"],
    setTimeout: () => 0, clearTimeout() {}, report(...args) { reports.push(args); },
  };
  const store = createApplicationStore(adapter, { freeze: true, onSubscriberError: error => reports.push([error]) });
  return { store, actions: store.actions.search, read: () => store.getState().search, calls, reports, reply(next: typeof reply) { reply = next; } };
}

test("search actions run without DOM and publish complete immutable phases with home isolation", async () => {
  assert.equal("window" in globalThis, false);
  assert.equal("document" in globalThis, false);
  const h = fixture();
  const initial = h.store.getState();
  const phases: SearchSnapshot[] = [];
  h.store.subscribe(state => phases.push(state.search));
  h.store.subscribe(() => { throw new Error("listener failure"); });
  await h.actions.runSearch({ userKeyword: "  歌曲  " });
  assert.equal(phases.length, 2);
  assert.equal(phases[0].searchBusy, true);
  assert.equal(phases[0].view.buttonDisabled, true);
  assert.equal(phases[1].searchBusy, false);
  assert.equal(phases[1].view.buttonDisabled, false);
  assert.equal(phases[1].results.length, 20);
  assert.equal(initial.search.results.length, 0);
  assert.equal(phases[0].results.length, 0);
  assert.equal(h.store.getState().home, initial.home);
  assert.equal(h.reports.length, 2);
  assert.throws(() => { (phases[1].results as unknown as { title: string }[])[0].title = "修改"; }, TypeError);
  assert.throws(() => { (phases[1].results as unknown as unknown[]).push({}); }, TypeError);
});

test("search actions discard obsolete success failure and pagination after a new version", async () => {
  const h = fixture();
  const old = deferred<CommandContract.SearchVideo[]>();
  h.reply(() => old.promise);
  const pending = h.actions.runSearch({ userKeyword: "旧" });
  h.reply(async () => page);
  await h.actions.runSearch({ userKeyword: "新" });
  const current = h.read();
  old.resolve([track(100)]); await pending;
  assert.equal(h.read(), current);
  const late = deferred<CommandContract.SearchVideo[]>();
  h.reply(() => late.promise);
  const pagination = h.actions.loadMoreSearchResults(() => "新");
  h.reply(async () => [track(101)]);
  await h.actions.runSearch({ userKeyword: "下一次" });
  const next = h.read();
  late.reject(new Error("旧分页失败")); await pagination;
  assert.equal(h.read(), next);
  const failure = deferred<CommandContract.SearchVideo[]>();
  h.reply(() => failure.promise);
  const failing = h.actions.runSearch({ userKeyword: "失败" });
  const version = h.actions.resetForBv();
  assert.equal(h.read().requestVersion, version);
  assert.equal(h.read().searchBusy, false);
  const reset = h.read();
  failure.reject(new Error("迟到")); await failing;
  assert.equal(h.read(), reset);
});

test("新搜索失败不换展示条件，续页与落盘都用上次成功的词、分区和类型", async () => {
  const h = fixture();
  h.actions.chooseDivision(31); h.actions.chooseSort("single");
  await h.actions.runSearch({ userKeyword: "甲" });
  const first = h.read();
  h.actions.chooseDivision(28); h.actions.chooseSort("collection");
  const gate = deferred<CommandContract.SearchVideo[]>();
  h.reply(() => gate.promise);
  const pending = h.actions.runSearch({ userKeyword: "乙" });
  await h.actions.loadMoreSearchResults(() => "乙");
  assert.equal(h.calls.length, 2);
  gate.reject(Error("断网")); await pending;
  assert.equal(h.read().hasMore, true);
  assert.equal(h.read().results, first.results);
  assert.equal(h.read().displayed, first.displayed);
  const saved: CommandContract.SearchStatePage[] = [];
  h.reply(async () => [track(101)]);
  await h.actions.loadMoreSearchResults(() => "乙", undefined, value => saved.push(value));
  assert.deepEqual(h.calls.at(-1)!.args, { keyword: "甲", page: 2, tids: 31, order: null, rerank: true, sortMode: "single" });
  assert.deepEqual(saved.map(p => [p.keyword, p.page, p.tids, p.sortMode]), [["甲", 2, 31, "single"]]);
  await h.actions.runSearch({ userKeyword: "乙" });
  assert.deepEqual(h.calls.at(-1)!.args, { keyword: "乙", page: 1, tids: 28, rerank: true, sortMode: "collection" });
});

test("新搜索失败后旧列表翻页受限，用账号搜索只重试受限的列表条件", async () => {
  const h = fixture();
  h.actions.chooseDivision(31); h.actions.chooseSort("single");
  await h.actions.runSearch({ userKeyword: "甲" });
  h.actions.chooseDivision(28); h.actions.chooseSort("collection");
  h.reply(async () => { throw Error("断网"); });
  await h.actions.runSearch({ userKeyword: "乙" });
  h.reply(async () => { throw "SEARCH_TEMPORARILY_RESTRICTED"; });
  await h.actions.loadMoreSearchResults(() => "乙");
  assert.equal(h.read().loadMoreFailed, true);
  h.reply(async () => page);
  await h.actions.runSearch({ userKeyword: "乙", account: true });
  assert.deepEqual(h.calls.at(-1)!.args, { keyword: "甲", page: 1, tids: 31, sortMode: "single", rerank: true, account: true });
});

test("新搜索被限制后保留旧列表，但滚到底不再自动请求", async () => {
  const h = fixture();
  await h.actions.runSearch({ userKeyword: "甲" });
  h.reply(async () => { throw "SEARCH_TEMPORARILY_RESTRICTED"; });
  await h.actions.runSearch({ userKeyword: "乙" });
  const limited = h.read(), sent = h.calls.length;
  assert.equal(limited.hasMore && limited.restricted, true);
  await h.actions.loadMoreSearchResults(() => "乙"); await h.actions.loadMoreSearchResults(() => "甲");
  assert.equal(h.calls.length, sent);
  assert.equal(h.read(), limited, "提示和「用账号搜索」仍指向受限的新词");
  h.reply(async () => page);
  await h.actions.runSearch({ userKeyword: limited.userKeyword, account: true });
  assert.deepEqual(h.calls.at(-1)!.args, { keyword: "乙", page: 1, tids: 3, sortMode: "all", rerank: true, account: true });
});

test("账号列表遇到游客新词失败后仍以原身份翻页，退出后不再使用原账号", async () => {
  const h = fixture();
  await h.actions.runSearch({ userKeyword: "账号词", account: true });
  h.reply(async () => { throw Error("断网"); });
  await h.actions.runSearch({ userKeyword: "游客词" });
  const saved: CommandContract.SearchStatePage[] = [];
  h.reply(async () => page.map((_, index) => track(index + 20)));
  await h.actions.loadMoreSearchResults(() => "游客词", undefined, value => saved.push(value));
  assert.deepEqual(h.calls.at(-1)!.args, { keyword: "账号词", page: 2, tids: 3, order: null, rerank: true, sortMode: "all", account: true });
  assert.deepEqual(saved, []);
  const reset = h.actions.resetAccount();
  assert.equal(reset.hasMore, false);
  assert.equal(reset.displayed.account, false);
});

test("同词重搜成功才切换展示版本，空结果也替换，晚到响应不能回退", async () => {
  const h = fixture();
  await h.actions.runSearch({ userKeyword: "甲" });
  const first = h.read(), old = deferred<CommandContract.SearchVideo[]>();
  h.reply(() => old.promise);
  const pending = h.actions.runSearch({ userKeyword: "乙" });
  h.actions.updateMetadata(0, first.requestVersion, { ...track(0), title: "仍在展示" });
  assert.equal(h.read().results[0].title, "仍在展示");
  h.reply(async () => []);
  await h.actions.runSearch({ userKeyword: "甲" });
  const current = h.read();
  assert.equal(current.displayed.version, current.requestVersion);
  assert.notEqual(current.displayed.version, first.requestVersion);
  assert.equal(current.displayed.keyword, "甲");
  assert.equal(current.results.length, 0);
  old.resolve(page); await pending;
  assert.equal(h.read(), current);
});

test("search actions discard edited drafts and deduplicate pages before queue coordination", async () => {
  const h = fixture();
  await h.actions.runSearch({ userKeyword: "歌曲" });
  const first = h.read();
  h.reply(async () => [track(20)]);
  const calls = h.calls.length;
  await h.actions.loadMoreSearchResults(() => "已修改");
  assert.equal(h.calls.length, calls);
  let draft = "歌曲";
  const editing = h.actions.loadMoreSearchResults(() => draft);
  draft = "已修改"; await editing;
  assert.equal(h.read().view.status, first.view.status);
  assert.equal(h.read().results, first.results);
  assert.equal(h.read().page, 1);
  assert.equal(h.read().isLoadingMore, false);
  h.reply(async () => [track(0), track(20), track(20), ...Array.from({ length: 17 }, () => track(1))]);
  const coordinated: string[][] = [];
  await h.actions.loadMoreSearchResults(() => "歌曲", (videos, completed) => {
    const unique = h.actions.appendResults(videos, entries => coordinated.push(entries.map(v => v.bvid)), completed);
    return unique.length;
  });
  assert.deepEqual(coordinated, [[track(20).bvid]]);
  assert.equal(h.read().results.length, 21);
  assert.equal(h.read().page, 2);
  assert.equal(h.read().hasMore, true);
  assert.equal(h.read().isLoadingMore, false);
  h.reply(async () => [track(20)]);
  await h.actions.loadMoreSearchResults(() => "歌曲");
  assert.equal(h.read().results.length, 21);
  assert.equal(h.read().hasMore, false);
  assert.equal(h.read().view.status, "没有更多了");
  assert.equal(first.results.length, 20);
});

test("search actions preserve division sorting reranking and hot query pagination parameters", async () => {
  const h = fixture();
  h.actions.chooseDivision(31);
  h.actions.chooseSort("click");
  await h.actions.runSearch({ userKeyword: "" });
  assert.deepEqual(h.calls[0].args, { keyword: "音乐", page: 1, tids: 31, rerank: false, order: "click" });
  await h.actions.loadMoreSearchResults(() => "");
  assert.deepEqual(h.calls[1].args, { keyword: "音乐", page: 2, tids: 31, order: "click", rerank: false });
  h.actions.chooseSort("click");
  assert.equal(h.read().sortMode, "all");
  await h.actions.runSearch({ userKeyword: "歌曲" });
  assert.deepEqual(h.calls[2].args, { keyword: "歌曲", page: 1, tids: 31, rerank: true, sortMode: "all" });
});

test("search actions record history without waiting and restore without recording or saving failures", async () => {
  const h = fixture();
  const history = deferred<unknown>();
  h.reply(command => command === "record_search_history" ? history.promise : Promise.resolve([track(1)]));
  const saved: string[] = [];
  await h.actions.runSearch({ userKeyword: "歌曲", recordHistory: true, saveKeyword: keyword => saved.push(keyword) });
  assert.equal(h.read().searchBusy, false);
  assert.deepEqual(h.calls.map(call => call.command), ["search_videos", "record_search_history"]);
  assert.deepEqual(saved, ["歌曲"]);
  history.reject(new Error("历史失败")); await Promise.resolve();
  assert.equal(h.reports.length, 1);
  await h.actions.runSearch({ userKeyword: "歌曲", saveKeyword: keyword => saved.push(keyword) });
  assert.equal(h.calls.filter(call => call.command === "record_search_history").length, 1);
  assert.match(h.read().view.status ?? "", /找到 1 个普通视频/);
  h.reply(async () => { throw new Error("请求失败"); });
  await h.actions.runSearch({ userKeyword: "不保存", saveKeyword: keyword => saved.push(keyword) });
  assert.deepEqual(saved, ["歌曲", "歌曲"]);
  assert.equal(h.read().view.status, "搜索失败，请稍后重试");
  assert.equal(h.read().view.alert, "搜索失败，请稍后重试");
  assert.equal(h.reports.at(-1)?.[0], "warn");
  assert.match(String(h.reports.at(-1)?.[1]), /search failed/);
});

test("search metadata actions copy only the matching result and ignore stale source versions", async () => {
  const h = fixture();
  await h.actions.runSearch({ userKeyword: "歌曲" });
  const before = h.read();
  const metadata = { title: "新标题", uploader: "新作者", thumbnailUrl: "", durationSeconds: 90 };
  h.actions.updateMetadata(0, before.requestVersion - 1, metadata);
  assert.equal(h.read(), before);
  h.actions.updateMetadata(0, before.requestVersion, metadata);
  assert.equal(h.read().results[0].title, "新标题");
  assert.equal(before.results[0].title, "曲目0");
  assert.equal(h.read().results[1], before.results[1]);
  assert.equal(h.read().view, before.view);
  h.actions.refreshResults();
  assert.notEqual(h.read().view.rowsVersion, before.view.rowsVersion);
});

test("search busy actions preserve last writer button behavior across search and BV preparation", async () => {
  const h = fixture();
  const response = deferred<CommandContract.SearchVideo[]>();
  h.reply(() => response.promise);
  const pending = h.actions.runSearch({ userKeyword: "歌曲" });
  h.actions.setPlaybackBusy(true);
  assert.equal(h.read().playbackBusy, true);
  assert.equal(h.read().view.buttonSource, "playback");
  response.resolve([track(1)]); await pending;
  assert.equal(h.read().playbackBusy, true);
  assert.equal(h.read().view.buttonDisabled, false);
  assert.equal(h.read().view.buttonSource, "search");
  h.actions.setPlaybackBusy(true);
  assert.equal(h.read().view.buttonDisabled, true);
  h.actions.setPlaybackBusy(false);
  assert.equal(h.read().view.buttonDisabled, false);
});
test("搜索受限时首屏、切分区和翻页都在搜索区域显示同一提示", async () => {
  const h = fixture();
  const reject = async () => { throw "SEARCH_TEMPORARILY_RESTRICTED"; };
  for (const tids of [3, 28]) {
    h.actions.chooseDivision(tids);
    h.reply(reject);
    await h.actions.runSearch({ userKeyword: "歌曲" });
    assert.equal(h.read().view.status, "B 站暂时限制了搜索，可稍后手动重试");
    assert.equal(h.read().view.alert, "B 站暂时限制了搜索，可稍后手动重试");
    assert.equal(h.read().cooldownRemaining, 0);
  assert.equal(h.read().restricted, true);
    assert.equal(h.read().view.buttonDisabled, false);
  }
  h.reply(async () => page);
  await h.actions.runSearch({ userKeyword: "歌曲" });
  assert.equal(h.read().cooldownRemaining, 0);
  h.reply(reject);
  await h.actions.loadMoreSearchResults(() => "歌曲");
  assert.equal(h.read().view.status, "B 站暂时限制了搜索，可稍后手动重试");
  assert.equal(h.read().cooldownRemaining, 0);
  assert.equal(h.read().restricted, true);
  assert.equal(h.read().loadMoreFailed, true);
  assert.equal(h.read().isLoadingMore, false);
  assert.equal(h.read().results.length, page.length);
  assert.equal(h.calls.filter(c => c.command === "search_videos").length, 4);
  assert.equal(h.reports.length, 3);
  assert.equal(h.reports.at(-1)?.[2], "SEARCH_TEMPORARILY_RESTRICTED");
});

test("restricted payload seconds drive the notice and the controller-independent countdown", async () => {
  const h = fixture();
  h.reply(async () => { throw "SEARCH_TEMPORARILY_RESTRICTED:300"; });
  await h.actions.runSearch({ userKeyword: "歌曲" });
  assert.equal(h.read().view.status, "B 站暂时限制了搜索，请约 300 秒后再试");
  assert.equal(h.read().cooldownRemaining, 300);
  h.actions.tickCooldown();
  assert.equal(h.read().cooldownRemaining, 299);
  assert.equal(h.read().view.status, "B 站暂时限制了搜索，请约 299 秒后再试");
  assert.equal(h.read().view.alert, "B 站暂时限制了搜索，请约 299 秒后再试");
  for (let index = 0; index < 299; index++) h.actions.tickCooldown();
  assert.equal(h.read().cooldownRemaining, 0);
  assert.equal(h.read().view.status, "");
  assert.equal(h.read().view.alert, null);
  h.actions.showRestrictionNotice();
  assert.equal(h.read().view.status, "");
});

test("failed pagination pauses automatic loading until an explicit retry succeeds", async () => {
  const h = fixture();
  await h.actions.runSearch({ userKeyword: "歌曲" });
  h.reply(async () => { throw new Error("Bilibili search request failed: timeout"); });
  await h.actions.loadMoreSearchResults(() => "歌曲");
  assert.equal(h.read().view.status, "加载更多失败，请稍后重试");
  assert.equal(h.read().view.alert, "加载更多失败，请稍后重试");
  assert.equal(h.read().loadMoreFailed, true);
  assert.doesNotMatch(h.read().view.status ?? "", /Bilibili|timeout/);
  assert.equal(h.reports.at(-1)?.[0], "warn");
  const calls = h.calls.filter(call => call.command === "search_videos").length;
  await h.actions.loadMoreSearchResults(() => "歌曲");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, calls);
  h.actions.chooseDivision(28);
  assert.equal(h.read().loadMoreFailed, false);
  h.reply(async () => page);
  await h.actions.runSearch({ userKeyword: "歌曲" });
  h.reply(async () => { throw new Error("again"); });
  await h.actions.loadMoreSearchResults(() => "歌曲");
  h.reply(async () => [track(50)]);
  await h.actions.loadMoreSearchResults(() => "歌曲", undefined, undefined, { retry: true });
  assert.equal(h.read().loadMoreFailed, false);
  assert.equal(h.read().results.length, page.length + 1);
});

test("restricted pagination keeps the retry gated until the countdown reaches zero", async () => {
  const h = fixture();
  await h.actions.runSearch({ userKeyword: "歌曲" });
  h.reply(async () => { throw "SEARCH_TEMPORARILY_RESTRICTED:2"; });
  await h.actions.loadMoreSearchResults(() => "歌曲");
  assert.equal(h.read().loadMoreFailed, true);
  assert.equal(h.read().cooldownRemaining, 2);
  assert.equal(h.read().view.status, "B 站暂时限制了搜索，请约 2 秒后再试");
  h.actions.tickCooldown();
  assert.equal(h.read().view.status, "B 站暂时限制了搜索，请约 1 秒后再试");
  assert.equal(h.read().loadMoreFailed, true);
  h.actions.tickCooldown();
  assert.equal(h.read().cooldownRemaining, 0);
  assert.equal(h.read().loadMoreFailed, true);
  assert.equal(h.read().view.status, "加载更多失败，请稍后重试");
  assert.equal(h.read().view.alert, "加载更多失败，请稍后重试");
  h.reply(async () => [track(50)]);
  await h.actions.loadMoreSearchResults(() => "歌曲", undefined, undefined, { retry: true });
  assert.equal(h.read().loadMoreFailed, false);
  assert.equal(h.read().results.length, page.length + 1);
});

test("点「用账号搜索」才带账号，受限、成功与分页都不影响游客等待", async () => {
  const h = fixture();
  h.reply(async () => { throw "SEARCH_TEMPORARILY_RESTRICTED:30"; });
  await h.actions.runSearch({ userKeyword: "歌曲", loggedIn: true });
  assert.equal(h.calls.length, 1, "受限后停下，不用账号补搜");
  assert.equal(h.read().restricted, true);
  assert.equal(h.read().account, false, "受限后不自动切换身份");
  assert.equal("account" in (h.calls.at(-1)!.args as object), false);
  h.reply(async () => page);
  const saved: unknown[] = [];
  await h.actions.runSearch({ userKeyword: "歌曲", account: true, saveResult: value => saved.push(value) });
  assert.equal((h.calls.at(-1)!.args as { account?: boolean }).account, true);
  assert.deepEqual(saved, [], "账号结果不写入可恢复的游客搜索");
  await h.actions.loadMoreSearchResults(() => "歌曲", undefined, undefined, { retry: true });
  assert.deepEqual(h.calls.at(-1)!.args, { keyword: "歌曲", page: 2, tids: 3, order: null, rerank: true, sortMode: "all", account: true, manual: true });
  h.reply(async () => { throw "ACCOUNT_SEARCH_LOGIN_REQUIRED"; });
  await h.actions.runSearch({ userKeyword: "歌曲", account: true });
  assert.equal(h.read().view.alert, "账号登录已失效，请重新登录");
  assert.equal(h.read().results.length, page.length, "失败保留已有结果");
  h.reply(async () => page);
  await h.actions.runSearch({ userKeyword: "歌曲" });
  assert.equal(h.read().account, false, "下一次搜索回到游客");
});

test("游客没搜到且已登录时用账号补搜一次；未登录、热门或账号受限时不再请求", async () => {
  const h = fixture();
  const accounts = () => h.calls.filter(call => call.command === "search_videos").map(call => (call.args as { account?: boolean }).account ?? false);
  h.reply(async (_command, args) => (args as { account?: boolean }).account ? page : []);
  const saved: unknown[] = [];
  await h.actions.runSearch({ userKeyword: "冷门", loggedIn: true, saveResult: value => saved.push(value) });
  assert.deepEqual(accounts(), [false, true]);
  assert.equal(h.read().account, true); assert.equal(h.read().results.length, page.length); assert.deepEqual(saved, []);
  h.calls.length = 0;
  await h.actions.runSearch({ userKeyword: "冷门" });
  await h.actions.runSearch({ userKeyword: "", loggedIn: true });
  assert.deepEqual(accounts(), [false, false]);
  h.calls.length = 0;
  h.reply(async (_command, args) => { if ((args as { account?: boolean }).account) throw "SEARCH_TEMPORARILY_RESTRICTED"; return []; });
  await h.actions.runSearch({ userKeyword: "冷门", loggedIn: true });
  assert.deepEqual(accounts(), [false, true]);
  assert.equal(h.read().account, false); assert.equal(h.read().restricted, false);
  assert.match(h.read().view.status!, /没有找到普通视频。用账号再搜时：B 站暂时限制了搜索/);
});

test("游客查询等待期间换号不会把旧词交给新账号补搜", async () => {
  const h = fixture(), late = deferred<CommandContract.SearchVideo[]>();
  h.reply(() => late.promise);
  const pending = h.actions.runSearch({ userKeyword: "旧词", loggedIn: true });
  h.actions.resetAccount();
  late.resolve([]);
  await pending;
  assert.equal(h.calls.length, 1);
  assert.equal(h.read().searchBusy, false);
  assert.equal(h.read().account, false);
});

test("账号身份变化丢弃在途账号搜索并回到游客", async () => {
  const h = fixture();
  const late = deferred<CommandContract.SearchVideo[]>();
  h.reply(() => late.promise);
  const pending = h.actions.runSearch({ userKeyword: "歌曲", account: true });
  const reset = h.actions.resetAccount();
  assert.equal(reset.account, false);
  assert.equal(reset.searchBusy, false);
  assert.equal(reset.view.buttonDisabled, false);
  assert.equal(reset.requestVersion, h.read().requestVersion + 1);
  late.resolve(page); await pending;
  h.reply(async () => page); await h.actions.runSearch({ userKeyword: "歌曲" });
  assert.equal(h.actions.resetAccount(), h.read(), "游客搜索不受账号变化影响");
});

test("只有相关多 P 提前，单曲模式仅后移已知多 P，全部保留原序", async () => {
  const h = fixture();
  const videos = [track(1), { ...track(2), collectionRank: 1 }, { ...track(3), collectionRank: 2 }, track(4)];
  h.reply(async () => videos);
  for (const n of [1, 3]) h.store.actions.pages.remember(track(n).bvid, { videos: 4, pages: [] });
  for (const [mode, ids] of [["collection", [3, 1, 2, 4]], ["single", [2, 4, 1, 3]], ["all", [1, 2, 3, 4]]] as const) {
    h.actions.chooseSort(mode);
    await h.actions.runSearch({ userKeyword: "曲目" });
    assert.deepEqual(h.read().results.map(row => row.bvid), ids.map(i => track(i).bvid));
  }
});
