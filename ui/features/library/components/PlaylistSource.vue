<script setup lang="ts">
import type { PageCallbacks } from "../../../app/root-controls.ts";

import { formatLocalDateTime } from "../../../shared/timestamp.ts";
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
</script>
<template>
  <div id="playlist-source" class="playlist-source">
    <template v-if="'linkId' in source">
      <span class="playlist-source-label">来源：{{ source.isPrivate && source.kind === 'bili-fav' ? 'B 站私密收藏夹' : labels[source.kind] }}</span>
      <span>{{ source.lastRefreshedAt ? '上次更新 ' + formatLocalDateTime(source.lastRefreshedAt) : '尚未更新' }}</span>
      <button id="refresh-linked-playlist" class="ds-btn ds-btn--sm ds-caption" type="button" :disabled="paused || refresh?.busy" @click="callbacks.refreshLink()">{{ refresh?.retry ? '重试' : '立即刷新' }}</button>
      <button id="unlink-playlist" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" @click="callbacks.unlink()">解除关联</button>
      <span v-if="paused" role="status">需要登录，已暂停更新</span>
      <button v-if="paused" id="linked-login" class="ds-btn ds-btn--sm ds-caption" type="button" @click="onLogin()">去登录</button>
      <span v-else-if="refresh?.text" role="status">{{ refresh.text }}</span>
    </template>
    <span v-else class="playlist-source-label">来源：B 站收藏夹</span>
    <button v-if="source.url" id="copy-playlist-source-button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" @click="callbacks.copyPlaylistSource()">复制链接</button>
    <button v-if="source.url" id="open-playlist-source-button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" @click="callbacks.openPlaylistSource()">在 B 站打开</button>
    <span v-if="feedback?.text" id="playlist-source-feedback" class="playlist-source-feedback" role="status" aria-live="polite">{{ feedback.text }}</span>
    <input v-if="source.url && feedback?.fallback" id="playlist-source-fallback" class="ds-input ds-body is-readonly" type="text" readonly :value="source.url" :aria-label="'linkId' in source ? '关联来源链接' : 'B 站收藏夹链接'" @vue:mounted="onFallbackMounted" @vue:updated="onFallbackMounted" @focus="selectFallback">
  </div>
</template>
