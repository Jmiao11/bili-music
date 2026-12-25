import { createMediaAdapter } from "../../platform/media-adapter.ts";
import { audio } from "../../platform/main-window-refs.ts";
import { invoke } from "../../platform/runtime-api.ts";
import { isAndroid } from "../../platform/viewport.ts";
import { readApplicationStore, type ApplicationSnapshot } from "../../store/application-store.ts";
import { showPlaybackNotice } from "../playback/playback-notice.ts";
import { installVideoCallbacks, type VideoCallbacks } from "./video-port.ts";
import { activeQueueTrack } from "../playback/playback-queue-state.ts";

/** 代理地址一小时后失效，留出余量提前重取。 */
const SOURCE_LIFETIME_MS = 50 * 60_000;
/** 画面自己出错时最多自动重取一次；稳定播放后重新计数。取地址失败（包括风控）不自动重试。 */
const MAX_RECOVERIES = 1;

const media = createMediaAdapter(audio);
const video = () => readApplicationStore().getState().video;
const update = (patch: Parameters<ReturnType<typeof readApplicationStore>["actions"]["video"]["update"]>[0]) => readApplicationStore().actions.video.update(patch);

/** 正在处理的歌、分 P 和账号；任何一样变了，旧结果一律丢弃。 */
let videoKey = "", videoRequest = 0, videoFetchedAt = 0, videoRecoveries = 0, windowWatched = false;

function trackKey({ playbackQueue, account }: ApplicationSnapshot): string {
  const track = activeQueueTrack(playbackQueue);
  return track ? `${track.bvid}:${playbackQueue.currentPageIndex}:${account.generation}` : "";
}

/** 这首歌的声音已经真正播出来过。 */
function heard({ playbackSession, playbackRequest }: ApplicationSnapshot): boolean {
  const { activeAudioVersion, requestVersion } = playbackRequest;
  return activeAudioVersion >= 0 && activeAudioVersion === requestVersion && playbackSession.playingAudioVersion === activeAudioVersion;
}

/** 作废进行中的请求，通知后端放掉地址。没有给失败原因时回到 idle，条件满足就会重新取。 */
function drop(error = ""): void {
  if (video().source || video().status === "loading") void invoke("release_video").catch(() => {});
  videoRequest += 1;
  update({ source: null, status: error ? "failed" : "idle", error, menu: false });
}

let decodable: ("avc" | "hevc" | "av1")[] | null = null;
function codecs(): ("avc" | "hevc" | "av1")[] {
  if (decodable) return decodable;
  const probe = document.createElement("video");
  const plays = (codec: string) => Boolean(probe.canPlayType?.(`video/mp4; codecs="${codec}"`));
  decodable = ["avc"];
  if (plays("hev1.1.6.L150.90")) decodable.push("hevc");
  if (plays("av01.0.08M.08")) decodable.push("av1");
  return decodable;
}

function failureText(error: unknown): string {
  const message = String(error);
  if (/HTTP 412|restricted response|v_voucher|code -(?:412|352)\b/.test(message)) return "B 站暂时限制了访问";
  if (/request failed|failed to (?:request|read|fetch)|timed out/.test(message)) return "网络连接失败";
  return "画面加载失败";
}

async function load(state: ApplicationSnapshot): Promise<void> {
  const track = activeQueueTrack(state.playbackQueue);
  if (!track) return;
  const { currentPages } = state.playbackSession, mine = ++videoRequest;
  update({ source: null, status: "loading", error: "" });
  try {
    const source = await invoke("prepare_video", {
      bvId: track.bvid, cid: currentPages[state.playbackQueue.currentPageIndex]?.cid ?? null, quality: video().preference, codecs: codecs(),
    });
    if (mine !== videoRequest) return;
    videoFetchedAt = Date.now();
    update({ source });
  } catch (error) {
    if (mine === videoRequest) update({ status: "failed", error: failureText(error) });
  }
}

/** 每次状态变化后核对：该放的放，该取的取。 */
function reconcile(): void {
  const store = readApplicationStore();
  let state = store.getState();
  const { immersiveOpen } = state.playbackDisplay.presentation, key = trackKey(state);
  if (state.video.enabled || immersiveOpen) watchWindow();
  if (key !== videoKey || !state.video.enabled) {
    if (key !== videoKey) videoRecoveries = 0;
    videoKey = key;
    drop();
  }
  if (!immersiveOpen && state.video.full) setFull(false);
  state = store.getState();
  const { enabled, online, windowShown, source, status } = state.video;
  if (!enabled || !online || !windowShown || !immersiveOpen || !heard(state)) return;
  if (source ? status !== "failed" && Date.now() - videoFetchedAt > SOURCE_LIFETIME_MS && status !== "shown" : status === "idle") void load(state);
}

/** 第一次打开播放页才装，不进启动监听。Windows 最小化后 document.hidden 不变，要看 data-window-hidden。 */
function watchWindow(): void {
  if (windowWatched) return;
  windowWatched = true;
  const root = document.documentElement;
  const check = () => {
    const windowShown = !document.hidden && root.dataset.windowHidden !== "true", online = navigator.onLine;
    update({ windowShown, online });
    if (!online && video().status === "failed") drop();
  };
  new MutationObserver(check).observe(root, { attributes: true, attributeFilter: ["data-window-hidden"] });
  document.addEventListener("visibilitychange", check);
  window.addEventListener("online", check);
  window.addEventListener("offline", check);
  check();
}

let leaveSystemFull: (() => void) | null = null;
/** 电脑上连同窗口一起全屏；手机只把页面铺满，方向跟着系统。 */
function setFull(full: boolean): void {
  if (video().full === full) return;
  update({ full, menu: false });
  if (isAndroid()) return;
  const host = window.__TAURI__?.window?.getCurrentWindow?.();
  if (!host?.setFullscreen) return;
  leaveSystemFull?.();
  void host.setFullscreen(full).catch(error => { console.warn("window fullscreen failed:", error); });
  if (!full) return;
  // 用系统的方式退出全屏（例如 macOS 的绿色按钮）时，页面跟着退出。
  let entered = false;
  const resized = async () => {
    const now = await host.isFullscreen().catch(() => entered);
    if (now) entered = true;
    else if (entered && video().full) setFull(false);
  };
  window.addEventListener("resize", resized);
  leaveSystemFull = () => { window.removeEventListener("resize", resized); leaveSystemFull = null; };
}

const callbacks: VideoCallbacks = {
  toggle(): void {
    const { enabled, online } = video();
    if (!enabled && !online) { showPlaybackNotice("没有网络，看不了视频", { kind: "info" }); return; }
    if (enabled) setFull(false);
    update({ enabled: !enabled });
  },
  retry(): void { videoRecoveries = 0; drop(); },
  menu(menu: boolean): void { update({ menu }); },
  choose(preference: number): void {
    const changed = preference !== video().preference;
    update({ preference, menu: false });
    if (changed) drop();
  },
  full: setFull,
  captions(): void { update({ captions: !video().captions }); },
  audio: () => media.getObservation(),
  shown(shown: boolean): void { if (video().source) update({ status: shown ? "shown" : "loading" }); },
  healthy(): void { videoRecoveries = 0; },
  failed(code: number): void {
    // 3 是解码失败，换回 H.264。
    if (code === 3) decodable = ["avc"];
    if (!navigator.onLine) { drop(); return; }
    if (videoRecoveries < MAX_RECOVERIES) { videoRecoveries += 1; drop(); return; }
    drop("画面加载失败");
  },
};

function initializeVideo(): void {
  installVideoCallbacks(callbacks);
  videoKey = trackKey(readApplicationStore().getState());
  // 切歌时队列、请求版本分几次提交，等这一轮都到位再核对，不会把上一首的「已出声」算到新歌头上。
  let scheduled = false;
  readApplicationStore().subscribe(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; reconcile(); });
  });
}

export { heard, initializeVideo };
