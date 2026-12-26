// Rust: taskbar.rs::clicked_action; shortcut_config.rs::ShortcutBindings::entries.
// JS: mini-player-host.js::miniPlayerState; mini.js::bindControls.
type MiniPlayerProgress = { seq: number } | {
  seq: number;
  positionSeconds: number;
  durationSeconds: number;
  advancing: boolean;
  playbackRate: number;
  sentAtMs: number;
};

type DynamicArtwork = Readonly<{ dataUrl: string; opacity: number }>;

interface MiniPlayerStatePayload {
  progress: MiniPlayerProgress;
  imageScheme?: "light" | "dark";
  title: string;
  uploader: string;
  thumbnailUrl: string;
  status: string;
  hasCurrent: boolean;
  canPrevious: boolean;
  canNext: boolean;
  isPlaying: boolean;
  isFavorited: boolean;
  favoriteBvid?: string;
  theme: string;
  backgroundPath?: string | null;
  backgroundDim?: number;
  backgroundVersion?: number;
  backgroundVersion?: number;
  dynamicColors?: readonly string[];
  dynamicArtwork?: DynamicArtwork;
  accent: { r: number; g: number; b: number };
  notice: string;
}

interface TauriAppEventMap {
  /** 安卓播放服务的轻量状态；队列另外用 playback_snapshot 取。 */
  "playback-remote": CommandContract.RemotePlaybackState;
  "taskbar-media-control": "previous" | "play_pause" | "next";
  "global-shortcut": "previous" | "play_pause" | "next" | "volume_up" | "volume_down";
  "sync-status-changed": CommandContract.SyncStatusEvent;
  "sync-exit-notice": CommandContract.SyncExitNotice;
  "mini-player-state": MiniPlayerStatePayload;
  "mini-player-command": { action: "previous" | "toggle_play" | "next" } | { action: "toggle_favorite"; bvid: string };
  /** 整首歌词，小窗按自己的进度样本推算当前句；没有可用的歌词时为 null。 */
  "mini-player-lyrics": { lines: readonly { time: number; text: string }[]; timeScale: number; offsetMs: number; ai: boolean } | null;
  /** 小窗里的歌词开关变了。 */
  "mini-player-lyrics-enabled": boolean;
  /** 只有 macOS 发：指针进出小窗，窗口不在最前面时也有。 */
  "mini-player-hover": boolean;
  // The event plugin receives Option<JsonValue> and emits None as JSON null.
  "mini-player-ready": null;
}

// Third-party names must be added explicitly by declaration merging. Framework
// names have their own namespace; neither fallback accepts an app event name.
interface TauriExternalEventMap {}
type TauriExternalEventName = `tauri://${string}` | `plugin:${string}` | keyof TauriExternalEventMap;
type TauriAppEventArguments<K extends keyof TauriAppEventMap> = TauriAppEventMap[K] extends null
  ? [payload?: null]
  : [payload: TauriAppEventMap[K]];

interface TauriEventApi {
  listen<K extends keyof TauriAppEventMap>(event: K, handler: (event: TauriEvent<TauriAppEventMap[K]>) => void): Promise<() => void>;
  listen<T = unknown>(event: TauriExternalEventName, handler: (event: TauriEvent<T>) => void, options?: { target: { kind: "Window"; label: string } }): Promise<() => void>;
  emit<K extends keyof TauriAppEventMap>(event: K, ...payload: TauriAppEventArguments<K>): Promise<void>;
  emit(event: TauriExternalEventName, payload?: unknown): Promise<void>;
  emitTo<K extends keyof TauriAppEventMap>(target: string, event: K, ...payload: TauriAppEventArguments<K>): Promise<void>;
  emitTo(target: string, event: TauriExternalEventName, payload?: unknown): Promise<void>;
}
