import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import { readFileSync } from "./helpers/module-syntax.ts";

const ui = path.resolve(import.meta.dirname, "../ui");
const inline = readFileSync(path.join(ui, "app/startup-platform.ts"), "utf8") + "\ninitializeStartupPlatform();";

function startup({ failure = "", platform = "Windows", preview = false } = {}) {
  type Handler = { callback: () => void; once: boolean };
  const handlers = new Map<string, Handler[]>(), phases: string[] = [], calls: string[] = [], errors: unknown[][] = [];
  const root = { dataset: {} as Record<string, string> };
  if (preview) Object.assign(root.dataset, { platform: "preview", touch: "" });
  const window = { onerror: null as (() => void) | null, addEventListener(type: string, callback: () => void, options?: { once?: boolean }) {
    const list = handlers.get(type) ?? []; list.push({ callback, once: options?.once === true }); handlers.set(type, list);
  } };
  const context = vm.createContext({ window, document: { documentElement: root }, navigator: { userAgent: platform },
    // src-tauri/src/main_window.rs:37: main_window_ready takes no frontend arguments and returns unit => null.
    invoke(command: string, ...args: unknown[]) { assert.equal(args.length, 0); calls.push(command); return Promise.resolve(null); },
    console: { error: (...args: unknown[]) => errors.push(args) },
  });
  const fire = (type: string) => {
    if (type === "error") window.onerror?.();
    for (const handler of [...handlers.get(type) ?? []]) {
      if (handler.once) handlers.set(type, (handlers.get(type) ?? []).filter(item => item !== handler));
      try { handler.callback(); } catch { if (type !== "error") fire("error"); }
    }
  };
  context.initializeSidebar = () => {};
  // 触屏的判断和样式换算在 platform/ 里，另有测试。
  Object.assign(context, { isAndroid: () => root.dataset.platform === "android", isTouch: () => root.dataset.touch !== undefined, adaptTouchStyles: () => { phases.push("adaptTouchStyles"); } });
  vm.runInContext(inline, context);
  vm.runInContext(readFileSync(path.join(ui, "app/main-window-ready.ts"), "utf8"), context);
  for (const name of ["initializeWindowControls", "initializeDynamicBackground", "startAppearance", "initializeLyrics", "startMiniPlayerHost", "initializeVideo", "initializeStage", "initializeDanmaku", "initializeAndroid", "initializeDesktopShell"]) {
    context[name] = () => { phases.push(name); if (failure === name) throw Error("startup failed"); };
  }
  const run = () => {
    vm.runInContext(readFileSync(path.join(ui, "app/startup-before-main.ts"), "utf8"), context);
    vm.runInContext(readFileSync(path.join(ui, "app.ts"), "utf8"), context);
  };
  return { root, window, context, phases, calls, errors, fire, run };
}

test("main window readiness waits for startup and DOMContentLoaded then invokes once", () => {
  const h = startup(); h.run();
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.phases, ["initializeWindowControls", "initializeDynamicBackground", "startAppearance", "initializeLyrics", "startMiniPlayerHost", "initializeVideo", "initializeStage", "initializeDanmaku", "initializeAndroid", "initializeDesktopShell"]);
  h.fire("DOMContentLoaded");
  assert.deepEqual(h.calls, ["main_window_ready"]);
  assert.equal(h.root.dataset.startupComplete, "true");
  h.fire("DOMContentLoaded");
  assert.deepEqual(h.calls, ["main_window_ready"]);
});

test("any synchronous startup initializer failure prevents readiness", () => {
  for (const failure of ["initializeWindowControls", "initializeDynamicBackground", "startAppearance", "initializeLyrics", "startMiniPlayerHost", "initializeVideo", "initializeStage", "initializeDanmaku", "initializeAndroid", "initializeDesktopShell"]) {
    const h = startup({ failure });
    assert.throws(h.run, /startup failed/);
    h.fire("DOMContentLoaded");
    assert.deepEqual(h.calls, []);
  }
});

test("a failed sidebar or earlier DOMContentLoaded handler prevents readiness", () => {
  const h = startup();
  vm.runInContext('window.addEventListener("DOMContentLoaded", () => { throw new Error("sidebar failed"); });', h.context);
  h.run(); h.fire("DOMContentLoaded");
  assert.equal(h.root.dataset.startupFailed, "true");
  assert.deepEqual(h.calls, []);
});

test("head startup failure is latched while errors after startup do not reopen the gate", () => {
  const failed = startup(); failed.fire("error"); failed.run(); failed.fire("DOMContentLoaded");
  assert.deepEqual(failed.calls, []);
  const healthy = startup(); healthy.run(); healthy.fire("DOMContentLoaded"); healthy.fire("error");
  assert.equal(healthy.window.onerror, null);
  assert.equal(healthy.root.dataset.startupFailed, undefined);
  assert.deepEqual(healthy.calls, ["main_window_ready"]);
});

test("head startup errors retain only a failure flag without reading or forwarding sensitive event fields", () => {
  const h = startup();
  vm.runInContext(`window.onerror({
    get message() { throw new Error("must not read URL, cookie, buvid3, b_nut or API Key"); },
    get error() { throw new Error("must not serialize the error object"); },
    get filename() { throw new Error("must not retain a script URL"); }
  });`, h.context);
  assert.deepEqual(h.root.dataset, { platform: "windows", startupFailed: "true" });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.errors, []);
});

test("platform selection covers Windows, macOS and Android by system, not by width", () => {
  assert.equal(startup().root.dataset.platform, "windows");
  assert.equal(startup({ platform: "Macintosh" }).root.dataset.platform, "macos");
  assert.equal(startup({ platform: "Mozilla/5.0 (Linux; Android 14; Pixel Build/UQ1A; wv) Chrome/113.0" }).root.dataset.platform, "android");
  const tablet = startup({ platform: "Mozilla/5.0 (Linux; Android 14; wv) Chrome/113.0" });
  assert.equal(tablet.root.dataset.touch, "", "安卓是触屏系统，和屏幕大小无关");
  assert.deepEqual(tablet.phases, ["adaptTouchStyles"]);
  const preview = startup({ platform: "Android", preview: true });
  assert.equal(preview.root.dataset.platform, "preview", "平板浏览器预览没有原生播放服务");
  assert.deepEqual(preview.phases, ["adaptTouchStyles"]);
  assert.equal(startup().root.dataset.touch, undefined, "电脑窗口再窄也不算触屏系统");
  assert.deepEqual(startup().phases, []);
});

test("readiness contract and registry expose unit without window show capability", () => {
  const root = path.join(ui, "..");
  const main = fs.readFileSync(path.join(root, "src-tauri/src/lib.rs"), "utf8");
  const contract = fs.readFileSync(path.join(root, "types/command-contract.d.ts"), "utf8");
  const capabilities = JSON.parse(fs.readFileSync(path.join(root, "src-tauri/capabilities/default.json"), "utf8"));
  assert.match(main, /main_window::main_window_ready,/);
  assert.match(contract, /main_window_ready: \{ args: undefined; result: null \};/);
  assert.ok(!capabilities.permissions.includes("core:window:allow-show"));
});

test("readiness does not wait for startup asynchronous work", () => {
  const h = startup();
  h.context.startAppearance = () => new Promise(() => {});
  h.run(); h.fire("DOMContentLoaded");
  assert.deepEqual(h.calls, ["main_window_ready"]);
});

test("release CSP blocks injected scripts and undeclared hosts for both windows", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const { csp, dangerousDisableAssetCspModification } = JSON.parse(fs.readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8")).app.security;
  assert.equal(csp["default-src"], "'none'");
  assert.equal(csp["script-src"], "'self'");
  assert.equal(csp["media-src"], "http://127.0.0.1:*");
  assert.equal(csp["connect-src"], "ipc: http://ipc.localhost");
  assert.doesNotMatch(csp["img-src"], /(?:^|\s)(?:\*|https?:)(?:\s|$)/);
  // Tauri 给 style-src 追加 nonce 会让 'unsafe-inline' 失效，Vue 内联样式随之被拦。
  assert.deepEqual(dangerousDisableAssetCspModification, ["style-src"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "src-tauri/tauri.macos.conf.json"), "utf8")).app?.security, undefined);
});
