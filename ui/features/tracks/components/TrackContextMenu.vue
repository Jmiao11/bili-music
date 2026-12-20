<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import DsMenu from "../../../shared/DsMenu.vue";
import type { DynamicBackgroundPresentation } from "../../settings/dynamic-background.ts";
import type { TrackContextMenuState } from "../track-context-menu.ts";

const props = defineProps<{
  menu: TrackContextMenuState;
  theme: string | null;
  background: DynamicBackgroundPresentation;
  onGeometry: (element: HTMLElement) => () => void;
  menuRef: (element: HTMLElement | null) => void;
  onClose: () => void;
}>();

function run(fn?: () => void): void {
  props.onClose();
  fn?.();
}
</script>
<template>
  <DsMenu
    id="track-context-menu"
    :label="menu.payload.kind === 'batch' ? `批量操作 ${menu.payload.count} 项` : `更多操作：${menu.payload.title}`"
    menu-class="track-context-menu"
    :position="menu.position"
    :surface-style="background.surfaces?.quality"
    :show-backdrop="theme === 'image' || theme === 'dynamic'"
    :background="background"
    :on-geometry="onGeometry"
    :menu-ref="menuRef"
    :revision="menu"
  >
    <template v-if="menu.payload.kind === 'batch'">
      <div class="track-menu-header ds-micro">已选 {{ menu.payload.count }} 项</div>
      <button type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onAddToPlaylist)">
        <Icon name="plus" :size="15" /><span>批量加入歌单</span>
      </button>
      <button v-if="menu.payload.onAddToQueue" type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onAddToQueue)">
        <Icon name="queueNext" :size="15" /><span>批量加入队列</span>
      </button>
      <button v-if="menu.payload.onUnfavorite" type="button" class="track-menu-item track-menu-item--danger ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onUnfavorite)">
        <Icon name="heart" :size="15" /><span>取消收藏</span>
      </button>
      <button v-if="menu.payload.onRemoveFromPlaylist" type="button" class="track-menu-item track-menu-item--danger ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onRemoveFromPlaylist)">
        <Icon name="minus" :size="15" /><span>移出歌单</span>
      </button>
      <button v-if="menu.payload.onRemoveFromQueue" type="button" class="track-menu-item track-menu-item--danger ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onRemoveFromQueue)">
        <Icon name="x" :size="15" /><span>移出队列</span>
      </button>
      <div class="track-menu-sep" role="separator"></div>
      <button type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onClearSelection)">
        <Icon name="x" :size="15" /><span>取消选择</span>
      </button>
    </template>
    <template v-else>
      <button type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onPlay)">
        <Icon name="play" :size="15" /><span>立即播放</span>
      </button>
      <button v-if="menu.payload.onQueueNext && !menu.payload.collection" type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" :disabled="Boolean(menu.payload.unavailableReason)" @click="run(menu.payload.onQueueNext)">
        <Icon name="queueNext" :size="15" /><span>下一首播放</span>
      </button>
      <button type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onFavorite)">
        <Icon name="heart" :size="15" /><span>{{ menu.payload.collection ? (menu.payload.favorited ? '取消收藏合集' : '收藏合集') : (menu.payload.favorited ? '取消收藏' : '收藏') }}</span>
      </button>
      <button type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onAddToPlaylist)">
        <Icon name="plus" :size="15" /><span>加入歌单</span>
      </button>
      <button v-if="menu.payload.onRemoveFromPlaylist" type="button" class="track-menu-item track-menu-item--danger ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onRemoveFromPlaylist)">
        <Icon name="minus" :size="15" /><span>从歌单移除</span>
      </button>
      <button v-if="menu.payload.onRemoveFromQueue" type="button" class="track-menu-item track-menu-item--danger ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onRemoveFromQueue)">
        <Icon name="x" :size="15" /><span>移出队列</span>
      </button>
      <div class="track-menu-sep" role="separator"></div>
      <button v-if="menu.payload.collection && menu.payload.onOpenCollection" type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onOpenCollection)">
        <Icon name="listMusic" :size="15" /><span>展开合集 ({{ menu.payload.collection.videoCount }})</span>
      </button>
      <button v-else-if="menu.payload.onOpenPages" type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onOpenPages)">
        <Icon name="listMusic" :size="15" /><span>{{ menu.payload.pageCount > 1 ? `查看分P (${menu.payload.pageCount}P)` : '查看分P' }}</span>
      </button>
      <button v-if="menu.payload.onShare" type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onShare)">
        <Icon name="share" :size="15" /><span>复制链接</span>
      </button>
      <button v-if="menu.payload.onOpenVideo" type="button" class="track-menu-item ds-body" role="menuitem" tabindex="-1" @click="run(menu.payload.onOpenVideo)">
        <Icon name="external" :size="15" /><span>在 B 站打开</span>
      </button>
    </template>
  </DsMenu>
</template>
