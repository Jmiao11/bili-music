<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import DsDialog from "../../../shared/DsDialog.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import DsButton from "../../../shared/DsButton.vue";
import Icon from "../../../app/components/Icon.vue";
import BrandMark from "../../../app/components/BrandMark.vue";
import ReleaseRecord from "./ReleaseRecord.vue";
import { trapFocus } from "../../../shared/focus-trap.ts";
import { APP_NAME, APP_VERSION } from "../../../shared/app-info.ts";
import { introPlatform, releases, tips } from "../highlights.ts";
import light from "../../../../design/banner-light.svg?raw";
import dark from "../../../../design/banner-dark.svg?raw";
const platform = introPlatform();
const { theme, imageScheme } = document.documentElement.dataset;
const banner = theme === "light" || theme === "dynamic" || theme === "image" && imageScheme === "light" ? light : dark;

const props = defineProps<{ welcome: boolean; from: string | null; page: 1 | 2 }>();
const nextPage = computed(() => props.page === 1 && Boolean(releases[APP_VERSION]?.plan));
const emit = defineEmits<{ page: [value: 1 | 2]; close: []; import: []; notes: []; feedback: [] }>();
const vSync = {};
const opener = document.activeElement, mask = ref<HTMLDivElement | null>(null);
onMounted(() => mask.value?.querySelector<HTMLElement>(".ds-btn--primary")?.focus({ preventScroll: true }));
onUnmounted(() => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); });
</script>
<template>
  <DsDialog v-sync :revision="page" id="intro" open :hidden="false" title-id="intro-title" :show-header="false"
    :mask-ref="node => mask = node" mask-class="settings-mask is-confirmation" :panel-class="welcome ? 'settings-panel intro-panel' : 'settings-panel intro-panel release-panel'"
    @click.self="emit('close')" @keydown.esc.stop.prevent="page === 2 ? emit('page', 1) : emit('close')" @keydown.tab="trapFocus($event, mask!)">
    <template #header>
      <header class="settings-header" :class="welcome ? 'intro-art' : 'release-head'">
        <template v-if="welcome">
          <!-- 仅内联随应用打包的品牌 SVG，隐藏横幅自带的两行标语。 -->
          <div class="intro-banner" aria-hidden="true" v-html="banner" />
          <BrandMark class="intro-small-art" />
          <h2 id="intro-title">欢迎使用<span class="sr-only">{{ APP_NAME }}</span></h2>
          <p class="ds-body-strong">把 B 站的视频当歌听</p>
        </template>
        <h2 v-else id="intro-title" class="sr-only">{{ APP_NAME }} v{{ APP_VERSION }} {{ page === 1 ? "更新亮点" : "不足与计划" }}</h2>
        <DsIconButton icon="close" label="关闭" @click="emit('close')" />
      </header>
    </template>
    <ul v-if="welcome" class="intro-tips">
      <li v-for="tip in tips" :key="tip.icon">
        <Icon :name="tip.icon" size="xl" /><span class="ds-body-strong">{{ tip.detail }}</span>
      </li>
    </ul>
    <ReleaseRecord v-else :from="from" :platform="platform" :page="page" />
    <footer class="intro-actions" :class="{ 'intro-start': welcome }">
      <template v-if="welcome">
        <DsButton title="从 Bili Music 备份恢复" @click="emit('import')"><Icon name="import" />导入已有数据</DsButton>
        <DsButton variant="primary" @click="emit('close')">开始使用<Icon name="enter" /></DsButton>
      </template>
      <template v-else>
        <DsButton v-if="page === 2" id="intro-previous" variant="quiet" @click="emit('page', 1)"><Icon name="back" />上一页</DsButton>
        <DsButton v-else variant="quiet" @click="emit('notes')">完整更新日志<Icon name="openExternal" size="sm" /></DsButton>
        <DsButton variant="quiet" @click="emit('feedback')">问题反馈<Icon name="openExternal" size="sm" /></DsButton>
        <DsButton v-sync id="intro-page" variant="primary" :title="nextPage ? '不足与计划' : undefined" @click="nextPage ? emit('page', 2) : emit('close')">{{ nextPage ? "下一页" : "知道了" }}</DsButton>
      </template>
    </footer>
  </DsDialog>
</template>
