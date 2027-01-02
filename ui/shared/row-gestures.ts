import { isMobile, reducedMotion } from "../platform/viewport.ts";
import { bindDrag } from "./drag.ts";
import { SETTLE, createSpring } from "./spring.ts";

/* 手机列表行的两个手势：左滑露出按钮、按住把手排序。按钮由行组件渲染，这里只写位移；
   按钮在「更多」里都有同样的一份，所以不进读屏和键盘顺序。 */
const FULL = .56;
type Swipe = { row: HTMLElement; rest: number; full: boolean; armed: boolean; spring: ReturnType<typeof createSpring> };
let opened: Swipe | null = null;
const swipes = new WeakMap<HTMLElement, Swipe>();
/** 滑到底时执行的动作，由行组件登记在按钮容器上。 */
const fullActions = new WeakMap<Element, () => void>();
function setFullSwipe(actions: unknown, run: (() => void) | undefined): void { if (actions instanceof Element) { if (run) fullActions.set(actions, run); else fullActions.delete(actions); } }

function create(row: HTMLElement): Swipe | null {
  const actions = row.querySelector<HTMLElement>(":scope > .row-swipe");
  if (!actions?.childElementCount) return null;
  const rest = actions.childElementCount * 78 + 8, width = row.offsetWidth;
  const swipe: Swipe = {
    row, rest: rest / width, full: actions.dataset.full === "true", armed: false,
    // 1 表示一整行宽，往左为正。
    spring: createSpring(value => {
      row.style.transform = value ? `translateX(${(-value * width).toFixed(1)}px)` : "";
      actions.style.width = `${Math.max(0, value * width - 8).toFixed(1)}px`;
      const armed = swipe.full && value > FULL;
      if (armed !== swipe.armed) {
        swipe.armed = armed;
        actions.toggleAttribute("data-armed", armed);
        if (armed) navigator.vibrate?.(8);
      }
    }, () => { if (!swipe.spring.value && opened !== swipe) { row.removeAttribute("data-swiped"); swipes.delete(row); } }, SETTLE),
  };
  row.setAttribute("data-swiped", "");
  swipes.set(row, swipe);
  return swipe;
}
function move(swipe: Swipe, target: number, speed = 0): void { if (reducedMotion()) { swipe.spring.drag(target); if (!target) { swipe.row.removeAttribute("data-swiped"); swipes.delete(swipe.row); } } else swipe.spring.to(target, speed); }
/** 同时只展开一行；展开期间才监听别处的点击。 */
function setOpened(swipe: Swipe | null): void {
  opened = swipe;
  if (swipe) document.addEventListener("click", dismiss, true); else document.removeEventListener("click", dismiss, true);
}
function closeSwipe(speed = 0): void {
  const swipe = opened;
  setOpened(null);
  if (swipe) move(swipe, 0, speed);
}

/** 点别处或这一行本身只是收回去，不会误播。 */
function dismiss(event: Event): void {
  if (!opened || event.target instanceof Element && opened.row.contains(event.target) && event.target.closest(".row-swipe")) return;
  closeSwipe();
  event.preventDefault();
  event.stopPropagation();
}

/* ---- 排序：把手跟着手指走，别的行让位；松手后走列表已有的拖放流程 ---- */
type PinRow = (row: HTMLElement | null) => void;
type Sort = { read(): HTMLElement[]; pin: PinRow; row: HTMLElement; rows: HTMLElement[]; from: number; to: number; height: number; scroller: HTMLElement | null; scrolled: number; delta: number; frame: number };
let sort: Sort | null = null;
function sortable(row: HTMLElement): boolean {
  return row.isConnected && !row.closest("[hidden]") && !!row.querySelector("[data-grip]");
}
function layout({ row, rows, from, to, height }: Sort, offset: number): void {
  rows.forEach((item, index) => {
    if (item === row) { item.style.transform = `translateY(${offset.toFixed(1)}px)`; return; }
    const shift = index > from && index <= to ? -height : index < from && index >= to ? height : 0;
    item.style.transform = shift ? `translateY(${shift}px)` : "";
  });
}
function track(): void {
  if (!sort) return;
  const { row, scroller } = sort;
  if (!sortable(row)) return drop(true);
  if (scroller) {
    // 拖到上下边缘时自动滚动，离边缘越近越快。
    const view = scroller.getBoundingClientRect(), box = row.getBoundingClientRect();
    // 矮分屏里队列有时只剩两三行，别让上下两块自动滚动区重叠。
    const edge = scroller.classList.contains("queue-drawer-list") ? Math.max(0, (view.height - box.height) / 3) : Infinity;
    const top = view.top + Math.min(edge, 110), bottom = view.bottom - Math.min(edge, 170);
    const push = box.top < top ? (box.top - top) / 8 : box.bottom > bottom ? (box.bottom - bottom) / 8 : 0;
    const before = scroller.scrollTop;
    scroller.scrollTop += push;
    sort.scrolled += scroller.scrollTop - before;
  }
  const offset = sort.delta + sort.scrolled;
  // 滚动会替换窗口里的行，队列的合集和分段标题也会改变行距。
  const visible = sort.read(), top = row.offsetTop + offset;
  const from = visible.indexOf(row);
  if (from < 0) return drop(true);
  sort.rows = visible;
  sort.from = from;
  sort.to = visible.reduce((best, item, i) => Math.abs(item.offsetTop - top) < Math.abs(visible[best].offsetTop - top) ? i : best, from);
  layout(sort, offset);
  sort.frame = requestAnimationFrame(track);
}
function send(target: HTMLElement, type: string, dataTransfer: DataTransfer): void {
  target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
}
function drop(cancelled = false): void {
  if (!sort) return;
  const done = sort, { row, rows, from, to } = done;
  sort = null;
  cancelAnimationFrame(done.frame);
  const clear = () => { for (const item of rows) item.style.removeProperty("transform"); row.removeAttribute("data-sorting"); done.pin(null); };
  if (cancelled || from === to || !sortable(row) || !sortable(rows[to])) return clear();
  layout(done, rows[to].offsetTop - row.offsetTop);
  const data = new DataTransfer(), started = performance.now();
  send(row, "dragstart", data);
  send(rows[to], "dragover", data);
  send(rows[to], "drop", data);
  send(row, "dragend", data);
  // 顺序真正换过来的同一帧撤掉位移，中间不闪；存盘失败时也会撤。
  const wait = () => {
    if (done.read().indexOf(row) === from && row.isConnected && performance.now() - started < 1200) { requestAnimationFrame(wait); return; }
    clear();
  };
  wait();
}

/** rowSelector 选中一行。返回解除函数；桌面宽度下什么都不做。 */
function bindRowGestures(host: HTMLElement, rowSelector: string, pin: PinRow): () => void {
  if (!isMobile()) return () => {};
  let from = 0, current: Swipe | null = null;
  const stop = bindDrag(host, {
    axis: "xy",
    start(axis, delta, target) {
      const row = target.closest<HTMLElement>(rowSelector);
      if (!row) return false;
      if (axis === "y") {
        if (!target.closest("[data-grip]")) return false;
        const read = () => [...host.querySelectorAll<HTMLElement>(rowSelector)], rows = read();
        pin(row);
        sort = { read, pin, row, rows, from: rows.indexOf(row), to: rows.indexOf(row), height: row.offsetHeight, scroller: row.closest<HTMLElement>(".view, .queue-drawer-list"), scrolled: 0, delta, frame: 0 };
        row.setAttribute("data-sorting", "");
        navigator.vibrate?.(8);
        track();
        return;
      }
      if (opened?.row === row) current = opened;
      else {
        // 右滑留给返回上一页。
        if (delta > 0 && !swipes.has(row)) return false;
        closeSwipe();
        current = swipes.get(row) ?? create(row);
      }
      if (!current) return false;
      from = current.spring.value;
    },
    move(delta, axis) {
      if (axis === "y") { if (sort) sort.delta = delta; return; }
      if (!current) return;
      const next = from - delta / current.row.offsetWidth;
      // 不能滑到底的行，超过按钮以后越拉越紧；往右拉过头也一样。
      current.spring.drag(next < 0 ? next * .18 : !current.full && next > current.rest ? current.rest + (next - current.rest) * .22 : next);
    },
    end(_delta, velocity, axis) {
      if (axis === "y") { drop(); return; }
      const swipe = current;
      current = null;
      if (!swipe) return;
      const speed = -velocity / swipe.row.offsetWidth;
      if (swipe.armed) {
        setOpened(null);
        move(swipe, 1.1, speed);
        const actions = swipe.row.querySelector(":scope > .row-swipe"), run = actions && fullActions.get(actions);
        window.setTimeout(() => { run?.(); window.setTimeout(() => { if (swipe.row.isConnected) move(swipe, 0); }, 400); }, reducedMotion() ? 0 : 160);
      } else if (velocity < -260 || swipe.spring.value > swipe.rest * .5 && velocity < 260) { setOpened(swipe); move(swipe, swipe.rest, speed); }
      else { if (opened === swipe) setOpened(null); move(swipe, 0, speed); }
    },
    cancel(axis) {
      if (axis === "y") { drop(true); return; }
      const swipe = current;
      current = null;
      // 拖之前已经露出按钮的，回到露着的样子。
      if (swipe) move(swipe, opened === swipe ? swipe.rest : 0);
    },
  });
  const scroller = host.closest<HTMLElement>(".view, .queue-drawer-list") ?? host;
  const scrolling = () => { if (opened && !sort) closeSwipe(); };
  scroller.addEventListener("scroll", scrolling, { passive: true });
  return () => { stop(); scroller.removeEventListener("scroll", scrolling); if (opened && host.contains(opened.row)) setOpened(null); };
}

export { bindRowGestures, closeSwipe, setFullSwipe };
