import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { captureIntroStartup, markIntroSeen, reviewFrom, showStartupIntro } from "../ui/features/home/intro-startup.ts";
import { IMPORT_RESULT_KEY } from "../ui/features/settings/root-settings.ts";
import { highlights, releases } from "../ui/features/home/highlights.ts";
import { APP_VERSION } from "../ui/shared/app-info.ts";
import { createApplicationStore } from "../ui/store/app-state.ts";
import type { HomeAdapter } from "../ui/store/app-state.ts";

const key = "bilibili-music.intro-version";
function storage() {
  const values: Record<string, string> = {};
  return Object.assign(values, {
    getItem: (key: string) => values[key] ?? null,
    setItem(key: string, value: string) { values[key] = value; },
  });
}
function fixture(platform = "windows") {
  Object.assign(globalThis, {
    window: { localStorage: storage(), sessionStorage: storage() },
    document: { documentElement: { dataset: { platform } } },
  });
  return createApplicationStore({
    invoke: (async (command: string) => { assert.equal(command, "get_play_history"); return []; }) as HomeAdapter["invoke"],
    setTimeout: () => 0, clearTimeout() {}, report: (_, message) => assert.fail(message),
  }, { freeze: true });
}
afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
});

test("首次安装先判断本机设置，等开屏、历史和已有弹窗结束才显示一次欢迎", async () => {
  const store = fixture("android");
  const startup = captureIntroStartup();
  assert.ok(startup?.splash);
  window.localStorage.setItem("bilibili-music.theme", "light");
  void startup.splash.then(() => showStartupIntro(store, startup));
  assert.equal(store.getState().home.intro, null);
  window.onSplashFinished?.();
  await startup.splash;
  assert.equal(store.getState().home.intro, null);
  store.actions.settings.askClose(true);
  await store.actions.recent.load(1);
  assert.equal(window.localStorage.getItem(key), null);
  store.actions.settings.askClose(false);
  assert.equal(store.getState().home.intro?.kind, "welcome");
  assert.ok(releases[APP_VERSION].plan?.("android").length);
  assert.equal(window.localStorage.getItem(key), APP_VERSION);
  store.actions.setIntro(null);
  assert.equal(captureIntroStartup(), null);
});

test("旧版只有设置或资料时使用合并亮点，不把更新检查结果当作旧版本", async () => {
  for (const history of [true, false]) {
    const store = fixture();
    if (!history) window.localStorage.setItem("bilibili-music.update-check.v1", JSON.stringify({ version: 1, versionFound: APP_VERSION }));
    const startup = captureIntroStartup();
    assert.ok(startup);
    if (history) store.actions.search.setHistory([{ keyword: "合成", searchedAt: 1 }]);
    await store.actions.recent.load(1);
    showStartupIntro(store, startup);
    assert.deepEqual(store.getState().home.intro, { kind: "news", from: null, page: 1 });
  }
});

test("正常启动和手动查看后不再自动弹，已知旧版则保留升级区间", async () => {
  const store = fixture();
  window.localStorage.setItem(key, "1.1.0");
  const startup = captureIntroStartup();
  assert.ok(startup);
  await store.actions.recent.load(1);
  showStartupIntro(store, startup);
  assert.deepEqual(store.getState().home.intro, { kind: "news", from: "1.1.0", page: 1 });
  assert.equal(captureIntroStartup(), null);
  assert.equal(reviewFrom(), "1.1.0");
  assert.deepEqual(highlights("windows", reviewFrom()).map(item => item.scene), ["video", "mobile", "windows", "sync", "level"]);
  const manual = fixture();
  const before = captureIntroStartup();
  assert.ok(before);
  markIntroSeen();
  await manual.actions.recent.load(1);
  showStartupIntro(manual, before);
  assert.equal(manual.getState().home.intro, null);
});

test("从 2.1.0 升级只弹一次本版亮点，关于页保留这两条和计划", async () => {
  const store = fixture();
  window.localStorage.setItem(key, "2.1.0");
  const startup = captureIntroStartup();
  assert.ok(startup);
  await store.actions.recent.load(1);
  showStartupIntro(store, startup);
  assert.deepEqual(store.getState().home.intro, { kind: "news", from: "2.1.0", page: 1 });
  store.actions.setIntro(null);
  assert.equal(captureIntroStartup(), null);
  assert.equal(reviewFrom(), "2.1.0");
  for (const platform of ["windows", "macos", "android"] as const) {
    assert.deepEqual(highlights(platform, reviewFrom()).map(item => item.scene), ["lyrics", "ai"]);
    assert.deepEqual(highlights(platform, "1.1.0"), highlights(platform, "1.1.0", "2.1.0"));
  }
  assert.ok(releases["2.1.1"].plan);
});

test("备份导入后刷新不再等开屏或弹欢迎，导入结果仍由设置页读取", () => {
  fixture("android");
  window.sessionStorage.setItem(IMPORT_RESULT_KEY, "已导入");
  assert.equal(captureIntroStartup(), null);
  assert.equal(window.localStorage.getItem(key), APP_VERSION);
  assert.equal(window.sessionStorage.getItem(IMPORT_RESULT_KEY), "已导入");
  assert.equal(window.onSplashFinished, undefined);
});

test("跨版本按平台合并去重，区间内没有亮点不展示，计划只取当前版本", () => {
  const windows = highlights("windows", "1.1.0", "2.1.0");
  assert.deepEqual(windows.map(item => item.scene), ["video", "mobile", "windows", "sync", "level"]);
  assert.deepEqual(highlights("windows", null, "2.1.0"), windows);
  assert.deepEqual(highlights("macos", "1.1.0", "2.1.0").map(item => item.scene), ["video", "mobile", "sync", "mac", "level"]);
  assert.deepEqual(highlights("macos", "2.0.0", "2.1.0").map(item => item.scene), ["mac", "download", "level", "queue"]);
  assert.deepEqual(highlights("android", "2.0.0", "2.1.0").map(item => item.scene), ["download", "level"]);
  assert.deepEqual(highlights("android", "2.1.1", "2.1.1"), []);
  assert.deepEqual(highlights("android", "2.10.0", "2.1.0"), []);
  assert.equal(releases["2.0.0"].plan, undefined);
  assert.ok(releases["2.1.0"].plan);
});
