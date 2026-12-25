import type { DeepReadonly } from "../../store/state-store.ts";
import { compareTimestampsDesc, parseTimestampMs } from "../../shared/timestamp.ts";

type RecentState = {
  items: CommandContract.PlayHistoryItem[];
  /** 本机有缓存的视频（小写 BV），所有列表的缓存标记都看它。 */
  cached: ReadonlySet<string>; online: boolean;
  now: number; loading: boolean; error: string;
};
type RecentSnapshot = DeepReadonly<RecentState>;
type RecentAdapter = { invoke: <K extends "get_play_history" | "delete_play_history" | "restore_play_history" | "list_cached_bvids">(command: K, ...args: CommandArguments<K>) => Promise<CommandMap[K]["result"]> };

function initialRecentState(): RecentState { return { items: [], cached: new Set(), online: true, now: 0, loading: false, error: "" }; }
function recentItems(items: readonly CommandContract.PlayHistoryItem[]): CommandContract.PlayHistoryItem[] {
  const seen = new Set<string>();
  return [...items].sort((a, b) => compareTimestampsDesc(a.lastPlayedAt, b.lastPlayedAt)).filter(item => {
    const key = item.bvid.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, 200);
}
function formatPlayedAt(timestamp: string, now: Date): string {
  const ms = parseTimestampMs(timestamp);
  if (ms === null) return "—";
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, now)) return `今天 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  return sameDay(date, yesterday) ? `昨天 ${pad(date.getHours())}:${pad(date.getMinutes())}` : `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** 最近播放按天分段的标题。 */
function playedGroup(timestamp: string, now: number): string {
  const ms = parseTimestampMs(timestamp);
  if (ms === null) return "更早";
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? "今天" : days === 1 ? "昨天" : days < 7 ? "最近 7 天" : "更早";
}
function recentPage(item: Readonly<CommandContract.PlayHistoryItem> | undefined): CommandContract.VideoPage | null {
  return item?.lastCid && Number.isSafeInteger(item.lastCid) && item.lastCid > 0
    ? { cid: item.lastCid, page: item.lastPage || 1, part: item.lastPartName || item.title, durationSeconds: item.durationSeconds } : null;
}
function createRecentActions(read: () => RecentSnapshot, commit: (next: RecentSnapshot) => void, adapter: RecentAdapter) {
  let loadVersion = 0, cacheVersion = 0;
  const update = (fields: Partial<RecentSnapshot>) => commit({ ...read(), ...fields });
  async function refreshCache(): Promise<void> {
    const version = ++cacheVersion;
    let cached = new Set<string>();
    // 查询失败时不声称可离线播放。
    try { cached = new Set((await adapter.invoke("list_cached_bvids")).map(bvid => bvid.toLowerCase())); } catch { /* 保持为空 */ }
    const before = read().cached;
    if (version !== cacheVersion || cached.size === before.size && [...cached].every(bvid => before.has(bvid))) return;
    update({ cached });
  }
  async function load(now: number): Promise<void> {
    const version = ++loadVersion;
    update({ now, loading: true, error: "" });
    try {
      const items = recentItems(await adapter.invoke("get_play_history"));
      if (version === loadVersion) update({ items, loading: false });
    } catch {
      if (version === loadVersion) update({ loading: false, error: "播放记录读取失败，请重新进入页面重试。" });
    }
  }
  async function change(request: () => Promise<CommandContract.PlayHistoryItem[]>): Promise<void> {
    const version = ++loadVersion, items = recentItems(await request());
    if (version === loadVersion) update({ items, loading: false });
  }
  const remove = (bvids: string[]) => change(() => adapter.invoke("delete_play_history", { bvids }));
  const restore = (items: CommandContract.PlayHistoryItem[]) => change(() => adapter.invoke("restore_play_history", { items }));
  function connectivity(online: boolean): void { if (read().online !== online) update({ online }); }
  return { load, refreshCache, remove, restore, connectivity };
}
export { initialRecentState, createRecentActions, recentItems, formatPlayedAt, playedGroup, recentPage };
export type { RecentSnapshot };
