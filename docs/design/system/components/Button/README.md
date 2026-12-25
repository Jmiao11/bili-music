# Button

胶囊形文字按钮。四种样式、两种尺寸；不再有别的按钮外观。

| 样式 | 类 | 用在哪里 |
|---|---|---|
| 主按钮 | `.ds-btn.ds-btn--primary` | 一屏最多一个：「播放全部」「播放」「搜索」「保存」 |
| 次级 | `.ds-btn` | 其余所有按钮：「随机播放」「导入」「测试连接」 |
| 安静 | `.ds-btn.ds-btn--quiet` | 弹窗里的「取消」、行内「换一批」「查看全部」、链接式操作 |
| 危险 | `.ds-btn.ds-btn--danger` | 删除、清空、退出同步；安静 + 危险用于不显眼的「清空」 |

- 尺寸：标准高使用 `control-md`，小号 `.ds-btn--sm` 使用 `control-sm`，用于工具栏、提示条、队列面板头部、设置行内操作。
- 主按钮 `accent` 底、`on-accent` 字、600 字重、`shadow-button`；次级 `hover` 底，悬停 `sel`；安静无底，悬停 `hover`；危险 `danger` 字加 12% 的 `danger` 底。
- 按下缩放到 .96（`t-fast` `ease`）；键盘焦点 2px `ink` 焦点环（浅色主题下 `accent` 不到 3:1，所以焦点环用 `ink`）。
- 图标在文字左侧，大小用默认的 `--ds-icon`。
- 禁用：40% 不透明度，不换颜色，不响应悬停。
- 录制快捷键：`.is-recording`，`ink` 描边与浅底，左侧小圆点慢闪，文字改为「按下新的组合键…」。Esc 取消。

**旧类对照（批次 ①）**

| 旧类 | 新样式 |
|---|---|
| `primary-cta` | 主按钮 |
| `secondary-button` | 次级 |
| `secondary-button danger-action` | 危险 |
| `secondary-button shortcut-record-button` | 小号次级 + `.is-recording` |
| `small-button` | 小号次级 |
| `small-button quiet` | 小号安静 |
| `small-button quiet danger` | 小号安静 + 危险 |
| `home-text-button`、`playlist-source-link` | 小号安静 |
