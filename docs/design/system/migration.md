# 令牌维护与样式检查

编辑 [tokens.json](tokens.json) 后，运行 `node scripts/design/generate-ds-tokens.ts`。脚本会生成 `ui/styles/ds-tokens.css`（带注释）、`ui/styles/ds-tokens.runtime.css`（主窗和迷你窗加载）和 `ui/styles/ds-tokens.mobile.css`（主窗在手机宽度下加载，来自各令牌的 `mobile` 值），并同步更新 `ui/features/settings/settings-state.ts` 的 `ACCENT_COLORS` 声明。使用同一命令加 `--check` 检查一致性，`tests/ds-tokens.test.ts` 已调用这一检查。

强调色设置键由 `color.presets` 维护，沿用原有键、顺序和默认项。深色主题的 `ink` 由色面值提亮，动态主题由色面值压暗，浅色使用对应预设值，默认粉色使用 `ink` 令牌的浅色值。主窗与迷你窗继续使用现有主题字段，尚未统一到 `--ds-*` 的区域继续接收旧强调色变量。

`npm run lint:css` 检查正式样式中的颜色、圆角、字号、字重、时长、缓动和 z-index 字面值，并统计组件里没有用 `DsButton`、`DsIconButton` 的裸按钮（`ds/bare-button`）。存量违规由 [stylelint-baseline.json](../stylelint-baseline.json) 记录，新增计数会失败；当渐进优化使字面值计数下降时，使用 `npm run lint:css -- --update` 收紧基线。合理例外以行内禁用注释说明理由。
