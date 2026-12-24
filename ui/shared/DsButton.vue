<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";

const props = withDefaults(defineProps<{
  /** primary 是强调色，一页最多一个；solid 是中性实底，用于列表页的「播放」。 */
  variant?: "secondary" | "primary" | "solid" | "quiet" | "danger" | "quiet-danger";
  size?: "md" | "sm";
  type?: "button" | "submit" | "reset";
  recording?: boolean;
  disabled?: boolean;
  buttonRef?: (element: HTMLButtonElement | null) => void;
}>(), { variant: "secondary", size: "md" });

function buttonClass(): string[] {
  const classes = ["ds-btn"];
  if (props.size === "sm") classes.push("ds-btn--sm");
  if (props.variant === "primary") classes.push("ds-btn--primary");
  if (props.variant === "solid") classes.push("ds-btn--solid");
  if (props.variant === "quiet") classes.push("ds-btn--quiet");
  if (props.variant === "danger") classes.push("ds-btn--danger");
  if (props.variant === "quiet-danger") classes.push("ds-btn--quiet", "ds-btn--danger");
  if (props.recording) classes.push("is-recording");
  if (props.size === "sm") {
    classes.push(props.variant === "quiet" || props.variant === "quiet-danger" ? "ds-caption" : "ds-label");
  } else {
    classes.push(props.variant === "primary" || props.variant === "solid" ? "ds-label" : "ds-body");
  }
  return classes;
}

function bindButton(value: Element | ComponentPublicInstance | null): void {
  props.buttonRef?.(value as HTMLButtonElement | null);
}
</script>
<template>
  <button :ref="bindButton" :type="type ?? 'button'" :disabled="disabled" :class="buttonClass()">
    <slot />
  </button>
</template>
