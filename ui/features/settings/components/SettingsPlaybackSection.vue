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
  loudness: CommandContract.LoudnessMode;
  aiConfigured?: boolean;
  account?: AccountSnapshot;
}>();

const empty: SettingsControl = {};
const field = (name: string) => props.model[name] ?? empty;
const vSync = {};
/** 安卓上没有 yt-dlp 和 cookies.txt。 */
const android = isAndroid();
const qualityOptions = Object.entries(audioQualityOptions).map(([value, option]) => ({ value, label: option.label, title: option.description }));
function streamOptions() {
  const auto = field("autoSource");
  return [
    { value: "guest", label: "游客直连", title: "游客直连（免登录，推荐）" },
    { value: "auto", label: "自动兜底", disabled: auto.disabled, title: auto.title ?? "自动（游客优先，失败用 yt-dlp 兜底）" },
  ];
}
const accountDescription = android
  ? "登录后能用收藏夹、点赞投币、AI 字幕和账号推荐。自动、Hi-Res 和杜比档位会用账号尝试获取高规格音轨，其他档位使用游客身份。"
  : "登录后可直连获取高音质音轨。搜索默认用游客身份，手动搜索没有结果时会用账号补搜一次。游客受限时，只有点击「用账号搜索」才会使用账号。cookies.txt 仅用于 yt-dlp 兜底与补充游客标识。";
function activeAuthSourceText(): string {
  const account = props.account;
  if (!account) return "当前直连取流：游客";
  if (account.status === "authenticated" && account.profile) {
    const vip = resolveVipBadge(account.profile);
    if (android) return `已登录：${account.profile.uname}${vip ? ` · ${vip.label}` : ""}`;
    return `当前直连取流：扫码账号（${account.profile.uname}${vip ? ` · ${vip.label}` : ""}）`;
  }
  if (account.status === "locked") return "登录信息未读取，暂时以游客身份使用";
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
  if (status === "locked") return "读取登录信息";
  if (status === "expired") return "重新登录";
  return android ? "登录" : "扫码登录";
}
const loudnessOptions = [
  { value: "off", label: "关闭", note: "保留音源原始响度" },
  { value: "standard", label: "标准（推荐）", note: "偏响的歌调小，较轻的歌不变" },
  { value: "light", label: "较轻", note: "在标准的基础上，所有歌再调小一些" },
];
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
        <DsSettingRow v-sync title="QQ 音乐（非官方接口）" label-for="lyrics-vkeys-toggle" title-id="lyrics-vkeys-label" description="中文歌词最全，分句准确。" description-id="lyrics-vkeys-note">
          <DsSwitch id="lyrics-vkeys-toggle" aria-labelledby="lyrics-vkeys-label" aria-describedby="lyrics-vkeys-note" :checked="state.lyrics.vkeys" :onChange="checked => callbacks.lyricsSource('vkeys', checked)" />
        </DsSettingRow>
        <DsSettingRow v-sync title="网易云音乐（非官方接口）" label-for="lyrics-netease-toggle" title-id="lyrics-netease-label" description="部分歌曲有逐字歌词。" description-id="lyrics-netease-note">
          <DsSwitch id="lyrics-netease-toggle" aria-labelledby="lyrics-netease-label" aria-describedby="lyrics-netease-note" :checked="state.lyrics.netease" :onChange="checked => callbacks.lyricsSource('netease', checked)" />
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
        <DsSettingRow v-sync title="响度平衡" label-for="loudness-mode-select" description="减少不同歌曲之间的音量差异。">
          <template #meta>
            <small id="loudness-mode-note" class="settings-inline-status ds-caption">{{ loudnessOptions.find(option => option.value === loudness)?.note }}</small>
          </template>
          <DsSelect id="loudness-mode-select" :value="loudness" :options="loudnessOptions" aria-describedby="loudness-mode-note" @change="value => callbacks.loudness(value as CommandContract.LoudnessMode)" />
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
