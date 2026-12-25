<script setup lang="ts">
import DsSettingRow from "../../../shared/DsSettingRow.vue";
import DsButton from "../../../shared/DsButton.vue";
import type { SettingsControl, SettingsControls } from "../settings-controls.ts";
import { SHORTCUT_TITLES } from "../settings-state.ts";
import type { SettingsCallbacks } from "../root-settings.ts";

const props = defineProps<{
  model: SettingsControls;
  callbacks: SettingsCallbacks;
}>();

const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const vSync = {};
const shortcutItems = [
  { key: "previous", description: "切回上一首播放的歌曲" },
  { key: "playPause", description: "切换当前音频播放状态" },
  { key: "next", description: "切到下一首播放的歌曲" },
  { key: "volumeUp", description: "每次提高 5% 播放音量" },
  { key: "volumeDown", description: "每次降低 5% 播放音量" },
] as const;
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group">
      <h3 class="settings-group-title ds-label">全局快捷键</h3>
      <div class="settings-card">
        <DsSettingRow v-sync v-for="item in shortcutItems" :key="item.key" :title="SHORTCUT_TITLES[item.key]" :description="item.description">
          <div class="shortcut-binding-actions">
            <DsButton v-sync size="sm" :data-shortcut-action="item.key" :recording="field('shortcut:' + item.key).selected" @click="callbacks.shortcut(item.key)">{{ field('shortcut:' + item.key).text ?? '未设置' }}</DsButton>
            <DsButton variant="quiet" size="sm" :data-shortcut-clear="item.key" @click="callbacks.clearShortcut(item.key)">清除</DsButton>
          </div>
        </DsSettingRow>
        <small class="setting-note">系统级快捷键在软件处于后台时也会生效，支持 Windows 与 macOS。点一下按键再按组合键，按 Esc 取消。同一个组合键只能用在一个操作上。</small>
      </div>
    </section>
  </div>
</template>
