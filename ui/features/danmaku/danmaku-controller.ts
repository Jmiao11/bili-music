import { invoke } from "../../platform/runtime-api.ts";
import { readApplicationStore, type ApplicationSnapshot } from "../../store/application-store.ts";
import { activeQueueTrack } from "../playback/playback-queue-state.ts";
import { heard } from "../video/video-controller.ts";
import { installDanmakuCallbacks } from "./danmaku-port.ts";
import { danmakuPrefs, parseDanmakuPrefs, type DanmakuSnapshot } from "./danmaku-state.ts";

const PREFS_KEY = "bilibili-music.danmaku";
/** 内存里最多留这么多条，超过就忘掉最早的分 P，约几十 MB。 */
const MAX_KEPT_ITEMS = 150_000;

const update = (patch: Partial<DanmakuSnapshot>) => readApplicationStore().actions.danmaku.update(patch);
/** 每个分 P 只取一次。null 是取过但没有结果，这次打开期间不再取。 */
const fetched = new Map<number, DanmakuSnapshot["items"] | null>();
let danmakuCid = 0, danmakuBlocked = false, requestVersion = 0;
let requestTimer: number | null = null;

function currentCid({ playbackQueue, playbackSession }: ApplicationSnapshot): number {
  return activeQueueTrack(playbackQueue) ? playbackSession.currentPages[playbackQueue.currentPageIndex]?.cid ?? 0 : 0;
}

function keep(cid: number, items: DanmakuSnapshot["items"] | null): void {
  fetched.set(cid, items);
  let total = 0;
  for (const list of fetched.values()) total += list?.length ?? 0;
  for (const [old, list] of fetched) {
    if (total <= MAX_KEPT_ITEMS || old === cid) break;
    fetched.delete(old);
    total -= list?.length ?? 0;
  }
}

async function load(cid: number): Promise<void> {
  const version = ++requestVersion;
  requestTimer = window.setTimeout(() => {
    requestVersion++;
    requestTimer = null;
    keep(cid, null);
    reconcile();
  }, 30_000);
  try {
    const items = await invoke("get_danmaku", { cid });
    if (version === requestVersion) keep(cid, items);
  } catch (error) {
    if (version !== requestVersion) return;
    // 取不到就安静地不显示。遇到风控这次打开期间都不再请求，关掉再打开才会再试。
    keep(cid, null);
    if (/HTTP 412|restricted response|v_voucher|code -(?:412|352)\b/.test(String(error))) danmakuBlocked = true;
  } finally {
    if (version === requestVersion) {
      window.clearTimeout(requestTimer);
      requestTimer = null;
      reconcile();
    }
  }
}

/** 状态变化后核对：换了歌马上清空，打开着播放页而且声音出来了才取。取回来时已经切歌的只留在内存里。 */
function reconcile(): void {
  const state = readApplicationStore().getState(), { danmaku, video, playbackDisplay } = state, cid = currentCid(state);
  if (cid !== danmakuCid || !danmaku.enabled) {
    danmakuCid = cid;
    if (danmaku.items.length) update({ items: [] });
  }
  if (danmaku.menu && !playbackDisplay.presentation.immersiveOpen) update({ menu: false });
  if (!danmaku.enabled || !cid || !playbackDisplay.presentation.immersiveOpen || !video.windowShown || !heard(state)) return;
  const known = fetched.get(cid);
  if (known) update({ items: known });
  else if (known === undefined && video.online && requestTimer === null && !danmakuBlocked) void load(cid);
}

function save(): void {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(danmakuPrefs(readApplicationStore().getState().danmaku))); } catch { /* 存不下时这次运行里仍然有效。 */ }
}

function initializeDanmaku(): void {
  installDanmakuCallbacks({
    toggle() {
      const { danmaku: { enabled, menu }, stage } = readApplicationStore().getState();
      if (!enabled) {
        danmakuBlocked = false;
        for (const [cid, items] of fetched) if (!items) fetched.delete(cid);
      } else if (requestTimer !== null) {
        requestVersion++;
        window.clearTimeout(requestTimer);
        requestTimer = null;
      }
      // 全屏时开关在菜单里，关了还能马上再打开。
      update({ enabled: !enabled, menu: menu && stage.tier === "full" });
      save();
    },
    menu: menu => update({ menu }),
    set(patch) { update(patch); save(); },
  });
  let saved: string | null = null;
  try { saved = localStorage.getItem(PREFS_KEY); } catch { /* 读不到就用默认值。 */ }
  if (saved) update(parseDanmakuPrefs(saved));
  // 切歌时队列、分 P 和请求版本分几次提交，等这一轮都到位再核对。
  let scheduled = false;
  readApplicationStore().subscribe(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; reconcile(); });
  });
}

export { initializeDanmaku };
