<script setup lang="ts">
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
}>();

function hasPagesColumn(): boolean {
  return [props.model, props.filteredModel].some(model => model?.kind === "tracks" && model.rows.some(row => Boolean(row.collection) || row.pageCount > 1));
}
</script>
<template>
  <div
    class="track-surface"
    :class="[surfaceClass, { 'has-plays-column': columns.includes('plays'), 'has-pubdate-column': columns.includes('pubdate'), 'has-pages-column': hasPagesColumn(), 'is-library-filtering': filtering }]"
  >
    <div v-if="sticky" class="library-sticky-header">
      <DynamicBackground v-if="backdrop" :model="backdrop" sticky />
      <LibraryFilterBar
        v-if="filterActive && filterCallbacks && filterPlaceholder"
        :draft="filterDraft ?? ''"
        :filtered="Boolean(filtering)"
        :count="filtering && filteredModel ? filteredModel.rows.length : model.rows.length"
        :placeholder="filterPlaceholder"
        :callbacks="filterCallbacks"
        :show-total="false"
      />
      <TrackColumns
        :list="listId"
        :columns="columns"
        :show-pages="hasPagesColumn()"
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
      :show-pages="hasPagesColumn()"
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
