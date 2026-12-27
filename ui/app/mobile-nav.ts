import { isMobile, isNarrow, isTouch, reducedMotion, watchNarrow, watchResize } from "../platform/viewport.ts";
import { syncTextScale } from "../platform/text-scale.ts";
import { bindDrag, flung, SLOP } from "../shared/drag.ts";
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
type Page = { key: string; title: string; collection?: ApplicationSnapshot["collection"]; section: string; scroll: readonly Scroll[] };
/** 连同当时的宽和内容高度一起记，换了版式再回来按比例算。 */
type Scroll = readonly [index: number, top: number, left: number, width: number, height: number];
type MobilePresentation = Readonly<{ /** 宽版式：标签在侧边，内容用多列和分栏。 */ wide: boolean; settingsSplit: boolean; tab: MobileTab; depth: number; title: string; parent: string; /** 内容已经滚到返回栏下面。 */ scrolled: boolean; stuck: boolean }>;
type Intent = Readonly<{ kind: "back" | "tab"; speed?: number }>;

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
let leavingPage: { page: Page; scroll: readonly Scroll[]; front?: HTMLElement; position: number } | null = null;
let navIntent: Intent | null = null;
let barStuck = false, barScrolled = false;
let navView: MobilePresentation | null = null;
let openPage: ((page: Readonly<Page>) => void) | null = null;
let releaseGestures: (() => void) | null = null;

function emptyStacks(): Record<MobileTab, Page[]> {
  return { home: [newPage("home")], search: [newPage("search")], library: [newPage("library")], me: [newPage("me")] };
}
function newPage(key: string, state?: ApplicationSnapshot): Page {
  return { key, title: state ? titleOf(key, state) : isTab(key) ? tabNames[key] : "", section: "", scroll: [], ...(key.startsWith("collection:") && state ? { collection: state.collection } : {}) };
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

function readScroll(page: HTMLElement): Scroll[] {
  return [page, ...page.querySelectorAll<HTMLElement>(SCROLLERS)].flatMap((element, index) => element.scrollTop || element.scrollLeft ? [[index, element.scrollTop, element.scrollLeft, element.clientWidth, element.scrollHeight] as const] : []);
}
function applyScroll(page: HTMLElement, scroll: readonly Scroll[]): void {
  if (!scroll.length) return;
  const elements = [page, ...page.querySelectorAll<HTMLElement>(SCROLLERS)];
  for (const [index, top, left, width, height] of scroll) {
    const element = elements[index];
    element?.scrollTo?.({ top: element.clientWidth === width || !height ? top : top / height * element.scrollHeight, left, behavior: "instant" });
  }
}
/** 平板从竖屏就能并排显示分类和内容，和 tablet.css 一样从 600px 开始。 */
const splitSettings = () => isTouch() && window.innerWidth >= 600;
let settingsSplit = false, wide = false;
const categorySwap = (from: string, to: string): boolean => settingsSplit && from.startsWith("settings:") && to.startsWith("settings:");
const joined = (stack: readonly Page[]): boolean => settingsSplit && topOf(stack).key.startsWith("settings:") && stack.at(-2)?.key === "me";

/* ---- 推入和返回：1 是上面那页完全盖住，0 是完全移开 ---- */
/** 底页容器的右缘贴着前页，内容反向平移保留视差，透明页面的文字不会重叠。 */
function layers(top: HTMLElement, under: HTMLElement | null, depth: number) {
  const parts = under ? [...under.children].filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hidden) : [];
  const bar = depth === 1 ? document.querySelector<HTMLElement>(".mobile-nav") : null;
  return { top, under, parts, bar };
}
let pageMotion: ReturnType<typeof layers> | null = null;
const shift = (value: number) => `translateX(${value * 100}%)`;
// 横屏有侧栏，取 main-panel 的容器宽度。拖动不读排版。
const counterShift = (value: number) => `translateX(${value * (1 - PARALLAX) * 100}${wide ? "cqw" : "vw"})`;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
function paint(value: number): void {
  if (!pageMotion) return;
  const v = clamp(value);
  pageMotion.top.style.transform = shift(1 - v);
  if (pageMotion.bar) pageMotion.bar.style.opacity = String(v ** 3);
  if (!pageMotion.under) return;
  pageMotion.under.style.transform = shift(-v);
  pageMotion.under.style.opacity = String(1 - v * .4);
  for (const part of pageMotion.parts) part.style.transform = counterShift(v);
}
let entering: Animation | undefined;
function rest(): void {
  entering?.cancel();
  entering = undefined;
  if (!pageMotion) return;
  slide.set(1);
  for (const page of [pageMotion.top, pageMotion.under, pageMotion.bar]) for (const property of ["transform", "opacity"]) page?.style.removeProperty(property);
  for (const part of pageMotion.parts) part.style.removeProperty("transform");
  pageMotion = null;
  releaseLayer();
}
const slide = createSpring(paint, rest, SETTLE);

function playSlide(to: 0 | 1, speed = 0): void {
  if (!pageMotion || reducedMotion() || slide.value === to) return rest();
  const { top, under, bar, parts } = pageMotion;
  if (!isTouch() || !top.animate) return slide.to(to, speed);
  slide.to(to, speed, (samples, options) => {
    const values = samples.map(clamp);
    const frames = [top.animate(values.map(v => ({ transform: shift(1 - v) })), options)];
    if (bar) frames.push(bar.animate(values.map(v => ({ opacity: v ** 3 })), options));
    if (under) {
      frames.push(under.animate(values.map(v => ({ transform: shift(-v), opacity: 1 - v * .4 })), options));
      const counter = values.map(v => ({ transform: counterShift(v) }));
      for (const part of parts) frames.push(part.animate(counter, options));
    }
    return frames;
  });
}

// 不移动 Vue 节点。翻页期间只让离场页参与绘制，仍由 hidden 区分当前页。
let layer: HTMLElement | null = null;
function releaseLayer(): void {
  if (!layer) return;
  layer.removeAttribute("data-slide");
  layer.inert = false;
  layer = null;
}
function keepLayer(page: HTMLElement, role: "top" | "parent" | "under" | "prepare"): void {
  releaseLayer();
  layer = page;
  page.setAttribute("data-slide", role);
}

/** 只借用离场层预排已有节点，不切页、不发请求。点击仍由原按钮处理。 */
function prepareTouchPage(event: PointerEvent, id = stacks[tab].at(-2)?.section): void {
  if (!id || !isTouch() || !event.isPrimary || event.button || layer || pageMotion || leavingPage) return;
  const page = document.getElementById(id);
  if (!page?.hidden) return;
  keepLayer(page, "prepare");
  const listeners = new window.AbortController();
  const cancel = () => {
    listeners.abort();
    if (layer === page && page.dataset.slide === "prepare") releaseLayer();
  };
  const options = { capture: true, signal: listeners.signal };
  window.addEventListener("pointermove", move => {
    if (Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) >= SLOP) cancel();
  }, options);
  window.addEventListener("pointercancel", cancel, options);
  window.addEventListener("pointerdown", cancel, options);
  window.addEventListener("blur", cancel, options);
  window.addEventListener("pointerup", () => requestAnimationFrame(cancel), options);
}

function begin(top: HTMLElement | null, under: Page | null, from: number): void {
  rest();
  if (!top) return;
  const previous = under?.section ? document.getElementById(under.section) : null;
  if (under && previous?.hidden && previous !== layer) {
    keepLayer(previous, stacks[tab].length > 2 ? "parent" : "under");
    previous.inert = true;
    applyScroll(previous, under.scroll);
  }
  if (layer === top) releaseLayer();
  pageMotion = layers(top, layer, stacks[tab].length - 1);
  slide.set(from);
}

/** 记录离场页和滚动位置。先保留排版，避免下一次读尺寸时卸下整页。 */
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
    if (page) {
      leavingPage = { page: top, scroll: readScroll(page), front: pageMotion?.top, position: clamp(slide.value) };
      rest();
      top.section = page.id;
      if (navIntent?.kind !== "tab" && !reducedMotion() && !categorySwap(top.key, key)) {
        const back = navIntent?.kind === "back" || stacks[tab].some(item => item.key === key);
        keepLayer(page, back ? "top" : isTab(top.key) ? "under" : "parent");
      }
    }
    queueMicrotask(settle);
  }
  shownKey = key;
}

/** 一次操作可能连着提交几次，等这一轮都提交完再看最后停在哪一页。 */
function settle(): void {
  const old = leavingPage, how = navIntent, state = latestState;
  leavingPage = navIntent = null;
  if (!navActive || !old || !state) { releaseLayer(); return; }
  const stack = stacks[tab], page = livePage(), before = readMobile();
  let restored: readonly Scroll[] = [], resetTop = false;
  // 同一 section 换内容时，调用方会在 action 返回时立即恢复焦点。
  if (layer && (layer === page || !layer.isConnected)) releaseLayer();
  else if (layer) layer.inert = true;
  if (how?.kind === "tab") {
    old.page.scroll = old.scroll;
    const top = topOf(stack);
    top.key = shownKey;
    rest();
    if (page) {
      restored = top.scroll;
      applyScroll(page, restored);
      if (!reducedMotion()) entering = page.animate?.([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
    }
  } else if (how?.kind === "back" || stack.slice(0, -1).some(item => item.key === shownKey)) {
    if (!how) stack.length = stack.findIndex(item => item.key === shownKey) + 1;
    const top = topOf(stack);
    // 想回的那页可能已经没了（歌单被删），以实际停下的为准。
    if (top.key !== shownKey) Object.assign(top, newPage(shownKey, state));
    restored = top.scroll;
    if (page) applyScroll(page, restored);
    if (!settingsSplit || !old.page.key.startsWith("settings:") || top.key !== "me") animateBack(page, old.front === layer || old.front === page ? old.position : 1, how?.speed ?? 0);
    else releaseLayer();
  } else if (shownKey === old.page.key) {
    releaseLayer();
    return;
  } else if (isTab(shownKey)) {
    // 从别处直接打开了另一格，例如点首页的词去搜索。
    old.page.scroll = old.scroll;
    releaseLayer();
    tab = shownKey;
    stacks[tab].length = 1;
    rest();
  } else {
    // 并排时在左边换一个分类，右边直接换，不越叠越深。
    const switchingCategory = categorySwap(old.page.key, shownKey);
    if (switchingCategory) stack.pop();
    const gone = old.page.key.startsWith("playlist:") && !state.library.playlists.some(playlist => `playlist:${playlist.id}` === old.page.key);
    if (gone && stack.length > 1) stack.pop();
    else old.page.scroll = old.scroll;
    stack.push(newPage(shownKey, state));
    if (page && (switchingCategory || joined(stack))) {
      releaseLayer();
      rest();
      for (const body of page.querySelectorAll<HTMLElement>(".settings-body")) body.scrollTop = 0;
    } else if (page) {
      resetTop = true;
      begin(page, stack.at(-2) ?? null, old.front === page ? old.position : 0);
      playSlide(1);
    }
  }
  shownPage = topOf(stacks[tab]);
  syncBar(restored.some(([index, top]) => index === 0 && top > 4) ? page : null);
  if (readMobile() !== before) refreshPresentation();
  if (page && resetTop) page.scrollTop = 0;
}

/** 离开的那页滑出去，真正的上一页已经在下面可以操作了。 */
function animateBack(page: HTMLElement | null, from: number, speed: number): void {
  if (!page || reducedMotion()) { releaseLayer(); return; }
  if (!layer) {
    // 栏目和首页等共用一个 section，原内容已经被替换，只移动返回的页面。
    entering = page.animate?.([{ transform: "translateX(" + -from * PARALLAX * 100 + "%)", opacity: 1 - from * .4 }, { transform: "none", opacity: 1 }], { duration: 320, easing: "ease-out" });
    return;
  }
  pageMotion = layers(layer, page, stacks[tab].length);
  slide.set(from);
  playSlide(0, speed);
}

function open(page: Page, how: Intent): void {
  navIntent = how;
  openPage?.(page);
  // 目标页和当前页是同一页时不会有提交，意图不能留给下一次。
  if (!leavingPage) navIntent = null;
}

/** 返回上一页；已经在这一格的最上层时返回 false。 */
function mobileBack(speed = 0): boolean {
  const stack = stacks[tab];
  if (!navActive) return false;
  const focus = document.activeElement;
  if (focus instanceof HTMLElement && focus.matches(".ai-help-trigger")) {
    focus.blur();
    if (pageMotion?.top === livePage()) playSlide(1);
    return true;
  }
  if (joined(stack)) stack.pop();
  if (stack.length < 2) return false;
  stack.pop();
  open(topOf(stack), { kind: "back", speed });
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
  let gesture: typeof pageMotion = null;
  const stop = bindDrag(host, {
    axis: "x",
    start(_axis, delta, target) {
      const sideways = target.closest<HTMLElement>(SIDEWAYS);
      if (delta < 0 || stacks[tab].length < (joined(stacks[tab]) ? 3 : 2) || target.closest(".is-swiped") || sideways && sideways.scrollWidth > sideways.clientWidth) return false;
      const live = livePage();
      // 拖动中每帧都在写位移，再读宽度会逼浏览器立刻排版。
      width = host.clientWidth || 1;
      if (pageMotion?.top !== live) begin(live, stacks[tab].at(-2) ?? null, 1);
      gesture = pageMotion;
      from = clamp(slide.value);
    },
    move(delta) { if (gesture && gesture === pageMotion) slide.drag(clamp(from - delta / width)); },
    end(_delta, velocity) {
      if (!gesture || gesture !== pageMotion) return;
      const speed = -velocity / width;
      if (flung(1 - slide.value, velocity)) mobileBack(speed);
      else playSlide(1, speed);
    },
    // 拖着的时候已经用别的办法离开了这一页，就不能再把它推回来。
    cancel() { if (gesture && gesture === pageMotion) playSlide(1); },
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

export { prepareTouchPage, beforeMobileRender, installMobileNav, mobileBack, readMobile, showMobileTab, showSidebarPage };
export type { MobilePresentation, MobileTab };
