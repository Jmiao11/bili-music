<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import { isAndroid, isTouch } from "../../../platform/viewport.ts";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import type { ShellProjection } from "../../../app/shell-projection.ts";
import DsHit from "../../../shared/DsHit.vue";
import { APP_VERSION } from "../../../shared/app-info.ts";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import { audioQualityOptions } from "../../playback/playback-display-view.ts";
import type { SettingsCallbacks } from "../../settings/root-settings.ts";
import { settingsCategories, settingsThemes } from "../../settings/settings-categories.ts";
import { ACCENT_COLORS, type SettingsCategory } from "../../settings/settings-state.ts";

/** 手机的「我的」：账号、常用数字、六类设置和各自当前的值。快捷键只有桌面能用，不列。 */
const props = defineProps<{ snapshot: ApplicationSnapshot; sync: ShellProjection["sync"]; callbacks: PageCallbacks; settings: SettingsCallbacks; onAccount: () => void; wide?: boolean; /** 平板右边正显示的分类。 */ selected?: SettingsCategory }>();
const touch = isTouch();
const account = computed(() => props.snapshot.account);
const profile = computed(() => account.value.status === "authenticated" ? account.value.profile : null);
const avatarFailed = ref(false);
watch(() => profile.value?.avatarUrl, () => { avatarFailed.value = false; });
/** 没联网时账号还在，只是读不到资料。 */
const waiting = computed(() => account.value.status === "authenticated" && !profile.value);
const accountLabel = computed(() => account.value.status === "locked" ? "读取登录信息" : waiting.value ? "已登录 B 站" : "登录 B 站");
const accountNote = computed(() => account.value.status === "locked" ? "登录信息还在，点这里重试" : profile.value ? [`LV${profile.value.level}`, profile.value.vipActive ? profile.value.vipLabel || "大会员" : "普通会员"].join(" · ")
  : waiting.value ? "还没读到账号资料" : account.value.status === "expired" ? "登录已失效，点这里重新登录" : isAndroid() ? "收藏夹、点赞投币和关注的新作" : "更高音质、收藏夹和关注的新作");
const numbers = computed(() => [
  { label: "我喜欢的", value: props.snapshot.library.favorites.length, open: props.callbacks.openFavorites },
  { label: "歌单", value: props.snapshot.library.playlists.length, open: props.callbacks.openPlaylists },
  { label: "最近播放", value: props.snapshot.recent.items.length, open: props.callbacks.openRecent },
  { label: "已缓存", value: props.snapshot.recent.cached.size, open: () => props.settings.selectCategory("playback", true) },
]);
const categories = settingsCategories.filter(category => category.id !== "shortcuts");
function current(id: SettingsCategory): string {
  const { settings, home } = props.snapshot;
  if (id === "appearance") {
    const theme = settingsThemes.find(item => item.id === settings.theme)?.label ?? "深色";
    return touch ? theme : `${theme} · ${ACCENT_COLORS[settings.accentColor].label}`;
  }
  if (id === "playback") return audioQualityOptions[settings.audioQuality].label;
  if (id === "ai") return home.aiHasKey ? "已配置" : "没有配置";
  if (id === "sync") return props.sync.configured ? props.sync.text.replace("已同步 · ", "") : "没有开启";
  if (id === "about") return home.update.version ? "有新版本" : APP_VERSION;
  return "";
}
</script>
<template>
  <h1 class="ds-page-title">{{ wide ? "设置" : "我的" }}</h1>
  <section class="me-account">
    <DsHit :label="profile ? `个人中心，${profile.uname}` : accountLabel" @click="onAccount" />
    <span class="me-avatar" aria-hidden="true">
      <img v-if="profile?.avatarUrl && !avatarFailed" :src="profile.avatarUrl" alt="" referrerpolicy="no-referrer" @error="avatarFailed = true" />
      <Icon v-else :name="account.status === 'expired' ? 'warning' : 'account'" />
    </span>
    <span class="me-account-copy"><strong class="ds-section">{{ profile?.uname ?? accountLabel }}</strong><small class="ds-caption">{{ accountNote }}</small></span>
    <Icon name="enter" />
  </section>
  <ul v-if="!selected" class="me-numbers">
    <li v-for="item in numbers" :key="item.label"><strong class="ds-section">{{ item.value }}</strong><small class="ds-caption">{{ item.label }}</small><DsHit :label="`${item.label}，${item.value}`" @click="item.open()" /></li>
  </ul>
  <h2 v-if="!touch" class="ds-section me-heading">设置</h2>
  <ul class="me-settings" aria-label="设置分类">
    <li v-for="item in categories" :key="item.id" :class="{ 'is-selected': item.id === selected }">
      <Icon :name="item.icon" />
      <span class="me-setting-copy"><strong class="ds-body-strong">{{ item.label }}</strong><small v-if="!touch" class="ds-caption">{{ item.subtitle }}</small></span>
      <i v-if="item.id === 'about' && snapshot.home.update.version" class="me-dot"></i>
      <template v-if="!selected">
        <small class="ds-caption">{{ current(item.id) }}</small>
        <Icon name="enter" />
      </template>
      <DsHit :label="`${item.label}，${current(item.id)}`" :current="item.id === selected" :data-settings-category="item.id" @click="settings.selectCategory(item.id, true)" />
    </li>
  </ul>
</template>
