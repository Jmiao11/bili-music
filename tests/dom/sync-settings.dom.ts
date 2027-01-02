import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, openSelect, selectKey, selectValue, settingsReply, syncConfig } from "./controls-settings-fixture.ts";
import { deferred, track } from "./tracks-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

const connectedSync: CommandContract.SyncConfigView = {
  ...syncConfig, url: "https://webdav.example.test", remoteDir: "bili-music-sync", username: "user",
  hasPassword: true, configured: true, deviceId: "dev-1", status: "synced", lastResult: "ok",
  lastSyncedAt: 1700000000000, nextCheckAt: 1700000600000,
};

type ProbeVNode = { props?: unknown; children?: unknown; component?: { props?: unknown; subTree?: ProbeVNode } | null };
function componentProps(root: HTMLElement): unknown[] {
  const values: unknown[] = [], seen = new Set<ProbeVNode>();
  const visit = (node?: ProbeVNode) => {
    if (!node || seen.has(node)) return; seen.add(node);
    values.push(node.props, node.component?.props); visit(node.component?.subTree);
    if (Array.isArray(node.children)) for (const child of node.children) if (typeof child === "object" && child) visit(child as ProbeVNode);
  };
  visit((root as HTMLElement & { _vnode?: ProbeVNode })._vnode); return values;
}
function serialize(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_name, item: unknown) => {
    if (typeof item === "object" && item !== null) {
      if (seen.has(item)) return undefined;
      seen.add(item);
    }
    return item instanceof Map ? [...item] : item instanceof Set ? [...item] : item instanceof Error ? item.message : item;
  }) ?? "";
}

test("WebDAV 保存期间禁止继续编辑，失败后恢复输入并保留草稿", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  await h.open(); await h.fire(h.node("settings-tab-sync"), "click");
  const pending = deferred();
  h.reply(async command => command === "save_sync_config" ? pending.promise : settingsReply(command));
  const fields = ["url", "remote-dir", "username", "password"].map(name => h.node<HTMLInputElement>(`sync-${name}-input`));
  fields[1].value = "待保存";
  fields[3].value = "合成草稿";
  await h.fire(h.node("save-sync-config-button"), "click");
  assert.ok(fields.every(field => field.disabled));
  pending.reject(Error("保存失败")); await h.microtasks();
  assert.ok(fields.every(field => !field.disabled));
  assert.equal(fields[1].value, "待保存");
  assert.equal(fields[3].value, "合成草稿");
});

test("settings WebDAV sync buttons, privacy, library reload, and import warning", async t => {
  const h = await controlsSettingsFixture({ privacy: true, initialSync: syncConfig });
  const snapshots: string[] = [], props: string[] = [];
  t.after(h.dispose);
  const unsubscribe = h.store.subscribe(snapshot => { snapshots.push(serialize(snapshot)); props.push(serialize(componentProps(h.node("app")))); });
  t.after(unsubscribe);

  const syncedFavorites = [{ kind: "video", entryId: "video:bv1rw4y1q7o7", video: { bvid: "BV1rW4y1Q7o7", title: "云端同步曲目", uploader: "测试UP", thumbnailUrl: "", durationSeconds: 120, addedAt: "1700000000000" } }];
  let currentSync = syncConfig;
  let remoteApplied = false;

  h.reply(async (command, args) => {
    if (command === "get_sync_config" || command === "get_sync_status") return currentSync;
    if (command === "save_sync_config") {
      currentSync = { ...connectedSync, url: String(args.url), remoteDir: String(args.remoteDir), username: String(args.username), lastSyncedAt: currentSync.lastSyncedAt, lastResult: "idle", nextCheckAt: null, autoSync: args.autoSync === true, checkIntervalMinutes: args.checkIntervalMinutes as CommandContract.SyncCheckInterval };
      return currentSync;
    }
    if (command === "set_sync_auto_settings") {
      currentSync = { ...currentSync, autoSync: args.autoSync === true, checkIntervalMinutes: args.checkIntervalMinutes as CommandContract.SyncCheckInterval, nextCheckAt: args.autoSync ? 1700000600000 : null };
      return currentSync;
    }
    if (command === "test_sync_connection") return { ok: true, message: "WebDAV 连接成功。" };
    if (command === "sync_now") {
      remoteApplied = true;
      currentSync = { ...currentSync, lastSyncedAt: 1700000000000, lastResult: "ok", lastError: "" };
      return { downloaded: true, uploaded: false, favorites: 1, playlists: 0, history: 0, lastSyncedAt: 1700000000000 };
    }
    if (command === "clear_sync_credentials") {
      currentSync = syncConfig;
      return currentSync;
    }
    if (command === "list_favorites") return remoteApplied ? syncedFavorites : [];
    return settingsReply(command, args);
  });

  await h.open();
  assert.equal(h.node("sync-config-status").textContent, "尚未配置云同步");
  assert.equal(h.node<HTMLButtonElement>("sync-now-button").disabled, true);
  assert.equal(h.node("sidebar-sync-status"), null);
  assert.equal(h.ipcListeners.has("sync-status-changed"), false);
  assert.equal(h.ipcListeners.has("sync-exit-notice"), false);
  const urlInput = h.node<HTMLInputElement>("sync-url-input");
  const remoteDirInput = h.node<HTMLInputElement>("sync-remote-dir-input");
  const usernameInput = h.node<HTMLInputElement>("sync-username-input");
  const passwordInput = h.node<HTMLInputElement>("sync-password-input");
  assert.deepEqual([urlInput.placeholder, remoteDirInput.placeholder, usernameInput.placeholder, passwordInput.placeholder],
    ["https://你的 WebDAV 地址", "bili-music-sync", "WebDAV 用户名", "应用密码或 WebDAV 密码"]);
  assert.equal(remoteDirInput.value, "bili-music-sync");
  await h.fire(h.node("settings-tab-sync"), "click");
  const group = urlInput.closest(".sync-settings")!;
  assert.match(group.querySelector(".setting-note")?.textContent ?? "", /支持任意 WebDAV 服务，例如坚果云、Nextcloud、群晖 NAS。/);
  const examples = group.querySelector<HTMLDetailsElement>(".sync-service-examples")!;
  assert.equal(examples.open, false);
  assert.equal(examples.querySelector("summary")?.textContent, "常见服务的地址格式");
  await h.fire(examples.querySelector("summary")!, "click");
  assert.equal(examples.open, true);
  assert.deepEqual([...examples.querySelectorAll("code")].map(node => node.textContent), [
    "https://dav.jianguoyun.com/dav", "https://你的域名/remote.php/dav/files/用户名", "https://NAS地址:5006",
  ]);
  assert.match(examples.textContent ?? "", /需在 WebDAV Server 套件中开启 HTTPS/);
  assert.equal(urlInput.value, "");

  const auto = h.node<HTMLInputElement>("sync-auto-enabled");
  const interval = h.node<HTMLButtonElement>("sync-check-interval");
  assert.equal(auto.checked, true);
  assert.equal(interval.classList.contains("ds-select"), true);
  assert.equal(interval.value, "10");
  const intervals = await openSelect(h, interval);
  assert.deepEqual([...intervals.querySelectorAll<HTMLElement>("[role=option]")].map(option => option.dataset.value), ["5", "10", "30"]);
  await selectKey(h, intervals, "Escape");
  await selectValue(h, interval, "30");
  assert.equal(h.calls.some(call => call.command === "set_sync_auto_settings"), false);

  const secret = "sync-app-password-9988";
  h.node<HTMLInputElement>("sync-url-input").value = "https://dav.jianguoyun.com/dav";
  h.node<HTMLInputElement>("sync-remote-dir-input").value = "bili-music-sync";
  h.node<HTMLInputElement>("sync-username-input").value = "user@example.com";
  passwordInput.value = secret;

  await h.fire(h.node("test-sync-connection-button"), "click");
  assert.match(h.node("sync-config-status").textContent!, /连接成功/);
  assert.equal(passwordInput.value, secret);

  await h.fire(h.node("save-sync-config-button"), "click");
  assert.equal(passwordInput.value, "");
  assert.match(passwordInput.placeholder, /已保存/);
  assert.equal(h.node<HTMLButtonElement>("sync-now-button").disabled, false);
  assert.equal(h.calls.find(call => call.command === "save_sync_config")?.args.checkIntervalMinutes, 30);
  const listeners = () => h.platform.filter(entry => entry.operation === "tauri.listen" && String(entry.detail).startsWith("sync-"));
  assert.deepEqual(listeners().map(entry => entry.detail), ["sync-status-changed", "sync-exit-notice"]);

  await nextDomEventTurn();
  auto.checked = false;
  await h.fire(auto, "change");
  assert.deepEqual(h.calls.findLast(call => call.command === "set_sync_auto_settings")?.args, { autoSync: false, checkIntervalMinutes: 30 });
  assert.equal(interval.disabled, true);
  assert.doesNotMatch(h.node("sync-config-status").textContent!, /下次检查/);
  await nextDomEventTurn();
  auto.checked = true;
  await h.fire(auto, "change");
  await nextDomEventTurn();
  await selectValue(h, interval, "5");
  assert.deepEqual(h.calls.findLast(call => call.command === "set_sync_auto_settings")?.args, { autoSync: true, checkIntervalMinutes: 5 });
  assert.ok(h.node("sync-config-status").textContent?.includes(`下次检查：${new Date(1700000600000).toLocaleString("zh-CN")}`));
  assert.equal(listeners().length, 2);

  const favCallsBefore = h.calls.filter(c => c.command === "list_favorites").length;
  await h.fire(h.node("sync-now-button"), "click");
  assert.match(h.node("sync-config-status").textContent!, /同步成功/);
  assert.ok(h.calls.filter(c => c.command === "list_favorites").length > favCallsBefore);
  assert.equal(h.store.getState().library.favorites.length, 1);

  const confirmMessages: string[] = [];
  h.window.confirm = (message?: string) => { confirmMessages.push(String(message ?? "")); return false; };
  await h.fire(h.node("import-data-button"), "click");
  assert.equal(confirmMessages.length, 1);
  assert.match(confirmMessages[0], /导入会把资料库恢复成备份的样子，下次同步时也会同步到其他设备/);

  const staleStatus = h.ipcListeners.get("sync-status-changed")!;
  const staleExit = h.ipcListeners.get("sync-exit-notice")!;
  passwordInput.value = secret;
  staleStatus({ payload: { view: currentSync, libraryUpdated: false } });
  assert.equal(passwordInput.value, secret);
  await h.fire(h.node("clear-sync-credentials-button"), "click");
  assert.match(h.node("sync-config-status").textContent!, /已清除 WebDAV 凭据/);
  assert.equal(h.node<HTMLInputElement>("sync-url-input").value, "");
  assert.equal(h.node<HTMLButtonElement>("sync-now-button").disabled, true);
  assert.equal(h.node("sidebar-sync-status"), null);
  assert.equal(h.ipcListeners.has("sync-status-changed"), false);
  assert.equal(h.ipcListeners.has("sync-exit-notice"), false);
  assert.equal(passwordInput.value, "");
  staleStatus({ payload: { view: connectedSync, libraryUpdated: true } });
  staleExit({ payload: { active: true } });
  assert.equal(h.node("sidebar-sync-status"), null);
  assert.equal(h.node("sync-exit-notice"), null);

  passwordInput.value = secret;
  h.reply(async (command, args) => command === "test_sync_connection" ? (() => { throw Error("failed " + secret); })() : settingsReply(command, args));
  await h.fire(h.node("test-sync-connection-button"), "click");
  assert.ok(h.node("sync-config-status").textContent?.includes("[已隐藏]"));
  for (const [name, value] of Object.entries({ snapshots, props, status: h.node("sync-config-status").textContent })) {
    assert.equal(serialize(value).includes(secret), false, name);
  }
});

test("configured startup renders sidebar states, guards manual retries, and shows the exit notice", async t => {
  const h = await controlsSettingsFixture({ privacy: true, initialSync: connectedSync });
  t.after(h.dispose);
  await nextDomEventTurn();
  await h.fire(h.doc, "DOMContentLoaded");
  const status = h.node<HTMLButtonElement>("sidebar-sync-status");
  const time = new Date(connectedSync.lastSyncedAt!).toTimeString().slice(0, 5);
  assert.equal(status.parentElement?.className, "sidebar-foot");
  assert.equal(status.previousElementSibling?.id, "sidebar-account-button");
  assert.equal(status.textContent?.trim(), "");
  assert.equal(status.title, `已同步 · ${time}`);
  assert.equal(h.doc.querySelector("#view-home #sidebar-sync-status"), null);

  const receiveStatus = h.ipcListeners.get("sync-status-changed")!;
  const receiveExit = h.ipcListeners.get("sync-exit-notice")!;
  const push = (status: CommandContract.SyncScheduleStatus, lastSyncedAt = connectedSync.lastSyncedAt) => {
    receiveStatus({ payload: { view: { ...connectedSync, status, lastSyncedAt }, libraryUpdated: false } });
  };
  for (const [state, label] of [
    ["synced", "已同步 · —"],
    ["syncing", "同步中…"],
    ["dirty", "有未同步的修改"],
    ["paused_auth", "自动同步已暂停（账号或密码错误）"],
    ["error", "同步失败 · 点击重试"],
  ] as const) {
    push(state, null);
    assert.equal(status.textContent?.trim(), "");
    assert.equal(status.title, label);
    assert.equal(status.getAttribute("aria-label"), label);
    assert.equal(status.dataset.status, state);
    assert.equal(status.disabled, state === "syncing");
    if (state === "syncing") {
      await h.fire(status, "click");
      assert.equal(h.calls.filter(call => call.command === "sync_now").length, 0);
    }
  }

  await h.fire(h.node("sidebar-toggle"), "click");
  assert.equal(h.doc.documentElement.dataset.sidebarCollapsed, "true");
  assert.ok(status.querySelector("svg"));
  assert.equal(status.querySelector("span"), null);
  assert.equal(status.title, "同步失败 · 点击重试");
  assert.equal(status.getAttribute("aria-label"), status.title);
  await h.fire(h.node("sidebar-toggle"), "click");

  const manual = deferred();
  h.reply(async (command, args) => command === "sync_now" ? manual.promise :
    command === "get_sync_config" || command === "get_sync_status" ? connectedSync : settingsReply(command, args));
  await h.fire(status, "click");
  assert.equal(status.disabled, true);
  assert.equal(status.title, "同步中…");
  assert.equal(status.dataset.status, "syncing");
  await h.fire(status, "click");
  assert.equal(h.calls.filter(call => call.command === "sync_now").length, 1);
  manual.resolve({ downloaded: false, uploaded: true, favorites: 0, playlists: 0, history: 0, lastSyncedAt: connectedSync.lastSyncedAt });
  await h.microtasks();
  assert.equal(status.disabled, false);
  assert.equal(status.title, `已同步 · ${time}`);
  assert.equal(h.platform.some(entry => entry.operation === "tauri.listen" && String(entry.detail).startsWith("sync-")), false);

  assert.equal(h.node("sync-exit-notice"), null);
  receiveExit({ payload: { active: true } });
  assert.equal(h.node("sync-exit-notice").getAttribute("role"), "status");
  assert.equal(h.node("sync-exit-notice").textContent, "正在同步，最多 10 秒…");
  receiveExit({ payload: { active: false } });
  assert.equal(h.node("sync-exit-notice"), null);
});

test("automatic library updates refresh real lists without disturbing playback and wait for drag saves and modals", async t => {
  const h = await controlsSettingsFixture({ privacy: true, initialSync: connectedSync });
  t.after(h.dispose);
  let remote = track(3);
  h.reply(async (command, args) => {
    if (command === "get_sync_config" || command === "get_sync_status") return connectedSync;
    if (command === "list_favorites") return [{ kind: "video", entryId: `video:${remote.bvid.toLowerCase()}`, video: remote }];
    if (command === "list_playlists") return [{ id: "sync-list", name: `云端歌单 ${remote.title}`, createdAt: remote.addedAt, items: [] }];
    if (command === "get_play_history") return [{ ...remote, lastPlayedAt: remote.addedAt, count: 1 }];
    return settingsReply(command, args);
  });
  await h.store.actions.library.loadLibrary();
  h.store.actions.settings.navigate("favorites");
  h.core.playListItem("favorites", [track(1), track(2)], 0);
  await h.microtasks();
  const audio = h.doc.querySelector("audio")!;
  Object.defineProperties(audio, {
    currentSrc: { configurable: true, get: () => audio.src },
    duration: { configurable: true, value: 60 },
    paused: { configurable: true, value: false },
  });
  audio.currentTime = 23;
  await nextDomEventTurn();
  await h.fire(audio, "play");
  await h.fire(audio, "timeupdate");
  const before = h.store.getState();
  assert.equal(before.playbackQueue.queue.length, 2);
  assert.equal(before.playbackDisplay.progress.position, 23);
  assert.equal(before.playbackDisplay.isPlaying, true);
  const countReads = () => ["list_favorites", "list_playlists", "get_play_history"].map(command => h.calls.filter(call => call.command === command).length);
  const push = (libraryUpdated: boolean) => h.ipcListeners.get("sync-status-changed")!({ payload: { view: connectedSync, libraryUpdated } });

  const initial = countReads();
  remote = track(4);
  push(false);
  await h.microtasks();
  assert.deepEqual(countReads(), initial);
  push(true);
  await h.microtasks();
  const afterRefresh = countReads();
  assert.deepEqual(afterRefresh, initial.map(count => count + 1));
  assert.match(h.node("favorites-list").textContent ?? "", /曲目4/);
  assert.equal(h.store.getState().library.playlists[0].name, "云端歌单 曲目4");
  assert.equal(h.store.getState().recent.items[0].bvid, remote.bvid);

  remote = track(5);
  assert.equal(h.store.actions.library.startDrag("favorites", 0), true);
  push(true);
  push(true);
  await h.microtasks();
  assert.deepEqual(countReads(), afterRefresh);
  assert.match(h.node("favorites-list").textContent ?? "", /曲目4/);
  h.store.actions.library.finishDrag("favorites", h.clock(), true);
  await h.microtasks();
  assert.deepEqual(countReads(), afterRefresh);

  await h.open();
  h.store.actions.library.openModal("generic", "测试资料库弹窗", "");
  h.store.actions.pages.open(track(1), 2, [{ cid: 1, page: 1, part: "第一段", durationSeconds: 60 }]);
  h.store.actions.library.finishDragSave("favorites");
  await h.microtasks();
  assert.deepEqual(countReads(), afterRefresh);
  await h.fire(h.node("close-settings-button"), "click");
  h.store.actions.library.closeModal();
  await h.microtasks();
  assert.deepEqual(countReads(), afterRefresh);
  h.store.actions.pages.close();
  await h.microtasks();
  assert.deepEqual(countReads(), afterRefresh.map(count => count + 1));
  assert.match(h.node("favorites-list").textContent ?? "", /曲目5/);
  assert.equal(h.store.getState().recent.items[0].bvid, remote.bvid);

  const after = h.store.getState();
  assert.equal(after.playbackQueue, before.playbackQueue);
  assert.equal(after.playbackSession, before.playbackSession);
  assert.equal(after.playbackRequest, before.playbackRequest);
  assert.equal(after.playbackDisplay.progress, before.playbackDisplay.progress);
  assert.equal(after.playbackDisplay.isPlaying, true);
  assert.equal(audio.currentTime, 23);
  h.store.actions.settings.navigate("recent");
  await h.microtasks();
  assert.match(h.node("recent-list").textContent ?? "", /曲目5/);
});

test("frontend timestamp normalization renders — for invalid timestamps and sorts invalid last", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  const collection = {
    collectionId: 42,
    anchorBvid: "BV1rW4y1Q7o7",
    title: "测试合集",
    thumbnailUrl: "",
    videoCount: 1,
    addedAt: "1700000000000",
    sourceStatus: "active" as const,
    snapshot: {
      fetchedAt: "invalid-ts",
      items: [{ bvid: "BV1rW4y1Q7o7", title: "曲目1", uploader: "UP", thumbnailUrl: "", durationSeconds: 90, addedAt: "1700000000000" }],
    },
  };
  h.reply(async (command, args) => {
    if (command === "list_favorites") return [{ kind: "collection", entryId: "collection-reference-42", ...collection }];
    if (command === "get_play_history") {
      return [
        { bvid: "BV1111111111", title: "无效时间", uploader: "UP", thumbnailUrl: "", durationSeconds: 60, lastPlayedAt: "123", count: 1, lastCid: null, lastPage: null, lastPartName: null },
        { bvid: "BV2222222222", title: "旧格式时间", uploader: "UP", thumbnailUrl: "", durationSeconds: 60, lastPlayedAt: "20240101080000", count: 1, lastCid: null, lastPage: null, lastPartName: null },
      ];
    }
    return settingsReply(command, args);
  });

  await h.store.actions.library.loadLibrary();
  h.store.actions.settings.navigate("favorites");
  assert.match(h.doc.querySelector("#favorites-list")?.textContent ?? "", /更新于 —/);

  h.store.actions.collection.open({ kind: "collection", bvid: collection.anchorBvid, id: collection.collectionId }, collection.title, collection.videoCount, "favorites", 0, collection, { entryId: "collection-reference-42", playlistId: null });
  assert.match(h.doc.querySelector("#view-collection")?.textContent ?? "", /更新于 —/);

  h.store.actions.settings.navigate("recent");
  await h.store.actions.recent.load(Date.now());
  await h.microtasks();
  const recentRows = [...h.doc.querySelectorAll("#recent-list li")];
  assert.equal(recentRows.length, 2);
  assert.match(recentRows[0].textContent ?? "", /旧格式时间/);
  assert.match(recentRows[1].textContent ?? "", /无效时间/);
  assert.match(recentRows[1].textContent ?? "", /—/);
});

test("迟到的配置读取不能覆盖新的同步状态事件", async t => {
  const h = await controlsSettingsFixture({ privacy: true, initialSync: connectedSync });
  t.after(h.dispose);
  await nextDomEventTurn();
  await h.fire(h.doc, "DOMContentLoaded");
  const pending = deferred();
  h.reply(async (command, args) => command === "get_sync_config" ? pending.promise : settingsReply(command, args));
  const loading = h.store.actions.settings.restoreSync();
  const receive = h.ipcListeners.get("sync-status-changed")!;
  receive({ payload: { view: { ...connectedSync, status: "syncing" }, libraryUpdated: false } });
  assert.equal(h.store.getState().settings.sync.status, "syncing");
  pending.resolve(connectedSync);
  await loading;
  assert.equal(h.store.getState().settings.sync.status, "syncing");
});

test("读取密码失败保留已启用的同步状态，重新读取恢复正常提示", async t => {
  const h = await controlsSettingsFixture({ privacy: true, initialSync: connectedSync });
  t.after(h.dispose);
  await nextDomEventTurn();
  await h.fire(h.doc, "DOMContentLoaded");
  let denied = true;
  h.reply(async (command, args) => {
    if (command !== "get_sync_config") return settingsReply(command, args);
    if (denied) throw "无法读取 WebDAV 密码，请重试。";
    return connectedSync;
  });
  await h.open();
  await h.fire(h.node("settings-tab-sync"), "click");
  assert.match(h.node("sync-config-status").textContent!, /密码，请重试/);
  assert.equal(h.store.getState().settings.sync.configured, true);
  assert.equal(h.calls.some(c => ["clear_sync_credentials", "save_sync_config"].includes(c.command)), false);
  denied = false;
  await h.store.actions.settings.restoreSync();
  assert.doesNotMatch(h.node("sync-config-status").textContent!, /读取失败/);
  assert.equal(h.store.getState().settings.sync.hasPassword, true);
});
