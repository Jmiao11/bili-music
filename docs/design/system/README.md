# Bili Music 设计系统

## 当前状态与依据

此前跨页悬浮式重构路线已终止，后续以真实桌面应用、正式组件和 [tokens.json](tokens.json) 为依据，按实际需求渐进优化。

| 区域 | 当前实现与参考依据 |
| --- | --- |
| Design Tokens 与基础控件 | 已落地：`tokens.json` 生成 `ui/styles/ds-tokens*.css`；设置和合集下拉使用 `ui/shared/DsSelect.vue`（基于 Reka UI），按钮、开关、分段、输入、设置卡片、强调色和设置滑块使用 `ui/styles/ds-components.css`（`.ds-*`），并同步投影到旧强调色变量。 |
| 发现音乐与顶栏即时搜索 | 见[发现音乐首页与即时搜索](../discover-dashboard.md)及 `ui/features/home/`、`ui/features/search/`、`ui/app/header-discovery.ts`。 |
| 其余外壳、列表、播放栏与浮层 | 以正式组件和[现行界面规则](../../ui-spec.md)为准，沿用现有窗口约束与交互。 |

[令牌源](tokens.json)负责设计数值，正式组件、样式与测试维护实际行为；基础控件规格见 [components/](components/)。

## 视觉与交互原则

- `accent` 用于强调色面，`ink` 用于文字、图标、焦点环和细指示。设置默认粉色；主题、预设、字体、间距、形体和动效令牌统一查 [tokens.json](tokens.json)。
- 浮出在滚动内容上的层（如 `DsSelect` 弹层、搜索历史、顶栏搜索预览）采用 `.ds-glass` 磨砂或对应实色降级；不嵌套背景滤镜（参考[材质与浏览器约束](materials.md)）。
- 图标按钮提供可访问名称，键盘操作保留可见焦点；动效支持减少动态效果，见[动效原则](motion.md)。
- 中文界面使用短句。通知类型、优先级和反馈入口见[用户操作反馈规范](../../notification-guidelines.md)。

## 工程入口

新增或局部改版的样式优先使用 `var(--ds-*)` 与 `.ds-*`；既有区域可继续使用原有变量，并受样式字面值计数基线约束。复杂交互优先复用既有行为或项目中已采用的 Reka UI 与原生控件，依赖和运行时限制见 [AGENTS.md](../../../AGENTS.md)。

令牌生成与样式检查命令见[令牌维护与样式检查](migration.md)。
