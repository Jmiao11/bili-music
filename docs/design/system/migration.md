# 令牌迁移

现状（2026-12-11 盘点）：CSS 变量 230 个，字面颜色 197 种、圆角 22 种、字号 23 种、内边距 98 种、时长 10 种。问题不是缺令牌，而是没人遵守（例如 `--space-5` / `--space-6` 从未被引用，字号里有 12.5px、11.5px、10.5px）。迁移分三步，每一步 App 都保持可用。

## 第一步：落地新令牌（零视觉变化）
新令牌写进 `ui/styles/tokens.css`，**在代码中一律加 `ds-` 前缀**：本系统的令牌 `text` 在代码里是 `var(--ds-text)`，`radius-pill` 是 `var(--ds-radius-pill)`，类型样式 `body` 是 `.ds-body`。原因：现有代码已有同名但取值不同的变量（`--text`、`--line`、`--hover`、`--accent` 等），直接覆盖会改变整个界面。旧变量保持原值不动，不做别名；这一步只新增令牌、不改任何组件，所以外观完全不变。

下表是各组件批次里「旧变量 → 新令牌」的替换对照：某个批次把组件换成 `--ds-*` 后，删掉不再被引用的旧变量；外观随批次逐步切换。

| 旧变量 | 新令牌 | 备注 |
|---|---|---|
| `--root` | `--air` | |
| `--panel`、`--surface`、`--floating-surface` | `--paper` / `--raised` / 玻璃 | 按用途拆：内容容器用 paper，侧栏与队列用 raised，浮层用 GlassSurface |
| `--text` / `--text2` / `--text3`、`--text-1/2/3` | `--text` / `--text-2` / `--text-3` | 两套写法合并为一套 |
| `--accent-r/g/b`、`--accent-rgb`、`--accent` | `--accent`（十六进制） | 不再拆 RGB 分量；透明度用 `color-mix` 在组件 CSS 里算 |
| `--accent-text` | `--ink` | 浅色主题加深规则不变 |
| `--accent-dim` | 删除 | 选中底统一用 `--sel` |
| `--hover`、`--track-hover`、`--nav-hover` | `--hover` | |
| `--active`、`--nav-active`、`--track-row-active` | `--sel` | |
| `--line`、`--line2`、`--line-strong`、`--track-line` | `--line` | 只保留一种线色 |
| `--fs-xs/sm/md/lg/xl` | 字号阶梯（11/12/13/17/22…） | 12.5px → 13，11.5px → 12，10.5px → 11 |
| `--fw-lg` 600、`--fw-xl` 700、`--page-title-weight` 800 | 600 封顶 | |
| `--r-xs/sm/md/lg/pill/full`、`--radius`、`--radius-sm`、`--r-thumbnail` | `--radius-xs…pill` | 9px → 8，11px → 12，10px → 12，16px → 14 |
| `--space-1…6` | `--space-1…10` | 数值不变，补 32 / 40 |
| `--motion-fast` 150、`--motion-base` 200、各处 140/150/160/180ms | `--t-fast` 120 / `--t-base` 200 / `--t-slow` 320 | |
| `--ease-out` 及 93 处 `ease` | `--ease` / `--ease-emph` / `--spring` | |
| `--dialog-shadow`、`--shadow`、21 种字面阴影 | `--shadow-raised` / `--shadow-glass` / `--shadow-pop` / `--shadow-cover` | |
| `--z-*` | `--z-*` | 档位按本系统重排 |
| `--cover-pink/blue/coral/teal/purple/green` | 删除 | 写死的封面渐变违反「颜色来自音乐」；空状态封面改用中性占位 |
| `--glass-blur` 40px、`--dynamic-glass` | `--glass-blur` 22px + GlassSurface | |

## 第二步：逐批替换旧变量与字面值
按组件批次（① 基础控件 → ② 列表行 → ③ 卡片封面 → ④ 播放栏 → ⑤ 侧栏与手机标签栏 → ⑥ 菜单弹窗提示条 → ⑦ 沉浸页歌词），每批把涉及的字面值换成令牌，删除对应别名。每批用真实 WebView2 截图与原型对照验收。

## 第三步：stylelint「基线 + 棘轮」
- 规则：颜色、圆角、字号、字重、时长、缓动、z-index 禁止写字面值（`declaration-property-value-disallowed-list` + 自定义规则只允许 `var(--…)`、`0`、`inherit`、`currentColor`、`transparent`）。
- **基线**：首次启用时把现存违规记录进基线文件，存量豁免；**新增违规直接报错**。
- **棘轮**：每完成一个批次，从基线里删掉已清理的条目，基线只减不增。
- 合理例外（如滑块拇指的 `#fff`、SVG 内部图形）用带理由的行内注释豁免：`/* stylelint-disable-next-line … -- 理由 */`。
- 守卫测试：`backdrop-filter` 必须与 `-webkit-backdrop-filter` 成对（沿用 UI-15d 的测试）。

## 强调色（批次 ①）
- 设置键不变：`purple`、`pink`、`orange`、`green`、`cyan`、`blue`。各键的颜色换成 README「强调色」表里的值：深色与动态主题用 accent，浅色主题用 ink。
- 默认值仍是 `pink`（颜色从 #FB7299 换成 #f28bae），不需要任何迁移。
- 设置一个强调色时，同时写入新令牌 `--ds-accent` 与 `--ds-ink`，以及旧变量 `--accent-r/g/b`（旧变量在浅色主题下取 ink 值，与旧逻辑一致），这样尚未迁移的界面也换成新色。
