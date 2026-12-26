/** 转屏、分屏和改窗口大小会换版式，行高和列数都变，滚动的像素值就不作数了。
    平时记住读到了哪一处，换完版式再把它放回同样的高度。 */
type PageAnchor = "bottom" | Readonly<{ element: HTMLElement; list: HTMLElement | null; index: string | null; /** 落在这个元素的几分之几处。 */ part: number }>;

/** 认准离顶上三成的那一处，不受返回栏、标题和停住的表头影响。 */
const LINE = .3;
const ROW_INDEX = "[data-library-index], [data-result-index]";
const lineOf = (page: HTMLElement): number => { const box = page.getBoundingClientRect(); return box.top + box.height * LINE; };

function scrollerOf(element: HTMLElement, page: HTMLElement): HTMLElement | null {
  for (let node: HTMLElement | null = element.parentElement; node; node = node === page ? null : node.parentElement)
    if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  return null;
}

/** 停在最上面时不用记：换了版式仍然停在最上面。 */
function readPageAnchor(page: HTMLElement): PageAnchor | null {
  if (page.scrollTop > 0 && page.scrollHeight - page.clientHeight - page.scrollTop <= 1) return "bottom";
  const box = page.getBoundingClientRect(), y = lineOf(page);
  const hit = document.elementsFromPoint?.(box.left + box.width / 2, y).find((node): node is HTMLElement => node !== page && node instanceof HTMLElement && page.contains(node));
  if (!hit) return null;
  const element = hit.closest<HTMLElement>(".track-row") ?? hit, row = element.querySelector<HTMLElement>(ROW_INDEX), size = element.getBoundingClientRect();
  if (!scrollerOf(element, page)?.scrollTop) return null;
  return { element, list: element.closest<HTMLElement>(".tracklist"), index: row?.dataset.libraryIndex ?? row?.dataset.resultIndex ?? null, part: size.height ? (y - size.top) / size.height : 0 };
}

function restorePageAnchor(page: HTMLElement, anchor: PageAnchor): void {
  if (anchor === "bottom") {
    page.scrollTop = page.scrollHeight - page.clientHeight;
    page.dispatchEvent(new Event("scroll"));
    return;
  }
  const { element, list, index, part } = anchor;
  const align = (top: number) => {
    const scroller = scrollerOf(list ?? element, page);
    if (!scroller) return;
    scroller.scrollTop += top - lineOf(page);
    // 长列表只画视口附近的行，滚动后立刻换成新位置的行。
    scroller.dispatchEvent(new Event("scroll"));
  };
  let target: HTMLElement | null = element;
  if (list && index !== null) {
    // 那一行这时可能没有画出来，先按行高估一个位置。
    align(list.getBoundingClientRect().top + (Number(index) + part) * (list.querySelector<HTMLElement>(".track-row")?.offsetHeight ?? 0));
    target = list.querySelector<HTMLElement>(`:is([data-library-index="${index}"], [data-result-index="${index}"])`)?.closest<HTMLElement>(".track-row") ?? null;
  }
  if (!target?.isConnected) return;
  const box = target.getBoundingClientRect();
  if (box.height) align(box.top + box.height * part);
}

export { readPageAnchor, restorePageAnchor };
export type { PageAnchor };
