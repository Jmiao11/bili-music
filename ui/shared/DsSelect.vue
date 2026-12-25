<script lang="ts">
import { defineComponent, h, mergeProps, onBeforeUnmount, type PropType } from "vue";
import { registerSheet } from "./sheet.ts";
import { SelectContent, SelectItem, SelectItemText, SelectPortal, SelectRoot, SelectTrigger, SelectValue, SelectViewport, type AcceptableValue } from "reka-ui";

type Option = Readonly<{ value: string; label: string; title?: string; disabled?: boolean }>;

const icon = (path: string) => h("svg", {
  viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "aria-hidden": true,
}, [h("path", { d: path })]);

export default defineComponent({
  inheritAttrs: false,
  props: {
    value: { type: String, required: true },
    options: { type: Array as PropType<readonly Option[]>, required: true },
    disabled: Boolean,
    menu: Boolean,
    placeholder: String,
  },
  emits: { change: (value: string) => typeof value === "string", reselect: (value: string) => typeof value === "string" },
  setup(props, { attrs, emit, slots }) {
    function change(value: AcceptableValue | AcceptableValue[]) {
      if (typeof value === "string" && value !== props.value) emit("change", value);
    }
    let unregister: (() => void) | null = null;
    // 系统返回键关掉展开的列表，和按 Esc 走同一条路。
    function opened(open: boolean): void {
      unregister?.();
      unregister = open ? registerSheet(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))) : null;
    }
    onBeforeUnmount(() => unregister?.());
    return () => h(SelectRoot, {
      modelValue: props.value, disabled: props.disabled, "onUpdate:modelValue": change, "onUpdate:open": opened,
    }, {
      default: () => [
        h(SelectTrigger, mergeProps(attrs, { class: props.menu ? "ds-menu-trigger" : "ds-select ds-body", value: props.value, disabled: props.disabled }), {
          default: () => [
            h(SelectValue, { class: "ds-select-value" }, { default: () => props.options.find(option => option.value === props.value)?.label ?? props.placeholder }),
            slots.badge?.(),
            icon("m6 9 6 6 6-6"),
          ],
        }),
        h(SelectPortal, { to: "body" }, {
          default: () => h(SelectContent, { class: ["ds-popover ds-listbox", { "ds-listbox--menu": props.menu }], position: "popper", collisionPadding: 8, sideOffset: 4 }, {
            default: () => [
              h(SelectViewport, { class: "ds-select-viewport" }, {
                default: () => props.options.map(option => h(SelectItem, {
                  key: option.value, value: option.value, class: "ds-option ds-body", disabled: option.disabled,
                  onSelect: option.value === props.value ? () => emit("reselect", option.value) : undefined,
                  title: option.title, "data-value": option.value,
                }, {
                  default: () => [
                    h(SelectItemText, null, { default: () => option.label }),
                    option.value === props.value ? icon("m5 12 4 4L19 6") : null,
                  ],
                })),
              }),
            ],
          }),
        }),
      ],
    });
  },
});
</script>
