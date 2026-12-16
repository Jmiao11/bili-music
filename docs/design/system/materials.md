# 材质与浏览器约束

## 磨砂浮层与降级规则

当前正式界面通过 `.ds-glass`（`ui/styles/ds-components.css`）及主题变量提供磨砂浮层与实色降级，不再规划独立折射组件或全壳体玻璃重构。

- **磨砂**：使用 `backdrop-filter: blur(var(--ds-glass-blur)) saturate(var(--ds-glass-saturate)) brightness(var(--ds-glass-brightness))` 配合 `ds-glass-tint` 与边界/纵深令牌。
- **实色降级**：开启 `prefers-reduced-transparency: reduce` 时退回 `--ds-glass-solid`；在图片与动态主题等外层已使用背景滤镜或色场的场景下，内层浮层同样使用实色表面。
- **避免嵌套背景滤镜**：Chromium 中带 `backdrop-filter` 的元素会形成背景根，其内部再放 `backdrop-filter` 只能采样父容器自身内容，导致浮层透而不糊；因此弹出菜单、提示和浮层需避免落在父级 `backdrop-filter` 容器内部，或对内层降级为实色。

## 技术调研参考（UI-R2，2026-12-12）

此前针对实时 SVG 透镜折射的独立试验得出以下技术结论，保留供后续评估参考：

- **WebKit 兼容性**：`[data-glass="refract"]` 若覆盖 `-webkit-backdrop-filter` 的磨砂规则，WebKit 不支持 `url(#...)` 时会退化为普通半透明，需在 JS/平台层区分或避免规则覆盖。
- **性能与选型**：试验环境（WebView2 144 Hz）下，`gentpan/liquidglass` 的 `renderLensMap()`（MIT，仅在尺寸变化时重算透镜位移图、静止无 rAF）开销最小（gzip 约 1.1 KB）；`amazing-glass`、`liquid-glass-js`、`simple-liquid-glass` 因发灰、体积大或伪影掉帧已淘汰。

## 色场

- **动态主题**：整窗色场由当前封面生成预缩放小图与过渡（见[前端架构](../../frontend-architecture.md#浮层及原生部分)），不在整窗使用大半径 CSS 模糊，避免 GPU 开销与渲染条纹。
- **沉浸页与迷你窗**：主窗、沉浸页背板与迷你窗继续共享现有封面/主题生成链路。
