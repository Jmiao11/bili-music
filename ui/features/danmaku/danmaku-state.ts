import type { DeepReadonly } from "../../store/state-store.ts";

const densities = ["low", "mid", "high"] as const;
const opacities = [40, 60, 80, 100] as const;
const sizes = ["small", "normal", "large"] as const;
const areas = ["quarter", "half", "full"] as const;
type DanmakuDensity = typeof densities[number];
/** 歌词页和视频各记各的。 */
type DanmakuPrefs = {
  enabled: boolean;
  /** 不显示和歌词相同的弹幕。 */
  hideLyrics: boolean;
  page: { density: DanmakuDensity };
  video: { opacity: typeof opacities[number]; size: typeof sizes[number]; area: typeof areas[number]; density: DanmakuDensity };
};
type DanmakuState = DanmakuPrefs & {
  /** 当前分 P 的全部弹幕，按时间排好。没有、取不到或关着时是空的。 */
  items: CommandContract.Danmaku[];
  menu: boolean;
};
type DanmakuSnapshot = DeepReadonly<DanmakuState>;

function defaultPrefs(): DanmakuPrefs {
  return { enabled: false, hideLyrics: true, page: { density: "mid" }, video: { opacity: 80, size: "normal", area: "half", density: "mid" } };
}
/** 存过的选择逐项校验，坏的那一项用默认值。 */
function parseDanmakuPrefs(raw: string | null): DanmakuPrefs {
  const prefs = defaultPrefs();
  let saved: { [K in keyof DanmakuPrefs]?: unknown } = {};
  try { saved = JSON.parse(raw ?? "{}") ?? {}; } catch { return prefs; }
  const field = (group: unknown, key: string): unknown => group && typeof group === "object" ? Reflect.get(group, key) : undefined;
  const pick = <T>(options: readonly T[], value: unknown, fallback: T): T => options.find(option => option === value) ?? fallback;
  return {
    enabled: saved.enabled === true,
    hideLyrics: saved.hideLyrics !== false,
    page: { density: pick(densities, field(saved.page, "density"), prefs.page.density) },
    video: {
      opacity: pick(opacities, field(saved.video, "opacity"), prefs.video.opacity),
      size: pick(sizes, field(saved.video, "size"), prefs.video.size),
      area: pick(areas, field(saved.video, "area"), prefs.video.area),
      density: pick(densities, field(saved.video, "density"), prefs.video.density),
    },
  };
}
function danmakuPrefs({ enabled, hideLyrics, page, video }: DanmakuSnapshot): DeepReadonly<DanmakuPrefs> { return { enabled, hideLyrics, page, video }; }

function initialDanmakuState(): DanmakuState { return { ...defaultPrefs(), items: [], menu: false }; }
function createDanmakuActions(read: () => DanmakuSnapshot, commit: (state: DanmakuSnapshot) => void) {
  return {
    /** 没有变化时不提交。 */
    update(patch: Partial<DanmakuSnapshot>): void {
      const state = read(), next = { ...state, ...patch };
      if ((Object.keys(patch) as (keyof DanmakuSnapshot)[]).some(key => next[key] !== state[key])) commit(next);
    },
  };
}

export { areas, createDanmakuActions, danmakuPrefs, densities, initialDanmakuState, opacities, parseDanmakuPrefs, sizes };
export type { DanmakuDensity, DanmakuPrefs, DanmakuSnapshot };
