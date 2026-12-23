<script setup lang="ts">
import { computed, ref, watch } from "vue";
import DsDialog from "../../../shared/DsDialog.vue";
import DsButton from "../../../shared/DsButton.vue";
import Icon from "../../../app/components/Icon.vue";
import type { DynamicBackgroundPresentation } from "../../settings/dynamic-background.ts";
import type { AccountSnapshot } from "../account-state.ts";
import { resolveVipBadge } from "../account-state.ts";
import type { AccountCallbacks } from "../account-port.ts";

const props = defineProps<{
  account: AccountSnapshot;
  callbacks: AccountCallbacks;
  maskRef?: (element: HTMLDivElement | null) => void;
  coverColor?: string;
  surfaceStyle?: Readonly<Record<string, string>>;
  showBackdrop?: boolean;
  background?: DynamicBackgroundPresentation;
  onGeometry?: (element: HTMLElement) => () => void;
}>();

const avatarFailed = ref(false);
watch(() => props.account.profile?.avatarUrl, () => {
  avatarFailed.value = false;
});

const isAuthenticated = computed(() => props.account.status === "authenticated" && props.account.profile !== null);
const vipBadge = computed(() => resolveVipBadge(props.account.profile));
const dialogTitle = computed(() => (isAuthenticated.value ? "B 站账号" : "扫码登录 B 站"));
const dialogSubtitle = computed(() =>
  isAuthenticated.value
    ? "登录后可使用高音质、收藏夹和视频互动，搜索保持游客身份"
    : "使用哔哩哔哩手机 App 扫码登录以获取更高音质",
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
    :cover-color="coverColor"
    :surface-style="surfaceStyle"
    :show-backdrop="showBackdrop"
    :background="background"
    :on-geometry="onGeometry"
    :mask-ref="maskRef"
    :revision="`${account.status}|${account.generation}|${account.qr.state}|${account.refreshing}`"
    @click="onMaskClick"
  >
    <div v-if="isAuthenticated && account.profile" class="account-dialog-body">
      <div class="account-profile-card">
        <span class="account-avatar" aria-hidden="true">
          <img
            v-if="account.profile.avatarUrl && !avatarFailed"
            :src="account.profile.avatarUrl"
            alt=""
            width="56"
            height="56"
            referrerpolicy="no-referrer"
            @error="avatarFailed = true"
          />
          <Icon v-else name="user" :size="24" />
        </span>
        <div class="account-profile-meta">
          <strong id="account-dialog-nickname" class="ds-body-strong account-profile-name">{{ account.profile.uname }}</strong>
          <span class="ds-caption account-profile-uid">UID {{ account.profile.mid }}</span>
          <div class="account-badge-row">
            <span class="account-pill ds-micro">LV{{ account.profile.level }}</span>
            <span v-if="account.profile.seniorMember" class="account-pill ds-micro">硬核会员</span>
            <span
              v-if="vipBadge"
              id="account-vip-badge"
              class="account-pill account-pill--vip ds-micro"
              :data-vip-tier="vipBadge.tier"
            >
              <Icon name="crown" :size="12" />
              <span>{{ vipBadge.label }}</span>
            </span>
            <span v-else id="account-vip-badge" class="account-pill ds-micro">普通会员</span>
          </div>
          <span
            v-if="vipBadge && formatDueDate(account.profile.vipDueDate)"
            class="ds-caption account-profile-due"
          >
            大会员有效期至 {{ formatDueDate(account.profile.vipDueDate) }}
          </span>
        </div>
      </div>

      <p
        v-if="account.notice"
        id="account-health-notice"
        class="account-dialog-notice ds-caption"
        :class="{ 'is-warning': account.health === 'restricted' || account.health === 'network_error' }"
        role="status"
        aria-live="polite"
      >
        {{ account.notice }}
      </p>

      <p class="account-dialog-hint ds-caption">
        凭据仅保存在当前设备的系统钥匙串中，不参与导出备份与云同步。退出登录不会打断当前播放。
      </p>

      <div class="account-dialog-actions">
        <DsButton
          id="account-refresh-button"
          variant="quiet"
          size="sm"
          :disabled="account.refreshing || account.loggingOut"
          @click="callbacks.refreshProfile()"
        >
          <Icon name="refresh" :size="14" />
          <span>{{ account.refreshing ? "正在刷新…" : "刷新状态" }}</span>
        </DsButton>
        <DsButton
          id="account-logout-button"
          variant="quiet-danger"
          size="sm"
          :disabled="account.loggingOut"
          @click="callbacks.logout()"
        >
          <Icon name="logOut" :size="14" />
          <span>{{ account.loggingOut ? "正在退出…" : "退出登录" }}</span>
        </DsButton>
      </div>
    </div>

    <div v-else class="account-dialog-body">
      <div
        v-if="account.status === 'expired'"
        id="account-expired-banner"
        class="account-dialog-notice is-warning ds-caption"
        role="status"
        aria-live="polite"
      >
        <span>{{ account.notice || "登录状态已失效，请重新扫码登录。" }}</span>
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
        v-else-if="account.notice"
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
            <Icon v-if="account.qr.state === 'loading'" name="loader" :size="28" class="account-spin" />
            <Icon v-else-if="account.qr.state === 'authenticated'" name="checkCircle" :size="32" />
            <Icon v-else-if="account.qr.state === 'restricted' || account.qr.state === 'error'" name="alertCircle" :size="28" />
            <Icon v-else name="qrCode" :size="28" />
          </div>

          <div v-if="account.qr.state === 'scanned'" class="account-qr-overlay">
            <Icon name="checkCircle" :size="26" />
            <strong class="ds-body-strong">已扫码</strong>
            <span class="ds-caption">请在手机上确认</span>
          </div>

          <div v-else-if="account.qr.state === 'expired'" class="account-qr-overlay">
            <strong class="ds-body-strong">二维码已过期</strong>
            <DsButton id="account-qr-refresh-button" variant="primary" size="sm" @click="callbacks.retryQr()">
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
          <DsButton id="account-qr-retry-button" variant="primary" size="sm" @click="callbacks.retryQr()">
            重新生成二维码
          </DsButton>
        </div>

        <div
          v-else-if="account.qr.state === 'waiting' || account.qr.state === 'scanned'"
          class="account-qr-retry-row"
        >
          <DsButton id="account-qr-manual-refresh" variant="quiet" size="sm" @click="callbacks.retryQr()">
            <Icon name="refresh" :size="14" />
            <span>刷新二维码</span>
          </DsButton>
        </div>
      </div>

      <p class="account-dialog-hint ds-caption">
        打开哔哩哔哩手机 App 扫一扫即可登录；关闭本窗口或二维码过期后将自动停止轮询。
      </p>
    </div>
  </DsDialog>
</template>
