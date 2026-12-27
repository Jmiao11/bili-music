<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, onMounted, shallowRef } from "vue";
import DsButton from "../../shared/DsButton.vue";
import DsIconButton from "../../shared/DsIconButton.vue";
import { isTouch } from "../../platform/viewport.ts";
import { vSheet } from "../../shared/sheet.ts";
import CommentItem from "./CommentItem.vue";
import type { Comment, InteractionCallbacks, InteractionSnapshot } from "./interaction-state.ts";

const props = defineProps<{
  state: InteractionSnapshot;
  onInteract: InteractionCallbacks;
  mid?: number;
  duration: number;
  pageNumber: number;
  seek: (seconds: number) => void;
}>();
const embedded = isTouch();
const bv = computed(() => props.state.bvid);
const entry = computed(() => props.state.videos[bv.value]);
const page = computed(() => props.state.pages[""]);
const draft = computed(() => props.state.drafts[bv.value] ?? { message: "" });
const input = useTemplateRef<HTMLTextAreaElement>("input");
const picker = ref(false);
const vSync = {};
const packIndex = shallowRef(0);
const pack = computed(() => props.state.emotes?.packages?.[packIndex.value]);
function togglePicker() {
  picker.value = !picker.value;
  if (picker.value) void props.onInteract.loadEmotes();
}

const selection = shallowRef<{ root: string; dialog: string }>();
const pages = computed(() => props.state.pages);
const comments = computed(() => {
  const byId = new Map<string, Comment>();
  for (const group of Object.values(pages.value)) {
    for (const item of group.items) byId.set(item.id, item);
  }
  return byId;
});
function dialogId(item: Comment, root: string) {
  const seen = new Set<string>();
  while (!item.dialog && item.parent && item.parent !== root && !seen.has(item.id)) {
    seen.add(item.id);
    const parent = comments.value.get(item.parent);
    if (!parent) return item.parent;
    item = parent;
  }
  return item.dialog ?? item.id;
}
const conversation = computed(() => {
  const selected = selection.value;
  if (!selected) return;
  const group = pages.value[selected.root];
  if (!group || group.collapsed) return;
  const replies = group.items.filter(item => dialogId(item, selected.root) === selected.dialog);
  if (replies.length) return { root: selected.root, replies };
});
watch(conversation, value => { if (!value) selection.value = undefined; });
const roots = computed(() => conversation.value
  ? page.value?.items.filter(item => item.id === conversation.value?.root)
  : page.value?.items);
function back() {
  if (picker.value) picker.value = false;
  else if (conversation.value) selection.value = undefined;
  else close();
}
const shared = computed(() => ({
  bvid: bv.value, onInteract: props.onInteract, uid: entry.value?.video?.uid, busy: entry.value?.busy,
  duration: props.duration, pageNumber: props.pageNumber, seek: props.seek, reply,
}));
function change(message: string) {
  props.onInteract.draft(bv.value, { ...draft.value, message });
}
function reply(item: Comment, root: string) {
  props.onInteract.draft(bv.value, { message: draft.value.message, reply: { root, parent: item.id, name: item.name } });
  input.value?.focus();
}
function insert(emote: string) {
  const el = input.value!;
  const at = el.selectionStart;
  change(el.value.slice(0, at) + emote + el.value.slice(el.selectionEnd));
  picker.value = false;
  el.focus();
  el.setSelectionRange(at + emote.length, at + emote.length);
}
function send() {
  const { message, reply } = draft.value;
  if (!entry.value?.busy && message.trim()) void props.onInteract.write(bv.value, { kind: "send", message, root: reply?.root ?? null, parent: reply?.parent ?? null });
}
function scroll(event: Event) {
  const el = event.currentTarget as HTMLElement;
  if (!conversation.value && el.scrollHeight - el.clientHeight - el.scrollTop < 100 && !page.value?.error) void props.onInteract.load();
}
function close() {
  props.onInteract.comments(bv.value, false);
}
const closeButton = shallowRef<HTMLButtonElement | null>(null);
function focusDrawer() {
  if (props.state.open && closeButton.value && getComputedStyle(closeButton.value.closest(".bili-comments")!).position === "absolute") closeButton.value.focus();
}
onMounted(focusDrawer);
watch(() => props.state.open, focusDrawer, { flush: "post" });
</script>
<template>
  <section class="bili-comments" v-sheet="{ close, aside: true, disabled: embedded }" aria-label="视频评论" @keydown.esc.stop.prevent="back">
    <header>
      <strong v-if="!embedded" class="ds-label">评论 <span v-if="page">{{ page.total }}</span></strong>
      <div class="ds-seg" role="group" aria-label="评论排序">
        <button type="button" :aria-pressed="!state.latest" @click="onInteract.comments(bv, true, false)">热门</button>
        <button type="button" :aria-pressed="state.latest" @click="onInteract.comments(bv, true, true)">最新</button>
      </div>
      <DsIconButton icon="refresh" label="刷新评论" @click="onInteract.load('', true)" />
      <DsIconButton v-if="!embedded" :button-ref="element => { closeButton = element; }" icon="close" label="收起评论" @click="close" />
    </header>
    <div :key="conversation?.root ?? String(state.latest)" class="comment-scroll" tabindex="0" @scroll="scroll">
      <DsButton v-if="conversation" size="sm" variant="quiet" @click="selection = undefined">返回全部评论</DsButton>
      <CommentItem v-for="item in roots" :key="item.id" v-bind="shared" :item="item"
        :expanded="!!state.pages[item.id] && !state.pages[item.id].collapsed" :in-conversation="!!conversation">
        <div v-if="state.pages[item.id] && !state.pages[item.id].collapsed" class="comment-thread">
          <CommentItem v-for="child in conversation?.replies ?? state.pages[item.id].items" :key="child.id" v-bind="shared" :item="child" :root="item.id"
            :recipient="comments.get(child.parent ?? item.id)?.name" :in-conversation="!!conversation"
            @conversation="selection = { root: item.id, dialog: dialogId(child, item.id) }" />
          <p v-if="conversation && state.pages[item.id].more" class="ds-caption">仅显示已加载回复中的对话</p>
          <p v-if="state.pages[item.id].error" role="status" class="ds-caption">{{ state.pages[item.id].error }}</p>
          <DsButton v-if="state.pages[item.id].more" variant="quiet" size="sm" :disabled="state.pages[item.id].loading"
            @click="onInteract.load(item.id)">{{ state.pages[item.id].loading ? '加载中…' : '加载更多回复' }}</DsButton>
        </div>
      </CommentItem>
      <p v-if="page?.error || page?.loading || !page?.items.length" class="comment-status ds-caption" role="status">
        {{ page?.error || (page?.loading || entry?.loading ? '正在加载评论…' : page ? '还没有评论，来说说你的感受吧' : '') }}
      </p>
      <DsButton v-if="!conversation && page?.more && !page.loading" size="sm" variant="quiet" @click="onInteract.load()">{{ page.error ? '重试' : '加载更多评论' }}</DsButton>
    </div>
    <div v-if="entry?.error" class="ds-caption" role="status">{{ entry.error }}
      <DsButton v-if="mid || !entry.video" variant="quiet" size="sm" @click="onInteract.inspect(bv, true)">刷新状态</DsButton>
    </div>
    <form class="comment-form" @submit.prevent="send">
      <div v-if="draft.reply" class="ds-caption">回复 @{{ draft.reply.name }}
        <DsButton size="sm" variant="quiet" @click="onInteract.draft(bv, { message: draft.message })">取消回复</DsButton>
      </div>
      <textarea ref="input" class="ds-body" rows="2" aria-label="评论内容" :disabled="entry?.busy" :value="draft.message"
        :placeholder="mid ? '写下你的评论…' : '登录 B 站后发表评论'" @input="change(($event.target as HTMLTextAreaElement).value)" @keydown.ctrl.enter.prevent="send"></textarea>
      <div v-if="picker" class="comment-picker">
        <div v-if="state.emotes?.error" class="ds-caption" role="status">{{ state.emotes.error }}
          <DsButton variant="quiet" size="sm" @click="onInteract.loadEmotes()">重试</DsButton>
        </div>
        <span v-else-if="!state.emotes?.packages" class="ds-caption" role="status">正在加载表情…</span>
        <span v-else-if="!pack" class="ds-caption" role="status">暂无可用表情</span>
        <template v-else>
          <div v-if="state.emotes.packages.length > 1" class="comment-packs" role="group" aria-label="表情包">
            <DsButton v-sync v-for="(group, index) in state.emotes.packages" :key="index" size="sm" variant="quiet"
              :aria-pressed="packIndex === index" @click="packIndex = index">{{ group.name }}</DsButton>
          </div>
          <div :key="packIndex" class="comment-emotes">
            <DsButton v-sync v-for="(item, index) in pack.items" :key="index" size="sm" variant="quiet" :title="item.text"
              :aria-label="'插入' + item.text" :disabled="entry?.busy" @mousedown.prevent @click="insert(item.text)">
              <img v-if="item.url" :src="item.url" :alt="item.text" loading="lazy" referrerpolicy="no-referrer" />
              <template v-else>{{ item.text }}</template>
            </DsButton>
          </div>
        </template>
      </div>
      <footer>
        <DsIconButton icon="emoji" label="选择表情" :aria-expanded="picker" :disabled="entry?.busy" @click="togglePicker" />
        <DsButton variant="primary" type="submit" size="sm" :disabled="entry?.busy || entry?.loading || !draft.message.trim()">发送</DsButton>
      </footer>
    </form>
  </section>
</template>
