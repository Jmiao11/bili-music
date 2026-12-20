<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";
import FloatingBackdrop from "../features/settings/components/FloatingBackdrop.vue";
import type { DynamicBackgroundPresentation } from "../features/settings/dynamic-background.ts";
import DsIconButton from "./DsIconButton.vue";

const props = withDefaults(defineProps<{
  id: string;
  maskClass?: string;
  panelClass?: string;
  open: boolean;
  hidden: boolean;
  titleId: string;
  describedBy?: string;
  coverColor?: string;
  surfaceStyle?: Readonly<Record<string, string>>;
  showBackdrop?: boolean;
  background?: DynamicBackgroundPresentation;
  onGeometry?: (element: HTMLElement) => () => void;
  maskRef?: (element: HTMLDivElement | null) => void;
  showHeader?: boolean;
  title?: string;
  subtitle?: string;
  subtitleId?: string;
  closeButtonId?: string;
  closeLabel?: string;
  closeButtonRef?: (element: HTMLButtonElement | null) => void;
  onClose?: () => void;
  revision?: unknown;
  status?: string;
}>(), { showHeader: true });

function bindMask(value: Element | ComponentPublicInstance | null): void {
  props.maskRef?.(value as HTMLDivElement | null);
}
</script>
<template>
  <div :id="id" :ref="bindMask" :class="[maskClass ?? 'settings-mask', { 'is-open': open }]" :aria-hidden="!open" :hidden="hidden" :style="coverColor ? { '--cover-color': coverColor } : undefined">
    <div :class="panelClass ?? 'settings-panel panel'" :style="surfaceStyle" role="dialog" aria-modal="true" :aria-labelledby="titleId" :aria-describedby="describedBy">
      <FloatingBackdrop v-if="showBackdrop && background" :model="background" :on-geometry="onGeometry" />
      <header v-if="showHeader !== false" class="settings-header">
        <div>
          <h2 :id="titleId">{{ title }}</h2>
          <p v-if="subtitleId !== undefined" :id="subtitleId" :hidden="!subtitle">{{ subtitle }}</p>
          <slot name="header-extra" />
        </div>
        <DsIconButton v-if="closeButtonId || onClose" :id="closeButtonId" :button-ref="closeButtonRef" class="tool-button" icon="x" :icon-size="16" :label="closeLabel ?? '关闭'" :onClick="onClose" />
      </header>
      <slot name="header" />
      <slot />
      <slot name="footer" />
    </div>
  </div>
</template>
