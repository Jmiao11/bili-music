<script setup lang="ts">
import DsSelect from "../../../shared/DsSelect.vue";
import DsTextField from "../../../shared/DsTextField.vue";
import DsButton from "../../../shared/DsButton.vue";
import { computed } from "vue";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { SettingsControl, SettingsControls } from "../settings-controls.ts";
import { AI_FORMATS, AI_PROVIDERS, aiEndpoint, aiProvider, type SettingsSnapshot } from "../settings-state.ts";
import type { SettingsCallbacks } from "../root-settings.ts";

const props = defineProps<{
  state: SettingsSnapshot;
  model: SettingsControls;
  callbacks: SettingsCallbacks;
  draftBindings: typeof draftBindings;
  surfaceVisible: boolean;
}>();

const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const provider = computed(() => aiProvider(props.state.ai));
const formats = computed(() => {
  const selected = provider.value;
  return selected.value === "other" ? AI_FORMATS : AI_FORMATS.filter(format => selected.urls[format.value]);
});
const endpoint = computed(() => aiEndpoint(props.state.ai));

function bindKeyInput(input: HTMLInputElement | null): void {
  props.draftBindings.key(input ? { read: () => input.value, write: value => { input.value = value; } } : null);
}
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group ai-settings">
      <h3 class="settings-group-title ds-label">接口配置</h3>
      <div class="settings-card ai-settings">
        <div class="ds-settings-fields">
          <label class="ds-field" for="ai-provider-select">
            <span class="ds-label">服务商</span>
            <DsSelect id="ai-provider-select" :value="provider.value" :options="AI_PROVIDERS" @change="callbacks.aiProvider" />
          </label>
          <DsTextField id="ai-model-input" label="模型" type="text" autocomplete="off" placeholder="填写服务商提供的模型名" :field="field('aiModelInput')" />
          <DsTextField id="ai-api-key-input" label="API Key" type="password" autocomplete="new-password" :placeholder="state.ai.hasKey ? '留空则不修改' : '粘贴服务商提供的 API Key'" :wide="true" :input-ref="bindKeyInput" />
        </div>
        <div class="ds-settings-fields ai-endpoint-fields">
          <label class="ds-field" for="ai-api-format-select">
            <span class="ds-label">接口规范</span>
            <DsSelect id="ai-api-format-select" :value="state.ai.apiFormat" :options="formats" @change="callbacks.aiFormat" />
          </label>
          <DsTextField id="ai-base-url-input" label="接口地址" type="url" autocomplete="off" :placeholder="field('aiBaseUrlInput').placeholder ?? 'https://api.openai.com/v1'" :field="field('aiBaseUrlInput')" :on-input="callbacks.aiBaseUrl" :aria-describedby="endpoint ? 'ai-endpoint' : undefined" />
        </div>
        <small v-if="endpoint" id="ai-endpoint" class="setting-note">实际请求：<span>{{ endpoint }}</span></small>
        <div class="settings-card-footer">
          <DsButton v-if="state.ai.hasKey" id="delete-ai-key-button" variant="quiet-danger" size="sm" :disabled="state.ai.request !== 'idle'" @click="callbacks.deleteAiKey()">删除 API Key</DsButton>
          <div class="settings-card-footer-end">
            <DsButton id="test-ai-connection-button" variant="quiet" size="sm" :disabled="field('testAiConnectionButton').disabled ?? false" @click="callbacks.testAi()">测试连接</DsButton>
            <DsButton id="save-ai-config-button" variant="solid" :disabled="field('saveAiConfigButton').disabled ?? false" @click="callbacks.saveAi()">保存 AI 配置</DsButton>
          </div>
        </div>
        <small id="ai-config-status" class="settings-card-status ds-caption">{{ field('aiConfigStatus').text ?? "尚未读取 AI 配置" }}</small>
      </div>
    </section>
  </div>
</template>
