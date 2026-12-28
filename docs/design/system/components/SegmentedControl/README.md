# SegmentedControl

胶囊形的单选分段（`.ds-seg`），用于搜索分区与类型筛选。设置里的主题使用[预览卡片](../../../../ui-spec.md#设置与浮层)。

- 外框 `hover` 底、3px 内边距；按钮高 28px、12px 字。
- 选中项 `paper` 底、`text` 色、500 字重、细投影；切换时底色与颜色过渡 `t-base` `ease`。
- 用 `aria-pressed` 表达选中，外层 `role="group"` 加 `aria-label`；现有的 `role="tablist"` / `role="tab"` + `aria-selected` 写法（搜索页）保持不变，样式两种都支持。
- 选项 2–4 个；超过 4 个改用下拉菜单。
