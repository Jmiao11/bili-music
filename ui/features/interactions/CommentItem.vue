<script setup lang="ts">
import { computed, ref } from "vue";
import DsButton from "../../shared/DsButton.vue";
import DsImagePreview from "../../shared/DsImagePreview.vue";
import Icon from "../../app/components/Icon.vue";
import { commentParts } from "./comment-text.ts";
import type { Comment, InteractionCallbacks } from "./interaction-state.ts";

const props = defineProps<{
  item: Comment;
  root?: string;
  recipient?: string;
  inConversation?: boolean;
  uid?: string;
  bvid: string;
  onInteract: InteractionCallbacks;
  duration: number;
  pageNumber: number;
  seek: (seconds: number) => void;
  reply: (item: Comment, root: string) => void;
  busy?: boolean;
  expanded?: boolean;
}>();
defineEmits<{ conversation: [] }>();
const preview = ref<number | null>(null);
const parts = computed(() => commentParts(props.item.message, props.item.emotes, props.duration, props.pageNumber));
const date = computed(() => new Date(props.item.time * 1000).toLocaleDateString("zh-CN"));
</script>
<template>
  <article class="comment-item">
    <img v-if="item.avatar" class="bili-avatar" :src="item.avatar" loading="lazy" referrerpolicy="no-referrer" alt="" />
    <span v-else class="bili-avatar">{{ item.name.slice(0, 1) }}</span>
    <div class="comment-copy">
      <header class="ds-caption">
        <strong>{{ item.name }}</strong>
        <small v-if="item.uid === uid">UP</small>
        <small v-if="item.pinned">置顶</small>
        <small v-if="item.featured">精选</small>
        <time class="ds-micro">{{ date }}</time>
      </header>
      <div class="comment-message ds-body"><span v-if="root && !/^回复\s*@/.test(item.message)" class="ds-caption">{{ recipient ? "回复 @" + recipient : "回复未显示的评论" }}&nbsp;</span><template v-for="(part, index) in parts" :key="index"><img v-if="part.image" class="comment-emote" :src="part.image" :alt="part.text" loading="lazy" referrerpolicy="no-referrer" /><button v-else-if="part.link" type="button" @click="onInteract.link(part.link)">{{ part.text }} ↗</button><button v-else-if="part.time !== undefined" type="button" @click="seek(part.time)">{{ part.text }}</button><template v-else>{{ part.text }}</template></template></div>
      <button v-for="(url, index) in item.pictures" :key="index" class="comment-photo" type="button" :aria-label="'预览图片 ' + (index + 1)" @click="preview = index">
        <img :src="url" alt="" referrerpolicy="no-referrer" loading="lazy" />
      </button>
      <DsImagePreview v-if="preview !== null" :pictures="item.pictures" :start="preview" @close="preview = null" />
      <footer class="ds-caption">
        <button type="button" :aria-pressed="item.liked" :aria-label="item.liked ? '取消评论点赞' : '给评论点赞'" :disabled="busy"
          @click="onInteract.write(bvid, { kind: 'commentLike', rpid: item.id, active: !item.liked })"><Icon name="like" :active="item.liked" />{{ item.likes }}</button>
        <button type="button" :disabled="busy" @click="reply(item, root ?? item.id)">回复</button>
        <button v-if="item.mine" type="button" :disabled="busy" @click="onInteract.dialog(bvid, 'delete', item.id)">删除</button>
        <DsButton v-if="root && !inConversation" size="sm" variant="quiet" @click="$emit('conversation')">查看对话</DsButton>
        <button v-if="!root && item.replies && !inConversation" type="button" :aria-expanded="expanded" @click="onInteract.toggleReplies(item.id)">
          {{ expanded ? '收起回复' : '展开 ' + item.replies + ' 条回复' }}<Icon name="expand" />
        </button>
      </footer>
      <slot />
    </div>
  </article>
</template>
