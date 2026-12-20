<script setup lang="ts">
import type { ObjectDirective } from "vue";
import { applySettingsField, type FieldBinding } from "./field-directive.ts";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  id?: string;
  checked?: boolean;
  field?: FieldBinding;
  disabled?: boolean;
  ariaLabel?: string;
  ariaLabelledby?: string;
  ariaDescribedby?: string;
  onChange?: (checked: boolean, event: Event) => void;
}>();

const vField: ObjectDirective<HTMLInputElement, FieldBinding | undefined> = {
  mounted: (element, binding) => applySettingsField(element, binding.value),
  updated: (element, binding) => applySettingsField(element, binding.value, binding.oldValue ?? undefined),
};

function handleChange(event: Event): void {
  props.onChange?.((event.target as HTMLInputElement).checked, event);
}
</script>
<template>
  <span class="ds-switch">
    <input v-bind="$attrs" :id="id" type="checkbox" role="switch" :disabled="disabled" :aria-label="ariaLabel" :aria-labelledby="ariaLabelledby" :aria-describedby="ariaDescribedby" :checked="field ? undefined : checked" v-field="field" :onChange="onChange ? handleChange : undefined" />
    <span aria-hidden="true"></span>
  </span>
</template>
