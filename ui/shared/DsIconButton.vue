<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";
import Icon from "../app/components/Icon.vue";

const props = withDefaults(defineProps<{
  label: string;
  title?: string;
  icon?: InstanceType<typeof Icon>["$props"]["name"];
  iconSize?: number;
  size?: "md" | "sm";
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  buttonRef?: (element: HTMLButtonElement | null) => void;
}>(), { iconSize: 16, size: "md" });

function bindButton(value: Element | ComponentPublicInstance | null): void {
  props.buttonRef?.(value as HTMLButtonElement | null);
}
</script>
<template>
  <button :ref="bindButton" :type="type ?? 'button'" class="ds-ib" :class="{ 'ds-ib--sm': size === 'sm' }" :aria-label="label" :title="title ?? label" :disabled="disabled">
    <slot><Icon v-if="icon" :name="icon" :class="{ 'is-solid': icon === 'play' }" :size="iconSize ?? 16" /></slot>
  </button>
</template>
