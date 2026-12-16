# SegmentedControl

胶囊形的单选分段（`.ds-seg`），用于搜索分区 / 类型筛选、设置里的主题选择。

- 外框 `hover` 底、3px 内边距；按钮高 28px、12px 字。
- 选中项 `paper` 底、`text` 色、500 字重、细投影；切换时底色与颜色过渡 `t-base` `ease`。
- 用 `aria-pressed` 表达选中，外层 `role="group"` 加 `aria-label`；现有的 `role="tablist"` / `role="tab"` + `aria-selected` 写法（搜索页）保持不变，样式两种都支持。
- 选项 2–4 个；超过 4 个改用下拉菜单。
- 实现建议：Reka UI 的 ToggleGroup（单选模式）提供键盘方向键切换，外观用本组件的类。

**旧类对照（批次 ①）**：搜索页的 `music-tab`（分区与排序两组）→ 分段选择器；设置的 `theme-option`（深色、浅色、背景图、动态四项）→ 分段选择器，选「背景图」后在下方展开选图按钮与两个设置滑块。
