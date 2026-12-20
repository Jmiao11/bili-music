<script setup lang="ts">
const props = withDefaults(defineProps<{
  variant?: "secondary" | "primary" | "quiet" | "danger" | "quiet-danger";
  size?: "md" | "sm";
  type?: "button" | "submit" | "reset";
  recording?: boolean;
  disabled?: boolean;
}>(), { variant: "secondary", size: "md" });

function buttonClass(): string[] {
  const classes = ["ds-btn"];
  if (props.size === "sm") classes.push("ds-btn--sm");
  if (props.variant === "primary") classes.push("ds-btn--primary");
  if (props.variant === "quiet") classes.push("ds-btn--quiet");
  if (props.variant === "danger") classes.push("ds-btn--danger");
  if (props.variant === "quiet-danger") classes.push("ds-btn--quiet", "ds-btn--danger");
  if (props.recording) classes.push("is-recording");
  if (props.size === "sm") {
    classes.push(props.variant === "quiet" || props.variant === "quiet-danger" ? "ds-caption" : "ds-label");
  } else {
    classes.push(props.variant === "primary" ? "ds-label" : "ds-body");
  }
  return classes;
}
</script>
<template>
  <button :type="type ?? 'button'" :disabled="disabled" :class="buttonClass()">
    <slot />
  </button>
</template>
