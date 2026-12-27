import { accountMid, type AccountSnapshot } from "../account/account-state.ts";
import type { DeepReadonly } from "../../store/state-store.ts";

type InteractionCommand = Extract<keyof CommandMap, `interaction_${string}` | "open_comment_link">;
type Adapter = { invoke<K extends InteractionCommand>(command: K, ...args: CommandArguments<K>): Promise<CommandMap[K]["result"]> };
type Write = CommandContract.InteractionWrite;
type Video = CommandContract.InteractionVideo;
type Status = CommandContract.InteractionStatus;
type Comment = DeepReadonly<CommandContract.BiliComment>;
const cacheMs = 30_000;
type Entry = {
  confirmed?: Partial<Status>;
  selected?: readonly string[];
  writtenAt?: number;
  /** 和 video 同一时刻的互动状态，之后的变化都相对它计算。 */
  base?: Status;
  video?: Video; status?: Status; at: number; loading: boolean; busy?: boolean; error?: string;
};
type Page = { items: readonly Comment[]; page: number; total: number; more: boolean; loading: boolean; error?: string; collapsed?: boolean };
type Draft = { message: string; reply?: { name: string; root: string; parent: string } };
type Dialog = { bvid: string; kind: "coin" | "save" | "delete"; rpid?: string; balance?: number; folders?: CommandMap["interaction_folders"]["result"]; error?: string };
type State = DeepReadonly<{
  videos: Record<string, Entry>;
  dialog: Dialog | null;
  drafts: Record<string, Draft>;
  bvid: string;
  open: boolean;
  latest: boolean;
  pages: Record<string, Page>;
  emotes?: { packages?: CommandMap["interaction_emotes"]["result"]; error?: string };
}>;
function initialInteractions(): State {
  return { videos: {}, dialog: null, drafts: {}, bvid: "", open: false, latest: false, pages: {} };
}

const emptyPage: Page = { items: [], total: 0, loading: false, page: 0, more: true };
const login = "请先登录 B 站";
const uncertain = "操作结果不明，请核对后再操作";

function createInteractionActions(read: () => State, commit: (next: State) => void,
  account: () => AccountSnapshot, adapter: Adapter, now: () => number) {
  let epoch = 0;
  let thread = 0;
  let pageRequest = 0;
  const requests = new Map<string, number>();
  let modal = 0;
  const follows = new Map<string, { active: boolean; at: number }>();
  const pendingFollows = new Set<string>();
  const commentLikes = new Map<string, { active: boolean; at: number }>();
  function recent(entry: State["videos"][string]) {
    return entry.writtenAt !== undefined && now() - entry.writtenAt < cacheMs;
  }
  function applyFollow(uid: string, active: boolean) {
    follows.set(uid, { active, at: now() });
    const videos = { ...read().videos };
    for (const [key, entry] of Object.entries(videos)) {
      if (entry.video?.uid === uid && entry.status) videos[key] = { ...entry, status: { ...entry.status, following: active } };
    }
    update({ videos });
  }
  const update = (patch: Partial<State>) => commit({ ...read(), ...patch });
  function patchVideo(bvid: string, patch: Partial<Entry>) {
    const videos = read().videos;
    update({ videos: { ...videos, [bvid]: { ...videos[bvid], ...patch } } });
  }
  function reset() {
    epoch++;
    thread++;
    requests.clear();
    modal++;
    follows.clear();
    pendingFollows.clear();
    commentLikes.clear();
    return initialInteractions();
  }
  async function loadEmotes() {
    const panel = read().emotes;
    if (panel && !panel.error) return;
    const version = epoch;
    update({ emotes: {} });
    try {
      const packages = await adapter.invoke("interaction_emotes", { generation: account().generation, loggedIn: !!accountMid(account()) });
      if (version === epoch) update({ emotes: { packages } });
    } catch (error) {
      if (version === epoch) update({ emotes: { error: String(error) } });
    }
  }
  function setPage(key: string, page: Page) {
    update({ pages: { ...read().pages, [key]: page } });
  }
  async function load(root = "", replace = false) {
    const { bvid, latest, pages } = read();
    const video = read().videos[bvid]?.video;
    const before = pages[root] ?? emptyPage;
    if (!video || (before.loading && !replace) || (!replace && !before.more)) return;
    const version = thread;
    const request = ++pageRequest;
    requests.set(root, request);
    const page = replace ? 1 : before.page + 1;
    setPage(root, { ...before, loading: true, error: "" });
    try {
      const result = await adapter.invoke("interaction_comments", { query: {
        aid: video.aid, generation: account().generation, loggedIn: !!accountMid(account()), latest, page, root: root || null,
      } });
      if (version !== thread || requests.get(root) !== request) return;
      const current = read().pages[root];
      if (!current) return;
      const items = new Map((replace ? [] : current.items).map(item => [item.id, item]));
      for (const item of result.items) {
        if (items.has(item.id)) continue;
        const like = commentLikes.get(item.id);
        items.set(item.id, like && now() - like.at < cacheMs ? withLike(item, like.active) : item);
      }
      const next = { ...result, items: [...items.values()], page, loading: false, collapsed: current.collapsed };
      if (!root && replace) {
        // 主列表替换后按需重新展开，迟到的子页不能恢复旧楼层。
        requests.clear();
        update({ pages: { "": next } });
      } else setPage(root, next);
    } catch (error) {
      if (version === thread && requests.get(root) === request && read().pages[root]) setPage(root, { ...read().pages[root], loading: false, error: String(error) });
    }
  }
  function comments(bvid: string, open: boolean, latest = read().latest) {
    if (bvid !== read().bvid && read().dialog) closeDialog();
    if (bvid !== read().bvid || latest !== read().latest) {
      thread++;
      requests.clear();
      update({ bvid, open, latest, pages: {} });
    } else if (open !== read().open) update({ open });
    if (open && !read().pages[""]) void load();
  }
  function toggleReplies(root: string) {
    const page = read().pages[root];
    if (page) setPage(root, { ...page, collapsed: !page.collapsed });
    else void load(root);
  }
  async function inspect(bvid: string, force = false) {
    const entry = read().videos[bvid];
    if (!bvid || entry?.loading || (!force && (entry?.busy || (entry?.video && !entry.error && now() - entry.at < cacheMs)))) return;
    const version = epoch;
    const generation = account().generation;
    const at = now();
    for (const [uid, follow] of follows) if (at - follow.at >= cacheMs) follows.delete(uid);
    const videos = Object.fromEntries(Object.entries(read().videos).filter(([key, value]) =>
      key === read().bvid || key === read().dialog?.bvid || value.busy || value.loading || at - value.at < cacheMs));
    update({ videos: { ...videos, [bvid]: { ...entry, at, loading: true, error: "" } } });
    let video = entry?.video;
    try {
      video ??= await adapter.invoke("interaction_video", { bvid });
      if (version !== epoch) return;
      const status = accountMid(account()) ? await adapter.invoke("interaction_status", { generation, aid: video.aid }) : undefined;
      if (version !== epoch) return;
      const follow = follows.get(video.uid);
      // 读取期间也可能收到写入回执。仅保护近期确认的字段，已投币数不可回退。
      const current = read().videos[bvid];
      const merged = status && { ...status, ...(recent(current) ? current.confirmed : {}),
        coins: Math.max(status.coins, current.status?.coins ?? 0), following: follow?.active ?? status.following };
      patchVideo(bvid, { video, status: merged, base: current.base ?? merged, loading: false, at: now() });
    } catch (error) {
      if (version !== epoch) return;
      patchVideo(bvid, { video, loading: false, error: String(error) });
      if (String(error).includes("受限")) return;
    }
    if (read().open && read().bvid === bvid && !read().pages[""]) await load();
  }
  function draft(bvid: string, value: Draft) {
    update({ drafts: { ...read().drafts, [bvid]: value } });
  }
  function closeDialog() {
    modal++;
    update({ dialog: null });
  }
  async function dialog(bvid: string, kind: Dialog["kind"], rpid?: string) {
    const entry = read().videos[bvid];
    if (!accountMid(account())) return patchVideo(bvid, { error: login });
    if (!entry?.video || entry.busy || entry.loading) return;
    const version = ++modal;
    const generation = account().generation;
    const base = { bvid, kind, rpid };
    update({ dialog: base });
    try {
      if (kind === "delete") return;
      if (kind === "coin") {
        await inspect(bvid, true);
        if (version !== modal) return;
        const refreshed = read().videos[bvid];
        if (!refreshed.status || refreshed.error) {
          update({ dialog: { ...base, error: refreshed.error } });
          return;
        }
      }
      const result = kind === "coin" ? { balance: await adapter.invoke("interaction_balance", { generation }) }
        : { folders: await adapter.invoke("interaction_folders", { generation, aid: entry.video.aid }) };
      if (version !== modal) return;
      if (result.folders && entry.selected && recent(entry)) {
        const selected = new Set(entry.selected);
        result.folders = result.folders.map(folder => ({ ...folder, selected: selected.has(folder.mediaId) }));
      }
      update({ dialog: { ...base, ...result } });
    } catch (error) {
      if (version === modal) update({ dialog: { ...base, error: String(error) } });
    }
  }
  function withLike(item: Comment, active: boolean) {
    return item.liked === active ? item : { ...item, liked: active, likes: Math.max(0, item.likes + (active ? 1 : -1)) };
  }
  function changeComment(action: Extract<Write, {kind: "commentLike" | "delete"}>) {
    const pages = { ...read().pages };
    if (action.kind === "commentLike") {
      const at = now();
      for (const [id, like] of commentLikes) if (at - like.at >= cacheMs) commentLikes.delete(id);
      commentLikes.set(action.rpid, { active: action.active, at });
    }
    for (const [key, page] of Object.entries(pages)) {
      if (!page.items.some(item => item.id === action.rpid)) continue;
      if (action.kind === "delete") {
        requests.delete(key);
        pages[key] = { ...page, loading: false, items: page.items.filter(item => item.id !== action.rpid), total: Math.max(0, page.total - 1) };
        if (key) pages[""] = { ...pages[""], total: Math.max(0, pages[""].total - 1),
          items: pages[""].items.map(item => item.id === key ? { ...item, replies: Math.max(0, item.replies - 1) } : item) };
        delete pages[action.rpid];
      } else {
        pages[key] = { ...page, items: page.items.map(item => item.id !== action.rpid ? item :
          withLike(item, action.active)) };
      }
    }
    update({ pages });
  }
  async function write(bvid: string, action: Write) {
    const entry = read().videos[bvid];
    if (!accountMid(account())) return patchVideo(bvid, { error: login });
    if (!entry?.video || entry.busy || entry.loading) return;
    const version = epoch;
    const opened = modal;
    const sourceDialog = read().dialog;
    const folders = sourceDialog?.bvid === bvid ? sourceDialog.folders : undefined;
    if (action.kind === "save" && !folders) return;
    if (action.kind === "coin" && (action.previous !== entry.status?.coins || action.previous + action.amount > entry.video.limit)) return;
    if (action.kind === "follow") {
      if (pendingFollows.has(action.uid) || entry.video.uid !== action.uid) return;
      pendingFollows.add(action.uid);
    }
    const comment = action.kind === "send" || action.kind === "delete" || action.kind === "commentLike";
    if (comment && read().bvid !== bvid) return;
    patchVideo(bvid, { busy: true, error: "" });
    let error = "";
    try {
      const coinLike = await adapter.invoke("interaction_write", { bvid, aid: entry.video.aid, generation: account().generation, action });
      if (version !== epoch) return;
      if (action.kind === "follow") applyFollow(action.uid, action.active);
      else if (action.kind === "like" || action.kind === "coin" || action.kind === "save") {
        const selected = new Set(folders?.filter(f => f.selected).map(f => f.mediaId));
        const patch: Partial<Status> = {};
        if (action.kind === "like") patch.liked = action.active;
        if (action.kind === "coin") {
          patch.coins = action.previous + action.amount;
          if (action.liked && coinLike) patch.liked = true;
        }
        if (action.kind === "save") {
          action.add.forEach(id => selected.add(id));
          action.remove.forEach(id => selected.delete(id));
          patch.saved = selected.size > 0;
        }
        const at = now();
        const current = read().videos[bvid].status;
        patchVideo(bvid, { status: current && { ...current, ...patch }, at, writtenAt: at,
          confirmed: { ...(recent(entry) ? entry.confirmed : {}), ...patch },
          selected: action.kind === "save" ? [...selected] : recent(entry) ? entry.selected : undefined });
      }
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
    }
    if (version !== epoch) return;
    if (action.kind === "send" && !error) draft(bvid, { message: "" });
    if (comment && read().bvid === bvid) {
      if (!error && action.kind !== "send") changeComment(action);
      if (error === uncertain && action.kind === "commentLike") commentLikes.delete(action.rpid);
      if ((!error && action.kind === "send") || error === uncertain) {
        const root = action.kind === "send" ? action.root : Object.keys(read().pages).find(key =>
          read().pages[key].items.some(item => item.id === action.rpid));
        if (root) {
          const top = read().pages[""];
          if (!error && top) setPage("", { ...top, total: top.total + 1,
            items: top.items.map(item => item.id === root ? { ...item, replies: item.replies + 1 } : item) });
          await load(root, true);
        } else {
          if (action.kind === "send" && !read().latest) comments(bvid, read().open, true);
          else await load("", true);
        }
      }
    }
    if (!comment && error === uncertain) {
      if (action.kind === "follow") follows.delete(action.uid);
      if (action.kind === "save" || action.kind === "like") {
        const confirmed = { ...entry.confirmed };
        if (action.kind === "like") delete confirmed.liked;
        else delete confirmed.saved;
        patchVideo(bvid, { confirmed, ...(action.kind === "save" ? { selected: undefined } : {}) });
      }
      await inspect(bvid, true);
      if (version !== epoch) return;
      const refreshed = read().videos[bvid];
      const status = !refreshed.error && refreshed.status;
      if (status && action.kind === "follow") applyFollow(action.uid, status.following);
      if (status && action.kind === "save") {
        try {
          const folders = await adapter.invoke("interaction_folders", { generation: account().generation, aid: entry.video.aid });
          const selected = new Map(folders.map(f => [f.mediaId, f.selected]));
          if (version !== epoch) return;
          const saved = folders.some(f => f.selected);
          const current = read().videos[bvid];
          patchVideo(bvid, { status: current.status && { ...current.status, saved },
            confirmed: { ...(recent(current) ? current.confirmed : {}), saved }, writtenAt: now() });
          if (action.add.every(id => selected.get(id) === true) && action.remove.every(id => selected.get(id) === false)) error = "";
        } catch (reason) {
          error = uncertain + "。" + String(reason);
        }
      }
      if (status && (
        (action.kind === "coin" && status.coins === action.previous + action.amount) ||
        (action.kind === "like" && status.liked === action.active) ||
        (action.kind === "follow" && status.following === action.active)
      )) error = "";
    }
    if (version !== epoch) return;
    if (action.kind === "follow") pendingFollows.delete(action.uid);
    const refreshError = read().videos[bvid].error;
    if (refreshError && error) error += "。" + refreshError;
    const currentDialog = read().dialog;
    if (opened === modal && currentDialog?.bvid === bvid) {
      if (error) update({ dialog: { ...currentDialog, error } });
      else closeDialog();
    }
    patchVideo(bvid, { busy: false, error: error || refreshError });
  }
  async function link(url: string) {
    const version = thread;
    try { await adapter.invoke("open_comment_link", { url }); }
    catch { if (version === thread) patchVideo(read().bvid, { error: "无法打开此链接" }); }
  }
  return { inspect, reset, comments, toggleReplies, load, loadEmotes, draft, dialog, closeDialog, write, link };
}

/** 互动按钮上的数量：稿件的数字加上自己之后的操作；拿不到的为 undefined。 */
function interactionCounts({ video, status, base }: Pick<State["videos"][string], "video" | "status" | "base"> = {}) {
  const count = (value: number | null | undefined, now: number | boolean | undefined, before: number | boolean | undefined) =>
    value == null ? undefined : Math.max(0, value + Number(now ?? 0) - Number(before ?? 0));
  return {
    likes: count(video?.likes, status?.liked, base?.liked),
    coins: count(video?.coins, status?.coins, base?.coins),
    favorites: count(video?.favorites, status?.saved, base?.saved),
  };
}

type InteractionCallbacks = Omit<ReturnType<typeof createInteractionActions>, "reset">;
export type InteractionSnapshot = State;
export type { Comment, Draft, InteractionCommand, InteractionCallbacks };

export { initialInteractions, createInteractionActions, interactionCounts };
