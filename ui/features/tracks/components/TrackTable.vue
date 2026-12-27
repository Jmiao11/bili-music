<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { isTouch } from "../../../platform/viewport.ts";
import DsEmpty from "../../../shared/DsEmpty.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import DynamicBackground from "../../settings/components/DynamicBackground.vue";
import type { DynamicBackgroundPresentation } from "../../settings/dynamic-background.ts";
import LibraryFilterBar from "../../library/components/LibraryFilterBar.vue";
import LibraryFilterEmpty from "../../library/components/LibraryFilterEmpty.vue";
import TrackColumns from "./TrackColumns.vue";
import ListHost from "./ListHost.vue";
import type { TrackListModel, libraryFilterCallbacks } from "../root-lists.ts";
import type { TrackColumnWidths } from "../track-column-state.ts";
import type { TrackColumnId } from "../track-list-model.ts";
import type { trackColumnCallbacks } from "../../../app/track-columns.ts";

const props = defineProps<{
  listId: string;
  listLabel: string;
  listClass?: string;
  surfaceClass?: string;
  columns: readonly TrackColumnId[];
  playsLabel?: string;
  model: TrackListModel;
  filteredModel?: TrackListModel;
  filtering?: boolean;
  filterActive?: boolean;
  filterDraft?: string;
  filterQuery?: string;
  filterPlaceholder?: string;
  filterFirstRow?: number;
  filterCallbacks?: typeof libraryFilterCallbacks;
  sticky?: boolean;
  backdrop?: DynamicBackgroundPresentation;
  columnWidths: Readonly<TrackColumnWidths>;
  columnDrag: Readonly<{ column: string | null }>;
  columnCallbacks: typeof trackColumnCallbacks;
  onHost?: (node: HTMLUListElement | null) => void;
  onListScroll?: (event: Event) => void;
  /** 表头停在顶上后显示的标题和播放操作。 */
  heading?: string;
  onPlayAll?: () => void;
  onShufflePlay?: () => void;
  /** 列表确实没有内容时显示；还在加载或出错时不要传。 */
  empty?: Readonly<InstanceType<typeof DsEmpty>["$props"]>;
}>();

// 触屏返回时旧页仍在滑出。留住原搜索栏的高度，避免整列歌曲先向上跳一行。
const searchText = computed<string | undefined>(previous => props.filterActive ? props.filterDraft ?? "" : isTouch() ? previous : undefined);
const sentinel = ref<HTMLElement | null>(null);
const stuck = ref(false);
let observer: IntersectionObserver | undefined;
onMounted(() => {
  const root = sentinel.value?.closest(".library-search-view");
  if (!root || typeof IntersectionObserver !== "function") return;
  observer = new IntersectionObserver(([entry]) => {
    stuck.value = !entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0);
  }, { root });
  observer.observe(sentinel.value!);
});
onBeforeUnmount(() => observer?.disconnect());

function isEmpty(): boolean {
  return Boolean(props.empty) && !props.filtering && !props.model.skeleton && !props.model.rows.length;
}

const hasPagesColumn = computed(() => {
  return [props.model, props.filteredModel].some(model => model?.kind === "tracks" && model.rows.some(row => Boolean(row.collection) || row.pageCount > 1));
});
</script>
<template>
  <div
    class="track-surface"
    :class="[surfaceClass, { 'has-uploader-column': columns.includes('uploader'), 'has-added-column': columns.includes('added'), 'has-plays-column': columns.includes('plays'), 'has-pubdate-column': columns.includes('pubdate'), 'has-pages-column': hasPagesColumn, 'is-library-filtering': filtering, 'is-empty': isEmpty() }]"
  >
    <span ref="sentinel" class="library-sticky-sentinel" aria-hidden="true"></span>
    <div v-if="sticky" class="library-sticky-header" :class="{ 'is-stuck': stuck }">
      <DynamicBackground v-if="backdrop" :model="backdrop" sticky />
      <div class="library-sticky-bar">
        <span class="library-sticky-title ds-title-sm" aria-hidden="true">{{ heading }}</span>
        <DsIconButton v-if="onPlayAll" label="播放" icon="play" :disabled="!model.rows.length" @click="onPlayAll" />
        <DsIconButton v-if="onShufflePlay" label="随机播放" icon="shuffle" :disabled="!model.rows.length" @click="onShufflePlay" />
        <LibraryFilterBar
          v-if="searchText !== undefined && filterCallbacks && filterPlaceholder"
          :draft="searchText"
          :filtered="Boolean(filtering)"
          :count="filtering && filteredModel ? filteredModel.rows.length : model.rows.length"
          :placeholder="filterPlaceholder"
          :callbacks="filterCallbacks"
          :show-total="false"
        />
      </div>
      <TrackColumns
        :list="listId"
        :columns="columns"
        :show-pages="hasPagesColumn"
        :plays-label="playsLabel"
        :widths="columnWidths"
        :drag="columnDrag"
        :callbacks="columnCallbacks"
      />
    </div>
    <TrackColumns
      v-else
      :list="listId"
      :columns="columns"
      :show-pages="hasPagesColumn"
      :plays-label="playsLabel"
      :widths="columnWidths"
      :drag="columnDrag"
      :callbacks="columnCallbacks"
      :backdrop="backdrop"
    />
    <ListHost
      :id="filtering ? `${listId}-unfiltered` : listId"
      :hidden="Boolean(filtering)"
      :on-host="onHost"
      :class="['tracklist', listClass]"
      :aria-label="listLabel"
      :model="model"
      @scroll="onListScroll"
    />
    <DsEmpty v-if="empty && isEmpty()" v-bind="empty" />
    <template v-if="filtering && filteredModel && filterCallbacks">
      <ListHost
        :id="listId"
        :first-row="filterFirstRow"
        :class="['tracklist', listClass, 'library-filter-results']"
        :aria-label="`筛选${listLabel}`"
        :model="filteredModel"
      />
      <LibraryFilterEmpty
        v-if="!filteredModel.rows.length"
        :query="filterQuery ?? ''"
        :clear="filterCallbacks.clear"
      />
    </template>
  </div>
</template>
