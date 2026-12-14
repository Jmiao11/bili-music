<script lang="ts">
import { defineComponent, h, mergeProps, type PropType } from "vue";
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
  },
  emits: { change: (value: string) => typeof value === "string" },
  setup(props, { attrs, emit }) {
    function change(value: AcceptableValue | AcceptableValue[]) {
      if (typeof value === "string" && value !== props.value) emit("change", value);
    }
    return () => h(SelectRoot, {
      modelValue: props.value, disabled: props.disabled, "onUpdate:modelValue": change,
    }, {
      default: () => [
        h(SelectTrigger, mergeProps(attrs, { class: "ds-select ds-body", value: props.value, disabled: props.disabled }), {
          default: () => [
            h(SelectValue, { class: "ds-select-value" }, { default: () => props.options.find(option => option.value === props.value)?.label }),
            icon("m6 9 6 6 6-6"),
          ],
        }),
        h(SelectPortal, { to: "body" }, {
          default: () => h(SelectContent, { class: "ds-glass ds-pop ds-listbox", position: "popper" }, {
            default: () => h(SelectViewport, { class: "ds-select-viewport" }, {
              default: () => props.options.map(option => h(SelectItem, {
                key: option.value, value: option.value, class: "ds-option ds-body", disabled: option.disabled,
                title: option.title, "data-value": option.value,
              }, {
                default: () => [
                  h(SelectItemText, null, { default: () => option.label }),
                  option.value === props.value ? icon("m5 12 4 4L19 6") : null,
                ],
              })),
            }),
          }),
        }),
      ],
    });
  },
});
</script>
