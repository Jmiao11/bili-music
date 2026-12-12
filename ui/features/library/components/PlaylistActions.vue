<script setup lang="ts">
import type {PageCallbacks} from '../../../app/root-controls.ts';
defineProps<{visible:boolean;callbacks:PageCallbacks}>();
</script>
<template>
                <div id="playlist-actions" class="playlist-actions" :hidden="!visible">
                  <button id="rename-playlist-button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" @click="callbacks.renamePlaylist()">改名</button>
                  <button id="delete-playlist-button" class="ds-btn ds-btn--sm ds-btn--quiet ds-btn--danger ds-caption" type="button" @click="callbacks.deletePlaylist()">删除</button>
                </div>

</template>
