<script setup lang="ts">
import Icon from "../app/components/Icon.vue";
/** 空状态：图标、一句标题、一句说明，操作放在默认插槽。 */
defineProps<{ icon: InstanceType<typeof Icon>["$props"]["name"]; title: string; text?: string }>();
</script>
<template>
  <div class="ds-empty" role="status">
    <Icon :name="icon" :size="28" />
    <p class="ds-title-sm">{{ title }}</p>
    <p v-if="text" class="ds-body">{{ text }}</p>
    <div v-if="$slots.default" class="ds-empty-actions"><slot /></div>
  </div>
</template>
