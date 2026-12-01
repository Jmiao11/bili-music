// Android 原生媒体会话与电池优化桥接。
// 仅在 Android 且全局 Tauri 可用时启用；桌面与不支持的 WebView 静默降级到既有 Web Media Session。
// 媒体控制复用 tauri-plugin-media-session（MediaStyle + MediaSessionCompat + 媒体前台服务），
// 不接管音频播放；控制回调由 appearance.ts 映射到现有 getPlaybackCommands()。
//
// ui50 关键修复：tauri-plugin-media-session 的 Android 原生 trigger() 只投递给
// register_listener 注册的 Channel（见插件 Plugin.kt trigger/registerListener），
// 裸 window.__TAURI__.event.listen("plugin:media-session:media_action") 不会收到事件。
// 必须走官方 addPluginListener（内部 invoke register_listener + Channel 回调），
// 本文件在全局 core.addPluginListener 缺失时用 core.Channel + register_listener 手动兜底。

type AndroidMediaAction = "play" | "pause" | "stop" | "next" | "previous" | "seek";

interface AndroidMediaActionEvent {
  action: AndroidMediaAction;
  seekPosition?: number;
}

interface TauriEventApi {
  listen(event: string, handler: (event: { payload: unknown }) => void): Promise<() => void>;
}

interface TauriChannelLike {
  id?: number;
  onmessage?: (payload: unknown) => void;
}

interface TauriCoreApi {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  addPluginListener?: (
    plugin: string,
    event: string,
    handler: (payload: unknown) => void,
  ) => Promise<{ unregister: () => Promise<void> }>;
  Channel?: new (handler?: (payload: unknown) => void) => TauriChannelLike;
}

interface TauriGlobal {
  core?: TauriCoreApi;
  event?: TauriEventApi;
}

function tauriGlobal(): TauriGlobal | null {
  if (typeof window === "undefined") return null;
  return (window as Window & { __TAURI__?: TauriGlobal }).__TAURI__ ?? null;
}

export function isAndroidPlatform(): boolean {
  const dataset = document.documentElement.dataset.platform;
  if (dataset === "android") return true;
  if (dataset === "windows" || dataset === "macos") return false;
  return /android/i.test(navigator.userAgent);
}

export function isAndroidMediaBridgeAvailable(): boolean {
  return isAndroidPlatform() && tauriGlobal()?.core?.invoke !== undefined;
}

// ── 诊断快照（供 ui50 测试版媒体诊断面板读取，不参与播放逻辑）────────────────────

export interface AndroidMediaDiagnostics {
  bridgeAvailable: boolean;
  platform: string;
  userAgent: string;
  invokeAvailable: boolean;
  eventAvailable: boolean;
  listenerInstalled: boolean;
  listenerRetries: number;
  listenError: string | null;
  lastAction: string | null;
  lastActionAt: string | null;
  lastForward: string | null;
  initializeState: "idle" | "ok" | "error";
  initializeError: string | null;
  lastInvokeError: string | null;
  // ui49 新增：定位“按键事件是否到达 JS / 监听是否真正安装 / 启动时序”。
  onActionCalled: boolean;
  listenSettled: "idle" | "resolved" | "rejected";
  lastRawPayload: string | null;
  registerBridge: string;
  navigatorMediaSession: boolean;
  tauriKeys: string;
  platformDataset: string;
  initializeResult: string;
  probeSteps: string[];
  // ui50 新增：确认插件事件通道（register_listener/Channel）注册方式与结果。
  registerMode: string;
  registerListenerResult: string;
  coreKeys: string;
}

const diagnostics: AndroidMediaDiagnostics = {
  bridgeAvailable: false,
  platform: "unknown",
  userAgent: "",
  invokeAvailable: false,
  eventAvailable: false,
  listenerInstalled: false,
  listenerRetries: 0,
  listenError: null,
  lastAction: null,
  lastActionAt: null,
  lastForward: null,
  initializeState: "idle",
  initializeError: null,
  lastInvokeError: null,
  onActionCalled: false,
  listenSettled: "idle",
  lastRawPayload: null,
  registerBridge: "",
  navigatorMediaSession: false,
  tauriKeys: "",
  platformDataset: "",
  initializeResult: "idle",
  probeSteps: [],
  registerMode: "idle",
  registerListenerResult: "",
  coreKeys: "",
};

function refreshStaticDiagnostics(): void {
  if (typeof window === "undefined") return;
  const global = tauriGlobal();
  diagnostics.platform =
    document.documentElement.dataset.platform || (isAndroidPlatform() ? "android-ua" : "other");
  diagnostics.userAgent = navigator.userAgent;
  diagnostics.invokeAvailable = global?.core?.invoke !== undefined;
  diagnostics.eventAvailable = global?.event !== undefined;
  diagnostics.bridgeAvailable = isAndroidMediaBridgeAvailable();
  diagnostics.platformDataset = document.documentElement.dataset.platform || "";
  diagnostics.tauriKeys = global ? Object.keys(global).join(",") : "";
  diagnostics.coreKeys = global?.core ? Object.keys(global.core).join(",") : "";
  diagnostics.navigatorMediaSession =
    typeof navigator !== "undefined" && "mediaSession" in navigator;
}

refreshStaticDiagnostics();

export function getAndroidMediaDiagnostics(): AndroidMediaDiagnostics {
  refreshStaticDiagnostics();
  return { ...diagnostics, probeSteps: [...diagnostics.probeSteps] };
}

interface InvokeResult<T> {
  ok: boolean;
  value: T | null;
  error: string | null;
}

async function invokePluginResult<T = unknown>(
  command: string,
  args?: Record<string, unknown>,
): Promise<InvokeResult<T>> {
  const invoke = tauriGlobal()?.core?.invoke;
  if (!invoke) {
    const error = `${command}: window.__TAURI__.core.invoke unavailable`;
    diagnostics.lastInvokeError = error;
    return { ok: false, value: null, error };
  }
  try {
    const value = (await invoke(command, args ?? {})) as T;
    diagnostics.lastInvokeError = null;
    return { ok: true, value, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    diagnostics.lastInvokeError = `${command}: ${message}`;
    console.warn(`[android-media] ${command} failed`, error);
    return { ok: false, value: null, error: message };
  }
}

async function invokePlugin<T = unknown>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T | null> {
  const result = await invokePluginResult<T>(command, args);
  // 注意：插件命令成功但无返回值时 value 也是 null；调用方若需区分成败请用 invokePluginResult。
  return result.ok ? result.value : null;
}

function normalizeArtworkUrl(url: string): string | null {
  if (!url) return null;
  if (url.startsWith("data:")) return null;
  if (url.startsWith("//")) return `https:${url}`;
  if (url.startsWith("http://")) return `https://${url.slice("http://".length)}`;
  if (url.startsWith("https://")) return url;
  return null;
}

let actionListenerInstalled = false;
let initializeStarted = false;
let actionUnregister: (() => void) | null = null;

function ensureInitialized(): void {
  if (initializeStarted) return;
  initializeStarted = true;
  diagnostics.initializeState = "idle";
  diagnostics.initializeResult = "pending";
  void invokePluginResult("plugin:media-session|initialize").then((result) => {
    if (result.ok) {
      diagnostics.initializeState = "ok";
      diagnostics.initializeError = null;
      diagnostics.initializeResult =
        result.value === null || result.value === undefined
          ? "ok (no return value)"
          : `ok: ${JSON.stringify(result.value)}`;
    } else {
      diagnostics.initializeState = "error";
      diagnostics.initializeError = result.error ?? "initialize invoke failed";
      diagnostics.initializeResult = `error: ${result.error ?? "unknown"}`;
    }
  });
}

/** 诊断面板“测试连接”按钮：强制调用 initialize + update_state + update_timeline，返回是否全部成功。 */
export async function probeAndroidMediaPlugin(): Promise<boolean> {
  diagnostics.probeSteps = [];
  const step = (line: string): void => {
    diagnostics.probeSteps.push(line);
  };

  const init = await invokePluginResult("plugin:media-session|initialize");
  step(`initialize: ${init.ok ? "ok" : `FAIL ${init.error ?? ""}`}`);
  if (!init.ok) {
    diagnostics.initializeState = "error";
    diagnostics.initializeError = init.error ?? "initialize invoke failed";
    diagnostics.initializeResult = `error: ${init.error ?? "unknown"}`;
    return false;
  }
  diagnostics.initializeState = "ok";
  diagnostics.initializeError = null;
  diagnostics.initializeResult = "ok (probe)";
  initializeStarted = true;

  const state = await invokePluginResult("plugin:media-session|update_state", {
    title: "媒体诊断测试",
    artist: "Bili Music",
    isPlaying: true,
    canPrev: true,
    canNext: true,
    canSeek: true,
  });
  step(`update_state: ${state.ok ? "ok" : `FAIL ${state.error ?? ""}`}`);

  const timeline = await invokePluginResult("plugin:media-session|update_timeline", {
    position: 0,
    duration: 1,
    playbackSpeed: 1,
  });
  step(`update_timeline: ${timeline.ok ? "ok" : `FAIL ${timeline.error ?? ""}`}`);

  return state.ok && timeline.ok;
}

export const androidMediaSession = {
  setTrack(track: { title: string; uploader: string; thumbnailUrl: string } | null): void {
    if (!track) {
      void invokePlugin("plugin:media-session|clear");
      return;
    }
    ensureInitialized();
    const state: Record<string, unknown> = {
      title: track.title,
      artist: track.uploader || undefined,
      canPrev: true,
      canNext: true,
      canSeek: true,
    };
    const artwork = normalizeArtworkUrl(track.thumbnailUrl);
    if (artwork) state.artworkUrl = artwork;
    void invokePlugin("plugin:media-session|update_state", state);
  },

  setPlaybackState(state: "none" | "paused" | "playing"): void {
    void invokePlugin("plugin:media-session|update_state", { isPlaying: state === "playing" });
  },

  setPosition(position: { duration: number; playbackRate: number; position: number } | null): void {
    if (!position || !Number.isFinite(position.duration) || position.duration <= 0) return;
    void invokePlugin("plugin:media-session|update_timeline", {
      position: position.position,
      duration: position.duration,
      playbackSpeed: Number.isFinite(position.playbackRate) && position.playbackRate > 0 ? position.playbackRate : 1,
    });
  },

  onAction(handler: (event: AndroidMediaActionEvent) => void): void {
    if (actionListenerInstalled) return;
    diagnostics.onActionCalled = true;

    const recordBridge = (): void => {
      const g = tauriGlobal();
      const core = g?.core;
      diagnostics.registerBridge =
        `platform=${diagnostics.platform} dataset=${diagnostics.platformDataset || "-"} ` +
        `invoke=${core?.invoke !== undefined} ` +
        `addPluginListener=${typeof core?.addPluginListener === "function"} ` +
        `Channel=${typeof core?.Channel === "function"} ` +
        `event=${g?.event !== undefined} keys=${diagnostics.tauriKeys || "-"}`;
      diagnostics.coreKeys = core ? Object.keys(core).join(",") : "";
    };
    recordBridge();

    // 统一处理原生 Channel / addPluginListener 回调；兼容可能的 { payload } 包装。
    const handlePayload = (rawEvent: unknown): void => {
      let payload: unknown = rawEvent;
      if (rawEvent && typeof rawEvent === "object" && "payload" in (rawEvent as Record<string, unknown>)) {
        const inner = (rawEvent as { payload?: unknown }).payload;
        if (inner && typeof inner === "object" && "action" in (inner as Record<string, unknown>)) {
          payload = inner;
        }
      }
      let raw = "";
      try {
        raw = JSON.stringify(payload);
      } catch {
        raw = String(payload);
      }
      diagnostics.lastRawPayload = raw;
      const p = payload as AndroidMediaActionEvent | undefined;
      if (p && typeof p.action === "string") {
        diagnostics.lastAction = p.action;
        diagnostics.lastActionAt = new Date().toISOString();
        try {
          handler(p);
        } catch (error) {
          diagnostics.lastForward = `handler error: ${error instanceof Error ? error.message : String(error)}`;
          console.error("[android-media] action handler failed", error);
        }
      } else {
        diagnostics.lastForward = `event payload without action: ${raw}`;
      }
    };

    const markResolved = (mode: string, detail: string): void => {
      actionListenerInstalled = true;
      diagnostics.listenerInstalled = true;
      diagnostics.listenSettled = "resolved";
      diagnostics.registerMode = mode;
      diagnostics.registerListenerResult = detail;
    };

    // 兜底路径：手动 new Channel + invoke register_listener（与官方 addPluginListener 等价）。
    const installViaChannel = (core: TauriCoreApi): void => {
      const ChannelCtor = core.Channel;
      if (typeof ChannelCtor !== "function" || typeof core.invoke !== "function") {
        diagnostics.registerMode = "unavailable";
        diagnostics.listenSettled = "rejected";
        diagnostics.listenError = `addPluginListener/Channel unavailable; coreKeys=${diagnostics.coreKeys || ""}`;
        diagnostics.registerListenerResult = diagnostics.listenError;
        return;
      }
      try {
        const channel = new ChannelCtor((payload: unknown) => handlePayload(payload));
        diagnostics.registerMode = "channel";
        void core
          .invoke("plugin:media-session|register_listener", { event: "media_action", handler: channel })
          .then(() => markResolved("channel", "register_listener ok"))
          .catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            diagnostics.listenSettled = "rejected";
            diagnostics.listenError = `register_listener failed: ${message}`;
            diagnostics.registerListenerResult = diagnostics.listenError;
          });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        diagnostics.listenSettled = "rejected";
        diagnostics.listenError = `Channel construct failed: ${message}`;
        diagnostics.registerListenerResult = diagnostics.listenError;
      }
    };

    const install = (): void => {
      if (actionListenerInstalled) return;
      const core = tauriGlobal()?.core;
      if (!core || typeof core.invoke !== "function") {
        diagnostics.listenerRetries += 1;
        if (diagnostics.listenerRetries <= 40) {
          window.setTimeout(install, 250);
        } else {
          diagnostics.listenError = "core.invoke unavailable after retries";
          diagnostics.listenSettled = "rejected";
          diagnostics.registerMode = "unavailable";
        }
        return;
      }

      // 路径 1：官方 addPluginListener（内部 register_listener + Channel）。
      if (typeof core.addPluginListener === "function") {
        diagnostics.registerMode = "addPluginListener";
        core
          .addPluginListener("media-session", "media_action", (payload: unknown) => handlePayload(payload))
          .then((listener) => {
            actionUnregister = () => {
              void listener.unregister();
            };
            markResolved("addPluginListener", "ok");
          })
          .catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            diagnostics.registerListenerResult = `addPluginListener error: ${message}`;
            // 官方路径失败时落到手动 Channel 兜底。
            installViaChannel(core);
          });
        return;
      }

      // 路径 2：手动 Channel + register_listener。
      installViaChannel(core);
    };

    // 桥可能在启动早期尚未注入：有限等待后再安装，避免一次性判定导致永不注册。
    if (isAndroidMediaBridgeAvailable()) {
      install();
    } else {
      let waits = 0;
      const waitBridge = (): void => {
        waits += 1;
        recordBridge();
        if (isAndroidMediaBridgeAvailable()) {
          install();
        } else if (waits < 40) {
          window.setTimeout(waitBridge, 250);
        } else {
          diagnostics.listenError = "android bridge unavailable after 10s";
          diagnostics.listenSettled = "rejected";
          diagnostics.registerMode = "unavailable";
        }
      };
      window.setTimeout(waitBridge, 250);
    }
  },
};

// 电池优化白名单：仅由设置页手动入口调用，默认不请求、不弹消息。
// 媒体前台服务（播放期间 WakeLock + mediaPlayback 前台服务）已由 media-session 插件自动启动；
// 卓易通/鸿蒙容器自身的后台运行与自启动设置需真机确认后再补应用内引导。
export interface AndroidBatteryStatus {
  isOptimized: boolean;
  isIgnoringOptimizations: boolean;
}

export function getBatteryOptimizationStatus(): Promise<AndroidBatteryStatus | null> {
  return invokePlugin<AndroidBatteryStatus>(
    "plugin:android-battery-optimization|check_battery_optimization_status",
  );
}

export function requestBatteryExemption(): Promise<void> {
  return invokePlugin(
    "plugin:android-battery-optimization|request_battery_optimization_exemption",
  ).then(() => undefined);
}

export function openBatterySettings(): Promise<void> {
  return invokePlugin(
    "plugin:android-battery-optimization|open_battery_settings",
  ).then(() => undefined);
}
