<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import type { HomeSnapshot } from "../../../store/app-state.ts";
import { musicChannels } from "../../../store/app-state.ts";
import type { RecentSnapshot } from "../../recent/recent-state.ts";
import type { TrackListModel } from "../../tracks/root-lists.ts";
import type { mainWindowRefs } from "../../../platform/main-window-refs.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import { formatHomeTrackDuration, formatPlayCount, songArtist, songTitle } from "../../../shared/track-utils.ts";
import { formatAiGeneratedDate, formatHomeUpdatedAt, homeFeeds } from "../home-view.ts";
import type { HomeFeed } from "../home-view.ts";
import { diverseDiscoveryContent, feedTracks, parseDisplayTitle } from "../discover-content.ts";
import type { DiscoveryEntry, DiscoveryTrack } from "../discover-content.ts";
import DiscoverSongRow from "./DiscoverSongRow.vue";
import CoverImage from "../../library/components/CoverImage.vue";
import StackedCover from "../../library/components/StackedCover.vue";
import { coverWindow } from "../../library/cover-art.ts";
import type { CoverTone, CoverTrack } from "../../library/cover-art.ts";

const props = defineProps<{
  home: HomeSnapshot;
  isLoggedIn: boolean;
  items: RecentSnapshot["items"];
  library: ApplicationSnapshot["library"];
  day: number;
  list: TrackListModel | null;
  currentBvid: string;
  playing?: boolean;
  callbacks: PageCallbacks;
  focusRefs: Pick<typeof mainWindowRefs, "homeFeedBack" | "channelOpen" | "channelPreview" | "homeFeedCardOpen">;
}>();

type ExploreTab = "ranking" | "newSongs" | "channel";
const exploreTab = shallowRef<ExploreTab>("ranking");
const recentStrip = shallowRef<HTMLUListElement | null>(null);
const recentOverflow = shallowRef(false);
const recentCanLeft = shallowRef(false);
const recentCanRight = shallowRef(false);
const spotlightBackdrop = shallowRef<{ bvid: string; url: string }>({ bvid: "", url: "" });
let recentResizeObserver: ResizeObserver | null = null;

function onSpotlightCover(bvid: string, url: string): void {
  if (spotlightBackdrop.value.bvid === bvid && spotlightBackdrop.value.url === url) return;
  spotlightBackdrop.value = { bvid, url };
}

function spotlightStyle(bvid: string) {
  return spotlightBackdrop.value.bvid === bvid && spotlightBackdrop.value.url
    ? { "--spotlight-image": `url(${JSON.stringify(spotlightBackdrop.value.url)})` }
    : undefined;
}

const lists = ["ranking", "newSongs"] as const;
const orders = [
  { id: "default", title: "推荐排序" },
  { id: "pubdate", title: "最近发布" },
  { id: "playCount", title: "最多播放" },
] as const;
const feedTones: Record<HomeFeed, CoverTone> = { ai: "green", following: "teal", forYou: "purple", ranking: "coral", newSongs: "teal" };
const extraChannels = musicChannels.slice(5);

const content = computed(() => diverseDiscoveryContent(props.home));
const currentChannel = computed(() => musicChannels.find(item => item.id === props.home.channel) ?? musicChannels[0]);
const extraSelected = computed(() => exploreTab.value === "channel" && extraChannels.some(item => item.id === props.home.channel));
const channelTime = computed(() => formatHomeUpdatedAt(content.value.channel.fetchedAt, props.day));
const spotlightEntries = computed(() => (content.value.spotlight ? [content.value.spotlight] : []));
const favoriteBvids = computed(() => new Set(
  props.library.favorites
    .filter((entry): entry is Extract<typeof entry, { kind: "video" }> => entry.kind === "video")
    .map(entry => entry.video.bvid.toLowerCase()),
));
const spotlightFavorite = computed(() => {
  const bvid = content.value.spotlight?.track.bvid.toLowerCase();
  return Boolean(bvid && favoriteBvids.value.has(bvid));
});

function pickChannel(id: typeof musicChannels[number]["id"]): void {
  exploreTab.value = "channel";
  props.callbacks.selectChannel(id);
}

function chooseExtra(event: Event): void {
  const id = (event.currentTarget as HTMLSelectElement).value;
  const channel = extraChannels.find(item => item.id === id);
  if (channel) pickChannel(channel.id);
}

function syncRecentBounds(): void {
  const node = recentStrip.value;
  if (!node || node.clientWidth <= 0) {
    const fallback = props.items.length > 4;
    recentOverflow.value = fallback;
    recentCanLeft.value = false;
    recentCanRight.value = fallback;
    return;
  }
  const overflow = node.scrollWidth - node.clientWidth > 2;
  recentOverflow.value = overflow;
  recentCanLeft.value = overflow && node.scrollLeft > 2;
  recentCanRight.value = overflow && node.scrollLeft + node.clientWidth < node.scrollWidth - 2;
}

function scrollRecent(direction: -1 | 1): void {
  const node = recentStrip.value;
  if (!node) return;
  const step = Math.max(260, Math.round(node.clientWidth * 0.72));
  node.scrollBy?.({ left: direction * step });
  syncRecentBounds();
}

function onExploreTabKeydown(event: KeyboardEvent): void {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const target = event.target as HTMLElement | null;
  if (!target || target.getAttribute("role") !== "tab") return;
  const bar = event.currentTarget as HTMLElement | null;
  const tabs = bar ? [...bar.querySelectorAll<HTMLButtonElement>('[role="tab"]')] : [];
  if (!tabs.length) return;
  const current = tabs.indexOf(target as HTMLButtonElement);
  if (current < 0) return;
  let nextIndex = current;
  if (event.key === "ArrowRight") nextIndex = (current + 1) % tabs.length;
  else if (event.key === "ArrowLeft") nextIndex = (current - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = tabs.length - 1;
  event.preventDefault();
  const nextTab = tabs[nextIndex];
  nextTab.focus();
  const channelId = nextTab.dataset.channel;
  if (channelId) {
    const channel = musicChannels.find(item => item.id === channelId);
    if (channel) pickChannel(channel.id);
  } else if (nextTab.id === "tab-discover-new") {
    exploreTab.value = "newSongs";
  } else {
    exploreTab.value = "ranking";
  }
}

watch(recentStrip, node => {
  recentResizeObserver?.disconnect();
  recentResizeObserver = null;
  if (node && typeof ResizeObserver === "function") {
    recentResizeObserver = new ResizeObserver(syncRecentBounds);
    recentResizeObserver.observe(node);
  }
  void nextTick(syncRecentBounds);
});

watch(() => props.items.length, () => {
  void nextTick(syncRecentBounds);
});

onMounted(syncRecentBounds);
onBeforeUnmount(() => {
  recentResizeObserver?.disconnect();
  recentResizeObserver = null;
});

function changeSpotlight(): void {
  const { nextSpotlight } = content.value;
  if (nextSpotlight) props.callbacks.nextSpotlight(nextSpotlight.track.bvid);
}

function nextBatch(): void {
  const { available, batch, hasMore } = content.value;
  const append = hasMore && batch.next === 0;
  props.callbacks.channelBatch(append ? available : batch.next, append);
}

function favorite(track: DiscoveryTrack): boolean {
  return favoriteBvids.value.has(track.bvid.toLowerCase());
}

function parsed(raw: string) {
  return parseDisplayTitle(raw);
}

function feedItems(source: HomeFeed) {
  return feedTracks(props.home, source);
}

function playEntry(entry: DiscoveryEntry): void {
  props.callbacks.playFeed(entry.source, entry.index);
}

function metaLabel(source: HomeFeed): string {
  const items = feedItems(source);
  if (source === "ai") {
    if (!props.home.generatedAt) return "点击生成";
    return `${items.length} 首 · ${formatAiGeneratedDate(props.home.generatedAt, props.day)}生成`;
  }
  if (!items.length) return "暂无内容 · 点击查看";
  const failed = Boolean(props.home.feed[source].notice);
  const time = formatHomeUpdatedAt(props.home.feed[source].fetchedAt, props.day);
  return `${failed ? "更新失败" : `${items.length} 首`}${time ? ` · 更新于 ${time}` : ""}`;
}

function sourceTracks(source: HomeFeed): CoverTrack[] {
  const items = feedItems(source);
  const current = props.currentBvid.toLowerCase();
  const start = current ? items.findIndex(item => item.bvid.toLowerCase() === current) : -1;
  return coverWindow(items, Math.max(0, start), item => ({ key: item.bvid, url: item.thumbnailUrl }));
}

function seedLabel(): string {
  return "根据" + props.home.forYouSeeds.map(seed => `《${seed.title}》`).join("") + "推荐";
}
</script>

<template>
  <section v-if="home.channelDetail" class="channel-detail discover-dashboard">
    <button :ref="node => focusRefs.homeFeedBack(node as HTMLButtonElement | null)" type="button" class="home-feed-back ds-btn ds-btn--sm ds-btn--quiet ds-body" @click="callbacks.channelDetail(false)">‹ 返回发现音乐</button>
    <header class="home-feed-head">
      <StackedCover :tracks="content.channel.tracks.slice(0, 3).map(track => ({ key: track.bvid, url: track.thumbnailUrl }))" tone="purple" :shown="true" :nominal-side="160" />
      <div class="home-feed-copy">
        <p class="discover-detail-kicker">音乐频道</p>
        <h1>{{ currentChannel.title }}</h1>
        <p>{{ content.sorted.length }} 首<span v-if="channelTime"> · 更新于 {{ channelTime }}</span></p>
        <div class="home-feed-actions">
          <button class="ds-btn ds-btn--primary ds-label" type="button" :disabled="!content.sorted.length" @click="callbacks.playDiscovery(content.sorted, 0)"><Icon name="play" :size="14" />播放全部</button>
          <button class="ds-btn ds-body" type="button" :disabled="!content.sorted.length" @click="callbacks.playDiscovery(content.sorted, 0, true)"><Icon name="shuffle" :size="14" />随机播放</button>
          <button class="ds-btn ds-body" type="button" :disabled="content.channel.busy" @click="callbacks.loadChannel('refresh')"><Icon name="refresh" :size="14" />刷新</button>
        </div>
      </div>
    </header>
    <div class="discover-tabs channel-detail-orders" role="group" aria-label="已加载曲目排序">
      <button v-for="order in orders" :key="order.id" type="button" :aria-pressed="content.channel.order === order.id" @click="callbacks.sortChannel(order.id)">{{ order.title }}</button>
    </div>
    <div class="channel-list">
      <div v-for="(track, index) in content.sorted" :key="track.bvid" class="channel-row">
        <span class="channel-index">
          <span v-if="currentBvid === track.bvid" class="eq" role="img" aria-label="正在播放"><span></span><span></span><span></span></span>
          <template v-else>{{ index + 1 }}</template>
        </span>
        <DiscoverSongRow :track="track" show-plays :active="currentBvid === track.bvid" :playing="playing" :hide-cover-eq="true" @click="callbacks.playDiscovery(content.sorted, index)" />
        <div class="discover-row-actions">
          <button type="button" class="channel-action" :aria-pressed="favorite(track)" :aria-label="favorite(track) ? '取消喜欢' : '喜欢'" :title="favorite(track) ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(track)"><Icon name="heart" :size="15" /></button>
          <button type="button" class="channel-action" aria-label="加入歌单" title="加入歌单" @click="callbacks.addToPlaylist(track)"><Icon name="plus" :size="15" /></button>
          <button type="button" class="channel-action" aria-label="下一首播放" title="下一首播放" @click="callbacks.queueNext(track)"><Icon name="queueNext" :size="15" /></button>
          <button type="button" class="channel-action" aria-label="在 B 站打开" title="在 B 站打开" @click="callbacks.openVideo(track.bvid)"><Icon name="external" :size="15" /></button>
        </div>
      </div>
    </div>
    <div class="channel-footer" role="status">
      <span v-if="content.channel.busy">正在加载…</span>
      <template v-else-if="content.channel.error">{{ content.channel.error }} <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" @click="callbacks.loadChannel(content.channel.retry)">重试</button></template>
      <button v-else-if="content.hasMore" type="button" class="ds-btn ds-body" @click="callbacks.loadChannel('more')">加载更多</button>
      <span v-else>{{ content.sorted.length ? '没有更多了' : '频道暂无曲目' }}</span>
    </div>
  </section>

  <div v-else-if="home.view.section === null" id="discover-featured" class="home-discovery discover-dashboard" tabindex="-1">
    <div class="discover-layout">
      <!-- 顶部主舞台：今日精选（左） + AI 专属策展（右） -->
      <div class="discover-stage" :class="{ 'discover-stage--solo': !home.aiHasKey }">
        <section class="discover-lead-section" aria-labelledby="discover-spotlight-title">
          <div v-for="spotlight in spotlightEntries" :key="spotlight.track.bvid" class="discover-spotlight" :style="spotlightStyle(spotlight.track.bvid)">
            <button type="button" class="discover-spotlight-cover" :aria-label="`播放${songTitle(spotlight.track)}`" @click="playEntry(spotlight)">
              <CoverImage :src="spotlight.track.thumbnailUrl" bucket="wide" :lazy="false" :icon-size="32" @resolved="url => onSpotlightCover(spotlight.track.bvid, url)" />
              <span class="discover-spotlight-cover-play" aria-hidden="true"><Icon name="play" :size="18" /></span>
            </button>
            <div class="discover-spotlight-copy">
              <header class="discover-spotlight-top">
                <div class="discover-spotlight-meta">
                  <span id="discover-spotlight-title" class="discover-spotlight-kicker">今日精选</span>
                  <span class="discover-spotlight-source">{{ homeFeeds[spotlight.source].title }}</span>
                  <span class="discover-spotlight-label">{{ formatHomeTrackDuration(spotlight.track.durationSeconds) }}<span v-if="Number(spotlight.track.playCount) > 0"> · {{ formatPlayCount(spotlight.track.playCount) }}播放</span></span>
                  <span v-for="tag in parsed(songTitle(spotlight.track)).tags" :key="tag" class="discover-micro-tag">{{ tag }}</span>
                </div>
                <button v-if="content.nextSpotlight" type="button" class="discover-quiet-action" @click="changeSpotlight"><Icon name="refresh" :size="13" /><span>换一首</span></button>
              </header>
              <h3 :title="songTitle(spotlight.track)">{{ parsed(songTitle(spotlight.track)).title }}</h3>
              <p v-if="songArtist(spotlight.track)" class="discover-spotlight-artist">{{ songArtist(spotlight.track) }}</p>
              <div class="discover-spotlight-actions">
                <button type="button" class="discover-primary" @click="playEntry(spotlight)"><Icon name="play" :size="14" />立即播放</button>
                <button type="button" class="discover-round" :aria-pressed="spotlightFavorite" :aria-label="spotlightFavorite ? '取消喜欢推荐曲目' : '喜欢推荐曲目'" :title="spotlightFavorite ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(spotlight.track)"><Icon name="heart" :size="15" /></button>
                <button type="button" class="discover-round" aria-label="加入歌单" title="加入歌单" @click="callbacks.addToPlaylist(spotlight.track)"><Icon name="plus" :size="15" /></button>
                <button type="button" class="discover-round" aria-label="下一首播放" title="下一首播放" @click="callbacks.queueNext(spotlight.track)"><Icon name="queueNext" :size="15" /></button>
                <button type="button" class="discover-round" aria-label="复制推荐曲目链接" title="复制链接" @click="callbacks.shareTrack(spotlight.track.bvid)"><Icon name="share" :size="14" /></button>
              </div>
            </div>
          </div>
          <div v-if="!content.spotlight" class="discover-empty discover-spotlight-empty" :class="{ 'is-loading': home.feed.ranking.busy || home.feed.newSongs.busy }" role="status">
            <template v-if="home.feed.ranking.busy || home.feed.newSongs.busy">
              <span class="discover-skeleton-box discover-skeleton-cover" aria-hidden="true"></span>
              <span class="discover-skeleton-lines" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="sr-only">正在加载今日推荐…</span>
            </template>
            <span v-else>暂无可推荐的曲目</span>
          </div>
        </section>

        <section v-if="home.aiHasKey" class="discover-ai-section" aria-label="AI 专属推荐">
          <div class="home-feed-card ai-entry" data-feed="ai">
            <button :ref="node => focusRefs.homeFeedCardOpen('ai', node as HTMLButtonElement | null)" class="home-feed-open" type="button" @click="callbacks.openFeed('ai')">
              <span class="discover-ai-top">
                <span class="discover-ai-pill"><Icon name="sparkles" :size="12" />专属策展</span>
                <span class="discover-ai-cta">{{ home.recommendations.length ? '查看与重新生成' : '输入心情生成' }}<Icon name="chevronRight" :size="14" /></span>
              </span>
              <span class="discover-ai-body">
                <StackedCover :tracks="sourceTracks('ai')" tone="green" :shown="true" :nominal-side="160" />
                <span class="home-feed-label">
                  <span class="discover-ai-title-row">
                    <strong class="home-feed-title">AI 推荐</strong>
                    <span class="home-feed-meta">{{ metaLabel('ai') }}</span>
                  </span>
                  <span v-if="home.description" class="discover-ai-desc" :title="home.description">{{ home.description }}</span>
                  <span v-else class="discover-ai-desc">根据听歌记录与当前心境，生成专属发现列表</span>
                </span>
              </span>
            </button>
          </div>
        </section>
      </div>

      <!-- 继续听（紧凑横向续播条，低纵向占用 + 左右平滑翻页） -->
      <section v-if="items.length" class="home-recent" aria-labelledby="home-recent-title">
        <header class="discover-section-head">
          <div class="discover-head-lead">
            <h2 id="home-recent-title" class="discover-heading">最近播放</h2>
            <span class="discover-head-note">继续听</span>
          </div>
          <div class="discover-tools">
            <div v-if="recentOverflow" class="discover-strip-nav" aria-label="横向滚动最近播放">
              <button type="button" class="discover-nav-arrow" aria-label="向左滚动最近播放" :disabled="!recentCanLeft" @click="scrollRecent(-1)"><Icon name="chevronLeft" :size="14" /></button>
              <button type="button" class="discover-nav-arrow" aria-label="向右滚动最近播放" :disabled="!recentCanRight" @click="scrollRecent(1)"><Icon name="chevronRight" :size="14" /></button>
            </div>
            <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" @click="callbacks.openRecent">查看全部 ›</button>
          </div>
        </header>
        <ul ref="recentStrip" class="home-recent-items" @scroll.passive="syncRecentBounds">
          <li v-for="(item, index) in items.slice(0, 10)" :key="item.bvid">
            <button type="button" :title="songTitle(item)" class="home-recent-item" :aria-current="currentBvid === item.bvid ? 'true' : undefined" @click="callbacks.playRecent(index)">
              <span class="home-recent-cover">
                <CoverImage :src="item.thumbnailUrl" bucket="wide" :icon-size="16" />
                <span class="recent-play-hint" aria-hidden="true"><Icon name="play" :size="14" /></span>
              </span>
              <span class="home-recent-copy">
                <span class="home-recent-track">{{ parsed(songTitle(item)).title }}</span>
                <span class="home-recent-uploader">{{ songArtist(item) || 'Bilibili' }}</span>
              </span>
            </button>
          </li>
        </ul>
      </section>

      <!-- 为你推荐（融合 C 速选：3 列无框快速选曲矩阵 + 多源去重） -->
      <section id="discover-playlists" class="discover-recommendations">
        <header class="discover-section-head">
          <div v-if="home.forYouAvailable" class="home-feed-card discover-inline-feed" data-feed="forYou">
            <button :ref="node => focusRefs.homeFeedCardOpen('forYou', node as HTMLButtonElement | null)" class="home-feed-open" type="button" @click="callbacks.openFeed('forYou')">
              <StackedCover :tracks="sourceTracks('forYou')" tone="purple" :shown="true" :nominal-side="160" />
              <span class="home-feed-label"><strong class="home-feed-title">为你推荐</strong><span class="home-feed-meta">{{ metaLabel('forYou') }}</span></span>
              <span class="feed-arrow">全部 ›</span>
            </button>
          </div>
          <div v-else class="discover-head-lead">
            <h2 class="discover-heading">为你推荐</h2>
            <span class="discover-head-note">点击即播 · 多源去重</span>
          </div>
          <div class="discover-tools">
            <button type="button" class="discover-quiet-action" :disabled="!content.recommended.rows.length" @click="callbacks.playDiscovery(content.recommended.rows, 0)"><Icon name="play" :size="13" /><span>播放全部</span></button>
            <button type="button" class="discover-quiet-action" :disabled="!content.recommended.canRotate" @click="callbacks.recommendationBatch(content.recommended.next)"><Icon name="refresh" :size="13" /><span>换一批</span></button>
          </div>
        </header>
        <div v-if="content.recommended.rows.length" class="recommendation-grid">
          <div v-for="(track, index) in content.recommended.rows" :key="track.bvid" class="channel-row discover-pick-row">
            <DiscoverSongRow :track="track" :active="currentBvid === track.bvid" :playing="playing" @click="callbacks.playDiscovery(content.recommended.rows, index)" />
            <div class="discover-row-actions">
              <button type="button" class="channel-action" :aria-pressed="favorite(track)" :aria-label="favorite(track) ? '取消喜欢' : '喜欢'" :title="favorite(track) ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(track)"><Icon name="heart" :size="15" /></button>
              <button type="button" class="channel-action" aria-label="加入歌单" title="加入歌单" @click="callbacks.addToPlaylist(track)"><Icon name="plus" :size="15" /></button>
              <button type="button" class="channel-action" aria-label="下一首播放" title="下一首播放" @click="callbacks.queueNext(track)"><Icon name="queueNext" :size="15" /></button>
            </div>
          </div>
        </div>
        <div v-else-if="home.feed.forYou.busy || home.loading" class="recommendation-grid recommendation-grid--skeleton" role="status">
          <div v-for="n in 9" :key="n" class="discover-skeleton-row" aria-hidden="true"><i></i><span></span></div>
          <span class="sr-only">正在加载推荐…</span>
        </div>
        <p v-else class="discover-empty">暂无更多推荐</p>
      </section>

      <section v-if="isLoggedIn" id="discover-following" class="discover-recommendations" aria-label="关注的 UP 主新作" :aria-busy="home.feed.following.busy">
        <header class="discover-section-head">
          <div class="home-feed-card discover-inline-feed" data-feed="following">
            <button :ref="node => focusRefs.homeFeedCardOpen('following', node as HTMLButtonElement | null)" class="home-feed-open" type="button" @click="callbacks.openFeed('following')">
              <StackedCover :tracks="sourceTracks('following')" :tone="feedTones.following" :shown="true" :nominal-side="160" />
              <span class="home-feed-label"><strong class="home-feed-title">{{ homeFeeds.following.title }}</strong><span class="home-feed-meta">{{ metaLabel('following') }}</span></span>
              <span class="feed-arrow">查看全部 ›</span>
            </button>
          </div>
          <button type="button" class="discover-quiet-action" :disabled="home.feed.following.busy" @click="callbacks.retryFeed('following')"><Icon name="refresh" :size="13" />{{ home.feed.following.notice ? '重试' : '刷新' }}</button>
        </header>
        <p v-if="home.feed.following.notice" role="status">{{ home.feed.following.notice }}</p>
        <div v-if="home.following.length" class="recommendation-grid">
          <div v-for="(track, index) in home.following.slice(0, 6)" :key="track.bvid" class="channel-row discover-pick-row">
            <DiscoverSongRow :track="track" :active="currentBvid === track.bvid" :playing="playing" @click="callbacks.playFeed('following', index)" />
            <div class="discover-row-actions">
              <button type="button" class="channel-action" :aria-pressed="favorite(track)" :aria-label="favorite(track) ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(track)"><Icon name="heart" :size="15" /></button>
              <button type="button" class="channel-action" aria-label="加入歌单" @click="callbacks.addToPlaylist(track)"><Icon name="plus" :size="15" /></button>
            </div>
          </div>
        </div>
        <div v-else-if="home.feed.following.busy" class="recommendation-grid" role="status" aria-label="正在加载关注新作">
          <div v-for="n in 6" :key="n" class="discover-skeleton-row" aria-hidden="true"><i></i><span></span></div>
        </div>
        <p v-else-if="!home.feed.following.notice" class="discover-empty">关注的 UP 主暂无音乐新作</p>
      </section>

      <!-- 探索音乐（统一分类切换台：音乐热门 / 新歌速递 / 音乐频道） -->
      <section class="discover-explore" aria-label="探索音乐">
        <div class="discover-explore-bar">
          <div class="discover-explore-tabs" role="tablist" aria-label="探索分类" @keydown="onExploreTabKeydown">
            <button
              id="tab-discover-ranking"
              type="button"
              role="tab"
              aria-controls="discover-charts"
              :tabindex="exploreTab === 'ranking' || extraSelected ? 0 : -1"
              :aria-selected="exploreTab === 'ranking'"
              @click="exploreTab = 'ranking'"
            >{{ homeFeeds.ranking.title }}</button>
            <button
              id="tab-discover-new"
              type="button"
              role="tab"
              aria-controls="discover-new"
              :tabindex="exploreTab === 'newSongs' ? 0 : -1"
              :aria-selected="exploreTab === 'newSongs'"
              @click="exploreTab = 'newSongs'"
            >{{ homeFeeds.newSongs.title }}</button>
            <span class="discover-tabs-sep" aria-hidden="true"></span>
            <button
              v-for="channel in musicChannels.slice(0, 5)"
              :key="channel.id"
              :id="'tab-channel-' + channel.id"
              type="button"
              role="tab"
              aria-controls="discover-channel-panel"
              :data-channel="channel.id"
              :tabindex="exploreTab === 'channel' && home.channel === channel.id ? 0 : -1"
              :aria-selected="exploreTab === 'channel' && home.channel === channel.id"
              @click="pickChannel(channel.id)"
            >{{ channel.title }}</button>
            <label class="channel-more" :class="{ 'is-selected': extraSelected }">
              {{ extraSelected ? currentChannel.title : '更多频道' }}<Icon name="chevronDown" :size="13" />
              <select aria-label="更多音乐频道" :value="extraSelected ? home.channel : ''" @change="chooseExtra">
                <option disabled value="">更多频道</option>
                <option v-for="channel in extraChannels" :key="channel.id" :value="channel.id">{{ channel.title }}</option>
              </select>
            </label>
          </div>
        </div>

        <section
          v-for="source in lists"
          :key="source"
          :id="source === 'ranking' ? 'discover-charts' : 'discover-new'"
          class="discover-feed discover-panel"
          role="tabpanel"
          :aria-labelledby="source === 'ranking' ? 'tab-discover-ranking' : 'tab-discover-new'"
          :hidden="exploreTab !== source"
        >
          <header class="home-feed-card discover-panel-head" :data-feed="source" :aria-busy="home.feed[source].busy">
            <div v-if="home.feed[source].busy && !home[source].length" class="home-feed-skeleton" role="status"><span class="sr-only">正在加载{{ homeFeeds[source].title }}…</span></div>
            <button v-else :ref="node => focusRefs.homeFeedCardOpen(source, node as HTMLButtonElement | null)" class="home-feed-open" type="button" :aria-label="'打开' + homeFeeds[source].title" @click="callbacks.openFeed(source)">
              <StackedCover :tracks="sourceTracks(source)" :tone="feedTones[source]" :shown="true" :nominal-side="160" />
              <span class="home-feed-label"><strong class="home-feed-title">{{ homeFeeds[source].title }}</strong><span class="home-feed-meta">{{ metaLabel(source) }}</span></span>
              <span class="feed-arrow">查看全部 ›</span>
            </button>
            <button v-if="home[source].length" class="home-feed-play" type="button" :aria-label="'播放' + homeFeeds[source].title" @click="callbacks.playFeed(source)"><Icon name="play" :size="13" /><span>播放全部</span></button>
          </header>
          <div v-if="content[source].length" class="discover-release-list">
            <div v-for="(entry, index) in content[source]" :key="entry.track.bvid" class="channel-row">
              <DiscoverSongRow :track="entry.track" :rank="source === 'ranking' ? index + 1 : undefined" :show-plays="source === 'ranking'" :active="currentBvid === entry.track.bvid" :playing="playing" @click="playEntry(entry)" />
              <div class="discover-row-actions">
                <button type="button" class="channel-action" :aria-pressed="favorite(entry.track)" :aria-label="favorite(entry.track) ? '取消喜欢' : '喜欢'" :title="favorite(entry.track) ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(entry.track)"><Icon name="heart" :size="15" /></button>
                <button type="button" class="channel-action" aria-label="加入歌单" title="加入歌单" @click="callbacks.addToPlaylist(entry.track)"><Icon name="plus" :size="15" /></button>
              </div>
            </div>
          </div>
          <div v-else-if="home.feed[source].busy" class="discover-release-list" role="status">
            <div v-for="n in 6" :key="n" class="discover-skeleton-row" aria-hidden="true"><i></i><span></span></div>
            <span class="sr-only">正在加载…</span>
          </div>
          <p v-else class="discover-empty">{{ home.feed[source].notice || '暂无更多曲目' }}</p>
        </section>

        <section
          id="discover-channel-panel"
          :ref="node => focusRefs.channelPreview(node as HTMLElement | null)"
          class="channel-preview discover-panel"
          role="tabpanel"
          :aria-labelledby="extraSelected ? 'discover-channel-heading' : 'tab-channel-' + home.channel"
          :hidden="exploreTab !== 'channel'"
          :aria-busy="content.channel.busy"
        >
          <header class="discover-section-head discover-channel-head">
            <div class="discover-head-lead">
              <h2 id="discover-channel-heading" class="discover-heading">{{ currentChannel.title }}</h2>
              <span v-if="channelTime" class="discover-head-note">更新于 {{ channelTime }}</span>
            </div>
            <button :ref="node => focusRefs.channelOpen(node as HTMLButtonElement | null)" type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" @click="callbacks.channelDetail(true)">查看全部 ›</button>
          </header>
          <div :key="home.channel" class="channel-grid">
            <article v-for="(track, index) in content.batch.rows" :key="track.bvid" class="channel-tile">
              <button type="button" class="channel-track" :aria-current="currentBvid === track.bvid ? 'true' : undefined" :title="track.title" @click="callbacks.playDiscovery(content.batch.rows, index)">
                <span class="channel-art">
                  <CoverImage :src="track.thumbnailUrl" bucket="wide" :icon-size="24" />
                  <span class="channel-play"><Icon name="play" :size="16" /></span>
                  <span class="channel-length">{{ formatHomeTrackDuration(track.durationSeconds) }}</span>
                </span>
                <strong>{{ parsed(track.title).title }}</strong>
                <small>{{ track.uploader }}</small>
              </button>
              <div class="channel-tile-actions">
                <button type="button" class="channel-tile-action" :aria-pressed="favorite(track)" :aria-label="favorite(track) ? '取消喜欢' : '喜欢'" :title="favorite(track) ? '取消喜欢' : '喜欢'" @click="callbacks.favoriteTrack(track)"><Icon name="heart" :size="14" /></button>
                <button type="button" class="channel-tile-action" aria-label="加入歌单" title="加入歌单" @click="callbacks.addToPlaylist(track)"><Icon name="plus" :size="14" /></button>
                <button v-if="home.channel === 'live'" type="button" class="channel-external" :aria-label="'在 B 站打开' + track.title" title="在 B 站打开" @click="callbacks.openVideo(track.bvid)"><Icon name="external" :size="14" /></button>
              </div>
            </article>
            <template v-if="!content.batch.rows.length && content.channel.busy">
              <div v-for="n in 5" :key="n" class="channel-tile-skeleton" aria-hidden="true">
                <div class="channel-art channel-placeholder"></div>
                <span class="channel-skeleton-title"></span>
                <span class="channel-skeleton-sub"></span>
              </div>
            </template>
            <p v-else-if="!content.batch.rows.length" class="discover-empty">{{ content.channel.tracks.length ? '本批曲目已在上方展示，可查看全部' : '频道暂无曲目' }}</p>
          </div>
          <footer class="channel-footer">
            <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" :disabled="!content.sorted.length" @click="callbacks.playDiscovery(content.sorted, 0)"><Icon name="play" :size="13" />播放全部</button>
            <span role="status">{{ content.channel.busy ? '正在更新…' : content.channel.error || (channelTime ? '更新于 ' + channelTime : '') }}</span>
            <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" :disabled="content.channel.busy" @click="callbacks.loadChannel(content.channel.error ? content.channel.retry : 'refresh')">{{ content.channel.error ? '重试' : '刷新' }}</button>
            <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" :disabled="content.channel.busy || (!content.batch.canRotate && !content.hasMore)" @click="nextBatch">换一批</button>
          </footer>
        </section>
      </section>
    </div>
    <p v-if="!home.aiHasKey" id="home-setup-hint" class="home-discovery-setup">配置 API Key 后，这里还会出现 AI 生成的专属推荐 · <button id="home-setup-settings" type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" @click="callbacks.setup">去设置</button></p>
  </div>

  <section v-else class="home-feed-detail" :data-feed="home.view.section" aria-labelledby="home-feed-title">
    <button :ref="node => focusRefs.homeFeedBack(node as HTMLButtonElement | null)" class="home-feed-back ds-btn ds-btn--sm ds-btn--quiet ds-body" type="button" @click="callbacks.openFeed(null)">‹ 发现音乐</button>
    <header class="home-feed-head">
      <StackedCover :tracks="sourceTracks(home.view.section)" :tone="feedTones[home.view.section]" :shown="true" :nominal-side="160" />
      <div class="home-feed-copy">
        <p>栏目 · {{ homeFeeds[home.view.section].source }}</p>
        <h1 id="home-feed-title">{{ homeFeeds[home.view.section].title }}</h1>
        <p class="home-feed-meta">{{ metaLabel(home.view.section) }}</p>
        <p v-if="home.view.section === 'forYou' && home.forYouSeeds.length" class="home-feed-seeds" :title="seedLabel()">{{ seedLabel() }}</p>
        <p v-if="home.view.section === 'ai' && home.description" class="home-feed-seeds" :title="home.description">描述：{{ home.description }}</p>
        <div class="home-feed-actions">
          <button class="ds-btn ds-btn--primary ds-label" type="button" :disabled="!feedItems(home.view.section).length" @click="callbacks.playFeed(home.view.section)"><Icon name="play" :size="14" />播放全部</button>
          <button v-if="home.view.section !== 'ai'" class="ds-btn ds-body" type="button" :disabled="home.cooling || home.feed[home.view.section].busy" :title="home.cooling ? '刚刚更新，请稍后再试' : undefined" @click="callbacks.retryFeed(home.view.section)"><Icon name="refresh" :size="14" />刷新</button>
        </div>
        <slot v-if="home.view.section === 'ai'" name="ai-feedback" />
        <div v-else class="home-feed-feedback" role="status" aria-live="polite">
          <span v-if="home.feed[home.view.section].busy">正在{{ home[home.view.section].length ? '刷新' : '加载' }}{{ homeFeeds[home.view.section].title }}…</span>
          <button v-else-if="home.feed[home.view.section].notice" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :disabled="home.feed[home.view.section].restricted && home.cooling" @click="callbacks.retryFeed(home.view.section)">{{ home.feed[home.view.section].notice }}</button>
        </div>
      </div>
    </header>
    <slot v-if="home.view.section === 'ai'" name="ai-input" />
    <p v-if="home.view.section === 'following' && !home.following.length && !home.feed.following.busy && !home.feed.following.notice" class="discover-empty">关注的 UP 主暂无音乐新作</p>
    <slot :list="list" :source="home.view.section" />
  </section>
</template>
