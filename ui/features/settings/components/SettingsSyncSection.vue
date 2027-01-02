<script setup lang="ts">
import DsTextField from "../../../shared/DsTextField.vue";
import DsSelect from "../../../shared/DsSelect.vue";
import DsSwitch from "../../../shared/DsSwitch.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsSettingRow from "../../../shared/DsSettingRow.vue";
import { isAndroid } from "../../../platform/viewport.ts";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { SettingsControl, SettingsControls } from "../settings-controls.ts";
import type { SettingsSnapshot } from "../settings-state.ts";
import type { SettingsCallbacks } from "../root-settings.ts";

const props = defineProps<{
  state: SettingsSnapshot;
  model: SettingsControls;
  callbacks: SettingsCallbacks;
  draftBindings: typeof draftBindings;
  surfaceVisible: boolean;
}>();

const android = isAndroid();
const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const vSync = {};
const syncIntervalOptions = [
  { value: "5", label: "5 分钟" },
  { value: "10", label: "10 分钟" },
  { value: "30", label: "30 分钟" },
];

function changeSyncAuto(checked: boolean): void {
  props.callbacks.syncAutoSettings(checked, props.state.sync.checkIntervalMinutes);
}
function changeSyncInterval(value: string): void {
  const minutes = Number(value);
  if (minutes === 5 || minutes === 10 || minutes === 30) props.callbacks.syncAutoSettings(props.state.sync.autoSync, minutes);
}
function bindSyncPasswordInput(input: HTMLInputElement | null): void {
  props.draftBindings.syncPassword(input ? { read: () => input.value, write: value => { input.value = value; } } : null);
}
function onSyncActionClick(event: Event): void {
  const button = (event.target as Element | null)?.closest?.("button[data-sync-action]") as HTMLButtonElement | null;
  const action = button?.dataset.syncAction;
  if (!action || button?.disabled) return;
  if (action === "save") props.callbacks.saveSync();
  else if (action === "test") props.callbacks.testSync();
  else if (action === "sync") props.callbacks.syncNow();
  else if (action === "clear") props.callbacks.clearSync();
}
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group">
      <h3 class="settings-group-title ds-label">WebDAV 服务器</h3>
      <div class="settings-card sync-settings">
        <div class="ds-settings-fields">
          <DsTextField id="sync-url-input" :disabled="state.sync.request === 'saving'" label="WebDAV 地址" type="url" autocomplete="off" :spellcheck="false" placeholder="https://你的 WebDAV 地址" :wide="true" :field="field('syncUrlInput')" />
          <DsTextField id="sync-remote-dir-input" :disabled="state.sync.request === 'saving'" label="远端目录" type="text" autocomplete="off" :spellcheck="false" placeholder="bili-music-sync" :field="field('syncRemoteDirInput')" />
          <DsTextField id="sync-username-input" :disabled="state.sync.request === 'saving'" label="用户名" type="text" autocomplete="off" :spellcheck="false" placeholder="WebDAV 用户名" :field="field('syncUsernameInput')" />
          <DsTextField id="sync-password-input" :disabled="state.sync.request === 'saving'" label="应用密码" type="password" autocomplete="new-password" :placeholder="state.sync.hasPassword ? '已保存（留空沿用，改地址或用户名需重填）' : '应用密码或 WebDAV 密码'" :wide="true" :input-ref="bindSyncPasswordInput" />
        </div>
        <small class="setting-note">支持任意 WebDAV 服务，例如坚果云、Nextcloud、群晖 NAS。</small>
        <details class="sync-service-examples">
          <summary>常见服务的地址格式</summary>
          <ul>
            <li>坚果云 <code>https://dav.jianguoyun.com/dav</code></li>
            <li>Nextcloud <code>https://你的域名/remote.php/dav/files/用户名</code></li>
            <li>群晖 <code>https://NAS地址:5006</code>（需在 WebDAV Server 套件中开启 HTTPS）</li>
          </ul>
        </details>
        <div class="settings-card-footer setting-actions" :onClick="(surfaceVisible ?? state.session.panelOpen) ? onSyncActionClick : undefined">
          <DsButton id="clear-sync-credentials-button" data-sync-action="clear" variant="quiet-danger" size="sm" :disabled="state.sync.request !== 'idle'">清除凭据</DsButton>
          <div class="settings-card-footer-end">
            <DsButton id="test-sync-connection-button" data-sync-action="test" variant="quiet" size="sm" :disabled="state.sync.request !== 'idle'">测试连接</DsButton>
            <DsButton id="sync-now-button" data-sync-action="sync" variant="secondary" :disabled="state.sync.request !== 'idle' || state.sync.status === 'syncing' || !state.sync.configured">立即同步</DsButton>
            <DsButton id="save-sync-config-button" data-sync-action="save" variant="solid" :disabled="state.sync.request !== 'idle'">保存</DsButton>
          </div>
        </div>
        <small id="sync-config-status" class="settings-card-status ds-caption" role="status" aria-live="polite">{{ field('syncConfigStatus').text ?? "尚未配置云同步" }}</small>
      </div>
    </section>

    <section class="settings-group">
      <h3 class="settings-group-title ds-label">自动同步</h3>
      <div class="settings-card">
        <DsSettingRow v-sync title="自动同步" label-for="sync-auto-enabled" title-id="sync-auto-label" :description="android ? '打开应用和资料变更后自动同步。' : '后台定时检查远端变更并自动合并本地修改。'">
          <DsSwitch id="sync-auto-enabled" aria-labelledby="sync-auto-label" :checked="state.sync.autoSync" :disabled="state.sync.request !== 'idle'" :onChange="(surfaceVisible ?? state.session.panelOpen) ? changeSyncAuto : undefined" />
        </DsSettingRow>
        <DsSettingRow v-if="!android" v-sync title="检查间隔" label-for="sync-check-interval" description="自动检测云端更新的频率。" :hidden="!state.sync.autoSync">
          <DsSelect id="sync-check-interval" :value="String(state.sync.checkIntervalMinutes)" :options="syncIntervalOptions" :disabled="!state.sync.autoSync || state.sync.request !== 'idle'" :onChange="(surfaceVisible ?? state.session.panelOpen) ? changeSyncInterval : undefined" />
        </DsSettingRow>
      </div>
    </section>
  </div>
</template>
