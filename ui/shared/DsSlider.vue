<script setup lang="ts">
import { computed } from "vue";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  id: string;
  outputId?: string;
  label: string;
  description?: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  valueText: string;
  disabled?: boolean;
  onInput?: (value: string, event: Event) => void;
}>();

const percent = computed(() => (props.value - props.min) * 100 / (props.max - props.min));

function handleInput(event: Event): void {
  props.onInput?.((event.target as HTMLInputElement).value, event);
}
</script>
<template>
  <label class="ds-range-row ds-body" :style="{ '--p': percent + '%' }">
    <span class="ds-range-head">
      <span class="ds-range-label">{{ label }}<small v-if="description" class="ds-caption">{{ description }}</small></span>
      <output :id="outputId" class="ds-range-value ds-caption">{{ valueText }}</output>
    </span>
    <input v-bind="$attrs" :id="id" class="ds-range ds-range--setting" type="range" :min="min" :max="max" :value="value" :step="step" :disabled="disabled" :onInput="onInput ? handleInput : undefined" />
  </label>
</template>
