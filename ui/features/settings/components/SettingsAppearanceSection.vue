<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import { onBeforeUnmount, shallowRef, watch, type ObjectDirective } from "vue";
import { isMacOS, isTouch, isWindows } from "../../../platform/viewport.ts";
import DsButton from "../../../shared/DsButton.vue";
import DsSelect from "../../../shared/DsSelect.vue";
import DsSettingRow from "../../../shared/DsSettingRow.vue";
import DsSlider from "../../../shared/DsSlider.vue";
import { applySettingsField } from "../../../shared/field-directive.ts";
import type { SettingsControl, SettingsControls } from "../settings-controls.ts";
import { ACCENT_COLORS, type SettingsSnapshot } from "../settings-state.ts";
import type { SettingsCallbacks } from "../root-settings.ts";
import { settingsThemes } from "../settings-categories.ts";
import { previewImageSlider } from "../dynamic-background.ts";
import { trackSlider } from "../settings-adapter.ts";

const props = defineProps<{
  state: SettingsSnapshot;
  model: SettingsControls;
  callbacks: SettingsCallbacks;
  artwork?: string;
  surfaceVisible: boolean;
}>();

const touch = isTouch();
type Slider = "blur" | "dim";
const preview = shallowRef<{ kind: Slider; value: number; css: string }>();
let drag: { kind: Slider; value: string; events: ReturnType<typeof trackSlider> } | undefined;
let frame = 0;

function finishSlider() {
  if (!drag) return;
  const { kind, value, events } = drag;
  drag = undefined;
  events.stop();
  cancelAnimationFrame(frame);
  frame = 0;
  preview.value = undefined;
  props.callbacks.slider(kind, value);
}

function slide(kind: Slider, value: string, event: Event) {
  if (!props.surfaceVisible || props.state.theme !== "image") return props.callbacks.slider(kind, value);
  if (drag && drag.kind !== kind) finishSlider();
  drag ??= { kind, value, events: trackSlider(event.target!, finishSlider) };
  drag.value = value;
  drag.events.delay();
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    const next = Number(drag!.value);
    preview.value = { kind, value: next, css: previewImageSlider(kind, next) };
  });
}
watch(() => props.surfaceVisible, visible => { if (!visible) finishSlider(); });
onBeforeUnmount(finishSlider);
const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const vSync = {};
const mac = isMacOS();
const closeOptions = mac ? [
  { value: "tray", label: "继续在后台播放" },
  { value: "exit", label: "退出 Bili Music" },
] : [
  { value: "ask", label: "下次关闭时询问" },
  { value: "tray", label: "缩到托盘，继续播放" },
  { value: "exit", label: "退出 Bili Music" },
];

const vField: ObjectDirective<HTMLInputElement, SettingsControl> = {
  mounted: (element, binding) => applySettingsField(element, binding.value),
  updated: (element, binding) => applySettingsField(element, binding.value, binding.oldValue ?? undefined),
};
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group">
      <h3 class="settings-group-title ds-label">主题</h3>
      <div class="settings-card" :class="{ 'has-wallpaper': touch && state.background }">
        <div class="theme-cards" role="group" aria-label="主题" @keydown="callbacks.themeKey">
          <button
            v-for="item in settingsThemes"
            :key="item.id"
            type="button"
            class="theme-card"
            :class="{ 'is-selected': state.theme === item.id }"
            :data-theme-option="item.id"
            :aria-pressed="state.theme === item.id"
            @click="callbacks.theme(item.id)"
          >
            <span
              class="theme-preview"
              :class="`theme-preview--${item.id}`"
              :style="touch && item.id === 'dynamic' && artwork ? { backgroundImage: 'url(' + artwork + ')' } : undefined"
              aria-hidden="true"
            >
              <span class="theme-preview-rail"><i></i><i></i><i></i></span>
              <span class="theme-preview-stage"><i class="is-hero"></i><i></i><i></i><i></i><i class="is-player"></i></span>
            </span>
            <strong class="ds-body-strong">{{ item.label }}</strong>
            <small class="ds-caption">{{ item.caption }}</small>
          </button>
        </div>
      </div>
    </section>

    <section class="settings-group" :hidden="state.theme !== 'image'">
      <h3 class="settings-group-title ds-label">背景图</h3>
      <div class="settings-card">
        <div id="image-settings" class="image-only" :class="{ 'is-disabled': state.view.themeVersion > 0 && state.theme !== 'image' }">
          <span v-if="touch && state.background" class="settings-wallpaper" aria-hidden="true"><span class="window-background-overlay"></span></span>
          <DsSettingRow v-sync title="背景图片">
            <template #description>
              <span id="background-name" :title="field('backgroundName').title ?? undefined">{{ field('backgroundName').text ?? "使用默认背景" }}</span>
            </template>
            <div class="settings-control-inline">
              <DsButton id="choose-background-button" size="sm" :disabled="field('chooseBackgroundButton').disabled ?? false" @click="callbacks.chooseBackground()">{{ touch ? "选择图片" : "选择本地图片" }}</DsButton>
              <DsButton id="reset-background-button" variant="quiet" size="sm" @click="callbacks.resetBackground()">恢复默认</DsButton>
            </div>
          </DsSettingRow>
        </div>

        <div id="texture-settings" class="image-only settings-slider-group" :class="{ 'is-disabled': state.view.themeVersion > 0 && state.theme !== 'image' }">
          <component :is="'style'" v-if="preview?.css">{{ preview.css }}</component>
          <DsSlider
            id="glass-blur-slider"
            output-id="glass-blur-value"
            label="毛玻璃模糊"
            description="背景图的虚化强度"
            :min="0"
            :max="80"
            :value="preview?.kind === 'blur' ? preview.value : state.glassBlur"
            :value-text="preview?.kind === 'blur' ? preview.value + 'px' : field('glassBlurValue').text ?? '40px'"
            :on-input="(value, event) => slide('blur', value, event)"
          />
          <DsSlider
            id="background-dim-slider"
            output-id="background-dim-value"
            label="背景遮罩"
            description="提高遮罩可增强文字对比度"
            :min="0"
            :max="95"
            :value="preview?.kind === 'dim' ? preview.value : state.backgroundDim"
            :value-text="preview?.kind === 'dim' ? preview.value + '%' : field('backgroundDimValue').text ?? '90%'"
            :on-input="(value, event) => slide('dim', value, event)"
          />
        </div>
      </div>
    </section>

    <section id="accent-color-settings" class="settings-group">
      <h3 class="settings-group-title ds-label">强调色</h3>
      <div class="settings-card">
        <DsSettingRow v-sync description="用于主按钮、当前播放高亮与键盘焦点轮廓" :vertical="true">
          <div class="ds-swatches settings-swatches" role="radiogroup" aria-label="主题色">
            <label v-for="(preset, color) in ACCENT_COLORS" :key="color" class="ds-swatch ds-micro">
              <input class="sr-only" type="radio" name="accent-color" :value="color" data-accent-color v-field="field('accent:' + color)" :checked="color === 'pink'" @change="callbacks.accent(color)" />
              <span class="ds-swatch-color" aria-hidden="true" :style="{ '--ds-swatch-color': preset.accent }">
                <Icon name="swatchCheck" size="sm" />
              </span>
              <span>{{ preset.label }}</span>
            </label>
          </div>
        </DsSettingRow>
      </div>
    </section>

    <section v-if="surfaceVisible && (mac || isWindows())" class="settings-group">
      <h3 class="settings-group-title ds-label">窗口</h3>
      <div class="settings-card">
        <DsSettingRow v-sync title="关闭主窗口时" label-for="close-action-select"
          :description="mac ? '在后台播放时，点程序坞里的 Bili Music 图标可以重新打开窗口。' : '缩到托盘后音乐不停，点任务栏右侧的图标可以打开窗口。'">
          <DsSelect id="close-action-select" :value="state.closeAction" :options="closeOptions" @change="callbacks.closeAction" />
        </DsSettingRow>
      </div>
    </section>
  </div>
</template>
