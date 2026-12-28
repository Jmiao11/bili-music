import { createMediaAdapter } from "../../platform/media-adapter.ts";
import { audio } from "../../platform/main-window-refs.ts";
import { invoke } from "../../platform/runtime-api.ts";
import { isAndroid } from "../../platform/viewport.ts";
import { readApplicationStore, type ApplicationSnapshot } from "../../store/application-store.ts";
import { showPlaybackNotice } from "../playback/playback-notice.ts";
import { remoteHeard } from "../playback/remote-playback.ts";
import { installVideoCallbacks, type VideoCallbacks } from "./video-port.ts";
import { activeQueueTrack } from "../playback/playback-queue-state.ts";

/** 代理地址一小时后失效，留出余量提前重取。 */
const SOURCE_LIFETIME_MS = 50 * 60_000;
/** 画面自己出错时最多自动重取一次；稳定播放后重新计数。取地址失败（包括风控）不自动重试。 */
const MAX_RECOVERIES = 1;
const RESTRICTED = "B 站暂时限制了访问";

const media = createMediaAdapter(audio);
const video = () => readApplicationStore().getState().video;
const update = (patch: Parameters<ReturnType<typeof readApplicationStore>["actions"]["video"]["update"]>[0]) => readApplicationStore().actions.video.update(patch);

/** 已经点开或正在看的那一首。锁屏后回来允许续播，切歌时再核对流量设置。 */
let approvedTrack = "";
/** 正在处理的歌、分 P 和账号；任何一样变了，旧结果一律丢弃。 */
let videoKey = "", videoIdentity = "", videoRequest = 0, videoFetchedAt = 0, videoRecoveries = 0, windowWatched = false;

function trackKey({ playbackQueue, playbackSession }: ApplicationSnapshot): string {
  const track = activeQueueTrack(playbackQueue);
  if (!track) return "";
  const index = playbackQueue.currentPageIndex;
  return track.bvid + ":" + (isAndroid() ? playbackSession.currentPages[index]?.cid ?? "" : index);
}

// 同一首歌的流量许可跨账号保留，播放地址不能共用。登录过期不一定改变代际。
function identity({ account }: ApplicationSnapshot): string {
  return isAndroid() ? account.generation + ":" + account.status : String(account.generation);
}

/** 这首歌的声音已经真正播出来过。 */
function heard({ playbackSession, playbackRequest, playbackQueue }: ApplicationSnapshot): boolean {
  if (isAndroid()) {
    const track = activeQueueTrack(playbackQueue), page = playbackSession.currentPages[playbackQueue.currentPageIndex];
    return Boolean(track && page && remoteHeard(track.bvid, page.cid));
  }
  const { activeAudioVersion, requestVersion } = playbackRequest;
  return activeAudioVersion >= 0 && activeAudioVersion === requestVersion && playbackSession.playingAudioVersion === activeAudioVersion;
}

/** 作废进行中的请求，通知后端放掉地址。没有给失败原因时回到 idle，条件满足就会重新取。 */
function drop(error = ""): void {
  if (video().source || video().status === "loading") void invoke("release_video").catch(error => { console.warn("release video failed:", error); });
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
  if (/HTTP 412|restricted response|v_voucher|code -(?:412|352)\b/.test(message) || isAndroid() && /HTTP 429|code -509\b/.test(message)) return RESTRICTED;
  if (/request failed|failed to (?:request|read|fetch)|timed out/.test(message)) return "网络连接失败";
  return "画面加载失败";
}

async function load(state: ApplicationSnapshot): Promise<void> {
  const track = activeQueueTrack(state.playbackQueue);
  if (!track) return;
  const { currentPages } = state.playbackSession, mine = ++videoRequest;
  update({ source: null, status: "loading", error: "" });
  try {
    const metered = isAndroid() && await invoke("video_network_metered");
    if (mine !== videoRequest) return;
    // 用户可能在分 P 还没解析完时就点了视频。
    if (metered && approvedTrack !== videoKey && approvedTrack !== track.bvid + ":" && !state.settings.meteredVideoAuto) {
      update({ enabled: false, status: "idle" });
      return;
    }
    approvedTrack = videoKey;
    const source = await invoke("prepare_video", {
      ...(metered && { metered }),
      bvId: track.bvid, cid: currentPages[state.playbackQueue.currentPageIndex]?.cid ?? null, quality: video().preference, codecs: codecs(),
    });
    if (mine !== videoRequest) return;
    if (typeof source?.videoUrl !== "string" || !source.videoUrl.trim() || !Number.isFinite(source.qualityId)
      || !Array.isArray(source.qualities) || source.qualities.some(option => !Number.isFinite(option?.id) || typeof option.label !== "string")) {
      throw Error("画面信息不完整");
    }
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
  const currentIdentity = identity(state), changed = currentIdentity !== videoIdentity;
  videoIdentity = currentIdentity;
  if (isAndroid() && changed && key === videoKey && state.video.enabled && state.video.error === RESTRICTED) return;
  if (key !== videoKey || changed || !state.video.enabled) {
    if (key !== videoKey || changed) videoRecoveries = 0;
    videoKey = key;
    drop();
  }
  state = store.getState();
  const { enabled, online, windowShown, source, status } = state.video;
  if (!enabled || !online || !windowShown || !immersiveOpen) {
    if (isAndroid() && (source || status === "loading")) drop();
    return;
  }
  if (!heard(state)) return;
  if (source ? status !== "failed" && Date.now() - videoFetchedAt > SOURCE_LIFETIME_MS && status !== "shown" : status === "idle") void load(state);
}

/** 第一次打开播放页才装，不进启动监听。Windows 最小化后 document.hidden 不变，要看 data-window-hidden。 */
function watchWindow(): void {
  if (windowWatched) return;
  windowWatched = true;
  const root = document.documentElement;
  let paused = false;
  const check = () => {
    const windowShown = !paused && !document.hidden && root.dataset.windowHidden !== "true", online = navigator.onLine;
    update({ windowShown, online });
    if (!online && video().status === "failed" && !(isAndroid() && video().error === RESTRICTED)) drop();
  };
  new MutationObserver(check).observe(root, { attributes: true, attributeFilter: ["data-window-hidden"] });
  if (isAndroid()) {
    window.addEventListener("bili-pause", () => { paused = true; check(); });
    window.addEventListener("bili-resume", () => { paused = false; check(); });
  }
  document.addEventListener("visibilitychange", check);
  window.addEventListener("online", check);
  window.addEventListener("offline", check);
  check();
}

const callbacks: VideoCallbacks = {
  toggle(): void {
    const { enabled, online } = video();
    if (!enabled && !online) { showPlaybackNotice("没有网络，看不了视频", { kind: "info" }); return; }
    if (!enabled) approvedTrack = trackKey(readApplicationStore().getState());
    update({ enabled: !enabled });
  },
  retry(): void { videoRecoveries = 0; drop(); },
  menu(menu: boolean): void { update({ menu }); },
  choose(preference: number): void {
    const changed = preference !== video().preference;
    update({ preference, menu: false });
    if (changed) drop();
  },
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
  videoIdentity = identity(readApplicationStore().getState());
  // 切歌时队列、请求版本分几次提交，等这一轮都到位再核对，不会把上一首的「已出声」算到新歌头上。
  let scheduled = false;
  readApplicationStore().subscribe(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; reconcile(); });
  });
}

export { heard, initializeVideo };
