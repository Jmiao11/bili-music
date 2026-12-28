<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import DsButton from "../../shared/DsButton.vue";
import DsDialog from "../../shared/DsDialog.vue";
import { trapFocus } from "../../shared/focus-trap.ts";
import type { SettingsCallbacks } from "../../features/settings/root-settings.ts";

/** 第一次关闭主窗口时问一次，选择会记住。 */
defineProps<{ onChoose: SettingsCallbacks["chooseClose"] }>();
const opener = document.activeElement, mask = ref<HTMLDivElement | null>(null);
onMounted(() => mask.value?.querySelector<HTMLButtonElement>("#close-to-tray-button")?.focus());
onUnmounted(() => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); });
</script>
<template>
  <DsDialog id="close-dialog" open :hidden="false" title-id="close-dialog-title" title="关闭窗口后继续播放吗？" described-by="close-dialog-text"
    panel-class="settings-panel panel interaction-panel" :mask-ref="node => mask = node" :on-close="() => onChoose(null)"
    @keydown.esc.stop.prevent="onChoose(null)" @keydown.tab="trapFocus($event, mask!)" @click.self="onChoose(null)">
    <div class="interaction-form ds-body">
      <p id="close-dialog-text">缩到托盘后音乐不停，点任务栏右侧的图标可以打开窗口。以后都按这次的选择来，可以在「设置 → 外观」里改。</p>
      <footer class="library-modal-actions">
        <DsButton id="close-exit-button" variant="quiet" @click="onChoose('exit')">退出</DsButton>
        <DsButton id="close-to-tray-button" variant="solid" @click="onChoose('tray')">缩到托盘</DsButton>
      </footer>
    </div>
  </DsDialog>
</template>
