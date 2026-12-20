<script lang="ts">
import { defineComponent, h, onBeforeUnmount, shallowRef, watch } from "vue";
import type { PropType } from "vue";
import TrackList from "./TrackList.vue";
import PlaylistList from "../../library/components/PlaylistList.vue";
import type { PlaylistListModel, TrackListModel } from "../root-lists.ts";
import { VIRTUAL_THRESHOLD, bindVirtualWindow, estimatedRowHeightPx } from "../virtual-window.ts";
import type { VirtualWindowRange } from "../virtual-window.ts";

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

    const totalRows = () => (props.model.kind === "tracks" && !props.model.skeleton ? props.model.rows.length : 0);

    const syncVirtual = () => {
      disposeVirtual?.();
      disposeVirtual = null;
      if (!hostNode || props.firstRow !== undefined || !props.virtualize || totalRows() <= VIRTUAL_THRESHOLD) {
        virtualRange.value = null;
        return;
      }
      disposeVirtual = bindVirtualWindow(hostNode, totalRows, range => {
        virtualRange.value = range;
      });
    };

    watch(() => [props.firstRow, props.virtualize, totalRows()] as const, syncVirtual);

    onBeforeUnmount(() => {
      disposeVirtual?.();
      disposeVirtual = null;
    });

    const spacer = (rows: number, rowHeight: number) =>
      h("li", { class: "library-filter-spacer", role: "presentation", "aria-hidden": "true", style: { height: rows * rowHeight + "px" } });

    return () => {
      const { model, firstRow } = props;
      let content;
      if (model.kind === "tracks" && (model.skeleton || model.rows.length)) {
        if (firstRow !== undefined && model.rows.length > 48) {
          const rowHeight = estimatedRowHeightPx(hostNode);
          const start = Math.min(firstRow, model.rows.length - 48), end = start + 48;
          content = [spacer(start, rowHeight), h(TrackList, { rows: model.rows.slice(start, end), skeleton: false }), spacer(model.rows.length - end, rowHeight)];
        } else if (virtualRange.value && model.rows.length > VIRTUAL_THRESHOLD) {
          const start = Math.min(virtualRange.value.start, model.rows.length);
          const end = Math.min(virtualRange.value.end, model.rows.length);
          const rowHeight = virtualRange.value.rowHeight;
          content = [
            ...(start > 0 ? [spacer(start, rowHeight)] : []),
            h(TrackList, { rows: model.rows.slice(start, end), skeleton: false }),
            ...(end < model.rows.length ? [spacer(model.rows.length - end, rowHeight)] : []),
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
            hostNode = next;
            syncVirtual();
          }
          props.onHost?.(next);
        },
      }, content);
    };
  },
});
</script>
