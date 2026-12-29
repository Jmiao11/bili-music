import type { DeepReadonly } from "../../store/state-store.ts";

type AccountCommand =
  | "get_account_status"
  | "refresh_account_profile"
  | "account_qr_generate"
  | "account_qr_poll"
  | "account_web_login"
  | "account_logout";

type AccountAdapter = {
  invoke: <K extends AccountCommand>(command: K, ...args: CommandArguments<K>) => Promise<CommandMap[K]["result"]>;
  report: (level: "warn" | "error", message: string, error: unknown) => void;
};

const QR_RETRYING = "暂时无法查询扫码状态，正在重试…";

type QrUiState = "idle" | "loading" | "waiting" | "scanned" | "authenticated" | "expired" | "restricted" | "error";

type QrSessionState = {
  state: QrUiState;
  key: string | null;
  qrSize: number;
  qrPath: string;
  message: string;
};

type AccountState = {
  epoch: number;
  generation: number;
  status: CommandContract.AccountAuthStatus;
  profile: CommandContract.AccountProfile | null;
  health: CommandContract.AccountSyncHealth;
  notice: string | null;
  activePlaybackSource: string;
  cookiesFileState: CommandContract.CookiesFileState;
  checkedAt: number | null;
  loaded: boolean;
  refreshing: boolean;
  loggingOut: boolean;
  dialogOpen: boolean;
  qr: QrSessionState;
};

type AccountSnapshot = DeepReadonly<AccountState>;
type VipBadgeTier = "vip" | "annual" | "ten_annual" | "hundred_annual";
type VipBadge = { readonly tier: VipBadgeTier; readonly label: string };

function emptyQrState(): QrSessionState {
  return { state: "idle", key: null, qrSize: 0, qrPath: "", message: "" };
}

function initialAccountState(): AccountState {
  return {
    epoch: 0,
    generation: 0,
    status: "guest",
    profile: null,
    health: "idle",
    notice: null,
    activePlaybackSource: "guest",
    cookiesFileState: "missing",
    checkedAt: null,
    loaded: false,
    refreshing: false,
    loggingOut: false,
    dialogOpen: false,
    qr: emptyQrState(),
  };
}

function cloneProfile(profile: CommandContract.AccountProfile | null): CommandContract.AccountProfile | null {
  return profile ? { ...profile } : null;
}

function isRestrictedError(error: unknown): boolean {
  const text = String(error ?? "").toLowerCase();
  return text.includes("412") || text.includes("-352") || text.includes("v_voucher") || text.includes("受限") || text.includes("风控") || text.includes("验证码");
}

function resolveVipBadge(profile: DeepReadonly<CommandContract.AccountProfile> | null | undefined): VipBadge | null {
  if (!profile?.vipActive) return null;
  const theme = (profile.vipTheme ?? "").trim().toLowerCase();
  const label = (profile.vipLabel ?? "").trim();
  if (theme.includes("hundred_annual") || label.includes("百年")) {
    return { tier: "hundred_annual", label: label || "百年大会员" };
  }
  if (theme.includes("ten_annual") || label.includes("十年")) {
    return { tier: "ten_annual", label: label || "十年大会员" };
  }
  if (theme === "annual_vip" || label.includes("年度") || profile.vipType === 2) {
    return { tier: "annual", label: label || "年度大会员" };
  }
  return { tier: "vip", label: label || "大会员" };
}

function accountErrorText(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const trimmed = raw.trim();
  if (!trimmed || /SESSDATA|bili_jct|refresh_token|buvid3|buvid4|b_nut/i.test(trimmed)) return fallback;
  return trimmed;
}

function createAccountActions(
  read: () => AccountSnapshot,
  commit: (next: AccountSnapshot) => void,
  adapter: AccountAdapter,
) {
  let activeQrSeq = 0;

  function patch(fields: Partial<AccountSnapshot>): void {
    commit({ ...read(), ...fields });
  }

  function applyView(
    view: CommandContract.AccountStatusView,
    options: { expectedEpoch?: number; refreshing?: boolean; loggingOut?: boolean; qr?: QrSessionState; dialogOpen?: boolean } = {},
  ): boolean {
    if (!view || typeof view !== "object" || typeof view.generation !== "number") return false;
    const current = read();
    if (options.expectedEpoch !== undefined && options.expectedEpoch !== current.epoch) return false;
    if (view.generation < current.generation) return false;
    const identityChanged = view.generation > current.generation;
    const nextEpoch = identityChanged ? current.epoch + 1 : current.epoch;
    if (identityChanged) activeQrSeq += 1;
    commit({
      ...current,
      epoch: nextEpoch,
      generation: view.generation,
      status: view.status,
      profile: cloneProfile(view.profile),
      health: view.health,
      notice: view.notice ?? null,
      activePlaybackSource: view.activePlaybackSource,
      cookiesFileState: view.cookiesFileState,
      checkedAt: view.checkedAt ?? null,
      loaded: true,
      ...(options.refreshing !== undefined ? { refreshing: options.refreshing } : {}),
      ...(options.loggingOut !== undefined ? { loggingOut: options.loggingOut } : {}),
      ...(options.dialogOpen !== undefined ? { dialogOpen: options.dialogOpen } : {}),
      ...(options.qr !== undefined ? { qr: options.qr } : {}),
    });
    return true;
  }

  async function hydrateStatus(): Promise<boolean> {
    const startedEpoch = read().epoch;
    try {
      const view = await adapter.invoke("get_account_status");
      return applyView(view, { expectedEpoch: startedEpoch });
    } catch (error) {
      adapter.report("warn", "get_account_status failed:", error);
      return false;
    }
  }

  async function refreshProfile(): Promise<boolean> {
    const startedEpoch = read().epoch;
    if (read().refreshing) return false;
    patch({ refreshing: true });
    try {
      const view = await adapter.invoke("refresh_account_profile");
      return applyView(view, { expectedEpoch: startedEpoch, refreshing: false });
    } catch (error) {
      if (read().epoch !== startedEpoch) return false;
      const restricted = isRestrictedError(error);
      patch({
        refreshing: false,
        health: restricted ? "restricted" : "network_error",
        notice: restricted ? "账号状态刷新暂时受限，请稍后再试" : "网络异常，暂未能刷新账号状态",
      });
      adapter.report("warn", "refresh_account_profile failed:", error);
      return false;
    }
  }

  function openDialog(): void {
    const current = read();
    if (current.dialogOpen) return;
    patch({
      dialogOpen: true,
      qr: current.status === "authenticated" ? emptyQrState() : current.qr,
    });
  }

  function closeDialog(): void {
    activeQrSeq += 1;
    const current = read();
    if (!current.dialogOpen && current.qr.state === "idle") return;
    patch({ dialogOpen: false, qr: emptyQrState() });
  }

  async function startQrLogin(): Promise<{ ok: true; key: string; epoch: number; qrSeq: number } | { ok: false }> {
    const startedEpoch = read().epoch;
    const qrSeq = ++activeQrSeq;
    patch({
      qr: { state: "loading", key: null, qrSize: 0, qrPath: "", message: "正在生成二维码…" },
    });
    try {
      const session = await adapter.invoke("account_qr_generate");
      const current = read();
      if (!current.dialogOpen || current.epoch !== startedEpoch || qrSeq !== activeQrSeq) {
        return { ok: false };
      }
      patch({
        qr: {
          state: "waiting",
          key: session.key,
          qrSize: session.qrSize,
          qrPath: session.qrPath,
          message: "请使用哔哩哔哩 App 扫码登录",
        },
      });
      return { ok: true, key: session.key, epoch: startedEpoch, qrSeq };
    } catch (error) {
      const current = read();
      if (!current.dialogOpen || current.epoch !== startedEpoch || qrSeq !== activeQrSeq) {
        return { ok: false };
      }
      const restricted = isRestrictedError(error);
      patch({
        qr: {
          state: restricted ? "restricted" : "error",
          key: null,
          qrSize: 0,
          qrPath: "",
          message: restricted ? "当前请求暂时受限，请稍后再试" : accountErrorText(error, "二维码生成失败，请重试"),
        },
      });
      adapter.report("warn", "account_qr_generate failed:", error);
      return { ok: false };
    }
  }

  async function pollQrOnce(
    key: string,
    expectedEpoch: number,
    expectedQrSeq: number,
    replaceLocked = false,
  ): Promise<CommandContract.QrPollStatus | "stopped"> {
    const before = read();
    if (!before.dialogOpen || before.epoch !== expectedEpoch || expectedQrSeq !== activeQrSeq || before.qr.key !== key) {
      return "stopped";
    }
    try {
      const result = await adapter.invoke("account_qr_poll", replaceLocked ? { key, replaceLocked } : { key });
      const current = read();
      if (result.status === "authenticated" && result.account) {
        if (result.account.generation < current.generation) return "stopped";
        const keepOpen = current.dialogOpen && expectedQrSeq === activeQrSeq;
        applyView(result.account, {
          refreshing: false,
          qr: keepOpen
            ? { state: "authenticated", key: null, qrSize: 0, qrPath: "", message: result.message || "登录成功" }
            : emptyQrState(),
        });
        return "authenticated";
      }
      if (!current.dialogOpen || current.epoch !== expectedEpoch || expectedQrSeq !== activeQrSeq || current.qr.key !== key) {
        return "stopped";
      }
      if (result.status === "expired") {
        patch({ qr: { ...current.qr, state: "expired", message: result.message || "二维码已过期，请刷新重试" } });
        return "expired";
      }
      if (result.status === "restricted") {
        patch({ qr: { ...current.qr, state: "restricted", message: result.message || "当前请求暂时受限，请稍后再试" } });
        return "restricted";
      }
      if (result.status === "scanned") {
        patch({ qr: { ...current.qr, state: "scanned", message: result.message || "已扫码，请在手机上确认登录" } });
        return "scanned";
      }
      if (result.status === "waiting") {
        patch({ qr: { ...current.qr, state: "waiting", message: result.message || "请使用哔哩哔哩 App 扫码登录" } });
        return "waiting";
      }
      // 二维码仍有效，保留当前状态继续轮询。
      patch({ qr: { ...current.qr, message: QR_RETRYING } });
      return "error";
    } catch (error) {
      const current = read();
      if (!current.dialogOpen || current.epoch !== expectedEpoch || expectedQrSeq !== activeQrSeq || current.qr.key !== key) {
        return "stopped";
      }
      const restricted = isRestrictedError(error);
      patch({
        qr: {
          ...current.qr,
          ...(restricted ? { state: "restricted" as const } : {}),
          message: restricted ? "当前请求暂时受限，请稍后再试" : QR_RETRYING,
        },
      });
      adapter.report("warn", "account_qr_poll failed:", error);
      return restricted ? "restricted" : "error";
    }
  }

  /** 手机：交给系统打开 B 站登录页，等它返回。中途关掉不算错误。 */
  async function webLogin(replaceLocked = false): Promise<void> {
    if ((read().status === "locked") !== replaceLocked) return;
    if (read().qr.state === "loading") return;
    const seq = ++activeQrSeq;
    patch({ qr: { ...emptyQrState(), state: "loading" } });
    let qr = emptyQrState();
    try {
      const view = await adapter.invoke("account_web_login", replaceLocked ? { replaceLocked } : undefined);
      if (view) applyView(view, { refreshing: false, qr });
    } catch (error) {
      const restricted = isRestrictedError(error);
      qr = { ...qr, state: restricted ? "restricted" : "error", message: accountErrorText(error, "登录失败，请重试") };
      adapter.report("warn", "account_web_login failed:", error);
    }
    if (seq === activeQrSeq) patch({ qr });
  }

  async function logout(): Promise<boolean> {
    const current = read();
    if (current.loggingOut) return false;
    activeQrSeq += 1;
    const nextEpoch = current.epoch + 1;
    patch({ epoch: nextEpoch, loggingOut: true, refreshing: false, qr: emptyQrState() });
    try {
      const view = await adapter.invoke("account_logout");
      applyView(view, { expectedEpoch: nextEpoch, loggingOut: false, dialogOpen: false, qr: emptyQrState() });
      return true;
    } catch (error) {
      if (read().epoch === nextEpoch) {
        patch({ loggingOut: false, notice: accountErrorText(error, "退出登录失败，请重试") });
      }
      adapter.report("error", "account_logout failed:", error);
      return false;
    }
  }

  return {
    applyView,
    hydrateStatus,
    refreshProfile,
    openDialog,
    closeDialog,
    startQrLogin,
    pollQrOnce,
    webLogin,
    logout,
  };
}

function accountMid(account: AccountSnapshot): number | undefined {
  if (account.status === "authenticated" && !account.loggingOut) return account.profile?.mid;
}

function accountIdentity(account: AccountSnapshot): string {
  const mid = accountMid(account);
  return mid === undefined ? "" : `${mid}:${account.generation}:${account.epoch}`;
}

export { accountMid, accountIdentity, createAccountActions, initialAccountState, resolveVipBadge };
export type { AccountAdapter, AccountCommand, AccountSnapshot, AccountState, QrUiState, VipBadge, VipBadgeTier };
