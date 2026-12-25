<script setup lang="ts">
import { computed } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import DsButton from "../../../shared/DsButton.vue";
import DsHit from "../../../shared/DsHit.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import DsPageHead from "../../../shared/DsPageHead.vue";
import type { PlaylistRowModel } from "../../tracks/track-list-model.ts";
import { sourceLabel, type LibrarySnapshot } from "../library-state.ts";
import CoverImage from "./CoverImage.vue";
import FolderInfo from "./FolderInfo.vue";

const props = defineProps<{ callbacks: PageCallbacks; library: LibrarySnapshot; rows: readonly PlaylistRowModel[]; mid?: number }>();
const busy = computed(() => props.library.view.linking);

/** 已关联的是本地数据，读不到收藏夹时也能用。 */
const linked = computed(() => props.library.playlists.flatMap(playlist => {
  const row = playlist.linkedSource && props.rows.find(({ key }) => key === playlist.id);
  const first = playlist.items[0];
  return row ? [{ row, label: sourceLabel(playlist.linkedSource!), cover: first ? first.kind === "video" ? first.video.thumbnailUrl : first.thumbnailUrl : "" }] : [];
}));
function isLinked(folder?: CommandContract.AccountFavoriteFolder): boolean {
  return props.library.playlists.some(({ linkedSource: source }) => {
    if (!source) return false;
    if (!folder) return source.kind === "bili-toview" && source.accountMid === props.mid;
    if (source.kind !== folder.kind) return false;
    if (folder.kind === "bili-fav") return source.mediaId === folder.mediaId && (!source.isPrivate || source.accountMid === props.mid);
    return source.targetMid === folder.targetMid && source.collectionId === folder.collectionId;
  });
}
const sections = computed(() => {
  const folders = props.library.view.folders;
  if (!folders) return [];
  return [{ title: "我创建的", own: true, folders: folders.created }, { title: "我订阅的", own: false, folders: folders.collected }]
    .map(group => {
      const rows = group.folders.filter(folder => !isLinked(folder));
      // 标题上的数字就是下面列出的行数，已关联的在上面那一段。
      return { ...group, rows, total: rows.length + (group.own && !isLinked() ? 1 : 0) };
    })
    .filter(group => group.own || group.rows.length);
});
// 插槽里的内容要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <section id="bili-favorites" aria-labelledby="bili-favorites-title">
    <DsButton id="bili-favorites-back" variant="quiet" size="sm" class="home-feed-back" @click="callbacks.closeFolders()"><Icon name="chevronLeft" :size="14" />我的歌单</DsButton>
    <DsPageHead v-sync title="B 站收藏夹" title-id="bili-favorites-title" meta="关联后会自动追加新收藏的歌，并保留你的排序；导入只保存这一次。">
      <DsButton :disabled="busy" @click="callbacks.importFolder()"><Icon name="link" :size="16" />粘贴链接</DsButton>
      <DsIconButton icon="refresh" label="刷新" :disabled="library.view.folderBusy || busy" @click="callbacks.reloadFolders()" />
    </DsPageHead>
    <p v-if="busy || library.view.linkError" class="folder-notice ds-body" role="status">{{ busy ? '正在关联，读完就会打开新歌单…' : library.view.linkError }}</p>

    <section v-if="linked.length" class="folder-section">
      <h2 class="ds-section">已关联<small class="ds-caption">{{ linked.length }}</small></h2>
      <ul class="folder-cards">
        <li v-for="{ row, label, cover } in linked" :key="row.key" class="folder-card">
          <DsHit :label="`打开歌单 ${row.name}`" @click="callbacks.playlist(row.key)" />
          <span class="folder-card-cover"><CoverImage :src="cover" bucket="wide" :icon-size="20" /></span>
          <span class="pick-copy"><strong :title="row.name">{{ row.name }}</strong><small v-if="label !== row.name">{{ label }}</small><small>{{ row.meta }}</small></span>
          <DsIconButton class="folder-card-unlink" size="sm" icon="unlink" :label="`解除关联 ${row.name}`" title="解除关联，歌单和里面的歌会留下" @click="callbacks.unlink(row.key)" />
          <DsIconButton v-if="row.count" class="folder-card-play" icon="play" :label="`播放歌单 ${row.name}`" @click="row.onPlay()" />
        </li>
      </ul>
    </section>

    <div v-if="library.view.folderBusy" class="folder-rows is-loading" role="status"><i v-for="n in 8" :key="n" class="folder-row"></i><span class="sr-only">正在读取收藏夹…</span></div>
    <div v-else-if="library.view.folderError" class="folder-notice ds-body" role="status">{{ library.view.folderError }}<DsButton size="sm" @click="callbacks.reloadFolders()">重试</DsButton></div>
    <section v-for="group in sections" v-else :key="group.title" class="folder-section">
      <h2 class="ds-section">{{ group.title }}<small class="ds-caption">{{ group.total }}</small></h2>
      <ul class="folder-rows">
        <li v-if="group.own && !isLinked()" class="folder-row">
          <span class="folder-art"><Icon name="clock" :size="16" /></span>
          <span class="pick-copy"><strong>稍后再看</strong><small>私密</small></span>
          <DsButton size="sm" variant="quiet" aria-label="关联稍后再看" :disabled="busy" @click="callbacks.createLinked()"><Icon name="link" :size="14" />关联</DsButton>
        </li>
        <li v-for="folder in group.rows" :key="folder.url" class="folder-row">
          <FolderInfo :folder="folder" />
          <DsButton v-if="folder.kind === 'bili-fav'" size="sm" variant="quiet" :aria-label="`导入${folder.title}`" :disabled="busy" @click="callbacks.importFolder(folder)">导入</DsButton>
          <DsButton size="sm" variant="quiet" :aria-label="`关联${folder.title}`" :disabled="busy" @click="callbacks.createLinked(folder)"><Icon name="link" :size="14" />关联</DsButton>
        </li>
      </ul>
      <p v-if="group.own && !group.folders.length" class="ds-caption folder-empty">还没有创建收藏夹</p>
      <p v-else-if="!group.rows.length && isLinked()" class="ds-caption folder-empty">都已经关联了</p>
    </section>
  </section>
</template>
