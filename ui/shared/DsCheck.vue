<script setup lang="ts">
import Icon from "../app/components/Icon.vue";
/** 一整行都能点的勾选项。 */
defineProps<{ checked: boolean; disabled?: boolean; label?: string; onChange: (checked: boolean) => void }>();
</script>
<template>
  <label class="ds-check">
    <input type="checkbox" :checked="checked" :disabled="disabled" :aria-label="label" @change="onChange(($event.target as HTMLInputElement).checked)" />
    <span class="ds-check-mark" aria-hidden="true"><Icon name="checkMark" size="xs" /></span>
    <slot />
  </label>
</template>
