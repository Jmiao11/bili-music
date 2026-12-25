<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import DsEmpty from "../../../shared/DsEmpty.vue";
defineProps<{query: string; clear: () => void}>();
</script>
<template>
  <DsEmpty icon="searchOutline" title="没有找到" :text="`这里没有和「${query}」有关的歌。`"><DsButton @click="clear">清除搜索</DsButton></DsEmpty>
</template>
