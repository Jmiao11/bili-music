import {setMaximizedPresentation} from "./shell-stages.ts";
import { isAndroid } from "../platform/viewport.ts";
let playbackCloseFlush: (() => Promise<void> | undefined) | undefined;
function installPlaybackCloseFlush(flush: () => Promise<void> | undefined): void { playbackCloseFlush = flush; }
let maximizeCurrentWindow: (() => Promise<void>) | undefined;

// Windows 最小化或隐藏窗口后 document.hidden 仍为 false，动画与歌词逐帧改看这个标志。
function setMainWindowHidden(hidden: boolean): void {
  document.documentElement.dataset.windowHidden = String(hidden);
}

function toggleMainWindowMaximize(): void {
  void maximizeCurrentWindow?.();
}

function initializeWindowControls() {
if (isAndroid()) return;
const tauriWindowApi = window.__TAURI__?.window;
const appWindow = tauriWindowApi?.getCurrentWindow?.();

const titlebar = document.querySelector<HTMLElement>(".window-titlebar");
const minimizeButton = document.querySelector<HTMLButtonElement>("#window-minimize-button");
const maximizeButton = document.querySelector<HTMLButtonElement>("#window-maximize-button");
const closeButton = document.querySelector<HTMLButtonElement>("#window-close-button");
const resizeHandles = document.querySelectorAll<HTMLElement & { dataset: DOMStringMap & { resizeDirection: string } }>("[data-resize-direction]");

const resizeDirectionMap: Partial<Record<string, string>> = {
  east: "East",
  north: "North",
  northEast: "NorthEast",
  northWest: "NorthWest",
  south: "South",
  southEast: "SouthEast",
  southWest: "SouthWest",
  west: "West",
};
const titlebarDoubleClickMs = 320;
const titlebarDoubleClickDistance = 6;
let lastTitlebarMouseDown: { time: number; x: number; y: number } | null = null;
let suppressNextDblClick = false;

async function updateMaximizedState() {
  if (!appWindow?.isMaximized) {
    return;
  }
  try {
    const isMaximized = await appWindow.isMaximized();
    document.documentElement.dataset.windowMaximized = String(isMaximized);
    setMaximizedPresentation(isMaximized);
  } catch (error) {
    console.warn("window maximize state unavailable:", error);
  }
}

async function updateMinimizedState() {
  if (!appWindow?.isMinimized) {
    return;
  }
  try {
    setMainWindowHidden(await appWindow.isMinimized());
  } catch (error) {
    console.warn("window minimize state unavailable:", error);
  }
}

function isWindowControlTarget(target: EventTarget | null) {
  if (!target) return false;
  return Boolean((target as Element).closest(".window-controls, .window-control-button, .header-discover-search, .titlebar-status-action"));
}

function isTitlebarDragTarget(event: MouseEvent) {
  return event.button === 0 && !isWindowControlTarget(event.target);
}

async function startWindowDrag(event: MouseEvent) {
  if (!appWindow?.startDragging || !isTitlebarDragTarget(event)) {
    return;
  }
  try {
    await appWindow.startDragging();
  } catch (error) {
    console.warn("window drag failed:", error);
  }
}

function isTitlebarDoubleClick(event: MouseEvent) {
  const now = Date.now();
  const previous = lastTitlebarMouseDown;
  lastTitlebarMouseDown = {
    time: now,
    x: event.clientX,
    y: event.clientY,
  };
  if (event.detail > 1) {
    lastTitlebarMouseDown = null;
    return true;
  }
  if (!previous || now - previous.time > titlebarDoubleClickMs) {
    return false;
  }
  const distanceX = Math.abs(event.clientX - previous.x);
  const distanceY = Math.abs(event.clientY - previous.y);
  if (Math.max(distanceX, distanceY) <= titlebarDoubleClickDistance) {
    lastTitlebarMouseDown = null;
    return true;
  }
  return false;
}

async function toggleWindowMaximize() {
  if (!appWindow?.toggleMaximize) {
    return;
  }
  try {
    await appWindow.toggleMaximize();
    await updateMaximizedState();
  } catch (error) {
    console.warn("window maximize toggle failed:", error);
  }
}
maximizeCurrentWindow = toggleWindowMaximize;

minimizeButton?.addEventListener("click", async () => {
  try {
    await appWindow?.minimize?.();
  } catch (error) {
    console.warn("window minimize failed:", error);
  }
});

maximizeButton?.addEventListener("click", toggleWindowMaximize);

closeButton?.addEventListener("click", async () => {
  try {
    const flush = playbackCloseFlush?.();
    if (flush) await flush;
    await appWindow?.close?.();
  } catch (error) {
    console.warn("window close failed:", error);
  }
});

titlebar?.addEventListener("mousedown", (event) => {
  if (!isTitlebarDragTarget(event)) {
    return;
  }
  if (isTitlebarDoubleClick(event)) {
    suppressNextDblClick = true;
    event.preventDefault();
    toggleWindowMaximize();
    return;
  }
  startWindowDrag(event);
});

titlebar?.addEventListener("dblclick", (event) => {
  if (suppressNextDblClick) {
    suppressNextDblClick = false;
    return;
  }
  if (isWindowControlTarget(event.target)) {
    return;
  }
  event.preventDefault();
  toggleWindowMaximize();
});

for (const handle of resizeHandles) {
  handle.addEventListener("pointerdown", async (event) => {
    if (event.button !== 0 || !appWindow?.startResizeDragging) {
      return;
    }
    const direction = resizeDirectionMap[handle.dataset.resizeDirection];
    if (!direction) {
      return;
    }
    event.preventDefault();
    try {
      await appWindow.startResizeDragging(direction);
    } catch (error) {
      console.warn("window resize drag failed:", error);
    }
  });
}

appWindow?.onResized?.(() => {
  updateMaximizedState();
  updateMinimizedState();
});

updateMaximizedState();
}

export { initializeWindowControls, installPlaybackCloseFlush, setMainWindowHidden, toggleMainWindowMaximize };
