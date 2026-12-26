import type { StageTier } from "./stage-state.ts";

type StageCallbacks = {
  go(tier: StageTier, back?: "normal" | "large"): void;
  /** 退一层；已经是标准时返回 false。 */
  retreat(): boolean;
  captions(): void;
};

// 根组件先于控制器挂载；转交一层，组件拿到的回调始终不变。
const stageHandlers: Partial<StageCallbacks> = {};
const stageCallbacks = Object.freeze<StageCallbacks>({
  go: (tier, back) => stageHandlers.go?.(tier, back), retreat: () => stageHandlers.retreat?.() ?? false, captions: () => stageHandlers.captions?.(),
});
function installStageCallbacks(callbacks: StageCallbacks): void { Object.assign(stageHandlers, callbacks); }

export { installStageCallbacks, stageCallbacks };
export type { StageCallbacks };
