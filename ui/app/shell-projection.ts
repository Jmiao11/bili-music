import {readPlaybackRevealVersion} from "./shell-stages.ts";
import type { ApplicationSnapshot } from "../store/application-store.ts";
import type { DeepReadonly } from "../store/state-store.ts";
import { isHomePopular } from "../store/app-state.ts";
import { accountMid } from "../features/account/account-state.ts";
import { searchRestrictionMessage } from "../features/search/search-state.ts";
import { linkPaused } from "../features/library/library-state.ts";
import type { readLibraryFilter } from "../features/tracks/root-lists.ts";
import { librarySummary } from "../features/library/library-entry.ts";
import { formatLocalTime } from "../shared/timestamp.ts";
import { formatHomeDate } from "../features/home/home-view.ts";

function restoredSearchLabel(savedAt: number | null, now: number): string {
  if (savedAt === null) return "";
  const date = new Date(savedAt);
  const today = date.toDateString() === new Date(now).toDateString();
  const day = today ? "今天" : `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return `上次搜索 · ${day} ${date.toTimeString().slice(0, 5)}`;
}

function createShellProjection() {
  let previous:ApplicationSnapshot|null=null, revealVersion=0;
  const view={homeMode:"recommendation",homeSource:"",homeTitle:"为你推荐",homeSubtitle:"根据收藏、搜索、歌单和听歌记录生成",homeGuestUpdated:"",homeDay:0,homeCache:"",homeList:"按你的口味生成",homeRefreshTitle:undefined as string|undefined,homeRefreshDisabled:false,homeStatus:"",homeError:"",homeNeedsSetup:false,
    searchStatus:"搜索结果会显示在这里。",searchRestored:"",searchAlert:"",resultHidden:false,queueCount:"0 首",favoritesStatus:"喜欢的歌曲会显示在这里。",favoritesCount:"0 首",playlistsStatus:"创建歌单，把喜欢的歌放在一起。",playlistsMeta:"",playlistTitle:"选择一个歌单",playlistMeta:"歌单里的歌曲会显示在这里。",
    playlistSource: null as DeepReadonly<CommandContract.PlaylistSource | CommandContract.LinkedSource> | null,
    linkPaused: false,
    playlistSourceFeedback: null as { readonly text: string; readonly fallback: boolean; readonly version: number } | null,
    libraryTitle:"加入歌单",librarySubtitle:"选择一个歌单，或新建后加入。",libraryStatus:"",appearanceStatus:null as ApplicationSnapshot["settings"]["view"]["notice"],purgeBusy:false,pagesTitle:"选择分P",pagesSub:"",pagesStatus:"",restoreHidden:true,restoreDisabled:false,restoreText:"全部恢复",
    currentView:"home", sync: { configured: false, text: "", busy: false, status: "unconfigured" as CommandContract.SyncScheduleStatus }};
  return (snapshot:ApplicationSnapshot, now: number, libraryFilter: ReturnType<typeof readLibraryFilter>) => {
    const {home,search,library,pages,settings}=snapshot;
    const latestGuestFetchedAt = [home.feed.ranking.fetchedAt, home.feed.newSongs.fetchedAt, home.feed.forYou.fetchedAt]
      .filter(value => Number.isFinite(value) && value > 0)
      .reduce((latest, value) => Math.max(latest, value), 0);
    view.homeGuestUpdated=latestGuestFetchedAt ? `${formatHomeDate(new Date(latestGuestFetchedAt))} · ${formatLocalTime(latestGuestFetchedAt)} 更新` : "";
    if(home !== previous?.home) {
      const before=previous?.home, content=home.view.content;
      if(home.view.status !== null && home.view.status !== before?.view.status) view.homeStatus=home.view.status;
      if(home.view.rankingError !== null && home.view.rankingError !== before?.view.rankingError) view.homeError=home.view.rankingError.text;
      if(home.view.refreshDisabled !== null && home.view.refreshDisabled !== before?.view.refreshDisabled) view.homeRefreshDisabled=home.view.refreshDisabled;
      if(content !== before?.view.content || home.aiHasKey !== before?.aiHasKey) {
        const popular=isHomePopular(home);
        view.homeMode=popular ? "popular" : "recommendation";
        view.homeSource=popular ? "B站音乐区" : "AI 推荐";
        view.homeTitle=popular ? "发现音乐" : "为你推荐";
        view.homeSubtitle=popular ? "音乐热门与新歌速递" : "根据收藏、搜索、歌单和听歌记录生成";
        view.homeCache="";view.homeRefreshTitle=popular ? "每日更新" : "本次会话缓存，手动刷新会重新生成推荐";
        view.homeList=popular ? "音乐热门" : "推荐列表";
        if(content.kind !== "mode") {
          view.homeNeedsSetup=false;
          if(content.kind === "ranking" && !home.loading) view.homeError=home.error ? "拉取失败，点击重试" : "";
          if(content.kind === "recommendations" && !home.recommendationLoading) { view.homeError=""; view.homeNeedsSetup=!popular && Boolean(home.recommendationError); }
        }
      }
    }
    if (isHomePopular(home)) view.homeDay = new Date(now).setHours(0, 0, 0, 0);
    if(home.aiHasKey!==null || (home.aiHasKey===null && home.view.content.kind==="ranking")) {
      view.homeRefreshDisabled=home.cooling || Object.values(home.feed).some(section => section.busy);
      view.homeRefreshTitle=home.cooling?"刚刚更新，请稍后再试":home.forYouAvailable?"刷新为你推荐、音乐热门与新歌速递":"刷新音乐热门与新歌速递";
      if (!home.cooling && accountMid(snapshot.account)) view.homeRefreshTitle += "及关注新作";
    }
    if(search.view.status !== null && search.view.status !== previous?.search.view.status) view.searchStatus=search.view.status;
    view.searchAlert=search.view.alert ?? (search.restricted && search.requestKeyword && !search.cooldownRemaining ? searchRestrictionMessage(0) : "");
    view.searchRestored=restoredSearchLabel(search.restoredAt, now);
    if(search.view.resultVisible !== null && search.view.resultVisible !== previous?.search.view.resultVisible) view.resultHidden=!search.view.resultVisible;
    if(revealVersion !== readPlaybackRevealVersion()) {revealVersion=readPlaybackRevealVersion();view.resultHidden=false;}
    view.queueCount=`${search.results.length} 首`;
    if(library.view.rowsVersion !== null && library.view.rowsVersion !== previous?.library.view.rowsVersion) {
      if(library.view.rowsKind === "all") { view.favoritesCount=librarySummary(library.favorites);view.favoritesStatus=library.loadError || (library.favorites.length ? "" : "喜欢的歌曲会显示在这里。"); }
      view.playlistsStatus=library.playlists.length ? "" : "还没有歌单。";
      const linked=library.playlists.filter(playlist => playlist.linkedSource).length;
      view.playlistsMeta=library.playlists.length ? [library.playlists.length > linked && `${library.playlists.length - linked} 个自建`, linked && `${linked} 个来自 B 站`, `共 ${library.playlists.reduce((sum, playlist) => sum + playlist.items.length, 0)} 首`].filter(Boolean).join(" · ") : "";
      const selected=library.playlists.find(item=>item.id === library.selectedPlaylistId) ?? library.playlists[0];
      view.playlistTitle=selected?.name ?? "选择一个歌单";view.playlistMeta=selected ? librarySummary(selected.items) : "歌单里的歌曲会显示在这里。";
    }
    if(library !== previous?.library || snapshot.account !== previous?.account) {
      const selected=library.playlists.find(item=>item.id === library.selectedPlaylistId) ?? library.playlists[0];
      view.playlistSource=selected?.linkedSource ?? (selected?.source?.url ? selected.source : null);
      view.linkPaused=!!selected?.linkedSource && linkPaused(selected.linkedSource, accountMid(snapshot.account));
      const feedback=library.view.sourceFeedback;
      view.playlistSourceFeedback=selected && feedback && feedback.playlistId === selected.id ? feedback : null;
    }
    const session=library.session, prior=previous?.library.session;
    if(session.open && session.version !== prior?.version) { view.libraryTitle=session.title; view.librarySubtitle=session.subtitle; view.libraryStatus=""; }
    if(session.status !== prior?.status || session.open && session.version !== prior?.version) view.libraryStatus=session.status;
    if(library.view.playlistsStatus !== null && library.view.playlistsStatus !== previous?.library.view.playlistsStatus) view.playlistsStatus=library.view.playlistsStatus;
    // The root used to project settings first; the later library subscriber could overwrite it.
    if(settings.view.notice && settings.view.notice !== previous?.settings.view.notice && (settings.view.notice.text !== previous?.settings.view.notice?.text || view.appearanceStatus === previous?.settings.view.notice || settings.view.notice.kind !== "error")) view.appearanceStatus=settings.view.notice;
    if(library.view.purgeStatus !== null && library.view.purgeStatus !== previous?.library.view.purgeStatus) view.appearanceStatus=library.view.purgeStatus;
    if(library.view.purgeBusy !== null) view.purgeBusy=library.view.purgeBusy;
    if (settings.sync !== previous?.settings.sync) {
      const { configured, request, lastSyncedAt } = settings.sync;
      const status = request === "syncing" ? "syncing" : settings.sync.status;
      const labels: Record<CommandContract.SyncScheduleStatus, string> = {
        unconfigured: "", synced: `已同步 · ${formatLocalTime(lastSyncedAt)}`, syncing: "同步中…",
        dirty: "有未同步的修改", error: "同步失败 · 点击重试", paused_auth: "自动同步已暂停（账号或密码错误）"
      };
      const text = labels[status];
      const busy = request !== "idle" || status === "syncing";
      if (configured !== view.sync.configured || text !== view.sync.text || busy !== view.sync.busy || status !== view.sync.status) {
        view.sync = { configured, text, busy, status };
      }
    }
    if(pages.modal && pages.modal !== previous?.pages.modal) {
      const modal=pages.modal,key=modal.video.bvid.toLowerCase(),pending=library.disabledPagePending.has(key),cid=library.disabledPagePending.get(key);
      view.pagesStatus=modal.error;view.pagesTitle="选择分 P";view.pagesSub=[modal.video.uploader, `共 ${modal.videos}P`].filter(Boolean).join(" · ");
      view.restoreHidden=!library.disabledPages.get(key)?.size && !(pending && cid === null);view.restoreDisabled=pending;view.restoreText=pending && cid === null ? "恢复中…" : "全部恢复";
    }
    if(settings.session.navigationVersion && settings.session.navigationVersion !== previous?.settings.session.navigationVersion) {
      view.currentView=settings.session.currentView ?? "";
    }
    if (settings.session.panelOpen) view.currentView="settings";
    else if (snapshot.collection.active) view.currentView="collection";
    else if (previous?.collection.active || previous?.settings.session.panelOpen) view.currentView=settings.session.currentView ?? "home";
    previous=snapshot;
    return {...view, libraryFilter};
  };
}
export { createShellProjection };
export type ShellProjection=ReturnType<ReturnType<typeof createShellProjection>>;
