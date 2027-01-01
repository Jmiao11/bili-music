<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import DsButton from "../../../shared/DsButton.vue";
import DsDialog from "../../../shared/DsDialog.vue";
import { isAndroid } from "../../../platform/viewport.ts";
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
const android = isAndroid();
const titles = { permission: "需要安装权限", system: "已打开系统安装界面", blocked: "暂时不能直接更新", confirm: "发现新版本", downloading: "正在下载", ready: "可以安装了", unsaved: "播放队列还没保存", installing: "正在安装", failed: "更新没有完成" };
</script>
<template>
  <DsDialog id="update-dialog" open :hidden="false" title-id="update-dialog-title" :title="model.phase === 'unsaved' || model.phase === 'blocked' ? titles[model.phase] : `${titles[model.phase]} v${version}`" :described-by="model.phase === 'confirm' ? 'update-dialog-text update-network-hint' : 'update-dialog-text'"
    panel-class="settings-panel panel interaction-panel" :mask-ref="node => mask = node" :on-close="() => onStep('close')" :on-scrim="() => {}"
    @keydown.esc.stop.prevent="onStep('close')" @keydown.tab="trapFocus($event, mask!)">
    <div class="interaction-form ds-body">
      <template v-if="model.phase === 'confirm'">
        <p id="update-dialog-text"><strong v-if="model.metered === true">当前使用移动网络。</strong><strong v-else-if="model.metered === 'unknown'">无法确认网络类型，下载可能使用流量。</strong><span v-if="model.total">安装包 {{ megabytes(model.total) }} MB。</span>下载时照常播放，下载好以后由你决定什么时候安装。</p>
        <p id="update-network-hint" class="ds-caption">安装包从 GitHub 下载。如果下载慢或失败，可以换个网络，或打开代理后重试。</p>
        <p v-if="model.error" role="alert">{{ model.error }}</p>
      </template>
      <template v-else-if="model.phase === 'downloading'">
        <div class="update-progress" role="progressbar" aria-label="下载进度" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="percent() ?? undefined">
          <span :style="{ transform: `scaleX(${(percent() ?? 0) / 100})` }"></span>
        </div>
        <p id="update-dialog-text" class="update-size">{{ megabytes(model.received) }}{{ model.total ? ` / ${megabytes(model.total)}` : "" }} MB</p>
      </template>
      <p v-else-if="model.phase === 'permission'" id="update-dialog-text" role="status">{{ model.error || "请在系统设置里允许 Bili Music 安装应用。授权后返回这里，会接着打开系统安装界面。" }}</p>
      <p v-else-if="model.phase === 'system'" id="update-dialog-text">请在系统安装界面确认。取消后安装包会保留，可以稍后再装。</p>
      <p v-else-if="android && model.phase === 'ready'" id="update-dialog-text">安装包已验证。点「安装更新」后，请在系统安装界面确认。安装会中断播放，重新打开后可以继续原来的队列。</p>
      <p v-else-if="model.phase === 'ready'" id="update-dialog-text">安装前会检查播放队列是否已保存，尝试云同步，最后再保存一次队列并重新打开新版。没同步完也没关系，资料都在本机，重新打开后会继续同步。</p>
      <p v-else-if="model.phase === 'unsaved'" id="update-dialog-text" role="alert">现在安装，重新打开后可能回到上次保存的队列。收藏、歌单和听歌记录不受影响。</p>
      <p v-else-if="model.phase === 'installing'" id="update-dialog-text" role="status">{{ android ? "正在检查安装包…" : "正在准备安装，随后自动关闭并打开新版。" }}</p>
      <p v-else id="update-dialog-text" role="alert">{{ model.error }}</p>
      <footer class="library-modal-actions">
        <template v-if="model.phase === 'confirm'">
          <DsButton id="update-notes-button" :disabled="model.metered === null" variant="quiet" @click="onStep('notes')">查看更新内容</DsButton>
          <DsButton id="update-download-button" :disabled="model.metered === null" variant="solid" @click="onStep('download')">下载更新</DsButton>
        </template>
        <template v-else-if="model.phase === 'blocked'">
          <DsButton variant="quiet" @click="onStep('close')">知道了</DsButton>
          <DsButton id="update-page-button" variant="solid" @click="onStep('page')">打开下载页</DsButton>
        </template>
        <DsButton v-else-if="model.phase === 'downloading'" id="update-cancel-button" @click="onStep('close')">取消</DsButton>
        <template v-else-if="model.phase === 'permission'">
          <DsButton id="update-page-button" variant="quiet" @click="onStep('page')">打开下载页</DsButton>
          <DsButton id="update-permission-button" variant="solid" :disabled="model.saving" @click="onStep('permission')">去设置</DsButton>
        </template>
        <DsButton v-else-if="model.phase === 'system'" @click="onStep('close')">知道了</DsButton>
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
          <DsButton id="update-install-button" variant="solid" :disabled="model.saving || model.phase === 'installing'" @click="onStep('install')">{{ model.saving ? '正在保存…' : model.phase === 'installing' ? '正在安装…' : android ? '安装更新' : '安装并重新打开' }}</DsButton>
        </template>
      </footer>
    </div>
  </DsDialog>
</template>
