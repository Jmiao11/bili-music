<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import type { HomeSnapshot } from "../../../store/app-state.ts";
import type { RecentSnapshot } from "../../recent/recent-state.ts";
import type { TrackListModel } from "../../tracks/root-lists.ts";
import type { mainWindowRefs } from "../../../platform/main-window-refs.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import { displayThumbnailUrl, formatHomeTrackDuration, formatPlayCount, homeTrackThumbnail } from "../../../shared/track-utils.ts";
import { formatAiGeneratedDate, formatHomeUpdatedAt, homeFeeds } from "../home-view.ts";
import type { HomeFeed } from "../home-view.ts";
import { discoveryContent, discoverySections, feedTracks, genres } from "../discover-content.ts";
import type { DiscoveryEntry } from "../discover-content.ts";
import DiscoverSongRow from "./DiscoverSongRow.vue";
import StackedCover from "../../library/components/StackedCover.vue";
import { coverWindow } from "../../library/cover-art.ts";
import type { CoverTone, CoverTrack } from "../../library/cover-art.ts";

const props = defineProps<{ home: HomeSnapshot; items: RecentSnapshot["items"]; library: ApplicationSnapshot["library"]; day: number; list: TrackListModel | null; currentBvid: string; callbacks: PageCallbacks; focusRefs: Pick<typeof mainWindowRefs, "homeFeedBack" | "homeFeedCardOpen"> }>();
const sources = Object.keys(homeFeeds) as HomeFeed[];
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
const visibleSources = () => sources.filter(source => (source !== "ai" || props.home.aiHasKey === true) && (source !== "forYou" || props.home.forYouAvailable));
const playlists = () => props.library.playlists.slice(0, 6 - visibleSources().length);
const shelfThemes = () => content().themes.slice(0, Math.max(0, 6 - visibleSources().length - playlists().length));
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

function playlistArt(playlist: ApplicationSnapshot["library"]["playlists"][number]): string {
  const entry = playlist.items[0];
  return entry ? displayThumbnailUrl(entry.kind === "video" ? entry.video.thumbnailUrl : entry.thumbnailUrl) : "";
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

function activateCard(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return;
  const tile = event.target.closest<HTMLElement>("[data-feed]");
  const source = tile?.dataset.feed;
  if (source !== "ai" && source !== "ranking" && source !== "newSongs" && source !== "forYou") return;
  if (event.target.closest(".home-feed-play")) {
    props.callbacks.playFeed(source);
    return;
  }
  props.callbacks.openFeed(source);
}
</script>

<template>
  <div v-if="home.view.section === null" id="discover-featured" class="home-discovery discover-dashboard" tabindex="-1">
    <nav class="discover-tabs" aria-label="发现音乐分类">
      <a v-for="section in discoverySections" :key="section.id" :href="'#discover-' + section.id"
        :class="{ 'discover-tab-selected': home.view.discoverySection === section.id }" :aria-current="home.view.discoverySection === section.id ? 'location' : undefined"
        @click.prevent="callbacks.discoverJump(section.id)">{{ section.label }}</a>
      <button type="button" @click="callbacks.discoverSearch('音乐电台', 267)">音乐电台</button>
    </nav>
    <div class="discover-lead">
      <section class="discover-lead-section" aria-labelledby="discover-spotlight-title">
        <h2 id="discover-spotlight-title" class="discover-heading">今日头号推荐</h2>
        <div v-for="spotlight in spotlightEntries()" :key="spotlight.track.bvid" class="discover-spotlight" :style="spotlight.track.thumbnailUrl ? { '--spotlight-image': `url(${JSON.stringify(displayThumbnailUrl(spotlight.track.thumbnailUrl))})` } : undefined">
          <div class="discover-spotlight-cover">
            <img v-if="spotlight.track.thumbnailUrl" :src="displayThumbnailUrl(spotlight.track.thumbnailUrl)" alt="" referrerpolicy="no-referrer" />
            <Icon v-else name="note" :size="32" />
          </div>
          <div class="discover-spotlight-copy">
            <span class="discover-spotlight-label">每日精选<span v-if="Number(spotlight.track.playCount) > 0"> · {{ formatPlayCount(spotlight.track.playCount) }}播放</span></span>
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
      <section id="discover-new" class="discover-lead-section" aria-labelledby="discover-new-title" tabindex="-1">
        <header class="discover-section-head">
          <h2 id="discover-new-title" class="discover-heading">新歌速递 <span>/ 每日首推</span></h2>
          <button type="button" class="home-text-button" @click="callbacks.openFeed('newSongs')">查看全部 ›</button>
        </header>
        <div v-if="content().newSongs.length" class="discover-release-list">
          <DiscoverSongRow v-for="entry in content().newSongs" :key="entry.track.bvid" :track="entry.track" badge="新" show-plays :active="currentBvid === entry.track.bvid" @click="playEntry(entry)" />
        </div>
        <p v-else class="discover-empty">{{ home.feed.newSongs.busy ? '正在加载新歌…' : '暂无新歌' }}</p>
      </section>
    </div>

    <section id="discover-playlists" class="discover-section" aria-labelledby="discover-playlists-title" tabindex="-1">
      <h2 id="discover-playlists-title" class="discover-heading">为你推荐 <span>/ 热门歌单</span></h2>
      <div class="home-feed-grid" @click="activateCard">
      <article v-for="source in visibleSources()" :key="source" class="home-feed-card" :data-feed="source" :aria-busy="source === 'ai' ? home.recommendationLoading : home.feed[source].busy">
        <div v-if="source !== 'ai' && home.feed[source].busy && !home[source].length" class="home-feed-skeleton" role="status">
          <span class="sr-only">正在加载{{ homeFeeds[source].title }}…</span>
        </div>
        <template v-else>
          <button :ref="node => focusRefs.homeFeedCardOpen(source, node as HTMLButtonElement | null)" class="home-feed-open" type="button" :aria-label="`打开${homeFeeds[source].title}`">
            <StackedCover :tracks="sourceTracks(source)" :tone="feedTones[source]" :shown="true" :nominal-side="160" />
            <span class="home-feed-label">
              <strong class="home-feed-title">{{ homeFeeds[source].title }}</strong>
              <span class="home-feed-meta">{{ metaLabel(source) }}</span>
            </span>
          </button>
          <button v-if="feedItems(source).length" class="home-feed-play" type="button" :aria-label="`播放${homeFeeds[source].title}`">
            <Icon name="play" :size="18" />
          </button>
        </template>
      </article>
      <article v-for="playlist in playlists()" :key="playlist.id" class="discover-shelf-item">
        <button type="button" class="home-feed-open" :aria-label="`打开${playlist.name}`" @click="callbacks.playlist(playlist.id)">
          <span class="discover-shelf-art">
            <img v-if="playlistArt(playlist)" :src="playlistArt(playlist)" alt="" loading="lazy" referrerpolicy="no-referrer" />
            <Icon v-else name="note" :size="25" />
          </span>
          <span class="home-feed-label"><strong class="home-feed-title">{{ playlist.name }}</strong><span class="home-feed-meta">{{ playlist.items.length }} 首 · 我的歌单</span></span>
        </button>
        <button v-if="playlist.items.length" type="button" class="home-feed-play" :aria-label="`播放${playlist.name}`" @click="callbacks.playPlaylist(playlist.id)"><Icon name="play" :size="15" /></button>
      </article>
      <article v-for="theme in shelfThemes()" :key="theme.keyword" class="discover-shelf-item">
        <button type="button" class="home-feed-open" @click="callbacks.discoverSearch(theme.keyword, theme.tids)">
          <span class="discover-shelf-art">
            <img v-if="theme.cover" :src="displayThumbnailUrl(theme.cover)" alt="" loading="lazy" referrerpolicy="no-referrer" />
            <Icon v-else name="note" :size="25" />
          </span>
          <span class="home-feed-label"><strong class="home-feed-title">{{ theme.title }}</strong><span class="home-feed-meta">浏览相关音乐</span></span>
        </button>
      </article>
      </div>
    </section>

    <section id="discover-charts" class="discover-section" aria-labelledby="discover-charts-title" tabindex="-1">
      <header class="discover-section-head">
        <h2 id="discover-charts-title" class="discover-heading">排行榜 <span>· 热门榜单</span></h2>
        <button type="button" class="home-text-button" @click="callbacks.openFeed('ranking')">查看全部 ›</button>
      </header>
      <div class="discover-charts">
        <div v-for="chart in content().charts" :key="chart.title" class="discover-chart">
          <h3>{{ chart.title }}</h3>
          <DiscoverSongRow v-for="(entry, index) in chart.entries" :key="entry.track.bvid" :track="entry.track" :rank="index + 1" :badge="chart.badge" :active="currentBvid === entry.track.bvid" @click="playEntry(entry)" />
          <p v-if="!chart.entries.length" class="discover-empty">暂无曲目</p>
        </div>
      </div>
    </section>

    <div class="discover-bottom">
    <div class="discover-library">
    <section v-if="items.length" class="home-recent" aria-labelledby="home-recent-title">
      <header class="home-recent-head">
        <h2 id="home-recent-title">最近播放</h2>
        <button class="home-text-button" type="button" @click="callbacks.openRecent">查看全部 ›</button>
      </header>
      <ul class="home-recent-items">
        <li v-for="(item, index) in items.slice(0, 10)" :key="item.bvid">
          <button type="button" :title="item.title" class="home-recent-item" @click="callbacks.playRecent(index)">
            <span class="home-recent-cover"><img v-if="item.thumbnailUrl" :src="displayThumbnailUrl(item.thumbnailUrl)" alt="" loading="lazy" referrerpolicy="no-referrer" /><span class="recent-play-hint" aria-hidden="true"><Icon name="play" :size="14" /></span></span>
            <span class="home-recent-track">{{ item.title }}</span>
            <span class="home-recent-uploader">{{ item.uploader }}</span>
          </button>
        </li>
      </ul>
    </section>
    <section aria-labelledby="discover-genres-title">
      <h2 id="discover-genres-title" class="discover-heading">音乐分类</h2>
      <div class="discover-genres">
        <button v-for="genre in genres" :key="genre" type="button" @click="callbacks.discoverSearch(genre)">{{ genre }}</button>
      </div>
    </section>
    </div>
    <section aria-labelledby="discover-mv-title">
      <h2 id="discover-mv-title" class="discover-heading">热播 MV <span>· 现场精选</span></h2>
      <div v-if="content().mv.length" class="discover-videos">
        <button v-for="entry in content().mv" :key="entry.track.bvid" type="button" :title="entry.track.title" :aria-label="`在 B 站打开${entry.track.title}`" @click="callbacks.openVideo(entry.track.bvid)">
          <span class="discover-video-art">
            <img v-if="entry.track.thumbnailUrl" :src="displayThumbnailUrl(entry.track.thumbnailUrl)" alt="" loading="lazy" referrerpolicy="no-referrer" />
            <Icon v-else name="note" :size="20" />
            <span class="discover-video-meta"><Icon name="external" :size="11" />{{ Number(entry.track.playCount) > 0 ? formatPlayCount(entry.track.playCount) : formatHomeTrackDuration(entry.track.durationSeconds) }}</span>
          </span>
          <strong>{{ entry.track.title }}</strong>
        </button>
      </div>
      <div v-else class="discover-empty discover-section-head"><span>暂无 MV 或现场内容</span><button type="button" class="home-text-button" @click="callbacks.discoverSearch('MV 现场')">浏览相关视频 ›</button></div>
    </section>
    </div>

    <section id="discover-artists" class="discover-section" aria-labelledby="discover-artists-title" tabindex="-1">
      <h2 id="discover-artists-title" class="discover-heading">歌手与 UP 主</h2>
      <div v-if="content().artists.length" class="discover-artists">
        <button v-for="entry in content().artists" :key="entry.track.uploader" type="button" :title="entry.track.uploader" @click="callbacks.discoverSearch(entry.track.uploader)">
          <span><Icon name="note" :size="14" /></span><strong>{{ entry.track.uploader }}</strong>
        </button>
      </div>
      <p v-else class="discover-empty">暂无歌手与 UP 主</p>
    </section>

    <p v-if="!home.aiHasKey" id="home-setup-hint" class="home-discovery-setup">配置 API Key 后，这里还会出现 AI 生成的专属推荐 · <button id="home-setup-settings" type="button" class="home-text-button" @click="callbacks.setup">去设置</button></p>
  </div>

  <section v-else class="home-feed-detail" :data-feed="home.view.section" aria-labelledby="home-feed-title">
    <button :ref="node => focusRefs.homeFeedBack(node as HTMLButtonElement | null)" class="home-feed-back secondary-button" type="button" @click="callbacks.openFeed(null)">‹ 发现音乐</button>
    <header class="home-feed-head">
      <StackedCover :tracks="sourceTracks(home.view.section)" :tone="feedTones[home.view.section]" :shown="true" :nominal-side="160" />
      <div class="home-feed-copy">
        <p>栏目 · {{ homeFeeds[home.view.section].source }}</p>
        <h1 id="home-feed-title">{{ homeFeeds[home.view.section].title }}</h1>
        <p class="home-feed-meta">{{ metaLabel(home.view.section) }}</p>
        <p v-if="home.view.section === 'forYou' && home.forYouSeeds.length" class="home-feed-seeds" :title="seedLabel()">{{ seedLabel() }}</p>
        <p v-if="home.view.section === 'ai' && home.description" class="home-feed-seeds" :title="home.description">描述：{{ home.description }}</p>
        <div class="home-feed-actions">
          <button class="primary-cta" type="button" :disabled="!feedItems(home.view.section).length" @click="callbacks.playFeed(home.view.section)"><Icon name="play" :size="14" />播放全部</button>
          <button v-if="home.view.section !== 'ai'" class="secondary-button" type="button" :disabled="home.cooling || home.feed[home.view.section].busy" :title="home.cooling ? '刚刚更新，请稍后再试' : undefined" @click="callbacks.retryFeed(home.view.section)">刷新</button>
        </div>
        <slot v-if="home.view.section === 'ai'" name="ai-feedback" />
        <div v-else class="home-feed-feedback" role="status" aria-live="polite">
          <span v-if="home.feed[home.view.section].busy">正在{{ home[home.view.section].length ? '刷新' : '加载' }}{{ homeFeeds[home.view.section].title }}…</span>
          <button v-else-if="home.feed[home.view.section].notice" class="home-text-button" type="button" :disabled="home.feed[home.view.section].restricted && home.cooling" @click="callbacks.retryFeed(home.view.section)">{{ home.feed[home.view.section].notice }}</button>
        </div>
      </div>
    </header>
    <slot v-if="home.view.section === 'ai'" name="ai-input" />
    <slot :list="list" :source="home.view.section" />
  </section>
</template>
