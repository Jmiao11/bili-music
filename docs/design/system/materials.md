# 材质：玻璃与色场

## GlassSurface：一个组件，三种模式

所有玻璃都通过同一个 Vue 组件 `GlassSurface.vue` 渲染，业务组件（播放栏、菜单、提示条、手机标签栏）只管自己的布局和控件，不关心玻璃怎么画。以后换玻璃引擎，只改这一个组件。

| 模式 | `data-glass` | 怎么画 | 用在哪 |
|---|---|---|---|
| 磨砂（默认） | `frosted` | CSS `backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate)) brightness(var(--glass-brightness))`，叠 `glass-sheen → transparent` 竖向光泽和 `glass-tint` 底色 | 全平台的基础方案，也是折射的降级目标 |
| 折射 | `refract` | `backdrop-filter: url(#bm-lens) blur(var(--refract-blur)) …`，`#bm-lens` 是按玻璃形状生成的透镜位移图（SVG `feDisplacementMap`） | Windows（WebView2 / Chromium）上的胶囊播放栏为主；其他独立浮动控件按实测效果决定 |
| 实色 | `solid` | `background: var(--glass-solid)`，无模糊 | 性能降级、系统开启「减少透明度」、用户手动关闭 |

三种模式共用同一套「边缘与纵深」，这是玻璃看起来精致的关键，模糊只占一小部分：

1. **边缘光**：1px 渐变描边（`::before` + mask），左上 `glass-rim` 最亮，中段 `glass-rim-low` 最暗，右下再微微亮起。
2. **镜面高光**：左上方的径向渐变（`::after`），中心色 `glass-specular`。
3. **纵深**：`shadow-glass` = 内侧顶部 1px 高光 + 远近两层投影。

### 自动选择
- 默认：Chromium 且设置允许 → 折射（播放栏）/ 磨砂（其他）；WebKit（macOS）→ 磨砂。
- `prefers-reduced-transparency: reduce` 或设置里关闭特效 → 实色。
- 低性能信号（实测掉帧超过阈值）→ 自动降到磨砂，再降到实色。

### 铁律
- 玻璃下面必须有会滚动的真实内容（列表、封面）；下面只有纯色或色场的地方用浮起面。
- **不叠玻璃。** 菜单、提示条要渲染在玻璃容器外面：Chromium 中带 `backdrop-filter` 的元素会成为「背景根」，它内部元素的背景模糊只能取到这个容器里的内容，菜单就会变得透而不糊。原型里菜单是根级元素，按播放栏位置计算坐标。
- 玻璃上的文字至少用 `text-2`；不要在玻璃上用 `text-3` 写重要信息。

## 折射的实现路线（2026-12-12 与用户确认）

| 优先级 | 方案 | 说明 |
|---|---|---|
| P0 | 复用 gentpan/liquidglass 的透镜位移图算法 | MIT，零依赖；做法源自 Aave 公开的文章：按玻璃形状生成一张位移图（红绿通道分别编码横纵偏移，透镜外是中性值），形状变化时才重新生成，移动时只平移滤镜区域。把这一文件连同 LICENSE 拷入仓库（源码级复用），不作为 npm 依赖。 |
| P0 | 对比现成 Web Component 的接入成本 | amazing-glass（MIT，Web Components + Vue 封装，0.1.0 只在 GitHub）、`@ozcanyldzhn/liquid-glass-js`（MIT，Web Component，Vue 可直接用）。 |
| P1 | simple-liquid-glass | GitHub 主分支 v3 文档提供 `simple-liquid-glass/web-component` 与 `<liquid-glass>`；WebGL 模式要 `backdrop-selector` 指向一个明确的同级背景，不指定则退回 CSS/SVG。npm 发布版可能落后，接入前核对版本。 |
| 暂缓 | 移植 Liquid Glass UI（bilalgursen，MIT）的完整 WebGL 引擎 | 只有在要给 macOS 也做折射时才考虑；维护成本高，且需要把页面内容变成纹理。 |
| 不做 | 从零写折射算法 | |

已知边界：
- 现成方案对**任意页面实时内容**的折射基本只在 Chromium 有效。Safari 可以用「复制内容 + 对齐 + SVG 滤镜」，但有滤镜输入尺寸上限，长列表容易失效。所以首期 macOS 一律磨砂。
- 原型里的「折射示意」用的是随机噪声位移，看起来是波纹而不是透镜，只示意方向；正式效果必须用透镜位移图。
- 唯一要在实施前实测的项：WebView2 上胶囊播放栏浮在 1500 行列表上连续滚动 3 秒的掉帧比例（目标 ≤ 1%），以及 P0 候选之间的对比（体积、启动期监听、键盘与焦点）。

## 色场

- **动态主题**：整窗色场，由当前封面生成（算法见 README「颜色」）。实现上用预生成的小图或 6 个径向渐变叠加模拟 3×2 色块，不要在整个窗口上用大半径 CSS 模糊——原型里试过，100px 模糊既费 GPU，渲染时还会出现条纹。切歌时交叉淡入约 500ms。
- **局部氛围**（深色 / 浅色主题）：只在两处出现封面色——主推卡左侧的径向光晕（取封面主色，彩度上限 0.09，深色主题 34% 不透明度、浅色 16%），以及沉浸页。
- **沉浸页**：始终用色场（即使在深色主题下），上面叠 `immersive-mask`。
- 主窗、浮层背板、迷你窗共享同一张生成图（沿用现产品）。
