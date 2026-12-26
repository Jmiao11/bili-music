import { readApplicationStore } from "../../store/application-store.ts";
import type { InteractionCallbacks } from "../interactions/interaction-state.ts";

type AccountCallbacks = {
  readonly interactions: InteractionCallbacks;
  open(): void;
  close(): void;
  refreshProfile(): void;
  retryQr(): void;
  webLogin(): void;
  logout(): void;
};

const accountHandlers: Partial<AccountCallbacks> = {};
const accountCallbacks = Object.freeze<AccountCallbacks>({
  get interactions() { return readApplicationStore().actions.interactions; },
  open: () => accountHandlers.open?.(),
  close: () => accountHandlers.close?.(),
  refreshProfile: () => accountHandlers.refreshProfile?.(),
  retryQr: () => accountHandlers.retryQr?.(),
  webLogin: () => accountHandlers.webLogin?.(),
  logout: () => accountHandlers.logout?.(),
});

function installAccountCallbacks(next: Partial<AccountCallbacks>): void {
  Object.assign(accountHandlers, next);
}

export { accountCallbacks, installAccountCallbacks };
export type { AccountCallbacks };
