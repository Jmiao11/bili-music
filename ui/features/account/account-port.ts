type AccountCallbacks = {
  open(): void;
  close(): void;
  refreshProfile(): void;
  retryQr(): void;
  logout(): void;
};

const accountHandlers: Partial<AccountCallbacks> = {};
const accountCallbacks = Object.freeze<AccountCallbacks>({
  open: () => accountHandlers.open?.(),
  close: () => accountHandlers.close?.(),
  refreshProfile: () => accountHandlers.refreshProfile?.(),
  retryQr: () => accountHandlers.retryQr?.(),
  logout: () => accountHandlers.logout?.(),
});

function installAccountCallbacks(next: Partial<AccountCallbacks>): void {
  Object.assign(accountHandlers, next);
}

export { accountCallbacks, installAccountCallbacks };
export type { AccountCallbacks };
