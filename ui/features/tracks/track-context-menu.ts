import { readApplicationStore } from "../../store/application-store.ts";
import { refreshPresentation } from "../../app/presentation-refresh.ts";
import type { DeepReadonly } from "../../store/state-store.ts";

export type TrackRowContextPayload = Readonly<{
  kind: "row";
  title: string;
  bvid: string;
  collection?: DeepReadonly<CommandContract.LibraryCollection>;
  favorited: boolean;
  unavailableReason: string;
  pageCount: number;
  playlistId?: string;
  queueIndex?: number;
  onPlay(): void;
  onQueueNext?(): void;
  onFavorite(): void;
  onAddToPlaylist(): void;
  onRemoveFromPlaylist?(): void;
  onRemoveFromQueue?(): void;
  onOpenPages?(): void;
  onOpenCollection?(): void;
  onShare?(): void;
  onOpenVideo?(): void;
}>;

export type TrackBatchContextPayload = Readonly<{
  kind: "batch";
  count: number;
  onAddToPlaylist(): void;
  onAddToQueue?(): void;
  onUnfavorite?(): void;
  onRemoveFromPlaylist?(): void;
  onRemoveFromQueue?(): void;
  onClearSelection(): void;
}>;

export type TrackContextMenuState = Readonly<{
  position: Readonly<{ left: number; top: number }>;
  payload: TrackRowContextPayload | TrackBatchContextPayload | { kind: "player"; title: string };
}>;

let menuState: TrackContextMenuState | null = null;
let menuNode: HTMLElement | null = null;
let openerNode: HTMLElement | null = null;
let teardown: (() => void) | null = null;

function clampPosition(clientX: number, clientY: number): Readonly<{ left: number; top: number }> {
  const estWidth = 204;
  const estHeight = 412;
  const margin = 8;
  const vw = typeof window !== "undefined" ? window.innerWidth || 1024 : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight || 768 : 768;
  const left = Math.max(margin, Math.min(clientX, vw - estWidth - margin));
  const top = Math.max(margin, Math.min(clientY, vh - estHeight - margin));
  return { left, top };
}

function menuItems(): HTMLButtonElement[] {
  if (!menuNode) return [];
  return [...menuNode.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
}

function closeTrackContextMenu(restoreFocus = false): void {
  if (!menuState && !teardown) return;
  teardown?.();
  teardown = null;
  menuState = null;
  const opener = openerNode;
  openerNode = null;
  refreshPresentation();
  if (restoreFocus && opener?.isConnected) opener.focus();
}

function onOutsidePointerDown(event: Event): void {
  const target = event.target as Node | null;
  if (target && (menuNode?.contains(target) || openerNode?.contains(target))) return;
  closeTrackContextMenu(false);
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (!menuState) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeTrackContextMenu(true);
    return;
  }
  if (event.key === "Tab") {
    closeTrackContextMenu(false);
    return;
  }
  const items = menuItems();
  if (!items.length) return;
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  let next = -1;
  if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
  else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = items.length - 1;
  if (next >= 0) {
    event.preventDefault();
    items[next].focus();
  }
}

function onViewportChange(event: Event): void {
  if (event.target === menuNode) return;
  closeTrackContextMenu(false);
}

function openTrackContextMenu(
  payload: TrackContextMenuState["payload"],
  anchor: { x: number; y: number } | HTMLElement,
  opener?: HTMLElement | null,
): void {
  if (teardown) {
    teardown();
    teardown = null;
  }
  let x: number;
  let y: number;
  if (anchor instanceof HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    x = rect.right - 204;
    y = rect.bottom + 4;
    openerNode = opener ?? anchor;
  } else {
    x = anchor.x;
    y = anchor.y;
    openerNode = opener ?? null;
  }
  menuState = { position: clampPosition(x, y), payload };
  const doc = document;
  const win = window;
  doc.addEventListener("pointerdown", onOutsidePointerDown, true);
  doc.addEventListener("keydown", onMenuKeydown, true);
  win.addEventListener("resize", onViewportChange);
  win.addEventListener("scroll", onViewportChange, true);
  teardown = () => {
    doc.removeEventListener("pointerdown", onOutsidePointerDown, true);
    doc.removeEventListener("keydown", onMenuKeydown, true);
    win.removeEventListener("resize", onViewportChange);
    win.removeEventListener("scroll", onViewportChange, true);
  };
  if (payload.kind !== "batch" && !(payload.kind === "row" && payload.collection)) {
    const store = readApplicationStore();
    const bv = payload.kind === "player" ? store.getState().playbackDisplay.renderedTrack.actionTrack?.bvid : payload.bvid;
    if (bv) void store.actions.interactions.inspect(bv);
  }
  refreshPresentation();
  menuItems()[0]?.focus();
}

function bindTrackContextMenuRef(element: HTMLElement | null): void {
  menuNode = element;
}

function readTrackContextMenu(): TrackContextMenuState | null {
  return menuState;
}

export {
  bindTrackContextMenuRef,
  closeTrackContextMenu,
  openTrackContextMenu,
  readTrackContextMenu,
};
