<script lang="ts">
import { defineComponent, h, mergeProps, onBeforeUnmount, type PropType, type VNode } from "vue";
import Icon from "../app/components/Icon.vue";
import { isMobile } from "../platform/viewport.ts";
import { guardTaps, openSheet, registerSheet } from "./sheet.ts";
import { SelectContent, SelectItem, SelectItemText, SelectPortal, SelectRoot, SelectTrigger, SelectValue, SelectViewport, type AcceptableValue } from "reka-ui";

type Option = Readonly<{ value: string; label: string; title?: string; disabled?: boolean }>;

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
    let drawer: ReturnType<typeof openSheet> = null;
    // 返回键和点遮罩都等于在列表上按 Esc。点过遮罩以后焦点可能已经不在列表里，不能发给当前焦点，否则设置页会当成自己的返回。
    const close = () => document.querySelector(".ds-listbox")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    // 手机上列表外面那层就是遮罩，Reka 把它算作列表里面。
    function mounted({ el }: VNode): void {
      const panel = (el as Node).parentElement?.closest<HTMLElement>(".ds-listbox");
      const scrim = panel?.closest<HTMLElement>("[data-reka-popper-content-wrapper]");
      if (!panel || !scrim) return;
      drawer = openSheet(panel, close, scrim);
      if (!drawer) return;
      // 列表在手指抬起时就打开，打开它的那次点击随后会落到遮罩上，只认从遮罩上按下的。
      let pressed = false;
      scrim.addEventListener("pointerdown", event => { pressed = event.target === scrim; });
      scrim.addEventListener("click", event => { if (pressed && event.target === scrim) close(); });
    }
    function opened(open: boolean): void {
      unregister?.();
      if (!open && isMobile()) guardTaps();
      unregister = open ? registerSheet(close) : null;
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
            h(Icon, { name: "selectArrow", size: props.menu ? "xs" : "sm" }),
          ],
        }),
        h(SelectPortal, { to: "body" }, {
          default: () => h(SelectContent, { class: ["ds-popover ds-listbox", { "ds-listbox--menu": props.menu }], position: "popper", collisionPadding: 8, sideOffset: 4 }, {
            default: () => [
              h(SelectViewport, { class: "ds-select-viewport", onVnodeMounted: mounted, onVnodeBeforeUnmount: () => { drawer?.dispose(); drawer = null; } }, {
                default: () => props.options.map(option => h(SelectItem, {
                  key: option.value, value: option.value, class: "ds-option ds-body", disabled: option.disabled,
                  onSelect: option.value === props.value ? () => emit("reselect", option.value) : undefined,
                  title: option.title, "data-value": option.value,
                }, {
                  default: () => [
                    h(SelectItemText, null, { default: () => option.label }),
                    option.value === props.value ? h(Icon, { name: "selectCheck", size: "sm", class: "ds-option-check" }) : null,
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
