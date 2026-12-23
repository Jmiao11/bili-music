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
  id: number;
  anchor: HTMLElement | Readonly<{ x: number; y: number }>;
  opener: HTMLElement | null;
  payload: TrackRowContextPayload | TrackBatchContextPayload | { kind: "player"; title: string };
}>;

let menuState: TrackContextMenuState | null = null;
let menuId = 0;

function closeTrackContextMenu(): void {
  if (!menuState) return;
  menuState = null;
  refreshPresentation();
}

/** 按钮触发传元素，菜单紧贴按钮并可再次点击收起；右键传指针坐标。 */
function openTrackContextMenu(
  payload: TrackContextMenuState["payload"],
  anchor: TrackContextMenuState["anchor"],
  opener: HTMLElement | null = null,
): void {
  if (anchor instanceof HTMLElement && menuState?.anchor === anchor) { closeTrackContextMenu(); return; }
  menuState = { id: ++menuId, anchor, opener, payload };
  if (payload.kind !== "batch" && !(payload.kind === "row" && payload.collection)) {
    const store = readApplicationStore();
    const bv = payload.kind === "player" ? store.getState().playbackDisplay.renderedTrack.actionTrack?.bvid : payload.bvid;
    if (bv) void store.actions.interactions.inspect(bv);
  }
  refreshPresentation();
}

function readTrackContextMenu(): TrackContextMenuState | null {
  return menuState;
}

export {
  closeTrackContextMenu,
  openTrackContextMenu,
  readTrackContextMenu,
};
