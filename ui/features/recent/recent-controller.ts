import type { ApplicationStore } from "../../store/application-store.ts";

function installRecentController(store: ApplicationStore, target: Window): () => void {
  let visible = false, previewVisible = false, page: string | null = null, cache: string | undefined;
  const online = () => store.actions.recent.connectivity(target.navigator.onLine);
  const sync = () => {
    const state = store.getState();
    const view = state.collection.active ? "collection" : state.settings.session.currentView;
    const nextVisible = view === "recent";
    const nextPreview = view === "home" && state.home.aiHasKey !== null && state.home.view.section === null;
    const nextCache = state.settings.view.cache.status?.text;
    // 换页、改缓存设置和清空缓存后重查；新缓存好一首由播放那边通知。启动时等首页读记录再一起查。
    const recheck = page !== null && (page !== view || cache !== nextCache) || nextPreview && !previewVisible;
    page = view; cache = nextCache;
    if (nextVisible !== visible) {
      visible = nextVisible;
      if (visible) {
        target.addEventListener("online", online); target.addEventListener("offline", online);
        online();
      } else {
        target.removeEventListener("online", online); target.removeEventListener("offline", online);
      }
      if (visible) void store.actions.recent.load(Date.now());
    }
    if (nextPreview !== previewVisible) {
      previewVisible = nextPreview;
      if (previewVisible) void store.actions.recent.load(Date.now());
    }
    if (recheck) void store.actions.recent.refreshCache();
  };
  const unsubscribe = store.subscribe(sync); sync();
  return () => { unsubscribe(); target.removeEventListener("online", online); target.removeEventListener("offline", online); };
}
export { installRecentController };
