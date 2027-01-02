import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { nextDomEventTurn } from "./event-turn.ts";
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
  await selectValue(h, h.node<HTMLButtonElement>("loudness-mode-select"), "light"); assert.equal(h.store.getState().playbackSettings.loudnessMode, "light");
  assert.equal(h.window.localStorage.getItem("bilibili-music.loudness-normalization"), "light");
});

test("图片滑块每帧预览最新值，松手、暂停、切后台、退出和关闭设置都保存最后一步", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose); await h.open();
  await h.fire(h.doc.querySelector('[data-theme-option="image"]')!, "click");
  const slider = h.node("glass-blur-slider"), key = "bilibili-music.glass-blur";
  const input = async (value: number) => { await nextDomEventTurn(); await h.input(slider.id, String(value)); };
  const commits: number[] = [];
  let previous = h.store.getState().settings.view.sliders;
  h.store.subscribe(state => {
    if (state.settings.view.sliders !== previous) commits.push(state.settings.glassBlur);
    previous = state.settings.view.sliders;
  });
  await input(11); await input(12); await input(13);
  assert.equal(h.node("glass-blur-value").textContent, "40px");
  h.raf(); await h.microtasks();
  assert.equal(h.node("glass-blur-value").textContent, "13px");
  assert.equal(h.window.localStorage.getItem(key), null);
  await input(14); await h.fire(slider, "change");
  assert.deepEqual(commits, [14]);
  assert.equal(h.window.localStorage.getItem(key), "14");
  await input(15); await h.advance(200);
  assert.equal(h.window.localStorage.getItem(key), "15");
  await input(16); await h.fire(h.doc, "visibilitychange");
  assert.equal(h.window.localStorage.getItem(key), "16");
  await input(17); await h.fire(h.window, "beforeunload");
  assert.equal(h.window.localStorage.getItem(key), "17");
  await input(18); await h.fire(h.node("close-settings-button"), "click");
  assert.equal(h.window.localStorage.getItem(key), "18");
  h.raf(); await h.microtasks();
  assert.deepEqual(commits, [14, 15, 16, 17, 18]);
});

test("浅色图片恢复默认后，根节点样式、属性和区域前景与第一次进入图片主题相同", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose); await h.open();
  const root = h.doc.documentElement;
  Object.defineProperty(Object.getPrototypeOf(h.doc.createElement("img")), "decode", { value: async () => {} });
  Object.defineProperty(Object.getPrototypeOf(h.doc.createElement("canvas")), "getContext", { value: () => ({
    fillRect() {}, drawImage() {},
    getImageData(_x: number, _y: number, width: number, height: number) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
    },
  }) });
  await h.fire(h.doc.querySelector('[data-theme-option="image"]')!, "click");
  h.raf(); h.raf(); await h.microtasks();
  const snapshot = () => ({
    style: Object.fromEntries(Array.from(root.style, key => [key, root.style.getPropertyValue(key)])),
    dataset: { ...root.dataset },
    regions: [...h.doc.querySelectorAll("[data-image-region-scheme]")].map(node => node.id),
  });
  const initial = snapshot();
  await h.fire(h.node("choose-background-button"), "click");
  assert.equal(root.dataset.imageScheme, "light");
  assert.match(h.store.getState().settings.background!.dataUrl, /^blob:/);
  await h.fire(h.node("reset-background-button"), "click");
  assert.deepEqual(snapshot(), initial);
});

test("设置提示按结果计时，后来的失败保留到下次操作，重启提示保留", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose); await h.open();
  const status = () => h.node("appearance-status").textContent;
  const settings = h.store.actions.settings;
  settings.setNotice("完成", "success");
  await h.advance(3999); assert.equal(status(), "完成");
  await h.advance(1); assert.equal(status(), "");
  settings.setNotice("导出路径", "success", true);
  await h.advance(7999); assert.equal(status(), "导出路径");
  await h.advance(1); assert.equal(status(), "");
  settings.setNotice("处理中", "progress");
  await h.advance(10000); assert.equal(status(), "处理中");
  settings.setNotice("完成", "success");
  settings.setNotice("失败");
  await h.advance(10000); assert.equal(status(), "失败");
  await h.fire(h.node("settings-tab-data"), "click"); assert.equal(status(), "");
  settings.setNotice("失败");
  await h.fire(h.node("settings-tab-data"), "click"); assert.equal(status(), "");
  settings.setNotice("请重新打开应用", "restart");
  await h.fire(h.node("settings-tab-appearance"), "click");
  await h.advance(10000); assert.equal(status(), "请重新打开应用");
});

test("AI 服务商仅显示支持的规范，切换规范时同步地址和请求预览", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  h.reply(async command => command === "get_ai_config" ? { apiFormat: "openai-chat-completions", baseUrl: "", model: "", hasKey: false, keyHint: null } : settingsReply(command));
  await h.open();
  await h.fire(h.node("settings-tab-ai"), "click");
  const provider = h.node<HTMLButtonElement>("ai-provider-select"), format = h.node<HTMLButtonElement>("ai-api-format-select");
  const url = h.node<HTMLInputElement>("ai-base-url-input"), model = h.node<HTMLInputElement>("ai-model-input");
  assert.equal(h.node("ai-endpoint"), null);
  assert.equal(h.node<HTMLInputElement>("ai-api-key-input").placeholder, "粘贴服务商提供的 API Key");
  assert.equal(model.value, "");
  model.value = "custom-model";
  const chat = "openai-chat-completions", responses = "openai-responses", messages = "anthropic-messages";
  for (const [name, cases] of [
    ["openai", [[chat, "api.openai.com/v1/chat/completions"], [responses, "api.openai.com/v1/responses"]]],
    ["deepseek", [[chat, "api.deepseek.com/chat/completions"], [responses, "api.deepseek.com/responses"], [messages, "api.deepseek.com/anthropic/v1/messages"]]],
    ["zhipu", [[chat, "open.bigmodel.cn/api/paas/v4/chat/completions"], [responses, "open.bigmodel.cn/api/v1/responses"], [messages, "open.bigmodel.cn/api/anthropic/v1/messages"]]],
    ["bailian", [[chat, "dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"], [responses, "dashscope.aliyuncs.com/compatible-mode/v1/responses"], [messages, "dashscope.aliyuncs.com/apps/anthropic/v1/messages"]]],
    ["anthropic", [[messages, "api.anthropic.com/v1/messages"]]],
  ] as const) {
    await selectValue(h, provider, name);
    assert.equal(format.value, cases[0][0]);
    const list = await openSelect(h, format);
    assert.deepEqual([...list.querySelectorAll<HTMLElement>("[role=option]")].map(option => option.dataset.value), cases.map(entry => entry[0]));
    await selectKey(h, list, "Escape");
    for (const [value, expected] of cases) {
      if (format.value !== value) await selectValue(h, format, value);
      assert.equal(provider.value, name);
      assert.equal(url.value, "https://" + expected.replace(/\/(chat\/completions|responses|messages)$/, ""));
      assert.equal(h.node("ai-endpoint").textContent, "实际请求：https://" + expected);
      assert.equal(model.value, "custom-model");
    }
  }
  await selectValue(h, provider, "other");
  assert.equal(url.value, "");
  assert.equal(h.node("ai-endpoint"), null);
  await nextDomEventTurn();
  await h.input("ai-base-url-input", "local.test:456/path///");
  await selectValue(h, format, responses);
  assert.equal(url.value, "local.test:456/path///");
  assert.equal(h.node("ai-endpoint").textContent, "实际请求：https://local.test:456/path/responses");
});

test("AI 打开旧地址原样保留，手改后换规范不覆盖，换域名必须重新填 Key", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  const baseUrl = "open.bigmodel.cn/api/paas/v4/";
  h.reply(async command => command === "get_ai_config" ? { apiFormat: "openai-chat-completions", baseUrl, model: "custom", hasKey: true, keyHint: "••••1234" } : settingsReply(command));
  await h.open();
  const provider = h.node<HTMLButtonElement>("ai-provider-select"), url = h.node<HTMLInputElement>("ai-base-url-input");
  assert.equal(provider.value, "zhipu");
  assert.equal(url.value, baseUrl);
  assert.equal(h.node<HTMLInputElement>("ai-api-key-input").placeholder, "留空则不修改");
  await nextDomEventTurn();
  await h.input("ai-base-url-input", "http://custom.test/v3/");
  assert.equal(provider.value, "other");
  await selectValue(h, h.node<HTMLButtonElement>("ai-api-format-select"), "openai-responses");
  assert.equal(url.value, "http://custom.test/v3/");
  assert.equal(h.node("ai-endpoint").textContent, "实际请求：http://custom.test/v3/responses");
  for (const button of ["test-ai-connection-button", "save-ai-config-button"]) {
    await h.fire(h.node(button), "click");
    assert.match(h.node("ai-config-status").textContent!, /重新填写 API Key/);
  }
  assert.equal(h.calls.filter(call => ["test_ai_connection", "set_ai_config"].includes(call.command)).length, 0);
  await nextDomEventTurn();
  await h.input("ai-base-url-input", "https://OPEN.bigmodel.cn/other");
  await h.fire(h.node("test-ai-connection-button"), "click");
  assert.equal(h.calls.filter(call => call.command === "test_ai_connection").length, 1);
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

test("controls real DOM background uses a Blob URL and keeps cache and settings commands", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose); await h.open();
  Object.defineProperty(Object.getPrototypeOf(h.doc.createElement("img")), "decode", { value: async () => {} });
  Object.defineProperty(Object.getPrototypeOf(h.doc.createElement("canvas")), "getContext", { value: () => null });
  await h.fire(h.node("choose-background-button"), "click");
  assert.match(h.doc.documentElement.style.getPropertyValue("--app-background"), /^url\("blob:/);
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
  let hasKey = true, nativeConfirms = 0;
  h.window.confirm = () => { nativeConfirms++; return false; };
  h.reply(async (cmd,args) => {
    if (cmd === "delete_ai_key") hasKey=false;
    if (cmd === "get_ai_config" || cmd === "delete_ai_key") return {...await settingsReply("get_ai_config") as object, hasKey};
    return settingsReply(cmd,args);
  });
  await h.home.refreshAiKeyState();
  await h.fire(h.doc.querySelector(".home-ai-open")!, "click");
  await h.open();
  await h.fire(h.node("delete-ai-key-button"), "click");
  assert.equal(h.node("library-modal-title").textContent, "删除 API Key");
  await h.fire(h.doc.querySelector("#library-modal-body .library-modal-actions button")!, "click");
  assert.equal(h.calls.filter(c=>c.command==="delete_ai_key").length,0);
  await h.fire(h.node("delete-ai-key-button"), "click");
  assert.equal(h.node("library-modal-title").textContent, "删除 API Key");
  await h.fire(h.doc.querySelector("#library-modal-body [data-library-primary]")!, "click");
  assert.equal(nativeConfirms, 0);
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
