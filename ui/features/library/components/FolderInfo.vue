<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import CoverImage from "./CoverImage.vue";

/** 一行收藏夹：有封面放封面，没有的用图标区分私密、公开和合集。 */
defineProps<{ folder: CommandContract.AccountFavoriteFolder }>();
</script>
<template>
  <span class="folder-art">
    <CoverImage v-if="folder.coverUrl" :src="folder.coverUrl" bucket="square" />
    <Icon v-else :name="folder.kind === 'bili-season' ? 'listMusic' : folder.isPrivate ? 'lock' : 'folder'" :size="16" />
  </span>
  <span class="pick-copy">
    <strong :title="folder.title">{{ folder.title }}</strong>
    <small>{{ folder.count }} 首 · {{ folder.kind === 'bili-season' ? '合集' : folder.isPrivate ? '私密' : '公开' }}</small>
  </span>
</template>
