import { h, withModifiers } from "vue";
import Icon from "../../app/components/Icon.vue";
import type { IconName } from "../../shared/icons.ts";
import { closeSwipe } from "../../shared/row-gestures.ts";

/** 左滑露出的一个按钮。点完把行收回去；移除时行会自己消失。 */
function swipeButton(icon: IconName, label: string, run: () => void, disabled = false) {
  return h("button", { type: "button", tabindex: -1, disabled, onClick: withModifiers(() => { closeSwipe(); run(); }, ["stop"]) }, [h(Icon, { name: icon }), h("span", label)]);
}

export { swipeButton };
