import { readApplicationStore } from "../../store/application-store.ts";
import { extendRemoteQueue, playListItem, savePlaybackState, updateQueueUi } from "../playback/playback-core.ts";
import { playbackCallbacks } from "../playback/root-playback.ts";
import { installCollectionCallbacks } from "./collection-port.ts";
import { LOAD_MORE_THRESHOLD_PX } from "../../shared/controller-runtime.ts";
import type { PageSelection } from "../tracks/track-list-model.ts";
import type { CollectionEntry } from "../library/library-entry.ts";
import type { BeforeCommit, CollectionSnapshot } from "./collection-state.ts";

function collectionBackScroll(view: string): HTMLElement | null {
  const page = document.getElementById("view-" + view);
  if (page?.classList.contains("library-search-view") && page.scrollHeight > page.clientHeight) return page;
  return page?.querySelector<HTMLElement>(".tracklist") ?? null;
}

function openCollection(): void {
  const state = readApplicationStore().getState();
  const prompt = state.collection.prompt;
  if (!prompt) return;
  const previousView = state.settings.session.currentView ?? "home";
  const previousScroll = collectionBackScroll(previousView)?.scrollTop ?? 0;
  readApplicationStore().actions.collection.open({ kind: "collection", bvid: prompt.bvid, id: prompt.summary.id }, prompt.summary.title, prompt.summary.total, previousView, previousScroll);
}

function closeCollection(): void {
  const state = readApplicationStore().getState().collection;
  readApplicationStore().actions.collection.close();
  const list = collectionBackScroll(state.previousView);
  list?.scrollTo?.({ top: state.previousScroll });
}
function openLibraryCollection(entry: CollectionEntry, playlistId: string | null): void {
  const state = readApplicationStore().getState();
  if (state.collection.active && state.collection.reference?.entryId === entry.entryId && state.collection.reference.playlistId === playlistId) return;
  const previousView = state.settings.session.currentView ?? "home";
  const previousScroll = collectionBackScroll(previousView)?.scrollTop ?? 0;
  readApplicationStore().actions.collection.open({ kind: "collection", bvid: entry.anchorBvid, id: entry.collectionId }, entry.title, entry.videoCount, previousView, previousScroll, entry, { entryId: entry.entryId, playlistId });
}
function favoriteCollection(): void {
  const snapshot = readApplicationStore().getState().collection.fullSnapshot;
  if (snapshot) void readApplicationStore().actions.library.toggleCollectionFavorite(snapshot);
}
function addCollection(split = false): void {
  const snapshot = readApplicationStore().getState().collection.fullSnapshot;
  if (snapshot) readApplicationStore().actions.library.showCollectionChoose(snapshot, split);
}

const extendQueue: BeforeCommit = (items, version) => {
  if (extendRemoteQueue(items, version, "collection")) return;
  if (readApplicationStore().actions.playbackQueue.appendSearchQueue(items, version, Math.random, "collection")) {
    savePlaybackState(); updateQueueUi();
  }
};
function loadMoreCollection(): Promise<void> { return readApplicationStore().actions.collection.loadNextPage(extendQueue); }
/** 手机切回这一格时用；离开时没加载完的那一页照样接进队列。 */
function resumeCollection(saved: CollectionSnapshot): void { readApplicationStore().actions.collection.resume(saved, extendQueue); }

function playCollectionItem(index: number, selection?: PageSelection): void {
  const state = readApplicationStore().getState().collection;
  playListItem("collection", state.items, index, { ...selection, searchVersion: state.requestVersion });
}

function playCollectionAll(shuffle: boolean): void {
  const state = readApplicationStore().getState().collection;
  if (!state.items.length) return;
  playbackCallbacks.shuffle(shuffle);
  const start = shuffle ? Math.floor(Math.random() * state.items.length) : 0;
  playListItem("collection", state.items, start, { searchVersion: state.requestVersion });
}

function onCollectionScroll(event: Event): void {
  const list = event.currentTarget as HTMLElement;
  if (list.scrollHeight - list.scrollTop - list.clientHeight <= LOAD_MORE_THRESHOLD_PX) void loadMoreCollection();
}
const collectionCallbacks = { open: openCollection, close: closeCollection, retry: () => { void readApplicationStore().actions.collection.retry(extendQueue); },
  refresh: () => { void readApplicationStore().actions.collection.refresh(); }, favorite: favoriteCollection,
  add: () => addCollection(), addAll: () => addCollection(true), chooseAnchor: (bvid: string) => readApplicationStore().actions.collection.chooseAnchor(bvid), scroll: onCollectionScroll,
  playAll: () => playCollectionAll(false), shufflePlay: () => playCollectionAll(true) };
installCollectionCallbacks(collectionCallbacks);
export { collectionCallbacks, loadMoreCollection, playCollectionItem, openLibraryCollection, resumeCollection };
