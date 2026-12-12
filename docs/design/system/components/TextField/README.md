# TextField

单行输入框。两种外形：表单字段（圆角 12，`radius-md`）用于设置和弹窗；胶囊（`.bm-input--pill`）用于页面搜索、列表筛选、首页推荐提示这类工具栏输入。

- 结构：`.bm-field` 包住标签、`.bm-input` 外框和说明文字。外框负责背景、描边和焦点，里面的 `<input>` 无边框、透明。
- 尺寸：默认高 36px（`control-md`）、13px 字；页面搜索用 `.bm-input--lg`，高 44px（`control-lg`）、14px 字。
- 颜色：`hover` 底加 1px `field-line` 内描边；悬停底变 `sel`。占位文字 `text-3`。
- 焦点：只要光标在框内就显示（不限键盘），1px `ink` 描边加 3px 24% `ink` 的外晕，`t-fast` 过渡。
- 出错：`.is-invalid` 描边换 `danger`；错误说明放在框下，`danger` 色，写清怎么改（「链接里没有找到收藏夹编号」），不写「输入有误」。
- 禁用 `.is-disabled`：40% 不透明度。只读 `.is-readonly`：去掉底色，只留 `line` 描边，文字 `text-2`。
- 前置图标 16px、`text-3`，聚焦时变 `text-2`；清除按钮 22px 圆形，有内容时才出现；字数或结果数用 `.bm-input-count`（11px、等宽数字）。
- 标签用 `label` 字样（12/16/500，`text-2`），说明用 `caption`（`text-3`）。
- 密码框：保持现有逻辑（留空即不修改），不新增显示密码按钮；占位文字说明留空的含义。
- 搜索历史下拉：用 Select 的展开列表样式（`.bm-glass.bm-pop` + `.bm-option`），从搜索框下沿生长；每项右侧有删除按钮，底部有「清空历史」（小号安静危险按钮）。

**旧类对照（批次 ①）**：`settings-input-frame` + `settings-input` → 表单字段；`library-name-field` → 表单字段；`#search-keyword` → 胶囊大号；`library-filter-input` → 胶囊加计数；`home-hint-input` → 胶囊加字数；`playlist-source-fallback` → 只读；`#lyrics-manual-input` → 胶囊（沉浸页上，批次 ⑦ 再定颜色）。
