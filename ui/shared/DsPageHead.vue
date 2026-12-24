<script setup lang="ts">
/** 普通页面的页头：标题、一行说明、右侧工具。带封面的列表页用 LibraryPageHeader。 */
defineProps<{ title: string; titleId?: string; meta?: string; metaId?: string }>();
</script>
<template>
  <header class="ds-page-head">
    <div class="ds-page-head-copy">
      <h1 :id="titleId" class="ds-page-title">{{ title }}</h1>
      <p v-if="meta !== undefined || $slots.meta" :id="metaId" class="ds-body" role="status" :hidden="!meta && !$slots.meta"><slot name="meta">{{ meta }}</slot></p>
    </div>
    <div v-if="$slots.default" class="ds-page-head-tools"><slot /></div>
  </header>
</template>
