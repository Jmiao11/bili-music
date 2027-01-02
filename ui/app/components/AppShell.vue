<script setup lang="ts">
import DsButton from "../../shared/DsButton.vue";
import { computed } from "vue";
import { accountMid } from "../../features/account/account-state.ts";
import { playerQualityRefs, type mainWindowRefs } from "../../platform/main-window-refs.ts";
import type { draftBindings } from "../../platform/draft-ports.ts";
import { isTouch } from "../../platform/viewport.ts";
import type { QueueDrawerView } from "../../features/playback/queue-drawer-view.ts";
import type { queueDrawerCallbacks } from "../../features/playback/queue-drawer.ts";
import { mobileBack, showMobileTab, type MobilePresentation } from "../mobile-nav.ts";
import type { ShellProjection } from "../shell-projection.ts";
import type { ShellStages, SidebarPresentation } from "../shell-stages.ts";
import type { DynamicBackgroundPresentation, ImageForegroundPresentation } from "../../features/settings/dynamic-background.ts";
import type { RootModals } from "../root-modals.ts";
import type { libraryCallbacks, pagesCallbacks } from "../root-modals.ts";
import { initializeTrackColumns, trackColumnWidths, trackColumnDrag, trackColumnCallbacks } from "../track-columns.ts";
import { installTrackColumnInitialization } from "../../features/settings/root-settings.ts";
import PagesList from "../../features/pages/components/PagesList.vue";
import LibraryModalBody from "../../features/library/components/LibraryModalBody.vue";
import SettingsPanel from "../../features/settings/components/SettingsPanel.vue";
import type { SettingsControls } from "../../features/settings/settings-controls.ts";
import type { SettingsCallbacks } from "../../features/settings/root-settings.ts";
import PlaylistActions from "../../features/library/components/PlaylistActions.vue";
import BiliFavoritesPage from "../../features/library/components/BiliFavoritesPage.vue";
import PlaylistCreateActions from "../../features/library/components/PlaylistCreateActions.vue";
import PlaylistSource from "../../features/library/components/PlaylistSource.vue";
import { longDuration, tracksSummary } from "../../features/library/library-entry.ts";
import CoverImage from "../../features/library/components/CoverImage.vue";
import SearchTabs from "../../features/search/components/SearchTabs.vue";
import SearchForm from "../../features/search/components/SearchForm.vue";
import SearchIdle from "../../features/search/components/SearchIdle.vue";
import LibraryFilterBar from "../../features/library/components/LibraryFilterBar.vue";
import LibraryFilterEmpty from "../../features/library/components/LibraryFilterEmpty.vue";
import { libraryFilterCallbacks, openFeed } from "../../features/tracks/root-lists.ts";
import HomeSetupHint from "../../features/home/components/HomeSetupHint.vue";
import HomeHint from "../../features/home/components/HomeHint.vue";
import HomeUpdateNotice from "../../features/home/components/HomeUpdateNotice.vue";
import HomeDiscovery from "../../features/home/components/HomeDiscovery.vue";
import QueueDrawer from "../../features/playback/components/QueueDrawer.vue";
import PlaybackBar from "../../features/playback/components/PlaybackBar.vue";
import AudioQualityMenu from "../../features/playback/components/AudioQualityMenu.vue";
import ImmersivePlayer from "../../features/immersive/components/ImmersivePlayer.vue";
import { danmakuCallbacks } from "../../features/danmaku/danmaku-port.ts";
import { stageCallbacks } from "../../features/immersive/stage-port.ts";
import { videoCallbacks } from "../../features/video/video-port.ts";
import PlaybackFrozenDialog from "../../features/playback/components/PlaybackFrozenDialog.vue";
import PlaybackNotice from "../../features/playback/components/PlaybackNotice.vue";
import type { HomeControls, PageCallbacks } from "../root-controls.ts";
import type { ApplicationSnapshot } from "../../store/application-store.ts";
import type { PlaybackCallbacks, PlaybackControls } from "../../features/playback/root-playback.ts";
import type { collectionCallbacks } from "../../features/collections/collection-port.ts";
import type { AccountCallbacks } from "../../features/account/account-port.ts";
import { bindAccountDialogRef } from "../../features/account/account-controller.ts";
import InteractionDialog from "../../features/interactions/InteractionDialog.vue";
import AccountDialog from "../../features/account/components/AccountDialog.vue";
import ListHost from "../../features/tracks/components/ListHost.vue";
import TrackTable from "../../features/tracks/components/TrackTable.vue";
import LibraryPageHeader from "../../features/tracks/components/LibraryPageHeader.vue";
import TrackBatchBar from "../../features/tracks/components/TrackBatchBar.vue";
import { vScrim } from "../../shared/sheet.ts";
import TrackContextMenu from "../../features/tracks/components/TrackContextMenu.vue";
import type { BatchBarModel, RootLists } from "../../features/tracks/root-lists.ts";
import { closeTrackContextMenu, type TrackContextMenuState } from "../../features/tracks/track-context-menu.ts";
import CollectionSource from "../../features/collections/components/CollectionSource.vue";
import CollectionToolbar from "../../features/collections/components/CollectionToolbar.vue";
import DynamicBackground from "../../features/settings/components/DynamicBackground.vue";
import HeaderSearchPopover from "../../features/search/components/HeaderSearchPopover.vue";
import WindowTitlebar from "./WindowTitlebar.vue";
import { headerCallbacks } from "../header-discovery-port.ts";
import DsDialog from "../../shared/DsDialog.vue";
import CloseDialog from "./CloseDialog.vue";
import IntroDialog from "../../features/home/components/IntroDialog.vue";
import UpdateDialog from "../../features/home/components/UpdateDialog.vue";
import DsIconButton from "../../shared/DsIconButton.vue";
import DsPageHead from "../../shared/DsPageHead.vue";
import MobileMe from "../../features/account/components/MobileMe.vue";
import MobileLibrary from "../../features/library/components/MobileLibrary.vue";
import MobileNavBar from "./MobileNavBar.vue";
import MobileTabs from "./MobileTabs.vue";
import ResizeHotspots from "./ResizeHotspots.vue";
import Icon from "./Icon.vue";
import Sidebar from "./Sidebar.vue";
import { projectAudioQualityLabel } from "../../features/playback/playback-display-view.ts";
import { formatLocalDate } from "../../shared/timestamp.ts";
import { displaySongTitle, normalizeDisplayTitle, songTitle } from "../../shared/track-utils.ts";

const tokensHref = new URL("../../styles/tokens.css", import.meta.url).href;
installTrackColumnInitialization(initializeTrackColumns);

const searchColumns = ["uploader", "plays", "pubdate", "duration"] as const;
const playsColumns = ["plays", "duration"] as const;
const feedColumns = ["uploader", "plays", "duration"] as const;
const datedFeedColumns = ["uploader", "plays", "pubdate", "duration"] as const;
const recentColumns = ["uploader", "plays", "duration"] as const;
const libraryColumns = ["uploader", "added", "duration"] as const;
const collectionColumns = ["duration"] as const;

const props = defineProps<{
  /** 触屏系统和窄窗口才有；电脑的宽窗口为空，下面的手机部分都不渲染。 */
  mobile?: MobilePresentation | null;
  drawer: QueueDrawerView;
  drawerCallbacks: typeof queueDrawerCallbacks;
  contextMenu: TrackContextMenuState | null;
  batchBar: BatchBarModel | null;
  mainWindowRefs: typeof mainWindowRefs;
  draftBindings: typeof draftBindings;
  shell: ShellProjection;
  stages: ShellStages;
  sidebar: SidebarPresentation;
  maximized: boolean | null;
  background: DynamicBackgroundPresentation;
  foreground?: ImageForegroundPresentation | null;
  modals: RootModals;
  libraryCallbacks: typeof libraryCallbacks;
  pagesCallbacks: typeof pagesCallbacks;
  settingsControls: SettingsControls;
  settingsCallbacks: SettingsCallbacks;
  homeControls: HomeControls;
  pageCallbacks: PageCallbacks;
  lists: RootLists;
  snapshot: ApplicationSnapshot;
  callbacks: PlaybackCallbacks;
  collectionCallbacks: typeof collectionCallbacks;
  accountCallbacks: AccountCallbacks;
  playback: PlaybackControls;
}>();

const touchPlayer = isTouch();
// 触屏播放页盖住资料库时，避免切换整棵列表的 inert。焦点和读屏仍留在播放页。
const covered = computed(() => touchPlayer && props.snapshot.playbackDisplay.presentation.immersiveOpen);
function focusPlayer(): void {
  document.querySelector<HTMLElement>("#immersive-player .immersive-sheet")?.focus({ preventScroll: true });
}
const queueSource = computed(() => {
  const { queueSource, playlistId } = props.snapshot.playbackQueue;
  if (queueSource === "playlist") return props.snapshot.library.playlists.find(item => item.id === playlistId)?.name;
  const names: Record<string, string> = { favorites: "我喜欢的", recent: "最近播放", search: "搜索结果", collection: "合集" };
  return names[queueSource];
});
const currentBvid = computed(() => props.snapshot.playbackQueue.queue[props.snapshot.playbackQueue.currentIndex]?.bvid ?? "");
/** 还没搜索过，也没有上次的结果。 */
const searchIdle = computed(() => { const { search } = props.snapshot; return !search.results.length && !search.searchBusy && !search.requestKeyword && !search.view.alert; });
/** 「6 个视频 · 28 分钟 · 更新于 2026/12/23」；只读到一部分时不写总时长。 */
const collectionMeta = computed(() => {
  const { total, items, fullSnapshot } = props.snapshot.collection;
  return [`${total} 个视频`, items.length >= total && longDuration(items.reduce((sum, item) => sum + item.durationSeconds, 0)), fullSnapshot && `更新于 ${formatLocalDate(fullSnapshot.snapshot.fetchedAt)}`].filter(Boolean).join(" · ");
});
const recentCached = computed(() => props.snapshot.recent.items.filter(item => props.snapshot.recent.cached.has(item.bvid.toLowerCase())).length);
/** 首页里打开的栏目或频道。 */
const feed = computed(() => openFeed(props.snapshot));
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
function openFromAccount(target: "favorites" | "playlists" | "folders"): void {
  props.accountCallbacks.close();
  ({ favorites: props.pageCallbacks.openFavorites, playlists: props.pageCallbacks.openPlaylists, folders: props.pageCallbacks.browseFolders })[target]();
}
</script>
<template>
    <link rel="stylesheet" :href="tokensHref" />
    <DynamicBackground :model="background" />
    <div class="window-background-overlay" aria-hidden="true"></div>
    <WindowTitlebar :mobile="!!mobile" :data-image-region-scheme="snapshot.playbackDisplay.presentation.immersiveOpen ? undefined : foreground?.regions.titlebar"
      :maximized="maximized" :status="snapshot.playbackMessages.status" :error="snapshot.playbackMessages.notice.kind === 'error' && snapshot.playbackMessages.notice.visible"
      :model="snapshot.header" :history="snapshot.search.history" :library="snapshot.library" :hot="snapshot.home.ranking" :callbacks="headerCallbacks" :immersive="snapshot.playbackDisplay.presentation.immersiveOpen" :current-view="shell.currentView" />
    <div v-if="snapshot.settings.sync.exitSyncing" id="sync-exit-notice" role="status">正在同步，最多 10 秒…</div>
    <button v-if="snapshot.header.open && headerCallbacks && !snapshot.playbackDisplay.presentation.immersiveOpen && shell.currentView !== 'search'"
      class="header-search-scrim" type="button" tabindex="-1" aria-label="关闭即时搜索" @click="headerCallbacks.close" />
    <ResizeHotspots />
    <!-- 触屏上进度只更新播放条和播放页，下面的各页按自己用到的投影更新。 -->
    <div class="app-shell"
      :inert="!touchPlayer && snapshot.playbackDisplay.presentation.immersiveOpen"
      :aria-hidden="covered || undefined" :onFocusCapture="covered ? focusPlayer : undefined"
      :class="{'immersive-open':snapshot.playbackDisplay.presentation.immersiveOpen}">
      <Sidebar :wide="mobile?.wide" :data-image-region-scheme="foreground?.regions.sidebar" :model="sidebar" :current-view="shell.currentView" :playlists="snapshot.library.playlists" :selected-playlist-id="snapshot.library.selectedPlaylistId" :playlist-detail="snapshot.library.view.playlistDetail" :on-playlist="pageCallbacks.playlist" :on-folders="pageCallbacks.browseFolders" :folders-open="snapshot.library.view.biliFavoritesOpen" :sync="shell.sync" :on-sync="settingsCallbacks.syncNow" :account="snapshot.account" :on-account="accountCallbacks.open" />

      <main
        v-memo="[touchPlayer ? null : shell, mobile?.wide, mobile?.settingsSplit, (mobile?.depth ?? 0) > 1, mobile?.scrolled, lists, background, foreground, shell.libraryFilter, shell.homeDay, shell.searchRestored,
          snapshot.home, snapshot.header, snapshot.search, snapshot.library, snapshot.recent, snapshot.collection, snapshot.settings, snapshot.account,
          snapshot.playbackSettings, currentBvid, snapshot.playbackDisplay.sessionState]"
        :data-image-region-scheme="foreground?.regions.content" class="main-panel panel" :class="{ 'is-pushed': mobile && mobile.depth > 1, 'is-scrolled': mobile?.scrolled, 'queue-drawer-sliding': !touchPlayer && !drawer.stage.hidden, 'queue-drawer-open': !touchPlayer && drawer.stage.open, 'queue-drawer-reserved': !touchPlayer && (drawer.stage.opening || drawer.stage.open) }" aria-labelledby="queue-heading">
        <template v-if="touchPlayer && (snapshot.settings.theme === 'dynamic' || snapshot.settings.theme === 'image')">
          <DynamicBackground sticky class="page-edge-top" :model="background" />
          <DynamicBackground sticky class="page-edge-bottom" :model="background" />
        </template>
        <section id="view-home" :ref="node => mainWindowRefs.homeViewport(node as HTMLElement | null)" class="view" :class="{ 'is-active': shell.currentView === 'home', 'library-view library-search-view': feed }" :hidden="shell.currentView !== 'home'" :data-home-mode="shell.homeMode" :onScroll="shell.libraryFilter.scope.startsWith('home:') && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <div class="home-stage">
            <DsPageHead v-sync id="home-head" title-id="home-title" :title="shell.homeTitle" :meta="snapshot.home.aiHasKey !== null ? shell.homeGuestUpdated : shell.homeSubtitle" :hidden="snapshot.home.view.section !== null || snapshot.home.channelDetail">
              <HomeUpdateNotice :model="snapshot.home.update" :on-open="pageCallbacks.update" />
              <DsIconButton id="refresh-ranking-button" :button-ref="mainWindowRefs.refreshRankingButton" icon="refresh" label="刷新" :title="shell.homeRefreshTitle" :disabled="shell.homeRefreshDisabled" />
            </DsPageHead>

            <HomeHint v-if="snapshot.home.aiHasKey !== true" :main-window-refs="mainWindowRefs" :draft-bindings="draftBindings" :model="homeControls" :callbacks="pageCallbacks" />
            <section v-if="snapshot.home.aiHasKey === null" class="home-ranking-panel" aria-label="推荐列表">
              <div class="home-ranking-bar">
                <span id="home-list-label">{{ shell.homeList }}</span>
                <span class="home-ranking-hint">双击条目开始播放</span>
              </div>
              <p id="home-ranking-status" class="home-status-live" role="status" aria-live="polite">{{ shell.homeStatus }}</p>
              <p id="home-ranking-error" :ref="element => mainWindowRefs.homeRankingError(element as HTMLParagraphElement|null)" class="home-error" role="status" aria-live="polite">{{ shell.homeError }}</p>
              <button v-if="snapshot.home.view.content.kind === 'ranking' && !snapshot.home.ranking.length && snapshot.home.feed.ranking.notice" class="home-error" :disabled="snapshot.home.feed.ranking.busy || (snapshot.home.feed.ranking.restricted && snapshot.home.cooling)" @click="pageCallbacks.retryFeed('ranking')">{{ snapshot.home.feed.ranking.notice }}</button>
              <HomeSetupHint :model="homeControls" :callbacks="pageCallbacks" />
              <TrackTable
                list-id="home-ranking-list"
                list-label="推荐列表"
                list-class="ranking-list"
                :columns="playsColumns"
                :model="lists.home"
                :column-widths="trackColumnWidths"
                :column-drag="trackColumnDrag"
                :column-callbacks="trackColumnCallbacks"
              />
            </section>
            <template v-else>
              <p id="home-ranking-status" class="sr-only" role="status" aria-live="polite">{{ shell.homeStatus }}</p>
              <HomeDiscovery :home="snapshot.home" :active="shell.currentView === 'home'" :is-logged-in="!!accountMid(snapshot.account)" :on-login="accountCallbacks.open" :items="snapshot.recent.items" :library="snapshot.library" :day="shell.homeDay" :current-bvid="currentBvid" :playing="snapshot.playbackDisplay.sessionState === 'playing'" :list="feed && lists[feed]" :callbacks="pageCallbacks" :focus-refs="mainWindowRefs">
                <template #ai-feedback><HomeSetupHint :model="homeControls" :callbacks="pageCallbacks" /></template>
                <template #ai-input><HomeHint :main-window-refs="mainWindowRefs" :draft-bindings="draftBindings" :model="homeControls" :callbacks="pageCallbacks" /></template>
                <template #default="{ list, listId, title, play, empty }">
                  <TrackTable
                    v-if="list"
                    :key="listId"
                    :list-id="listId"
                    :list-label="title"
                    list-class="library-list"
                    surface-class="library-search-surface"
                    :columns="list.rows.some(row => row.showPubdate) ? datedFeedColumns : feedColumns"
                    :heading="title"
                    :on-play-all="() => play(false)"
                    :on-shuffle-play="() => play(true)"
                    :model="list"
                    :empty="empty ? { icon: 'music', title: empty } : undefined"
                    :filtered-model="lists.homeFiltered"
                    :filtering="shell.libraryFilter.scope.startsWith('home:') && Boolean(shell.libraryFilter.terms.length)"
                    filter-active
                    :filter-draft="shell.libraryFilter.draft"
                    :filter-query="shell.libraryFilter.query"
                    filter-placeholder="搜索这一页"
                    :filter-first-row="shell.libraryFilter.firstRow"
                    :filter-callbacks="libraryFilterCallbacks"
                    sticky
                    :backdrop="background"
                    :column-widths="trackColumnWidths"
                    :column-drag="trackColumnDrag"
                    :column-callbacks="trackColumnCallbacks"
                  />
                </template>
              </HomeDiscovery>
            </template>
          </div>
        </section>

        <section id="view-search" class="view" :class="{'is-active':shell.currentView === 'search'}" :hidden="shell.currentView !== 'search'">
          <DsPageHead v-sync title="搜索" class="search-head">
            <HeaderSearchPopover v-if="mobile && snapshot.header.ready && headerCallbacks" mobile :model="snapshot.header" :history="snapshot.search.history" :hot="snapshot.home.ranking" :library="snapshot.library" :callbacks="headerCallbacks" />
            <SearchForm :ranking="snapshot.home.ranking" :draft-bindings="draftBindings" :disabled="snapshot.search.view.buttonDisabled" :active="shell.currentView === 'search'" :idle="searchIdle" :search="snapshot.search" :callbacks="pageCallbacks" />
          </DsPageHead>
          <SearchIdle v-if="searchIdle && shell.currentView === 'search'" :history="snapshot.search.history" :ranking="snapshot.home.ranking" :fetched-at="snapshot.home.feed.ranking.fetchedAt" :day="shell.homeDay" :current-bvid="currentBvid" :playing="snapshot.playbackDisplay.sessionState === 'playing'" :favorites="snapshot.library.favoriteBvids" :callbacks="pageCallbacks" />
          <section class="search-results-panel" aria-label="搜索结果" :hidden="searchIdle">
              <div class="search-tools">
                <SearchTabs :tids="snapshot.search.tids" :sort="snapshot.search.sortMode" :active="shell.currentView === 'search'" :callbacks="pageCallbacks" />
                <p class="search-summary ds-caption">
                  <span v-if="mobile && snapshot.search.page && !snapshot.search.searchBusy && snapshot.search.displayed.keyword !== snapshot.header.query.trim()">当前列表 · {{ snapshot.search.displayed.keyword || "分区热门" }} · </span>
                  <span id="queue-count" :hidden="!!mobile && snapshot.search.searchBusy">{{ shell.queueCount }}</span>
                  <span v-if="shell.searchRestored" class="search-restored"> · {{ shell.searchRestored }}</span>
                  <span v-if="snapshot.search.displayed.account" title="游客没有搜到，或者被限制，这次用你的 B 站账号搜的"> · 用账号搜到</span>
                </p>
              </div>
              <h2 id="queue-heading" class="sr-only">搜索结果</h2>
              <p id="search-status" :class="mobile && snapshot.search.searchBusy ? 'search-notice ds-body' : 'sr-only'" role="status">{{ shell.searchStatus }}</p>
              <div v-if="shell.searchAlert || snapshot.search.restricted && !snapshot.search.account && accountMid(snapshot.account)" class="search-notice ds-body">
                <span v-if="shell.searchAlert" id="search-alert" role="status" aria-live="polite">{{ shell.searchAlert }}</span>
                <DsButton v-if="snapshot.search.restricted && !snapshot.search.account && accountMid(snapshot.account)" id="search-use-account" size="sm" @click="pageCallbacks.searchWithAccount">用账号搜索</DsButton>
              </div>
              <TrackTable
                list-id="search-results"
                list-label="搜索结果和播放队列"
                :columns="searchColumns"
                :model="lists.search"
                :empty="snapshot.search.searchBusy || shell.searchAlert ? undefined : { icon: 'search', title: '没有找到相关的歌', text: '换个词，或者改一下分区和类型再试。' }"
                :on-host="mainWindowRefs.searchResults"
                :column-widths="trackColumnWidths"
                :column-drag="trackColumnDrag"
                :column-callbacks="trackColumnCallbacks"
              />
              <DsButton v-sync v-if="snapshot.search.loadMoreFailed" id="search-retry-button" class="search-retry-button" :disabled="snapshot.search.cooldownRemaining > 0" @click="pageCallbacks.retrySearch">{{ snapshot.search.cooldownRemaining > 0 ? `加载失败，请约 ${snapshot.search.cooldownRemaining} 秒后重试` : "加载失败，点击重试" }}</DsButton>
          </section>
        </section>

        <section id="view-favorites" class="view library-view library-search-view" :class="{'is-active':shell.currentView === 'favorites'}" :hidden="shell.currentView !== 'favorites'" :onScroll="shell.libraryFilter.scope === 'favorites' && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <LibraryPageHeader v-sync
            source="资料库"
            title="我喜欢的"
            :count-text="shell.favoritesCount"
            count-id="favorites-count"
            :can-play="lists.favorites.rows.length > 0"
            :on-play-all="() => pageCallbacks.playFavorites(false)"
            :on-shuffle-play="() => pageCallbacks.playFavorites(true)"
            :cover-shown="shell.currentView === 'favorites'"
            :cover-rows="lists.favorites.rows"
            :cover-local-artwork="shell.libraryFilter.scope === 'favorites' && shell.libraryFilter.pauseLookups"
            status-id="favorites-status"
            :status-text="shell.favoritesStatus"
            :status-hidden="!snapshot.library.loadError"
          />
          <TrackTable
            list-id="favorites-list"
            list-label="我喜欢的"
            list-class="library-list"
            surface-class="library-search-surface"
            :columns="libraryColumns"
            heading="我喜欢的"
            :on-play-all="() => pageCallbacks.playFavorites(false)"
            :on-shuffle-play="() => pageCallbacks.playFavorites(true)"
            :model="lists.favorites"
            :empty="snapshot.library.loadError ? undefined : { icon: 'favorite', title: '还没有喜欢的歌', text: '听到喜欢的，点一下心形就会出现在这里。' }"
            :filtered-model="lists.favoritesFiltered"
            :filtering="shell.libraryFilter.scope === 'favorites' && Boolean(shell.libraryFilter.terms.length)"
            :filter-active="shell.currentView === 'favorites'"
            :filter-draft="shell.libraryFilter.draft"
            :filter-query="shell.libraryFilter.query"
            filter-placeholder="搜索我喜欢的"
            :filter-first-row="shell.libraryFilter.firstRow"
            :filter-callbacks="libraryFilterCallbacks"
            :sticky="true"
            :backdrop="background"
            :on-host="mainWindowRefs.favoritesList"
            :column-widths="trackColumnWidths"
            :column-drag="trackColumnDrag"
            :column-callbacks="trackColumnCallbacks"
          />
        </section>

        <section id="view-recent" class="view library-view library-search-view" :class="{'is-active':shell.currentView === 'recent'}" :hidden="shell.currentView !== 'recent'" :onScroll="shell.libraryFilter.scope === 'recent' && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <LibraryPageHeader v-sync
            head-class="recent-head"
            source="资料库"
            title="最近播放"
            :count-text="[tracksSummary(snapshot.recent.items), recentCached && `已缓存 ${recentCached} 首`].filter(Boolean).join(' · ')"
            :can-play="snapshot.recent.items.length > 0"
            :on-play-all="() => pageCallbacks.playRecentAll(false)"
            :on-shuffle-play="() => pageCallbacks.playRecentAll(true)"
            :cover-shown="shell.currentView === 'recent'"
            :cover-rows="lists.recent.rows"
            :cover-local-artwork="shell.libraryFilter.scope === 'recent' && shell.libraryFilter.pauseLookups"
          />
          <p v-if="snapshot.recent.error" class="search-status" role="status">{{ snapshot.recent.error }}</p>
          <p v-else-if="snapshot.recent.loading" class="search-status" role="status">正在读取播放记录…</p>
          <TrackTable
            list-id="recent-list"
            list-label="最近播放"
            surface-class="library-search-surface"
            :columns="recentColumns"
            heading="最近播放"
            :on-play-all="() => pageCallbacks.playRecentAll(false)"
            :on-shuffle-play="() => pageCallbacks.playRecentAll(true)"
            plays-label="播放时间"
            :model="lists.recent"
            :empty="snapshot.recent.error || snapshot.recent.loading ? undefined : { icon: 'history', title: '还没有播放记录', text: '听过的歌会按时间排在这里。' }"
            :filtered-model="lists.recentFiltered"
            :filtering="shell.libraryFilter.scope === 'recent' && Boolean(shell.libraryFilter.terms.length)"
            :filter-active="shell.currentView === 'recent'"
            :filter-draft="shell.libraryFilter.draft"
            :filter-query="shell.libraryFilter.query"
            filter-placeholder="搜索最近播放"
            :filter-first-row="shell.libraryFilter.firstRow"
            :filter-callbacks="libraryFilterCallbacks"
            :sticky="shell.currentView === 'recent'"
            :backdrop="background"
            :column-widths="trackColumnWidths"
            :column-drag="trackColumnDrag"
            :column-callbacks="trackColumnCallbacks"
          />
        </section>

        <section id="view-playlists" class="view library-view library-search-view" :class="{'is-active':shell.currentView === 'playlists'}" :hidden="shell.currentView !== 'playlists'" :onScroll="shell.libraryFilter.scope.startsWith('playlist:') && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <BiliFavoritesPage v-if="snapshot.library.view.biliFavoritesOpen" :library="snapshot.library" :rows="lists.directories.rows" :mid="accountMid(snapshot.account)" :callbacks="pageCallbacks" />
          <DsPageHead v-sync title="我的歌单" meta-id="playlists-status" :meta="shell.playlistsStatus || shell.playlistsMeta" :hidden="snapshot.library.view.playlistDetail || snapshot.library.view.biliFavoritesOpen">
            <LibraryFilterBar v-if="shell.currentView === 'playlists' && !snapshot.library.view.playlistDetail && !snapshot.library.view.biliFavoritesOpen" :draft="shell.libraryFilter.draft" :filtered="Boolean(shell.libraryFilter.terms.length)" :playlist-count="lists.directories.rows.length" :count="lists.playlistSearch.total ?? 0" placeholder="搜索歌单和歌曲" :callbacks="libraryFilterCallbacks" :show-total="false" />
            <PlaylistCreateActions :callbacks="pageCallbacks" />
          </DsPageHead>
          <div class="playlist-layout" :hidden="snapshot.library.view.biliFavoritesOpen">
            <div class="playlist-directory-surface" :class="{'playlist-directory-filtered':shell.libraryFilter.scope === 'playlists' && shell.libraryFilter.terms.length}" :hidden="snapshot.library.view.playlistDetail || shell.libraryFilter.scope === 'playlists' && Boolean(shell.libraryFilter.terms.length) && !lists.directories.rows.length">
              <h2 v-if="shell.libraryFilter.scope === 'playlists' && shell.libraryFilter.terms.length && lists.directories.rows.length" class="playlist-filter-heading">歌单</h2>
              <ListHost :shown="shell.currentView === 'playlists' && !snapshot.library.view.playlistDetail && !snapshot.library.view.biliFavoritesOpen" id="playlists-list" :on-host="mainWindowRefs.playlistsList" class="playlist-list" aria-label="歌单列表" :model="lists.directories" />
            </div>
            <section v-if="shell.libraryFilter.scope === 'playlists' && shell.libraryFilter.terms.length" class="playlist-song-results">
              <h2 class="playlist-filter-heading">歌单中的歌曲 {{ lists.playlistSearch.total ?? 0 }} 首</h2>
              <TrackTable
                v-if="lists.playlistSearch.rows.length"
                list-id="playlist-search-tracks"
                list-label="歌单中的歌曲"
                list-class="library-list"
                surface-class="library-search-surface"
                :columns="libraryColumns"
                :model="lists.playlistSearch"
                :backdrop="background"
                :column-widths="trackColumnWidths"
                :column-drag="trackColumnDrag"
                :column-callbacks="trackColumnCallbacks"
              />
              <LibraryFilterEmpty v-else-if="!lists.directories.rows.length" :query="shell.libraryFilter.query" :clear="libraryFilterCallbacks.clear" />
              <p v-if="(lists.playlistSearch.total ?? 0) > 200" class="library-filter-limit">仅显示前 200 首，请输入更具体的关键词</p>
            </section>
            <section class="playlist-detail" aria-label="歌单内容" :hidden="!snapshot.library.view.playlistDetail">
              <LibraryPageHeader v-sync
                head-class="playlist-detail-head"
                source="歌单"
                title-tag="h2"
                title-id="playlist-title"
                :title="shell.playlistTitle"
                count-id="playlist-meta"
                :count-text="shell.playlistMeta"
                :can-play="lists.playlist.rows.length > 0"
                :on-play-all="() => pageCallbacks.playPlaylist(false)"
                :on-shuffle-play="() => pageCallbacks.playPlaylist(true)"
                :cover-shown="shell.currentView === 'playlists' && snapshot.library.view.playlistDetail"
                :cover-rows="lists.playlist.rows"
                :cover-local-artwork="shell.libraryFilter.scope.startsWith('playlist:') && shell.libraryFilter.pauseLookups"
              >
                <template v-if="shell.playlistSource" #meta>
                  <PlaylistSource :source="shell.playlistSource" :paused="shell.linkPaused" :on-login="accountCallbacks.open" :refresh="snapshot.library.view.linkFeedback[snapshot.library.selectedPlaylistId]" :feedback="shell.playlistSourceFeedback" :callbacks="pageCallbacks" />
                </template>
                <template #extra-actions>
                  <PlaylistActions :visible="snapshot.library.playlists.length > 0" :callbacks="pageCallbacks" />
                </template>
              </LibraryPageHeader>
              <TrackTable
                list-id="playlist-tracks"
                list-label="歌单歌曲"
                list-class="library-list"
                surface-class="library-search-surface"
                :columns="libraryColumns"
                :heading="shell.playlistTitle"
                :on-play-all="() => pageCallbacks.playPlaylist(false)"
                :on-shuffle-play="() => pageCallbacks.playPlaylist(true)"
                :model="lists.playlist"
                :empty="snapshot.library.loadError ? undefined : { icon: 'music', title: '这个歌单还是空的', text: '在任何一首歌的「更多」里，点「加入歌单」。' }"
                :filtered-model="lists.playlistFiltered"
                :filtering="shell.libraryFilter.scope.startsWith('playlist:') && Boolean(shell.libraryFilter.terms.length)"
                :filter-active="shell.currentView === 'playlists' && snapshot.library.view.playlistDetail"
                :filter-draft="shell.libraryFilter.draft"
                :filter-query="shell.libraryFilter.query"
                filter-placeholder="搜索这个歌单"
                :filter-first-row="shell.libraryFilter.firstRow"
                :filter-callbacks="libraryFilterCallbacks"
                :sticky="true"
                :backdrop="background"
                :on-host="mainWindowRefs.playlistTracks"
                :column-widths="trackColumnWidths"
                :column-drag="trackColumnDrag"
                :column-callbacks="trackColumnCallbacks"
              />
            </section>
          </div>
        </section>

        <section v-if="snapshot.collection.active" id="view-collection" class="view library-view library-search-view is-active" :hidden="shell.currentView !== 'collection'" :onScroll="shell.libraryFilter.scope.startsWith('collection:') && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <DsButton variant="quiet" size="sm" class="home-feed-back" @click="collectionCallbacks.close"><Icon name="back" />返回</DsButton>
          <LibraryPageHeader v-sync
            head-class="collection-head"
            source="合集"
            :title="normalizeDisplayTitle(snapshot.collection.title)"
            :count-text="collectionMeta"
            :can-play="snapshot.collection.items.length > 0"
            :on-play-all="collectionCallbacks.playAll"
            :on-shuffle-play="collectionCallbacks.shufflePlay"
            :cover-shown="shell.currentView === 'collection'"
            :cover-rows="lists.collection.rows"
            :cover-local-artwork="shell.libraryFilter.scope.startsWith('collection:') && shell.libraryFilter.pauseLookups"
            :status-text="snapshot.collection.loading ? '正在加载…' : snapshot.collection.hasMore && !snapshot.collection.error ? `已加载 ${snapshot.collection.items.length} 个视频` : ''"
            :status-hidden="!snapshot.collection.loading && (!snapshot.collection.hasMore || !!snapshot.collection.error)"
          >
            <template #extra-actions>
              <CollectionToolbar :state="snapshot.collection" :favorited="snapshot.library.favorites.some(entry => entry.kind === 'collection' && entry.collectionId === snapshot.collection.fullSnapshot?.collectionId)" :callbacks="collectionCallbacks" />
            </template>
          </LibraryPageHeader>
          <CollectionSource :state="snapshot.collection" :callbacks="collectionCallbacks" />
          <TrackTable
            list-id="collection-results"
            list-label="合集视频列表"
            list-class="library-list"
            surface-class="library-search-surface"
            :columns="collectionColumns"
            :heading="normalizeDisplayTitle(snapshot.collection.title)"
            :on-play-all="collectionCallbacks.playAll"
            :on-shuffle-play="collectionCallbacks.shufflePlay"
            :model="lists.collection"
            :empty="snapshot.collection.error || snapshot.collection.loading ? undefined : { icon: 'music', title: '这个合集里没有视频' }"
            :filtered-model="lists.collectionFiltered"
            :filtering="shell.libraryFilter.scope.startsWith('collection:') && Boolean(shell.libraryFilter.terms.length)"
            :filter-active="shell.currentView === 'collection'"
            :filter-draft="shell.libraryFilter.draft"
            :filter-query="shell.libraryFilter.query"
            filter-placeholder="搜索这个合集"
            :filter-first-row="shell.libraryFilter.firstRow"
            :filter-callbacks="libraryFilterCallbacks"
            :sticky="true"
            :backdrop="background"
            :on-list-scroll="collectionCallbacks.scroll"
            :column-widths="trackColumnWidths"
            :column-drag="trackColumnDrag"
            :column-callbacks="trackColumnCallbacks"
          />
        </section>

        <section id="view-settings"
          v-memo="[shell.currentView === 'settings', mobile?.wide, mobile?.settingsSplit, snapshot.settings, settingsControls,
            shell.appearanceStatus, shell.purgeBusy, snapshot.playbackSettings, snapshot.home.update, snapshot.home.aiHasKey, snapshot.account,
            background, snapshot.library.favorites.length, snapshot.library.playlists.length, snapshot.recent.items.length, snapshot.recent.cached.size, shell.sync]"
          class="view settings-view" :class="{'is-active':shell.currentView === 'settings'}" :hidden="shell.currentView !== 'settings'">
          <SettingsPanel :surface-visible="snapshot.settings.session.panelOpen" :draft-bindings="draftBindings" :appearance-status="shell.appearanceStatus" :purge-busy="shell.purgeBusy" :state="snapshot.settings" :model="settingsControls" :callbacks="settingsCallbacks" :loudness="snapshot.playbackSettings.loudnessMode" :update="snapshot.home.update" :ai-configured="snapshot.home.aiHasKey === true" :account="snapshot.account" :split="mobile?.settingsSplit" :dynamic="background">
            <template v-if="mobile" #mobile><MobileMe :wide="mobile.wide" :selected="mobile.settingsSplit ? snapshot.settings.session.activeCategory : undefined" :snapshot="snapshot" :sync="shell.sync" :callbacks="pageCallbacks" :settings="settingsCallbacks" :on-account="accountCallbacks.open" /></template>
          </SettingsPanel>
        </section>

        <template v-if="mobile">
          <section id="view-library" class="view mobile-page" :class="{ 'is-active': shell.currentView === 'library' }" :hidden="shell.currentView !== 'library'">
            <MobileLibrary :library="snapshot.library" :recent="snapshot.recent" :lists="lists" :shown="shell.currentView === 'library'" :logged-in="!!accountMid(snapshot.account)" :theme="snapshot.settings.theme" :current-bvid="currentBvid" :playing="snapshot.playbackDisplay.sessionState === 'playing'" :callbacks="pageCallbacks" />
          </section>
        </template>
      </main>
      <MobileNavBar v-if="mobile" :nav="mobile" :on-back="() => { mobileBack(); }" />
    </div>
    <MobileTabs v-if="mobile" :inert="snapshot.playbackDisplay.presentation.immersiveOpen" :tab="mobile.tab" :on-tab="showMobileTab" />

    <Teleport v-if="batchBar" to="#app">
      <TrackBatchBar
        :count="batchBar.count"
        :on-add-to-playlist="batchBar.onAddToPlaylist"
        :on-add-to-queue="batchBar.onAddToQueue"
        :on-unfavorite="batchBar.onUnfavorite"
        :on-remove-from-playlist="batchBar.onRemoveFromPlaylist"
        :on-remove-from-history="batchBar.onRemoveFromHistory"
        :on-clear="batchBar.onClear"
      />
    </Teleport>
    <TrackContextMenu
      v-if="contextMenu"
      :key="contextMenu.id"
      :menu="contextMenu"
      :current-bvid="snapshot.playbackDisplay.currentTrack.bvid" :bar-bvid="snapshot.playbackDisplay.renderedTrack.actionTrack?.bvid ?? ''"
      :interactions="snapshot.interactions" :on-interact="accountCallbacks.interactions" :callbacks="callbacks" :mid="accountMid(snapshot.account)"
      :phone="mobile ? { quality: projectAudioQualityLabel(snapshot.playbackDisplay.audioQuality), track: snapshot.playbackDisplay.currentTrack.actionTrack, share: () => pageCallbacks.shareTrack(snapshot.playbackDisplay.currentTrack.bvid) } : undefined"
      :on-close="closeTrackContextMenu"
    />

    <InteractionDialog v-if="snapshot.interactions.dialog" :dialog="snapshot.interactions.dialog" :state="snapshot.interactions"
      :on-interact="accountCallbacks.interactions" />
    <ImmersivePlayer :loading="snapshot.search.playbackBusy" :embedded="touchPlayer" :queue-open="drawer.stage.open" :source-label="queueSource" :mobile="!!mobile && !mobile.wide" :touch="!!mobile" :on-queue="drawerCallbacks.toggle" :on-close-queue="drawerCallbacks.close" :page-number="snapshot.playbackQueue.currentPageIndex + 1" :audio-ready="snapshot.playbackRequest.activeAudioVersion === snapshot.playbackRequest.requestVersion" :interactions="snapshot.interactions" :account="accountCallbacks" :mid="accountMid(snapshot.account)" :theme="snapshot.settings.theme" :queue="snapshot.playbackQueue" :refs="mainWindowRefs" :draft-bindings="draftBindings" :lyrics="snapshot.lyricsDisplay" :display="snapshot.playbackDisplay" :controls="playback" :callbacks="callbacks" :video-mode="snapshot.video" :video-callbacks="videoCallbacks" :danmaku="snapshot.danmaku" :danmaku-callbacks="danmakuCallbacks" :stage="snapshot.stage" :stage-callbacks="stageCallbacks" />
    <PlaybackNotice :messages="snapshot.playbackMessages" :prompt="snapshot.collection.prompt" :on-expand="collectionCallbacks.open" :on-undo="callbacks.undo" />
    <IntroDialog v-if="snapshot.home.intro" :welcome="snapshot.home.intro.kind === 'welcome'" :from="snapshot.home.intro.from" :page="snapshot.home.intro.page"
      @page="settingsCallbacks.introPage" @close="settingsCallbacks.introPage(null)" @import="settingsCallbacks.introPage(null); settingsCallbacks.importData()"
      @notes="settingsCallbacks.introLink('notes')" @feedback="settingsCallbacks.introLink('feedback')" />
    <UpdateDialog v-if="snapshot.home.update.install?.visible" :version="snapshot.home.update.version ?? ''" :model="snapshot.home.update.install" :on-step="pageCallbacks.updateStep" />
    <CloseDialog v-if="snapshot.settings.closeAsking" :on-choose="settingsCallbacks.chooseClose" />
    <PlaybackFrozenDialog v-if="snapshot.playbackMessages.frozen" :on-close="callbacks.frozenClose" :on-settings="callbacks.frozenSettings" />
    <div v-if="mobile && !touchPlayer && !drawer.stage.hidden" v-scrim="drawerCallbacks.close" class="sheet-scrim" :class="{ 'is-open': drawer.stage.open }" @click="drawerCallbacks.close"></div>
    <Teleport to="#player-panel" :disabled="!touchPlayer">
      <QueueDrawer :embedded="touchPlayer" :current-track="snapshot.playbackDisplay.renderedTrack.actionTrack" :source-label="queueSource" :playback="mobile ? playback : undefined" :modes="callbacks" :model="drawer" :cached="snapshot.recent.cached" :callbacks="drawerCallbacks" :refs="mainWindowRefs" :data-image-region-scheme="touchPlayer ? undefined : foreground?.regions.queue" />
    </Teleport>
    <PlaybackBar :resume="touchPlayer && !!snapshot.playbackSession.pendingResume" :mobile="!!mobile" :inert="snapshot.playbackDisplay.presentation.immersiveOpen" :drawer="drawer" :drawer-callbacks="drawerCallbacks" :data-image-region-scheme="foreground?.regions.bar" :main-window-refs="mainWindowRefs" :hidden="shell.resultHidden" :display="snapshot.playbackDisplay" :settings="snapshot.playbackSettings" :queue="snapshot.playbackQueue" :controls="playback" :callbacks="callbacks" :status="snapshot.playbackMessages.status" :matched="snapshot.lyricsDisplay.resolvedTrack" />
    <AudioQualityMenu v-if="snapshot.playbackDisplay.audioQualityMenu && playerQualityRefs.button" :anchor="snapshot.playbackDisplay.presentation.immersiveOpen && playerQualityRefs.immersive || playerQualityRefs.button" :preference="snapshot.settings.audioQuality" :quality="snapshot.playbackDisplay.audioQuality" :on-choose="callbacks.qualityChoose" :on-close="callbacks.qualityClose" />

    <AccountDialog
      v-if="snapshot.account.dialogOpen"
      :account="snapshot.account"
      :counts="{ favorites: snapshot.library.favorites.length, playlists: snapshot.library.playlists.length, linked: snapshot.library.playlists.filter(playlist => playlist.linkedSource).length }"
      :on-open="openFromAccount"
      :callbacks="accountCallbacks"
      :mask-ref="bindAccountDialogRef"
    />

    <DsDialog
      id="library-modal"
      :class="{ 'is-confirmation': ['delete', 'purge', 'generic'].includes(snapshot.library.session.kind) }"
      panel-class="settings-panel panel library-modal-panel"
      :open="stages.library.open"
      :hidden="stages.library.hidden"
      title-id="library-modal-title"
      :title="shell.libraryTitle"
      subtitle-id="library-modal-subtitle"
      :subtitle="shell.librarySubtitle"
      close-button-id="close-library-modal-button"
      close-label="关闭"
      :mask-ref="mainWindowRefs.libraryModal"
      :close-button-ref="mainWindowRefs.closeLibraryModalButton"
      :revision="modals.library"
      :status="shell.libraryStatus"
    >
      <template #header-extra>
        <p v-if="modals.library?.kind === 'choose' && modals.library.data.track" class="modal-sub">加入单视频「{{ displaySongTitle(songTitle(modals.library.data.track)) }}」</p>
      </template>
      <div v-if="snapshot.library.session.open && modals.library?.kind === 'favoriteImport' && !modals.library.data.folder && !modals.library.data.found" class="import-options">
        <p class="ds-caption">普通导入读取公开收藏夹。关联歌单还支持 UP 主合集、系列链接，之后会自动更新。</p>
        <DsButton v-if="!accountMid(snapshot.account)" variant="quiet" @click="libraryCallbacks.onClose(); accountCallbacks.open()">登录浏览我的收藏夹与稍后再看</DsButton>
        <DsButton v-if="modals.library.data.mode !== 'linkOnly'" :disabled="modals.library.busy" @click="pageCallbacks.createLinked()">关联歌单</DsButton>
      </div>
      <div id="library-modal-body" :ref="element => mainWindowRefs.libraryModalBody(element as HTMLDivElement|null)" class="library-modal-body"><LibraryModalBody v-for="model in modals.library ? [modals.library] : []" v-bind="model" :key="model.key" v-bind.prop="libraryCallbacks" /></div>
      <template #footer>
        <p id="library-modal-status" class="appearance-status" role="status">{{ shell.libraryStatus }}</p>
      </template>
    </DsDialog>

    <DsDialog
      id="pages-modal"
      mask-class="modal settings-mask"
      panel-class="modal-card settings-panel panel pages-modal-card"
      :open="stages.pages.open"
      :hidden="stages.pages.hidden"
      title-id="pages-modal-title"
      described-by="pages-modal-sub"
      :title="shell.pagesTitle"
      close-button-id="pages-modal-close"
      :close-button-ref="mainWindowRefs.pagesModalClose"
      :mask-ref="mainWindowRefs.pagesModal"
      :revision="`${modals.pages?.key ?? ''}|${shell.pagesTitle}|${shell.pagesSub}|${shell.pagesStatus}|${shell.restoreHidden}|${shell.restoreDisabled}|${shell.restoreText}`"
    >
      <template #tools>
        <DsButton v-sync id="pages-modal-restore-all" :button-ref="mainWindowRefs.pagesModalRestoreAll" variant="quiet" size="sm" :hidden="shell.restoreHidden" :disabled="shell.restoreDisabled">{{ shell.restoreText }}</DsButton>
      </template>
      <div class="pages-summary">
        <span class="pick-cover"><CoverImage v-if="modals.pages" :src="modals.pages.modal.video.thumbnailUrl" bucket="wide" /></span>
        <span class="pick-copy"><strong>{{ modals.pages ? displaySongTitle(songTitle(modals.pages.modal.video)) || modals.pages.modal.video.bvid : '' }}</strong><small id="pages-modal-sub">{{ [shell.pagesSub, longDuration(modals.pages?.modal.pages.reduce((sum, page) => sum + page.durationSeconds, 0) ?? 0)].filter(Boolean).join(' · ') }}</small></span>
      </div>
      <p id="pages-modal-status" class="pages-modal-status ds-body" role="alert" aria-live="assertive">{{ shell.pagesStatus }}</p>
      <ul id="pages-modal-list" :ref="element => mainWindowRefs.pagesModalList(element as HTMLUListElement|null)" class="pages-list"><PagesList v-for="model in modals.pages ? [modals.pages] : []" v-bind="model" :key="model.key" v-bind.prop="pagesCallbacks" /></ul>
    </DsDialog>

    </template>
