import { refreshPresentation } from "../../app/presentation-refresh.ts";
import type { ApplicationSnapshot, ApplicationStore } from "../../store/application-store.ts";

type TrackSelectionMode = "none" | "desktop" | "mobile";
export type TrackSelectionState = Readonly<{
  scope: string;
  keys: ReadonlySet<string>;
  anchor: number;
  mode: TrackSelectionMode;
  explicit: boolean;
}>;

const emptySelection: TrackSelectionState = Object.freeze({
  scope: "",
  keys: new Set<string>(),
  anchor: -1,
  mode: "none",
  explicit: false,
});

let current: TrackSelectionState = emptySelection;
let listenersInstalled = false;
let blankClickListener: ((event: MouseEvent) => void) | null = null;
const selectionSurfaces = ".track-row, .queue-parent, .track-batch-bar, .track-context-menu";
const blankClickExclusions = selectionSurfaces + ", .player-bar, button, a, input, select, textarea, summary, label, [role='button'], [role='tab'], [role='menuitem'], [role='dialog']";

function readTrackSelection(scope?: string): TrackSelectionState {
  if (scope !== undefined && current.scope !== scope) return emptySelection;
  return current;
}

function onDocumentClick(event: MouseEvent): void {
  if (!current.keys.size) return;
  // Vue may replace the clicked node while the click bubbles; the dispatch path keeps its original ancestors.
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  const target = typeof Element !== "undefined" && event.target instanceof Element ? event.target : null;
  if (path.some(node => node instanceof Element && node.matches(blankClickExclusions)) || target?.closest(blankClickExclusions)) return;
  clearTrackSelection();
}

function syncBlankClickListener(): void {
  if (typeof document === "undefined") return;
  if (current.keys.size > 0 && !blankClickListener) {
    blankClickListener = onDocumentClick;
    document.addEventListener("click", blankClickListener);
  } else if (!current.keys.size && blankClickListener) {
    document.removeEventListener("click", blankClickListener);
    blankClickListener = null;
  }
}

function isTrackSelectionBatchVisible(scope: string): boolean {
  if (current.scope !== scope) return false;
  return current.mode === "mobile"
    ? current.keys.size > 0
    : current.keys.size >= 2 || (current.explicit && current.keys.size >= 1);
}

function setSelection(next: TrackSelectionState): void {
  if (
    next.scope === current.scope &&
    next.anchor === current.anchor &&
    next.mode === current.mode &&
    next.explicit === current.explicit &&
    next.keys.size === current.keys.size &&
    [...next.keys].every(key => current.keys.has(key))
  ) {
    return;
  }
  current = next;
  syncBlankClickListener();
  refreshPresentation();
}

function clearTrackSelection(): void {
  if (current === emptySelection) return;
  current = emptySelection;
  syncBlankClickListener();
  refreshPresentation();
}

function selectTrackRow(
  scope: string,
  orderedKeys: readonly string[],
  key: string,
  index: number,
  modifiers: { ctrl: boolean; shift: boolean },
): void {
  if (!key || index < 0) return;
  const sameScope = current.scope === scope;
  if (modifiers.shift && sameScope && current.anchor >= 0 && orderedKeys.length) {
    const start = Math.max(0, Math.min(current.anchor, index));
    const end = Math.min(orderedKeys.length - 1, Math.max(current.anchor, index));
    const nextKeys = modifiers.ctrl ? new Set(current.keys) : new Set<string>();
    for (let i = start; i <= end; i++) {
      if (orderedKeys[i]) nextKeys.add(orderedKeys[i]);
    }
    setSelection({ scope, keys: nextKeys, anchor: current.anchor, mode: "desktop", explicit: true });
    return;
  }
  if (modifiers.ctrl || modifiers.shift) {
    const nextKeys = sameScope ? new Set(current.keys) : new Set<string>();
    if (nextKeys.has(key)) nextKeys.delete(key);
    else nextKeys.add(key);
    if (!nextKeys.size) {
      clearTrackSelection();
      return;
    }
    setSelection({ scope, keys: nextKeys, anchor: index, mode: "desktop", explicit: true });
    return;
  }
  setSelection({ scope, keys: new Set([key]), anchor: index, mode: "desktop", explicit: false });
}

function enterMobileTrackSelection(scope: string, key: string, index: number): void {
  if (!key || index < 0) return;
  setSelection({ scope, keys: new Set([key]), anchor: index, mode: "mobile", explicit: true });
}

function toggleMobileTrackSelection(scope: string, key: string, index: number): void {
  if (!key || index < 0) return;
  const nextKeys = current.scope === scope ? new Set(current.keys) : new Set<string>();
  if (nextKeys.has(key)) nextKeys.delete(key);
  else nextKeys.add(key);
  if (!nextKeys.size) {
    clearTrackSelection();
    return;
  }
  setSelection({ scope, keys: nextKeys, anchor: index, mode: "mobile", explicit: true });
}

function pruneTrackSelection(scope: string, validKeys: ReadonlySet<string>): void {
  if (current.scope !== scope || !current.keys.size) return;
  const nextKeys = new Set<string>();
  for (const key of current.keys) {
    if (validKeys.has(key)) nextKeys.add(key);
  }
  if (nextKeys.size === current.keys.size) return;
  if (!nextKeys.size) {
    current = emptySelection;
    syncBlankClickListener();
    return;
  }
  current = { ...current, keys: nextKeys };
}

function activePageSignature(state: ApplicationSnapshot): string {
  const view = state.settings.session.panelOpen
    ? "settings"
    : state.collection.active
      ? `collection:${state.collection.requestVersion}`
      : state.settings.session.currentView ?? "home";
  if (current.mode === "mobile") {
    if (state.playbackDisplay.presentation.immersiveOpen) return "immersive";
    if (view === "home") return state.home.channelDetail ? `channel:${state.home.channel}` : `home:${state.home.view.section}`;
  }
  if (view === "playlists") {
    return `playlists:${state.library.view.playlistDetail ? state.library.selectedPlaylistId : "overview"}`;
  }
  if (view === "search") return `search:${state.search.displayed.version}`;
  return view;
}

function installTrackSelection(store: ApplicationStore): void {
  if (listenersInstalled) return;
  listenersInstalled = true;
  let previous = store.getState();
  store.subscribe(state => {
    const before = previous;
    previous = state;
    if (!current.scope || current.scope === "queue" || activePageSignature(state) === activePageSignature(before)) return;
    // 根订阅已经渲染过这次导航，触屏的批量条还会挡住底部导航。
    if (current.mode === "mobile") return clearTrackSelection();
    current = emptySelection;
    syncBlankClickListener();
  });
}

function resetTrackSelectionForTests(): void {
  current = emptySelection;
  syncBlankClickListener();
  listenersInstalled = false;
}

export {
  clearTrackSelection,
  enterMobileTrackSelection,
  installTrackSelection,
  isTrackSelectionBatchVisible,
  pruneTrackSelection,
  readTrackSelection,
  resetTrackSelectionForTests,
  selectTrackRow,
  toggleMobileTrackSelection,
};
