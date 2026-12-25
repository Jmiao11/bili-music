# 动效原则

数值见 [tokens.json](tokens.json)。动效只用来说明「从哪来、到哪去、变了什么」，不做装饰。

## 选哪一个

| 令牌 | 用途 |
| --- | --- |
| `--ds-t-press`、`--ds-t-fast` | 按下、悬停、颜色变化 |
| `--ds-t-base`、`--ds-t-slow` | 淡入淡出、收回；指示器移动、组件展开 |
| `--ds-ease`、`--ds-ease-emph` | 颜色和透明度；不需要回弹的位移 |

位移和缩放用四档弹簧，曲线和时长成对使用，例如 `transform var(--ds-spring-smooth-t) var(--ds-spring-smooth)`：

| 弹簧 | 用途 |
| --- | --- |
| `--ds-spring-snappy` | 按钮、开关、分段滑块、图标切换 |
| `--ds-spring-smooth` | 面板、菜单、封面展开、文字换歌 |
| `--ds-spring-bouncy` | 只用于点一下的反馈：喜欢、暂停时封面缩放 |
| `--ds-spring-lyric` | 歌词，不回弹 |

## 五个招牌动效

只在播放相关的地方出现，别处不要仿做。实现在 `ui/styles/immersive.css`、`shell.css` 和 `ui/features/immersive/`。

1. **封面展开**：封面从播放栏长到沉浸页，收起时原路返回。整页由 `--imm-v`（0 到 1）推动，先盖住旧页面，再出现新内容，两页文字不重叠。`--imm-v` 用 `ui/shared/spring.ts` 的弹簧计算，中途反向保留速度；落点每帧重新量，左栏移动时封面跟着转向。
2. **颜色漫开**：换歌时新色场从封面处向外铺开。每首歌只取一次色。
3. **切歌方向**：下一首从右边进，上一首从左边进。方向由 `track-direction.ts` 给出。
4. **暂停**：沉浸页封面略微缩小，背景略微变暗。
5. **歌词错开**：换句时靠近当前句的几行先动，后面的依次跟上。

## 约束

- 随时可以打断，不等动画结束才响应下一次操作。需要中途反向或跟手的用 `createSpring`，其余用上面四档 CSS 弹簧。
- 只动画 `transform`、`opacity` 和已登记的自定义属性，不动画宽高和位置。掉帧时先保证流畅，再考虑效果。
- `prefers-reduced-motion: reduce` 下，四档弹簧的时长在 `ds-components.css` 里统一归零，位移和缩放直接到位，只保留短的淡入淡出。
- WebView 不支持的效果退回淡入淡出，用 `@supports` 判断，不判断平台。
