import type { DeepReadonly } from "../../store/state-store.ts";

/** 画面的三档：标准、大画面、全屏。换档只是同一块画面变大变小。 */
type StageTier = "normal" | "large" | "full";
type StageState = {
  tier: StageTier;
  /** 从全屏退回哪一档。 */
  back: "normal" | "large";
  /** 全屏时显示歌词。 */
  captions: boolean;
};
type StageSnapshot = DeepReadonly<StageState>;

function initialStageState(): StageState { return { tier: "normal", back: "normal", captions: true }; }

function createStageActions(read: () => StageSnapshot, commit: (state: StageSnapshot) => void) {
  return {
    /** 没有变化时不提交。进全屏时记住从哪一档来；双击的第一下已经换过档，由 back 指明真正的来处。 */
    go(tier: StageTier, back?: "normal" | "large"): void {
      const state = read(), from = back ?? (state.tier === "full" ? state.back : state.tier);
      if (state.tier !== tier) commit({ ...state, tier, back: tier === "full" ? from : state.back });
    },
    /** 往回退一层：全屏回到来处，大画面回到标准。已经是标准时返回 false。 */
    retreat(): boolean {
      const { tier, back } = read();
      if (tier === "normal") return false;
      this.go(tier === "full" ? back : "normal");
      return true;
    },
    toggleCaptions(): void { commit({ ...read(), captions: !read().captions }); },
  };
}

export { createStageActions, initialStageState };
export type { StageSnapshot, StageTier };
