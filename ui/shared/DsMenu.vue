<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import { ContextMenuContent, ContextMenuRoot, DropdownMenuContent, DropdownMenuRoot } from "reka-ui";
import FloatingBackdrop from "../features/settings/components/FloatingBackdrop.vue";

/** 每次打开都重新挂载：按钮触发用 DropdownMenu，指针坐标用 ContextMenu。 */
const props = defineProps<{
  id: string;
  label: string;
  menuClass?: string;
  anchor: HTMLElement | Readonly<{ x: number; y: number }>;
  opener?: HTMLElement | null;
  onClose: () => void;
}>();

const { anchor } = props;
const trigger = anchor instanceof HTMLElement ? anchor : null;
const returnFocus = trigger ?? props.opener ?? (document.activeElement as HTMLElement | null);
const reference = anchor instanceof HTMLElement ? anchor : {
  getBoundingClientRect: () => ({ x: anchor.x, y: anchor.y, left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 }),
};
let outside = false;

function interactOutside(event: Event): void {
  if (trigger?.contains(event.target as Node)) event.preventDefault(); // 交给按钮自身的点击收起
  else outside = true;
}
function keydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" && event.key !== "Tab") return;
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); }
  props.onClose();
}
// 浮层在列表外，触发位置随列表滚走时收起。
function scroll(event: Event): void {
  const scroller = event.target as Node;
  if (trigger ? scroller.contains(trigger) : !document.getElementById(props.id)?.contains(scroller)) props.onClose();
}

onMounted(() => {
  document.addEventListener("scroll", scroll, { capture: true, passive: true });
  const menu = document.getElementById(props.id);
  (menu?.querySelector<HTMLElement>("[aria-checked='true']") ?? menu?.querySelector<HTMLElement>("[role^='menuitem']:not([data-disabled])"))?.focus({ preventScroll: true });
});
// 同步归还焦点，菜单项随后打开的弹窗才能记住正确的返回位置。
onBeforeUnmount(() => {
  document.removeEventListener("scroll", scroll, true);
  if (!outside && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
});
</script>
<template>
  <component :is="trigger ? DropdownMenuRoot : ContextMenuRoot" open :modal="false" @update:open="onClose()">
    <Teleport to="#app">
      <component
        :is="trigger ? DropdownMenuContent : ContextMenuContent"
        :id="id"
        :class="['ds-popover ds-menu', menuClass]"
        :aria-label="label"
        :aria-labelledby="undefined"
        :reference="reference"
        :align="trigger ? 'end' : 'start'"
        :side-offset="trigger ? 4 : 2"
        :collision-padding="8"
        :hide-when-detached="!!trigger"
        loop
        @interact-outside="interactOutside"
        @close-auto-focus.prevent
        @keydown="keydown"
      >
        <FloatingBackdrop :surface="id" />
        <slot />
      </component>
    </Teleport>
  </component>
</template>
