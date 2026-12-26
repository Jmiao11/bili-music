import { invoke } from "../../platform/runtime-api.ts";
import { isAndroid } from "../../platform/viewport.ts";
import { readApplicationStore } from "../../store/application-store.ts";
import { installStageCallbacks } from "./stage-port.ts";
import type { StageTier } from "./stage-state.ts";

let leaveSystemFull: (() => void) | null = null;
/** 想要的和已经做到的；快速进出时只做到最后一次想要的，不会乱掉。 */
let fullWanted = false, fullApplied = false, fullWorking = false, fullFromMaximized = false;
async function applySystemFull(host: TauriWindowHandle): Promise<void> {
  if (fullWorking) return;
  fullWorking = true;
  try {
    while (fullApplied !== fullWanted) {
      fullApplied = fullWanted;
      if (fullApplied) {
        // Windows 上最大化的窗口直接全屏会留着任务栏，先还原，退出时再最大化。
        fullFromMaximized = document.documentElement.dataset.platform === "windows" && await host.isMaximized();
        if (fullFromMaximized) await host.toggleMaximize();
        await host.setFullscreen(true);
      } else {
        await host.setFullscreen(false);
        if (fullFromMaximized) await host.toggleMaximize();
        fullFromMaximized = false;
      }
    }
  } catch (error) {
    console.warn("window fullscreen failed:", error);
  } finally { fullWorking = false; }
}
/** 电脑上窗口跟着全屏；安卓手机只在全屏时允许横过来。 */
function setSystemFull(full: boolean): void {
  if (isAndroid()) {
    void invoke("set_stage_fullscreen", { full }).catch(error => { console.warn("screen orientation failed:", error); });
    return;
  }
  const host = window.__TAURI__?.window?.getCurrentWindow?.();
  if (!host?.setFullscreen) return;
  leaveSystemFull?.();
  fullWanted = full;
  void applySystemFull(host);
  if (!full) return;
  // 用系统的方式退出全屏（例如 macOS 的绿色按钮）时，页面跟着退出。
  let entered = false;
  const resized = async () => {
    const now = await host.isFullscreen().catch(() => entered);
    if (now) entered = true;
    else if (entered && !fullWorking && readApplicationStore().getState().stage.tier === "full") { fullApplied = false; retreat(); }
  };
  window.addEventListener("resize", resized);
  leaveSystemFull = () => { window.removeEventListener("resize", resized); leaveSystemFull = null; };
}

/** 菜单挂在按钮上，换档时按钮会换地方，一起收起。 */
function changeStage(change: () => void): void {
  const { getState, actions } = readApplicationStore(), before = getState().stage.tier;
  actions.video.update({ menu: false });
  actions.danmaku.update({ menu: false });
  if (getState().playbackDisplay.audioQualityMenu) actions.playbackDisplay.setAudioQualityMenu(false);
  change();
  const { tier } = getState().stage;
  if (tier !== before && (tier === "full" || before === "full")) setSystemFull(tier === "full");
}
function go(tier: StageTier, back?: "normal" | "large"): void { changeStage(() => readApplicationStore().actions.stage.go(tier, back)); }
function retreat(): boolean {
  if (readApplicationStore().getState().stage.tier === "normal") return false;
  changeStage(() => { readApplicationStore().actions.stage.retreat(); });
  return true;
}

function initializeStage(): void {
  const store = readApplicationStore();
  installStageCallbacks({ go, retreat, captions: () => store.actions.stage.toggleCaptions() });
  let scheduled = false;
  store.subscribe(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const { stage, playbackDisplay: { presentation } } = store.getState();
      // 收起播放页：先离开全屏，等它完全收好再回到标准，封面从现在的大小飞回播放条。
      if (stage.tier === "full" && !presentation.immersiveOpen) retreat();
      else if (stage.tier !== "normal" && presentation.immersiveHidden) go("normal");
    });
  });
}

export { initializeStage };
