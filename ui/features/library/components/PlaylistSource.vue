<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";

import { formatLocalDateTime, formatLocalTime, formatRelativeDate } from "../../../shared/timestamp.ts";
import type { LibrarySnapshot } from "../library-state.ts";
const labels = { "bili-fav": "B 站收藏夹", "bili-season": "UP 主合集", "bili-series": "UP 主系列", "bili-toview": "稍后再看" };
const props = defineProps<{
  source: CommandContract.PlaylistSource | CommandContract.LinkedSource;
  paused: boolean;
  refresh?: LibrarySnapshot["view"]["linkFeedback"][string];
  onLogin: () => void;
  feedback: { readonly text: string; readonly fallback: boolean; readonly version: number } | null;
  callbacks: PageCallbacks;
}>();

let lastSelectedVersion = 0;

function selectFallback(event: FocusEvent): void {
  (event.target as HTMLInputElement | null)?.select();
}

function onFallbackMounted(vnode: { el?: unknown }): void {
  const input = vnode.el as HTMLInputElement | null | undefined;
  if (!input || typeof input.focus !== "function" || typeof input.select !== "function") return;
  if (!props.feedback?.fallback || props.feedback.version === lastSelectedVersion) return;
  lastSelectedVersion = props.feedback.version;
  input.focus();
  input.select();
}
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <div id="playlist-source" class="playlist-source ds-caption">
    <template v-if="'linkId' in source">
      <span class="playlist-source-label">来源：{{ source.isPrivate && source.kind === 'bili-fav' ? 'B 站私密收藏夹' : labels[source.kind] }}</span>
      <span :title="formatLocalDateTime(source.lastRefreshedAt)">{{ source.lastRefreshedAt ? `${formatRelativeDate(source.lastRefreshedAt)} ${formatLocalTime(source.lastRefreshedAt)} 更新` : '尚未更新' }}</span>
      <DsButton v-sync id="refresh-linked-playlist" class="ds-btn--strong" variant="quiet" size="sm" :disabled="paused || refresh?.busy" @click="callbacks.refreshLink()">{{ refresh?.retry ? '重试' : '立即更新' }}</DsButton>
      <DsButton id="unlink-playlist" variant="quiet" size="sm" @click="callbacks.unlink()">解除关联</DsButton>
      <span v-if="paused" role="status">需要登录，已暂停更新</span>
      <DsButton v-if="paused" id="linked-login" class="ds-btn--strong" variant="quiet" size="sm" @click="onLogin()">去登录</DsButton>
      <span v-else-if="refresh?.text" role="status">{{ refresh.text }}</span>
    </template>
    <span v-else class="playlist-source-label">来源：B 站收藏夹</span>
    <DsButton v-if="source.url" id="copy-playlist-source-button" variant="quiet" size="sm" @click="callbacks.copyPlaylistSource()">复制链接</DsButton>
    <DsButton v-if="source.url" id="open-playlist-source-button" variant="quiet" size="sm" @click="callbacks.openPlaylistSource()">在 B 站打开</DsButton>
    <span v-if="feedback?.text" id="playlist-source-feedback" class="playlist-source-feedback" role="status" aria-live="polite">{{ feedback.text }}</span>
    <input v-if="source.url && feedback?.fallback" id="playlist-source-fallback" class="ds-input ds-body is-readonly" type="text" readonly :value="source.url" :aria-label="'linkId' in source ? '关联来源链接' : 'B 站收藏夹链接'" @vue:mounted="onFallbackMounted" @vue:updated="onFallbackMounted" @focus="selectFallback">
  </div>
</template>
