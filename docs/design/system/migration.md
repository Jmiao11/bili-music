# 令牌生成与迁移

编辑 [tokens.json](tokens.json)，运行 `node scripts/design/generate-ds-tokens.ts`。脚本生成 `ui/styles/ds-tokens.css`（带注释）和 `ui/styles/ds-tokens.runtime.css`（主窗和迷你窗加载），并同步更新 `ui/features/settings/settings-state.ts` 的 `ACCENT_COLORS` 声明。生成的内容随源数据更新。使用同一命令加 `--check` 检查一致性，`tests/ds-tokens.test.ts` 已调用这一检查。

强调色设置键由 `color.presets` 维护。沿用原有键、顺序和默认项，深色及动态主题的 `ink` 沿用色面值，浅色使用对应预设值，默认粉色使用 `ink` 令牌的浅色值。主窗与迷你窗继续使用现有主题字段，尚未迁移的区域继续接收旧强调色变量。

迁移顺序为基础控件（已落地）→ 列表行 → 卡片与封面 → 播放栏 → 侧栏与手机标签栏 → 菜单、弹窗与提示 → 沉浸页与歌词。按组件范围替换旧变量和字面值，确认无引用后移除相应旧变量。每个批次在实际 WebView 中检查受影响主题、焦点和交互。

`npm run lint:css` 检查正式样式中的颜色、圆角、字号、字重、时长、缓动和 z-index 字面值。存量违规由 [stylelint-baseline.json](../stylelint-baseline.json) 记录，新增计数会失败。迁移使计数下降时，使用 `npm run lint:css -- --update` 收紧基线。合理例外以行内禁用注释说明理由。
