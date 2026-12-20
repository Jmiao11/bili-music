<script setup lang="ts">
import DsSettingRow from "../../../shared/DsSettingRow.vue";
import DsButton from "../../../shared/DsButton.vue";
import type { SettingsSnapshot } from "../settings-state.ts";
import type { SettingsCallbacks } from "../root-settings.ts";

defineProps<{
  state: SettingsSnapshot;
  callbacks: SettingsCallbacks;
  purgeBusy: boolean;
}>();
const vSync = {};
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group">
      <h3 class="settings-group-title ds-label">备份与恢复</h3>
      <div class="ds-settings-card settings-card">
        <DsSettingRow v-sync title="数据备份" description="导出包含收藏、歌单、听歌记录、AI 配置与背景图，不包含 API Key；导入会覆盖当前数据。">
          <div class="settings-control-inline">
            <DsButton id="export-data-button" :disabled="state.controls.dataBusy.backupExport" @click="callbacks.exportData()">导出数据</DsButton>
            <DsButton id="import-data-button" variant="secondary" :disabled="state.controls.dataBusy.backupImport" @click="callbacks.importData()">导入数据</DsButton>
          </div>
        </DsSettingRow>
      </div>
    </section>

    <section class="settings-group">
      <h3 class="settings-group-title ds-label">本地清理</h3>
      <div class="ds-settings-card settings-card">
        <DsSettingRow v-sync title="搜索历史" description="仅删除本地搜索记录，不影响收藏、歌单或当前播放队列。">
          <DsButton id="clear-search-history-button" variant="quiet-danger" size="sm" :disabled="state.controls.dataBusy.history" @click="callbacks.clearHistory()">清空搜索历史</DsButton>
        </DsSettingRow>
        <DsSettingRow v-sync title="失效曲目" description="从收藏和所有歌单中移除已失效的歌曲。">
          <DsButton id="purge-unavailable-tracks-button" variant="quiet-danger" size="sm" :disabled="purgeBusy" @click="callbacks.purge()">清理失效曲目</DsButton>
        </DsSettingRow>
      </div>
    </section>
  </div>
</template>
