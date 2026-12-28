import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, selectValue } from "./controls-settings-fixture.ts";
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

  h.window.desktopShell!.prepareExit(); await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "save_playback_state").length, 1);
  assert.equal(ready(), 0);
  finish(); await h.microtasks();
  assert.equal(ready(), 1);

  fail = true;
  h.window.desktopShell!.prepareExit(); await h.microtasks();
  assert.equal(ready(), 2);
});
