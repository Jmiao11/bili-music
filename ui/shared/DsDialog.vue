<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";
import DsIconButton from "./DsIconButton.vue";

const props = withDefaults(defineProps<{
  id: string;
  maskClass?: string;
  panelClass?: string;
  open: boolean;
  hidden: boolean;
  titleId: string;
  describedBy?: string;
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
  <div :id="id" :ref="bindMask" :class="[maskClass ?? 'settings-mask', { 'is-open': open }]" :aria-hidden="!open" :hidden="hidden">
    <div :class="panelClass ?? 'settings-panel panel'" role="dialog" aria-modal="true" :aria-labelledby="titleId" :aria-describedby="describedBy">
      <header v-if="showHeader !== false" class="settings-header">
        <div>
          <h2 :id="titleId">{{ title }}</h2>
          <p v-if="subtitleId !== undefined" :id="subtitleId" :hidden="!subtitle">{{ subtitle }}</p>
          <slot name="header-extra" />
        </div>
        <slot name="tools" />
        <DsIconButton v-if="closeButtonId || onClose" :id="closeButtonId" :button-ref="closeButtonRef" icon="x" :icon-size="16" :label="closeLabel ?? '关闭'" :onClick="onClose" />
      </header>
      <slot name="header" />
      <slot />
      <slot name="footer" />
    </div>
  </div>
</template>
