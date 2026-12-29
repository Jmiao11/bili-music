<script setup lang="ts">
import { shallowRef } from "vue";
import { APP_LICENSE, APP_NAME, APP_TAGLINE, APP_VERSION, THIRD_PARTY_NOTICES } from "../../../shared/app-info.ts";
import { hasHighlights } from "../../home/highlights.ts";
import BrandMark from "../../../app/components/BrandMark.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsSettingRow from "../../../shared/DsSettingRow.vue";
import type { SettingsCallbacks } from "../root-settings.ts";
import type { HomeSnapshot } from "../../../store/app-state.ts";

const props = defineProps<{
  update: HomeSnapshot["update"];
  callbacks: SettingsCallbacks;
}>();

const licenseOpen = shallowRef(false);
const licenseDescription = APP_LICENSE.name + " · " + APP_LICENSE.copyright;
const vSync = {};

function updateDescription(): string {
  const update = props.update;
  if (update.checking) return "正在检查最新版本…";
  if (update.checkError) return update.checkError;
  if (update.version) return `发现新版本 v${update.version}${update.blocked ? "。" + update.blocked : ""}`;
  if (update.checked) return "当前已是最新版本";
  return `当前版本 v${APP_VERSION}`;
}
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group">
      <div class="settings-card settings-about-hero">
        <div class="settings-about-brand">
          <span class="settings-about-mark" aria-hidden="true">
            <BrandMark />
          </span>
          <strong class="settings-about-title ds-section">{{ APP_NAME }}</strong>
          <span class="settings-about-tagline ds-body">{{ APP_TAGLINE }}</span>
          <span id="about-app-version" class="settings-version-badge ds-caption">v{{ APP_VERSION }}</span>
        </div>
        <DsSettingRow v-sync title="检查更新" :description="updateDescription()">
          <div class="settings-control-inline">
            <DsButton v-sync v-if="update.version" id="about-download-update-button" variant="solid" size="sm" :disabled="update.opening || update.checking" @click="callbacks.openUpdateDownload()">{{ update.opening ? '正在打开…' : update.error ? '打开失败，点击重试' : update.installable || update.blocked ? '更新' : '前往下载' }}</DsButton>
            <DsButton v-sync id="about-check-update-button" variant="secondary" size="sm" :disabled="update.checking" @click="callbacks.checkUpdate()">{{ update.checking ? '检查中…' : '检查更新' }}</DsButton>
          </div>
        </DsSettingRow>
        <DsSettingRow title="使用介绍">
          <div class="settings-control-inline">
            <DsButton id="about-welcome" size="sm" @click="callbacks.showIntro('welcome')">欢迎页</DsButton>
            <DsButton v-if="hasHighlights(null)" id="about-news" size="sm" @click="callbacks.showIntro('news')">更新亮点</DsButton>
          </div>
        </DsSettingRow>
        <DsSettingRow title="诊断信息" description="导出版本、运行日志和搜索请求统计，用于排查问题。只保存到你选择的位置，不会上传。">
          <DsButton id="export-diagnostics-button" variant="secondary" size="sm" @click="callbacks.exportDiagnostics()">导出诊断信息</DsButton>
        </DsSettingRow>
      </div>
    </section>

    <section class="settings-group">
      <h3 class="settings-group-title ds-label">开源许可与第三方声明</h3>
      <div class="settings-card">
        <DsSettingRow v-sync title="开源许可" :description="licenseDescription">
          <DsButton v-sync variant="quiet" size="sm" :aria-expanded="licenseOpen" @click="licenseOpen = !licenseOpen">{{ licenseOpen ? '收起协议' : '查看协议' }}</DsButton>
          <template #below>
            <pre v-if="licenseOpen" class="settings-license-text ds-caption">{{ APP_LICENSE.text }}</pre>
          </template>
        </DsSettingRow>
        <DsSettingRow title="第三方开源组件" description="本应用基于以下开源项目构建。">
          <template #below>
            <ul class="settings-notices-list">
              <li v-for="item in THIRD_PARTY_NOTICES" :key="item.name" class="settings-notice-item">
                <div class="settings-notice-info">
                  <span class="settings-notice-name ds-body">{{ item.name }}</span>
                  <small class="settings-notice-usage ds-caption">{{ item.usage }}</small>
                </div>
                <span class="settings-notice-license ds-micro">{{ item.license }}</span>
              </li>
            </ul>
          </template>
        </DsSettingRow>
      </div>
    </section>
  </div>
</template>
