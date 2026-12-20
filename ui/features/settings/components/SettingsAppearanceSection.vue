<script setup lang="ts">
import type { ObjectDirective } from "vue";
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsSettingRow from "../../../shared/DsSettingRow.vue";
import DsSlider from "../../../shared/DsSlider.vue";
import { applySettingsField } from "../../../shared/field-directive.ts";
import type { SettingsControl, SettingsControls } from "../settings-controls.ts";
import { ACCENT_COLORS, type SettingsSnapshot } from "../settings-state.ts";
import type { SettingsCallbacks } from "../root-settings.ts";

const props = defineProps<{
  state: SettingsSnapshot;
  model: SettingsControls;
  callbacks: SettingsCallbacks;
}>();

const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const vSync = {};

const vField: ObjectDirective<HTMLInputElement, SettingsControl> = {
  mounted: (element, binding) => applySettingsField(element, binding.value),
  updated: (element, binding) => applySettingsField(element, binding.value, binding.oldValue ?? undefined),
};

const themeItems = [
  { id: "dark", label: "深色", caption: "静谧深灰" },
  { id: "light", label: "浅色", caption: "清爽明亮" },
  { id: "image", label: "背景图", caption: "自定义壁纸" },
  { id: "dynamic", label: "动态", caption: "封面色场" },
] as const;

function blurPercent(): number {
  return Math.min(100, Math.max(0, Number(field("glassBlurSlider").value ?? 40) / 0.8));
}

function dimPercent(): number {
  return Math.min(100, Math.max(0, Number(field("backgroundDimSlider").value ?? 90) / 0.95));
}
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group">
      <h3 class="settings-group-title ds-label">主题风格</h3>
      <div class="ds-settings-card settings-card">
        <div class="theme-cards" role="group" aria-label="主题" @keydown="callbacks.themeKey">
          <button
            v-for="item in themeItems"
            :key="item.id"
            type="button"
            class="theme-card"
            :class="{ 'is-selected': state.theme === item.id }"
            :data-theme-option="item.id"
            :aria-pressed="state.theme === item.id"
            @click="callbacks.theme(item.id)"
          >
            <span class="theme-preview" :class="`theme-preview--${item.id}`" aria-hidden="true">
              <span class="theme-preview-rail">
                <span></span>
                <span></span>
                <span></span>
              </span>
              <span class="theme-preview-stage">
                <span class="theme-preview-hero"></span>
                <span class="theme-preview-line"></span>
                <span class="theme-preview-line is-short"></span>
                <span class="theme-preview-player">
                  <span class="theme-preview-dot"></span>
                </span>
              </span>
            </span>
            <span class="theme-card-foot">
              <span class="theme-card-copy">
                <span class="theme-card-title ds-label">{{ item.label }}</span>
                <small class="theme-card-caption ds-micro">{{ item.caption }}</small>
              </span>
              <span class="theme-card-check" aria-hidden="true">
                <Icon v-if="state.theme === item.id" name="check" :size="12" />
              </span>
            </span>
          </button>
        </div>
      </div>
    </section>

    <section class="settings-group" :hidden="state.theme !== 'image'">
      <h3 class="settings-group-title ds-label">背景图与质感</h3>
      <div class="ds-settings-card settings-card">
        <div id="image-settings" class="image-only" :class="{ 'is-disabled': state.view.themeVersion > 0 && state.theme !== 'image' }">
          <DsSettingRow v-sync title="背景图片">
            <template #description>
              <span id="background-name" :title="field('backgroundName').title ?? undefined">{{ field('backgroundName').text ?? "使用默认背景" }}</span>
            </template>
            <div class="settings-control-inline">
              <DsButton id="choose-background-button" size="sm" :disabled="field('chooseBackgroundButton').disabled ?? false" @click="callbacks.chooseBackground()">选择本地图片</DsButton>
              <DsButton id="reset-background-button" variant="quiet" size="sm" @click="callbacks.resetBackground()">恢复默认</DsButton>
            </div>
          </DsSettingRow>
        </div>

        <div id="texture-settings" class="image-only settings-slider-group" :class="{ 'is-disabled': state.view.themeVersion > 0 && state.theme !== 'image' }">
          <DsSlider
            id="glass-blur-slider"
            output-id="glass-blur-value"
            label="毛玻璃模糊"
            description="背景图的虚化强度"
            :min="0"
            :max="80"
            :default-value="40"
            :value-text="field('glassBlurValue').text ?? '40px'"
            :percent="blurPercent()"
            :field="field('glassBlurSlider')"
            :on-input="value => callbacks.slider('blur', value)"
          />
          <DsSlider
            id="background-dim-slider"
            output-id="background-dim-value"
            label="背景遮罩"
            description="提高遮罩可增强文字对比度"
            :min="0"
            :max="95"
            :default-value="90"
            :value-text="field('backgroundDimValue').text ?? '90%'"
            :percent="dimPercent()"
            :field="field('backgroundDimSlider')"
            :on-input="value => callbacks.slider('dim', value)"
          />
        </div>
      </div>
    </section>

    <section id="accent-color-settings" class="settings-group">
      <h3 class="settings-group-title ds-label">强调色</h3>
      <div class="ds-settings-card settings-card">
        <DsSettingRow v-sync title="主题强调色" description="用于主按钮、当前播放高亮与键盘焦点轮廓" :vertical="true">
          <div class="ds-swatches settings-swatches" role="radiogroup" aria-label="主题色">
            <label v-for="(preset, color) in ACCENT_COLORS" :key="color" class="ds-swatch ds-micro">
              <input class="sr-only" type="radio" name="accent-color" :value="color" data-accent-color v-field="field('accent:' + color)" :checked="color === 'pink'" @change="callbacks.accent(color)" />
              <span class="ds-swatch-color" aria-hidden="true" :style="{ '--ds-swatch-color': preset.accent }">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m6.5 12.5 3.5 3.5 7.5-8" /></svg>
              </span>
              <span>{{ preset.label }}</span>
            </label>
          </div>
        </DsSettingRow>
      </div>
    </section>
  </div>
</template>
