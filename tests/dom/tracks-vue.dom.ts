import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fixture, seed, track, responses, deferred, videoMeta } from "./tracks-fixture.ts";

type Harness = Awaited<ReturnType<typeof fixture>>;
async function run(body: (h: Harness) => Promise<void>) { const h = await fixture(); try { await body(h); assert.equal(h.warnings.filter(args => String(args[0]).includes("Vue")).length, 0); } finally { h.dispose(); } }
const baseline: { matrix: { source: "ranking" | "recommendation" | "search"; state: string; html: string }[] } = JSON.parse(fs.readFileSync(new URL("../fixtures/vue/tracks-baseline.json", import.meta.url), "utf8"));
for (const entry of baseline.matrix) test(`Vue track HTML matches old ${entry.source} ${entry.state}`, () => run(async h => {
  const items = entry.state === "empty" ? [] : entry.state === "duplicate" ? [track(1), { ...track(1), title: "第二次出现" }] : [{ ...track(1), ...(entry.state === "cover" ? { thumbnailUrl: "https://example.invalid/cover.jpg" } : {}) }];
  if (entry.state === "unavailable") h.store.actions.library.markUnavailable(track(1).bvid, "该视频已被删除或设为私密");
  if (entry.state === "badge") h.store.actions.pages.remember(track(1).bvid, videoMeta);
  let list: HTMLElement;
  if (entry.state === "skeleton") {
    h.reply(async command => command === "get_ai_config" ? { hasKey: false } : new Promise(() => {}));
    void h.home.refreshAiKeyState(); await h.microtasks();
    h.store.actions.openHomeSection("ranking");
    list = h.doc.querySelector("#home-ranking-list")!;
  }
  else list = await seed(h, entry.source, items);
  if (entry.state === "favorite") { h.reply(responses(items)); await h.store.actions.library.toggleFavorite(items[0]); h.core.updateQueueUi(); }
  if (entry.state === "playing") { h.store.actions.playbackQueue.replaceQueue(items, entry.source, entry.source === "search" ? h.search.getSearchSnapshot().requestVersion : null); h.store.actions.playbackQueue.selectIndex(0, false, null); h.core.updateQueueUi(); }
  assert.equal(list.innerHTML, entry.html);
  const anchors = [...list.childNodes].filter(node => node.nodeType === 3);
  assert.equal(anchors.length, entry.state === "empty" ? 0 : 2);
  assert.ok(anchors.every(node => node.textContent === ""));
}));

test("Vue track projections skip fifty unrelated store commits", () => run(async h => {
  await seed(h, "ranking"); await seed(h, "search"); h.regions.length = 0;
  let commits = 0; const unsubscribe = h.store.subscribe(() => commits++);
  for (let i = 0; i < 50; i++) h.store.actions.library.setModalName("无关" + i);
  unsubscribe(); assert.equal(commits, 50);
  assert.equal(h.regions.filter(record => record.operation === "update").length, 0);
}));

test("虚拟列表换词后释放从未挂载的旧行会话", async t => {
  const h = await fixture({ android: true, innerWidth: 390, playback: true, rootRenderProbe: { depth: 0, maxDepth: 0, calls: 0 } });
  t.after(h.dispose);
  await h.fire(h.doc.querySelector('[data-tab="search"]')!, "click");
  const list = h.nodes.searchResults;
  Object.defineProperty(list, "clientHeight", { value: 372 });
  list.style.overflowY = "auto";
  for (let n = 0; n < 3; n++) {
    await seed(h, "search", Array.from({ length: 20 }, (_, i) => track(20 * n + i)));
    h.raf(); await h.microtasks();
    assert.ok(list.querySelectorAll(".track-row").length < 20);
    assert.equal(h.renderCounts.searchSessions, 20);
  }
});

test("分 P 弹窗打开后列表换了歌，旧回调不能播放同下标的新歌", () => run(async h => {
  h.store.actions.pages.remember(track(1).bvid, videoMeta);
  const list = await seed(h, "search", [track(1)]);
  await h.fire(list.querySelector(".page-count-badge")!, "click"); h.raf();
  await seed(h, "search", [track(2)]);
  await h.fire(h.doc.querySelectorAll(".pages-row .ds-hit")[1], "click");
  assert.equal(h.store.getState().playbackQueue.queue.length, 0);
  assert.match(h.store.getState().playbackMessages.status, /列表已更新/);
}));

for (const android of [false, true]) for (const channel of [false, true]) {
  test(`${android ? "安卓" : "电脑"}${channel ? "频道" : "合集"}详情选第 2P 保留列表顺序和起始分 P`, async t => {
    const h = await fixture({ playback: true, android, innerWidth: android ? 390 : 1024 });
    t.after(h.dispose);
    const items = [track(1), { ...track(2), pubdate: 2 }];
    const reply = responses(items);
    h.reply(async command => {
      if (command === "get_ai_config") return { hasKey: false };
      if (command === "get_music_ranking") return [];
      if (command === "get_collection_page") return { items, total: 2, hasMore: false };
      return reply(command);
    });
    if (channel) {
      await h.home.refreshAiKeyState();
      await h.store.actions.discovery.select("cover");
      h.store.actions.discovery.sort("pubdate");
      h.store.actions.discovery.detail(true);
    } else {
      h.store.actions.collection.open({ kind: "collection", bvid: items[0].bvid, id: 42 }, "测试合集", 2, "home", 0);
    }
    await h.microtasks();
    h.store.actions.pages.remember(items[1].bvid, videoMeta);
    await h.fire(h.doc.querySelector((channel ? "#home-channel" : "#collection-results") + " .page-count-badge")!, "click");
    h.raf(); await h.microtasks();
    await h.fire(h.doc.querySelectorAll(".pages-row .ds-hit")[1], "click");
    const { playbackQueue: queue, collection } = h.store.getState();
    const remote = h.calls.filter(c => c.command === "playback_remote").map(c => c.args.command as CommandContract.RemotePlaybackCommand).find(c => c.kind === "playList");
    const request = h.calls.find(c => c.command === "prepare_audio");
    if (android) assert.ok(remote);
    else assert.equal(request?.args.bvId, items[1].bvid);
    assert.equal(android ? remote?.startPage?.cid : request?.args.cid, 22);
    assert.equal(android ? remote?.index : queue.currentIndex, channel ? 0 : 1);
    assert.deepEqual((remote?.entries ?? queue.queue).map(item => item.bvid), (channel ? [...items].reverse() : items).map(item => item.bvid));
    if (channel) assert.match(remote?.source ?? queue.queueSource, /^discovery:/);
    else assert.equal(android ? remote?.searchVersion : queue.queueSearchVersion, collection.requestVersion);
  });
}

test("Vue search paging retains nodes focus observation and controller dataset", () => run(async h => {
  const batch = Array.from({ length: 20 }, (_, i) => track(i + 1));
  const list = await seed(h, "search", batch), row = list.children[0], button = row.querySelector<HTMLButtonElement>("button.track")!;
  await h.advance(0); button.focus(); assert.ok(h.observed.has(row)); assert.equal((row as HTMLElement).dataset.pageCountBvid, track(1).bvid);
  h.reply(responses([track(21)])); await h.search.loadMoreSearchResults();
  assert.equal(list.children[0], row); assert.equal(h.doc.activeElement, button); assert.ok(h.observed.has(row)); assert.equal(list.children.length, 21);
  h.store.actions.playbackQueue.replaceQueue(batch, "search", h.search.getSearchSnapshot().requestVersion); h.store.actions.playbackQueue.selectIndex(0, false, null);
  h.store.actions.pages.remember(track(1).bvid, videoMeta);
  assert.equal(list.children[0], row); assert.equal(button.getAttribute("aria-current"), "true"); assert.equal(row.querySelector(".page-count-badge")?.textContent, "2P");
  assert.equal((row as HTMLElement).dataset.pageCountBvid, track(1).bvid);
  assert.equal(h.doc.activeElement, button); assert.ok(h.observed.has(row));
}));

test("Vue search patches metadata and duplicate rows but replaces only committed queries", () => run(async h => {
  const list = await seed(h, "search", [track(1), { ...track(1), title: "重复" }]), rows = [...list.children];
  h.search.fillSearchMetadata(0, h.search.getSearchSnapshot().requestVersion, { ...track(1), title: "修补" }); h.search.renderSearchResults();
  assert.deepEqual([...list.children], rows); assert.equal(rows[0].querySelector(".track-title")?.textContent, "修补"); assert.equal(rows[1].querySelector(".track-title")?.textContent, "重复");
  const pending = deferred(); h.reply(() => pending.promise); const request = h.search.runSearch({ userKeyword: "另一次" });
  assert.deepEqual([...list.children], rows); pending.resolve([track(1), { ...track(1), title: "新重复" }]); await request;
  assert.notEqual(list.children[0], rows[0]); assert.notEqual(list.children[1], rows[1]); assert.equal(list.children.length, 2);
}));

test("Vue rows are excluded from legacy global DOM writes", () => run(async h => {
  const list = await seed(h, "search"), row = list.children[0];
  const observer = new h.window.MutationObserver(() => {}); observer.observe(row, { attributes: true, childList: true, subtree: true, characterData: true });
  h.core.updateQueueUi(); assert.equal(observer.takeRecords().length, 0);
  h.store.actions.pages.remember(track(1).bvid, videoMeta); await h.microtasks(); observer.takeRecords();
  h.core.updateQueueUi(); assert.equal(observer.takeRecords().length, 0); observer.disconnect();
}));

test("Vue list regions are lazy and empty lists unmount to preserve empty selectors", () => run(async h => {
  assert.equal(h.regions.length, 0); await seed(h, "search", []); assert.equal(h.regions.length, 0);
  const list = await seed(h, "search"); assert.equal(h.regions.filter(record => record.host === list && record.operation === "create").length, 1);
  await seed(h, "search", []); assert.equal(list.innerHTML, ""); assert.equal(list.matches(":empty"), true); assert.equal(h.regions.filter(record => record.host === list && record.operation === "unmount").length, 1);
}));

test("legacy and component activation sessions produce identical event sequences", () => run(async h => {
  type Selection = { startPage?: CommandContract.VideoPage; pages?: CommandContract.VideoPage[] };
  const pages = h.pages as typeof h.pages & { createTrackActivationSession(item: HTMLElement, button: HTMLButtonElement, video: ReturnType<typeof track>, play: (selection?: Selection) => void): { handleClick(event: MouseEvent): void; doubleClick(event: MouseEvent): void } };
  h.reply(responses());
  for (const sequence of [[1], [0], [1, 2, -1], [1, 0]]) {
    const outcomes: unknown[][] = [];
    for (const legacy of [true, false]) {
      const item = h.doc.createElement("li"), button = h.doc.createElement("button"); item.append(button); h.doc.body.append(item); const played: unknown[] = [];
      if (legacy) pages.bindTrackActivation(item, button, track(1), selection => played.push(selection ?? "play"));
      else { const session = pages.createTrackActivationSession(item, button, track(1), selection => played.push(selection ?? "play")); button.onclick = event => session.handleClick(event); item.ondblclick = event => session.doubleClick(event); }

      for (const detail of sequence) await h.fire(button, detail === -1 ? "dblclick" : "click", { detail: Math.abs(detail) });
      await h.advance(250); outcomes.push([played, !h.nodes.pagesModal.hidden]); h.store.actions.pages.close(); item.remove();
    }
    assert.deepEqual(outcomes[0], outcomes[1]);
  }
}));

test("Vue duplicate BV rows retain independent playback indexes", () => run(async h => {
  const list = await seed(h, "search", [track(1), { ...track(1), title: "重复曲目" }]);
  await h.fire(list.children[0].querySelector("button.track")!, "click", { detail: 0 });
  assert.equal(h.store.getState().playbackQueue.currentIndex, 0);
  await h.fire(list.children[1].querySelector("button.track")!, "click", { detail: 0 });
  assert.equal(h.store.getState().playbackQueue.currentIndex, 1);
}));

test("multi-BV prompt waits for click, then paginates and plays through the existing queue", () => run(async h => {
  const bvid = "BV0000000001", items = Array.from({ length: 20 }, (_, index) => track(index + 1));
  h.reply(async (command, args) => {
    if (command === "get_video_meta") return { ...videoMeta, collection: { id: 42, title: "测试合集", total: 22 } };
    if (command === "get_collection_page") return args.page === 1 ? { items, total: 22, hasMore: true } : { items: [track(21), track(22)], total: 22, hasMore: false };
    return responses([track(1)])(command);
  });
  const draft = h.doc.querySelector<HTMLInputElement>("#search-keyword")!; draft.value = bvid;
  const previousList = h.doc.querySelector<HTMLElement>("#view-home .tracklist")!;
  Object.defineProperty(previousList, "scrollTo", { value: (options: ScrollToOptions) => { previousList.scrollTop = options.top ?? 0; } });
  previousList.scrollTop = 117;
  await h.fire(h.doc.querySelector("#search-form")!, "submit"); await h.microtasks();
  assert.match(h.doc.querySelector("#playback-notice")!.textContent ?? "", /共 22 个视频的合集「测试合集」/);
  assert.equal(h.calls.filter(call => call.command === "get_collection_page").length, 0);
  await h.fire(h.doc.querySelector("#playback-notice button")!, "click");
  assert.equal(h.doc.querySelector("#view-collection")!.hasAttribute("hidden"), false);
  assert.equal(h.doc.querySelectorAll("#collection-results li").length, 20);
  await h.fire(h.doc.querySelector("#collection-results")!, "scroll");
  assert.equal(h.doc.querySelectorAll("#collection-results li").length, 22);
  assert.equal(h.doc.querySelector<HTMLElement>("#view-collection .library-hero-status")!.hidden, true);
  await h.fire(h.doc.querySelector("#collection-results li button.track")!, "click", { detail: 0 });
  assert.equal(h.store.getState().playbackQueue.queueSource, "collection");
  assert.equal(h.store.getState().playbackQueue.queue.length, 22);
  assert.equal(h.doc.querySelector("#collection-results li button.track")?.getAttribute("aria-current"), "true");
  await h.fire(h.doc.querySelector("#view-collection .home-feed-back")!, "click");
  assert.equal(h.doc.querySelector("#view-collection"), null);
  assert.equal(h.doc.querySelector("#view-home")!.hasAttribute("hidden"), false);
  assert.equal(previousList.scrollTop, 117);
}));

test("ordinary BV has no collection prompt and stale collection requests cannot reopen a closed view", () => run(async h => {
  h.reply(async command => command === "get_video_meta" ? { ...videoMeta, collection: null } : responses([track(1)])(command));
  const draft = h.doc.querySelector<HTMLInputElement>("#search-keyword")!; draft.value = "BV0000000001";
  await h.fire(h.doc.querySelector("#search-form")!, "submit"); await h.microtasks();
  assert.equal(h.doc.querySelector("#playback-notice button"), null);
  const gate = deferred();
  h.reply(async (command) => command === "get_collection_page" ? gate.promise : responses([track(1)])(command));
  h.store.actions.collection.open({ kind: "collection", bvid: "BV0000000001", id: 42 }, "测试合集", 2, "search", 0);
  h.store.actions.collection.close(); gate.resolve({ items: [track(1)], total: 2, hasMore: false }); await h.microtasks();
  assert.equal(h.store.getState().collection.active, false);
  assert.equal(h.store.getState().collection.items.length, 0);
}));

test("collection list failure shows a manual retry without advancing the page", () => run(async h => {
  let attempts = 0;
  h.reply(async command => {
    if (command === "get_collection_page") {
      if (++attempts === 1) throw new Error("离线");
      return { items: [track(1)], total: 1, hasMore: false };
    }
    return responses([track(1)])(command);
  });
  h.store.actions.collection.open({ kind: "collection", bvid: "BV0000000001", id: 42 }, "测试合集", 1, "home", 0);
  await h.microtasks();
  assert.equal(h.store.getState().collection.page, 0);
  assert.match(h.doc.querySelector("#view-collection .collection-source")!.textContent ?? "", /离线/);
  const retryButton = [...h.doc.querySelectorAll<HTMLButtonElement>("#view-collection .collection-source button")].find(node => node.textContent?.trim() === "重试")!;
  await h.fire(retryButton, "click");
  assert.equal(attempts, 2);
  assert.equal(h.store.getState().collection.page, 1);
  assert.equal(h.doc.querySelectorAll("#collection-results li").length, 1);
}));

test("榜单换了顺序，高亮仍跟着正在播放的歌", () => run(async h => {
  const items = [1, 2, 3].map(track), list = await seed(h, "ranking", items);
  await h.fire(list.children[1].querySelector(".track")!, "click", { detail: 1 }); await h.microtasks();
  const lit = () => [...h.doc.querySelectorAll('#home-ranking-list .track[aria-current="true"]')].map(node => (node as HTMLElement).dataset.bvid);
  assert.deepEqual(lit(), [items[1].bvid]);
  h.reply(command => command === "get_ai_config" ? Promise.resolve({ hasKey: false }) : responses([items[2], items[0], items[1]])(command));
  await h.advance(60000); // 手动刷新有一分钟冷却
  await h.home.loadHomeRanking({ forceRefresh: true }); await h.microtasks();
  assert.equal(h.doc.querySelector<HTMLElement>("#home-ranking-list .track")?.dataset.bvid, items[2].bvid, "榜单确实换了顺序");
  assert.deepEqual(lit(), [items[1].bvid]);
}));
