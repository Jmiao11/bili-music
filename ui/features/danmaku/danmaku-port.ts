import type { DanmakuSnapshot } from "./danmaku-state.ts";

type DanmakuCallbacks = {
  toggle(): void;
  menu(open: boolean): void;
  set(patch: Partial<Pick<DanmakuSnapshot, "hideLyrics" | "page" | "video">>): void;
};

// 根组件先于控制器挂载；转交一层，组件拿到的回调始终不变。
const danmakuHandlers: Partial<DanmakuCallbacks> = {};
const danmakuCallbacks = Object.freeze<DanmakuCallbacks>({
  toggle: () => danmakuHandlers.toggle?.(), menu: open => danmakuHandlers.menu?.(open), set: patch => danmakuHandlers.set?.(patch),
});
function installDanmakuCallbacks(callbacks: DanmakuCallbacks): void { Object.assign(danmakuHandlers, callbacks); }

export { danmakuCallbacks, installDanmakuCallbacks };
export type { DanmakuCallbacks };
