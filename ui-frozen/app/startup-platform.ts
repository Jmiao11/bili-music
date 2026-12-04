import { initializeSidebar } from "./sidebar.ts";
import { queueDrawerCallbacks, readQueueDrawerStage } from "../features/playback/queue-drawer.ts";

type LayoutTier = "compact" | "phone" | "tablet";

/** 按设备逻辑宽度 + 像素密度选布局档位，并在旋转/分屏后重新判定。 */
function readLayoutTier(): LayoutTier {
  const width = window.innerWidth;
  if (width < 400) return "compact";
  if (width < 640) return "phone";
  return "tablet";
}

function applyLayoutTier(): void {
  const root = document.documentElement;
  root.dataset.layout = readLayoutTier();
  root.dataset.orientation = window.innerWidth > window.innerHeight ? "landscape" : "portrait";
}

/** 底部标签切换时收起设置页，避免设置页压住新页面。 */
function closeSettingsOnNavigate(): void {
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest("#sidebar .nav-item")) return;
      if (target.closest("#open-settings-button")) return;
      const mask = document.querySelector("#settings-modal.is-open");
      if (!mask) return;
      const close = document.querySelector<HTMLButtonElement>("#close-settings-button");
      close?.click();
    },
    true,
  );
}

/** 切换底部主导航（首页/搜索/收藏/最近/歌单）时收起播放队列抽屉，避免抽屉浮在新页面上。 */
function closeQueueDrawerOnNavigate(): void {
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const nav = target.closest("#sidebar .nav-item[data-view]");
      if (!nav) return;
      if (readQueueDrawerStage().open) queueDrawerCallbacks.close();
    },
    true,
  );
}

/** 切换底部主导航（首页/搜索/收藏/最近/歌单）时收起分P抽屉，行为与播放队列抽屉一致。 */
function closePagesModalOnNavigate(): void {
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const nav = target.closest("#sidebar .nav-item[data-view]");
      if (!nav) return;
      if (document.querySelector("#pages-modal.is-open")) {
        document.querySelector<HTMLButtonElement>("#pages-modal-close")?.click();
      }
    },
    true,
  );
}

/** 系统返回（侧滑/返回键）：逐层退回上一层，最外层才交给原生退到后台。 */
function installSystemBack(): void {
  const pick = (selector: string): Element | null => document.querySelector(selector);
  const openOf = (id: string, button: string): Element | null =>
    document.querySelector(`#${id}.is-open`) ? pick(button) : null;

  (window as unknown as { __androidBack?: () => boolean }).__androidBack = (): boolean => {
    try {
      (window as unknown as { recordPlaybackDiag?: (kind: string, message: string) => void })
        .recordPlaybackDiag?.("system-back", "invoked");
      // 更多播放控制弹层：最上层模态，侧滑/返回优先关闭；复用更多按钮切换关闭，不新增监听。
      if (document.querySelector("#player-more-sheet:not([hidden])")) {
        document.querySelector("#player-more-button")?.click();
        return true;
      }
      // 队列抽屉：头部关闭按钮已移除，直接走控制器关闭。
      if (document.querySelector("#queue-drawer.is-open")) {
        queueDrawerCallbacks.close();
        return true;
      }
      // 逐层退回：关闭按钮在安卓端被 CSS 隐藏，仍可直接触发点击，不用可见性判断。
      const layers = [
        openOf("settings-modal", "#close-settings-button"),
        // 分P抽屉是沉浸页/播放页之上的模态，必须先于宿主沉浸页关闭，否则侧滑会误关沉浸页。
        openOf("pages-modal", "#pages-modal-close"),
        openOf("immersive-player", "#close-immersive-button"),
        openOf("library-modal", "#close-library-modal-button"),
        pick(".home-feed-back"),
        // 歌单详情：先返回歌单目录（详情头返回按钮）。
        document.querySelector("#view-playlists .playlist-detail:not([hidden])") ? pick(".playlist-back") : null,
      ];
      for (const layer of layers) {
        if (layer instanceof HTMLElement) {
          layer.click();
          return true;
        }
      }
      const current = document.querySelector<HTMLElement>(".nav-item.active[data-view]")?.dataset.view;
      if (current && current !== "home") {
        document.querySelector<HTMLElement>('.nav-item[data-view="home"]')?.click();
        return true;
      }
      (window as unknown as { recordPlaybackDiag?: (kind: string, message: string) => void })
        .recordPlaybackDiag?.("system-back", "unhandled -> background");
      return false;
    } catch {
      return false;
    }
  };
}

/** 安卓软键盘避让：把键盘高度写入 CSS 变量，设置面板据此让出底部；聚焦输入框时滚到可见。 */
function installKeyboardAvoidance(): void {
  const root = document.documentElement;
  if (root.dataset.platform !== "android") return;
  const viewport = window.visualViewport;
  let focused: HTMLInputElement | null = null;
  const apply = (): void => {
    const inner = window.innerHeight;
    const visible = viewport ? viewport.height : inner;
    const keyboard = Math.max(0, inner - Math.round(visible));
    root.style.setProperty("--kb-height", `${keyboard}px`);
  };
  const revealFocused = (): void => {
    apply();
    if (!focused || !document.querySelector("#settings-modal.is-open")) return;
    focused.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
  };
  apply();
  viewport?.addEventListener("resize", apply);
  window.addEventListener("resize", apply);
  document.addEventListener("focusin", (event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    focused = event.target;
    revealFocused();
    window.setTimeout(revealFocused, 120);
    window.setTimeout(revealFocused, 300);
  });
  document.addEventListener("focusout", () => { focused = null; });
}

function initializeStartupPlatform(): void {
  const agent = navigator.userAgent;
  document.documentElement.dataset.platform = /Android/i.test(agent) ? "android" : /Macintosh|Mac OS X/i.test(agent) ? "macos" : "windows";
  applyLayoutTier();
  installKeyboardAvoidance();
  window.addEventListener("resize", applyLayoutTier);
  window.addEventListener("orientationchange", applyLayoutTier);
  closeSettingsOnNavigate();
  closeQueueDrawerOnNavigate();
  closePagesModalOnNavigate();
  installSystemBack();
  window.onerror = () => {
    document.documentElement.dataset.startupFailed = "true";
  };
  initializeSidebar();
}

export { initializeStartupPlatform };
