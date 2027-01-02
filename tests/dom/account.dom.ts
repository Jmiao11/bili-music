import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, settingsReply, syncConfig } from "./controls-settings-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import { fixture as libraryFixture, deferred, importPage, playlist } from "./library-modal-fixture.ts";
import { playbackFixture } from "./playback-ui-fixture.ts";
import { fixture, responses, track } from "./tracks-fixture.ts";
import { collection, collectionEntry, videoEntry } from "../helpers/collections.ts";

function guestView(cookiesFileState: CommandContract.CookiesFileState = "missing", generation = 0): CommandContract.AccountStatusView {
  return {
    status: "guest",
    profile: null,
    health: "idle",
    notice: null,
    activePlaybackSource: "guest",
    cookiesFileState,
    generation,
    checkedAt: null,
  };
}

function vipView(generation = 1, cookiesFileState: CommandContract.CookiesFileState = "missing"): CommandContract.AccountStatusView {
  return {
    status: "authenticated",
    profile: {
      mid: 98765432,
      uname: "无损听众",
      avatarUrl: "https://i0.hdslb.com/bfs/face/synthetic-avatar.jpg",
      level: 5, levelExp: 15000, levelMinExp: 10800, levelNextExp: 28800, coins: 123.5,
      seniorMember: true,
      vipActive: true,
      vipType: 2,
      vipLabel: "年度大会员",
      vipTheme: "annual_vip",
      vipDueDate: 1900000000000,
    },
    health: "ok",
    notice: null,
    activePlaybackSource: "account",
    cookiesFileState,
    generation,
    checkedAt: 1760000000000,
  };
}

test("桌面侧栏设置与收起在前，七字用户名与会员信息在同步开启和折叠后仍可读", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  await nextDomEventTurn();
  await h.fire(h.doc, "DOMContentLoaded");
  const vip = vipView();
  h.store.actions.account.applyView({ ...vip, profile: { ...vip.profile!, uname: "捡漏可以吗朋友" } });
  const account = h.node("sidebar-account-button"), settings = h.node("open-settings-button");
  const buttons = () => [...h.doc.querySelectorAll(".sidebar-foot > button")].map(button => button.id);
  const original = [settings.id, "sidebar-toggle", account.id];
  assert.deepEqual(buttons(), original);
  assert.equal(h.node("sidebar-resize").getAttribute("aria-valuenow"), "188");
  assert.equal(account.textContent?.trim(), "捡漏可以吗朋友");
  assert.ok(account.querySelector(".sidebar-account-vip-dot"));
  h.store.actions.settings.applySyncStatus({ ...syncConfig, configured: true, status: "synced" });
  assert.deepEqual(buttons(), [...original, "sidebar-sync-status"]);
  assert.equal(account.title, "捡漏可以吗朋友（年度大会员）");
  await h.open();
  assert.equal(settings.getAttribute("aria-current"), "page");
  assert.ok(settings.matches(".nav-item.active"));
  await h.fire(h.node("sidebar-toggle"), "click");
  assert.equal(h.node("sidebar-resize").getAttribute("aria-valuenow"), "72");
  assert.equal(account.getAttribute("aria-label"), account.title);
  assert.equal(account.querySelector(".sidebar-account-vip-dot"), null);
  assert.ok(account.querySelector(".sidebar-account-avatar"));
});

test("sidebar account entry runs QR login lifecycle, polls only while open, and updates UI without secrets", async t => {
  const h = await controlsSettingsFixture({ privacy: true });
  t.after(h.dispose);

  let pollStep = 0;
  h.reply(async (command, args) => {
    if (command === "account_qr_generate") {
      return { key: "qr-session-1", qrSize: 29, qrPath: "M0 0h2v2H0z M4 4h2v2H4z" };
    }
    if (command === "account_qr_poll") {
      pollStep += 1;
      if (pollStep === 1) return { status: "waiting", message: "等待扫码", account: null };
      if (pollStep === 2) return { status: "scanned", message: "已扫码，请在手机上确认", account: null };
      return { status: "authenticated", message: "登录成功", account: vipView(1, "valid") };
    }
    if (command === "get_account_status") return guestView();
    return settingsReply(command, args);
  });

  const entry = h.node<HTMLButtonElement>("sidebar-account-button");
  assert.ok(entry);
  assert.equal(entry.parentElement?.className, "sidebar-foot");
  assert.equal(entry.textContent?.trim(), "登录");
  assert.equal(h.doc.getElementById("account-dialog"), null);

  await h.fire(entry, "click");
  assert.ok(h.doc.getElementById("account-dialog"));
  assert.equal(h.doc.querySelector("#account-qr-stage")?.getAttribute("data-qr-state"), "waiting");
  assert.equal(h.doc.querySelector(".account-qr-svg path")?.getAttribute("d"), "M0 0h2v2H0z M4 4h2v2H4z");

  // 1st poll -> waiting
  await h.advance(2_000);
  assert.equal(pollStep, 1);
  assert.equal(h.doc.querySelector("#account-qr-stage")?.getAttribute("data-qr-state"), "waiting");

  // 2nd poll -> scanned
  await h.advance(2_000);
  assert.equal(pollStep, 2);
  assert.equal(h.doc.querySelector("#account-qr-stage")?.getAttribute("data-qr-state"), "scanned");
  assert.match(h.doc.getElementById("account-qr-status")?.textContent ?? "", /已扫码/);

  // 3rd poll -> authenticated; switches to profile view and stops polling
  await h.advance(2_000);
  assert.equal(pollStep, 3);
  assert.equal(h.doc.getElementById("account-dialog-nickname")?.textContent, "无损听众");
  assert.match(h.doc.getElementById("account-vip-badge")?.textContent ?? "", /年度大会员/);
  assert.match(h.doc.querySelector(".account-level")!.textContent!, /LV5.*15,000 \/ 28,800 经验.*还差 13,800 升到 LV6/);
  assert.match(h.doc.querySelector(".account-facts")!.textContent!, /硬币123\.5.*大会员还剩 \d+ 天.*Hi-Res 无损/);
  await h.fire(h.doc.getElementById("account-open-space")!, "click");
  assert.deepEqual(h.calls.at(-1), { command: "open_comment_link", args: { url: "https://space.bilibili.com/98765432" } });
  assert.match(entry.textContent ?? "", /无损听众/);
  assert.equal(entry.querySelector<HTMLImageElement>(".sidebar-account-avatar")?.src, "https://i0.hdslb.com/bfs/face/synthetic-avatar.jpg");

  // Advancing further does not trigger any additional QR polls.
  await h.advance(10_000);
  assert.equal(pollStep, 3);

  // Verify zero credential leakage in snapshots, DOM, warnings, or cross-window emissions.
  const serialized = JSON.stringify({
    account: h.store.getState().account,
    emissions: h.emissions,
    warnings: h.warnings,
    dom: h.doc.body.innerHTML,
  });
  assert.doesNotMatch(serialized, /SESSDATA|bili_jct|DedeUserID|refresh_token/i);
});

test("closing QR dialog or receiving expiry/risk stops polling immediately and supports manual refresh", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);

  let generateCount = 0;
  let pollCount = 0;
  let nextPollStatus: CommandContract.QrPollStatus = "expired";
  h.reply(async (command, args) => {
    if (command === "account_qr_generate") {
      generateCount += 1;
      return { key: `qr-key-${generateCount}`, qrSize: 29, qrPath: "M0 0h1v1H0z" };
    }
    if (command === "account_qr_poll") {
      pollCount += 1;
      return { status: nextPollStatus, message: nextPollStatus === "expired" ? "二维码已过期" : "等待扫码", account: null };
    }
    return settingsReply(command, args);
  });

  const entry = h.node<HTMLButtonElement>("sidebar-account-button");
  await h.fire(entry, "click");
  assert.equal(generateCount, 1);

  // First poll returns expired -> stops polling and renders refresh button.
  await h.advance(2_000);
  assert.equal(pollCount, 1);
  assert.equal(h.doc.querySelector("#account-qr-stage")?.getAttribute("data-qr-state"), "expired");
  await h.advance(6_000);
  assert.equal(pollCount, 1);

  // Clicking refresh generates a new QR and resumes polling.
  nextPollStatus = "waiting";
  await h.fire(h.doc.getElementById("account-qr-refresh-button")!, "click");
  assert.equal(generateCount, 2);
  await h.advance(2_000);
  assert.equal(pollCount, 2);

  // Closing the dialog immediately stops polling.
  await h.fire(h.doc.getElementById("close-account-dialog-button")!, "click");
  assert.equal(h.doc.getElementById("account-dialog"), null);
  await h.advance(10_000);
  assert.equal(pollCount, 2);
});

test("temporary network errors keep the QR code and polling until a risk signal", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  const poll = (status: CommandContract.QrPollStatus) => () => ({ status, message: status, account: null });
  const replies = [poll("scanned"), poll("error"), () => { throw new Error("network error"); }, poll("waiting"), poll("error"), poll("restricted")];
  let polls = 0;
  h.reply(async (command, args) => {
    if (command === "account_qr_generate") return { key: "qr", qrSize: 29, qrPath: "M0 0h1v1H0z" };
    if (command === "account_qr_poll") return replies[polls++]();
    return settingsReply(command, args);
  });
  await h.fire(h.node("sidebar-account-button"), "click");
  const seen: (string | undefined)[] = [];
  for (let i = 0; i < 6; i++) {
    await h.advance(2_000);
    seen.push(h.node("account-qr-stage").dataset.qrState);
    if (i === 1 || i === 2) assert.match(h.node("account-qr-status").textContent!, /正在重试/);
  }
  assert.deepEqual(seen, ["scanned", "scanned", "scanned", "waiting", "waiting", "restricted"]);
  await h.advance(10_000);
  assert.equal(polls, 6);
});

test("a late poll of the previous QR code does not stop the refreshed one", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  const late = deferred();
  let generated = 0;
  const polled: unknown[] = [];
  h.reply(async (command, args = {}) => {
    if (command === "account_qr_generate") return { key: `qr-${++generated}`, qrSize: 29, qrPath: "M0 0h1v1H0z" };
    if (command === "account_qr_poll") {
      polled.push(args.key);
      return args.key === "qr-1" ? late.promise : { status: "authenticated", message: "登录成功", account: vipView() };
    }
    return settingsReply(command, args);
  });
  await h.fire(h.node("sidebar-account-button"), "click");
  await h.advance(2_000);
  await h.fire(h.node("account-qr-manual-refresh"), "click");
  late.resolve({ status: "waiting", message: "等待扫码", account: null });
  await h.microtasks();
  await h.advance(2_000);
  assert.deepEqual(polled, ["qr-1", "qr-2"]);
  assert.equal(h.node("account-dialog-nickname").textContent, "无损听众");
});

test("dialog offers QR login on expiry and a retry when the saved login cannot be read", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  let view: CommandContract.AccountStatusView = { ...vipView(), status: "expired", notice: "登录已过期，请重新扫码" };
  h.reply(async (command, args) => {
    if (command === "refresh_account_profile") return view;
    if (command === "account_qr_generate") return { key: "qr", qrSize: 29, qrPath: "M0 0h1v1H0z" };
    return settingsReply(command, args);
  });
  const { account } = h.store.actions;
  const generated = () => h.calls.filter(call => call.command === "account_qr_generate").length;
  const open = () => h.fire(h.node("sidebar-account-button"), "click");
  const close = () => h.fire(h.node("close-account-dialog-button"), "click");

  account.applyView(vipView());
  await open();
  assert.ok(h.doc.getElementById("account-expired-banner"));
  assert.equal(h.node("sidebar-account-button").textContent?.trim(), "登录已失效");
  assert.equal(h.node("account-qr-stage").dataset.qrState, "waiting");
  assert.equal(generated(), 1);
  await close();

  // 离线启动：凭据有效但没有资料，不显示二维码，可以重试。
  view = { ...vipView(2), profile: null, health: "network_error", notice: "网络异常，暂未能刷新账号状态" };
  account.applyView(view);
  await open();
  assert.match(h.node("account-load-notice").textContent!, /网络异常/);
  assert.equal(generated(), 1);
  view = vipView(2);
  await h.fire(h.node("account-load-retry-button"), "click");
  assert.equal(h.node("account-dialog-nickname").textContent, "无损听众");
  await close();

  // 钥匙串曾读取失败：打开窗口先重读，仍失败才显示原因并给出二维码。
  account.applyView({ ...guestView("missing", 3), notice: "无法读取系统钥匙串" });
  view = { ...guestView("missing", 3), notice: "无法读取系统钥匙串" };
  await open();
  assert.match(h.node("account-load-notice").textContent!, /钥匙串/);
  assert.equal(generated(), 2);
  await close();
  view = vipView(3);
  await open();
  assert.equal(h.node("account-dialog-nickname").textContent, "无损听众");
  assert.equal(generated(), 2);
});

test("logout clears account UI without interrupting active audio playback and updates settings auth display", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);

  let currentView: CommandContract.AccountStatusView = vipView(1, "valid");
  const items = [track(1)];
  h.reply(async (command, args) => {
    if (command === "get_account_status") return currentView;
    if (command === "refresh_account_profile") return currentView;
    if (command === "account_logout") {
      currentView = guestView("valid", 2);
      return currentView;
    }
    if (command === "prepare_audio") {
      return {
        audioUrl: "http://127.0.0.1/audio/hires",
        title: items[0].title,
        uploader: items[0].uploader,
        thumbnailUrl: "",
        durationSeconds: 60,
        audioId: 30251,
        isFallback: false,
        availableAudioIds: [30251, 30280, 30232, 30216],
      };
    }
    return settingsReply(command, args);
  });

  await h.store.actions.account.hydrateStatus();
  h.core.playListItem("ranking", items, 0);
  await h.microtasks();

  // PlaybackBar displays Hi-Res and menu exposes Hi-Res because availableAudioIds includes 30251.
  const qualityButton = h.node<HTMLButtonElement>("player-audio-quality");
  assert.equal(qualityButton.textContent, "Hi-Res");
  await h.fire(qualityButton, "click");
  const menuQualities = [...h.doc.querySelectorAll<HTMLButtonElement>("#player-quality-menu [data-quality]")].map(b => b.dataset.quality);
  assert.deepEqual(menuQualities, ["highest", "hires", "192k", "132k", "64k"]);
  await h.fire(qualityButton, "click");

  // Settings displays both active QR account source and cookies.txt compatibility state.
  await h.open();
  await h.fire(h.doc.getElementById("settings-tab-playback")!, "click");
  assert.match(h.doc.getElementById("account-auth-source-status")?.textContent ?? "", /扫码账号（无损听众 · 年度大会员）/);
  assert.match(h.doc.getElementById("account-cookies-file-status")?.textContent ?? "", /已检测到可用文件/);

  // Logout from AccountDialog does not pause or reload the currently playing <audio> element.
  const mediaOpsBefore = h.platform.filter(p => ["pause", "load"].includes(p.operation)).length;
  await h.fire(h.doc.getElementById("settings-account-action-button")!, "click");
  assert.ok(h.doc.getElementById("account-dialog"));
  await h.fire(h.doc.getElementById("account-logout-button")!, "click");
  assert.equal(h.doc.getElementById("account-dialog"), null);
  assert.equal(h.node("sidebar-account-button").textContent?.trim(), "登录");
  assert.match(h.doc.getElementById("account-auth-source-status")?.textContent ?? "", /当前直连取流：游客/);
  assert.equal(h.platform.filter(p => ["pause", "load"].includes(p.operation)).length, mediaOpsBefore);
});

test("quality menu hides Hi-Res when track response does not provide 30251 even if account is VIP", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);

  const items = [track(1)];
  h.reply(async (command, args) => {
    if (command === "get_account_status") return vipView(1);
    if (command === "prepare_audio") {
      return {
        audioUrl: "http://127.0.0.1/audio/aac-only",
        title: items[0].title,
        uploader: items[0].uploader,
        thumbnailUrl: "",
        durationSeconds: 60,
        audioId: 30280,
        isFallback: false,
        availableAudioIds: [30280, 30232, 30216],
      };
    }
    return responses(items)(command);
  });

  await h.store.actions.account.hydrateStatus();
  h.core.playListItem("ranking", items, 0);
  await h.microtasks();

  const qualityButton = h.node<HTMLButtonElement>("player-audio-quality");
  assert.equal(qualityButton.textContent, "高品质");
  await h.fire(qualityButton, "click");
  const menuQualities = [...h.doc.querySelectorAll<HTMLButtonElement>("#player-quality-menu [data-quality]")].map(b => b.dataset.quality);
  assert.deepEqual(menuQualities, ["highest", "192k", "132k", "64k"]);
  await h.fire(qualityButton, "click");
  await nextDomEventTurn();
});

test("account search stays opt-in, answers a guest restriction only on request, and falls back to guest on logout", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  let view = guestView(), restricted = false;
  h.reply(async (command, args) => {
    if (command === "get_account_status") return view;
    if (command === "account_logout") return view = guestView("missing", 2);
    if (command !== "search_videos") return settingsReply(command, args);
    if (restricted && !args.account) throw new Error("SEARCH_TEMPORARILY_RESTRICTED");
    return [track(args.account ? 2 : 1)];
  });
  const searches = () => h.calls.filter(call => call.command === "search_videos");
  const submit = async () => {
    h.doc.querySelector<HTMLInputElement>("#search-keyword")!.value = "测试";
    await h.fire(h.doc.querySelector("#search-form")!, "submit"); await h.microtasks();
  };
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  view = vipView(1); await h.store.actions.account.hydrateStatus();
  await submit();
  assert.equal(searches().at(-1)!.args.account ?? false, false, "login keeps searching as guest");

  restricted = true;
  await submit();
  const guestCalls = searches().length;
  assert.equal(h.store.getState().search.restricted, true);
  assert.equal(h.store.getState().search.account, false, "a restriction never switches identity by itself");
  assert.match(h.doc.getElementById("search-alert")?.textContent ?? "", /暂时限制/);
  h.nodes.searchKeyword.value = "还未提交的草稿";
  await h.fire(h.doc.getElementById("search-use-account")!, "click"); await h.microtasks();
  assert.equal(searches().length, guestCalls + 1);
  assert.equal(searches().at(-1)!.args.account, true);
  assert.equal(searches().at(-1)!.args.keyword, "测试");
  assert.equal(h.nodes.searchKeyword.value, "还未提交的草稿");
  assert.match(h.doc.querySelector(".search-summary")!.textContent!, /用账号搜到/);
  assert.equal(h.store.getState().search.results[0].bvid, track(2).bvid);

  await h.store.actions.account.logout(); await h.microtasks();
  assert.equal(h.store.getState().search.account, false);
  assert.doesNotMatch(h.doc.querySelector(".search-summary")!.textContent!, /用账号搜到/);
  assert.equal(searches().length, guestCalls + 1, "logout does not replay the search as guest");
});

test("in-flight authenticated prepare_audio is discarded after logout while guest resolve survives login", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);

  const items = [track(1), track(2)];
  let resolveAuthPrepare!: (value: unknown) => void;
  let resolveGuestPrepare!: (value: unknown) => void;
  let currentView: CommandContract.AccountStatusView = vipView(1);

  h.reply(async (command, args) => {
    if (command === "get_account_status") return currentView;
    if (command === "account_logout") {
      currentView = guestView("missing", 2);
      return currentView;
    }
    if (command === "prepare_audio") {
      return new Promise(resolve => {
        if (args.bvId === items[0].bvid) resolveAuthPrepare = resolve;
        else resolveGuestPrepare = resolve;
      });
    }
    return responses(items)(command);
  });

  // 1. Authenticated prepare_audio finishes AFTER logout -> must be discarded without adopting old audio.
  await h.store.actions.account.hydrateStatus();
  h.core.playListItem("ranking", items, 0);
  await h.microtasks();
  assert.ok(resolveAuthPrepare);

  await h.store.actions.account.logout();
  resolveAuthPrepare({
    audioUrl: "http://127.0.0.1/audio/stale-old-account-hires",
    title: items[0].title,
    uploader: items[0].uploader,
    thumbnailUrl: "",
    durationSeconds: 60,
    audioId: 30251,
    isFallback: false,
    availableAudioIds: [30251, 30280],
  });
  await h.microtasks();
  assert.equal(h.doc.querySelector<HTMLAudioElement>("#audio")!.src, "");
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, null);
  assert.equal(h.store.getState().playbackRequest.consecutiveResolveFailures, 0);

  // 2. Guest prepare_audio starts while guest, user logs in mid-flight -> guest playback still completes normally.
  h.core.playListItem("ranking", items, 1);
  await h.microtasks();
  assert.ok(resolveGuestPrepare);

  h.store.actions.account.applyView(vipView(3));
  resolveGuestPrepare({
    audioUrl: "http://127.0.0.1/audio/guest-aac",
    title: items[1].title,
    uploader: items[1].uploader,
    thumbnailUrl: "",
    durationSeconds: 60,
    audioId: 30280,
    isFallback: false,
    availableAudioIds: [30280, 30232, 30216],
  });
  await h.microtasks();
  assert.equal(h.doc.querySelector<HTMLAudioElement>("#audio")!.src, "http://127.0.0.1/audio/guest-aac");
  assert.equal(h.store.getState().playbackDisplay.audioQuality.audioId, 30280);
});

const privateFolder: CommandContract.AccountFavoriteFolder = {
  kind: "bili-fav", mediaId: "123", targetMid: null, collectionId: null, title: "私人收藏",
  isPrivate: true, count: 1, coverUrl: null, url: "https://space.bilibili.com/98765432/favlist?fid=123",
};
const linked = {
  ...playlist("linked", "已关联的歌单", [track(2)]),
  linkedSource: { kind: "bili-fav", mediaId: "123", linkId: "link", isPrivate: true, accountMid: 98765432,
    linkedAt: 1760000000000, lastRefreshedAt: 1760000000000, url: privateFolder.url,
    sourceTracks: { "video:bv0000000002": "removed" } },
};

async function linkedFixture() {
  const h = await libraryFixture();
  const button = (selector: string) => {
    const element = h.doc.querySelector<HTMLButtonElement>(selector);
    assert.ok(element, selector);
    return element;
  };
  const click = async (selector: string) => { await nextDomEventTurn(); await h.click(button(selector)); };
  const { account, settings } = h.store.actions;
  let signedIn = false;
  const reply = async (command: string) => {
    if (command === "list_account_favorite_folders") return { created: [privateFolder], collected: [
      { ...privateFolder, kind: "bili-season", isPrivate: false, mediaId: null, targetMid: 123, collectionId: "456", url: "https://space.bilibili.com/123/lists/456?type=season" },
    ] };
    if (command === "get_following_music_feed") return { status: "ok", items: [track(7)], fetchedAt: 1760000000000, error: null };
    if (command === "get_music_ranking") return { section: { items: [track(signedIn ? 8 : 9)], fetchedAt: 1760000000000, date: "2025-10-09" },
      available: true, sequence: 1, newSongs: [], requestAt: null, restricted: false, error: null };
    if (command === "read_account_favorite_page") return importPage;
    if (command === "create_imported_playlist") return playlist("ordinary");
    if (command === "create_linked_playlist") return { playlist: linked, playlists: [linked], complete: true, added: 1, skipped: 0, warning: null };
    if (command === "refresh_linked_playlist") return { status: "up_to_date", playlist: null, playlists: null, added: 0, markedRemoved: 0, restored: 0, message: null };
    if (command === "unlink_playlist") return [playlist("linked")];
    if (command === "remove_from_playlist") return [{ ...linked, items: [] }];
    if (command === "get_cached_video_pages") return {};
    if (command === "account_qr_generate") return { key: "test", qrSize: 1, qrPath: "M0 0" };
    if (command === "prepare_audio") return new Promise<never>(() => {});
    return responses([track(2)])(command);
  };
  h.reply(reply);
  const login = async () => { signedIn = true; account.applyView(vipView()); await h.microtasks(); };
  const logout = async () => { signedIn = false; account.applyView(guestView("missing", 2)); await h.microtasks(); };
  return { ...h, button, clickSelector: click, login, logout, respond: reply, settings };
}

test("account folders reload on every visit, restore focus, ignore old responses and import private videos once", async t => {
  const h = await linkedFixture();
  t.after(h.dispose);
  h.settings.navigate("playlists");
  assert.equal(h.doc.querySelector("#sidebar-bili-favorites"), null);
  await h.login();
  const trigger = h.button("#import-playlist-button");
  trigger.focus();
  const first = deferred();
  h.reply(async command => command === "list_account_favorite_folders" ? first.promise : h.respond(command));
  await h.clickSelector("#import-playlist-button");
  assert.match(h.button("#bili-favorites").textContent!, /正在读取/);
  await nextDomEventTurn();
  await h.fire(h.button("#bili-favorites-back"), "keydown", { key: "Escape" });
  assert.equal(h.doc.activeElement, trigger);
  assert.equal(h.doc.querySelector("#bili-favorites"), null);
  h.reply(h.respond);
  await h.clickSelector("#sidebar-bili-favorites");
  first.resolve({ created: [], collected: [] });
  await h.microtasks();
  assert.equal(h.calls.filter(c => c.command === "list_account_favorite_folders").length, 2);
  assert.equal(h.doc.querySelectorAll("#bili-favorites section:last-child .folder-row button").length, 1);
  assert.equal(h.button("#bili-favorites section:last-child .folder-row button").textContent, "关联");
  assert.match(h.button("#bili-favorites").textContent!, /私人收藏.*私密/s);
  await h.clickSelector("#bili-favorites [aria-label='导入私人收藏']");
  assert.deepEqual(h.calls.find(c => c.command === "read_account_favorite_page")?.args, { mediaId: "123", page: 1, existing: [] });
  assert.equal(h.input().value, privateFolder.url);
  assert.equal(h.doc.querySelectorAll("#library-modal-body .pick-list li").length, 1);
  await h.clickSelector("#library-modal-body [data-library-primary]");
  assert.equal(h.state().selectedPlaylistId, "ordinary");
  assert.equal(h.calls.some(c => c.command === "create_linked_playlist"), false);
  assert.equal(h.calls.some(c => c.command === "create_imported_playlist"), true);
});

test("folder, watch later, season and series link actions dispatch their specific arguments", async t => {
  const h = await linkedFixture();
  t.after(h.dispose);
  h.settings.navigate("playlists");
  for (const type of ["season", "series"]) {
    const url = "https://space.bilibili.com/123/lists/456?type=" + type;
    h.store.actions.library.showPlaylistOverview();
    await h.clickSelector("#import-playlist-button");
    assert.match(h.button(".import-options").textContent!, /登录浏览/);
    await nextDomEventTurn();
    h.input().value = url;
    await h.fire(h.input(), "input");
    assert.equal(h.primary().textContent, "关联歌单");
    await h.clickSelector("#library-modal-body [data-library-primary]");
    assert.deepEqual(h.calls.filter(c => c.command === "create_linked_playlist").at(-1)?.args, { url });
  }
  await h.seed([], []);
  h.reply(h.respond);
  await h.login();
  await h.clickSelector("#sidebar-bili-favorites");
  await h.clickSelector("#bili-favorites [aria-label='关联私人收藏']");
  assert.deepEqual(h.calls.filter(c => c.command === "create_linked_playlist").at(-1)?.args,
    { kind: "bili-fav", isPrivate: true, mediaId: "123", collectionId: null, targetMid: null, url: privateFolder.url });
  await h.clickSelector("#sidebar-bili-favorites");
  assert.match(h.button("#bili-favorites section").textContent!, /已关联.*已关联的歌单/s);
  assert.equal(h.doc.querySelectorAll("#bili-favorites [aria-label='关联私人收藏']").length, 1, "已关联的不在下面重复列出");
  assert.equal(h.doc.querySelector("#bili-favorites section:nth-of-type(2) h2 small")!.textContent, "1", "数字是下面列出的行数");
  await h.clickSelector("#bili-favorites .folder-card-unlink");
  assert.match(h.doc.querySelector("#library-modal")!.textContent!, /解除“已关联的歌单”的关联/);
  h.store.actions.library.closeModal();
  await h.clickSelector("#bili-favorites [aria-label='关联稍后再看']");
  assert.deepEqual(h.calls.filter(c => c.command === "create_linked_playlist").at(-1)?.args, { kind: "bili-toview" });
});

test("a playlist linked after leaving the folder page still appears without navigating", async t => {
  const h = await linkedFixture();
  t.after(h.dispose);
  h.settings.navigate("playlists");
  await h.login();
  const created = deferred();
  h.reply(async command => command === "create_linked_playlist" ? created.promise : h.respond(command));
  await h.clickSelector("#sidebar-bili-favorites");
  await h.clickSelector("#bili-favorites [aria-label='关联私人收藏']");
  await h.clickSelector("#bili-favorites-back");
  created.resolve({ playlist: linked, playlists: [linked], complete: true, added: 1, skipped: 0, warning: null });
  await h.microtasks();
  assert.deepEqual(h.state().playlists.map(item => item.id), ["linked"]);
  assert.equal(h.state().view.playlistDetail, false);
});

test("linked playlist refresh, playable removed row, local removal and confirmed unlink", async t => {
  const h = await linkedFixture();
  t.after(h.dispose);
  await h.seed([linked], []);
  h.reply(h.respond);
  await h.login();
  h.settings.navigate("playlists");
  await h.clickSelector('[data-playlist-id="linked"]');
  assert.match(h.button("#playlist-source").textContent!, /B 站私密收藏夹.*更新立即更新/s);
  h.reply(async command => command === "refresh_linked_playlist" ? { status: "incomplete", message: "来源读取不完整", playlist: null, playlists: null } : h.respond(command));
  await h.clickSelector("#refresh-linked-playlist");
  assert.match(h.button("#playlist-source").textContent!, /来源读取不完整/);
  assert.equal(h.button("#refresh-linked-playlist").textContent, "重试");
  h.reply(h.respond);
  await h.clickSelector("#refresh-linked-playlist");
  assert.deepEqual(h.calls.filter(c => c.command === "refresh_linked_playlist").map(c => c.args.manual), [false, true, true]);
  await h.clickSelector("#open-playlist-source-button");
  assert.deepEqual(h.calls.at(-1)?.args, { url: privateFolder.url });
  assert.equal(h.calls.at(-1)?.command, "open_bilibili_source_url");
  assert.equal(h.button("#playlist-tracks .source-removed").textContent, "来源已移除");
  assert.equal(h.button("#playlist-tracks .queue-next-button").disabled, false);
  assert.equal(h.doc.querySelector("#playlist-tracks .track-unavailable"), null);
  await h.clickSelector("#playlist-tracks .track");
  assert.equal(h.store.getState().playbackQueue.queue[0].bvid, track(2).bvid);
  await h.clickSelector("#playlist-tracks .track-playlist-button");
  assert.equal(h.calls.some(c => c.command === "remove_from_playlist" && c.args.bvid === track(2).bvid), true);
  assert.equal(h.doc.querySelector("#playlist-tracks .source-removed"), null);
  await h.clickSelector("#unlink-playlist");
  assert.equal(h.calls.some(c => c.command === "unlink_playlist"), false);
  await h.clickSelector("#library-modal-body [data-library-primary]");
  assert.equal(h.calls.some(c => c.command === "unlink_playlist"), true);
  assert.equal(h.doc.querySelector("#playlist-source"), null);
});

test("电脑从关联歌单移出不加确认，单首、合集和批量都在撤销提示里说明以后不会再加回来，自建歌单不写", async t => {
  const h = await linkedFixture();
  t.after(h.dispose);
  const entries = [videoEntry(track(2)), collectionEntry(collection(3)), videoEntry(track(4)), videoEntry(track(5))];
  const notice = () => h.doc.querySelector("#playback-notice")!.textContent!.replace(/\s*撤销$/, "").trim();
  for (const [source, tail] of [[linked.linkedSource, "，以后更新也不会再加回来"], [undefined, ""]] as const) {
    let items = entries;
    h.reply(async (command, args) => {
      if (command === "remove_from_playlist") items = items.filter(entry => entry.kind !== "video" || entry.video.bvid !== args.bvid);
      if (command === "remove_collection_entry") { items = items.filter(entry => entry.entryId !== args.entryId); return null; }
      if (command === "list_favorites" || command === "list_unavailable_tracks") return [];
      return command === "list_playlists" || command === "remove_from_playlist"
        ? [{ id: "mine", name: "歌单", createdAt: "1", items, ...(source ? { linkedSource: source } : {}) }] : h.respond(command);
    });
    await h.library.loadLibrary();
    h.settings.navigate("playlists");
    h.store.actions.library.choosePlaylist("mine"); await h.microtasks();
    await h.clickSelector("#playlist-tracks .track-playlist-button");
    assert.equal(notice(), `已移出歌单「曲目2」${tail}`);
    await h.clickSelector("#playlist-tracks .track-playlist-button");
    assert.equal(notice(), `已移出歌单「测试合集」${tail}`);
    for (const row of [...h.doc.querySelectorAll("#playlist-tracks .track-row button.track")]) {
      await nextDomEventTurn();
      row.dispatchEvent(new h.window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, detail: 1 })); await h.microtasks();
    }
    await h.clickSelector(".track-batch-controls .ds-btn--danger");
    assert.equal(notice(), `已移出歌单 2 项${tail}`);
    assert.equal(h.state().session.open, false, "全程没有确认框");
    assert.equal(items.length, 0);
  }
});

test("guest has no following section, login loads a full feed, logout clears account data and pauses private links", async t => {
  const h = await linkedFixture();
  t.after(h.dispose);
  h.store.actions.account.applyView(guestView());
  await h.microtasks();
  assert.equal(h.doc.querySelector('[data-feed="following"]'), null);
  assert.match(h.doc.querySelector("#home-following-shelf")!.textContent!, /扫码登录/);
  assert.equal(h.calls.some(c => c.command === "get_following_music_feed"), false);
  await h.seed([linked], []);
  h.reply(h.respond);
  await h.login();
  assert.deepEqual(h.calls.find(c => c.command === "get_following_music_feed")?.args, { mode: "auto" });
  assert.equal(h.store.getState().home.forYou[0].bvid, track(8).bvid);
  await h.clickSelector("#home-following-shelf .home-section-open");
  assert.equal(h.button("#home-following .track").dataset.bvid, track(7).bvid);
  await h.logout();
  assert.equal(h.store.getState().home.view.section, null);
  assert.deepEqual(h.store.getState().home.following, []);
  assert.equal(h.store.getState().home.forYou[0].bvid, track(9).bvid);
  assert.equal(h.doc.querySelector("[data-feed=following], #home-following"), null);
  h.settings.navigate("playlists");
  await h.clickSelector('[data-playlist-id="linked"]');
  assert.equal(h.button("#refresh-linked-playlist").disabled, true);
  assert.match(h.button("#playlist-source").textContent!, /需要登录，已暂停更新/);
  assert.equal(h.calls.some(c => c.command === "refresh_linked_playlist"), false);
  await h.clickSelector("#linked-login");
  assert.ok(h.doc.querySelector("#account-dialog"));
});

for (const android of [true, false]) test((android ? "安卓竖屏" : "电脑版") + "互动失败可刷新，转载投币弹窗说明一枚限制", async t => {
  const h = await fixture({ playback: true, android, innerWidth: android ? 753 : 1200 });
  t.after(h.dispose);
  let reads = 0;
  h.reply(async command => {
    if (command === "interaction_video") return { aid: "123", uid: "98", name: "作者", limit: 1 };
    if (command === "interaction_status") {
      if (++reads === 1) throw "暂时无法获取 B 站互动信息";
      return { coins: 0, liked: false, saved: false, following: false };
    }
    if (command === "interaction_balance") return 8;
    return responses()(command);
  });
  const { playbackDisplay: display, account } = h.store.actions;
  account.applyView(vipView());
  display.setCurrentTrack({ ...track(1), hasCurrent: true }, track(1));
  display.showImmersive();
  display.setImmersiveOpen(true);
  await h.microtasks();
  const coin = () => h.doc.querySelector<HTMLButtonElement>(".bili-actions button:nth-child(2)")!;
  assert.equal(coin().disabled, true);
  const error = h.doc.querySelector(".immersive-controls > [role=status]");
  assert.match(error?.textContent ?? "", /暂时无法获取 B 站互动信息/);
  await h.fire(error!.querySelector("button")!, "click");
  await h.microtasks();
  assert.equal(reads, 2);
  assert.equal(coin().disabled, false);
  await h.fire(coin(), "click");
  await h.microtasks();
  assert.equal(h.doc.querySelectorAll(".coin-options button").length, 1);
  assert.match(h.doc.querySelector("#interaction-dialog")!.textContent!, /B 站.*转载.*1 枚/);
  assert.ok(!h.calls.some(call => call.command === "interaction_write"));
});

test("投币上限为零时提示无法继续投币", async t => {
  const h = await fixture({ playback: true });
  t.after(h.dispose);
  h.reply(async command => {
    if (command === "interaction_video") return { aid: "123", uid: "98", name: "作者", limit: 0 };
    if (command === "interaction_status") return { coins: 0, liked: false, saved: false, following: false };
    if (command === "interaction_balance") return 8;
    return responses()(command);
  });
  const { playbackDisplay: display, account } = h.store.actions;
  account.applyView(vipView());
  display.setCurrentTrack({ ...track(1), hasCurrent: true }, track(1));
  display.showImmersive();
  display.setImmersiveOpen(true);
  await h.microtasks();
  await h.fire(h.doc.querySelector<HTMLButtonElement>(".bili-actions button:nth-child(2)")!, "click");
  await h.microtasks();
  const dialog = h.doc.querySelector("#interaction-dialog")!;
  assert.match(dialog.textContent!, /此视频已无法继续投币/);
  assert.equal(dialog.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled, true);
});

test("visible interaction targets, folder delta, comment replies and time links stay bound to the current video", async t => {
  const h = await playbackFixture();
  t.after(h.dispose);
  const writes: CommandMap["interaction_write"]["args"][] = [];
  const queries: CommandMap["interaction_comments"]["args"]["query"][] = [];
  let videos = 0;
  const root = "9007199254740993", child = "9007199254740995";
  const pictures = ["https://example.invalid/photo-1", "https://example.invalid/photo-2"];
  h.reply(async (command, args) => {
    if (command === "get_account_status") return vipView();
    if (command === "interaction_video") {
      videos++;
      return { aid: args.bvid === track(1).bvid ? "123" : "124", uid: "98", name: "真实作者", limit: 2 };
    }
    if (command === "interaction_status") return { coins: 1, liked: args.aid === "123", saved: true, following: false };
    if (command === "interaction_balance") return 8.5;
    if (command === "interaction_folders") return ["1", "2", "3"].map(mediaId => ({ title: "歌单" + mediaId, mediaId, selected: mediaId !== "3", count: 2 }));
    if (command === "interaction_write") {
      writes.push(args as CommandMap["interaction_write"]["args"]);
      return null;
    }
    if (command === "interaction_emotes") return [
      { name: "默认", items: [{ text: "[微笑]", url: "https://i0.hdslb.com/test.png" }] },
      { name: "颜文字", items: [{ text: "^^", url: null }] },
    ];
    if (command === "interaction_comments") {
      const query = args.query as CommandMap["interaction_comments"]["args"]["query"];
      queries.push(query);
      const item = {
        id: query.page > 1 ? "77" : query.root ? child : root, uid: "98", name: query.root && query.page === 1 ? "听众" : "作者",
        parent: query.page > 1 ? child : query.root, dialog: query.root && child, message: "<img> 00:32 02:00 P2 00:18 https://example.org/",
        time: 123456789, liked: query.loggedIn, mine: query.loggedIn, likes: 2, replies: 2, emotes: {}, pictures,
      };
      return { total: 3, more: query.page === 1, items: query.root && query.page === 1
        ? [item, { ...item, id: "20", dialog: "20", message: "其他对话" }] : [item] };
    }
    if (command === "account_logout") return guestView("missing", 2);
    return responses()(command);
  });
  const { playbackDisplay: display, account, playbackRequest } = h.store.actions;
  await account.hydrateStatus();
  function change(id: number) {
    display.setCurrentTrack({ ...track(id), hasCurrent: true }, track(id));
  }
  const node = (selector: string) => {
    const el = h.doc.querySelector<HTMLElement>(selector);
    assert.ok(el, selector);
    return el;
  };
  async function click(selector: string) {
    await nextDomEventTurn(); node(selector).click(); await h.microtasks();
  }
  change(1);
  assert.equal(videos, 0);
  display.showImmersive(); display.setImmersiveOpen(true); await h.microtasks();
  assert.equal(videos, 1);
  assert.equal(queries.length, 0);
  await click(".immersive-origin-trigger");
  assert.match(node(".immersive-origin-card").textContent!, /真实作者/);
  await click(".immersive-origin-meta button");
  assert.deepEqual(writes.at(-1)?.action, { kind: "follow", uid: "98", active: true });
  await click(".bili-actions button:nth-child(2)");
  assert.equal(h.doc.querySelectorAll(".coin-options button").length, 1);
  assert.equal((node(".coin-like [role=switch]") as HTMLInputElement).checked, false);
  change(2); await h.microtasks();
  assert.equal(h.doc.querySelector("#interaction-dialog"), null);
  change(1); await h.microtasks();
  await click(".bili-actions button:nth-child(3)");
  change(2); await h.microtasks();
  assert.equal(h.doc.querySelector("#interaction-dialog"), null);
  change(1); await h.microtasks();
  await click(".bili-actions button:nth-child(3)");
  assert.deepEqual([...h.doc.querySelectorAll<HTMLInputElement>(".pick-list input")].map(el => el.checked), [true, true, false]);
  await click(".pick-list input");
  await click(".pick-list li:last-child input");
  await click(".interaction-form button[type=submit]");
  assert.deepEqual(writes.at(-1)?.action, { kind: "save", add: ["3"], remove: ["1"] });
  playbackRequest.activateAudio(0, "mock", 0);
  h.dispatch(h.audio, "timeupdate");
  await click(".bili-actions button:last-child");
  assert.equal(queries.at(-1)?.loggedIn, true);
  assert.equal(h.doc.querySelector(".comment-message img"), null);
  assert.equal(h.doc.querySelectorAll(".comment-message button").length, 2);
  const proto = h.window.HTMLDialogElement.prototype;
  Object.defineProperties(proto, {
    showModal: { value(this: HTMLDialogElement) { this.open = true; }, configurable: true },
    close: { value(this: HTMLDialogElement) { this.open = false; }, configurable: true },
  });
  const scroll = node(".comment-scroll");
  scroll.scrollTop = 76;
  await click(".comment-photo:nth-of-type(2)");
  assert.equal(node(".viewer-canvas img").getAttribute("src"), pictures[1]);
  assert.equal(node(".viewer-canvas img").getAttribute("referrerpolicy"), "no-referrer");
  await click('[aria-label="上一张"]');
  assert.equal(node(".viewer-canvas img").getAttribute("src"), pictures[0]);
  await click('[aria-label="关闭图片预览"]');
  assert.equal(h.doc.querySelector(".ds-image-preview"), null);
  assert.equal(scroll.scrollTop, 76);
  assert.equal(h.calls.filter(call => call.command === "open_comment_link").length, 0);
  await click(".comment-message button");
  assert.equal(h.media.currentTime, 32);
  assert.equal(h.store.getState().playbackDisplay.isSeeking, false);
  const slider = h.node<HTMLInputElement>("immersive-progress-slider");
  slider.value = "33"; await h.fire(slider, "input"); await h.fire(slider, "change");
  assert.equal(h.media.currentTime, 33, "评论时间跳转后键盘仍可定位");
  await click(".bili-comments .ds-seg button:last-child");
  assert.equal(queries.at(-1)?.latest, true);
  await click(".comment-item footer button:last-child");
  assert.equal(queries.at(-1)?.root, root);
  await click(".comment-thread > button");
  assert.equal(queries.at(-1)?.page, 2);
  const beforeRefresh = queries.length;
  assert.match(node(".comment-thread").textContent!, /其他对话/);
  await click(".comment-thread footer .ds-btn");
  assert.equal(h.doc.querySelectorAll(".comment-thread .comment-item").length, 2);
  assert.match(node(".comment-thread").textContent!, /回复 @听众/);
  assert.doesNotMatch(node(".comment-thread").textContent!, /其他对话/);
  await click(".comment-scroll > .ds-btn");
  assert.match(node(".comment-thread").textContent!, /其他对话/);
  assert.equal(queries.length, beforeRefresh);
  await click('[aria-label="刷新评论"]');
  assert.equal(queries.length, beforeRefresh + 1);
  assert.equal(h.doc.querySelector(".comment-thread"), null);
  await click(".comment-item footer button:last-child");
  await click(".comment-thread footer button:nth-child(2)");
  const emoteCalls = () => h.calls.filter(call => call.command === "interaction_emotes");
  assert.equal(emoteCalls().length, 0);
  await click(".comment-form footer .ds-ib");
  await click(".comment-packs button:last-child");
  assert.equal(node(".comment-emotes button").textContent, "^^");
  await click(".comment-packs button");
  await click(".comment-form footer .ds-ib");
  await click(".comment-form footer .ds-ib");
  assert.equal(emoteCalls().length, 1);
  await click(".comment-emotes button");
  change(2); await h.microtasks();
  assert.equal((node(".comment-form textarea") as HTMLTextAreaElement).value, "");
  assert.equal(node(".bili-actions button").getAttribute("aria-pressed"), "false");
  change(1); await h.microtasks();
  await click(".comment-form button[type=submit]");
  assert.equal(writes.at(-1)?.aid, "123");
  assert.deepEqual(writes.at(-1)?.action, { kind: "send", message: "[微笑]", root, parent: child });
  await click(".comment-item footer button:first-child");
  assert.deepEqual(writes.at(-1)?.action, { kind: "commentLike", active: false, rpid: root });
  await click('[aria-label="刷新评论"]');
  assert.equal(node(".comment-item footer button").getAttribute("aria-pressed"), "false");
  await click(".comment-item footer button:nth-child(3)");
  assert.equal(writes.length, 4);
  change(2); await h.microtasks();
  assert.equal(h.doc.querySelector("#interaction-dialog"), null);
  change(1); await h.microtasks();
  await click(".comment-item footer button:nth-child(3)");
  await click(".interaction-form button[type=submit]");
  assert.deepEqual(writes.at(-1)?.action, { kind: "delete", rpid: root });
  await account.logout(); await h.microtasks();
  await click(".bili-actions button:last-child");
  assert.equal(queries.at(-1)?.loggedIn, false);
  await click(".comment-form footer .ds-ib");
  assert.equal(emoteCalls().length, 2);
  await click(".comment-item footer button:first-child");
  assert.equal(writes.length, 5);
  assert.match(node(".bili-comments").textContent!, /请先登录/);
});

test("a song change closes only the dialog that belongs to the song that just ended", async t => {
  const h = await playbackFixture();
  t.after(h.dispose);
  h.reply(async command => {
    if (command === "get_account_status") return vipView();
    if (command === "interaction_video") return { aid: "123", uid: "98", name: "作者", limit: 2 };
    if (command === "interaction_status") return { coins: 0, liked: false, saved: false, following: false };
    if (command === "interaction_folders") return [];
    return responses()(command);
  });
  const { playbackDisplay: display, account, interactions } = h.store.actions;
  await account.hydrateStatus();
  const change = async (id: number) => { display.setCurrentTrack({ ...track(id), hasCurrent: true }, track(id)); await h.microtasks(); };
  const open = async (id: number) => { await interactions.inspect(track(id).bvid); await interactions.dialog(track(id).bvid, "save"); };
  await change(1);
  await open(3);
  await change(2);
  assert.equal(h.store.getState().interactions.dialog?.bvid, track(3).bvid);
  await open(2);
  await change(1);
  assert.equal(h.store.getState().interactions.dialog, null);
});

test("系统不允许读取时只按用户选择重试或确认替换，关闭后不保留替换授权", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  const locked: CommandContract.AccountStatusView = { ...guestView(), status: "locked", notice: "系统钥匙串没有允许读取，登录信息还在。" };
  let view = locked;
  h.reply(async (command, args) => {
    if (command === "refresh_account_profile") return view;
    if (command === "account_qr_generate") return { key: "retry", qrSize: 29, qrPath: "M0 0h1v1H0z" };
    if (command === "account_qr_poll") return { status: "waiting", message: "等待扫码", account: null };
    return settingsReply(command, args);
  });
  const click = async (id: string) => { await nextDomEventTurn(); await h.fire(h.node(id), "click"); };
  const sent = () => h.calls.filter(c => /account_qr|account_logout|refresh_account_profile/.test(c.command));
  h.store.actions.account.applyView(locked);
  await click("sidebar-account-button");
  assert.match(h.node("account-load-notice").textContent!, /登录信息还在/);
  assert.equal(h.node("account-qr-stage"), null);
  assert.equal(sent().length, 0);
  await click("account-load-retry-button");
  await click("account-replace-login");
  assert.match(h.node("account-dialog").textContent!, /会替换这台设备上原来的登录信息/);
  await click("account-replace-cancel");
  assert.deepEqual(sent().map(c => c.command), ["refresh_account_profile"]);
  await click("account-replace-login");
  await click("account-replace-confirm");
  assert.equal(h.node("account-qr-stage").dataset.qrState, "waiting");
  await h.advance(2000);
  assert.deepEqual(sent().at(-1)?.args, { key: "retry", replaceLocked: true });
  await click("close-account-dialog-button");
  await click("sidebar-account-button");
  assert.equal(h.node("account-qr-stage"), null);
  view = vipView(1);
  await click("account-load-retry-button");
  assert.equal(h.node("account-dialog-nickname").textContent, "无损听众");
  assert.equal(h.store.getState().account.generation, 1);
});
