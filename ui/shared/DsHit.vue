<script setup lang="ts">
/** 铺满所在卡片或列表行的点击区，外观由所在的卡片决定。卡片里的其他按钮要放在它后面。 */
defineProps<{ label: string; title?: string; current?: boolean }>();
</script>
<template>
  <button type="button" class="ds-hit" :aria-label="label" :title="title" :aria-current="current ? 'true' : undefined"></button>
</template>
