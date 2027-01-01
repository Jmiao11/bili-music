<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import DsDialog from "../../../shared/DsDialog.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import DsButton from "../../../shared/DsButton.vue";
import Icon from "../../../app/components/Icon.vue";
import BrandMark from "../../../app/components/BrandMark.vue";
import ReleaseRecord from "./ReleaseRecord.vue";
import { trapFocus } from "../../../shared/focus-trap.ts";
import { APP_NAME, APP_VERSION } from "../../../shared/app-info.ts";
import { introPlatform, releases, tips } from "../highlights.ts";
const platform = introPlatform();
const welcomeTips = tips(platform);
const { theme, imageScheme } = document.documentElement.dataset;
const light = theme === "light" || theme === "dynamic" || theme === "image" && imageScheme === "light";

const props = defineProps<{ welcome: boolean; from: string | null; page: 1 | 2 }>();
const welcomePage = computed(() => props.welcome && props.page === 1);
const hasPlan = Boolean(releases[APP_VERSION]?.plan);
const emit = defineEmits<{ page: [value: 1 | 2]; close: []; import: []; notes: []; feedback: [] }>();
const vSync = {};
const opener = document.activeElement, mask = ref<HTMLDivElement | null>(null);
const focusPrimary = () => mask.value?.querySelector<HTMLElement>(".ds-btn--primary")?.focus({ preventScroll: true });
onMounted(focusPrimary);
watch(() => props.page, focusPrimary, { flush: "post" });
onUnmounted(() => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); });
</script>
<template>
  <DsDialog v-sync :revision="page" id="intro" open :hidden="false" title-id="intro-title" :show-header="false"
    :mask-ref="node => mask = node" mask-class="settings-mask is-confirmation" :panel-class="welcomePage ? 'settings-panel intro-panel' : 'settings-panel intro-panel release-panel'"
    :on-scrim="() => emit('close')" @click.self="emit('close')" @keydown.esc.stop.prevent="page === 2 ? emit('page', 1) : emit('close')" @keydown.tab="trapFocus($event, mask!)">
    <template #header>
      <header class="settings-header" :class="welcomePage ? 'intro-art' : 'release-head'">
        <template v-if="welcomePage">
          <img v-if="light" class="intro-banner" src="../../../../design/banner-light.svg#welcome" alt="" draggable="false" />
          <img v-else class="intro-banner" src="../../../../design/banner-dark.svg#welcome" alt="" draggable="false" />
          <BrandMark class="intro-small-art" />
          <h2 id="intro-title">欢迎使用<span class="sr-only">{{ APP_NAME }}</span></h2>
          <p class="ds-body-strong">把 B 站的视频当歌听</p>
        </template>
        <h2 v-else id="intro-title" class="sr-only">{{ APP_NAME }} v{{ APP_VERSION }} {{ page === 1 ? "更新亮点" : "不足与计划" }}</h2>
        <DsIconButton icon="close" label="关闭" @click="emit('close')" />
      </header>
    </template>
    <ul v-if="welcomePage" class="intro-tips">
      <li v-for="tip in welcomeTips" :key="tip.icon">
        <Icon :name="tip.icon" size="xl" /><span class="ds-body-strong">{{ tip.detail }}</span>
      </li>
    </ul>
    <ReleaseRecord v-else :from="from" :platform="platform" :page="page" />
    <footer class="intro-actions" :class="{ 'intro-start': welcomePage }">
      <DsButton v-if="page === 2" id="intro-previous" variant="quiet" @click="emit('page', 1)"><Icon name="back" />上一页</DsButton>
      <template v-if="!welcomePage">
        <DsButton v-if="page === 1" variant="quiet" aria-label="完整更新日志" @click="emit('notes')"><span><span class="intro-full">完整更新</span>日志</span><Icon name="openExternal" size="sm" /></DsButton>
        <DsButton variant="quiet" aria-label="问题反馈" @click="emit('feedback')"><span><span class="intro-full">问题</span>反馈</span><Icon name="openExternal" size="sm" /></DsButton>
      </template>
      <DsButton v-if="page === 1 && hasPlan" id="intro-page" variant="quiet" @click="emit('page', 2)">不足与计划</DsButton>
      <template v-if="welcomePage">
        <DsButton id="intro-import" title="从 Bili Music 备份恢复" @click="emit('import')"><Icon name="import" />导入已有数据</DsButton>
        <DsButton variant="primary" @click="emit('close')">开始使用<Icon name="enter" /></DsButton>
      </template>
      <DsButton v-else variant="primary" @click="emit('close')">知道了</DsButton>
    </footer>
  </DsDialog>
</template>
