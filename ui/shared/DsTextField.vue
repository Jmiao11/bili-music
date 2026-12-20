<script setup lang="ts">
import type { ComponentPublicInstance, ObjectDirective } from "vue";
import { applySettingsField, type FieldBinding } from "./field-directive.ts";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  id: string;
  label: string;
  type?: "text" | "url" | "password" | "search";
  placeholder?: string;
  autocomplete?: string;
  spellcheck?: boolean;
  wide?: boolean;
  readonly?: boolean;
  disabled?: boolean;
  field?: FieldBinding;
  inputRef?: (input: HTMLInputElement | null) => void;
  onInput?: (value: string, event: Event) => void;
}>();

const vField: ObjectDirective<HTMLInputElement, FieldBinding | undefined> = {
  mounted: (element, binding) => applySettingsField(element, binding.value),
  updated: (element, binding) => applySettingsField(element, binding.value, binding.oldValue ?? undefined),
};

function bindInput(value: Element | ComponentPublicInstance | null): void {
  props.inputRef?.(value as HTMLInputElement | null);
}

function handleInput(event: Event): void {
  props.onInput?.((event.target as HTMLInputElement).value, event);
}
</script>
<template>
  <label class="ds-field" :class="{ 'ds-field--wide': wide }" :for="id">
    <span class="ds-label">{{ label }}<slot name="label-extra" /></span>
    <span class="ds-input ds-body" :class="{ 'is-readonly': readonly }">
      <slot name="prefix" />
      <input v-bind="$attrs" :id="id" :ref="bindInput" :type="type ?? 'text'" :placeholder="placeholder" :autocomplete="autocomplete" :spellcheck="spellcheck" :readonly="readonly" :disabled="disabled" v-field="field" :onInput="onInput ? handleInput : undefined" />
      <slot name="suffix" />
    </span>
  </label>
</template>
