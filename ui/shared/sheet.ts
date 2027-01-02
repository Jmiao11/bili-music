import type { ObjectDirective } from "vue";
import { isMobile, isNarrow, reducedMotion } from "../platform/viewport.ts";
import { bindDrag, flung } from "./drag.ts";

/* 手机的底部抽屉：和桌面的菜单、弹窗、队列是同一份内容，位置和进出场由 mobile.css 决定，
   这里只补两件 CSS 做不到的事：跟手下拉收起，和立即卸载的浮层的退场。 */
type SheetBinding = Readonly<{ close(): void; disabled?: boolean; /** 宽版式里不是抽屉，是并排的一栏（播放页的评论）。 */ aside?: boolean; /** 抽屉连同遮罩的最外层，缺省是元素自己。 */ root?: string; /** 点遮罩做什么，缺省等于 close。 */ scrim?: () => void }>;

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

/** 抽屉刚关上时，连点的第二下别点到底下的页面。程序触发的点击照常。 */
function guardTaps(): void {
  const swallow = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, true);
  window.setTimeout(() => window.removeEventListener("click", swallow, true), 300);
}

/** 浮层被直接移除时，留一份不能操作的副本把退场走完。 */
function leave(element: HTMLElement): void {
  if (!isMobile() || !element.offsetHeight) return;
  guardTaps();
  if (reducedMotion()) return;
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

/** 按 id 找浮层，跳过正在退场的副本：副本的 id 相同，还排在刚打开的前面。 */
function liveElement(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#${id}:not(.is-leaving, .is-leaving *)`);
}

/** 点遮罩：手指松开就算，不等浏览器的 click。手指挪了一点或按得久一点都不会有 click，按久了系统还会去选遮罩下面的字。
    鼠标仍走各处原有的 click。监听都在元素自己身上，随它一起回收。 */
function bindScrim(scrim: HTMLElement, close: () => void): void {
  let pressed = false;
  scrim.addEventListener("touchstart", event => {
    pressed = event.target === scrim && event.touches.length === 1;
    if (event.target === scrim && event.cancelable) event.preventDefault();
  }, { capture: true, passive: false });
  scrim.addEventListener("touchcancel", () => { pressed = false; });
  scrim.addEventListener("touchend", event => {
    if (!pressed) return;
    pressed = false;
    if (event.target !== scrim || event.touches.length || !event.cancelable) return;
    event.preventDefault();
    close();
  });
}
/** v-scrim：单独放置的遮罩；抽屉外层的遮罩由 openSheet 接好。 */
const vScrim: ObjectDirective<HTMLElement, () => void> = { mounted: (scrim, { value }) => bindScrim(scrim, value) };

type Sheet = { close(): void; /** 退场后再移除；隐藏但不卸载的抽屉也用它。 */ leave(): void; dispose(): void };
/** 把一个面板变成抽屉。桌面宽度下返回 null，什么都不做。 */
function openSheet(panel: HTMLElement, close: () => void, root: HTMLElement = panel, aside = false, scrim?: () => void): Sheet | null {
  if (!isMobile()) return null;
  panel.dataset.sheet = "";
  const docked = () => aside && !isNarrow();
  const sheet: Sheet = { close, leave: () => { if (!docked()) leave(root); }, dispose: attach(panel, () => sheet.close(), docked) };
  if (root !== panel) bindScrim(root, scrim ?? (() => sheet.close()));
  return sheet;
}

const sheets = new WeakMap<HTMLElement, Sheet>();
/** v-sheet="{ close, root }"：放在抽屉的面板上。 */
const vSheet: ObjectDirective<HTMLElement, SheetBinding> = {
  mounted(panel, { value: { close, root, aside, disabled, scrim } }) {
    if (disabled) return;
    const sheet = openSheet(panel, close, root && panel.closest<HTMLElement>(root) || panel, aside, scrim);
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

export { bindScrim, closeTopSheet, guardTaps, liveElement, openSheet, registerSheet, vScrim, vSheet };
