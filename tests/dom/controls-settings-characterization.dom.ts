import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { controlsSettingsFixture, controlsStructure, openSelect, selectKey, selectValue, settingsReply } from "./controls-settings-fixture.ts";

const baseline = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../fixtures/controls-settings-baseline.json"), "utf8"));

test("controls real DOM preserves initial settings search hint and playlist markup", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  for (const id of Object.keys(baseline)) assert.deepEqual(controlsStructure(h.node(id)), baseline[id]);
  assert.equal(h.doc.querySelectorAll("[data-home-mode]:not(#view-home)").length, 0);
  assert.equal(h.doc.querySelectorAll("[data-tids]").length, 3);
  assert.equal(h.doc.querySelectorAll("[data-sort-mode]").length, 3);
});

test("focus presentation follows keyboard and pointer without a startup pointer listener", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  const shell = h.doc.documentElement;
  const pointerListeners = () => h.listeners.filter(item => item.target === h.window && item.type === "pointerdown").length;
  const initial = pointerListeners();
  assert.equal(shell.hasAttribute("data-pointer-focus"), false);
  await h.fire(h.window, "keydown", { key: "Tab" });
  assert.equal(pointerListeners(), initial + 1);
  await h.fire(h.node("search-button"), "pointerdown");
  assert.equal(shell.hasAttribute("data-pointer-focus"), true);
  await h.fire(h.window, "keydown", { key: "Tab" });
  assert.equal(shell.hasAttribute("data-pointer-focus"), false);
  assert.equal(pointerListeners(), initial + 1);
});

test("controls real DOM keeps search draft through input composition submits divisions sorting and playback", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  const draft = h.node<HTMLInputElement>("search-keyword"); draft.value = "  中文草稿  ";
  await h.fire(draft, "compositionstart"); await h.fire(draft, "input", { isComposing: true });
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, 0);
  await h.fire(draft, "compositionend"); await h.fire(h.node("search-form"), "submit");
  assert.equal(h.calls.find(call => call.command === "search_videos")?.args.keyword, "中文草稿");
  assert.equal(draft.value, "  中文草稿  ");
  await h.fire(h.doc.querySelector('[data-tids="28"]')!, "click");
  assert.equal(h.calls.filter(call => call.command === "search_videos").at(-1)?.args.tids, 28);
  await h.fire(h.doc.querySelector('[data-sort-mode="collection"]')!, "click");
  assert.equal(h.calls.filter(call => call.command === "search_videos").at(-1)?.args.sortMode, "collection");
  h.core.playListItem("ranking", h.store.getState().search.results, 0); await h.microtasks();
  assert.equal(draft.value, "  中文草稿  "); assert.equal(h.doc.getElementById("search-keyword"), draft);
});

test("controls real DOM settings keeps page visibility active nav and focus stages", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  const page = h.node("view-settings"), opener = h.node("open-settings-button");
  opener.focus(); await h.fire(opener, "click");
  assert.equal(page.hidden, false); assert.equal(page.classList.contains("is-active"), true);
  assert.equal(opener.classList.contains("active"), true); assert.equal(opener.getAttribute("aria-current"), "page");
  h.node("close-settings-button").focus(); await h.fire(h.window, "keydown", { key: "Escape" });
  assert.equal(page.hidden, true); assert.equal(page.classList.contains("is-active"), false);
  assert.equal(opener.classList.contains("active"), false); assert.equal(h.doc.activeElement, opener);
});

test("controls real DOM submits from the inline search button and keeps accessible filter selection", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  const button = h.node<HTMLButtonElement>("search-button");
  assert.equal(button.parentElement?.classList.contains("search-field"), true);
  assert.equal(button.form, h.node("search-form"));
  h.node<HTMLInputElement>("search-keyword").value = "合成音乐";
  await h.fire(button, "click");
  assert.equal(h.calls.filter(call => call.command === "search_videos").at(-1)?.args.keyword, "合成音乐");
  const tabs = h.node("music-tabs"), original = tabs.querySelector<HTMLButtonElement>('[data-tids="28"]')!;
  assert.equal(tabs.getAttribute("role"), "tablist");
  assert.equal(original.getAttribute("role"), "tab");
  original.focus();
  assert.equal(h.doc.activeElement, original);
  await h.fire(original, "click", { detail: 0 });
  assert.equal(tabs.querySelector('[data-tids="3"]')?.getAttribute("aria-selected"), "false");
  assert.equal(original.getAttribute("aria-selected"), "true");
});

test("controls real DOM home hint applies raw draft with trimmed request and opens AI setup", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  await h.home.refreshAiKeyState();
  await h.fire(h.doc.querySelector(".home-ai-open")!, "click");
  const hint = h.node<HTMLInputElement>("home-hint-input"); hint.value = "  想听纯音乐  ";
  await h.fire(hint, "keydown", { key: "Enter" });
  assert.equal(h.store.getState().home.userHint, "  想听纯音乐  ");
  assert.equal(h.calls.find(call => call.command === "get_recommendations")?.args.userHint, "想听纯音乐");
  assert.equal(hint.value, "  想听纯音乐  ");
  h.reply(async command => command === "get_ai_config" ? { apiFormat: "openai-chat-completions", baseUrl: "", model: "", hasKey: false, keyHint: null } : settingsReply(command));
  await h.home.refreshAiKeyState(); await h.home.loadHomeRanking();
  assert.equal(h.node("home-setup-hint").hidden, false);
  await h.fire(h.node("home-setup-settings"), "click");
  assert.equal(h.node("view-settings").hidden, false);
  assert.equal(h.node("settings-tab-ai").getAttribute("aria-selected"), "true");
  assert.equal(h.node("settings-panel-ai").hidden, false);
});

test("controls real DOM BV submit preserves draft and uses playback instead of keyword search", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  const draft = h.node<HTMLInputElement>("search-keyword"); draft.value = "  BV1xx411c7mD  ";
  await h.fire(h.node("search-form"), "submit");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, 0);
  assert.equal(h.calls.find(call => call.command === "prepare_audio")?.args.bvId, "BV1xx411c7mD");
  assert.equal(draft.value, "  BV1xx411c7mD  ");
});

test("controls real DOM sliders persist every input and project while settings stays hidden", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  for (const [id, key, values, output] of [["glass-blur", "glass-blur", [11, 12], "12px"], ["background-dim", "background-dim", [65, 66], "66%"]] as const) {
    for (const value of values) { await h.input(id + "-slider", String(value)); assert.equal(h.window.localStorage.getItem("bilibili-music." + key), String(value)); }
    assert.equal(h.node(id + "-value").textContent, output);
  }
  assert.equal(h.node("view-settings").hidden, true);
  const normalization = h.node<HTMLInputElement>("loudness-normalization-toggle"); normalization.checked = true;
  await h.fire(normalization, "change"); assert.equal(h.store.getState().playbackSettings.normalizationEnabled, true);
});

test("controls real DOM AI restore test save and format preserve draft and key clearing timing", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose); await h.open();
  assert.equal(h.node("ai-config-status").textContent, "API Key 已配置（••••1234）");
  const key = h.node<HTMLInputElement>("ai-api-key-input"), url = h.node<HTMLInputElement>("ai-base-url-input");
  key.value = "test-only-draft"; url.value = "https://draft.test";
  await h.fire(h.node("test-ai-connection-button"), "click");
  assert.equal(key.value, "test-only-draft"); assert.equal(url.value, "https://draft.test");
  assert.equal(h.calls.filter(call => call.command === "set_ai_config").length, 0);
  assert.equal(h.calls.filter(call => call.command === "test_ai_connection").at(-1)?.args.apiKey, "test-only-draft");
  await selectValue(h, h.node<HTMLButtonElement>("ai-api-format-select"), "anthropic-messages");
  assert.equal(url.placeholder, "https://api.anthropic.com/v1"); assert.equal(url.value, "https://draft.test");
  await h.fire(h.node("save-ai-config-button"), "click");
  assert.equal(h.calls.filter(call => call.command === "set_ai_config").length, 1); assert.equal(key.value, "");
  assert.equal(h.node("ai-config-status").textContent, "连接正常，配置已保存。");
});

test("controls real DOM import cancel is confirmed while clearing search history is immediate", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  let confirms = 0; h.window.confirm = () => { confirms++; return false; };
  const cleared = [{ keyword: "合成", searchedAt: "1700000000000", count: 2 }];
  h.reply(async command => command === "clear_search_history" ? cleared : settingsReply(command));
  await h.fire(h.node("import-data-button"), "click"); assert.equal(confirms, 1);
  assert.equal(h.calls.filter(call => call.command === "import_data").length, 0);
  await h.fire(h.node("clear-search-history-button"), "click");
  assert.equal(confirms, 1); assert.equal(h.calls.filter(call => call.command === "clear_search_history").length, 1);
  assert.equal(h.node("appearance-status").textContent, "搜索历史已清空。");
  await h.fire(h.doc.querySelector("#playback-notice button")!, "click"); await h.microtasks();
  assert.deepEqual(h.calls.find(call => call.command === "restore_search_history")?.args.items, cleared);
  assert.equal(h.node("appearance-status").textContent, "搜索历史已恢复。");
  h.reply(async command => command === "export_data" ? null : settingsReply(command));
  await h.fire(h.node("export-data-button"), "click"); assert.equal(h.node("appearance-status").textContent, "");
  assert.equal(h.node<HTMLButtonElement>("export-data-button").disabled, false);
});

test("backup import waits for the active clear and replaces the dropped clear once on cancel", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  h.window.confirm = () => true;
  let release!: () => void;
  const clearing = new Promise<void>(resolve => { release = resolve; });
  h.reply(async command => {
    if (command === "clear_playback_state") return clearing;
    if (command === "import_data") return null;
    return settingsReply(command);
  });
  h.core.savePlaybackState();
  h.core.savePlaybackState();
  const order = () => h.calls.filter(call => ["clear_playback_state", "import_data"].includes(call.command)).map(call => call.command);
  await h.fire(h.node("import-data-button"), "click");
  assert.deepEqual(order(), ["clear_playback_state"]);
  release();
  await h.microtasks();
  assert.deepEqual(order(), ["clear_playback_state", "import_data", "clear_playback_state"]);
  await h.fire(h.node("import-data-button"), "click");
  assert.deepEqual(order(), ["clear_playback_state", "import_data", "clear_playback_state", "import_data"]);
});

test("R02 待自动完成的备份导入不会补存旧队列或在关窗时覆盖它", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  h.window.confirm = () => true;
  h.store.actions.playbackQueue.replaceQueue([{ bvid: "BV1xx411c7mD", title: "旧队列", uploader: "作者", thumbnailUrl: "", durationSeconds: 60 }]);
  h.reply(async command => {
    if (command !== "import_data") return settingsReply(command);
    h.core.savePlaybackState();
    throw "已保留提交记录，稍后会自动完成：写入失败";
  });
  await h.fire(h.node("import-data-button"), "click");
  h.core.savePlaybackState();
  h.core.savePlaybackStateOnUnload();
  await h.microtasks();
  assert.equal(h.calls.some(call => /^(save|clear)_playback_state$/.test(call.command)), false);
  assert.match(h.node("appearance-status").textContent!, /重新打开应用/);
});

test("failed backup import saves only the latest queue when writes were held", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  h.window.confirm = () => true;
  let writtenDuringImport = false;
  h.reply(async command => {
    if (command !== "import_data") return settingsReply(command);
    h.core.savePlaybackState();
    h.store.actions.playbackQueue.replaceQueue([{ bvid: "BV1xx411c7mD", title: "新队列", uploader: "作者", thumbnailUrl: "", durationSeconds: 60 }]);
    h.core.savePlaybackState();
    writtenDuringImport = h.calls.some(call => /^(save|clear)_playback_state$/.test(call.command));
    throw new Error("导入失败");
  });
  await h.fire(h.node("import-data-button"), "click");
  assert.equal(writtenDuringImport, false);
  const writes = h.calls.filter(call => /^(save|clear)_playback_state$/.test(call.command));
  assert.deepEqual(writes.map(call => call.command), ["save_playback_state"]);
  assert.equal((writes[0].args.state as CommandContract.PlaybackState).queue[0].bvid, "BV1xx411c7mD");
});

test("cancelled backup import without missed writes leaves the queue file alone", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  h.window.confirm = () => true;
  h.reply(async command => command === "import_data" ? null : settingsReply(command));
  await h.fire(h.node("import-data-button"), "click");
  assert.equal(h.calls.filter(call => call.command === "import_data").length, 1);
  assert.equal(h.calls.some(call => /^(save|clear)_playback_state$/.test(call.command)), false);
});

test("controls real DOM import keeps the restored playback state from being overwritten on reload", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  let prompt = "", restored: string | null = null, duringImport = () => {};
  h.window.confirm = message => { prompt = String(message); return true; };
  h.reply(async command => {
    if (command !== "import_data") return settingsReply(command);
    duringImport();
    return restored;
  });
  const writes = () => h.calls.filter(call => /^(save|clear)_playback_state$/.test(call.command)).length;
  await h.fire(h.node("import-data-button"), "click");
  assert.match(prompt, /播放队列/);
  // 取消选择文件后恢复保存；空队列同样不能清掉导入的状态。
  h.core.savePlaybackState(); await h.microtasks();
  assert.equal(writes(), 1);
  restored = "导入了 1 个文件，跳过了 0 个不认识的条目。";
  duringImport = () => h.core.savePlaybackState();
  await h.fire(h.node("import-data-button"), "click");
  h.core.savePlaybackStateOnUnload(); await h.microtasks();
  h.core.playListItem("ranking", [{ bvid: "BV1xx411c7mD", title: "旧队列", uploader: "作者", thumbnailUrl: "", durationSeconds: 60 }], 0);
  await h.microtasks();
  assert.equal(h.store.getState().playbackQueue.queue.length, 1);
  h.core.savePlaybackStateOnUnload(); await h.microtasks();
  assert.equal(writes(), 1);
});

test("controls real DOM background and cache keep data URL and settings commands", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose); await h.open();
  await h.fire(h.node("choose-background-button"), "click");
  assert.equal(h.doc.documentElement.style.getPropertyValue("--app-background"), 'url("data:image/jpeg;base64,/9j/2Q==")');
  assert.equal(h.window.localStorage.getItem("bilibili-music.background-path"), "X:/test/背景.jpg");
  await selectValue(h, h.node<HTMLButtonElement>("audio-cache-capacity"), "1073741824");
  assert.equal(h.calls.filter(call => call.command === "set_audio_cache_settings").at(-1)?.args.maxBytes, 1073741824);
  assert.equal(h.node("audio-cache-usage").textContent, "1.0 MB · 2 首");
});

test("controls real DOM playlist toolbar dispatches unchanged library sessions", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  h.reply(async command => command === "list_playlists" ? [{ id: "one", name: "歌单", items: [] }] : settingsReply(command));
  await h.store.actions.library.loadLibrary();
  h.store.actions.library.choosePlaylist("one");
  for (const [id, kind] of [["create-playlist-button", "name"], ["rename-playlist-button", "name"], ["delete-playlist-button", "delete"], ["import-playlist-button", "favoriteImport"]]) {
    await h.fire(h.node(id), "click"); assert.equal(h.store.getState().library.session.kind, kind);
    h.raf();
    await h.fire(h.node("close-library-modal-button"), "click");
  }
});

test("deleting a saved API Key requires confirmation and returns from AI to discovery", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  let hasKey = true, approved = false, confirms = 0;
  h.window.confirm = () => { confirms++; return approved; };
  h.reply(async (cmd,args) => {
    if (cmd === "delete_ai_key") hasKey=false;
    if (cmd === "get_ai_config" || cmd === "delete_ai_key") return {...await settingsReply("get_ai_config") as object, hasKey};
    return settingsReply(cmd,args);
  });
  await h.home.refreshAiKeyState();
  await h.fire(h.doc.querySelector(".home-ai-open")!, "click");
  await h.open();
  await h.fire(h.node("delete-ai-key-button"), "click");
  assert.equal(h.calls.filter(c=>c.command==="delete_ai_key").length,0);
  approved = true;
  await h.fire(h.node("delete-ai-key-button"), "click");
  assert.equal(confirms,2);
  assert.equal(h.calls.filter(c=>c.command==="delete_ai_key").length,1);
  assert.equal(h.doc.querySelector(".home-feed-detail, .home-ai, #delete-ai-key-button"),null);
  assert.ok(h.doc.querySelector(".home-discovery"));
});

test("DsSelect keyboard opens, navigates, commits once, and releases its window listener", async t => {
  const h = await controlsSettingsFixture({ queueCounters: true });
  t.after(h.dispose);
  await h.open();
  const trigger = h.node<HTMLButtonElement>("shuffle-collection-limit");
  const key = "bilibili-music.shuffle-collection-limit";
  const storage = h.window.localStorage;
  const prototype = Object.getPrototypeOf(storage) as Storage;
  const originalSetItem = prototype.setItem;
  const writes: string[] = [];
  prototype.setItem = function(name, value) {
    if (name === key) writes.push(value);
    originalSetItem.call(this, name, value);
  };
  t.after(() => { prototype.setItem = originalSetItem; });
  for (const opening of ["Enter", " ", "ArrowDown", "ArrowUp"]) {
    const from = h.listeners.length;
    const list = await openSelect(h, trigger, opening);
    const wrapper = list.closest("[data-reka-popper-content-wrapper]");
    assert.equal(wrapper?.parentElement, h.doc.body);
    assert.equal(trigger.getAttribute("aria-controls"), list.id);
    const options = [...list.querySelectorAll<HTMLElement>("[role=option]")];
    assert.equal(h.doc.activeElement, options[0]);
    for (const [button, index] of [["ArrowDown", 1], ["ArrowUp", 0], ["End", 4], ["Home", 0]] as const) {
      await selectKey(h, h.doc.activeElement!, button);
      assert.equal(h.doc.activeElement, options[index], button);
    }
    const windowListeners = h.listeners.slice(from).filter(record => record.target === h.window && record.type === "keydown");
    assert.equal(windowListeners.length, 1);
    await selectKey(h, h.doc.activeElement!, "Escape");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(h.doc.activeElement, trigger);
    assert.equal(h.node("view-settings").hidden, false);
    assert.equal(h.window.localStorage.getItem(key), null);
    assert.ok(h.platform.some(entry => entry.target === h.window && entry.operation === "removeEventListener" &&
      (entry.detail as { callback: unknown }).callback === windowListeners[0].callback));
  }
  const list = await openSelect(h, trigger);
  await selectKey(h, h.doc.activeElement!, "End");
  assert.equal(h.doc.activeElement?.getAttribute("data-value"), "10");
  await selectKey(h, h.doc.activeElement!, "Enter");
  assert.equal(trigger.value, "10");
  assert.equal(h.window.localStorage.getItem(key), "10");
  assert.deepEqual(writes, ["10"]);
  assert.equal(h.doc.activeElement, trigger);
  const disabled = h.node<HTMLButtonElement>("sync-check-interval");
  await h.store.actions.settings.setSyncAutoSettings(false, 10);
  assert.equal(disabled.disabled, true);
  await selectKey(h, disabled, "Enter");
  assert.equal(disabled.getAttribute("aria-expanded"), "false");
  assert.equal(h.doc.body.querySelector(".ds-listbox[role=listbox]"), null);
  assert.equal(list.isConnected, false);
});
