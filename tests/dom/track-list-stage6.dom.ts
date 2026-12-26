import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixture, responses, seed, track, videoMeta } from "./tracks-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

const videoEntry = (video: ReturnType<typeof track>): CommandContract.LibraryEntry => ({
  kind: "video",
  entryId: "video:" + video.bvid.toLowerCase(),
  video,
});

function setupLibraryHarness(h: Awaited<ReturnType<typeof fixture>>, items: ReturnType<typeof track>[], playlists: CommandContract.Playlist[]) {
  let favorites = items.map(videoEntry);
  let currentPlaylists = playlists.map(p => ({ ...p, items: [...p.items] }));
  const base = responses(items);
  h.reply(async (command, args) => {
    if (command === "list_favorites") return favorites;
    if (command === "list_playlists") return currentPlaylists;
    if (command === "list_unavailable_tracks" || command === "list_cached_bvids") return [];
    if (command === "get_play_history") return items.map((video, index) => ({ ...video, lastPlayedAt: String(h.clock() - index * 1000), count: 1 }));
    if (command === "toggle_favorite") {
      const bvid = String((args.track as { bvid?: string })?.bvid ?? "").toLowerCase();
      const exists = favorites.some(e => e.kind === "video" && e.video.bvid.toLowerCase() === bvid);
      favorites = exists ? favorites.filter(e => !(e.kind === "video" && e.video.bvid.toLowerCase() === bvid)) : [...favorites, videoEntry(args.track as ReturnType<typeof track>)];
      return { favorited: !exists, items: favorites };
    }
    if (command === "add_to_playlist") {
      const pid = String(args.id);
      const v = args.track as ReturnType<typeof track>;
      currentPlaylists = currentPlaylists.map(p => p.id === pid && !p.items.some(e => e.kind === "video" && e.video.bvid === v.bvid)
        ? { ...p, items: [...p.items, videoEntry(v)] }
        : p);
      return currentPlaylists;
    }
    if (command === "remove_from_playlist") {
      const pid = String(args.id);
      const bvid = String(args.bvid).toLowerCase();
      currentPlaylists = currentPlaylists.map(p => p.id === pid
        ? { ...p, items: p.items.filter(e => !(e.kind === "video" && e.video.bvid.toLowerCase() === bvid)) }
        : p);
      return currentPlaylists;
    }
    return base(command);
  });
  return { getFavorites: () => favorites, getPlaylists: () => currentPlaylists };
}

test("Stage 6 unified headers, Play All / Shuffle Play, single count, and conditional pages column", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [
    { ...track(1), title: "𝐌𝐚𝐭𝐡 𝐓𝐢𝐭𝐥𝐞", uploader: "非常非常长的UP主名称测试悬停全名" },
    track(2),
    track(3),
  ];
  setupLibraryHarness(h, items, [{ id: "p1", name: "测试歌单", createdAt: "1", items: items.map(videoEntry) }]);

  // Favorites: Play All, Shuffle Play, single count, normalized display title (raw stored unchanged), uploader column, pages column hidden until a row has pages or a collection
  await h.fire(h.doc.querySelector('#sidebar [data-view="favorites"]')!, "click");
  assert.equal(h.doc.querySelector("#favorites-list-columns .column-pages"), null);
  assert.equal(h.doc.querySelector("#favorites-list-columns .column-uploader")?.textContent, "UP 主");
  assert.equal(h.doc.querySelector("#favorites-count")?.textContent, "3 首 · 3 分钟");
  assert.equal(h.doc.querySelector("#view-favorites .ds-input-count"), null, "unfiltered bar does not duplicate count");
  assert.equal(h.doc.querySelector("#favorites-list .track-title-cell .track-title")?.textContent, "Math Title");
  assert.equal(h.store.getState().library.favorites[0].kind === "video" ? h.store.getState().library.favorites[0].video.title : "", "𝐌𝐚𝐭𝐡 𝐓𝐢𝐭𝐥𝐞");
  assert.equal(h.doc.querySelector("#favorites-list .track-title-cell .track-up")?.getAttribute("title"), "非常非常长的UP主名称测试悬停全名");

  const favButtons = [...h.doc.querySelectorAll<HTMLButtonElement>("#view-favorites .library-hero-actions button")];
  assert.deepEqual(favButtons.map(b => b.textContent?.trim()), ["播放", "随机播放"]);
  await h.fire(favButtons[0], "click");
  assert.equal(h.store.getState().playbackQueue.queueSource, "favorites");
  assert.equal(h.store.getState().playbackQueue.queue.length, 3);
  assert.equal(h.store.getState().playbackQueue.shuffle, false);
  await h.fire(favButtons[1], "click");
  assert.equal(h.store.getState().playbackQueue.shuffle, true);

  // Recent: Play All & Shuffle Play + unified TrackColumns
  await h.fire(h.doc.querySelector('#sidebar [data-view="recent"]')!, "click");
  assert.ok(h.doc.querySelector("#recent-list-columns"));
  assert.equal(h.doc.querySelector("#recent-list-columns .column-pages"), null);
  const recentButtons = [...h.doc.querySelectorAll<HTMLButtonElement>("#view-recent .library-hero-actions button")];
  assert.deepEqual(recentButtons.map(b => b.textContent?.trim()), ["播放", "随机播放"]);
  await h.fire(recentButtons[0], "click");
  assert.equal(h.store.getState().playbackQueue.queueSource, "recent");

  // Playlist Detail: single sidebar active state + Play All / Shuffle Play
  await h.fire(h.doc.querySelector('#sidebar [data-view="playlists"]')!, "click");
  await h.fire(h.doc.querySelector("#playlists-list .playlist-card")!, "click");
  const activeSidebarItems = h.doc.querySelectorAll('#sidebar [aria-current="page"]');
  assert.equal(h.doc.querySelectorAll("#sidebar .active").length, 0, "main playlists nav is not double-highlighted in playlist detail");
  assert.equal(activeSidebarItems.length, 1, "only the active playlist item is highlighted in sidebar");
  assert.ok(activeSidebarItems[0].classList.contains("sidebar-playlist"));
  assert.ok(activeSidebarItems[0].classList.contains("is-selected"));
  const playlistPlayAll = [...h.doc.querySelectorAll<HTMLButtonElement>("#view-playlists .library-hero-actions button")].find(b => b.textContent?.trim() === "播放")!;
  await h.fire(playlistPlayAll, "click");
  assert.equal(h.store.getState().playbackQueue.queueSource, "playlist");
});

test("Stage 6 pages column appears only when rows have pages or collections and badges live in their own column", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [track(1), track(2)];
  setupLibraryHarness(h, items, []);
  await h.fire(h.doc.querySelector('#sidebar [data-view="favorites"]')!, "click");
  const surface = h.doc.querySelector("#view-favorites .track-surface")!;
  assert.equal(h.doc.querySelector("#favorites-list-columns .column-pages"), null);
  assert.equal(surface.classList.contains("has-pages-column"), false);
  const row = h.doc.querySelector("#favorites-list .track-row")!;
  assert.ok(row.querySelector(".track-title-cell > .track-title-line"));
  assert.equal(row.querySelector(".track-badges"), null);
  h.store.actions.pages.remember(track(1).bvid, videoMeta);
  await h.microtasks();
  assert.equal(h.doc.querySelector("#favorites-list-columns .column-pages")?.textContent, "分 P");
  assert.equal(surface.classList.contains("has-pages-column"), true);
  const badges = h.doc.querySelector("#favorites-list .track-badges")!;
  assert.equal(badges.textContent, "2P");
  assert.equal(badges.parentElement, h.doc.querySelector("#favorites-list .track-row"));
  assert.equal(h.doc.querySelector("#favorites-list .track-up-line .track-up")?.textContent, "作者");
  assert.equal(h.doc.querySelector("#favorites-list .track-row:nth-child(2) .track-badges"), null);
});

test("Stage 6 single click selects and plays from any row area, keeps current highlight while paused, and ignores action buttons", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [track(1), track(2)];
  setupLibraryHarness(h, items, []);
  await h.fire(h.doc.querySelector('#sidebar [data-view="favorites"]')!, "click");
  const list = h.doc.querySelector("#favorites-list")!;
  const row0 = list.children[0], row1 = list.children[1];
  const prepared = () => h.calls.filter(call => call.command === "prepare_audio").length;
  h.store.actions.pages.remember(items[0].bvid, videoMeta);
  await h.microtasks();

  // Clicking the cover (not only the title button) selects the row as a single selection and starts playback.
  await h.fire(row0.querySelector(".track-cover")!, "click", { detail: 1 });
  assert.equal(row0.classList.contains("is-selected"), true);
  assert.equal(row0.querySelector(".track-select-indicator"), null);
  assert.equal(h.doc.querySelector(".track-batch-bar"), null, "single selection is not a batch mode");
  assert.equal(row0.querySelector("button.track")?.getAttribute("aria-current"), "true");
  assert.equal(prepared(), 1);

  // Paused/playing state keeps the current row highlighted and stops equalizer motion.
  assert.equal(row0.querySelector(".eq")?.classList.contains("is-paused"), true);
  h.store.actions.playbackDisplay.setSessionState("playing");
  await h.microtasks();
  assert.equal(row0.querySelector(".eq")?.classList.contains("is-paused"), false);
  h.store.actions.playbackDisplay.setSessionState("paused");
  await h.microtasks();
  assert.equal(row0.querySelector(".eq")?.classList.contains("is-paused"), true);
  assert.equal(row0.querySelector("button.track")?.getAttribute("aria-current"), "true");

  // Independent action areas never trigger playback.
  await h.fire(row0.querySelector(".track-badges")!, "click", { detail: 1 });
  await h.fire(row0.querySelector(".queue-next-button")!, "click", { detail: 1 });
  await h.microtasks();
  assert.equal(prepared(), 1);

  // Plain click replaces the single selection and plays the clicked row; no check marks appear.
  await h.fire(row1.querySelector(".track-cover")!, "click", { detail: 1 });
  assert.equal(row0.classList.contains("is-selected"), false);
  assert.equal(row1.classList.contains("is-selected"), true);
  assert.equal(row1.querySelector(".track-select-indicator"), null);
  assert.equal(h.doc.querySelector(".track-batch-bar"), null);
  assert.equal(list.querySelector("button.track[aria-current='true']"), row1.querySelector("button.track"));
  assert.equal(prepared(), 2);

  // Blank click clears single selection.
  await h.fire(h.doc.querySelector("#view-favorites .library-hero")!, "click", { detail: 1 });
  assert.equal(row1.classList.contains("is-selected"), false);
});

test("离开首页栏目、频道或打开播放页时，触屏多选不留在后台", async t => {
  const h = await fixture({ playback: true, android: true, innerWidth: 1280 }); t.after(h.dispose);
  await seed(h, "ranking");
  const batch = () => h.doc.querySelector(".track-batch-bar");
  const select = async () => {
    await nextDomEventTurn();
    const row = h.doc.querySelector("#view-home .track-row")!;
    row.dispatchEvent(Object.assign(new h.window.Event("pointerdown", { bubbles: true }), { button: 0, pointerType: "touch", clientX: 0, clientY: 0 }));
    await h.advance(500);
    assert.ok(batch());
  };
  const { openHomeSection, discovery, playbackDisplay } = h.store.actions;
  await select();
  openHomeSection(null);
  assert.equal(batch(), null, "返回首页");
  await discovery.load();
  discovery.detail(true);
  await select();
  discovery.detail(false);
  assert.equal(batch(), null, "离开频道");
  openHomeSection("ranking");
  await select();
  playbackDisplay.showImmersive();
  playbackDisplay.setImmersiveOpen(true);
  assert.equal(batch(), null, "打开播放页");
});

test("Stage 6 Ctrl/Shift multi-select, batch actions, blank click/Esc clear, and mobile long-press selection", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [track(1), track(2), track(3), track(4)];
  const state = setupLibraryHarness(h, items, [
    { id: "p1", name: "目标歌单", createdAt: "1", items: [videoEntry(items[0]), videoEntry(items[1]), videoEntry(items[2])] },
    { id: "p2", name: "空歌单", createdAt: "2", items: [] },
  ]);

  await h.fire(h.doc.querySelector('#sidebar [data-view="favorites"]')!, "click");
  const list = h.doc.querySelector("#favorites-list")!;
  const rowBtn = (index: number) => list.children[index].querySelector("button.track")!;
  const batchText = () => h.doc.querySelector(".track-batch-bar")?.textContent ?? "";

  // Ctrl+Click enters multi-select; Shift+Click extends range to 0, 1, 2 and shows check marks
  await h.fire(rowBtn(0), "click", { detail: 1, ctrlKey: true });
  assert.match(batchText(), /已选 1 项/);
  assert.equal(list.children[0].classList.contains("is-selected"), true);
  assert.ok(list.children[0].querySelector(".track-index-cell .track-select-indicator.is-checked"), "batch-selected row shows a check in the index slot");
  assert.equal(list.children[1].querySelector(".track-select-indicator"), null);
  await h.fire(rowBtn(2), "click", { detail: 1, shiftKey: true });
  assert.match(batchText(), /已选 3 项/);
  assert.ok(list.children[1].querySelector(".track-select-indicator.is-checked"));
  assert.ok(list.children[2].querySelector(".track-select-indicator.is-checked"));

  // Ctrl+Click row 1 toggles it off -> 2 selected (0 and 2)
  await h.fire(rowBtn(1), "click", { detail: 1, ctrlKey: true });
  assert.match(batchText(), /已选 2 项/);
  assert.equal(list.children[1].querySelector(".track-select-indicator"), null);

  // Batch add to queue
  const addQueueBtn = [...h.doc.querySelectorAll<HTMLButtonElement>(".track-batch-bar button")].find(b => b.textContent?.trim() === "加入队列")!;
  await h.fire(addQueueBtn, "click");
  assert.deepEqual(h.store.getState().playbackQueue.queue.map(item => item.bvid), [items[0].bvid, items[2].bvid]);
  assert.equal(h.doc.querySelector(".track-batch-bar"), null, "batch action clears selection");

  // Blank click clears multi-select; Shift click alone enters batch mode with a check mark; Esc also clears.
  await h.fire(rowBtn(0), "click", { detail: 1, ctrlKey: true });
  await h.fire(rowBtn(1), "click", { detail: 1, ctrlKey: true });
  assert.match(batchText(), /已选 2 项/);
  await h.fire(h.doc.querySelector("#view-favorites .library-hero")!, "click", { detail: 1 });
  assert.equal(h.doc.querySelector(".track-batch-bar"), null, "blank click clears selection");
  assert.equal(list.querySelectorAll(".track-select-indicator").length, 0);
  await h.fire(rowBtn(1), "click", { detail: 1, shiftKey: true });
  assert.match(batchText(), /已选 1 项/, "Shift click alone enters multi-select");
  assert.ok(list.children[1].querySelector(".track-select-indicator.is-checked"));
  await h.fire(h.window, "keydown", { key: "Escape" });
  assert.equal(h.doc.querySelector(".track-batch-bar"), null, "Escape clears selection");

  // Re-select 2 items -> Batch add to playlist -> choose "空歌单"
  await h.fire(rowBtn(0), "click", { detail: 1, ctrlKey: true });
  await h.fire(rowBtn(1), "click", { detail: 1, ctrlKey: true });
  assert.match(batchText(), /已选 2 项/);
  const addPlBtn = [...h.doc.querySelectorAll<HTMLButtonElement>(".track-batch-bar button")].find(b => b.textContent?.trim() === "加入歌单")!;
  await h.fire(addPlBtn, "click");
  assert.equal(h.store.getState().library.session.kind, "choose");
  const targetChoice = [...h.doc.querySelectorAll<HTMLButtonElement>(".playlist-choice")].find(b => b.textContent?.includes("空歌单"))!;
  await h.fire(targetChoice, "click");
  await h.microtasks();
  assert.equal(state.getPlaylists().find(p => p.id === "p2")?.items.length, 2);
  await h.fire(h.window, "keydown", { key: "Escape" });
  assert.equal(h.doc.querySelector(".track-batch-bar"), null);

  // Batch unfavorite on Favorites page
  await h.fire(rowBtn(2), "click", { detail: 1, ctrlKey: true });
  await h.fire(rowBtn(3), "click", { detail: 1, ctrlKey: true });
  const unfavBtn = [...h.doc.querySelectorAll<HTMLButtonElement>(".track-batch-bar button")].find(b => b.textContent?.trim() === "取消喜欢")!;
  await h.fire(unfavBtn, "click");
  await h.microtasks();
  assert.equal(state.getFavorites().length, 2);

  // Batch remove from playlist on Playlist Detail page
  await h.fire(h.doc.querySelector('#sidebar [data-view="playlists"]')!, "click");
  await h.fire(h.doc.querySelector("#playlists-list .playlist-card")!, "click");
  const plList = h.doc.querySelector("#playlist-tracks")!;
  await h.fire(plList.children[0].querySelector("button.track")!, "click", { detail: 1, ctrlKey: true });
  await h.fire(plList.children[1].querySelector("button.track")!, "click", { detail: 1, ctrlKey: true });
  const removeBtn = [...h.doc.querySelectorAll<HTMLButtonElement>(".track-batch-bar button")].find(b => b.textContent?.trim() === "移出歌单")!;
  await h.fire(removeBtn, "click");
  await h.microtasks();
  assert.equal(state.getPlaylists().find(p => p.id === "p1")?.items.length, 1);

  // Mobile long-press enters multi-select mode; a tap toggles check marks instead of playing
  await h.fire(h.doc.querySelector('#sidebar [data-view="favorites"]')!, "click");
  const favRow = h.doc.querySelector("#favorites-list li")!;
  const preparesBeforeLongPress = h.calls.filter(call => call.command === "prepare_audio").length;
  const down = new h.window.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 50, clientY: 50 });
  Object.defineProperty(down, "pointerType", { value: "touch" });
  favRow.dispatchEvent(down);
  await h.advance(460);
  assert.equal(favRow.classList.contains("is-mobile-selecting"), true);
  assert.match(batchText(), /已选 1 项/);
  assert.ok(favRow.querySelector(".track-select-indicator.is-checked"));
  assert.equal(h.calls.filter(call => call.command === "prepare_audio").length, preparesBeforeLongPress);
  await h.fire(favRow, "pointerup");
  await h.fire(favRow.querySelector("button.track")!, "click", { detail: 1 });
  assert.match(batchText(), /已选 1 项/, "the click ending the long press is suppressed");
  await h.fire(favRow.querySelector("button.track")!, "click", { detail: 1 });
  assert.equal(h.doc.querySelector(".track-batch-bar"), null);
  assert.equal(favRow.classList.contains("is-selected"), false);
  assert.equal(h.calls.filter(call => call.command === "prepare_audio").length, preparesBeforeLongPress);
});

test("Stage 6 More DsMenu and right-click context menu clean up transient listeners cleanly", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [track(1), track(2)];
  setupLibraryHarness(h, items, []);
  h.store.actions.pages.remember(items[0].bvid, videoMeta);
  await h.fire(h.doc.querySelector('#sidebar [data-view="favorites"]')!, "click");

  // 按类型和回调配对，重复移除不抵消漏掉的监听。
  const active = new Map<string, Set<unknown>>();
  const origDocAdd = h.doc.addEventListener.bind(h.doc);
  const origDocRemove = h.doc.removeEventListener.bind(h.doc);
  h.doc.addEventListener = ((...args: Parameters<Document["addEventListener"]>) => { active.set(args[0], (active.get(args[0]) ?? new Set()).add(args[1])); return origDocAdd(...args); }) as typeof h.doc.addEventListener;
  h.doc.removeEventListener = ((...args: Parameters<Document["removeEventListener"]>) => { active.get(args[0])?.delete(args[1]); return origDocRemove(...args); }) as typeof h.doc.removeEventListener;
  // jsdom 的选择器引擎首次匹配 :hover 时会常驻 mouseover/mouseout。
  const activeDocListeners = () => [...active].filter(([type]) => !/^mouseo(ver|ut)$/.test(type)).reduce((total, [, callbacks]) => total + callbacks.size, 0);
  const row = h.doc.querySelector("#favorites-list li")!;

  // Open via More button
  await nextDomEventTurn();
  await h.fire(row.querySelector(".track-more-button")!, "click", { detail: 1 });
  const menu = h.doc.querySelector<HTMLElement>(".track-context-menu");
  assert.ok(menu, "DsMenu renders on More click");
  assert.equal(menu.getAttribute("role"), "menu");
  assert.match(menu.textContent ?? "", /播放/);
  assert.match(menu.textContent ?? "", /下一首播放/);
  assert.match(menu.textContent ?? "", /查看分P/);
  assert.equal(h.doc.activeElement, menu.querySelector('[role="menuitem"]'));
  assert.ok(activeDocListeners() > 0);

  // Close via Escape and verify transient listeners are paired/removed
  await h.fire(h.doc, "keydown", { key: "Escape" });
  assert.equal(h.doc.querySelector(".track-context-menu"), null);
  await nextDomEventTurn();
  assert.equal(h.doc.activeElement, row.querySelector(".track-more-button"));
  assert.equal(activeDocListeners(), 0, "transient document listeners are removed on menu close");

  // Open via right-click contextmenu and click "下一首播放"
  await nextDomEventTurn();
  await h.fire(row, "contextmenu", { clientX: 120, clientY: 160 });
  const ctxMenu = h.doc.querySelector<HTMLElement>(".track-context-menu")!;
  assert.ok(ctxMenu);
  const nextBtn = [...ctxMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent?.includes("下一首播放"))!;
  await h.fire(nextBtn, "click");
  assert.equal(h.doc.querySelector(".track-context-menu"), null);
  assert.equal(h.store.getState().playbackQueue.queue[0]?.bvid, items[0].bvid);
  await nextDomEventTurn();

  // 再次点击「更多」收起；列表滚动时菜单随之收起
  const more = row.querySelector(".track-more-button")!;
  await h.fire(more, "click", { detail: 1 }); assert.ok(h.doc.querySelector(".track-context-menu"));
  await h.fire(more, "click", { detail: 1 }); assert.equal(h.doc.querySelector(".track-context-menu"), null);
  await h.fire(more, "click", { detail: 1 }); assert.ok(h.doc.querySelector(".track-context-menu"));
  await h.fire(row.parentElement!, "scroll"); assert.equal(h.doc.querySelector(".track-context-menu"), null);
  await nextDomEventTurn();
  assert.equal(activeDocListeners(), 0);
});

test("Stage 6 quick fixes: search hides header box, Ctrl+K redirects, accent settings drops duplicate title, mobile CSS rules present", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  h.store.actions.header.enable();

  // Header search box visible on home, hidden on search view
  const headerSearch = h.doc.querySelector<HTMLElement>(".header-discover-search")!;
  assert.ok(headerSearch);
  assert.equal(headerSearch.hidden, false);
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  assert.equal(headerSearch.hidden, true);

  // Ctrl+K on search view focuses #search-keyword instead of hidden header input
  await h.fire(h.window, "keydown", { ctrlKey: true, key: "k" });
  assert.equal(h.doc.activeElement, h.doc.querySelector("#search-keyword"));

  // Accent color settings has no duplicate "主题强调色" label
  assert.equal(h.doc.querySelector("#accent-color-settings .ds-setting-row-title"), null);
  assert.equal(h.doc.querySelector("#accent-color-settings")?.textContent?.includes("主题强调色"), false);

  // CSS rules: sidebar user-select none, mobile <=760px 2-line & coarse 44px touch target
  const styles = fs.readFileSync(path.resolve(import.meta.dirname, "../../ui/styles.css"), "utf8");
  const dsStyles = fs.readFileSync(path.resolve(import.meta.dirname, "../../ui/styles/ds-components.css"), "utf8");
  assert.match(fs.readFileSync(path.resolve(import.meta.dirname, "../../ui/styles/shell.css"), "utf8"), /#sidebar \{[^}]*user-select: none/);
  assert.match(fs.readFileSync(path.resolve(import.meta.dirname, "../../ui/styles/mobile.css"), "utf8"), /\.track-row \{ grid-template-columns: var\(--ds-cover-w\)/);
  assert.match(dsStyles + styles, /@media\s*\(pointer:\s*coarse\)/);
});
