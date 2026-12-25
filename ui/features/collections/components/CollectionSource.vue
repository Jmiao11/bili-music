<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import DsSelect from "../../../shared/DsSelect.vue";
import { formatLocalDateTime } from "../../../shared/timestamp.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { collectionCallbacks } from "../collection-port.ts";

/** 来源连不上时显示的是本地快照，可以重试，或者换一个成员去找这个合集。 */
defineProps<{ state: ApplicationSnapshot["collection"]; callbacks: typeof collectionCallbacks }>();
</script>
<template>
  <div v-if="state.error || state.usingSnapshot" class="folder-notice collection-source ds-body">
    <span role="status">{{ state.error || "来源暂时连不上，下面是上次保存的内容" }}<template v-if="state.usingSnapshot && state.fullSnapshot"> · 快照更新于 {{ formatLocalDateTime(state.fullSnapshot.snapshot.fetchedAt) }}</template></span>
    <DsButton v-if="state.error" size="sm" @click="callbacks.retry">重试</DsButton>
    <label v-if="state.usingSnapshot && state.fullSnapshot" class="collection-anchor"><span class="ds-caption">也可以换一个成员再试</span>
      <DsSelect menu aria-label="换一个成员再试" :disabled="state.loading" :value="state.source?.kind === 'collection' ? state.source.bvid : ''"
        :options="state.fullSnapshot.snapshot.items.map(video => ({ value: video.bvid, label: video.title + ' · ' + video.bvid }))" @change="callbacks.chooseAnchor" />
    </label>
  </div>
</template>
