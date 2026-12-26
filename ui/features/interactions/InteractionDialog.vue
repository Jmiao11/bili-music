<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { isAndroid } from "../../platform/viewport.ts";
import DsDialog from "../../shared/DsDialog.vue";
import DsButton from "../../shared/DsButton.vue";
import DsSwitch from "../../shared/DsSwitch.vue";
import DsCheck from "../../shared/DsCheck.vue";
import Icon from "../../app/components/Icon.vue";
import FolderInfo from "../library/components/FolderInfo.vue";
import { trapFocus } from "../../shared/focus-trap.ts";
import type { InteractionCallbacks, InteractionSnapshot } from "./interaction-state.ts";

const props = defineProps<{
  dialog: NonNullable<InteractionSnapshot["dialog"]>;
  state: InteractionSnapshot;
  onInteract: InteractionCallbacks;
}>();
const title = { coin: "投币", save: "收藏到 B 站", delete: "删除评论" };
const opener = document.activeElement;
const mask = ref<HTMLDivElement | null>(null);
onMounted(() => mask.value?.querySelector("button")?.focus());
onUnmounted(() => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); });
const entry = computed(() => props.state.videos[props.dialog.bvid]);
const amount = ref(1);
const liked = ref(false);
const changed = ref<string[]>([]);
const limit = computed(() => Math.max(0, Math.min(Math.floor(props.dialog.balance ?? 0),
  (entry.value.video?.limit ?? 0) - (entry.value.status?.coins ?? 0))));
const full = computed(() => props.dialog.kind === "coin" && !!entry.value.video && (entry.value.status?.coins ?? 0) >= entry.value.video.limit);
const disabled = computed(() => entry.value.busy || !!props.dialog.error ||
  (props.dialog.kind === "coin" && !limit.value) || (props.dialog.kind === "save" && !changed.value.length));
function submit() {
  const { kind, bvid, folders, rpid } = props.dialog;
  if (disabled.value) return;
  if (kind === "delete" && rpid) return props.onInteract.write(bvid, { kind, rpid });
  if (kind === "coin") return props.onInteract.write(bvid, { kind, amount: amount.value, liked: liked.value, previous: entry.value.status!.coins });
  if (kind === "save" && folders) {
    const ids = (selected: boolean) => folders.filter(f => f.selected === selected && changed.value.includes(f.mediaId)).map(f => f.mediaId);
    return props.onInteract.write(bvid, { kind, add: ids(false), remove: ids(true) });
  }
}
</script>
<template>
  <DsDialog id="interaction-dialog" class="is-confirmation" open :hidden="false" title-id="interaction-title" :title="title[dialog.kind]"
    subtitle-id="interaction-video" :subtitle="entry.video?.name ?? dialog.bvid"
    panel-class="settings-panel panel interaction-panel"
    :mask-ref="node => mask = node" :on-close="onInteract.closeDialog"
    @keydown.esc.stop.prevent="onInteract.closeDialog" @keydown.tab="trapFocus($event, mask!)" @click.self="onInteract.closeDialog">
    <form class="interaction-form ds-body" @submit.prevent="submit">
      <p v-if="dialog.error" role="alert">{{ dialog.error }}</p>
      <p v-else-if="dialog.kind === 'delete'">确定删除这条评论？删除后无法恢复。</p>
      <template v-else-if="dialog.balance !== undefined">
        <p>剩余 {{ dialog.balance }} 枚硬币 · 已投 {{ entry.status?.coins }} 枚</p>
        <p v-if="isAndroid() && entry.video?.limit === 1">B 站规定，转载视频最多只能投 1 枚硬币。</p>
        <template v-if="limit">
          <div class="coin-options" role="group" aria-label="投几枚">
            <DsButton v-for="n in limit" :key="n" :aria-pressed="amount === n" @click="amount = n"><Icon name="coin" /><span>{{ n }} 枚</span></DsButton>
          </div>
          <label class="coin-like"><span>同时点赞</span><DsSwitch :checked="liked" :on-change="v => liked = v" /></label>
        </template>
        <p v-else>{{ full ? '这个视频已经投满了，谢谢支持。' : dialog.balance < 1 ? '硬币余额不足' : '此视频已无法继续投币' }}</p>
      </template>
      <ul v-else-if="dialog.folders?.length" class="pick-list">
        <li v-for="f in dialog.folders" :key="f.mediaId">
          <DsCheck :checked="f.selected !== changed.includes(f.mediaId)" :disabled="entry.busy"
            :on-change="() => changed = changed.includes(f.mediaId) ? changed.filter(id => id !== f.mediaId) : [...changed, f.mediaId]"><FolderInfo :folder="f" /></DsCheck>
        </li>
      </ul>
      <p v-else-if="dialog.folders">请先在 B 站创建收藏夹</p>
      <p v-else role="status">正在加载…</p>
      <footer class="library-modal-actions">
        <DsButton variant="quiet" @click="onInteract.closeDialog">{{ full ? '知道了' : '取消' }}</DsButton>
        <DsButton v-if="!full" type="submit" :variant="dialog.kind === 'delete' ? 'danger' : 'solid'" :disabled="disabled">
          {{ entry.busy ? '提交中…' : dialog.kind === 'delete' ? '确认删除' : dialog.kind === 'coin' ? '确认投币' : '保存' }}
        </DsButton>
      </footer>
    </form>
  </DsDialog>
</template>
