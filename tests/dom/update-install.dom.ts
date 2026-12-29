import assert from "node:assert/strict";
import { test } from "node:test";
import { controlsSettingsFixture, settingsReply } from "./controls-settings-fixture.ts";
import { track } from "./tracks-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

async function setup(t: { after(callback: () => void): void }, installable = true, save?: () => Promise<unknown>) {
  const h = await controlsSettingsFixture({ desktop: true });
  t.after(h.dispose);
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: unknown): void }>();
  h.reply((command, args) => {
    if (command === "check_for_update") return Promise.resolve({ version: "1.2.0", status: "ready", size: 6291456, installable, blocked: null });
    if (command === "save_playback_state" && save) return save();
    if (command === "download_update" || command === "install_update") return new Promise((resolve, reject) => pending.set(command, { resolve, reject }));
    return settingsReply(command, args);
  });
  if (save) { h.core.playListItem("search", [track(1)], 0); await h.microtasks(); }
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
  const downloadId = () => Number(h.calls.findLast(call => call.command === "download_update")!.args.id);
  return { ...h, click, settle, text, sent, downloadId };
}

test("安装版：进度、失败重试、收起后继续安装，安装失败可改去下载页", async t => {
  const h = await setup(t);
  await h.click("about-download-update-button");
  assert.deepEqual(h.sent(), [], "打开弹窗不下载");
  assert.equal(h.node("update-network-hint").textContent, "安装包从 GitHub 下载。如果下载慢或失败，可以换个网络，或打开代理后重试。");
  assert.match(h.node("update-dialog").innerHTML, /update-dialog-text update-network-hint/);
  await h.click("update-download-button");
  const id = h.downloadId();
  assert.ok(Number.isSafeInteger(id) && id > 0);
  assert.deepEqual(h.calls.findLast(call => call.command === "download_update")?.args, { version: "1.2.0", id });
  h.window.desktopShell!.updateProgress(id, 3145728, 6291456); await h.microtasks();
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
  const id = h.downloadId();
  assert.deepEqual(h.calls.findLast(call => call.command === "cancel_update_download")?.args, { id });
  h.window.desktopShell!.updateProgress(id, 1, 2);
  await h.settle("download_update", true);
  assert.equal(h.node("update-dialog"), null);
  await h.click("about-download-update-button");
  assert.ok(h.node("update-download-button"), "重新从下载开始");
  await h.click("update-download-button");
  const next = h.downloadId();
  assert.ok(next > id);
  h.window.desktopShell!.updateProgress(next, 5, 100);
  h.window.desktopShell!.updateProgress(id, 90, 100);
  await h.microtasks();
  assert.equal(h.doc.querySelector(".update-progress")!.getAttribute("aria-valuenow"), "5");
  await h.settle("download_update", true);
});

test("免安装版照旧直接打开下载页", async t => {
  const h = await setup(t, false);
  await h.click("about-download-update-button");
  assert.deepEqual(h.sent(), ["open_update_download"]);
  assert.equal(h.node("update-dialog"), null);
});

test("查看更新内容只发版本号，校验不通过不能安装", async t => {
  const h = await setup(t);
  await h.click("about-download-update-button");
  assert.match(h.text()!, /安装包 6.0 MB/);
  await h.click("update-notes-button");
  assert.deepEqual(h.calls.findLast(call => call.command === "open_update_notes")?.args, { version: "1.2.0" });
  assert.deepEqual(h.sent(), ["open_update_notes"]);
  await h.click("update-download-button");
  await h.settle("download_update", new Error("签名校验失败"));
  assert.equal(h.text(), "签名校验失败", "签名错误不提示换网络");
  assert.equal(h.node("update-network-hint"), null);
  assert.equal(h.node("update-install-button"), null);
  assert.equal(h.node("update-force-button"), null);
  await h.click("update-retry-button");
  assert.deepEqual(h.sent(), ["open_update_notes", "download_update", "download_update"]);
});

test("队列保存失败可取消或仍要安装，安装失败重试不重复下载", async t => {
  const h = await setup(t, true, async () => { throw Error("磁盘已满"); });
  await h.click("about-download-update-button");
  await h.click("update-download-button");
  await h.settle("download_update", true);
  await h.click("update-install-button");
  assert.match(h.text()!, /上次保存的队列/);
  await h.click("update-cancel-button");
  assert.equal(h.node("update-dialog"), null);
  assert.deepEqual(h.sent(), ["download_update"]);
  await h.click("about-download-update-button");
  await h.click("update-install-button");
  await h.click("update-force-button");
  assert.deepEqual(h.sent(), ["download_update", "install_update"]);
  await h.settle("install_update", new Error("权限不足"));
  await h.click("update-retry-button");
  await h.click("update-force-button");
  assert.deepEqual(h.sent(), ["download_update", "install_update", "install_update"]);
});

test("同步后最终保存失败仍需确认，可以取消后再装，只有明确强制才跳过", async t => {
  const h = await setup(t);
  await h.click("about-download-update-button");
  await h.click("update-download-button");
  await h.settle("download_update", true);
  await h.click("update-install-button");
  await h.settle("install_update", "unsaved");
  assert.ok(h.node("update-force-button"));
  await h.click("update-cancel-button");
  assert.equal(h.node("update-dialog"), null);
  await h.click("about-download-update-button");
  await h.click("update-install-button");
  await h.settle("install_update", "unsaved");
  await h.click("update-force-button");
  assert.deepEqual(h.calls.filter(call => call.command === "install_update").map(call => call.args),
    [{ force: false }, { force: false }, { force: true }]);
  assert.deepEqual(h.sent(), ["download_update", "install_update", "install_update", "install_update"]);
});

test("等队列保存三秒后提示风险，取消后迟到的成功不触发安装", async t => {
  let finish!: () => void;
  const saved = new Promise<void>(resolve => { finish = resolve; });
  const h = await setup(t, true, () => saved);
  await h.click("about-download-update-button");
  await h.click("update-download-button");
  await h.settle("download_update", true);
  await h.click("update-install-button");
  await h.advance(2999);
  assert.equal(h.node("update-force-button"), null);
  await h.advance(1);
  assert.ok(h.node("update-force-button"));
  await h.click("update-cancel-button");
  finish();
  await h.microtasks();
  assert.deepEqual(h.sent(), ["download_update"]);
});

test("复查失败保留更新入口，包未就绪显示版本并提示等待", async t => {
  const h = await setup(t);
  const about = h.node("settings-panel-about");
  h.reply(async () => { throw Error("断网"); });
  await h.click("about-check-update-button");
  assert.match(about.textContent!, /检查更新失败。可以换个网络，或打开代理后重试。/);
  assert.ok(h.node("about-download-update-button"));
  h.reply(async () => ({ version: "1.3.0", status: "pending", size: null, installable: false, blocked: null }));
  await h.click("about-check-update-button");
  assert.match(about.textContent!, /v1.3.0 已发布，这个平台的安装包还没准备好/);
  assert.equal(h.node("about-download-update-button"), null);
});

test("macOS 应用位置不合适时提前提示，仍能打开下载页", async t => {
  const h = await setup(t);
  h.reply(async (command, args) => command === "check_for_update"
    ? { version: "1.3.0", status: "ready", size: 1024, installable: false, blocked: "请先移到「应用程序」" }
    : settingsReply(command, args));
  await h.click("about-check-update-button");
  assert.match(h.node("settings-panel-about").textContent!, /请先移到「应用程序」/);
  await h.click("about-download-update-button");
  assert.match(h.text()!, /请先移到「应用程序」/);
  assert.equal(h.node("update-download-button"), null, "位置不合适时不能下载");
  assert.deepEqual(h.sent(), []);
  await h.click("update-page-button");
  assert.deepEqual(h.sent(), ["open_update_download"]);
  assert.equal(h.node("update-dialog"), null);
});
