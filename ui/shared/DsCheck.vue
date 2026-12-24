<script setup lang="ts">
/** 一整行都能点的勾选项。 */
defineProps<{ checked: boolean; disabled?: boolean; label?: string; onChange: (checked: boolean) => void }>();
</script>
<template>
  <label class="ds-check">
    <input type="checkbox" :checked="checked" :disabled="disabled" :aria-label="label" @change="onChange(($event.target as HTMLInputElement).checked)" />
    <span class="ds-check-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="m6 12.5 4 4 8-9" /></svg></span>
    <slot />
  </label>
</template>
