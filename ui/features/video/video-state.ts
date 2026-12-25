import type { DeepReadonly } from "../../store/state-store.ts";

type VideoState = {
  /** 用户打开了视频；切歌后保持，重启后回到关闭。 */
  enabled: boolean;
  /** 没有网络时不加载，按钮说明原因。 */
  online: boolean;
  /** 窗口最小化、隐藏或切到迷你窗时为 false。 */
  windowShown: boolean;
  /** 选的清晰度，0 是自动。 */
  preference: number;
  /** 当前这首歌的画面地址；没有时只看得到封面。 */
  source: CommandContract.VideoResponse | null;
  /** loading 时画面还没对上声音，露出封面；shown 才盖住封面。 */
  status: "idle" | "loading" | "shown" | "failed";
  error: string;
  menu: boolean;
  full: boolean;
  /** 全屏时底部显示当前这句歌词。 */
  captions: boolean;
};
type VideoSnapshot = DeepReadonly<VideoState>;

function initialVideoState(): VideoState {
  return { enabled: false, online: true, windowShown: true, preference: 0, source: null, status: "idle", error: "", menu: false, full: false, captions: true };
}

function createVideoActions(read: () => VideoSnapshot, commit: (state: VideoSnapshot) => void) {
  return {
    /** 没有变化时不提交，控制器可以放心在订阅里调用。 */
    update(patch: Partial<VideoSnapshot>): void {
      const state = read(), next = { ...state, ...patch };
      if ((Object.keys(patch) as (keyof VideoSnapshot)[]).some(key => next[key] !== state[key])) commit(next);
    },
  };
}

/** 按钮上的字：选了自动就写实际拿到的那一档。 */
function videoQualityLabel({ source }: VideoSnapshot): string {
  return source?.qualities.find(option => option.id === source.qualityId)?.label ?? "清晰度";
}

export { createVideoActions, initialVideoState, videoQualityLabel };
export type { VideoSnapshot };
