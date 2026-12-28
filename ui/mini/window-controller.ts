import { ACCENT_COLORS } from "../features/settings/settings-state.ts";
import { createMiniRenderer } from "./root-mount.ts";
import { installErrorLog } from "../platform/error-log.ts";
import { MINI_LYRICS_KEY, MINI_SIZE_LIMITS, lyricText } from "./view-model.ts";
import type { MiniView, MiniCallbacks } from "./view-model.ts";
import { activeLineIndexAt } from "../features/immersive/lyric-timeline.ts";
import { seekTimeForLyricLine } from "../features/immersive/lyric-clock.ts";
/** 换歌后歌名停留多久，再让给歌词。 */
const INTRODUCE_MS = 3000;
const MINI_POSITION_KEY = "bilibili-music.mini-player-position";
const MINI_SIZE_KEY = "bilibili-music.mini-player-size";
/** 上次拖出来的大小（逻辑像素），收进允许的范围；没存过或坏了就用默认大小。 */
function readMiniSize(storage: Pick<Storage, "getItem">): TauriSize | null {
  try {
    const { width, height } = JSON.parse(storage.getItem(MINI_SIZE_KEY) ?? "null") ?? {};
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    const { min, max } = MINI_SIZE_LIMITS;
    return { width: Math.round(Math.min(max[0], Math.max(min[0], width))), height: Math.round(Math.min(max[1], Math.max(min[1], height))) };
  } catch {
    return null;
  }
}

function readMiniPosition(storage: Pick<Storage, "getItem">): TauriPosition | null {
  try {
    const parsed = JSON.parse(storage.getItem(MINI_POSITION_KEY) ?? "null");
    if (!parsed || !Number.isFinite(parsed.x) || !Number.isFinite(parsed.y)) {
      return null;
    }
    return { x: Math.round(parsed.x), y: Math.round(parsed.y) };
  } catch {
    return null;
  }
}

function clampMiniPosition(position: TauriPosition, monitors: TauriMonitor[], windowSize: TauriSize): TauriPosition;
function clampMiniPosition(position: TauriPosition | null, monitors: TauriMonitor[], windowSize: TauriSize): TauriPosition | null;
function clampMiniPosition(position: TauriPosition | null, monitors: TauriMonitor[], windowSize: TauriSize) {
  if (!position || !Array.isArray(monitors) || monitors.length === 0) {
    return position;
  }

  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
  let best: TauriPosition | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const monitor of monitors) {
    const x = Number(monitor?.position?.x);
    const y = Number(monitor?.position?.y);
    const width = Number(monitor?.size?.width);
    const height = Number(monitor?.size?.height);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
      continue;
    }
    const maxX = x + width - Number(windowSize?.width || 0);
    const maxY = y + height - Number(windowSize?.height || 0);
    const clampedX = clamp(position.x, x, maxX);
    const clampedY = clamp(position.y, y, maxY);
    const distance = (clampedX - position.x) ** 2 + (clampedY - position.y) ** 2;
    if (distance < bestDistance) {
      best = { x: Math.round(clampedX), y: Math.round(clampedY) };
      bestDistance = distance;
    }
  }

  return best ?? position;
}

function readMiniPorts(document:Document) {
  const title = (document.getElementById("mini-title") as HTMLElement);
  const titleViewport = (document.getElementById("mini-title-viewport") as HTMLDivElement);
  const restoreButton = (document.getElementById("mini-restore") as HTMLButtonElement);
  const noticeMoreButton = (document.getElementById("mini-notice-more") as HTMLButtonElement);
  const noticeFull = (document.getElementById("mini-notice-full") as HTMLDivElement);
  const root = document.documentElement;
  return {title,titleViewport,restoreButton,noticeMoreButton,noticeFull,root};
}

function createMiniPlayerController({
  eventApi,
  invoke,
  windowApi,
  availableMonitors,
  dpi,
  document,
  storage,
  window,
  console,
}: { eventApi: TauriEventApi; invoke: CommandInvoke; windowApi: TauriWindowHandle; availableMonitors: () => Promise<TauriMonitor[]>; dpi: Window["__TAURI__"]["dpi"]; document: Document; storage: Pick<Storage, "getItem" | "setItem">; window: Window; console: Console }) {
  let snapshot: MiniView["snapshot"] = {}, hasSnapshot = false, expanded = false;
  let distance: string | null = null, duration: string | null = null, scrolling = false;
  let controlsBound = false;
  // macOS 的窗口不在最前面时，网页收不到指针移入，要靠原生事件；收到第一次之前按钮一直显示。
  const mac = /Mac/i.test(window.navigator.userAgent);
  let hovering = false, autoHide = !mac;
  let progress: MiniPlayerProgress = { seq: -1 };
  let progressView: MiniView["progress"];
  let receivedAt = 0, compensatedSeconds = 0;
  let lyrics: TauriAppEventMap["mini-player-lyrics"] = null, queued: TauriAppEventMap["mini-player-lyrics"] = null, lyric: MiniView["lyric"] = null, lyricTimer: number | null = null;
  let lyricsOn = true, introducing = false, introduceTimer: number | null = null;
  try { lyricsOn = storage.getItem(MINI_LYRICS_KEY) !== "false"; } catch { /* 读不到就按默认打开 */ }
  const renderView = createMiniRenderer(document.body);
  const callbacks: MiniCallbacks = {
    command: action => { if(controlsBound) emitCommand(action); },
    restore: () => { if(controlsBound) restoreMain(); },
    lyrics: () => { if(controlsBound) toggleLyrics(); },
    more: () => { if(controlsBound && snapshot.notice) { expanded = !expanded; renderRoot(); } },
    noticeKey: event => { if(!controlsBound || event.key !== "Escape") return; expanded=false; renderRoot(); noticeMoreButton.focus?.(); },
    drag: event => { if(controlsBound) dragWindow(event); },
  };
  function renderRoot() { renderView({snapshot,lyric,introducing,lyricsOn,progress:progressView,hasSnapshot,expanded,distance,duration,scrolling,autoHide,hovering},callbacks); }
  renderRoot();
  const {title,titleViewport,restoreButton,noticeMoreButton,noticeFull,root}=readMiniPorts(document);
  const unlisteners: (() => void)[] = [];
  let disposed = false;
  let lastPosition: TauriPosition | null = null;
  let lastTitle: string | null = null;
  let titleScrollFrame: number | null = null;
  function warn(message: string, error: unknown) {
    console?.warn?.(message, error);
  }

  function clearTitleScroll() {
    const changed = distance !== null || duration !== null || scrolling;
    distance=null; duration=null; scrolling=false;
    if(changed) renderRoot();
  }

  function measureTitleOverflow() {
    clearTitleScroll();
    const availableWidth = Number(titleViewport?.clientWidth);
    const titleWidth = Number(title?.scrollWidth);
    if (!Number.isFinite(availableWidth) || !Number.isFinite(titleWidth) || availableWidth <= 0 || titleWidth <= 0) {
      return;
    }
    const overflow = Math.max(0, Math.ceil(titleWidth) - Math.floor(availableWidth));
    if (overflow <= 0) {
      return;
    }
    distance = `-${overflow}px`;
    duration = `${Math.min(14, Math.max(5, overflow / 18 + 4))}s`;
    void title.offsetWidth;
    scrolling = true;
    renderRoot();
  }

  function updateTitleScroll(cleared = false) {
    if(!cleared) clearTitleScroll();
    if (typeof window?.requestAnimationFrame === "function") {
      if (titleScrollFrame != null) {
        window.cancelAnimationFrame?.(titleScrollFrame);
      }
      titleScrollFrame = window.requestAnimationFrame(() => {
        titleScrollFrame = null;
        measureTitleOverflow();
      });
      return;
    }
    measureTitleOverflow();
  }

  /** 按最近一次进度样本推算现在播到哪；没有有效样本时为空。 */
  function currentPosition() {
    if (!("positionSeconds" in progress) || !Number.isFinite(progress.durationSeconds) || progress.durationSeconds <= 0 ||
        !Number.isFinite(progress.positionSeconds) || !Number.isFinite(progress.playbackRate) || progress.playbackRate <= 0) return null;
    const { seq, positionSeconds, durationSeconds, advancing, playbackRate } = progress;
    const sampleTime = Math.min(Math.max(0, positionSeconds), durationSeconds);
    const elapsed = advancing ? compensatedSeconds + (window.performance.now() - receivedAt) / 1000 : 0;
    return { seq, sampleTime, durationSeconds, advancing, playbackRate, position: Math.min(durationSeconds, sampleTime + elapsed * playbackRate) };
  }

  /** 算出当前句，并在下一句开始时再算一次；窗口看不见时不排定时。 */
  function updateLyric() {
    if (lyricTimer !== null) { window.clearTimeout(lyricTimer); lyricTimer = null; }
    const now = currentPosition(), before = lyric;
    // 换来源（字幕换成歌词）等这一句唱完，不在半句中间跳。
    if (queued && !(lyrics && before && now?.advancing && activeLineIndexAt(lyrics.lines, now.position, lyrics.timeScale, lyrics.offsetMs) === before.index)) { lyrics = queued; queued = null; }
    lyric = null;
    if (lyrics && lyricsOn && now) {
      const { lines, timeScale, offsetMs, ai } = lyrics;
      const index = activeLineIndexAt(lines, now.position, timeScale, offsetMs), text = lyricText(lines[index]?.text ?? ""), next = lines[index + 1];
      const seconds = next && lines[index] ? (next.time - lines[index].time) * timeScale / now.playbackRate : 4;
      if (text) lyric = before?.index === index && before.text === text ? before : { index, text, ai, seconds };
      if (next && now.advancing && !document.hidden) {
        const wait = (seekTimeForLyricLine(next.time, timeScale, offsetMs) - now.position) / now.playbackRate;
        lyricTimer = window.setTimeout(() => { lyricTimer = null; updateLyric(); renderRoot(); }, Math.max(0, wait) * 1000 + 10);
      }
    }
  }

  function introduce() {
    if (introduceTimer !== null) window.clearTimeout(introduceTimer);
    introducing = true;
    introduceTimer = window.setTimeout(() => { introduceTimer = null; introducing = false; renderRoot(); }, INTRODUCE_MS);
  }

  function toggleLyrics() {
    lyricsOn = !lyricsOn;
    try { storage.setItem(MINI_LYRICS_KEY, String(lyricsOn)); } catch (error) { warn("mini lyrics preference save failed:", error); }
    updateLyric();
    renderRoot();
    Promise.resolve(eventApi.emit("mini-player-lyrics-enabled", lyricsOn)).catch(error => warn("mini lyrics switch failed:", error));
  }

  function updateProgressView() {
    progressView = undefined;
    const now = currentPosition();
    if (!now) return;
    const { seq, sampleTime, durationSeconds, advancing, playbackRate, position } = now;
    progressView = {
      seq, sample: sampleTime / durationSeconds, start: position / durationSeconds,
      duration: advancing && !document.hidden ? (durationSeconds - position) / playbackRate : 0,
    };
  }

  function render(state: Partial<MiniPlayerStatePayload> = {}) {
    const nextProgress = state.progress;
    if (nextProgress && Number.isSafeInteger(nextProgress.seq) && nextProgress.seq > progress.seq) {
      progress = nextProgress;
      receivedAt = window.performance.now();
      const delay = "sentAtMs" in progress ? Date.now() - progress.sentAtMs : 0;
      compensatedSeconds = delay >= 0 && delay <= 1000 ? delay / 1000 : 0;
      updateProgressView();
      updateLyric();
    }
    if(!state.notice && (document.activeElement === noticeMoreButton || document.activeElement === noticeFull)) restoreButton.focus?.();
    if(!state.notice) expanded=false;
    snapshot = state;
    hasSnapshot = true;
    const nextTitle = state.title || "尚未播放", titleChanged = nextTitle !== lastTitle;
    if(titleChanged) { lastTitle=nextTitle; introduce(); distance=null; duration=null; scrolling=false; }
    renderRoot();
    if(titleChanged) updateTitleScroll(true);
    root.dataset.theme = ["light", "image", "dynamic"].includes(state.theme ?? "") ? state.theme ?? "dark" : "dark";
    if(state.accent) {
      const channels = [state.accent.r, state.accent.g, state.accent.b];
      const receivedInk = "#" + channels.map(value => (Number(value) || 0).toString(16).padStart(2, "0")).join("");
      const preset = Object.values(ACCENT_COLORS).find(color => color.ink === receivedInk || color.accent === receivedInk);
      const light = state.theme === "light" || state.theme === "dynamic" || (state.theme === "image" && state.imageScheme === "light");
      const ink = (light ? preset?.ink : preset?.accent) ?? receivedInk;
      root.style.setProperty("--ds-accent", preset?.accent ?? ink);
      root.style.setProperty("--ds-ink", state.theme === "dynamic" ? "" : ink);
      ["r", "g", "b"].forEach((name, index) =>
        root.style.setProperty("--accent-" + name, String(parseInt(ink.slice(index * 2 + 1, index * 2 + 3), 16))));
    }
  }

  function emitCommand(action: TauriAppEventMap["mini-player-command"]["action"]) {
    const bvid = snapshot.favoriteBvid;
    const payload = action === "toggle_favorite" ? (bvid && { action, bvid }) : { action };
    if (!payload) return;
    Promise.resolve(eventApi.emit("mini-player-command", payload))
      .catch((error) => warn(`mini player command failed: ${action}`, error));
  }

  function listen<K extends keyof TauriAppEventMap>(name: K, handler: (event: TauriEvent<TauriAppEventMap[K]>) => void) {
    return eventApi.listen(name, handler).then((unlisten) => {
      if (disposed) {
        Promise.resolve(unlisten()).catch(() => {});
      } else {
        unlisteners.push(unlisten);
      }
    }).catch((error) => warn(`mini player listener failed for ${name}:`, error));
  }

  function persistPosition(position: TauriPosition | null | undefined) {
    const x = Number(position?.x);
    const y = Number(position?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return false;
    }
    lastPosition = { x: Math.round(x), y: Math.round(y) };
    try {
      storage.setItem(MINI_POSITION_KEY, JSON.stringify(lastPosition));
    } catch (error) {
      warn("mini player position save failed:", error);
    }
    return true;
  }

  async function saveCurrentPosition() {
    try {
      persistPosition(await windowApi.outerPosition());
    } catch (error) {
      warn("mini player position save failed:", error);
    }
  }

  function handleMoved(event: TauriEvent<TauriPosition>) {
    if (persistPosition(event?.payload)) {
      return;
    }
    void saveCurrentPosition();
  }

  async function restoreSize() {
    const size = readMiniSize(storage);
    if (!size) return false;
    try { await windowApi.setSize(new dpi.LogicalSize(size.width, size.height)); return true; }
    catch (error) { warn("mini player size restore failed:", error); return false; }
  }

  let sizeTimer: number | null = null;
  function saveSize() {
    sizeTimer = null;
    try { storage.setItem(MINI_SIZE_KEY, JSON.stringify({ width: window.innerWidth, height: window.innerHeight })); }
    catch (error) { warn("mini player size save failed:", error); }
  }
  /** 拖动时会连着触发，停下来再存，歌名也重新量宽度。 */
  function handleResize() {
    if (sizeTimer !== null) window.clearTimeout(sizeTimer);
    sizeTimer = window.setTimeout(() => { saveSize(); updateTitleScroll(); }, 200);
  }

  async function restorePosition(resized: boolean) {
    // 没存过位置、但大小变了，也要确认没有超出屏幕。
    const saved = readMiniPosition(storage) ?? (resized ? await windowApi.outerPosition().catch(() => null) : null);
    if (!saved) {
      return;
    }
    try {
      const [monitors, windowSize] = await Promise.all([
        availableMonitors(),
        windowApi.outerSize(),
      ]);
      const position = clampMiniPosition(saved, monitors, windowSize);
      lastPosition = position;
      await windowApi.setPosition(new dpi.PhysicalPosition(position.x, position.y));
    } catch (error) {
      warn("mini player position restore failed:", error);
    }
  }

  function restoreMain() {
    Promise.resolve(invoke("exit_mini_player")).catch(error => warn("mini player restore failed:",error));
  }
  function dragWindow(event: PointerEvent) {
    if(event.button !== 0 || (event.target as Element | null)?.closest?.("button, #mini-notice-full")) return;
    const edge = (event.target as HTMLElement | null)?.dataset?.resizeDirection;
    if (edge) {
      // macOS 由系统处理窗口边缘，没有这个接口。
      if (mac) return;
      event.preventDefault?.();
      Promise.resolve(windowApi.startResizeDragging(edge)).catch(error => warn("mini player resize failed:", error));
      return;
    }
    event.preventDefault?.();
    Promise.resolve(windowApi.startDragging()).catch(error => warn("mini player drag failed:",error));
  }

  async function start() {
    const visibility = () => {
      updateProgressView();
      updateLyric();
      renderRoot();
    };
    document.addEventListener("visibilitychange", visibility);
    unlisteners.push(() => document.removeEventListener("visibilitychange", visibility));
    window?.addEventListener?.("beforeunload", () => {
      disposed = true;
      if (sizeTimer !== null) { window.clearTimeout(sizeTimer); saveSize(); }
      if (lyricTimer !== null) window.clearTimeout(lyricTimer);
      if (introduceTimer !== null) window.clearTimeout(introduceTimer);
      if (titleScrollFrame != null) {
        window.cancelAnimationFrame?.(titleScrollFrame);
      }
      if (lastPosition) {
        persistPosition(lastPosition);
      }
      for (const unlisten of unlisteners.splice(0)) {
        Promise.resolve(unlisten()).catch(() => {});
      }
    }, { once: true });
    await listen("mini-player-state", ({ payload }) => render(payload));
    await listen("mini-player-hover", ({ payload }) => { autoHide = true; hovering = payload; renderRoot(); });
    await listen("mini-player-lyrics", ({ payload }) => { queued = payload; if (!payload) lyrics = null; updateLyric(); renderRoot(); });
    controlsBound = true;
    await restorePosition(await restoreSize());
    window.addEventListener("resize", handleResize);
    try {
      const unlisten = await windowApi.onMoved(handleMoved);
      unlisteners.push(unlisten);
    } catch (error) {
      warn("mini player move listener failed:", error);
    }
    try {
      await eventApi.emit("mini-player-ready");
    } catch (error) {
      warn("mini player ready event failed:", error);
    }
    try {
      await invoke("mini_player_ready");
      updateTitleScroll();
    } catch (error) {
      warn("mini player show failed:", error);
      try {
        await invoke("exit_mini_player");
      } catch (restoreError) {
        warn("mini player recovery failed:", restoreError);
      }
    }
  }

  return { start, render };
}

function startMiniPlayerWindow() {
  const tauri = window.__TAURI__;
  if (!tauri?.event || !tauri?.core?.invoke || !tauri?.window) {
    return;
  }
  installErrorLog(window, tauri.core.invoke);
  const controller = createMiniPlayerController({
    eventApi: tauri.event,
    invoke: tauri.core.invoke,
    windowApi: tauri.window.getCurrentWindow(),
    availableMonitors: tauri.window.availableMonitors,
    dpi: tauri.dpi,
    document,
    storage: {
      getItem: key => window.localStorage.getItem(key),
      setItem: (key, value) => window.localStorage.setItem(key, value),
    },
    window,
    console,
  });
  void controller.start();
}

export { createMiniPlayerController, startMiniPlayerWindow };
