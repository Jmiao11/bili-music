/* 两个互不相干的判断：版式看窗口有多宽，操作方式看是不是触屏系统。
   样式只写电脑的分界（760、980），触屏系统由 touch-styles.ts 换算成下面这一个。 */
const NARROW_WIDTH = 760;
/** 触屏系统的字和按钮更大，到这个宽度才放得下侧边导航、多列列表和左右分栏。 */
const TOUCH_NARROW_WIDTH = 899;

/** 触屏系统（安卓，以后的 iPad）；由 startup-platform.ts 在挂载前写好，和屏幕大小、横竖屏无关。 */
const isTouch = (): boolean => typeof document !== "undefined" && document.documentElement.dataset.touch !== undefined;
const narrowWidth = (): number => isTouch() ? TOUCH_NARROW_WIDTH : NARROW_WIDTH;

let narrowNow: boolean | null = null;
/** 版式：窄窗用单列、底部标签和竖版播放页。
    列表每一行渲染时都会问一次，而读视口会逼浏览器立刻排版，所以同一轮里只读一次。 */
function isNarrow(): boolean {
  if (typeof window === "undefined") return false;
  if (narrowNow === null) {
    narrowNow = window.innerWidth > 0 && window.innerWidth <= narrowWidth();
    queueMicrotask(() => { narrowNow = null; });
  }
  return narrowNow;
}
/** 操作方式：页面栈、长按、左滑、底部弹层。触屏系统始终是，电脑只有窄窗口是。 */
const isMobile = (): boolean => isTouch() || isNarrow();

/** 按系统判断，不看屏幕宽度；由 startup-platform.ts 在挂载前写好。 */
const isAndroid = (): boolean => typeof document !== "undefined" && document.documentElement.dataset.platform === "android";

const isMacOS = (): boolean => typeof document !== "undefined" && document.documentElement.dataset.platform === "macos";
const isWindows = (): boolean => typeof document !== "undefined" && document.documentElement.dataset.platform === "windows";

/** 只在跨过分界时通知；桌面端没有监听尺寸变化。 */
function watchNarrow(change: () => void): void {
  window.matchMedia?.(`(max-width: ${narrowWidth()}px)`).addEventListener?.("change", () => { narrowNow = null; change(); });
}

/** 返回解除函数。 */
function watchResize(change: () => void): () => void {
  window.addEventListener("resize", change);
  return () => window.removeEventListener("resize", change);
}

/** 窗口在屏幕上的位置；进出系统全屏时用它算出页面自己挪了多少。 */
const screenOrigin = (): { x: number; y: number } => ({ x: window.screenX || 0, y: window.screenY || 0 });

const reducedMotion = (): boolean => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

export { TOUCH_NARROW_WIDTH, isAndroid, isMacOS, isMobile, isNarrow, isTouch, isWindows, reducedMotion, screenOrigin, watchNarrow, watchResize };
