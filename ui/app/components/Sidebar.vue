<script setup lang="ts">
import { ref, watch } from "vue";
import { isAndroid } from "../../platform/viewport.ts";
import { showSidebarPage } from "../mobile-nav.ts";
import type { SidebarPresentation } from "../shell-stages.ts";
import type { ApplicationSnapshot } from "../../store/application-store.ts";
import type { ShellProjection } from "../shell-projection.ts";
import CoverImage from "../../features/library/components/CoverImage.vue";
import DsIconButton from "../../shared/DsIconButton.vue";
import BrandMark from "./BrandMark.vue";
import Icon from "./Icon.vue";
const props = defineProps<{wide?:boolean;model:SidebarPresentation;currentView:string;playlists:ApplicationSnapshot["library"]["playlists"];selectedPlaylistId:string;playlistDetail:boolean;onPlaylist:(id:string)=>void;onFolders:()=>void;foldersOpen:boolean;sync:ShellProjection["sync"];onSync:()=>void;account:ApplicationSnapshot["account"];onAccount:()=>void}>();
// 插槽里的图标和文字要跟父组件同步更新，与 AppShell 相同。
const vSync = {};
const avatarFailed = ref(false);
watch(() => props.account.profile?.avatarUrl, () => { avatarFailed.value = false; });
/** 触屏侧栏收起后仍保留歌单缩略图，桌面收起后由「我的歌单」代表全部子项。 */
function playlistsActive(): boolean {
  const { currentView, foldersOpen, model, playlistDetail, playlists } = props;
  if (props.wide) return currentView === "library" || currentView === "playlists" && (!playlistDetail || !playlists.length) && (!foldersOpen || model.collapsed);
  return currentView === "playlists" && (!foldersOpen || model.collapsed) && (!playlistDetail || model.collapsed || !playlists.length);
}
function accountLabel(): string {
  if (props.account.status === "authenticated" && props.account.profile) return props.account.profile.uname;
  if (props.account.status === "locked") return "登录信息未读取";
  if (props.account.status === "expired") return "登录已失效";
  return "登录";
}
function accountTitle(): string {
  if (props.account.status === "authenticated" && props.account.profile) {
    return props.account.profile.vipActive
      ? `${props.account.profile.uname}（${props.account.profile.vipLabel || "大会员"}）`
      : props.account.profile.uname;
  }
  if (props.account.status === "locked") return "登录信息未读取，点击重试";
  if (props.account.status === "expired") return "登录状态已失效，点击重新登录";
  return isAndroid() ? "登录 B 站账号" : "扫码登录 B 站账号";
}
</script>
<template>
<aside id="sidebar" class="sidebar panel" aria-label="侧边栏">
        <div class="brand" title="Bili Music">
          <span class="brand-mark" aria-hidden="true">
            <BrandMark />
          </span>
          <span>Bili Music</span>
        </div>
        <nav class="side-nav" aria-label="主要区域">
          <span class="nav-group-label">音乐</span>
          <button class="nav-item" :class="{active:currentView === 'home'}" :aria-current="currentView === 'home' ? 'page' : undefined" :aria-label="model.initialized ? '首页' : undefined" :title="model.initialized ? '首页' : undefined" type="button" data-view="home">
            <Icon name="navHome" :active="currentView === 'home'" />
            <span>首页</span>
          </button>
          <button class="nav-item" :class="{active:currentView === 'search'}" :aria-current="currentView === 'search' ? 'page' : undefined" :aria-label="model.initialized ? '搜索' : undefined" :title="model.initialized ? '搜索' : undefined" type="button" data-view="search">
            <Icon name="navSearch" :active="currentView === 'search'" />
            <span>搜索</span>
          </button>
          <span class="nav-group-label">资料库</span>
          <button class="nav-item" :class="{active:currentView === 'favorites'}" :aria-current="currentView === 'favorites' ? 'page' : undefined" :aria-label="model.initialized ? '我喜欢的' : undefined" :title="model.initialized ? '我喜欢的' : undefined" type="button" data-view="favorites">
            <Icon name="navFavorites" :active="currentView === 'favorites'" />
            <span>我喜欢的</span>
          </button>
          <button class="nav-item" :class="{active:currentView === 'recent'}" :aria-current="currentView === 'recent' ? 'page' : undefined" :aria-label="model.initialized ? '最近播放' : undefined" :title="model.initialized ? '最近播放' : undefined" type="button" data-view="recent">
            <Icon name="navRecent" :active="currentView === 'recent'" />
            <span>最近播放</span>
          </button>
          <button class="nav-item" :class="{active:playlistsActive(), 'is-playlist-detail': currentView === 'playlists' && playlistDetail}" :aria-current="playlistsActive() ? 'page' : undefined" :aria-label="model.initialized ? '我的歌单' : undefined" :title="model.initialized ? '我的歌单' : undefined" type="button" data-view="playlists">
            <Icon name="navPlaylists" :active="playlistsActive()" />
            <span>我的歌单</span>
          </button>
          <button v-if="!model.collapsed && account.status === 'authenticated' && account.profile && !account.loggingOut" id="sidebar-bili-favorites" class="nav-item" :class="{active: foldersOpen}" type="button" :aria-current="foldersOpen ? 'page' : undefined" @click="wide ? showSidebarPage('folders') : onFolders()">
            <Icon name="navBiliFavorites" :active="foldersOpen" /><span>B 站收藏夹</span>
          </button>
          <div v-if="(!model.collapsed || wide) && playlists.length" class="sidebar-playlists">
            <button v-for="playlist in playlists" :key="playlist.id" class="sidebar-playlist" :title="playlist.name"
              :class="{'is-selected':currentView === 'playlists' && playlistDetail && selectedPlaylistId === playlist.id}"
              :aria-current="currentView === 'playlists' && playlistDetail && selectedPlaylistId === playlist.id ? 'page' : undefined"
              type="button" @click="wide ? showSidebarPage('playlist:' + playlist.id) : onPlaylist(playlist.id)">
              <span class="sidebar-art" aria-hidden="true">
                <CoverImage :src="playlist.items[0]?.kind === 'video' ? playlist.items[0].video.thumbnailUrl : playlist.items[0]?.thumbnailUrl" bucket="thumb" :draggable="false" />
              </span>
              <span class="playlist-name">{{playlist.name}}</span><small>{{playlist.items.length}} 首</small>
            </button>
          </div>
        </nav>

        <div class="sidebar-foot">
          <button id="open-settings-button" :aria-label="model.initialized ? '设置' : undefined" :title="model.initialized ? '设置' : undefined" class="nav-item" :class="{ active: currentView === 'settings' }" :aria-current="currentView === 'settings' ? 'page' : undefined" type="button">
            <Icon name="settings" :active="currentView === 'settings'" />
            <span>设置</span>
          </button>
          <button id="sidebar-toggle" class="nav-item" type="button" aria-controls="sidebar" :aria-expanded="!model.collapsed" :aria-label="model.collapsed ? '展开侧栏' : '收起侧栏'" :title="model.collapsed ? '展开侧栏' : '收起侧栏'">
            <Icon name="toggleSidebar" />
          </button>
          <button
            id="sidebar-account-button"
            class="sidebar-account-button ds-body"
            :class="{ 'is-authenticated': account.status === 'authenticated', 'is-expired': account.status === 'expired' }"
            :aria-label="accountTitle()"
            :title="accountTitle()"
            type="button"
            @click="onAccount"
          >
            <img
              v-if="account.status === 'authenticated' && account.profile?.avatarUrl && !avatarFailed"
              class="sidebar-account-avatar"
              :src="account.profile.avatarUrl"
              alt=""
              width="24"
              height="24"
              referrerpolicy="no-referrer"
              @error="avatarFailed = true"
            />
            <Icon v-else-if="account.status === 'expired'" name="warning" />
            <Icon v-else name="account" />
            <span class="sidebar-account-name">{{ accountLabel() }}</span>
            <span v-if="!model.collapsed && account.status === 'authenticated' && account.profile?.vipActive" class="sidebar-account-vip-dot" aria-hidden="true"></span>
          </button>
          <DsIconButton v-if="sync.configured" v-sync id="sidebar-sync-status" :disabled="sync.busy" :label="sync.text" :data-status="sync.status" @click="onSync">
            <Icon v-if="!wide && sync.status === 'syncing'" name="refresh" />
            <Icon v-else-if="!wide && (sync.status === 'error' || sync.status === 'paused_auth')" name="warning" />
            <Icon v-else name="sync" />
            <span v-if="wide && !model.collapsed">{{ sync.text }}</span>
          </DsIconButton>
        </div>
        <div id="sidebar-resize" role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" aria-controls="sidebar" aria-valuemin="72" aria-valuemax="320" :aria-valuenow="String(model.width)" :aria-valuetext="model.initialized ? model.collapsed ? '已折叠，按右方向键展开' : model.width+' 像素' : undefined" tabindex="0"></div>
      </aside>
</template>
