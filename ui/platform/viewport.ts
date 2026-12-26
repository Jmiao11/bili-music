/** 手机布局的分界，和样式里的 760px 一致。 */
const MOBILE_WIDTH = 760;

let phoneWidth: boolean | null = null;
/** 列表每一行渲染时都会问一次，而读视口会逼浏览器立刻排版，所以同一轮里只读一次。 */
function isMobile(): boolean {
  if (typeof window === "undefined") return false;
  if (phoneWidth === null) {
    phoneWidth = window.innerWidth > 0 && window.innerWidth <= MOBILE_WIDTH;
    queueMicrotask(() => { phoneWidth = null; });
  }
  return phoneWidth;
}

/** 按系统判断，不看屏幕宽度；由 startup-platform.ts 在挂载前写好。 */
const isAndroid = (): boolean => typeof document !== "undefined" && document.documentElement.dataset.platform === "android";

/** 只在跨过分界时通知；桌面端没有监听尺寸变化。 */
function watchMobile(change: () => void): void {
  window.matchMedia?.(`(max-width: ${MOBILE_WIDTH}px)`).addEventListener?.("change", change);
}

/** 返回解除函数。 */
function watchResize(change: () => void): () => void {
  window.addEventListener("resize", change);
  return () => window.removeEventListener("resize", change);
}

/** 窗口在屏幕上的位置；进出系统全屏时用它算出页面自己挪了多少。 */
const screenOrigin = (): { x: number; y: number } => ({ x: window.screenX || 0, y: window.screenY || 0 });

const reducedMotion = (): boolean => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

export { isAndroid, isMobile, reducedMotion, screenOrigin, watchMobile, watchResize };
