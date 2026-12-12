import type { headerCallbacks as implementation } from "./header-discovery.ts";

let headerCallbacks: typeof implementation | null = null;
function installHeaderDiscovery(callbacks: typeof implementation): void {
  headerCallbacks = callbacks;
}

export { headerCallbacks, installHeaderDiscovery };
