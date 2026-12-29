declare module "*.svg?raw" { const svg: string; export default svg; }

declare const __APP_VERSION__: string | undefined;

interface PlaybackDiagEntry {
  timestamp: string;
  category: string;
  message: string;
  paused: boolean;
  currentTime: number;
  readyState: number;
  networkState: number;
  currentSrcTail: string;
}

// main.js:226-250; dispatched at main.js:332.
interface CurrentTrackDetail {
  bvid: string;
  title: string;
  uploader: string;
  thumbnailUrl: string;
  durationSeconds: number;
  hasCurrent: boolean;
}

interface Window {
  // main.js:173-190; appearance.js:448, mini-player-host.js:97.
  __playbackDiagLog: PlaybackDiagEntry[];
  recordPlaybackDiag(category: string, message: string): void;
  /** 安卓由系统桥接更新进度，没有 desktopShell。 */
  updateProgress?(id: number, received: number, total: number): void;
  /** 安卓在首页首帧画好、开屏撤下后回调，启动超时时标记可能先于网页初始化。 */
  splashFinished?: boolean;
  onSplashFinished?(): void;
  /** ui/app/desktop-shell.ts 写入，Rust 用 eval 调用；安卓没有。 */
  desktopShell?: {
    refreshHidden(): void;
    closeRequested(): void;
    prepareExit(id: number): void;
    openMini(): void;
    openSettings(category?: "shortcuts"): void;
    updateProgress(id: number, received: number, total: number | null): void;
  };
}

interface WindowEventMap {
  "bili-pause": Event;
  "bili-resume": Event;
  "bilibili-music-trackchange": CustomEvent<CurrentTrackDetail>;
  // main.js:1164 -> lyrics.js:607, main.js:1624.
  "bili-track-changed": CustomEvent<{ bvid: string; cid: number }>;
  // appearance.js:811 -> main.js:1900.
  "bilibili-music-viewchange": CustomEvent<{ view: string }>;
  // library-ui.js:439,447 -> mini-player-host.js:171.
  "bilibili-music-favorite-change": CustomEvent<
    { bvid: string; title: string } & ({ favorited: boolean } | { failed: true })
  >;
  // These are Event, not CustomEvent: main.js:345,367,1733; appearance.js:1049.
  "bilibili-music-notice-change": Event;
  "bilibili-music-audio-cache-updated": Event;
  "ai-config-updated": Event;
}
