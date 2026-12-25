import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsReply } from "./controls-settings-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import { deferred, fixture, track } from "./tracks-fixture.ts";
import { collection, collectionEntry, videoEntry } from "../helpers/collections.ts";

const songs = Array.from({ length: 5 }, (_, i) => track(i + 1));
async function phone(t: import("node:test").TestContext, android = false) {
  const h = await fixture({ playback: true, innerWidth: 390, android });
  t.after(h.dispose);
  const playlists = [{ id: "a", name: "自建", createdAt: "1", items: songs.map(videoEntry) }, { id: "b", name: "另一个", createdAt: "1", items: [collectionEntry(collection(2))] }];
  h.reply(async (command, args) => command === "list_favorites" ? songs.map(videoEntry) : command === "list_playlists" ? playlists : settingsReply(command, args));
  h.store.actions.library.closeModal();
  await h.store.actions.library.loadLibrary();
  await h.microtasks(); await nextDomEventTurn();
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => h.doc.querySelector<T>(selector);
  const tap = async (selector: string) => { const node = find(selector); assert.ok(node, `缺少 ${selector}`); await h.fire(node, "click", { detail: 1 }); await h.microtasks(); await nextDomEventTurn(); };
  const at = () => ({ tab: find(".mobile-tab .ds-hit[aria-current]")?.dataset.tab, page: find(".main-panel > .view:not([hidden])")?.id, back: find(".mobile-nav.is-shown .mobile-back")?.textContent?.trim() ?? "" });
  return { ...h, find, tap, at };
}

test("四格各自记住页面，返回逐层退出", async t => {
  const h = await phone(t);
  assert.deepEqual(h.at(), { tab: "home", page: "view-home", back: "" });
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  assert.deepEqual(h.at(), { tab: "library", page: "view-favorites", back: "资料库" });
  await h.tap('[data-tab="me"]');
  await h.tap('.me-settings [data-settings-category="playback"]');
  assert.deepEqual(h.at(), { tab: "me", page: "view-settings", back: "我的" });
  assert.equal(h.find('.me-settings [data-settings-category="shortcuts"]'), null, "手机没有快捷键一类");
  await h.tap('[data-tab="library"]');
  assert.deepEqual(h.at(), { tab: "library", page: "view-favorites", back: "资料库" }, "切回来还在我喜欢的");
  await h.tap(".mobile-back");
  assert.deepEqual(h.at(), { tab: "library", page: "view-library", back: "" });
  await h.tap('[data-tab="me"]');
  assert.equal(h.at().back, "我的");
  await h.tap('[data-tab="me"]');
  assert.equal(h.at().back, "", "再点当前这一格回到最上层");
});

test("每一格记住自己的滚动位置，新打开的页面从顶部开始", async t => {
  const h = await phone(t);
  Object.defineProperty(h.window.HTMLElement.prototype, "scrollTo", { configurable: true, value(this: HTMLElement, options: ScrollToOptions) { this.scrollTop = options.top ?? 0; } });
  const top = (selector: string) => h.find(selector)?.scrollTop;
  h.find("#view-home")!.scrollTop = 300;
  await h.tap('[data-tab="library"]');
  assert.equal(top("#view-library"), 0, "不能带着首页的位置");
  h.find("#view-library")!.scrollTop = 120;
  await h.tap(".liked-card > .ds-hit");
  assert.equal(top("#view-favorites"), 0);
  h.find("#view-favorites")!.scrollTop = 500;
  await h.tap('[data-tab="home"]');
  assert.equal(top("#view-home"), 300);
  await h.tap('[data-tab="library"]');
  assert.equal(top("#view-favorites"), 500);
  await h.tap(".mobile-back");
  assert.equal(top("#view-library"), 120);
});

test("从别处打开的页面也进当前这一格的栈，合集切走再回来不重新请求", async t => {
  const h = await phone(t);
  await h.tap('[data-tab="library"]');
  h.store.actions.settings.navigate("playlists"); h.store.actions.library.choosePlaylist("b"); await h.microtasks();
  assert.equal(h.at().page, "view-playlists");
  const data = collection(2);
  h.store.actions.collection.open({ kind: "collection", bvid: data.anchorBvid, id: data.collectionId }, data.title, 2, "playlists", 0, data);
  await h.microtasks(); await h.microtasks();
  assert.equal(h.at().page, "view-collection");
  const requests = () => h.calls.filter(call => call.command === "get_collection_page").length, before = requests();
  await h.tap('[data-tab="home"]');
  assert.equal(h.store.getState().collection.active, false);
  await h.tap('[data-tab="library"]');
  assert.equal(h.at().page, "view-collection");
  assert.equal(requests(), before);
  await h.tap(".mobile-back");
  assert.equal(h.at().page, "view-playlists");
});

test("合集切走再回来：高亮、已加载的内容和版本都还在，没加载完的才接着加载", async t => {
  const h = await phone(t), data = collection(3), items = data.snapshot.items.map(item => ({ ...item, playCount: 1, pubdate: 1 }));
  let finish: ((value: unknown) => void) | null = null, hold = false;
  h.reply((command, args) => command === "get_collection_page" ? hold ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ items, total: 3, hasMore: false }) : settingsReply(command, args));
  const requests = () => h.calls.filter(call => call.command === "get_collection_page").length;
  const lit = () => [...h.doc.querySelectorAll('#collection-results .track[aria-current="true"]')].map(node => (node as HTMLElement).dataset.bvid);
  // 从提示里打开的合集没有本地快照，刚打开时是空的。
  const open = async () => { h.store.actions.collection.open({ kind: "collection", bvid: data.anchorBvid, id: data.collectionId }, data.title, 3, "search", 0); await h.microtasks(); await h.microtasks(); };
  await h.tap('[data-tab="search"]');
  await open();
  assert.equal(h.doc.querySelectorAll("#collection-results .track-row").length, 3);
  await h.tap("#collection-results .track-row:nth-child(2) .track");
  assert.deepEqual(lit(), [items[1].bvid]);
  const before = requests(), version = h.store.getState().collection.requestVersion;
  await h.tap('[data-tab="home"]');
  await h.tap('[data-tab="search"]');
  assert.equal(h.doc.querySelectorAll("#collection-results .track-row").length, 3, "不能恢复成刚打开时的空合集");
  assert.deepEqual(lit(), [items[1].bvid]);
  assert.equal(requests(), before);
  assert.equal(h.store.getState().collection.requestVersion, version);
  await h.tap(".mobile-back");
  await open();
  assert.notEqual(h.store.getState().collection.requestVersion, version, "重新打开要用没用过的版本，旧请求才不会串进来");
  await h.tap(".mobile-back");
  hold = true;
  await open();
  await h.tap('[data-tab="home"]');
  const unfinished = requests();
  await h.tap('[data-tab="search"]');
  assert.equal(h.store.getState().collection.loading, true, "离开时没加载完，回来接着加载");
  assert.equal(requests(), unfinished, "上一次请求还在路上就等它，不另发");
  finish!({ items, total: 3, hasMore: false });
  await h.microtasks(); await h.microtasks();
  assert.equal(h.doc.querySelectorAll("#collection-results .track-row").length, 3);
});

test("合集翻页途中切走再回来，新一页照样接进播放队列", async t => {
  const h = await phone(t), all = collection(45), gate = deferred();
  h.reply((command, args) => command !== "get_collection_page" ? settingsReply(command, args)
    : args?.page === 1 ? Promise.resolve({ items: all.snapshot.items.slice(0, 20), total: 45, hasMore: true }) : gate.promise);
  await h.tap('[data-tab="search"]');
  h.store.actions.collection.open({ kind: "collection", bvid: all.anchorBvid, id: all.collectionId }, all.title, 45, "search", 0); await h.microtasks(); await h.microtasks();
  await h.tap("#collection-results .track-row:nth-child(2) .track");
  await h.fire(h.find("#collection-results")!, "scroll");
  assert.equal(h.store.getState().collection.loading, true);
  await h.tap('[data-tab="home"]');
  await h.tap('[data-tab="search"]');
  gate.resolve({ items: all.snapshot.items.slice(20, 40), total: 45, hasMore: true }); await h.microtasks(); await h.microtasks();
  const { collection: view, playbackQueue } = h.store.getState();
  assert.deepEqual([view.items.length, view.hasMore, playbackQueue.queue.length], [40, true, 40]);
});

test("手势被系统取消时一律回到原位，正常松手才执行", async t => {
  const h = await phone(t);
  // jsdom 不排版，给手势需要的几个尺寸。
  const size = (name: string, value: unknown) => Object.defineProperty(h.window.HTMLElement.prototype, name, { configurable: true, ...(typeof value === "function" ? { value } : { get: () => value }) });
  size("offsetWidth", 390); size("offsetHeight", 52); size("offsetTop", 700); size("clientWidth", 390);
  size("getBoundingClientRect", () => ({ x: 12, y: 700, left: 12, top: 700, right: 378, bottom: 752, width: 366, height: 52 }));
  Object.assign(globalThis, { DOMMatrixReadOnly: class { m42 = 0; }, DataTransfer: class { setData() {} getData() { return ""; } }, DragEvent: class { constructor(type: string, init: EventInit) { return Object.assign(new h.window.Event(type, init), init); } } });
  t.after(() => { for (const name of ["DOMMatrixReadOnly", "DataTransfer", "DragEvent"]) Reflect.deleteProperty(globalThis, name); });
  h.reply(async (command, args) => command === "list_favorites" ? songs.map(videoEntry) : command === "toggle_favorite" ? { favorited: false, items: songs.filter((_, index) => index !== 1).map(videoEntry) } : settingsReply(command, args));
  const swipe = async (selector: string, dx: number, dy: number, last: "pointerup" | "pointercancel") => {
    const target = h.find(selector); assert.ok(target, `缺少 ${selector}`);
    const send = (node: EventTarget, type: string, step: number) => node.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, isPrimary: true, button: 0, clientX: 200 + dx * step, clientY: 300 + dy * step }));
    send(target, "pointerdown", 0);
    for (const step of [.1, .5, 1]) send(target, "pointermove", step);
    for (let i = 0; i < 2; i++) h.raf(16);
    send(target, last, 1);
    await h.advance(200); for (let i = 0; i < 80; i++) { await h.advance(16); h.raf(performance.now()); }
    await h.microtasks(); await nextDomEventTurn();
  };
  const commands = () => h.calls.map(call => call.command), state = () => h.store.getState();
  /** 先取消，状态不变；再做同一个手势正常松手，状态要变，证明手势真的被认出来了。 */
  const check = async (name: string, selector: string, dx: number, dy: number, read: () => unknown) => {
    const before = read(), sent = commands().length;
    await swipe(selector, dx, dy, "pointercancel");
    assert.deepEqual(read(), before, `${name}：取消后不变`);
    assert.deepEqual(commands().slice(sent).filter(command => /favorite|playlist|order|prepare_audio/.test(command)), [], `${name}：取消后不发命令`);
    assert.equal(h.doc.querySelector("[data-sorting], [data-swiped], [data-armed]"), null, `${name}：列表行没有残留`);
    await swipe(selector, dx, dy, "pointerup");
    assert.notDeepEqual(read(), before, `${name}：正常松手会执行`);
  };
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  await check("右滑返回", "#view-favorites", 300, 0, () => h.at().page);
  await h.tap(".liked-card > .ds-hit");
  const touched = () => commands().filter(command => /favorite/.test(command) && command !== "list_favorites").length;
  await check("左滑移除", "#favorites-list .track-row:nth-child(2) .track", -300, 0, touched);
  await h.tap("#favorites-list .track-row:nth-child(1) .track");
  // 测试里的歌都有两个分 P，左滑先切分 P。
  const song = () => [state().playbackQueue.currentIndex, state().playbackQueue.currentPageIndex];
  assert.deepEqual(song(), [0, 0]);
  await check("播放条左滑切歌", "#result .now-playing", -300, 0, song);
  const open = () => state().playbackDisplay.presentation.immersiveOpen;
  await check("播放条上滑展开", "#result .now-playing", 0, -500, open);
  await check("播放页左滑切歌", ".immersive-art-box", -300, 0, song);
  await check("播放页下拉收起", ".immersive-header", 0, 500, open);
  await h.tap("#queue-position"); h.raf(); await h.microtasks();
  const drawer = () => h.find("#queue-drawer")?.classList.contains("is-open");
  assert.equal(drawer(), true);
  await check("抽屉下拉关闭", "#queue-drawer", 0, 500, drawer);
});

test("排序拖到一半被系统取消，顺序不变", async t => {
  const h = await phone(t);
  Object.defineProperty(h.window.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 52 });
  const drags: string[] = [];
  Object.assign(globalThis, { DataTransfer: class {}, DragEvent: class { constructor(type: string, init: EventInit) { drags.push(type); return new h.window.Event(type, init); } } });
  t.after(() => { for (const name of ["DataTransfer", "DragEvent"]) Reflect.deleteProperty(globalThis, name); });
  await h.tap('[data-tab="library"]');
  h.store.actions.settings.navigate("playlists"); h.store.actions.library.choosePlaylist("a"); await h.microtasks();
  // 长按进多选，才有把手。
  h.find("#playlist-tracks .track-row")!.dispatchEvent(Object.assign(new h.window.Event("pointerdown", { bubbles: true }), { button: 0, pointerType: "touch", clientX: 0, clientY: 0 }));
  await h.advance(500); await nextDomEventTurn();
  const drag = async (last: string) => {
    const grip = h.find("#playlist-tracks .track-row:nth-child(1) [data-grip]"); assert.ok(grip, "缺少把手");
    const send = (node: EventTarget, type: string, y: number) => node.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, isPrimary: true, button: 0, clientX: 0, clientY: y }));
    send(grip, "pointerdown", 0); for (const y of [10, 60, 114]) send(h.window, "pointermove", y);
    h.raf(16); assert.ok(h.find("[data-sorting]")); send(h.window, last, 114); await h.microtasks();
  };
  await drag("pointercancel");
  assert.deepEqual(drags, []);
  assert.equal(h.doc.querySelector('[data-sorting], #playlist-tracks .track-row[style*="transform"]'), null, "行回到原位");
  await drag("pointerup");
  assert.deepEqual(drags, ["dragstart", "dragover", "drop", "dragend"], "正常松手照常排序");
});

test("搜索面板开着时切到别的格，面板跟着关掉", async t => {
  const h = await phone(t);
  h.initializeDiscoveryHeader();
  await h.tap('[data-tab="search"]');
  h.store.actions.header.open(); await h.microtasks();
  assert.equal(h.store.getState().header.open, true);
  await h.tap('[data-tab="me"]');
  assert.equal(h.store.getState().header.open, false);
  assert.equal(h.find('[aria-label="关闭即时搜索"]'), null, "不留遮罩挡住新页面");
});

test("手机上直接播放 BV 号也会提示展开合集", async t => {
  const h = await phone(t);
  h.reply(async (command, args) => command === "get_video_meta" ? { title: "", desc: "", duration: 1, videos: 1, bgm_name: null, pages: [], collection: { id: 9, title: "合集", total: 3 } } : settingsReply(command, args));
  h.store.actions.header.enable();
  await h.tap('[data-tab="search"]');
  h.store.actions.header.open(); h.store.actions.header.query("BV1xx411c7mD");
  await h.tap(".header-preview-bv .ds-btn");
  for (let i = 0; i < 4; i++) await h.microtasks();
  assert.equal(h.store.getState().collection.prompt?.summary.id, 9);
});

test("系统返回键先关最上面一层，再退页面，最后不再拦截", async t => {
  const h = await phone(t);
  const back = async () => {
    h.window.history.back();
    // jsdom 用窗口的计时器推进历史，走两轮：一轮处理返回，一轮处理收回垫着的记录。
    for (let i = 0; i < 2; i++) { await h.advance(0); await nextDomEventTurn(); }
  };
  assert.equal(h.window.history.state, null, "没有可退的就不占用历史");
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  await h.tap("#favorites-list .track-more-button");
  assert.ok(h.find("#track-context-menu"));
  await back();
  assert.equal(h.find("#track-context-menu"), null);
  assert.equal(h.at().page, "view-favorites", "只关菜单，页面不动");
  await back();
  assert.equal(h.at().page, "view-library");
  await back();
  assert.deepEqual(h.at(), { tab: "home", page: "view-home", back: "" });
  assert.equal(h.window.history.state, null);
});

test("桌面宽度不渲染任何手机部分", async t => {
  const h = await fixture({ playback: true });
  t.after(h.dispose);
  assert.equal(h.doc.querySelector(".mobile-tabs, .mobile-nav, .page-copies, .row-swipe, .immersive-brief, .immersive-dock, .player-neighbor"), null);
});

test("安卓上没做完的功能点到时说明，不改队列、不发命令", async t => {
  const h = await phone(t, true), notice = () => h.store.getState().playbackMessages.notice.text;
  const sent = () => h.calls.map(call => call.command).filter(command => /prepare_audio|account_qr|sync_now|save_sync|test_sync|set_sync|export_|import_|choose_background|save_playback_state|check_for_update/.test(command));
  const says = async (selector: string, text: RegExp) => { h.notice.clearPlaybackNotice(); await h.tap(selector); assert.match(notice(), text, selector); };
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  await says("#favorites-list .track-row:nth-child(2) .track", /还不能播放/);
  await h.tap("#favorites-list .track-more-button");
  h.core.queueVideoNext(songs[0]);
  assert.match(notice(), /还不能播放/);
  assert.equal(h.store.getState().playbackQueue.queue.length, 0, "队列不变，界面不会显示成正在播放");
  await says("#play-pause-button", /还不能播放/);
  await h.tap('[data-tab="me"]');
  await says(".me-account .ds-hit", /还不能登录/);
  assert.equal(h.store.getState().account.dialogOpen, false);
  await h.tap('.me-settings [data-settings-category="sync"]');
  await says("#save-sync-config-button", /还不能云同步/);
  await h.tap(".mobile-back");
  await h.tap('.me-settings [data-settings-category="data"]');
  await says("#export-data-button", /还不能导入导出/);
  await h.tap(".mobile-back");
  await h.tap('.me-settings [data-settings-category="playback"]');
  assert.equal(h.find("#stream-source-select"), null, "没有 yt-dlp 可选");
  assert.deepEqual(sent(), []);
  // 状态栏图标跟着界面深浅，只在变化时通知一次。
  const bars = () => h.calls.filter(call => call.command === "set_system_bars").map(call => call.args.light);
  const before = bars().length;
  h.store.actions.settings.setTheme("light"); await h.microtasks();
  assert.deepEqual(bars().slice(before), [true]);
});
