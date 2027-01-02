import { formatPlayedAt, playedGroup } from "../recent/recent-state.ts";
import { formatHomeTrackDuration, formatPlayCount, formatPubdate, homeTrackThumbnail, isBvId, displaySongTitle, normalizeTrack, songTitle } from "../../shared/track-utils.ts";
import { pagesUiVersion, pagesTriggerVersion, observedPagesBvid } from "../pages/pages-ui-state.ts";
import { installBatchBarProjection, installRootListProjection, openFeed, readLibraryFilter, setRootTrackList } from "./root-lists.ts";
import type { BatchBarModel, FeedTarget, TrackListTarget } from "./root-lists.ts";
import type { createApplicationStore } from "../../store/app-state.ts";
import type { SearchSnapshot } from "../search/search-state.ts";
import type { LibraryDragHandlers, LibraryDragVisual, PageSelection, TrackRowModel } from "./track-list-model.ts";
import { getHomeSnapshot } from "../home/home.ts";
import { homeFeeds, type HomeFeed } from "../home/home-view.ts";
import { sortedChannel } from "../home/discover-content.ts";
import { confirmLinkedRemoval, deletePlays, batchRemovePlaylistEntries, batchUnfavoriteEntries, choosePlaylistAndAdd, choosePlaylistAndAddBatch, choosePlaylistAndAddCollection, playPlaylistEntry, projectLibraryLists, removeCollectionFromPlaylist, removeTrackFromPlaylist, toggleFavorite, toggleFavoriteCollection } from "../library/library-ui.ts";
import type { BatchLibraryItem, BatchRemoveItem } from "../library/library-state.ts";
import { createTrackActivationSession, observeTrackRow, suspendTrackRowLookup, unobserveTrackRow } from "../pages/video-pages.ts";
import { libraryEntryMatch, libraryFilterTerms, libraryTitleParts, matchesLibraryTerms } from "../library/library-entry.ts";
import { appendVideosToQueue, playListItem, playSearchResult, queueVideoNext } from "../playback/playback-core.ts";
import { setPlaybackStatus } from "../playback/playback-messages.ts";
import { libraryQueueEntries } from "../playback/playback-queue-state.ts";
import { playCollectionItem, openLibraryCollection } from "../collections/collection-controller.ts";
import { pageCallbacks } from "../../app/root-controls.ts";
import { playbackCallbacks } from "../playback/root-playback.ts";
import { clearTrackSelection, enterMobileTrackSelection, isTrackSelectionBatchVisible, pruneTrackSelection, readTrackSelection, selectTrackRow, toggleMobileTrackSelection } from "./track-selection.ts";
import { openTrackContextMenu } from "./track-context-menu.ts";

type Snapshot = ReturnType<ReturnType<typeof createApplicationStore>["getState"]>;
type Videos = readonly Readonly<CommandContract.TrackSnapshotInput>[];
type Play = (index: number, selection?: PageSelection) => void;
type Entry = Snapshot["library"]["favorites"][number];
type Playlist = Snapshot["library"]["playlists"][number];
type PlaylistHit = { playlist: Playlist; entry: Entry; index: number; collectionHits: number };
type RowSession = {
  entry: Entry | undefined;
  model: TrackRowModel | null;
  index: number;
  visiblePos: number;
  scope: string;
  playlistId: string;
  drag: LibraryDragHandlers | null;
  lookup: boolean;
  openCollection: boolean;
  favorited: boolean;
  unavailableReason: string;
  pageCount: number;
  item: HTMLElement | null;
  button: HTMLButtonElement | null;
  badge: HTMLButtonElement | null;
  activation: ReturnType<typeof createTrackActivationSession> | null;
  video: Readonly<CommandContract.TrackSnapshotInput>;
  play: (selection?: PageSelection) => void;
  longPressTimer: number | null;
  longPressOrigin: { x: number; y: number } | null;
  suppressClick: boolean;
  callbacks: Pick<TrackRowModel, "onBadgeNode" | "onNodes" | "onClick" | "onDoubleClick" | "onPlayNow" | "onMore" | "onContextMenu" | "onPointerDown" | "onPointerMove" | "onPointerEnd" | "onBadge" | "onQueueNext" | "onSwipe" | "onFavorite" | "onAdd" | "onRemove" | "onCapture" | "onDragStart" | "onDragOver" | "onDragLeave" | "onDrop" | "onDragEnd">;
};
type Projection = {
  recent?: Snapshot["recent"];
  library?: { entries: Snapshot["library"]["favorites"]; playlistId: string; visual: LibraryDragVisual | null; handlers: LibraryDragHandlers };
  cross?: { hits: readonly PlaylistHit[]; playlists: readonly Playlist[]; terms: readonly string[]; total: number };
  terms?: readonly string[];
  lastActiveIndex?: number;
  inputs: readonly unknown[];
  generation: number;
  videos: Videos;
  source: string;
  skeleton: boolean;
  unavailable: Snapshot["library"]["unavailableBvids"];
  play: Play;
  sessions: Map<string, RowSession>;
  pageRows: Map<string, RowSession[]>;
  pageVersion: number;
  rows: readonly TrackRowModel[];
  visibleKeys: string[];
  rowsByKey: Map<string, { video: Readonly<CommandContract.TrackSnapshotInput>; entry?: Entry; playlistId: string }>;
};

/** 关联歌单要先说明后果，不能一滑到底直接移出。 */
const swipeActions = {
  favorites: { label: "取消喜欢", icon: "favorite", full: true }, playlist: { label: "移除", icon: "remove", full: true },
  linked: { label: "移除", icon: "remove", full: false }, recent: { label: "删除", icon: "delete", full: true },
} as const;
const noTerms: readonly string[] = [];
const filteredLists = new Map<TrackListTarget, Projection>();
const discoveryProjections: Partial<Record<Exclude<FeedTarget, "home">, Projection>> = {};
const scopeProjections = new Map<string, Projection>();
let homeProjection: Projection | null = null;
let searchProjection: Projection | null = null;
let recentProjection: Projection | null = null;
let collectionProjection: Projection | null = null;
let favoritesProjection: Projection | null = null;
let playlistProjection: Projection | null = null;
let playlistSearchProjection: Projection | null = null;
let committedSearchVersion: number | null = null;
let projectedHomeContent: Snapshot["home"]["view"]["content"] | null = null;
let projectedSearchRows: number | null = null;
let projectedChannel: Snapshot["home"]["channels"][Snapshot["home"]["channel"]] | null = null;

function isTouchOrNarrow(): boolean {
  if (typeof window === "undefined") return false;
  if (window.innerWidth > 0 && window.innerWidth <= 760) return true;
  return Boolean(window.matchMedia?.("(pointer: coarse)").matches);
}

function createProjection(state: Snapshot, source: string, play: Play): Projection {
  return { inputs: [], generation: 0, videos: [], source, skeleton: false, unavailable: state.library.unavailableBvids, play, sessions: new Map(), pageRows: new Map(), pageVersion: 0, rows: [], visibleKeys: [], rowsByKey: new Map() };
}

function selectionScopeFor(target: TrackListTarget, projection: Projection, state: Snapshot): string {
  if (target === "homeFiltered") return openFeed(state) ?? "home";
  if (target === "playlist" || target === "playlistFiltered") return "playlist:" + (projection.library?.playlistId ?? "");
  if (target === "favorites" || target === "favoritesFiltered") return "favorites";
  if (target === "recent" || target === "recentFiltered") return "recent";
  if (target === "collection" || target === "collectionFiltered") return "collection";
  return target;
}

function selectedItemsForScope(scope: string): { batchLibrary: BatchLibraryItem[]; queueItems: ReturnType<typeof libraryQueueEntries>; removeItems: BatchRemoveItem[]; playlistId: string } {
  const projection = scopeProjections.get(scope);
  const sel = readTrackSelection(scope);
  const batchLibrary: BatchLibraryItem[] = [];
  const queueItems: ReturnType<typeof libraryQueueEntries> = [];
  const removeItems: BatchRemoveItem[] = [];
  let playlistId = "";
  if (!projection || !sel.keys.size) return { batchLibrary, queueItems, removeItems, playlistId };
  for (const key of projection.visibleKeys) {
    if (!sel.keys.has(key)) continue;
    const info = projection.rowsByKey.get(key);
    if (!info) continue;
    if (!playlistId && info.playlistId) playlistId = info.playlistId;
    if (info.entry?.kind === "collection") {
      batchLibrary.push({ kind: "collection", collection: info.entry });
      queueItems.push(libraryQueueEntries([info.entry])[0]);
      removeItems.push({ kind: "collection", entryId: info.entry.entryId });
    } else {
      batchLibrary.push({ kind: "video", track: info.video });
      queueItems.push(info.video);
      removeItems.push({ kind: "video", bvid: info.video.bvid });
    }
  }
  return { batchLibrary, queueItems, removeItems, playlistId };
}

function buildBatchActions(scope: string): BatchBarModel | null {
  if (!isTrackSelectionBatchVisible(scope)) return null;
  const sel = readTrackSelection(scope);
  const canUnfavorite = scope === "favorites";
  const canRemoveFromPlaylist = scope.startsWith("playlist:") && scope.length > "playlist:".length;
  return {
    scope,
    count: sel.keys.size,
    onAddToPlaylist() {
      const { batchLibrary } = selectedItemsForScope(scope);
      if (batchLibrary.length) choosePlaylistAndAddBatch(batchLibrary);
    },
    onAddToQueue() {
      const { queueItems } = selectedItemsForScope(scope);
      if (queueItems.length) {
        appendVideosToQueue(queueItems);
        clearTrackSelection();
      }
    },
    ...(canUnfavorite ? {
      onUnfavorite() {
        const { batchLibrary } = selectedItemsForScope(scope);
        if (batchLibrary.length) {
          clearTrackSelection();
          void batchUnfavoriteEntries(batchLibrary);
        }
      },
    } : {}),
    ...(canRemoveFromPlaylist ? {
      onRemoveFromPlaylist() {
        const { removeItems, playlistId } = selectedItemsForScope(scope);
        const targetId = playlistId || scope.slice("playlist:".length);
        if (targetId && removeItems.length) {
          confirmLinkedRemoval(targetId, `选中的 ${removeItems.length} 项`, () => {
            clearTrackSelection();
            void batchRemovePlaylistEntries(targetId, removeItems);
          });
        }
      },
    } : {}),
    ...(scope === "recent" ? {
      onRemoveFromHistory() {
        const { batchLibrary } = selectedItemsForScope(scope);
        clearTrackSelection();
        void deletePlays(batchLibrary.flatMap(item => item.kind === "video" ? [item.track.bvid] : []));
      },
    } : {}),
    onClear: clearTrackSelection,
  };
}

function activeLibraryIndex(queue: Snapshot["playbackQueue"], source: string, playlistId: string, entries: Snapshot["library"]["favorites"]): number {
  if (queue.queueSource !== source || source === "playlist" && queue.playlistId !== playlistId) return -1;
  const active = queue.queue[queue.currentIndex];
  if (!active) return -1;
  const bvid = active.bvid.toLowerCase();
  return entries.findIndex(entry => active.entryId ? entry.entryId === active.entryId : entry.kind === "video" && entry.video.bvid.toLowerCase() === bvid);
}

/** 频道每次播放都建自己的队列，按当前这首的 BV 找到它在频道里的位置。 */
function channelIndex(videos: Videos, queue: Snapshot["playbackQueue"]): number {
  const current = queue.queueSource.startsWith("discovery:") ? queue.queue[queue.currentIndex]?.bvid : undefined;
  return current ? videos.findIndex(video => video.bvid === current) : -1;
}

function heardPart(recent: Projection["recent"], index: number, video: RowSession["video"], pageCount: number) {
  const heard = recent?.items[index], part = heard?.lastPartName?.trim();
  return part && part !== video.title && (pageCount > 1 || (heard?.lastPage ?? 0) > 1) ? `听到 ${part}` : undefined;
}

function patchPageCounts(target: TrackListTarget, projection: Projection, pages: Snapshot["pages"]): void {
  let rows: TrackRowModel[] | undefined;
  for (const bvid of pages.countChange.bvids) {
    for (const session of projection.pageRows.get(bvid) ?? []) {
      const pageCount = pages.videoPageCounts.get(bvid) ?? 0;
      if (session.pageCount === pageCount) continue;
      rows ??= projection.rows.slice();
      const { visiblePos, index, video } = session;
      session.pageCount = pageCount;
      rows[visiblePos] = session.model = { ...rows[visiblePos], pageCount, partText: heardPart(projection.recent, index, video, pageCount) };
    }
  }
  projection.pageVersion = pages.countChange.version;
  if (rows) {
    projection.rows = rows;
    setRootTrackList(target, rows, projection.skeleton, projection.cross?.total);
  }
}

function projectRows(target: TrackListTarget, projection: Projection, state: Snapshot, search: boolean): void {
  const queue = state.playbackQueue;
  const filter = readLibraryFilter(state);
  const feed = target === openFeed(state);
  const filterable = feed || target === "favorites" || target === "recent" || target === "playlist" || target === "collection";
  const queueIndex = projection.source === "collection"
    ? queue.queueSource === "collection" && queue.queueSearchVersion === state.collection.requestVersion ? queue.currentIndex : -1
    : search
    ? queue.queueSearchVersion === state.search.requestVersion ? queue.currentIndex : -1
    : projection.source === "channel" ? channelIndex(projection.videos, queue)
    : projection.source === "recent" ? queue.queueSource === "recent" ? queue.currentIndex : -1
    : queue.queueSource === projection.source ? queue.currentIndex : -1;
  const activeBvid = queue.queue[queueIndex]?.bvid.toLowerCase();
  // 开始播放后榜单可能换了顺序，位置对不上时按 BV 找。
  const currentIndex = projection.library
    ? activeLibraryIndex(queue, projection.source, state.library.selectedPlaylistId, projection.library.entries)
    : projection.videos[queueIndex]?.bvid.toLowerCase() === activeBvid ? queueIndex : projection.videos.findIndex(video => video.bvid.toLowerCase() === activeBvid);
  const activeIndex = filterable && filter.terms.length ? projection.lastActiveIndex ?? currentIndex : currentIndex;
  projection.lastActiveIndex = activeIndex;
  const homeFeed = state.home.aiHasKey !== null && (Object.hasOwn(homeFeeds, projection.source) || projection.source === "recommendation" || projection.source === "channel");
  const view = state.settings.session.currentView;
  const shown = target === "collection" || target === "collectionFiltered"
    ? state.collection.active
    : feed || !state.collection.active && (target === "playlist" ? view === "playlists" && state.library.view.playlistDetail : target === view);
  const terms = projection.cross?.terms ?? projection.terms ?? noTerms;
  const lookup = !(filterable && shown && filter.pauseLookups) && !projection.cross && !projection.terms;
  const crossActive = projection.cross && queue.queueSource === "playlist" ? queue.queue[queue.currentIndex] : undefined;
  const scope = selectionScopeFor(target, projection, state);
  const selection = readTrackSelection(scope);
  const linkedSource = projection.library?.playlistId
    ? state.library.playlists.find(playlist => playlist.id === projection.library?.playlistId)?.linkedSource : undefined;
  const inputs = [
    linkedSource, projection.videos, projection.source, projection.generation, projection.skeleton, projection.unavailable, activeIndex,
    state.library.favoriteBvids, state.library.favorites, pagesUiVersion(),
    projection.library?.playlistId, projection.library?.visual, projection.recent, state.recent.cached, homeFeed, terms, lookup,
    projection.cross, crossActive, crossActive && queue.playlistId, selection, state.playbackDisplay.sessionState,
  ];
  const version = state.pages.countChange.version;
  if (inputs.length === projection.inputs.length && inputs.every((value, index) => Object.is(value, projection.inputs[index]))) {
    if (projection.pageVersion === version) return;
    if (projection.pageVersion + 1 === version) return patchPageCounts(target, projection, state.pages);
    // 隐藏的筛选结果可能错过多批回填，恢复时按最新快照重算。
  }
  projection.pageVersion = version;
  projection.pageRows.clear();
  projection.inputs = inputs;
  const searchTerms = target === "search" && !isBvId(state.search.userKeyword.trim()) ? libraryFilterTerms(state.search.userKeyword) : noTerms;
  const duplicates = new Map<string, number>();
  const rows: TrackRowModel[] = [];
  // 栏目的响应不一定带发布时间，整列都没有就不占位置。
  const showPubdate = target === "search" || homeFeed && projection.videos.some(video => (video as TrackRowModel["video"]).pubdate);
  const visibleKeys: string[] = [];
  const rowsByKey = new Map<string, { video: Readonly<CommandContract.TrackSnapshotInput>; entry?: Entry; playlistId: string }>();
  for (const [index, video] of projection.videos.entries()) {
    const hit = projection.cross?.hits[index];
    const entry = hit?.entry ?? projection.library?.entries[index];
    const originalIndex = hit?.index ?? index;
    const playlistId = hit?.playlist.id ?? projection.library?.playlistId ?? "";
    const identity = entry?.entryId ?? video.bvid;
    const duplicate = duplicates.get(identity) ?? 0; duplicates.set(identity, duplicate + 1);
    const hits = hit?.collectionHits ?? (terms.length ? entry
      ? libraryEntryMatch(entry, terms, projection.source === "playlist" ? "" : undefined)
      : matchesLibraryTerms(terms, video.title, video.uploader, video.musicMetadata?.title ?? "", video.musicMetadata?.artist ?? "") ? 0 : -1 : 0);
    if (hits < 0) continue;
    const collectionHits = hits;
    const collection = entry?.kind === "collection" ? entry : undefined;
    const key = entry ? `${playlistId || "favorites"}:${entry.entryId}:${duplicate}` : `${projection.generation}:${video.bvid}:${duplicate}`;
    const visiblePos = visibleKeys.length;
    visibleKeys.push(key);
    rowsByKey.set(key, { video, entry, playlistId });
    let session = projection.sessions.get(key);
    if (!session) {
      const cancelLongPress = (targetSession: RowSession) => {
        if (targetSession.longPressTimer !== null) {
          window.clearTimeout(targetSession.longPressTimer);
          targetSession.longPressTimer = null;
        }
        targetSession.longPressOrigin = null;
      };
      const openMenu = (targetSession: RowSession, anchor: { x: number; y: number } | HTMLElement, opener?: HTMLElement | null) => {
        const activeSel = readTrackSelection(targetSession.scope);
        if (!(anchor instanceof HTMLElement) && activeSel.keys.size >= 2 && activeSel.keys.has(key)) {
          const batch = buildBatchActions(targetSession.scope);
          if (batch) {
            openTrackContextMenu({
              kind: "batch",
              count: batch.count,
              onAddToPlaylist: batch.onAddToPlaylist,
              onAddToQueue: batch.onAddToQueue,
              onUnfavorite: batch.onUnfavorite,
              onRemoveFromPlaylist: batch.onRemoveFromPlaylist,
              onRemoveFromHistory: batch.onRemoveFromHistory,
              onClearSelection: batch.onClear,
            }, anchor, opener);
            return;
          }
        }
        const entryItem = targetSession.entry;
        const rowCollection = entryItem?.kind === "collection" ? entryItem : undefined;
        const bvid = rowCollection ? "" : targetSession.video.bvid;
        openTrackContextMenu({
          kind: "row",
          title: displaySongTitle(songTitle(targetSession.video) || targetSession.video.bvid),
          bvid,
          collection: rowCollection,
          favorited: targetSession.favorited,
          unavailableReason: targetSession.unavailableReason,
          pageCount: targetSession.pageCount,
          playlistId: targetSession.playlistId || undefined,
          onPlay: () => targetSession.play(),
          onQueueNext: () => queueVideoNext(rowCollection ? libraryQueueEntries([rowCollection])[0] : targetSession.video),
          onFavorite: () => { void (rowCollection ? toggleFavoriteCollection(rowCollection) : toggleFavorite(targetSession.video)); },
          onAddToPlaylist: () => rowCollection ? choosePlaylistAndAddCollection(rowCollection) : choosePlaylistAndAdd(targetSession.video),
          onRemoveFromPlaylist: targetSession.playlistId ? targetSession.callbacks.onRemove : undefined,
          onRemoveFromHistory: targetSession.scope === "recent" ? () => { void deletePlays([bvid]); } : undefined,
          onOpenPages: rowCollection ? undefined : () => { if (targetSession.button) targetSession.activation?.badge(targetSession.button); },
          onOpenCollection: rowCollection ? () => openLibraryCollection(rowCollection, targetSession.playlistId || null) : undefined,
          onShare: bvid && isBvId(bvid) ? () => pageCallbacks.shareTrack(bvid) : undefined,
          onOpenVideo: bvid && isBvId(bvid) ? () => pageCallbacks.openVideo(bvid) : undefined,
        }, anchor, opener);
      };
      const current: RowSession = {
        model: null, index, visiblePos, scope, playlistId, drag: null, lookup, openCollection: false,
        favorited: false, unavailableReason: "", pageCount: 0,
        item: null, button: null, badge: null, activation: null, entry, video,
        longPressTimer: null, longPressOrigin: null, suppressClick: false,
        play: selection => {
          if (!projection.rowsByKey.has(key)) return setPlaybackStatus("列表已更新，请重新选择歌曲。");
          if (current.openCollection && current.entry?.kind === "collection") openLibraryCollection(current.entry, current.playlistId || null);
          else projection.play(current.index, selection);
        },
        callbacks: {
          onBadgeNode(node) { current.badge = node; },
          onNodes(item, button) {
            if (!item || !button) {
              cancelLongPress(current);
              if (current.item) unobserveTrackRow(current.item);
              current.item = null; current.button = null; projection.sessions.delete(key); return;
            }
            if (current.item === item) return;
            current.item = item; current.button = button;
            projection.sessions.set(key, current);
            current.activation = createTrackActivationSession(item, button, current.video, current.play, current.entry?.kind === "collection" ? () => { if (current.entry?.kind === "collection") openLibraryCollection(current.entry, current.playlistId || null); } : undefined);
            if (current.lookup && current.entry?.kind !== "collection") observeTrackRow(item, current.video.bvid);
          },
          onClick(event) {
            if ((event.target as Element | null)?.closest(".track-actions, .track-badges, .track-hover-play-btn")) return;
            if (current.suppressClick) {
              current.suppressClick = false;
              event.preventDefault();
              return;
            }
            if (event.detail > 1) {
              event.preventDefault();
              return;
            }
            if (event.ctrlKey || event.metaKey || event.shiftKey) {
              event.preventDefault();
              selectTrackRow(current.scope, projection.visibleKeys, key, current.visiblePos, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey });
              return;
            }
            const selection = readTrackSelection(current.scope);
            if (selection.mode === "mobile" && event.detail !== 0) {
              event.preventDefault();
              toggleMobileTrackSelection(current.scope, key, current.visiblePos);
              return;
            }
            selectTrackRow(current.scope, projection.visibleKeys, key, current.visiblePos, { ctrl: false, shift: false });
            current.play();
          },
          onDoubleClick(event) {
            if ((event.target as Element | null)?.closest(".track-actions, .track-badges, .track-hover-play-btn")) return;
            if (readTrackSelection(current.scope).mode !== "none") return;
            event.preventDefault();
          },
          onPlayNow() { current.play(); },
          onMore(event) {
            const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : current.item;
            if (trigger) openMenu(current, trigger, trigger);
          },
          onContextMenu(event) {
            openMenu(current, { x: event.clientX, y: event.clientY }, current.button);
          },
          onPointerDown(event) {
            if (event.button !== 0 || !(event.pointerType === "touch" || isTouchOrNarrow())) return;
            if ((event.target as Element | null)?.closest(".track-actions, .track-badges, .track-hover-play-btn")) return;
            cancelLongPress(current);
            current.longPressOrigin = { x: event.clientX, y: event.clientY };
            current.longPressTimer = window.setTimeout(() => {
              current.longPressTimer = null;
              current.longPressOrigin = null;
              current.suppressClick = true;
              enterMobileTrackSelection(current.scope, key, current.visiblePos);
            }, 450);
          },
          onPointerMove(event) {
            if (!current.longPressOrigin) return;
            if (Math.hypot(event.clientX - current.longPressOrigin.x, event.clientY - current.longPressOrigin.y) > 8) {
              cancelLongPress(current);
            }
          },
          onPointerEnd() { cancelLongPress(current); },
          onBadge() { const trigger = current.item?.querySelector<HTMLButtonElement>(".page-count-badge"); if (trigger) current.activation?.badge(trigger); },
          onQueueNext: () => queueVideoNext(current.entry?.kind === "collection" ? libraryQueueEntries([current.entry])[0] : current.video),
          onFavorite: () => { void (current.entry?.kind === "collection" ? toggleFavoriteCollection(current.entry) : toggleFavorite(current.video)); },
          onAdd: () => current.entry?.kind === "collection" ? choosePlaylistAndAddCollection(current.entry) : choosePlaylistAndAdd(current.video),
          onSwipe: () => {
            if (current.scope === "recent") void deletePlays([current.video.bvid]);
            else if (!current.playlistId) current.model?.onFavorite();
            else current.callbacks.onRemove?.();
          },
          onRemove: () => {
            const { entry, video, playlistId } = current;
            confirmLinkedRemoval(playlistId, displaySongTitle(songTitle(video)), () => {
              void (entry?.kind === "collection" ? removeCollectionFromPlaylist(playlistId, entry.entryId) : removeTrackFromPlaylist(playlistId, video.bvid));
            });
          },
          onCapture: event => current.drag?.capture(event),
          onDragStart: event => current.drag?.start(event, current.index, key),
          onDragOver: event => current.drag?.over(event, current.index, key),
          onDragLeave: event => current.drag?.leave(event, key),
          onDrop: event => current.drag?.drop(event, current.index),
          onDragEnd: () => current.drag?.end(),
        },
      };
      session = current; projection.sessions.set(key, session);
    }
    if (session.item && session.lookup !== lookup && entry?.kind !== "collection") {
      if (lookup) observeTrackRow(session.item, video.bvid);
      else suspendTrackRowLookup(session.item);
    }
    const visual = projection.library?.visual;
    const dragClass = visual?.sourceKey === key ? "is-dragging" : visual?.targetKey === key ? "is-drop-" + visual.direction : "";
    const active = hit
      ? Boolean(crossActive && queue.playlistId === playlistId && (crossActive.entryId ? crossActive.entryId === entry?.entryId : crossActive.bvid.toLowerCase() === video.bvid.toLowerCase()))
      : index === activeIndex;
    const pageCount = collection ? 0 : state.pages.videoPageCounts.get(video.bvid) ?? 0;
    if (!collection) {
      const matches = projection.pageRows.get(video.bvid);
      if (matches) matches.push(session);
      else projection.pageRows.set(video.bvid, [session]);
    }
    const favorited = collection ? state.library.favorites.some(entry => entry.kind === "collection" && entry.collectionId === collection.collectionId) : state.library.favoriteBvids.has(video.bvid.toLowerCase());
    const removedFromSource = Boolean(entry && (hit?.playlist.linkedSource ?? linkedSource)?.sourceTracks?.[entry.entryId] === "removed");
    const unavailableReason = collection ? collection.sourceStatus === "invalid" ? "合集来源已失效" : "" : search ? "" : projection.unavailable.get(video.bvid.toLowerCase()) ?? "";
    session.entry = entry; session.video = video; session.index = index; session.visiblePos = visiblePos; session.scope = scope;
    session.playlistId = playlistId; session.drag = terms.length ? null : projection.library?.handlers ?? null;
    session.lookup = lookup; session.openCollection = terms.length > 0;
    session.favorited = favorited; session.unavailableReason = unavailableReason; session.pageCount = pageCount;
    session.activation?.update(video, session.play);
    const playPagesVersion = pagesTriggerVersion(session.button), badgePagesVersion = pagesTriggerVersion(session.badge), pageCountBvid = observedPagesBvid(session.item);
    const cached = !collection && state.recent.cached.has(video.bvid.toLowerCase());
    const needsNetwork = projection.recent ? !projection.recent.online && !cached : undefined;
    const playCountText = projection.recent ? formatPlayedAt(projection.recent.items[index].lastPlayedAt, new Date(projection.recent.now)) : formatPlayCount((video as TrackRowModel["video"]).playCount);
    const { recent } = projection;
    const groupAt = (at: number) => recent ? playedGroup(recent.items[at].lastPlayedAt, recent.now) : undefined;
    const group = !terms.length && (!index || groupAt(index) !== groupAt(index - 1)) ? groupAt(index) : undefined;
    const partText = heardPart(recent, index, video, pageCount);
    const durationText = homeFeed ? formatHomeTrackDuration(video.durationSeconds) : undefined;
    const thumbnailSrc = homeFeed ? homeTrackThumbnail(video.thumbnailUrl) : undefined;
    const selected = selection.keys.has(key);
    const selectionMode = selection.mode;
    const batch = selection.mode === "mobile" || (selection.mode === "desktop" && selection.explicit);
    const playing = active && state.playbackDisplay.sessionState === "playing";
    const previous = session.model;
    const rowVideo = video as TrackRowModel["video"];
    const sameVideo = previous && (previous.video === video || previous.video.bvid === video.bvid && previous.video.title === video.title && previous.video.uploader === video.uploader && previous.video.musicMetadata?.title === video.musicMetadata?.title && previous.video.musicMetadata?.artist === video.musicMetadata?.artist && previous.video.thumbnailUrl === video.thumbnailUrl && previous.video.durationSeconds === video.durationSeconds && previous.video.playCount === rowVideo.playCount && previous.video.pubdate === rowVideo.pubdate);
    const marks = search ? searchTerms : terms;
    const titleParts = marks.length ? libraryTitleParts(displaySongTitle(songTitle(video)), marks) : undefined;
    const oldParts = previous?.titleParts;
    const sameParts = titleParts === oldParts || Boolean(titleParts && oldParts && titleParts.length === oldParts.length && titleParts.every((part, idx) => part.match === oldParts[idx].match && part.text === oldParts[idx].text));
    const addedAt = projection.library || hit ? entry?.kind === "video" ? entry.video.addedAt : entry?.addedAt : undefined;
    if (previous && previous.group === group && previous.partText === partText && previous.addedAt === addedAt && previous.cached === cached && previous.needsNetwork === needsNetwork && previous.playCountText === playCountText && previous.showPubdate === showPubdate && previous.durationText === durationText && previous.thumbnailSrc === thumbnailSrc && previous.collection === collection && sameVideo && previous.index === originalIndex && previous.active === active && previous.playing === playing && previous.selected === selected && previous.batch === batch && previous.selectionMode === selectionMode && previous.pageCount === pageCount && previous.favorited === favorited && previous.removedFromSource === removedFromSource && previous.unavailableReason === unavailableReason && previous.playlistId === projection.library?.playlistId && previous.dragClass === dragClass && previous.playPagesVersion === playPagesVersion && previous.badgePagesVersion === badgePagesVersion && previous.pageCountBvid === pageCountBvid && sameParts && previous.filterDragDisabled === Boolean(terms.length) && previous.collectionHits === collectionHits && previous.fromPlaylist === hit?.playlist.name && previous.localArtwork === !lookup) {
      rows.push(previous);
      continue;
    }
    const pubdateText = formatPubdate((video as Readonly<CommandContract.TrackSnapshotInput & { pubdate?: number | null }>).pubdate);
    rows.push(session.model = {
      key, group, partText, index: originalIndex, search, video, cached, needsNetwork, collection,
      draggable: projection.library ? !terms.length : undefined,
      showPlayCount: !projection.library && !hit && projection.source !== "collection",
      showPubdate,
      playlistId: projection.library?.playlistId,
      swipe: projection.recent ? swipeActions.recent : !projection.library ? undefined : !projection.library.playlistId ? swipeActions.favorites : linkedSource ? swipeActions.linked : swipeActions.playlist,
      dragClass, active, playing, batch, selected, selectionMode,
      titleParts, collectionHits, fromPlaylist: hit?.playlist.name, filterDragDisabled: Boolean(terms.length), localArtwork: !lookup,
      durationText, thumbnailSrc, playCountText, pubdateText,
      showUploader: projection.source !== "collection", addedAt,
      pageCount, playPagesVersion, badgePagesVersion, pageCountBvid,
      favorited, unavailableReason, removedFromSource, ...session.callbacks,
    });
  }
  projection.rows = rows;
  projection.visibleKeys = visibleKeys;
  // 虚拟窗口外的行可能从未挂载，不能只靠卸载回调释放。
  for (const key of projection.sessions.keys()) if (!rowsByKey.has(key)) projection.sessions.delete(key);
  projection.rowsByKey = rowsByKey;
  const isFilteredTarget = target.endsWith("Filtered");
  const isActiveTargetForScope = !filterable || (isFilteredTarget ? Boolean(filter.terms.length) : !filter.terms.length);
  if (isActiveTargetForScope) {
    scopeProjections.set(scope, projection);
    pruneTrackSelection(scope, new Set(visibleKeys));
  }
  setRootTrackList(target, rows, projection.skeleton, projection.cross?.total);
}

function projectFilteredLibrary(target: "favoritesFiltered" | "playlistFiltered" | "recentFiltered" | "collectionFiltered" | "homeFiltered", source: Projection, state: Snapshot): void {
  const { scope, terms } = readLibraryFilter(state);
  const matchesScope = source.source === "playlist"
    ? scope.startsWith("playlist:")
    : source.source === "collection"
      ? scope.startsWith("collection:")
      : target === "homeFiltered" ? scope.startsWith("home:") : scope === source.source;
  if (!terms.length || !matchesScope) return;
  let filtered = filteredLists.get(target);
  if (!filtered) {
    filtered = createProjection(state, source.source, source.play);
    filteredLists.set(target, filtered);
  }
  filtered.videos = source.videos;
  filtered.source = source.source;
  filtered.generation = source.generation;
  filtered.library = source.library;
  filtered.recent = source.recent;
  filtered.unavailable = source.unavailable;
  filtered.play = source.play;
  filtered.terms = terms;
  projectRows(target, filtered, state, source.source === "collection");
}

function renderHomeRows(state: Snapshot, videos: Videos, source: string, skeleton: boolean, play: Play): void {
  homeProjection ??= createProjection(state, source, play);
  if (videos !== homeProjection.videos || source !== homeProjection.source) homeProjection.generation++;
  homeProjection.videos = videos; homeProjection.source = source; homeProjection.skeleton = skeleton;
  homeProjection.unavailable = state.library.unavailableBvids; homeProjection.play = play;
  projectRows("home", homeProjection, state, false);
}
function refreshHomeRows(state: Snapshot): void { if (homeProjection) projectRows("home", homeProjection, state, false); }
function renderSearchRows(state: Snapshot, search: SearchSnapshot, play: Play): void {
  searchProjection ??= createProjection(state, "search", play);
  if (!search.searchBusy && search.page === 1 && search.results !== searchProjection.videos && search.requestVersion !== committedSearchVersion) {
    searchProjection.generation++; committedSearchVersion = search.requestVersion;
  }
  searchProjection.videos = search.results; searchProjection.play = play;
  projectRows("search", searchProjection, state, true);
}
function refreshSearchRows(state: Snapshot): void { if (searchProjection) projectRows("search", searchProjection, state, true); }
function libraryEntryVideo(entry: Entry): Readonly<CommandContract.TrackSnapshotInput> {
  return entry.kind === "video" ? entry.video : { ...entry.snapshot.items[0], musicMetadata: undefined, title: entry.title, thumbnailUrl: entry.thumbnailUrl, durationSeconds: 0 };
}
function renderLibraryTrackRows(_host: HTMLElement, state: Snapshot, videos: Snapshot["library"]["favorites"], source: "favorites" | "playlist", playlistId: string, unavailable: Snapshot["library"]["unavailableBvids"], visual: LibraryDragVisual | null, handlers: LibraryDragHandlers, play: Play): void {
  const projection = source === "favorites" ? favoritesProjection ??= createProjection(state, source, play) : playlistProjection ??= createProjection(state, source, play);
  if (projection.library?.entries !== videos) projection.videos = videos.map(libraryEntryVideo);
  projection.unavailable = unavailable; projection.play = play; projection.library = { entries: videos, playlistId, visual, handlers };
  projectRows(source === "favorites" ? "favorites" : "playlist", projection, state, false);
  projectFilteredLibrary(source === "favorites" ? "favoritesFiltered" : "playlistFiltered", projection, state);
}
function renderPlaylistSearch(state: Snapshot): void {
  const { scope, terms } = readLibraryFilter(state);
  if (scope !== "playlists" || !terms.length) return;
  const playlists = state.library.playlists;
  const projection: Projection = playlistSearchProjection ??= createProjection(state, "playlistSearch", (index, selection) => {
    const hit = projection.cross?.hits[index];
    if (hit) playPlaylistEntry(hit.playlist, hit.index, selection);
  });
  if (projection.cross?.playlists !== playlists || projection.cross.terms !== terms) {
    const hits: PlaylistHit[] = [];
    let total = 0;
    for (const playlist of playlists) {
      playlist.items.forEach((entry, index) => {
        const collectionHits = libraryEntryMatch(entry, terms, playlist.name);
        if (collectionHits < 0) return;
        total++;
        if (hits.length < 200) hits.push({ playlist, entry, index, collectionHits });
      });
    }
    projection.cross = { hits, playlists, terms, total };
    projection.videos = hits.map(hit => libraryEntryVideo(hit.entry));
  }
  projection.unavailable = state.library.unavailableBvids;
  projectRows("playlistSearch", projection, state, false);
}
function playHomeTrack(source: HomeFeed, index: number, selection?: PageSelection): void {
  if (source === "ai") playListItem("recommendation", getHomeSnapshot().recommendations, index, selection);
  else playListItem(source, getHomeSnapshot()[source], index, selection);
}

function playAllWithMode(source: string, videos: readonly ReturnType<typeof libraryQueueEntries>[number][], shuffle: boolean, options?: { searchVersion?: number | null; playlistId?: string | null }): void {
  if (!videos.length) return;
  playbackCallbacks.shuffle(shuffle);
  const startIndex = shuffle ? Math.floor(Math.random() * videos.length) : 0;
  playListItem(source, videos, startIndex, options);
}

function playFavoritesAll(state: Snapshot, shuffle: boolean): void {
  playAllWithMode("favorites", libraryQueueEntries(state.library.favorites), shuffle);
}

function playPlaylistAll(state: Snapshot, shuffle: boolean): void {
  const selected = state.library.playlists.find(p => p.id === state.library.selectedPlaylistId) ?? state.library.playlists[0];
  if (!selected?.items.length) return;
  playAllWithMode("playlist", libraryQueueEntries(selected.items), shuffle, { playlistId: selected.id });
}

function playRecentAll(state: Snapshot, shuffle: boolean): void {
  playAllWithMode("recent", state.recent.items, shuffle);
}

function playCollectionAll(state: Snapshot, shuffle: boolean): void {
  const items = state.collection.items;
  if (!items.length) return;
  playAllWithMode("collection", items, shuffle, { searchVersion: state.collection.requestVersion });
}

function projectBatchBar(state: Snapshot): BatchBarModel | null {
  if (state.settings.session.panelOpen || state.library.view.biliFavoritesOpen) return null;
  const sel = readTrackSelection();
  if (!sel.scope || sel.scope === "queue") return null;
  return buildBatchActions(sel.scope);
}

function projectApplicationLists(state: Snapshot): void {
  const home = state.home;
  const aiRows = home.view.section === "ai" || home.aiHasKey === null && home.view.content.kind === "recommendations";
  const source = aiRows ? "recommendation" : "ranking";
  if (home.view.content !== projectedHomeContent || homeProjection?.source !== source) {
    projectedHomeContent = home.view.content;
    if (home.aiHasKey !== null || home.view.content.kind !== "mode") {
      const skeleton = aiRows ? home.recommendationLoading : home.loading && !home.ranking.length;
      const videos = skeleton || !aiRows && home.error ? [] : aiRows ? home.recommendations : home.ranking;
      renderHomeRows(state, videos, source, skeleton, aiRows
        ? (index, selection) => playHomeTrack("ai", index, selection) : playRankingTrack);
    }
  }
  if (home.aiHasKey !== null) {
    for (const source of ["newSongs", "forYou", "following"] as const) {
      const projection = discoveryProjections[source] ??= createProjection(state, source, (index, selection) => playHomeTrack(source, index, selection));
      if (projection.videos !== home[source]) projection.generation++;
      projection.videos = home[source];
      projection.skeleton = home.feed[source].busy && !projection.videos.length;
      projection.unavailable = state.library.unavailableBvids;
      projectRows(source, projection, state, false);
    }
    if (home.channelDetail) {
      const projection = discoveryProjections.channel ??= createProjection(state, "channel", () => {});
      const channel = home.channels[home.channel];
      if (projectedChannel !== channel) {
        projectedChannel = channel;
        projection.generation++;
        projection.videos = sortedChannel(channel);
      }
      projection.play = index => pageCallbacks.playDiscovery(sortedChannel(home.channels[home.channel]), index);
      projection.skeleton = channel.busy && !channel.tracks.length;
      projection.unavailable = state.library.unavailableBvids;
      projectRows("channel", projection, state, false);
    }
  }
  refreshHomeRows(state);
  const feed = openFeed(state), feedProjection = feed && (feed === "home" ? homeProjection : discoveryProjections[feed]);
  if (feedProjection) projectFilteredLibrary("homeFiltered", feedProjection, state);
  if (state.search.view.rowsVersion !== null && state.search.view.rowsVersion !== projectedSearchRows) {
    projectedSearchRows = state.search.view.rowsVersion;
    renderSearchRows(state, state.search, playSearchResult);
  }
  refreshSearchRows(state);
  if (state.collection.active) {
    collectionProjection ??= createProjection(state, "collection", playCollectionItem);
    if (collectionProjection.generation !== state.collection.requestVersion) collectionProjection.generation = state.collection.requestVersion;
    collectionProjection.videos = state.collection.items;
    projectRows("collection", collectionProjection, state, false);
    projectFilteredLibrary("collectionFiltered", collectionProjection, state);
  }
  if (state.settings.session.currentView === "recent") {
    recentProjection ??= createProjection(state, "recent", (index, selection) => playListItem("recent", state.recent.items, index, selection));
    if (recentProjection.recent?.items !== state.recent.items) recentProjection.videos = state.recent.items.map(normalizeTrack);
    recentProjection.recent = state.recent;
    recentProjection.play = (index, selection) => playListItem("recent", state.recent.items, index, selection);
    projectRows("recent", recentProjection, state, false);
    projectFilteredLibrary("recentFiltered", recentProjection, state);
  }
  projectLibraryLists(state);
  renderPlaylistSearch(state);
}
function playRankingTrack(index: number, selection?: PageSelection): void { playHomeTrack("ranking", index, selection); }
function initializeRootLists(): void {
  installRootListProjection(projectApplicationLists);
  installBatchBarProjection(projectBatchBar);
}

export {
  activeLibraryIndex,
  initializeRootLists,
  playCollectionAll,
  playFavoritesAll,
  playHomeTrack,
  playPlaylistAll,
  playRecentAll,
  projectBatchBar,
  renderLibraryTrackRows,
};
export type { BatchBarModel };
