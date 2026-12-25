<script setup lang="ts">
import { computed } from "vue";
import { DropdownMenuItem } from "reka-ui";
import { interactionCounts, type InteractionCallbacks, type InteractionSnapshot } from "../../interactions/interaction-state.ts";
import { formatPlayCount } from "../../../shared/track-utils.ts";
import type { PlaybackCallbacks } from "../../playback/root-playback.ts";
import Icon from "../../../app/components/Icon.vue";
import DsMenu from "../../../shared/DsMenu.vue";
import type { TrackContextMenuState } from "../track-context-menu.ts";

const props = defineProps<{
  menu: TrackContextMenuState;
  barBvid: string;
  currentBvid: string;
  mid?: number;
  interactions: InteractionSnapshot;
  onInteract: InteractionCallbacks;
  /** 手机播放页把桌面摆在外面的操作收进这份菜单；桌面不传。 */
  phone?: Readonly<{ quality: string; track: CommandContract.TrackSnapshotInput | null; share(): void }>;
  callbacks: PlaybackCallbacks;
  onClose: () => void;
}>();

const bvid = computed(() => {
  const { payload } = props.menu;
  return payload.kind === "player" ? props.barBvid : payload.kind === "row" && !payload.collection ? payload.bvid : "";
});
const entry = computed(() => props.interactions.videos[bvid.value]);
const counts = computed(() => interactionCounts(entry.value));
const big = (value?: number) => value === undefined ? "" : formatPlayCount(value);
const blocked = computed(() => !!props.mid && (!entry.value?.status || entry.value.loading || entry.value.busy));

function run(fn?: () => void): void {
  props.onClose();
  fn?.();
}
function dialog(event: Event, kind: "coin" | "save"): void {
  if (props.mid) run(() => props.onInteract.dialog(bvid.value, kind));
  else { event.preventDefault(); props.onInteract.dialog(bvid.value, kind); }
}
</script>
<template>
  <DsMenu
    id="track-context-menu"
    :label="menu.payload.kind === 'batch' ? `批量操作 ${menu.payload.count} 项` : `更多操作：${menu.payload.title}`"
    menu-class="track-context-menu"
    :heading="menu.payload.kind === 'batch' ? undefined : menu.payload.title"
    :anchor="menu.anchor"
    :opener="menu.opener"
    :on-close="onClose"
  >
    <template v-if="menu.payload.kind === 'batch'">
      <div class="track-menu-header ds-micro">已选 {{ menu.payload.count }} 项</div>
      <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onAddToPlaylist)">
        <Icon name="plus" :size="16" /><span>批量加入歌单</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onAddToQueue" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onAddToQueue)">
        <Icon name="queueNext" :size="16" /><span>批量加入队列</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onUnfavorite" type="button" class="track-menu-item track-menu-item--danger ds-body" @select="run(menu.payload.onUnfavorite)">
        <Icon name="heart" :size="16" /><span>取消喜欢</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onRemoveFromPlaylist" type="button" class="track-menu-item track-menu-item--danger ds-body" @select="run(menu.payload.onRemoveFromPlaylist)">
        <Icon name="minus" :size="16" /><span>移出歌单</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onRemoveFromQueue" type="button" class="track-menu-item track-menu-item--danger ds-body" @select="run(menu.payload.onRemoveFromQueue)">
        <Icon name="x" :size="16" /><span>移出队列</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onRemoveFromHistory" type="button" class="track-menu-item track-menu-item--danger ds-body" @select="run(menu.payload.onRemoveFromHistory)">
        <Icon name="trash" :size="16" /><span>删除播放记录</span>
      </DropdownMenuItem>
      <div class="track-menu-sep" role="separator"></div>
      <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onClearSelection)">
        <Icon name="x" :size="16" /><span>取消选择</span>
      </DropdownMenuItem>
    </template>
    <template v-else-if="menu.payload.kind === 'row'">
      <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onPlay)">
        <Icon name="play" :size="16" /><span>立即播放</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onQueueNext" type="button" class="track-menu-item ds-body" :disabled="Boolean(menu.payload.unavailableReason)" @select="run(menu.payload.onQueueNext)">
        <Icon name="queueNext" :size="16" /><span>下一首播放</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onFavorite)">
        <Icon name="heart" :size="16" /><span>{{ menu.payload.collection ? (menu.payload.favorited ? '取消喜欢合集' : '喜欢合集') : (menu.payload.favorited ? '取消喜欢' : '喜欢') }}</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onAddToPlaylist)">
        <Icon name="plus" :size="16" /><span>加入歌单</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onRemoveFromPlaylist" type="button" class="track-menu-item track-menu-item--danger ds-body" @select="run(menu.payload.onRemoveFromPlaylist)">
        <Icon name="minus" :size="16" /><span>从歌单移除</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onRemoveFromQueue" type="button" class="track-menu-item track-menu-item--danger ds-body" @select="run(menu.payload.onRemoveFromQueue)">
        <Icon name="x" :size="16" /><span>移出队列</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onRemoveFromHistory" type="button" class="track-menu-item track-menu-item--danger ds-body" @select="run(menu.payload.onRemoveFromHistory)">
        <Icon name="trash" :size="16" /><span>删除播放记录</span>
      </DropdownMenuItem>
      <div class="track-menu-sep" role="separator"></div>
      <DropdownMenuItem as="button" v-if="menu.payload.collection && menu.payload.onOpenCollection" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onOpenCollection)">
        <Icon name="listMusic" :size="16" /><span>展开合集 ({{ menu.payload.collection.videoCount }})</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-else-if="menu.payload.onOpenPages" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onOpenPages)">
        <Icon name="listMusic" :size="16" /><span>{{ menu.payload.pageCount > 1 ? `查看分P (${menu.payload.pageCount}P)` : '查看分P' }}</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onShare" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onShare)">
        <Icon name="share" :size="16" /><span>复制链接</span>
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.onOpenVideo" type="button" class="track-menu-item ds-body" @select="run(menu.payload.onOpenVideo)">
        <Icon name="external" :size="16" /><span>在 B 站打开</span>
      </DropdownMenuItem>
    </template>
    <template v-if="bvid">
      <div v-if="menu.payload.kind === 'player' && menu.payload.videoTitle && menu.payload.videoTitle !== menu.payload.title" class="track-menu-source" :title="menu.payload.videoTitle"><small class="ds-micro">原视频</small><span class="ds-caption">{{ menu.payload.videoTitle }}</span></div>
      <div v-if="menu.payload.kind === 'row'" class="track-menu-sep" role="separator"></div>
      <template v-if="phone && menu.payload.kind === 'player'">
        <div class="track-menu-tiles">
          <DropdownMenuItem as="button" type="button" class="track-menu-item" :class="{ 'is-on': entry?.status?.liked }" :disabled="blocked" @select.prevent="onInteract.write(bvid, { kind: 'like', active: !entry?.status?.liked })">
            <Icon name="thumbsUp" :size="22" /><span>{{ entry?.status?.liked ? "已点赞" : "点赞" }}</span><small>{{ big(counts.likes) }}</small>
          </DropdownMenuItem>
          <DropdownMenuItem as="button" type="button" class="track-menu-item" :class="{ 'is-on': entry?.status?.coins }" :disabled="blocked || entry?.video?.uid === String(mid)" @select="dialog($event, 'coin')">
            <Icon name="coins" :size="22" /><span>{{ entry?.status?.coins ? `已投 ${entry.status.coins}` : "投币" }}</span><small>{{ big(counts.coins) }}</small>
          </DropdownMenuItem>
          <DropdownMenuItem as="button" type="button" class="track-menu-item" :class="{ 'is-on': entry?.status?.saved }" :disabled="blocked" @select="dialog($event, 'save')">
            <Icon name="star" :size="22" /><span>{{ entry?.status?.saved ? "已收藏" : "收藏" }}</span><small>{{ big(counts.favorites) }}</small>
          </DropdownMenuItem>
        </div>
        <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(() => callbacks.addPlaylistImmersive(phone?.track ?? null))"><Icon name="plus" :size="16" /><span>加入歌单</span></DropdownMenuItem>
        <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(callbacks.qualityToggle)"><Icon name="volume" :size="16" /><span>音质</span><small class="track-menu-value">{{ phone.quality }}</small></DropdownMenuItem>
        <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(() => { callbacks.openImmersive(); callbacks.openLyricsMatchPanel(false); })"><Icon name="lyrics" :size="16" /><span>匹配歌词</span></DropdownMenuItem>
        <DropdownMenuItem as="button" type="button" class="track-menu-item ds-body" @select="run(phone.share)"><Icon name="share" :size="16" /><span>复制链接</span></DropdownMenuItem>
      </template>
      <DropdownMenuItem v-if="!phone || menu.payload.kind !== 'player'" as="button" type="button" class="track-menu-item ds-body" :disabled="blocked"
        @select.prevent="onInteract.write(bvid, {kind:'like', active: !entry?.status?.liked})">
        <Icon name="thumbsUp" :size="16" />{{ entry?.status?.liked ? '取消点赞' : '点赞' }}
      </DropdownMenuItem>
      <DropdownMenuItem as="button" v-if="menu.payload.kind === 'player' && !phone" type="button" class="track-menu-item ds-body" :disabled="blocked || entry?.video?.uid === String(mid) || !!(entry?.status && entry.video && entry.status.coins >= entry.video.limit)"
        @select="dialog($event, 'coin')">
        <Icon name="coins" :size="16" />投币{{ entry?.status?.coins ? ' · 已投 ' + entry.status.coins : '' }}
      </DropdownMenuItem>
      <DropdownMenuItem v-if="!phone || menu.payload.kind !== 'player'" as="button" type="button" class="track-menu-item ds-body" :disabled="blocked"
        @select="dialog($event, 'save')">
        <Icon name="star" :size="16" />{{ entry?.status?.saved ? '已收藏到 B 站' : '收藏到 B 站' }}
      </DropdownMenuItem>
      <template v-if="menu.payload.kind === 'player'">
        <DropdownMenuItem v-if="!phone" as="button" type="button" class="track-menu-item ds-body" :disabled="currentBvid !== bvid"
          @select="run(() => { callbacks.openImmersive(); onInteract.comments(bvid, true) })">
          <Icon name="message" :size="16" />评论
        </DropdownMenuItem>
        <DropdownMenuItem as="button" id="bar-open-video" type="button" class="track-menu-item ds-body" @select="run(() => callbacks.openVideo(bvid))">
          <Icon name="external" :size="16" />在 B 站打开
        </DropdownMenuItem>
      </template>
      <div v-if="entry?.error" role="status" class="track-menu-header ds-caption">{{ entry.error }}</div>
    </template>
  </DsMenu>
</template>
