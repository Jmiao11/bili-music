<script setup lang="ts">
import { computed, provide } from "vue";
import { accountMid } from "../../features/account/account-state.ts";
import { playerQualityRefs, type mainWindowRefs } from "../../platform/main-window-refs.ts";
import type { draftBindings } from "../../platform/draft-ports.ts";
import type { QueueDrawerView } from "../../features/playback/queue-drawer-view.ts";
import type { queueDrawerCallbacks } from "../../features/playback/queue-drawer.ts";
import type { ShellProjection } from "../shell-projection.ts";
import type { ShellStages, SidebarPresentation } from "../shell-stages.ts";
import type { DynamicBackgroundPresentation, ImageForegroundPresentation } from "../../features/settings/dynamic-background.ts";
import { observeFloatingSurface } from "../../features/settings/dynamic-background.ts";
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
import { playlistTone } from "../../features/library/cover-art.ts";
import SearchTabs from "../../features/search/components/SearchTabs.vue";
import SearchForm from "../../features/search/components/SearchForm.vue";
import LibraryFilterBar from "../../features/library/components/LibraryFilterBar.vue";
import LibraryFilterEmpty from "../../features/library/components/LibraryFilterEmpty.vue";
import { libraryFilterCallbacks } from "../../features/tracks/root-lists.ts";
import HomeSetupHint from "../../features/home/components/HomeSetupHint.vue";
import HomeHint from "../../features/home/components/HomeHint.vue";
import HomeUpdateNotice from "../../features/home/components/HomeUpdateNotice.vue";
import HomeDiscovery from "../../features/home/components/HomeDiscovery.vue";
import { homeFeeds } from "../../features/home/home-view.ts";
import QueueDrawer from "../../features/playback/components/QueueDrawer.vue";
import PlaybackBar from "../../features/playback/components/PlaybackBar.vue";
import AudioQualityMenu from "../../features/playback/components/AudioQualityMenu.vue";
import ImmersivePlayer from "../../features/immersive/components/ImmersivePlayer.vue";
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
import TrackContextMenu from "../../features/tracks/components/TrackContextMenu.vue";
import type { BatchBarModel, RootLists } from "../../features/tracks/root-lists.ts";
import { closeTrackContextMenu, type TrackContextMenuState } from "../../features/tracks/track-context-menu.ts";
import CollectionToolbar from "../../features/collections/components/CollectionToolbar.vue";
import DynamicBackground from "../../features/settings/components/DynamicBackground.vue";
import WindowTitlebar from "./WindowTitlebar.vue";
import { headerCallbacks } from "../header-discovery-port.ts";
import DsDialog from "../../shared/DsDialog.vue";
import ResizeHotspots from "./ResizeHotspots.vue";
import Icon from "./Icon.vue";
import Sidebar from "./Sidebar.vue";
import { displaySongTitle, normalizeDisplayTitle } from "../../shared/track-utils.ts";

const tokensHref = new URL("../../styles/tokens.css", import.meta.url).href;
installTrackColumnInitialization(initializeTrackColumns);

const searchColumns = ["plays", "pubdate", "duration"] as const;
const playsColumns = ["plays", "duration"] as const;
const libraryColumns = ["duration"] as const;

const props = defineProps<{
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

provide("floatingArtwork", computed(() => {
  const { settings } = props.snapshot;
  if (settings.theme === "image" && props.foreground && settings.background?.dataUrl) return "image";
  if (settings.theme === "dynamic" && props.background.artworks?.[props.background.front]) return "dynamic";
}));
provide("popoverBackground", computed(() => {
  const theme = props.snapshot.settings.theme;
  return theme === "image" || theme === "dynamic" ? props.background : undefined;
}));
</script>
<template>
    <link rel="stylesheet" :href="tokensHref" />
    <DynamicBackground :model="background" />
    <div class="window-background-overlay" aria-hidden="true"></div>
    <WindowTitlebar :data-image-region-scheme="snapshot.playbackDisplay.presentation.immersiveOpen ? undefined : foreground?.regions.titlebar"
      :maximized="maximized" :status="snapshot.playbackMessages.status" :error="snapshot.playbackMessages.notice.kind === 'error' && snapshot.playbackMessages.notice.visible"
      :model="snapshot.header" :history="snapshot.search.history" :library="snapshot.library" :hot="snapshot.home.ranking" :callbacks="headerCallbacks" :immersive="snapshot.playbackDisplay.presentation.immersiveOpen" :current-view="shell.currentView" />
    <div v-if="snapshot.settings.sync.exitSyncing" id="sync-exit-notice" role="status">正在同步，最多 10 秒…</div>
    <button v-if="snapshot.header.open && headerCallbacks && !snapshot.playbackDisplay.presentation.immersiveOpen && shell.currentView !== 'search'"
      class="header-search-scrim" type="button" tabindex="-1" aria-label="关闭即时搜索" @click="headerCallbacks.close" />
    <ResizeHotspots />
    <div class="app-shell" :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" :class="{'immersive-open':snapshot.playbackDisplay.presentation.immersiveOpen}">
      <Sidebar :data-image-region-scheme="foreground?.regions.sidebar" :model="sidebar" :current-view="shell.currentView" :playlists="snapshot.library.playlists" :selected-playlist-id="snapshot.library.selectedPlaylistId" :playlist-detail="snapshot.library.view.playlistDetail" :on-playlist="pageCallbacks.playlist" :on-folders="pageCallbacks.browseFolders" :folders-open="snapshot.library.view.biliFavoritesOpen" :sync="shell.sync" :on-sync="settingsCallbacks.syncNow" :account="snapshot.account" :on-account="accountCallbacks.open" />

      <main :data-image-region-scheme="foreground?.regions.content" class="main-panel panel" :class="{ 'queue-drawer-sliding': !drawer.stage.hidden, 'queue-drawer-open': drawer.stage.open, 'queue-drawer-reserved': drawer.stage.opening || drawer.stage.open }" aria-labelledby="queue-heading">
        <section id="view-home" :ref="node => mainWindowRefs.homeViewport(node as HTMLElement | null)" class="view" :class="{'is-active':shell.currentView === 'home','needs-setup':shell.homeNeedsSetup}" :hidden="shell.currentView !== 'home'" :data-home-mode="shell.homeMode">
          <div class="home-stage">
            <header class="home-head" :hidden="snapshot.home.view.section !== null || snapshot.home.channelDetail">
              <div class="home-title-block">
                <div class="home-title-copy">
                  <span id="home-source-label" class="home-source-label" hidden>{{ shell.homeSource }}</span>
                  <h1 id="home-title">{{ shell.homeTitle }}</h1>
                  <p v-if="snapshot.home.aiHasKey !== null ? shell.homeGuestUpdated : shell.homeSubtitle" class="home-subtitle">{{ snapshot.home.aiHasKey !== null ? shell.homeGuestUpdated : shell.homeSubtitle }}</p>
                </div>
              </div>
              <div class="home-actions">
                <HomeUpdateNotice :model="snapshot.home.update" :on-open="pageCallbacks.update" />
                <span id="home-cache-note" class="home-cache-note" hidden>{{ shell.homeCache }}</span>
                <button id="refresh-ranking-button" :ref="element => mainWindowRefs.refreshRankingButton(element as HTMLButtonElement|null)" :title="shell.homeRefreshTitle" :disabled="shell.homeRefreshDisabled" class="ds-btn ds-body home-refresh-button" type="button">刷新</button>
              </div>
            </header>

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
              <HomeDiscovery :is-logged-in="!!accountMid(snapshot.account)" :home="snapshot.home" :items="snapshot.recent.items" :library="snapshot.library" :day="shell.homeDay" :current-bvid="snapshot.playbackQueue.currentIndex >= 0 ? snapshot.playbackQueue.queue[snapshot.playbackQueue.currentIndex]?.bvid ?? '' : ''" :playing="snapshot.playbackDisplay.sessionState === 'playing'" :list="snapshot.home.view.section === null ? null : lists[snapshot.home.view.section === 'ranking' || snapshot.home.view.section === 'ai' ? 'home' : snapshot.home.view.section]" :callbacks="pageCallbacks" :focus-refs="mainWindowRefs">
                <template #ai-feedback><HomeSetupHint :model="homeControls" :callbacks="pageCallbacks" /></template>
                <template #ai-input><HomeHint :main-window-refs="mainWindowRefs" :draft-bindings="draftBindings" :model="homeControls" :callbacks="pageCallbacks" /></template>
                <template #default="{list, source}">
                  <TrackTable
                    v-if="list"
                    :list-id="homeFeeds[source].listId"
                    :list-label="homeFeeds[source].title"
                    list-class="ranking-list"
                    surface-class="home-feed-tracks"
                    :columns="playsColumns"
                    :model="list"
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
          <div class="search-stage">
            <section class="search-command-panel" aria-label="搜索控制">
              <div class="search-command-head">
                <div class="search-command-copy">
                  <h1>搜索音乐</h1>
                  <p>输入关键词查找 B站音乐区内容，粘贴 BV 号可直接进入播放链路。</p>
                </div>
              </div>

              <SearchForm :ranking="snapshot.home.ranking" :draft-bindings="draftBindings" :disabled="snapshot.search.view.buttonDisabled" :active="shell.currentView === 'search'" :search="snapshot.search" :callbacks="pageCallbacks" />
            </section>

            <section class="search-results-panel" aria-label="搜索结果">
              <SearchTabs :tids="snapshot.search.tids" :sort="snapshot.search.sortMode" :active="shell.currentView === 'search'" :logged-in="!!accountMid(snapshot.account)" :account="snapshot.search.account" :callbacks="pageCallbacks" />

              <p v-if="shell.searchAlert" id="search-alert" class="search-status search-alert" role="status" aria-live="polite">{{ shell.searchAlert }}</p>
              <button v-if="snapshot.search.restricted && !snapshot.search.account && accountMid(snapshot.account)" id="search-use-account" class="ds-btn ds-btn--sm ds-label" type="button" @click="pageCallbacks.searchAccount(true)">改用账号搜索</button>

              <header class="list-head search-results-head">
                <div>
                  <h1 id="queue-heading">搜索结果</h1>
                  <p id="search-status" class="search-status" role="status">{{ shell.searchStatus }}</p>
                </div>
                <span id="queue-count" class="queue-count">{{ shell.queueCount }}</span>
              </header>

              <p v-if="shell.searchRestored" class="search-restored">{{ shell.searchRestored }}</p>
              <TrackTable
                list-id="search-results"
                list-label="搜索结果和播放队列"
                :columns="searchColumns"
                :model="lists.search"
                :on-host="mainWindowRefs.searchResults"
                :column-widths="trackColumnWidths"
                :column-drag="trackColumnDrag"
                :column-callbacks="trackColumnCallbacks"
              />
              <button v-if="snapshot.search.loadMoreFailed" id="search-retry-button" class="ds-btn ds-body search-retry-button" type="button" :disabled="snapshot.search.cooldownRemaining > 0" @click="pageCallbacks.retrySearch">{{ snapshot.search.cooldownRemaining > 0 ? `加载失败，请约 ${snapshot.search.cooldownRemaining} 秒后重试` : "加载失败，点击重试" }}</button>
            </section>
          </div>
        </section>

        <section id="view-favorites" class="view library-view library-search-view" :class="{'is-active':shell.currentView === 'favorites'}" :hidden="shell.currentView !== 'favorites'" :onScroll="shell.libraryFilter.scope === 'favorites' && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <LibraryPageHeader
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
            cover-tone="pink"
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
            :model="lists.favorites"
            :filtered-model="lists.favoritesFiltered"
            :filtering="shell.libraryFilter.scope === 'favorites' && Boolean(shell.libraryFilter.terms.length)"
            :filter-active="shell.currentView === 'favorites'"
            :filter-draft="shell.libraryFilter.draft"
            :filter-query="shell.libraryFilter.query"
            filter-placeholder="在我喜欢的歌曲中搜索"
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
          <LibraryPageHeader
            head-class="recent-head"
            source="资料库"
            title="最近播放"
            :count-text="`${snapshot.recent.items.length} 首`"
            :can-play="snapshot.recent.items.length > 0"
            :on-play-all="() => pageCallbacks.playRecentAll(false)"
            :on-shuffle-play="() => pageCallbacks.playRecentAll(true)"
            :cover-shown="shell.currentView === 'recent'"
            :cover-rows="lists.recent.rows"
            :cover-local-artwork="shell.libraryFilter.scope === 'recent' && shell.libraryFilter.pauseLookups"
            cover-tone="blue"
          />
          <p v-if="snapshot.recent.error" class="search-status" role="status">{{ snapshot.recent.error }}</p>
          <p v-else-if="snapshot.recent.loading" class="search-status" role="status">正在读取播放记录…</p>
          <p v-else-if="!snapshot.recent.items.length" class="recent-empty">还没有播放记录</p>
          <TrackTable
            list-id="recent-list"
            list-label="最近播放"
            surface-class="library-search-surface"
            :columns="playsColumns"
            plays-label="播放时间"
            :model="lists.recent"
            :filtered-model="lists.recentFiltered"
            :filtering="shell.libraryFilter.scope === 'recent' && Boolean(shell.libraryFilter.terms.length)"
            :filter-active="shell.currentView === 'recent'"
            :filter-draft="shell.libraryFilter.draft"
            :filter-query="shell.libraryFilter.query"
            filter-placeholder="在最近播放中搜索"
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
          <BiliFavoritesPage v-if="snapshot.library.view.biliFavoritesOpen" :library="snapshot.library" :mid="accountMid(snapshot.account)" :callbacks="pageCallbacks" />
          <header class="list-head library-head" :hidden="snapshot.library.view.playlistDetail || snapshot.library.view.biliFavoritesOpen">
            <div>
              <h1>我的歌单</h1>
              <p id="playlists-status" class="search-status" role="status" :hidden="!shell.playlistsStatus">{{ shell.playlistsStatus }}</p>
            </div>
            <PlaylistCreateActions :callbacks="pageCallbacks" />
          </header>
          <LibraryFilterBar :backdrop="background" v-if="shell.currentView === 'playlists' && !snapshot.library.view.playlistDetail && !snapshot.library.view.biliFavoritesOpen" :draft="shell.libraryFilter.draft" :filtered="Boolean(shell.libraryFilter.terms.length)" :playlist-count="lists.directories.rows.length" :count="shell.libraryFilter.terms.length ? lists.playlistSearch.total ?? 0 : snapshot.library.playlists.reduce((sum, playlist) => sum + playlist.items.length, 0)" placeholder="搜索歌单和歌曲" :callbacks="libraryFilterCallbacks" :show-total="snapshot.library.playlists.length > 0" />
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
              <LibraryPageHeader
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
                :cover-tone="playlistTone(snapshot.library.selectedPlaylistId)"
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
                :model="lists.playlist"
                :filtered-model="lists.playlistFiltered"
                :filtering="shell.libraryFilter.scope.startsWith('playlist:') && Boolean(shell.libraryFilter.terms.length)"
                :filter-active="shell.currentView === 'playlists' && snapshot.library.view.playlistDetail"
                :filter-draft="shell.libraryFilter.draft"
                :filter-query="shell.libraryFilter.query"
                filter-placeholder="在歌单中搜索"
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
          <button type="button" class="home-feed-back ds-btn ds-btn--sm ds-btn--quiet ds-body" @click="collectionCallbacks.close"><Icon name="chevronLeft" :size="14" />返回</button>
          <LibraryPageHeader
            head-class="collection-head"
            source="合集"
            :title="normalizeDisplayTitle(snapshot.collection.title)"
            :count-text="`${snapshot.collection.total} 个视频`"
            :can-play="snapshot.collection.items.length > 0"
            :on-play-all="collectionCallbacks.playAll"
            :on-shuffle-play="collectionCallbacks.shufflePlay"
            :cover-shown="shell.currentView === 'collection'"
            :cover-rows="lists.collection.rows"
            :cover-local-artwork="shell.libraryFilter.scope.startsWith('collection:') && shell.libraryFilter.pauseLookups"
            cover-tone="purple"
            :status-text="snapshot.collection.error || (snapshot.collection.loading ? '正在加载…' : snapshot.collection.hasMore ? `已加载 ${snapshot.collection.items.length} 个视频` : '没有更多了')"
          />
          <CollectionToolbar :state="snapshot.collection" :favorited="snapshot.library.favorites.some(entry => entry.kind === 'collection' && entry.collectionId === snapshot.collection.fullSnapshot?.collectionId)" :callbacks="collectionCallbacks" />
          <button v-if="snapshot.collection.error" type="button" class="ds-btn ds-body" @click="collectionCallbacks.retry">重试</button>
          <TrackTable
            list-id="collection-results"
            list-label="合集视频列表"
            list-class="library-list"
            surface-class="library-search-surface"
            :columns="libraryColumns"
            :model="lists.collection"
            :filtered-model="lists.collectionFiltered"
            :filtering="shell.libraryFilter.scope.startsWith('collection:') && Boolean(shell.libraryFilter.terms.length)"
            :filter-active="shell.currentView === 'collection'"
            :filter-draft="shell.libraryFilter.draft"
            :filter-query="shell.libraryFilter.query"
            filter-placeholder="在合集中搜索"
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

        <section id="view-settings" class="view settings-view" :class="{'is-active':shell.currentView === 'settings'}" :hidden="shell.currentView !== 'settings'">
          <SettingsPanel :surface-visible="snapshot.settings.session.panelOpen" :on-geometry="observeFloatingSurface" :background="background" :draft-bindings="draftBindings" :appearance-status="shell.appearanceStatus" :purge-busy="shell.purgeBusy" :state="snapshot.settings" :model="settingsControls" :callbacks="settingsCallbacks" :normalization="snapshot.playbackSettings.normalizationEnabled" :normalization-version="snapshot.playbackSettings.view.enabledVersion" :update="snapshot.home.update" :ai-configured="snapshot.home.aiHasKey === true" :account="snapshot.account" />
        </section>
      </main>
    </div>

    <Teleport v-if="batchBar" to="#app">
      <TrackBatchBar
        :count="batchBar.count"
        :on-add-to-playlist="batchBar.onAddToPlaylist"
        :on-add-to-queue="batchBar.onAddToQueue"
        :on-unfavorite="batchBar.onUnfavorite"
        :on-remove-from-playlist="batchBar.onRemoveFromPlaylist"
        :on-clear="batchBar.onClear"
      />
    </Teleport>
    <TrackContextMenu
      v-if="contextMenu"
      :key="contextMenu.id"
      :menu="contextMenu"
      :current-bvid="snapshot.playbackDisplay.currentTrack.bvid" :bar-bvid="snapshot.playbackDisplay.renderedTrack.actionTrack?.bvid ?? ''"
      :interactions="snapshot.interactions" :on-interact="accountCallbacks.interactions" :callbacks="callbacks" :mid="accountMid(snapshot.account)"
      :on-close="closeTrackContextMenu"
    />

    <InteractionDialog v-if="snapshot.interactions.dialog" :dialog="snapshot.interactions.dialog" :state="snapshot.interactions"
      :on-interact="accountCallbacks.interactions" :background="background" :theme="snapshot.settings.theme" :on-geometry="observeFloatingSurface" />
    <ImmersivePlayer :page-number="snapshot.playbackQueue.currentPageIndex + 1" :audio-ready="snapshot.playbackRequest.activeAudioVersion === snapshot.playbackRequest.requestVersion" :interactions="snapshot.interactions" :account="accountCallbacks" :mid="accountMid(snapshot.account)" :style="snapshot.settings.theme === 'dynamic' && background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" :draft-bindings="draftBindings" :lyrics="snapshot.lyricsDisplay" :display="snapshot.playbackDisplay" :controls="playback" :callbacks="callbacks" />
    <PlaybackNotice :on-geometry="observeFloatingSurface" :surface-style="background.surfaces?.notice" :background="background" :theme="snapshot.settings.theme" :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" :messages="snapshot.playbackMessages" :prompt="snapshot.collection.prompt" :on-expand="collectionCallbacks.open" :on-restart="callbacks.restart" />
    <QueueDrawer :model="drawer" :callbacks="drawerCallbacks" :refs="mainWindowRefs" :data-image-region-scheme="foreground?.regions.queue" />
    <PlaybackBar :drawer="drawer" :drawer-callbacks="drawerCallbacks" :data-image-region-scheme="foreground?.regions.bar" :main-window-refs="mainWindowRefs" :hidden="shell.resultHidden" :display="snapshot.playbackDisplay" :settings="snapshot.playbackSettings" :queue="snapshot.playbackQueue" :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" :controls="playback" :callbacks="callbacks" :status="snapshot.playbackMessages.status" />
    <AudioQualityMenu v-if="snapshot.playbackDisplay.audioQualityMenu && playerQualityRefs.button" :anchor="playerQualityRefs.button" :preference="snapshot.settings.audioQuality" :available-audio-ids="snapshot.playbackDisplay.audioQuality.availableAudioIds" :on-choose="callbacks.qualityChoose" :on-close="callbacks.qualityClose" />

    <AccountDialog
      v-if="snapshot.account.dialogOpen"
      :account="snapshot.account"
      :callbacks="accountCallbacks"
      :mask-ref="bindAccountDialogRef"
      :cover-color="background.palettes[background.front]?.[0]"
      :surface-style="background.surfaces?.account"
      :show-backdrop="snapshot.settings.theme === 'image' || snapshot.settings.theme === 'dynamic'"
      :background="background"
      :on-geometry="observeFloatingSurface"
    />

    <DsDialog
      id="library-modal"
      panel-class="settings-panel panel library-modal-panel"
      :open="stages.library.open"
      :hidden="stages.library.hidden"
      title-id="library-modal-title"
      :title="shell.libraryTitle"
      subtitle-id="library-modal-subtitle"
      :subtitle="shell.librarySubtitle"
      close-button-id="close-library-modal-button"
      close-label="关闭"
      :cover-color="background.palettes[background.front]?.[0]"
      :surface-style="background.surfaces?.library"
      :show-backdrop="!stages.library.hidden && (snapshot.settings.theme === 'image' || snapshot.settings.theme === 'dynamic')"
      :background="background"
      :on-geometry="observeFloatingSurface"
      :mask-ref="mainWindowRefs.libraryModal"
      :close-button-ref="mainWindowRefs.closeLibraryModalButton"
      :revision="modals.library"
      :status="shell.libraryStatus"
    >
      <template #header-extra>
        <p v-if="modals.library?.kind === 'choose' && modals.library.data.track" class="modal-sub">加入单视频「{{ displaySongTitle(modals.library.data.track.title) }}」</p>
      </template>
      <div v-if="snapshot.library.session.open && modals.library?.kind === 'favoriteImport' && !modals.library.data.folder && !modals.library.data.firstPage" class="import-options">
        <p class="ds-caption">普通导入读取公开收藏夹。关联歌单还支持 UP 主合集、系列链接，之后会自动更新。</p>
        <button v-if="!accountMid(snapshot.account)" type="button" class="ds-btn ds-btn--quiet ds-caption" @click="libraryCallbacks.onClose(); accountCallbacks.open()">登录浏览我的收藏夹与稍后再看</button>
        <button v-if="modals.library.data.mode !== 'linkOnly'" type="button" class="ds-btn ds-body" :disabled="modals.library.busy" @click="pageCallbacks.createLinked()">关联歌单</button>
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
      :show-header="false"
      :cover-color="background.palettes[background.front]?.[0]"
      :surface-style="background.surfaces?.pages"
      :show-backdrop="!stages.pages.hidden && (snapshot.settings.theme === 'image' || snapshot.settings.theme === 'dynamic')"
      :background="background"
      :on-geometry="observeFloatingSurface"
      :mask-ref="mainWindowRefs.pagesModal"
      :revision="`${modals.pages?.key ?? ''}|${shell.pagesTitle}|${shell.pagesSub}|${shell.pagesStatus}|${shell.restoreHidden}|${shell.restoreDisabled}|${shell.restoreText}`"
    >
      <template #header>
        <div class="pages-modal-heading">
          <h2 id="pages-modal-title">{{ shell.pagesTitle }}</h2>
          <button id="pages-modal-restore-all" :ref="element => mainWindowRefs.pagesModalRestoreAll(element as HTMLButtonElement|null)" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :hidden="shell.restoreHidden" :disabled="shell.restoreDisabled">{{ shell.restoreText }}</button>
        </div>
      </template>
      <p id="pages-modal-sub" class="modal-sub">{{ shell.pagesSub }}</p>
      <p id="pages-modal-status" class="pages-modal-status" role="alert" aria-live="assertive">{{ shell.pagesStatus }}</p>
      <ul id="pages-modal-list" :ref="element => mainWindowRefs.pagesModalList(element as HTMLUListElement|null)" class="pages-list"><PagesList v-for="model in modals.pages ? [modals.pages] : []" v-bind="model" :key="model.key" v-bind.prop="pagesCallbacks" /></ul>
      <template #footer>
        <div class="modal-actions">
          <button id="pages-modal-close" :ref="element => mainWindowRefs.pagesModalClose(element as HTMLButtonElement|null)" class="ds-btn ds-btn--sm ds-caption" type="button">关闭</button>
        </div>
      </template>
    </DsDialog>

    </template>
