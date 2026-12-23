<script setup lang="ts">
import DsSelect from "../../../shared/DsSelect.vue";
import type { CollectionSnapshot } from "../collection-state.ts";
import type { collectionCallbacks } from "../collection-port.ts";
import { formatLocalDateTime } from "../../../shared/timestamp.ts";
defineProps<{ state: CollectionSnapshot; favorited: boolean; callbacks: typeof collectionCallbacks }>();
function dateLabel(timestamp: string): string {
  return formatLocalDateTime(timestamp);
}
</script>
<template>
  <div class="home-actions">
    <button class="ds-btn ds-body" type="button" :disabled="state.loading" @click="callbacks.refresh">刷新合集</button>
    <button class="ds-btn ds-body" type="button" :disabled="state.loading || !state.fullSnapshot" @click="callbacks.favorite">{{ favorited ? '取消喜欢合集' : '喜欢合集' }}</button>
    <button class="ds-btn ds-body" type="button" :disabled="state.loading || !state.fullSnapshot" @click="callbacks.add">加入歌单</button>
    <button class="ds-btn ds-body" type="button" :disabled="state.loading || !state.fullSnapshot" @click="callbacks.addAll">全部加入歌单（拆成单曲）</button>
  </div>
  <p v-if="state.fullSnapshot" class="search-status">{{ state.usingSnapshot ? '本地快照 · ' : '' }}更新于 {{ dateLabel(state.fullSnapshot.snapshot.fetchedAt) }}</p>
  <label v-if="state.usingSnapshot && state.fullSnapshot" class="ds-field">
    <span class="ds-label">来源无法校验时，可明确选择另一成员再试</span>
    <DsSelect menu
      :disabled="state.loading"
      :value="state.source?.kind === 'collection' ? state.source.bvid : ''"
      :options="state.fullSnapshot.snapshot.items.map(video => ({ value: video.bvid, label: video.title + ' · ' + video.bvid }))"
      @change="callbacks.chooseAnchor"
    />
  </label>
</template>
