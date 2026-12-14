# Menu

弹出菜单（音质、更多、设置气泡）：玻璃材质，`radius` 18、内边距 6，菜单项高 ≥ 38、`radius-md`。

- 出现：从触发按钮的方向生长（`transform-origin` 指向按钮），`scale(.9) translateY(8px)` → 原位，`t-slow` `spring`；收回走 `t-base` `ease-emph`，原路回去。
- 菜单项：13px，副标题 12 `text-3`；悬停 `sel`；单选项用 `menuitemradio` + `aria-checked`，选中项文字和对勾用 `ink`。
- 底部说明用 11px `text-3`，上方一条 `line`。
- 必须渲染在玻璃容器外（根级），否则在 Chromium 里背景模糊只能取到父玻璃里的内容。
- 点击外部、按 Esc、选中一项后关闭；焦点回到触发按钮。
- 手机端不用气泡菜单，改用底部弹层（同样是玻璃，圆角 32，项高 50）。
- 实现建议：Reka UI 的 DropdownMenu / Popover 负责键盘、焦点与无障碍，外观用本组件的类。
