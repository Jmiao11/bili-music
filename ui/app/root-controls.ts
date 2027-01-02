import type { ApplicationSnapshot } from "../store/application-store.ts";
import { isHomePopular } from "../store/app-state.ts";
import type { ChannelId, ChannelOrder, ChannelRequest } from "../store/app-state.ts";
import type { PageSelection } from "../features/tracks/track-list-model.ts";
import type { HomeFeed } from "../features/home/home-view.ts";
type PageCallbacks = {
  retryFeed(source:Exclude<HomeFeed,"ai">):void;
  openFeed(source:HomeFeed|null):void;
  playFeed(source:HomeFeed,index?:number):void;
  selectChannel(id: ChannelId): void;
  loadChannel(mode: ChannelRequest): void;
  channelDetail(open: boolean): void;
  sortChannel(order: ChannelOrder): void;
  channelBatch(offset: number, more: boolean): void;
  recommendationBatch(offset: number): void;
  nextSpotlight(bvid: string): void;
  togglePlay(): void;
  playDiscovery(tracks: readonly CommandContract.SearchVideo[], index: number, shuffle?: boolean, selection?: PageSelection): void;
  queueNext(track: CommandContract.TrackSnapshotInput): void;
  addToPlaylist(track: CommandContract.TrackSnapshotInput): void;
  discoverSearch(keyword:string,tids?:number):void;
  favoriteTrack(track:CommandContract.TrackSnapshotInput):void;
  shareTrack(bvid:string):void;
  openVideo(bvid:string):void;
  openRecent():void;
  openFavorites():void;
  openPlaylists():void;
  playRecent(index:number):void;
  playFavorites(shuffle?: boolean): void;
  playPlaylist(shuffle?: boolean): void;
  playRecentAll(shuffle?: boolean): void;
  update(): void;
  /** 更新弹窗里的一步；page 是改为打开下载页。 */
  updateStep(step: "close" | "download" | "install" | "force" | "permission" | "notes" | "page"): void;
  submit(event: SubmitEvent): void; hint(): void; hintKey(event: KeyboardEvent): void; setup(): void;
  division(tids: string): void; sort(mode: string): void; searchWithAccount(): void;
  showSearchHistory():void; closeSearchHistory(target:EventTarget|null):void;
  selectSearchHistory(keyword:string):void; deleteSearchHistory(keyword:string):void; clearSearchHistory():void; scrollSearchToTop():void; retrySearch():void;
  browseFolders(): void;
  closeFolders(): void;
  reloadFolders(): void;
  importFolder(folder?: CommandContract.AccountFavoriteFolder): void;
  createLinked(folder?: CommandContract.AccountFavoriteFolder): void;
  refreshLink(): void;
  unlink(id?: string): void;
  playlist(id: string): void; createPlaylist(): void; renamePlaylist(): void; deletePlaylist(): void; importPlaylist(): void; copyPlaylistSource(): void; openPlaylistSource(): void;
};
const pageHandlers: Partial<PageCallbacks> = {};
const pageCallbacks = Object.freeze<PageCallbacks>({
  retryFeed: source => pageHandlers.retryFeed?.(source),
  openFeed: source => pageHandlers.openFeed?.(source),
  playFeed: (source, index) => pageHandlers.playFeed?.(source, index),
  selectChannel: id => pageHandlers.selectChannel?.(id),
  loadChannel: mode => pageHandlers.loadChannel?.(mode),
  channelDetail: open => pageHandlers.channelDetail?.(open),
  sortChannel: order => pageHandlers.sortChannel?.(order),
  channelBatch: (offset, more) => pageHandlers.channelBatch?.(offset, more),
  recommendationBatch: offset => pageHandlers.recommendationBatch?.(offset),
  nextSpotlight: bvid => pageHandlers.nextSpotlight?.(bvid),
  togglePlay: () => pageHandlers.togglePlay?.(),
  playDiscovery: (tracks, index, shuffle, selection) => pageHandlers.playDiscovery?.(tracks, index, shuffle, selection),
  queueNext: track => pageHandlers.queueNext?.(track),
  addToPlaylist: track => pageHandlers.addToPlaylist?.(track),
  discoverSearch: (keyword, tids) => pageHandlers.discoverSearch?.(keyword, tids),
  favoriteTrack: track => pageHandlers.favoriteTrack?.(track),
  shareTrack: bvid => pageHandlers.shareTrack?.(bvid),
  openVideo: bvid => pageHandlers.openVideo?.(bvid),
  openRecent: () => pageHandlers.openRecent?.(),
  openFavorites: () => pageHandlers.openFavorites?.(),
  openPlaylists: () => pageHandlers.openPlaylists?.(),
  playRecent: index => pageHandlers.playRecent?.(index),
  playFavorites: shuffle => pageHandlers.playFavorites?.(shuffle),
  playPlaylist: shuffle => pageHandlers.playPlaylist?.(shuffle),
  playRecentAll: shuffle => pageHandlers.playRecentAll?.(shuffle),
  update: () => pageHandlers.update?.(), updateStep: step => pageHandlers.updateStep?.(step),
  submit: event => pageHandlers.submit?.(event), hint: () => pageHandlers.hint?.(), hintKey: event => pageHandlers.hintKey?.(event), setup: () => pageHandlers.setup?.(),
  division: tids => pageHandlers.division?.(tids), sort: mode => pageHandlers.sort?.(mode), searchWithAccount: () => pageHandlers.searchWithAccount?.(),
  showSearchHistory: () => pageHandlers.showSearchHistory?.(),
  closeSearchHistory: target => pageHandlers.closeSearchHistory?.(target),
  selectSearchHistory: keyword => pageHandlers.selectSearchHistory?.(keyword),
  deleteSearchHistory: keyword => pageHandlers.deleteSearchHistory?.(keyword),
  clearSearchHistory: () => pageHandlers.clearSearchHistory?.(),
  scrollSearchToTop: () => pageHandlers.scrollSearchToTop?.(),
  retrySearch: () => pageHandlers.retrySearch?.(),
  browseFolders: () => pageHandlers.browseFolders?.(),
  closeFolders: () => pageHandlers.closeFolders?.(),
  reloadFolders: () => pageHandlers.reloadFolders?.(),
  importFolder: folder => pageHandlers.importFolder?.(folder),
  createLinked: folder => pageHandlers.createLinked?.(folder),
  refreshLink: () => pageHandlers.refreshLink?.(),
  unlink: id => pageHandlers.unlink?.(id),
  playlist: id => pageHandlers.playlist?.(id), createPlaylist: () => pageHandlers.createPlaylist?.(), renamePlaylist: () => pageHandlers.renamePlaylist?.(), deletePlaylist: () => pageHandlers.deletePlaylist?.(), importPlaylist: () => pageHandlers.importPlaylist?.(), copyPlaylistSource: () => pageHandlers.copyPlaylistSource?.(), openPlaylistSource: () => pageHandlers.openPlaylistSource?.(),
});
function installPageCallbacks(handlers: Partial<PageCallbacks>): void { Object.assign(pageHandlers, handlers); }

let homeControls = { hintHidden: true, hintDisabled: false, hintText: "生成推荐", setupHidden: true, setupInline: false, setupSettingsHidden: false, setupTitle: "「为你推荐」需要你自己的大模型 API Key", setupSub: "在「设置 → AI 推荐」填入 API Key，即可根据你的收藏、歌单与听歌记录生成推荐。不配置也能正常搜索与播放。" };
let previousHome: ApplicationSnapshot["home"] | null = null;
function projectHomeControls(home: ApplicationSnapshot["home"]): HomeControls {
  if (home === previousHome) return homeControls;
  const next = { ...homeControls };
  if (home.view.hintDisabled !== null) next.hintDisabled = home.view.hintDisabled;
  if (home.view.hintText !== null) next.hintText = home.view.hintText;
  if (home.view.content !== previousHome?.view.content) {
    const popular = isHomePopular(home), kind = home.view.content.kind;
    next.hintHidden = popular && !home.aiHasKey;
    if (kind !== "mode") {
      next.setupHidden = true; next.setupInline = false; next.setupSettingsHidden = false;
      if (kind === "ranking" && !home.loading && !home.error && popular) Object.assign(next, { setupHidden: false, setupInline: true, setupTitle: "配置 API Key 后可生成专属推荐", setupSub: "" });
      if (kind === "recommendations" && !home.recommendationLoading && home.recommendationError) {
        const needsSettings = /API\s*key|密钥|配置|HTTP\s+(?:400|401|403|404)\b|base_url/i.test(home.recommendationError);
        Object.assign(next, { setupHidden: false, setupInline: home.recommendations.length > 0, setupSettingsHidden: !needsSettings,
          setupTitle: "推荐生成失败", setupSub: needsSettings ? `${home.recommendationError}｜请在「设置 → AI 推荐」检查 API Key 与模型配置` : home.recommendationError });
      }
    }
  }
  previousHome = home;
  if ((Object.keys(next) as (keyof typeof next)[]).some(key => next[key] !== homeControls[key])) homeControls = next;
  return homeControls;
}
export { installPageCallbacks, pageCallbacks, projectHomeControls };
type HomeControls = Readonly<typeof homeControls>;
export type { HomeControls, PageCallbacks };
