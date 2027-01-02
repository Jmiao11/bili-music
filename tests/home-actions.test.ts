import { feedReply } from "./helpers/home-feed.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHANNEL_FRESH_TTL_MS, CHANNEL_PERSIST_MAX_AGE_MS, UPDATE_CHECK_TTL_MS, createApplicationStore, isHomePopular } from "../ui/store/app-state.ts";
import type { HomeAdapter, HomeSnapshot, StoredChannelCache, StoredUpdateCheck } from "../ui/store/app-state.ts";
import { renderHomeSnapshot } from "../ui/features/home/home-view.ts";
import { projectHomeControls } from "../ui/app/root-controls.ts";

const track = { bvid: "BV1234567890", title: "曲目", uploader: "作者", thumbnailUrl: "", durationSeconds: 60 };
function fixture() {
  const calls: { command: string; args: unknown }[] = [];
  const reports: unknown[][] = [];
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let nextId = 0, now=1700000000000;
  let reply: (command: string) => Promise<unknown> = async command => command === "get_ai_config" ? { hasKey: true } : [track];
  const adapter: HomeAdapter = {
    now:()=>now,
    invoke: (async (command: string, args: Record<string,unknown>) => { calls.push({ command, args }); return feedReply(command,args,await reply(command),now); }) as HomeAdapter["invoke"],
    setTimeout(callback, delay) { const id = ++nextId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    report(...args) { reports.push(args); },
  };
  const store = createApplicationStore(adapter, { freeze: true });
  return { store, calls, reports, timers, advance(ms:number){now+=ms;for(const timer of timers.values()) if(timer.delay<=ms)timer.callback();}, reply(next: typeof reply) { reply = next; } };
}

test("home actions run without DOM and commit complete loading and success snapshots", async () => {
  assert.equal("document" in globalThis, false);
  assert.equal("window" in globalThis, false);
  const h = fixture();
  const original = h.store.getState();
  const phases: HomeSnapshot[] = [];
  h.store.subscribe(state => phases.push(state.home));
  await h.store.actions.loadHomeRanking();
  assert.equal(phases.length, 5);
  const settled=phases.at(-1)!;
  assert.equal(phases[0].loading, true);
  assert.equal(phases[0].view.refreshDisabled, true);
  assert.equal(settled.loading, false);
  assert.equal(settled.loaded, true);
  assert.equal(settled.view.refreshDisabled, true);
  assert.equal(original.home.ranking.length, 0);
  assert.equal(phases[0].ranking.length, 0);
  assert.equal(settled.ranking.length, 1);
  assert.throws(() => { (phases[1] as unknown as { mode: string }).mode = "ranking"; }, TypeError);
  await h.store.actions.loadHomeRanking();
  assert.equal(h.calls.length, 2);
  h.advance(60000);
  await h.store.actions.loadHomeRanking({ forceRefresh: true });
  assert.deepEqual(h.calls[2], { command: "get_music_ranking", args: { source:"ranking",mode:"refresh",today:phases.at(-1)!.feed.ranking.date } });
});

test("home actions copy only changed paths and key absence selects the popular ranking", async () => {
  const h = fixture();
  const before = h.store.getState();
  h.store.actions.setHomeHint("要求");
  const after = h.store.getState();
  assert.equal(after.home.ranking, before.home.ranking);
  assert.equal(after.home.recommendations, before.home.recommendations);
  assert.equal(after.home.view, before.home.view);
  h.reply(async command => command === "get_ai_config" ? { hasKey: false } : [track]);
  await h.store.actions.refreshAiKeyState();
  assert.equal(isHomePopular(h.store.getState().home), true);
  assert.deepEqual(h.calls.map(call => call.command), ["get_ai_config", "get_music_ranking", "get_music_ranking", "get_music_ranking"]);
});

test("home actions preserve saved read caching including an empty failed read", async () => {
  const h = fixture();
  h.reply(async () => { throw new Error("saved failure"); });
  await h.store.actions.loadRecommendationHome();
  assert.equal(h.store.getState().home.recommendationLoaded, true);
  assert.equal(h.store.getState().home.recommendationError, "");
  await h.store.actions.loadRecommendationHome();
  assert.equal(h.calls.length, 1);
  const k = fixture();
  await k.store.actions.refreshAiKeyState();
  await k.store.actions.loadRecommendationHome();
  assert.deepEqual(k.calls.map(call => call.command), ["get_ai_config", "get_music_ranking", "get_music_ranking", "get_music_ranking", "get_saved_recommendations"]);
});

test("切回首页复用未变化的去重结果，播放记录超过七天后重算", async () => {
  const h = fixture(), now = 1700000000000;
  h.reply(async command => command === "get_play_history" ? [{ ...track, count: 1, lastPlayedAt: String(now - 7 * 86400000) }] : [track]);
  await h.store.actions.recent.load(now);
  await h.store.actions.loadHomeRanking();
  const before = h.store.getState().home;
  assert.ok(before.known.videos.has(track.bvid.toLowerCase()));
  await h.store.actions.loadHomeRanking();
  assert.equal(h.store.getState().home, before);
  h.advance(1);
  await h.store.actions.loadHomeRanking();
  assert.equal(h.store.getState().home.known.videos.size, 0);
});

test("为你推荐的完整列表也排除对战，保留原声与带署名的歌", async () => {
  const h = fixture();
  const items = ["悟吉塔VS贝吉特！超长版！", "悟吉塔 VS 贝吉特 原声 OST", "AI - Story (官方 MV)", "你在哪里？"]
    .map((title, i) => ({ ...track, bvid: "BV000000000" + i, title }));
  h.reply(async () => ({ section: { date: "", fetchedAt: 1, items }, newSongs: [], sequence: 1, requestAt: null }));
  await h.store.actions.loadAccountRecommendations();
  assert.deepEqual(h.store.getState().home.forYou.map(t => t.title), items.slice(1).map(t => t.title));
});

test("已保存的 AI 推荐在资料库就绪后排除同一录音，保留现场、翻唱和重制", async () => {
  const tracks = ["【无损】晴天 - 周杰伦", "周杰伦《晴天》现场", "周杰伦《晴天》翻唱", "周杰伦《晴天》重制版"]
    .map((title, index) => ({ ...track, bvid: "BV000000000" + index, title }));
  const h = fixture();
  h.reply(async command => {
    if (command === "get_ai_config") return { hasKey: true };
    if (command === "get_saved_recommendations") return tracks;
    if (command === "list_favorites") return [{ ...track, title: "周杰伦《晴天》官方MV", uploader: "唱片公司" }];
    if (command === "list_disabled_pages") return {};
    return [];
  });
  await h.store.actions.refreshAiKeyState();
  await h.store.actions.library.loadLibrary();
  assert.deepEqual(h.store.getState().home.recommendations.map(t => t.bvid), tracks.slice(1).map(t => t.bvid));
});

test("home actions generation trims hint and releases its timer and controls on success and timeout", async () => {
  const h = fixture();
  await h.store.actions.loadRecommendations({ userHint: "  安静  " });
  assert.deepEqual(h.calls[0], { command: "get_recommendations", args: { userHint: "安静" } });
  assert.equal(h.timers.size, 0);
  await h.store.actions.loadRecommendations();
  assert.equal(h.calls.length, 1);
  h.reply(() => new Promise(() => {}));
  const pending = h.store.actions.loadRecommendations({ forceRefresh: true });
  const timer = [...h.timers.values()][0];
  assert.equal(timer.delay, 95000);
  timer.callback(); await pending;
  const home = h.store.getState().home;
  assert.equal(home.recommendationError, "推荐耗时较长，请稍后重试。");
  assert.equal(home.recommendationLoading, false);
  assert.equal(home.view.hintDisabled, false);
  assert.equal(home.view.refreshDisabled, false);
  assert.equal(h.timers.size, 0);
  assert.equal(h.reports.length, 1);
});

test("home actions keep ranking failure semantics and isolate listener failures from completion", async () => {
  const h = fixture();
  const seen: boolean[] = [];
  h.reply(async () => { throw new Error("ranking failure"); });
  h.store.subscribe(state => seen.push(state.home.loading));
  await h.store.actions.loadHomeRanking();
  assert.deepEqual(seen.filter((v,i)=>i===0 || seen[i-1]!==v), [true,false]);
  assert.equal(h.store.getState().home.view.rankingError?.text, "拉取失败，点击重试");
  assert.equal(h.reports.length, 2);
  const firstError = h.store.getState().home.view.rankingError;
  await h.store.actions.loadHomeRanking();
  assert.notEqual(h.store.getState().home.view.rankingError, firstError, "repeated hidden failures must repaint even after a recommendation render clears the DOM text");
  const errors: unknown[] = [];
  const store = createApplicationStore({
    now:()=>1700000000000,
    invoke: async (cmd,...args) => feedReply(cmd,args[0] ?? {},[track]) as never,
    setTimeout: () => 1, clearTimeout() {}, report() {},
  }, { freeze: true, onSubscriberError: error => errors.push(error) });
  const priorCount=seen.length;
  store.subscribe(() => { throw new Error("subscriber"); });
  store.subscribe(state => seen.push(state.home.loading));
  await store.actions.loadHomeRanking();
  assert.equal(errors.length, seen.length - priorCount);
  assert.equal(store.getState().home.loaded, true);
  assert.deepEqual(seen.slice(priorCount).filter((v,i,a)=>i===0 || a[i-1]!==v), [true,false]);
});

test("recommendation generation ignores duplicate force refresh while busy", async () => {
  const h = fixture();
  let resolve!: (tracks: typeof track[]) => void;
  const response = new Promise<typeof track[]>(done => { resolve = done; });
  h.reply(() => response);
  const first = h.store.actions.loadRecommendations({ forceRefresh: true, userHint: "第一次" });
  const second = h.store.actions.loadRecommendations({ forceRefresh: true, userHint: "重复" });
  const count = h.calls.length;
  resolve([track]); await Promise.all([first, second]);
  assert.equal(count, 1);
  assert.equal(h.store.getState().home.userHint, "第一次");
  assert.equal(h.timers.size, 0);
});

test("failed recommendation generation restores the previous list and timeout copy does not blame credentials", async () => {
  const h = fixture();
  await h.store.actions.loadRecommendations();
  h.reply(async () => { throw new Error("推荐关键词生成超时，请稍后重试。"); });
  await h.store.actions.loadRecommendations({ forceRefresh: true });
  const home = h.store.getState().home;
  let rendered: HomeSnapshot["recommendations"] = [];
  assert.equal(renderHomeSnapshot(home, null, videos => { rendered = videos; }), true);
  assert.deepEqual(rendered.map(video => video.bvid), [track.bvid]);
  const controls = projectHomeControls(home);
  assert.equal(controls.setupInline, true);
  assert.doesNotMatch(controls.setupSub, /API Key/);
  assert.equal(controls.setupSettingsHidden, true);
  assert.match(controls.setupSub, /超时/);
});

test("a timed out recommendation cannot overwrite a retry or release its busy controls", async () => {
  const h = fixture();
  let resolveOld!: (tracks: typeof track[]) => void;
  h.reply(() => new Promise<typeof track[]>(resolve => { resolveOld = resolve; }));
  const old = h.store.actions.loadRecommendations({ forceRefresh: true });
  [...h.timers.values()][0].callback(); await old;
  let resolveNext!: (tracks: typeof track[]) => void;
  h.reply(() => new Promise<typeof track[]>(resolve => { resolveNext = resolve; }));
  const next = h.store.actions.loadRecommendations({ forceRefresh: true });
  resolveOld([{ ...track, title: "迟到旧结果" }]);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(h.store.getState().home.recommendationLoading, true);
  assert.equal(h.store.getState().home.view.hintDisabled, true);
  assert.equal(h.store.getState().home.recommendations.length, 0);
  resolveNext([{ ...track, title: "新结果" }]); await next;
  assert.equal(h.store.getState().home.recommendations[0].title, "新结果");
  assert.equal(h.store.getState().home.recommendationError, "");
  assert.equal(h.timers.size, 0);
});

test("updates check once per run without blocking or changing unrelated state", async () => {
  const h = fixture();
  const before = h.store.getState();
  let resolve!: (value: unknown) => void;
  h.reply(() => new Promise(done => { resolve = done; }));
  const pending = h.store.actions.checkForUpdate();
  await h.store.actions.checkForUpdate();
  assert.equal(h.calls.length, 1);
  assert.equal(h.store.getState(), before);
  h.store.actions.setHomeHint("检查时仍能使用主页");
  resolve({ version: "0.9.0" }); await pending;
  const after = h.store.getState();
  assert.equal(after.home.update.version, "0.9.0");
  assert.equal(after.home.userHint, "检查时仍能使用主页");
  assert.equal(after.home.ranking, before.home.ranking);
  assert.equal(after.playbackQueue, before.playbackQueue);
  assert.equal(after.search, before.search);
  assert.equal(after.settings, before.settings);
  assert.equal(after.library, before.library);
  assert.equal(after.home.view, before.home.view);
});

test("no update and check errors remain silent in the UI and never open a browser", async () => {
  for (const fail of [false, true]) {
    const h = fixture(); const before = h.store.getState();
    h.reply(async () => { if (fail) throw Error("network failure"); return null; });
    await h.store.actions.checkForUpdate();
    await h.store.actions.checkForUpdate();
    await h.store.actions.openUpdateDownload();
    assert.equal(h.store.getState(), before);
    assert.deepEqual(h.calls.map(call => call.command), ["check_for_update"]);
    assert.equal(h.reports.length, fail ? 1 : 0);
  }
});

test("update download deduplicates in-flight clicks and retries a failed launch", async () => {
  const h = fixture(); h.reply(async () => ({ version: "0.9.0" }));
  await h.store.actions.checkForUpdate();
  let resolve!: (value: unknown) => void;
  h.reply(() => new Promise(done => { resolve = done; }));
  const pending = h.store.actions.openUpdateDownload();
  await h.store.actions.openUpdateDownload();
  assert.equal(h.store.getState().home.update.opening, true);
  assert.deepEqual(h.calls.map(call => call.command), ["check_for_update", "open_update_download"]);
  assert.equal(h.calls[1].args, undefined);
  resolve(null); await pending;
  assert.equal(h.store.getState().home.update.opening, false);
  h.reply(async () => { throw Error("browser unavailable"); });
  await h.store.actions.openUpdateDownload();
  assert.equal(h.store.getState().home.update.error, true);
  assert.equal(h.store.getState().home.update.opening, false);
  h.reply(async () => null);
  await h.store.actions.openUpdateDownload();
  assert.equal(h.store.getState().home.update.error, false);
  assert.equal(h.store.getState().home.update.version, "0.9.0");
});

test("recommendation generation translates search restriction errors into the shared Chinese notice", async () => {
  const h = fixture();
  h.reply(async command => { if (command === "get_recommendations") throw "SEARCH_TEMPORARILY_RESTRICTED:53"; return [track]; });
  await h.store.actions.loadRecommendations();
  const home = h.store.getState().home;
  assert.equal(home.recommendationError, "B 站暂时限制了搜索，请约 53 秒后再试");
  assert.equal(home.view.status, "B 站暂时限制了搜索，请约 53 秒后再试");
  assert.doesNotMatch(home.recommendationError, /SEARCH_TEMPORARILY_RESTRICTED/);
  assert.equal(home.recommendationLoading, false);
  assert.equal(home.view.hintText, "生成推荐");
  assert.equal(h.reports.length, 1);
  assert.equal(h.reports[0][2], "SEARCH_TEMPORARILY_RESTRICTED:53");
});

test("频道只展示可推荐曲目，补搜和翻页仍按原始结果计算", async () => {
  const h = fixture();
  h.reply(async () => Array.from({ length: 20 }, (_, i) => ({
    ...track, bvid: `BV${String(i).padStart(10, "0")}`, skipChannel: i > 0,
  })));
  await h.store.actions.discovery.load();
  const channel = h.store.getState().home.channels.acg;
  assert.equal(h.calls.length, 1);
  assert.deepEqual(channel.pages, [2, 1, 1]);
  assert.deepEqual(channel.tracks.map(row => row.bvid), ["BV0000000000"]);
});

test("cross-restart channel cache serves fresh data with zero requests and uses SWR on stale restart", async () => {
  let savedChannels: StoredChannelCache | null = null;
  let now = 1_700_000_000_000;
  const makeTrack = (n: number) => ({
    bvid: `BV${String(n).padStart(10, "0")}`,
    title: `缓存曲目 ${n}`,
    uploader: `作者 ${n}`,
    thumbnailUrl: `https://i0.hdslb.com/bfs/archive/${n}.jpg`,
    durationSeconds: 180,
    playCount: 1000 + n,
    pubdate: 1700000000 + n,
    addedAt: "",
  });

  // 第一次冷启动：仅加载当前选中的 acg 频道并持久化，未选频道不请求。
  const calls1: string[] = [];
  const store1 = createApplicationStore({
    now: () => now,
    channelCache: { read: () => savedChannels, write: next => { savedChannels = next; } },
    invoke: (async (command: string) => {
      calls1.push(command);
      return [makeTrack(1), makeTrack(2)];
    }) as HomeAdapter["invoke"],
    setTimeout: () => 1,
    clearTimeout() {},
    report() {},
  }, { freeze: true });
  await store1.actions.discovery.load();
  assert.equal(calls1.filter(c => c === "search_videos").length, 3, "cold acg channel fetches its 3 terms once");
  assert.ok(savedChannels !== null, "channel snapshot persisted");
  assert.equal(store1.getState().home.channels.original.tracks.length, 0, "unselected channels remain empty");
  store1.actions.discovery.sort("playCount");

  // 5 分钟后热重启：直接命中跨重启缓存，0 次 search_videos 请求。
  now += 300_000;
  const calls2: string[] = [];
  const store2 = createApplicationStore({
    now: () => now,
    channelCache: { read: () => savedChannels, write: next => { savedChannels = next; } },
    invoke: (async (command: string) => {
      calls2.push(command);
      return [makeTrack(99)];
    }) as HomeAdapter["invoke"],
    setTimeout: () => 1,
    clearTimeout() {},
    report() {},
  }, { freeze: true });
  assert.equal(store2.getState().home.channels.acg.tracks.length, 2, "hydrated immediately before any request");
  assert.equal(store2.getState().home.channels.acg.order, "playCount", "改排序后不必再翻页就能恢复");
  await store2.actions.discovery.load();
  assert.equal(calls2.length, 0, "warm restart within 10min skips all channel search requests");

  // 15 分钟后重启（超过 10 分钟新鲜期但在 24 小时保留期内）：先显示缓存，再按需更新；遇风控保留缓存。
  now += CHANNEL_FRESH_TTL_MS;
  const calls3: string[] = [];
  const store3 = createApplicationStore({
    now: () => now,
    channelCache: { read: () => savedChannels, write: next => { savedChannels = next; } },
    invoke: (async (command: string) => {
      calls3.push(command);
      throw "SEARCH_TEMPORARILY_RESTRICTED:45";
    }) as unknown as HomeAdapter["invoke"],
    setTimeout: () => 1,
    clearTimeout() {},
    report() {},
  }, { freeze: true });
  assert.equal(store3.getState().home.channels.acg.tracks.length, 2, "stale cache renders immediately before refresh");
  await store3.actions.discovery.load();
  assert.equal(calls3.length, 1, "restriction stops subsequent channel keyword requests immediately");
  assert.equal(store3.getState().home.channels.acg.tracks.length, 2, "cached tracks are preserved on restriction");
  assert.match(store3.getState().home.channels.acg.error, /45 秒/);

  // 超过 24 小时后重启：过期缓存不水合；损坏缓存（如非字符串 thumbnailUrl）同样安全降级不崩溃。
  now += CHANNEL_PERSIST_MAX_AGE_MS;
  const store4 = createApplicationStore({
    now: () => now,
    channelCache: { read: () => savedChannels, write() {} },
    invoke: (async () => []) as HomeAdapter["invoke"],
    setTimeout: () => 1,
    clearTimeout() {},
    report() {},
  }, { freeze: true });
  assert.equal(store4.getState().home.channels.acg.tracks.length, 0, "cache older than 24h is ignored");

  const corruptCache = {
    version: 1,
    channels: { acg: { tracks: [{ bvid: "BV1000000001", thumbnailUrl: 12345 }], pages: [2, 2, 2], fetchedAt: now - 1000 } },
  } as unknown as StoredChannelCache;
  const store5 = createApplicationStore({
    now: () => now,
    channelCache: { read: () => corruptCache, write() {} },
    invoke: (async () => []) as HomeAdapter["invoke"],
    setTimeout: () => 1,
    clearTimeout() {},
    report() {},
  }, { freeze: true });
  assert.equal(store5.getState().home.channels.acg.tracks[0].thumbnailUrl, "", "non-string thumbnailUrl in corrupt cache degrades safely");
});

test("update check reuses no-update cache within 6 hours, rechecks after expiry and always rechecks available updates", async () => {
  let stored: StoredUpdateCheck | null = null;
  let now = 1_700_000_000_000;
  let calls = 0;
  const create = (reply: () => Promise<{ version: string } | null>) => createApplicationStore({
    now: () => now,
    updateCache: { read: () => stored, write: next => { stored = next; } },
    invoke: (async () => { calls += 1; return reply(); }) as HomeAdapter["invoke"],
    setTimeout: () => 1,
    clearTimeout() {},
    report() {},
  }, { freeze: true });

  // 首次检查无更新：写入 6h 节流缓存。
  const s1 = create(async () => null);
  await s1.actions.checkForUpdate();
  assert.equal(calls, 1);
  assert.equal(s1.getState().home.update.version, null);

  // 2 小时内重启：命中“已是最新”缓存，不发 GitHub 请求。
  now += 7_200_000;
  const s2 = create(async () => ({ version: "1.2.0" }));
  await s2.actions.checkForUpdate();
  assert.equal(calls, 1, "cached up-to-date check avoids duplicate GitHub request within 6h");

  // 超过 6 小时后重启：重新发起检查并发现新版本。
  now += UPDATE_CHECK_TTL_MS;
  const s3 = create(async () => ({ version: "1.2.0" }));
  await s3.actions.checkForUpdate();
  assert.equal(calls, 2);
  assert.equal(s3.getState().home.update.version, "1.2.0");

  // 曾发现有更新后重启：不跳过复查，避免升级安装后仍残留旧版本提示。
  now += 60_000;
  const s4 = create(async () => null);
  await s4.actions.checkForUpdate();
  assert.equal(calls, 3);
  assert.equal(s4.getState().home.update.version, null);
});

test("AI 配置读取失败仍展示发现音乐", async () => {
  const h = fixture();
  h.reply(async command => {
    if (command === "get_ai_config") throw Error("读取失败");
    return [track];
  });
  await h.store.actions.refreshAiKeyState(true);
  assert.equal(isHomePopular(h.store.getState().home), true);
  assert.ok(h.calls.some(call => call.command === "get_music_ranking"));
});

test("启动检查的结果不能提前解锁手动检查更新", async () => {
  const h = fixture(), requests: ((value: unknown) => void)[] = [];
  h.reply(() => new Promise(resolve => requests.push(resolve)));
  const auto = h.store.actions.checkForUpdate();
  const manual = h.store.actions.checkForUpdate({ manual: true });
  requests[0]({ version: "9.9.9" });
  await auto;
  const retry = h.store.actions.checkForUpdate({ manual: true });
  for (const resolve of requests.slice(1)) resolve({ version: "9.9.9" });
  await Promise.all([manual, retry]);
  assert.ok(h.calls.length <= 2, "仍有手动检查正在执行");
});

test("缺安装包时自动检查不打扰，也不会沿用手动检查前的已是最新缓存", async () => {
  let cache: StoredUpdateCheck | null = null;
  let calls = 0;
  const create = () => createApplicationStore({
    now: () => 10000,
    updateCache: { read: () => cache, write: next => { cache = next; } },
    invoke: (async () => ++calls === 1 ? null : { version: "2.1.0", status: "pending", size: null, installable: false, blocked: null }) as HomeAdapter["invoke"],
    setTimeout: () => 1, clearTimeout() {}, report() {},
  });
  const first = create();
  await first.actions.checkForUpdate();
  await first.actions.checkForUpdate({ manual: true });
  for (const store of [create(), create()]) {
    const before = store.getState();
    await store.actions.checkForUpdate();
    assert.equal(store.getState(), before);
  }
  assert.equal(calls, 4);
});
