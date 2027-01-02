import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { openSelect, selectValue, settingsReply, syncConfig } from "./controls-settings-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import { deferred, fixture, track } from "./tracks-fixture.ts";
import { collection, collectionEntry, videoEntry } from "../helpers/collections.ts";

test("安卓开屏只飞向当前歌曲的播放条封面，播放状态晚到时先占位，原生中断后自动恢复", t => {
  const source = readFileSync(new URL("../../src-tauri/gen/android/app/src/main/java/com/bili/music/SplashTarget.kt", import.meta.url), "utf8");
  const script = /SPLASH_TARGET = """([\s\S]*?)"""/.exec(source);
  assert.ok(script);
  const dom = new JSDOM('<style>#thumbnail:not([src]) { visibility: hidden }</style><button style="border-top-left-radius:10px"><img id="thumbnail"></button>');
  t.after(() => dom.window.close());
  const { document, innerWidth, innerHeight, getComputedStyle } = dom.window;
  const query: (address: string | null) => number[] | null = vm.runInNewContext(script[1], { document, innerWidth, innerHeight, getComputedStyle });
  const image = document.querySelector("img")!, slot = image.parentElement!, address = "https://i0.hdslb.com/art.png@384w.webp?x=1";
  let left = 20, covers = 0, duration = 0, hidden = false;
  slot.getBoundingClientRect = () => ({ left, top: 500, width: 42, height: 42 }) as DOMRect;
  Object.assign(image, {
    animate: (_frames: Keyframe[], options: KeyframeAnimationOptions) => {
      assert.equal(options.id, "splash-cover");
      duration = Number(options.duration);
      hidden = true;
      covers++;
    },
    getAnimations: () => hidden ? [{ id: "splash-cover", cancel: () => { hidden = false; } }] : [],
  });
  const target = (loaded: number) => [41, 521, 42, 42, 10, innerWidth, loaded];
  // 看不见或在屏幕外时不起飞，也不碰页面。
  slot.style.opacity = "0";
  assert.equal(query(address), null);
  slot.style.opacity = "1";
  left = -80;
  assert.equal(query(address), null);
  assert.equal(hidden, false);
  left = 20;
  // 播放条还空着：给出落点，标明封面没到。
  assert.deepEqual(Array.from(query(address)!), target(0));
  assert.ok(hidden && duration >= 2200 && duration <= 3000);
  // 同一首歌的封面到了：遮罩不重复加，自己的遮罩不算看不见。
  image.src = "http://i0.hdslb.com/art.png?x=2";
  image.style.opacity = "0";
  assert.deepEqual(Array.from(query(address)!), target(0));
  Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 300 } });
  assert.deepEqual(Array.from(query(address)!), target(1));
  assert.equal(covers, 1);
  query(null);
  assert.equal(hidden, false);
  // 已经换成别的歌：不飞。
  image.style.opacity = "";
  assert.equal(query("https://i0.hdslb.com/other.png"), null);
  assert.equal(hidden, false);
});

const songs = Array.from({ length: 5 }, (_, i) => track(i + 1));
async function phone(t: import("node:test").TestContext, android = false, innerWidth = 390, searchState?: CommandContract.SavedSearchState | Promise<CommandContract.SavedSearchState>) {
  const h = await fixture({ playback: true, innerWidth, android, searchState });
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

test("触屏按下只预排列表，滑动取消后不跳转", async t => {
  const h = await phone(t, true);
  await h.tap('[data-tab="library"]');
  const card = h.find(".liked-card > .ds-hit")!, page = h.find("#view-favorites")!;
  const send = (type: string, clientY: number) => card.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true }), { pointerId: 1, isPrimary: true, button: 0, clientX: 150, clientY }));
  send("pointerdown", 200);
  assert.equal(page.dataset.slide, "prepare");
  assert.equal(page.hidden, true);
  send("pointermove", 190);
  assert.equal(page.dataset.slide, undefined);
  send("pointercancel", 190);
  assert.equal(h.at().page, "view-library");
});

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

test("触屏翻页途中返回、再次进入，从当前位置反向，转屏清掉未完成的层", async t => {
  const h = await phone(t, true);
  await h.tap('[data-tab="library"]');
  const slides: { x(index: number): number; onfinish?: () => void; cancelled: boolean }[] = [];
  Object.defineProperty(h.window.HTMLElement.prototype, "animate", { value(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const animation = {
      currentTime: Number(options.duration) * 5 / (frames.length - 1), cancelled: false,
      x: (index: number) => parseFloat(String(frames[index].transform).split("(")[1]),
      cancel() { this.cancelled = true; },
    };
    if (this.id === "view-favorites") slides.push(animation);
    return animation;
  } });
  await h.tap(".liked-card > .ds-hit");
  await h.tap(".mobile-back");
  assert.ok(slides[0].cancelled && Math.abs(slides[1].x(0) - slides[0].x(5)) < .001, "折返不跳到终点");
  await h.tap(".liked-card > .ds-hit");
  assert.ok(slides[1].cancelled && Math.abs(slides[2].x(0) - slides[1].x(5)) < .001, "再次进入不跳回起点");
  slides[0].onfinish?.();
  assert.equal(slides[2].cancelled, false, "迟到的结束不能取消新动画");
  h.resize(1200); await h.microtasks();
  assert.ok(slides[2].cancelled && !h.find("[data-slide]"));
  assert.equal(h.at().page, "view-favorites");
});

test("每一格记住自己的滚动位置，新打开的页面从顶部开始", async t => {
  const h = await phone(t);
  Object.defineProperty(h.window.HTMLElement.prototype, "scrollTo", { configurable: true, value(this: HTMLElement, options: ScrollToOptions) { this.scrollTop = options.top ?? 0; } });
  const top = (selector: string) => h.find(selector)?.scrollTop;
  h.find("#view-home")!.scrollTop = 300;
  const cloneHome = t.mock.method(h.find("#view-home")!, "cloneNode");
  await h.tap('[data-tab="library"]');
  assert.equal(cloneHome.mock.callCount(), 0, "切换标签只留滚动位置，不复制整页");
  assert.equal(top("#view-library"), 0, "不能带着首页的位置");
  const library = h.find("#view-library")!, favorites = h.find("#view-favorites")!;
  const cloneLibrary = t.mock.method(library, "cloneNode"), cloneFavorites = t.mock.method(favorites, "cloneNode");
  library.scrollTop = 120;
  await h.tap(".liked-card > .ds-hit");
  assert.equal(top("#view-favorites"), 0);
  h.find("#view-favorites")!.scrollTop = 500;
  await h.tap('[data-tab="home"]');
  assert.equal(top("#view-home"), 300);
  await h.tap('[data-tab="library"]');
  assert.equal(top("#view-favorites"), 500);
  await h.tap(".mobile-back");
  assert.equal(top("#view-library"), 120);
  assert.equal(cloneLibrary.mock.callCount() + cloneFavorites.mock.callCount(), 0, "推入和返回都不复制页面");
  assert.ok(!library.inert && !library.hasAttribute("data-slide"), "当前页可以操作");
  assert.equal(h.doc.querySelectorAll("#favorites-list").length, 1);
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
  const swipe = async (selector: string, dx: number, dy: number, last: "pointerup" | "pointercancel", frames = 2) => {
    const target = h.find(selector); assert.ok(target, `缺少 ${selector}`);
    const send = (node: EventTarget, type: string, step: number) => node.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, isPrimary: true, button: 0, clientX: 200 + dx * step, clientY: 300 + dy * step }));
    send(target, "pointerdown", 0);
    for (const step of [.1, .5, 1]) send(target, "pointermove", step);
    for (let i = 0; i < frames; i++) h.raf(16);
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
  await swipe("#result .now-playing", 0, -500, "pointercancel", 0);
  assert.equal(open(), false, "首帧前手势被取消，不能再自动展开");
  await check("播放条上滑展开", "#result .now-playing", 0, -500, open);
  await check("播放页左滑切歌", ".immersive-art-box", -300, 0, song);
  await check("播放页下拉收起", ".immersive-header", 0, 500, open);
  // 收起后播放页停在透明；转到横屏后竖屏的样式没人再写，要清干净，否则再打开是空白。
  const leftover = () => [...h.doc.querySelectorAll<HTMLElement>("#immersive-player, #immersive-player :is(.immersive-header, .immersive-controls, .immersive-track, .lyrics-pane)")].map(node => node.style.opacity + node.style.clipPath + node.style.transform + node.style.visibility).join("");
  assert.notEqual(leftover(), "");
  h.resize(1280); await h.microtasks(); await nextDomEventTurn();
  assert.equal(leftover(), "");
  h.resize(390); await h.microtasks(); await nextDomEventTurn();
  await h.tap("#queue-position"); h.raf(); await h.microtasks();
  const drawer = () => h.find("#queue-drawer")?.classList.contains("is-open");
  assert.equal(drawer(), true);
  await check("抽屉下拉关闭", "#queue-drawer", 0, 500, drawer);
});

for (const batch of [false, true]) test("手机关联歌单移出先确认，取消保留选择：" + (batch ? "批量" : "菜单"), async t => {
  const h = await phone(t, true);
  const playlist = { id: "linked", name: "关联", createdAt: "1", items: songs.map(videoEntry),
    linkedSource: { kind: "bili-fav", linkId: "link", mediaId: "123", isPrivate: true, accountMid: 22, linkedAt: 1, lastRefreshedAt: 1, url: "" } };
  h.reply(async (command, args) => {
    if (command === "remove_from_playlist") playlist.items = playlist.items.filter(entry => entry.kind !== "video" || entry.video.bvid !== args.bvid);
    return command === "list_playlists" || command === "remove_from_playlist" ? [playlist] : settingsReply(command, args);
  });
  await h.store.actions.library.loadLibrary();
  await h.tap('[data-tab="library"]');
  h.store.actions.settings.navigate("playlists"); h.store.actions.library.choosePlaylist("linked");
  if (batch) {
    h.find("#playlist-tracks .track-row")!.dispatchEvent(Object.assign(new h.window.Event("pointerdown", { bubbles: true }), { button: 0, pointerType: "touch", clientX: 0, clientY: 0 }));
    await h.advance(500); await nextDomEventTurn();
    await h.tap("#playlist-tracks .track-row:nth-child(2)");
  }
  const remove = async () => {
    if (!batch) await h.tap("#playlist-tracks .track-more-button");
    await h.tap(batch ? ".track-batch-controls .ds-btn--danger" : "#track-context-menu .track-menu-item--danger");
  };
  const calls = () => h.calls.filter(call => call.command === "remove_from_playlist");
  await remove();
  assert.equal(calls().length, 0);
  assert.match(h.store.getState().library.session.subtitle, /不会再加回来/);
  await h.tap("#library-modal-body .library-modal-actions button");
  assert.equal(calls().length, 0);
  if (batch) assert.equal(h.find(".track-batch-count")?.textContent, "已选 2 项");
  await remove();
  await h.tap("#library-modal-body [data-library-primary]");
  assert.deepEqual(calls().map(c => c.args.bvid), songs.slice(0, batch ? 2 : 1).map(item => item.bvid));
  assert.equal(h.find(".track-batch-count"), null);
  assert.equal(h.store.getState().playbackMessages.notice.text, batch ? "已移出歌单 2 项" : `已移出歌单「${songs[0].title}」`, "确认框已经说过，提示不重复");
});

test("展开行右滑只收回按钮，再次右滑才返回", async t => {
  const h = await phone(t, true);
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  const row = h.find("#favorites-list .track-row")!;
  Object.defineProperty(row, "offsetWidth", { value: 350 });
  Object.defineProperty(h.find(".main-panel")!, "clientWidth", { value: 390 });
  const swipe = async (start: number, end: number) => {
    const send = (type: string, clientX: number) => row.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true }), { button: 0, isPrimary: true, pointerId: 1, clientX, clientY: 320 }));
    send("pointerdown", start); send("pointermove", start + Math.sign(end - start) * 10); send("pointermove", end); send("pointerup", end);
    for (let i = 0; i < 80; i++) { await h.advance(16); h.raf(performance.now()); }
    await nextDomEventTurn();
  };
  await swipe(280, 130);
  assert.ok(row.hasAttribute("data-swiped"));
  await swipe(70, 310);
  assert.equal(h.at().page, "view-favorites");
  assert.equal(row.hasAttribute("data-swiped"), false);
  await swipe(70, 310);
  assert.equal(h.at().page, "view-library");
});

for (const down of [true, false]) test(`触屏排序向${down ? "下" : "上"}拖过虚拟窗口，边缘续滚后按原下标提交`, async t => {
  const h = await phone(t, true);
  const items = Array.from({ length: 80 }, (_, i) => videoEntry(track(i + 1)));
  h.reply(async (command, args) => {
    if (command === "list_favorites") return items;
    if (command === "reorder_favorite") {
      items.splice(Number(args.toIndex), 0, ...items.splice(Number(args.fromIndex), 1));
      return items;
    }
    return settingsReply(command, args);
  });
  Object.assign(globalThis, { DataTransfer: class { setData() {} }, DragEvent: class {
    constructor(type: string, init: DragEventInit) { return Object.assign(new h.window.Event(type, init), { dataTransfer: init.dataTransfer }); }
  } });
  t.after(() => { for (const name of ["DataTransfer", "DragEvent"]) Reflect.deleteProperty(globalThis, name); });
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  const view = h.find("#view-favorites")!, list = h.find("#favorites-list")!;
  const from = down ? 3 : 43, to = down ? 27 : 21;
  const row = (index: number) => list.querySelector(`[data-library-index="${index}"]`)?.closest<HTMLElement>(".track-row");
  Object.defineProperties(h.window.HTMLElement.prototype, {
    offsetTop: { configurable: true, get(this: HTMLElement) { return Number(this.querySelector<HTMLElement>("[data-library-index]")?.dataset.libraryIndex ?? 0) * 50; } },
    offsetHeight: { configurable: true, get: () => 50 },
    getBoundingClientRect: { configurable: true, value(this: HTMLElement) {
      const top = this.style.transform && this.hasAttribute("data-sorting") ? down ? 360 : 30 : 150;
      return { top, bottom: top + 50, height: 50 };
    } },
  });
  Object.defineProperty(view, "clientHeight", { value: 500 });
  t.mock.method(view, "getBoundingClientRect", () => ({ top: 0, bottom: 500, height: 500 }));
  t.mock.method(list, "getBoundingClientRect", () => ({ top: -view.scrollTop }));
  view.scrollTop = down ? 0 : 2000;
  await h.store.actions.library.loadLibrary(); await h.microtasks();
  await h.fire(view, "scroll");
  const send = (target: EventTarget, type: string, clientY: number) => target.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true }), { button: 0, isPrimary: true, pointerId: 1, pointerType: "touch", clientX: 300, clientY }));
  send(row(from)!, "pointerdown", 175); await h.advance(500); send(h.window, "pointerup", 175); await nextDomEventTurn();
  const source = row(from)!;
  assert.ok(source && !row(to));
  // jsdom 没有排版。手指停在边缘时，每帧自动滚动 10px。
  send(source.querySelector("[data-grip]")!, "pointerdown", 175);
  send(h.window, "pointermove", down ? 185 : 165);
  send(h.window, "pointermove", down ? 395 : 45);
  for (let i = 0; i < 100; i++) { h.raf(16); await h.fire(view, "scroll"); }
  assert.equal(view.scrollTop, 1000);
  assert.ok(row(to));
  assert.ok(list.querySelectorAll(".track-row").length <= 23, "只多留拖动行");
  send(h.window, "pointerup", down ? 395 : 45); await h.microtasks();
  assert.deepEqual(h.calls.filter(call => call.command === "reorder_favorite").map(call => call.args), [{ fromIndex: from, toIndex: to }]);
  assert.equal(items[to].entryId, videoEntry(track(from + 1)).entryId);
  h.raf(32); await h.microtasks();
  assert.equal(list.querySelector("[data-sorting], .track-row[style*='transform']"), null);
});

test("排序拖到一半被系统取消，顺序不变", async t => {
  const h = await phone(t);
  Object.defineProperty(h.window.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 52 });
  const drags: string[] = [];
  Object.assign(globalThis, { DataTransfer: class {}, DragEvent: class { constructor(type: string, init: EventInit) { drags.push(type); return new h.window.Event(type, init); } } });
  t.after(() => { for (const name of ["DataTransfer", "DragEvent"]) Reflect.deleteProperty(globalThis, name); });
  await h.tap('[data-tab="library"]');
  h.store.actions.settings.navigate("playlists"); h.store.actions.library.choosePlaylist("a"); await h.microtasks();
  t.mock.method(h.find("#view-playlists")!, "getBoundingClientRect", () => ({ top: 0, bottom: 500, height: 500 }));
  t.mock.method(h.find("#playlist-tracks .track-row")!, "getBoundingClientRect", () => ({ top: 200, bottom: 252, height: 52 }));
  h.doc.querySelectorAll("#playlist-tracks .track-row").forEach((row, index) => Object.defineProperty(row, "offsetTop", { value: index * 52 }));
  // 长按进多选，才有把手。
  h.find("#playlist-tracks .track-row")!.dispatchEvent(Object.assign(new h.window.Event("pointerdown", { bubbles: true }), { button: 0, pointerType: "touch", clientX: 0, clientY: 0 }));
  await h.advance(500); await nextDomEventTurn();
  const drag = async (last: string, detach?: HTMLElement) => {
    const grip = h.find("#playlist-tracks .track-row:nth-child(1) [data-grip]"); assert.ok(grip, "缺少把手");
    const send = (node: EventTarget, type: string, y: number) => node.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, isPrimary: true, button: 0, clientX: 0, clientY: y }));
    send(grip, "pointerdown", 0); for (const y of [10, 60, 114]) send(h.window, "pointermove", y);
    h.raf(16); assert.ok(h.find("[data-sorting]"));
    const next = detach?.nextSibling;
    detach?.remove();
    send(h.window, last, 114);
    if (detach) h.find("#playlist-tracks")!.insertBefore(detach, next ?? null);
    await h.microtasks();
  };
  await drag("pointercancel");
  assert.deepEqual(drags, []);
  assert.equal(h.doc.querySelector('[data-sorting], #playlist-tracks .track-row[style*="transform"]'), null, "行回到原位");
  for (const index of [0, 2]) {
    await drag("pointerup", h.doc.querySelectorAll<HTMLElement>("#playlist-tracks .track-row")[index]);
    assert.deepEqual(drags, [], "松手前源行或目标行失效不提交");
  }
  await drag("pointerup");
  assert.deepEqual(drags, ["dragstart", "dragover", "drop", "dragend"], "正常松手照常排序");
});

test("触屏搜索在结果到达前显示进度，完成后才显示首数", async t => {
  const h = await phone(t), pending = deferred();
  await h.tap('[data-tab="search"]');
  h.reply((command, args) => command === "search_videos" ? pending.promise : settingsReply(command, args));
  const request = h.search.runSearch({ userKeyword: "夜" });
  assert.equal(h.find("#queue-count")!.hidden, true);
  assert.equal(h.find("#search-status:not(.sr-only)")!.textContent, "正在搜索…");
  pending.resolve(songs);
  await request;
  assert.equal(h.find("#queue-count:not([hidden])")!.textContent, "5 首");
});

test("触屏 AI 表单按填写顺序显示，返回直接回到我的", async t => {
  const h = await phone(t, true), back = backKey(h);
  await h.tap('[data-tab="me"]');
  await h.tap('.me-settings [data-settings-category="ai"]');
  assert.equal(h.find(".ai-help-trigger"), null);
  assert.deepEqual([...h.doc.querySelectorAll("#settings-panel-ai .ds-field > .ds-label")].map(label => label.textContent),
    ["服务商", "模型", "API Key", "接口规范", "接口地址"]);
  assert.equal(h.at().back, "我的");
  assert.equal(await back(), true);
  assert.ok(h.find(".me-settings"));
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

const savedSearch = (keyword: string): CommandContract.SavedSearchState => ({ version: 1, history: [],
  lastResult: { keyword, tids: 3, sortMode: "all", items: songs, page: 1, hasMore: false, savedAt: 1 } });

async function searchPhone(t: import("node:test").TestContext, searchState?: CommandContract.SavedSearchState | Promise<CommandContract.SavedSearchState>) {
  const h = await phone(t, true, 390, searchState);
  h.initializeDiscoveryHeader();
  h.reply(async (command, args) => {
    if (command === "search_videos") return songs;
    if (command === "write_search_state") return [];
    return settingsReply(command, args);
  });
  await h.tap('[data-tab="search"]');
  const input = h.find<HTMLInputElement>("#header-search-input")!;
  const edit = async (keyword: string) => {
    await nextDomEventTurn();
    input.focus();
    await nextDomEventTurn();
    input.value = keyword;
    await h.fire(input, "input");
  };
  return { ...h, input, edit };
}

test("安卓新词失败后摘要和翻页沿用旧列表，重试仍搜新词", async t => {
  const h = await searchPhone(t);
  const first = Array.from({ length: 20 }, (_, i) => track(i + 1));
  h.reply(async (command, args) => {
    if (command === "search_videos") {
      if (args.keyword === "新词") throw Error("断网");
      return args.page === 1 ? first : [track(21)];
    }
    return command === "write_search_state" ? [] : settingsReply(command, args);
  });
  const enter = async () => { await nextDomEventTurn(); await h.fire(h.input, "keydown", { key: "Enter" }); };
  await h.edit("旧词"); await enter();
  const version = h.store.getState().search.requestVersion;
  await h.edit("新词"); await enter();
  assert.match(h.find(".search-summary")!.textContent, /当前列表 · 旧词/);
  assert.equal(h.input.value, "新词");
  await h.tap("#search-results .track");
  await h.search.loadMoreSearchResults(); await h.microtasks();
  const commands = h.calls.filter(c => c.command === "playback_remote").map(c => c.args.command as CommandContract.RemotePlaybackCommand);
  assert.equal(commands.find(c => c.kind === "playList")?.searchVersion, version);
  assert.equal(commands.find(c => c.kind === "appendSearch")?.version, version);
  h.input.focus(); await enter();
  assert.deepEqual(h.calls.filter(c => c.command === "search_videos").map(c => [c.args.keyword, c.args.page]),
    [["旧词", 1], ["新词", 1], ["旧词", 2], ["新词", 1]]);
});

test("安卓切回搜索保留即时输入，旧的完整搜索词不会覆盖它", async t => {
  const h = await searchPhone(t);
  const { input, edit } = h;
  const enter = async () => { await nextDomEventTurn(); await h.fire(input, "keydown", { key: "Enter" }); };
  const requests = () => h.calls.filter(call => call.command === "search_videos").map(call => call.args.keyword);
  await edit("凤凰传奇精气神");
  await enter();
  await edit("凤凰传奇");
  await h.advance(451);
  assert.ok(h.find(".header-song-main"));
  await h.tap('[data-tab="home"]');
  await h.tap('[data-tab="search"]');
  assert.equal(input.value, "凤凰传奇");
  assert.deepEqual(requests(), ["凤凰传奇精气神", "凤凰传奇"]);
  input.focus();
  await enter();
  assert.deepEqual(requests(), ["凤凰传奇精气神", "凤凰传奇", "凤凰传奇"]);
});

test("安卓分区和类型按可见草稿搜索，清空后不会偷偷使用旧词", async t => {
  const h = await searchPhone(t);
  const requests = () => h.calls.filter(call => call.command === "search_videos").map(call => call.args);
  await h.edit("精气神");
  await nextDomEventTurn();
  await h.fire(h.input, "keydown", { key: "Enter" });
  await h.edit("凤凰传奇");
  await h.advance(451);
  await h.tap('[data-tab="home"]');
  await h.tap('[data-tab="search"]');
  assert.deepEqual(requests().map(args => args.keyword), ["精气神", "凤凰传奇"]);
  const summary = h.find(".search-summary")!.textContent;
  await h.tap('[data-tids="28"]');
  assert.equal(requests().at(-1)?.keyword, "凤凰传奇");
  assert.match(summary, /精气神/);
  assert.equal(h.nodes.searchKeyword.value, "凤凰传奇");
  await h.edit("山海");
  await h.tap(".header-search-cancel");
  await h.tap('[data-sort-mode="single"]');
  assert.equal(requests().at(-1)?.keyword, "山海");
  assert.equal(requests().at(-1)?.sortMode, "single");
  assert.equal(h.nodes.searchKeyword.value, "山海");
  await h.tap(".header-search-clear");
  await h.tap(".header-search-cancel");
  await h.tap('[data-tids="31"]');
  assert.equal(requests().at(-1)?.order, "click");
  assert.equal(h.input.value, "");
  assert.equal(h.nodes.searchKeyword.value, "");
  assert.equal(h.calls.filter(call => call.command === "record_search_history").length, 1);
});

test("安卓返回搜索、重复点标签和聚焦都不自动搜索或写历史", async t => {
  const h = await searchPhone(t);
  const { input } = h;
  await h.edit("凤凰传奇");
  await nextDomEventTurn();
  await h.fire(input, "keydown", { key: "Enter" });
  await h.microtasks();
  const searches = () => h.calls.filter(call => ["search_videos", "record_search_history", "write_search_state"].includes(call.command));
  const before = searches();
  assert.equal(before.filter(call => call.command === "search_videos").length, 1);
  await h.tap('[data-tab="home"]');
  await h.tap('[data-tab="search"]');
  await h.tap('[data-tab="search"]');
  assert.equal(h.doc.activeElement, input);
  await h.advance(500);
  assert.deepEqual(searches(), before);
  await h.tap(".header-search-cancel");
  input.focus();
  await h.advance(500);
  assert.deepEqual(searches(), before);
  input.value = "精气神";
  await h.fire(input, "input");
  await h.advance(500);
  assert.equal(searches().at(-1)?.args.keyword, "精气神");
});

test("安卓重启恢复列表时填回关键词，不开面板不发请求，切换类型和分区仍按它搜索", async t => {
  const h = await searchPhone(t, savedSearch("精气神"));
  const requests = () => h.calls.filter(call => call.command === "search_videos").map(call => call.args);
  await h.advance(500);
  assert.equal(h.input.value, "精气神");
  assert.equal(h.store.getState().header.open, false);
  assert.equal(h.find("#search-results .track-title")?.textContent, songs[0].title);
  assert.doesNotMatch(h.find(".search-summary")!.textContent, /当前列表/);
  assert.equal(requests().length, 0);
  await h.tap('[data-sort-mode="single"]');
  await h.tap('[data-tids="28"]');
  assert.deepEqual(requests().map(({ keyword, sortMode, tids }) => ({ keyword, sortMode, tids })),
    [{ keyword: "精气神", sortMode: "single", tids: 3 }, { keyword: "精气神", sortMode: "single", tids: 28 }]);
});

test("安卓列表恢复得晚，不覆盖用户先输入、先清空或正在拼写的内容", async t => {
  for (const typed of ["凤凰传奇", "", "feng"]) {
    const saved = deferred(), h = await searchPhone(t, saved.promise as Promise<CommandContract.SavedSearchState>);
    if (typed === "feng") h.input.value = typed;
    else { await h.edit("凤凰传奇"); if (!typed) await h.tap(".header-search-clear"); }
    saved.resolve(savedSearch("精气神"));
    await h.microtasks();
    assert.equal(h.find("#search-results .track-title")?.textContent, songs[0].title, "列表照常恢复");
    assert.equal(h.input.value, typed);
    assert.notEqual(h.store.getState().header.query, "精气神");
  }
});

test("安卓没有恢复出列表时搜索框留空", async t => {
  const h = await searchPhone(t);
  await h.advance(500);
  assert.equal(h.input.value, "");
  assert.equal(h.store.getState().header.query, "");
});

test("安卓主动点击历史词时显示所选关键词，只提交一次完整搜索", async t => {
  const h = await searchPhone(t);
  h.store.actions.search.setHistory([{ keyword: "凤凰传奇", searchedAt: h.clock() }]);
  await h.tap(".search-idle .search-chip .ds-btn");
  await h.advance(500);
  assert.equal(h.find<HTMLInputElement>("#header-search-input")!.value, "凤凰传奇");
  assert.equal(h.store.getState().header.query, "凤凰传奇");
  assert.equal(h.store.getState().header.open, false);
  assert.deepEqual(h.calls.filter(call => call.command === "search_videos").map(call => call.args.keyword), ["凤凰传奇"]);
  h.store.actions.search.setHistory([{ keyword: "凤凰传奇", searchedAt: h.clock() }]);
  await nextDomEventTurn();
  h.input.focus();
  await h.advance(500);
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, 1);
  assert.doesNotMatch(h.find("#header-search-panel")!.textContent, /暂无匹配结果/);
  await h.tap(".header-preview-chips button");
  await h.advance(500);
  const requests = h.calls.filter(call => call.command === "search_videos");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].args.source, "suggest");
  assert.equal(requests[1].args.keyword, "凤凰传奇");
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

/** 和 MainActivity 问的一样：返回 true 表示网页关掉了一层，false 就退到后台。 */
const backKey = (h: Awaited<ReturnType<typeof fixture>>) => async () => {
  const handled = !h.window.dispatchEvent(new h.window.Event("bili-back", { cancelable: true }));
  await h.microtasks(); await nextDomEventTurn();
  return handled;
};

test("安卓关于页可重看欢迎和更新，查看相同的不足与计划后返回各自首页", async t => {
  const h = await phone(t, true), back = backKey(h);
  const intro = "#intro:not(.is-leaving)";
  await h.tap('[data-tab="me"]');
  await h.tap('.me-settings [data-settings-category="about"]');
  await h.tap("#about-news");
  assert.equal(h.doc.activeElement, h.find(`${intro} .ds-btn--primary`));
  assert.equal(h.doc.activeElement!.textContent, "知道了");
  await h.tap(`${intro} .ds-btn--primary`);
  assert.equal(h.store.getState().home.intro, null);
  await h.tap("#about-news");
  assert.equal(h.find(`${intro} .liner h3 span`)!.textContent, "含 v2.0 以来的更新");
  assert.match(h.find(intro)!.textContent!, /边听歌，边看原视频和弹幕/);
  assert.match(h.find(intro)!.textContent!, /默认优先高音质/);
  await h.tap(`${intro} .liner li:last-child button`);
  assert.ok(h.find(`${intro} .film`));
  assert.equal(h.find(`${intro} #intro-page`)!.textContent, "不足与计划");
  await h.tap(`${intro} #intro-page`);
  assert.equal(h.find(`${intro} #intro-previous`)!.textContent, "上一页");
  const copy = h.find(`${intro} .plan-body`)!.textContent!;
  assert.match(copy, /搜索还不能把繁体和简体当成同一个词/);
  assert.match(copy, /在设置里直接查看和开启后台播放/);
  assert.doesNotMatch(copy, /息屏一段时间|Apple 公证|选择输出设备/);
  assert.equal(await back(), true);
  assert.equal(h.find(`${intro} .plan-body`), null);
  assert.ok(h.find(`${intro} .film`));
  assert.equal(await back(), true);
  assert.equal(h.store.getState().home.intro, null);
  await h.tap("#about-welcome");
  const tips = h.doc.querySelectorAll(`${intro} .intro-tips li`);
  assert.equal(tips.length, 5);
  assert.match(tips[4].textContent!, /锁屏.*通知栏切歌/);
  assert.equal(h.find(`${intro} .ds-btn--primary`)!.textContent, "开始使用");
  assert.equal(h.find(`${intro} #intro-page`)!.textContent, "不足与计划");
  await h.tap(`${intro} #intro-page`);
  assert.equal(h.find(`${intro} .plan-body`)!.textContent, copy);
  await h.tap(`${intro} #intro-previous`);
  assert.ok(h.find(`${intro} .intro-tips`));
  await h.tap(`${intro} #intro-page`);
  assert.equal(await back(), true);
  assert.ok(h.find(`${intro} .intro-tips`));
  h.window.confirm = () => false;
  await h.tap(`${intro} #intro-import`);
  assert.equal(h.store.getState().home.intro, null);
  assert.ok(!h.calls.some(call => call.command === "import_data"));
});

test("从 2.1.1 升级后在关于页只重看本版亮点，切换封套后可翻看计划", async t => {
  const h = await phone(t, true);
  h.window.localStorage.setItem("bilibili-music.intro-version", "2.1.1");
  await h.tap('[data-tab="me"]');
  await h.tap('.me-settings [data-settings-category="about"]');
  await h.tap("#about-news");
  assert.equal(h.find("#intro .liner h3 span"), null);
  assert.deepEqual([...h.doc.querySelectorAll("#intro .liner li strong")].map(node => node.textContent),
    ["支持杜比音轨", "默认优先高音质", "歌词更准、更好读", "切歌更稳"]);
  assert.match(h.find('#intro [data-art="quality"] .song:last-child')!.textContent!, /杜比/);
  await h.tap("#intro .liner li:nth-child(3) button");
  assert.ok(h.find('#intro [data-art="words"] .words'));
  await h.tap("#intro #intro-page");
  assert.ok(h.find("#intro .plan-body"));
});

test("竖屏返回键先关最上面一层，再退页面，最后退到后台", async t => {
  const h = await phone(t, true), back = backKey(h), store = h.store;
  assert.equal(await back(), false, "刚打开就按：直接退到后台");
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  store.actions.playbackDisplay.showImmersive(); store.actions.playbackDisplay.setImmersiveOpen(true); await h.microtasks();
  await h.tap("#favorites-list .track-more-button");
  assert.ok(h.find("#track-context-menu"));
  assert.equal(await back(), true);
  assert.equal(h.find("#track-context-menu"), null);
  assert.equal(store.getState().playbackDisplay.presentation.immersiveOpen, true, "只关菜单，播放页不动");
  const song = { ...track(1), musicMetadata: { title: "原曲", artist: "歌手" } };
  store.actions.playbackDisplay.setCurrentTrack({ ...song, hasCurrent: true }, song);
  await h.microtasks(); await nextDomEventTurn();
  await h.tap(".immersive-origin-trigger");
  assert.ok(h.find(".immersive-origin-card"));
  assert.equal(await back(), true);
  assert.equal(h.find(".immersive-origin-card"), null);
  assert.equal(store.getState().playbackDisplay.presentation.immersiveOpen, true, "只关原视频卡片，播放页不动");
  store.actions.stage.go("full", "large"); await h.microtasks();
  assert.equal(await back(), true);
  assert.equal(store.getState().stage.tier, "large", "先退全屏");
  assert.equal(store.getState().playbackDisplay.presentation.immersiveOpen, true, "竖屏没有大画面，下一次直接收播放页");
  assert.equal(await back(), true);
  assert.equal(store.getState().playbackDisplay.presentation.immersiveOpen, false);
  assert.equal(h.at().page, "view-favorites", "只收播放页，页面不动");
  assert.equal(await back(), true);
  assert.equal(h.at().page, "view-library");
  assert.equal(await back(), true);
  assert.deepEqual(h.at(), { tab: "home", page: "view-home", back: "" });
  assert.equal(await back(), false);
});

for (const width of [390, 1180]) test(`触屏播放页展开中来词等动画结束再换版式（${width}）`, async t => {
  const h = await phone(t, true, width), { playbackDisplay, lyricsDisplay } = h.store.actions;
  playbackDisplay.setCurrentTrack({ ...songs[0], hasCurrent: true }, songs[0]);
  lyricsDisplay.setStatus("loading");
  const host = h.find("#immersive-player")!, box = h.find(".immersive-art-box")!;
  for (const node of [host, box]) Object.defineProperties(node, { offsetWidth: { value: 360 }, offsetHeight: { value: 220 } });
  t.mock.method(h.find("#result")!, "getBoundingClientRect", () => ({ x: 8, y: 640, width: 360, height: 64 }));
  const opening = { currentTime: 130, cancel() {}, onfinish: () => {} };
  Object.defineProperty(h.window.HTMLElement.prototype, "animate", { value(this: HTMLElement) {
    return this.classList.contains("immersive-backdrop") ? opening : { cancel() {}, currentTime: 130 };
  } });
  playbackDisplay.showImmersive(true); await h.microtasks();
  assert.ok(host.matches(".is-moving.is-centered-mode"));
  lyricsDisplay.subtitles({ checked: true });
  lyricsDisplay.setStatus("auto");
  lyricsDisplay.showLines([{ time: 0, text: "展开中返回的歌词" }]);
  await h.microtasks();
  assert.ok(host.matches(".is-moving.is-centered-mode"), "展开中不挪画框");
  assert.equal(h.find(".immersive-centered-footer .lyrics-empty-actions"), null, "横屏底部的找歌词按钮也不能中途顶起画框");
  opening.onfinish(); await h.microtasks();
  assert.ok(!host.matches(".is-moving, .is-centered-mode"));
});

test("手机等歌词和字幕时保持封面居中，横滑期间来词要等回弹结束再让位", async t => {
  const h = await phone(t, true), { playbackDisplay, lyricsDisplay } = h.store.actions;
  playbackDisplay.setCurrentTrack({ ...songs[0], hasCurrent: true }, songs[0]);
  const host = h.find("#immersive-player")!, box = h.find(".immersive-art-box")!;
  for (const node of [host, box]) Object.defineProperties(node, { offsetWidth: { value: 390 }, offsetHeight: { value: 220 } });
  t.mock.method(h.find("#result")!, "getBoundingClientRect", () => ({ x: 8, y: 640, width: 360, height: 64 }));
  lyricsDisplay.setStatus("loading");
  playbackDisplay.showImmersive();
  playbackDisplay.setImmersiveOpen(true);
  await h.microtasks(); await nextDomEventTurn();
  for (let i = 0; i < 80; i++) { await h.advance(16); h.raf(performance.now()); }
  assert.ok(host.classList.contains("is-centered-mode"));
  const swipe = { currentTime: 100, cancel() {}, onfinish: () => {} };
  Object.defineProperty(box, "animate", { value: () => swipe });
  const send = (type: string, clientX: number) => box.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true }), { pointerId: 1, isPrimary: true, button: 0, clientX, clientY: 250 }));
  send("pointerdown", 285); send("pointermove", 265); send("pointermove", 165);
  const offset = box.style.transform;
  assert.match(offset, /translate\(-/);
  lyricsDisplay.showLines([{ time: 0, text: "横滑中返回的歌词" }]);
  await h.microtasks(); await nextDomEventTurn();
  assert.equal(box.style.transform, offset);
  assert.ok(host.classList.contains("is-centered-mode"));
  send("pointercancel", 165);
  assert.ok(host.classList.contains("is-centered-mode"));
  swipe.onfinish();
  await h.microtasks(); await nextDomEventTurn();
  assert.equal(host.classList.contains("is-centered-mode"), false);
});

test("手机播放页连续切有歌词的歌不换版式，切到无歌词时等字幕查完才居中一次", async t => {
  const h = await fixture({ playback: true, lyrics: true, android: true, innerWidth: 385 });
  t.after(h.dispose);
  const { playbackDisplay } = h.store.actions, subtitles = deferred();
  h.reply(async (command, args) => {
    if (command === "list_subtitles") return args.cid === 3 ? subtitles.promise : { choices: [] };
    if (command === "resolve_lyrics") return args.cid === 3 ? { status: "none" } :
      { status: "auto", offset_ms: 0, lyrics: { hasLyric: true, lines: [{ time: 0, text: `歌词${args.cid}` }] } };
    return settingsReply(command, args);
  });
  playbackDisplay.showImmersive();
  playbackDisplay.setImmersiveOpen(true);
  const centered = () => h.doc.querySelector("#immersive-player")!.classList.contains("is-centered-mode");
  const seen = [centered()];
  h.store.subscribe(() => { if (seen.at(-1) !== centered()) seen.push(centered()); });
  for (const cid of [1, 2, 3]) {
    const song = songs[cid - 1];
    playbackDisplay.setCurrentTrack({ ...song, hasCurrent: true }, song);
    await nextDomEventTurn();
    h.window.dispatchEvent(new h.window.CustomEvent("bili-track-changed", { detail: { bvid: song.bvid, cid } }));
    await h.microtasks();
    assert.equal(h.doc.querySelector("#lyrics-lines")!.textContent, cid === 3 ? "" : `歌词${cid}`);
    assert.deepEqual(seen, [true, false]);
  }
  subtitles.resolve({ choices: [] }); await h.microtasks();
  assert.deepEqual(seen, [true, false, true]);
});

test("手机未登录时可从无歌词提示进入登录，匹配面板隐藏不可用来源", async t => {
  const h = await fixture({ playback: true, lyrics: true, android: true, innerWidth: 360 });
  t.after(h.dispose);
  const { playbackDisplay, lyricsDisplay } = h.store.actions;
  playbackDisplay.showImmersive();
  playbackDisplay.setImmersiveOpen(true);
  lyricsDisplay.setStatus("none");
  lyricsDisplay.subtitles({ checked: true, needLogin: true, message: "查看字幕需要登录" });
  await h.microtasks(); await nextDomEventTurn();
  const login = h.doc.querySelector(".lyrics-empty .lyrics-login");
  assert.ok(login);
  await h.fire(login, "click");
  assert.equal(h.store.getState().account.dialogOpen, true);
  await h.fire(h.doc.querySelector("#close-account-dialog-button")!, "click");
  await h.fire(h.doc.querySelector(".lyrics-empty .lyrics-find")!, "click");
  assert.ok(h.doc.querySelector(".lyrics-pane.is-panel-open"));
  assert.equal(h.doc.querySelector("#lyrics-source"), null);
  await h.fire(h.doc.querySelector(".lyrics-match-close")!, "click");
  lyricsDisplay.subtitles({ needLogin: false, message: "字幕加载失败" });
  assert.equal(h.doc.querySelector(".lyrics-empty-message")?.textContent, "字幕加载失败");
  assert.equal(h.doc.querySelector(".lyrics-empty .lyrics-login"), null);
});

test("遮罩在手指松开时只关最上一层，不靠浏览器的 click；下拉列表只认从遮罩按下的", async t => {
  const h = await phone(t, true), back = backKey(h);
  const send = (node: Element, type: string, extra = {}) => {
    const event = Object.assign(new h.window.Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchstart" ? [{}] : [], changedTouches: [], pointerType: "touch", button: 0, ...extra });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  };
  /** 手指在遮罩上挪动或按久了：浏览器只给触摸事件，没有 click。 */
  const press = async (scrim: Element, last = "touchend") => {
    send(scrim, "pointerdown");
    assert.equal(send(scrim, "touchstart"), true, "拦下系统选字和随后的点击");
    send(scrim, last);
    await h.microtasks(); await nextDomEventTurn();
  };
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  const menu = () => h.find("#track-context-menu");
  await h.tap("#favorites-list .track-more-button");
  const scrim = menu()!.parentElement!;
  await press(scrim, "touchcancel");
  assert.ok(menu(), "被系统手势收走不算点击");
  send(scrim, "touchend", { touches: [{}] });
  assert.ok(menu(), "还有手指没松开");
  send(scrim, "touchend");
  assert.ok(menu(), "取消后迟到的松手不能关闭菜单");
  send(scrim, "touchstart", { touches: [{}] });
  send(menu()!, "touchstart", { touches: [{}, {}] });
  send(menu()!, "touchend", { touches: [{}] });
  send(scrim, "touchend");
  assert.ok(menu(), "遮罩上起手，第二指打断后不关闭");
  send(menu()!, "touchstart", { touches: [{}] });
  send(scrim, "touchstart", { touches: [{}, {}] });
  send(scrim, "touchend");
  assert.ok(menu(), "第二指落在遮罩上不关闭");
  assert.equal(send(menu()!.querySelector("button")!, "touchstart"), false, "菜单里面照常点击和滚动");
  await press(scrim);
  assert.equal(menu(), null);
  assert.equal(h.at().page, "view-favorites");

  await h.tap('[data-tab="me"]');
  await h.tap('[data-settings-category="playback"]');
  const trigger = h.find<HTMLButtonElement>("#shuffle-collection-order")!, list = () => h.doc.querySelector(".ds-listbox"), page = h.at();
  const open = async () => { await openSelect(h, trigger); return list()!.closest("[data-reka-popper-content-wrapper]")!; };
  let wrapper = await open();
  send(wrapper, "click"); await h.microtasks(); await nextDomEventTurn();
  assert.ok(list(), "打开它的那次点击落到遮罩上，不能马上又关掉");
  await press(wrapper);
  assert.equal(list(), null);
  assert.deepEqual(h.at(), page, "只收起列表");
  await open();
  (h.doc.activeElement as HTMLElement).blur();
  assert.equal(await back(), true); await nextDomEventTurn();
  assert.equal(list(), null);
  assert.deepEqual(h.at(), page, "焦点不在列表里时，返回键也不能连设置页一起退掉");
});

test("下拉选择从把手拖动关闭，内容滚动和取消不关", async t => {
  const h = await phone(t, true);
  Object.assign(globalThis, { DOMMatrixReadOnly: class { m42 = 0; } });
  t.after(() => { Reflect.deleteProperty(globalThis, "DOMMatrixReadOnly"); });
  await h.tap('[data-tab="me"]');
  await h.tap('[data-settings-category="playback"]');
  const page = h.at(), trigger = h.find<HTMLButtonElement>("#shuffle-collection-order")!;
  const list = await openSelect(h, trigger), viewport = list.querySelector<HTMLElement>(".ds-select-viewport")!;
  Object.defineProperty(list, "offsetHeight", { value: 160 });
  const send = (target: EventTarget, type: string, clientY: number) => target.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true }), { pointerId: 1, isPrimary: true, button: 0, clientX: 170, clientY }));
  const pull = (target: HTMLElement) => {
    send(target, "pointerdown", 500); send(h.window, "pointermove", 510); send(h.window, "pointermove", 600);
  };
  viewport.scrollTop = 25; pull(viewport); send(h.window, "pointerup", 600);
  assert.ok(list.isConnected);
  viewport.scrollTop = 0; pull(list);
  assert.equal(list.style.transform, "translateY(90.0px)");
  send(h.window, "pointercancel", 600);
  assert.equal(list.style.transform, "");
  assert.ok(list.isConnected);
  pull(list); send(h.window, "pointerup", 600);
  await h.microtasks(); await nextDomEventTurn();
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(h.find(".ds-listbox"), null);
  assert.deepEqual(h.at(), page);
});

test("退场的副本还在时重新打开菜单，点遮罩仍能关掉新的这份", async t => {
  const h = await phone(t, true);
  Object.defineProperty(h.window.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 52 });
  Object.assign(globalThis, { DOMMatrixReadOnly: class { m42 = 0; } });
  t.after(() => { Reflect.deleteProperty(globalThis, "DOMMatrixReadOnly"); });
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  const wrappers = () => [...h.doc.querySelectorAll("[data-reka-popper-content-wrapper]")];
  const live = () => wrappers().filter(node => !node.classList.contains("is-leaving"));
  const press = async () => {
    for (const type of ["touchstart", "touchend"]) live()[0].dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchstart" ? [{}] : [] }));
    await h.microtasks(); await nextDomEventTurn();
  };
  await h.tap("#favorites-list .track-more-button");
  await press();
  assert.deepEqual([live().length, wrappers().length], [0, 1], "只剩退场的副本");
  await h.tap("#favorites-list .track-more-button");
  assert.deepEqual([live().length, wrappers().length], [1, 2]);
  await press();
  assert.equal(live().length, 0);
});

test("抽屉和弹窗的进场动画都排除退场副本，否则关上后会重新滑进来", () => {
  // 队列和多选操作条没有退场副本；dialogs.css 里的优先级低于退场规则，不用排除。
  const own = /track-batch-bar|player-panel/;
  for (const name of ["mobile", "touch", "immersive", "intro", "tablet"]) {
    const css = readFileSync(`ui/styles/${name}.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selector] of css.matchAll(/([^{};]+)\{[^{}]*animation:\s*(?:sheet-in|dialog-in)\b/g)) {
      if (!own.test(selector)) for (const part of selector.split(/,(?![^(]*\))/)) assert.match(part, /:not\([^)]*\.is-leaving/, `${name}.css：${part.trim()}`);
    }
  }
});

test("手机无歌词时只留找歌词，匹配面板里仍可选择字幕", async t => {
  const h = await fixture({ playback: true, lyrics: true, android: true, innerWidth: 390 });
  t.after(h.dispose);
  const { playbackDisplay, lyricsDisplay } = h.store.actions;
  playbackDisplay.showImmersive();
  playbackDisplay.setImmersiveOpen(true);
  lyricsDisplay.setStatus("skip");
  lyricsDisplay.subtitles({ checked: true, choices: [{ language: "ai-zh", label: "中文", ai: true }] });
  await h.microtasks(); await nextDomEventTurn();
  assert.equal(h.doc.querySelector(".lyrics-empty .ds-menu-trigger"), null);
  await h.fire(h.doc.querySelector(".lyrics-empty .lyrics-find")!, "click");
  const list = await openSelect(h, h.doc.querySelector<HTMLButtonElement>('.lyrics-pane.is-panel-open [aria-label="歌词来源"]')!);
  assert.equal(list.querySelector('[data-value="ai:ai-zh"]')?.textContent, "B 站 AI 字幕 · 中文");
  let escapes = 0;
  h.window.addEventListener("keydown", event => { if (event.key === "Escape") escapes++; });
  assert.equal(await backKey(h)(), true);
  assert.equal(escapes, 1);
  assert.equal(h.doc.querySelector(".ds-listbox"), null);
  assert.equal(h.store.getState().lyricsDisplay.matchPanelOpen, true);
});

test("队列从播放条直接返回原页，播放页内切换评论和队列只退一层", async t => {
  const h = await phone(t, true), back = backKey(h), { playbackDisplay, playbackQueue } = h.store.actions;
  playbackQueue.replaceQueue(songs);
  playbackQueue.selectIndex(0, false, null);
  playbackDisplay.setCurrentTrack({ ...songs[0], hasCurrent: true }, songs[0]);
  await nextDomEventTurn();
  const open = () => h.store.getState().playbackDisplay.presentation.immersiveOpen;
  await h.tap("#queue-position"); h.raf(); await h.microtasks();
  assert.ok(h.find(".is-folded #player-panel #queue-drawer.is-open"));
  await back();
  assert.equal(open(), false);
  await h.tap("#open-immersive-button"); h.raf(); await h.microtasks(); await nextDomEventTurn();
  assert.ok(open());
  assert.equal(h.find("#immersive-player")?.hidden, false, "收起中途重新展开，不能被上一次动画隐藏");
  assert.equal(h.find(".app-shell")?.getAttribute("aria-hidden"), "true");
  h.find<HTMLButtonElement>("#refresh-ranking-button")!.focus();
  assert.equal(h.doc.activeElement, h.find("#immersive-player .immersive-sheet"), "底层按钮不能抢走焦点");
  await h.tap("#immersive-queue-button");
  const row = h.find<HTMLElement>(".queue-parent.is-current")!;
  Object.defineProperty(row, "offsetWidth", { configurable: true, value: 390 });
  for (const [type, clientX] of [["pointerdown", 220], ["pointermove", 195], ["pointermove", 115], ["pointerup", 115]] as const) {
    row.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true }), { pointerId: 1, isPrimary: true, button: 0, clientX, clientY: 300 }));
  }
  assert.ok(row.hasAttribute("data-swiped"));
  await back();
  await h.advance(100); await nextDomEventTurn();
  await h.tap("#immersive-queue-button");
  assert.ok(h.find("#queue-drawer.is-open"), "左滑后系统返回，第一次点击不被上一行拦截");
  await h.tap(".player-tabs button:first-child");
  assert.ok(h.find(".is-folded .bili-comments:not([hidden])"));
  assert.equal(h.find("#queue-drawer.is-open"), null);
  await h.tap(".player-tabs button:nth-child(2)");
  assert.ok(h.find(".is-folded #queue-drawer.is-open"));
  await h.tap(".queue-clear");
  await back();
  assert.ok(h.find("#queue-drawer.is-open"));
  await back();
  assert.equal(h.find(".is-folded"), null);
  assert.ok(open());
  await back();
  assert.equal(open(), false);
  assert.equal(h.find(".app-shell")?.getAttribute("aria-hidden"), null);
});

test("平板的队列只挂载可用的操作，旋转和切歌保留左滑移除", async t => {
  const h = await phone(t, true, 1280), queue = h.store.actions.playbackQueue;
  queue.replaceQueue(songs);
  queue.selectIndex(0, false, null);
  await nextDomEventTurn();
  await h.tap("#queue-position"); h.raf(); await h.microtasks();
  for (const width of [1280, 800]) {
    h.resize(width); await h.microtasks();
    assert.equal(h.find(".queue-remove, .queue-drag-handle"), null);
    assert.equal(h.doc.querySelectorAll(".queue-parent .queue-more").length, songs.length);
    assert.equal(h.doc.querySelectorAll('.queue-parent .row-swipe[data-full="true"]').length, songs.length);
    assert.equal(h.doc.querySelectorAll(".queue-parent.is-current .row-swipe button").length, 1);
    queue.selectIndex(1, false, null);
  }
});

test("触屏收起中重新展开再转屏，旧合成动画不能隐藏新页面", async t => {
  const h = await phone(t, true), { playbackDisplay, playbackQueue } = h.store.actions;
  playbackQueue.replaceQueue(songs);
  playbackQueue.selectIndex(0, false, null);
  playbackDisplay.setCurrentTrack({ ...songs[0], hasCurrent: true }, songs[0]);
  await nextDomEventTurn();
  const host = h.find("#immersive-player")!, box = h.find(".immersive-art-box")!;
  for (const node of [host, box]) Object.defineProperties(node, { offsetWidth: { value: 360 }, offsetHeight: { value: 220 } });
  t.mock.method(h.find("#result")!, "getBoundingClientRect", () => ({ x: 8, y: 640, width: 360, height: 64 }));
  const runs: { cancelled: boolean; onfinish?: () => void }[] = [];
  Object.defineProperty(h.window.HTMLElement.prototype, "animate", { value(this: HTMLElement, frames: Keyframe[]) {
    const run = { currentTime: 115, cancelled: false, cancel() { this.cancelled = true; } };
    if (this.classList.contains("immersive-backdrop")) runs.push(run);
    if (this === box) assert.ok(frames.every(frame => Object.keys(frame).every(key => key === "transform" || key === "opacity")));
    return run;
  } });
  await h.tap("#open-immersive-button");
  await h.tap("#close-immersive-button");
  await h.tap("#open-immersive-button");
  assert.equal(runs.length, 3);
  assert.ok(runs[0].cancelled && runs[1].cancelled && !runs[2].cancelled);
  h.resize(1200); await h.microtasks(); await nextDomEventTurn();
  runs[1].onfinish?.();
  assert.ok(runs[2].cancelled && !host.hidden && !host.classList.contains("is-moving"));
  assert.equal(box.style.transform, "");
});

test("触屏小岛不跟踪播放键，播放成功后不重复弹提示", async t => {
  const h = await phone(t, true, 1205);
  h.initializeDiscoveryHeader();
  h.store.actions.playbackMessages.setStatus("正在解析音频…");
  assert.equal(h.store.getState().header.pill?.kind, "loading");
  h.store.actions.playbackMessages.setStatus("在线播放中。");
  assert.equal(h.store.getState().header.pill, null);
  h.notice.showPlaybackNotice("已经是第一首了", { kind: "info" });
  assert.ok(h.find("#playback-notice.is-visible"));
  assert.equal(h.store.getState().playbackMessages.noticeX, null);
});

test("横屏侧栏的歌单是资料库子页，切歌单或转屏都只退一层", async t => {
  const h = await phone(t, true, 1205), back = backKey(h);
  await h.tap('#sidebar [data-view="favorites"]');
  assert.deepEqual(h.at(), { tab: "library", page: "view-favorites", back: "资料库" });
  await h.tap("#sidebar .sidebar-playlist");
  await h.tap("#sidebar .sidebar-playlist:nth-child(2)");
  assert.equal(h.store.getState().library.selectedPlaylistId, "b");
  h.resize(753); await h.microtasks(); await nextDomEventTurn();
  assert.deepEqual(h.at(), { tab: "library", page: "view-playlists", back: "资料库" });
  assert.equal(await back(), true);
  assert.deepEqual(h.at(), { tab: "library", page: "view-library", back: "" });
  assert.equal(await back(), true);
  assert.equal(h.at().page, "view-home");
});

test("平板横屏的返回键：收起播放页，回上一级，回首页，再退到后台", async t => {
  const h = await phone(t, true, 1280), back = backKey(h), store = h.store;
  const view = () => { const { settings: { session }, library } = store.getState(); return `${session.currentView}${library.view.playlistDetail ? ":歌单" : ""}${session.panelOpen ? ":设置" : ""}`; };
  store.actions.settings.navigate("playlists"); await h.tap('[data-playlist-id="a"]');
  store.actions.settings.openCategory(undefined, false);
  store.actions.playbackDisplay.showImmersive(); store.actions.playbackDisplay.setImmersiveOpen(true); await h.microtasks();
  assert.equal(view(), "playlists:歌单:设置");
  store.actions.stage.go("full", "large"); await h.microtasks();
  for (const tier of ["large", "normal"]) {
    assert.equal(await back(), true);
    assert.equal(store.getState().stage.tier, tier);
    assert.equal(store.getState().playbackDisplay.presentation.immersiveOpen, true);
  }
  assert.equal(await back(), true);
  assert.equal(store.getState().playbackDisplay.presentation.immersiveOpen, false);
  const seen: string[] = [];
  while (await back()) seen.push(view());
  assert.deepEqual(seen, ["playlists:歌单", "playlists", "home"]);
});

test("平板转屏只换版式：同一套导航，页面、返回、播放页和输入都留着", async t => {
  const h = await phone(t, true, 800), back = backKey(h), store = h.store;
  const turn = async (width: number) => { h.resize(width); await h.microtasks(); await nextDomEventTurn(); };
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  const tabs = h.find(".mobile-tabs"), view = h.find("#view-favorites");
  const input = h.find<HTMLInputElement>("#view-favorites .library-filter-input")!;
  input.value = "没输完的词";
  store.actions.playbackDisplay.showImmersive(); store.actions.playbackDisplay.setImmersiveOpen(true); await h.microtasks();
  assert.ok(h.find(".immersive-dock"), "竖屏是竖版播放页");
  await turn(1280);
  assert.deepEqual(h.at(), { tab: "library", page: "view-favorites", back: "资料库" });
  assert.equal(h.find(".mobile-tabs"), tabs, "四格还是原来的，只换位置");
  assert.equal(h.find("#view-favorites"), view);
  assert.equal(input.value, "没输完的词");
  assert.ok(h.find("#favorites-list .row-swipe"), "左滑还在");
  assert.equal(h.find(".immersive-dock"), null);
  assert.ok(h.find("#immersive-queue-button"), "横版播放页也能打开队列");
  assert.equal(store.getState().playbackDisplay.presentation.immersiveOpen, true);
  store.actions.lyricsDisplay.setMatchPanelOpen(true);
  await turn(800);
  assert.ok(h.find(".immersive-dock"));
  assert.ok(h.find("#immersive-player.is-mobile-lyrics"), "横屏打开的匹配面板转到竖屏时要展开歌词");
  store.actions.lyricsDisplay.setMatchPanelOpen(false);
  assert.equal(await back(), true);
  assert.equal(store.getState().playbackDisplay.presentation.immersiveOpen, false);
  assert.equal(h.at().page, "view-favorites");
  await turn(1280);
  assert.equal(await back(), true);
  assert.equal(h.at().page, "view-library", "在竖屏推入的页面，横屏照样返回");
  assert.equal(await back(), true);
  assert.equal(h.at().page, "view-home");
  assert.equal(await back(), false);
});

test("平板横竖屏的设置都左右分栏，窄分屏才推入一页", async t => {
  const h = await phone(t, true, 1280), back = backKey(h);
  await h.tap('[data-tab="me"]');
  assert.ok(h.find(".me-settings") && h.find(".settings-body"));
  await h.tap('.me-settings [data-settings-category="playback"]');
  await h.tap('.me-settings [data-settings-category="data"]');
  assert.equal(h.find(".me-settings .is-selected [data-settings-category]")?.dataset.settingsCategory, "data");
  assert.deepEqual(h.at(), { tab: "me", page: "view-settings", back: "" });
  h.resize(753); await h.microtasks(); await nextDomEventTurn();
  assert.equal(h.at().back, "");
  assert.equal(h.find(".me-settings .is-selected [data-settings-category]")?.dataset.settingsCategory, "data");
  h.resize(390); await h.microtasks(); await nextDomEventTurn();
  assert.equal(h.at().back, "我的");
  assert.equal(h.find(".me-settings"), null, "窄分屏只有选中的分类");
  h.resize(1280); await h.microtasks(); await nextDomEventTurn();
  assert.ok(h.find(".me-settings"));
  assert.equal(await back(), true);
  assert.equal(h.at().page, "view-home", "左右并排是同一页，一次就回首页");

  h.resize(753);
  h.store.actions.settings.openCategory("ai", true);
  await h.microtasks(); await nextDomEventTurn();
  await h.tap('.me-settings [data-settings-category="appearance"]');
  await h.fire(h.window, "keydown", { key: "Escape" }); await h.microtasks();
  assert.equal(h.at().page, "view-home", "从首页直接进 AI 设置，换分类后仍返回首页");
});

test("桌面宽度不渲染任何手机部分", async t => {
  const h = await fixture({ playback: true });
  t.after(h.dispose);
  assert.equal(h.doc.querySelector(".mobile-tabs, .mobile-nav, .page-copies, .row-swipe, .immersive-brief, .immersive-dock, .player-neighbor"), null);
});

test("安卓云同步沿用设置入口，保存后清除密码草稿，不安排后台定时", async t => {
  const h = await phone(t, true);
  const config = { ...syncConfig, url: "https://webdav.example.test", username: "test", configured: true, hasPassword: true };
  h.reply(async (command, args) => ["save_sync_config", "get_sync_config", "get_sync_status"].includes(command) ? config : settingsReply(command, args));
  await h.tap('[data-tab="me"]');
  await h.tap('.me-settings [data-settings-category="sync"]');
  assert.equal(h.find("#sync-check-interval"), null);
  h.find<HTMLInputElement>("#sync-url-input")!.value = config.url;
  h.find<HTMLInputElement>("#sync-username-input")!.value = config.username;
  const input = h.find<HTMLInputElement>("#sync-password-input")!;
  input.value = "synthetic-password";
  await h.tap("#test-sync-connection-button");
  await h.tap("#save-sync-config-button");
  assert.equal(input.value, "");
  assert.ok(h.ipcListeners.has("sync-status-changed"));
  await h.tap("#sync-now-button");
  await h.tap("#clear-sync-credentials-button");
  assert.deepEqual(h.calls.map(call => call.command).filter(command => /^(test_sync_connection|save_sync_config|sync_now|clear_sync_credentials)$/.test(command)),
    ["test_sync_connection", "save_sync_config", "sync_now", "clear_sync_credentials"]);
  assert.ok(!h.ipcListeners.has("sync-status-changed"));
});

test("安卓设置沿用文件操作，取消不改资料，检查更新与首页共用结果", async t => {
  const h = await phone(t, true);
  let approved = false, update: { version: string } | null = null;
  h.window.confirm = () => approved;
  h.reply(async (command, args) => {
    if (command === "check_for_update") return update;
    if (["export_data", "import_data", "export_diagnostics", "open_update_download"].includes(command)) return null;
    return settingsReply(command, args);
  });
  const sent = () => h.calls.map(call => call.command).filter(command => /prepare_audio|account_qr|sync_now|save_sync|test_sync|set_sync|export_|import_|choose_background|save_playback_state|check_for_update|open_update_download|cache_track|record_play/.test(command));
  await h.tap('[data-tab="me"]');
  await h.tap('.me-settings [data-settings-category="data"]');
  await h.tap("#import-data-button");
  assert.deepEqual(sent(), [], "未确认前不打开系统选择器");
  approved = true;
  await h.tap("#import-data-button");
  assert.equal(h.find<HTMLButtonElement>("#import-data-button")!.disabled, false);
  await h.tap("#export-data-button");
  await h.tap(".mobile-back");
  await h.tap('.me-settings [data-settings-category="appearance"]');
  await h.tap('[data-theme-option="image"]');
  await h.tap("#choose-background-button");
  assert.equal(h.find("#background-name")!.textContent, "背景.jpg · 2×3");
  await h.tap(".mobile-back");
  await h.tap('.me-settings [data-settings-category="about"]');
  await h.tap("#export-diagnostics-button");
  await h.tap("#about-check-update-button");
  assert.match(h.find("#view-settings")!.textContent!, /当前已是最新版本/);
  update = { version: "1.2.0" };
  await h.tap("#about-check-update-button");
  assert.match(h.find("#home-update-button")!.textContent!, /1\.2\.0/);
  await h.tap("#about-download-update-button");
  await h.tap(".mobile-back");
  await h.tap('.me-settings [data-settings-category="playback"]');
  assert.equal(h.find("#stream-source-select"), null, "没有 yt-dlp 可选");
  assert.deepEqual(sent(), ["import_data", "export_data", "choose_background_image", "export_diagnostics", "check_for_update", "check_for_update", "open_update_download"]);
  // 状态栏图标跟着界面深浅，只在变化时通知一次。
  const bars = () => h.calls.filter(call => call.command === "set_system_bars").map(call => call.args.light);
  const before = bars().length;
  h.store.actions.settings.setTheme("light"); await h.microtasks();
  assert.deepEqual(bars().slice(before), [true]);
});

test("安卓上用 B 站登录页登录，没有二维码，中途关掉不算错误", async t => {
  const h = await phone(t, true), logins: ReturnType<typeof deferred>[] = [];
  const view: CommandContract.AccountStatusView = { generation: 1, status: "authenticated", health: "ok", notice: null, activePlaybackSource: "account", cookiesFileState: "missing", checkedAt: 1,
    profile: { mid: 42, uname: "合成用户", avatarUrl: "", level: 5, levelExp: null, levelMinExp: null, levelNextExp: null, coins: 1, seniorMember: false, vipActive: true, vipType: 1, vipLabel: null, vipTheme: null, vipDueDate: null } };
  h.reply(async (command, args) => {
    if (command === "account_web_login") { const login = deferred(); logins.push(login); return login.promise; }
    return settingsReply(command, args);
  });
  const button = () => h.find<HTMLButtonElement>("#account-web-login");
  const settle = async () => { await h.microtasks(); await nextDomEventTurn(); };
  await h.tap('[data-tab="me"]');
  await h.tap(".me-account .ds-hit");
  assert.equal(h.find("#account-qr-stage"), null);
  assert.doesNotMatch(h.find("#account-dialog")!.textContent!, /扫码|二维码/);
  assert.equal(logins.length, 0, "先说明，点了按钮才打开登录页");
  await h.tap("#account-web-login");
  assert.equal(button()?.disabled, true);
  logins[0].resolve(null); await settle();
  assert.equal(button()?.disabled, false);
  assert.equal(h.find("#account-login-status"), null);
  await h.tap("#account-web-login");
  logins[1].reject(new Error("网络异常，没能确认登录，请重试")); await settle();
  assert.match(h.find("#account-login-status")!.textContent!, /没能确认登录/);
  await h.tap("#account-web-login");
  logins[2].resolve(view); await settle();
  assert.equal(h.find("#account-dialog-nickname")?.textContent, "合成用户");
  assert.match(h.find("#account-dialog")!.textContent!, /Hi-Res 无损/);
  assert.doesNotMatch(h.find("#account-dialog")!.textContent!, /钥匙串/);
  assert.equal(h.calls.some(call => /account_qr/.test(call.command)), false);
  // 没联网时账号还在，不能让人以为要重新登录。
  h.store.actions.account.applyView({ ...view, profile: null, notice: "网络异常，暂未能刷新账号状态" }); await settle();
  assert.equal(button(), null);
  assert.match(h.find(".me-account-copy")!.textContent!, /已登录 B 站/);
});

test("安卓响度开关跟随播放配置，不请求电脑版音频代理", async t => {
  const h = await phone(t, true);
  h.reply(async (command, args) => /^playback_/.test(command) ? null : settingsReply(command, args));
  const config = () => h.calls.filter(call => call.command === "playback_remote").map(call => call.args.command as CommandContract.RemotePlaybackCommand)
    .filter(command => command.kind === "configure").map(command => command.loudness);
  await h.core.restorePlaybackState();
  await h.tap('[data-tab="me"]');
  await h.tap('.me-settings [data-settings-category="playback"]');
  const set = async (value: string) => {
    await selectValue(h, h.find<HTMLButtonElement>("#loudness-mode-select")!, value);
    await h.microtasks(); await nextDomEventTurn();
  };
  assert.equal(h.find("#loudness-mode-select")!.textContent, "标准（推荐）");
  await set("light");
  assert.equal(h.store.getState().library.session.open, false, "只有从关闭打开时才说明");
  await set("off");
  await set("standard");
  assert.match(h.find("#library-modal")!.textContent!, /不重复下载歌曲/);
  await h.tap("#library-modal [data-library-primary]");
  assert.deepEqual(config(), ["standard", "light", "off", "standard"]);
  assert.equal(h.calls.some(call => /track_loudness/.test(call.command)), false);
});

test("安卓上播放只发指令，队列、进度和歌名以播放服务推来的为准", async t => {
  const h = await phone(t, true), audio = h.doc.querySelector("audio")!, events: string[] = [];
  for (const type of ["emptied", "loadedmetadata", "play", "playing", "pause", "seeked", "ended", "error"]) audio.addEventListener(type, () => { events.push(type); });
  const commands = () => h.calls.filter(call => call.command === "playback_remote").map(call => call.args.command as CommandContract.RemotePlaybackCommand);
  let snapshot: CommandContract.RemotePlaybackSnapshot | null = null, merges = 0;
  const lyrics: string[] = [];
  h.window.addEventListener("bili-track-changed", event => { const { bvid, cid } = (event as CustomEvent<{ bvid: string; cid: number }>).detail; lyrics.push(`${bvid}:${cid}`); });
  h.reply(async (command, args) => command === "playback_snapshot" ? snapshot : command === "merge_playback_journal" ? { merged: merges++ ? 1 : 0 } : command === "get_play_history" ? []
    : /^playback_/.test(command) ? null : command === "list_favorites" ? songs.map(videoEntry) : settingsReply(command, args));
  await h.core.restorePlaybackState();
  assert.equal(commands()[0]?.kind, "configure", "一连上就把屏蔽的分 P 和随机设置交过去");
  await h.tap('[data-tab="library"]');
  await h.tap(".liked-card > .ds-hit");
  await h.tap("#favorites-list .track-row:nth-child(2) .track");
  const play = commands().at(-1);
  assert.ok(play?.kind === "playList");
  assert.deepEqual([play.source, play.index, play.entries.length], ["favorites", 1, 5]);
  assert.equal(h.store.getState().playbackQueue.queue.length, 0, "播放服务还没答应之前不显示成正在播放");
  // 粘贴 BV 号：新列表要整个交给播放服务，只说播第几首它找不到。
  h.core.playBvId("BV1999999999"); await h.microtasks();
  const pasted = commands().at(-1);
  assert.ok(pasted?.kind === "playList");
  assert.deepEqual([pasted.index, pasted.entries.map(entry => "bvid" in entry ? entry.bvid : "")], [0, ["BV1999999999"]]);
  // 播放服务开始播这一首。
  const at = Date.now();
  const state = { queueRevision: 1, journalSeq: 0, phase: "playing", playWhenReady: true, positionMs: 5000, durationMs: 200_000, at, speed: 1, bvid: songs[1].bvid, cid: 7, notice: null, frozenAt: null, audioId: 30251, availableAudioIds: [30251, 30280, 30216] } as const;
  const queue = { ...h.store.getState().playbackQueue, queue: songs, queueSource: "favorites", currentIndex: 1 } as CommandContract.RemoteQueue;
  const push = async (next: CommandContract.RemotePlaybackState) => { h.ipcListeners.get("playback-remote")?.({ payload: next }); await h.microtasks(); await h.microtasks(); };
  snapshot = { state, queue, pages: [{ page: 1, cid: 7, part: "", durationSeconds: 200 }], pagesBvid: songs[1].bvid };
  await push(state);
  assert.equal(h.store.getState().playbackQueue.currentIndex, 1);
  assert.equal(h.find("#title")?.textContent, songs[1].title);
  assert.equal(audio.paused, false);
  assert.ok(audio.currentTime >= 5 && audio.currentTime < 7);
  assert.equal(audio.duration, 200);
  assert.deepEqual(events.splice(0), ["emptied", "loadedmetadata", "play", "playing"]);
  const progress = () => h.store.getState().playbackDisplay.view.progressVersion;
  const version = progress();
  await push(state);
  assert.equal(progress(), version, "正常心跳只校准时钟，不重复提交进度");
  await push({ ...state, positionMs: 6100 });
  assert.equal(progress(), version + 1, "进度跳变仍立即显示");
  await nextDomEventTurn();
  assert.equal(h.find("#player-audio-quality")?.textContent, "Hi-Res");
  await h.tap("#player-audio-quality");
  assert.equal(h.find('[data-quality="132k"]'), null, "本曲没有 132k");
  await h.tap('[data-quality="64k"]');
  const quality = commands().at(-1);
  assert.ok(quality?.kind === "configure" && quality.quality === "64k");
  assert.equal(h.find("#player-audio-quality")?.textContent, "Hi-Res", "换源前继续显示原音质");
  await push({ ...state, audioId: 30216, availableAudioIds: [30280, 30216] });
  assert.equal(h.find("#player-audio-quality")?.textContent, "省流");
  // 拖进度：立刻显示，拖之前取的样不把进度拉回去。
  audio.currentTime = 90; await h.microtasks();
  assert.deepEqual(commands().at(-1), { kind: "seek", positionMs: 90_000 });
  await push({ ...state, at: at - 1, positionMs: 6000 });
  assert.ok(audio.currentTime >= 90);
  events.length = 0;
  await h.tap("#play-pause-button");
  assert.deepEqual(commands().at(-1), { kind: "pause" });
  await push({ ...state, at: Date.now() + 5, phase: "paused", playWhenReady: false, positionMs: 91_000 });
  assert.equal(audio.paused, true);
  assert.equal(audio.currentTime, 91);
  await h.tap("#next-button");
  assert.deepEqual(commands().at(-1), { kind: "next" });
  // 播放中被系统冻结过：说明一次，返回键能关，一周内不再提示。
  assert.equal(h.find("#frozen-dialog"), null, "没发生过不提示");
  const paused = { ...state, phase: "paused", playWhenReady: false } as const;
  await push({ ...paused, at: Date.now() + 6, frozenAt: at });
  assert.match(h.find("#frozen-dialog")!.textContent!, /为了省电/);
  h.window.dispatchEvent(new h.window.Event("bili-back", { cancelable: true })); await h.microtasks();
  assert.equal(h.find("#frozen-dialog"), null);
  await push({ ...paused, at: Date.now() + 7, frozenAt: at });
  await push({ ...paused, at: Date.now() + 8, frozenAt: Date.now() + 60_000 });
  assert.equal(h.find("#frozen-dialog"), null);
  h.window.localStorage.clear();
  await push({ ...paused, at: Date.now() + 9, frozenAt: at });
  await h.tap("#frozen-dialog .library-modal-actions button:last-child");
  assert.ok(h.calls.some(call => call.command === "open_background_settings"));
  assert.equal(h.find("#frozen-dialog"), null);
  h.core.removeQueueEntries([0, 3]); await h.microtasks();
  assert.deepEqual(commands().at(-1), { kind: "remove", indexes: [0, 3] });
  // 播放服务自己切到下一首；记录变了就并一次。
  const third = { ...state, queueRevision: 2, journalSeq: 3, bvid: songs[2].bvid, at: Date.now() + 10, positionMs: 0 };
  snapshot = { ...snapshot, state: { ...third, cid: null }, queue: { ...queue, currentIndex: 2 }, pages: [], pagesBvid: "" };
  await push({ ...third, cid: null });
  assert.equal(h.find("#title")?.textContent, songs[2].title);
  assert.equal(merges, 2);
  assert.deepEqual(lyrics, [`${songs[1].bvid}:7`, ":0"], "换歌就撤下上一首的歌词，等分 P 编号确定了再找新的");
  const parts = [{ page: 1, cid: 31, part: "上半场", durationSeconds: 90 }, { page: 2, cid: 32, part: "下半场", durationSeconds: 95 }];
  const slider = h.find<HTMLInputElement>("#progress-slider")!;
  const seeks = () => commands().filter(c => c.kind === "seek").length, before = seeks();
  await h.fire(slider, "pointerdown");
  slider.value = "145"; await h.fire(slider, "input");
  const second = { ...third, queueRevision: 3, cid: 32, at: Date.now() + 15 };
  snapshot = { state: second, queue: { ...queue, currentIndex: 2, currentPageIndex: 1 }, pages: parts, pagesBvid: songs[2].bvid };
  await push(second);
  slider.value = "149"; await h.fire(slider, "input"); await h.fire(slider, "pointerup");
  assert.equal(seeks(), before, "播放服务换分 P 后，旧手势不再发定位指令");
  assert.ok(slider.valueAsNumber < 2);
  assert.equal(h.find("#title")?.textContent, "下半场", "多 P 显示这一 P 的名字");
  assert.deepEqual(lyrics.splice(0), [`${songs[1].bvid}:7`, ":0", `${songs[2].bvid}:32`]);
  assert.ok(!events.includes("ended") && !events.includes("error"), "自动切歌由播放服务决定，页面不再推进");
  await push({ ...second, phase: "offline", playWhenReady: false, at: Date.now() + 20, notice: { id: 1, text: "网络断了，已停在当前位置", kind: "error" } });
  assert.match(h.store.getState().playbackMessages.notice.text, /网络断了/);
  await push({ ...second, at: Date.now() + 25 });
  assert.equal(h.store.getState().playbackMessages.notice.visible, false, "恢复播放后收起断网提示");
  assert.equal(h.calls.some(call => /prepare_audio|save_playback_state|clear_playback_state|record_play|cache_track_audio|update_playback_progress/.test(call.command)), false, "电脑版的播放文件由播放服务另写，界面不碰");
});

async function playbackConnection(t: import("node:test").TestContext, merge: () => number, timeout = false) {
  const h = await phone(t, true);
  const state = { queueRevision: 1, journalSeq: 1, phase: "playing", playWhenReady: true, positionMs: 20_000, durationMs: 120_000, at: Date.now(), speed: 1, bvid: songs[0].bvid, cid: 7, notice: null, frozenAt: null, audioId: 30280, availableAudioIds: [30280] } as const;
  const queue = { ...h.store.getState().playbackQueue, queue: songs, queueSource: "favorites", currentIndex: 0 };
  h.reply(async (command, args) => {
    if (timeout && command === "playback_watch") throw "连接超时";
    if (command === "playback_snapshot") return { state, queue, pages: [], pagesBvid: state.bvid };
    if (command === "merge_playback_journal") return { merged: merge() };
    return settingsReply(command, args);
  });
  const counts = { trackchange: 0, play: 0, pause: 0 };
  const audio = h.doc.querySelector("audio")!;
  h.window.addEventListener("bilibili-music-trackchange", () => counts.trackchange++);
  for (const type of ["play", "pause"] as const) audio.addEventListener(type, () => counts[type]++);
  const commands = () => h.calls.filter(c => c.command === "playback_remote").map(c => c.args.command as CommandContract.RemotePlaybackCommand);
  const push = async (change: Partial<CommandContract.RemotePlaybackState> = {}) => {
    h.ipcListeners.get("playback-remote")!({payload: {...state, ...change}});
    await h.microtasks();
  };
  try { await h.core.restorePlaybackState(); }
  catch (error) { assert.equal(timeout, true); assert.equal(String(error), "连接超时"); }
  await h.microtasks();
  const snapshot = (queueRevision: number, entries: typeof songs, currentIndex = 0) => ({
    state: { ...state, queueRevision, bvid: entries[currentIndex]?.bvid ?? "" },
    queue: { ...queue, queue: entries, currentIndex }, pages: [], pagesBvid: "",
  });
  return { ...h, commands, push, counts, audio, state, queue, snapshot };
}

test("安卓恢复未加载的歌曲保留播放服务的位置，加载后改用媒体进度", async t => {
  const h = await fixture({ playback: true, android: true, innerWidth: 390 }); t.after(h.dispose);
  const state = { queueRevision: 1, journalSeq: 0, phase: "paused", playWhenReady: false, positionMs: 17000, durationMs: 0, at: 1, speed: 1, bvid: songs[0].bvid, cid: null, notice: null, frozenAt: null, audioId: null, availableAudioIds: [] };
  const queue = { ...h.store.getState().playbackQueue, queue: songs.slice(0, 2), currentIndex: 0 };
  h.reply(async command => command === "playback_snapshot" ? { state, queue, pages: [] } : command === "merge_playback_journal" ? { merged: 0 } : null);
  await h.core.restorePlaybackState();
  const slider = h.doc.querySelector<HTMLInputElement>("#progress-slider")!;
  assert.deepEqual([slider.value, slider.max], ["17", "60"]);
  h.ipcListeners.get("playback-remote")!({ payload: { ...state, positionMs: 21000, durationMs: 55000 } });
  assert.deepEqual([slider.value, slider.max], ["21", "55"]);
});

test("安卓快照在途时同一新版本从加载变暂停，补读状态但只换歌一次", async t => {
  const h = await playbackConnection(t, () => 0);
  const first = deferred(), next = h.snapshot(2, songs, 1), count = h.counts.trackchange;
  const loading = { ...next.state, phase: "loading" as const, positionMs: 0 };
  const paused = { ...loading, phase: "paused" as const, playWhenReady: false, positionMs: 7000, at: loading.at + 1 };
  const replies = [first.promise, { ...next, state: paused }];
  h.reply(async command => command === "playback_snapshot" ? replies.shift() : null);
  await h.push(loading);
  await h.push(paused);
  first.resolve({ ...next, state: loading });
  await h.microtasks();
  assert.equal(h.audio.paused, true);
  assert.equal(h.audio.currentTime, 7);
  assert.equal(h.store.getState().search.playbackBusy, false);
  assert.equal(h.counts.trackchange, count + 1);
});

test("安卓未改队列的旧快照不能覆盖较新的推送，系统校时后仍接收推送和新快照", async t => {
  const h = await playbackConnection(t, () => 0);
  const old = deferred(), count = h.counts.trackchange;
  const paused = { ...h.state, phase: "paused" as const, playWhenReady: false, positionMs: 9000, at: h.state.at + 100 };
  h.reply(async command => command === "playback_snapshot" ? old.promise : null);
  h.core.queueVideoNext(songs[1]);
  await h.microtasks();
  await h.push(paused);
  old.resolve(h.snapshot(1, songs));
  await h.microtasks();
  assert.equal(h.audio.paused, true);
  assert.equal(h.audio.currentTime, 9);
  const at = h.state.at - 5000;
  await h.push({ ...paused, at, positionMs: 13000 });
  assert.equal(h.audio.currentTime, 13);
  h.reply(async command => command === "playback_snapshot"
    ? { ...h.snapshot(1, songs), state: { ...paused, at, positionMs: 15000 } } : null);
  h.core.queueVideoNext(songs[1]);
  await h.microtasks();
  assert.equal(h.audio.currentTime, 15);
  assert.equal(h.counts.trackchange, count);
});

test("安卓搜索追加已回执，快照慢时拖动和暂停立即发出", async t => {
  const h = await playbackConnection(t, () => 0);
  const slow = deferred(), search = { queueSource: "search", queueSearchVersion: 1 };
  const current = h.snapshot(2, songs), next = h.snapshot(3, [...songs, track(6)]);
  const replies = [{ ...current, queue: { ...current.queue, ...search } }, slow.promise];
  h.reply(async command => command === "playback_snapshot" ? replies.shift() : null);
  await h.push(current.state);
  h.core.extendRemoteQueue([track(6)], 1, "search");
  await h.microtasks();
  assert.equal(replies.length, 0, "追加已回执，正在回读快照");
  h.audio.currentTime = 10;
  h.audio.pause();
  await h.microtasks();
  assert.deepEqual(h.commands().slice(-2), [{ kind: "seek", positionMs: 10000 }, { kind: "pause" }]);
  slow.resolve({ ...next, queue: { ...next.queue, ...search } });
  await h.microtasks();
});

test("安卓拖动还在等上条指令回执时切歌，旧位置不能发给下一首", async t => {
  const h = await playbackConnection(t, () => 0);
  const ack = deferred(), next = h.snapshot(2, songs, 1);
  h.reply(async command => command === "playback_remote" ? ack.promise : next);
  h.audio.pause();
  await h.microtasks();
  h.audio.currentTime = 10;
  await h.push(next.state);
  assert.equal(h.audio.currentSrc, `remote:${songs[1].bvid}:7`);
  ack.resolve(null);
  await h.microtasks();
  assert.deepEqual(h.commands().slice(1), [{ kind: "pause" }]);
});

for (const inserted of [track(6), songs[1]]) test(`安卓服务先切到第二首再插播${inserted.title}，按实际插入位置换算批量移出`, async t => {
  const h = await playbackConnection(t, () => 0);
  const after = [h.snapshot(2, [songs[0], songs[1], inserted, ...songs.slice(2)], 1),
    h.snapshot(3, [songs[0], inserted, ...songs.slice(3)], 1)];
  h.reply(async command => command === "playback_snapshot" ? after.shift() : null);
  h.core.queueVideoNext(inserted);
  h.core.removeQueueEntries([1, 2]);
  await h.microtasks();
  assert.deepEqual(h.commands().at(-1), { kind: "remove", indexes: [1, 3] });
});

test("安卓连续移出不等推送，撤销按第二次实际移出的位置放回", async t => {
  const h = await playbackConnection(t, () => 0);
  const first = deferred(), queue = [songs[0], ...songs.slice(2)];
  const after = [first.promise, h.snapshot(3, [songs[0], ...songs.slice(3)]), h.snapshot(4, queue)];
  h.reply(async command => command === "playback_snapshot" ? after.shift() : null);
  h.core.removeQueueEntry(1);
  h.core.removeQueueEntry(2);
  await h.microtasks();
  const removals = () => h.commands().filter(c => c.kind === "remove").map(c => c.indexes);
  assert.deepEqual(removals(), [[1]]);
  first.resolve(h.snapshot(2, queue));
  await h.microtasks();
  assert.deepEqual(removals(), [[1], [1]]);
  assert.match(h.find("#playback-notice")!.textContent!, /曲目3/);
  await h.tap("#playback-notice button");
  const undo = h.commands().at(-1);
  assert.ok(undo?.kind === "restore");
  assert.deepEqual(undo.indexes, [1]);
  assert.deepEqual(undo.before.queue, queue);
  assert.deepEqual(h.store.getState().playbackQueue.queue, queue);
  const count = h.counts.trackchange;
  await h.push({ queueRevision: 4 });
  assert.equal(h.counts.trackchange, count, "迟到的同版本推送不重复换歌");
});

test("安卓批量移出后按出现位置移动重复 BV，移动后核对条目标识", async t => {
  const h = await playbackConnection(t, () => 0);
  const after = [
    h.snapshot(2, [songs[0], songs[1], songs[2], songs[1], songs[4]]),
    h.snapshot(3, [songs[1], songs[1], songs[4]]),
    h.snapshot(4, [songs[3], songs[4], songs[1]]),
  ];
  h.reply(async command => command === "playback_snapshot" ? after.shift() : null);
  await h.push({ queueRevision: 2 });
  h.core.removeQueueEntries([0, 2]);
  h.core.moveQueueEntry(3, 4);
  h.core.removeQueueEntry(1);
  await h.microtasks();
  assert.deepEqual(h.commands().slice(1), [
    { kind: "remove", indexes: [0, 2] }, { kind: "move", from: 1, to: 2 },
  ], "同一 BV 的两处不能合并，下标相同但条目已换也不能移出");
});

test("安卓移出指令失败也先读回实际队列，不显示失败操作的撤销", async t => {
  const h = await playbackConnection(t, () => 0);
  const first = deferred(), latest = deferred();
  let attempt = 0;
  h.reply(async command => {
    if (command === "playback_remote" && ++attempt === 1) return first.promise;
    if (command === "playback_snapshot") return attempt === 1 ? latest.promise : h.snapshot(2, songs.filter((_, i) => i !== 2));
    return null;
  });
  h.core.removeQueueEntry(1);
  h.core.removeQueueEntry(2);
  await h.microtasks();
  first.reject("播放服务已断开");
  await h.microtasks();
  assert.equal(h.store.getState().playbackMessages.notice.action, undefined);
  assert.equal(attempt, 1);
  latest.resolve(h.snapshot(1, songs));
  await h.microtasks();
  assert.deepEqual(h.commands().at(-1), { kind: "remove", indexes: [2] });
});

test("安卓回执丢失但服务已移出，仍按新快照换算下一条", async t => {
  const h = await playbackConnection(t, () => 0);
  h.reply(async command => {
    if (command === "playback_remote" && h.commands().length === 2) throw "回执超时";
    if (command === "playback_snapshot") return h.commands().length === 2
      ? h.snapshot(2, [songs[0], ...songs.slice(2)]) : h.snapshot(3, [songs[0], ...songs.slice(3)]);
    return null;
  });
  h.core.removeQueueEntry(1);
  h.core.removeQueueEntry(2);
  await h.microtasks();
  assert.deepEqual(h.commands().at(-1), { kind: "remove", indexes: [1] });
  assert.equal(h.commands().length, 3);
});

test("安卓推送先到时复用快照，新界面上的点击不重复换算", async t => {
  const h = await playbackConnection(t, () => 0);
  const ack = deferred(), next = deferred();
  let reads = 0;
  h.reply(async command => {
    if (command === "playback_remote" && h.commands().length === 2) return ack.promise;
    if (command === "playback_snapshot") { reads++; return next.promise; }
    return null;
  });
  h.core.removeQueueEntry(1);
  h.core.playQueueIndex(2);
  await h.microtasks();
  await h.push({ queueRevision: 2 });
  ack.resolve(null);
  await h.microtasks();
  assert.equal(h.commands().at(-1)?.kind, "remove");
  next.resolve(h.snapshot(2, [songs[0], ...songs.slice(2)]));
  await h.microtasks();
  assert.deepEqual(h.commands().at(-1), { kind: "playIndex", index: 1 });
  assert.equal(reads, 1);
  const restoreAck = deferred();
  h.reply(async command => command === "playback_remote" ? restoreAck.promise : h.snapshot(3, songs));
  await h.tap("#playback-notice button");
  h.core.playQueueIndex(1);
  await h.push({ queueRevision: 3 });
  h.core.playQueueIndex(3);
  restoreAck.resolve(null);
  await h.microtasks();
  assert.deepEqual(h.commands().slice(-2), [{ kind: "playIndex", index: 2 }, { kind: "playIndex", index: 3 }]);
});

test("安卓重播当前行、重复插入和随机模式移动均未改队列，后续移出和暂停立即执行", async t => {
  const h = await playbackConnection(t, () => 0);
  const current = h.snapshot(2, songs);
  current.queue.shuffle = true;
  const removed = h.snapshot(3, songs.filter((_, i) => i !== 3));
  h.reply(async command => command === "playback_snapshot" ? h.commands().at(-1)?.kind === "remove" ? removed : current : null);
  await h.push(current.state);
  const count = h.counts.trackchange;
  h.core.playListItem("favorites", songs, 0);
  h.core.queueVideoNext(songs[1]);
  h.core.moveQueueEntry(3, 1);
  h.core.removeQueueEntry(3);
  h.audio.pause();
  await h.microtasks(); await h.microtasks();
  assert.deepEqual(h.commands().slice(-2), [{ kind: "remove", indexes: [3] }, { kind: "pause" }]);
  assert.equal(h.counts.trackchange, count + 1, "没改队列的回读不重复换歌");
});

test("安卓取快照失败作废排队的旧行号，仍能暂停", async t => {
  const h = await playbackConnection(t, () => 0);
  h.reply(async command => {
    if (command === "playback_snapshot") throw "快照读取失败";
    return null;
  });
  h.core.removeQueueEntry(1);
  h.core.moveQueueEntry(2, 3);
  h.core.removeQueueEntries([0, 2]);
  h.core.playQueueIndex(3);
  h.core.playBvId(songs[3].bvid);
  h.audio.pause();
  await h.microtasks(); await h.microtasks();
  assert.deepEqual(h.commands().slice(1), [{ kind: "remove", indexes: [1] }, { kind: "pause" }]);
});

test("安卓没有当前曲时插入下一首由服务起播，不能再按旧下标点播", async t => {
  const h = await playbackConnection(t, () => 0);
  const empty = h.snapshot(2, songs, -1);
  h.reply(async command => command === "playback_snapshot" ? empty : null);
  await h.push(empty.state);
  h.reply(async command => command === "playback_snapshot" ? h.snapshot(3, [track(6), ...songs]) : null);
  h.core.queueVideoNext(track(6));
  await h.microtasks();
  assert.equal(h.commands().at(-1)?.kind, "insertNext");
});

test("安卓换列表后粘贴原队列中的 BV，等快照再决定复用还是新建", async t => {
  for (const present of [false, true]) {
    const h = await playbackConnection(t, () => 0);
    const queue = [songs[3], songs[4], ...(present ? [songs[1]] : [])];
    const next = deferred();
    h.reply(async command => command === "playback_snapshot" ? h.commands().length === 2 ? next.promise : h.snapshot(3, [songs[1]]) : null);
    h.core.playListItem("ranking", queue, 0);
    h.core.playBvId(songs[1].bvid);
    await h.microtasks();
    assert.equal(h.commands().filter(c => c.kind === "playIndex").length, 0);
    next.resolve(h.snapshot(2, queue));
    await h.microtasks();
    const last = h.commands().at(-1);
    if (present) assert.deepEqual(last, { kind: "playIndex", index: 2 });
    else {
      assert.ok(last?.kind === "playList");
      assert.deepEqual(last.entries.map(e => e.bvid), [songs[1].bvid]);
    }
  }
});

test("安卓换列表前已在取旧快照，先等它结束再补取，不能按旧下标播", async t => {
  const h = await playbackConnection(t, () => 0);
  const old = deferred(), next = deferred();
  let reads = 0;
  h.reply(async command => command === "playback_snapshot" ? ++reads === 1 ? old.promise : next.promise : null);
  await h.push({ queueRevision: 2 });
  h.core.playListItem("ranking", [songs[1], songs[2]], 0);
  h.core.playBvId(songs[1].bvid);
  await h.microtasks();
  assert.equal(reads, 1);
  old.resolve(h.snapshot(2, songs));
  await h.microtasks();
  assert.equal(h.commands().at(-1)?.kind, "playList");
  assert.equal(reads, 2);
  next.resolve(h.snapshot(3, [songs[1], songs[2]]));
  await h.microtasks();
  assert.deepEqual(h.commands().at(-1), { kind: "playIndex", index: 0 });
});

test("安卓同一列表切歌后移出仍在原位的条目，撤销记录新的当前项", async t => {
  const h = await playbackConnection(t, () => 0);
  const after = [h.snapshot(2, songs, 1), h.snapshot(3, songs.filter((_, i) => i !== 3), 1), h.snapshot(4, songs, 1)];
  h.reply(async command => command === "playback_snapshot" ? after.shift() : null);
  h.core.playListItem("favorites", songs, 1);
  h.core.removeQueueEntry(3);
  await h.microtasks();
  assert.deepEqual(h.commands().at(-1), { kind: "remove", indexes: [3] });
  await h.tap("#playback-notice button");
  const undo = h.commands().at(-1);
  assert.ok(undo?.kind === "restore");
  assert.equal(undo.before.currentIndex, 1);
});

test("安卓粘贴 BV 只规范前缀，合集详情先到也等本曲快照，错误和换歌清掉提示", async t => {
  const h = await playbackConnection(t, () => 0);
  const bv = "BV1xx411c7mD", summary = { id: 9, title: "合集", total: 3 };
  const state = { ...h.state, bvid: bv, queueRevision: 2 }, delayed = deferred();
  h.reply(async (command, args) => command === "get_video_meta" ? { collection: summary }
    : command === "playback_snapshot" ? delayed.promise
    : command === "playback_remote" ? null : settingsReply(command, args));
  h.store.actions.header.enable();
  await h.tap('[data-tab="search"]');
  h.store.actions.header.open(); h.store.actions.header.query("bv1xx411c7mD");
  await h.tap(".header-preview-bv .ds-btn");
  const command = h.commands().at(-1);
  assert.ok(command?.kind === "playList");
  assert.equal(command.entries[0].bvid, bv);
  assert.equal(h.calls.find(c => c.command === "get_video_meta")?.args.bvid, bv);
  assert.equal(h.store.getState().collection.prompt, null);
  delayed.resolve(h.snapshot(2, [{ ...songs[0], bvid: bv }]));
  await h.microtasks();
  await h.push(state);
  assert.equal(h.store.getState().collection.prompt?.summary.id, 9);
  await h.push({ ...state, phase: "restricted", notice: { id: 1, kind: "error", text: "受限停播" } });
  assert.match(h.find("#playback-notice")!.textContent!, /受限停播/);
});

test("安卓粘贴 BV 详情晚到只认当次粘贴，换歌后不留下原合集", async t => {
  const h = await playbackConnection(t, () => 0);
  const old = deferred(), latest = deferred();
  let metadata = old, revision = 1, current = h.snapshot(1, songs);
  h.reply(async (command, args) => {
    if (command === "get_video_meta") return metadata.promise;
    if (command === "playback_snapshot") return current;
    if (command === "playback_remote") {
      const c = args.command as CommandContract.RemotePlaybackCommand;
      if (c.kind === "playList" || c.kind === "playIndex") current = h.snapshot(++revision, songs, c.index);
      return null;
    }
    return settingsReply(command, args);
  });
  const update = async (index: number) => {
    current = h.snapshot(++revision, songs, index);
    await h.push(current.state);
  };
  h.store.actions.header.enable();
  await h.tap('[data-tab="search"]');
  for (metadata of [old, latest]) {
    h.store.actions.header.open(); h.store.actions.header.query(songs[1].bvid);
    await h.tap(".header-preview-bv .ds-btn");
  }
  await h.push(current.state);
  latest.resolve({ collection: { id: 2, title: "新合集", total: 3 } });
  await h.microtasks();
  old.resolve({ collection: { id: 1, title: "旧合集", total: 3 } });
  await h.microtasks();
  assert.equal(h.store.getState().collection.prompt?.summary.id, 2);
  await update(2);
  assert.equal(h.store.getState().collection.prompt, null);
  metadata = deferred();
  h.store.actions.header.open(); h.store.actions.header.query(songs[1].bvid);
  await h.tap(".header-preview-bv .ds-btn");
  h.core.playListItem("favorites", songs, 3);
  await h.microtasks();
  await h.push(current.state);
  metadata.resolve({ collection: { id: 3, title: "错过的合集", total: 3 } });
  await h.microtasks();
  await update(1);
  assert.equal(h.store.getState().collection.prompt, null, "被新点播取代的粘贴不再补提示");
});

test("R06 首次监听超时后收到状态补发配置且只订阅一次", async t => {
  const h = await playbackConnection(t, () => 0, true);
  await h.push(); await h.push();
  assert.equal(h.store.getState().playbackQueue.queue.length, songs.length);
  h.store.actions.playbackSettings.setLoudnessMode("off");
  await h.microtasks();
  assert.deepEqual(h.commands().filter(c => c.kind === "configure").map(c => c.loudness), ["standard", "off"]);
});

test("安卓播放配置断开后收到状态只补发一次，旧失败不能覆盖新设置", async t => {
  const h = await playbackConnection(t, () => 0);
  const sent = () => h.commands().filter(c => c.kind === "configure").map(c => c.loudness);
  const settings = h.store.actions.playbackSettings;
  let disconnected = true;
  h.reply(async (command, args) => {
    if (command !== "playback_remote") return settingsReply(command, args);
    if (disconnected) throw "播放服务已断开";
    return null;
  });
  settings.setLoudnessMode("off");
  await h.microtasks();
  assert.deepEqual(sent(), ["standard", "off"]);
  disconnected = false;
  await h.push(); await h.push();
  assert.deepEqual(sent(), ["standard", "off", "off"]);

  disconnected = true;
  settings.setLoudnessMode("light");
  await h.microtasks();
  await h.push(); await h.push(); await h.push();
  assert.deepEqual(sent().slice(3), ["light", "light"], "补发失败不随心跳反复请求");

  const old = deferred();
  h.reply(async (command, args) => command !== "playback_remote" ? settingsReply(command, args)
    : (args.command as { loudness: string }).loudness === "standard" ? old.promise : null);
  settings.setLoudnessMode("standard");
  await h.microtasks();
  settings.setLoudnessMode("off");
  old.reject("旧连接超时");
  await h.microtasks(); await h.push();
  assert.deepEqual(sent().slice(5), ["standard", "off"]);
});

test("R07 播放日志归并同一序号失败只补试一次，新序号可再试", async t => {
  let attempts = 0;
  const h = await playbackConnection(t, () => {
    if (++attempts !== 2) throw "资料库恢复记录损坏，已隔离";
    return 1;
  });
  await h.push(); await h.push();
  assert.equal(attempts, 2);
  assert.match(h.store.getState().playbackMessages.notice.text, /已隔离/);
  h.notice.clearPlaybackNotice();
  for (const journalSeq of [2, 2, 2, 3, 3, 3]) await h.push({ journalSeq });
  assert.equal(attempts, 6);
  assert.equal(h.store.getState().playbackMessages.notice.visible, false);
});

test("R08 等网络时显示暂停，取消后能播放，进度和媒体时钟保持暂停", async t => {
  const h = await playbackConnection(t, () => 0);
  const waiting = { phase: "offline", playWhenReady: true, at: Date.now() - 30000,
    notice: { id: 1, kind: "error", text: "网络断开，恢复后会自动接着放。" } } as const;
  await h.push(waiting);
  const label = () => h.find("#play-pause-button")!.getAttribute("aria-label");
  const first = label(), notice = h.store.getState().playbackMessages.notice;
  assert.equal(notice.kind, "error");
  await h.push(waiting);
  assert.equal(h.store.getState().playbackMessages.notice, notice);
  assert.equal(h.audio.paused, true);
  assert.equal(h.audio.currentTime, 20);
  await h.tap("#play-pause-button");
  await h.push({ phase: "paused", playWhenReady: false });
  assert.equal(h.store.getState().playbackMessages.notice.visible, false);
  assert.equal(label(), "播放");
  await h.tap("#play-pause-button");
  await h.push();
  t.diagnostic(JSON.stringify(h.counts));
  assert.deepEqual(h.commands().filter(c => c.kind !== "configure").map(c => c.kind), ["pause", "play"]);
  assert.equal(first, "暂停");
  assert.deepEqual(h.counts, { trackchange: 1, play: 2, pause: 1 });
  await h.push({ phase: "interrupted" });
  assert.equal(label(), "播放");
});

test("R08 等待期间重取后又断流不闪提示，出声后收起", async t => {
  const h = await playbackConnection(t, () => 0);
  const waiting = { phase: "offline", playWhenReady: true,
    notice: { id: 7, kind: "error", text: "网络断开，恢复后会自动接着放。" } } as const;
  await h.push(waiting);
  const notice = h.store.getState().playbackMessages.notice;
  for (const phase of ["buffering", "offline", "buffering"] as const) {
    await h.push({ ...waiting, phase });
    assert.equal(h.store.getState().playbackMessages.notice, notice);
  }
  await h.push();
  assert.equal(h.store.getState().playbackMessages.notice.visible, false);
});

test("播放记录归并失败按提示文字只显示一次", async t => {
  const h = await phone(t, true);
  const state = { queueRevision: 1, journalSeq: 0, phase: "paused", playWhenReady: false, positionMs: 0, durationMs: 0, at: 1, speed: 1, bvid: songs[0].bvid, cid: null, notice: null, frozenAt: null, audioId: null, availableAudioIds: [] } as const;
  const queue = { ...h.store.getState().playbackQueue, queue: songs, queueSource: "favorites", currentIndex: 0 };
  let error = "资料库恢复记录损坏，已隔离";
  h.reply(async (command, args) => {
    if (command === "playback_snapshot") return { state, queue, pages: [], pagesBvid: "" };
    if (command === "merge_playback_journal") throw error;
    return settingsReply(command, args);
  });
  await h.core.restorePlaybackState();
  await h.microtasks();
  assert.equal(h.store.getState().playbackMessages.notice.text, error);
  h.notice.clearPlaybackNotice();
  for (const journalSeq of [1, 2, 3]) {
    error = journalSeq === 2 ? "磁盘写满" : "资料库恢复记录损坏，已隔离";
    h.ipcListeners.get("playback-remote")?.({ payload: { ...state, journalSeq } });
    await h.microtasks();
    assert.equal(h.store.getState().playbackMessages.notice.visible, journalSeq === 2);
    h.notice.clearPlaybackNotice();
  }
});

test("取快照的时候队列又变了，取完再补取一次", async t => {
  const h = await phone(t, true);
  const state = { queueRevision: 0, journalSeq: 0, phase: "paused", playWhenReady: false, positionMs: 0, durationMs: 0, at: 1, speed: 1, bvid: songs[0].bvid, cid: null, notice: null, frozenAt: null, audioId: null, availableAudioIds: [] } as const;
  const empty = h.store.getState().playbackQueue, waiting: ReturnType<typeof deferred>[] = [];
  const at = (queueRevision: number, count: number): CommandContract.RemotePlaybackSnapshot => ({ state: { ...state, queueRevision }, queue: { ...empty, queue: songs.slice(0, count), queueSource: "favorites", currentIndex: 0 } as CommandContract.RemoteQueue, pages: [], pagesBvid: "" });
  h.reply(async (command, args) => {
    if (command === "playback_snapshot") { const next = deferred(); waiting.push(next); return next.promise; }
    return command === "merge_playback_journal" ? { merged: 0 } : settingsReply(command, args);
  });
  const settle = async () => { for (let i = 0; i < 6; i++) await h.microtasks(); };
  const count = () => h.store.getState().playbackQueue.queue.length;
  const connected = h.core.restorePlaybackState(); await settle();
  waiting[0].resolve(at(1, 5)); await connected; await settle();
  assert.equal(count(), 5);
  const push = (revision: number) => h.ipcListeners.get("playback-remote")?.({ payload: at(revision, 0).state });
  push(2); push(3); await settle();
  assert.equal(waiting.length, 2, "同一时间只取一份");
  waiting[1].resolve(at(2, 4)); await settle();
  assert.equal(waiting.length, 3, "取的时候又变过，要补取");
  waiting[2].resolve(at(3, 3)); await settle();
  assert.equal(count(), 3);
  assert.equal(waiting.length, 3, "没有新变化就不再取");
});

test("安卓登录信息不可读时要先确认替换，才打开登录页", async t => {
  const h = await phone(t, true);
  const locked: CommandContract.AccountStatusView = {
    generation: 0, status: "locked", health: "idle", notice: "系统加密存储没有允许读取，登录信息还在。",
    activePlaybackSource: "guest", cookiesFileState: "missing", checkedAt: null, profile: null,
  };
  h.reply(async (command, args) => command === "get_account_status" ? locked : settingsReply(command, args));
  h.store.actions.account.applyView(locked);
  await h.tap('[data-tab="me"]');
  await h.tap(".me-account .ds-hit");
  assert.match(h.find("#account-load-notice")!.textContent!, /系统加密存储/);
  await h.tap("#account-replace-login");
  assert.equal(h.calls.some(c => c.command === "account_web_login"), false);
  await h.tap("#account-replace-confirm");
  assert.deepEqual(h.calls.filter(c => c.command === "account_web_login").map(c => c.args), [{ replaceLocked: true }]);
  assert.equal(h.calls.some(c => /account_qr/.test(c.command)), false);
});

test("安卓更新提示流量，返回取消下载，拒绝授权可重试，取消安装保留安装包", async t => {
  const h = await phone(t, true), back = backKey(h);
  let allowed = false, installs = 0;
  const pending = deferred();
  const update: CommandContract.AvailableUpdate = { version: "2.1.1", status: "ready", size: 6291456, downloaded: false, installable: true, blocked: null };
  h.reply(async (command, args) => {
    if (command === "check_for_update") return update;
    if (command === "video_network_metered") return true;
    if (command === "download_update") return pending.promise;
    if (command === "cancel_update_download") return null;
    if (command === "install_update") {
      installs++;
      if (installs === 3) h.window.dispatchEvent(new h.window.Event("bili-resume"));
      return allowed ? "system" : "permission";
    }
    if (command === "open_update_permission") {
      if (!allowed) throw "还没有允许 Bili Music 安装应用。";
      return null;
    }
    return settingsReply(command, args);
  });
  const calls = (command: string) => h.calls.filter(c => c.command === command);
  const text = () => h.find("#update-dialog-text")!.textContent!;
  await h.store.actions.checkForUpdate({ manual: true });
  await h.tap("#home-update-button");
  assert.match(text(), /当前使用移动网络.*6.0 MB/);
  await h.tap("#update-download-button");
  const id = Number(calls("download_update")[0].args.id);
  h.window.updateProgress?.(id, 1048576, 6291456);
  assert.match(text(), /1.0 \/ 6.0 MB/);
  for (const type of ["touchstart", "touchend"]) h.find("#update-dialog")!.dispatchEvent(Object.assign(new h.window.Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchstart" ? [{}] : [] }));
  await h.microtasks();
  assert.ok(h.find("#update-dialog"), "下载中误触遮罩不能取消下载");
  assert.equal(await back(), true);
  assert.deepEqual(calls("cancel_update_download").map(c => c.args), [{ id }]);
  assert.equal(h.find("#update-dialog"), null);
  pending.resolve(true);
  await h.tap("#home-update-button");
  await h.tap("#update-download-button");
  assert.equal(installs, 0);
  assert.equal(calls("open_update_permission").length, 0);
  await h.tap("#update-install-button");
  assert.match(text(), /系统设置.*允许 Bili Music/);
  await h.tap("#update-permission-button");
  assert.match(text(), /还没有允许/);
  assert.ok(h.find("#update-page-button"));
  assert.equal(installs, 1);
  allowed = true;
  await h.tap("#update-permission-button");
  assert.equal(installs, 2);
  assert.match(text(), /系统安装界面确认/);
  h.window.dispatchEvent(new h.window.Event("bili-resume"));
  await nextDomEventTurn();
  assert.ok(h.find("#update-install-button"));
  assert.equal(await back(), true);
  await h.tap("#home-update-button");
  await h.tap("#update-install-button");
  assert.equal(installs, 3);
  assert.ok(h.find("#update-install-button"), "先收到返回事件也能再次安装");
  assert.equal(calls("download_update").length, 2);
  assert.equal(calls("save_playback_state").length, 0);
  assert.equal(calls("exit_ready").length, 0);
});

test("安卓重开后已校验的安装包可直接安装，再次验包失败只能重新下载", async t => {
  const h = await phone(t, true, 1100);
  const update: CommandContract.AvailableUpdate = { version: "2.1.1", status: "ready", size: 2048, downloaded: true, installable: true, blocked: null };
  h.reply(async (command, args) => {
    if (command === "check_for_update") return update;
    if (command === "video_network_metered") return true;
    if (command === "install_update") throw "UPDATE_INVALID:安装包签名不一致";
    if (command === "download_update") return true;
    return settingsReply(command, args);
  });
  await h.store.actions.checkForUpdate({ manual: true });
  await h.tap("#home-update-button");
  assert.equal(h.find("#update-download-button"), null);
  await h.tap("#update-install-button");
  assert.equal(h.find("#update-dialog-text")!.textContent, "安装包签名不一致");
  assert.equal(h.find("#update-force-button"), null);
  await h.tap("#update-retry-button");
  assert.match(h.find("#update-dialog-text")!.textContent!, /当前使用移动网络.*安装包/);
  assert.equal(h.calls.some(c => c.command === "download_update"), false);
  await h.tap("#update-download-button");
  assert.deepEqual(h.calls.filter(c => /^(download_update|install_update)$/.test(c.command)).map(c => c.command), ["install_update", "download_update"]);
});

test("安卓下载重试及回到前台时重新检查流量，打开更新内容不清掉网络提示", async t => {
  const h = await phone(t, true);
  const network = deferred();
  let queries = 0, downloads = 0;
  h.reply(async (command, args) => {
    if (command === "check_for_update") return { version: "2.1.1", status: "ready", size: 41943040, downloaded: false, installable: true, blocked: null };
    if (command === "video_network_metered") {
      queries++;
      if (queries === 1) return false;
      if (queries === 2) return true;
      if (queries === 3) return network.promise;
      throw "网络未知";
    }
    if (command === "open_update_notes") return null;
    if (command === "download_update") { downloads++; throw "断网"; }
    return settingsReply(command, args);
  });
  const resume = async () => {
    h.window.dispatchEvent(new h.window.Event("bili-resume"));
    await h.microtasks(); await nextDomEventTurn();
  };
  const message = () => h.find("#update-dialog")!.textContent!;
  await h.store.actions.checkForUpdate({ manual: true });
  await h.tap("#home-update-button");
  assert.doesNotMatch(message(), /移动网络/);
  await h.tap("#update-download-button");
  await h.tap("#update-retry-button");
  assert.equal(downloads, 1);
  assert.match(message(), /当前使用移动网络.*40.0 MB/);
  await h.tap("#update-notes-button");
  await resume();
  assert.equal(h.find<HTMLButtonElement>("#update-download-button")!.disabled, true);
  await resume();
  network.resolve(false);
  await h.microtasks();
  assert.match(message(), /无法确认网络类型/);
  await h.tap("#update-notes-button");
  assert.match(message(), /无法确认网络类型/);
  await h.tap("#update-download-button");
  assert.equal(downloads, 2);
  assert.equal(queries, 4);
});
