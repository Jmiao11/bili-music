import { isTouch } from "../platform/viewport.ts";

/** 跟手拖动：移动超过 6px 才接管，先认准横向还是纵向，松手时给出速度。没移动就还是普通点击。 */
type Axis = "x" | "y";
type DragHandlers = Readonly<{
  axis: Axis | "xy";
  /** 认准方向后调用，返回 false 就放手给滚动或别的手势。 */
  start(axis: Axis, delta: number, target: Element): boolean | void;
  move(delta: number, axis: Axis): void;
  /** velocity 单位 px/s，停住再松手为 0。 */
  end(delta: number, velocity: number, axis: Axis): void;
  /** 系统把手指收走了（来电、系统手势、多指）：回到拖动前的样子，什么都不执行。 */
  cancel(axis: Axis): void;
}>;
type Session = { id: number; x: number; y: number; target: Element; axis: Axis | null; offset: number; points: { at: number; delta: number }[] };

const SLOP = 6, SAMPLE_MS = 90;

/** 认准方向后才读视口，用按下的位置判断，让正交方向仍能拖动。 */
function systemGesture(axis: Axis, { x, y }: Session): boolean {
  if (!isTouch()) return false;
  const style = document.documentElement.style;
  const edge = (side: string) => parseFloat(style.getPropertyValue("--edge-" + side) || "24");
  return axis === "x" ? x < edge("left") || window.innerWidth - x < edge("right") : window.innerHeight - y < edge("bottom");
}

/** 返回解除函数。 */
function bindDrag(element: HTMLElement, handlers: DragHandlers): () => void {
  let session: Session | null = null, blockClick = false;
  function down(event: PointerEvent): void {
    blockClick = false;
    if (session || event.button || !event.isPrimary || !(event.target instanceof Element) || event.target.closest("input, textarea, select")) return;
    session = { id: event.pointerId, x: event.clientX, y: event.clientY, target: event.target, axis: null, offset: 0, points: [] };
    // 第二指可能落在组件外，浏览器也不一定取消第一指。
    window.addEventListener("pointerdown", cancel, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }
  function release(): void {
    session = null;
    window.removeEventListener("pointerdown", cancel, true);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
  }
  function move(event: PointerEvent): void {
    if (!session || event.pointerId !== session.id) return;
    const dx = event.clientX - session.x, dy = event.clientY - session.y;
    if (!session.axis) {
      if (Math.hypot(dx, dy) < SLOP) return;
      const axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y", delta = axis === "x" ? dx : dy;
      if (!handlers.axis.includes(axis) || systemGesture(axis, session) || handlers.start(axis, delta, session.target) === false) { release(); return; }
      session.axis = axis;
      session.offset = delta;
    }
    const delta = (session.axis === "x" ? dx : dy) - session.offset, { points } = session;
    points.push({ at: event.timeStamp, delta });
    while (points.length > 2 && event.timeStamp - points[0].at > SAMPLE_MS) points.shift();
    handlers.move(delta, session.axis);
  }
  function up(event: PointerEvent): void {
    if (!session || event.pointerId !== session.id) return;
    const { axis, points } = session;
    release();
    if (!axis) return;
    blockClick = true;
    window.setTimeout(() => { blockClick = false; }, 60);
    const first = points[0], last = points.at(-1);
    const moving = first && last && last.at > first.at && event.timeStamp - last.at <= SAMPLE_MS;
    handlers.end(last?.delta ?? 0, moving ? (last.delta - first.delta) / (last.at - first.at) * 1000 : 0, axis);
  }
  function cancel(event: PointerEvent): void {
    if (!session) return;
    if (event.type === "pointerdown" ? event.isPrimary : event.pointerId !== session.id) return;
    const { axis } = session;
    release();
    if (axis) handlers.cancel(axis);
  }
  // 接管以后不让浏览器再滚动，否则指针会被它收走。
  function touch(event: TouchEvent): void { if (session?.axis && event.cancelable) event.preventDefault(); }
  function click(event: MouseEvent): void {
    if (!blockClick) return;
    blockClick = false;
    event.preventDefault();
    event.stopPropagation();
  }
  element.addEventListener("pointerdown", down);
  element.addEventListener("touchmove", touch, { passive: false });
  element.addEventListener("click", click, true);
  return () => {
    release();
    element.removeEventListener("pointerdown", down);
    element.removeEventListener("touchmove", touch);
    element.removeEventListener("click", click, true);
  };
}

/** 松手后去哪一边：先看速度，速度不明显再看过没过半。 */
function flung(position: number, velocity: number, half = .5, fast = 320): boolean {
  return Math.abs(velocity) > fast ? velocity > 0 : position > half;
}

export { bindDrag, flung, SLOP };
export type { Axis, DragHandlers };
