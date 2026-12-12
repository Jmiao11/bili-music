# GlassSurface

所有玻璃的唯一入口：一个组件、三种模式（磨砂 / 折射 / 实色），业务组件不直接写 `backdrop-filter`。

**Props（建议）**
- `mode`: `"auto" | "frosted" | "refract" | "solid"`，默认 `auto`（Chromium 且设置允许 → 播放栏折射、其他磨砂；WebKit → 磨砂；减少透明度 → 实色）。
- `radius`: 圆角（px），折射模式据此生成透镜位移图。
- `bezel`: 折射边缘宽度，默认 18px；`strength`: 位移强度，默认 46。

**配方**（见「材质」一节）
- 磨砂：`blur(var(--glass-blur)) saturate(var(--glass-saturate)) brightness(var(--glass-brightness))` + `glass-sheen` 竖向光泽 + `glass-tint` 底。
- 三种模式共用：1px 渐变边缘光（`glass-rim` → `glass-rim-low`）、左上镜面高光（`glass-specular`）、`shadow-glass` 纵深。
- 折射：`backdrop-filter: url(#lens) …`；位移图按形状生成（红绿通道编码横纵偏移，透镜外中性），形状变化才重算，移动只平移。复用 gentpan/liquidglass 的算法（MIT，拷入并保留许可证），本预览里的脚本是同一思路的最小示例。

**使用者要提供**
- 下面有会滚动的真实内容；否则用浮起面 `.bm-raised`。
- 玻璃上的文字至少 `text-2`。
- 菜单、提示条等浮层不要放进玻璃容器内部（Chromium 背景根限制），渲染在根级。

**不要**：叠玻璃；整屏使用；在玻璃上放强调色大色块。
