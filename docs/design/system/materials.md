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

### 自动选择与设置
- 设置里提供「材质」选项：自动（默认）、液态玻璃、磨砂玻璃、实色。
- 自动：Chromium → 折射（只用于播放栏胶囊）/ 磨砂（菜单、提示条等其他玻璃）；WebKit（macOS）→ 磨砂。
- 选「液态玻璃」时，不支持折射的平台（WebKit）自动降为磨砂，设置里注明。
- `prefers-reduced-transparency: reduce` 或选「实色」→ 实色。
- 首期不做「检测到掉帧就自动降级」：检测需要持续运行 rAF 采样，还可能在两档之间来回切换。

### 铁律
- 玻璃下面必须有会滚动的真实内容（列表、封面）；下面只有纯色或色场的地方用浮起面。
- **不叠玻璃。** 菜单、提示条要渲染在玻璃容器外面：Chromium 中带 `backdrop-filter` 的元素会成为「背景根」，它内部元素的背景模糊只能取到这个容器里的内容，菜单就会变得透而不糊。原型里菜单是根级元素，按播放栏位置计算坐标。
- 玻璃上的文字至少用 `text-2`；不要在玻璃上用 `text-3` 写重要信息。

## 参数是暂定值

本系统里的材质参数（`glass-tint` 的透明度、`glass-blur`、`refract-blur`、折射强度 46、边缘宽度 18、`glass-specular`）和预览卡片里的玻璃，都只是网页原型的近似效果，不代表正式产品。原型里的透镜位移图是本系统自己写的简化版，与 UI-R2 选定的 gentpan 算法不同。

批次 ④ 在真实 WebView2 里接入 gentpan 算法，并做一个开发用的调参面板，可调透明度、模糊强度、折射强度、折射边缘宽度、镜面高光强度。用户亲自调好确认后，再把数值写回本系统的令牌。方向是降低模糊、让玻璃更通透，使透镜弯折看得出来。

## UI-R2 实测结论（2026-12-12）

选定 gentpan/liquidglass 的 `renderLensMap()`（MIT，拷入仓库并附 LICENSE），外层用本系统的边缘光、高光与纵深。在独立测试环境里（WebView2，144 Hz，1500 行列表与动态色场，缩放 100% 和 125%）掉帧 0%，静止时没有 rAF，gzip 后约增加 1.1 KB，不新增全局监听。这只是测试环境的结果：批次 ④ 要在正式 App 里重测，macOS 的帧率只能在真机上验证。amazing-glass、liquid-glass-js、simple-liquid-glass 均已淘汰（发灰、体积大或有伪影与严重掉帧）。

WebKit 注意：`[data-glass="refract"]` 的规则会覆盖 `-webkit-backdrop-filter` 的磨砂规则，WebKit 不支持 `url(#…)` 时整块退化成普通半透明。所以 WebKit 下由 JS 直接输出 `frosted`，不依赖 CSS 回退（批次 ④ 同时修正 bundle.css）。

## 折射的实现路线（2026-12-12 与用户确认，已由上一节的实测收敛）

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
