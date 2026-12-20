import type { DeepReadonly } from "../../store/state-store.ts";
import { searchRestrictionMessage, searchRestrictionSeconds } from "./search-state.ts";
import type { SearchCooldownPort } from "./search-state.ts";
import { isBvId, normalizeTrack } from "../../shared/track-utils.ts";

type SearchTab = "all" | "songs" | "artists" | "playlists" | "videos";
type PillEvent = {
  kind: "resume" | "loading" | "success" | "warning";
  text: string;
  duration: number;
  action?: "resume" | "retry" | "ai-settings";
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
const HEADER_SEARCH_CACHE_LIMIT = 20;
const HEADER_SEARCH_CACHE_TTL_MS = 300_000;

type HeaderAdapter = {
  now: () => number;
  setTimeout: (task: () => void, delay: number) => number;
  clearTimeout: (timer: number) => void;
  search: (keyword: string) => Promise<CommandContract.SearchVideo[]>;
  cooldown?: SearchCooldownPort;
  searchCooldown?: () => number;
  onRestriction?: (seconds: number) => void;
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
  let localRestrictedUntil = 0;
  let localRestrictionEpoch = 0;
  const cooldown: SearchCooldownPort = adapter.cooldown ?? {
    hasClock: true,
    epoch: () => localRestrictionEpoch,
    remaining: () => Math.max(adapter.searchCooldown?.() ?? 0, Math.ceil((localRestrictedUntil - adapter.now()) / 1000), 0),
    restrict(seconds: number) {
      if (seconds <= 0) return cooldown.remaining();
      const nextUntil = adapter.now() + seconds * 1000;
      if (nextUntil > localRestrictedUntil) {
        localRestrictionEpoch += 1;
        localRestrictedUntil = nextUntil;
      }
      adapter.onRestriction?.(seconds);
      return Math.max(seconds, cooldown.remaining());
    },
    clear(startedEpoch: number) {
      if (startedEpoch !== localRestrictionEpoch) {
        return cooldown.remaining();
      }
      localRestrictedUntil = 0;
      adapter.onRestriction?.(0);
      return 0;
    },
    tick(startedEpoch: number, currentRemaining: number) {
      const timed = cooldown.remaining();
      if (startedEpoch !== localRestrictionEpoch) return { remaining: timed, epoch: localRestrictionEpoch };
      if (timed === 0) {
        localRestrictedUntil = 0;
        return { remaining: 0, epoch: localRestrictionEpoch };
      }
      const next = Math.max(0, currentRemaining - 1);
      if (next === 0) localRestrictedUntil = 0;
      return { remaining: next, epoch: localRestrictionEpoch };
    },
  };
  const cache = new Map<string, { results: readonly CommandContract.SearchVideo[]; fetchedAt: number }>();
  let pillTimer: number | undefined;
  let pillRemaining = 0;
  let pillDeadline = 0;
  let pillHovered = false;
  let pillFocused = false;

  function cachedResults(keyword: string, now = adapter.now()): readonly CommandContract.SearchVideo[] | null {
    const entry = cache.get(keyword);
    if (!entry) return null;
    if (now - entry.fetchedAt >= HEADER_SEARCH_CACHE_TTL_MS) {
      cache.delete(keyword);
      return null;
    }
    return entry.results;
  }

  function rememberResults(keyword: string, results: readonly CommandContract.SearchVideo[], now = adapter.now()): void {
    cache.delete(keyword);
    cache.set(keyword, { results, fetchedAt: now });
    if (cache.size > HEADER_SEARCH_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  function cancelQuery(): void {
    if (queryTimer !== undefined) adapter.clearTimeout(queryTimer);
    queryTimer = undefined;
    version += 1;
  }

  async function load(keyword: string, request: number): Promise<void> {
    if (request !== version) return;
    const remaining = cooldown.remaining();
    if (remaining > 0) {
      update({ loading: false, error: searchRestrictionMessage(remaining) });
      return;
    }
    const startedEpoch = cooldown.epoch();
    try {
      const items = await adapter.search(keyword);
      cooldown.clear(startedEpoch);
      if (request !== version) return;
      const seen = new Set<string>();
      const results = items.filter(item => {
        if (!item?.bvid || seen.has(item.bvid)) return false;
        seen.add(item.bvid);
        return true;
      }).map(normalizeTrack);
      rememberResults(keyword, results);
      update({ results, loading: false });
    } catch (error) {
      const restricted = searchRestrictionSeconds(error);
      const effective = restricted !== null ? cooldown.restrict(restricted) : null;
      if (request !== version) return;
      update({
        loading: false,
        error: effective !== null ? searchRestrictionMessage(effective) : "即时搜索失败，请稍后再试",
      });
    }
  }

  function query(value: string): void {
    const draft = [...value].slice(0, 100).join("");
    const keyword = draft.trim();
    if (read().open && draft === read().query) return;
    cancelQuery();
    const now = adapter.now();
    const cached = keyword ? cachedResults(keyword, now) : null;
    const shouldFetch = Boolean(keyword && !cached && !isBvId(keyword));
    const remaining = shouldFetch ? cooldown.remaining() : 0;
    if (shouldFetch && remaining > 0) {
      update({ open: true, query: draft, selected: -1, results: [], loading: false, error: searchRestrictionMessage(remaining) });
      return;
    }
    update({ open: true, query: draft, selected: -1, results: cached ?? [], loading: shouldFetch, error: "" });
    if (shouldFetch) {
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
    const current = read().pill;
    const unchanged = Boolean(pill && current && pill.kind === current.kind && pill.text === current.text && pill.action === current.action);
    if (!unchanged) update({ pill, ...(pill && { pillText: pill.text }) });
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
