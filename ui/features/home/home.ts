import { accountIdentity } from "../account/account-state.ts";
import { readHomeHintDraft } from "../../platform/draft-ports.ts";
import { readApplicationStore } from "../../store/application-store.ts";
import type { createApplicationStore } from "../../store/app-state.ts";
import { homeHintInput } from "../../platform/main-window-refs.ts";
import { renderHomeSnapshot } from "./home-view.ts";
import { updateQueueUi } from "../playback/playback-core.ts";
let homeMounted = false;

function getApplicationStore(): ReturnType<typeof createApplicationStore> {
  const applicationStore = readApplicationStore();
  if (!homeMounted) {
    homeMounted = true;
    let identity = "";
    let previous: ReturnType<typeof getHomeSnapshot> | null = null;
    const render = (state: ReturnType<ReturnType<typeof createApplicationStore>["getState"]>) => {
      const refreshQueue = renderHomeSnapshot(state.home, previous, () => {});
      previous = state.home;
      if (refreshQueue) updateQueueUi();
      if (state.account.loggingOut) return;
      const next = accountIdentity(state.account);
      if (identity === next) return;
      identity = next;
      queueMicrotask(() => {
        const current = applicationStore.getState();
        if (accountIdentity(current.account) !== next || current.account.loggingOut) return;
        if (next) void applicationStore.actions.loadFollowing("auto");
        void applicationStore.actions.loadAccountRecommendations();
      });
    };
    applicationStore.subscribe(render);
    render(applicationStore.getState());
  }
  return applicationStore;
}

function getHomeSnapshot() { return getApplicationStore().getState().home; }
function loadHomeRanking(options: { forceRefresh?: boolean } = {}): Promise<void> { return getApplicationStore().actions.loadHomeRanking(options); }
function loadRecommendationHome(): Promise<void> { return getApplicationStore().actions.loadRecommendationHome(); }
function loadRecommendations(options: { forceRefresh?: boolean } = {}): Promise<void> {
  return getApplicationStore().actions.loadRecommendations({ ...options, userHint: homeHintInput ? readHomeHintDraft() : getHomeSnapshot().userHint });
}
function refreshAiKeyState(): Promise<void> { return getApplicationStore().actions.refreshAiKeyState(); }
function setHomeHint(hint: string): void { getApplicationStore().actions.setHomeHint(hint); }
function checkForUpdate(): Promise<void> { return getApplicationStore().actions.checkForUpdate(); }
function openUpdateDownload(): Promise<void> { return getApplicationStore().actions.openUpdateDownload(); }

export { checkForUpdate, openUpdateDownload, getApplicationStore, getHomeSnapshot, loadHomeRanking, loadRecommendationHome, loadRecommendations, refreshAiKeyState, setHomeHint };
