<script setup lang="ts">
import CoverImage from "./CoverImage.vue";
defineProps<{ folder: CommandContract.AccountFavoriteFolder }>();
</script>
<template>
  <div class="folder-info">
    <span class="folder-art"><CoverImage :src="folder.coverUrl ?? ''" bucket="thumb" /></span>
    <div>
      <strong>{{ folder.title }}</strong>
      <p class="ds-caption">{{ folder.count }} 首 · {{ folder.kind === 'bili-season' ? '合集' : folder.isPrivate ? '私密' : '公开' }}</p>
    </div>
  </div>
</template>
