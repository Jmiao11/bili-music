<script setup lang="ts">
defineProps<{
  title?: string;
  description?: string;
  labelFor?: string;
  titleId?: string;
  descriptionId?: string;
  disabled?: boolean;
  vertical?: boolean;
  hidden?: boolean;
}>();
</script>
<template>
  <div class="ds-setting-row" :class="{ 'is-disabled': disabled, 'is-vertical': vertical }" :hidden="hidden">
    <div class="ds-setting-row-main">
      <div class="ds-setting-row-copy">
        <component :is="labelFor ? 'label' : 'span'" v-if="title || $slots['title-extra']" :for="labelFor" :id="titleId" class="ds-setting-row-title ds-body">{{ title }}<slot name="title-extra" /></component>
        <p v-if="description || $slots.description" :id="descriptionId" class="ds-setting-row-desc ds-caption"><slot name="description">{{ description }}</slot></p>
        <slot name="meta" />
      </div>
      <div v-if="$slots.default" class="ds-setting-row-control"><slot /></div>
    </div>
    <div v-if="$slots.below" class="ds-setting-row-below"><slot name="below" /></div>
  </div>
</template>
