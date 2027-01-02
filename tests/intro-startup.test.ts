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
  assert.deepEqual(highlights("windows", reviewFrom()).map(item => item.scene), ["quality", "words", "windows", "video", "mobile"]);
  const manual = fixture();
  const before = captureIntroStartup();
  assert.ok(before);
  markIntroSeen();
  await manual.actions.recent.load(1);
  showStartupIntro(manual, before);
  assert.equal(manual.getState().home.intro, null);
});

test("从 2.1.0 升级只弹一次，关于页仍能重看这段区间", async () => {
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
});

test("备份导入后刷新不再等开屏或弹欢迎，导入结果仍由设置页读取", () => {
  fixture("android");
  window.sessionStorage.setItem(IMPORT_RESULT_KEY, "已导入");
  assert.equal(captureIntroStartup(), null);
  assert.equal(window.localStorage.getItem(key), APP_VERSION);
  assert.equal(window.sessionStorage.getItem(IMPORT_RESULT_KEY), "已导入");
  assert.equal(window.onSplashFinished, undefined);
});

test("跨版本升级先列本版亮点，再用旧版补满五条，安卓的音质提醒一直在", () => {
  const titles = (...args: Parameters<typeof highlights>) => highlights(...args).map(item => item.title);
  for (const platform of ["windows", "macos", "android"] as const) {
    const current = titles(platform, "2.1.1");
    assert.deepEqual(current, ["支持杜比音轨", ...(platform === "android" ? ["默认优先高音质"] : []), "歌词更准、更好读", "切歌更稳"]);
    for (const from of [null, "1.1.0", "2.0.0", "2.1.0"]) {
      const all = titles(platform, from);
      assert.deepEqual(all.slice(0, current.length), current, `${platform} ${from}`);
      assert.equal(all.length, 5);
      assert.equal(new Set(highlights(platform, from).map(item => item.scene)).size, 5, "封套画面不重复");
    }
  }
  assert.deepEqual(titles("windows", "2.1.0").slice(3), ["歌词默认显示简体", "AI 推荐更容易设置"]);
  assert.deepEqual(titles("macos", "2.0.0").slice(3), ["关掉窗口，音乐继续", "应用内更新"]);
  assert.deepEqual(titles("android", "2.0.0").slice(4), ["应用内更新"]);
});

test("区间内没有亮点不展示，计划只写在当前版本", () => {
  assert.deepEqual(highlights("android", APP_VERSION), []);
  assert.deepEqual(highlights("android", "2.10.0", "2.1.0"), []);
  assert.deepEqual(Object.keys(releases).filter(version => releases[version].plan), [APP_VERSION]);
});
