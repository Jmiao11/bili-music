<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import CoverImage from "./CoverImage.vue";
import DsCheck from "../../../shared/DsCheck.vue";
import { isAndroid } from "../../../platform/viewport.ts";
import type { LibrarySnapshot } from "../library-state.ts";
import { displaySongTitle, displayThumbnailUrl, formatDuration, songArtist, songTitle } from "../../../shared/track-utils.ts";
import { libraryVideos } from "../library-entry.ts";

const props = defineProps<{
  kind: Exclude<LibrarySnapshot["session"]["kind"], "generic">;
  data: LibrarySnapshot["session"]["data"];
  busy: boolean;
  primaryLabel?: string;
  unavailable: NonNullable<LibrarySnapshot["session"]["data"]["unavailable"]>;
  locations: ReadonlyMap<string, string>;
  favorites: LibrarySnapshot["favorites"];
  playlists: LibrarySnapshot["playlists"];
  onName: (name: string) => void;
  onLink: (link: string) => void;
  onSubmitName: (name: string) => void;
  onSubmitChoose: (id: string) => void;
  onCreateAndAdd: (name: string) => void;
  onSubmitImport: (link: string, name: string, picked?: readonly string[]) => void;
  onClose: () => void;
  onSubmitDelete: () => void;
  onSubmitPurge: () => void;
}>();
let active = true;
/* 导入前选歌：默认全选，记下去掉的。 */
const found = computed(() => props.data.found?.tracks ?? []);
const dropped = ref<ReadonlySet<string>>(new Set());
function pick(bvid: string, checked: boolean) {
  const next = new Set(dropped.value);
  if (checked) next.delete(bvid); else next.add(bvid);
  dropped.value = next;
}
onUnmounted(() => { active = false; });
function close() { if (active) props.onClose(); }
const nameInput = ref<HTMLInputElement | null>(null), linkInput = ref<HTMLInputElement | null>(null), primary = ref<HTMLButtonElement | null>(null);
function bindPrimary(element: HTMLButtonElement | null) { primary.value = element; }
onMounted(() => { if (linkInput.value && props.data.folder) linkInput.value.value = props.data.folder.url; if (nameInput.value) nameInput.value.value = props.data.name ?? ""; });
watch(() => props.data.name, value => { if (nameInput.value && nameInput.value.value !== value) nameInput.value.value = value ?? ""; }, { flush: "sync" });
function inputName(event: Event) { if (active) props.onName((event.target as HTMLInputElement).value); }
function inputLink(event: Event) { if (active) props.onLink((event.target as HTMLInputElement).value); }
function enter(event: KeyboardEvent) { if (event.key === "Enter") { event.preventDefault(); primary.value?.click(); } }
function choose(id: string) { if (active) props.onSubmitChoose(id); }
function submit() {
  if (!active) return;
  const name = nameInput.value?.value ?? "";
  if (props.kind === "name") props.onSubmitName(name);
  else if (props.kind === "choose") props.onCreateAndAdd(name);
  else if (props.kind === "favoriteImport") props.onSubmitImport(props.data.link || linkInput.value?.value || "", name, found.value.filter(track => !dropped.value.has(track.bvid)).map(track => track.bvid));
  else (props.kind === "delete" ? props.onSubmitDelete : props.onSubmitPurge)();
}
const choices = props.playlists.map(playlist => ({ id: playlist.id, name: playlist.name, count: playlist.items.length, cover: playlist.items[0]?.kind === "video" ? playlist.items[0].video.thumbnailUrl : playlist.items[0]?.thumbnailUrl ?? "",
  alreadyIn: props.data.collectionChoose
    ? !props.data.collectionChoose.split && playlist.items.some(entry => entry.kind === "collection" && entry.collectionId === props.data.collectionChoose?.collection.collectionId)
    : props.data.batchTracks?.length
      ? props.data.batchTracks.every(item => item.kind === "collection"
        ? playlist.items.some(entry => entry.kind === "collection" && entry.collectionId === item.collection.collectionId)
        : libraryVideos(playlist.items).some(video => video.bvid.toLowerCase() === item.track.bvid.toLowerCase()))
      : libraryVideos(playlist.items).some(item => item.bvid.toLowerCase() === props.data.track?.bvid.toLowerCase()) }));
const nameLabel = props.data.mode === "rename" ? "保存" : props.data.track ? "新建并加入" : "创建";
const rows = (() => {
  const snapshots = new Map<string, ReturnType<typeof libraryVideos>[number]>();
  for (const track of libraryVideos(props.favorites)) snapshots.set(track.bvid.toLowerCase(), track);
  for (const playlist of props.playlists) for (const track of libraryVideos(playlist.items ?? [])) {
    const key = track.bvid.toLowerCase();
    if (!snapshots.has(key)) snapshots.set(key, track);
  }
  return props.unavailable.map(item => {
    const key = item.bvid.toLowerCase(), snapshot = snapshots.get(key);
    return { bvid: item.bvid, title: displaySongTitle(snapshot ? songTitle(snapshot) : item.bvid), thumbnail: snapshot?.thumbnailUrl, reason: item.reason, location: props.locations.get(key) ?? "" };
  });
})();
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>

<template>
  <template v-if="kind === 'delete'">
    <p class="library-confirm-copy">{{ data.mode === 'unlink' ? '保留当前歌单、曲目和排序，之后不再自动更新。' : data.mode === 'exclude' ? '只影响这个歌单，不会改动 B 站上的收藏夹。' : '这个操作会移除歌单和其中的条目，之后需要重新创建。' }}</p>
    <div class="library-modal-actions"><DsButton variant="quiet" size="sm" @click="close">取消</DsButton><DsButton v-sync variant="danger" data-library-primary :disabled="busy" @click="submit">{{ primaryLabel || '删除' }}</DsButton></div>
  </template>
  <template v-else-if="kind === 'loudness'">
    <p class="library-confirm-copy">不同 UP 主上传的音源响度差别很大，切歌时忽大忽小。开启后，播放器会把音量补偿到接近的水平。</p>
    <template v-if="isAndroid()">
      <p class="library-confirm-copy"><strong>需要先测量。</strong>从头听完一首歌后，下次再听同一音质就会生效。跳过或拖动进度时不会记录这次测量。</p>
      <p class="library-confirm-copy"><strong>只会调小，不会调大。</strong>较轻的歌曲保持原音量。</p>
      <p class="library-confirm-copy">测量使用播放时解码的声音，不额外消耗流量。</p>
    </template>
    <template v-else>
      <p class="library-confirm-copy"><strong>需要先测量。</strong>每首歌播放约 30 秒后会自动在后台测量一次，测完才会生效，下次再听就是直接生效的。所以刚开启时你会觉得没什么变化，听一段时间后效果才明显。</p>
      <p class="library-confirm-copy"><strong>只会调小，不会调大。</strong>受浏览器限制只能衰减，整体音量会略低于原先，把系统音量推高一档即可。</p>
      <p class="library-confirm-copy">测量需要重新下载一遍音频，会消耗一些流量。</p>
    </template>
    <div class="library-modal-actions"><DsButton v-sync data-library-primary :disabled="busy" @click="close">{{ primaryLabel || '知道了' }}</DsButton></div>
  </template>
  <template v-else-if="kind === 'purge'">
    <p v-if="!rows.length" class="library-empty-copy">没有失效曲目。</p>
    <template v-else>
      <div class="unavailable-purge-list"><div v-for="row in rows" :key="row.bvid" class="unavailable-purge-item"><span class="unavailable-purge-cover"><img v-if="row.thumbnail" :src="displayThumbnailUrl(row.thumbnail)" alt="" :loading.prop="'lazy'" :referrerPolicy.prop="'no-referrer'"><span v-else class="cover-placeholder"></span></span><span class="unavailable-purge-copy"><strong>{{ row.title }}</strong><span class="unavailable-purge-reason">{{ row.reason }}</span><span class="unavailable-purge-location">{{ row.location }}</span></span></div></div>
      <div class="library-modal-actions"><DsButton variant="quiet" size="sm" @click="close">取消</DsButton><DsButton v-sync variant="danger" data-library-primary :disabled="busy" @click="submit">{{ primaryLabel || '全部清理' }}</DsButton></div>
    </template>
  </template>
  <template v-else-if="kind === 'name'">
    <label class="library-name-field ds-field"><span class="ds-label">歌单名称</span><span class="ds-input ds-body"><input ref="nameInput" type="text" maxlength="40" placeholder="输入歌单名称" @input="inputName" @keydown="enter"></span></label>
    <div class="library-modal-actions"><DsButton variant="quiet" size="sm" @click="close">取消</DsButton><DsButton v-sync :button-ref="bindPrimary" variant="solid" data-library-primary :disabled="busy" @click="submit">{{ primaryLabel || nameLabel }}</DsButton></div>
  </template>
  <template v-else-if="kind === 'favoriteImport'">
    <label class="library-name-field ds-field" :hidden="!!data.found"><span class="ds-label">收藏夹链接</span><span class="ds-input ds-body"><input ref="linkInput" type="text" maxlength="4096" placeholder="https://space.bilibili.com/…/favlist?fid=…" :disabled="!!data.linkDisabled" @input="inputLink" @keydown="enter"></span></label>
    <label class="library-name-field ds-field" :hidden="!data.nameVisible"><span class="ds-label">歌单名称</span><span class="ds-input ds-body"><input ref="nameInput" type="text" maxlength="40" placeholder="输入歌单名称" :disabled="busy && !!data.found" @input="inputName" @keydown="enter"></span></label>
    <template v-if="data.found">
      <DsCheck class="pick-all" :checked="!dropped.size" :disabled="busy" :on-change="checked => dropped = new Set(checked ? [] : found.map(track => track.bvid))">
        <span>已选 {{ found.length - dropped.size }} / {{ found.length }} 首</span>
        <small v-if="data.found.skipped || data.found.truncated" class="ds-caption">{{ [data.found.skipped && `跳过了 ${data.found.skipped} 个放不了的`, data.found.truncated && '只读取前 200 首'].filter(Boolean).join(' · ') }}</small>
      </DsCheck>
      <ul class="pick-list">
        <li v-for="track in found" :key="track.bvid">
          <DsCheck :checked="!dropped.has(track.bvid)" :disabled="busy" :on-change="checked => pick(track.bvid, checked)">
            <span class="pick-cover"><CoverImage :src="track.thumbnailUrl" bucket="wide" /></span>
            <span class="pick-copy"><strong>{{ displaySongTitle(songTitle(track)) }}</strong><small>{{ songArtist(track) }}</small></span>
            <time v-if="track.durationSeconds" class="ds-caption">{{ formatDuration(track.durationSeconds) }}</time>
          </DsCheck>
        </li>
      </ul>
    </template>
    <div class="library-modal-actions"><DsButton variant="quiet" size="sm" @click="close">取消</DsButton><DsButton v-sync :button-ref="bindPrimary" variant="solid" data-library-primary :disabled="busy || !!data.found && dropped.size === found.length" @click="submit">{{ data.found ? `导入 ${found.length - dropped.size} 首` : primaryLabel || '读取收藏夹' }}</DsButton></div>
  </template>
  <template v-else>
    <div class="playlist-picker"><p v-if="!choices.length" class="library-empty-copy">还没有歌单。先在下方新建一个，再把这首歌放进去。</p><template v-else><button v-for="playlist in choices" :key="playlist.id" type="button" :class="['playlist-choice', { 'is-added': playlist.alreadyIn }]" :aria-disabled="playlist.alreadyIn ? 'true' : undefined" @click="choose(playlist.id)"><span class="pick-cover"><CoverImage :src="playlist.cover" bucket="wide" /></span><span class="pick-copy"><strong>{{ playlist.name }}</strong><small>{{ playlist.count }} 首</small></span><small v-if="playlist.alreadyIn">已添加</small></button></template></div>
    <div class="library-divider">新建歌单</div>
    <label class="library-name-field ds-field"><span class="ds-label">歌单名称</span><span class="ds-input ds-body"><input ref="nameInput" type="text" maxlength="40" placeholder="输入歌单名称" @input="inputName" @keydown="enter"></span></label>
    <div class="library-modal-actions"><DsButton variant="quiet" size="sm" @click="close">取消</DsButton><DsButton v-sync :button-ref="bindPrimary" variant="solid" data-library-primary :disabled="busy" @click="submit">{{ primaryLabel || '新建并加入' }}</DsButton></div>
  </template>
</template>
