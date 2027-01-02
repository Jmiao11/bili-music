<script setup lang="ts">
import { computed, shallowRef, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import type { mainWindowRefs } from "../../../platform/main-window-refs.ts";
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import DsSelect from "../../../shared/DsSelect.vue";
import { musicChannels, type HomeSnapshot } from "../../../store/app-state.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import { tracksSummary } from "../../library/library-entry.ts";
import { formatPlayedAt, type RecentSnapshot } from "../../recent/recent-state.ts";
import LibraryPageHeader from "../../tracks/components/LibraryPageHeader.vue";
import type { TrackListModel } from "../../tracks/root-lists.ts";
import { openVideoMenu } from "../../tracks/track-context-menu.ts";
import { feedTracks, homeContent, type DiscoveryEntry } from "../discover-content.ts";
import { formatHomeUpdatedAt, homeFeeds, type HomeFeed } from "../home-view.ts";
import { isAndroid } from "../../../platform/viewport.ts";
import HomeAiBanner from "./HomeAiBanner.vue";
import HomeSection from "./HomeSection.vue";
import HomeShelf from "./HomeShelf.vue";
import HomeSongList from "./HomeSongList.vue";
import HomeSpotlight from "./HomeSpotlight.vue";

const props = defineProps<{
  home: HomeSnapshot;
  /** 正停在首页，进入时重新计算去重。 */
  active: boolean;
  isLoggedIn: boolean;
  onLogin: () => void;
  items: RecentSnapshot["items"];
  library: ApplicationSnapshot["library"];
  day: number;
  list: TrackListModel | null;
  currentBvid: string;
  playing?: boolean;
  callbacks: PageCallbacks;
  focusRefs: Pick<typeof mainWindowRefs, "homeFeedBack" | "channelOpen" | "channelPreview" | "homeFeedCardOpen">;
}>();

const RECENT = 10;
type ExploreTab = "ranking" | "newSongs" | "channel";
const exploreTab = shallowRef<ExploreTab>("ranking");
const orders = [
  { value: "default", label: "推荐排序" },
  { value: "pubdate", label: "最近发布" },
  { value: "playCount", label: "最多播放" },
] as const;
const topChannels = musicChannels.slice(0, 5), extraChannels = musicChannels.slice(5);
const extraOptions = extraChannels.map(({ id, title }) => ({ value: id, label: title }));

/* 去重只在进入首页和刷新后算一次，听歌时最近播放在变，别的栏目不跟着跳。 */
const recentAtEntry = shallowRef<ReadonlySet<string>>(new Set());
watch([() => props.active, () => Object.values(props.home.feed).map(feed => feed.fetchedAt).join(), () => props.items.length > 0], ([active]) => {
  if (!active) return;
  const ids = props.items.slice(0, RECENT).map(item => item.bvid.toLowerCase());
  if (ids.length !== recentAtEntry.value.size || ids.some(id => !recentAtEntry.value.has(id))) recentAtEntry.value = new Set(ids);
}, { immediate: true });
const blocked = computed(() => new Set([...props.home.unplayable, ...props.library.unavailableBvids.keys()]));
const dayIndex = computed(() => Math.floor((props.day - new Date(props.day).getTimezoneOffset() * 60000) / 86400000));
const content = computed(() => homeContent(props.home, recentAtEntry.value, blocked.value, dayIndex.value));

const currentChannel = computed(() => musicChannels.find(item => item.id === props.home.channel) ?? musicChannels[0]);
const extraSelected = computed(() => exploreTab.value === "channel" && extraChannels.some(item => item.id === props.home.channel));
const favorites = computed(() => props.library.favoriteBvids);
const explore = computed(() => {
  const tab = exploreTab.value;
  if (tab === "channel") {
    const { rows } = content.value.batch, { busy, error, tracks } = content.value.channel;
    return { rows, busy, empty: error || (tracks.length ? "这一批都在上面出现过了，可以换一批或查看全部" : "频道暂无曲目"), play: (index: number) => props.callbacks.playDiscovery(rows, index) };
  }
  const entries = content.value[tab];
  return { rows: entries.map(entry => entry.track), busy: props.home.feed[tab].busy, empty: feedNotice(tab) || "暂无更多曲目", play: (index: number) => playEntry(entries[index]) };
});

function pickChannel(id: string): void {
  const channel = musicChannels.find(item => item.id === id);
  if (!channel) return;
  exploreTab.value = "channel";
  props.callbacks.selectChannel(channel.id);
}
function onTabKey(event: KeyboardEvent): void {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const bar = event.currentTarget as HTMLElement, tabs = [...bar.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const current = tabs.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  event.preventDefault();
  const next = tabs[event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
  next.focus();
  next.click();
}
function nextBatch(): void {
  const { available, batch, hasMore } = content.value;
  const append = hasMore && batch.next === 0;
  props.callbacks.channelBatch(append ? available : batch.next, append);
}
function playEntry(entry: DiscoveryEntry): void {
  props.callbacks.playFeed(entry.source, entry.index);
}
function openMenu(track: Readonly<CommandContract.TrackSnapshotInput>, play: () => void, anchor: HTMLElement | { x: number; y: number }): void {
  openVideoMenu(track, favorites.value.has(track.bvid.toLowerCase()), play, props.callbacks, anchor);
}

function waiting(source: Exclude<HomeFeed, "ai">): boolean {
  return source !== "following" && props.home.cooling && props.home.feed[source].restricted;
}
function feedNotice(source: Exclude<HomeFeed, "ai">): string {
  const { notice } = props.home.feed[source];
  return notice && waiting(source) ? "请求受限，请稍后再试" : notice;
}
function updated(source: Exclude<HomeFeed, "ai">): string {
  const { notice, fetchedAt } = props.home.feed[source], time = formatHomeUpdatedAt(fetchedAt, props.day);
  return [notice && "更新失败", time && `${time} 更新`].filter(Boolean).join(" · ");
}
function seedLabel(): string {
  return props.home.forYouSeeds.length ? "根据你最近听的" + props.home.forYouSeeds.map(seed => `《${seed.title}》`).join("") : "";
}

/* 打开的栏目或频道：和歌单用同一套页头和列表。 */
const detail = computed(() => {
  const { home } = props;
  if (home.channelDetail) {
    const { tracks, fetchedAt, busy, error } = content.value.channel, time = formatHomeUpdatedAt(fetchedAt, props.day);
    return { source: "B 站音乐区频道", title: currentChannel.value.title, tracks: content.value.sorted, busy, cooling: false,
      meta: [tracksSummary(tracks), time && `${time} 更新`].filter(Boolean).join(" · "), notice: error };
  }
  const section = home.view.section;
  if (!section) return null;
  const tracks = feedTracks(home, section);
  if (section === "ai") {
    const time = formatHomeUpdatedAt(home.generatedAt, props.day);
    return { source: homeFeeds.ai.source, title: homeFeeds.ai.title, tracks, busy: home.recommendationLoading, cooling: false,
      meta: tracks.length ? [tracksSummary(tracks), time && `${time} 生成`].filter(Boolean).join(" · ") : "写一句描述，点「生成推荐」", notice: "" };
  }
  const { busy, notice, restricted } = home.feed[section];
  return { source: section === "forYou" && seedLabel() || homeFeeds[section].source, title: homeFeeds[section].title, tracks, busy,
    // 更新失败可以马上重试，被限制时才要等冷却。
    cooling: home.cooling && (restricted || !notice),
    meta: [tracks.length ? tracksSummary(tracks) : "", updated(section)].filter(Boolean).join(" · "), notice: feedNotice(section) };
});
function playDetail(shuffle: boolean): void {
  const { tracks } = detail.value!, { section } = props.home.view;
  if (shuffle || !section) props.callbacks.playDiscovery(tracks, 0, shuffle);
  else props.callbacks.playFeed(section);
}
function refreshDetail(): void {
  const { section } = props.home.view;
  if (!section) props.callbacks.loadChannel(content.value.channel.error ? content.value.channel.retry : "refresh");
  else if (section !== "ai") props.callbacks.retryFeed(section);
}
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <section v-if="detail" class="home-feed-detail" :class="{ 'channel-detail': home.channelDetail }" :data-feed="home.view.section ?? 'channel'" aria-labelledby="home-feed-title">
    <DsButton :button-ref="focusRefs.homeFeedBack" variant="quiet" size="sm" class="home-feed-back" @click="home.channelDetail ? callbacks.channelDetail(false) : callbacks.openFeed(null)"><Icon name="back" />发现音乐</DsButton>
    <LibraryPageHeader v-sync
      :source="detail.source"
      :title="detail.title"
      title-id="home-feed-title"
      :count-text="detail.meta"
      :can-play="detail.tracks.length > 0"
      :on-play-all="() => playDetail(false)"
      :on-shuffle-play="() => playDetail(true)"
      :cover-shown="active"
      :cover-rows="list?.rows ?? []"
    >
      <template #meta>
        <p v-if="home.view.section === 'ai' && home.description" class="library-hero-status ds-caption" :title="home.description">描述：{{ home.description }}</p>
        <slot v-if="home.view.section === 'ai'" name="ai-feedback" />
        <p v-else-if="detail.busy || detail.notice" class="library-hero-status ds-caption" role="status">{{ detail.busy ? `正在${detail.tracks.length ? '刷新' : '加载'}${detail.title}…` : detail.notice }}</p>
      </template>
      <template #extra-actions>
        <DsIconButton v-if="home.view.section !== 'ai'" id="home-feed-refresh" icon="refresh" :label="detail.notice ? '重试' : '刷新'" :title="detail.cooling ? '刚刚更新，请稍后再试' : detail.notice ? '重试' : '刷新'" :disabled="detail.busy || detail.cooling" @click="refreshDetail" />
        <DsSelect v-if="home.channelDetail" menu aria-label="排序" :value="content.channel.order" :options="orders" @change="value => callbacks.sortChannel(value as typeof orders[number]['value'])" />
      </template>
    </LibraryPageHeader>
    <slot v-if="home.view.section === 'ai'" name="ai-input" />
    <slot :list="list" :list-id="home.view.section ? homeFeeds[home.view.section].listId : 'home-channel'" :title="detail.title" :play="playDetail"
      :empty="detail.busy || detail.notice || home.view.section === 'ai' ? undefined : home.view.section === 'following' ? '关注的 UP 主暂无音乐新作' : '这里还没有歌'" />
    <div v-if="home.channelDetail" class="home-more" role="status">
      <span v-if="content.channel.busy" class="ds-caption">正在加载…</span>
      <DsButton v-else-if="content.channel.error" @click="callbacks.loadChannel(content.channel.retry)">加载失败，重试</DsButton>
      <DsButton v-else-if="content.hasMore" @click="callbacks.loadChannel('more')">加载更多</DsButton>
      <span v-else-if="content.sorted.length" class="ds-caption">没有更多了</span>
    </div>
  </section>

  <div v-else id="discover-featured" class="home-discovery" tabindex="-1">
    <HomeSection v-sync v-if="content.spotlights.length" title="今日精选">
      <template #tools><DsButton v-if="content.nextSpotlight" size="sm" variant="quiet" class="home-spotlight-next" @click="callbacks.nextSpotlight(content.nextSpotlight.track.bvid)"><Icon name="refresh" />换一组</DsButton></template>
      <div class="home-spotlights">
        <HomeSpotlight v-for="(entry, index) in content.spotlights" :key="index" :entry="entry" :favorite="favorites.has(entry.track.bvid.toLowerCase())" :current="currentBvid === entry.track.bvid" :playing="playing" :callbacks="callbacks" :on-play="() => currentBvid === entry.track.bvid ? callbacks.togglePlay() : playEntry(entry)" :on-menu="openMenu" />
      </div>
    </HomeSection>
    <HomeSection v-sync v-else-if="home.feed.ranking.busy || home.feed.newSongs.busy" title="今日精选">
      <div class="home-spotlights" role="status"><i class="home-spotlight is-loading"></i><i class="home-spotlight is-loading"></i><span class="sr-only">正在加载今日精选…</span></div>
    </HomeSection>

    <HomeShelf v-sync v-if="items.length" id="home-recent" title="最近播放" open-label="查看全部最近播放" :on-open="callbacks.openRecent" :tracks="items.slice(0, RECENT)"
      :detail="(_, index) => formatPlayedAt(items[index].lastPlayedAt, new Date())" :current-bvid="currentBvid" :playing="playing" :on-play="callbacks.playRecent" :on-menu="openMenu" />

    <HomeSection v-sync id="home-for-you" title="为你推荐" :note="seedLabel()" open-label="查看全部为你推荐" data-feed="forYou"
      :on-open="home.forYouAvailable ? () => callbacks.openFeed('forYou') : undefined" :open-ref="node => focusRefs.homeFeedCardOpen('forYou', node)">
      <template #tools>
        <DsButton size="sm" variant="quiet" :disabled="!content.recommended.rows.length" @click="callbacks.playDiscovery(content.recommended.rows, 0)"><Icon name="play" />播放全部</DsButton>
        <DsButton size="sm" variant="quiet" :disabled="!content.recommended.canRotate" @click="callbacks.recommendationBatch(content.recommended.next)"><Icon name="refresh" />换一批</DsButton>
      </template>
      <HomeSongList v-if="content.recommended.rows.length" :tracks="content.recommended.rows" :current-bvid="currentBvid" :playing="playing" :favorites="favorites" :callbacks="callbacks" :on-play="index => callbacks.playDiscovery(content.recommended.rows, index)" :on-menu="openMenu" />
      <div v-else-if="home.feed.forYou.busy || home.loading" class="home-songs is-loading" role="status"><i v-for="n in 9" :key="n" class="home-song"></i><span class="sr-only">正在加载推荐…</span></div>
      <p v-else-if="home.feed.forYou.notice" class="home-empty ds-body" role="status">
        {{ feedNotice("forYou") }}
        <DsButton variant="quiet" size="sm" :disabled="waiting('forYou')" @click="callbacks.retryFeed('forYou')">重试</DsButton>
      </p>
      <p v-else class="home-empty ds-body">暂无更多推荐</p>
    </HomeSection>

    <HomeAiBanner v-if="home.aiHasKey" :home="home" :day="day" :on-play="() => callbacks.playFeed('ai')" :on-open="() => callbacks.openFeed('ai')" :open-ref="node => focusRefs.homeFeedCardOpen('ai', node)" />

    <HomeShelf v-sync v-if="isLoggedIn" id="home-following-shelf" wide data-feed="following" :title="homeFeeds.following.title" :note="updated('following')" open-label="查看全部关注新作" :aria-busy="home.feed.following.busy"
      :on-open="() => callbacks.openFeed('following')" :open-ref="node => focusRefs.homeFeedCardOpen('following', node)" :tracks="content.following.map(entry => entry.track)"
      :current-bvid="currentBvid" :playing="playing" :on-play="index => playEntry(content.following[index])" :on-menu="openMenu">
      <template #tools><DsIconButton size="sm" icon="refresh" :label="home.feed.following.notice ? '重试' : '刷新'" :disabled="home.feed.following.busy" @click="callbacks.retryFeed('following')" /></template>
      <template #notice>
        <p v-if="home.feed.following.notice" class="home-empty ds-body" role="status">{{ home.feed.following.notice }}</p>
        <div v-else-if="home.feed.following.busy && !home.following.length" class="home-shelf is-wide is-loading" role="status"><i v-for="n in 5" :key="n" class="home-card"><span class="home-cover"></span></i><span class="sr-only">正在加载关注新作…</span></div>
        <p v-else-if="!home.following.length" class="home-empty ds-body">关注的 UP 主暂无音乐新作</p>
      </template>
    </HomeShelf>
    <HomeSection v-sync v-else id="home-following-shelf" :title="homeFeeds.following.title">
      <div class="home-sign"><span class="ds-body">登录 B 站后，这里会出现你关注的 UP 主刚发的歌</span><DsButton size="sm" @click="onLogin">{{ isAndroid() ? "登录" : "扫码登录" }}</DsButton></div>
    </HomeSection>

    <HomeSection v-sync title="探索" class="home-explore">
      <div class="home-tabs">
        <div class="ds-seg" role="tablist" aria-label="探索分类" @keydown="onTabKey">
          <button v-for="source in (['ranking', 'newSongs'] as const)" :id="`home-tab-${source}`" :key="source" type="button" role="tab" aria-controls="home-explore-panel" :tabindex="exploreTab === source || source === 'ranking' && extraSelected ? 0 : -1" :aria-selected="exploreTab === source" @click="exploreTab = source">{{ homeFeeds[source].title }}</button>
          <button v-for="channel in topChannels" :id="`home-tab-${channel.id}`" :key="channel.id" type="button" role="tab" aria-controls="home-explore-panel" :data-channel="channel.id" :tabindex="exploreTab === 'channel' && home.channel === channel.id ? 0 : -1" :aria-selected="exploreTab === 'channel' && home.channel === channel.id" @click="pickChannel(channel.id)">{{ channel.title }}</button>
        </div>
        <DsSelect menu class="channel-more" :class="{ 'is-selected': extraSelected }" aria-label="更多音乐频道" placeholder="更多频道" :value="extraSelected ? home.channel : ''" :options="extraOptions" @change="pickChannel" />
      </div>
      <div id="home-explore-panel" :ref="node => focusRefs.channelPreview(exploreTab === 'channel' ? node as HTMLElement | null : null)" class="home-explore-panel" role="tabpanel" :data-feed="exploreTab" :aria-labelledby="extraSelected ? undefined : `home-tab-${exploreTab === 'channel' ? home.channel : exploreTab}`" :aria-label="extraSelected ? currentChannel.title : undefined" :aria-busy="explore.busy">
        <HomeSongList v-if="explore.rows.length" :key="exploreTab === 'channel' ? home.channel : exploreTab" :tracks="explore.rows" :ranked="exploreTab === 'ranking'" :current-bvid="currentBvid" :playing="playing" :favorites="favorites" :callbacks="callbacks" :on-play="explore.play" :on-menu="openMenu" />
        <div v-else-if="explore.busy" class="home-songs is-loading" role="status"><i v-for="n in 6" :key="n" class="home-song"></i><span class="sr-only">正在加载…</span></div>
        <p v-else class="home-empty ds-body" role="status">{{ explore.empty }}</p>
        <footer v-if="exploreTab === 'channel'" class="home-explore-foot">
          <span class="ds-caption" role="status">{{ content.channel.busy ? '正在更新…' : content.channel.error || (content.channel.fetchedAt ? formatHomeUpdatedAt(content.channel.fetchedAt, day) + ' 更新' : '') }}</span>
          <DsButton variant="quiet" size="sm" :disabled="!content.sorted.length" @click="callbacks.playDiscovery(content.sorted, 0)"><Icon name="play" />播放全部</DsButton>
          <DsButton v-sync variant="quiet" size="sm" :disabled="content.channel.busy" @click="callbacks.loadChannel(content.channel.error ? content.channel.retry : 'refresh')">{{ content.channel.error ? '重试' : '刷新' }}</DsButton>
          <DsButton variant="quiet" size="sm" :disabled="content.channel.busy || (!content.batch.canRotate && !content.hasMore)" @click="nextBatch">换一批</DsButton>
          <DsButton :button-ref="focusRefs.channelOpen" variant="quiet" size="sm" @click="callbacks.channelDetail(true)">查看全部<Icon name="enter" /></DsButton>
        </footer>
        <footer v-else class="home-explore-foot">
          <span class="ds-caption">{{ updated(exploreTab) }}<template v-if="explore.rows.length && waiting(exploreTab) && home.feed[exploreTab].notice"> · {{ feedNotice(exploreTab) }}</template></span>
          <DsButton variant="quiet" size="sm" :disabled="!home[exploreTab].length" @click="callbacks.playFeed(exploreTab)"><Icon name="play" />播放全部</DsButton>
          <DsButton v-if="home.feed[exploreTab].notice" variant="quiet" size="sm" :disabled="home.feed[exploreTab].busy || waiting(exploreTab)" @click="callbacks.retryFeed(exploreTab)">重试</DsButton>
          <DsButton :button-ref="node => focusRefs.homeFeedCardOpen(exploreTab as 'ranking' | 'newSongs', node)" variant="quiet" size="sm" @click="callbacks.openFeed(exploreTab)">查看全部<Icon name="enter" /></DsButton>
        </footer>
      </div>
    </HomeSection>
    <p v-if="!home.aiHasKey" id="home-setup-hint" class="home-setup-line ds-caption"><Icon name="ai" />填好 API Key 后，这里还会有按你一句话生成的 AI 推荐<DsButton id="home-setup-settings" variant="quiet" size="sm" @click="callbacks.setup">去设置</DsButton></p>
  </div>
</template>
