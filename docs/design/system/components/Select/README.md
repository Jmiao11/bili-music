# Select

下拉框，替换产品里的 9 个原生 `<select>`（设置 8 个、合集工具栏 1 个）。原生下拉的展开列表由浏览器绘制，和玻璃菜单不一致，所以改用自定义组件。

- 收起态 `.ds-select`：与输入框同形（使用 `control-md`、`radius-md`、`hover` 和 `field-line`），文字是当前值，右侧 14px 下箭头；最小宽度 160px。
- 展开：`aria-expanded="true"` 时描边换 `ink`，箭头转 180°（`t-base` `ease-emph`）。
- 展开列表：`.ds-glass.ds-pop` 加 `.ds-listbox`，配合现行弹出浮层与防嵌套滤镜规则（见[材质与浏览器约束](../../materials.md)）；宽度等于触发框，最高 `listbox-max`，超出滚动。列表通过 Reka UI Popper 渲染在门户层，不放在玻璃容器内部。
- 选项 `.ds-option`：高 34px、圆角 8、悬停或键盘高亮 `sel` 底；当前值 `ink` 色、500 字重、右侧对勾。
- 键盘：Enter / Space / ↓ 打开，↑↓ 移动，Home / End，输入首字跳转，Enter 选中，Esc 关闭；关闭后焦点回到触发框。
- 禁用：40% 不透明度；需要说明原因时在下方加说明文字（「开启自动同步后可选」）。
- 实现：Reka UI 的 Select（MIT），用 `position="popper"`；外观只用本组件的类。不做多选、不做搜索框。
