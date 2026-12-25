# IconButton

只有图标的按钮（`.ds-ib`），点击区由 `--ds-hit`（32px）定义，图标默认 `--ds-icon`。

- 默认 `text-2`，悬停 `hover` 底 + `text` 色，按下缩放到 .92。
- 可切换按钮同时维护 `active`（换图形）和 `aria-pressed`；所有纯图标按钮必须有 `aria-label`，需要提示时加 `title`。
- 播放栏图标与专用按钮尺寸沿用[现行界面规则](../../../../ui-spec.md)。
