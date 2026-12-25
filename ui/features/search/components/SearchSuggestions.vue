<script setup lang="ts">
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import { displaySongTitle, normalizeDisplayTitle, songTitle } from "../../../shared/track-utils.ts";

defineProps<{
  history: ApplicationSnapshot["search"]["history"];
  hot?: ApplicationSnapshot["home"]["ranking"];
  selected?: number;
}>();
defineEmits<{ select: [keyword: string]; remove: [keyword: string]; clear: [] }>();

function hotKeyword(title: string): string {
  return [...normalizeDisplayTitle(title).replace(/\s+/g, " ").trim()].slice(0, 36).join("");
}
</script>

<template>
  <div class="header-preview-section header-preview-history">
    <header>
      <h2>最近搜索</h2>
      <DsButton v-if="history.length" size="sm" variant="quiet" class="search-history-clear" @click="$emit('clear')">清空</DsButton>
    </header>
    <ul v-if="history.length" class="search-chips" :id="selected !== undefined ? 'search-history-list' : undefined"
      :role="selected !== undefined ? 'listbox' : undefined" aria-label="搜索历史">
      <li v-for="(item, index) in history" :key="item.keyword" class="search-chip" role="presentation">
        <button type="button" class="search-history-keyword" :title="item.keyword"
          :id="selected !== undefined ? 'search-history-option-' + index : undefined"
          :role="selected !== undefined ? 'option' : undefined" :aria-selected="selected !== undefined ? index === selected : undefined"
          @click="$emit('select', item.keyword)">{{ item.keyword }}</button>
        <DsIconButton size="sm" class="search-history-delete" icon="x" :icon-size="12" :label="'删除历史 ' + item.keyword" @click="$emit('remove', item.keyword)" />
      </li>
    </ul>
    <p v-else class="header-preview-empty">暂无搜索记录</p>
  </div>
  <div v-if="hot" class="header-preview-section">
    <h2>B 站音乐区热门</h2>
    <ol v-if="hot.length" class="header-preview-hot">
      <li v-for="(track, index) in hot.slice(0, 8)" :key="track.bvid">
        <button type="button" :title="displaySongTitle(songTitle(track))" @click="$emit('select', hotKeyword(track.title))"><span>{{ index + 1 }}</span><strong>{{ displaySongTitle(songTitle(track)) }}</strong></button>
      </li>
    </ol>
    <p v-else class="header-preview-empty">暂无热门曲目</p>
  </div>
</template>
