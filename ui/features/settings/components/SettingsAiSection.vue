<script setup lang="ts">
import DsSelect from "../../../shared/DsSelect.vue";
import DsTextField from "../../../shared/DsTextField.vue";
import DsButton from "../../../shared/DsButton.vue";
import FloatingBackdrop from "./FloatingBackdrop.vue";
import type { DynamicBackgroundPresentation } from "../dynamic-background.ts";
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
  background?: DynamicBackgroundPresentation;
  onGeometry?: (element: HTMLElement) => () => void;
}>();

const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const vSync = {};
const aiFormatOptions = [
  { value: "openai-chat-completions", label: "OpenAI Chat Completions" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
];

function bindKeyInput(input: HTMLInputElement | null): void {
  props.draftBindings.key(input ? { read: () => input.value, write: value => { input.value = value; } } : null);
}
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group ai-settings">
      <h3 class="settings-group-title ds-label">接口配置</h3>
      <div class="ds-settings-card settings-card ai-settings">
        <div class="ds-settings-fields">
          <label class="ds-field" for="ai-api-format-select">
            <span class="ds-label">接口规范</span>
            <DsSelect id="ai-api-format-select" :value="state.ai.apiFormat" :options="aiFormatOptions" @change="callbacks.aiFormat" />
          </label>
          <DsTextField id="ai-model-input" label="模型" type="text" autocomplete="off" placeholder="gpt-4o-mini" :field="field('aiModelInput')" />
          <DsTextField id="ai-api-key-input" label="API Key" type="password" autocomplete="new-password" placeholder="留空则保留已保存的 key" :wide="true" :input-ref="bindKeyInput" />
          <DsTextField v-sync id="ai-base-url-input" label="Base URL" type="url" autocomplete="off" :placeholder="field('aiBaseUrlInput').placeholder ?? 'https://api.openai.com/v1'" :wide="true" :field="field('aiBaseUrlInput')">
            <template #label-extra>
              <span
                class="ai-help-trigger"
                tabindex="0"
                role="button"
                aria-label="Base URL 填写说明"
                aria-describedby="ai-help-bubble">?<span
                  id="ai-help-bubble"
                  class="ai-help-bubble"
                  role="tooltip" :style="background?.surfaces?.help"><FloatingBackdrop v-if="(surfaceVisible ?? state.session.panelOpen) && background && (state.theme === 'image' || state.theme === 'dynamic')" :model="background" :on-geometry="onGeometry" /><strong>规则</strong>
                  <ul>
                    <li>请填到服务商要求的版本段，例如 https://api.openai.com/v1</li>
                    <li>只追加所选规范的端点，不自动补 /v1</li>
                    <li>缺少协议头时补 https://，末尾的 / 会去掉</li>
                  </ul>
                  <strong>示例</strong>
                  <ul>
                    <li>OpenAI：https://api.openai.com/v1</li>
                    <li>智谱：open.bigmodel.cn/api/v1</li>
                    <li>智谱 Anthropic：open.bigmodel.cn/api/anthropic/v1</li>
                    <li>百炼：dashscope.aliyuncs.com/compatible-mode/v1</li>
                  </ul></span></span>
            </template>
          </DsTextField>
        </div>
        <small class="setting-note">鼠标悬浮或聚焦 Base URL 旁的“?”可查看填写说明。</small>
        <div class="settings-card-footer">
          <DsButton v-if="state.ai.hasKey" id="delete-ai-key-button" variant="quiet-danger" size="sm" :disabled="state.ai.request !== 'idle'" @click="callbacks.deleteAiKey()">删除 API Key</DsButton>
          <div class="settings-card-footer-end">
            <DsButton id="test-ai-connection-button" variant="quiet" size="sm" :disabled="field('testAiConnectionButton').disabled ?? false" @click="callbacks.testAi()">测试连接</DsButton>
            <DsButton id="save-ai-config-button" variant="primary" :disabled="field('saveAiConfigButton').disabled ?? false" @click="callbacks.saveAi()">保存 AI 配置</DsButton>
          </div>
        </div>
        <small id="ai-config-status" class="settings-card-status ds-caption">{{ field('aiConfigStatus').text ?? "尚未读取 AI 配置" }}</small>
      </div>
    </section>
  </div>
</template>
