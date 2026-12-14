<script setup lang="ts">
import type { PageCallbacks } from "../../../app/root-controls.ts";

const props = defineProps<{
  source: { readonly url: string };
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
    <span class="playlist-source-label">来源：B 站收藏夹</span>
    <button id="copy-playlist-source-button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" @click="callbacks.copyPlaylistSource()">复制链接</button>
    <button id="open-playlist-source-button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" @click="callbacks.openPlaylistSource()">在 B 站打开</button>
    <span v-if="feedback?.text" id="playlist-source-feedback" class="playlist-source-feedback" role="status" aria-live="polite">{{ feedback.text }}</span>
    <input v-if="feedback?.fallback" id="playlist-source-fallback" class="ds-input ds-body is-readonly" type="text" readonly :value="source.url" aria-label="B 站收藏夹链接" @vue:mounted="onFallbackMounted" @vue:updated="onFallbackMounted" @focus="selectFallback">
  </div>
</template>
