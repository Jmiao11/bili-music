<script setup lang="ts">
import { prepareTouchPage } from "../../../app/mobile-nav.ts";
import { computed, shallowRef, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import DsButton from "../../../shared/DsButton.vue";
import DsHit from "../../../shared/DsHit.vue";
import DsPageHead from "../../../shared/DsPageHead.vue";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import HomeSection from "../../home/components/HomeSection.vue";
import HomeShelf from "../../home/components/HomeShelf.vue";
import { readCoverField } from "../../playback/cover-colors.ts";
import { formatPlayedAt, type RecentSnapshot } from "../../recent/recent-state.ts";
import { openVideoMenu } from "../../tracks/track-context-menu.ts";
import type { RootLists } from "../../tracks/root-lists.ts";
import { librarySummary } from "../library-entry.ts";
import LibraryCover from "./LibraryCover.vue";
import PlaylistList from "./PlaylistList.vue";

/** 手机的「资料库」总页：我喜欢的、最近播放、来自 B 站的歌单、自建歌单。 */
const props = defineProps<{
  library: ApplicationSnapshot["library"];
  recent: RecentSnapshot;
  lists: RootLists;
  shown: boolean;
  loggedIn: boolean;
  theme: string | null;
  currentBvid: string;
  playing: boolean;
  callbacks: PageCallbacks;
}>();

// 卡片自带的点击只切换总览里选中的歌单，这里还要换到歌单页。
const cards = computed(() => props.lists.directories.rows.map(row => ({ ...row, handlers: null, selected: false, onChoose: () => props.callbacks.playlist(row.key) })));
const own = computed(() => cards.value.filter(row => !row.linked));
const linked = computed(() => cards.value.filter(row => row.linked));
const recent = computed(() => props.recent.items.slice(0, 12));
/** 我喜欢的那张卡片，底色取自最上面那首的封面。 */
const cover = computed(() => props.lists.favorites.rows.find(row => row.video.thumbnailUrl)?.video.thumbnailUrl ?? "");
/** 时长单独放，窄屏换行时不从中间断开。 */
const summary = computed(() => props.library.favorites.length ? librarySummary(props.library.favorites).split(" · ") : ["点一下心形，歌就会出现在这里"]);
const count = computed(() => summary.value[0]);
const length = computed(() => summary.value[1]);
const field = shallowRef("");
/** 写成字符串，没变时 Vue 会跳过；写成对象每次更新都会把整张底图重写一遍。 */
const fieldStyle = computed(() => field.value ? `background-image: url(${field.value})` : undefined);
const scheme = computed(() => props.theme === "dynamic" ? "main" : props.theme === "light" ? "light" : "dark");
watch([cover, scheme], async ([url, tone]) => {
  const next = url ? await readCoverField(url, tone) : "";
  if (url === cover.value && tone === scheme.value) field.value = next;
}, { immediate: true });
// 插槽里的内容要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <DsPageHead title="资料库" />
  <div class="library-home">
    <section class="liked-card" :style="fieldStyle">
      <DsHit @pointerdown="prepareTouchPage($event, 'view-favorites')" :label="`我喜欢的，${library.favorites.length} 首`" @click="callbacks.openFavorites()" />
      <div class="liked-copy">
        <h2 class="ds-hero-title">我喜欢的</h2>
        <p class="ds-caption">{{ count }}<template v-if="length"> · <span class="liked-length">{{ length }}</span></template></p>
      </div>
      <LibraryCover :rows="lists.favorites.rows" :shown="shown" />
      <DsButton v-if="library.favorites.length" v-sync variant="solid" class="liked-play" aria-label="播放我喜欢的" @click="callbacks.playFavorites(false)"><Icon name="play" />播放</DsButton>
    </section>

    <HomeShelf title="最近播放" open-label="查看最近播放" :on-open="callbacks.openRecent" :tracks="recent" wide :detail="(_, index) => formatPlayedAt(props.recent.items[index].lastPlayedAt, new Date(props.recent.now))"
      :current-bvid="currentBvid" :playing="playing" :on-play="callbacks.playRecent" :on-menu="(track, play, anchor) => openVideoMenu(track, library.favoriteBvids.has(track.bvid.toLowerCase()), play, callbacks, anchor)">
      <template #notice><p v-if="!recent.length" class="home-empty ds-caption">{{ props.recent.error || (props.recent.loading ? "正在读取播放记录…" : "听过的歌会按时间排在这里。") }}</p></template>
    </HomeShelf>

    <HomeSection v-sync title="B 站收藏夹" open-label="打开 B 站收藏夹" :on-open="callbacks.browseFolders">
      <ul v-if="linked.length" class="playlist-grid mobile-shelf"><PlaylistList :rows="linked" :shown="shown" /></ul>
      <div v-else class="home-sign">
        <p class="ds-body">{{ loggedIn ? "挑几个收藏夹关联成歌单，新收藏的歌会自动出现。" : "登录后，收藏夹里的歌会出现在这里，自动更新。" }}</p>
        <DsButton v-sync @click="callbacks.browseFolders()">{{ loggedIn ? "去挑选" : "登录" }}</DsButton>
      </div>
    </HomeSection>

    <HomeSection v-sync title="我的歌单" open-label="打开我的歌单" :on-open="callbacks.openPlaylists">
      <template #tools><DsButton v-sync variant="quiet" size="sm" @click="callbacks.openPlaylists(); callbacks.createPlaylist()"><Icon name="add" />新建</DsButton></template>
      <ul v-if="own.length" class="playlist-grid"><PlaylistList :rows="own" :shown="shown" /></ul>
      <p v-else class="home-empty ds-caption">还没有自建歌单。</p>
    </HomeSection>
  </div>
</template>
