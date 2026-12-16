# Switch

开关，替换设置里的复选框（响度均衡、音频缓存、自动同步等）。产品里没有需要多选的复选框，所以不单独设计复选框。

- 尺寸使用 `switch-w` / `switch-h`，圆钮 18px，四周留 2px。
- 关闭：轨道 `track`；开启：轨道 `ink`（浅色主题下 `accent` 不到 3:1）。圆钮 `thumb` 白色加 `shadow-thumb`。
- 动效：圆钮位移 `t-slow` `spring`，轨道颜色 `t-base` `ease`；按住时圆钮横向拉宽到 21px。减少动态效果时只保留颜色变化。
- 结构：原生 `<input type="checkbox" role="switch">` 盖在轨道上，状态、键盘（Space）和读屏都由原生控件提供；不需要第三方组件。
- 设置行 `.ds-setting`：左侧标题（13px `text`）与一行说明（12px `text-3`），右侧 `.ds-switch`，整行是 `<label>`，点哪里都能切换；行高至少 52px，行间 1px `line` 分隔。
- 禁用：40% 不透明度；说明文字写清为什么不能改（「同步进行中，完成后可修改」）。
