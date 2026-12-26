# Switch

开关，替换设置里的复选框（响度均衡、音频缓存、自动同步等）。产品里没有需要多选的复选框，所以不单独设计复选框。

- 尺寸使用 `switch-w` / `switch-h`，圆钮 18px，四周留 2px。
- 关闭：轨道 `track`；开启：轨道 `ink`（浅色主题下 `accent` 不到 3:1）。圆钮 `thumb` 白色加 `shadow-thumb`。
- 动效：圆钮位移 `t-slow` `spring`，轨道颜色 `t-base` `ease`；按住时圆钮横向拉宽到 21px。减少动态效果时只保留颜色变化。
- 结构：原生 `<input type="checkbox" role="switch">` 接收点击、键盘（Space）和读屏交互，轨道和圆钮不拦截指针。触屏上直接扩大原生控件到 touch 令牌规定的范围，保持轨道尺寸和动画不变。
- 设置行 `.ds-setting`：左侧标题（13px `text`）与一行说明（12px `text-3`），右侧 `.ds-switch`，通过 label-for 关联标题和开关时，点击标题也能切换；行高至少 52px，行间 1px `line` 分隔。
- 禁用：40% 不透明度；说明文字写清为什么不能改（「同步进行中，完成后可修改」）。
