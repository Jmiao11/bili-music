import type { VideoSyncPorts } from "./video-sync.ts";

type VideoCallbacks = {
  toggle(): void;
  retry(): void;
  menu(open: boolean): void;
  choose(quality: number): void;
  full(full: boolean): void;
  captions(): void;
  /** 声音的时间和状态，只读。 */
  audio: VideoSyncPorts["audio"];
  shown(shown: boolean): void;
  healthy(): void;
  failed(code: number): void;
};

// 根组件先于控制器挂载；转交一层，组件拿到的回调始终不变。
const handlers: Partial<VideoCallbacks> = {};
const videoCallbacks = Object.freeze<VideoCallbacks>({
  toggle: () => handlers.toggle?.(), retry: () => handlers.retry?.(), menu: open => handlers.menu?.(open),
  choose: quality => handlers.choose?.(quality), full: full => handlers.full?.(full), captions: () => handlers.captions?.(),
  audio: () => handlers.audio?.() ?? { currentTime: 0, paused: true, ended: false, playbackRate: 1 },
  shown: shown => handlers.shown?.(shown), healthy: () => handlers.healthy?.(), failed: code => handlers.failed?.(code),
});
function installVideoCallbacks(callbacks: VideoCallbacks): void { Object.assign(handlers, callbacks); }

export { installVideoCallbacks, videoCallbacks };
export type { VideoCallbacks };
