import type { DeepReadonly } from "../../store/state-store.ts";
import type { ApplicationSnapshot } from "../../store/application-store.ts";

export type RowActionMode = "queue" | "favorite" | "remove";

function initialRowActionState(): { mode: RowActionMode } {
  return { mode: "queue" };
}

type RowActionSnapshot = DeepReadonly<ReturnType<typeof initialRowActionState>>;

function createRowActionActions(read: () => RowActionSnapshot, commit: (state: RowActionSnapshot) => void) {
  return {
    setRowActionMode(mode: RowActionMode) { commit({ ...read(), mode }); },
    resetRowActionMode() { if (read().mode !== "queue") commit({ ...read(), mode: "queue" as const }); },
  };
}

function isPlaylistDetail(state: ApplicationSnapshot): boolean {
  return state.settings.session.currentView === "playlists" && state.library.view.playlistDetail;
}

function rowActionViewKey(state: ApplicationSnapshot): string {
  return state.settings.session.currentView + "|" + (isPlaylistDetail(state) ? state.library.selectedPlaylistId : "");
}

// 临时 UI 状态：离开界面或退出歌单后复位回下一首。订阅复位与列表筛选草稿同一模式，不写本地存储。
function installRowActionReset(store: { getState(): ApplicationSnapshot; subscribe(listener: (state: ApplicationSnapshot) => void): () => void; actions: { rowAction: { resetRowActionMode(): void } } }): void {
  let lastKey = rowActionViewKey(store.getState());
  store.subscribe(state => {
    const key = rowActionViewKey(state);
    if (key !== lastKey) {
      lastKey = key;
      store.actions.rowAction.resetRowActionMode();
    }
  });
}

export { initialRowActionState, createRowActionActions, isPlaylistDetail, installRowActionReset };
export type { RowActionSnapshot, RowActionMode };
