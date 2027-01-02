import { rowDragHandlers } from "../../shared/controller-runtime.ts";
import { installModalBindings } from "../../app/root-modals.ts";
import { readLibraryFilter, refreshRootLists, setRootPlaylistList } from "../tracks/root-lists.ts";
import { isTouch } from "../../platform/viewport.ts";
import { accountMid } from "../account/account-state.ts";
import { linkPaused, isLibraryDragClickSuppressed } from "./library-state.ts";
import type { BatchLibraryItem, BatchRemoveItem, LibrarySnapshot } from "./library-state.ts";
import { favoritesList, playlistTracks, playlistsList } from "../../platform/main-window-refs.ts";
import type { LibraryDragHandlers, LibraryDragVisual, PageSelection, PlaylistRowModel } from "../tracks/track-list-model.ts";
import { activeLibraryIndex, renderLibraryTrackRows } from "../tracks/track-list-ui.ts";
import { getApplicationStore } from "../home/home.ts";
import { renderLibrarySnapshot } from "./library-view.ts";
import type { LibraryBindings } from "./library-view.ts";
import { currentPlayableTrack, playListItem } from "../playback/playback-core.ts";
import { getPlaybackMessagesActions, setPlaybackStatus } from "../playback/playback-messages.ts";
import { offerUndo } from "../playback/playback-notice.ts";
import { libraryQueueEntries } from "../playback/playback-queue-state.ts";
import type { DeepReadonly } from "../../store/state-store.ts";
import { librarySummary, matchesLibraryTerms, removedEntries } from "./library-entry.ts";
import { displaySongTitle, songTitle } from "../../shared/track-utils.ts";
import { linkedTime } from "../../shared/timestamp.ts";

let libraryMounted = false;
type DragKind = keyof LibrarySnapshot["drags"];
let libraryDragVisuals: Map<DragKind, LibraryDragVisual> | null = null;
let libraryRowsVersion: number | null = null;
let favoritesUnavailable: LibrarySnapshot["unavailableBvids"] | null = null;
let playlistsUnavailable: LibrarySnapshot["unavailableBvids"] | null = null;
let playlistCards: PlaylistRowModel[] = [];
let playlistPlaybackInputs: readonly unknown[] | null = null;
let playlistCardInputs: readonly unknown[] | null = null;
let emptyLibraryTracks: LibrarySnapshot["favorites"] | null = null;

function setLibraryDragVisual(kind: DragKind, fields: Partial<LibraryDragVisual>): void {
  const before = libraryDragVisuals?.get(kind) ?? { sourceKey: null, targetKey: null, direction: null, touched: new Set<string>() };
  const touched = new Set(before.touched);
  if (fields.sourceKey) touched.add(fields.sourceKey);
  if (fields.targetKey) touched.add(fields.targetKey);
  libraryDragVisuals = new Map(libraryDragVisuals); libraryDragVisuals.set(kind, { ...before, ...fields, touched });
}
function finishLibraryDrag(kind: DragKind, save = false): void {
  if (libraryDragVisuals?.has(kind)) setLibraryDragVisual(kind, { sourceKey: null, targetKey: null, direction: null });
  getLibraryActions().finishDrag(kind, performance.now(), save);
}
function cancelLibraryFilterDrag(): void {
  const { drags } = getLibrarySnapshot();
  for (const kind of ["favorites", "playlistItems", "playlists"] as const) {
    if (drags[kind].drag) finishLibraryDrag(kind);
  }
}
function playPlaylistEntry(playlist: LibrarySnapshot["playlists"][number], index: number, selection?: PageSelection): void {
  if (isLibraryDragClickSuppressed(getLibrarySnapshot(), "playlistItems", performance.now())) return;
  playListItem("playlist", libraryQueueEntries(playlist.items), index, { playlistId: playlist.id, ...(selection ?? {}) });
}
function libraryDragHandlers(kind: DragKind, playlistId = ""): LibraryDragHandlers {
  return rowDragHandlers({
    horizontal: kind === "playlists",
    suppressed: () => isLibraryDragClickSuppressed(getLibrarySnapshot(), kind, performance.now()),
    blocked: () => {
      const state = getApplicationStore().getState();
      const { scope, terms } = readLibraryFilter(state);
      const inFilter = kind === "playlistItems" ? scope.startsWith("playlist:") : scope === kind;
      return state.library.drags[kind].saving || Boolean(inFilter && terms.length);
    },
    start(index, key) {
      setLibraryDragVisual(kind, { sourceKey: key, targetKey: null, direction: null });
      getLibraryActions().startDrag(kind, index, kind === "playlistItems" ? playlistId : undefined);
    },
    source() {
      const { drag, saving } = getLibrarySnapshot().drags[kind];
      return !drag || saving || kind === "playlistItems" && drag.playlistId !== playlistId ? null : drag.index;
    },
    canHover: () => !!libraryDragVisuals?.has(kind),
    target: () => libraryDragVisuals?.get(kind)?.targetKey ?? null,
    hover(targetKey, direction) { setLibraryDragVisual(kind, { targetKey, direction }); refreshRootLists(); },
    finish: save => finishLibraryDrag(kind, save),
    async move(from, index) {
      try {
        const actions = getLibraryActions();
        if (kind === "favorites") await actions.reorderFavorites(from, index);
        else if (kind === "playlistItems") await actions.reorderPlaylistItems(playlistId, from, index);
        else await actions.reorderPlaylists(from, index);
      } catch (error) { console.warn(kind === "favorites" ? "favorite reorder failed:" : kind === "playlistItems" ? "playlist reorder failed:" : "playlist list reorder failed:", error); }
      finally { getLibraryActions().finishDragSave(kind); }
    },
  });
}
function projectLibraryLists(state: ReturnType<ReturnType<typeof getApplicationStore>["getState"]>): void {
  const library = state.library;
  if (library.view.rowsVersion !== libraryRowsVersion) {
    libraryRowsVersion = library.view.rowsVersion;
    if (library.view.rowsKind === "all") { favoritesUnavailable = library.unavailableBvids; libraryDragVisuals = null; }
    else if (libraryDragVisuals) { libraryDragVisuals = new Map([...libraryDragVisuals].filter(([kind]) => kind === "favorites")); }
    playlistsUnavailable = library.unavailableBvids;
  }
  if (favoritesList) renderLibraryTrackRows(favoritesList, state, library.favorites, "favorites", "", favoritesUnavailable ?? library.unavailableBvids, libraryDragVisuals?.get("favorites") ?? null, libraryDragHandlers("favorites"), (index, selection) => {
    if (isLibraryDragClickSuppressed(getLibrarySnapshot(), "favorites", performance.now())) return;
    playListItem("favorites", libraryQueueEntries(library.favorites), index, selection);
  });
  const selected = library.playlists.find(p => p.id === library.selectedPlaylistId) ?? library.playlists[0];
  if (playlistTracks) renderLibraryTrackRows(playlistTracks, state, selected?.items ?? (emptyLibraryTracks ??= []), "playlist", selected?.id ?? "", playlistsUnavailable ?? library.unavailableBvids, libraryDragVisuals?.get("playlistItems") ?? null, libraryDragHandlers("playlistItems", selected?.id), (index, selection) => {
    if (selected) playPlaylistEntry(selected, index, selection);
  });
  if (!playlistsList) return;
  const filter = readLibraryFilter(state);
  const terms = filter.scope === "playlists" && filter.terms.length ? filter.terms : null;
  const localArtwork = filter.scope === "playlists" && filter.pauseLookups;
  const mid = accountMid(state.account);
  const visual = libraryDragVisuals?.get("playlists"), inputs = [mid, library.playlists, library.selectedPlaylistId, visual, terms, localArtwork];
  const queue = state.playbackQueue;
  const playing = queue.queueSource === "playlist" ? queue.queue[queue.currentIndex] : null;
  const playbackInputs = [playing && queue.playlistId, playing?.entryId, playing?.bvid];
  const sameCards = playlistCardInputs && inputs.every((value, index) => Object.is(value, playlistCardInputs?.[index]));
  if (sameCards && playbackInputs.every((value, index) => value === playlistPlaybackInputs?.[index])) return;
  playlistCardInputs = inputs;
  playlistPlaybackInputs = playbackInputs;
  const handlers = terms ? null : libraryDragHandlers("playlists");
  playlistCards = library.playlists.map((playlist, index) => {
    const start = Math.max(0, activeLibraryIndex(queue, "playlist", playlist.id, playlist.items));
    const before = playlistCards[index];
    if (sameCards) return before.start === start ? before : { ...before, start };
    return { key: playlist.id, name: playlist.name, count: playlist.items.length, selected: playlist.id === library.selectedPlaylistId, index, handlers, localArtwork,
      items: playlist.items, start, linked: Boolean(playlist.linkedSource), meta: playlistMeta(playlist, mid),
      onPlay: () => playListItem("playlist", libraryQueueEntries(playlist.items), 0, { playlistId: playlist.id }),
      onChoose: () => getLibraryActions().choosePlaylist(playlist.id),
      dragClass: visual?.sourceKey === playlist.id ? "is-dragging" : visual?.targetKey === playlist.id ? "is-drop-" + visual.direction : visual?.touched.has(playlist.id) ? "" : undefined };
  });
  setRootPlaylistList(terms ? playlistCards.filter(card => matchesLibraryTerms(terms, card.name)) : playlistCards);
}

function playlistMeta({ items, linkedSource }: Readonly<{ items: LibrarySnapshot["favorites"]; linkedSource?: LibrarySnapshot["playlists"][number]["linkedSource"] }>, mid: number | undefined): string {
  if (!linkedSource) return librarySummary(items);
  return `${items.length} 首 · ${linkPaused(linkedSource, mid) ? "需要登录，已暂停更新" : linkedTime(linkedSource)}`;
}

function libraryBindings(): LibraryBindings {
  const actions = getApplicationStore().actions.library;
  async function submitDelete() {
    const { mode } = getLibrarySnapshot().session.data;
    if (mode !== "exclude" && mode !== "deleteAiKey") return actions.submitDelete();
    const remove = confirmedRemoval;
    actions.closeModal();
    remove?.();
  }
  return { choosePlaylist: actions.choosePlaylist, closeModal: actions.closeModal, submitName: actions.submitName, submitDelete, submitChoose: actions.submitChoose, createAndAdd: actions.createAndAdd, submitImport: actions.submitImport, submitPurge: () => actions.submitPurge(), setModalName: actions.setModalName, setModalLink: actions.setModalLink };
}
function getLibraryActions() {
  getPlaybackMessagesActions();
  const store = getApplicationStore();
  if (!libraryMounted) {
    libraryMounted = true; installModalBindings(null, libraryBindings()); let previous: LibrarySnapshot | null = null;
    const render = (state: ReturnType<typeof store.getState>) => {
      const before = previous; previous = state.library;
      if (!state.library.session.open) confirmedRemoval = null;
      if (state.library.view.rowsVersion !== before?.view.rowsVersion) {
        if (state.library.view.rowsKind === "all" && getLibrarySnapshot().drags.favorites.drag) finishLibraryDrag("favorites");
        if (getLibrarySnapshot().drags.playlistItems.drag) finishLibraryDrag("playlistItems");
        if (getLibrarySnapshot().drags.playlists.drag) finishLibraryDrag("playlists");
      }
      const bindings = libraryBindings();
      renderLibrarySnapshot(state.library, before, bindings);
    };
    store.subscribe(render); render(store.getState());
  }
  return store.actions.library;
}
function getLibrarySnapshot() { return getApplicationStore().getState().library; }
function renderLibraryViews(): void { getLibraryActions().refreshViews(); }
function loadLibrary(): Promise<void> { return getLibraryActions().loadLibrary(); }
type Removable = Parameters<typeof songTitle>[0] | null;
function removedText(count: number, what: string, only: Removable, unit = "项"): string {
  return only ? `${what}「${displaySongTitle(songTitle(only))}」` : `${what} ${count} ${unit}`;
}
/** 移除喜欢或歌单里的条目，成功后可以撤销。playlistId 为空时是「我喜欢的」。 */
async function removeWithUndo<T>(playlistId: string | null, remove: () => Promise<T>): Promise<T> {
  const playlist = () => getLibrarySnapshot().playlists.find(p => p.id === playlistId);
  const entries = () => playlistId === null ? getLibrarySnapshot().favorites : playlist()?.items;
  const before = entries() ?? [], result = await remove(), after = entries();
  const removed = after ? removedEntries(before, after) : [];
  if (removed.length) {
    const { entry } = removed[0], excluded = !isTouch() && playlist()?.linkedSource ? "，以后更新也不会再加回来" : "";
    offerUndo(removedText(removed.length, playlistId === null ? "已取消喜欢" : "已移出歌单", removed.length > 1 ? null : entry.kind === "video" ? entry.video : entry) + excluded,
      () => getLibraryActions().restoreEntries(playlistId, removed));
  }
  return result;
}
async function deletePlays(bvids: readonly string[]): Promise<void> {
  const { items } = getApplicationStore().getState().recent, { recent } = getApplicationStore().actions;
  const targets = new Set(bvids.map(bvid => bvid.toLowerCase()));
  const removed = items.filter(item => targets.has(item.bvid.toLowerCase())).map(item => ({ ...item }));
  if (!removed.length) return;
  try { await recent.remove(removed.map(item => item.bvid)); }
  catch (error) { setPlaybackStatus(`删除播放记录失败：${error}`); return; }
  offerUndo(removedText(removed.length, "已删除播放记录", removed.length > 1 ? null : removed[0], "条"), () => recent.restore(removed));
}
async function toggleFavorite(video = currentPlayableTrack()) {
  const result = await removeWithUndo(null, () => getLibraryActions().toggleFavorite(video ?? null)); if (!result) return;
  if ("failed" in result) {
    window.dispatchEvent(new CustomEvent("bilibili-music-favorite-change", { detail: { bvid: result.track.bvid, title: result.track.title, failed: true } }));
  } else {
    window.dispatchEvent(new CustomEvent("bilibili-music-favorite-change", { detail: { bvid: result.track.bvid, title: result.track.title, favorited: result.favorited } }));
  }
}
function toggleCurrentFavorite(): Promise<void> | undefined {
  const current = currentPlayableTrack();
  if (current) return toggleFavorite(current);
}
function closeLibraryModal(): void { getLibraryActions().closeModal(); }
function createPlaylist(): void { getLibraryActions().showName("create"); }
function renameSelectedPlaylist(): void { const p = getLibrarySnapshot().playlists.find(p => p.id === getLibrarySnapshot().selectedPlaylistId); if (p) getLibraryActions().showName("rename", p); }
function deleteSelectedPlaylist(): void { getLibraryActions().showDelete(); }
function choosePlaylistAndAdd(video = currentPlayableTrack()): void { getLibraryActions().showChoose(video ?? null); }
function choosePlaylistAndAddBatch(items: readonly BatchLibraryItem[]): void { getLibraryActions().showBatchChoose(items); }
function batchUnfavoriteEntries(items: readonly BatchLibraryItem[]): Promise<number> { return removeWithUndo(null, () => getLibraryActions().batchUnfavorite(items)); }
function batchRemovePlaylistEntries(id: string, items: readonly BatchRemoveItem[]): Promise<number> { return removeWithUndo(id, () => getLibraryActions().batchRemoveFromPlaylist(id, items)); }
function importFavoritePlaylist(): void { getLibraryActions().showImport(); }
function openPurgeUnavailableTracksModal(): Promise<void> { return getLibraryActions().showPurge(); }
let confirmedRemoval: (() => void) | null = null;
function confirmAiKeyDeletion(remove: () => void): void {
  const actions = getLibraryActions();
  confirmedRemoval = remove;
  actions.openModal("delete", "删除 API Key", "确定删除已保存的 API Key？", { mode: "deleteAiKey" });
}
/** 手机从关联歌单移出前先说明后果；电脑直接移出，后果写在撤销提示里。自建歌单只靠撤销兜底。 */
function confirmLinkedRemoval(id: string, title: string, remove: () => void): void {
  const playlist = getLibrarySnapshot().playlists.find(item => item.id === id);
  if (!isTouch() || !playlist?.linkedSource) { remove(); return; }
  const actions = getLibraryActions();
  confirmedRemoval = remove;
  actions.openModal("delete", "移出歌单", `以后自动更新时，「${title}」也不会再加回来。`, { playlist, mode: "exclude", primaryLabel: "移出" });
}
function removeTrackFromPlaylist(id: string, bvid: string): Promise<void> { return removeWithUndo(id, () => getLibraryActions().removeTrack(id, bvid)); }
function toggleFavoriteCollection(entry: DeepReadonly<CommandContract.LibraryCollection>): Promise<void> { return removeWithUndo(null, () => getLibraryActions().toggleCollectionFavorite(entry)); }
function choosePlaylistAndAddCollection(entry: DeepReadonly<CommandContract.LibraryCollection>): void { getLibraryActions().showCollectionChoose(entry); }
function removeCollectionFromPlaylist(id: string, entryId: string): Promise<void> { return removeWithUndo(id, () => getLibraryActions().removeCollection(entryId, id)); }
function markLibraryUnavailable(bvid: string, reason: string): void { getLibraryActions().markUnavailable(bvid, reason); }
function clearLibraryUnavailable(bvid: string): boolean { return getLibraryActions().clearUnavailable(bvid); }
function openLoudnessModal(): void { getLibraryActions().openModal("loudness", "响度平衡", ""); }
function copySelectedPlaylistSource(): void {
  const { playlists, selectedPlaylistId } = getLibrarySnapshot();
  const playlist = playlists.find(p => p.id === selectedPlaylistId) ?? playlists[0];
  const url = playlist?.linkedSource?.url ?? playlist?.source?.url;
  if (!playlist || !url) return;
  const actions = getLibraryActions();
  const fallback = () => actions.setSourceFeedback(playlist.id, "剪贴板不可用，已选中链接，请手动复制", true);
  if (!navigator.clipboard?.writeText) { fallback(); return; }
  navigator.clipboard.writeText(url).then(
    () => actions.setSourceFeedback(playlist.id, "已复制链接"),
    () => fallback(),
  );
}
function openSelectedPlaylistSource(): void { void getLibraryActions().openPlaylistSource(); }

export { confirmAiKeyDeletion, confirmLinkedRemoval, deletePlays, batchRemovePlaylistEntries, batchUnfavoriteEntries, cancelLibraryFilterDrag, toggleFavoriteCollection, choosePlaylistAndAddCollection, removeCollectionFromPlaylist, choosePlaylistAndAdd, choosePlaylistAndAddBatch, clearLibraryUnavailable, closeLibraryModal, copySelectedPlaylistSource, createPlaylist, deleteSelectedPlaylist, getLibrarySnapshot, importFavoritePlaylist, loadLibrary, markLibraryUnavailable, openLoudnessModal, openPurgeUnavailableTracksModal, openSelectedPlaylistSource, playPlaylistEntry, projectLibraryLists, removeTrackFromPlaylist, renameSelectedPlaylist, renderLibraryViews, toggleCurrentFavorite, toggleFavorite };
