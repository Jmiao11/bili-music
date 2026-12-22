import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, settingsReply } from "./controls-settings-fixture.ts";
import { responses, track } from "./tracks-fixture.ts";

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
      level: 6,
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
