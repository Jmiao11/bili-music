import { isMobile, isNarrow, isTouch, reducedMotion, watchNarrow, watchResize } from "../platform/viewport.ts";
import { syncTextScale } from "../platform/text-scale.ts";
import { bindDrag, flung } from "../shared/drag.ts";
import { SETTLE, createSpring } from "../shared/spring.ts";
import { homeFeeds, type HomeFeed } from "../features/home/home-view.ts";
import { settingsCategories } from "../features/settings/settings-categories.ts";
import { normalizeDisplayTitle } from "../shared/track-utils.ts";
import type { ApplicationSnapshot } from "../store/application-store.ts";
import { readPageAnchor, restorePageAnchor, type PageAnchor } from "./page-anchor.ts";
import { refreshPresentation } from "./presentation-refresh.ts";

/* 触屏系统和窄窗口的四格导航。当前在哪一页仍由 store 决定，这里只从快照推出「页面键」，
   再按键的变化维护每一格自己的页面栈，并负责推入、返回和右滑的动画。电脑的宽窗口什么都不做。
   横屏和竖屏是同一套页面栈，转屏只换版式。 */
type MobileTab = "home" | "search" | "library" | "me";
/** 页面键：home、home:ranking、playlist:<id>、collection:<id>、settings:<分类>…… */
type Page = { key: string; title: string; collection?: ApplicationSnapshot["collection"]; copy: HTMLElement | null; scroll: readonly Scroll[] };
/** 连同当时的宽和内容高度一起记，换了版式再回来按比例算。 */
type Scroll = readonly [index: number, top: number, left: number, width: number, height: number];
type MobilePresentation = Readonly<{ /** 宽版式：标签在侧边，内容用多列和分栏。 */ wide: boolean; settingsSplit: boolean; tab: MobileTab; depth: number; title: string; parent: string; /** 内容已经滚到返回栏下面。 */ scrolled: boolean; stuck: boolean }>;
type Intent = Readonly<{ kind: "back" | "tab"; from?: number; speed?: number }>;

const tabNames: Record<MobileTab, string> = { home: "首页", search: "搜索", library: "资料库", me: "我的" };
const isTab = (key: string): key is MobileTab => Object.hasOwn(tabNames, key);
/** 页面里会滚动的地方；第 0 个是页面自己。 */
const SCROLLERS = "#search-results, .settings-layout, .settings-me, .settings-body, .home-shelf, .home-spotlights, .home-tabs, .mobile-shelf";
/** 横向能滑的区域，右滑先给它们用。 */
const SIDEWAYS = ".home-shelf, .home-spotlights, .home-tabs, .mobile-shelf, .search-tools";
/** 下面那页跟着移动的比例。 */
const PARALLAX = .24;

let navActive = false;
let tab: MobileTab = "home";
let stacks: Record<MobileTab, Page[]> = emptyStacks();
/** 正显示着的那一页。换格和返回会先动页面栈，不能从栈顶推。 */
let shownPage: Page | null = null;
let shownKey = "", latestState: ApplicationSnapshot | null = null;
let leavingPage: { page: Page; copy: HTMLElement | null; scroll: readonly Scroll[] } | null = null;
let navIntent: Intent | null = null;
let barStuck = false, barScrolled = false;
let navView: MobilePresentation | null = null;
let openPage: ((page: Readonly<Page>) => void) | null = null;
let releaseGestures: (() => void) | null = null;

function emptyStacks(): Record<MobileTab, Page[]> {
  return { home: [newPage("home")], search: [newPage("search")], library: [newPage("library")], me: [newPage("me")] };
}
function newPage(key: string, state?: ApplicationSnapshot): Page {
  return { key, title: state ? titleOf(key, state) : isTab(key) ? tabNames[key] : "", copy: null, scroll: [], ...(key.startsWith("collection:") && state ? { collection: state.collection } : {}) };
}

function pageKey({ settings: { session }, collection, library, home }: ApplicationSnapshot): string {
  if (session.panelOpen) return session.mobileDetailOpen ? `settings:${session.activeCategory}` : "me";
  if (collection.active) return `collection:${collection.source?.kind === "collection" ? collection.source.id : ""}`;
  const view = session.currentView ?? "home";
  if (view === "home") return home.channelDetail ? "home:channel" : home.view.section ? `home:${home.view.section}` : "home";
  if (view === "playlists") return library.view.biliFavoritesOpen ? "folders" : library.view.playlistDetail ? `playlist:${library.selectedPlaylistId}` : "playlists";
  return view;
}

function titleOf(key: string, state: ApplicationSnapshot): string {
  if (isTab(key)) return tabNames[key];
  const [kind, id] = [key.split(":", 1)[0], key.slice(key.indexOf(":") + 1)];
  if (kind === "home") return id === "channel" ? "音乐频道" : homeFeeds[id as HomeFeed]?.title ?? tabNames.home;
  if (kind === "playlist") return state.library.playlists.find(playlist => playlist.id === id)?.name ?? "歌单";
  if (kind === "collection") return normalizeDisplayTitle(state.collection.title);
  if (kind === "settings") return settingsCategories.find(category => category.id === id)?.label ?? "设置";
  return { favorites: "我喜欢的", recent: "最近播放", playlists: "我的歌单", folders: "B 站收藏夹" }[kind] ?? "";
}

/** 每一格至少留着最上层那页。 */
const topOf = (stack: readonly Page[]): Page => stack[stack.length - 1];
const panel = () => document.querySelector<HTMLElement>(".main-panel");
const livePage = () => panel()?.querySelector<HTMLElement>(":scope > .view:not([hidden])") ?? null;
const copyHost = () => panel()?.querySelector<HTMLElement>(":scope > .page-copies") ?? null;

function readScroll(page: HTMLElement): Scroll[] {
  return [page, ...page.querySelectorAll<HTMLElement>(SCROLLERS)].flatMap((element, index) => element.scrollTop || element.scrollLeft ? [[index, element.scrollTop, element.scrollLeft, element.clientWidth, element.scrollHeight] as const] : []);
}
function applyScroll(page: HTMLElement, scroll: readonly Scroll[]): void {
  const elements = [page, ...page.querySelectorAll<HTMLElement>(SCROLLERS)];
  for (const [index, top, left, width, height] of scroll) {
    const element = elements[index];
    element?.scrollTo?.({ top: element.clientWidth === width || !height ? top : top / height * element.scrollHeight, left, behavior: "instant" });
  }
}
/** 同一个 section 会被几页共用，所以动画用的旧页面是一份静态副本。保留 id，样式才对得上；真页面排在前面，按 id 查找仍找到真的。 */
function copyPage(page: HTMLElement): HTMLElement {
  const copy = page.cloneNode(true) as HTMLElement;
  const typed = page.querySelectorAll("input");
  copy.querySelectorAll("input").forEach((input, index) => { input.value = typed[index].value; });
  copy.inert = true;
  return copy;
}

/** 平板从竖屏就能并排显示分类和内容，和 tablet.css 一样从 600px 开始。 */
const splitSettings = () => isTouch() && window.innerWidth >= 600;
let settingsSplit = false, wide = false;
const categorySwap = (from: string, to: string): boolean => settingsSplit && from.startsWith("settings:") && to.startsWith("settings:");
const joined = (stack: readonly Page[]): boolean => settingsSplit && topOf(stack).key.startsWith("settings:") && stack.at(-2)?.key === "me";

/* ---- 推入和返回：1 是上面那页完全盖住，0 是完全移开 ---- */
/** bar 是返回栏：和没有返回栏的最上层之间来回时，它跟着手指淡入淡出。 */
let pageMotion: { top: HTMLElement; under: HTMLElement | null; bar: HTMLElement | null } | null = null;
const rootBar = (depth: number) => depth === 1 ? document.querySelector<HTMLElement>(".mobile-nav") : null;
function paint(value: number): void {
  if (!pageMotion) return;
  pageMotion.top.style.transform = `translateX(${((1 - value) * 100).toFixed(3)}%)`;
  if (pageMotion.bar) pageMotion.bar.style.opacity = String(Math.max(0, value) ** 3);
  if (!pageMotion.under) return;
  // 页面没有自己的底色：下面那页只画没被盖住的部分，两页文字不会叠在一起。
  const covered = Math.max(0, value);
  pageMotion.under.style.transform = `translateX(${(-covered * PARALLAX * 100).toFixed(3)}%)`;
  pageMotion.under.style.clipPath = `inset(0 ${(covered * (1 - PARALLAX) * 100).toFixed(3)}% 0 0)`;
  pageMotion.under.style.opacity = String(1 - covered * .4);
}
function rest(): void {
  if (!pageMotion) return;
  for (const page of [pageMotion.top, pageMotion.under, pageMotion.bar]) for (const property of ["transform", "clip-path", "opacity"]) page?.style.removeProperty(property);
  pageMotion = null;
  copyHost()?.replaceChildren();
}
const slide = createSpring(paint, rest, SETTLE);

function begin(top: HTMLElement | null, under: Page | null, from: number): void {
  rest();
  if (!top) return;
  if (under?.copy) { copyHost()?.append(under.copy); applyScroll(under.copy, under.scroll); }
  pageMotion = { top, under: under?.copy ?? null, bar: rootBar(stacks[tab].length - 1) };
  slide.drag(from);
}

/** 渲染之前调用：页面键要变了，先给旧页面留一份副本。 */
function beforeMobileRender(state: ApplicationSnapshot): void {
  if (!navActive) return;
  const before = latestState;
  latestState = state;
  const key = pageKey(state);
  if (key === shownKey) return;
  if (!leavingPage) {
    const page = livePage(), top = shownPage ?? topOf(stacks[tab]);
    // 合集关掉以后内容就没了，留下离开那一刻的，不是刚打开时的。
    if (top.collection && before?.collection.active) top.collection = before.collection;
    if (page) leavingPage = { page: top, copy: navIntent?.kind === "tab" || categorySwap(top.key, key) ? null : copyPage(page), scroll: readScroll(page) };
    queueMicrotask(settle);
  }
  shownKey = key;
}

/** 一次操作可能连着提交几次，等这一轮都提交完再看最后停在哪一页。 */
function settle(): void {
  const old = leavingPage, how = navIntent, state = latestState;
  leavingPage = navIntent = null;
  if (!navActive || !old || !state) return;
  const stack = stacks[tab], page = livePage();
  if (how?.kind === "tab") {
    old.page.scroll = old.scroll;
    const top = topOf(stack);
    top.key = shownKey;
    rest();
    if (page) {
      applyScroll(page, top.scroll);
      if (!reducedMotion()) page.animate?.([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
    }
  } else if (how?.kind === "back" || stack.slice(0, -1).some(item => item.key === shownKey)) {
    if (!how) stack.length = stack.findIndex(item => item.key === shownKey) + 1;
    const top = topOf(stack);
    // 想回的那页可能已经没了（歌单被删），以实际停下的为准。
    if (top.key !== shownKey) Object.assign(top, newPage(shownKey, state));
    if (page) applyScroll(page, top.scroll);
    if (!settingsSplit || !old.page.key.startsWith("settings:") || top.key !== "me") animateBack(old, page, how?.from ?? 1, how?.speed ?? 0);
    top.copy = null;
  } else if (shownKey === old.page.key) {
    return;
  } else if (isTab(shownKey)) {
    // 从别处直接打开了另一格，例如点首页的词去搜索。
    old.page.scroll = old.scroll;
    old.page.copy = old.copy;
    tab = shownKey;
    stacks[tab].length = 1;
    rest();
  } else {
    // 并排时在左边换一个分类，右边直接换，不越叠越深。
    const switchingCategory = categorySwap(old.page.key, shownKey);
    if (switchingCategory) stack.pop();
    const gone = old.page.key.startsWith("playlist:") && !state.library.playlists.some(playlist => `playlist:${playlist.id}` === old.page.key);
    if (gone && stack.length > 1) stack.pop();
    else Object.assign(old.page, { copy: old.copy, scroll: old.scroll });
    stack.push(newPage(shownKey, state));
    if (page && (switchingCategory || joined(stack))) {
      rest();
      for (const body of page.querySelectorAll<HTMLElement>(".settings-body")) body.scrollTop = 0;
    } else if (page) {
      page.scrollTop = 0;
      begin(page, stack.at(-2) ?? null, reducedMotion() ? 1 : 0);
      if (reducedMotion()) rest(); else slide.to(1, 0);
    }
  }
  shownPage = topOf(stacks[tab]);
  syncBar(page);
  refreshPresentation();
}

/** 离开的那页滑出去，真正的上一页已经在下面可以操作了。 */
function animateBack(old: Pick<Page, "copy" | "scroll">, page: HTMLElement | null, from: number, speed: number): void {
  rest();
  const host = copyHost();
  if (!page || !host || !old.copy || reducedMotion()) return;
  old.copy.classList.add("is-top");
  host.append(old.copy);
  applyScroll(old.copy, old.scroll);
  for (const property of ["clip-path", "opacity"]) old.copy.style.removeProperty(property);
  pageMotion = { top: old.copy, under: page, bar: rootBar(stacks[tab].length) };
  slide.drag(from);
  slide.to(0, speed);
}

function open(page: Page, how: Intent): void {
  navIntent = how;
  openPage?.(page);
  // 目标页和当前页是同一页时不会有提交，意图不能留给下一次。
  if (!leavingPage) navIntent = null;
}

/** 返回上一页；已经在这一格的最上层时返回 false。 */
function mobileBack(from = 1, speed = 0): boolean {
  const stack = stacks[tab];
  if (!navActive) return false;
  const focus = document.activeElement;
  if (focus instanceof HTMLElement && focus.matches(".ai-help-trigger")) {
    focus.blur();
    if (pageMotion) slide.to(1, 0);
    return true;
  }
  if (joined(stack)) stack.pop();
  if (stack.length < 2) return false;
  stack.pop();
  open(topOf(stack), { kind: "back", from, speed });
  return true;
}

/** 横屏侧栏的歌单、喜欢和最近播放都直达资料库下一级，来回点不累加返回层数。 */
function showSidebarPage(key: string): void {
  if (key === "home" || key === "search") return showMobileTab(key);
  if (key === shownKey) return;
  tab = "library";
  const stack = stacks.library;
  stack.length = 1;
  if (key !== "library") stack.push(newPage(key, latestState ?? undefined));
  open(topOf(stack), { kind: "tab" });
}

/** 点标签：换一格；已经在这一格就先回最上层，再点回到顶部。 */
function showMobileTab(next: MobileTab): void {
  if (!navActive) return;
  if (next !== tab) {
    tab = next;
    open(topOf(stacks[tab]), { kind: "tab" });
  } else if (stacks[tab].length > 1) {
    stacks[tab].length = 1;
    open(stacks[tab][0], { kind: "back" });
  } else {
    const page = livePage();
    if (page) for (const element of [page, ...page.querySelectorAll<HTMLElement>("#search-results, .settings-layout, .settings-me, .settings-body")]) element.scrollTo?.({ top: 0, behavior: reducedMotion() ? "instant" : "smooth" });
    if (next === "search") page?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
  }
}

/** 标题滚过返回栏后，栏里才显示标题。 */
function syncBar(page: HTMLElement | null): boolean {
  const nextScrolled = (page?.scrollTop ?? 0) > 4;
  // 没滚起来就不用量位置：量一次会逼浏览器立刻排版整页。
  const title = nextScrolled && page?.querySelector(".ds-list-title, .ds-page-title, .settings-category-title"), bar = nextScrolled && document.querySelector(".mobile-nav");
  const nextStuck = Boolean(title && bar && title.getBoundingClientRect().bottom < bar.getBoundingClientRect().bottom);
  if (nextScrolled === barScrolled && nextStuck === barStuck) return false;
  barScrolled = nextScrolled;
  barStuck = nextStuck;
  return true;
}
function onScroll(event: Event): void {
  const page = livePage();
  if (event.target === page && syncBar(page)) refreshPresentation();
  if (!isTouch()) return;
  window.clearTimeout(anchorTimer);
  anchorTimer = window.setTimeout(rememberPlace, 120);
}

/* ---- 换版式：读到的地方留在原处 ---- */
let anchorTimer = 0, anchorFrame = 0;
let place: { page: HTMLElement; key: string; anchor: PageAnchor | null } | null = null;
function rememberPlace(): void {
  const page = livePage();
  if (page && !pageMotion && !anchorFrame) place = { page, key: shownKey, anchor: readPageAnchor(page) };
}
function resized(): void {
  window.clearTimeout(anchorTimer);
  if (anchorFrame) return;
  // 在系统设置里改了字号，回来时也会走到这里。
  syncTextScale();
  // 同一帧里媒体查询和重新渲染都在它之前，画出来就已经归位；下一帧再对一次，等长列表按新行高排好。
  anchorFrame = requestAnimationFrame(() => {
    keepPlace();
    anchorFrame = requestAnimationFrame(() => { keepPlace(); anchorFrame = 0; rememberPlace(); });
  });
}
function keepPlace(): void {
  const page = livePage();
  if (page && place?.page === page && place.key === shownKey && place.anchor) restorePageAnchor(page, place.anchor);
}

function install(host: HTMLElement): () => void {
  let from = 0, width = 1;
  const stop = bindDrag(host, {
    axis: "x",
    start(_axis, delta, target) {
      const sideways = target.closest<HTMLElement>(SIDEWAYS);
      if (delta < 0 || stacks[tab].length < (joined(stacks[tab]) ? 3 : 2) || target.closest(".is-swiped") || sideways && sideways.scrollWidth > sideways.clientWidth) return false;
      const live = livePage();
      // 拖动中每帧都在写位移，再读宽度会逼浏览器立刻排版。
      width = host.clientWidth || 1;
      if (pageMotion?.top !== live) begin(live, stacks[tab].at(-2) ?? null, 1);
      from = slide.value;
    },
    move: delta => slide.drag(Math.min(1, Math.max(0, from - delta / width))),
    end(_delta, velocity) {
      const speed = -velocity / width;
      if (flung(1 - slide.value, velocity)) mobileBack(slide.value, speed);
      else slide.to(1, speed);
    },
    // 拖着的时候已经用别的办法离开了这一页，就不能再把它推回来。
    cancel() { if (pageMotion?.top === livePage()) slide.to(1, 0); },
  });
  host.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => { stop(); host.removeEventListener("scroll", onScroll, true); };
}

/** 每次渲染后调用一次即可；电脑的宽窗口返回空。 */
function readMobile(): MobilePresentation | null {
  if (!navActive) return null;
  const full = stacks[tab], stack = joined(full) ? full.slice(0, -1) : full, depth = stack.length, top = topOf(stack);
  const title = latestState && depth > 1 ? titleOf(top.key, latestState) : top.title, parent = stack.at(-2)?.title ?? "";
  if (navView?.wide !== wide || navView.settingsSplit !== settingsSplit || navView.tab !== tab || navView.depth !== depth || navView.title !== title || navView.parent !== parent || navView.scrolled !== barScrolled || navView.stuck !== barStuck) navView = { wide, settingsSplit, tab, depth, title, parent, scrolled: barScrolled, stuck: barStuck };
  return navView;
}

/** open 按页面键打开那一页，由控制器接好；leave 在电脑窗口拉宽时把没有桌面对应的页面换掉。 */
function installMobileNav(read: () => ApplicationSnapshot, handlers: { open(page: Readonly<Page>): void; leave(): void }): void {
  openPage = handlers.open;
  function sync(): void {
    settingsSplit = splitSettings();
    wide = !isNarrow();
    // 触屏系统始终用这套导航，跨过分界只换版式。
    if (navActive === isMobile()) { if (navActive) { rest(); refreshPresentation(); } return; }
    navActive = !navActive;
    releaseGestures?.();
    releaseGestures = null;
    rest();
    if (!navActive) { navView = null; handlers.leave(); refreshPresentation(); return; }
    latestState = read();
    shownKey = pageKey(latestState);
    stacks = emptyStacks();
    tab = isTab(shownKey) ? shownKey : shownKey.startsWith("home:") ? "home" : shownKey.startsWith("settings:") ? "me" : "library";
    if (!isTab(shownKey)) stacks[tab].push(newPage(shownKey, latestState));
    shownPage = topOf(stacks[tab]);
    refreshPresentation();
    const host = panel();
    if (host) releaseGestures = install(host);
  }
  watchNarrow(sync);
  if (isTouch()) {
    syncTextScale();
    watchResize(() => {
      if (settingsSplit !== splitSettings()) sync();
      resized();
    });
  }
  sync();
}

export { beforeMobileRender, installMobileNav, mobileBack, readMobile, showMobileTab, showSidebarPage };
export type { MobilePresentation, MobileTab };
