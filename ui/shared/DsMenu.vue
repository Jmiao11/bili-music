<script setup lang="ts">
import type { ComponentPublicInstance, CSSProperties } from "vue";
import FloatingBackdrop from "../features/settings/components/FloatingBackdrop.vue";
import type { DynamicBackgroundPresentation } from "../features/settings/dynamic-background.ts";

const props = defineProps<{
  id?: string;
  label: string;
  menuClass?: string;
  position?: Readonly<{ left: number; bottom?: number; top?: number }>;
  surfaceStyle?: Readonly<Record<string, string>>;
  showBackdrop?: boolean;
  background?: DynamicBackgroundPresentation;
  onGeometry?: (element: HTMLElement) => () => void;
  menuRef?: (element: HTMLElement | null) => void;
  revision?: unknown;
}>();

function positionStyle(): CSSProperties | undefined {
  const position = props.position;
  if (!position) return undefined;
  const style: CSSProperties = { left: `${position.left}px` };
  if (position.bottom !== undefined) style.bottom = `${position.bottom}px`;
  if (position.top !== undefined) style.top = `${position.top}px`;
  return style;
}

function bindMenu(value: Element | ComponentPublicInstance | null): void {
  props.menuRef?.(value as HTMLElement | null);
}
</script>
<template>
  <div :id="id" :ref="bindMenu" :class="['ds-menu', menuClass]" role="menu" :aria-label="label" :style="[positionStyle(), surfaceStyle]">
    <FloatingBackdrop v-if="showBackdrop && background" :model="background" :on-geometry="onGeometry" />
    <slot />
  </div>
</template>
