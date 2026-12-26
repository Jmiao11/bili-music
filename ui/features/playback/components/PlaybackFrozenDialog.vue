<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import DsButton from "../../../shared/DsButton.vue";
import DsDialog from "../../../shared/DsDialog.vue";
import { trapFocus } from "../../../shared/focus-trap.ts";

/** 安卓：系统在后台暂停过播放，回到界面时说明一次。 */
defineProps<{ onClose: () => void; onSettings: () => void }>();
const opener = document.activeElement, mask = ref<HTMLDivElement | null>(null);
onMounted(() => mask.value?.querySelector("button")?.focus());
onUnmounted(() => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); });
</script>
<template>
  <DsDialog id="frozen-dialog" open :hidden="false" title-id="frozen-title" title="播放被系统暂停过" described-by="frozen-text"
    panel-class="settings-panel panel interaction-panel" :mask-ref="node => mask = node" :on-close="onClose"
    @keydown.esc.stop.prevent="onClose" @keydown.tab="trapFocus($event, mask!)" @click.self="onClose">
    <div class="interaction-form ds-body">
      <p id="frozen-text">息屏或切到后台后，系统为了省电暂停了 Bili Music。在系统设置里允许它后台活动，就能一直放下去。华为手机和平板在「应用启动管理」里，关掉自动管理，再打开「允许后台活动」。</p>
      <footer class="library-modal-actions">
        <DsButton variant="quiet" @click="onClose">知道了</DsButton>
        <DsButton variant="solid" @click="onSettings">去系统设置</DsButton>
      </footer>
    </div>
  </DsDialog>
</template>
