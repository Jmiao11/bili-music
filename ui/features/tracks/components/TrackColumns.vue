<script setup lang="ts">
import DynamicBackground from "../../settings/components/DynamicBackground.vue";
import type { DynamicBackgroundPresentation } from "../../settings/dynamic-background.ts";
import { RECENT_PLAY_TIME_MIN, TRACK_COLUMN_LIMITS } from "../track-column-state.ts";
import type { TrackColumnWidths } from "../track-column-state.ts";
import type { TrackColumnId } from "../track-list-model.ts";
import type { trackColumnCallbacks } from "../../../app/track-columns.ts";

const props = defineProps<{
  widths: Readonly<TrackColumnWidths>;
  drag: Readonly<{ column: string | null }>;
  callbacks: typeof trackColumnCallbacks;
  list: string;
  columns?: readonly TrackColumnId[];
  showPages?: boolean;
  playsLabel?: string;
  backdrop?: DynamicBackgroundPresentation;
}>();

const allColumns = [
  { name: "UP 主", key: "uploader", class: "column-uploader", resizable: true },
  { name: "分 P", key: "pages", class: "column-pages", resizable: true },
  { name: "添加时间", key: "added", class: "column-added", resizable: true },
  { name: "播放量", key: "plays", class: "column-play", resizable: true },
  { name: "发布日期", key: "pubdate", class: "column-pubdate", resizable: false },
  { name: "时长", key: "duration", class: "column-duration", resizable: true },
] as const;

const visibleColumns = () => {
  const { columns, showPages } = props;
  return allColumns.filter(({ key }) => key === "pages" ? showPages : !columns || columns.includes(key));
};
</script>
<template>
<div :id="`${list}-columns`" class="track-columns" @pointerdown="callbacks.pointerdown($event)" @keydown="callbacks.keydown($event)">
  <span class="column-index" aria-hidden="true">#</span><span class="column-title" aria-hidden="true">标题</span>
  <span v-for="column in visibleColumns()" :key="column.class" :class="column.class">
    <span aria-hidden="true">{{ column.key === "plays" ? playsLabel ?? column.name : column.name }}</span>
    <span v-if="column.resizable" class="column-resize" :class="{'is-column-dragging':drag.column === column.key}" title="拖动调整列宽,双击恢复默认" role="separator" aria-orientation="vertical" :aria-label="`调整${column.key === 'plays' ? playsLabel ?? column.name : column.name}列宽`" :aria-controls="list" :aria-valuenow="Math.max(widths[column.key], column.key === 'plays' && playsLabel ? RECENT_PLAY_TIME_MIN : 0)" :aria-valuemin="column.key === 'plays' && playsLabel ? RECENT_PLAY_TIME_MIN : TRACK_COLUMN_LIMITS[column.key][0]" :aria-valuemax="TRACK_COLUMN_LIMITS[column.key][1]" :data-track-column="column.key" tabindex="0"></span>
  </span>
  <DynamicBackground v-if="backdrop" :model="backdrop" sticky />
</div>
</template>
