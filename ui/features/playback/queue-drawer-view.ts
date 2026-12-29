import type { PlaybackQueueSnapshot } from "./playback-queue-state.ts";
import type { TrackSelectionState } from "../tracks/track-selection.ts";

type QueueDrawerStage = Readonly<{ hidden: boolean; open: boolean; opening?: true; confirming?: true }>;
type Entry = PlaybackQueueSnapshot["queue"][number];
type QueueDrawerRow = Readonly<{ id: number; entry: Entry; active: boolean; memberIndex?: number; selected?: boolean }>;

// 触屏用半个曲目行高作单位，分段标题、展开的每个成员各占一格。索引始终指向原队列。
// 桌面按像素计算，合集成员高度与父行不同，窄窗的合集父行也更矮。
function queueLayout(rows: readonly QueueDrawerRow[], expanded: (row: QueueDrawerRow) => boolean, embedded: boolean, rowHeight: number, groupHeight: number) {
  const memberHeight = embedded ? 1 : 36;
  let height = 0, activeTop = 0;
  const entries = rows.map((row, index) => {
    const top = height;
    const heading = !embedded ? "" : row.active ? "正在播放" : rows[index - 1]?.active ? "接下来" : "";
    const group = row.entry.collection && expanded(row) ? row.entry.collection : undefined;
    const members = group?.data.snapshot.items ?? [];
    const history = row.active && row.memberIndex === -1 ? group?.historyTrack : null;
    if (row.active) activeTop = top;
    height += (heading ? 1 : 0) + (row.entry.collection ? groupHeight : rowHeight);
    height += (members.length + (history ? 1 : 0)) * memberHeight;
    return { top, bottom: height, row, index, heading, members, history };
  });
  return { entries, current: activeTop, height, rowHeight, memberHeight, embedded };
}

function queueWindow(layout: ReturnType<typeof queueLayout>, top: number, size: number, pinned?: number, focus?: { id: number; index: number }) {
  // 边缘滚动时保留被拖的那一行，否则手指离开原窗口就会丢掉拖动源。
  const { rowHeight, memberHeight, entries } = layout;
  const focused = focus && (entries.find(item => item.row.id === focus.id)?.index ?? focus.index);
  const buffer = rowHeight * 4;
  const start = Math.max(0, Math.min(top, layout.height - size) - buffer), end = top + size + buffer;
  const items = [];
  let cursor = 0;
  for (const item of layout.entries) {
    const { row, members, history, bottom } = item;
    // Tab 从两端进入列表，焦点滚出视口后仍可前后移动，移除时也能找到邻项。
    const keyboard = !layout.embedded && (item.index === 0 || item.index === entries.length - 1 || (focused !== undefined && Math.abs(item.index - focused) <= 1));
    if ((bottom <= start || item.top >= end) && !row.active && row.id !== pinned && !keyboard) continue;
    const memberTop = bottom - (members.length + (history ? 1 : 0)) * memberHeight;
    const before = Math.min(members.length, Math.max(0, Math.floor((start - memberTop) / memberHeight)));
    const after = Math.min(members.length, Math.max(0, Math.floor((memberTop + members.length * memberHeight - end) / memberHeight)));
    // 快照里没有的历史曲目在最后一格，不能随着可见窗口提前出现。
    const hideHistory = history && bottom > end;
    items.push({ ...item, gap: item.top - cursor, before, after: hideHistory ? after + 1 : after, history: hideHistory ? null : history, members: before || after ? members.slice(before, members.length - after) : members });
    cursor = bottom;
  }
  return { items, tail: layout.height - cursor };
}
function sameDisplay(a: Entry, b: Entry): boolean {
  if (a === b) return true;
  if (a.bvid !== b.bvid || a.entryId !== b.entryId || a.title !== b.title || a.uploader !== b.uploader ||
      a.musicMetadata?.title !== b.musicMetadata?.title || a.musicMetadata?.artist !== b.musicMetadata?.artist ||
      a.thumbnailUrl !== b.thumbnailUrl || a.durationSeconds !== b.durationSeconds) return false;
  const x = a.collection, y = b.collection;
  return x === y || (!!x && !!y && x.data.title === y.data.title && x.data.videoCount === y.data.videoCount &&
    x.memberIndex === y.memberIndex && x.historyTrack?.bvid === y.historyTrack?.bvid &&
    x.historyTrack?.title === y.historyTrack?.title && x.data.snapshot.items === y.data.snapshot.items);
}
function createQueueDrawerProjection() {
  let previous: PlaybackQueueSnapshot | undefined, previousSelection: TrackSelectionState | undefined, nextId = 0;
  let model: { rows: readonly QueueDrawerRow[]; stage: QueueDrawerStage; count: number; hasCurrent: boolean; shuffle: boolean; selectionCount: number; selectionMode: TrackSelectionState["mode"]; batchVisible: boolean; playing: boolean };
  return (queue: PlaybackQueueSnapshot, stage: QueueDrawerStage, selection?: TrackSelectionState, playing = false) => {
    const selKeys = selection?.scope === "queue" ? selection.keys : undefined;
    const selMode = selection?.scope === "queue" ? selection.mode : "none";
    const selCount = selKeys?.size ?? 0;
    const batchVisible = selMode === "mobile" ? selCount > 0 : selCount >= 2 || Boolean(selection?.scope === "queue" && selection.explicit && selCount >= 1);
    const sameSelection = previousSelection === selection || (!selCount && !(previousSelection?.scope === "queue" && previousSelection.keys.size));
    if (previous?.queue === queue.queue && previous.currentIndex === queue.currentIndex && sameSelection) {
      if (model.stage !== stage || model.shuffle !== queue.shuffle || model.playing !== playing) model = { ...model, stage, shuffle: queue.shuffle, playing };
      return model;
    }
    if (previous?.queue === queue.queue && sameSelection) {
      const rows = model.rows.slice();
      for (const i of [previous.currentIndex, queue.currentIndex]) {
        if (rows[i]) rows[i] = { ...rows[i], active: i === queue.currentIndex };
      }
      previous = queue;
      return model = { ...model, rows, stage, shuffle: queue.shuffle, hasCurrent: queue.currentIndex >= 0, playing };
    }
    const old = model?.rows ?? [], byEntry = new Map<Entry, QueueDrawerRow>();
    previous?.queue.forEach((entry, index) => { if (!byEntry.has(entry)) byEntry.set(entry, old[index]); });
    const claimed = new Set<number>(), seen = new Set<Entry>();
    const matches = queue.queue.map(entry => {
      if (seen.has(entry)) return null; // Repeated references represent separate occurrences.
      seen.add(entry);
      const row = byEntry.get(entry);
      if (row) claimed.add(row.id);
      return row;
    });
    const rows = queue.queue.map((entry, i) => {
      let match = matches[i];
      const peer = old[i];
      if (match === undefined && peer && !claimed.has(peer.id) && (entry.entryId && peer.entry.entryId
        ? entry.entryId === peer.entry.entryId : entry.bvid.toLowerCase() === peer.entry.bvid.toLowerCase())) match = peer;
      const active = i === queue.currentIndex;
      const id = match?.id ?? ++nextId;
      const selected = Boolean(selKeys?.has(String(id)));
      if (match && match.active === active && Boolean(match.selected) === selected && sameDisplay(match.entry, entry)) return match;
      const group = entry.collection;
      const memberIndex = group?.historyTrack ? group.data.snapshot.items.findIndex(member => member.bvid === group.historyTrack?.bvid) : group?.memberIndex;
      return { id, entry, active, memberIndex, selected };
    });
    previous = queue;
    previousSelection = selection;
    return model = { rows, stage, count: rows.length, shuffle: queue.shuffle, hasCurrent: queue.currentIndex >= 0, selectionCount: selCount, selectionMode: selMode, batchVisible, playing };
  };
}
export { createQueueDrawerProjection, queueLayout, queueWindow };
export type { QueueDrawerStage, QueueDrawerRow };
export type QueueDrawerView = ReturnType<ReturnType<typeof createQueueDrawerProjection>>;
