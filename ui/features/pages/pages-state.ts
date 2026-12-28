import type { DeepReadonly } from "../../store/state-store.ts";
import { normalizeVideoPage } from "../../shared/track-utils.ts";

type PagesState = {
  videoPageCounts: Map<string, number>;
  countChange: { version: number; bvids: string[] };
  videoPagesByBvid: Map<string, { videos: number; pages: CommandContract.VideoPage[] }>;
  queries: Map<string, { phase: "queued" | "active" | "failed"; changedAt: number }>;
  requestVersion: number;
  statusBeforeLoad: string | null;
  modal: { video: CommandContract.TrackSnapshotInput; videos: number; pages: CommandContract.VideoPage[]; error: string; version: number } | null;
  view: { badges: { bvid: string } | null; status: { text: string | null } | null };
};
type PagesSnapshot = DeepReadonly<PagesState>;
function initialPagesState(): PagesState { return { videoPageCounts: new Map(), countChange: { version: 0, bvids: [] }, videoPagesByBvid: new Map(), queries: new Map(), requestVersion: 0, statusBeforeLoad: null, modal: null, view: { badges: null, status: null } }; }
function pagesWithDisabledError(state: PagesSnapshot, bvid: string, error: string | null): PagesSnapshot {
  return state.modal?.video.bvid.toLowerCase() === bvid.toLowerCase() ? { ...state, modal: { ...state.modal, error: error ?? state.modal.error } } : state;
}
function createPagesActions(read: () => PagesSnapshot, commit: (next: PagesSnapshot) => void) {
  const update = (fields: Partial<PagesSnapshot>, view: Partial<PagesSnapshot["view"]> = {}, bvids = view.badges ? [view.badges.bvid] : []) => {
    const current = read();
    const countChange = fields.videoPageCounts && fields.videoPageCounts !== current.videoPageCounts
      ? { version: current.countChange.version + 1, bvids } : current.countChange;
    commit({ ...current, ...fields, countChange, view: Object.keys(view).length ? { ...current.view, ...view } : current.view });
  };
  function normalize(value: Pick<CommandContract.VideoMeta, "videos" | "pages">) {
    const videos = Math.max(0, Math.round(Number(value?.videos) || 0));
    const pages = (Array.isArray(value?.pages) ? value.pages : []).map(normalizeVideoPage).filter(page => page.cid > 0);
    return { videos, pages };
  }
  function metadata(bvid: string, value: Pick<CommandContract.VideoMeta, "videos" | "pages">) {
    const { videos, pages } = normalize(value);
    let videoPageCounts = read().videoPageCounts, videoPagesByBvid = read().videoPagesByBvid;
    if (videoPageCounts.get(bvid) !== videos) { const counts = new Map(videoPageCounts); counts.set(bvid, videos); videoPageCounts = counts; }
    if (videos >= 1 && pages.length) { const cache = new Map(videoPagesByBvid); cache.set(bvid, { videos, pages }); videoPagesByBvid = cache; }
    return { videos, pages, videoPageCounts, videoPagesByBvid };
  }
  function remember(bvid: string, value: Pick<CommandContract.VideoMeta, "videos" | "pages">) { const data = metadata(bvid, value); update({ videoPageCounts: data.videoPageCounts, videoPagesByBvid: data.videoPagesByBvid }, { badges: { bvid } }); return { videos: data.videos, pages: data.pages }; }
  function rememberAll(entries: readonly (readonly [string, Pick<CommandContract.VideoMeta, "videos" | "pages">])[]): void {
    if (!entries.length) return;
    const { videoPageCounts, videoPagesByBvid } = read();
    const counts = new Map(videoPageCounts), cache = new Map(videoPagesByBvid);
    const changed: string[] = [];
    for (const [bvid, value] of entries) {
      const data = normalize(value);
      if (counts.get(bvid) !== data.videos) {
        changed.push(bvid);
        counts.set(bvid, data.videos);
      }
      if (data.videos >= 1 && data.pages.length) cache.set(bvid, data);
    }
    update({ videoPageCounts: changed.length ? counts : videoPageCounts, videoPagesByBvid: cache }, {}, changed);
  }
  function query(bvid: string, phase: "queued" | "active" | "failed" | null, now: number): void {
    const queries = new Map(read().queries); if (phase) queries.set(bvid, { phase, changedAt: now }); else if (queries.get(bvid)?.phase !== "failed") queries.delete(bvid); update({ queries });
  }
  function dropQueued(bvid: string, now: number): void { if (read().queries.get(bvid)?.phase === "queued") query(bvid, null, now); }
  function finishLookup(bvid: string, value: Pick<CommandContract.VideoMeta, "videos" | "pages"> | null, now: number): void {
    const queries = new Map(read().queries); if (value) queries.delete(bvid); else queries.set(bvid, { phase: "failed", changedAt: now });
    const data = value ? metadata(bvid, value) : null;
    update({ queries, ...(data ? { videoPageCounts: data.videoPageCounts, videoPagesByBvid: data.videoPagesByBvid } : {}) }, data ? { badges: { bvid } } : {});
  }
  function open(video: CommandContract.TrackSnapshotInput, videos: number, pages: readonly CommandContract.VideoPage[]): void {
    // 直接打开时作废仍在途的查询，避免迟到结果换掉当前弹窗。
    const previous = read().statusBeforeLoad;
    update({ requestVersion: read().requestVersion + 1, statusBeforeLoad: null, modal: { video: { ...video }, videos, pages: pages.map(page => ({ ...page })), error: "", version: (read().modal?.version ?? 0) + 1 } },
      previous === null ? {} : { status: { text: previous } });
  }
  function beginModalQuery(capturedStatus: string | null): number {
    const requestVersion = read().requestVersion + 1;
    update({ requestVersion, statusBeforeLoad: read().statusBeforeLoad === null ? capturedStatus : read().statusBeforeLoad }, { status: { text: "正在获取分P信息…" } }); return requestVersion;
  }
  function finishModalQuery(version: number, video: CommandContract.TrackSnapshotInput, value: Pick<CommandContract.VideoMeta, "videos" | "pages"> & { title?: string } | null): void {
    if (version !== read().requestVersion) return;
    if (!value) { update({ statusBeforeLoad: null }, { status: { text: "获取分P信息失败" } }); return; }
    const data = metadata(video.bvid, value);
    update({ videoPageCounts: data.videoPageCounts, videoPagesByBvid: data.videoPagesByBvid, statusBeforeLoad: null,
      ...(data.videos > 1 ? { modal: { video: { ...video, title: value.title || video.title }, videos: data.videos, pages: data.pages, error: "", version: (read().modal?.version ?? 0) + 1 } } : {}),
    }, { badges: { bvid: video.bvid }, status: { text: data.videos <= 1 ? "该视频只有一个分P" : read().statusBeforeLoad } });
  }
  function showSinglePage(): void { update({}, { status: { text: "该视频只有一个分P" } }); }
  function close(): void { update({ modal: null }); }
  return { rememberAll, remember, query, dropQueued, finishLookup, open, beginModalQuery, finishModalQuery, showSinglePage, close };
}
export { createPagesActions, initialPagesState, pagesWithDisabledError };
export type { PagesSnapshot };
