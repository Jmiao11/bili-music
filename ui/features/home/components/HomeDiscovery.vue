<script setup lang="ts">
import { shallowRef } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import type { HomeSnapshot } from "../../../store/app-state.ts";
import type { RecentSnapshot } from "../../recent/recent-state.ts";
import type { TrackListModel } from "../../tracks/root-lists.ts";
import type { mainWindowRefs } from "../../../platform/main-window-refs.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import { formatHomeTrackDuration, formatPlayCount } from "../../../shared/track-utils.ts";
import { formatAiGeneratedDate, formatHomeUpdatedAt, homeFeeds } from "../home-view.ts";
import type { HomeFeed } from "../home-view.ts";
import { musicChannels } from "../../../store/app-state.ts";
import { discoveryContent, feedTracks } from "../discover-content.ts";
import type { DiscoveryEntry, DiscoveryTrack } from "../discover-content.ts";
import DiscoverSongRow from "./DiscoverSongRow.vue";
import CoverImage from "../../library/components/CoverImage.vue";
import StackedCover from "../../library/components/StackedCover.vue";
import { coverWindow } from "../../library/cover-art.ts";
import type { CoverTone, CoverTrack } from "../../library/cover-art.ts";

const props = defineProps<{ home: HomeSnapshot; items: RecentSnapshot["items"]; library: ApplicationSnapshot["library"]; day: number; list: TrackListModel | null; currentBvid: string; callbacks: PageCallbacks; focusRefs: Pick<typeof mainWindowRefs, "homeFeedBack" | "channelOpen" | "channelPreview" | "homeFeedCardOpen"> }>();
const spotlightBackdrop = shallowRef<{ bvid: string; url: string }>({ bvid: "", url: "" });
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
const currentChannel = () => musicChannels.find(item => item.id === props.home.channel) ?? musicChannels[0];
const extraChannels = musicChannels.slice(5);
const extraSelected = () => extraChannels.some(item => item.id === props.home.channel);
function chooseExtra(event: Event) {
  const id = (event.currentTarget as HTMLSelectElement).value;
  const channel = extraChannels.find(item => item.id === id);
  if (channel) props.callbacks.selectChannel(channel.id);
}
const feedTones: Record<HomeFeed, CoverTone> = { ai: "green", forYou: "purple", ranking: "coral", newSongs: "teal" };
let lastHome = props.home;
let projectedContent = discoveryContent(lastHome);
function content() {
  if (lastHome !== props.home) {
    lastHome = props.home;
    projectedContent = discoveryContent(lastHome);
  }
  return projectedContent;
}
function changeSpotlight() {
  const { nextSpotlight } = content();
  if (nextSpotlight) props.callbacks.nextSpotlight(nextSpotlight.track.bvid);
}
function nextBatch() {
  const { available, batch, hasMore } = content();
  const append = hasMore && batch.next === 0;
  props.callbacks.channelBatch(append ? available : batch.next, append);
}
function favorite(track: DiscoveryTrack) {
  return props.library.favorites.some(item => item.kind === "video" && item.video.bvid.toLowerCase() === track.bvid.toLowerCase());
}
function channelTime() {
  return formatHomeUpdatedAt(content().channel.fetchedAt, props.day);
}
function spotlightEntries() {
  const spotlight = content().spotlight;
  return spotlight ? [spotlight] : [];
}
const spotlightFavorite = () => props.library.favorites.some(entry =>
  entry.kind === "video" && entry.video.bvid.toLowerCase() === content().spotlight?.track.bvid.toLowerCase(),
);
const waveHeights = [16, 30, 42, 25, 53, 72, 40, 62, 89, 54, 29, 65, 75, 43, 30, 54, 34, 22, 48, 64, 84, 43, 54, 26, 43, 64, 90, 68, 44, 53, 24, 34, 55, 22, 37, 76, 61, 39, 52, 34, 21, 39, 70, 47, 30, 49, 72, 55, 31, 22, 42, 30];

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
    <button :ref="node => focusRefs.homeFeedBack(node as HTMLButtonElement | null)" type="button" class="home-feed-back ds-btn ds-body" @click="callbacks.channelDetail(false)">‹ 返回发现音乐</button>
    <header class="home-feed-head">
      <StackedCover :tracks="content().channel.tracks.slice(0, 3).map(track => ({ key: track.bvid, url: track.thumbnailUrl }))" tone="purple" :shown="true" :nominal-side="160" />
      <div class="home-feed-copy">
        <h1>{{ currentChannel().title }}</h1>
        <p>{{ content().sorted.length }} 首<span v-if="channelTime()"> · 更新于 {{ channelTime() }}</span></p>
        <div class="home-feed-actions">
          <button class="ds-btn ds-btn--primary ds-label" type="button" :disabled="!content().sorted.length" @click="callbacks.playDiscovery(content().sorted, 0)"><Icon name="play" />播放全部</button>
          <button class="ds-btn ds-body" type="button" :disabled="!content().sorted.length" @click="callbacks.playDiscovery(content().sorted, 0, true)">随机播放</button>
          <button class="ds-btn ds-body" type="button" :disabled="content().channel.busy" @click="callbacks.loadChannel('refresh')">刷新</button>
        </div>
      </div>
    </header>
    <div class="discover-tabs" role="group" aria-label="已加载曲目排序">
      <button v-for="order in orders" :key="order.id" type="button" :aria-pressed="content().channel.order === order.id" @click="callbacks.sortChannel(order.id)">{{ order.title }}</button>
    </div>
    <div class="channel-list">
      <div v-for="(track, index) in content().sorted" :key="track.bvid" class="channel-row">
        <span class="channel-index">{{ index + 1 }}</span>
        <DiscoverSongRow :track="track" show-plays :active="currentBvid === track.bvid" @click="callbacks.playDiscovery(content().sorted, index)" />
        <button type="button" class="channel-action" :aria-pressed="favorite(track)" :aria-label="favorite(track) ? '取消收藏' : '收藏'" @click="callbacks.favoriteTrack(track)"><Icon name="heart" /></button>
        <button type="button" class="channel-action" aria-label="加入歌单" title="加入歌单" @click="callbacks.addToPlaylist(track)"><Icon name="plus" /></button>
        <button type="button" class="channel-action" aria-label="下一首播放" title="下一首播放" @click="callbacks.queueNext(track)"><Icon name="queueNext" /></button>
        <button type="button" class="channel-action" aria-label="在 B 站打开" title="在 B 站打开" @click="callbacks.openVideo(track.bvid)"><Icon name="external" /></button>
      </div>
    </div>
    <div class="channel-footer" role="status">
      <span v-if="content().channel.busy">正在加载…</span>
      <template v-else-if="content().channel.error">{{ content().channel.error }} <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" @click="callbacks.loadChannel(content().channel.retry)">重试</button></template>
      <button v-else-if="content().hasMore" type="button" class="ds-btn ds-body" @click="callbacks.loadChannel('more')">加载更多</button>
      <span v-else>{{ content().sorted.length ? '没有更多了' : '频道暂无曲目' }}</span>
    </div>
  </section>
  <div v-else-if="home.view.section === null" id="discover-featured" class="home-discovery discover-dashboard" tabindex="-1">
    <div class="discover-layout">
      <section class="discover-lead-section" aria-labelledby="discover-spotlight-title">
        <header class="discover-section-head">
          <h2 id="discover-spotlight-title" class="discover-heading">今日精选</h2>
          <button v-if="content().nextSpotlight" type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" @click="changeSpotlight">换一首</button>
        </header>
        <div v-for="spotlight in spotlightEntries()" :key="spotlight.track.bvid" class="discover-spotlight" :style="spotlightStyle(spotlight.track.bvid)">
          <div class="discover-spotlight-cover">
            <CoverImage :src="spotlight.track.thumbnailUrl" bucket="square" :lazy="false" :icon-size="32" @resolved="url => onSpotlightCover(spotlight.track.bvid, url)" />
          </div>
          <div class="discover-spotlight-copy">
            <span class="discover-spotlight-label">{{ formatHomeTrackDuration(spotlight.track.durationSeconds) }}<span v-if="Number(spotlight.track.playCount) > 0"> · {{ formatPlayCount(spotlight.track.playCount) }}播放</span></span>
            <h3 :title="spotlight.track.title">{{ spotlight.track.title }}</h3>
            <p v-if="spotlight.track.uploader"><span>UP</span> {{ spotlight.track.uploader }}</p>
            <div class="discover-wave" aria-hidden="true"><i v-for="(height, index) in waveHeights" :key="index" :style="{ height: height + '%' }"></i></div>
            <div class="discover-spotlight-actions">
              <button type="button" class="discover-primary" @click="playEntry(spotlight)"><Icon name="play" :size="15" />立即播放</button>
              <button type="button" class="discover-round" :aria-pressed="spotlightFavorite()" :aria-label="spotlightFavorite() ? '取消收藏推荐曲目' : '收藏推荐曲目'" @click="callbacks.favoriteTrack(spotlight.track)"><Icon name="heart" :size="16" /></button>
              <button type="button" class="discover-round" aria-label="复制推荐曲目链接" title="复制链接" @click="callbacks.shareTrack(spotlight.track.bvid)"><Icon name="share" :size="15" /></button>
            </div>
          </div>
        </div>
        <p v-if="!content().spotlight" class="discover-empty discover-spotlight-empty">{{ home.feed.ranking.busy || home.feed.newSongs.busy ? '正在加载今日推荐…' : '暂无可推荐的曲目' }}</p>
      </section>
      <section id="discover-playlists" class="discover-recommendations">
        <header class="discover-section-head">
          <div v-if="home.aiHasKey" class="home-feed-card ai-entry" data-feed="ai">
            <button :ref="node => focusRefs.homeFeedCardOpen('ai', node as HTMLButtonElement | null)" class="home-feed-open" type="button" @click="callbacks.openFeed('ai')">
              <StackedCover :tracks="sourceTracks('ai')" tone="green" :shown="true" :nominal-side="160" />
              <span class="home-feed-label"><strong class="home-feed-title">AI 推荐</strong><span class="home-feed-meta">{{ metaLabel('ai') }}</span></span>
            </button>
          </div>
          <div v-if="home.forYouAvailable" class="home-feed-card" data-feed="forYou">
            <button :ref="node => focusRefs.homeFeedCardOpen('forYou', node as HTMLButtonElement | null)" class="home-feed-open" type="button" @click="callbacks.openFeed('forYou')">
              <StackedCover :tracks="sourceTracks('forYou')" tone="purple" :shown="true" :nominal-side="160" />
              <span class="home-feed-label"><strong class="home-feed-title">为你推荐</strong><span class="home-feed-meta">{{ metaLabel('forYou') }}</span></span>
              <span class="feed-arrow">›</span>
            </button>
          </div>
          <h2 v-else class="discover-heading">为你推荐</h2>
          <div class="discover-tools">
            <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" :disabled="!content().recommended.rows.length" @click="callbacks.playDiscovery(content().recommended.rows, 0)"><Icon name="play" :size="13" />播放全部</button>
            <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" :disabled="!content().recommended.canRotate" @click="callbacks.recommendationBatch(content().recommended.next)">换一批</button>
          </div>
        </header>
        <div v-if="content().recommended.rows.length" class="recommendation-grid">
          <DiscoverSongRow v-for="(track, index) in content().recommended.rows" :key="track.bvid" :track="track" :active="currentBvid === track.bvid" @click="callbacks.playDiscovery(content().recommended.rows, index)" />
        </div>
        <p v-else class="discover-empty">{{ home.feed.forYou.busy || home.loading ? '正在加载推荐…' : '暂无更多推荐' }}</p>
      </section>

      <section v-for="source in lists" :key="source" :id="source === 'ranking' ? 'discover-charts' : 'discover-new'" class="discover-feed">
        <header class="home-feed-card discover-section-head" :data-feed="source" :aria-busy="home.feed[source].busy">
          <div v-if="home.feed[source].busy && !home[source].length" class="home-feed-skeleton" role="status"><span class="sr-only">正在加载{{ homeFeeds[source].title }}…</span></div>
          <button v-else :ref="node => focusRefs.homeFeedCardOpen(source, node as HTMLButtonElement | null)" class="home-feed-open" type="button" :aria-label="'打开' + homeFeeds[source].title" @click="callbacks.openFeed(source)">
            <StackedCover :tracks="sourceTracks(source)" :tone="feedTones[source]" :shown="true" :nominal-side="160" />
            <span class="home-feed-label"><strong class="home-feed-title">{{ homeFeeds[source].title }}</strong><span class="home-feed-meta">{{ metaLabel(source) }}</span></span>
            <span class="feed-arrow">查看全部 ›</span>
          </button>
          <button v-if="home[source].length" class="home-feed-play" type="button" :aria-label="'播放' + homeFeeds[source].title" @click="callbacks.playFeed(source)"><Icon name="play" :size="13" /></button>
        </header>
        <div v-if="content()[source].length" class="discover-release-list">
          <div v-for="(entry, index) in content()[source]" :key="entry.track.bvid" class="channel-row">
            <DiscoverSongRow :track="entry.track" :rank="source === 'ranking' ? index + 1 : undefined" :active="currentBvid === entry.track.bvid" @click="playEntry(entry)" />
            <button v-if="source === 'newSongs'" type="button" class="channel-action" :aria-pressed="favorite(entry.track)" :aria-label="favorite(entry.track) ? '取消收藏' : '收藏'" @click="callbacks.favoriteTrack(entry.track)"><Icon name="heart" :size="15" /></button>
          </div>
        </div>
        <p v-else class="discover-empty">{{ home.feed[source].busy ? '正在加载…' : home.feed[source].notice || '暂无更多曲目' }}</p>
      </section>

      <section :ref="node => focusRefs.channelPreview(node as HTMLElement | null)" class="channel-preview" :aria-busy="content().channel.busy">
        <header class="discover-section-head">
          <h2 class="discover-heading">音乐频道</h2>
          <div class="discover-tabs" role="group" aria-label="音乐频道">
            <button v-for="channel in musicChannels.slice(0, 5)" :key="channel.id" type="button" :data-channel="channel.id" :aria-pressed="home.channel === channel.id" @click="callbacks.selectChannel(channel.id)">{{ channel.title }}</button>
            <label class="channel-more" :class="{ 'is-selected': extraSelected() }">
              {{ extraSelected() ? currentChannel().title : '更多' }}<Icon name="chevronDown" :size="13" />
              <select aria-label="更多音乐频道" :value="extraSelected() ? home.channel : ''" @change="chooseExtra">
                <option disabled value="">更多频道</option>
                <option v-for="channel in extraChannels" :key="channel.id" :value="channel.id">{{ channel.title }}</option>
              </select>
            </label>
          </div>
          <button :ref="node => focusRefs.channelOpen(node as HTMLButtonElement | null)" type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" @click="callbacks.channelDetail(true)">查看全部 ›</button>
        </header>
        <div :key="home.channel" class="channel-grid">
          <article v-for="(track, index) in content().batch.rows" :key="track.bvid" class="channel-tile">
            <button type="button" class="channel-track" :aria-current="currentBvid === track.bvid ? 'true' : undefined" :title="track.title" @click="callbacks.playDiscovery(content().batch.rows, index)">
              <span class="channel-art">
                <CoverImage :src="track.thumbnailUrl" bucket="wide" :icon-size="26" />
                <span class="channel-play"><Icon name="play" :size="17" /></span>
                <span class="channel-length">{{ formatHomeTrackDuration(track.durationSeconds) }}</span>
              </span>
              <strong>{{ track.title }}</strong>
              <small>{{ track.uploader }}</small>
            </button>
            <button v-if="home.channel === 'live'" type="button" class="channel-external" :aria-label="'在 B 站打开' + track.title" title="在 B 站打开" @click="callbacks.openVideo(track.bvid)"><Icon name="external" :size="14" /></button>
          </article>
          <template v-if="!content().batch.rows.length && content().channel.busy">
            <div v-for="n in 5" :key="n" class="channel-art channel-placeholder"></div>
          </template>
          <p v-else-if="!content().batch.rows.length" class="discover-empty">{{ content().channel.tracks.length ? '本批曲目已在上方展示，可查看全部' : '频道暂无曲目' }}</p>
        </div>
        <footer class="channel-footer">
          <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" :disabled="!content().sorted.length" @click="callbacks.playDiscovery(content().sorted, 0)"><Icon name="play" :size="13" />播放全部</button>
          <span role="status">{{ content().channel.busy ? '正在更新…' : content().channel.error || (channelTime() ? '更新于 ' + channelTime() : '') }}</span>
          <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" :disabled="content().channel.busy" @click="callbacks.loadChannel(content().channel.error ? content().channel.retry : 'refresh')">{{ content().channel.error ? '重试' : '刷新' }}</button>
          <button type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" :disabled="content().channel.busy || (!content().batch.canRotate && !content().hasMore)" @click="nextBatch">换一批</button>
        </footer>
      </section>
    <section v-if="items.length" class="home-recent" aria-labelledby="home-recent-title">
      <header class="home-recent-head">
        <h2 id="home-recent-title">最近播放</h2>
        <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" @click="callbacks.openRecent">查看全部 ›</button>
      </header>
      <ul class="home-recent-items">
        <li v-for="(item, index) in items.slice(0, 10)" :key="item.bvid">
          <button type="button" :title="item.title" class="home-recent-item" @click="callbacks.playRecent(index)">
            <span class="home-recent-cover"><CoverImage :src="item.thumbnailUrl" bucket="thumb" :icon-size="14" /><span class="recent-play-hint" aria-hidden="true"><Icon name="play" :size="14" /></span></span>
            <span class="home-recent-track">{{ item.title }}</span>
            <span class="home-recent-uploader">{{ item.uploader }}</span>
          </button>
        </li>
      </ul>
    </section>
    </div>
    <p v-if="!home.aiHasKey" id="home-setup-hint" class="home-discovery-setup">配置 API Key 后，这里还会出现 AI 生成的专属推荐 · <button id="home-setup-settings" type="button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" @click="callbacks.setup">去设置</button></p>
  </div>

  <section v-else class="home-feed-detail" :data-feed="home.view.section" aria-labelledby="home-feed-title">
    <button :ref="node => focusRefs.homeFeedBack(node as HTMLButtonElement | null)" class="home-feed-back ds-btn ds-body" type="button" @click="callbacks.openFeed(null)">‹ 发现音乐</button>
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
          <button v-if="home.view.section !== 'ai'" class="ds-btn ds-body" type="button" :disabled="home.cooling || home.feed[home.view.section].busy" :title="home.cooling ? '刚刚更新，请稍后再试' : undefined" @click="callbacks.retryFeed(home.view.section)">刷新</button>
        </div>
        <slot v-if="home.view.section === 'ai'" name="ai-feedback" />
        <div v-else class="home-feed-feedback" role="status" aria-live="polite">
          <span v-if="home.feed[home.view.section].busy">正在{{ home[home.view.section].length ? '刷新' : '加载' }}{{ homeFeeds[home.view.section].title }}…</span>
          <button v-else-if="home.feed[home.view.section].notice" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :disabled="home.feed[home.view.section].restricted && home.cooling" @click="callbacks.retryFeed(home.view.section)">{{ home.feed[home.view.section].notice }}</button>
        </div>
      </div>
    </header>
    <slot v-if="home.view.section === 'ai'" name="ai-input" />
    <slot :list="list" :source="home.view.section" />
  </section>
</template>
