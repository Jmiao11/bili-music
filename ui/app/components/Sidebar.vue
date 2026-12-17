<script setup lang="ts">
import type { SidebarPresentation } from "../shell-stages.ts";
import type { ApplicationSnapshot } from "../../store/application-store.ts";
import type { ShellProjection } from "../shell-projection.ts";
import Icon from "./Icon.vue";
defineProps<{model:SidebarPresentation;currentView:string;playlists:ApplicationSnapshot["library"]["playlists"];selectedPlaylistId:string;playlistDetail:boolean;onPlaylist:(id:string)=>void;sync:ShellProjection["sync"];onSync:()=>void}>();
</script>
<template>
<aside id="sidebar" class="sidebar panel" aria-label="侧边栏">

        <nav class="side-nav" aria-label="主要区域">
          <span class="nav-group-label">音乐</span>
          <button class="nav-item" :class="{active:currentView === 'home'}" :aria-label="model.initialized ? '首页' : undefined" :title="model.initialized ? '首页' : undefined" type="button" data-view="home">
            <Icon name="home" :size="16" />
            <span>首页</span>
          </button>
          <button class="nav-item" :class="{active:currentView === 'search'}" :aria-label="model.initialized ? '搜索' : undefined" :title="model.initialized ? '搜索' : undefined" type="button" data-view="search">
            <Icon name="searchOutline" :size="16" />
            <span>搜索</span>
          </button>
          <span class="nav-group-label">资料库</span>
          <button class="nav-item" :class="{active:currentView === 'favorites'}" :aria-label="model.initialized ? '我的收藏' : undefined" :title="model.initialized ? '我的收藏' : undefined" type="button" data-view="favorites">
            <Icon name="heart" :size="16" />
            <span>我的收藏</span>
          </button>
          <button class="nav-item" :class="{active:currentView === 'recent'}" :aria-label="model.initialized ? '最近播放' : undefined" :title="model.initialized ? '最近播放' : undefined" type="button" data-view="recent">
            <Icon name="clock" :size="16" />
            <span>最近播放</span>
          </button>
          <button class="nav-item" :class="{active:currentView === 'playlists'}" :aria-label="model.initialized ? '我的歌单' : undefined" :title="model.initialized ? '我的歌单' : undefined" type="button" data-view="playlists">
            <Icon name="listMusic" :size="16" />
            <span>我的歌单</span>
          </button>
          <div v-if="!model.collapsed && playlists.length" class="sidebar-playlists">
            <button v-for="playlist in playlists" :key="playlist.id" class="sidebar-playlist" :class="{'is-selected':currentView === 'playlists' && playlistDetail && selectedPlaylistId === playlist.id}" :aria-current="currentView === 'playlists' && playlistDetail && selectedPlaylistId === playlist.id ? 'page' : undefined" type="button" @click="onPlaylist(playlist.id)"><span>{{playlist.name}}</span><small>{{playlist.items.length}} 首</small></button>
          </div>
        </nav>

        <div class="sidebar-foot">
          <button v-if="sync.configured" id="sidebar-sync-status" type="button" :disabled="sync.busy" :title="sync.text" :aria-label="sync.text" @click="onSync">
            <Icon v-if="model.collapsed" name="repeat" :size="14" />
            <span v-else>{{sync.text}}</span>
          </button>
          <button id="sidebar-toggle" class="nav-item" type="button" aria-controls="sidebar" :aria-expanded="!model.collapsed" :aria-label="model.collapsed ? '展开侧栏' : '收起侧栏'" :title="model.collapsed ? '展开侧栏' : '收起侧栏'">
            <Icon name="panelLeft" :size="16" />
            <span>{{model.collapsed ? "展开侧栏" : "收起侧栏"}}</span>
          </button>
          <button id="open-settings-button" :aria-label="model.initialized ? '设置' : undefined" :title="model.initialized ? '设置' : undefined" class="nav-item" type="button">
            <Icon name="settings" :size="16" />
            <span>设置</span>
          </button>
        </div>
        <div id="sidebar-resize" role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" aria-controls="sidebar" aria-valuemin="72" aria-valuemax="320" :aria-valuenow="String(model.width)" :aria-valuetext="model.initialized ? model.collapsed ? '已折叠，按右方向键展开' : model.width+' 像素' : undefined" tabindex="0"></div>
      </aside>
</template>
