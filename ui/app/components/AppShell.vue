<script setup lang="ts">
import type {mainWindowRefs} from "../../platform/main-window-refs.ts";
import type {draftBindings} from "../../platform/draft-ports.ts";
import type { QueueDrawerView } from "../../features/playback/queue-drawer-view.ts";
import type { queueDrawerCallbacks } from "../../features/playback/queue-drawer.ts";
import type { ShellProjection } from "../shell-projection.ts";
import type { ShellStages,SidebarPresentation } from "../shell-stages.ts";
import type { ImageForegroundPresentation } from "../../features/settings/dynamic-background.ts";
import { observeFloatingSurface } from "../../features/settings/dynamic-background.ts";
import type { DynamicBackgroundPresentation } from "../../features/settings/dynamic-background.ts";
import type { RootModals } from "../root-modals.ts";
import type { libraryCallbacks, pagesCallbacks } from "../root-modals.ts";
import TrackColumns from "../../features/tracks/components/TrackColumns.vue";
import { initializeTrackColumns, trackColumnWidths, trackColumnDrag, trackColumnCallbacks } from "../track-columns.ts";
import { installTrackColumnInitialization } from "../../features/settings/root-settings.ts";
import PagesList from "../../features/pages/components/PagesList.vue";
import LibraryModalBody from "../../features/library/components/LibraryModalBody.vue";
import SettingsPanel from "../../features/settings/components/SettingsPanel.vue";
import type {SettingsControls} from "../../features/settings/settings-controls.ts";
import type {SettingsCallbacks} from "../../features/settings/root-settings.ts";
import PlaylistActions from "../../features/library/components/PlaylistActions.vue";
import PlaylistCreateActions from "../../features/library/components/PlaylistCreateActions.vue";
import PlaylistSource from "../../features/library/components/PlaylistSource.vue";
import { playlistTone } from "../../features/library/cover-art.ts";
import LibraryCover from "../../features/library/components/LibraryCover.vue";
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
import ListHost from "../../features/tracks/components/ListHost.vue";
import CollectionToolbar from "../../features/collections/components/CollectionToolbar.vue";
import type { RootLists } from "../../features/tracks/root-lists.ts";
import FloatingBackdrop from "../../features/settings/components/FloatingBackdrop.vue";
import DynamicBackground from "../../features/settings/components/DynamicBackground.vue";
import WindowTitlebar from "./WindowTitlebar.vue";
import { headerCallbacks } from "../header-discovery-port.ts";
import ResizeHotspots from "./ResizeHotspots.vue";
import Sidebar from "./Sidebar.vue";
const tokensHref = new URL("../../styles/tokens.css", import.meta.url).href;
installTrackColumnInitialization(initializeTrackColumns);

defineProps<{drawer:QueueDrawerView; drawerCallbacks:typeof queueDrawerCallbacks;mainWindowRefs:typeof mainWindowRefs;draftBindings:typeof draftBindings;shell:ShellProjection; stages:ShellStages;sidebar:SidebarPresentation;maximized:boolean|null;background:DynamicBackgroundPresentation;foreground?:ImageForegroundPresentation|null; modals:RootModals; libraryCallbacks:typeof libraryCallbacks; pagesCallbacks:typeof pagesCallbacks; settingsControls:SettingsControls;settingsCallbacks:SettingsCallbacks;homeControls: HomeControls; pageCallbacks: PageCallbacks; lists: RootLists; snapshot: ApplicationSnapshot; callbacks: PlaybackCallbacks; collectionCallbacks:typeof collectionCallbacks; playback: PlaybackControls }>();
</script>
<template>
    <link rel="stylesheet" :href="tokensHref" />
    <DynamicBackground :model="background" />
    <div class="window-background-overlay" aria-hidden="true"></div>
    <WindowTitlebar :data-image-region-scheme="snapshot.playbackDisplay.presentation.immersiveOpen ? undefined : foreground?.regions.titlebar"
      :maximized="maximized" :status="snapshot.playbackMessages.status" :error="snapshot.playbackMessages.notice.kind === 'error' && snapshot.playbackMessages.notice.visible"
      :model="snapshot.header" :history="snapshot.search.history" :library="snapshot.library" :hot="snapshot.home.ranking" :callbacks="headerCallbacks" :immersive="snapshot.playbackDisplay.presentation.immersiveOpen" />
    <div v-if="snapshot.settings.sync.exitSyncing" id="sync-exit-notice" role="status">正在同步，最多 10 秒…</div>
    <button v-if="snapshot.header.open && headerCallbacks && !snapshot.playbackDisplay.presentation.immersiveOpen"
      class="header-search-scrim" type="button" tabindex="-1" aria-label="关闭即时搜索" @click="headerCallbacks.close" />
    <ResizeHotspots />
    <div class="app-shell" :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" :class="{'immersive-open':snapshot.playbackDisplay.presentation.immersiveOpen}">
      <Sidebar :data-image-region-scheme="foreground?.regions.sidebar" :model="sidebar" :current-view="shell.currentView" :playlists="snapshot.library.playlists" :selected-playlist-id="snapshot.library.selectedPlaylistId" :playlist-detail="snapshot.library.view.playlistDetail" :on-playlist="pageCallbacks.playlist" :sync="shell.sync" :on-sync="settingsCallbacks.syncNow" />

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
                <span class="home-ranking-hint">点击条目开始播放</span>
              </div>
              <p id="home-ranking-status" class="home-status-live" role="status" aria-live="polite">{{ shell.homeStatus }}</p>
              <p id="home-ranking-error" :ref="element => mainWindowRefs.homeRankingError(element as HTMLParagraphElement|null)" class="home-error" role="status" aria-live="polite">{{ shell.homeError }}</p>
              <button v-if="snapshot.home.view.content.kind === 'ranking' && !snapshot.home.ranking.length && snapshot.home.feed.ranking.notice" class="home-error" :disabled="snapshot.home.feed.ranking.busy || (snapshot.home.feed.ranking.restricted && snapshot.home.cooling)" @click="pageCallbacks.retryFeed('ranking')">{{ snapshot.home.feed.ranking.notice }}</button>
              <HomeSetupHint :model="homeControls" :callbacks="pageCallbacks" />
              <div class="track-surface">
                <TrackColumns list="home-ranking-list" :widths="trackColumnWidths" :drag="trackColumnDrag" :callbacks="trackColumnCallbacks" />
                <ListHost id="home-ranking-list" class="tracklist ranking-list" aria-label="推荐列表" :model="lists.home" />
              </div>
            </section>
            <template v-else>
              <p id="home-ranking-status" class="sr-only" role="status" aria-live="polite">{{ shell.homeStatus }}</p>
              <HomeDiscovery :home="snapshot.home" :items="snapshot.recent.items" :library="snapshot.library" :day="shell.homeDay" :current-bvid="snapshot.playbackQueue.currentIndex >= 0 ? snapshot.playbackQueue.queue[snapshot.playbackQueue.currentIndex]?.bvid ?? '' : ''" :list="snapshot.home.view.section === null ? null : lists[snapshot.home.view.section === 'ranking' || snapshot.home.view.section === 'ai' ? 'home' : snapshot.home.view.section]" :callbacks="pageCallbacks" :focus-refs="mainWindowRefs">
                <template #ai-feedback><HomeSetupHint :model="homeControls" :callbacks="pageCallbacks" /></template>
                <template #ai-input><HomeHint :main-window-refs="mainWindowRefs" :draft-bindings="draftBindings" :model="homeControls" :callbacks="pageCallbacks" /></template>
                <template #default="{list, source}">
                  <div v-if="list" class="track-surface home-feed-tracks" :class="{ 'home-feed-no-pages': !list.rows.some(row => row.pageCount > 1) }">
                    <TrackColumns :list="homeFeeds[source].listId" :widths="trackColumnWidths" :drag="trackColumnDrag" :callbacks="trackColumnCallbacks" />
                    <ListHost :id="homeFeeds[source].listId" class="tracklist ranking-list" :aria-label="homeFeeds[source].title" :model="list" />
                  </div>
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

              <SearchForm :draft-bindings="draftBindings" :disabled="snapshot.search.view.buttonDisabled" :active="shell.currentView === 'search'" :search="snapshot.search" :callbacks="pageCallbacks" />
            </section>

            <section class="search-results-panel" aria-label="搜索结果">
              <SearchTabs :tids="snapshot.search.tids" :sort="snapshot.search.sortMode" :active="shell.currentView === 'search'" :callbacks="pageCallbacks" />

              <p v-if="shell.searchAlert" id="search-alert" class="search-status search-alert" role="status" aria-live="polite">{{ shell.searchAlert }}</p>

              <header class="list-head search-results-head">
                <div>
                  <h1 id="queue-heading">搜索结果</h1>
                  <p id="search-status" class="search-status" role="status">{{ shell.searchStatus }}</p>
                </div>
                <span id="queue-count" class="queue-count">{{ shell.queueCount }}</span>
              </header>

              <p v-if="shell.searchRestored" class="search-restored">{{ shell.searchRestored }}</p>
              <div class="track-surface">
              <TrackColumns list="search-results" :widths="trackColumnWidths" :drag="trackColumnDrag" :callbacks="trackColumnCallbacks" />
              <ListHost id="search-results" :on-host="mainWindowRefs.searchResults" class="tracklist" aria-label="搜索结果和播放队列" :model="lists.search" />
              <button v-if="snapshot.search.loadMoreFailed" id="search-retry-button" class="ds-btn ds-body search-retry-button" type="button" :disabled="snapshot.search.cooldownRemaining > 0" @click="pageCallbacks.retrySearch">{{ snapshot.search.cooldownRemaining > 0 ? `加载失败，请约 ${snapshot.search.cooldownRemaining} 秒后重试` : "加载失败，点击重试" }}</button>
              </div>
            </section>
          </div>
        </section>

        <section id="view-favorites" class="view library-view library-search-view" :class="{'is-active':shell.currentView === 'favorites'}" :hidden="shell.currentView !== 'favorites'" :onScroll="shell.libraryFilter.scope === 'favorites' && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <header class="list-head library-hero">
            <LibraryCover :shown="shell.currentView === 'favorites'" :rows="lists.favorites.rows" :local-artwork="shell.libraryFilter.scope === 'favorites' && shell.libraryFilter.pauseLookups" tone="pink" />
            <div class="library-hero-copy">
              <p class="library-hero-source">资料库</p>
              <h1>我的收藏</h1>
              <span id="favorites-count" class="queue-count">{{ shell.favoritesCount }}</span>
              <p id="favorites-status" class="search-status" role="status" :hidden="!snapshot.library.loadError">{{ shell.favoritesStatus }}</p>
            </div>
          </header>
          <div class="track-surface library-search-surface" :class="{'is-library-filtering': shell.libraryFilter.scope === 'favorites' && shell.libraryFilter.terms.length}">
          <div class="library-sticky-header">
            <DynamicBackground :model="background" sticky />
            <LibraryFilterBar v-if="shell.currentView === 'favorites'" :draft="shell.libraryFilter.draft" :filtered="Boolean(shell.libraryFilter.terms.length)" :count="shell.libraryFilter.terms.length ? lists.favoritesFiltered.rows.length : lists.favorites.rows.length" placeholder="在收藏中搜索" :callbacks="libraryFilterCallbacks" />
            <TrackColumns list="favorites-list" :widths="trackColumnWidths" :drag="trackColumnDrag" :callbacks="trackColumnCallbacks" />
          </div>
              <ListHost :id="shell.libraryFilter.scope === 'favorites' && shell.libraryFilter.terms.length ? 'favorites-list-unfiltered' : 'favorites-list'" :hidden="shell.libraryFilter.scope === 'favorites' && Boolean(shell.libraryFilter.terms.length)" :on-host="mainWindowRefs.favoritesList" class="tracklist library-list" aria-label="我的收藏" :model="lists.favorites" />
              <template v-if="shell.libraryFilter.scope === 'favorites' && shell.libraryFilter.terms.length">
                <ListHost id="favorites-list" :first-row="shell.libraryFilter.firstRow" class="tracklist library-list library-filter-results" aria-label="筛选收藏" :model="lists.favoritesFiltered" />
                <LibraryFilterEmpty v-if="!lists.favoritesFiltered.rows.length" :query="shell.libraryFilter.query" :clear="libraryFilterCallbacks.clear" />
              </template>
          </div>
        </section>

        <section id="view-recent" class="view library-view library-search-view" :class="{'is-active':shell.currentView === 'recent'}" :hidden="shell.currentView !== 'recent'" :onScroll="shell.libraryFilter.scope === 'recent' && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <header class="list-head recent-head library-hero">
            <LibraryCover :shown="shell.currentView === 'recent'" :rows="lists.recent.rows" :local-artwork="shell.libraryFilter.scope === 'recent' && shell.libraryFilter.pauseLookups" tone="blue" />
            <div class="library-hero-copy">
              <p class="library-hero-source">资料库</p>
              <h1>最近播放</h1>
              <span class="queue-count">{{ snapshot.recent.items.length }} 首</span>
            </div>
          </header>
          <p v-if="snapshot.recent.error" class="search-status" role="status">{{ snapshot.recent.error }}</p>
          <p v-else-if="snapshot.recent.loading" class="search-status" role="status">正在读取播放记录…</p>
          <p v-else-if="!snapshot.recent.items.length" class="recent-empty">还没有播放记录</p>
          <div class="track-surface library-search-surface">
            <div class="library-sticky-header" v-if="shell.currentView === 'recent'">
              <DynamicBackground :model="background" sticky />
              <LibraryFilterBar v-if="shell.currentView === 'recent'" :draft="shell.libraryFilter.draft" :filtered="Boolean(shell.libraryFilter.terms.length)" :count="shell.libraryFilter.terms.length ? lists.recentFiltered.rows.length : lists.recent.rows.length" placeholder="在最近播放中搜索" :callbacks="libraryFilterCallbacks" />
              <TrackColumns list="recent-list" plays-label="播放时间" :widths="trackColumnWidths" :drag="trackColumnDrag" :callbacks="trackColumnCallbacks" />
            </div>
            <ListHost :id="shell.libraryFilter.scope === 'recent' && shell.libraryFilter.terms.length ? 'recent-list-unfiltered' : 'recent-list'" :hidden="shell.libraryFilter.scope === 'recent' && Boolean(shell.libraryFilter.terms.length)" class="tracklist" aria-label="最近播放" :model="lists.recent" />
            <template v-if="shell.libraryFilter.scope === 'recent' && shell.libraryFilter.terms.length">
              <ListHost id="recent-list" :first-row="shell.libraryFilter.firstRow" class="tracklist library-filter-results" aria-label="筛选最近播放" :model="lists.recentFiltered" />
              <LibraryFilterEmpty v-if="!lists.recentFiltered.rows.length" :query="shell.libraryFilter.query" :clear="libraryFilterCallbacks.clear" />
            </template>
          </div>
        </section>

        <section id="view-playlists" class="view library-view library-search-view" :class="{'is-active':shell.currentView === 'playlists'}" :hidden="shell.currentView !== 'playlists'" :onScroll="shell.libraryFilter.scope.startsWith('playlist:') && shell.libraryFilter.terms.length ? libraryFilterCallbacks.scroll : undefined">
          <header class="list-head library-head" :hidden="snapshot.library.view.playlistDetail">
            <div>
              <h1>我的歌单</h1>
              <p id="playlists-status" class="search-status" role="status">{{ shell.playlistsStatus }}</p>
            </div>
            <PlaylistCreateActions :callbacks="pageCallbacks" />
          </header>
          <LibraryFilterBar :backdrop="background" v-if="shell.currentView === 'playlists' && !snapshot.library.view.playlistDetail" :draft="shell.libraryFilter.draft" :filtered="Boolean(shell.libraryFilter.terms.length)" :playlist-count="lists.directories.rows.length" :count="shell.libraryFilter.terms.length ? lists.playlistSearch.total ?? 0 : snapshot.library.playlists.reduce((sum, playlist) => sum + playlist.items.length, 0)" placeholder="搜索歌单和歌曲" :callbacks="libraryFilterCallbacks" />
          <div class="playlist-layout">
            <div class="playlist-directory-surface" :class="{'playlist-directory-filtered':shell.libraryFilter.scope === 'playlists' && shell.libraryFilter.terms.length}" :hidden="snapshot.library.view.playlistDetail || shell.libraryFilter.scope === 'playlists' && Boolean(shell.libraryFilter.terms.length) && !lists.directories.rows.length">
              <h2 v-if="shell.libraryFilter.scope === 'playlists' && shell.libraryFilter.terms.length && lists.directories.rows.length" class="playlist-filter-heading">歌单</h2>
              <ListHost :shown="shell.currentView === 'playlists' && !snapshot.library.view.playlistDetail" id="playlists-list" :on-host="mainWindowRefs.playlistsList" class="playlist-list" aria-label="歌单列表" :model="lists.directories" />
            </div>
            <section v-if="shell.libraryFilter.scope === 'playlists' && shell.libraryFilter.terms.length" class="playlist-song-results">
              <h2 class="playlist-filter-heading">歌单中的歌曲 {{ lists.playlistSearch.total ?? 0 }} 首</h2>
              <div v-if="lists.playlistSearch.rows.length" class="track-surface library-search-surface">
                <TrackColumns :backdrop="background" list="playlist-search-tracks" :widths="trackColumnWidths" :drag="trackColumnDrag" :callbacks="trackColumnCallbacks" />
                <ListHost id="playlist-search-tracks" class="tracklist library-list" aria-label="歌单中的歌曲" :model="lists.playlistSearch" />
              </div>
              <LibraryFilterEmpty v-else-if="!lists.directories.rows.length" :query="shell.libraryFilter.query" :clear="libraryFilterCallbacks.clear" />
              <p v-if="(lists.playlistSearch.total ?? 0) > 200" class="library-filter-limit">仅显示前 200 首，请输入更具体的关键词</p>
            </section>
            <section class="playlist-detail" aria-label="歌单内容" :hidden="!snapshot.library.view.playlistDetail">
              <header class="playlist-detail-head library-hero">
                <LibraryCover :shown="shell.currentView === 'playlists' && snapshot.library.view.playlistDetail" :rows="lists.playlist.rows" :local-artwork="shell.libraryFilter.scope.startsWith('playlist:') && shell.libraryFilter.pauseLookups" :tone="playlistTone(snapshot.library.selectedPlaylistId)" />
                <div class="library-hero-copy">
                  <p class="library-hero-source">歌单</p>
                  <h2 id="playlist-title">{{ shell.playlistTitle }}</h2>
                  <p id="playlist-meta">{{ shell.playlistMeta }}</p>
                  <PlaylistSource v-if="shell.playlistSource" :source="shell.playlistSource" :feedback="shell.playlistSourceFeedback" :callbacks="pageCallbacks" />
                  <PlaylistActions :visible="snapshot.library.playlists.length > 0" :callbacks="pageCallbacks" />
                </div>
              </header>
              <div class="track-surface library-search-surface" :class="{'is-library-filtering': shell.libraryFilter.scope.startsWith('playlist:') && shell.libraryFilter.terms.length}">
              <div class="library-sticky-header">
                <DynamicBackground :model="background" sticky />
                <LibraryFilterBar v-if="shell.currentView === 'playlists' && snapshot.library.view.playlistDetail" :draft="shell.libraryFilter.draft" :filtered="Boolean(shell.libraryFilter.terms.length)" :count="shell.libraryFilter.terms.length ? lists.playlistFiltered.rows.length : lists.playlist.rows.length" placeholder="在歌单中搜索" :callbacks="libraryFilterCallbacks" />
                <TrackColumns list="playlist-tracks" :widths="trackColumnWidths" :drag="trackColumnDrag" :callbacks="trackColumnCallbacks" />
              </div>
              <ListHost :id="shell.libraryFilter.scope.startsWith('playlist:') && shell.libraryFilter.terms.length ? 'playlist-tracks-unfiltered' : 'playlist-tracks'" :hidden="shell.libraryFilter.scope.startsWith('playlist:') && Boolean(shell.libraryFilter.terms.length)" :on-host="mainWindowRefs.playlistTracks" class="tracklist library-list" aria-label="歌单歌曲" :model="lists.playlist" />
              <template v-if="shell.libraryFilter.scope.startsWith('playlist:') && shell.libraryFilter.terms.length">
                <ListHost id="playlist-tracks" :first-row="shell.libraryFilter.firstRow" class="tracklist library-list library-filter-results" aria-label="筛选歌单歌曲" :model="lists.playlistFiltered" />
                <LibraryFilterEmpty v-if="!lists.playlistFiltered.rows.length" :query="shell.libraryFilter.query" :clear="libraryFilterCallbacks.clear" />
              </template>
              </div>
            </section>
          </div>
        </section>

        <section v-if="snapshot.collection.active" id="view-collection" class="view library-view is-active" :hidden="shell.currentView !== 'collection'">
          <header class="list-head">
            <div>
              <button type="button" class="ds-btn ds-body" @click="collectionCallbacks.close">返回</button>
              <h1>{{ snapshot.collection.title }}</h1>
              <p class="search-status" role="status">{{ snapshot.collection.error || (snapshot.collection.loading ? '正在加载…' : snapshot.collection.hasMore ? `已加载 ${snapshot.collection.items.length} 个视频` : '没有更多了') }}</p>
            </div>
            <span class="queue-count">{{ snapshot.collection.total }} 个视频</span>
          </header>
          <CollectionToolbar :state="snapshot.collection" :favorited="snapshot.library.favorites.some(entry => entry.kind === 'collection' && entry.collectionId === snapshot.collection.fullSnapshot?.collectionId)" :callbacks="collectionCallbacks" />
          <button v-if="snapshot.collection.error" type="button" class="ds-btn ds-body" @click="collectionCallbacks.retry">重试</button>
          <div class="track-surface">
          <TrackColumns list="collection-results" :widths="trackColumnWidths" :drag="trackColumnDrag" :callbacks="trackColumnCallbacks" />
              <ListHost id="collection-results" class="tracklist library-list" aria-label="合集视频列表" :model="lists.collection" @scroll="collectionCallbacks.scroll" />
          </div>
        </section>
      </main>
    </div>

    <ImmersivePlayer :draft-bindings="draftBindings" :lyrics="snapshot.lyricsDisplay" :display="snapshot.playbackDisplay" :controls="playback" :callbacks="callbacks" />
    <PlaybackNotice :on-geometry="observeFloatingSurface" :surface-style="background.surfaces?.notice" :background="background" :theme="snapshot.settings.theme" :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" :messages="snapshot.playbackMessages" :prompt="snapshot.collection.prompt" :on-expand="collectionCallbacks.open" :on-restart="callbacks.restart" />
    <QueueDrawer :model="drawer" :callbacks="drawerCallbacks" :refs="mainWindowRefs" :data-image-region-scheme="foreground?.regions.queue" />
    <PlaybackBar :drawer="drawer" :drawer-callbacks="drawerCallbacks" :data-image-region-scheme="foreground?.regions.bar" :main-window-refs="mainWindowRefs" :hidden="shell.resultHidden" :display="snapshot.playbackDisplay" :settings="snapshot.playbackSettings" :queue="snapshot.playbackQueue" :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" :controls="playback" :callbacks="callbacks" :status="snapshot.playbackMessages.status" />
    <AudioQualityMenu v-if="snapshot.playbackDisplay.audioQualityMenu" :main-window-refs="mainWindowRefs" :preference="snapshot.settings.audioQuality" :position="snapshot.playbackDisplay.audioQualityMenu" :theme="snapshot.settings.theme" :background="background" :on-geometry="observeFloatingSurface" :on-choose="callbacks.qualityChoose" />


    <div :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" id="settings-modal" class="settings-mask" :class="{'is-open':stages.settings.open}" :aria-hidden="!stages.settings.open" :hidden="stages.settings.hidden">
      <SettingsPanel :surface-visible="!stages.settings.hidden" :on-geometry="observeFloatingSurface" :style="background.surfaces?.settings" :background="background" :draft-bindings="draftBindings" :appearance-status="shell.appearanceStatus" :purge-busy="shell.purgeBusy" :state="snapshot.settings" :model="settingsControls" :callbacks="settingsCallbacks" :normalization="snapshot.playbackSettings.normalizationEnabled" :normalization-version="snapshot.playbackSettings.view.enabledVersion" />
    </div>

    <div :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" id="library-modal" :ref="element => mainWindowRefs.libraryModal(element as HTMLDivElement|null)" class="settings-mask" :class="{'is-open':stages.library.open}" :aria-hidden="!stages.library.open" :hidden="stages.library.hidden">
      <div class="settings-panel panel library-modal-panel" :style="background.surfaces?.library" role="dialog" aria-modal="true" aria-labelledby="library-modal-title">
        <FloatingBackdrop v-if="!stages.library.hidden && (snapshot.settings.theme === 'image' || snapshot.settings.theme === 'dynamic')" :model="background" :on-geometry="observeFloatingSurface" />
        <header class="settings-header">
          <div>
            <h2 id="library-modal-title">{{ shell.libraryTitle }}</h2>
            <p id="library-modal-subtitle" :hidden="!shell.librarySubtitle">{{ shell.librarySubtitle }}</p>
            <p v-if="modals.library?.kind === 'choose' && modals.library.data.track" class="modal-sub">加入单视频「{{ modals.library.data.track.title }}」</p>
          </div>
          <button id="close-library-modal-button" :ref="element => mainWindowRefs.closeLibraryModalButton(element as HTMLButtonElement|null)" class="tool-button" type="button" aria-label="关闭">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4Z" /></svg>
          </button>
        </header>

        <div id="library-modal-body" :ref="element => mainWindowRefs.libraryModalBody(element as HTMLDivElement|null)" class="library-modal-body"><LibraryModalBody v-for="model in modals.library ? [modals.library] : []" v-bind="model" :key="model.key" v-bind.prop="libraryCallbacks" /></div>
        <p id="library-modal-status" class="appearance-status" role="status">{{ shell.libraryStatus }}</p>
      </div>
    </div>

    <div :style="background.palettes[background.front] ? { '--cover-color': background.palettes[background.front]?.[0] } : undefined" id="pages-modal" :ref="element => mainWindowRefs.pagesModal(element as HTMLDivElement|null)" class="modal settings-mask" :class="{'is-open':stages.pages.open}" :aria-hidden="!stages.pages.open" :hidden="stages.pages.hidden">
      <div class="modal-card settings-panel panel pages-modal-card" :style="background.surfaces?.pages" role="dialog" aria-modal="true" aria-labelledby="pages-modal-title" aria-describedby="pages-modal-sub">
        <FloatingBackdrop v-if="!stages.pages.hidden && (snapshot.settings.theme === 'image' || snapshot.settings.theme === 'dynamic')" :model="background" :on-geometry="observeFloatingSurface" />
        <div class="pages-modal-heading">
          <h2 id="pages-modal-title">{{ shell.pagesTitle }}</h2>
          <button id="pages-modal-restore-all" :ref="element => mainWindowRefs.pagesModalRestoreAll(element as HTMLButtonElement|null)" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :hidden="shell.restoreHidden" :disabled="shell.restoreDisabled">{{ shell.restoreText }}</button>
        </div>
        <p id="pages-modal-sub" class="modal-sub">{{ shell.pagesSub }}</p>
        <p id="pages-modal-status" class="pages-modal-status" role="alert" aria-live="assertive">{{ shell.pagesStatus }}</p>
        <ul id="pages-modal-list" :ref="element => mainWindowRefs.pagesModalList(element as HTMLUListElement|null)" class="pages-list"><PagesList v-for="model in modals.pages ? [modals.pages] : []" v-bind="model" :key="model.key" v-bind.prop="pagesCallbacks" /></ul>
        <div class="modal-actions">
          <button id="pages-modal-close" :ref="element => mainWindowRefs.pagesModalClose(element as HTMLButtonElement|null)" class="ds-btn ds-btn--sm ds-caption" type="button">关闭</button>
        </div>
      </div>
    </div>

    </template>
