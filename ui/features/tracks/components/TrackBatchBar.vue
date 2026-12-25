<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import Icon from "../../../app/components/Icon.vue";

defineProps<{
  count: number;
  compact?: boolean;
  onAddToPlaylist: () => void;
  onAddToQueue?: () => void;
  onUnfavorite?: () => void;
  onRemoveFromPlaylist?: () => void;
  onRemoveFromQueue?: () => void;
  onRemoveFromHistory?: () => void;
  onClear: () => void;
}>();
</script>
<template>
  <div class="track-batch-bar ds-popover" :class="{ 'track-batch-bar--compact': compact }" role="toolbar" :aria-label="`已选择 ${count} 项的批量操作`">
    <span class="track-batch-count ds-label">已选 {{ count }} 项</span>
    <div class="track-batch-controls">
      <DsButton @click="onAddToPlaylist">
        <Icon name="add" /><span>加入歌单</span>
      </DsButton>
      <DsButton v-if="onAddToQueue" @click="onAddToQueue">
        <Icon name="queueNext" /><span>加入队列</span>
      </DsButton>
      <DsButton v-if="onUnfavorite" variant="danger" @click="onUnfavorite">
        <Icon name="favorite" /><span>取消喜欢</span>
      </DsButton>
      <DsButton v-if="onRemoveFromPlaylist" variant="danger" @click="onRemoveFromPlaylist">
        <Icon name="remove" /><span>移出歌单</span>
      </DsButton>
      <DsButton v-if="onRemoveFromQueue" variant="danger" @click="onRemoveFromQueue">
        <Icon name="removeFromQueue" /><span>移出队列</span>
      </DsButton>
      <DsButton v-if="onRemoveFromHistory" variant="danger" @click="onRemoveFromHistory">
        <Icon name="delete" /><span>删除记录</span>
      </DsButton>
    </div>
    <DsButton variant="quiet" class="track-batch-cancel" @click="onClear">取消</DsButton>
  </div>
</template>
