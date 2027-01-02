import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, selectValue, settingsReply, syncConfig } from "./controls-settings-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

type SettingsFixture = Awaited<ReturnType<typeof controlsSettingsFixture>>;

function rowByTitle(panel: HTMLElement, title: string): HTMLElement {
  const row = [...panel.querySelectorAll<HTMLElement>(".ds-setting-row")].find(item => item.querySelector(".ds-setting-row-title")?.textContent?.trim() === title);
  if (!row) throw new Error("Missing settings row: " + title);
  return row;
}

function rowDescription(row: HTMLElement): string {
  return row.querySelector(".ds-setting-row-desc")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function mockMobileViewport(h: SettingsFixture): void {
  Object.defineProperty(h.window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 760px)", media: query, onchange: null,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
      dispatchEvent: () => false,
    }),
  });
}

test("settings page opens as a view and restore closes focus and previous page", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  const opener = h.node<HTMLButtonElement>("open-settings-button");
  await h.fire(h.doc.querySelector<HTMLButtonElement>('.nav-item[data-view="favorites"]')!, "click");
  assert.equal(h.node("view-favorites").hidden, false);
  assert.equal(h.node("view-settings").hidden, true);

  await h.open();
  assert.equal(h.node("view-settings").hidden, false);
  assert.equal(h.node("view-settings").classList.contains("is-active"), true);
  assert.equal(opener.classList.contains("active"), true);
  assert.equal(opener.getAttribute("aria-current"), "page");
  assert.equal(h.node("view-favorites").hidden, true);

  const close = h.node<HTMLButtonElement>("close-settings-button");
  close.focus();
  await h.fire(close, "click");
  assert.equal(h.node("view-favorites").hidden, false);
  assert.equal(h.node("view-settings").hidden, true);
  assert.equal(opener.classList.contains("active"), false);
  assert.equal(h.doc.activeElement, opener);

  await h.open();
  close.focus();
  await nextDomEventTurn();
  await h.fire(h.window, "keydown", { key: "Escape" });
  assert.equal(h.node("view-favorites").hidden, false);
  assert.equal(h.node("view-settings").hidden, true);
  assert.equal(opener.classList.contains("active"), false);
  assert.equal(h.doc.activeElement, opener);

  await h.open();
  await h.fire(h.doc.querySelector<HTMLButtonElement>('.nav-item[data-view="search"]')!, "click");
  assert.equal(h.node("view-settings").hidden, true);
  assert.equal(h.node("view-search").hidden, false);
  assert.equal(h.store.getState().settings.session.panelOpen, false);
  assert.equal(h.store.getState().settings.session.currentView, "search");
});

test("settings category tablist exposes seven categories and keyboard navigation", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  await h.open();
  const nav = h.doc.querySelector<HTMLElement>('.settings-nav[role="tablist"]');
  assert.ok(nav, "Settings nav tablist exists");
  const tabs = [...nav.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const categories = ["appearance", "playback", "ai", "shortcuts", "sync", "data", "about"];
  assert.deepEqual(tabs.map(tab => tab.dataset.settingsCategory), categories);
  assert.deepEqual(tabs.map(tab => tab.id), categories.map(category => "settings-tab-" + category));
  assert.deepEqual(tabs.map(tab => tab.getAttribute("aria-controls")), categories.map(category => "settings-panel-" + category));
  for (const category of categories) assert.ok(h.node("settings-panel-" + category), "Missing panel " + category);

  const assertSelected = (category: string) => {
    for (const value of categories) {
      const tab = tabs.find(item => item.dataset.settingsCategory === value);
      if (!tab) throw new Error("Missing tab " + value);
      assert.equal(tab.getAttribute("aria-selected"), value === category ? "true" : "false", value);
      assert.equal(tab.getAttribute("tabindex"), value === category ? "0" : "-1", value);
      assert.equal(h.node("settings-panel-" + value).hidden, value !== category, value);
      assert.equal(tab.classList.contains("is-active"), value === category, value);
    }
    assert.equal(h.store.getState().settings.session.activeCategory, category);
  };
  assertSelected("appearance");

  const press = async (from: string, key: string, expected: string) => {
    await nextDomEventTurn();
    const tab = h.node<HTMLButtonElement>("settings-tab-" + from);
    tab.focus();
    await h.fire(tab, "keydown", { key });
    assert.equal(h.doc.activeElement, h.node("settings-tab-" + expected), key);
    assertSelected(expected);
  };
  await press("appearance", "ArrowDown", "playback");
  await press("playback", "ArrowUp", "appearance");
  await press("appearance", "End", "about");
  await press("about", "Home", "appearance");
});

test("appearance theme previews and conditional settings rows follow state", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  let cacheEnabled = false, syncAuto = false;
  const syncView = (autoSync: boolean, checkIntervalMinutes: number) => ({
    ...syncConfig, configured: true, url: "https://webdav.example.test", username: "user",
    hasPassword: true, autoSync, checkIntervalMinutes, status: "synced" as const,
  });
  h.reply(async (command, args) => {
    if (command === "get_audio_cache_settings") return { enabled: cacheEnabled, maxBytes: 1073741824 };
    if (command === "set_audio_cache_settings") {
      cacheEnabled = args.enabled === true;
      return { enabled: cacheEnabled, maxBytes: Number(args.maxBytes) };
    }
    if (command === "get_audio_cache_usage") return { bytes: 0, items: 0 };
    if (command === "get_sync_config" || command === "get_sync_status") return syncView(syncAuto, 10);
    if (command === "set_sync_auto_settings") {
      syncAuto = args.autoSync === true;
      return syncView(syncAuto, args.checkIntervalMinutes as CommandContract.SyncCheckInterval);
    }
    return settingsReply(command, args);
  });
  await h.open();

  const appearancePanel = h.node("settings-panel-appearance");
  const cards = [...appearancePanel.querySelectorAll<HTMLButtonElement>(".theme-card[data-theme-option]")];
  assert.deepEqual(cards.map(card => card.dataset.themeOption), ["light", "dynamic", "dark", "image"]);
  for (const card of cards) assert.ok(card.querySelector(".theme-preview"), "Theme preview missing: " + card.dataset.themeOption);
  const card = (theme: string): HTMLButtonElement => {
    const found = appearancePanel.querySelector<HTMLButtonElement>(`.theme-card[data-theme-option="${theme}"]`);
    if (!found) throw new Error("Missing theme card: " + theme);
    return found;
  };
  assert.equal(card("dark").getAttribute("aria-pressed"), "true");
  assert.equal(card("dark").classList.contains("is-selected"), true);

  await nextDomEventTurn();
  // 方向键按卡片的排列循环：背景图往右回到浅色，动态往右是深色。
  card("image").focus();
  await h.fire(card("image"), "keydown", { key: "ArrowRight" });
  assert.equal(h.doc.activeElement, card("light"));
  assert.equal(h.store.getState().settings.theme, "light");
  assert.equal(card("light").getAttribute("aria-pressed"), "true");
  assert.equal(card("dark").getAttribute("aria-pressed"), "false");
  await nextDomEventTurn();
  card("dynamic").focus();
  await h.fire(card("dynamic"), "keydown", { key: "ArrowRight" });
  assert.equal(h.doc.activeElement, card("dark"));
  assert.equal(h.store.getState().settings.theme, "dark");

  const imageSettings = h.node("image-settings");
  const imageGroup = imageSettings.closest<HTMLElement>("section.settings-group");
  assert.ok(imageGroup, "Image settings group exists");
  assert.equal(imageGroup.hidden, true);
  h.store.actions.settings.setTheme("dynamic", false);
  await h.microtasks();
  assert.equal(imageGroup.hidden, true);
  await h.fire(card("image"), "click");
  await h.microtasks();
  assert.equal(h.store.getState().settings.theme, "image");
  assert.equal(imageGroup.hidden, false);

  await h.fire(h.node("settings-tab-playback"), "click");
  await nextDomEventTurn();
  assert.equal(h.node("settings-panel-playback").hidden, false);
  assert.equal(h.store.getState().settings.audioCacheSettings?.enabled, false);
  const capacityRow = h.node("audio-cache-capacity").closest<HTMLElement>(".ds-setting-row");
  const usageRow = h.node("audio-cache-usage").closest<HTMLElement>(".ds-setting-row");
  assert.ok(capacityRow, "Cache capacity row exists");
  assert.ok(usageRow, "Cache usage row exists");
  assert.equal(capacityRow.hidden, true);
  assert.equal(usageRow.hidden, true);
  const cacheSwitch = h.node<HTMLInputElement>("audio-cache-enabled");
  assert.equal(cacheSwitch.disabled, false);
  await nextDomEventTurn();
  cacheSwitch.checked = true;
  await h.fire(cacheSwitch, "change");
  await h.microtasks();
  assert.equal(h.store.getState().settings.audioCacheSettings?.enabled, true);
  assert.equal(capacityRow.hidden, false);
  assert.equal(usageRow.hidden, false);
  assert.deepEqual(h.calls.findLast(call => call.command === "set_audio_cache_settings")?.args, { enabled: true, maxBytes: 1073741824 });

  await h.fire(h.node("settings-tab-sync"), "click");
  await nextDomEventTurn();
  assert.equal(h.node("settings-panel-sync").hidden, false);
  assert.equal(h.store.getState().settings.sync.request, "idle");
  assert.equal(h.store.getState().settings.sync.autoSync, false);
  const intervalRow = h.node("sync-check-interval").closest<HTMLElement>(".ds-setting-row");
  assert.ok(intervalRow, "Sync interval row exists");
  assert.equal(intervalRow.hidden, true);
  const syncSwitch = h.node<HTMLInputElement>("sync-auto-enabled");
  assert.equal(syncSwitch.disabled, false);
  assert.equal(syncSwitch.checked, false);
  await nextDomEventTurn();
  syncSwitch.checked = true;
  await h.fire(syncSwitch, "change");
  await h.microtasks();
  assert.equal(h.store.getState().settings.sync.autoSync, true);
  assert.equal(intervalRow.hidden, false);
  assert.deepEqual(h.calls.findLast(call => call.command === "set_sync_auto_settings")?.args, { autoSync: true, checkIntervalMinutes: 10 });
});

test("home setup opens settings directly on the AI category", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  h.reply(async (command, args) => command === "get_ai_config"
    ? { apiFormat: "openai-chat-completions", baseUrl: "", model: "", hasKey: false, keyHint: null }
    : settingsReply(command, args));
  await h.home.refreshAiKeyState();
  await h.home.loadHomeRanking();
  assert.equal(h.node("home-setup-hint").hidden, false);
  await h.fire(h.node("home-setup-settings"), "click");
  assert.equal(h.node("view-settings").hidden, false);
  assert.equal(h.store.getState().settings.session.activeCategory, "ai");
  assert.equal(h.store.getState().settings.session.mobileDetailOpen, true);
  assert.equal(h.node("settings-tab-ai").getAttribute("aria-selected"), "true");
  assert.equal(h.node("settings-panel-ai").hidden, false);
  assert.equal(h.node("settings-panel-appearance").hidden, true);
});

test("mobile settings navigation uses a detail pane and Escape closes modals first", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  mockMobileViewport(h);
  await h.fire(h.doc.querySelector<HTMLButtonElement>('.nav-item[data-view="favorites"]')!, "click");
  await h.open();
  const page = h.doc.querySelector<HTMLElement>(".settings-page");
  assert.ok(page, "Settings page root exists");
  assert.equal(h.node("view-settings").hidden, false);
  assert.equal(page.classList.contains("is-mobile-detail"), false);

  await h.fire(h.node("settings-tab-shortcuts"), "click");
  assert.equal(h.store.getState().settings.session.mobileDetailOpen, true);
  assert.equal(page.classList.contains("is-mobile-detail"), true);
  assert.equal(h.node("settings-panel-shortcuts").hidden, false);
  assert.equal(h.node("view-settings").hidden, false);

  await nextDomEventTurn();
  await h.fire(h.window, "keydown", { key: "Escape" });
  assert.equal(h.store.getState().settings.session.mobileDetailOpen, false);
  assert.equal(page.classList.contains("is-mobile-detail"), false);
  assert.equal(h.node("view-settings").hidden, false);
  assert.equal(h.store.getState().settings.session.panelOpen, true);

  await nextDomEventTurn();
  await h.fire(h.window, "keydown", { key: "Escape" });
  assert.equal(h.node("view-settings").hidden, true);
  assert.equal(h.node("view-favorites").hidden, false);
  assert.equal(h.store.getState().settings.session.panelOpen, false);

  await h.open();
  assert.equal(page.classList.contains("is-mobile-detail"), false);
  await h.fire(h.node("settings-tab-shortcuts"), "click");
  assert.equal(page.classList.contains("is-mobile-detail"), true);
  await h.fire(h.node("settings-mobile-back"), "click");
  assert.equal(h.store.getState().settings.session.mobileDetailOpen, false);
  assert.equal(page.classList.contains("is-mobile-detail"), false);
  assert.equal(h.node("view-settings").hidden, false);

  await h.fire(h.node("settings-tab-playback"), "click");
  assert.equal(page.classList.contains("is-mobile-detail"), true);
  assert.equal(h.store.getState().settings.session.mobileDetailOpen, true);
  h.store.actions.playbackSettings.setLoudnessMode("off");
  await h.microtasks();
  await selectValue(h, h.node<HTMLButtonElement>("loudness-mode-select"), "standard");
  await h.microtasks();
  h.raf();
  await h.microtasks();
  assert.equal(h.store.getState().library.session.open, true);
  assert.equal(h.node("library-modal-title").textContent, "响度平衡");
  assert.equal(h.node("library-modal").classList.contains("is-open"), true);

  await nextDomEventTurn();
  await h.fire(h.window, "keydown", { key: "Escape" });
  await h.microtasks();
  assert.equal(h.store.getState().library.session.open, false);
  assert.equal(h.node("library-modal").classList.contains("is-open"), false);
  assert.equal(h.store.getState().settings.session.panelOpen, true);
  assert.equal(h.node("view-settings").hidden, false);
  assert.equal(h.store.getState().settings.session.mobileDetailOpen, true);
});

test("about page shows version manual update checks license and notices", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  let updateMode: "none" | "version" | "error" = "none";
  h.reply(async (command, args) => {
    if (command === "check_for_update") {
      if (updateMode === "error") throw new Error("update check failed");
      return updateMode === "version" ? { version: "1.2.0" } : null;
    }
    return settingsReply(command, args);
  });
  await h.open();
  await h.fire(h.node("settings-tab-about"), "click");
  await nextDomEventTurn();
  const panel = h.node("settings-panel-about");
  assert.equal(panel.hidden, false);
  assert.equal(h.node("about-app-version").textContent?.trim(), "v2.2.0");

  const updateRow = rowByTitle(panel, "检查更新");
  assert.equal(rowDescription(updateRow), "当前版本 v2.2.0");
  const checkButton = h.node<HTMLButtonElement>("about-check-update-button");
  const checks = () => h.calls.filter(call => call.command === "check_for_update").length;
  await h.fire(checkButton, "click");
  assert.equal(checks(), 1);
  assert.equal(rowDescription(updateRow), "当前已是最新版本");
  assert.equal(h.node("about-download-update-button"), null);

  updateMode = "version";
  await nextDomEventTurn();
  await h.fire(checkButton, "click");
  assert.equal(checks(), 2);
  assert.equal(rowDescription(updateRow), "发现新版本 v1.2.0");
  const download = h.node<HTMLButtonElement>("about-download-update-button");
  await h.fire(download, "click");
  assert.equal(h.calls.filter(call => call.command === "open_update_download").length, 1);

  updateMode = "none";
  await nextDomEventTurn();
  await h.fire(checkButton, "click");
  assert.equal(checks(), 3);
  assert.equal(rowDescription(updateRow), "当前已是最新版本");
  assert.equal(h.node("about-download-update-button"), null);

  updateMode = "error";
  await nextDomEventTurn();
  await h.fire(checkButton, "click");
  assert.equal(checks(), 4);
  assert.equal(rowDescription(updateRow), "检查更新失败。可以换个网络，或打开代理后重试。");

  const licenseRow = rowByTitle(panel, "开源许可");
  assert.equal(rowDescription(licenseRow), "MIT License · Copyright (c) 2026 Jmiao11");
  const licenseButton = licenseRow.querySelector<HTMLButtonElement>("button");
  assert.ok(licenseButton, "License toggle exists");
  assert.equal(licenseButton.textContent?.trim(), "查看协议");
  assert.equal(licenseButton.getAttribute("aria-expanded"), "false");
  assert.equal(licenseRow.querySelector(".settings-license-text"), null);
  await h.fire(licenseButton, "click");
  const licenseText = licenseRow.querySelector<HTMLElement>("pre.settings-license-text");
  assert.ok(licenseText, "License text is shown");
  assert.match(licenseText.textContent ?? "", /MIT License/);
  assert.match(licenseText.textContent ?? "", /Viewer\.js[\s\S]*Copyright 2015-present Chen Fengyuan/);
  assert.match(licenseText.textContent ?? "", /Copyright \(c\) 2026 Jmiao11/);
  assert.equal(licenseButton.textContent?.trim(), "收起协议");
  assert.equal(licenseButton.getAttribute("aria-expanded"), "true");
  await h.fire(licenseButton, "click");
  assert.equal(licenseRow.querySelector(".settings-license-text"), null);
  assert.equal(licenseButton.textContent?.trim(), "查看协议");
  assert.equal(licenseButton.getAttribute("aria-expanded"), "false");

  const notices = panel.querySelector<HTMLUListElement>("ul.settings-notices-list");
  assert.ok(notices, "Third-party notices list exists");
  const names = [...notices.querySelectorAll(".settings-notice-name")].map(item => item.textContent?.trim() ?? "");
  for (const name of ["Vue 3", "Reka UI", "Tauri v2"]) assert.ok(names.includes(name), "Missing notice: " + name);
  const items = [...notices.querySelectorAll(".settings-notice-item")];
  assert.equal(items.length, names.length);
  for (const item of items) {
    assert.ok(item.querySelector(".settings-notice-name")?.textContent?.trim());
    assert.ok(item.querySelector(".settings-notice-usage")?.textContent?.trim());
    assert.ok(item.querySelector(".settings-notice-license")?.textContent?.trim());
  }
});

test("appearance ranges retain their values and fill after another slider updates", async t => {
  const h = await controlsSettingsFixture();
  t.after(h.dispose);
  await h.open();
  await h.input("glass-blur-slider", "20");
  await h.input("background-dim-slider", "19");
  for (const [name, value, text, percent] of [["glass-blur", "20", "20px", "25%"], ["background-dim", "19", "19%", "20%"]]) {
    const slider = h.node<HTMLInputElement>(name + "-slider");
    assert.equal(slider.value, value);
    assert.equal(slider.closest("label")!.style.getPropertyValue("--p"), percent);
    assert.equal(h.node(name + "-value").textContent, text);
  }
});
