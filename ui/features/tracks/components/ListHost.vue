<script lang="ts">
import { defineComponent, h, onBeforeUnmount, shallowRef, watch } from "vue";
import type { PropType } from "vue";
import TrackList from "./TrackList.vue";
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
          content = [
            ...(start > 0 ? [spacer(model.rows.slice(0, start), rowHeight)] : []),
            h(TrackList, { rows: model.rows.slice(start, end), skeleton: false }),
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
            stopGestures = next && bindRowGestures(next, ".track-row");
            syncVirtual();
          }
          props.onHost?.(next);
        },
      }, content);
    };
  },
});
</script>
