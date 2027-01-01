import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationStore } from "../ui/store/app-state.ts";
import { initializeApplicationStore } from "../ui/store/application-store.ts";
import { initializeAccountOnStartup } from "../ui/features/account/account-controller.ts";
import { interactionCounts } from "../ui/features/interactions/interaction-state.ts";
import { resolveVipBadge } from "../ui/features/account/account-state.ts";
import { projectActualQuality, projectAudioQualityLabel, projectQualityMenuOptions } from "../ui/features/playback/playback-display-view.ts";

function sampleProfile(overrides: Partial<CommandContract.AccountProfile> = {}): CommandContract.AccountProfile {
  return {
    mid: 42001234,
    uname: "测试音乐人",
    avatarUrl: "https://i0.hdslb.com/bfs/face/synthetic.jpg",
    level: 6, levelExp: null, levelMinExp: null, levelNextExp: null, coins: null,
    seniorMember: false,
    vipActive: true,
    vipType: 2,
    vipLabel: "年度大会员",
    vipTheme: "annual_vip",
    vipDueDate: 1900000000000,
    ...overrides,
  };
}

function sampleView(overrides: Partial<CommandContract.AccountStatusView> = {}): CommandContract.AccountStatusView {
  return {
    status: "guest",
    profile: null,
    health: "idle",
    notice: null,
    activePlaybackSource: "guest",
    cookiesFileState: "missing",
    generation: 0,
    checkedAt: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("account state starts in guest mode and isolates stale in-flight refresh across logout", async () => {
  const pendingRefresh = deferred<CommandContract.AccountStatusView>();
  const store = createApplicationStore({
    invoke: (async (command: string) => {
      if (command === "get_account_status") {
        return sampleView({
          status: "authenticated",
          profile: sampleProfile(),
          health: "ok",
          activePlaybackSource: "account",
          generation: 1,
          checkedAt: 1760000000000,
        });
      }
      if (command === "refresh_account_profile") return pendingRefresh.promise;
      if (command === "account_logout") {
        return sampleView({
          status: "guest",
          profile: null,
          health: "idle",
          activePlaybackSource: "guest",
          generation: 2,
        });
      }
      throw new Error("Unexpected command: " + command);
    }) as never,
    setTimeout: () => 0,
    clearTimeout() {},
    report() {},
  }, { freeze: true });

  assert.equal(store.getState().account.status, "guest");
  assert.equal(store.getState().account.generation, 0);

  await store.actions.account.hydrateStatus();
  assert.equal(store.getState().account.status, "authenticated");
  assert.equal(store.getState().account.profile?.uname, "测试音乐人");
  assert.equal(store.getState().account.generation, 1);

  const refreshing = store.actions.account.refreshProfile();
  assert.equal(store.getState().account.refreshing, true);

  const loggedOut = await store.actions.account.logout();
  assert.equal(loggedOut, true);
  assert.equal(store.getState().account.status, "guest");
  assert.equal(store.getState().account.profile, null);
  assert.equal(store.getState().account.generation, 2);

  // Old generation response arriving after logout must be discarded.
  pendingRefresh.resolve(sampleView({
    status: "authenticated",
    profile: sampleProfile({ uname: "旧账号晚到结果" }),
    health: "ok",
    activePlaybackSource: "account",
    generation: 1,
  }));
  const applied = await refreshing;
  assert.equal(applied, false);
  assert.equal(store.getState().account.status, "guest");
  assert.equal(store.getState().account.profile, null);
  assert.equal(store.getState().account.generation, 2);
});

test("解锁时设置抢先读到新代际，迟到的刷新不能卡住下一次重试", async () => {
  const first = deferred<CommandContract.AccountStatusView>();
  const retry = deferred<CommandContract.AccountStatusView>();
  const unlocked = sampleView({ status: "authenticated", activePlaybackSource: "account", generation: 1 });
  let requests = 0;
  const store = createApplicationStore({
    invoke: (async (command: string) => {
      if (command === "get_account_status") return unlocked;
      if (command === "refresh_account_profile") return ++requests === 1 ? first.promise : retry.promise;
      throw Error(command);
    }) as never,
    setTimeout: () => 0, clearTimeout() {}, report() {},
  }, { freeze: true });
  const { account } = store.actions;
  account.applyView(sampleView({ status: "locked" }));
  const old = account.refreshProfile();
  assert.equal(store.getState().account.refreshing, true);
  await account.hydrateStatus();
  assert.equal(store.getState().account.refreshing, false);
  const current = account.refreshProfile();
  await account.hydrateStatus();
  first.resolve({ ...unlocked, profile: sampleProfile({ uname: "迟到的资料" }) });
  assert.equal(await old, false);
  assert.equal(store.getState().account.refreshing, true);
  assert.equal(store.getState().account.profile, null);
  retry.resolve({ ...unlocked, profile: sampleProfile() });
  assert.equal(await current, true);
  assert.equal(store.getState().account.profile?.uname, "测试音乐人");
  assert.equal(store.getState().account.refreshing, false);
});

test("refresh errors distinguish network and risk control without deleting authenticated state", async () => {
  let mode: "network" | "risk" | "expired" = "network";
  const store = createApplicationStore({
    invoke: (async (command: string) => {
      if (command === "get_account_status") {
        return sampleView({
          status: "authenticated",
          profile: sampleProfile(),
          health: "ok",
          activePlaybackSource: "account",
          generation: 1,
        });
      }
      if (command === "refresh_account_profile") {
        if (mode === "network") throw new Error("connection timed out");
        if (mode === "risk") throw new Error("HTTP 412 v_voucher triggered");
        return sampleView({
          status: "expired",
          profile: sampleProfile(),
          health: "ok",
          notice: "登录状态已失效，请重新扫码登录",
          activePlaybackSource: "guest",
          generation: 1,
        });
      }
      throw new Error("Unexpected command: " + command);
    }) as never,
    setTimeout: () => 0,
    clearTimeout() {},
    report() {},
  }, { freeze: true });

  await store.actions.account.hydrateStatus();

  mode = "network";
  await store.actions.account.refreshProfile();
  assert.equal(store.getState().account.status, "authenticated");
  assert.equal(store.getState().account.profile?.mid, 42001234);
  assert.equal(store.getState().account.health, "network_error");

  mode = "risk";
  await store.actions.account.refreshProfile();
  assert.equal(store.getState().account.status, "authenticated");
  assert.equal(store.getState().account.health, "restricted");

  mode = "expired";
  await store.actions.account.refreshProfile();
  assert.equal(store.getState().account.status, "expired");
  assert.equal(store.getState().account.health, "ok");
  assert.equal(store.getState().account.activePlaybackSource, "guest");
});

test("QR session tracks waiting, scanned, authenticated, expired and discards stale polls after close", async () => {
  let pollResult: CommandContract.QrPollResult = { status: "waiting", message: "等待扫码", account: null };
  const store = createApplicationStore({
    invoke: (async (command: string) => {
      if (command === "account_qr_generate") {
        return { key: "qr-key-1", qrSize: 29, qrPath: "M0 0h1v1H0z" };
      }
      if (command === "account_qr_poll") return pollResult;
      throw new Error("Unexpected command: " + command);
    }) as never,
    setTimeout: () => 0,
    clearTimeout() {},
    report() {},
  }, { freeze: true });

  store.actions.account.openDialog();
  const started = await store.actions.account.startQrLogin();
  assert.equal(started.ok, true);
  if (!started.ok) return;
  assert.equal(store.getState().account.qr.state, "waiting");
  assert.equal(store.getState().account.qr.qrPath, "M0 0h1v1H0z");

  pollResult = { status: "scanned", message: "已扫码，请在手机上确认", account: null };
  assert.equal(await store.actions.account.pollQrOnce(started.key, started.epoch, started.qrSeq), "scanned");
  assert.equal(store.getState().account.qr.state, "scanned");

  // Closing the dialog invalidates further polls for the previous session.
  store.actions.account.closeDialog();
  assert.equal(await store.actions.account.pollQrOnce(started.key, started.epoch, started.qrSeq), "stopped");
  assert.equal(store.getState().account.dialogOpen, false);
  assert.equal(store.getState().account.qr.state, "idle");

  // Re-opening and completing QR login applies authenticated view and advances generation.
  store.actions.account.openDialog();
  const second = await store.actions.account.startQrLogin();
  assert.equal(second.ok, true);
  if (!second.ok) return;
  pollResult = {
    status: "authenticated",
    message: "登录成功",
    account: sampleView({
      status: "authenticated",
      profile: sampleProfile(),
      health: "ok",
      activePlaybackSource: "account",
      generation: 1,
    }),
  };
  assert.equal(await store.actions.account.pollQrOnce(second.key, second.epoch, second.qrSeq), "authenticated");
  assert.equal(store.getState().account.status, "authenticated");
  assert.equal(store.getState().account.profile?.uname, "测试音乐人");
  assert.equal(store.getState().account.generation, 1);
});

test("error messages redact credential tokens and resolveVipBadge classifies VIP tiers", async () => {
  const store = createApplicationStore({
    invoke: (async () => {
      throw new Error("bad cookie SESSDATA=secret_value_123456");
    }) as never,
    setTimeout: () => 0,
    clearTimeout() {},
    report() {},
  }, { freeze: true });

  store.actions.account.openDialog();
  await store.actions.account.startQrLogin();
  assert.equal(store.getState().account.qr.state, "error");
  assert.doesNotMatch(store.getState().account.qr.message, /SESSDATA|secret_value/i);

  assert.equal(resolveVipBadge(null), null);
  assert.equal(resolveVipBadge(sampleProfile({ vipActive: false })), null);
  assert.deepEqual(resolveVipBadge(sampleProfile({ vipTheme: "vip", vipType: 1, vipLabel: "大会员" })), { tier: "vip", label: "大会员" });
  assert.deepEqual(resolveVipBadge(sampleProfile({ vipTheme: "annual_vip", vipType: 2, vipLabel: "年度大会员" })), { tier: "annual", label: "年度大会员" });
  assert.deepEqual(resolveVipBadge(sampleProfile({ vipTheme: "ten_annual_vip", vipLabel: "十年大会员" })), { tier: "ten_annual", label: "十年大会员" });
  assert.deepEqual(resolveVipBadge(sampleProfile({ vipTheme: "hundred_annual_vip", vipLabel: "百年大会员" })), { tier: "hundred_annual", label: "百年大会员" });
});

test("audio quality projection renders Hi-Res label and filters menu strictly by availableAudioIds", () => {
  assert.equal(projectAudioQualityLabel({ preference: "highest", audioId: 30251, isFallback: false, availableAudioIds: [30251, 30280] }), "Hi-Res");
  assert.equal(projectAudioQualityLabel({ preference: "highest", audioId: 30280, isFallback: false, availableAudioIds: [30280] }), "高品质");
  assert.equal(projectAudioQualityLabel({ preference: "highest", audioId: 30251, isFallback: true, availableAudioIds: [] }), "兼容");

  assert.deepEqual(
    projectQualityMenuOptions({ availableAudioIds: [30251, 30280, 30232, 30216] }).map(o => o.value),
    ["highest", "hires", "192k", "132k", "64k"],
  );
  assert.deepEqual(
    projectQualityMenuOptions({ availableAudioIds: [30280, 30232, 30216] }).map(o => o.value),
    ["highest", "192k", "132k", "64k"],
  );
  assert.deepEqual(
    projectQualityMenuOptions({ availableAudioIds: [30232, 30216] }).map(o => o.value),
    ["highest", "132k", "64k"],
  );
  assert.deepEqual(projectQualityMenuOptions({ availableAudioIds: [30251, 30250, 30255, 30280], audioBitrates: { 30251: 1857, 30250: 640, 30280: 319 } }).map(o => `${o.value}|${o.label}|${o.description}`), [
    "highest|自动|按可用的最高音质", "hires|Hi-Res 无损|FLAC · 1857 kbps", "dolby|杜比全景声|E-AC-3 · 640 kbps · 效果取决于设备", "192k|高品质|AAC · 319 kbps",
  ]);
  const actual = { preference: "highest", isFallback: false, availableAudioIds: [] } as const;
  assert.equal(projectActualQuality({ ...actual, audioId: 30250, audioBitrates: { 30250: 640 } }), "杜比全景声 · E-AC-3 · 640 kbps");
  // 没有可信的码率就不写数字。
  assert.equal(projectActualQuality({ ...actual, audioId: 30280 }), "高品质 · AAC");
  assert.equal(projectActualQuality({ ...actual, audioId: null }), "");
  // Empty availableAudioIds falls back to standard AAC options and never guesses Hi-Res.
  assert.deepEqual(
    projectQualityMenuOptions({ availableAudioIds: [] }).map(o => o.value),
    ["highest", "192k", "132k", "64k"],
  );
});

test("account switch or expiry discards in-flight folders, following and recommendations even at equal generation", async () => {
  const folders = deferred<CommandContract.AccountFavoriteFoldersResponse>();
  const following = deferred<CommandContract.FollowingMusicFeedResponse>();
  const ranking = deferred<CommandMap["get_music_ranking"]["result"]>();
  const calls: string[] = [];
  const store = createApplicationStore({
    now: () => 1760000000000, setTimeout: () => 0, clearTimeout() {}, report() {},
    invoke: (async (command: string) => {
      calls.push(command);
      if (command === "list_account_favorite_folders") return folders.promise;
      if (command === "get_following_music_feed") return following.promise;
      if (command === "get_music_ranking") return ranking.promise;
      throw Error(command);
    }) as never,
  }, { freeze: true });
  const { account, library, loadFollowing, loadAccountRecommendations } = store.actions;
  await Promise.all([library.browseFolders(), loadFollowing("auto")]);
  assert.deepEqual(calls, []);
  account.applyView(sampleView({ status: "authenticated", profile: sampleProfile(), generation: 1 }));
  const pending = Promise.all([library.browseFolders(), loadFollowing("auto"), loadAccountRecommendations()]);
  assert.equal(calls.length, 3);
  account.applyView(sampleView({ status: "expired", generation: 1 }));
  const items = [{ bvid: "BV0000000001", title: "旧账号", uploader: "甲", durationSeconds: 180, thumbnailUrl: "", playCount: 1 }];
  folders.resolve({ created: [], collected: [] });
  following.resolve({ status: "ok", items, error: null, fetchedAt: 1760000000000 });
  ranking.resolve({ section: { date: "", fetchedAt: 1760000000000, items }, available: true, newSongs: [], sequence: 1, restricted: false, requestAt: null, error: null });
  await pending;
  assert.equal(store.getState().library.view.biliFavoritesOpen, false);
  assert.equal(store.getState().library.view.folders, null);
  assert.deepEqual(store.getState().home.following, []);
  assert.deepEqual(store.getState().home.forYou, []);
  assert.equal(store.getState().home.feed.following.busy, false);
  assert.equal(store.getState().home.feed.forYou.busy, false);
  account.applyView(sampleView({ status: "authenticated", profile: sampleProfile(), generation: 2 }));
  await loadFollowing("auto");
  assert.equal(store.getState().home.following.length, 1);
  account.applyView(sampleView({ status: "authenticated", profile: sampleProfile({ mid: 99 }), generation: 3 }));
  assert.deepEqual(store.getState().home.following, []);
});

test("startup waits for account hydration and serially refreshes public links, skipping private links for guests", async () => {
  const first = deferred<CommandContract.LinkedPlaylistRefreshResult>();
  const calls: string[] = [];
  const list = (id: string, isPrivate = false) => ({
    id, name: id, createdAt: "1760000000000", items: [],
    linkedSource: { kind: "bili-fav", mediaId: id, linkId: id, isPrivate, accountMid: 123, linkedAt: 1760000000000 },
  });
  const reply: CommandContract.LinkedPlaylistRefreshResult = {
    status: "up_to_date", playlist: null, playlists: null, added: 0, markedRemoved: 0, restored: 0, message: null,
  };
  const store = createApplicationStore({
    invoke: (async (command: string, args: { playlistId: string; manual: boolean }) => {
      if (command === "list_playlists") return [list("1"), list("2", true), list("3")];
      if (command === "list_favorites" || command === "list_unavailable_tracks") return [];
      if (command === "list_disabled_pages") return {};
      if (command === "refresh_linked_playlist") {
        calls.push(args.playlistId + ":" + args.manual);
        return args.playlistId === "1" ? first.promise : reply;
      }
      throw Error(command);
    }) as never,
    setTimeout: () => 0, clearTimeout() {}, report() {},
  }, { freeze: true });
  const { account, library } = store.actions;
  await library.loadLibrary();
  await library.refreshLinkedOnStartup();
  assert.deepEqual(calls, []);
  account.applyView(sampleView());
  const pending = library.refreshLinkedOnStartup();
  assert.deepEqual(calls, ["1:false"]);
  first.resolve(reply);
  await pending;
  assert.deepEqual(calls, ["1:false", "3:false"]);
  account.applyView(sampleView({ status: "authenticated", profile: sampleProfile(), generation: 1 }));
  await library.refreshLink("2", true);
  assert.equal(calls.length, 2);
  account.applyView(sampleView({ status: "authenticated", profile: sampleProfile({ mid: 123 }), generation: 2 }));
  await library.refreshLink("2", true);
  assert.equal(calls.at(-1), "2:true");
});

test("offline startup fetches the missing profile once the network returns", async t => {
  const target = new EventTarget();
  Object.defineProperty(globalThis, "window", { value: target, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  let online = false;
  let refreshes = 0;
  const signedIn = sampleView({ status: "authenticated", generation: 1 });
  const store = initializeApplicationStore({
    invoke: (async (command: string) => {
      if (command === "get_account_status") return signedIn;
      if (command !== "refresh_account_profile") throw Error(command);
      refreshes += 1;
      return online ? { ...signedIn, profile: sampleProfile(), health: "ok" } : { ...signedIn, health: "network_error", notice: "网络异常" };
    }) as never,
    setTimeout: () => 0, clearTimeout() {}, report() {},
  }, () => {});
  const turn = () => new Promise(resolve => setImmediate(resolve));
  await initializeAccountOnStartup();
  assert.equal(store.getState().account.profile, null);
  target.dispatchEvent(new Event("online"));
  await turn();
  assert.equal(refreshes, 2);
  online = true;
  target.dispatchEvent(new Event("online"));
  await turn();
  assert.equal(store.getState().account.profile?.uname, "测试音乐人");
  target.dispatchEvent(new Event("online"));
  await turn();
  assert.equal(refreshes, 3);
});

test("linked refresh feedback reports added, source-removed and restored counts together", async () => {
  const playlist = {
    id: "p1", name: "关联歌单", createdAt: "1760000000000", items: [],
    linkedSource: { kind: "bili-fav" as const, mediaId: "1", linkId: "l1", isPrivate: false, linkedAt: 1760000000000 },
  };
  const store = createApplicationStore({
    invoke: (async (command: string) => {
      if (command === "list_playlists") return [playlist];
      if (command === "list_favorites" || command === "list_unavailable_tracks") return [];
      if (command === "list_disabled_pages") return {};
      if (command === "refresh_linked_playlist") {
        return { status: "updated", playlist, playlists: [playlist], added: 2, markedRemoved: 1, restored: 0, message: null };
      }
      throw Error(command);
    }) as never,
    setTimeout: () => 0, clearTimeout() {}, report() {},
  }, { freeze: true });
  store.actions.account.applyView(sampleView());
  await store.actions.library.loadLibrary();
  await store.actions.library.refreshLink("p1", true);
  assert.equal(store.getState().library.view.linkFeedback["p1"]?.text, "已更新（新增 2 首，1 首来源已移除）");
  assert.equal(store.getState().library.view.linkFeedback["p1"]?.retry, false);
});

test("interaction counts follow confirmed writes only and stay hidden when missing", async () => {
  let failure = "";
  const store = createApplicationStore({
    invoke: (async (command: string) => {
      if (command === "get_account_status") return sampleView({ generation: 1, status: "authenticated", profile: sampleProfile() });
      if (command === "interaction_video") return { aid: "1", uid: "98", limit: 2, likes: 99, coins: 7, favorites: 5 };
      if (command === "interaction_status") return { liked: false, saved: true, coins: 1, following: false };
      if (command === "interaction_folders") return [{ mediaId: "1", selected: true }];
      if (command === "interaction_write") { if (failure) throw failure; return null; }
      throw Error(command);
    }) as never, now: () => 5, setTimeout: () => 0, clearTimeout() {}, report() {},
  }, { freeze: true });
  const { interactions: api, account } = store.actions;
  const bv = "BV0000000001", counts = () => interactionCounts(store.getState().interactions.videos[bv]);
  await account.hydrateStatus();
  await api.inspect(bv);
  assert.deepEqual(counts(), { likes: 99, coins: 7, favorites: 5 });
  failure = "操作失败";
  await api.write(bv, { kind: "like", active: true });
  assert.equal(counts().likes, 99);
  failure = "";
  await api.write(bv, { kind: "like", active: true });
  await api.write(bv, { kind: "coin", previous: 1, amount: 1, liked: false });
  await api.dialog(bv, "save");
  await api.write(bv, { kind: "save", add: [], remove: ["1"] });
  assert.deepEqual(counts(), { likes: 100, coins: 8, favorites: 4 });
  await api.write(bv, { kind: "like", active: false });
  assert.equal(counts().likes, 99);
  assert.deepEqual(interactionCounts(), { likes: undefined, coins: undefined, favorites: undefined });
  assert.equal(interactionCounts({ video: { aid: "1", uid: "2", name: "", avatar: null, limit: 2, plays: null, likes: 0, coins: null, favorites: null, replies: null, published: null } }).likes, 0);
});

test("interaction cache, single submission, timeout reconciliation, restrictions and stale account isolation", async () => {
  let clock = 1, writes = 0, reads = 0, comments = 0;
  const pending = deferred<null>();
  let response = pending;
  const store = createApplicationStore({
    invoke: (async (command: string) => {
      if (command === "get_account_status") return sampleView({ generation: 1, status: "authenticated", profile: sampleProfile() });
      if (command === "account_logout") return sampleView({ generation: 2 });
      if (command === "interaction_video") return { aid: "123", uid: "99", name: "作者", limit: 2 };
      if (command === "interaction_status") { reads++; return { liked: false, coins: 0, saved: false, following: false }; }
      if (command === "interaction_write") { writes++; return response.promise; }
      if (command === "interaction_comments") { comments++; return { items: [], more: false, total: 0 }; }
      throw Error(command);
    }) as never,
    now: () => clock, setTimeout: () => 0, clearTimeout() {}, report() {},
  }, { freeze: true });
  const { interactions: api, account } = store.actions;
  const bv = "BV0000000001";
  const state = () => store.getState().interactions;
  await account.hydrateStatus();
  await api.inspect(bv); await api.inspect(bv);
  assert.equal(reads, 1);
  clock += 31000;
  await api.inspect(bv);
  const coin = { kind: "coin", amount: 1, previous: 0, liked: false } as const;
  const operation = api.write(bv, coin);
  const duplicate = api.write(bv, coin);
  assert.equal(writes, 1);
  pending.reject("操作结果不明，请核对后再操作");
  await Promise.all([operation, duplicate]);
  assert.equal(writes, 1);
  assert.equal(reads, 3);
  assert.match(state().videos[bv].error!, /结果不明/);
  api.comments(bv, true);
  api.draft(bv, { message: "保留草稿" });
  response = deferred<null>();
  const send = api.write(bv, { kind: "send", message: "保留草稿", parent: null, root: null });
  response.reject("操作结果不明，请核对后再操作");
  await send;
  assert.equal(writes, 2);
  assert.equal(comments, 2);
  assert.equal(state().drafts[bv].message, "保留草稿");
  response = deferred<null>();
  const restricted = api.write(bv, coin);
  response.reject("请求受限，请前往 B 站完成验证后再试");
  await restricted;
  assert.equal(reads, 3);
  assert.equal(writes, 3);
  response = deferred<null>();
  const late = api.write(bv, coin);
  await account.logout();
  response.resolve(null);
  await late;
  assert.deepEqual(state().videos, {});
  assert.deepEqual(state().drafts, {});
  assert.equal(reads, 3);
});

test("confirmed interactions survive stale reads, follow races, folder deltas and account changes", async () => {
  const slow = deferred<CommandContract.InteractionStatus>();
  const old = { liked: false, saved: true, coins: 0, following: false };
  const delayedWrite = deferred<null>();
  const delayedStatus = deferred<typeof old>();
  let delay = false, failure = "", writes = 0;
  const store = createApplicationStore({
    invoke: (async (command: string, args: { bvid: string }) => {
      if (command === "get_account_status") return sampleView({ generation: 1, status: "authenticated", profile: sampleProfile() });
      if (command === "account_logout") return sampleView({ generation: 2 });
      if (command === "interaction_video") return { aid: args.bvid, uid: "98", limit: 2 };
      if (command === "interaction_status") return writes === 1 ? delayedStatus.promise : delay ? slow.promise : old;
      if (command === "interaction_balance") return 5;
      if (command === "interaction_folders") return ["1","2","3"].map(mediaId => ({ mediaId, selected: mediaId !== "3" }));
      if (command === "interaction_write") {
        writes++;
        if (writes === 1) return delayedWrite.promise;
        if (failure) throw failure;
        return true;
      }
      throw Error(command);
    }) as never, now: () => 5, setTimeout: () => 0, clearTimeout() {}, report() {},
  }, { freeze: true });
  const { interactions: api, account } = store.actions;
  const state = () => store.getState().interactions;
  const a = "BV0000000001", b = "BV0000000002";
  await account.hydrateStatus();
  await api.inspect(a);
  await api.inspect(b);
  const like = api.write(a, { kind: "like", active: true });
  const stale = api.inspect(a, true);
  delayedWrite.resolve(null);
  await like;
  assert.equal(state().videos[a].status?.liked, true);
  delayedStatus.resolve(old);
  await stale;
  assert.equal(state().videos[a].status?.liked, true);
  failure = "操作失败";
  await api.write(a, { kind: "like", active: false });
  assert.equal(state().videos[a].status?.liked, true);
  assert.equal(state().videos[a].error, failure);
  failure = "";
  await api.dialog(a, "coin");
  const coin = { kind: "coin", previous: 0, amount: 2, liked: false } as const;
  await api.write(a, coin);
  await api.inspect(a, true);
  await api.write(a, coin);
  assert.equal(writes, 3);
  assert.equal(state().videos[a].status?.coins, 2);
  assert.equal(state().videos[a].status?.liked, true);
  await api.dialog(a, "save");
  await api.write(a, { kind: "save", add: ["3"], remove: ["1"] });
  assert.equal(state().videos[a].status?.saved, true);
  await api.dialog(a, "save");
  assert.deepEqual(state().dialog?.folders?.map(f => f.selected), [false, true, true]);
  await api.write(a, { kind: "save", add: [], remove: ["2","3"] });
  assert.equal(state().videos[a].status?.saved, false);
  delay = true;
  const late = api.inspect(b, true);
  await api.write(a, { kind: "follow", uid: "98", active: true });
  assert.equal(state().videos[b].status?.following, true);
  slow.resolve(old);
  await late;
  assert.equal(state().videos[b].status?.following, true);
  await api.write(b, { kind: "follow", uid: "98", active: false });
  assert.equal(state().videos[a].status?.following, false);
  await account.logout();
  assert.deepEqual(state().videos, {});
});

test("收藏夹响应缺少订阅列表时显示可重试错误", async () => {
  const store = createApplicationStore({
    setTimeout: () => 0, clearTimeout() {}, report() {},
    invoke: (async () => ({ created: [] })) as never,
  });
  store.actions.account.applyView(sampleView({ status: "authenticated", profile: sampleProfile(), generation: 1 }));
  await store.actions.library.browseFolders();
  const { folderBusy, folderError } = store.getState().library.view;
  assert.equal(folderBusy, false);
  assert.match(folderError, /重试/);
});
