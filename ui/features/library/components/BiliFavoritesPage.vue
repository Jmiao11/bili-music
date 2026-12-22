<script setup lang="ts">
import type { PageCallbacks } from "../../../app/root-controls.ts";
import type { LibrarySnapshot } from "../library-state.ts";
import CoverImage from "./CoverImage.vue";
import Icon from "../../../app/components/Icon.vue";

const props = defineProps<{ callbacks: PageCallbacks; library: LibrarySnapshot; mid?: number }>();

function linkedId(folder?: CommandContract.AccountFavoriteFolder) {
  return props.library.playlists.find(({ linkedSource: source }) => {
    if (!source) return false;
    if (!folder) return source.kind === "bili-toview" && source.accountMid === props.mid;
    if (source.kind !== folder.kind) return false;
    if (folder.kind === "bili-fav") return source.mediaId === folder.mediaId && (!source.isPrivate || source.accountMid === props.mid);
    return source.targetMid === folder.targetMid && source.collectionId === folder.collectionId;
  })?.id;
}

function sections(folders: NonNullable<LibrarySnapshot["view"]["folders"]>) {
  return [
    { title: "我创建的收藏夹", rows: folders.created },
    ...(folders.collected.length ? [{ title: "我订阅的收藏夹与合集", rows: folders.collected }] : []),
  ].map(group => ({ ...group, rows: group.rows.map(folder => ({ folder, id: linkedId(folder) })) }));
}
</script>

<template>
  <section id="bili-favorites" aria-labelledby="bili-favorites-title">
    <header class="folder-tools">
      <button type="button" id="bili-favorites-back" class="ds-btn ds-btn--quiet ds-body" @click="callbacks.closeFolders()"><Icon name="chevronLeft" :size="16" />返回我的歌单</button>
      <button type="button" class="ds-btn ds-body" :disabled="library.view.folderBusy || library.view.linking" @click="callbacks.reloadFolders()"><Icon name="refresh" :size="14" />刷新</button>
    </header>
    <h1 id="bili-favorites-title">B 站收藏夹</h1>
    <p class="ds-body">普通导入只保存一次。关联歌单会自动追加新曲目，保留你的排序。</p>
    <div class="folder-grid">
      <article class="folder-card">
        <strong>稍后再看</strong>
        <button v-if="linkedId()" type="button" class="ds-btn ds-body" @click="callbacks.playlist(linkedId()!)">已关联 · 打开歌单</button>
        <button v-else type="button" class="ds-btn ds-body" :disabled="library.view.linking" @click="callbacks.createLinked()">关联歌单</button>
      </article>
      <article class="folder-card">
        <strong>通过链接导入或关联</strong>
        <button type="button" class="ds-btn ds-body" :disabled="library.view.linking" @click="callbacks.importFolder()">粘贴收藏夹、合集或系列链接</button>
      </article>
    </div>
    <p v-if="library.view.linking || library.view.linkError" role="status">{{ library.view.linking ? '正在关联…' : library.view.linkError }}</p>
    <p v-if="library.view.folderBusy" role="status">正在读取收藏夹…</p>
    <div v-else-if="library.view.folderError" role="status">{{ library.view.folderError }}<button type="button" class="ds-btn ds-body" @click="callbacks.reloadFolders()">重试</button></div>
    <template v-else-if="library.view.folders">
      <section v-for="group in sections(library.view.folders)" :key="group.title">
        <h2>{{ group.title }}</h2>
        <p v-if="!group.rows.length" class="ds-body">还没有创建收藏夹</p>
        <div v-else class="folder-grid">
          <article v-for="{ folder, id } in group.rows" :key="folder.url" class="folder-card">
            <div class="folder-info">
              <span class="folder-art"><CoverImage :src="folder.coverUrl ?? ''" bucket="thumb" /></span>
              <div>
                <strong>{{ folder.title }}</strong>
                <p class="ds-caption">{{ folder.count }} 首 · {{ folder.kind === 'bili-season' ? '合集' : folder.isPrivate ? '私密' : '公开' }}</p>
              </div>
            </div>
            <div v-if="id" class="folder-tools"><span class="ds-caption">已关联</span><button type="button" class="ds-btn ds-body" @click="callbacks.playlist(id)">打开歌单</button></div>
            <div v-else class="folder-tools">
              <button v-if="folder.kind === 'bili-fav'" class="ds-btn ds-body" type="button" :disabled="library.view.linking" @click="callbacks.importFolder(folder)">普通导入</button>
              <button class="ds-btn ds-btn--primary ds-label" type="button" :disabled="library.view.linking" @click="callbacks.createLinked(folder)">关联歌单</button>
            </div>
          </article>
        </div>
      </section>
    </template>
  </section>
</template>
