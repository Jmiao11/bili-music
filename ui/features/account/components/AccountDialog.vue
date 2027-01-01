<script setup lang="ts">
import { computed, ref, watch } from "vue";
import DsDialog from "../../../shared/DsDialog.vue";
import DsButton from "../../../shared/DsButton.vue";
import Icon from "../../../app/components/Icon.vue";
import type { AccountSnapshot } from "../account-state.ts";
import { resolveVipBadge } from "../account-state.ts";
import type { AccountCallbacks } from "../account-port.ts";
import { formatLocalTime } from "../../../shared/timestamp.ts";
import { isAndroid } from "../../../platform/viewport.ts";

const props = defineProps<{
  account: AccountSnapshot;
  callbacks: AccountCallbacks;
  maskRef?: (element: HTMLDivElement | null) => void;
  /** 本机资料库的数量，可以点进去。 */
  counts: { readonly favorites: number; readonly playlists: number; readonly linked: number };
  onOpen: (target: "favorites" | "playlists" | "folders") => void;
}>();

const android = isAndroid();
const avatarFailed = ref(false);
const replace = ref<"idle" | "confirm" | "approved">("idle");
const locked = computed(() => props.account.status === "locked");
function replaceLogin(): void {
  replace.value = "approved";
  if (android) props.callbacks.webLogin(true);
  else props.callbacks.retryQr(true);
}
watch(() => props.account.profile?.avatarUrl, () => {
  avatarFailed.value = false;
});

const isAuthenticated = computed(() => props.account.status === "authenticated" && props.account.profile !== null);
const vipBadge = computed(() => resolveVipBadge(props.account.profile));
const dialogTitle = computed(() => {
  if (locked.value && replace.value !== "approved") return "读取登录信息";
  if (isAuthenticated.value) return "个人中心";
  if (!android) return "扫码登录 B 站";
  return props.account.status === "authenticated" ? "已登录 B 站" : "登录 B 站";
});
const dialogSubtitle = computed(() =>
  isAuthenticated.value || locked.value
    ? undefined
    : android ? "用上你的收藏夹、点赞投币和 AI 字幕" : "使用哔哩哔哩手机 App 扫码登录以获取更高音质",
);
const qrViewBox = computed(() => {
  const size = props.account.qr.qrSize;
  return size > 0 ? `0 0 ${size} ${size}` : "0 0 33 33";
});

function formatDueDate(timestampMs: number | null | undefined): string {
  if (!timestampMs || !Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return "";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 当前等级内的进度；满级或缺数据时不画进度条。 */
const level = computed(() => {
  const { levelExp: exp, levelMinExp: min, levelNextExp: next } = props.account.profile ?? {};
  if (exp == null) return null;
  if (next == null || next <= exp) return { exp, text: "已满级", ratio: 1 };
  return { exp, text: `还差 ${(next - exp).toLocaleString("zh-CN")} 升到 LV${props.account.profile!.level + 1}`, ratio: Math.max(0, Math.min(1, (exp - (min ?? 0)) / (next - (min ?? 0)))) };
});
const vipDays = computed(() => {
  const due = props.account.profile?.vipDueDate;
  return vipBadge.value && due ? Math.max(0, Math.ceil((due - Date.now()) / 86_400_000)) : null;
});
const health = computed(() => {
  const { health: state, checkedAt } = props.account;
  const label = { ok: "正常", idle: "正常", network_error: "网络不通", restricted: "暂时受限" }[state];
  return { warning: state === "network_error" || state === "restricted", text: checkedAt ? `${label} · ${formatLocalTime(checkedAt)} 检查` : label };
});
// 插槽里的内容要跟父组件同步更新。
const vSync = {};

function onMaskClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    props.callbacks.close();
  }
}
</script>

<template>
  <DsDialog
    id="account-dialog"
    panel-class="settings-panel panel account-dialog-panel"
    :open="true"
    :hidden="false"
    title-id="account-dialog-title"
    :title="dialogTitle"
    subtitle-id="account-dialog-subtitle"
    :subtitle="dialogSubtitle"
    close-button-id="close-account-dialog-button"
    close-label="关闭账号窗口"
    :on-close="callbacks.close"
    :mask-ref="maskRef"
    :revision="`${account.status}|${account.generation}|${account.qr.state}|${account.refreshing}|${replace}`"
    @click="onMaskClick"
  >
    <div v-if="isAuthenticated && account.profile" class="account-dialog-body">
      <div class="account-head">
        <span class="account-avatar" aria-hidden="true">
          <img
            v-if="account.profile.avatarUrl && !avatarFailed"
            :src="account.profile.avatarUrl"
            alt=""
            width="64"
            height="64"
            referrerpolicy="no-referrer"
            @error="avatarFailed = true"
          />
          <Icon v-else name="account" />
        </span>
        <div class="account-profile-meta">
          <strong id="account-dialog-nickname" class="ds-section account-profile-name">{{ account.profile.uname }}</strong>
          <span class="ds-caption account-profile-uid">UID {{ account.profile.mid }}</span>
          <div class="account-badge-row">
            <span v-if="account.profile.seniorMember" class="account-pill ds-micro">硬核会员</span>
            <span id="account-vip-badge" class="account-pill ds-micro" :class="{ 'account-pill--vip': vipBadge }" :data-vip-tier="vipBadge?.tier">
              <Icon v-if="vipBadge" name="vip" />{{ vipBadge?.label ?? "普通会员" }}
            </span>
          </div>
        </div>
      </div>

      <div class="account-level" role="group" aria-label="等级">
        <strong class="ds-body-strong">LV{{ account.profile.level }}</strong>
        <template v-if="level">
          <span class="ds-caption">{{ level.exp.toLocaleString("zh-CN") }}{{ account.profile.levelNextExp ? ` / ${account.profile.levelNextExp.toLocaleString("zh-CN")}` : "" }} 经验</span>
          <span class="ds-caption">{{ level.text }}</span>
          <i class="account-level-bar" aria-hidden="true"><i :style="{ transform: `scaleX(${level.ratio})` }"></i></i>
        </template>
      </div>

      <dl class="account-facts">
        <div v-if="account.profile.coins !== null"><dt class="ds-caption">硬币</dt><dd class="ds-body-strong">{{ account.profile.coins }}</dd></div>
        <div><dt class="ds-caption">大会员</dt><dd class="ds-body-strong">{{ vipDays === null ? "未开通" : `还剩 ${vipDays} 天` }}</dd><small v-if="vipDays !== null" class="ds-micro account-profile-due">{{ formatDueDate(account.profile.vipDueDate) }} 到期</small></div>
        <div><dt class="ds-caption">可用最高音质</dt><dd class="ds-body-strong">{{ vipBadge ? "Hi-Res 无损、杜比" : "高品质" }}</dd><small class="ds-micro">{{ vipBadge ? "视频和设备支持时可用" : "AAC，码率随视频变化" }}</small></div>
      </dl>

      <div class="account-library">
        <DsButton v-sync variant="quiet" @click="onOpen('favorites')"><Icon name="favorite" /><span>我喜欢的</span><b>{{ counts.favorites }}</b></DsButton>
        <DsButton v-sync variant="quiet" @click="onOpen('playlists')"><Icon name="playlists" /><span>我的歌单</span><b>{{ counts.playlists }}</b></DsButton>
        <DsButton v-sync variant="quiet" @click="onOpen('folders')"><Icon name="linked" /><span>已关联</span><b>{{ counts.linked }}</b></DsButton>
      </div>

      <p v-if="account.notice" id="account-health-notice" class="account-dialog-notice ds-caption" :class="{ 'is-warning': health.warning }" role="status" aria-live="polite">{{ account.notice }}</p>
      <p class="account-dialog-hint ds-caption"><span class="account-status" :class="{ 'is-warning': health.warning }">登录状态：{{ health.text }}</span>{{ android ? "凭据加密后只存在这台设备里" : "凭据只存在这台设备的系统钥匙串里" }}，不进备份和云同步。退出登录不会打断当前播放。</p>

      <div class="account-dialog-actions">
        <DsButton v-sync id="account-logout-button" variant="quiet-danger" size="sm" :disabled="account.loggingOut" @click="callbacks.logout()"><Icon name="logOut" />{{ account.loggingOut ? "正在退出…" : "退出登录" }}</DsButton>
        <DsButton v-sync id="account-refresh-button" variant="quiet" size="sm" :disabled="account.refreshing || account.loggingOut" @click="callbacks.refreshProfile()"><Icon name="refresh" />{{ account.refreshing ? "正在刷新…" : "刷新" }}</DsButton>
        <DsButton id="account-open-space" size="sm" @click="callbacks.interactions.link(`https://space.bilibili.com/${account.profile.mid}`)"><Icon name="openExternal" />我的 B 站主页</DsButton>
      </div>
    </div>

    <div v-else-if="locked && replace !== 'approved'" class="account-dialog-body">
      <template v-if="replace === 'confirm'">
        <p class="ds-body" role="alert">重新登录会替换这台设备上原来的登录信息。要继续吗？</p>
        <footer class="library-modal-actions">
          <DsButton id="account-replace-cancel" @click="replace = 'idle'">取消</DsButton>
          <DsButton id="account-replace-confirm" variant="primary" @click="replaceLogin">确认重新登录</DsButton>
        </footer>
      </template>
      <template v-else>
        <p id="account-load-notice" class="account-dialog-notice is-warning ds-body" role="status">{{ account.notice }}</p>
        <footer class="library-modal-actions">
          <DsButton id="account-replace-login" variant="quiet" :disabled="account.refreshing" @click="replace = 'confirm'">重新登录</DsButton>
          <DsButton v-sync id="account-load-retry-button" variant="primary" :disabled="account.refreshing" @click="callbacks.refreshProfile()">{{ account.refreshing ? "正在重试…" : "重试" }}</DsButton>
        </footer>
      </template>
    </div>
    <div v-else class="account-dialog-body">
      <div
        v-if="account.status === 'expired'"
        id="account-expired-banner"
        class="account-dialog-notice is-warning ds-caption"
        role="status"
        aria-live="polite"
      >
        <span>{{ account.notice || (android ? "登录状态已失效，请重新登录。" : "登录状态已失效，请重新扫码登录。") }}</span>
        <DsButton
          id="account-clear-expired-button"
          variant="quiet-danger"
          size="sm"
          :disabled="account.loggingOut"
          @click="callbacks.logout()"
        >
          清除失效登录
        </DsButton>
      </div>
      <div
        v-else-if="account.notice && !locked"
        id="account-load-notice"
        class="account-dialog-notice is-warning ds-caption"
        role="status"
        aria-live="polite"
      >
        <span>{{ account.notice }}</span>
        <DsButton
          id="account-load-retry-button"
          variant="quiet"
          size="sm"
          :disabled="account.refreshing || account.loggingOut"
          @click="callbacks.refreshProfile()"
        >
          {{ account.refreshing ? "正在重试…" : "重试" }}
        </DsButton>
      </div>

      <p v-if="android && account.status === 'authenticated'" class="account-dialog-hint ds-body">已登录，联网后会读取账号资料。</p>
      <template v-else-if="android">
        <p class="account-dialog-hint ds-body">接下来打开的是 B 站官方登录页，用手机号和短信验证码登录就行。号码和验证码只交给 B 站，应用不读取。</p>
        <p v-if="account.qr.message" id="account-login-status" class="account-qr-status is-error ds-body" role="alert">{{ account.qr.message }}</p>
        <DsButton v-sync id="account-web-login" variant="primary" :disabled="account.qr.state === 'loading' || account.loggingOut" @click="callbacks.webLogin(locked)">{{ account.qr.state === "loading" ? "正在登录…" : "打开 B 站登录页" }}</DsButton>
        <p class="account-dialog-hint ds-caption">登录凭据加密后只存在这台设备里，不进备份和云同步。</p>
      </template>
      <template v-else>
      <div id="account-qr-stage" class="account-qr-stage" :data-qr-state="account.qr.state">
        <div class="account-qr-frame" :class="{ 'is-dimmed': account.qr.state === 'expired' || account.qr.state === 'scanned' }">
          <svg
            v-if="account.qr.qrPath && account.qr.qrSize > 0"
            class="account-qr-svg"
            :viewBox="qrViewBox"
            shape-rendering="crispEdges"
            role="img"
            aria-label="B 站扫码登录二维码"
          >
            <path :d="account.qr.qrPath" fill="currentColor" />
          </svg>
          <div v-else class="account-qr-placeholder" aria-hidden="true">
            <Icon v-if="account.qr.state === 'loading'" name="loading" class="account-spin" />
            <Icon v-else-if="account.qr.state === 'authenticated'" name="success" />
            <Icon v-else-if="account.qr.state === 'restricted' || account.qr.state === 'error'" name="warning" />
            <Icon v-else name="qrCode" />
          </div>

          <div v-if="account.qr.state === 'scanned'" class="account-qr-overlay">
            <Icon name="success" />
            <strong class="ds-body-strong">已扫码</strong>
            <span class="ds-caption">请在手机上确认</span>
          </div>

          <div v-else-if="account.qr.state === 'expired'" class="account-qr-overlay">
            <strong class="ds-body-strong">二维码已过期</strong>
            <DsButton id="account-qr-refresh-button" variant="primary" size="sm" @click="callbacks.retryQr(locked)">
              刷新二维码
            </DsButton>
          </div>
        </div>

        <p
          id="account-qr-status"
          class="account-qr-status ds-body"
          :class="{ 'is-error': account.qr.state === 'restricted' || account.qr.state === 'error' }"
          role="status"
          aria-live="polite"
        >
          {{ account.qr.message || (account.status === "authenticated" ? "已登录，正在等待账号资料" : "请使用哔哩哔哩 App 扫码登录") }}
        </p>

        <div
          v-if="account.qr.state === 'restricted' || account.qr.state === 'error'"
          class="account-qr-retry-row"
        >
          <DsButton id="account-qr-retry-button" variant="primary" size="sm" @click="callbacks.retryQr(locked)">
            重新生成二维码
          </DsButton>
        </div>

        <div
          v-else-if="account.qr.state === 'waiting' || account.qr.state === 'scanned'"
          class="account-qr-retry-row"
        >
          <DsButton id="account-qr-manual-refresh" variant="quiet" size="sm" @click="callbacks.retryQr(locked)">
            <Icon name="refresh" />
            <span>刷新二维码</span>
          </DsButton>
        </div>
      </div>

      <p class="account-dialog-hint ds-caption">
        打开哔哩哔哩手机 App 扫一扫即可登录；关闭本窗口或二维码过期后将自动停止轮询。
      </p>
      </template>
    </div>
  </DsDialog>
</template>
