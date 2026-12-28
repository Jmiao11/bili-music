import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, settingsReply } from "./controls-settings-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

async function setup(t: { after(callback: () => void): void }, installable = true) {
  const h = await controlsSettingsFixture({ desktop: true });
  t.after(h.dispose);
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: unknown): void }>();
  h.reply((command, args) => {
    if (command === "check_for_update") return Promise.resolve({ version: "1.2.0", installable });
    if (command === "download_update" || command === "install_update") return new Promise((resolve, reject) => pending.set(command, { resolve, reject }));
    return settingsReply(command, args);
  });
  await h.open();
  await h.fire(h.node("settings-tab-about"), "click");
  await h.fire(h.node("about-check-update-button"), "click");
  const click = async (id: string) => { await nextDomEventTurn(); await h.fire(h.node(id), "click"); await h.microtasks(); };
  const settle = async (command: string, result: unknown) => {
    const call = pending.get(command)!;
    if (result instanceof Error) call.reject(result.message); else call.resolve(result);
    await h.microtasks();
  };
  const text = () => h.node("update-dialog-text").textContent?.trim();
  const sent = () => h.calls.map(call => call.command).filter(command => /update/.test(command) && command !== "check_for_update");
  return { ...h, click, settle, text, sent };
}

test("安装版：进度、失败重试、收起后继续安装，安装失败可改去下载页", async t => {
  const h = await setup(t);
  await h.click("about-download-update-button");
  assert.deepEqual(h.sent(), [], "打开弹窗不下载");
  await h.click("update-download-button");
  assert.deepEqual(h.calls.findLast(call => call.command === "download_update")?.args, { version: "1.2.0" });
  h.window.desktopShell!.updateProgress(3145728, 6291456); await h.microtasks();
  assert.equal(h.text(), "3.0 / 6.0 MB");
  assert.equal(h.doc.querySelector(".update-progress")!.getAttribute("aria-valuenow"), "50");

  await h.settle("download_update", new Error("网络断开了"));
  assert.equal(h.text(), "网络断开了");
  await h.click("update-retry-button");
  await h.settle("download_update", true);
  assert.equal(h.calls.some(call => call.command === "install_update"), false, "下载完不会自己安装");

  await h.fire(h.node("update-install-button"), "keydown", { key: "Escape" });
  assert.equal(h.node("update-dialog"), null);
  await h.click("about-download-update-button");
  await h.click("update-install-button");
  await h.fire(h.node("update-dialog"), "keydown", { key: "Escape" });
  assert.ok(h.node("update-dialog"), "安装途中不能收起");
  await h.settle("install_update", new Error("安装包打不开"));
  assert.equal(h.text(), "安装包打不开");
  await h.click("update-page-button");
  assert.equal(h.node("update-dialog"), null);
  assert.deepEqual(h.sent(), ["download_update", "download_update", "install_update", "open_update_download"]);
});

test("取消下载后迟到的结果和进度不再生效", async t => {
  const h = await setup(t);
  await h.click("about-download-update-button");
  await h.click("update-download-button");
  await h.click("update-cancel-button");
  assert.deepEqual(h.sent(), ["download_update", "cancel_update_download"]);
  h.window.desktopShell!.updateProgress(1, 2);
  await h.settle("download_update", true);
  assert.equal(h.node("update-dialog"), null);
  await h.click("about-download-update-button");
  assert.ok(h.node("update-download-button"), "重新从下载开始");
});

test("免安装版照旧直接打开下载页", async t => {
  const h = await setup(t, false);
  await h.click("about-download-update-button");
  assert.deepEqual(h.sent(), ["open_update_download"]);
  assert.equal(h.node("update-dialog"), null);
});
