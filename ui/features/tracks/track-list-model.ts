import type { ApplicationSnapshot } from "../../store/application-store.ts";

export type TrackColumnId = "uploader" | "added" | "plays" | "pubdate" | "duration";
export type PageSelection = { startPage?: CommandContract.VideoPage; pages?: CommandContract.VideoPage[] };
export type TrackRowModel = Readonly<{
  creatorTitle?: string;
  /** 这一行前面的分段标题，只有最近播放用。 */
  group?: string;
  /** 最近播放里分 P 视频听到哪一 P。 */
  partText?: string;
  titleParts?: readonly import("../library/library-entry.ts").TitlePart[];
  collectionHits?: number;
  fromPlaylist?: string;
  removedFromSource: boolean;
  filterDragDisabled?: boolean;
  localArtwork?: boolean;
  collection?: import("../library/library-entry.ts").CollectionEntry;
  key: string; index: number; search: boolean; video: Readonly<CommandContract.TrackSnapshotInput & { playCount?: number | null; pubdate?: number | null }>;
  playCountText: string; pubdateText: string; addedAt?: string; showUploader?: boolean; active: boolean; playing?: boolean; batch?: boolean; selected?: boolean; selectionMode?: "none" | "desktop" | "mobile";
  favorited: boolean; pageCount: number; unavailableReason: string;
  durationText?: string; thumbnailSrc?: string;
  playPagesVersion?: number; badgePagesVersion?: number; pageCountBvid?: string; onBadgeNode?(node: HTMLButtonElement | null): void;
  cached?: boolean; needsNetwork?: boolean;
  showPlayCount?: boolean; showPubdate?: boolean; playlistId?: string; draggable?: boolean; dragClass?: string;
  onRemove?(): void; onCapture?(event: MouseEvent): void;
  onDragStart?(event: DragEvent): void; onDragOver?(event: DragEvent): void; onDragLeave?(event: DragEvent): void; onDrop?(event: DragEvent): void; onDragEnd?(): void;
  onNodes(item: HTMLElement | null, button: HTMLButtonElement | null): void;
  onClick(event: MouseEvent): void; onDoubleClick(event: MouseEvent): void;
  onPlayNow?(): void;
  onMore?(event: MouseEvent): void;
  onContextMenu?(event: MouseEvent): void;
  onPointerDown?(event: PointerEvent): void;
  onPointerMove?(event: PointerEvent): void;
  onPointerEnd?(): void;
  /** 手机左滑的第二个按钮；full 表示可以一直滑到底直接执行。 */
  swipe?: Readonly<{ label: string; icon: "favorite" | "remove" | "delete"; full: boolean }>;
  onSwipe?(): void;
  onQueueNext(): void; onBadge(): void; onFavorite(): void; onAdd(): void;
}>;

export type LibraryDragVisual = Readonly<{ sourceKey: string | null; targetKey: string | null; direction: "before" | "after" | null; touched: ReadonlySet<string> }>;
export type LibraryDragHandlers = Readonly<{ capture(event: MouseEvent): void; start(event: DragEvent, index: number, key: string): void; over(event: DragEvent, index: number, key: string): void; leave(event: DragEvent, key: string): void; drop(event: DragEvent, index: number): void; end(): void }>;
/** meta 是卡片第二行：「12 首 · 7 小时 50 分」，关联歌单写更新时间。 */
export type PlaylistRowModel = Readonly<{ linked: boolean; meta: string; key: string; name: string; count: number; selected: boolean; dragClass?: string; handlers: LibraryDragHandlers | null; localArtwork?: boolean; index: number; items: ApplicationSnapshot["library"]["favorites"]; start: number; onPlay(): void; onChoose(): void }>;
