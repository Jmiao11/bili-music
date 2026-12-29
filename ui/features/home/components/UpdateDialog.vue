<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import DsButton from "../../../shared/DsButton.vue";
import DsDialog from "../../../shared/DsDialog.vue";
import { trapFocus } from "../../../shared/focus-trap.ts";
import type { PageCallbacks } from "../../../app/root-controls.ts";
import type { UpdateInstall } from "../update-install.ts";

const props = defineProps<{ version: string; model: Readonly<UpdateInstall>; onStep: PageCallbacks["updateStep"] }>();
const opener = document.activeElement, mask = ref<HTMLDivElement | null>(null);
/** 每一步的按钮都会换，焦点跟到新的主按钮；队列没保存时先停在「取消」。 */
const focusStep = () => mask.value?.querySelector<HTMLElement>(props.model.phase === "unsaved" ? "#update-cancel-button" : "footer button:last-of-type:not(:disabled)")?.focus();
onMounted(focusStep);
watch(() => props.model.phase, focusStep, { flush: "post" });
onUnmounted(() => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); });

const megabytes = (bytes: number) => (bytes / 1048576).toFixed(1);
const percent = () => props.model.total ? Math.min(100, Math.floor(props.model.received / props.model.total * 100)) : null;
const titles = { blocked: "暂时不能直接更新", confirm: "发现新版本", downloading: "正在下载", ready: "可以安装了", unsaved: "播放队列还没保存", installing: "正在安装", failed: "更新没有完成" };
</script>
<template>
  <DsDialog id="update-dialog" open :hidden="false" title-id="update-dialog-title" :title="model.phase === 'unsaved' || model.phase === 'blocked' ? titles[model.phase] : `${titles[model.phase]} v${version}`" described-by="update-dialog-text"
    panel-class="settings-panel panel interaction-panel" :mask-ref="node => mask = node" :on-close="() => onStep('close')"
    @keydown.esc.stop.prevent="onStep('close')" @keydown.tab="trapFocus($event, mask!)">
    <div class="interaction-form ds-body">
      <template v-if="model.phase === 'confirm'">
        <p id="update-dialog-text"><span v-if="model.total">安装包 {{ megabytes(model.total) }} MB。</span>下载时照常播放，下载好以后由你决定什么时候安装。</p>
        <DsButton id="update-notes-button" variant="quiet" @click="onStep('notes')">查看更新内容</DsButton>
        <p v-if="model.error" role="alert">{{ model.error }}</p>
      </template>
      <template v-else-if="model.phase === 'downloading'">
        <div class="update-progress" role="progressbar" aria-label="下载进度" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="percent() ?? undefined">
          <span :style="{ transform: `scaleX(${(percent() ?? 0) / 100})` }"></span>
        </div>
        <p id="update-dialog-text" class="update-size">{{ megabytes(model.received) }}{{ model.total ? ` / ${megabytes(model.total)}` : "" }} MB</p>
      </template>
      <p v-else-if="model.phase === 'ready'" id="update-dialog-text">安装时会先保存播放队列，再尝试云同步，然后关闭并打开新版。没同步完也没关系，资料都在本机，重新打开后会继续同步。</p>
      <p v-else-if="model.phase === 'unsaved'" id="update-dialog-text" role="alert">现在安装，重新打开后可能回到上次保存的队列。收藏、歌单和听歌记录不受影响。</p>
      <p v-else-if="model.phase === 'installing'" id="update-dialog-text" role="status">正在准备安装，随后自动关闭并打开新版。</p>
      <p v-else id="update-dialog-text" role="alert">{{ model.error }}</p>
      <footer class="library-modal-actions">
        <template v-if="model.phase === 'confirm'">
          <DsButton variant="quiet" @click="onStep('page')">打开下载页</DsButton>
          <DsButton id="update-download-button" variant="solid" @click="onStep('download')">下载更新</DsButton>
        </template>
        <template v-else-if="model.phase === 'blocked'">
          <DsButton variant="quiet" @click="onStep('close')">知道了</DsButton>
          <DsButton id="update-page-button" variant="solid" @click="onStep('page')">打开下载页</DsButton>
        </template>
        <DsButton v-else-if="model.phase === 'downloading'" id="update-cancel-button" @click="onStep('close')">取消</DsButton>
        <template v-else-if="model.phase === 'failed'">
          <DsButton id="update-page-button" variant="quiet" @click="onStep('page')">打开下载页</DsButton>
          <DsButton id="update-retry-button" variant="solid" @click="onStep(model.retry)">重试</DsButton>
        </template>
        <template v-else-if="model.phase === 'unsaved'">
          <DsButton id="update-cancel-button" @click="onStep('close')">取消</DsButton>
          <DsButton id="update-force-button" variant="solid" @click="onStep('force')">仍要安装</DsButton>
        </template>
        <template v-else>
          <DsButton variant="quiet" :disabled="model.phase === 'installing'" @click="onStep('close')">以后再说</DsButton>
          <DsButton id="update-install-button" variant="solid" :disabled="model.saving || model.phase === 'installing'" @click="onStep('install')">{{ model.saving ? '正在保存…' : model.phase === 'installing' ? '正在安装…' : '安装并重新打开' }}</DsButton>
        </template>
      </footer>
    </div>
  </DsDialog>
</template>
