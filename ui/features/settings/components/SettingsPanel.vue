<script setup lang="ts">
import DsSelect from "../../../shared/DsSelect.vue";
import FloatingBackdrop from "./FloatingBackdrop.vue";
import type {DynamicBackgroundPresentation} from "../dynamic-background.ts";
import type {ComponentPublicInstance} from "vue";
import type {draftBindings} from "../../../platform/draft-ports.ts";
import type {ObjectDirective} from 'vue';
import {applySettingsField} from './field-directive.ts';
import {audioQualityOptions, compatibilityQualityHint} from '../../playback/playback-display-view.ts';
import type {SettingsControl,SettingsControls} from '../settings-controls.ts';
import { ACCENT_COLORS, type SettingsSnapshot } from '../settings-state.ts';
import type {SettingsCallbacks} from '../root-settings.ts';
const props=defineProps<{draftBindings:typeof draftBindings;surfaceVisible?:boolean;background?:DynamicBackgroundPresentation;onGeometry?:(element:HTMLElement)=>()=>void;appearanceStatus:string;purgeBusy:boolean;state:SettingsSnapshot;model:SettingsControls;callbacks:SettingsCallbacks;normalization:boolean;normalizationVersion:number}>();
function changeSyncAuto(event: Event): void {
 props.callbacks.syncAutoSettings((event.target as HTMLInputElement).checked, props.state.sync.checkIntervalMinutes);
}
function changeSyncInterval(value: string): void {
 const minutes = Number(value);
 if (minutes === 5 || minutes === 10 || minutes === 30) props.callbacks.syncAutoSettings(props.state.sync.autoSync, minutes);
}
const empty:SettingsControl={};
const field=(name:string)=>props.model[name]??empty;
const vField:ObjectDirective<HTMLInputElement,SettingsControl>={mounted:(element,binding)=>applySettingsField(element,binding.value),updated:(element,binding)=>applySettingsField(element,binding.value,binding.oldValue ?? undefined)};
const qualityOptions = Object.entries(audioQualityOptions).map(([value, option]) => ({ value, label: option.label, title: option.description }));
const progressOptions = [
  { value: "long_or_multipart", label: "仅长视频和多 P" },
  { value: "all", label: "所有歌曲" },
  { value: "off", label: "关闭" },
];
function streamOptions() {
  const auto = field("autoSource");
  return [
    { value: "guest", label: "游客直连", title: "游客直连（免登录，推荐）" },
    { value: "auto", label: "自动兜底", disabled: auto.disabled, title: auto.title ?? "自动（游客优先，失败用 yt-dlp 兜底）" },
  ];
}
const cacheOptions = [
  { value: "536870912", label: "512 MB" },
  { value: "1073741824", label: "1 GB" },
  { value: "2147483648", label: "2 GB" },
  { value: "5368709120", label: "5 GB" },
  { value: "10737418240", label: "10 GB" },
];
const shuffleOrderOptions = [
  { value: "random", label: "随机" },
  { value: "sequential", label: "按原顺序" },
];
const shuffleLimitOptions = [
  { value: "all", label: "全部" },
  { value: "1", label: "1 首" },
  { value: "3", label: "3 首" },
  { value: "5", label: "5 首" },
  { value: "10", label: "10 首" },
];
const aiFormatOptions = [
  { value: "openai-chat-completions", label: "OpenAI Chat Completions" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
];
const syncIntervalOptions = [
  { value: "5", label: "5 分钟" },
  { value: "10", label: "10 分钟" },
  { value: "30", label: "30 分钟" },
];
function draftRef(value:Element|ComponentPublicInstance|null):void {
 const input=value as HTMLInputElement|null;
 props.draftBindings.key(input ? {read:()=>input.value,write:value=>{input.value=value;}} : null);
}
function syncPasswordRef(value:Element|ComponentPublicInstance|null):void {
 const input=value as HTMLInputElement|null;
 props.draftBindings.syncPassword(input ? {read:()=>input.value,write:value=>{input.value=value;}} : null);
}
function onSyncActionClick(event:Event):void {
 const button=(event.target as Element|null)?.closest?.("button[data-sync-action]") as HTMLButtonElement|null;
 const action=button?.dataset.syncAction;
 if (!action || button?.disabled) return;
 if (action==="save") props.callbacks.saveSync();
 else if (action==="test") props.callbacks.testSync();
 else if (action==="sync") props.callbacks.syncNow();
 else if (action==="clear") props.callbacks.clearSync();
}
function aiDetailsRef(value:Element|ComponentPublicInstance|null):void {
 const details=value as HTMLDetailsElement|null;
 props.draftBindings.aiDetails(details ? ()=>{details.open=true;} : null);
}
</script>
<template>
      <div class="settings-panel panel" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <FloatingBackdrop v-if="(surfaceVisible ?? state.session.panelOpen) && background && (state.theme === 'image' || state.theme === 'dynamic')" :model="background" :on-geometry="onGeometry" />
        <header class="settings-header">
          <div>
            <h2 id="settings-title">设置</h2>
            <p>主题、背景与音频设置</p>
          </div>
          <button id="close-settings-button" class="ds-ib" type="button" aria-label="关闭设置">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4Z" /></svg>
          </button>
        </header>

        <div class="settings-content">
        <section class="setting-group ds-settings-card">
          <h3 class="ds-section">主题</h3>
          <div class="ds-seg" role="group" aria-label="主题" @keydown="callbacks.themeKey">
            <button class="ds-label" type="button" data-theme-option="dark" :aria-pressed="state.theme === 'dark'" @click="callbacks.theme('dark')">
              深色
            </button>
            <button class="ds-label" type="button" data-theme-option="light" :aria-pressed="state.theme === 'light'" @click="callbacks.theme('light')">
              浅色
            </button>
            <button class="ds-label" type="button" data-theme-option="image" :aria-pressed="state.theme === 'image'" @click="callbacks.theme('image')">
              背景图
            </button>
            <button class="ds-label" type="button" data-theme-option="dynamic" :aria-pressed="state.theme === 'dynamic'" @click="callbacks.theme('dynamic')">
              动态
            </button>
          </div>
        </section>

        <section id="image-settings" class="setting-group ds-settings-card image-only" :class="{ 'is-disabled': state.view.themeVersion > 0 && state.theme !== 'image' }">
          <h3 class="ds-section">背景图</h3>
          <div class="setting-actions">
            <button id="choose-background-button" @click="callbacks.chooseBackground()" class="ds-btn ds-body" type="button" :disabled="field('chooseBackgroundButton').disabled ?? false">选择本地图片</button>
            <button id="reset-background-button" @click="callbacks.resetBackground()" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button">恢复默认</button>
          </div>
          <small id="background-name" :title="field('backgroundName').title ?? undefined">{{ field('backgroundName').text ?? "使用默认背景" }}</small>
        </section>

        <section id="texture-settings" class="setting-group ds-settings-card image-only" :class="{ 'is-disabled': state.view.themeVersion > 0 && state.theme !== 'image' }">
          <h3 class="ds-section">质感微调</h3>
          <label class="ds-range-row ds-body" :style="{'--p': `${Number(field('glassBlurSlider').value ?? 40) / .8}%`}">
            <span>毛玻璃模糊 <output id="glass-blur-value" class="ds-range-value ds-caption">{{ field('glassBlurValue').text ?? "40px" }}</output></span>
            <input id="glass-blur-slider" class="ds-range ds-range--setting" @input="callbacks.slider('blur', ($event.target as HTMLInputElement).value)" v-field="field('glassBlurSlider')" type="range" min="0" max="80" value="40" />
          </label>
          <label class="ds-range-row ds-body" :style="{'--p': `${Number(field('backgroundDimSlider').value ?? 90) / .95}%`}">
            <span>背景遮罩 <output id="background-dim-value" class="ds-range-value ds-caption">{{ field('backgroundDimValue').text ?? "90%" }}</output></span>
            <input id="background-dim-slider" class="ds-range ds-range--setting" @input="callbacks.slider('dim', ($event.target as HTMLInputElement).value)" v-field="field('backgroundDimSlider')" type="range" min="0" max="95" value="90" />
          </label>
        </section>

        <details class="setting-group ds-settings-card collapsible-group">
          <summary><h3 class="ds-section">音频</h3></summary>
          <div class="setting-subgroup">
            <label class="setting-row" for="audio-quality-select">
              <span>音质</span>
              <DsSelect id="audio-quality-select" :value="state.audioQuality" :options="qualityOptions" :onChange="surfaceVisible ? callbacks.quality : undefined" aria-describedby="audio-quality-description audio-quality-note" />
            </label>
            <small id="audio-quality-description" class="setting-note">{{ audioQualityOptions[state.audioQuality].description }}</small>
            <small id="audio-quality-note" class="setting-note">切换后立即生效。{{ compatibilityQualityHint }}</small>
          </div>
          <div v-if="surfaceVisible" class="setting-subgroup">
            <label class="setting-row" for="playback-progress-mode">
              <span>记忆播放进度</span>
              <DsSelect id="playback-progress-mode" :value="state.playbackProgressMode" :options="progressOptions" :onChange="surfaceVisible ? callbacks.playbackProgressMode : undefined" />
            </label>
            <div class="setting-actions">
              <button id="clear-playback-progress-button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :disabled="state.progressClear !== 'idle'" :onClick="surfaceVisible ? () => callbacks.playbackProgressClear('ask') : undefined">清除全部播放进度</button>
            </div>
            <div v-if="state.progressClear !== 'idle'" class="setting-subgroup" role="group" aria-labelledby="clear-playback-progress-label">
              <p id="clear-playback-progress-label" class="setting-note">清除所有歌曲和分 P 的本地播放进度？</p>
              <div class="setting-actions">
                <button class="ds-btn ds-body" type="button" :disabled="state.progressClear === 'clearing'" :onClick="surfaceVisible ? () => callbacks.playbackProgressClear('confirm') : undefined">确认清除</button>
                <button id="cancel-clear-playback-progress-button" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :disabled="state.progressClear === 'clearing'" :onClick="surfaceVisible ? () => callbacks.playbackProgressClear('cancel') : undefined">取消</button>
              </div>
            </div>
          </div>
          <div class="setting-subgroup audio-source-section">
            <label class="select-row audio-source-row" for="stream-source-select">
              <span>音频获取方式</span>
              <DsSelect id="stream-source-select" :value="field('streamSourceSelect').value ?? 'guest'" :options="streamOptions()" :disabled="field('streamSourceSelect').disabled ?? false" @change="callbacks.source" />
            </label>
            <small id="stream-source-status">{{ field('streamSourceStatus').text ?? "" }}</small>
            <small class="setting-note">决定从 B 站获取音频的方式。游客直连免登录、开箱即用；自动模式在获取失败时用 yt-dlp 兜底，需自备 yt-dlp.exe。</small>
          </div>
          <div class="setting-subgroup">
            <label class="ds-setting" for="loudness-normalization-toggle">
              <span class="ds-setting-text ds-body"><span id="loudness-normalization-label">响度归一化</span><small id="loudness-normalization-note" class="ds-caption">降低已测量歌曲之间的音量差异，不放大较轻的歌曲。未测量的歌曲保持原音量。</small></span>
              <span class="ds-switch"><input id="loudness-normalization-toggle" aria-labelledby="loudness-normalization-label" v-field="{checked:normalization,checkedVersion:normalizationVersion}" @change="callbacks.normalization(($event.target as HTMLInputElement).checked)" type="checkbox" role="switch" aria-describedby="loudness-normalization-note" /><span aria-hidden="true"></span></span>
            </label>
          </div>
          <div class="setting-subgroup audio-cache-section">
            <label class="ds-setting" for="audio-cache-enabled">
              <span class="ds-setting-text ds-body"><span id="audio-cache-label">启用本地音频缓存</span><small id="audio-cache-note" class="ds-caption">缓存播放过的音频，可提升再次播放的速度和稳定性。缓存会占用磁盘空间，可随时清除。</small></span>
              <span class="ds-switch"><input id="audio-cache-enabled" aria-labelledby="audio-cache-label" @change="callbacks.cache(($event.target as HTMLInputElement).checked, Number(field('audioCacheCapacity').value ?? '2147483648'))" v-field="field('audioCacheEnabled')" type="checkbox" role="switch" aria-describedby="audio-cache-note" :disabled="field('audioCacheEnabled').disabled ?? true" /><span aria-hidden="true"></span></span>
            </label>
            <div class="audio-cache-details">
              <div class="audio-cache-row audio-cache-usage-row">
                <span>缓存占用</span>
                <small id="audio-cache-usage" class="setting-note audio-cache-usage">{{ field('audioCacheUsage').text ?? "读取中…" }}</small>
                <button id="clear-audio-cache-button" @click="callbacks.clearCache()" class="ds-btn ds-btn--sm ds-btn--quiet ds-btn--danger ds-caption" type="button" :disabled="field('clearAudioCacheButton').disabled ?? false">清空缓存</button>
              </div>
              <label class="audio-cache-row" for="audio-cache-capacity">
                <span>缓存上限</span>
                <DsSelect id="audio-cache-capacity" :value="field('audioCacheCapacity').value ?? '2147483648'" :options="cacheOptions" :disabled="field('audioCacheCapacity').disabled ?? true" @change="value => callbacks.cache(field('audioCacheEnabled').checked === true, Number(value))" />
              </label>
            </div>
            <small id="audio-cache-status" class="setting-note audio-cache-status" role="status" aria-live="polite">{{ field('audioCacheStatus').text ?? "" }}</small>
          </div>
          <div class="setting-subgroup shuffle-collection-section">
            <label class="shuffle-collection-row" for="shuffle-collection-order">
              <span>随机时合集内顺序</span>
              <DsSelect id="shuffle-collection-order" :value="state.collection.order" :options="shuffleOrderOptions" @change="value => callbacks.collection('order', value)" />
            </label>
            <label class="shuffle-collection-row" for="shuffle-collection-limit">
              <span>随机时每个合集播放</span>
              <DsSelect id="shuffle-collection-limit" :value="state.collection.limit === 0 ? 'all' : String(state.collection.limit)" :options="shuffleLimitOptions" @change="value => callbacks.collection('limit', value)" />
            </label>
            <small class="setting-note">开启随机播放时，遇到多P视频（合集）的播放方式。可随时点分P标识旁的跳过按钮跳过当前合集。</small>
          </div>
        </details>

        <details id="accent-color-settings" class="setting-group ds-settings-card collapsible-group">
          <summary><h3 class="ds-section">主题色</h3></summary>
          <div class="ds-swatches" role="radiogroup" aria-label="主题色">
            <label v-for="(preset, color) in ACCENT_COLORS" :key="color" class="ds-swatch ds-micro">
              <input class="sr-only" type="radio" name="accent-color" :value="color" data-accent-color v-field="field('accent:' + color)" :checked="color === 'pink'" @change="callbacks.accent(color)" />
              <span class="ds-swatch-color" aria-hidden="true" :style="{ '--ds-swatch-color': preset.accent }">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m6.5 12.5 3.5 3.5 7.5-8" /></svg>
              </span>
              <span>{{ preset.label }}</span>
            </label>
          </div>
        </details>

        <details class="setting-group ds-settings-card ai-settings collapsible-group" :ref="aiDetailsRef">
          <summary><h3 class="ds-section">AI 推荐</h3></summary>
          <div class="ds-settings-fields">
            <label class="ds-field" for="ai-api-format-select">
              <span class="ds-label">接口规范</span>
              <DsSelect id="ai-api-format-select" :value="state.ai.apiFormat" :options="aiFormatOptions" @change="callbacks.aiFormat" />
            </label>
            <label class="ds-field" for="ai-model-input">
              <span class="ds-label">模型</span>
              <span class="ds-input ds-body"><input id="ai-model-input" v-field="field('aiModelInput')" type="text" autocomplete="off" placeholder="gpt-4o-mini" /></span>
            </label>
            <label class="ds-field ds-field--wide" for="ai-api-key-input">
              <span class="ds-label">API Key</span>
              <span class="ds-input ds-body"><input id="ai-api-key-input" :ref="draftRef" type="password" autocomplete="new-password" placeholder="留空则保留已保存的 key" /></span>
            </label>
            <label class="ds-field ds-field--wide" for="ai-base-url-input">
              <span class="ds-label">Base URL<span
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
                      </ul></span></span></span>
              <span class="ds-input ds-body"><input id="ai-base-url-input" :placeholder="field('aiBaseUrlInput').placeholder ?? 'https://api.openai.com/v1'" v-field="field('aiBaseUrlInput')" type="url" autocomplete="off" /></span>
            </label>
          </div>
          <small class="setting-note">鼠标悬浮 Base URL 旁的“?”可查看填写说明</small>
          <div class="setting-actions">
            <button id="save-ai-config-button" @click="callbacks.saveAi()" class="ds-btn ds-body" type="button" :disabled="field('saveAiConfigButton').disabled ?? false">保存 AI 配置</button>
            <button v-if="state.ai.hasKey" id="delete-ai-key-button" class="ds-btn ds-body" type="button" :disabled="state.ai.request !== 'idle'" @click="callbacks.deleteAiKey()">删除 API Key</button>
            <button id="test-ai-connection-button" @click="callbacks.testAi()" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :disabled="field('testAiConnectionButton').disabled ?? false">测试连接</button>
          </div>
          <small id="ai-config-status">{{ field('aiConfigStatus').text ?? "尚未读取 AI 配置" }}</small>
        </details>

        <details class="setting-group ds-settings-card collapsible-group">
          <summary><h3 class="ds-section">快捷键</h3></summary>
          <div class="setting-subgroup shortcut-row">
            <h4>上一曲</h4>
            <div class="shortcut-binding-actions">
              <button class="ds-btn ds-btn--sm ds-label" type="button" data-shortcut-action="previous" :class="{ 'is-recording':field('shortcut:previous').selected }" @click="callbacks.shortcut('previous')">{{ field('shortcut:previous').text ?? '未设置' }}</button>
              <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" data-shortcut-clear="previous" @click="callbacks.clearShortcut('previous')">清除</button>
            </div>
          </div>
          <div class="setting-subgroup shortcut-row">
            <h4>播放/暂停</h4>
            <div class="shortcut-binding-actions">
              <button class="ds-btn ds-btn--sm ds-label" type="button" data-shortcut-action="playPause" :class="{ 'is-recording':field('shortcut:playPause').selected }" @click="callbacks.shortcut('playPause')">{{ field('shortcut:playPause').text ?? '未设置' }}</button>
              <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" data-shortcut-clear="playPause" @click="callbacks.clearShortcut('playPause')">清除</button>
            </div>
          </div>
          <div class="setting-subgroup shortcut-row">
            <h4>下一曲</h4>
            <div class="shortcut-binding-actions">
              <button class="ds-btn ds-btn--sm ds-label" type="button" data-shortcut-action="next" :class="{ 'is-recording':field('shortcut:next').selected }" @click="callbacks.shortcut('next')">{{ field('shortcut:next').text ?? '未设置' }}</button>
              <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" data-shortcut-clear="next" @click="callbacks.clearShortcut('next')">清除</button>
            </div>
          </div>
          <div class="setting-subgroup shortcut-row">
            <h4>音量增加</h4>
            <div class="shortcut-binding-actions">
              <button class="ds-btn ds-btn--sm ds-label" type="button" data-shortcut-action="volumeUp" :class="{ 'is-recording':field('shortcut:volumeUp').selected }" @click="callbacks.shortcut('volumeUp')">{{ field('shortcut:volumeUp').text ?? '未设置' }}</button>
              <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" data-shortcut-clear="volumeUp" @click="callbacks.clearShortcut('volumeUp')">清除</button>
            </div>
          </div>
          <div class="setting-subgroup shortcut-row">
            <h4>音量降低</h4>
            <div class="shortcut-binding-actions">
              <button class="ds-btn ds-btn--sm ds-label" type="button" data-shortcut-action="volumeDown" :class="{ 'is-recording':field('shortcut:volumeDown').selected }" @click="callbacks.shortcut('volumeDown')">{{ field('shortcut:volumeDown').text ?? '未设置' }}</button>
              <button class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" data-shortcut-clear="volumeDown" @click="callbacks.clearShortcut('volumeDown')">清除</button>
            </div>
          </div>
          <small class="setting-note">系统级快捷键在软件处于后台时也会生效，支持 Windows 与 macOS。</small>
        </details>

        <details class="setting-group ds-settings-card sync-settings collapsible-group">
          <summary><h3 class="ds-section">云同步（WebDAV）</h3></summary>
          <div class="ds-settings-fields">
            <label class="ds-field ds-field--wide" for="sync-url-input">
              <span class="ds-label">WebDAV 地址</span>
              <span class="ds-input ds-body"><input id="sync-url-input" v-field="field('syncUrlInput')" type="url" autocomplete="off" spellcheck="false" placeholder="https://你的 WebDAV 地址" /></span>
            </label>
            <label class="ds-field" for="sync-remote-dir-input">
              <span class="ds-label">远端目录</span>
              <span class="ds-input ds-body"><input id="sync-remote-dir-input" v-field="field('syncRemoteDirInput')" type="text" autocomplete="off" spellcheck="false" placeholder="bili-music-sync" /></span>
            </label>
            <label class="ds-field" for="sync-username-input">
              <span class="ds-label">用户名</span>
              <span class="ds-input ds-body"><input id="sync-username-input" v-field="field('syncUsernameInput')" type="text" autocomplete="off" spellcheck="false" placeholder="WebDAV 用户名" /></span>
            </label>
            <label class="ds-field ds-field--wide" for="sync-password-input">
              <span class="ds-label">应用密码</span>
              <span class="ds-input ds-body"><input id="sync-password-input" :ref="syncPasswordRef" type="password" autocomplete="new-password" :placeholder="state.sync.hasPassword ? '已保存（留空沿用，改地址或用户名需重填）' : '应用密码或 WebDAV 密码'" /></span>
            </label>
          </div>
          <small class="setting-note">支持任意 WebDAV 服务，例如坚果云、Nextcloud、群晖 NAS。</small>
          <details class="sync-service-examples">
            <summary>常见服务的地址格式</summary>
            <ul>
              <li>坚果云 <code>https://dav.jianguoyun.com/dav</code></li>
              <li>Nextcloud <code>https://你的域名/remote.php/dav/files/用户名</code></li>
              <li>群晖 <code>https://NAS地址:5006</code>（需在 WebDAV Server 套件中开启 HTTPS）</li>
            </ul>
          </details>
          <label class="ds-setting" for="sync-auto-enabled">
              <span class="ds-setting-text ds-body"><span id="sync-auto-label">自动同步</span></span>
              <span class="ds-switch"><input id="sync-auto-enabled" aria-labelledby="sync-auto-label" type="checkbox" role="switch" :checked="state.sync.autoSync" :disabled="state.sync.request !== 'idle'" :onChange="(surfaceVisible ?? state.session.panelOpen) ? changeSyncAuto : undefined" /><span aria-hidden="true"></span></span>
            </label>
          <label class="ds-field" for="sync-check-interval">
            <span class="ds-label">检查间隔</span>
            <DsSelect id="sync-check-interval" :value="String(state.sync.checkIntervalMinutes)" :options="syncIntervalOptions" :disabled="!state.sync.autoSync || state.sync.request !== 'idle'" :onChange="(surfaceVisible ?? state.session.panelOpen) ? changeSyncInterval : undefined" />
          </label>
          <div class="setting-actions" :onClick="(surfaceVisible ?? state.session.panelOpen) ? onSyncActionClick : undefined">
            <button id="save-sync-config-button" data-sync-action="save" class="ds-btn ds-body" type="button" :disabled="state.sync.request !== 'idle'">保存</button>
            <button id="test-sync-connection-button" data-sync-action="test" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :disabled="state.sync.request !== 'idle'">测试连接</button>
            <button id="sync-now-button" data-sync-action="sync" class="ds-btn ds-body" type="button" :disabled="state.sync.request !== 'idle' || state.sync.status === 'syncing' || !state.sync.configured">立即同步</button>
            <button id="clear-sync-credentials-button" data-sync-action="clear" class="ds-btn ds-btn--sm ds-btn--quiet ds-caption" type="button" :disabled="state.sync.request !== 'idle'">清除凭据</button>
          </div>
          <small id="sync-config-status" role="status" aria-live="polite">{{ field('syncConfigStatus').text ?? "尚未配置云同步" }}</small>
        </details>

        <details class="setting-group ds-settings-card collapsible-group">
          <summary><h3 class="ds-section">数据与隐私</h3></summary>
          <div class="setting-subgroup">
            <h4>数据备份</h4>
            <div class="setting-actions">
              <button id="export-data-button" :disabled="state.controls.dataBusy.backupExport" @click="callbacks.exportData()" class="ds-btn ds-body" type="button">导出数据</button>
              <button id="import-data-button" :disabled="state.controls.dataBusy.backupImport" @click="callbacks.importData()" class="ds-btn ds-body" type="button">导入数据</button>
            </div>
          </div>
          <div class="setting-subgroup">
            <h4>搜索历史</h4>
            <div class="setting-actions">
              <button id="clear-search-history-button" :disabled="state.controls.dataBusy.history" @click="callbacks.clearHistory()" class="ds-btn ds-btn--sm ds-btn--quiet ds-btn--danger ds-caption" type="button">清空搜索历史</button>
            </div>
          </div>
          <div class="setting-subgroup">
            <h4>失效曲目</h4>
            <div class="setting-actions">
              <button id="purge-unavailable-tracks-button" :disabled="purgeBusy" @click="callbacks.purge()" class="ds-btn ds-btn--sm ds-btn--quiet ds-btn--danger ds-caption" type="button">清理失效曲目</button>
            </div>
          </div>
          <small class="setting-note">导出的备份包含收藏、歌单、听歌记录、AI 配置与背景图，但不包含 AI API Key，在新设备导入后需要重新填写；导入会覆盖当前数据。清空搜索历史仅删除本地搜索记录，不影响收藏、歌单或播放队列。清理失效曲目会从收藏和所有歌单中移除这些歌曲。</small>
        </details>

        <p id="appearance-status" class="appearance-status" role="status">{{ appearanceStatus }}</p>
        </div>
      </div>
</template>
