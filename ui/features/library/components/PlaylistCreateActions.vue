<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import type {PageCallbacks} from '../../../app/root-controls.ts';
defineProps<{callbacks:PageCallbacks}>();
</script>
<template>
            <div class="playlist-create-actions">
              <DsButton id="import-playlist-button" @click="callbacks.importPlaylist()"><Icon name="download" :size="16" />从收藏夹导入</DsButton>
              <DsButton id="create-playlist-button" @click="callbacks.createPlaylist()"><Icon name="plus" :size="16" />新建歌单</DsButton>
            </div>

</template>
