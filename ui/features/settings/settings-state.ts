import type { DeepReadonly } from "../../store/state-store.ts";
import { normalizeShuffleCollectionPrefs } from "../pages/page-selection.ts";
import { formatLocalDateTime } from "../../shared/timestamp.ts";
const LYRICS_PREFERENCE_DEFAULTS = { vkeys: true, lrclib: true, netease: true, autoAi: false, autoAlign: true } as const;
type LyricsPreference = keyof typeof LYRICS_PREFERENCE_DEFAULTS;
const LYRICS_PREFERENCE_KEYS: Record<LyricsPreference, string> = { vkeys: "lyrics-vkeys", lrclib: "lyrics-lrclib", netease: "lyrics-netease", autoAi: "lyrics-auto-ai", autoAlign: "lyrics-auto-align" };
function normalizeLyricsPreference(value: unknown, fallback: boolean): boolean {
  return value === "true" ? true : value === "false" ? false : fallback;
}
const ACCENT_COLORS = {
  pink: { label: "粉", accent: "#f28bae", ink: "#7f4659" },
  orange: { label: "橙", accent: "#f0a35e", ink: "#7e532d" },
  green: { label: "绿", accent: "#5ed3a8", ink: "#2d6e56" },
  cyan: { label: "青", accent: "#30c2d8", ink: "#146471" },
  blue: { label: "蓝", accent: "#70b3f7", ink: "#375c82" },
  purple: { label: "紫", accent: "#a594ff", ink: "#544b86" },
};
function normalizeSettingsNumber(value: unknown, min: number, max: number, fallback: number) {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(Math.max(number, min), max);
}
type SettingsCommand = "get_yt_dlp_availability" | "get_stream_source" | "set_stream_source" | "choose_background_image" | "load_background_image" | "get_audio_cache_settings" | "set_audio_cache_settings" | "get_audio_cache_usage" | "clear_audio_cache" | "get_shortcuts" | "set_shortcuts" | "get_ai_config" | "set_ai_config" | "delete_ai_key" | "test_ai_connection" | "get_sync_config" | "save_sync_config" | "set_sync_auto_settings" | "test_sync_connection" | "sync_now" | "clear_sync_credentials";
type SettingsPlatform = {
  backgroundUrl?(data: string): string;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  cancelCacheNotice(): void;
  scheduleCacheNotice(callback: () => void): void
};
type SettingsAdapter = {
  invoke: <K extends SettingsCommand>(command: K, ...args: CommandArguments<K>) => Promise<CommandMap[K]["result"]>;
  report(level: "warn" | "error", message: string, error: unknown): void;
  settings?: SettingsPlatform
};
type AiInput = {
  apiFormat: string;
  baseUrl: string;
  model: string;
  apiKey: string
};
const CHAT = "openai-chat-completions", RESPONSES = "openai-responses", MESSAGES = "anthropic-messages";
const AI_FORMATS = [
  { value: CHAT, label: "OpenAI Chat Completions", endpoint: "chat/completions" },
  { value: RESPONSES, label: "OpenAI Responses", endpoint: "responses" },
  { value: MESSAGES, label: "Anthropic Messages", endpoint: "messages" },
];
type AiProvider = { value: string; label: string; urls: Record<string, string> };
const OTHER_PROVIDER: AiProvider = { value: "other", label: "其他", urls: {} };
const AI_PROVIDERS: AiProvider[] = [
  { value: "openai", label: "OpenAI", urls: {
    [CHAT]: "https://api.openai.com/v1", [RESPONSES]: "https://api.openai.com/v1"
  } },
  { value: "deepseek", label: "DeepSeek", urls: {
    [CHAT]: "https://api.deepseek.com", [RESPONSES]: "https://api.deepseek.com", [MESSAGES]: "https://api.deepseek.com/anthropic/v1"
  } },
  { value: "zhipu", label: "智谱", urls: {
    [CHAT]: "https://open.bigmodel.cn/api/paas/v4", [RESPONSES]: "https://open.bigmodel.cn/api/v1", [MESSAGES]: "https://open.bigmodel.cn/api/anthropic/v1"
  } },
  { value: "bailian", label: "百炼", urls: {
    [CHAT]: "https://dashscope.aliyuncs.com/compatible-mode/v1", [RESPONSES]: "https://dashscope.aliyuncs.com/compatible-mode/v1", [MESSAGES]: "https://dashscope.aliyuncs.com/apps/anthropic/v1"
  } },
  { value: "anthropic", label: "Anthropic", urls: { [MESSAGES]: "https://api.anthropic.com/v1" } },
  OTHER_PROVIDER,
];
// 与 Rust ai/protocol.rs 的 resolve_endpoint 一致，不给自定义地址补版本号。
function aiBaseUrl(value: string): string {
  const base = value.trim().replace(/\/+$/, "");
  return base.includes("://") ? base : "https://" + base;
}
function aiProvider(ai: Pick<AiInput, "apiFormat" | "baseUrl">) {
  const base = aiBaseUrl(ai.baseUrl);
  return AI_PROVIDERS.find(provider => provider.urls[ai.apiFormat] === base) ?? OTHER_PROVIDER;
}
function aiEndpoint(ai: Pick<AiInput, "apiFormat" | "baseUrl">): string {
  const format = AI_FORMATS.find(item => item.value === ai.apiFormat);
  return ai.baseUrl.trim() && format ? aiBaseUrl(ai.baseUrl) + "/" + format.endpoint : "";
}
type SyncInput = {
  url: string;
  remoteDir: string;
  username: string;
  password: string;
};
const DEFAULT_SYNC_DIRECTORY = "bili-music-sync";
const SETTINGS_CATEGORIES = ["appearance", "playback", "ai", "shortcuts", "sync", "data", "about"] as const;
type SettingsCategory = typeof SETTINGS_CATEGORIES[number];
/** tray 在 Mac 上也表示收起主窗口，保留原来的存储值。 */
type CloseAction = "ask" | "tray" | "exit";
const normalizeCloseAction = (value: unknown): CloseAction => value === "tray" || value === "exit" ? value : "ask";
type ShortcutAction = keyof CommandContract.ShortcutBindings;
type SettingsState = {
  controls: { dataBusy: { backupExport: boolean; backupImport: boolean; history: boolean } };
  theme: string | null;
  accentColor: keyof typeof ACCENT_COLORS;
  glassBlur: number;
  backgroundDim: number;
  background: CommandContract.BackgroundImage | null;
  ytDlpAvailable: boolean;
  streamSource: string;
  audioQuality: CommandContract.AudioQuality;
  meteredVideoAuto: boolean;
  closeAction: CloseAction;
  closeAsking: boolean;
  audioCacheSettings: CommandContract.AudioCacheSettings | null;
  collection: ReturnType<typeof normalizeShuffleCollectionPrefs>;
  lyrics: { vkeys: boolean; lrclib: boolean; netease: boolean; autoAi: boolean; autoAlign: boolean };
  shortcutBindings: CommandContract.ShortcutBindings;
  recordingShortcutAction: ShortcutAction | null;
  ai: {
    apiFormat: string;
    baseUrl: string;
    model: string;
    hasKey: boolean;
    request: "idle" | "loading" | "saving" | "testing"
  };
  sync: {
    url: string;
    remoteDir: string;
    username: string;
    hasPassword: boolean;
    configured: boolean;
    lastSyncedAt: number | null;
    lastResult: "idle" | "ok" | "error";
    lastError: string;
    autoSync: boolean;
    checkIntervalMinutes: CommandContract.SyncCheckInterval;
    status: CommandContract.SyncScheduleStatus;
    hasPendingChanges: boolean;
    nextCheckAt: number | null;
    exitSyncing: boolean;
    request: "idle" | "loading" | "saving" | "testing" | "syncing" | "clearing";
  };
  session: {
    currentView: string | null;
    navigationVersion: number;
    panelOpen: boolean;
    panelVersion: number;
    activeCategory: SettingsCategory;
    mobileDetailOpen: boolean;
  };
  view: {
    themeVersion: number;
    accent: {
      theme: string | null | undefined
    }
    | null;
    sliders: {
      kind: "all" | "blur" | "dim"
    }
    | null;
    backgroundVersion: number;
    notice: { text: string; kind: "success" | "progress" | "error" | "restart"; path?: boolean } | null;
    chooseDisabled: boolean;
    shortcuts: {
      action: ShortcutAction
    }
    | null;
    availabilityVersion: number;
    stream: {
      valueVersion: number;
      value: string | null;
      text: string | null;
      disabled: boolean | null
    };
    collectionVersion: number;
    cache: {
      settingsVersion: number;
      disabled: boolean | null;
      status: {
        text: string
      }
      | null;
      usageText: string | null;
      clearDisabled: boolean | null
    };
    ai: {
      fieldsVersion: number;
      urlVersion: number;
      urlEdited: boolean;
      clearKeyVersion: number;
      text: string | null;
      saveDisabled: boolean | null;
      testDisabled: boolean | null;
    };
    sync: {
      fieldsVersion: number;
      clearPasswordVersion: number;
      statusText: string | null;
    };
  };
};
type SettingsSnapshot = DeepReadonly<SettingsState>;
function initialSettingsState(): SettingsState {
  return {
    controls: {dataBusy: {backupExport:false, backupImport:false, history:false}},
    meteredVideoAuto: false, closeAction: "ask", closeAsking: false,
    theme: null, accentColor: "pink", glassBlur: 40, backgroundDim: 90, background: null, ytDlpAvailable: false, streamSource: "guest", audioQuality: "highest", audioCacheSettings: null, collection: {
      order: "random", limit: 0
    }, lyrics: { ...LYRICS_PREFERENCE_DEFAULTS }, shortcutBindings: {
      previous: null, playPause: null, next: null, volumeUp: null, volumeDown: null
    }, recordingShortcutAction: null,
    ai: {
      apiFormat: "openai-chat-completions", baseUrl: "", model: "", hasKey: false, request: "idle"
    },
    sync: {
      url: "", remoteDir: DEFAULT_SYNC_DIRECTORY, username: "", hasPassword: false, configured: false,
      lastSyncedAt: null, lastResult: "idle", lastError: "", request: "idle",
      autoSync: true, checkIntervalMinutes: 10, status: "unconfigured", hasPendingChanges: false, nextCheckAt: null, exitSyncing: false
    },
    session: {
      currentView: "home", navigationVersion: 0, panelOpen: false, panelVersion: 0, activeCategory: "appearance", mobileDetailOpen: false
    },
    view: {
      themeVersion: 0, accent: null, sliders: null, backgroundVersion: 0, notice: null, chooseDisabled: false, shortcuts: null, availabilityVersion: 0, stream: {
        valueVersion: 0, value: null, text: null, disabled: null
      }, collectionVersion: 0, cache: {
        settingsVersion: 0, disabled: null, status: null, usageText: null, clearDisabled: null
      }, ai: {
        fieldsVersion: 0, urlVersion: 0, urlEdited: false, clearKeyVersion: 0, text: null, saveDisabled: null, testDisabled: null
      }, sync: {
        fieldsVersion: 0, clearPasswordVersion: 0, statusText: null
      }
    }
  };
}
function normalizeSettingsAccent(value: unknown): keyof typeof ACCENT_COLORS {
  return typeof value === "string" && Object.hasOwn(ACCENT_COLORS, value) ? value as keyof typeof ACCENT_COLORS : "pink";
}
function accentValues(color: unknown, theme: string | null | undefined) {
  const preset = ACCENT_COLORS[normalizeSettingsAccent(color)];
  return { accent: preset.accent, ink: theme === "light" || theme === "dynamic" ? preset.ink : preset.accent };
}

function accentChannels(color: unknown, theme: string | null | undefined) {
  const { ink } = accentValues(color, theme);
  return [1, 3, 5].map(index => parseInt(ink.slice(index, index + 2), 16));
}
function redactAiText(value: unknown, keys: readonly string[]): string {
  let result = String(value);
  for (const key of keys) if (key) result = result.split(key).join("[已隐藏]");
  return result;
}
const SHORTCUT_TITLES = { previous: "上一曲", playPause: "播放/暂停", next: "下一曲", volumeUp: "音量增加", volumeDown: "音量降低" } as const satisfies Record<ShortcutAction, string>;
function createSettingsActions(read: () => SettingsSnapshot, commit: (next: SettingsSnapshot) => void, adapter: SettingsAdapter) {
  const key = (name: string) => "bilibili-music." + name;
  const update = (fields: Partial<SettingsSnapshot>, view: Partial<SettingsSnapshot["view"]> = {
  }) => commit({
    ...read(), ...fields, view: Object.keys(view).length ? {
      ...read().view, ...view
    } : read().view
  });
  const notice = (text: string, kind: NonNullable<SettingsSnapshot["view"]["notice"]>["kind"] = "error", path = false) =>
    update({}, { notice: { text, kind, path } });
  const cacheView = (fields: Partial<SettingsSnapshot["view"]["cache"]>, state: Partial<SettingsSnapshot> = {
  }) => update(state, {
    cache: {
      ...read().view.cache, ...fields
    }
  });
  const streamView = (fields: Partial<SettingsSnapshot["view"]["stream"]>, state: Partial<SettingsSnapshot> = {
  }) => update(state, {
    stream: {
      ...read().view.stream, ...fields, valueVersion: read().view.stream.valueVersion + ("value" in fields ? 1 : 0)
    }
  });
  const aiView = (fields: Partial<SettingsSnapshot["view"]["ai"]>, state: Partial<SettingsSnapshot["ai"]> = {
  }) => update({
    ai: {
      ...read().ai, ...state
    }
  }, {
    ai: {
      ...read().view.ai, ...fields
    }
  });
  const syncView = (fields: Partial<SettingsSnapshot["view"]["sync"]>, state: Partial<SettingsSnapshot["sync"]> = {}) => update({
    sync: { ...read().sync, ...state }
  }, {
    sync: { ...read().view.sync, ...fields }
  });
  function setTheme(value: string | null, persist = true, prepareImage?: (dim: number) => void): void {
    const theme = ["dark", "light", "image", "dynamic"].includes(value ?? "") ? String(value) : "dark";
    const preparedSliders = prepareImage && theme === "image" ? {
      glassBlur: normalizeSettingsNumber(adapter.settings?.getItem(key("glass-blur")), 0, 80, 40),
      backgroundDim: normalizeBackgroundDim(adapter.settings?.getItem(key("background-dim")))
    } : null;
    if (preparedSliders) prepareImage?.(preparedSliders.backgroundDim);
    update({
      theme,
      ...preparedSliders
    }, {
      themeVersion: read().view.themeVersion + 1,
      ...(preparedSliders && { sliders: { kind: "all" } })
    });
    if (!preparedSliders && theme !== "dynamic") {
      setSlider("blur", adapter.settings?.getItem(key("glass-blur")), false);
      setSlider("dim", adapter.settings?.getItem(key("background-dim")), false);
    }
    if (persist) try {
      adapter.settings?.setItem(key("theme"), theme);
    } catch {
      notice("主题已切换，但未能保存设置。");
    }
  }
  function setAccent(value: unknown, theme: string | null | undefined, persist = true): void {
    const accentColor = normalizeSettingsAccent(value);
    update({
      accentColor
    }, {
      accent: {
        theme
      }
    });
    if (persist) try {
      adapter.settings?.setItem(key("accent-color"), accentColor);
    } catch {
    }
  }
  function setSlider(kind: "blur" | "dim", value: unknown, persist = true): void {
    const field = kind === "blur" ? "glassBlur" : "backgroundDim";
    const safe = kind === "blur" ? normalizeSettingsNumber(value, 0, 80, 40) : normalizeBackgroundDim(value);
    update({
      [field]: safe
    }, {
      sliders: {
        kind
      }
    });
    if (persist) adapter.settings?.setItem(key(kind === "blur" ? "glass-blur" : "background-dim"), String(safe));
  }
  function applyImage(image: CommandContract.BackgroundImage): void {
    update({
      background: {
        ...image, dataUrl: adapter.settings?.backgroundUrl?.(image.dataUrl) ?? image.dataUrl
      }
    }, {
      backgroundVersion: read().view.backgroundVersion + 1
    });
  }
  let backgroundRequest = 0;
  function resetSettingsBackground({
    clearStorage = true
  }
  = {
  }): void {
    backgroundRequest++;
    update({
      background: null
    }, {
      backgroundVersion: read().view.backgroundVersion + 1, notice: {
        text: "", kind: "success"
      }
    });
    if (clearStorage) adapter.settings?.removeItem(key("background-path"));
  }
  async function restoreSettingsBackground(): Promise<void> {
    const path = adapter.settings?.getItem(key("background-path"));
    if (!path) return;
    const request = ++backgroundRequest;
    notice("正在恢复背景…", "progress");
    try {
      const image = await adapter.invoke("load_background_image", { path });
      if (request !== backgroundRequest) return;
      applyImage(image);
      notice("");
    } catch (error) {
      if (request !== backgroundRequest) return;
      resetSettingsBackground();
      notice(`背景已回退为默认：${error}`);
    }
  }
  async function chooseBackground(switchToImage: () => void | Promise<void> = () => setTheme("image")): Promise<void> {
    const request = ++backgroundRequest;
    update({}, {
      chooseDisabled: true, notice: {
        text: "正在处理图片…", kind: "progress"
      }
    });
    try {
      const image = await adapter.invoke("choose_background_image");
      if (request !== backgroundRequest) return;
      if (!image) {
        notice("");
        return;
      }
      applyImage(image);
      adapter.settings?.setItem(key("background-path"), image.path);
      await switchToImage();
      if (request === backgroundRequest && read().view.notice?.kind === "progress") notice("背景已保存。", "success");
    } catch (error) {
      if (request === backgroundRequest) notice(`背景设置失败：${error}`);
    } finally {
      update({
      }, {
        chooseDisabled: false
      });
    }
  }
  async function refreshAvailability(): Promise<boolean> {
    let ytDlpAvailable = false;
    try {
      ytDlpAvailable = Boolean((await adapter.invoke("get_yt_dlp_availability"))?.available);
    } catch (error) {
      adapter.report("warn", "get_yt_dlp_availability failed:", error);
    }
    update({
      ytDlpAvailable
    }, {
      availabilityVersion: read().view.availabilityVersion + 1
    });
    return ytDlpAvailable;
  }
  const sourceLabel = (source: string) => source === "guest" ? "当前：游客直连" : "当前：自动（游客优先，yt-dlp 兜底）";
  function setAudioQuality(value: unknown, persist = true): void {
    const audioQuality: CommandContract.AudioQuality = value === "hires" || value === "dolby" || value === "192k" || value === "132k" || value === "64k" ? value : "highest";
    update({ audioQuality });
    if (persist) try {
      adapter.settings?.setItem(key("audio-quality"), audioQuality);
    } catch (error) {
      notice(`音质设置保存失败：${error}`);
    }
  }
  function setMeteredVideoAuto(meteredVideoAuto: boolean): void {
    update({ meteredVideoAuto });
    try { adapter.settings?.setItem(key("metered-video-auto"), String(meteredVideoAuto)); }
    catch (error) { notice("视频设置保存失败：" + error); }
  }
  function restoreMeteredVideoAuto(): void {
    try {
      if (adapter.settings?.getItem(key("metered-video-auto")) === "true") update({ meteredVideoAuto: true });
    } catch (error) { adapter.report("warn", "metered video setting read failed:", error); }
  }
  function setCloseAction(value: unknown): void {
    const closeAction = normalizeCloseAction(value);
    if (read().closeAction !== closeAction) update({ closeAction });
    try { adapter.settings?.setItem(key("close-action"), closeAction); }
    catch (error) { notice("关闭方式保存失败：" + error); }
  }
  function restoreCloseAction(defaultAction: "ask" | "tray"): void {
    try {
      const saved = normalizeCloseAction(adapter.settings?.getItem(key("close-action")));
      const closeAction = saved === "ask" ? defaultAction : saved;
      if (read().closeAction !== closeAction) update({ closeAction });
    } catch (error) { adapter.report("warn", "close action read failed:", error); }
  }
  function askClose(closeAsking: boolean): void {
    if (read().closeAsking !== closeAsking) update({ closeAsking });
  }
  function setLyricsPreference(name: LyricsPreference, value: boolean): void {
    const current = read().lyrics;
    if (current[name] !== value) update({ lyrics: { ...current, [name]: value } });
    try { adapter.settings?.setItem(key(LYRICS_PREFERENCE_KEYS[name]), String(value)); }
    catch (error) { notice(`歌词设置保存失败：${error}`); }
  }
  function restoreLyricsPreferences(): void {
    const current = read().lyrics;
    const next = { ...current };
    for (const name of Object.keys(LYRICS_PREFERENCE_DEFAULTS) as LyricsPreference[]) {
      let value: boolean = LYRICS_PREFERENCE_DEFAULTS[name];
      try { value = normalizeLyricsPreference(adapter.settings?.getItem(key(LYRICS_PREFERENCE_KEYS[name])), value); }
      catch (error) { adapter.report("warn", "lyrics preference read failed:", error); }
      next[name] = value;
    }
    if (next.vkeys !== current.vkeys || next.lrclib !== current.lrclib || next.netease !== current.netease || next.autoAi !== current.autoAi || next.autoAlign !== current.autoAlign) update({ lyrics: next });
  }
  function restoreAudioQuality(): void {
    let saved: string | null | undefined;
    try { saved = adapter.settings?.getItem(key("audio-quality")); }
    catch (error) { adapter.report("warn", "audio quality setting read failed:", error); }
    // 没选过时按自动，不写回存储。
    setAudioQuality(saved, false);
  }
  const sourceHint = () => "自动模式需在程序目录放置 yt-dlp.exe 后启用";
  async function restoreSource(): Promise<void> {
    try {
      await refreshAvailability();
      let source = await adapter.invoke("get_stream_source");
      let saved: string | null | undefined;
      try { saved = adapter.settings?.getItem(key("stream-source")); }
      catch (error) { adapter.report("warn", "stream source setting read failed:", error); }
      // 缺少 yt-dlp 时只临时改用游客，保存的「自动」保留。
      const wanted = saved === "auto" || saved === "guest" ? saved : source;
      const usable = wanted === "auto" && read().ytDlpAvailable ? "auto" : "guest";
      if (usable !== source) source = await adapter.invoke("set_stream_source", {
        source: usable
      });
      const value = source === "auto" && read().ytDlpAvailable ? "auto" : "guest";
      streamView({
        value, text: source === "auto" && read().ytDlpAvailable ? sourceLabel("auto") : read().ytDlpAvailable ? sourceLabel("guest") : sourceLabel("guest") + "；" + sourceHint()
      }, {
        streamSource: source
      });
    } catch (error) {
      streamView({
        text: `取流方案读取失败：${error}`
      });
    }
  }
  async function changeSource(source: string): Promise<void> {
    if (source === "auto" && !read().ytDlpAvailable) {
      streamView({
        value: "guest", text: sourceLabel("guest") + "；" + sourceHint()
      }, {
        streamSource: "guest"
      });
      return;
    }
    streamView({
      disabled: true, text: "正在切换取流方案…"
    });
    try {
      const value = await adapter.invoke("set_stream_source", {
        source
      });
      streamView({
        value, text: sourceLabel(value)
      }, {
        streamSource: value
      });
      try { adapter.settings?.setItem(key("stream-source"), value); }
      catch (error) { notice(`取流方式保存失败：${error}`); }
    } catch (error) {
      streamView({
        text: `取流方案切换失败：${error}`
      });
      await restoreSource();
    } finally {
      streamView({
        disabled: false
      });
    }
  }
  async function restoreCache(): Promise<void> {
    adapter.settings?.cancelCacheNotice();
    cacheView({
      disabled: true
    }, {
      audioCacheSettings: null
    });
    try {
      const audioCacheSettings = await adapter.invoke("get_audio_cache_settings");
      cacheView({
        settingsVersion: read().view.cache.settingsVersion + 1, status: {
          text: ""
        }
      }, {
        audioCacheSettings: {
          ...audioCacheSettings
        }
      });
    } catch (error) {
      cacheView({
        status: {
          text: `缓存设置读取失败：${error}`
        }
      });
    } finally {
      cacheView({
        disabled: !read().audioCacheSettings
      });
    }
  }
  let usageVersion = 0;
  async function refreshCacheUsage(): Promise<void> {
    const version = ++usageVersion;
    cacheView({
      usageText: "读取中…"
    });
    try {
      const { bytes, items } = await adapter.invoke("get_audio_cache_usage");
      if (version !== usageVersion) return;
      const size = bytes === 0 ? "0 MB" : bytes < 1048576 ? "不足 1 MB" : `${(bytes / 1048576).toFixed(1)} MB`;
      cacheView({
        usageText: `${size} · ${items} 首`
      });
    } catch (error) {
      if (version !== usageVersion) return;
      cacheView({
        usageText: `读取失败：${error}`
      });
    }
  }
  async function saveCache(enabled: boolean, maxBytes: number): Promise<void> {
    if (!read().audioCacheSettings) return;
    adapter.settings?.cancelCacheNotice();
    cacheView({
      disabled: true
    });
    try {
      const audioCacheSettings = await adapter.invoke("set_audio_cache_settings", {
        enabled, maxBytes
      });
      cacheView({
        settingsVersion: read().view.cache.settingsVersion + 1, status: {
          text: ""
        }
      }, {
        audioCacheSettings: {
          ...audioCacheSettings
        }
      });
      await refreshCacheUsage();
    } catch (error) {
      cacheView({
        settingsVersion: read().view.cache.settingsVersion + 1, status: {
          text: `缓存设置保存失败：${error}`
        }
      });
    } finally {
      cacheView({
        disabled: false
      });
    }
  }
  async function clearCache(): Promise<void> {
    adapter.settings?.cancelCacheNotice();
    cacheView({
      clearDisabled: true, status: {
        text: "正在清空缓存…"
      }
    });
    try {
      await adapter.invoke("clear_audio_cache");
      await refreshCacheUsage();
      cacheView({
        status: {
          text: "缓存已清空"
        }
      });
      adapter.settings?.scheduleCacheNotice(() => cacheView({
        status: {
          text: ""
        }
      }));
    } catch (error) {
      cacheView({
        status: {
          text: `清空缓存失败：${error}`
        }
      });
    } finally {
      cacheView({
        clearDisabled: false
      });
    }
  }
  function restoreCollection(order: unknown, limit: string | null): void {
    update({
      collection: normalizeShuffleCollectionPrefs(order, limit)
    }, {
      collectionVersion: read().view.collectionVersion + 1
    });
  }
  function saveCollection(name: "order" | "limit", value: string): void {
    const before = read().collection;
    update({
      collection: normalizeShuffleCollectionPrefs(name === "order" ? value : before.order, name === "limit" ? value : before.limit === 0 ? "all" : String(before.limit))
    });
    try {
      adapter.settings?.setItem(key("shuffle-collection-" + name), value);
    } catch (error) {
      notice(`随机播放设置保存失败：${error}`);
    }
  }
  function beginRecording(action: ShortcutAction): void {
    update({
      recordingShortcutAction: action
    }, {
      shortcuts: {
        action
      }, notice: {
        text: "", kind: "success"
      }
    });
  }
  function cancelRecording(): void {
    const action = read().recordingShortcutAction;
    if (action) update({
      recordingShortcutAction: null
    }, {
      shortcuts: {
        action
      }
    });
  }
  let shortcutSave = Promise.resolve();
  function saveShortcut(action: ShortcutAction, value: string | null): Promise<void> {
    // 命令整份写入，等上一笔完成再查冲突和组装绑定。
    shortcutSave = shortcutSave.then(() => persistShortcut(action, value));
    return shortcutSave;
  }
  async function persistShortcut(action: ShortcutAction, value: string | null): Promise<void> {
    const used = value && (Object.keys(SHORTCUT_TITLES) as ShortcutAction[]).find(other => other !== action && read().shortcutBindings[other]?.toLowerCase() === value.toLowerCase());
    if (used) return notice(`${value} 已经用在「${SHORTCUT_TITLES[used]}」上，换一个组合键，或者先清除那一个。`);
    const bindings = {
      ...read().shortcutBindings, [action]: value
    };
    try {
      await adapter.invoke("set_shortcuts", {
        bindings
      });
      update({
        shortcutBindings: bindings
      }, {
        shortcuts: {
          action
        }, notice: {
          text: "快捷键已保存。", kind: "success"
        }
      });
    } catch (error) {
      notice(String(error));
    }
  }
  async function loadShortcuts(): Promise<void> {
    try {
      const result = await adapter.invoke("get_shortcuts");
      update({
        shortcutBindings: {
          ...read().shortcutBindings, ...result.bindings
        }
      });
    } catch (error) {
      adapter.report("warn", "[shortcut] cannot load settings:", error);
    }
  }
  function configText(config: CommandContract.AiConfigView): string {
    const hint = config.keyHint;
    return config.hasKey ? `API Key 已配置${hint ? `（${hint}）` : ""}` : "API Key 未配置";
  }
  function publicAi(input: {
    apiFormat?: string;
    baseUrl?: string;
    model?: string;
    hasKey?: boolean
  }, keys: readonly string[] = []) {
    return {
      apiFormat: redactAiText(input.apiFormat ?? "openai-chat-completions", keys), baseUrl: redactAiText(input.baseUrl ?? "", keys), model: redactAiText(input.model ?? "", keys), ...(input.hasKey !== undefined ? {
        hasKey: input.hasKey
      } : {
      })
    };
  }
  let savedAiUrl = "";
  function needsNewKey(input: AiInput, prefix = ""): boolean {
    if (!read().ai.hasKey || input.apiKey.trim()) return false;
    try {
      if (new URL(aiBaseUrl(input.baseUrl)).hostname === new URL(aiBaseUrl(savedAiUrl)).hostname) return false;
    } catch {
      aiView({ text: prefix + "请检查接口地址并重新填写 API Key。" });
      return true;
    }
    aiView({ text: prefix + "接口地址的域名已更改，请重新填写 API Key。" });
    return true;
  }
  async function restoreAi(): Promise<void> {
    aiView({
      text: "正在读取 AI 配置…"
    }, {
      request: "loading"
    });
    try {
      const config = await adapter.invoke("get_ai_config");
      savedAiUrl = config.baseUrl;
      aiView({
        fieldsVersion: read().view.ai.fieldsVersion + 1, urlEdited: false, clearKeyVersion: read().view.ai.clearKeyVersion + 1, text: configText(config)
      }, {
        ...publicAi(config), request: "idle"
      });
    } catch (error) {
      aiView({
        text: `AI 配置读取失败：${error}`
      }, {
        request: "idle"
      });
    }
  }
  async function saveAi(input: AiInput, latest: () => AiInput = () => input, onSaved: () => void = () => {
  }): Promise<boolean | undefined> {
    if (needsNewKey(input)) return;
    const keys = [input.apiKey];
    aiView({
      saveDisabled: true, text: "正在验证并保存 AI 配置…"
    }, {
      ...publicAi(input, keys), request: "saving"
    });
    try {
      const result = await adapter.invoke("test_ai_connection", input);
      if (!result.ok) {
        aiView({
          text: "连接测试未通过，未保存：" + redactAiText(result.message, keys)
        });
        return;
      }
      const next = latest();
      const changed = "验证期间内容有改动，没有保存，请重新保存";
      if (needsNewKey(next, changed + "。")) return;
      if (next.apiFormat !== input.apiFormat || next.baseUrl !== input.baseUrl || next.model !== input.model || next.apiKey !== input.apiKey) {
        aiView({ text: changed });
        return;
      }
      const config = await adapter.invoke("set_ai_config", input);
      savedAiUrl = config.baseUrl;
      aiView({
        clearKeyVersion: read().view.ai.clearKeyVersion + 1, text: "连接正常，配置已保存。"
      }, {
        hasKey: config.hasKey
      });
      onSaved();
      return true;
    } catch (error) {
      aiView({
        text: "AI 配置保存失败：" + redactAiText(error, keys)
      });
    } finally {
      aiView({
        saveDisabled: false
      }, {
        request: "idle"
      });
    }
  }
  async function deleteAiKey(onDeleted: () => void): Promise<void> {
    aiView({ saveDisabled: true }, { request: "saving" });
    try {
      const config = await adapter.invoke("delete_ai_key");
      aiView({ clearKeyVersion: read().view.ai.clearKeyVersion + 1, text: "已删除 API Key。" }, { hasKey: config.hasKey });
      onDeleted();
    } catch (error) {
      aiView({ text: "删除 API Key 失败：" + error });
    } finally {
      aiView({ saveDisabled: false }, { request: "idle" });
    }
  }
  async function testAi(input: AiInput): Promise<void> {
    if (needsNewKey(input)) return;
    aiView({
      testDisabled: true, text: "正在测试 AI 连接…"
    }, {
      ...publicAi(input, [input.apiKey]), request: "testing"
    });
    try {
      const result = await adapter.invoke("test_ai_connection", input);
      aiView({
        text: result.ok ? "AI 连接正常。" : "AI 连接失败：" + redactAiText(result.message, [input.apiKey])
      });
    } catch (error) {
      aiView({
        text: "AI 连接测试失败：" + redactAiText(error, [input.apiKey])
      });
    } finally {
      aiView({
        testDisabled: false
      }, {
        request: "idle"
      });
    }
  }
  function setAiBaseUrl(baseUrl: string): void {
    aiView({ urlEdited: true }, { baseUrl });
  }
  function setAiProvider(value: string): void {
    const { urls } = AI_PROVIDERS.find(provider => provider.value === value) ?? OTHER_PROVIDER;
    const apiFormat = Object.keys(urls)[0] ?? read().ai.apiFormat;
    setAiFormat(apiFormat, urls[apiFormat] ?? "");
  }
  function setAiFormat(apiFormat: string, baseUrl?: string): void {
    const { ai, view } = read();
    if (!view.ai.urlEdited) baseUrl ??= aiProvider(ai).urls[apiFormat];
    if (baseUrl === undefined) return aiView({}, { apiFormat });
    aiView({ urlVersion: view.ai.urlVersion + 1, urlEdited: false }, { apiFormat, baseUrl });
  }
  function formatSyncStatus(config: Omit<CommandContract.SyncConfigView, "deviceId">): string {
    const timeLabel = formatLocalDateTime(config.lastSyncedAt);
    if (!config.configured) return config.lastResult === "error" && config.lastError ? `同步失败：${config.lastError}` : "尚未配置云同步";
    if (config.status === "syncing") return "同步中…";
    if (config.status === "dirty") return "有未同步的修改";
    if (config.lastResult === "error") return `上次同步：${timeLabel} · 失败：${config.lastError || "未知错误"}`;
    if (config.lastResult === "ok") return `上次同步：${timeLabel} · 成功`;
    return `已配置 · 上次同步：${timeLabel}`;
  }
  function publicSync(config: CommandContract.SyncConfigView) {
    return {
      url: config.url,
      remoteDir: config.configured ? config.remoteDir : config.remoteDir || DEFAULT_SYNC_DIRECTORY,
      username: config.username,
      hasPassword: config.hasPassword,
      configured: config.configured,
      lastSyncedAt: config.lastSyncedAt,
      lastResult: config.lastResult,
      lastError: config.lastError,
      autoSync: config.autoSync,
      checkIntervalMinutes: config.checkIntervalMinutes,
      status: config.status,
      hasPendingChanges: config.hasPendingChanges,
      nextCheckAt: config.nextCheckAt,
      exitSyncing: config.configured && read().sync.exitSyncing,
    };
  }
  let syncStatusVersion = 0;
  function applySyncStatus(config: CommandContract.SyncConfigView): void {
    syncStatusVersion++;
    syncView(read().sync.request === "idle" ? { statusText: formatSyncStatus(config) } : {}, publicSync(config));
  }
  function setExitSyncing(active: boolean): void {
    if (read().sync.exitSyncing !== active) syncView({}, { exitSyncing: active });
  }
  async function setSyncAutoSettings(autoSync: boolean, checkIntervalMinutes: CommandContract.SyncCheckInterval): Promise<void> {
    const before = read().sync;
    if (before.request !== "idle" || (before.autoSync === autoSync && before.checkIntervalMinutes === checkIntervalMinutes)) return;
    if (!before.configured) {
      syncView({}, { autoSync, checkIntervalMinutes });
      return;
    }
    syncView({ statusText: "正在保存自动同步设置…" }, { autoSync, checkIntervalMinutes, request: "saving" });
    try {
      const config = await adapter.invoke("set_sync_auto_settings", { autoSync, checkIntervalMinutes });
      syncView({ statusText: formatSyncStatus(config) }, { ...publicSync(config), request: "idle" });
    } catch (error) {
      syncView({ statusText: `自动同步设置保存失败：${error}` }, {
        autoSync: before.autoSync, checkIntervalMinutes: before.checkIntervalMinutes, request: "idle",
      });
    }
  }
  async function restoreSync(): Promise<void> {
    if (read().sync.request !== "idle") return;
    const version = syncStatusVersion;
    syncView({ statusText: "正在读取云同步配置…" }, { request: "loading" });
    try {
      const config = await adapter.invoke("get_sync_config");
      const current = version === syncStatusVersion ? publicSync(config) : read().sync;
      syncView({
        fieldsVersion: read().view.sync.fieldsVersion + 1,
        clearPasswordVersion: read().view.sync.clearPasswordVersion + 1,
        statusText: formatSyncStatus(current),
      }, { ...current, request: "idle" });
    } catch (error) {
      syncView({ statusText: version === syncStatusVersion ? `云同步配置读取失败：${error}` : formatSyncStatus(read().sync) }, { request: "idle" });
    }
  }
  async function saveSync(input: SyncInput): Promise<boolean> {
    const secrets = [input.password];
    const { autoSync, checkIntervalMinutes } = read().sync;
    syncView({ statusText: "正在保存云同步配置…" }, {
      url: redactAiText(input.url, secrets),
      remoteDir: redactAiText(input.remoteDir, secrets),
      username: redactAiText(input.username, secrets),
      request: "saving",
    });
    try {
      const config = await adapter.invoke("save_sync_config", {
        url: input.url,
        remoteDir: input.remoteDir,
        username: input.username,
        password: input.password || null,
        autoSync,
        checkIntervalMinutes,
      });
      syncView({
        fieldsVersion: read().view.sync.fieldsVersion + 1,
        clearPasswordVersion: read().view.sync.clearPasswordVersion + 1,
        statusText: "云同步配置已保存。" + (config.lastSyncedAt ? `（上次同步：${formatLocalDateTime(config.lastSyncedAt)}）` : ""),
      }, { ...publicSync(config), request: "idle" });
      return true;
    } catch (error) {
      syncView({ statusText: "保存失败：" + redactAiText(error, secrets) }, { request: "idle" });
      return false;
    }
  }
  async function testSync(input: SyncInput): Promise<void> {
    const secrets = [input.password];
    syncView({ statusText: "正在测试 WebDAV 连接…" }, { request: "testing" });
    try {
      const result = await adapter.invoke("test_sync_connection", {
        url: input.url,
        remoteDir: input.remoteDir,
        username: input.username,
        password: input.password || null,
      });
      syncView({
        statusText: (result.ok ? "连接成功：" : "连接失败：") + redactAiText(result.message, secrets),
      }, { request: "idle" });
    } catch (error) {
      syncView({ statusText: "连接测试失败：" + redactAiText(error, secrets) }, { request: "idle" });
    }
  }
  async function syncNow(onSynced: () => void = () => {}): Promise<boolean> {
    const { configured, request, status } = read().sync;
    if (!configured || request !== "idle" || status === "syncing") return false;
    syncView({ statusText: "正在同步资料库…" }, { request: "syncing" });
    try {
      const report = await adapter.invoke("sync_now");
      let config: CommandContract.SyncConfigView | null = null;
      try { config = await adapter.invoke("get_sync_config"); } catch {}
      const syncedAt = config?.lastSyncedAt ?? report.lastSyncedAt;
      syncView({
        statusText: `同步成功（${formatLocalDateTime(syncedAt)}）：收藏 ${report.favorites} · 歌单 ${report.playlists} · 记录 ${report.history}`,
      }, {
        ...(config ? publicSync(config) : { lastSyncedAt: syncedAt, lastResult: "ok" as const, lastError: "", status: "synced" as const }),
        request: "idle",
      });
      onSynced();
      return true;
    } catch (error) {
      let config: CommandContract.SyncConfigView | null = null;
      try { config = await adapter.invoke("get_sync_config"); } catch {}
      syncView({
        statusText: `同步失败：${error}`,
      }, {
        ...(config ? publicSync(config) : { lastResult: "error" as const, lastError: String(error), status: "error" as const }),
        request: "idle",
      });
      return false;
    }
  }
  async function clearSyncCredentials(): Promise<void> {
    syncView({ statusText: "正在清除 WebDAV 凭据…" }, { request: "clearing" });
    try {
      const config = await adapter.invoke("clear_sync_credentials");
      syncView({
        fieldsVersion: read().view.sync.fieldsVersion + 1,
        clearPasswordVersion: read().view.sync.clearPasswordVersion + 1,
        statusText: "已清除 WebDAV 凭据与配置，本地资料库数据保留不变。",
      }, { ...publicSync(config), request: "idle" });
    } catch (error) {
      syncView({ statusText: `清除凭据失败：${error}` }, { request: "idle" });
    }
  }
  function navigate(currentView: string): void {
    const before = read();
    const closingSettings = currentView !== "settings" && before.session.panelOpen;
    update({
      session: {
        ...before.session,
        currentView,
        navigationVersion: before.session.navigationVersion + 1,
        ...(closingSettings ? { panelOpen: false, panelVersion: before.session.panelVersion + 1, mobileDetailOpen: false } : {}),
      }
    });
  }
  function panel(open: boolean): void {
    const before = read();
    update({
      session: {
        ...before.session,
        panelOpen: open,
        panelVersion: before.session.panelVersion + 1,
        ...(!open ? { mobileDetailOpen: false } : {}),
      }
    });
  }
  function selectCategory(category: SettingsCategory, mobileDetail?: boolean): void {
    const before = read().session;
    const nextDetail = mobileDetail ?? before.mobileDetailOpen;
    if (before.activeCategory === category && before.mobileDetailOpen === nextDetail) return;
    update({
      session: {
        ...before,
        activeCategory: category,
        mobileDetailOpen: nextDetail,
      }
    });
  }
  function setMobileDetailOpen(open: boolean): void {
    const before = read().session;
    if (before.mobileDetailOpen === open) return;
    update({
      session: {
        ...before,
        mobileDetailOpen: open,
      }
    });
  }
  function openCategory(category?: SettingsCategory, mobileDetail?: boolean): void {
    const before = read().session;
    const nextCategory = category ?? before.activeCategory;
    const nextDetail = mobileDetail ?? (category !== undefined);
    update({
      session: {
        ...before,
        panelOpen: true,
        panelVersion: before.panelVersion + 1,
        activeCategory: nextCategory,
        mobileDetailOpen: nextDetail,
      }
    });
  }
  function setDataBusy(kind: "backupExport" | "backupImport" | "history", busy: boolean): void { update({controls:{...read().controls,dataBusy:{...read().controls.dataBusy,[kind]:busy}}}); }
  return {
    setMeteredVideoAuto, restoreMeteredVideoAuto,
    setDataBusy, setTheme, setAccent, setSlider, applyImage, resetBackground: resetSettingsBackground, restoreBackground: restoreSettingsBackground, chooseBackground, refreshAvailability, restoreSource, changeSource, setAudioQuality, restoreAudioQuality, restoreCache, refreshCacheUsage, saveCache, clearCache, restoreCollection, saveCollection, setLyricsPreference, restoreLyricsPreferences, beginRecording, cancelRecording, saveShortcut, loadShortcuts, restoreAi, saveAi, deleteAiKey, testAi, setAiFormat, setAiProvider, setAiBaseUrl, restoreSync, saveSync, testSync, syncNow, clearSyncCredentials, applySyncStatus, setSyncAutoSettings, setExitSyncing, setCloseAction, restoreCloseAction, askClose, navigate, panel, selectCategory, setMobileDetailOpen, openCategory, setNotice: notice
  };
}
export { ACCENT_COLORS, SHORTCUT_TITLES, SETTINGS_CATEGORIES, accentChannels, accentValues, createSettingsActions, initialSettingsState, normalizeSettingsAccent };
export { AI_FORMATS, AI_PROVIDERS, aiEndpoint, aiProvider };
export type { AiInput, CloseAction, LyricsPreference, SettingsCategory, SettingsCommand, SettingsPlatform, SettingsSnapshot, SyncInput };

let imageForegroundPort: ((state: Pick<SettingsSnapshot, "theme" | "backgroundDim" | "background">, publish: () => void) => void) | undefined;
function installImageForegroundPort(port: NonNullable<typeof imageForegroundPort>): void { imageForegroundPort = port; }
function normalizeBackgroundDim(value: unknown): number { return normalizeSettingsNumber(value, 0, 95, 90); }
function projectImageForeground(state: SettingsSnapshot, publish: () => void): void {
  if (imageForegroundPort) imageForegroundPort(state, publish);
  else publish();
}
export { installImageForegroundPort, projectImageForeground };
