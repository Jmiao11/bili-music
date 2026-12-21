import { readApplicationStore } from "../../store/application-store.ts";
import { readShellStages } from "../../app/shell-stages.ts";
import { refreshPresentation } from "../../app/presentation-refresh.ts";
import { queueDrawerRefs, resumePlayPauseButton } from "../../platform/main-window-refs.ts";
import { trapFocus } from "../../shared/focus-trap.ts";
import { isBvId, normalizeDisplayTitle, songTitle } from "../../shared/track-utils.ts";
import { pageCallbacks } from "../../app/root-controls.ts";
import type { BatchLibraryItem } from "../library/library-state.ts";
import type { DeepReadonly } from "../../store/state-store.ts";
import { openTrackContextMenu, readTrackContextMenu } from "../tracks/track-context-menu.ts";
import { clearTrackSelection, enterMobileTrackSelection, readTrackSelection, selectTrackRow, toggleMobileTrackSelection } from "../tracks/track-selection.ts";
import type { QueueDrawerRow, QueueDrawerStage, QueueDrawerView } from "./queue-drawer-view.ts";

type QueueDrawerLibraryPort = Readonly<{
  toggleFavorite(track: CommandContract.TrackSnapshotInput): Promise<void>;
  toggleFavoriteCollection(collection: DeepReadonly<CommandContract.LibraryCollection>): Promise<void>;
  addToPlaylist(track: CommandContract.TrackSnapshotInput): void;
  addCollectionToPlaylist(collection: DeepReadonly<CommandContract.LibraryCollection>): void;
  addBatchToPlaylist(items: readonly BatchLibraryItem[]): void;
}>;

let stage: QueueDrawerStage = { hidden: true, open: false }, frame = 0;
let play: ((index: number) => void) | undefined;
let removeEntry: ((index: number) => void) | undefined;
let removeEntries: ((indexes: readonly number[]) => void) | undefined;
let clearQueue: (() => void) | undefined;
let saveOrder: (() => void) | undefined;
let libraryPort: QueueDrawerLibraryPort | undefined;
let lastIdentity = "";
let centerOnOpen = false;
let currentRows: readonly QueueDrawerRow[] = [];
let longPressTimer: number | null = null;
let longPressOrigin: { x: number; y: number } | null = null;
let suppressRowClick = false;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
function cancelLongPress(): void {
  if (longPressTimer !== null) {
    window.clearTimeout(longPressTimer);
    longPressTimer = null;
  }
  longPressOrigin = null;
}
function close(): void {
  cancelLongPress();
  if (readTrackSelection().scope === "queue") clearTrackSelection();
  cancelAnimationFrame(frame); frame = 0;
  const wasOpen = stage.open;
  document.removeEventListener("keydown", keydown, true);
  stage = { hidden: !wasOpen || reducedMotion(), open: false }; refreshPresentation();
  const button = queueDrawerRefs.button;
  (button?.disabled ? resumePlayPauseButton : button)?.focus({ preventScroll: true });
}
function openClear(): void {
  if (!stage.open || !readApplicationStore().getState().playbackQueue.queue.length) return;
  stage = { ...stage, confirming: true }; refreshPresentation();
  queueDrawerRefs.confirm?.querySelector<HTMLButtonElement>(".queue-clear-cancel")?.focus({ preventScroll: true });
}
function dismissClear(): void {
  stage = { hidden: false, open: true }; refreshPresentation();
  const button = queueDrawerRefs.clear;
  (button?.disabled ? queueDrawerRefs.close : button)?.focus({ preventScroll: true });
}
function confirmClear(): void {
  if (!stage.confirming) return;
  clearQueue?.();
  dismissClear();
}
function keydown(event: KeyboardEvent): void {
  const modals = readShellStages();
  const display = readApplicationStore().getState().playbackDisplay;
  if (!display.presentation.immersiveHidden || display.audioQualityMenu || readTrackContextMenu() || !modals.library.hidden || !modals.pages.hidden) return;
  if (stage.confirming && queueDrawerRefs.confirm) trapFocus(event, queueDrawerRefs.confirm);
  if (event.key !== "Escape") return;
  event.preventDefault(); event.stopPropagation();
  if (stage.confirming) dismissClear();
  else if (readTrackSelection().scope === "queue" && readTrackSelection().keys.size) clearTrackSelection();
  else close();
}
function toggle(): void {
  if (!stage.hidden && (stage.open || frame !== 0)) { close(); return; }
  if (!readApplicationStore().getState().playbackQueue.queue.length) return;
  cancelAnimationFrame(frame);
  stage = { hidden: false, open: false, opening: true }; refreshPresentation();
  document.addEventListener("keydown", keydown, true);
  frame = requestAnimationFrame(() => {
    frame = 0; stage = { hidden: false, open: true }; lastIdentity = ""; centerOnOpen = true; refreshPresentation();
    queueDrawerRefs.close?.focus({ preventScroll: true });
  });
}
function transition(event: TransitionEvent): void {
  if (event.target !== queueDrawerRefs.drawer || event.propertyName !== "transform") return;
  if (stage.open) return;
  stage = { hidden: true, open: false }; refreshPresentation();
}
function syncQueueDrawer(view: QueueDrawerView): void {
  currentRows = view.rows;
  if (!stage.open) return;
  const block = centerOnOpen ? "center" : "nearest"; centerOnOpen = false;
  const current = view.rows.find(row => row.active);
  const identity = current ? `${current.id}:${current.entry.collection?.memberIndex ?? ""}:${current.entry.collection?.historyTrack?.bvid ?? current.entry.collection?.data.snapshot.items[current.entry.collection.memberIndex]?.bvid ?? ""}` : "";
  if (identity === lastIdentity) return;
  lastIdentity = identity;
  queueDrawerRefs.list?.querySelector<HTMLElement>("[aria-current='true']")?.scrollIntoView({ block, behavior: reducedMotion() ? "auto" : "smooth" });
}
function dispose(): void { cancelLongPress(); cancelAnimationFrame(frame); frame = 0; document.removeEventListener("keydown", keydown, true); stage = { hidden: true, open: false }; lastIdentity = ""; centerOnOpen = false; currentRows = []; }

function selectedQueueRows(): { indexes: number[]; batchItems: BatchLibraryItem[] } {
  const sel = readTrackSelection("queue");
  const indexes: number[] = [];
  const batchItems: BatchLibraryItem[] = [];
  currentRows.forEach((row, index) => {
    if (!sel.keys.has(String(row.id))) return;
    indexes.push(index);
    if (row.entry.collection) batchItems.push({ kind: "collection", collection: row.entry.collection.data });
    else batchItems.push({ kind: "video", track: row.entry });
  });
  return { indexes, batchItems };
}

function batchAddToPlaylist(): void {
  const { batchItems } = selectedQueueRows();
  if (batchItems.length) libraryPort?.addBatchToPlaylist(batchItems);
}

function batchRemoveFromQueue(): void {
  const { indexes } = selectedQueueRows();
  clearTrackSelection();
  if (indexes.length) removeEntries?.(indexes);
}

function openRowMenu(row: QueueDrawerRow, index: number, anchor: { x: number; y: number } | HTMLElement, opener?: HTMLElement | null): void {
  const sel = readTrackSelection("queue");
  if (!(anchor instanceof HTMLElement) && sel.keys.size >= 2 && sel.keys.has(String(row.id))) {
    openTrackContextMenu({
      kind: "batch",
      count: sel.keys.size,
      onAddToPlaylist: batchAddToPlaylist,
      onRemoveFromQueue: batchRemoveFromQueue,
      onClearSelection: clearTrackSelection,
    }, anchor, opener);
    return;
  }
  const library = readApplicationStore().getState().library;
  const col = row.entry.collection?.data;
  const favorited = col
    ? library.favorites.some(entry => entry.kind === "collection" && entry.collectionId === col.collectionId)
    : library.favoriteBvids.has(row.entry.bvid.toLowerCase());
  const bvid = col ? "" : row.entry.bvid;
  openTrackContextMenu({
    kind: "row",
    title: normalizeDisplayTitle(songTitle(row.entry) || row.entry.bvid),
    bvid,
    collection: col,
    favorited,
    unavailableReason: "",
    pageCount: 0,
    queueIndex: index,
    onPlay: () => { if (index !== readApplicationStore().getState().playbackQueue.currentIndex) play?.(index); },
    onFavorite: () => { void (col ? libraryPort?.toggleFavoriteCollection(col) : libraryPort?.toggleFavorite(row.entry)); },
    onAddToPlaylist: () => col ? libraryPort?.addCollectionToPlaylist(col) : libraryPort?.addToPlaylist(row.entry),
    onRemoveFromQueue: readApplicationStore().getState().playbackQueue.currentIndex >= 0 ? () => queueDrawerCallbacks.remove(index) : undefined,
    onShare: bvid && isBvId(bvid) ? () => pageCallbacks.shareTrack(bvid) : undefined,
    onOpenVideo: bvid && isBvId(bvid) ? () => pageCallbacks.openVideo(bvid) : undefined,
  }, anchor, opener);
}

const queueDrawerCallbacks = Object.freeze({
  toggle, close, transition, dispose, openClear, dismissClear, confirmClear,
  move(from: number, to: number) {
    if (readApplicationStore().actions.playbackQueue.moveParent(from, to)) saveOrder?.();
  },
  remove(index: number) {
    const list = queueDrawerRefs.list;
    const row = list?.children[index];
    const restore = row?.contains(document.activeElement);
    const removedCurrent = readApplicationStore().getState().playbackQueue.currentIndex === index;
    removeEntry?.(index);
    if (!restore || row?.isConnected) return;
    const current = readApplicationStore().getState().playbackQueue.currentIndex;
    const position = removedCurrent && current >= 0 ? current : index;
    const next = list?.children[position] ?? list?.children[position - 1];
    const remove = next?.querySelector<HTMLButtonElement>(".queue-parent:not(.is-current) .queue-remove");
    const target = remove ?? next?.querySelector<HTMLButtonElement>(".queue-track") ?? queueDrawerRefs.close;
    // Focusing the play button reveals the sibling remove button for keyboard navigation.
    if (target?.matches(".queue-remove")) next?.querySelector<HTMLButtonElement>(".queue-track")?.focus({ preventScroll: true });
    target?.focus({ preventScroll: true });
    if (target && list && next) {
      const bounds = list.getBoundingClientRect(), item = target.getBoundingClientRect();
      if (item.top < bounds.top || item.bottom > bounds.bottom) target.scrollIntoView({ block: "nearest" });
    }
  },
  choose(index: number, event?: MouseEvent) {
    if (suppressRowClick) {
      suppressRowClick = false;
      event?.preventDefault();
      return;
    }
    const row = currentRows[index];
    if (row && event && event.detail > 1) {
      event.preventDefault();
      return;
    }
    const ids = currentRows.map(item => String(item.id));
    if (row && event && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      event.preventDefault();
      selectTrackRow("queue", ids, String(row.id), index, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey });
      return;
    }
    const selection = readTrackSelection("queue");
    if (row && selection.mode === "mobile") {
      event?.preventDefault();
      toggleMobileTrackSelection("queue", String(row.id), index);
      return;
    }
    if (!row) return;
    event?.preventDefault();
    selectTrackRow("queue", ids, String(row.id), index, { ctrl: false, shift: false });
    play?.(index);
  },
  more(row: QueueDrawerRow, index: number, event: MouseEvent) {
    const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    if (trigger) openRowMenu(row, index, trigger, trigger);
  },
  contextMenu(row: QueueDrawerRow, index: number, event: MouseEvent) {
    openRowMenu(row, index, { x: event.clientX, y: event.clientY });
  },
  pointerDown(row: QueueDrawerRow, index: number, event: PointerEvent) {
    if (event.button !== 0 || !(event.pointerType === "touch" || (typeof window !== "undefined" && window.innerWidth <= 760))) return;
    if ((event.target as Element | null)?.closest(".queue-remove, .queue-more, .queue-expand")) return;
    cancelLongPress();
    longPressOrigin = { x: event.clientX, y: event.clientY };
    longPressTimer = window.setTimeout(() => {
      longPressTimer = null;
      longPressOrigin = null;
      suppressRowClick = true;
      enterMobileTrackSelection("queue", String(row.id), index);
    }, 450);
  },
  pointerMove(event: PointerEvent) {
    if (!longPressOrigin) return;
    if (Math.hypot(event.clientX - longPressOrigin.x, event.clientY - longPressOrigin.y) > 8) cancelLongPress();
  },
  pointerEnd: cancelLongPress,
  batchAddToPlaylist,
  batchRemoveFromQueue,
  clearSelection: clearTrackSelection,
});
function installQueueDrawerPlayback(handler: (index: number) => void, remove: (index: number) => void, clear: () => void, save: () => void, batchRemove?: (indexes: readonly number[]) => void, library?: QueueDrawerLibraryPort): void { saveOrder = save; play = handler; removeEntry = remove; clearQueue = clear; removeEntries = batchRemove; libraryPort = library; }
function readQueueDrawerStage(): QueueDrawerStage { return stage; }
export { queueDrawerCallbacks, installQueueDrawerPlayback, readQueueDrawerStage, syncQueueDrawer };
