<script setup lang="ts">
import DsIconButton from "../../../shared/DsIconButton.vue";
import type {PageCallbacks} from '../../../app/root-controls.ts';
defineProps<{visible:boolean;callbacks:PageCallbacks}>();
</script>
<template>
  <div id="playlist-actions" class="playlist-actions" :hidden="!visible">
    <DsIconButton id="rename-playlist-button" label="改名" icon="rename" @click="callbacks.renamePlaylist()" />
    <DsIconButton id="delete-playlist-button" label="删除歌单" icon="delete" @click="callbacks.deletePlaylist()" />
  </div>
</template>
