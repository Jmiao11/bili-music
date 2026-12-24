<script setup lang="ts">
import { computed, ref } from "vue";
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsHit from "../../../shared/DsHit.vue";
import { isPageDisabled } from "../page-selection.ts";
import { formatDuration } from "../../../shared/track-utils.ts";
import type { PagesSnapshot } from "../pages-state.ts";
import type { LibrarySnapshot } from "../../library/library-state.ts";

const props = defineProps<{
  readonly modal: NonNullable<PagesSnapshot["modal"]>;
  readonly disabledPages: LibrarySnapshot["disabledPages"];
  readonly pending: LibrarySnapshot["disabledPagePending"];
  readonly currentBvid: string | null;
  readonly currentCid: number | null;
  readonly onPlay: (page: Readonly<CommandContract.VideoPage>) => void;
  readonly onToggle: (bvid: string, cid: number, disabled: boolean) => Promise<void>;
}>();
function current(page: Readonly<CommandContract.VideoPage>): boolean {
  return props.currentBvid?.toLowerCase() === props.modal.video.bvid.toLowerCase() && props.currentCid === page.cid;
}
function disabled(page: Readonly<CommandContract.VideoPage>): boolean {
  return isPageDisabled(props.disabledPages, props.modal.video.bvid, page.cid);
}
function saving(): boolean { return props.pending.has(props.modal.video.bvid.toLowerCase()); }
function busy(page: Readonly<CommandContract.VideoPage>): boolean {
  const cid = props.pending.get(props.modal.video.bvid.toLowerCase());
  return saving() && (cid === null || cid === page.cid);
}
/* 分 P 很多时才需要找。 */
const FIND_FROM = 20;
const query = ref("");
const rows = computed(() => {
  const text = query.value.trim().toLowerCase();
  return text ? props.modal.pages.filter(page => String(page.page) === text || page.part.toLowerCase().includes(text)) : props.modal.pages;
});
</script>

<template>
  <li v-if="modal.pages.length > FIND_FROM" class="pages-find"><label class="ds-input ds-input--pill ds-body"><Icon name="search" :size="16" /><input v-model="query" type="text" aria-label="按名字或编号找" placeholder="按名字或编号找" /></label></li>
  <li v-for="page in rows" :key="page.cid" class="pages-row" :class="{ 'is-disabled': disabled(page), 'is-current': current(page) }">
    <DsHit :label="`播放第 ${page.page} P ${page.part}`" :current="current(page)" @click="onPlay(page)" />
    <span class="pages-index">{{ page.page }}</span>
    <strong :title="page.part">{{ page.part || `第 ${page.page} P` }}</strong>
    <small v-if="disabled(page)" class="ds-caption">不播放</small>
    <time class="ds-caption">{{ formatDuration(page.durationSeconds) }}</time>
    <DsButton size="sm" variant="quiet" class="pages-toggle" :title="disabled(page) ? '恢复播放这一 P' : '以后跳过这一 P'" :disabled="saving()" :aria-busy="busy(page) ? 'true' : 'false'" @click.stop="onToggle(modal.video.bvid, page.cid, !disabled(page))">{{ disabled(page) ? '恢复' : '不想听' }}</DsButton>
  </li>
  <li v-if="!rows.length" class="library-empty-copy">没有找到这一 P</li>
</template>
