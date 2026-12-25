<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";
import Icon from "../app/components/Icon.vue";
import type { IconName, IconSize } from "./icons.ts";

const props = withDefaults(defineProps<{
  label: string;
  title?: string;
  icon?: IconName;
  iconSize?: IconSize;
  /** 图标换成选中的图形。 */
  active?: boolean;
  size?: "md" | "sm";
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  buttonRef?: (element: HTMLButtonElement | null) => void;
}>(), { size: "md" });

function bindButton(value: Element | ComponentPublicInstance | null): void {
  props.buttonRef?.(value as HTMLButtonElement | null);
}
</script>
<template>
  <button :ref="bindButton" :type="type ?? 'button'" class="ds-ib" :class="{ 'ds-ib--sm': size === 'sm' }" :aria-label="label" :title="title ?? label" :disabled="disabled">
    <slot><Icon v-if="icon" :name="icon" :active="active" :size="iconSize" /></slot>
  </button>
</template>
