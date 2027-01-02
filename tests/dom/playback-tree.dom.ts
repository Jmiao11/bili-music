import { openSelect, selectKey, selectValue } from "./controls-settings-fixture.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { playbackFixture, track } from "./playback-ui-fixture.ts";
import { responses, deferred, seed } from "./tracks-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

test("list commits repaint only affected highlights favorites and page metadata", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const items = Array.from({ length: 20 }, (_, index) => track(index + 1));
  const onePage = { videos: 1, pages: [{ cid: 11, page: 1, part: "一", duration: 60 }] };
  h.reply(async command => command === "get_ai_config" ? { hasKey: true } : command === "get_video_meta" ? onePage : command === "get_video_pages" ? onePage.pages.map(page => ({ ...page, durationSeconds: page.duration })) : responses(items)(command));
  await h.home.refreshAiKeyState();
  h.store.actions.openHomeSection("ai");
  for (const video of items) h.store.actions.pages.remember(video.bvid, onePage);
  h.core.playListItem("recommendation", items, 0); await h.microtasks();
  let previous = h.store.getState(), rows = h.rowRenders.length;
  const commits: { scenario: string; slices: string[]; rows: typeof h.rowRenders }[] = [];
  let scenario = "progress";
  t.after(h.store.subscribe(snapshot => {
    const keys = Object.keys(snapshot) as (keyof typeof snapshot)[];
    commits.push({ scenario, slices: keys.filter(key => snapshot[key] !== previous[key]), rows: h.rowRenders.slice(rows) });
    previous = snapshot; rows = h.rowRenders.length;
  }));
  for (let index = 1; index <= 100; index++) h.store.actions.playbackDisplay.observeProgress({ ...h.media, currentTime: index / 10 });
  assert.equal(commits.flatMap(commit => commit.rows).length, 0);
  const highlight = async (name: string, action: () => void) => {
    scenario = name; const start = commits.length; action(); await h.microtasks();
    const affected = commits.slice(start).flatMap(commit => commit.rows).filter(row => row.list === "home-ranking-list");
    assert.equal(affected.length, 2, JSON.stringify(commits.slice(start)));
    for (const commit of commits.slice(start)) assert.ok(commit.rows.length <= 2, JSON.stringify(commit));
  };
  await highlight("same-list", () => h.core.playListItem("recommendation", items, 1));
  await highlight("next", () => h.dispatch(h.node("next-button"), "click"));
  await highlight("previous", () => h.dispatch(h.node("previous-button"), "click"));
  scenario = "favorite"; const favoriteStart = commits.length;
  h.reply(async command => command === "toggle_favorite" ? { favorited: true, items: [items[4]] } : responses(items)(command));
  await h.store.actions.library.toggleFavorite(items[4]);
  const favoriteRows = commits.slice(favoriteStart).flatMap(commit => commit.rows).filter(row => row.list === "home-ranking-list");
  assert.deepEqual(favoriteRows.map(row => row.bvid), [items[4].bvid]);
  scenario = "metadata"; const metadataStart = commits.length;
  h.store.actions.pages.remember(items[5].bvid, { videos: 2, pages: onePage.pages });
  assert.deepEqual(commits.slice(metadataStart).flatMap(commit => commit.rows).map(row => row.bvid), [items[5].bvid]);
  scenario = "new-search"; const searchStart = commits.length;
  h.nodes.searchKeyword.value = "新搜索"; await h.search.runSearch();
  assert.equal(commits.slice(searchStart).flatMap(commit => commit.rows).filter(row => row.list === null).length, items.length);
  scenario = "other-source"; const sourceStart = commits.length;
  h.core.playListItem("search", h.store.getState().search.results, 2); await h.microtasks();
  assert.equal(h.store.getState().playbackQueue.queueSource, "search");
  assert.deepEqual(commits.slice(sourceStart).flatMap(commit => commit.rows).filter(row => row.list === "home-ranking-list").map(row => row.bvid), [items[1].bvid]);
  for (const name of ["progress", "same-list", "next", "previous", "favorite", "metadata", "new-search", "other-source"]) {
    const selected = commits.filter(commit => commit.scenario === name);
    assert.ok(selected.length > 0, name);
    t.diagnostic(JSON.stringify({ scenario: name, commits: selected }));
  }
});

test("all list sources retain row props for highlights and favorite refreshes", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const items = Array.from({ length: 20 }, (_, index) => track(index + 1));
  h.reply(async command => command === "get_ai_config" ? { hasKey: true } : command === "list_favorites" ? items.slice(0, -1) : command === "list_playlists" ? [{ id: "test", name: "歌单", items }] : command === "list_unavailable_tracks" ? [] : responses(items)(command));
  await h.home.refreshAiKeyState();
  h.store.actions.openHomeSection("ai");
  h.nodes.searchKeyword.value = "共享列表"; await h.search.runSearch();
  await h.store.actions.library.loadLibrary();
  for (const [source, list] of [["recommendation", "home-ranking-list"], ["search", "search-results"], ["favorites", "favorites-list"], ["playlist", "playlist-tracks"]]) {
    h.store.actions.playbackQueue.replaceQueue(items, source, h.store.getState().search.requestVersion, source === "playlist" ? "test" : null);
    h.store.actions.playbackQueue.selectIndex(0, false, null);
    const start = h.rowRenders.length;
    h.store.actions.playbackQueue.selectIndex(1, false, null);
    assert.deepEqual(h.rowRenders.slice(start), [{ list, bvid: items[0].bvid }, { list, bvid: items[1].bvid }]);
  }
  h.reply(async command => command === "toggle_favorite" ? { favorited: true, items: items.map(item => ({ ...item })) } : responses(items)(command));
  const start = h.rowRenders.length;
  await h.store.actions.library.toggleFavorite(items[19]);
  const changed = h.rowRenders.slice(start);
  assert.equal(changed.length, 4);
  assert.ok(changed.every(row => row.bvid === items[19].bvid), JSON.stringify(changed));
});

test("playback tree commits synchronously while all unrelated lists skip 100 progress updates", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const list = await seed(h, "ranking", Array.from({ length: 1000 }, (_, index) => track(index + 1)));
  assert.equal(list.children.length, 1000);
  const audio = h.audio, controls = h.node("progress-slider"), listenerCount = h.listeners.filter(entry => entry.target === audio).length;
  Object.assign(h.renderCounts, { TrackList: 0, TrackRow: 0, PlaylistList: 0 });
  for (let index = 1; index <= 100; index++) {
    h.store.actions.playbackDisplay.observeProgress({ ...h.media, currentTime: index / 10 });
    assert.equal((controls as HTMLInputElement).value, String(index / 10));
    assert.equal(h.doc.getElementById("audio"), audio);
    assert.equal(h.doc.getElementById("progress-slider"), controls);
    assert.equal(h.listeners.filter(entry => entry.target === audio).length, listenerCount);
  }
  assert.deepEqual(h.renderCounts, { TrackList: 0, TrackRow: 0, PlaylistList: 0 });
});

test("lyrics tree keeps offset limits candidate binding and manual input ownership", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => {
    if (command === "resolve_lyrics") return { status: "candidates", candidates: [{ song_id: "selected", name: "候选", singer: "作者", duration: 180 }], lyrics: null };
    if (command === "get_lyrics_by_id") return { hasLyric: true, lines: [{ time: 0, text: "歌词" }] };
    return null;
  });
  h.store.actions.playbackDisplay.showImmersive(); h.store.actions.playbackDisplay.setImmersiveOpen(true);
  h.window.dispatchEvent(new h.window.CustomEvent("bili-track-changed", { detail: { bvid: track(1).bvid, cid: 11 } })); await h.microtasks();
  const candidate = h.doc.querySelector<HTMLButtonElement>(".lyrics-candidate")!;
  h.dispatch(candidate, "click"); await h.microtasks();
  assert.deepEqual(h.calls.find(call => call.command === "set_lyrics_binding")?.args, { bvid: track(1).bvid, cid: 11, songId: "selected", songName: "候选", singer: "作者" });
  for (let index = 0; index < 61; index++) h.dispatch(h.node("lyrics-offset-plus"), "click");
  assert.equal(h.node("lyrics-offset-value").textContent, "+30.0s");
  for (let index = 0; index < 121; index++) h.dispatch(h.node("lyrics-offset-minus"), "click");
  assert.equal(h.node("lyrics-offset-value").textContent, "-30.0s");
  const draft = h.node<HTMLInputElement>("lyrics-manual-input"); draft.value = "输入法草稿";
  h.store.actions.lyricsDisplay.setIdle(true); h.store.actions.playbackMessages.setStatus("同步消息");
  assert.equal(draft.value, "输入法草稿"); assert.equal(h.doc.getElementById("lyrics-manual-input"), draft);
});

test("stopping the current song invalidates its pending lyrics result", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const incoming = deferred();
  h.reply(async command => command === "resolve_lyrics" ? incoming.promise : null);
  const change = (bvid: string, cid: number) => {
    h.window.dispatchEvent(new h.window.CustomEvent("bili-track-changed", { detail: { bvid, cid } }));
  };
  h.store.actions.playbackDisplay.showImmersive(); h.store.actions.playbackDisplay.setImmersiveOpen(true);
  change(track(1).bvid, 11); await h.microtasks();
  assert.ok(h.calls.some(call => call.command === "resolve_lyrics"));
  change("", 0); await h.microtasks();
  incoming.resolve({ status: "candidates", candidates: [{ song_id: "obsolete", name: "上一首歌词", singer: "作者", duration: 60 }], lyrics: null });
  await h.microtasks();
  assert.equal(h.doc.querySelector(".lyrics-candidate"), null);
});

test("both playback surfaces invoke favorite and playlist callbacks exactly once", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let favorited = false;
  h.reply(async command => {
    if (command === "toggle_favorite") { favorited = !favorited; return { favorited, items: favorited ? [track(1)] : [] }; }
    return responses()(command);
  });
  h.core.playListItem("ranking", [track(1)], 0); await h.microtasks();
  for (const [index, id] of ["favorite-current-button", "immersive-favorite-button"].entries()) {
    h.dispatch(h.node(id), "click"); await h.microtasks();
    assert.equal(h.calls.filter(call => call.command === "toggle_favorite").length, index + 1);
    assert.equal(h.node("favorite-current-button").classList.contains("is-favorited"), favorited);
    assert.equal(h.node("immersive-favorite-button").classList.contains("is-favorited"), favorited);
  }
  for (const id of ["add-playlist-current-button", "immersive-add-playlist-button"]) {
    h.dispatch(h.node(id), "click");
    assert.equal(h.store.getState().library.session.kind, "choose");
    assert.equal(h.store.getState().library.session.data.track?.bvid, track(1).bvid);
    h.dispatch(h.node("close-library-modal-button"), "click");
  }
});

test("sidebar uses lazy thumbnail covers and keeps empty playlists accessible", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const playlists = [
    { id: "a", name: "清晨", items: [{ ...track(1), thumbnailUrl: "https://i0.hdslb.com/bfs/archive/cover.jpg" }], createdAt: "0" },
    { id: "b", name: "夜晚", items: [], createdAt: "0" },
  ];
  h.reply(async command => command === "list_playlists" ? playlists : command === "list_favorites" || command === "list_unavailable_tracks" ? [] : responses()(command));
  await h.store.actions.library.loadLibrary();
  const [first, empty] = h.doc.querySelectorAll(".sidebar-playlist");
  const cover = first.querySelector("img")!;
  assert.match(cover.src, /cover\.jpg@64w_64h_1c\.webp$/);
  assert.equal(cover.getAttribute("loading"), "lazy");
  assert.ok(empty.querySelector('.sidebar-art[aria-hidden="true"] svg'));
  assert.equal(empty.textContent, "夜晚0 首");
});

test("playlist navigation separates sidebar details and overview and returns after deleting", async t => {
  const { fixture } = await import("./tracks-fixture.ts");
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const a = { id: "a", name: "清晨", items: [track(1)], createdAt: "0" };
  const b = { id: "b", name: "夜晚", items: [track(2)], createdAt: "0" };
  let playlists = [a, b];
  h.reply(async command => command === "list_playlists" ? playlists : command === "delete_playlist" ? (playlists = [a]) : command === "create_playlist" ? (playlists = [a, { ...b, name: "新歌单" }]) : command === "list_favorites" || command === "list_unavailable_tracks" ? [] : command === "list_disabled_pages" ? {} : responses()(command));
  await h.store.actions.library.loadLibrary();
  const detail = h.doc.querySelector<HTMLElement>(".playlist-detail")!;
  const directory = h.doc.querySelector<HTMLElement>(".playlist-directory-surface")!;
  assert.equal(h.store.getState().settings.session.currentView, "home");
  await h.fire(h.doc.querySelectorAll(".sidebar-playlist")[1], "click");
  assert.equal(h.store.getState().settings.session.currentView, "playlists");
  assert.equal(h.store.getState().library.selectedPlaylistId, "b");
  assert.equal(detail.hidden, false); assert.equal(directory.hidden, true);
  assert.equal(h.doc.querySelector('.sidebar-playlist[aria-current="page"]')?.textContent, "夜晚1 首");
  await h.fire(h.doc.querySelector('[data-view="playlists"]')!, "click");
  assert.equal(detail.hidden, true); assert.equal(directory.hidden, false);
  await h.fire(h.doc.querySelector('.playlist-card[data-playlist-id="b"]')!, "click");
  assert.equal(detail.hidden, false); assert.equal(directory.hidden, true);
  h.store.actions.library.showDelete(); await h.store.actions.library.submitDelete();
  assert.equal(detail.hidden, true); assert.equal(directory.hidden, false);
  assert.equal(h.doc.querySelectorAll(".sidebar-playlist").length, 1);
  h.store.actions.library.showName("create"); await h.store.actions.library.submitName("新歌单");
  assert.equal(h.store.getState().library.selectedPlaylistId, "b");
  assert.equal(detail.hidden, false); assert.equal(directory.hidden, true);
});

test("delegated columns drag keyboard reset and restart keep all lists untouched", async () => {
  const { fixture } = await import("./tracks-fixture.ts");
  const { nextDomEventTurn } = await import("./event-turn.ts");
  const probe = { depth: 0, maxDepth: 0, calls: 0 };
  const h = await fixture({ playback: true, rootRenderProbe: probe });
  let saved = "", stop = () => {};
  try {
    await seed(h, "ranking", [track(1), track(2)]);
    const header = h.doc.getElementById("home-ranking-list-columns")!;
    const handle = (column: string) => header.querySelector<HTMLElement>(`[data-track-column="${column}"]`)!;
    assert.deepEqual(h.listeners.filter(l => l.target === header).map(l => l.type), ["pointerdown", "keydown"]);
    assert.equal(header.querySelector(".column-title")?.textContent, "标题");
    assert.equal(handle("title"), null);
    assert.equal(h.listeners.filter(l => l.target instanceof h.window.Element && l.target.matches(".column-resize")).length, 0);
    const captured = new Set<number>();
    Object.defineProperties(header, {
      setPointerCapture: { value: (id: number) => captured.add(id) },
      hasPointerCapture: { value: (id: number) => captured.has(id) },
      releasePointerCapture: { value: (id: number) => captured.delete(id) },
    });
    const pointer = async (target: EventTarget, type: string, x: number) => {
      await nextDomEventTurn();
      const event = new h.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x });
      Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true } });
      target.dispatchEvent(event); await h.microtasks();
    };
    let commits = 0; stop = h.store.subscribe(() => commits++);
    h.rowRenders.length = 0; h.regions.length = 0; const renders = probe.calls;
    await pointer(handle("plays"), "pointerdown", 400);
    assert.equal(captured.has(7), true);
    await pointer(h.window, "pointermove", 390);
    assert.equal(h.doc.documentElement.style.getPropertyValue("--track-plays-width"), "82px");
    assert.equal(h.window.localStorage.getItem("bilibili-music.track-columns"), null);
    await pointer(h.window, "pointerup", 390);
    assert.equal(captured.size, 0);
    await pointer(h.window, "pointermove", 100);
    assert.equal(h.doc.documentElement.style.getPropertyValue("--track-plays-width"), "82px");
    await nextDomEventTurn(); await h.fire(handle("plays"), "keydown", { key: "ArrowRight" });
    assert.equal(handle("plays").getAttribute("aria-valuenow"), "90");
    await pointer(handle("plays"), "pointerdown", 500);
    await pointer(h.window, "pointerup", 500);
    await pointer(handle("plays"), "pointerdown", 500);
    assert.equal(handle("plays").getAttribute("aria-valuenow"), "72");
    for (const [column, expected, defaultWidth] of [["plays", "82", "72"], ["duration", "66", "56"]] as const) {
      await pointer(handle(column), "pointerdown", 600);
      await pointer(h.window, "pointermove", 590);
      await pointer(h.window, "pointerup", 590);
      assert.equal(handle(column).getAttribute("aria-valuenow"), expected);
      await h.fire(handle(column), "keydown", { key: "ArrowRight" });
      assert.equal(handle(column).getAttribute("aria-valuenow"), String(Number(expected) + 8));
      await pointer(handle(column), "pointerdown", 700);
      await pointer(h.window, "pointerup", 700);
      await pointer(handle(column), "pointerdown", 700);
      assert.equal(handle(column).getAttribute("aria-valuenow"), defaultWidth);
    }
    await pointer(handle("plays"), "pointerdown", 400);
    await pointer(h.window, "pointermove", 390);
    await pointer(h.window, "pointerup", 390);
    for (const separator of h.doc.querySelectorAll('[data-track-column="plays"]')) assert.equal(separator.getAttribute("aria-valuenow"), "82");
    assert.equal(commits, 0); assert.equal(probe.calls, renders);
    assert.equal(h.rowRenders.length, 0); assert.equal(h.regions.length, 0);
    saved = h.window.localStorage.getItem("bilibili-music.track-columns")!;
    assert.deepEqual(JSON.parse(saved), { title: "auto", uploader: 132, pages: 64, added: 88, plays: 82, duration: 56 });
  } finally { stop(); h.dispose(); }
  const restored = await fixture({ playback: true, trackColumns: saved });
  try {
    assert.equal(restored.doc.documentElement.style.getPropertyValue("--track-plays-width"), "82px");
    assert.equal(restored.doc.querySelector('[data-track-column="plays"]')!.getAttribute("aria-valuenow"), "82");
  } finally { restored.dispose(); }
});

test("invalid column storage falls back without overwriting and cover opens the existing immersive page", async () => {
  const { fixture } = await import("./tracks-fixture.ts");
  const h = await fixture({ playback: true, trackColumns: '{"uploader":1}' });
  try {
    assert.equal(h.doc.documentElement.style.getPropertyValue("--track-uploader-width"), "132px");
    assert.equal(h.window.localStorage.getItem("bilibili-music.track-columns"), '{"uploader":1}');
    h.store.actions.playbackDisplay.setCurrentTrack({ ...track(1), hasCurrent: true });
    const cover = h.doc.getElementById("open-immersive-cover-button")!;
    assert.equal(cover.getAttribute("aria-label"), "打开沉浸页与歌词");
    assert.equal(cover.querySelector("#thumbnail"), h.doc.getElementById("thumbnail"));
    await h.fire(cover, "click"); h.raf();
    assert.equal(h.store.getState().playbackDisplay.presentation.immersiveOpen, true);
    await h.fire(h.doc.getElementById("close-immersive-button")!, "click");
    assert.equal(h.store.getState().playbackDisplay.presentation.immersiveOpen, false);
    assert.ok(h.doc.getElementById("open-immersive-button"));
  } finally { h.dispose(); }
});


test("cover artwork crossfades and presentation refreshes never redraw track rows", async () => {
  const { fixture } = await import("./tracks-fixture.ts");
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  const images: {onload:(()=>Promise<void>)|null;onerror:(()=>void)|null}[] = [];
  class Artwork { src=""; onload:(()=>Promise<void>)|null=null; onerror:(()=>void)|null=null; constructor(){images.push(this);} decode(){return Promise.resolve();} }
  Object.defineProperty(globalThis,"Image",{value:Artwork,configurable:true});
  const h = await fixture({playback:true,nativeWrites:true});
  try {
    Object.defineProperty(h.doc,"hidden",{value:false,configurable:true});
    let pixel = [220,30,80,255];
    Object.defineProperty(Object.getPrototypeOf(h.doc.createElement("canvas")),"getContext",{value:()=>({drawImage(){},putImageData(){},createImageData(w:number,h:number){return {data:new Uint8ClampedArray(w*h*4)};},getImageData(_x:number,_y:number,w:number,h:number){return {data:new Uint8ClampedArray(Array.from({length:w*h},()=>pixel).flat())};}}),configurable:true});
    Object.defineProperty(Object.getPrototypeOf(h.doc.createElement("canvas")),"toDataURL",{value:()=>"data:image/png;base64,AA=="});
    await seed(h, "ranking", [track(1), track(2)]);
    h.store.actions.settings.setTheme("dynamic",false);await h.microtasks();
    h.rowRenders.length=0;h.regions.length=0;
    for(const [index,color] of [[0,[220,30,80,255]],[1,[25,160,210,255]]] as const){
      pixel=[...color];
      h.window.dispatchEvent(new h.window.CustomEvent("bilibili-music-trackchange",{detail:{hasCurrent:true,thumbnailUrl:"synthetic-"+index}}));
      await images.at(-1)!.onload!();
      await new Promise(resolve=>setTimeout(resolve,32));
      assert.ok(h.doc.querySelector(".dynamic-background-layer.is-visible[style*='--dynamic-artwork']"));
      assert.equal(h.rowRenders.length,0);assert.equal(h.regions.length,0);
    }
    const current = h.doc.querySelector(".dynamic-background-layer.is-visible")!.getAttribute("style");
    h.window.dispatchEvent(new h.window.CustomEvent("bilibili-music-trackchange",{detail:{hasCurrent:false}}));
    assert.equal(h.doc.querySelector(".dynamic-background-layer.is-visible")!.getAttribute("style"),current);
  } finally { h.dispose();if(originalImage)Object.defineProperty(globalThis,"Image",originalImage);else Reflect.deleteProperty(globalThis,"Image"); }
});

test("换音质等元数据时清空再撤销，保留待定位的进度", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const song = track(1);
  Object.defineProperties(h.audio, {
    currentSrc: { get: () => h.audio.src },
    readyState: { get: () => h.audio.src.endsWith("/30280") ? 1 : 0 },
    load: { value: () => { h.media.currentTime = 0; h.media.duration = NaN; } },
  });
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return [];
    if (command !== "prepare_audio") return responses()(command);
    const audioId = args.quality === "64k" ? 30216 : 30280;
    return { ...song, audioId, audioUrl: `http://127.0.0.1/audio/${audioId}` };
  });
  h.core.playListItem("ranking", [song], 0); await h.microtasks();
  h.media.duration = 60; h.media.currentTime = 37;
  await h.fire(h.node("open-settings-button"), "click"); h.raf(); await h.microtasks();
  await selectValue(h, h.node<HTMLButtonElement>("audio-quality-select"), "64k");
  assert.equal(h.audio.readyState, 0);
  assert.equal(h.media.currentTime, 0);
  h.core.clearPlaybackQueue(); await h.microtasks();
  await h.fire(h.doc.querySelector("#playback-notice button")!, "click");
  assert.equal(h.core.getSessionSnapshot().pendingResume?.positionSeconds, 37);
  assert.equal(h.node<HTMLInputElement>("progress-slider").value, "37");
  assert.equal(h.node("duration").textContent, "1:00");
});

test("quality select persists immediately and switches the current track at its live position", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const items = [track(1), track(2)];
  let audioId: number | null = 30280, isFallback = false;
  const incoming = deferred();
  const response = (id: number | null, fallback = false) => ({ audioId: id, isFallback: fallback, audioUrl: `http://127.0.0.1/audio/quality-${id}`, title: "曲目", uploader: "作者", thumbnailUrl: "https://example.test/cover", durationSeconds: 60 });
  Object.defineProperties(h.audio, { currentSrc: { get: () => h.audio.src }, readyState: { get: () => 1 } });
  let deferFirstSwitch = true;
  h.reply(async (command, args) => {
    if (command === "cache_track_audio") return "busy";
    if (command !== "prepare_audio") return responses(items)(command);
    if (deferFirstSwitch && args.bvId === items[0].bvid && args.quality === "64k") {
      deferFirstSwitch = false;
      return incoming.promise;
    }
    return response(audioId, isFallback);
  });
  const select = h.node<HTMLButtonElement>("audio-quality-select");
  assert.equal(select.value, "highest");
  assert.equal(h.node("audio-quality-description").textContent, "按可用的最高音质");
  h.core.playListItem("ranking", items, 0); await h.microtasks();
  assert.equal(h.node("player-audio-quality").textContent, "高品质");
  assert.equal(h.node("player-audio-quality").getAttribute("aria-label"), "音质：高品质");
  const src = h.audio.src, count = h.calls.filter(call => call.command === "prepare_audio").length;
  const mediaOperations = () => h.platform.filter(item => ["load", "play", "pause"].includes(item.operation)).map(item => item.operation);
  const operationsBefore = mediaOperations().length;
  h.media.paused = false;
  h.media.currentTime = 18;
  await h.fire(h.node("open-settings-button"), "click"); h.raf(); await h.microtasks();
  const list = await openSelect(h, select);
  const options = [...list.querySelectorAll<HTMLElement>("[role=option]")];
  assert.deepEqual(options.map(option => option.textContent), ["自动", "Hi-Res 无损", "杜比", "高品质", "标准", "省流"]);
  assert.deepEqual(options.map(option => option.title), ["按可用的最高音质", "FLAC · 需大会员及视频支持", "E-AC-3 · 需大会员、视频和设备支持", "AAC · 码率随视频变化", "AAC · 中等码率", "AAC · 低码率"]);
  await selectKey(h, options[0], "Escape");
  await selectValue(h, select, "64k");
  assert.equal(h.node("audio-quality-description").textContent, "AAC · 低码率");
  assert.equal(h.window.localStorage.getItem("bilibili-music.audio-quality"), "64k");
  assert.equal(h.audio.src, src);
  const preparations = h.calls.filter(call => call.command === "prepare_audio");
  assert.equal(preparations.length, count + 1);
  assert.equal(preparations.at(-1)?.args.bvId, items[0].bvid);
  assert.equal(preparations.at(-1)?.args.quality, "64k");
  assert.equal("audioId" in preparations.at(-1)!.args, false);
  assert.equal(h.node("player-audio-quality").textContent, "高品质");
  assert.deepEqual(mediaOperations().slice(operationsBefore), []);
  h.media.currentTime = 29;
  incoming.resolve(response(30216)); await h.microtasks();
  assert.equal(h.audio.src, response(30216).audioUrl);
  assert.equal(h.media.currentTime, 29);
  assert.equal(h.node("player-audio-quality").textContent, "省流");
  assert.deepEqual(mediaOperations().slice(operationsBefore), ["load", "play"]);
  for (const currentTime of [31, 32]) {
    h.media.currentTime = currentTime;
    await nextDomEventTurn(); await h.fire(h.audio, "timeupdate");
  }
  const [cache, ...retries] = h.calls.filter(call => call.command === "cache_track_audio");
  assert.equal(cache?.args.bvid, items[0].bvid);
  assert.equal(cache?.args.audioId, 30216);
  assert.deepEqual(retries, []);
  audioId = 30232;
  h.core.playListItem("ranking", items, 1); await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "prepare_audio").at(-1)?.args.quality, "64k");
  assert.equal(h.node("player-audio-quality").textContent, "标准");
  let nextIndex = 0;
  for (const [id, fallback, label] of [[30216, false, "省流"], [null, true, "兼容"], [null, false, "音质"]] as const) {
    audioId = id; isFallback = fallback;
    h.core.playListItem("ranking", items, nextIndex); await h.microtasks();
    nextIndex = 1 - nextIndex;
    assert.equal(h.doc.getElementById("player-audio-quality")?.textContent ?? null, label);
    assert.equal(h.node("player-audio-quality").getAttribute("title"), fallback ? "通过兼容通道播放，音质以实际为准" : id ? "省流 · AAC" : "当前音质");
    if (fallback) {
      await h.fire(h.node("player-audio-quality"), "click");
      assert.equal(h.node("player-quality-menu").querySelectorAll('[role="menuitemradio"]').length, 4);
      assert.doesNotMatch(h.node("player-quality-menu").textContent!, /兼容/);
      await h.fire(h.node("player-audio-quality"), "click");
    }
  }
});

test("quality menu opens and closes with paired transient listeners and shares the settings action", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const button = h.node<HTMLButtonElement>("player-audio-quality");
  assert.equal(button.textContent, "音质"); assert.equal(button.disabled, true);
  assert.equal(h.store.getState().playbackDisplay.audioQualityMenu, false);
  h.reply(responses([track(1)])); h.core.playListItem("ranking", [track(1)], 0); await h.microtasks();
  assert.equal(button.disabled, false);
  const calls = h.calls.length, media = h.platform.filter(item => ["play", "pause", "load"].includes(item.operation)).length, source = h.audio.src;
  const before = h.listeners.length;
  const removed: { type: string; callback: EventListenerOrEventListenerObject | null }[] = [];
  const docRemove = h.doc.removeEventListener.bind(h.doc), winRemove = h.window.removeEventListener.bind(h.window);
  h.doc.removeEventListener = (type: string, callback: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => { removed.push({ type, callback }); docRemove(type, callback, options); };
  h.window.removeEventListener = (type: string, callback: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => { removed.push({ type, callback }); winRemove(type, callback, options); };
  await h.fire(button, "click");
  assert.equal(button.getAttribute("aria-haspopup"), "menu"); assert.equal(button.getAttribute("aria-expanded"), "true");
  const menu = h.node("player-quality-menu"); assert.equal(menu.getAttribute("role"), "menu");
  const options = [...menu.querySelectorAll<HTMLButtonElement>("[role='menuitemradio']")];
  assert.deepEqual(options.map(item => item.querySelector(".quality-menu-copy > span")?.textContent), ["自动", "高品质", "标准", "省流"]);
  assert.deepEqual(options.map(item => item.querySelector(".quality-menu-copy > small")?.textContent), ["按可用的最高音质", "AAC · 码率随视频变化", "AAC · 中等码率", "AAC · 低码率"]);
  assert.equal(options[0].getAttribute("aria-checked"), "true"); assert.equal(h.doc.activeElement, options[0]);
  assert.equal(menu.querySelector("p")?.textContent, "切换后立即生效");
  const transient = h.listeners.slice(before).filter(item => (item.target === h.doc || item.target === h.window) && !/^mouseo(ver|ut)$/.test(item.type)); // jsdom 的 :hover 监听常驻
  assert.ok(transient.length > 0);
  await h.fire(button, "click"); assert.equal(h.doc.getElementById("player-quality-menu"), null);
  for (const item of transient) assert.ok(removed.some(value => value.type === item.type && value.callback === item.callback));
  await h.fire(button, "click");
  await h.fire(h.doc.querySelector("[data-quality='132k']")!, "click");
  assert.equal(h.store.getState().settings.audioQuality, "132k");
  assert.equal(h.window.localStorage.getItem("bilibili-music.audio-quality"), "132k");
  assert.equal(h.node<HTMLButtonElement>("audio-quality-select").value, "132k");
  assert.equal(button.getAttribute("aria-expanded"), "false"); assert.equal(h.doc.activeElement, button);
  assert.equal(h.audio.src, source); assert.equal(h.calls.length, calls);
  assert.equal(h.platform.filter(item => ["play", "pause", "load"].includes(item.operation)).length, media);
  await h.fire(button, "click"); assert.equal(h.doc.querySelector("[data-quality='132k']")?.getAttribute("aria-checked"), "true");
  await h.advance(1); // 外部点击监听在打开后的下一轮才装上
  h.node("title").dispatchEvent(new h.window.MouseEvent("pointerdown", { bubbles: true })); await nextDomEventTurn();
  assert.equal(h.doc.getElementById("player-quality-menu"), null);
});

test("quality menu keyboard navigation selects with Enter and Space and Escape restores focus", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(responses([track(1)])); h.core.playListItem("ranking", [track(1)], 0); await h.microtasks();
  const button = h.node("player-audio-quality");
  const active = () => h.doc.activeElement as HTMLElement;
  const key = (value: string) => h.fire(active(), "keydown", { key: value });
  button.focus(); await key("ArrowDown"); assert.equal(active().dataset.quality, "highest");
  await key("ArrowDown"); assert.equal(active().dataset.quality, "192k");
  await key("Enter"); assert.equal(h.store.getState().settings.audioQuality, "192k"); assert.equal(active(), button);
  await key("ArrowUp"); assert.equal(active().dataset.quality, "192k");
  await key("End"); assert.equal(active().dataset.quality, "64k");
  await key("ArrowDown"); assert.equal(active().dataset.quality, "highest");
  await key("Home"); await key("ArrowUp"); assert.equal(active().dataset.quality, "64k");
  await key(" "); assert.equal(h.store.getState().settings.audioQuality, "64k"); assert.equal(active(), button);
  await h.fire(button, "click"); await key("Escape");
  assert.equal(button.getAttribute("aria-expanded"), "false"); assert.equal(active(), button);
  await h.fire(button, "click"); await key("Tab"); assert.equal(h.doc.getElementById("player-quality-menu"), null);
  await nextDomEventTurn();
});

test("late quality response cannot overwrite the current label or its cache identity", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const items = [track(1), track(2)].map(item => ({ ...item, thumbnailUrl: "https://example.test/cover" })), old = deferred();
  Object.defineProperty(h.audio, "currentSrc", { configurable: true, get: () => h.audio.src });
  h.reply(async (command, args) => command === "prepare_audio" ? args.bvId === items[0].bvid ? old.promise : { audioId: 30216, isFallback: false, audioUrl: "http://127.0.0.1/audio/new", title: "当前", uploader: "作者", thumbnailUrl: "https://example.test/cover", durationSeconds: 60 } : responses(items)(command));
  h.core.playListItem("ranking", items, 0); await h.microtasks();
  h.core.playListItem("ranking", items, 1); await h.microtasks();
  old.resolve({ audioId: 30280, isFallback: false, audioUrl: "http://127.0.0.1/audio/old", title: "迟到", uploader: "作者", thumbnailUrl: "", durationSeconds: 60 });
  await h.microtasks();
  assert.equal(h.node("player-audio-quality").textContent, "省流");
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30216);
  h.media.currentTime = 31;
  await nextDomEventTurn(); await h.fire(h.audio, "timeupdate");
  const cache = h.calls.find(call => call.command === "cache_track_audio");
  assert.ok(cache);
  assert.equal(cache.args.bvid, items[1].bvid);
  assert.equal(cache.args.audioId, 30216);
  assert.equal(cache.args.audioUrl, "http://127.0.0.1/audio/new");
});

test("choosing a quality reports the actual track in the playback bar and the preference in settings", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const items = [track(1), track(2)];
  const audioIds = { highest: 30280, hires: 30251, dolby: 30250, "192k": 30280, "132k": 30232, "64k": 30216 };
  Object.defineProperties(h.audio, { currentSrc: { get: () => h.audio.src }, readyState: { get: () => 1 } });
  h.reply(async (command, args) => {
    if (command !== "prepare_audio") return responses(items)(command);
    const id = audioIds[(args.quality ?? "highest") as CommandContract.AudioQuality];
    return { ...items[0], audioId: id, isFallback: false, audioUrl: `http://127.0.0.1/audio/${id}` };
  });
  const button = h.node("player-audio-quality");
  h.core.playListItem("ranking", items, 0); await h.microtasks();
  for (const [value, name] of [["192k", "高品质"], ["132k", "标准"], ["64k", "省流"], ["highest", "高品质"]]) {
    await h.fire(button, "click");
    await h.fire(h.doc.querySelector(`[data-quality="${value}"]`)!, "click");
    assert.equal(h.node<HTMLButtonElement>("audio-quality-select").value, value);
    assert.equal(button.textContent, name);
    assert.equal(button.getAttribute("aria-label"), `音质：${name}`);
  }
});

test("next wins over a late manual quality result without cancelling the next request", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const items = [track(1), track(2)].map(item => ({ ...item, thumbnailUrl: "https://example.test/cover" }));
  const incoming = deferred();
  const info = (source: string, audioId: number) => ({ audioUrl: `http://127.0.0.1/audio/${source}`, audioId, isFallback: false, title: "曲目", uploader: "作者", thumbnailUrl: items[0].thumbnailUrl, durationSeconds: 60 });
  Object.defineProperties(h.audio, { currentSrc: { get: () => h.audio.src }, readyState: { get: () => 1 } });
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return [{ cid: 11, page: 1, part: "P1", durationSeconds: 60 }];
    if (command !== "prepare_audio") return responses(items)(command);
    if (args.bvId === items[1].bvid) return info("second", 30216);
    return args.quality === "132k" ? incoming.promise : info("first", 30280);
  });
  h.core.playListItem("ranking", items, 0); await h.microtasks();
  await h.fire(h.node("player-audio-quality"), "click");
  await h.fire(h.doc.querySelector("[data-quality='132k']")!, "click");
  assert.equal(h.calls.filter(call => call.command === "prepare_audio").at(-1)?.args.quality, "132k");
  assert.equal(h.audio.src, info("first", 30280).audioUrl);
  await h.fire(h.node("next-button"), "click");
  assert.equal(h.audio.src, info("second", 30216).audioUrl);
  incoming.resolve(info("superseded", 30232)); await h.microtasks();
  assert.equal(h.audio.src, info("second", 30216).audioUrl);
  assert.equal(h.node("player-audio-quality").textContent, "省流");
  assert.equal(h.calls.some(call => call.command === "cancel_prepare_audio"), false);
  h.media.currentTime = 31;
  await nextDomEventTurn(); await h.fire(h.audio, "timeupdate");
  const cache = h.calls.find(call => call.command === "cache_track_audio");
  assert.ok(cache);
  assert.equal(cache.args.bvid, items[1].bvid);
  assert.equal(cache.args.audioId, 30216);
  assert.equal(cache.args.audioUrl, info("second", 30216).audioUrl);
});

for (const code of [2, 3]) for (const action of ["先播放再暂停", "只暂停", "没有操作"]) {
  test(`R03 换源等元数据期间${action}，按最后的意图恢复（错误 ${code}）`, async t => {
    const h = await playbackFixture(); t.after(h.dispose);
    const item = track(1);
    let ready = 1, error: { code: number } | null = null, urls = 0;
    Object.defineProperties(h.audio, {
      currentSrc: { get: () => h.audio.src },
      readyState: { get: () => ready },
      error: { get: () => error },
      load: { value: () => {
        error = null;
        if (urls !== 2) return;
        ready = 0; h.media.currentTime = 0;
        if (action !== "只暂停") { h.media.paused = true; h.dispatch(h.audio, "pause"); }
        h.dispatch(h.audio, "emptied");
      } },
      play: { value: async () => { h.media.paused = false; h.dispatch(h.audio, "play"); } },
      pause: { value: () => { if (!h.media.paused) { h.media.paused = true; h.dispatch(h.audio, "pause"); } } },
    });
    h.reply(async command => command === "prepare_audio"
      ? { ...item, audioUrl: `http://127.0.0.1/audio/${++urls}`, audioId: code === 3 && urls === 1 ? 30251 : 30280 }
      : responses([item])(command));
    h.core.playListItem("ranking", [item], 0); await h.microtasks();
    await h.fire(h.audio, "playing");
    h.media.duration = 300; h.media.currentTime = 122;
    error = { code };
    await h.fire(h.audio, "error"); await h.microtasks();
    assert.equal(ready, 0);
    const button = h.node("play-pause-button");
    if (action === "先播放再暂停") await h.fire(button, "click");
    if (action !== "没有操作") {
      assert.equal(button.getAttribute("aria-label"), "暂停");
      await h.fire(button, "click");
    }
    ready = 1;
    await h.fire(h.audio, "loadedmetadata"); await h.microtasks();
    assert.equal(h.media.currentTime, 122);
    assert.equal(h.media.paused, action !== "没有操作");
  });
}

test("a quality change waits for a drag and applies the last seek and pause during metadata loading", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const item = track(1), incoming = deferred();
  const oldUrl = "http://127.0.0.1/audio/old-quality", newUrl = "http://127.0.0.1/audio/new-quality";
  let ready = 1;
  Object.defineProperties(h.audio, {
    currentSrc: { get: () => ready ? h.audio.src : "" },
    readyState: { get: () => ready },
  });
  const load = h.audio.load.bind(h.audio);
  Object.defineProperty(h.audio, "load", { value: () => {
    load();
    if (h.audio.src === newUrl) {
      ready = 0;
      h.media.paused = true; h.media.currentTime = 0; h.media.duration = NaN;
      h.dispatch(h.audio, "pause");
      h.dispatch(h.audio, "emptied");
    }
  } });
  const info = (audioUrl: string, audioId: number) => ({ audioUrl, audioId, isFallback: false, title: "曲目", uploader: "作者", thumbnailUrl: "", durationSeconds: 60 });
  h.reply(async (command, args) => command === "prepare_audio" ? args.quality === "64k" ? incoming.promise : info(oldUrl, 30280) : responses([item])(command));
  h.core.playListItem("ranking", [item], 0); await h.microtasks();
  h.media.paused = false;
  const playCalls = () => h.platform.filter(item => item.operation === "play").length;
  const before = playCalls();
  await h.fire(h.node("player-audio-quality"), "click");
  await h.fire(h.doc.querySelector("[data-quality='64k']")!, "click");
  const slider = h.node<HTMLInputElement>("progress-slider");
  await nextDomEventTurn(); await h.fire(slider, "pointerdown");
  slider.value = "24"; await h.fire(slider, "input");
  incoming.resolve(info(newUrl, 30216)); await h.microtasks();
  assert.equal(h.audio.src, oldUrl);
  await nextDomEventTurn(); await h.fire(slider, "pointerup");
  assert.equal(h.audio.src, newUrl);
  assert.equal(h.media.currentTime, 0);
  assert.equal(slider.value, "24");
  const saved = h.calls.filter(call => call.command === "save_playback_state").at(-1)?.args.state as CommandContract.PlaybackState;
  assert.equal(saved.positionSeconds, 0, "换音质保留会话里的拖动位置，不写入重启快照");
  assert.equal(h.node("play-pause-button").getAttribute("aria-label"), "暂停");

  await h.fire(h.node("play-pause-button"), "click");
  assert.equal(h.node("play-pause-button").getAttribute("aria-label"), "播放");
  await nextDomEventTurn(); await h.fire(slider, "pointerdown");
  slider.value = "28"; await h.fire(slider, "input");
  await nextDomEventTurn(); await h.fire(slider, "pointerup");
  ready = 1; h.media.duration = 100;
  await h.fire(h.audio, "loadedmetadata");
  assert.equal(h.media.currentTime, 28);
  assert.equal(h.media.paused, true);
  assert.equal(playCalls(), before);
});
