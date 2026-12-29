import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, openSelect, selectKey, selectValue } from "./controls-settings-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import { track } from "./tracks-fixture.ts";

const KEY = "bilibili-music.close-action";

test("第一次关闭先问，选择会记住并立即执行，设置里能改回询问", async t => {
  const h = await controlsSettingsFixture({ desktop: true });
  t.after(h.dispose);
  const shell = h.window.desktopShell!;
  const sent = () => h.calls.map(call => call.command).filter(command => /^(close_request_seen|hide_to_tray|request_exit)$/.test(command));

  shell.closeRequested(); await h.microtasks();
  assert.deepEqual(h.calls.findLast(call => call.command === "close_request_seen")?.args, { ask: true });
  assert.equal(h.doc.activeElement, h.node("close-to-tray-button"));

  // 先不关：什么都不做，也不记住。
  await nextDomEventTurn();
  await h.fire(h.node("close-to-tray-button"), "keydown", { key: "Escape" });
  assert.equal(h.node("close-dialog"), null);
  assert.equal(h.window.localStorage.getItem(KEY), null);
  assert.deepEqual(sent(), ["close_request_seen"]);

  shell.closeRequested(); await h.microtasks(); await nextDomEventTurn();
  await h.fire(h.node("close-to-tray-button"), "click");
  assert.equal(h.node("close-dialog"), null);
  assert.equal(h.window.localStorage.getItem(KEY), "tray");
  assert.deepEqual(sent().slice(-1), ["hide_to_tray"]);

  shell.closeRequested(); await h.microtasks();
  assert.equal(h.node("close-dialog"), null);
  assert.deepEqual(h.calls.findLast(call => call.command === "close_request_seen")?.args, { ask: false });
  assert.deepEqual(sent().slice(-2), ["close_request_seen", "hide_to_tray"]);

  await h.open();
  await selectValue(h, h.node<HTMLButtonElement>("close-action-select"), "exit");
  assert.equal(h.window.localStorage.getItem(KEY), "exit");
  shell.closeRequested(); await h.microtasks();
  assert.deepEqual(sent().slice(-2), ["close_request_seen", "request_exit"]);

  await selectValue(h, h.node<HTMLButtonElement>("close-action-select"), "ask");
  shell.closeRequested(); await h.microtasks();
  assert.ok(h.node("close-dialog"));
});

test("退出前等队列写完再放行，写入失败也不会卡住退出", async t => {
  const h = await controlsSettingsFixture({ desktop: true });
  t.after(h.dispose);
  let finish = () => {}, fail = false;
  h.reply(command => command !== "save_playback_state" ? Promise.resolve(null)
    : fail ? Promise.reject(new Error("disk full")) : new Promise(resolve => { finish = () => resolve(null); }));
  h.store.actions.playbackQueue.replaceQueue([track(1)]);
  h.store.actions.playbackQueue.selectIndex(0, false, null);
  const ready = () => h.calls.filter(call => call.command === "exit_ready").length;

  h.window.desktopShell!.prepareExit(41); await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "save_playback_state").length, 1);
  assert.equal(ready(), 0);
  finish(); await h.microtasks();
  assert.equal(ready(), 1);

  fail = true;
  h.store.actions.playbackQueue.replaceQueue([track(2)]);
  h.store.actions.playbackQueue.selectIndex(0, false, null);
  h.window.desktopShell!.prepareExit(42); await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "save_playback_state").length, 2);
  assert.equal(ready(), 2);
  assert.deepEqual(h.calls.filter(call => call.command === "exit_ready").map(call => call.args),
    [{ id: 41, saved: true }, { id: 42, saved: false }]);
});

test("macOS 默认后台播放，兼容旧选项，应用菜单能打开设置并改成退出", async t => {
  const h = await controlsSettingsFixture({ desktop: "macos" });
  t.after(h.dispose);
  const shell = h.window.desktopShell!;
  const sent = () => h.calls.filter(call => /^(close_request_seen|hide_to_tray|request_exit)$/.test(call.command));
  assert.equal(h.store.getState().settings.closeAction, "tray");
  assert.equal(h.window.localStorage.getItem(KEY), null);
  for (const saved of ["ask", "tray"]) {
    h.window.localStorage.setItem(KEY, saved);
    h.store.actions.settings.restoreCloseAction("tray");
    shell.closeRequested(); await h.microtasks();
    assert.equal(h.node("close-dialog"), null);
    assert.deepEqual(sent().slice(-2).map(call => call.command), ["close_request_seen", "hide_to_tray"]);
    assert.deepEqual(sent().at(-2)?.args, { ask: false });
    assert.equal(h.window.localStorage.getItem(KEY), saved);
  }
  shell.openSettings(); h.raf(); await h.microtasks();
  const trigger = h.node<HTMLButtonElement>("close-action-select");
  assert.match(trigger.textContent!, /继续在后台播放/);
  assert.doesNotMatch(h.node("view-settings").textContent!, /托盘/);
  const list = await openSelect(h, trigger);
  assert.deepEqual([...list.querySelectorAll("[role=option]")].map(item => item.textContent?.trim()), ["继续在后台播放", "退出 Bili Music"]);
  await selectKey(h, list, "Escape");
  await selectValue(h, trigger, "exit");
  assert.equal(h.window.localStorage.getItem(KEY), "exit");
  shell.closeRequested(); await h.microtasks();
  assert.deepEqual(sent().slice(-2).map(call => call.command), ["close_request_seen", "request_exit"]);
  shell.openSettings("shortcuts");
  assert.equal(h.store.getState().settings.session.activeCategory, "shortcuts");
});
