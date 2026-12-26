<script setup lang="ts">
import { isAndroid } from "../../../platform/viewport.ts";
import DsSettingRow from "../../../shared/DsSettingRow.vue";
import DsSelect from "../../../shared/DsSelect.vue";
import DsSwitch from "../../../shared/DsSwitch.vue";
import DsButton from "../../../shared/DsButton.vue";
import { audioQualityOptions, compatibilityQualityHint } from "../../playback/playback-display-view.ts";
import type { SettingsControl, SettingsControls } from "../settings-controls.ts";
import type { SettingsSnapshot } from "../settings-state.ts";
import type { SettingsCallbacks } from "../root-settings.ts";
import type { AccountSnapshot } from "../../account/account-state.ts";
import { resolveVipBadge } from "../../account/account-state.ts";

const props = defineProps<{
  state: SettingsSnapshot;
  model: SettingsControls;
  callbacks: SettingsCallbacks;
  surfaceVisible: boolean;
  normalization: boolean;
  normalizationVersion: number;
  aiConfigured?: boolean;
  account?: AccountSnapshot;
}>();

const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const vSync = {};
/** 安卓上没有 yt-dlp 和 cookies.txt。 */
const android = isAndroid();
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
const accountDescription = android
  ? "登录后能用收藏夹、点赞投币、AI 字幕和账号推荐。自动或 Hi-Res 档位会用账号尝试获取无损音轨，其他档位使用游客身份。"
  : "扫码登录仅用于应用内直连高音质取流与账号信息，搜索保持游客身份；cookies.txt 仅保留用于 yt-dlp 兜底与游客基础标识补充。";
function activeAuthSourceText(): string {
  const account = props.account;
  if (!account) return "当前直连取流：游客";
  if (account.status === "authenticated" && account.profile) {
    const vip = resolveVipBadge(account.profile);
    if (android) return `已登录：${account.profile.uname}${vip ? ` · ${vip.label}` : ""}`;
    return `当前直连取流：扫码账号（${account.profile.uname}${vip ? ` · ${vip.label}` : ""}）`;
  }
  if (android) return account.status === "expired" ? "登录已失效，正以游客身份使用" : "没有登录";
  if (account.status === "expired") {
    return "当前直连取流：游客（扫码登录已失效）";
  }
  return "当前直连取流：游客";
}
function cookiesFileStatusText(): string {
  const state = props.account?.cookiesFileState ?? "missing";
  if (state === "valid") return "cookies.txt：已检测到可用文件（仅用于 yt-dlp 兜底与游客标识补充）";
  if (state === "expired") return "cookies.txt：检测到文件，但登录态可能已失效（仅保留兼容用途）";
  if (state === "invalid") return "cookies.txt：文件格式异常，已忽略";
  return "cookies.txt：未检测到";
}
function accountActionLabel(): string {
  const status = props.account?.status ?? "guest";
  if (status === "authenticated") return "管理账号";
  if (status === "expired") return "重新登录";
  return android ? "登录" : "扫码登录";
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
</script>
<template>
  <div class="settings-section-stack">
    <section class="settings-group">
      <h3 class="settings-group-title ds-label">音质与来源</h3>
      <div class="settings-card">
        <DsSettingRow v-sync title="默认音质" label-for="audio-quality-select">
          <template #description>
            <span id="audio-quality-description">{{ audioQualityOptions[state.audioQuality].description }}</span> · <span id="audio-quality-note">切换后立即生效。{{ android ? "" : compatibilityQualityHint }}</span>
          </template>
          <DsSelect id="audio-quality-select" :value="state.audioQuality" :options="qualityOptions" :onChange="surfaceVisible ? callbacks.quality : undefined" aria-describedby="audio-quality-description audio-quality-note" />
        </DsSettingRow>
        <DsSettingRow v-if="!android" v-sync title="音频获取方式" label-for="stream-source-select" description="游客直连免登录、开箱即用；自动模式在获取失败时用 yt-dlp 兜底，需自备 yt-dlp.exe。">
          <template #meta>
            <small id="stream-source-status" class="settings-inline-status ds-caption">{{ field('streamSourceStatus').text ?? "" }}</small>
          </template>
          <DsSelect id="stream-source-select" :value="field('streamSourceSelect').value ?? 'guest'" :options="streamOptions()" :disabled="field('streamSourceSelect').disabled ?? false" @change="callbacks.source" />
        </DsSettingRow>
        <DsSettingRow
          v-if="surfaceVisible && account"
          v-sync
          :title="android ? 'B 站账号' : 'B 站账号与取流凭据'"
          :description="accountDescription"
        >
          <template #meta>
            <small id="account-auth-source-status" class="settings-inline-status ds-caption">{{ activeAuthSourceText() }}</small>
            <small v-if="!android" id="account-cookies-file-status" class="settings-inline-status ds-caption">{{ cookiesFileStatusText() }}</small>
          </template>
          <DsButton id="settings-account-action-button" variant="quiet" size="sm" @click="callbacks.openAccount()">{{ accountActionLabel() }}</DsButton>
        </DsSettingRow>
      </div>
    </section>

    <section v-if="surfaceVisible" class="settings-group">
      <h3 class="settings-group-title ds-label">歌词来源</h3>
      <div class="settings-card">
        <DsSettingRow v-sync title="vkeys（非官方来源）" label-for="lyrics-vkeys-toggle" title-id="lyrics-vkeys-label" description="搜索曲目并获取同步歌词。" description-id="lyrics-vkeys-note">
          <DsSwitch id="lyrics-vkeys-toggle" aria-labelledby="lyrics-vkeys-label" aria-describedby="lyrics-vkeys-note" :checked="state.lyrics.vkeys" :onChange="checked => callbacks.lyricsSource('vkeys', checked)" />
        </DsSettingRow>
        <DsSettingRow v-sync title="LRCLIB" label-for="lyrics-lrclib-toggle" title-id="lyrics-lrclib-label" description="从 LRCLIB 开放歌词库搜索并获取歌词。" description-id="lyrics-lrclib-note">
          <DsSwitch id="lyrics-lrclib-toggle" aria-labelledby="lyrics-lrclib-label" aria-describedby="lyrics-lrclib-note" :checked="state.lyrics.lrclib" :onChange="checked => callbacks.lyricsSource('lrclib', checked)" />
        </DsSettingRow>
        <DsSettingRow v-sync title="字幕自动校准" label-for="lyrics-auto-align-toggle" title-id="lyrics-auto-align-label" description="显示歌词时用 B 站字幕校准时间轴，保留手动设置。" description-id="lyrics-auto-align-note">
          <DsSwitch id="lyrics-auto-align-toggle" aria-labelledby="lyrics-auto-align-label" aria-describedby="lyrics-auto-align-note" :checked="state.lyrics.autoAlign" :onChange="checked => callbacks.lyricsSource('autoAlign', checked)" />
        </DsSettingRow>
        <DsSettingRow v-if="aiConfigured" v-sync title="自动 AI 辅助" label-for="lyrics-auto-ai-toggle" title-id="lyrics-auto-ai-label" description="匹配不确定时，将标题、分 P 名称和时长发送给已配置的 AI 服务，辅助提取曲名、歌手和版本。" description-id="lyrics-auto-ai-note">
          <DsSwitch id="lyrics-auto-ai-toggle" aria-labelledby="lyrics-auto-ai-label" aria-describedby="lyrics-auto-ai-note" :checked="state.lyrics.autoAi" :onChange="checked => callbacks.lyricsSource('autoAi', checked)" />
        </DsSettingRow>
      </div>
    </section>

    <section class="settings-group">
      <h3 class="settings-group-title ds-label">播放行为</h3>
      <div class="settings-card">
        <DsSettingRow v-sync title="响度归一化" label-for="loudness-normalization-toggle" title-id="loudness-normalization-label" description="降低已测量歌曲之间的音量差异，不放大较轻的歌曲。未测量的歌曲保持原音量。" description-id="loudness-normalization-note">
          <DsSwitch id="loudness-normalization-toggle" aria-labelledby="loudness-normalization-label" aria-describedby="loudness-normalization-note" :field="{ checked: normalization, checkedVersion: normalizationVersion }" :onChange="checked => callbacks.normalization(checked)" />
        </DsSettingRow>
        <DsSettingRow v-sync v-if="surfaceVisible" title="记忆播放进度" label-for="playback-progress-mode" description="自动记录播放位置，下次继续从上次位置播放。">
          <div class="settings-control-inline">
            <DsSelect id="playback-progress-mode" :value="state.playbackProgressMode" :options="progressOptions" :onChange="surfaceVisible ? callbacks.playbackProgressMode : undefined" />
            <DsButton id="clear-playback-progress-button" variant="quiet" size="sm" :disabled="state.progressClear !== 'idle'" :onClick="surfaceVisible ? () => callbacks.playbackProgressClear('ask') : undefined">清除全部进度</DsButton>
          </div>
          <template #below>
            <div v-if="state.progressClear !== 'idle'" class="settings-inline-confirm" role="group" aria-labelledby="clear-playback-progress-label">
              <p id="clear-playback-progress-label" class="ds-caption">清除所有歌曲和分 P 的本地播放进度？</p>
              <div class="settings-inline-confirm-buttons">
                <DsButton variant="danger" size="sm" :disabled="state.progressClear === 'clearing'" :onClick="surfaceVisible ? () => callbacks.playbackProgressClear('confirm') : undefined">确认清除</DsButton>
                <DsButton id="cancel-clear-playback-progress-button" variant="quiet" size="sm" :disabled="state.progressClear === 'clearing'" :onClick="surfaceVisible ? () => callbacks.playbackProgressClear('cancel') : undefined">取消</DsButton>
              </div>
            </div>
          </template>
        </DsSettingRow>
        <DsSettingRow v-if="android" v-sync title="用流量时自动播放下一首视频" label-for="metered-video-auto" title-id="metered-video-label" description="打开视频后，切歌时继续加载画面。使用流量时自动清晰度会降低一档。" description-id="metered-video-note">
          <DsSwitch id="metered-video-auto" aria-labelledby="metered-video-label" aria-describedby="metered-video-note" :checked="state.meteredVideoAuto" :onChange="callbacks.meteredVideoAuto" />
        </DsSettingRow>
        <DsSettingRow v-sync title="随机时合集内顺序" label-for="shuffle-collection-order" description="开启随机播放遇到多 P 视频（合集）时的播放顺序。">
          <DsSelect id="shuffle-collection-order" :value="state.collection.order" :options="shuffleOrderOptions" @change="value => callbacks.collection('order', value)" />
        </DsSettingRow>
        <DsSettingRow v-sync title="随机时每个合集播放" label-for="shuffle-collection-limit" description="单次随机进入合集时连续播放的曲目数量，可随时跳过当前合集。">
          <DsSelect id="shuffle-collection-limit" :value="state.collection.limit === 0 ? 'all' : String(state.collection.limit)" :options="shuffleLimitOptions" @change="value => callbacks.collection('limit', value)" />
        </DsSettingRow>
      </div>
    </section>

    <section class="settings-group">
      <h3 class="settings-group-title ds-label">本地音频缓存</h3>
      <div class="settings-card">
        <DsSettingRow v-sync title="启用本地音频缓存" label-for="audio-cache-enabled" title-id="audio-cache-label" description="缓存播放过的音频，可提升再次播放的速度和稳定性。" description-id="audio-cache-note">
          <DsSwitch id="audio-cache-enabled" aria-labelledby="audio-cache-label" aria-describedby="audio-cache-note" :field="field('audioCacheEnabled')" :disabled="field('audioCacheEnabled').disabled ?? true" :onChange="checked => callbacks.cache(checked, Number(field('audioCacheCapacity').value ?? '2147483648'))" />
        </DsSettingRow>
        <DsSettingRow v-sync title="缓存上限" label-for="audio-cache-capacity" description="超过上限后按最近最少使用自动清理。" :hidden="state.audioCacheSettings?.enabled === false">
          <DsSelect id="audio-cache-capacity" :value="field('audioCacheCapacity').value ?? '2147483648'" :options="cacheOptions" :disabled="field('audioCacheCapacity').disabled ?? true" @change="value => callbacks.cache(field('audioCacheEnabled').checked === true, Number(value))" />
        </DsSettingRow>
        <DsSettingRow v-sync title="缓存占用" description="随时可清空已缓存的本地音频文件。" :hidden="state.audioCacheSettings?.enabled === false">
          <div class="settings-control-inline">
            <small id="audio-cache-usage" class="settings-inline-value ds-caption">{{ field('audioCacheUsage').text ?? "读取中…" }}</small>
            <DsButton id="clear-audio-cache-button" variant="quiet-danger" size="sm" :disabled="field('clearAudioCacheButton').disabled ?? false" @click="callbacks.clearCache()">清空缓存</DsButton>
          </div>
        </DsSettingRow>
        <small id="audio-cache-status" class="settings-card-status ds-caption" role="status" aria-live="polite">{{ field('audioCacheStatus').text ?? "" }}</small>
      </div>
    </section>
  </div>
</template>
