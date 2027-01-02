<script lang="ts">
import { defineComponent, h, onBeforeUnmount, shallowRef, watch } from "vue";
import type { PropType } from "vue";
import TrackList from "./TrackList.vue";
import TrackRow from "./TrackRow.vue";
import PlaylistList from "../../library/components/PlaylistList.vue";
import type { PlaylistListModel, TrackListModel } from "../root-lists.ts";
import { GROUP_HEAD_HEIGHT, virtualThreshold, bindVirtualWindow, estimatedRowHeightPx } from "../virtual-window.ts";
import type { VirtualWindowRange } from "../virtual-window.ts";
import { bindRowGestures } from "../../../shared/row-gestures.ts";

export default defineComponent({
  inheritAttrs: false,
  props: {
    shown: Boolean,
    firstRow: Number,
    virtualize: { type: Boolean, default: true },
    onHost: { type: Function as PropType<(node: HTMLUListElement | null) => void>, required: false },
    model: { type: Object as PropType<TrackListModel | PlaylistListModel>, required: true },
  },
  setup(props, { attrs }) {
    const virtualRange = shallowRef<VirtualWindowRange | null>(null);
    const pinned = shallowRef<number>();
    const pin = (row: HTMLElement | null) => { pinned.value = row ? Number(row.querySelector<HTMLElement>("[data-library-index]")!.dataset.libraryIndex) : undefined; };
    let hostNode: HTMLUListElement | null = null;
    let disposeVirtual: (() => void) | null = null;
    let stopGestures: (() => void) | null = null;

    const totalRows = () => (props.model.kind === "tracks" && !props.model.skeleton ? props.model.rows.length : 0);

    const syncVirtual = () => {
      disposeVirtual?.();
      disposeVirtual = null;
      if (!hostNode || props.firstRow !== undefined || !props.virtualize || totalRows() <= virtualThreshold()) {
        virtualRange.value = null;
        return;
      }
      disposeVirtual = bindVirtualWindow(hostNode, totalRows, range => {
        virtualRange.value = range;
      });
    };

    watch([() => props.firstRow, () => props.virtualize, totalRows], syncVirtual);

    onBeforeUnmount(() => {
      disposeVirtual?.();
      disposeVirtual = null;
    });

    /** 没渲染的行用等高的空白顶上，分段标题的高度也算在内。 */
    const spacer = (rows: TrackListModel["rows"], rowHeight: number) =>
      h("li", { class: "library-filter-spacer", role: "presentation", "aria-hidden": "true", style: { height: rows.length * rowHeight + rows.filter(row => row.group).length * GROUP_HEAD_HEIGHT + "px" } });

    return () => {
      const { model, firstRow } = props;
      let content;
      if (model.kind === "tracks" && (model.skeleton || model.rows.length)) {
        if (firstRow !== undefined && model.rows.length > 48) {
          const rowHeight = estimatedRowHeightPx(hostNode);
          const start = Math.min(firstRow, model.rows.length - 48), end = start + 48;
          content = [spacer(model.rows.slice(0, start), rowHeight), h(TrackList, { rows: model.rows.slice(start, end), skeleton: false }), spacer(model.rows.slice(end), rowHeight)];
        } else if (virtualRange.value && model.rows.length > virtualThreshold()) {
          const start = Math.min(virtualRange.value.start, model.rows.length);
          const end = Math.min(virtualRange.value.end, model.rows.length);
          const rowHeight = virtualRange.value.rowHeight;
          const rows = model.rows.slice(start, end);
          if (rows[0]?.draggable && rows[0].selectionMode === "mobile") {
            // 拖动行和窗口内的行必须是同级的带键节点，跨过占位行时才能保留原节点。
            const index = pinned.value;
            if (index !== undefined && model.rows[index]) {
              if (index < start) rows.unshift(model.rows[index]);
              if (index >= end) rows.push(model.rows[index]);
            }
            content = [];
            let at = 0;
            for (const row of rows) {
              if (row.index > at) content.push(spacer(model.rows.slice(at, row.index), rowHeight));
              content.push(h(TrackRow, { key: row.key, row }));
              at = row.index + 1;
            }
            if (at < model.rows.length) content.push(spacer(model.rows.slice(at), rowHeight));
          } else content = [
            ...(start > 0 ? [spacer(model.rows.slice(0, start), rowHeight)] : []),
            h(TrackList, { rows, skeleton: false }),
            ...(end < model.rows.length ? [spacer(model.rows.slice(end), rowHeight)] : []),
          ];
        } else {
          content = [h(TrackList, { rows: model.rows, skeleton: model.skeleton })];
        }
      } else if (model.kind === "playlists" && model.rows.length) {
        content = [h(PlaylistList, { rows: model.rows, shown: props.shown })];
      }
      return h("ul", {
        ...attrs,
        ref: (node: unknown) => {
          const next = node as HTMLUListElement | null;
          if (hostNode !== next) {
            stopGestures?.();
            hostNode = next;
            stopGestures = next && bindRowGestures(next, ".track-row", pin);
            syncVirtual();
          }
          props.onHost?.(next);
        },
      }, content);
    };
  },
});
</script>
