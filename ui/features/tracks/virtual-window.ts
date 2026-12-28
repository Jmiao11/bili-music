import { isNarrow, isTouch } from "../../platform/viewport.ts";

export type VirtualWindowRange = Readonly<{ start: number; end: number; rowHeight: number }>;

const virtualThreshold = () => isTouch() ? 18 : 120;
const TOUCH_BUFFER = 6;
const OVERSCAN = 12;
const DESKTOP_ROW_HEIGHT = 44;
const MOBILE_ROW_HEIGHT = 62;
/** 和 tracks.css 里分段标题占的高度一致。 */
const GROUP_HEAD_HEIGHT = 44;

function findScrollContainer(host: HTMLElement): HTMLElement | null {
  const hidden = Boolean(host.closest("[hidden]"));
  // 隐藏视图没有高度，仍要认出真正的滚动容器，重新显示时才能继续更新。
  const usable = (element: HTMLElement) => hidden || element.clientHeight > 0;
  const style = typeof getComputedStyle === "function" ? getComputedStyle(host) : null;
  if (style && /(auto|scroll)/.test(style.overflowY) && usable(host)) return host;
  let parent = host.parentElement;
  while (parent) {
    if (parent.classList.contains("library-search-view") || parent.classList.contains("queue-drawer-list")) {
      return parent;
    }
    const parentStyle = typeof getComputedStyle === "function" ? getComputedStyle(parent) : null;
    if (parentStyle && /(auto|scroll)/.test(parentStyle.overflowY) && usable(parent)) return parent;
    parent = parent.parentElement;
  }
  return usable(host) ? host : null;
}

function estimatedRowHeightPx(host?: HTMLElement | null): number {
  const first = host?.querySelector<HTMLElement>(".track-row");
  const measured = first?.getBoundingClientRect().height ?? 0;
  return measured >= 44 ? measured : isNarrow() ? MOBILE_ROW_HEIGHT : DESKTOP_ROW_HEIGHT;
}

function measureWindow(host: HTMLElement, container: HTMLElement) {
  const offset = container === host
    ? container.scrollTop
    : container.getBoundingClientRect().top - host.getBoundingClientRect().top;
  return { viewportHeight: container.clientHeight, rowHeight: estimatedRowHeightPx(host), offset, scrollTop: container.scrollTop };
}

function computeVirtualRange(host: HTMLElement, container: HTMLElement, total: number): VirtualWindowRange | null {
  if (total <= virtualThreshold()) return null;
  const { viewportHeight, rowHeight, offset } = measureWindow(host, container);
  return windowRange(total, viewportHeight, rowHeight, offset);
}

function windowRange(total: number, viewportHeight: number, rowHeight: number, offset: number): VirtualWindowRange | null {
  if (viewportHeight <= 0) return null;
  const touch = isTouch();
  const visibleCount = Math.max(touch ? 1 : 12, Math.ceil(viewportHeight / rowHeight));
  // 触屏保留较小的窗口，仍然每六行换一批，避免每次滑动都挂载新行。
  const buffer = touch ? TOUCH_BUFFER : OVERSCAN;
  const step = touch ? 6 : 1;
  // 触屏页头可能占去大半屏，负偏移也算进首屏，至少保留一批行。
  const first = Math.max(touch ? -visibleCount : 0, Math.floor(offset / rowHeight / step) * step);
  const start = Math.max(0, Math.min(total - 1, first - buffer));
  const end = Math.min(total, touch ? first + visibleCount + buffer : start + visibleCount + buffer * 2);
  return { start, end, rowHeight };
}

function bindVirtualWindow(
  host: HTMLElement,
  readTotal: () => number,
  onChange: (range: VirtualWindowRange | null) => void,
): () => void {
  let last: VirtualWindowRange | null = null;
  const container = findScrollContainer(host);
  let geometry: ReturnType<typeof measureWindow> | undefined;
  let resizeObserver: ResizeObserver | null = null;

  const update = () => {
    const total = readTotal();
    if (total <= virtualThreshold()) {
      if (last !== null) {
        last = null;
        onChange(null);
      }
      return;
    }
    // 隐藏时高度为 0，保留原范围，避免把整表全部渲染出来。
    let next: VirtualWindowRange | null = null;
    if (host.closest('[hidden]:not([data-slide="prepare"])')) {
      geometry = undefined;
      next = last ?? (isTouch()
        ? { start: 0, end: Math.ceil(window.innerHeight / MOBILE_ROW_HEIGHT) + TOUCH_BUFFER, rowHeight: MOBILE_ROW_HEIGHT }
        : { start: 0, end: 48, rowHeight: DESKTOP_ROW_HEIGHT });
    } else if (container) {
      if (!geometry || !resizeObserver) geometry = measureWindow(host, container);
      const { viewportHeight, rowHeight, offset, scrollTop } = geometry;
      next = windowRange(total, viewportHeight, rowHeight, offset + (container.scrollTop - scrollTop));
    }
    if (last?.start === next?.start && last?.end === next?.end && last?.rowHeight === next?.rowHeight) return;
    last = next;
    onChange(next);
  };

  if (container) {
    container.addEventListener("scroll", update, { passive: true });
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(() => { geometry = undefined; update(); });
      resizeObserver.observe(container);
      // 列表总高度反映字号变化，页头和列标题改变列表在滚动区里的起点。
      if (host !== container) resizeObserver.observe(host);
      for (let node: Element | null = host; node && node !== container; node = node.parentElement) {
        for (let head = node.previousElementSibling; head; head = head.previousElementSibling) resizeObserver.observe(head);
      }
    }
  }

  update();

  return () => {
    container?.removeEventListener("scroll", update);
    resizeObserver?.disconnect();
  };
}

export { GROUP_HEAD_HEIGHT, virtualThreshold, bindVirtualWindow, computeVirtualRange, estimatedRowHeightPx };
