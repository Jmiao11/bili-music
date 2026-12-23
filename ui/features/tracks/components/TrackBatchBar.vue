<script setup lang="ts">
import FloatingBackdrop from "../../settings/components/FloatingBackdrop.vue";
import Icon from "../../../app/components/Icon.vue";

defineProps<{
  count: number;
  compact?: boolean;
  onAddToPlaylist: () => void;
  onAddToQueue?: () => void;
  onUnfavorite?: () => void;
  onRemoveFromPlaylist?: () => void;
  onRemoveFromQueue?: () => void;
  onClear: () => void;
}>();
</script>
<template>
  <div class="track-batch-bar ds-popover" :class="{ 'track-batch-bar--compact': compact }" role="toolbar" :aria-label="`已选择 ${count} 项的批量操作`">
    <FloatingBackdrop :surface="compact ? 'queueBatch' : 'batch'" />
    <span class="track-batch-count ds-label">已选 {{ count }} 项</span>
    <div class="track-batch-controls">
      <button type="button" class="ds-btn ds-btn--sm ds-body" @click="onAddToPlaylist">
        <Icon name="plus" :size="14" /><span>加入歌单</span>
      </button>
      <button v-if="onAddToQueue" type="button" class="ds-btn ds-btn--sm ds-body" @click="onAddToQueue">
        <Icon name="queueNext" :size="14" /><span>加入队列</span>
      </button>
      <button v-if="onUnfavorite" type="button" class="ds-btn ds-btn--sm ds-btn--danger ds-body" @click="onUnfavorite">
        <Icon name="heart" :size="14" /><span>取消喜欢</span>
      </button>
      <button v-if="onRemoveFromPlaylist" type="button" class="ds-btn ds-btn--sm ds-btn--danger ds-body" @click="onRemoveFromPlaylist">
        <Icon name="minus" :size="14" /><span>移出歌单</span>
      </button>
      <button v-if="onRemoveFromQueue" type="button" class="ds-btn ds-btn--sm ds-btn--danger ds-body" @click="onRemoveFromQueue">
        <Icon name="x" :size="14" /><span>移出队列</span>
      </button>
    </div>
    <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption track-batch-cancel" @click="onClear">取消</button>
  </div>
</template>
