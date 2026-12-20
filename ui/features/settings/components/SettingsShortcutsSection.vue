<script setup lang="ts">
import DsSettingRow from "../../../shared/DsSettingRow.vue";
import DsButton from "../../../shared/DsButton.vue";
import type { SettingsControl, SettingsControls } from "../settings-controls.ts";
import type { SettingsCallbacks } from "../root-settings.ts";

const props = defineProps<{
  model: SettingsControls;
  callbacks: SettingsCallbacks;
}>();

const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const vSync = {};
const shortcutItems = [
  { key: "previous", title: "上一曲", description: "切回上一首播放的歌曲" },
  { key: "playPause", title: "播放/暂停", description: "切换当前音频播放状态" },
  { key: "next", title: "下一曲", description: "切到下一首播放的歌曲" },
  { key: "volumeUp", title: "音量增加", description: "每次提高 5% 播放音量" },
  { key: "volumeDown", title: "音量降低", description: "每次降低 5% 播放音量" },
] as const;
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group">
      <h3 class="settings-group-title ds-label">全局快捷键</h3>
      <div class="ds-settings-card settings-card">
        <DsSettingRow v-sync v-for="item in shortcutItems" :key="item.key" :title="item.title" :description="item.description">
          <div class="shortcut-binding-actions">
            <DsButton v-sync size="sm" :data-shortcut-action="item.key" :recording="field('shortcut:' + item.key).selected" @click="callbacks.shortcut(item.key)">{{ field('shortcut:' + item.key).text ?? '未设置' }}</DsButton>
            <DsButton variant="quiet" size="sm" :data-shortcut-clear="item.key" @click="callbacks.clearShortcut(item.key)">清除</DsButton>
          </div>
        </DsSettingRow>
        <small class="setting-note">系统级快捷键在软件处于后台时也会生效，支持 Windows 与 macOS。点击按键后直接按下组合键，按 Esc 取消录制。</small>
      </div>
    </section>
  </div>
</template>
