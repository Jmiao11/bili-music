<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import DsButton from "../../../shared/DsButton.vue";
import DsDialog from "../../../shared/DsDialog.vue";
import { trapFocus } from "../../../shared/focus-trap.ts";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import type { UpdateInstall } from "../update-install.ts";

const props = defineProps<{ version: string; model: Readonly<UpdateInstall>; onStep: PageCallbacks["updateStep"] }>();
const opener = document.activeElement, mask = ref<HTMLDivElement | null>(null);
/** 每一步的按钮都会换，焦点跟到新的主按钮。 */
const focusStep = () => mask.value?.querySelector<HTMLElement>("footer button:last-of-type:not(:disabled)")?.focus();
onMounted(focusStep);
watch(() => props.model.phase, focusStep, { flush: "post" });
onUnmounted(() => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); });

const megabytes = (bytes: number) => (bytes / 1048576).toFixed(1);
const percent = () => props.model.total ? Math.min(100, Math.floor(props.model.received / props.model.total * 100)) : null;
const titles = { confirm: "发现新版本", downloading: "正在下载", ready: "可以安装了", installing: "正在安装", failed: "更新没有完成" };
</script>
<template>
  <DsDialog id="update-dialog" open :hidden="false" title-id="update-dialog-title" :title="`${titles[model.phase]} v${version}`" described-by="update-dialog-text"
    panel-class="settings-panel panel interaction-panel" :mask-ref="node => mask = node" :on-close="() => onStep('close')"
    @keydown.esc.stop.prevent="onStep('close')" @keydown.tab="trapFocus($event, mask!)">
    <div class="interaction-form ds-body">
      <p v-if="model.phase === 'confirm'" id="update-dialog-text">先下载，不影响播放。下载好以后由你决定什么时候安装。</p>
      <template v-else-if="model.phase === 'downloading'">
        <div class="update-progress" role="progressbar" aria-label="下载进度" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="percent() ?? undefined">
          <span :style="{ transform: `scaleX(${(percent() ?? 0) / 100})` }"></span>
        </div>
        <p id="update-dialog-text" class="update-size">{{ megabytes(model.received) }}{{ model.total ? ` / ${megabytes(model.total)}` : "" }} MB</p>
      </template>
      <p v-else-if="model.phase === 'ready'" id="update-dialog-text">安装时会关闭 Bili Music，播放队列会先保存，云同步也会先完成，装好后自动打开新版。</p>
      <p v-else-if="model.phase === 'installing'" id="update-dialog-text" role="status">正在保存播放队列并完成同步，随后自动关闭。</p>
      <p v-else id="update-dialog-text" role="alert">{{ model.error }}</p>
      <footer class="library-modal-actions">
        <template v-if="model.phase === 'confirm'">
          <DsButton variant="quiet" @click="onStep('page')">打开下载页</DsButton>
          <DsButton id="update-download-button" variant="solid" @click="onStep('download')">下载更新</DsButton>
        </template>
        <DsButton v-else-if="model.phase === 'downloading'" id="update-cancel-button" @click="onStep('close')">取消</DsButton>
        <template v-else-if="model.phase === 'failed'">
          <DsButton id="update-page-button" variant="quiet" @click="onStep('page')">打开下载页</DsButton>
          <DsButton id="update-retry-button" variant="solid" @click="onStep('download')">重试</DsButton>
        </template>
        <template v-else>
          <DsButton variant="quiet" :disabled="model.phase === 'installing'" @click="onStep('close')">以后再说</DsButton>
          <DsButton id="update-install-button" variant="solid" :disabled="model.phase === 'installing'" @click="onStep('install')">{{ model.phase === 'installing' ? '正在安装…' : '安装并重新打开' }}</DsButton>
        </template>
      </footer>
    </div>
  </DsDialog>
</template>
