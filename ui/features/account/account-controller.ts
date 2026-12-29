import { readApplicationStore } from "../../store/application-store.ts";
import { isAndroid } from "../../platform/viewport.ts";
import { installAccountCallbacks } from "./account-port.ts";

const QR_POLL_INTERVAL_MS = 2_000;

let pollTimer = 0;
let polling = false;
let escapeInstalled = false;
let returnFocusTarget: HTMLElement | null = null;
let accountDialogHost: HTMLDivElement | null = null;

function bindAccountDialogRef(element: HTMLDivElement | null): void {
  accountDialogHost = element;
}

function stopQrPolling(): void {
  if (pollTimer) {
    window.clearTimeout(pollTimer);
    pollTimer = 0;
  }
  polling = false;
}

function handleAccountEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  const state = readApplicationStore().getState().account;
  if (!state.dialogOpen) return;
  event.preventDefault();
  event.stopPropagation();
  closeAccountDialog(true);
}

function installEscapeListener(): void {
  if (escapeInstalled) return;
  escapeInstalled = true;
  window.addEventListener("keydown", handleAccountEscape, true);
}

function removeEscapeListener(): void {
  if (!escapeInstalled) return;
  escapeInstalled = false;
  window.removeEventListener("keydown", handleAccountEscape, true);
}

async function beginQrSession(replaceLocked = false): Promise<void> {
  // 手机没法扫自己的屏幕，由窗口里的按钮打开 B 站登录页。
  if (isAndroid()) return;
  stopQrPolling();
  const store = readApplicationStore();
  if ((store.getState().account.status === "locked") !== replaceLocked) return;
  const started = await store.actions.account.startQrLogin();
  if (!started.ok) return;
  const { key, epoch, qrSeq } = started;
  const schedule = () => {
    stopQrPolling();
    const current = store.getState().account;
    if (!current.dialogOpen || current.epoch !== epoch || current.qr.key !== key) return;
    pollTimer = window.setTimeout(() => {
      pollTimer = 0;
      void tick();
    }, QR_POLL_INTERVAL_MS);
  };
  const tick = async () => {
    if (polling) return;
    polling = true;
    try {
      const outcome = await store.actions.account.pollQrOnce(key, epoch, qrSeq, replaceLocked);
      if (outcome === "waiting" || outcome === "scanned" || outcome === "error") {
        schedule();
      } else if (outcome !== "stopped") {
        // 过期会话的迟到结果不能停掉新二维码的轮询。
        stopQrPolling();
      }
    } finally {
      polling = false;
    }
  };
  schedule();
}

function openAccountDialog(): void {
  const store = readApplicationStore();
  const before = store.getState().account;
  if (!before.dialogOpen) {
    returnFocusTarget = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  store.actions.account.openDialog();
  installEscapeListener();
  queueMicrotask(() => {
    const closeButton = accountDialogHost?.querySelector<HTMLButtonElement>("#close-account-dialog-button");
    closeButton?.focus({ preventScroll: true });
  });
  const current = store.getState().account;
  if (current.status === "locked") { stopQrPolling(); return; }
  if (current.status === "authenticated" || (current.status === "guest" && current.notice)) {
    stopQrPolling();
    void refreshAccountProfile();
  } else {
    void beginQrSession();
  }
}

function closeAccountDialog(restoreFocus = true): void {
  stopQrPolling();
  removeEscapeListener();
  readApplicationStore().actions.account.closeDialog();
  if (restoreFocus && returnFocusTarget?.isConnected) {
    returnFocusTarget.focus({ preventScroll: true });
  }
  returnFocusTarget = null;
}

async function refreshAccountProfile(): Promise<void> {
  const store = readApplicationStore();
  await store.actions.account.refreshProfile();
  const current = store.getState().account;
  if (current.dialogOpen && current.status !== "authenticated" && current.status !== "locked" && current.qr.state === "idle") await beginQrSession();
}

async function logoutAccount(): Promise<void> {
  stopQrPolling();
  const loggedOut = await readApplicationStore().actions.account.logout();
  if (loggedOut) {
    removeEscapeListener();
    if (returnFocusTarget?.isConnected) {
      returnFocusTarget.focus({ preventScroll: true });
    }
    returnFocusTarget = null;
  }
}

async function initializeAccountOnStartup(): Promise<void> {
  const store = readApplicationStore();
  const loaded = await store.actions.account.hydrateStatus();
  if (!loaded) return;
  const state = store.getState().account;
  if (state.status !== "guest" && state.status !== "locked") {
    await refreshAccountProfile();
    retryProfileWhenOnline();
  }
}

// 离线启动拿不到账号资料，联网后补取，否则收藏夹和关联歌单会一直停用。
function retryProfileWhenOnline(): void {
  const store = readApplicationStore();
  const missing = () => {
    const { status, profile } = store.getState().account;
    return status === "authenticated" && !profile;
  };
  if (!missing()) return;
  window.addEventListener("online", () => {
    if (missing()) void refreshAccountProfile().then(retryProfileWhenOnline);
  }, { once: true });
}

function installAccountController(): void {
  installAccountCallbacks({
    open: openAccountDialog,
    close: () => closeAccountDialog(true),
    refreshProfile: () => { void refreshAccountProfile(); },
    retryQr: replace => { void beginQrSession(replace); },
    webLogin: replace => { void readApplicationStore().actions.account.webLogin(replace); },
    logout: () => { void logoutAccount(); },
  });
}

export {
  QR_POLL_INTERVAL_MS,
  bindAccountDialogRef,
  closeAccountDialog,
  initializeAccountOnStartup,
  installAccountController,
  logoutAccount,
  openAccountDialog,
  refreshAccountProfile,
};
