import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, settingsReply } from "./controls-settings-fixture.ts";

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
  return JSON.stringify(value, (_name, item: unknown) => item instanceof Map ? [...item] : item instanceof Set ? [...item] : item instanceof Error ? item.message : item) ?? "";
}

test("settings WebDAV sync buttons, privacy, library reload, and import warning", async t => {
  const h = await controlsSettingsFixture({ privacy: true });
  const snapshots: string[] = [], props: string[] = [];
  t.after(h.dispose);
  const unsubscribe = h.store.subscribe(snapshot => { snapshots.push(serialize(snapshot)); props.push(serialize(componentProps(h.node("app")))); });
  t.after(unsubscribe);

  const syncedFavorites = [{ kind: "video", entryId: "video:bv1rw4y1q7o7", video: { bvid: "BV1rW4y1Q7o7", title: "云端同步曲目", uploader: "测试UP", thumbnailUrl: "", durationSeconds: 120, addedAt: "1700000000000" } }];
  let currentSync = { url: "", remoteDir: "", username: "", hasPassword: false, configured: false, deviceId: "", lastSyncedAt: null as number | null, lastResult: "idle" as "idle" | "ok" | "error", lastError: "", autoSync: false };
  let remoteApplied = false;

  h.reply(async (command, args) => {
    if (command === "get_sync_config") return currentSync;
    if (command === "save_sync_config") {
      currentSync = { url: String(args.url), remoteDir: String(args.remoteDir), username: String(args.username), hasPassword: true, configured: true, deviceId: "dev-1", lastSyncedAt: currentSync.lastSyncedAt, lastResult: "idle", lastError: "", autoSync: currentSync.autoSync };
      return currentSync;
    }
    if (command === "test_sync_connection") return { ok: true, message: "WebDAV 连接成功。" };
    if (command === "sync_now") {
      remoteApplied = true;
      currentSync = { ...currentSync, lastSyncedAt: 1700000000000, lastResult: "ok", lastError: "" };
      return { downloaded: true, uploaded: false, favorites: 1, playlists: 0, history: 0, lastSyncedAt: 1700000000000 };
    }
    if (command === "clear_sync_credentials") {
      currentSync = { url: "", remoteDir: "", username: "", hasPassword: false, configured: false, deviceId: "", lastSyncedAt: null, lastResult: "idle", lastError: "", autoSync: false };
      return currentSync;
    }
    if (command === "set_sync_auto_sync") {
      currentSync = { ...currentSync, autoSync: Boolean(args.enabled) };
      return currentSync;
    }
    if (command === "list_favorites") return remoteApplied ? syncedFavorites : [];
    return settingsReply(command, args);
  });

  await h.open();
  assert.equal(h.node("sync-config-status").textContent, "尚未配置云同步");
  assert.equal(h.node<HTMLButtonElement>("sync-now-button").disabled, true);

  const secret = "sync-app-password-9988";
  h.node<HTMLInputElement>("sync-url-input").value = "https://dav.jianguoyun.com/dav";
  h.node<HTMLInputElement>("sync-remote-dir-input").value = "bili-music-sync";
  h.node<HTMLInputElement>("sync-username-input").value = "user@example.com";
  const passwordInput = h.node<HTMLInputElement>("sync-password-input");
  passwordInput.value = secret;

  await h.fire(h.node("test-sync-connection-button"), "click");
  assert.match(h.node("sync-config-status").textContent!, /连接成功/);
  assert.equal(passwordInput.value, secret);

  await h.fire(h.node("save-sync-config-button"), "click");
  assert.equal(passwordInput.value, "");
  assert.match(passwordInput.placeholder, /已保存/);
  assert.equal(h.node<HTMLButtonElement>("sync-now-button").disabled, false);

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

  await h.fire(h.node("clear-sync-credentials-button"), "click");
  assert.match(h.node("sync-config-status").textContent!, /已清除 WebDAV 凭据/);
  assert.equal(h.node<HTMLInputElement>("sync-url-input").value, "");
  assert.equal(h.node<HTMLButtonElement>("sync-now-button").disabled, true);

  passwordInput.value = secret;
  h.reply(async (command, args) => command === "test_sync_connection" ? (() => { throw Error("failed " + secret); })() : settingsReply(command, args));
  await h.fire(h.node("test-sync-connection-button"), "click");
  assert.ok(h.node("sync-config-status").textContent?.includes("[已隐藏]"));
  for (const [name, value] of Object.entries({ snapshots, props, status: h.node("sync-config-status").textContent })) {
    assert.equal(serialize(value).includes(secret), false, name);
  }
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
  await h.store.actions.recent.load(() => "highest", Date.now());
  await h.microtasks();
  const recentRows = [...h.doc.querySelectorAll("#recent-list li")];
  assert.equal(recentRows.length, 2);
  assert.match(recentRows[0].textContent ?? "", /旧格式时间/);
  assert.match(recentRows[1].textContent ?? "", /无效时间/);
  assert.match(recentRows[1].textContent ?? "", /—/);
});
