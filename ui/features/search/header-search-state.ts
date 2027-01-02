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
  /** 已拿到当前词的有效响应，包括确实返回零首的情况。 */
  hasPreview: boolean;
  loading: boolean;
  error: string;
  cooldownRemaining: number;
  pill: PillEvent | null;
  pillText: string;
};
type HeaderSearchSnapshot = DeepReadonly<HeaderSearchState>;
const HEADER_SEARCH_DEBOUNCE_MS = 450;
const HEADER_SEARCH_CACHE_LIMIT = 20;
const HEADER_SEARCH_CACHE_TTL_MS = 300_000;

type HeaderAdapter = {
  now: () => number;
  setTimeout: (task: () => void, delay: number) => number;
  clearTimeout: (timer: number) => void;
  search: (keyword: string) => Promise<CommandContract.SearchVideo[]>;
  cooldown: SearchCooldownPort;
};

function initialHeaderSearch(): HeaderSearchState {
  return { ready: false, open: false, query: "", tab: "all", selected: -1, results: [], hasPreview: false,
    loading: false, error: "", cooldownRemaining: 0, pill: null, pillText: "" };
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
  /** 用户动过输入，改过或清空都算。 */
  let edited = false;
  const { cooldown } = adapter;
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
      update({ loading: false, cooldownRemaining: remaining, error: searchRestrictionMessage(remaining) });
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
      update({ results, loading: false, hasPreview: true });
    } catch (error) {
      const restricted = searchRestrictionSeconds(error);
      const effective = restricted !== null ? cooldown.restrict(restricted) : null;
      if (request !== version) return;
      update({
        loading: false,
        cooldownRemaining: effective ?? 0,
        error: effective !== null ? searchRestrictionMessage(effective) : "即时搜索失败，请稍后再试",
      });
    }
  }

  function syncCooldown(): void {
    const state = read();
    if (!state.open || !state.cooldownRemaining) return;
    const remaining = cooldown.remaining();
    if (remaining !== state.cooldownRemaining) {
      update({ cooldownRemaining: remaining, error: remaining ? searchRestrictionMessage(remaining) : "" });
    }
  }

  function query(value: string, mode: "input" | "select" | "draft" | "open" = "input"): void {
    const draft = [...value].slice(0, 100).join("");
    const keyword = draft.trim();
    const state = read();
    // 输入法可能连续派发相同内容。主动选词仍可重新预览被取消的草稿。
    if (state.open && draft === state.query && (mode === "input" || (mode === "select" && state.loading))) return;
    if (mode !== "open") edited = true;
    cancelQuery();
    // 重开只核对本地缓存和共享冷却，不排入防抖请求。
    const cached = keyword ? cachedResults(keyword) : null;
    const needsPreview = Boolean(keyword && cached === null && !isBvId(keyword));
    const remaining = needsPreview && mode !== "draft" ? cooldown.remaining() : 0;
    const shouldFetch = needsPreview && !remaining && (mode === "input" || mode === "select");
    update({
      open: mode !== "draft", query: draft, selected: -1, results: cached ?? [], hasPreview: cached !== null,
      loading: shouldFetch, cooldownRemaining: remaining, error: remaining ? searchRestrictionMessage(remaining) : "",
    });
    if (shouldFetch) {
      const request = version;
      queryTimer = adapter.setTimeout(() => {
        queryTimer = undefined;
        void load(keyword, request);
      }, HEADER_SEARCH_DEBOUNCE_MS);
    }
  }

  /** 启动恢复列表时填回它的关键词。用户动过输入就不填；不开关面板，也不发请求。 */
  function restore(keyword: string): void {
    if (!edited) update({ query: keyword });
  }

  function close(): void {
    if (!read().open) return;
    cancelQuery();
    update({ open: false, loading: false, selected: -1, tab: "all", error: "", cooldownRemaining: 0 });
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
    open: () => { if (!read().open) query(read().query, "open"); },
    syncCooldown,
    restore,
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
