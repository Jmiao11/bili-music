import { isTouch } from "../../platform/viewport.ts";
import { playbackCallbacks } from "./root-playback.ts";
import { readApplicationStore } from "../../store/application-store.ts";
import { readShellStages } from "../../app/shell-stages.ts";
import { refreshPresentation } from "../../app/presentation-refresh.ts";
import { queueDrawerRefs, resumePlayPauseButton } from "../../platform/main-window-refs.ts";
import { trapFocus } from "../../shared/focus-trap.ts";
import { isBvId, displaySongTitle, songTitle } from "../../shared/track-utils.ts";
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

let fromBar = false;
let stage: QueueDrawerStage = { hidden: true, open: false }, frame = 0;
let play: ((index: number) => void) | undefined;
let removeEntry: ((index: number) => void) | undefined;
let removeEntries: ((indexes: readonly number[]) => void) | undefined;
let clearQueue: (() => void) | undefined;
let moveEntry: ((from: number, to: number) => void) | undefined;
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
  stage = { hidden: isTouch() || !wasOpen || reducedMotion(), open: false };
  if (isTouch() && !fromBar) {
    refreshPresentation();
    document.getElementById("immersive-queue-button")?.focus({ preventScroll: true });
    return;
  }
  if (fromBar) { fromBar = false; playbackCallbacks.closeImmersive(); }
  else refreshPresentation();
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
  const { playbackDisplay: display, video, danmaku, interactions, settings, header } = readApplicationStore().getState();
  if (isTouch() && (video.menu || danmaku.menu || interactions.dialog)) return;
  if ((!display.presentation.immersiveHidden && !isTouch()) || display.audioQualityMenu || readTrackContextMenu() || !modals.library.hidden || !modals.pages.hidden) return;
  if (stage.confirming && queueDrawerRefs.confirm) trapFocus(event, queueDrawerRefs.confirm);
  if (event.key !== "Escape") return;
  if (!isTouch() && !stage.confirming && (settings.session.panelOpen || header.open || document.querySelector(".ds-listbox"))) return;
  event.preventDefault(); event.stopPropagation();
  if (stage.confirming) dismissClear();
  else if (readTrackSelection().scope === "queue" && readTrackSelection().keys.size) clearTrackSelection();
  else close();
}
function toggle(): void {
  if (!stage.hidden && (stage.open || frame !== 0)) { fromBar = false; close(); return; }
  if (!readApplicationStore().getState().playbackQueue.queue.length) return;
  cancelAnimationFrame(frame);
  document.addEventListener("keydown", keydown, true);
  if (isTouch()) {
    stage = { hidden: false, open: true };
    lastIdentity = "";
    centerOnOpen = true;
    fromBar = !readApplicationStore().getState().playbackDisplay.presentation.immersiveOpen;
    if (fromBar) playbackCallbacks.openImmersive();
    else refreshPresentation();
    return;
  }
  stage = { hidden: false, open: false, opening: true }; refreshPresentation();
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
  if (view.rows === currentRows && !centerOnOpen) return;
  currentRows = view.rows;
  if (!stage.open) return;
  const list = queueDrawerRefs.list;
  if (view.selectionMode === "mobile" && view.selectionCount === 1 && isTouch()) {
    list?.querySelector<HTMLElement>(".queue-parent[aria-selected]")?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  const block = centerOnOpen ? "center" : "nearest"; centerOnOpen = false;
  const current = view.rows.find(row => row.active);
  const identity = current ? `${current.id}:${current.entry.collection?.memberIndex ?? ""}:${current.entry.collection?.historyTrack?.bvid ?? current.entry.collection?.data.snapshot.items[current.entry.collection.memberIndex]?.bvid ?? ""}` : "";
  if (identity === lastIdentity) return;
  lastIdentity = identity;
  const heading = list?.querySelector<HTMLElement>(".queue-now");
  const members = heading?.parentElement?.querySelector<HTMLElement>(".queue-members");
  if (heading && members && list?.clientHeight && current?.entry.collection) {
    // 长合集的当前成员可能还没挂载，直接用分段标题的同一行高算位置。
    const index = current.memberIndex === -1 ? current.entry.collection.data.snapshot.items.length : current.memberIndex ?? current.entry.collection.memberIndex;
    const bottom = members.offsetTop + (index + 1) * parseFloat(getComputedStyle(heading).height);
    list.scrollTo({ top: Math.max(heading.offsetTop, bottom - list.clientHeight) });
  } else if (heading) heading.scrollIntoView({ block: "start", behavior: "instant" });
  else {
    const instant = block === "center" && list?.classList.contains("is-virtual");
    list?.querySelector<HTMLElement>("[aria-current='true']")?.scrollIntoView({ block, behavior: instant || reducedMotion() ? "auto" : "smooth" });
  }
}
function dispose(): void { fromBar = false; cancelLongPress(); cancelAnimationFrame(frame); frame = 0; document.removeEventListener("keydown", keydown, true); stage = { hidden: true, open: false }; lastIdentity = ""; centerOnOpen = false; currentRows = []; }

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
    title: displaySongTitle(songTitle(row.entry) || row.entry.bvid),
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

// 长按后批量操作栏可能恰好出现在指尖下，松手产生的点击不能落到新按钮上。
function consumeLongPress(event?: MouseEvent): boolean {
  if (!suppressRowClick) return false;
  suppressRowClick = false;
  event?.preventDefault();
  event?.stopPropagation();
  return true;
}

const queueDrawerCallbacks = Object.freeze({
  toggle, close, transition, dispose, openClear, dismissClear, confirmClear, consumeLongPress,
  resetPress() { suppressRowClick = false; },
  move(from: number, to: number) {
    moveEntry?.(from, to);
  },
  remove(index: number) {
    const list = queueDrawerRefs.list;
    const item = (position: number) => list?.querySelector(`[data-queue-index="${position}"]`)?.closest("li");
    const row = item(index);
    const restore = row?.contains(document.activeElement);
    const removedCurrent = readApplicationStore().getState().playbackQueue.currentIndex === index;
    removeEntry?.(index);
    if (!restore || row?.isConnected) return;
    const current = readApplicationStore().getState().playbackQueue.currentIndex;
    const position = removedCurrent && current >= 0 ? current : index;
    const next = item(position) ?? item(position - 1);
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
    if (consumeLongPress(event)) return;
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
    if ((event.target as Element | null)?.closest(".queue-remove, .queue-more, .queue-expand, .queue-like, .queue-dismiss")) return;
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
function installQueueDrawerPlayback(handler: (index: number) => void, remove: (index: number) => void, clear: () => void, move: (from: number, to: number) => void, batchRemove?: (indexes: readonly number[]) => void, library?: QueueDrawerLibraryPort): void { moveEntry = move; play = handler; removeEntry = remove; clearQueue = clear; removeEntries = batchRemove; libraryPort = library; }
function readQueueDrawerStage(): QueueDrawerStage { return stage; }
export { queueDrawerCallbacks, installQueueDrawerPlayback, readQueueDrawerStage, syncQueueDrawer };
