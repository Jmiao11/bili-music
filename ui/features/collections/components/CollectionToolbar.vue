<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import type { collectionCallbacks } from "../collection-port.ts";

/** 合集页头里的操作：喜欢、加入歌单、拆成单曲、刷新。 */
defineProps<{ state: ApplicationSnapshot["collection"]; favorited: boolean; callbacks: typeof collectionCallbacks }>();
</script>
<template>
  <DsIconButton icon="favorite" :active="favorited" class="collection-favorite" :class="{ 'is-active': favorited }" :aria-pressed="favorited" :label="favorited ? '取消喜欢合集' : '喜欢合集'" :disabled="state.loading || !state.fullSnapshot" @click="callbacks.favorite" />
  <DsIconButton icon="add" label="整个合集加入歌单" :disabled="state.loading || !state.fullSnapshot" @click="callbacks.add" />
  <DsIconButton icon="refresh" label="刷新合集" :disabled="state.loading" @click="callbacks.refresh" />
  <DsButton variant="quiet" title="把里面的视频拆成单曲，全部加入歌单" :disabled="state.loading || !state.fullSnapshot" @click="callbacks.addAll">拆成单曲加入</DsButton>
</template>
