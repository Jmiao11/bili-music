<script lang="ts">
import { h, type FunctionalComponent } from "vue";
import { iconGlyph, type IconName, type IconSize } from "../../shared/icons.ts";

/** 列表里每行有好几个，所以用函数式组件；画法写在属性上，样式只管大小和颜色。 */
const Icon: FunctionalComponent<{ name: IconName; active?: boolean; size?: IconSize }> = ({ name, active, size }) => {
  const { attrs, paths } = iconGlyph(name, active);
  return h("svg", { class: size ? `ui-icon ui-icon--${size}` : "ui-icon", ...attrs, "aria-hidden": "true", focusable: "false" }, paths.map(d => h("path", { d })));
};
Icon.props = ["name", "active", "size"];
export default Icon;
</script>
