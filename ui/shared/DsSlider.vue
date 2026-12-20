<script setup lang="ts">
import type { ObjectDirective } from "vue";
import { applySettingsField, type FieldBinding } from "./field-directive.ts";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  id: string;
  outputId?: string;
  label: string;
  description?: string;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  valueText: string;
  percent: number;
  field?: FieldBinding;
  disabled?: boolean;
  onInput?: (value: string, event: Event) => void;
}>();

const vField: ObjectDirective<HTMLInputElement, FieldBinding | undefined> = {
  mounted: (element, binding) => applySettingsField(element, binding.value),
  updated: (element, binding) => applySettingsField(element, binding.value, binding.oldValue ?? undefined),
};

function handleInput(event: Event): void {
  props.onInput?.((event.target as HTMLInputElement).value, event);
}
</script>
<template>
  <label class="ds-range-row ds-body" :style="{ '--p': `${percent}%` }">
    <span class="ds-range-head">
      <span class="ds-range-label">{{ label }}<small v-if="description" class="ds-caption">{{ description }}</small></span>
      <output :id="outputId" class="ds-range-value ds-caption">{{ valueText }}</output>
    </span>
    <input v-bind="$attrs" :id="id" class="ds-range ds-range--setting" type="range" :min="min" :max="max" :value="defaultValue" :step="step" :disabled="disabled" v-field="field" :onInput="onInput ? handleInput : undefined" />
  </label>
</template>
