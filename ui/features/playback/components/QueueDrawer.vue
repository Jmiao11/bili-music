<script setup lang="ts">
import { computed, h, onBeforeUnmount, onBeforeUpdate, reactive, ref, shallowRef, watch, type ComponentPublicInstance } from "vue";
import { estimatedRowHeightPx } from "../../tracks/virtual-window.ts";
import { isMobile, isNarrow, isTouch } from "../../../platform/viewport.ts";
import { bindRowGestures, closeSwipe, setFullSwipe } from "../../../shared/row-gestures.ts";
import { swipeButton } from "../../tracks/row-swipe.ts";
import { queueLayout, queueWindow, type QueueDrawerView, type QueueDrawerRow as Row } from "../queue-drawer-view.ts";
import type { queueDrawerCallbacks } from "../queue-drawer.ts";
import { vScrim, vSheet } from "../../../shared/sheet.ts";
import type { PlaybackCallbacks, PlaybackControls } from "../root-playback.ts";
import type { mainWindowRefs } from "../../../platform/main-window-refs.ts";
import { rowDragHandlers } from "../../../shared/controller-runtime.ts";
import { displaySongTitle, songTitle } from "../../../shared/track-utils.ts";
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsEmpty from "../../../shared/DsEmpty.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import TrackBatchBar from "../../tracks/components/TrackBatchBar.vue";
import QueueDrawerRow from "./QueueDrawerRow.vue";

const props = defineProps<{
  embedded?: boolean; currentTrack?: CommandContract.TrackSnapshotInput | null; sourceLabel?: string;
  playback?: PlaybackControls; modes?: PlaybackCallbacks; model: QueueDrawerView;
  callbacks: typeof queueDrawerCallbacks; refs: typeof mainWindowRefs; cached?: ReadonlySet<string>;
}>();
const expanded = reactive(new Map<number, boolean>());
const isExpanded = (row: Row) => expanded.get(row.id) ?? row.active;
const toggle = (row: Row) => expanded.set(row.id, !isExpanded(row));
const source = ref<string | null>(null), target = ref<string | null>(null);
const direction = ref<"before" | "after" | null>(null);
let suppressUntil = 0;
function resetDrag() { source.value = null; target.value = null; direction.value = null; }
const drag = rowDragHandlers({
  suppressed: () => source.value !== null || performance.now() < suppressUntil,
  blocked: () => props.model.shuffle || !props.model.stage.open || props.model.selectionMode === "mobile" && !isMobile(),
  start(_index, key) { source.value = key; target.value = direction.value = null; },
  source() {
    if (props.model.shuffle || !props.model.stage.open || source.value === null) return null;
    const index = props.model.rows.findIndex(row => String(row.id) === source.value);
    return index < 0 ? null : index;
  },
  target: () => target.value,
  hover(key, side) { target.value = key; direction.value = side; },
  finish() { if (source.value !== null) suppressUntil = performance.now() + 400; resetDrag(); },
  move: props.callbacks.move,
});
onBeforeUpdate(() => {
  if (props.model.stage.hidden) expanded.clear();
  if (!props.model.stage.open || props.model.shuffle) resetDrag();
});
const phone = isMobile(), touch = isTouch();
// 触屏只保留打开过的一屏虚拟行。队列或当前曲目变了，隐藏时不再保留。
const keepRows = shallowRef(false);
watch([() => props.model.rows, () => props.model.stage.open], ([rows, open], [before, wasOpen]) => {
  if (props.embedded && wasOpen && !open) closeSwipe();
  if (open || rows !== before) keepRows.value = !!props.embedded && open;
});
const rowHeight = shallowRef(props.embedded ? 2 : estimatedRowHeightPx());
const groupHeight = shallowRef(rowHeight.value);
function measureDesktop() {
  rowHeight.value = estimatedRowHeightPx();
  groupHeight.value = isNarrow() ? 54 : rowHeight.value; // mobile.css 的合集父行
}
const layout = computed(() => queueLayout(props.model.rows, isExpanded, !!props.embedded, rowHeight.value, groupHeight.value));
const virtual = computed(() => !!props.embedded || (!props.model.stage.hidden && layout.value.height > 200 * rowHeight.value));
const pinned = shallowRef<number>(), focus = shallowRef<{ id: number; index: number }>();
const top = shallowRef(0), size = shallowRef(16 * rowHeight.value);
const visible = computed(() => queueWindow(layout.value, top.value, virtual.value ? size.value : Infinity, pinned.value ?? Number(source.value), focus.value));
const height = (units: number) => props.embedded ? `calc(var(--ds-row-mobile) * ${units / 2})` : `${units}px`;
const pin = (row: HTMLElement | null) => { pinned.value = row ? Number(row.dataset.id) : undefined; };
function focusRow() {
  const row = document.activeElement?.closest<HTMLElement>(".queue-parent");
  const track = row?.querySelector<HTMLElement>(".queue-track");
  if (row && track) focus.value = { index: Number(track.dataset.queueIndex), id: Number(row.dataset.id) };
}
let unit = props.embedded ? 31 : 1;
function scroll() {
  // 每三行更新一次，前后各有四行缓冲。
  const step = rowHeight.value * 3;
  if (listNode) top.value = Math.floor(listNode.scrollTop / unit / step) * step;
}
watch(() => !props.model.stage.hidden && virtual.value, (open, _, cleanup) => {
  focus.value = undefined;
  if (!open || !listNode) return;
  if (!props.embedded) measureDesktop();
  if (props.embedded) top.value = layout.value.current;
  else if (props.model.stage.opening) top.value = Math.max(0, layout.value.current - size.value / 2);
  else {
    // 展开合集或插入歌曲刚好启用虚拟列表时，沿用切换前的位置和焦点行。
    scroll();
    focusRow();
  }
  if (typeof ResizeObserver !== "function") return;
  const resize = new ResizeObserver(() => {
    if (!listNode?.clientHeight) return;
    if (props.embedded) {
      const row = listNode.querySelector<HTMLElement>(".queue-parent");
      if (!row) return;
      unit = parseFloat(getComputedStyle(row).height) / 2;
    } else {
      measureDesktop();
    }
    size.value = Math.ceil(listNode.clientHeight / unit);
    scroll();
  });
  resize.observe(listNode);
  cleanup(() => resize.disconnect());
});
const SwipeActions = ({ next, remove }: { next?: () => void; remove?: () => void }) => h("span", { ref: node => setFullSwipe(node, remove), class: "row-swipe", "data-full": String(Boolean(remove)), "aria-hidden": "true" }, [
  ...(next ? [swipeButton("queueNext", "下一首播放", next)] : []), ...(remove ? [swipeButton("remove", "移除", remove)] : []),
]);
SwipeActions.props = ["next", "remove"];
/** 队列里的歌直接挪到正在播放的后面。 */
function next(index: number): void {
  const current = props.model.rows.findIndex(row => row.active);
  props.callbacks.move(index, index < current ? current : current + 1);
}
let stopGestures: (() => void) | undefined;
let listNode: HTMLUListElement | null = null;
function bindList(value: Element | ComponentPublicInstance | null): void {
  const node = value as HTMLUListElement | null;
  if (node !== listNode) {
    stopGestures?.();
    stopGestures = node ? bindRowGestures(node, ".queue-parent", pin) : undefined;
    listNode = node;
  }
  props.refs.queueDrawerList(node);
}
const remove = (event: MouseEvent) => props.callbacks.remove(Number((event.currentTarget as HTMLButtonElement).value));
onBeforeUnmount(() => props.callbacks.dispose());
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <aside id="queue-drawer" v-sheet="{ close: callbacks.close, disabled: embedded }" :ref="element => refs.queueDrawer(element as HTMLElement | null)"
    :role="embedded ? 'region' : 'dialog'" :aria-modal="embedded ? undefined : 'false'" :aria-labelledby="embedded ? undefined : 'queue-drawer-title'" :aria-label="embedded ? '播放队列' : undefined"
    :hidden="model.stage.hidden" :aria-hidden="!model.stage.open" :inert="!model.stage.open" :class="{ 'is-open': model.stage.open, 'is-embedded': embedded }"
    :onPointerdownCapture="embedded ? callbacks.resetPress : undefined" :onClickCapture="embedded ? callbacks.consumeLongPress : undefined"
    :onTransitionend="model.stage.hidden ? undefined : callbacks.transition">
    <header v-if="!embedded" :inert="!!model.stage.confirming"><h2 id="queue-drawer-title">播放队列</h2><span>{{ model.count }}</span><DsButton :button-ref="refs.queueDrawerClear" variant="quiet" size="sm" class="queue-clear" :disabled="!model.count" :onClick="model.stage.open && model.count ? callbacks.openClear : undefined">清空</DsButton><DsIconButton :button-ref="refs.queueDrawerClose" icon="close" label="关闭" :onClick="model.stage.hidden ? undefined : callbacks.close" /></header>
    <div v-if="playback && modes && !model.stage.hidden" class="queue-modes" :inert="!!model.stage.confirming">
      <DsButton v-sync :aria-pressed="playback.shuffle" @click="modes.shuffle(!playback.shuffle)"><Icon name="shuffle" :active="playback.shuffle" />{{ embedded ? "随机" : "随机播放" }}</DsButton>
      <DsButton v-sync :aria-pressed="playback.loopActive" @click="modes.loop()"><Icon name="loop" :active="playback.loopMode === 'single'" />{{ playback.loopLabel === "关闭循环" ? "循环" : playback.loopLabel ?? "循环" }}</DsButton>
      <DsButton v-if="embedded" :button-ref="refs.queueDrawerClear" variant="quiet" class="queue-clear" :disabled="!model.count" @click="callbacks.openClear">清空</DsButton>
    </div>
    <ul :ref="bindList" class="queue-drawer-list" :inert="!!model.stage.confirming" :class="{ 'is-virtual': virtual }"
      :onScroll="virtual ? scroll : undefined" :onFocusin="!embedded && virtual ? focusRow : undefined">
      <template v-if="!model.stage.hidden || keepRows">
        <li v-for="{ row, index, heading, gap, members, history, before, after } in visible.items" :key="row.id" :class="{ 'queue-group': row.entry.collection }"
          :aria-posinset="virtual ? index + 1 : undefined" :aria-setsize="virtual ? model.count : undefined" :style="gap ? { paddingTop: height(gap) } : undefined">
          <h3 v-if="heading" class="queue-section" :class="{ 'queue-now': row.active }">{{ heading }}<template v-if="!row.active && sourceLabel"> · 来自「{{ sourceLabel }}」</template></h3>
          <div class="queue-parent" :data-id="row.id" :class="[{ 'is-current': row.active, 'is-selected': row.selected && (!embedded || model.batchVisible), 'is-dragging': source === String(row.id) }, target === String(row.id) ? 'is-drop-' + direction : '']"
            :aria-selected="row.selected ? 'true' : undefined"
            :draggable="!model.shuffle && model.selectionMode !== 'mobile'" :title="model.shuffle ? '随机播放时不可调整顺序' : undefined"
            @click.capture="drag.capture" @dblclick.capture="drag.capture" @dragstart="drag.start($event, index, String(row.id))"
            @dragover="drag.over($event, index, String(row.id))" @dragleave="drag.leave($event, String(row.id))"
            @drop="drag.drop($event, index)" @dragend="drag.end"
            @contextmenu.prevent.stop="callbacks.contextMenu(row, index, $event)"
            @pointerdown="callbacks.pointerDown(row, index, $event)"
            @pointermove="callbacks.pointerMove($event)"
            @pointerup="callbacks.pointerEnd()"
            @pointercancel="callbacks.pointerEnd()">
            <Icon v-if="!touch && !model.shuffle && model.selectionMode !== 'mobile'" class="queue-drag-handle" name="drag" />
            <QueueDrawerRow :row="row" :index="index" :embedded="embedded" :expanded="!!row.entry.collection && isExpanded(row)" :playing="model.playing" :cached="!row.entry.collection && cached?.has(row.entry.bvid.toLowerCase())" :batch-selection="model.batchVisible" :choose="callbacks.choose" :toggle="toggle" />
            <DsIconButton v-if="!touch && model.hasCurrent" size="sm" class="queue-remove" icon="remove" label="移出队列" :value="index" @click="remove" />
            <template v-if="embedded && model.hasCurrent && !model.batchVisible">
              <DsIconButton v-if="row.active && playback && modes" class="queue-like" icon="playerFavorite" :active="playback.barFavorited" :aria-pressed="playback.barFavorited" :label="playback.barFavorited ? '取消喜欢当前歌曲' : '喜欢当前歌曲'" :disabled="!currentTrack" @click="modes.favorite(currentTrack ?? null)" />
              <DsIconButton v-else class="queue-dismiss" icon="close" label="移出队列" :value="index" @click="remove" />
            </template>
            <span v-if="!embedded && phone && model.selectionMode === 'mobile' && !model.shuffle" class="row-grip" data-grip aria-hidden="true"><Icon name="drag" /></span>
            <SwipeActions v-if="phone && model.selectionMode !== 'mobile'" :next="row.active || model.shuffle ? undefined : () => next(index)" :remove="model.hasCurrent ? () => callbacks.remove(index) : undefined" />
            <DsIconButton size="sm" class="queue-more" :data-grip="embedded && !model.shuffle ? '' : undefined" :icon="embedded && !model.shuffle ? 'drag' : 'more'" label="更多操作" :title="embedded && !model.shuffle ? '拖动排序，轻点打开更多操作' : undefined" aria-haspopup="menu" @click.stop="callbacks.more(row, index, $event)" />
          </div>
          <ul v-if="row.entry.collection && isExpanded(row)" class="queue-members" :title="model.shuffle ? '随机播放时不可调整顺序' : undefined" :style="before || after ? { paddingTop: height(before * layout.memberHeight), paddingBottom: height(after * layout.memberHeight) } : undefined">
            <li v-for="(member,i) in members" :key="member.bvid" :class="{ 'is-current': row.active && before + i === row.memberIndex }"><span class="queue-title">{{ displaySongTitle(songTitle(member)) }}</span></li>
            <li v-if="history" class="is-current"><span class="queue-title">{{ displaySongTitle(songTitle(history)) }}</span></li>
          </ul>
        </li>
        <li v-if="visible.tail" aria-hidden="true" :style="{ height: height(visible.tail) }"></li>
      </template>
    </ul>
    <DsEmpty v-if="!model.stage.hidden && !model.rows.length" class="queue-empty" icon="queue" title="队列是空的" text="从歌单里放一首歌，或者点「下一首播放」。" />
    <TrackBatchBar
      v-if="!model.stage.hidden && model.batchVisible"
      compact
      :count="model.selectionCount"
      :on-add-to-playlist="callbacks.batchAddToPlaylist"
      :on-remove-from-queue="model.hasCurrent ? callbacks.batchRemoveFromQueue : undefined"
      :on-clear="callbacks.clearSelection"
    />
    <Teleport v-if="model.stage.confirming" to="#app" :disabled="!embedded">
      <div v-scrim="() => { if (embedded) callbacks.dismissClear(); }" class="queue-clear-backdrop" :class="{ 'is-centered': embedded }" @click.self="embedded && callbacks.dismissClear()">
        <section :ref="element => refs.queueDrawerConfirm(element as HTMLElement | null)" class="queue-clear-confirm is-open" role="alertdialog" :aria-modal="embedded || undefined" aria-labelledby="queue-clear-title" aria-describedby="queue-clear-description">
          <h3 id="queue-clear-title">清空播放队列</h3>
          <p id="queue-clear-description">将停止播放并清空队列。</p>
          <div class="library-modal-actions">
            <DsButton variant="quiet" class="queue-clear-cancel" @click="callbacks.dismissClear">取消</DsButton>
            <DsButton variant="danger" @click="callbacks.confirmClear">清空</DsButton>
          </div>
        </section>
      </div>
    </Teleport>
  </aside>
</template>
