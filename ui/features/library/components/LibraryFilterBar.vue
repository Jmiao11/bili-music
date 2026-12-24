<script setup lang="ts">
import DynamicBackground from "../../settings/components/DynamicBackground.vue";
import type { DynamicBackgroundPresentation } from "../../settings/dynamic-background.ts";
import Icon from "../../../app/components/Icon.vue";
import type { libraryFilterCallbacks } from "../../tracks/root-lists.ts";

defineProps<{ draft: string; filtered: boolean; count: number; playlistCount?: number; placeholder: string; callbacks: typeof libraryFilterCallbacks; backdrop?: DynamicBackgroundPresentation; showTotal?: boolean }>();
</script>

<template>
  <div class="library-filter-bar">
    <label class="ds-input ds-input--pill ds-body">
      <Icon name="search" :size="16" />
      <input class="library-filter-input" type="text" :aria-label="placeholder" :placeholder="placeholder" :value="draft"
        @input="callbacks.input(($event.target as HTMLInputElement).value)" @keydown.esc.stop.prevent="callbacks.clear()" />
      <button v-if="draft" class="ds-ib ds-input-clear" type="button" aria-label="清除搜索" @click="callbacks.clear()">×</button>
    </label>
    <span v-if="filtered || showTotal !== false" class="ds-input-count ds-caption" aria-live="polite">{{ playlistCount === undefined
      ? `${filtered ? '找到' : '共'} ${count} 首`
      : filtered ? `找到 ${playlistCount} 个歌单、${count} 首` : `${playlistCount} 个歌单 · ${count} 首` }}</span>
    <DynamicBackground v-if="backdrop" :model="backdrop" sticky />
  </div>
</template>
