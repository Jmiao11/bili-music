import type { SettingsSnapshot } from "../settings/settings-state.ts";
import type { AccountSnapshot } from "../account/account-state.ts";
import { accountMid } from "../account/account-state.ts";
import type { DeepReadonly } from "../../store/state-store.ts";
import { snapshotForLibrary } from "../../shared/track-utils.ts";
import { compareTimestampsDesc } from "../../shared/timestamp.ts";
import { normalizeLibraryEntry, libraryVideos, libraryVideoBvids, sameCollection, collectionInput } from "./library-entry.ts";

type VideoLibraryCommand = "list_favorites" | "list_playlists" | "list_unavailable_tracks" | "list_disabled_pages" | "toggle_favorite" | "create_playlist" | "rename_playlist" | "delete_playlist" | "add_to_playlist" | "remove_from_playlist" | "reorder_favorite" | "reorder_playlist_item" | "reorder_playlist" | "read_public_favorite_page" | "create_imported_playlist" | "purge_unavailable_tracks" | "set_page_disabled" | "clear_disabled_pages" | "open_bilibili_favorite";
type LibraryCommand = "list_account_favorite_folders" | "read_account_favorite_page" | "create_linked_playlist" | "refresh_linked_playlist" | "unlink_playlist" | "open_bilibili_source_url" | VideoLibraryCommand | "toggle_collection_favorite" | "add_collection_to_playlist" | "add_collection_videos_to_playlist" | "update_collection_entry" | "remove_collection_entry" | "restore_favorites" | "restore_playlist_items";

type LibraryAdapter = { invoke: <K extends LibraryCommand>(command: K, ...args: CommandArguments<K>) => Promise<CommandMap[K]["result"]>; report: (level: "warn" | "error", message: string, error: unknown) => void };
type ModalKind = "generic" | "name" | "delete" | "choose" | "favoriteImport" | "purge" | "loudness";
type CollectionChoose = { collection: DeepReadonly<CommandContract.LibraryCollection>; split: boolean };
type BatchLibraryItem = { kind: "video"; track: CommandContract.TrackSnapshotInput } | { kind: "collection"; collection: DeepReadonly<CommandContract.LibraryCollection> };
type BatchRemoveItem = { kind: "video"; bvid: string } | { kind: "collection"; entryId: string };
type LibraryDragKind = "favorites" | "playlistItems" | "playlists";
type LibraryDragState = { drag: { index: number; playlistId?: string } | null; saving: boolean; suppressClickUntil: number };
/** 读完的收藏夹，等用户选好再保存。 */
type FavoriteImport = { tracks: CommandContract.TrackSnapshotInput[]; skipped: number; duplicates: number; truncated: boolean };
type LinkFeedback = { busy: boolean; text: string; retry?: boolean };
type LibraryState = {
  disabledPages: Map<string, Set<number>>; disabledPagePending: Map<string, number | null>;
  drags: Record<LibraryDragKind, LibraryDragState>;
  favorites: CommandContract.LibraryEntry[]; favoriteBvids: Set<string>; playlists: CommandContract.Playlist[]; selectedPlaylistId: string; unavailableBvids: Map<string, string>; loadError: string;
  session: { kind: ModalKind; open: boolean; title: string; subtitle: string; version: number; busy: boolean; status: string;
    data: { folder?: CommandContract.AccountFavoriteFolder; collectionChoose?: CollectionChoose; batchTracks?: BatchLibraryItem[]; mode?: string; playlist?: CommandContract.Playlist | null; track?: CommandContract.TrackSnapshotInput | null; unavailable?: CommandMap["list_unavailable_tracks"]["result"]; reading?: { title: string; tracks: CommandContract.TrackSnapshotInput[]; page: number; skipped: number; duplicates: number; scanned: number; truncated: boolean }; found?: FavoriteImport | null; name?: string; link?: string; nameVisible?: boolean; linkDisabled?: boolean; focusName?: number; primaryLabel?: string } };
  view: {
    biliFavoritesOpen: boolean; folders: CommandContract.AccountFavoriteFoldersResponse | null;
    folderBusy: boolean; folderError: string; linking: boolean; linkError: string;
    linkFeedback: Record<string, LinkFeedback>;
    playlistDetail: boolean; rowsVersion: number | null; rowsKind: "all" | "playlists"; playbackVersion: number; playbackStatus: string | null; playlistsStatus: string | null; purgeStatus: { text: string; kind: "success" | "error" } | null; purgeBusy: boolean | null; sourceFeedback: { playlistId: string; text: string; fallback: boolean; version: number } | null };
};
type LibrarySnapshot = DeepReadonly<LibraryState>;
function initialLibraryState(): LibraryState {
  return { disabledPages: new Map(), disabledPagePending: new Map(), drags: { favorites: { drag: null, saving: false, suppressClickUntil: 0 }, playlistItems: { drag: null, saving: false, suppressClickUntil: 0 }, playlists: { drag: null, saving: false, suppressClickUntil: 0 } }, favorites: [], favoriteBvids: new Set(), playlists: [], selectedPlaylistId: "", unavailableBvids: new Map(), loadError: "",
    session: { kind: "generic", open: false, title: "", subtitle: "", version: 0, busy: false, status: "", data: {} },
    view: { biliFavoritesOpen: false, folders: null, folderBusy: false, folderError: "", linking: false, linkError: "", linkFeedback: {}, playlistDetail: false, rowsVersion: null, rowsKind: "all", playbackVersion: 0, playbackStatus: null, playlistsStatus: null, purgeStatus: null, purgeBusy: null, sourceFeedback: null } };
}
function isLibraryDragClickSuppressed(state: LibrarySnapshot, kind: LibraryDragKind, now: number): boolean { return state.drags[kind].drag !== null || now < state.drags[kind].suppressClickUntil; }
const sourceLabels = { "bili-fav": "B 站收藏夹", "bili-season": "UP 主合集", "bili-series": "UP 主系列", "bili-toview": "稍后再看" } as const;
function sourceLabel({ kind, isPrivate }: Pick<CommandContract.LinkedSource, "kind" | "isPrivate">): string {
  return kind === "bili-fav" && isPrivate ? "B 站私密收藏夹" : sourceLabels[kind];
}
function linkPaused(source: DeepReadonly<CommandContract.LinkedSource>, mid: number | undefined): boolean {
  return (source.isPrivate || source.kind === "bili-toview") && (!mid || source.accountMid !== mid);
}

function createLibraryActions(read: () => LibrarySnapshot, commit: (next: LibrarySnapshot, disabledResult?: { bvid: string; error: string | null }) => void, adapter: LibraryAdapter, readAccount?: () => AccountSnapshot, readSettingsSession?: () => SettingsSnapshot["session"]) {
  const update = (fields: Partial<LibrarySnapshot>, view: Partial<LibrarySnapshot["view"]> = {}) => {
    if (fields.favorites) { const favorites = fields.favorites.map(normalizeLibraryEntry); fields = { ...fields, favorites, favoriteBvids: libraryVideoBvids(favorites) }; }
    if (fields.playlists) fields = { ...fields, playlists: fields.playlists.map(p => ({ ...p, items: p.items.map(normalizeLibraryEntry) })) };
    const current = read(); const next = { ...current, ...fields, view: Object.keys(view).length ? { ...current.view, ...view, ...(Object.hasOwn(view, "playbackStatus") ? { playbackVersion: current.view.playbackVersion + 1 } : {}) } : current.view };
    if (fields.playlists || fields.selectedPlaylistId !== undefined) next.selectedPlaylistId = next.playlists.find(p => p.id === next.selectedPlaylistId)?.id ?? next.playlists[0]?.id ?? "";
    commit(next);
  };
  const refreshFields = (rowsKind: "all" | "playlists" = "all") => ({ rowsVersion: (read().view.rowsVersion ?? 0) + 1, rowsKind, playlistsStatus: null });
  const refresh = (kind: "all" | "playlists" = "all") => update({}, refreshFields(kind));
  const modal = (fields: Partial<LibrarySnapshot["session"]>) => update({ session: { ...read().session, ...fields } });
  const modalData = (fields: Partial<LibrarySnapshot["session"]["data"]>) => modal({ data: { ...read().session.data, ...fields } });
  function openedSession(kind: ModalKind, title: string, subtitle: string, data: LibrarySnapshot["session"]["data"] = {}) {
    return { ...read().session, kind, title, subtitle, data, open: true, version: read().session.version + 1, busy: false, status: "" };
  }
  function open(kind: ModalKind, title: string, subtitle: string, data: LibrarySnapshot["session"]["data"] = {}): void { update({ session: openedSession(kind, title, subtitle, data) }); }
  const finishedSession = () => ({ ...read().session, open: false, busy: false, version: read().session.version + 1 });
  function finish(fields: Partial<LibrarySnapshot>, view: Partial<LibrarySnapshot["view"]> = {}): void { update({ ...fields, session: finishedSession() }, { ...refreshFields(), ...view }); }
  function close(): void { update({ session: finishedSession() }); }
  function validateName(name: string, { excludeId = "" }: { excludeId?: string } = {}): { ok: false; message: string } | { ok: true; name: string } {
    const normalized = name.trim();
    if (!normalized) return { ok: false, message: "歌单名不能为空。" };
    if (read().playlists.some(p => p.id !== excludeId && p.name.trim().toLocaleLowerCase() === normalized.toLocaleLowerCase())) return { ok: false, message: "已存在同名歌单，请换个名字。" };
    return { ok: true, name: normalized };
  }
  function validateModalName(name: string, excludeId = "") {
    const result = validateName(name, { excludeId });
    if (!result.ok) { modal({ status: result.message, data: { ...read().session.data, focusName: (read().session.data.focusName ?? 0) + 1 } }); }
    return result;
  }
  let loadVersion = 0;
  async function readLibrary(onDisabledPages: (pages: CommandMap["list_disabled_pages"]["result"]) => void = () => {}): Promise<Partial<LibrarySnapshot>> {
    const version = ++loadVersion, before = read();
    try {
      const [favorites, playlists, unavailable, disabled] = await Promise.all([
        adapter.invoke("list_favorites"), adapter.invoke("list_playlists"),
        adapter.invoke("list_unavailable_tracks").catch(error => { adapter.report("warn", "unavailable tracks load failed:", error); return null; }),
        adapter.invoke("list_disabled_pages").catch(error => { adapter.report("warn", "disabled pages load failed:", error); return null; }),
      ]);
      if (version !== loadVersion) return {};
      const current = read();
      const fields = {
        ...(before.favorites === current.favorites && { favorites: favorites.map(normalizeLibraryEntry) }),
        ...(before.playlists === current.playlists && { playlists: playlists.map(p => ({ ...p, items: (p.items ?? []).map(normalizeLibraryEntry) })) }),
        ...(unavailable && before.unavailableBvids === current.unavailableBvids && { unavailableBvids: new Map(unavailable.map(t => [t.bvid.toLowerCase(), t.reason])) }),
        loadError: "",
      };
      if (!disabled || before.disabledPages !== current.disabledPages) return fields;
      const disabledPages = new Map(Object.entries(disabled).map(([bvid, cids]) => [bvid.toLowerCase(), new Set(cids)]));
      onDisabledPages(disabled);
      return { ...fields, disabledPages };
    } catch (error) {
      adapter.report("error", "library load failed:", error);
      return version === loadVersion ? { loadError: `本地资料库读取失败：${error}` } : {};
    }
  }
  async function load(onDisabledPages: Parameters<typeof readLibrary>[0] = () => {}): Promise<void> {
    const fields = await readLibrary(onDisabledPages);
    if (fields.loadError !== undefined) update(fields, refreshFields());
  }
  async function toggle(video: CommandContract.TrackSnapshotInput | null) {
    const track = video ? snapshotForLibrary(video) : null;
    if (!track?.bvid) { update({}, { playbackStatus: "请先选择一首歌曲。" }); return null; }
    try {
      const result = await adapter.invoke("toggle_favorite", { track }); const favorites = result.items.map(normalizeLibraryEntry);
      update({ favorites, favoriteBvids: libraryVideoBvids(favorites) }, { ...refreshFields(), playbackStatus: result.favorited ? "已加入「我喜欢的」。" : "已取消喜欢。" });
      return { track, favorited: result.favorited };
    } catch (error) { update({}, { playbackStatus: `喜欢操作失败：${error}` }); return { track, failed: true as const }; }
  }
  let folderVersion = 0;
  let accountVersion = 0;
  const closedFolders = { biliFavoritesOpen: false, folders: null, folderBusy: false, folderError: "", linking: false, linkError: "" };
  function resetAccount(): LibrarySnapshot {
    folderVersion++;
    accountVersion++;
    const state = read();
    return { ...state, view: { ...state.view, ...closedFolders, linkFeedback: {}, sourceFeedback: null },
      ...(state.session.kind === "favoriteImport" ? { session: { ...finishedSession(), data: {} } } : {}) };
  }
  async function browseFolders(): Promise<void> {
    if (!readAccount || !accountMid(readAccount())) return;
    const version = ++folderVersion;
    update({}, { ...closedFolders, playlistDetail: false, biliFavoritesOpen: true, folderBusy: true });
    try {
      const folders = await adapter.invoke("list_account_favorite_folders");
      if (!Array.isArray(folders?.created) || !Array.isArray(folders.collected)) throw Error("收藏夹列表不完整");
      if (version === folderVersion) update({}, { folders, folderBusy: false });
    } catch {
      if (version === folderVersion) update({}, { folderBusy: false, folderError: "收藏夹加载失败，请重试。" });
    }
  }
  function closeFolders(): void {
    if (!read().view.biliFavoritesOpen) return;
    folderVersion++;
    update({}, closedFolders);
  }
  function choosePlaylist(id: string): void {
    folderVersion++;
    update({ selectedPlaylistId: id }, { ...closedFolders, ...refreshFields("playlists"), playlistDetail: true });
    void refreshLink(id, false);
  }

  async function refreshLinkedOnStartup(): Promise<void> {
    const version = accountVersion;
    for (const playlist of read().playlists) {
      if (version !== accountVersion) return;
      if (playlist.linkedSource) await refreshLink(playlist.id, false);
    }
  }

  async function refreshLink(playlistId: string, manual: boolean): Promise<void> {
    const selected = () => read().playlists.find(p => p.id === playlistId);
    const source = selected()?.linkedSource;
    if (!source || read().view.linkFeedback[playlistId]?.busy) return;
    const account = readAccount?.();
    if (!account?.loaded || account.loggingOut || linkPaused(source, accountMid(account))) return;
    const version = accountVersion;
    const active = () => version === accountVersion && selected()?.linkedSource?.linkId === source.linkId;
    const feedback = (value: LinkFeedback) => ({ ...read().view.linkFeedback, [playlistId]: value });
    update({}, { linkFeedback: feedback({ busy: true, text: "正在更新…" }) });
    try {
      const result = await adapter.invoke("refresh_linked_playlist", { playlistId, manual });
      if (!active()) return;
      const success = result.status === "updated" || result.status === "up_to_date";
      const changes = [
        ...(result.added ? [`新增 ${result.added} 首`] : []),
        ...(result.markedRemoved ? [`${result.markedRemoved} 首来源已移除`] : []),
        ...(result.restored ? [`恢复 ${result.restored} 首`] : []),
      ];
      const text = result.message || {
        updated: changes.length ? `已更新（${changes.join("，")}）` : "已更新", up_to_date: "已是最新",
        restricted: "请求受限，请稍后重试", needs_login: "需要登录，已暂停更新",
        permission_denied: "没有来源访问权限", incomplete: "来源未读取完整", error: "刷新失败",
      }[result.status];
      const playlist = result.playlist ?? result.playlists?.find(p => p.id === playlistId);
      const playlists = playlist && read().playlists.map(p => p.id === playlistId ? playlist : p);
      update(playlists ? { playlists } : {}, { ...(playlists ? refreshFields("playlists") : {}),
        linkFeedback: feedback({ busy: false, text, retry: !success }) });
    } catch {
      if (active()) update({}, { linkFeedback: feedback({ busy: false, text: "刷新失败，请稍后重试", retry: true }) });
    }
  }
  function showUnlink(id = read().selectedPlaylistId): void {
    const playlist = read().playlists.find(p => p.id === id);
    if (playlist?.linkedSource) open("delete", "解除关联", `解除“${playlist.name}”的关联？`, { playlist, mode: "unlink", primaryLabel: "解除关联" });
  }
  async function createLinked(folder?: DeepReadonly<CommandContract.AccountFavoriteFolder>): Promise<void> {
    const { session, view } = read();
    const fromLink = session.open && session.kind === "favoriteImport";
    if (fromLink ? session.busy : view.linking || !view.biliFavoritesOpen) return;
    const request = folderVersion;
    const version = accountVersion;
    const active = () => version === accountVersion && (fromLink ? session.version === read().session.version : request === folderVersion);
    const url = session.data.link?.trim();
    if (fromLink && !url) { modal({ status: "请先粘贴来源链接。" }); return; }
    if (fromLink) modal({ busy: true, status: "正在关联…", data: { ...session.data, linkDisabled: true } });
    else update({}, { linking: true, linkError: "" });
    try {
      const result = await adapter.invoke("create_linked_playlist", fromLink ? { url } : folder ? {
        kind: folder.kind, mediaId: folder.mediaId, targetMid: folder.targetMid, collectionId: folder.collectionId,
        isPrivate: folder.isPrivate, url: folder.url,
      } : { kind: "bili-toview" });
      if (!active()) {
        update({ playlists: result.playlists }, refreshFields("playlists"));
        return;
      }
      const id = result.playlist.id;
      folderVersion++;
      update({ playlists: result.playlists, selectedPlaylistId: id, ...(fromLink ? { session: finishedSession() } : {}) },
        { ...closedFolders, ...refreshFields("playlists"), playlistDetail: true,
          linkFeedback: { ...read().view.linkFeedback, [id]: { busy: false, text: result.warning ?? `已关联 ${result.added} 首`, retry: !result.complete } } });
    } catch {
      if (!active()) return;
      const message = "关联失败，请检查来源、访问权限和歌单名称后重试。";
      if (fromLink) modal({ busy: false, status: message, data: session.data });
      else update({}, { linking: false, linkError: message });
    }
  }
  function showPlaylistOverview(): void { if (read().view.playlistDetail) update({}, { playlistDetail: false }); }
  function markUnavailable(bvid: string, reason: string): void { const values = new Map(read().unavailableBvids); values.set(bvid.toLowerCase(), reason); update({ unavailableBvids: values }); }
  function clearUnavailable(bvid: string): boolean { if (!read().unavailableBvids.has(bvid.toLowerCase())) return false; const values = new Map(read().unavailableBvids); values.delete(bvid.toLowerCase()); update({ unavailableBvids: values }); return true; }
  function showName(mode: string, playlist: LibrarySnapshot["playlists"][number] | null = null, track: LibrarySnapshot["session"]["data"]["track"] = null): void {
    open("name", mode === "rename" ? "重命名歌单" : "新建歌单", mode === "rename" ? "换一个清晰的名字，方便之后找到。" : "创建后可以继续加入当前歌曲。", { mode, playlist, track, name: mode === "rename" ? playlist?.name ?? "" : "" });
  }
  async function createPlaylist(name: string) {
    const known = new Set(read().playlists.map(p => p.id));
    const playlists = await adapter.invoke("create_playlist", { name });
    const created = playlists.filter(p => !known.has(p.id) && p.name === name)
      .sort((a, b) => compareTimestampsDesc(a.createdAt, b.createdAt))[0];
    if (!created) throw Error("无法确认新建的歌单，请刷新歌单列表。");
    return { playlists, created };
  }
  async function submitName(name: string): Promise<void> {
    const { mode, playlist, track } = read().session.data; const rename = mode === "rename";
    const validation = validateModalName(name, playlist?.id); if (!validation.ok) return;
    const version = read().session.version; modal({ busy: true, status: rename ? "正在保存…" : "正在创建…" });
    try {
      if (rename) {
        if (!playlist) return;
        const playlists = await adapter.invoke("rename_playlist", { id: playlist.id, name: validation.name });
        if (read().session.version === version) finish({ playlists });
        else update({ playlists }, refreshFields("playlists"));
      } else {
        const { playlists, created } = await createPlaylist(validation.name);
        if (read().session.version !== version) return update({ playlists }, refreshFields("playlists"));
        if (!track) return finish({ playlists, selectedPlaylistId: created.id }, { playlistDetail: true });
        update({ playlists, selectedPlaylistId: created.id });
        const added = await adapter.invoke("add_to_playlist", { id: created.id, track });
        if (read().session.version === version) finish({ playlists: added }, { playlistDetail: true, playbackStatus: `已加入歌单“${created.name}”。` });
        else update({ playlists: added }, refreshFields("playlists"));
      }
    } catch (error) { if (read().session.version === version) modal({ busy: false, status: `${rename ? "改名" : "新建"}失败：${error}` }); }
    finally { if (read().session.busy && (read().session.version === version || !read().session.open)) modal({ busy: false }); }
  }
  function showDelete(): void { const p = read().playlists.find(p => p.id === read().selectedPlaylistId); if (p) open("delete", "删除歌单", `确认删除“${p.name}”？歌曲本身不会被删除。`, { playlist: p }); }
  async function submitDelete(): Promise<void> {
    const p = read().session.data.playlist; if (!p) return; const version = read().session.version;
    if (read().session.data.mode === "unlink") {
      modal({ busy: true, status: "正在解除关联…" });
      try {
        const playlists = await adapter.invoke("unlink_playlist", { playlistId: p.id });
        if (read().session.version === version) finish({ playlists }, { sourceFeedback: null });
        else update({ playlists }, refreshFields("playlists"));
      } catch {
        if (read().session.version === version) modal({ busy: false, status: "解除关联失败，请重试。" });
      }
      return;
    }
    modal({ busy: true, status: "正在删除…" });
    try {
      const playlists = await adapter.invoke("delete_playlist", { id: p.id });
      const view = p.id === read().selectedPlaylistId ? { playlistDetail: false } : {};
      if (read().session.version === version) finish({ playlists }, view);
      else update({ playlists }, { ...refreshFields("playlists"), ...view });
    } catch (error) {
      if (read().session.version === version) modal({ busy: false, status: `删除失败：${error}` });
    }
  }
  function showChoose(video: CommandContract.TrackSnapshotInput | null): void {
    const track = video ? snapshotForLibrary(video) : null;
    if (!track?.bvid) { update({}, { playbackStatus: "请先选择一首歌曲。" }); return; }
    open("choose", "加入歌单", "选择一个歌单，或新建后加入。", { track, name: "" });
  }
  function showBatchChoose(items: readonly BatchLibraryItem[]): void {
    const normalized: BatchLibraryItem[] = [];
    const seenVideos = new Set<string>();
    const seenCollections = new Set<number>();
    for (const item of items) {
      if (item.kind === "collection") {
        if (seenCollections.has(item.collection.collectionId)) continue;
        seenCollections.add(item.collection.collectionId);
        normalized.push(item);
      } else {
        const track = snapshotForLibrary(item.track);
        const key = track.bvid.toLowerCase();
        if (!key || seenVideos.has(key)) continue;
        seenVideos.add(key);
        normalized.push({ kind: "video", track });
      }
    }
    if (!normalized.length) { update({}, { playbackStatus: "请先选择歌曲。" }); return; }
    if (normalized.length === 1) {
      const only = normalized[0];
      if (only.kind === "collection") showCollectionChoose(only.collection);
      else showChoose(only.track);
      return;
    }
    open("choose", "批量加入歌单", `已选 ${normalized.length} 项 · 选择一个歌单，或新建后加入。`, { batchTracks: normalized, name: "" });
  }
  async function addBatchToPlaylist(playlist: LibrarySnapshot["playlists"][number], items: readonly BatchLibraryItem[], playlists?: LibrarySnapshot["playlists"], version = read().session.version): Promise<void> {
    const existingBvids = new Set(libraryVideos(playlist.items).map(t => t.bvid.toLowerCase()));
    const existingCollections = new Set(playlist.items.flatMap(entry => entry.kind === "collection" ? [entry.collectionId] : []));
    const pending = items.filter(item => item.kind === "collection" ? !existingCollections.has(item.collection.collectionId) : !existingBvids.has(item.track.bvid.toLowerCase()));
    const skipped = items.length - pending.length;
    if (!pending.length) {
      modal({ ...(playlists ? { busy: false } : {}), status: `所选曲目已在歌单“${playlist.name}”中，无需重复加入。` });
      return;
    }
    update({ ...(playlists ? { playlists } : {}), session: { ...read().session, status: `正在加入“${playlist.name}”…` } });
    let latest: CommandContract.Playlist[] | null = null;
    let added = 0;
    try {
      for (const item of pending) {
        latest = item.kind === "collection"
          ? await adapter.invoke("add_collection_to_playlist", { id: playlist.id, collection: collectionInput(item.collection) })
          : await adapter.invoke("add_to_playlist", { id: playlist.id, track: item.track });
        added += 1;
      }
      const note = skipped > 0 ? `，跳过 ${skipped} 项重复` : "";
      const message = `已加入 ${added} 项到歌单“${playlist.name}”${note}。`;
      if (read().session.version === version) finish({ ...(latest ? { playlists: latest } : {}), selectedPlaylistId: playlist.id }, { playbackStatus: message });
      else if (latest) update({ playlists: latest }, { ...refreshFields(), playbackStatus: message });
    } catch (error) {
      if (latest) update({ playlists: latest }, refreshFields("playlists"));
      if (read().session.version === version) modal({ busy: false, status: `加入歌单失败：${error}` });
    }
  }
  async function addTrack(playlist: LibrarySnapshot["playlists"][number], track: CommandContract.TrackSnapshotInput, playlists?: LibrarySnapshot["playlists"], version = read().session.version): Promise<void> {
    update({ ...(playlists ? { playlists } : {}), session: { ...read().session, status: `正在加入“${playlist.name}”…` } });
    try {
      const added = await adapter.invoke("add_to_playlist", { id: playlist.id, track });
      if (read().session.version === version) finish({ playlists: added, selectedPlaylistId: playlist.id }, { playbackStatus: `已加入歌单“${playlist.name}”。` });
      else update({ playlists: added }, refreshFields("playlists"));
    } catch (error) {
      if (read().session.version === version) modal({ ...(playlists ? { busy: false } : {}), status: String(error).includes("歌曲已在歌单") ? `${error}` : `加入歌单失败：${error}` });
    }
  }
  async function submitChoose(id: string): Promise<void> {
    if (read().session.busy) return;
    if (read().session.data.collectionChoose) { await submitCollectionChoose(id); return; }
    const p = read().playlists.find(p => p.id === id);
    if (!p) return;
    const batch = read().session.data.batchTracks;
    if (batch?.length) {
      const version = read().session.version; modal({ busy: true });
      try { await addBatchToPlaylist(p, batch, undefined, version); }
      finally { if (read().session.version === version || !read().session.open) modal({ busy: false }); }
      return;
    }
    const track = read().session.data.track; if (!track) return;
    if (libraryVideos(p.items).some(t => t.bvid.toLowerCase() === track.bvid.toLowerCase())) { modal({ status: `该歌曲已在歌单“${p.name}”中，无需重复加入。` }); return; }
    const version = read().session.version; modal({ busy: true });
    try { await addTrack(p, track, undefined, version); }
    finally { if (read().session.version === version || !read().session.open) modal({ busy: false }); }
  }
  async function createAndAdd(name: string): Promise<void> {
    if (read().session.busy) return;
    if (read().session.data.collectionChoose) { await createCollectionPlaylist(name); return; }
    const batch = read().session.data.batchTracks;
    const track = read().session.data.track; if (!track && !batch?.length) return; const validation = validateModalName(name); if (!validation.ok) return;
    const version = read().session.version; modal({ busy: true, status: "正在创建…" });
    try {
      const { playlists, created } = await createPlaylist(validation.name);
      if (read().session.version !== version) return update({ playlists }, refreshFields("playlists"));
      if (batch?.length) await addBatchToPlaylist(created, batch, playlists, version);
      else if (track) await addTrack(created, track, playlists, version);
    }
    catch (error) { if (read().session.version === version) modal({ busy: false, status: `新建歌单失败：${error}` }); }
    finally { if (read().session.version === version || !read().session.open) modal({ busy: false }); }
  }
  async function removeTrack(id: string, bvid: string): Promise<void> { try { update({ playlists: await adapter.invoke("remove_from_playlist", { id, bvid }) }, refreshFields()); } catch (error) { update({}, { playlistsStatus: `移除失败：${error}` }); } }
  /** 撤销移除：放回原来的位置。playlistId 为空时是「我喜欢的」。 */
  async function restoreEntries(playlistId: string | null, items: CommandContract.RestoredEntry[]): Promise<void> {
    update(playlistId === null ? { favorites: await adapter.invoke("restore_favorites", { items }) }
      : { playlists: await adapter.invoke("restore_playlist_items", { id: playlistId, items }) }, refreshFields());
  }
  async function batchUnfavorite(items: readonly BatchLibraryItem[]): Promise<number> {
    let removed = 0;
    let latestFavorites: LibrarySnapshot["favorites"] | null = null;
    try {
      for (const item of items) {
        if (item.kind === "collection") {
          const entry = read().favorites.find(e => sameCollection(e, item.collection.collectionId));
          if (!entry) continue;
          await adapter.invoke("remove_collection_entry", { entryId: entry.entryId, playlistId: null });
          latestFavorites = (latestFavorites ?? read().favorites).filter(e => e.entryId !== entry.entryId);
          removed += 1;
        } else {
          const track = snapshotForLibrary(item.track);
          if (!track.bvid || !read().favoriteBvids.has(track.bvid.toLowerCase())) continue;
          const result = await adapter.invoke("toggle_favorite", { track });
          latestFavorites = result.items.map(normalizeLibraryEntry);
          removed += 1;
        }
      }
      if (latestFavorites) {
        update({ favorites: latestFavorites }, { ...refreshFields(), playbackStatus: `已取消喜欢 ${removed} 项。` });
      }
      return removed;
    } catch (error) {
      if (latestFavorites) update({ favorites: latestFavorites }, refreshFields());
      update({}, { playbackStatus: `批量取消喜欢失败：${error}` });
      return removed;
    }
  }
  async function batchRemoveFromPlaylist(id: string, items: readonly BatchRemoveItem[]): Promise<number> {
    let removed = 0;
    let latestPlaylists: LibrarySnapshot["playlists"] | null = null;
    try {
      for (const item of items) {
        if (item.kind === "collection") {
          await adapter.invoke("remove_collection_entry", { entryId: item.entryId, playlistId: id });
          latestPlaylists = (latestPlaylists ?? read().playlists).map(p => p.id === id ? { ...p, items: p.items.filter(e => e.entryId !== item.entryId) } : p);
          removed += 1;
        } else {
          latestPlaylists = await adapter.invoke("remove_from_playlist", { id, bvid: item.bvid });
          removed += 1;
        }
      }
      if (latestPlaylists) {
        update({ playlists: latestPlaylists }, { ...refreshFields(), playbackStatus: `已从歌单移出 ${removed} 项。` });
      }
      return removed;
    } catch (error) {
      if (latestPlaylists) update({ playlists: latestPlaylists }, refreshFields());
      update({}, { playbackStatus: `批量移出失败：${error}` });
      return removed;
    }
  }
  function setModalLink(link: string): void {
    const linkOnly = /\/(?:lists\/\d+|channel\/(?:collection|series)detail)(?:[/?#]|$)/i.test(link);
    modalData({ link, mode: linkOnly ? "linkOnly" : undefined, primaryLabel: linkOnly ? "关联歌单" : "读取收藏夹" });
  }
  function showImport(folder?: DeepReadonly<CommandContract.AccountFavoriteFolder>): void {
    if (folder) {
      open("favoriteImport", "导入 B 站收藏夹", "导入一次，之后不会自动更新。", { folder, link: folder.url, linkDisabled: true, primaryLabel: "读取收藏夹" });
      void submitImport(folder.url, "");
      return;
    }
    open("favoriteImport", "导入 B站收藏夹", "仅支持公开收藏夹，最多导入 200 个有效视频；失效或无法导入的条目将跳过。", { found: null, name: "", link: "", nameVisible: false, linkDisabled: false, primaryLabel: "读取收藏夹" });
  }
  /** 第一次提交把收藏夹读完并列出来，第二次提交保存选中的歌。 */
  async function submitImport(link: string, name: string, picked?: readonly string[]): Promise<void> {
    if (read().session.busy) return;
    const version = read().session.version, active = () => version === read().session.version;
    if (read().session.data.mode === "linkOnly") return createLinked();
    const { folder, found } = read().session.data;
    const readPage = (page: number, existing: string[]) => folder?.isPrivate && folder.mediaId
      ? adapter.invoke("read_account_favorite_page", { mediaId: folder.mediaId, page, existing })
      : adapter.invoke("read_public_favorite_page", { link, page, existing });
    try {
      if (!found) {
        modal({ busy: true, status: "正在读取收藏夹第 1 页…", data: { ...read().session.data, link, linkDisabled: true } });
        // 中途失败时留住已读的页，重试从没读到的那页继续。
        const reading = { title: "", tracks: [] as CommandContract.TrackSnapshotInput[], page: 0, skipped: 0, duplicates: 0, scanned: 0, truncated: false, ...read().session.data.reading };
        for (let more = true; more && active();) {
          if (reading.page) modal({ busy: true, status: `已读取第 ${reading.page} 页 · 已检查 ${reading.scanned} 条 · 有效 ${reading.tracks.length}/200 · 跳过 ${reading.skipped} 条` });
          const result = await readPage(reading.page + 1, reading.tracks.map(track => track.bvid));
          if (!active()) return;
          reading.title ||= result.title; reading.tracks = [...reading.tracks, ...result.items]; reading.page += 1;
          reading.skipped += result.skipped; reading.duplicates += result.duplicates; reading.scanned += result.scanned; reading.truncated = result.truncated;
          more = result.hasMore;
          if (more) modalData({ reading: { ...reading } });
        }
        const { tracks, skipped, duplicates, truncated } = reading, title = Array.from(reading.title);
        if (!active()) return;
        if (!tracks.length) { modal({ busy: false, status: `没有可导入的视频，已跳过 ${skipped} 条，未创建歌单。`, data: { ...read().session.data, reading: undefined, linkDisabled: Boolean(folder) } }); return; }
        modal({ busy: false, status: title.length > 40 ? "标题较长，请确认缩短后的名称。" : "", data: { ...read().session.data, reading: undefined, found: { tracks, skipped, duplicates, truncated }, name: title.slice(0, 40).join(""), nameVisible: true, focusName: (read().session.data.focusName ?? 0) + 1, primaryLabel: undefined } });
        return;
      }
      const validation = validateModalName(name); if (!validation.ok) return;
      const keep = picked && new Set(picked), tracks = found.tracks.filter(track => !keep || keep.has(track.bvid));
      if (!tracks.length) { modal({ status: "至少选一首再导入。" }); return; }
      modal({ busy: true, status: `正在保存 ${tracks.length} 首…` });
      const created = await adapter.invoke("create_imported_playlist", { name: validation.name, tracks: tracks.map(track => ({ ...track })), sourceUrl: link });
      if (folder && !active()) return;
      update({ playlists: [...read().playlists, created], selectedPlaylistId: created.id, ...(active() ? { session: finishedSession() } : read().session.version === version + 1 && !read().session.open ? { session: { ...read().session, busy: false } } : {}) }, { ...(active() && read().view.biliFavoritesOpen ? { ...closedFolders, playlistDetail: true } : {}), ...refreshFields(), playlistsStatus: `已创建“${created.name}”，导入 ${created.items.length} 条，跳过失效或无法导入 ${found.skipped} 条${found.duplicates ? `，去重 ${found.duplicates} 条` : ""}。${found.truncated ? "已达到 200 条上限，剩余内容未导入。" : ""}` });
    } catch (error) { if (active()) modal({ busy: false, status: `导入失败：${error}。未创建歌单，可重试。`, data: { ...read().session.data, ...(!found && !folder && !read().session.data.reading ? { linkDisabled: false } : {}) } }); }
    finally { if (read().session.busy && (active() || read().session.version === version + 1 && !read().session.open)) modal({ busy: false }); }
  }
  async function showPurge(): Promise<void> {
    const version = read().session.version, page = readSettingsSession?.();
    const current = () => version === read().session.version && page === readSettingsSession?.();
    update({}, { purgeBusy: true }); let unavailable;
    try { unavailable = await adapter.invoke("list_unavailable_tracks"); }
    catch (error) {
      update({}, { purgeBusy: false, ...(current() && { purgeStatus: { text: `读取失效曲目失败：${error}`, kind: "error" } }) });
      return;
    }
    if (!current()) return update({}, { purgeBusy: false });
    update({ session: openedSession("purge", "清理失效曲目", "以下歌曲已无法播放，确认后会从收藏和所有歌单中移除。", { unavailable }) }, { purgeBusy: false });
  }
  async function toggleCollectionFavorite(collection: DeepReadonly<CommandContract.LibraryCollection>): Promise<void> {
    try {
      const result = await adapter.invoke("toggle_collection_favorite", { collection: collectionInput(collection) });
      update({ favorites: result.items }, { ...refreshFields(), playbackStatus: result.favorited ? "已喜欢整个合集。" : "已取消喜欢合集。" });
    } catch (error) { update({}, { playbackStatus: `喜欢合集失败：${error}` }); }
  }
  function showCollectionChoose(collection: DeepReadonly<CommandContract.LibraryCollection>, split = false): void {
    open("choose", split ? `加入 ${collection.videoCount} 个视频（拆成单曲）` : "加入整个合集", `「${collection.title}」${split ? " · 复制当前完整快照，以后不跟随合集更新。" : " · 后续打开时跟随 B站更新。"}`,
      { collectionChoose: { collection, split }, name: "" });
  }
  async function addCollectionChoice(id: string, version: number): Promise<void> {
    const choice = read().session.data.collectionChoose; if (!choice) return;
    const collection = collectionInput(choice.collection);
    const result = choice.split ? await adapter.invoke("add_collection_videos_to_playlist", { id, collection })
      : { playlists: await adapter.invoke("add_collection_to_playlist", { id, collection }), added: 1, duplicates: 0 };
    const message = choice.split ? `已加入 ${result.added} 个视频，重复 ${result.duplicates} 个。` : "已将整个合集加入歌单。";
    if (read().session.version === version) finish({ playlists: result.playlists, selectedPlaylistId: id }, { playbackStatus: message });
    else update({ playlists: result.playlists }, { ...refreshFields(), playbackStatus: message });
  }
  async function submitCollectionChoose(id: string): Promise<void> {
    const choice = read().session.data.collectionChoose, playlist = read().playlists.find(p => p.id === id); if (!choice || !playlist) return;
    if (!choice.split && playlist.items.some(entry => sameCollection(entry, choice.collection.collectionId))) { modal({ status: "该合集已在歌单中，无需重复加入。" }); return; }
    const version = read().session.version; modal({ busy: true, status: "正在加入…" });
    try { await addCollectionChoice(id, version); }
    catch (error) { if (read().session.version === version) modal({ busy: false, status: `加入歌单失败：${error}` }); }
  }
  async function createCollectionPlaylist(name: string): Promise<void> {
    const validation = validateModalName(name); if (!validation.ok) return;
    const version = read().session.version; modal({ busy: true, status: "正在创建…" });
    try {
      const { playlists, created } = await createPlaylist(validation.name);
      update({ playlists });
      if (read().session.version === version) await addCollectionChoice(created.id, version);
    } catch (error) { if (read().session.version === version) modal({ busy: false, status: `新建并加入失败：${error}` }); }
    finally { if (read().session.version === version && read().session.busy) modal({ busy: false }); }
  }
  async function removeCollection(entryId: string, playlistId: string | null): Promise<void> {
    try {
      await adapter.invoke("remove_collection_entry", { entryId, playlistId });
      update(playlistId ? { playlists: read().playlists.map(p => p.id === playlistId ? { ...p, items: p.items.filter(entry => entry.entryId !== entryId) } : p) }
        : { favorites: read().favorites.filter(entry => entry.entryId !== entryId) }, refreshFields());
    } catch (error) { update({}, { playbackStatus: `移除合集失败：${error}` }); }
  }
  async function refreshCollectionEntry(reference: { entryId: string; playlistId: string | null }, collection: DeepReadonly<CommandContract.LibraryCollection>): Promise<boolean> {
    const entries = () => reference.playlistId ? read().playlists.find(p => p.id === reference.playlistId)?.items ?? [] : read().favorites;
    const exists = () => entries().some(entry => entry.entryId === reference.entryId && sameCollection(entry, collection.collectionId));
    if (!exists()) return false;
    if (!await adapter.invoke("update_collection_entry", { ...reference, collection: collectionInput(collection) }) || !exists()) return false;
    const replace = (entry: LibrarySnapshot["favorites"][number]) => entry.entryId === reference.entryId && entry.kind === "collection" ? { ...entry, ...collection, addedAt: entry.addedAt } : entry;
    update(reference.playlistId ? { playlists: read().playlists.map(p => p.id === reference.playlistId ? { ...p, items: p.items.map(replace) } : p) }
      : { favorites: read().favorites.map(replace) }, refreshFields());
    return true;
  }
  async function submitPurge(onDisabledPages: Parameters<typeof load>[0] = () => {}): Promise<void> {
    const { version, data } = read().session;
    if (!data.unavailable) return;
    const bvids = data.unavailable.map(item => item.bvid);
    modal({ busy: true, status: "正在清理…" });
    try {
      const result = await adapter.invoke("purge_unavailable_tracks", { bvids });
      const fields = await readLibrary(onDisabledPages);
      if (read().session.version === version) finish(fields, { purgeStatus: { text: `已清理 ${result.clearedMarks} 首失效曲目。`, kind: "success" } });
      else update(fields, refreshFields());
    } catch (error) {
      if (read().session.version === version) modal({ busy: false, status: `清理失效曲目失败：${error}` });
    }
  }
  function startDrag(kind: LibraryDragKind, index: number, playlistId?: string): boolean {
    if (read().drags[kind].saving) return false;
    update({ drags: { ...read().drags, [kind]: { ...read().drags[kind], drag: { index, ...(playlistId === undefined ? {} : { playlistId }) } } } }); return true;
  }
  function finishDrag(kind: LibraryDragKind, now: number, save = false): void { update({ drags: { ...read().drags, [kind]: { ...read().drags[kind], drag: null, saving: save || read().drags[kind].saving, suppressClickUntil: now + 400 } } }); }
  function beginDragSave(kind: LibraryDragKind): boolean {
    if (read().drags[kind].saving) return false;
    update({ drags: { ...read().drags, [kind]: { ...read().drags[kind], saving: true } } }); return true;
  }
  function finishDragSave(kind: LibraryDragKind): void {
    if (!read().drags[kind].saving) return;
    update({ drags: { ...read().drags, [kind]: { ...read().drags[kind], saving: false } } }, refreshFields());
  }
  async function persistOrder(kind: LibraryDragKind, request: () => Promise<Partial<LibrarySnapshot>>): Promise<void> {
    try {
      const fields = await request();
      if (read().drags[kind].saving) update({ ...fields, drags: { ...read().drags, [kind]: { ...read().drags[kind], saving: false } } }, refreshFields());
      else update(fields);
    } catch (error) { finishDragSave(kind); throw error; }
  }
  function reorderFavorites(fromIndex: number, toIndex: number): Promise<void> { return persistOrder("favorites", async () => { const favorites = (await adapter.invoke("reorder_favorite", { fromIndex, toIndex })).map(normalizeLibraryEntry); return { favorites, favoriteBvids: libraryVideoBvids(favorites) }; }); }
  function reorderPlaylistItems(id: string, fromIndex: number, toIndex: number): Promise<void> { return persistOrder("playlistItems", async () => ({ playlists: await adapter.invoke("reorder_playlist_item", { id, fromIndex, toIndex }) })); }
  function reorderPlaylists(fromIndex: number, toIndex: number): Promise<void> { return persistOrder("playlists", async () => ({ playlists: await adapter.invoke("reorder_playlist", { fromIndex, toIndex }) })); }
  async function saveDisabledPages(bvid: string, cid: number | null, disabled = false): Promise<void> {
    const key = bvid.toLowerCase(); if (read().disabledPagePending.has(key)) return;
    const before = new Set(read().disabledPages.get(key) ?? []), after = new Set(before);
    if (cid === null) after.clear(); else if (disabled) after.add(cid); else after.delete(cid);
    const preferences = new Map(read().disabledPages), pending = new Map(read().disabledPagePending);
    if (after.size) preferences.set(key, after); else preferences.delete(key); pending.set(key, cid);
    commit({ ...read(), disabledPages: preferences, disabledPagePending: pending }, { bvid, error: "" });
    let errorText = "";
    try { if (cid === null) await adapter.invoke("clear_disabled_pages", { bvid }); else await adapter.invoke("set_page_disabled", { bvid, cid, disabled }); }
    catch (error) { errorText = `保存分P设置失败：${error}`; }
    const values = new Map(read().disabledPages), completed = new Map(read().disabledPagePending); completed.delete(key);
    if (errorText) { if (before.size) values.set(key, before); else values.delete(key); }
    commit({ ...read(), disabledPages: errorText ? values : read().disabledPages, disabledPagePending: completed }, { bvid, error: errorText || null });
  }
  function setSourceFeedback(playlistId: string, text: string, fallback = false): void {
    const version = (read().view.sourceFeedback?.version ?? 0) + 1;
    update({}, { sourceFeedback: { playlistId, text, fallback, version } });
  }
  async function openPlaylistSource(): Promise<void> {
    const playlist = read().playlists.find(p => p.id === read().selectedPlaylistId) ?? read().playlists[0];
    const url = playlist?.linkedSource?.url ?? playlist?.source?.url;
    if (!playlist || !url) return;
    try {
      if (playlist.linkedSource) await adapter.invoke("open_bilibili_source_url", { url });
      else await adapter.invoke("open_bilibili_favorite", { url });
    }
    catch (error) { setSourceFeedback(playlist.id, `打开失败：${error}`); }
  }
  return { restoreEntries, refreshLinkedOnStartup, resetAccount, browseFolders, closeFolders, createLinked, refreshLink, showUnlink, batchRemoveFromPlaylist, batchUnfavorite, showBatchChoose, showPlaylistOverview, toggleCollectionFavorite, showCollectionChoose, removeCollection, refreshCollectionEntry, changeDisabledPages: saveDisabledPages, beginDragSave, finishDrag, finishDragSave, startDrag, choosePlaylist, clearUnavailable, closeModal: close, createAndAdd, loadLibrary: load, markUnavailable, openModal: open, openPlaylistSource, refreshViews: () => refresh(), removeTrack, reorderFavorites, reorderPlaylistItems, reorderPlaylists, setModalName: (name: string) => modalData({ name }), setModalLink, setSourceFeedback, showChoose, showDelete, showImport, showName, showPurge, submitChoose, submitDelete, submitImport, submitName, submitPurge, toggleFavorite: toggle, validatePlaylistName: validateName };
}

export { linkPaused, sourceLabel, createLibraryActions, initialLibraryState, isLibraryDragClickSuppressed };
export type { BatchLibraryItem, BatchRemoveItem, LibraryCommand, LibrarySnapshot };
