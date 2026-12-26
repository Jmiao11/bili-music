# 材质与浏览器约束

## 浮层与背景滤镜

材质遵循[浮层与下拉](../../ui-spec.md#浮层与下拉)。`backdrop-filter` 只用在文件夹封面的夹面，面积小，背后也只有封面；背板必须不透明，元素不能做 3D 旋转，否则 Chromium 会漏出没模糊的画面或裁掉一块。Chromium 中带 `backdrop-filter` 的元素会形成背景根，内部滤镜只能采样父容器自身的内容。

## 技术调研参考（UI-R2，2026-12-12）

此前针对实时 SVG 透镜折射的独立试验得出以下技术结论，保留供后续评估参考：

- **WebKit 兼容性**：`[data-glass="refract"]` 若覆盖 `-webkit-backdrop-filter` 的磨砂规则，WebKit 不支持 `url(#...)` 时会退化为普通半透明，需在 JS/平台层区分或避免规则覆盖。
- **性能与选型**：试验环境（WebView2 144 Hz）下，`gentpan/liquidglass` 的 `renderLensMap()`（MIT，仅在尺寸变化时重算透镜位移图、静止无 rAF）开销最小（gzip 约 1.1 KB）；`amazing-glass`、`liquid-glass-js`、`simple-liquid-glass` 因发灰、体积大或伪影掉帧已淘汰。

## 色场

- **动态主题**：整窗色场和沉浸页按[动态背景](../../ui-spec.md#动态背景)保留封面颜色的原始位置，主界面明度稍低。由当前封面生成预缩放小图与过渡（见[前端架构](../../frontend-architecture.md#浮层及原生部分)），不在整窗使用大半径 CSS 模糊，避免 GPU 开销与渲染条纹。
- **封面延伸底图**：今日精选和迷你窗用 `CoverStrip`。明度收在很窄的范围里；封面右缘裁掉 2%（避开自带的边框）再接一段镜像，两张连成一片再用同一个遮罩化开，否则边上会看出竖缝。
