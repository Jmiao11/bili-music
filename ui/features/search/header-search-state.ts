import type { DeepReadonly } from "../../store/state-store.ts";
import { DEFAULT_MUSIC_TIDS, searchRestrictionMessage, searchRestrictionSeconds } from "./search-state.ts";
import { isBvId, normalizeTrack } from "../../shared/track-utils.ts";

type SearchTab = "all" | "songs" | "artists" | "playlists" | "videos";
type PillEvent = {
  kind: "resume" | "loading" | "success" | "warning";
  text: string;
  duration: number;
  action?: "resume" | "retry";
};
type HeaderSearchState = {
  ready: boolean;
  open: boolean;
  query: string;
  tab: SearchTab;
  selected: number;
  results: CommandContract.SearchVideo[];
  loading: boolean;
  error: string;
  pill: PillEvent | null;
  pillText: string;
};
type HeaderSearchSnapshot = DeepReadonly<HeaderSearchState>;
type HeaderAdapter = {
  now: () => number;
  setTimeout: (task: () => void, delay: number) => number;
  clearTimeout: (timer: number) => void;
  search: (keyword: string) => Promise<CommandContract.SearchVideo[]>;
  searchCooldown: () => number;
};

function initialHeaderSearch(): HeaderSearchState {
  return { ready: false, open: false, query: "", tab: "all", selected: -1, results: [], loading: false, error: "", pill: null, pillText: "" };
}

function isMusicVideo(title: string): boolean {
  return /(?:\bmv\b|\blive\b|现场|演唱会|音乐节)/i.test(title);
}

function visibleHeaderTracks(state: HeaderSearchSnapshot): readonly CommandContract.SearchVideo[] {
  if (state.tab === "artists" || state.tab === "playlists") return [];
  if (state.tab === "videos") return state.results.filter(track => isMusicVideo(track.title)).slice(0, 6);
  return state.results.filter(track => state.tab !== "songs" || !isMusicVideo(track.title)).slice(0, 6);
}

function createHeaderSearchActions(read: () => HeaderSearchSnapshot, commit: (state: HeaderSearchSnapshot) => void, adapter: HeaderAdapter) {
  const update = (fields: Partial<HeaderSearchSnapshot>) => commit({ ...read(), ...fields });
  let queryTimer: number | undefined;
  let version = 0;
  let restrictedUntil = 0;
  let completedQuery = "";
  let completedResults: readonly CommandContract.SearchVideo[] = [];
  let pillTimer: number | undefined;
  let pillRemaining = 0;
  let pillDeadline = 0;
  let pillHovered = false;
  let pillFocused = false;

  function cancelQuery(): void {
    if (queryTimer !== undefined) adapter.clearTimeout(queryTimer);
    queryTimer = undefined;
    version += 1;
  }

  async function load(keyword: string, request: number): Promise<void> {
    if (request !== version) return;
    const remaining = Math.max(adapter.searchCooldown(), Math.ceil((restrictedUntil - adapter.now()) / 1000));
    if (remaining > 0) {
      update({ loading: false, error: searchRestrictionMessage(remaining) });
      return;
    }
    try {
      const items = await adapter.search(keyword);
      if (request !== version) return;
      completedQuery = keyword;
      const seen = new Set<string>();
      completedResults = items.filter(item => {
        if (!item?.bvid || seen.has(item.bvid)) return false;
        seen.add(item.bvid);
        return true;
      }).map(normalizeTrack);
      update({ results: completedResults, loading: false });
    } catch (error) {
      const restricted = searchRestrictionSeconds(error);
      if (restricted !== null) restrictedUntil = Math.max(restrictedUntil, adapter.now() + restricted * 1000);
      if (request !== version) return;
      update({
        loading: false,
        error: restricted !== null ? searchRestrictionMessage(restricted) : "即时搜索失败，请稍后再试",
      });
    }
  }

  function query(value: string): void {
    const draft = [...value].slice(0, 100).join("");
    const keyword = draft.trim();
    if (read().open && draft === read().query) return;
    cancelQuery();
    const cached = Boolean(keyword && completedQuery === keyword);
    const loading = Boolean(keyword && !cached && !isBvId(keyword));
    update({ open: true, query: draft, selected: -1, results: cached ? completedResults : [], loading, error: "" });
    if (loading) {
      const request = version;
      queryTimer = adapter.setTimeout(() => {
        queryTimer = undefined;
        void load(keyword, request);
      }, 200);
    }
  }

  function close(): void {
    if (!read().open) return;
    cancelQuery();
    update({ open: false, loading: false, selected: -1, tab: "all" });
  }

  function move(direction: number): void {
    const state = read();
    const count = visibleHeaderTracks(state).length;
    if (!count) return;
    const selected = state.selected < 0 ? (direction > 0 ? 0 : count - 1) : (state.selected + direction + count) % count;
    update({ selected });
  }

  function stopPillTimer(): void {
    if (pillTimer === undefined) return;
    adapter.clearTimeout(pillTimer);
    pillTimer = undefined;
    pillRemaining = Math.max(0, pillDeadline - adapter.now());
  }

  function tickPill(): void {
    if (pillHovered || pillFocused || pillRemaining <= 0) return;
    pillDeadline = adapter.now() + pillRemaining;
    pillTimer = adapter.setTimeout(() => {
      pillTimer = undefined;
      pillRemaining = 0;
      update({ pill: null });
    }, pillRemaining);
  }

  function showPill(pill: PillEvent | null): void {
    stopPillTimer();
    pillRemaining = pill?.duration ?? 0;
    update({ pill, ...(pill && { pillText: pill.text }) });
    tickPill();
  }

  function pausePill(source: "pointer" | "focus", paused: boolean): void {
    if (source === "pointer") pillHovered = paused;
    else pillFocused = paused;
    if (pillHovered || pillFocused) stopPillTimer();
    else if (pillTimer === undefined) tickPill();
  }

  return {
    enable: () => { if (!read().ready) update({ ready: true }); },
    open: () => { if (!read().open) query(read().query); },
    close,
    query,
    move,
    selectTab: (tab: SearchTab) => update({ tab, selected: -1 }),
    showPill,
    pausePill,
  };
}

export { createHeaderSearchActions, initialHeaderSearch, isMusicVideo, visibleHeaderTracks };
export type { HeaderSearchSnapshot, PillEvent, SearchTab };
