import type { ObjectDirective } from "vue";
import { isMobile, isNarrow, reducedMotion } from "../platform/viewport.ts";
import { bindDrag, flung } from "./drag.ts";

/* 手机的底部抽屉：和桌面的菜单、弹窗、队列是同一份内容，位置和进出场由 mobile.css 决定，
   这里只补两件 CSS 做不到的事：跟手下拉收起，和立即卸载的浮层的退场。 */
type SheetBinding = Readonly<{ close(): void; disabled?: boolean; /** 宽版式里不是抽屉，是并排的一栏（播放页的评论）。 */ aside?: boolean; /** 抽屉连同遮罩的最外层，缺省是元素自己。 */ root?: string }>;

/** 手指下面有没有还能往上滚的内容，有就让它先滚。 */
function scrolled(target: Element, panel: HTMLElement): boolean {
  for (let element: Element | null = target; element && element !== panel.parentElement; element = element.parentElement) if (element.scrollTop > 0) return true;
  return false;
}

function attach(panel: HTMLElement, close: () => void, docked: () => boolean): () => void {
  let from = 0;
  const settle = () => { panel.style.removeProperty("transform"); panel.style.removeProperty("transition"); };
  const move = (delta: number) => { panel.style.transform = `translateY(${Math.max(0, from + delta).toFixed(1)}px)`; };
  return bindDrag(panel, {
    axis: "y",
    start(_axis, delta, target) {
      if (delta < 0 || docked() || scrolled(target, panel)) return false;
      from = new DOMMatrixReadOnly(getComputedStyle(panel).transform).m42;
      panel.style.transition = "none";
      move(0);
    },
    move,
    end(delta, velocity) {
      const shut = flung((from + delta) / panel.offsetHeight, velocity, .32);
      if (shut) close();
      // 去掉行内位置，由样式里的过渡从手指松开的地方接着走。
      settle();
    },
    cancel: settle,
  });
}

/** 浮层被直接移除时，留一份不能操作的副本把退场走完。 */
function leave(element: HTMLElement): void {
  if (!isMobile() || reducedMotion() || !element.offsetHeight) return;
  const copy = element.cloneNode(true) as HTMLElement, panel = element.querySelector<HTMLElement>("[data-sheet]") ?? element;
  const scrollers = [...element.querySelectorAll<HTMLElement>("*")].map(node => node.scrollTop);
  copy.inert = true;
  copy.classList.add("is-leaving");
  copy.style.setProperty("--from", `${new DOMMatrixReadOnly(getComputedStyle(panel).transform).m42}px`);
  element.parentElement?.append(copy);
  copy.querySelectorAll<HTMLElement>("*").forEach((node, index) => { if (scrollers[index]) node.scrollTop = scrollers[index]; });
  const remove = () => copy.remove();
  (copy.matches("[data-sheet]") ? copy : copy.querySelector("[data-sheet]") ?? copy).addEventListener("animationend", remove, { once: true });
  window.setTimeout(remove, 800);
}

type Sheet = { close(): void; /** 退场后再移除；隐藏但不卸载的抽屉也用它。 */ leave(): void; dispose(): void };
/** 把一个面板变成抽屉。桌面宽度下返回 null，什么都不做。 */
function openSheet(panel: HTMLElement, close: () => void, root: HTMLElement = panel, aside = false): Sheet | null {
  if (!isMobile()) return null;
  panel.dataset.sheet = "";
  const docked = () => aside && !isNarrow();
  const sheet: Sheet = { close, leave: () => { if (!docked()) leave(root); }, dispose: attach(panel, () => sheet.close(), docked) };
  return sheet;
}

const sheets = new WeakMap<HTMLElement, Sheet>();
/** v-sheet="{ close, root }"：放在抽屉的面板上。 */
const vSheet: ObjectDirective<HTMLElement, SheetBinding> = {
  mounted(panel, { value: { close, root, aside, disabled } }) {
    if (disabled) return;
    const sheet = openSheet(panel, close, root && panel.closest<HTMLElement>(root) || panel, aside);
    if (sheet) sheets.set(panel, sheet);
  },
  beforeUpdate(panel, { value }, vnode) {
    const sheet = sheets.get(panel);
    if (!sheet) return;
    sheet.close = value.close;
    if (!panel.hidden && vnode.props?.hidden === true) sheet.leave();
  },
  beforeUnmount(panel) {
    const sheet = sheets.get(panel);
    if (!sheet) return;
    if (!panel.hidden) sheet.leave();
    sheet.dispose();
    sheets.delete(panel);
  },
};

/* 自己管理开关的浮层（下拉选择、图片预览）登记在这里，系统返回键才关得掉。 */
const openSheets: (() => void)[] = [];
function registerSheet(close: () => void): () => void {
  openSheets.push(close);
  return () => { const index = openSheets.indexOf(close); if (index >= 0) openSheets.splice(index, 1); };
}
function closeTopSheet(): boolean {
  const close = openSheets.at(-1);
  close?.();
  return Boolean(close);
}

export { closeTopSheet, openSheet, registerSheet, vSheet };
