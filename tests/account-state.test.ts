import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationStore } from "../ui/store/app-state.ts";
import { resolveVipBadge } from "../ui/features/account/account-state.ts";
import { projectAudioQualityLabel, projectQualityMenuOptions } from "../ui/features/playback/playback-display-view.ts";

function sampleProfile(overrides: Partial<CommandContract.AccountProfile> = {}): CommandContract.AccountProfile {
  return {
    mid: 42001234,
    uname: "测试音乐人",
    avatarUrl: "https://i0.hdslb.com/bfs/face/synthetic.jpg",
    level: 6,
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
    projectQualityMenuOptions([30251, 30280, 30232, 30216]).map(o => o.value),
    ["highest", "hires", "192k", "132k", "64k"],
  );
  assert.deepEqual(
    projectQualityMenuOptions([30280, 30232, 30216]).map(o => o.value),
    ["highest", "192k", "132k", "64k"],
  );
  assert.deepEqual(
    projectQualityMenuOptions([30232, 30216]).map(o => o.value),
    ["highest", "132k", "64k"],
  );
  // Empty availableAudioIds falls back to standard AAC options and never guesses Hi-Res.
  assert.deepEqual(
    projectQualityMenuOptions([]).map(o => o.value),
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
