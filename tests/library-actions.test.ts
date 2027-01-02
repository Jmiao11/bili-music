import { expectVideo } from "./helpers/library-entry.ts";
import assert from "node:assert/strict";
import { libraryEntryMatch, libraryFilterTerms, libraryTitleParts, matchesLibraryTerms } from "../ui/features/library/library-entry.ts";

test("library filtering normalizes width and case and requires all words across local fields", () => {
  const terms = libraryFilterTerms("  ＰＩＡＮＯ \t 夜曲   ");
  assert.deepEqual(terms, ["piano", "夜曲"]);
  assert.equal(matchesLibraryTerms(terms, "夜曲", "Piano Studio"), true);
  assert.equal(matchesLibraryTerms(terms, "夜曲", "Studio", "Ｐｉａｎｏ"), true);
  assert.equal(matchesLibraryTerms(terms, "夜曲", "Studio"), false);
  assert.deepEqual(libraryFilterTerms("　 ̇  "), ["̇"]);
  assert.deepEqual(libraryFilterTerms("　 \t  "), []);
});

test("library title highlights preserve source text through combining marks and NFKC expansion", () => {
  assert.deepEqual(libraryTitleParts("前 聽Ａﬀe\u0301 夜曲", libraryFilterTerms("affé 夜曲")), [
    { text: "前 聽", match: false }, { text: "Ａﬀé", match: true }, { text: " ", match: false }, { text: "夜曲", match: true },
  ]);
  assert.deepEqual(libraryTitleParts("abcabc", ["abc", "bc"]), [{ text: "abcabc", match: true }]);
  assert.equal(libraryTitleParts("夜曲", ["作者"]), undefined);
});

test("collections match their own title or count locally matching member titles", () => {
  const collection = { kind: "collection" as const, title: "钢琴合集", snapshot: { items: [{ title: "夜曲 1" }, { title: "夜曲 2" }, { title: "海风" }] } };
  assert.equal(libraryEntryMatch(collection, ["钢琴"], ""), 0);
  assert.equal(libraryEntryMatch(collection, ["夜曲"], "私人收藏"), 2);
  assert.equal(libraryEntryMatch(collection, ["夜曲", "2"], ""), 1);
  assert.equal(libraryEntryMatch(collection, ["私人"], "私人收藏"), -1);
  assert.equal(libraryEntryMatch(collection, ["夜曲"]), -1);
});
import { test } from "node:test";
import { createApplicationStore } from "../ui/store/app-state.ts";
import type { HomeAdapter } from "../ui/store/app-state.ts";
import { isLibraryDragClickSuppressed } from "../ui/features/library/library-state.ts";
import type { LibrarySnapshot } from "../ui/features/library/library-state.ts";

const track = (n: number) => ({ bvid: "BV" + String(n).padStart(10, "0"), title: "曲目" + n, uploader: "作者", thumbnailUrl: "", durationSeconds: 60, addedAt: 1 });
const playlist = (id: string, items = [track(1)]) => ({ id, name: id, items, createdAt: 1, updatedAt: 1 });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture() {
  const calls: { command: string; args: unknown }[] = [], reports: unknown[][] = [];
  let reply: (command: string, args: unknown) => Promise<unknown> = async command => command === "list_favorites" ? [track(1)] : command === "list_playlists" ? [playlist("a"), playlist("b")] : command === "list_disabled_pages" ? {} : [];
  const adapter: HomeAdapter = { invoke: ((command: string, args: unknown) => { calls.push({ command, args }); return reply(command, args); }) as HomeAdapter["invoke"], setTimeout: () => 0, clearTimeout() {}, report(...args) { reports.push(args); } };
  const store = createApplicationStore(adapter, { freeze: true, onSubscriberError: error => reports.push([error]) });
  return { store, actions: store.actions.library, read: () => store.getState().library, calls, reports, reply(next: typeof reply) { reply = next; } };
}

test("library actions load without DOM in one immutable phase and isolate other domains", async () => {
  assert.equal("document" in globalThis, false); assert.equal("window" in globalThis, false);
  const h = fixture(), before = h.store.getState(), phases: LibrarySnapshot[] = [];
  h.store.subscribe(state => phases.push(state.library)); h.store.subscribe(() => { throw Error("subscriber"); });
  await h.actions.loadLibrary(() => {});
  assert.equal(phases.length, 1); assert.equal(h.reports.length, 1);
  assert.equal(before.library.favorites.length, 0); assert.equal(h.read().favoriteBvids.has(track(1).bvid.toLowerCase()), true);
  assert.equal(h.read().selectedPlaylistId, "a"); assert.equal(h.store.getState().home, before.home); assert.equal(h.store.getState().search, before.search);
  assert.throws(() => (h.read().favoriteBvids as Set<string>).add("bad"), TypeError);
  assert.throws(() => (expectVideo(h.read().favorites[0]) as { title: string }).title = "bad", TypeError);
});

test("library actions never persist empty fallback after read errors", async () => {
  const h = fixture(); h.reply(async command => { if (command === "list_favorites") throw Error("坏文件"); return command === "list_disabled_pages" ? {} : []; });
  await h.actions.loadLibrary(() => {});
  assert.match(h.read().loadError, /坏文件/); assert.equal(h.read().favorites.length, 0);
  assert.deepEqual(h.calls.map(c => c.command), ["list_favorites", "list_playlists", "list_unavailable_tracks", "list_disabled_pages"]);
  h.reply(async () => { throw Error("拒绝写入"); }); await h.actions.toggleFavorite(track(1));
  assert.match(h.read().view.playbackStatus!, /拒绝写入/); assert.match(h.read().loadError, /坏文件/);
});

test("library actions copy unavailable maps and repair selected playlist outside rendering", async () => {
  const h = fixture(); await h.actions.loadLibrary(() => {}); const before = h.read();
  h.actions.markUnavailable("BV0000000001", "失效"); const marked = h.read();
  assert.equal(before.unavailableBvids.size, 0); assert.equal(marked.unavailableBvids.get("bv0000000001"), "失效");
  assert.equal(marked.favorites, before.favorites); assert.equal(h.actions.clearUnavailable("BV0000000001"), true);
  assert.equal(marked.unavailableBvids.size, 1); assert.equal(h.read().unavailableBvids.size, 0); assert.equal(h.actions.clearUnavailable("missing"), false);
  h.actions.choosePlaylist("b"); h.actions.showDelete(); h.reply(async () => [playlist("a")]); await h.actions.submitDelete();
  assert.equal(h.read().selectedPlaylistId, "a"); assert.equal(h.read().session.open, false); assert.equal(h.read().session.busy, false);
});

test("library name validation create rename add and duplicate actions preserve command contracts", async () => {
  const h = fixture(); await h.actions.loadLibrary(() => {}); h.calls.length = 0;
  h.actions.showName("create"); await h.actions.submitName("  "); await h.actions.submitName(" A ");
  assert.equal(h.calls.length, 0); assert.match(h.read().session.status, /同名/);
  h.reply(async command => [playlist("a"), { ...playlist("new", command === "create_playlist" ? [] : [track(1)]), name: "新建" }]);
  h.actions.showName("create", null, track(1)); await h.actions.submitName(" 新建 ");
  assert.deepEqual(h.calls.map(c => c.command), ["create_playlist", "add_to_playlist"]); assert.deepEqual(h.calls[0].args, { name: "新建" });
  assert.equal(h.read().selectedPlaylistId, "new"); assert.match(h.read().view.playbackStatus!, /已加入歌单/);
  h.actions.showChoose(track(1)); h.calls.length = 0; await h.actions.submitChoose("new");
  assert.equal(h.calls.length, 0); assert.match(h.read().session.status, /无需重复/);
  h.actions.showName("rename", h.read().playlists[0]); h.reply(async () => { throw Error("保存失败"); }); await h.actions.submitName("改名");
  assert.equal(h.read().session.open, true); assert.equal(h.read().session.busy, false); assert.match(h.read().session.status, /保存失败/);
  assert.deepEqual(h.calls[0].args, { id: "a", name: "改名" });
});

test("library favorite actions retain previous snapshots and failures do not change data", async () => {
  const h = fixture(); await h.actions.loadLibrary(() => {}); const before = h.read();
  h.reply(async () => ({ favorited: false, items: [] })); const result = await h.actions.toggleFavorite(track(1));
  assert.equal(result?.favorited, false); assert.equal(before.favorites.length, 1); assert.equal(h.read().favorites.length, 0);
  const current = h.read(); h.reply(async () => { throw Error("失败"); }); await h.actions.toggleFavorite(track(2));
  assert.equal(h.read().favorites, current.favorites); assert.equal(h.read().favoriteBvids, current.favoriteBvids);
});

test("library modal import versions discard closed and reopened responses and duplicate submissions", async () => {
  const h = fixture(), pending = deferred<unknown>(); h.reply(() => pending.promise); h.actions.showImport();
  const old = h.actions.submitImport("fixture", ""); await h.actions.submitImport("fixture", ""); assert.equal(h.calls.length, 1);
  h.actions.closeModal(); h.actions.showImport(); const reopened = h.read();
  pending.resolve({ title: "旧", total: 1, items: [track(1)], hasMore: false, skipped: 0, duplicates: 0, scanned: 1 }); await old;
  assert.equal(h.read(), reopened); assert.equal(h.read().session.data.found, null);
});

test("library import page failure never saves partial tracks and permits retry", async () => {
  const h = fixture(); h.actions.showImport();
  type Args = { page?: number; tracks?: { bvid: string }[] };
  const page = (items: unknown[], hasMore: boolean) => ({ title: "导入", total: 2, items, hasMore, skipped: 0, duplicates: 0, scanned: 1 });
  h.reply(async (_command, args) => { if ((args as Args).page === 2) throw Error("第二页失败"); return page([track(1)], true); });
  await h.actions.submitImport("fixture", "");
  assert.equal(h.calls.some(c => c.command === "create_imported_playlist"), false); assert.equal(h.read().session.busy, false); assert.match(h.read().session.status, /未创建歌单/); assert.equal(h.read().session.data.found, null); assert.equal(h.read().session.data.linkDisabled, true);
  h.reply(async (command, args) => command === "create_imported_playlist" ? { id: "p9", name: "名字", items: (args as Args).tracks } : (args as Args).page === 2 ? page([track(2)], false) : page([track(1)], true));
  h.calls.length = 0; await h.actions.submitImport("fixture", "");
  assert.deepEqual(h.calls.map(call => (call.args as Args).page), [2], "重试从没读到的那页继续");
  assert.deepEqual(h.read().session.data.found?.tracks.map(item => item.bvid), [track(1).bvid, track(2).bvid]);
  const reads = h.calls.length;
  await h.actions.submitImport("fixture", "名字", []); assert.match(h.read().session.status, /至少选一首/); assert.equal(h.calls.length, reads);
  await h.actions.submitImport("fixture", "名字", [track(2).bvid]);
  assert.equal(h.calls.length, reads + 1, "确认时只保存，不再读取");
  assert.deepEqual((h.calls.at(-1)!.args as Args).tracks!.map(item => item.bvid), [track(2).bvid]);
});

test("library reorder actions preserve old order on failure and publish success after persistence", async () => {
  for (const kind of ["favorites", "items", "playlists"] as const) {
    const h = fixture(); await h.actions.loadLibrary(() => {}); const before = h.read(); h.reply(async () => { throw Error("保存失败"); });
    const reorder = () => kind === "favorites" ? h.actions.reorderFavorites(0, 1) : kind === "items" ? h.actions.reorderPlaylistItems("a", 0, 1) : h.actions.reorderPlaylists(0, 1);
    await assert.rejects(reorder(), /保存失败/); assert.equal(h.read(), before);
    h.reply(async () => kind === "favorites" ? [track(2), track(1)] : [playlist("b"), playlist("a")]); await reorder();
    assert.equal(expectVideo(before.favorites[0]).bvid, track(1).bvid); assert.equal(h.read().selectedPlaylistId, "a");
    assert.deepEqual(h.calls.at(-1)?.args, kind === "items" ? { id: "a", fromIndex: 0, toIndex: 1 } : { fromIndex: 0, toIndex: 1 });
  }
});

for (const kind of ["favorites", "playlistItems", "playlists"] as const) {
  for (const outcome of ["success", "failure"] as const) test(`library ${kind} drag actions ${outcome} isolate DOM and preserve save guards and 400ms deadline`, async () => {
    const h = fixture(); await h.actions.loadLibrary(() => {}); const before = h.read();
    assert.equal(h.actions.startDrag(kind, 0, kind === "playlistItems" ? "a" : undefined), true);
    const dragging = h.read(); assert.equal(isLibraryDragClickSuppressed(dragging, kind, 1000), true);
    assert.deepEqual(Object.keys(dragging.drags[kind].drag!), kind === "playlistItems" ? ["index", "playlistId"] : ["index"]);
    assert.equal(before.drags[kind].drag, null); h.actions.finishDrag(kind, 1000);
    assert.equal(isLibraryDragClickSuppressed(h.read(), kind, 1399), true); assert.equal(isLibraryDragClickSuppressed(h.read(), kind, 1400), false);
    assert.equal(h.actions.beginDragSave(kind), true); assert.equal(h.actions.beginDragSave(kind), false); assert.equal(h.actions.startDrag(kind, 1), false);
    const gate = deferred<unknown>(); h.reply(() => gate.promise);
    const pending = kind === "favorites" ? h.actions.reorderFavorites(0, 1) : kind === "playlistItems" ? h.actions.reorderPlaylistItems("a", 0, 1) : h.actions.reorderPlaylists(0, 1);
    assert.equal(h.read().drags[kind].saving, true); assert.equal(h.read().favorites, before.favorites); assert.equal(h.read().playlists, before.playlists);
    if (outcome === "success") { gate.resolve(kind === "favorites" ? [track(2), track(1)] : [playlist("b"), playlist("a")]); await pending; }
    else { gate.reject(Error("保存失败")); await assert.rejects(pending, /保存失败/); assert.equal(h.read().favorites, before.favorites); assert.equal(h.read().playlists, before.playlists); }
    assert.equal(h.read().drags[kind].saving, false); assert.equal(h.read().selectedPlaylistId, "a"); assert.equal(h.read().drags[kind].suppressClickUntil, 1400);
    assert.equal(h.read().drags[kind === "favorites" ? "playlists" : "favorites"], before.drags[kind === "favorites" ? "playlists" : "favorites"]);
    const finished = h.read(); h.actions.finishDragSave(kind); assert.equal(h.read(), finished);
  });
}

test("library modal actions publish complete CRUD preview and failure phases", async () => {
  const h = fixture(); await h.actions.loadLibrary(() => {}); const phases: LibrarySnapshot[] = [];
  h.store.subscribe(state => phases.push(state.library)); h.actions.showName("create"); phases.length = 0;
  h.reply(async () => [playlist("a"), { ...playlist("new"), name: "新歌单" }]); await h.actions.submitName("新歌单");
  assert.equal(phases.length, 2); assert.equal(phases[0].session.busy, true); assert.equal(phases[1].session.busy, false); assert.equal(phases[1].session.open, false);
  h.actions.showName("rename", h.read().playlists[0]); phases.length = 0;
  h.reply(async () => { throw Error("失败"); }); await h.actions.submitName("改名");
  assert.equal(phases.length, 2); assert.equal(phases[1].session.busy, false); assert.match(phases[1].session.status, /失败/);
  h.actions.showImport(); phases.length = 0;
  h.reply(async () => ({ title: "导入", total: 1, items: [track(1)], hasMore: false, skipped: 0, duplicates: 0, scanned: 1 })); await h.actions.submitImport("fixture", "");
  assert.equal(phases.length, 2); assert.equal(phases[0].session.busy, true); assert.match(phases[0].session.status, /正在读取/);
  assert.equal(phases[1].session.busy, false); assert.equal(phases[1].session.data.nameVisible, true);
});

for (const kind of ["删除", "批量加入", "清理"] as const) test(kind + "的迟到结果不改写新开的歌单弹窗", async () => {
  const h = fixture(); await h.actions.loadLibrary();
  h.actions.choosePlaylist("a");
  if (kind === "删除") h.actions.showDelete();
  else if (kind === "批量加入") h.actions.showBatchChoose([2, 3].map(i => ({ kind: "video", track: { ...track(i), addedAt: "1" } })));
  else await h.actions.showPurge();
  const gate = deferred<unknown>();
  h.reply(() => gate.promise);
  const pending = kind === "删除" ? h.actions.submitDelete() : kind === "清理" ? h.actions.submitPurge() : h.actions.submitChoose("a");
  h.actions.closeModal();
  h.actions.choosePlaylist("b");
  h.actions.showName("rename", h.read().playlists[1]);
  h.actions.setModalName("新草稿");
  const current = h.read().session;
  if (kind === "删除") gate.resolve([playlist("c"), playlist("b")]);
  else if (kind === "清理") { h.reply(async c => c === "list_playlists" ? [playlist("b")] : []); gate.resolve({ clearedMarks: 1 }); }
  else gate.reject(Error("失败"));
  await pending;
  assert.equal(h.read().session, current);
  assert.equal(h.read().selectedPlaylistId, "b");
  assert.equal(h.read().view.playlistDetail, true);
  if (kind === "删除") assert.deepEqual(h.read().playlists.map(p => p.id), ["c", "b"]);
});

for (const target of ["另一页", "新弹窗"]) test("读取清理清单时打开" + target + "不会被覆盖", async () => {
  const h = fixture(), gate = deferred<unknown>();
  h.store.actions.settings.openCategory("data");
  h.reply(() => gate.promise);
  const pending = h.actions.showPurge();
  if (target === "另一页") h.store.actions.settings.navigate("home");
  else h.actions.showName("create");
  const current = h.read().session;
  gate.resolve([]); await pending;
  assert.equal(h.read().session, current);
  assert.equal(h.read().view.purgeBusy, false);
});

test("library purge read failure never writes and explicit success reloads through immutable phases", async () => {
  const h = fixture(); await h.actions.loadLibrary(() => {}); const before = h.read(); h.calls.length = 0;
  h.reply(async () => { throw Error("读取失败"); }); await h.actions.showPurge();
  assert.deepEqual(h.calls.map(c => c.command), ["list_unavailable_tracks"]); assert.equal(h.read().favorites, before.favorites);
  assert.equal(h.read().session.open, false); assert.equal(h.read().view.purgeBusy, false); assert.match(h.read().view.purgeStatus!.text, /读取失败/);
  h.reply(async command => command === "purge_unavailable_tracks" ? { clearedMarks: 1 } : command === "list_disabled_pages" ? {} : []);
  await h.actions.showPurge(); assert.equal(h.read().session.kind, "purge"); assert.equal(h.read().session.open, true);
  h.calls.length = 0; await h.actions.submitPurge(() => {});
  assert.equal(h.calls.filter(c => c.command === "purge_unavailable_tracks").length, 1); assert.equal(h.calls.length, 5);
  assert.equal(h.read().session.open, false); assert.equal(h.read().session.busy, false); assert.equal(h.read().loadError, ""); assert.match(h.read().view.purgeStatus!.text, /已清理 1 首/);
});

test("重读歌单失败保留已加载的收藏和歌单", async () => {
  const h = fixture();
  await h.actions.loadLibrary();
  const before = h.read();
  h.reply(async command => {
    if (command === "list_playlists") throw Error("读取失败");
    return command === "list_favorites" ? [track(1)] : [];
  });
  await h.actions.loadLibrary();
  assert.match(h.read().loadError, /读取失败/);
  assert.equal(h.read().favorites.length, before.favorites.length);
  assert.equal(h.read().playlists.length, before.playlists.length);
});

test("较早的资料库读取不能撤销刚完成的喜欢", async () => {
  const h = fixture(), pending = deferred<unknown>();
  await h.actions.loadLibrary();
  h.reply(async command => {
    if (command === "list_playlists") return pending.promise;
    if (command === "list_favorites") return [track(1)];
    if (command === "toggle_favorite") return { favorited: true, items: [track(2), track(1)] };
    return command === "list_disabled_pages" ? {} : [];
  });
  const loading = h.actions.loadLibrary();
  await h.actions.toggleFavorite(track(2));
  assert.ok(h.read().favoriteBvids.has(track(2).bvid.toLowerCase()));
  pending.resolve([playlist("a"), playlist("b")]);
  await loading;
  assert.ok(h.read().favoriteBvids.has(track(2).bvid.toLowerCase()));
});

test("旧的改名成功后不关闭新建歌单弹窗", async () => {
  const h = fixture(), pending = deferred<unknown>();
  await h.actions.loadLibrary();
  h.reply(() => pending.promise);
  h.actions.showName("rename", h.read().playlists[0]);
  const saving = h.actions.submitName("改后");
  h.actions.closeModal();
  h.actions.showName("create");
  h.actions.setModalName("第二份草稿");
  pending.resolve([{ ...playlist("a"), name: "改后" }, playlist("b")]);
  await saving;
  assert.equal(h.read().playlists[0].name, "改后");
  assert.equal(h.read().session.open, true);
  assert.equal(h.read().session.data.name, "第二份草稿");
});

test("云同步带来其他歌单后，新建并加入仍写入本次创建的歌单", async () => {
  const h = fixture();
  await h.actions.loadLibrary();
  h.actions.showName("create", null, track(2));
  const updated = [playlist("a"), playlist("b"), playlist("cloud", []), playlist("new", [])];
  h.reply(async () => updated);
  await h.actions.submitName("new");
  assert.deepEqual(h.calls.find(c => c.command === "add_to_playlist")?.args, {
    id: "new", track: track(2),
  });
});

test("新建并加入只选新增的同名歌单中创建时间最新的一个", async () => {
  const h = fixture();
  await h.actions.loadLibrary();
  const { addedAt: _, ...song } = track(2);
  h.actions.showChoose(song);
  h.reply(async () => [
    { ...playlist("a", []), name: "新建", createdAt: "1760000000000" },
    { ...playlist("cloud", []), name: "新建", createdAt: "1700000000000" },
    { ...playlist("new", []), name: "新建", createdAt: "1710000000000" },
  ]);
  await h.actions.createAndAdd(" 新建 ");
  assert.deepEqual(h.calls.at(-1), { command: "add_to_playlist", args: { id: "new", track: song } });
});
