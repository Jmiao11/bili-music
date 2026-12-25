<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import HomeSection from "../../home/components/HomeSection.vue";
import HomeSongList from "../../home/components/HomeSongList.vue";
import { formatHomeUpdatedAt } from "../../home/home-view.ts";
import { openVideoMenu } from "../../tracks/track-context-menu.ts";

/** 还没搜索时直接显示最近搜索和热门，不用先点进输入框。 */
defineProps<{
  history: ApplicationSnapshot["search"]["history"];
  ranking: ApplicationSnapshot["home"]["ranking"];
  fetchedAt: number;
  day: number;
  currentBvid: string;
  playing: boolean;
  favorites: ReadonlySet<string>;
  callbacks: PageCallbacks;
}>();
// 插槽里的内容要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <div class="search-idle">
    <HomeSection v-sync title="最近搜索">
      <template #tools><DsButton v-if="history.length" size="sm" variant="quiet" @click="callbacks.clearSearchHistory">清空</DsButton></template>
      <ul v-if="history.length" class="search-chips" aria-label="最近搜索">
        <li v-for="item in history" :key="item.keyword" class="search-chip">
          <DsButton variant="quiet" :title="item.keyword" @click="callbacks.selectSearchHistory(item.keyword)"><Icon name="clock" :size="14" /><span>{{ item.keyword }}</span></DsButton>
          <DsIconButton size="sm" icon="x" :icon-size="12" :label="`删除历史 ${item.keyword}`" @click="callbacks.deleteSearchHistory(item.keyword)" />
        </li>
      </ul>
      <p v-else class="home-empty ds-body">搜过的词会留在这里</p>
    </HomeSection>
    <HomeSection v-sync v-if="ranking.length" title="B 站音乐区热门" :note="fetchedAt ? `${formatHomeUpdatedAt(fetchedAt, day)} 更新` : ''">
      <HomeSongList ranked :tracks="ranking.slice(0, 12)" :current-bvid="currentBvid" :playing="playing" :favorites="favorites" :callbacks="callbacks"
        :on-play="index => callbacks.playFeed('ranking', index)" :on-menu="(track, play, anchor) => openVideoMenu(track, favorites.has(track.bvid.toLowerCase()), play, callbacks, anchor)" />
    </HomeSection>
  </div>
</template>
