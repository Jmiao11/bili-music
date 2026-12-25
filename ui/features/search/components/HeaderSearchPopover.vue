<script setup lang="ts">
import { watch } from "vue";
import SearchSuggestions from "./SearchSuggestions.vue";
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import { libraryFilterTerms, libraryTitleParts } from "../../library/library-entry.ts";
import CoverImage from "../../library/components/CoverImage.vue";
import type { headerCallbacks } from "../../../app/header-discovery.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import { displaySongTitle, formatHomeTrackDuration, formatPlayCount, isBvId, normalizeDisplayTitle, songTitle } from "../../../shared/track-utils.ts";
import { isMusicVideo, visibleHeaderTracks } from "../header-search-state.ts";
import type { HeaderSearchSnapshot, SearchTab } from "../header-search-state.ts";

const props = defineProps<{
  model: HeaderSearchSnapshot;
  history: ApplicationSnapshot["search"]["history"];
  library: ApplicationSnapshot["library"];
  hot: ApplicationSnapshot["home"]["ranking"];
  callbacks: typeof headerCallbacks;
  /** 手机搜索页传入完整搜索的关键词，收起面板后输入框里显示它。 */
  keyword?: string;
}>();
const tabs: { id: SearchTab; label: string }[] = [
  { id: "all", label: "综合" }, { id: "songs", label: "单曲" }, { id: "artists", label: "UP主" },
  { id: "playlists", label: "歌单" }, { id: "videos", label: "MV视频" },
];
const marked = (title: string) => libraryTitleParts(displaySongTitle(title), libraryFilterTerms(props.model.query)) ?? [{ text: displaySongTitle(title), match: false }];
const hasQuery = () => Boolean(props.model.query.trim());
const songs = () => visibleHeaderTracks(props.model);
const videos = () => props.model.results.filter(track => isMusicVideo(track.title));
const show = (tab: SearchTab) => props.model.tab === "all" || props.model.tab === tab;
const isFavorite = (bvid: string) => props.library.favorites.some(item => item.kind === "video" && item.video.bvid.toLowerCase() === bvid.toLowerCase());
const timeAndPlays = (track: CommandContract.SearchVideo) => [Number(track.playCount) > 0 ? formatPlayCount(track.playCount) + "播放" : "", formatHomeTrackDuration(track.durationSeconds)].filter(Boolean).join(" · ");

function matchedArtists() {
  const names = new Map<string, CommandContract.SearchVideo[]>();
  for (const track of props.model.results) {
    const name = track.uploader.trim();
    if (!name) continue;
    const tracks = names.get(name) ?? [];
    tracks.push(track);
    names.set(name, tracks);
  }
  const keyword = props.model.query.trim().toLowerCase();
  return [...names].map(([name, tracks]) => ({ name, tracks: tracks.sort((first, second) => Number(second.playCount) - Number(first.playCount)) }))
    .sort((first, second) => Number(second.name.toLowerCase().includes(keyword)) - Number(first.name.toLowerCase().includes(keyword)));
}

function matchedPlaylists() {
  const query = normalizeDisplayTitle(props.model.query.trim()).toLowerCase();
  if (!query) return [];
  return props.library.playlists.filter(list =>
    normalizeDisplayTitle(list.name).toLowerCase().includes(query) || list.items.some(item =>
      (item.kind === "video" ? [item.video.title, item.video.uploader] : [item.title])
        .some(text => normalizeDisplayTitle(text).toLowerCase().includes(query)),
    ),
  );
}

function playlistCover(list: ApplicationSnapshot["library"]["playlists"][number]): string {
  const entry = list.items[0];
  return entry ? (entry.kind === "video" ? entry.video.thumbnailUrl : entry.thumbnailUrl) : "";
}

let boundInput: HTMLInputElement | null = null;
watch(() => [props.keyword, props.model.open], () => { if (props.keyword && !props.model.open && boundInput) boundInput.value = props.keyword; }, { flush: "post" });
function bindDraft(input: HTMLInputElement | null): void {
  if (boundInput === input) return;
  boundInput = input;
  if (!input) {
    props.callbacks.bindDraft(null);
    return;
  }
  input.value = props.model.query;
  props.callbacks.bindDraft({ input, write(value) { input.value = value; } });
}

function onInput(event: InputEvent | CompositionEvent): void {
  if ("isComposing" in event && event.isComposing) return;
  const input = event.currentTarget as HTMLInputElement;
  const value = [...input.value].slice(0, 100).join("");
  if (value !== input.value) input.value = value;
  props.callbacks.query(value);
}
</script>

<template>
  <div class="header-discover-search" :class="{ 'header-discover-search--open': model.open }" @keydown="callbacks.inputKey">
    <form class="header-search-field" role="search" @submit.prevent="callbacks.keywordSearch">
      <Icon name="search" :size="14" />
      <input id="header-search-input" type="search" :ref="node => bindDraft(node as HTMLInputElement | null)" maxlength="200"
        placeholder="搜索歌曲、歌单、UP主…" aria-label="即时搜索歌曲、歌单、UP 主" aria-controls="header-search-panel"
        autocomplete="off" @focus="callbacks.open" @click="callbacks.open" @input="onInput" @compositionend="onInput" />
      <DsIconButton v-if="model.query" size="sm" class="header-search-clear" icon="x" :icon-size="12" label="清空关键词" @click="callbacks.useKeyword('')" />
    </form>
    <DsButton v-if="keyword !== undefined && model.open" variant="quiet" class="header-search-cancel" @click="callbacks.close">取消</DsButton>
    <template v-if="model.open">
      <section id="header-search-panel" class="header-search-panel ds-popover" aria-label="即时搜索">
        <SearchSuggestions v-if="!hasQuery()" :history="history" :hot="hot"
          @select="callbacks.useKeyword" @remove="callbacks.deleteHistory" @clear="callbacks.clearHistory" />
        <template v-else>
          <header class="header-preview-toolbar">
            <div class="header-preview-tabs ds-seg" role="group" aria-label="结果类型">
              <button v-for="tab in tabs" :key="tab.id" type="button" :aria-pressed="model.tab === tab.id" @click="callbacks.selectTab(tab.id)">{{ tab.label }}</button>
            </div>
            <DsButton size="sm" variant="quiet" class="header-preview-link" title="⌘/Ctrl + Enter 查看全部结果" @click="callbacks.keywordSearch">查看全部结果<Icon name="chevronRight" :size="14" /></DsButton>
          </header>
          <p v-if="model.loading" class="header-preview-empty" role="status">正在搜索…</p>
          <p v-else-if="model.error" class="header-preview-empty" role="status">{{ model.error }}</p>
          <div v-else-if="isBvId(model.query.trim())" class="header-preview-section header-preview-bv">
            <p>这是一个 BV 号，可以直接播放</p><DsButton variant="solid" @click="callbacks.playBv"><Icon name="play" class="is-solid" :size="14" />播放</DsButton>
          </div>
          <template v-else>
            <div v-if="model.tab === 'all' && model.results.length" class="header-preview-section">
              <h2>最佳匹配</h2>
              <div class="header-preview-matches">
                <article v-for="artist in matchedArtists().slice(0, 1)" :key="artist.name" class="header-match">
                  <span class="header-match-avatar">{{ artist.name.slice(0, 1) }}</span>
                  <div><h3>{{ artist.name }} <small>UP</small></h3><p>{{ artist.tracks.length }} 条相关作品</p>
                    <DsButton size="sm" @click="callbacks.play(artist.tracks, 0)"><Icon name="play" class="is-solid" :size="12" />播放热门</DsButton>
                  </div>
                </article>
                <article v-for="song in model.results.slice(0, 1)" :key="song.bvid" class="header-match">
                  <span class="header-match-cover"><CoverImage :src="song.thumbnailUrl" bucket="square" :icon-size="21" /></span>
                  <div><h3 :title="displaySongTitle(songTitle(song))">{{ displaySongTitle(songTitle(song)) }}</h3><p>{{ timeAndPlays(song) }}</p></div>
                  <DsButton size="sm" :aria-label="`播放${displaySongTitle(songTitle(song))}`" @click="callbacks.play(model.results, 0)"><Icon name="play" class="is-solid" :size="12" />播放</DsButton>
                </article>
              </div>
            </div>
            <div class="header-preview-results" :class="{ 'header-preview-results--split': model.tab === 'all' }">
              <section v-if="show('songs') || model.tab === 'videos'" class="header-preview-section">
                <h2>{{ model.tab === 'videos' ? '相关 MV / 现场' : '相关单曲' }}</h2>
                <ul v-if="songs().length" class="header-song-list" aria-label="可播放的即时搜索结果">
                  <li v-for="(song, index) in songs()" :key="song.bvid" class="header-song-row" :data-preview-selected="model.selected === index">
                    <button type="button" class="header-song-main" :aria-label="`播放${displaySongTitle(songTitle(song))}`" @click="callbacks.play(songs(), index)">
                      <span class="header-song-cover"><CoverImage :src="song.thumbnailUrl" bucket="thumb" :icon-size="15" /></span>
                      <span><strong :title="displaySongTitle(songTitle(song))"><span v-for="(part, at) in marked(songTitle(song))" :key="at" :class="{ 'library-title-match': part.match }">{{ part.text }}</span></strong><small>{{ song.uploader }}<template v-if="Number(song.playCount) > 0"> · {{ formatPlayCount(song.playCount) }}播放</template></small></span>
                    </button>
                    <span class="header-song-time">{{ formatHomeTrackDuration(song.durationSeconds) }}</span>
                    <div class="header-song-actions">
                      <DsIconButton size="sm" icon="queueNext" label="下一首播放" @click="callbacks.next(song)" />
                      <DsIconButton size="sm" icon="heart" :class="{ 'is-active': isFavorite(song.bvid) }" :label="isFavorite(song.bvid) ? '取消喜欢' : '喜欢'" :aria-pressed="isFavorite(song.bvid)" @click="callbacks.favorite(song)" />
                    </div>
                  </li>
                </ul>
                <p v-else class="header-preview-empty">暂无匹配结果</p>
              </section>
              <div v-if="show('playlists')" class="header-preview-related">
                <section class="header-preview-section">
                  <h2>我的歌单</h2>
                  <button v-for="list in matchedPlaylists().slice(0, model.tab === 'all' ? 3 : 8)" :key="list.id" type="button" class="header-related-playlist" @click="callbacks.openPlaylist(list.id)">
                    <span class="header-song-cover"><CoverImage :src="playlistCover(list)" bucket="thumb" :icon-size="15" /></span>
                    <span><strong>{{ list.name }}</strong><small>{{ list.items.length }} 首</small></span>
                  </button>
                  <p v-if="!matchedPlaylists().length" class="header-preview-empty">暂无匹配的本地歌单</p>
                </section>
                <section v-if="model.tab === 'all'" class="header-preview-section">
                  <h2>相关 MV / 现场</h2>
                  <div v-if="videos().length" class="header-preview-videos">
                    <button v-for="video in videos().slice(0, 2)" :key="video.bvid" type="button" :title="displaySongTitle(songTitle(video))" @click="callbacks.openVideo(video.bvid)">
                      <span><CoverImage :src="video.thumbnailUrl" bucket="wide" :icon-size="18" />
                        <small>{{ formatHomeTrackDuration(video.durationSeconds) }}</small></span>
                      <strong>{{ displaySongTitle(songTitle(video)) }}</strong>
                    </button>
                  </div>
                  <p v-else class="header-preview-empty">暂无 MV 或现场内容</p>
                </section>
              </div>
              <section v-if="model.tab === 'artists'" class="header-preview-section">
                <h2>相关 UP 主</h2>
                <div class="header-preview-matches">
                  <article v-for="artist in matchedArtists().slice(0, 6)" :key="artist.name" class="header-match">
                    <span class="header-match-avatar">{{ artist.name.slice(0, 1) }}</span>
                    <div><h3>{{ artist.name }} <small>UP</small></h3><p>{{ artist.tracks.length }} 条相关作品</p>
                      <DsButton size="sm" @click="callbacks.play(artist.tracks, 0)"><Icon name="play" class="is-solid" :size="12" />播放热门</DsButton>
                    </div>
                  </article>
                </div>
                <p v-if="!matchedArtists().length" class="header-preview-empty">暂无匹配的 UP 主</p>
              </section>
            </div>
          </template>
          <footer class="header-preview-footer">
            <div v-if="history.length" class="header-preview-chips"><span>最近搜索</span><button v-for="item in history.slice(0,4)" :key="item.keyword" type="button" @click="callbacks.useKeyword(item.keyword)">{{ item.keyword }}</button></div>
            <span class="header-preview-keys">↑↓ 选择 · ↵ 播放 · Esc 关闭</span>
            <span v-if="model.selected >= 0" class="sr-only" role="status">{{ model.selected < songs().length ? displaySongTitle(songTitle(songs()[model.selected])) : '' }}</span>
          </footer>
        </template>
      </section>
    </template>
  </div>
</template>
