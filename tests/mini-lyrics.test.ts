import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationStore } from "../ui/store/app-state.ts";

// lyrics.ts 等模块在加载时读取浏览器环境；这里只用到其中的纯函数。
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { __TAURI__: { core: { invoke: async () => null } } }), document: { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {}, documentElement: { dataset: {}, style: { setProperty() {} } } } });
const { findMiniLyrics, startMiniLyrics } = await import("../ui/mini/mini-lyrics.ts");
const { certainNext, prepareNextLyrics } = await import("../ui/features/immersive/lyrics.ts");
import { lyricText } from "../ui/mini/view-model.ts";

const bvid = "BV1234567890", cid = 11;
const line = (time: number, text: string) => ({ time, text });
const outcome = (status: string, state: "confirmed" | "pending" | "unknown" = "confirmed") => ({
  status, song_id: "q1", song_name: "歌", singer: "人", offset_ms: 300, used_keyword: "", candidates: [],
  lyrics: status === "none" ? null : { lrc: "", trans: "", hasLyric: true, lines: [line(1, "歌词一")] },
  matchInfo: { identity: state === "pending" ? { state, bestCandidate: {} } : { state }, recording: "sameRecording", sync: "line", timeScale: 1.02, versionTags: [], evidence: [], source: "vkeys" },
});
const human = { language: "zh-CN", label: "中文", ai: false }, english = { language: "en", label: "English", ai: false }, ai = { language: "ai-zh", label: "中文（自动生成）", ai: true };

function setup({ music = outcome("none") as unknown, choices = [] as unknown[], stored = {} as Record<string, string>, fail = "", failOnce = "", verify = "" } = {}) {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  let origin = 0, verified = false;
  const store = createApplicationStore({ invoke: async () => { throw Error("unexpected"); }, setTimeout: () => 0, clearTimeout() {}, report() {} });
  const invoke = (async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === fail) throw Error("字幕请求受限");
    if (command === failOnce) {
      failOnce = "";
      if (command === "resolve_lyrics") return { ...outcome("error", "unknown"), lyrics: null, retryable: true };
      throw Error("字幕网络请求失败");
    }
    if (command === "resolve_lyrics") return verified ? outcome("bound") : music;
    if (command === "get_lyrics_by_id") return { lines: [line(1, "一"), line(5, "二"), line(9, "三")] };
    if (command === "verify_lyrics_candidate") return verified = (args.candidate as { song_id: string }).song_id === verify;
    if (command === "list_subtitles") return { needLogin: false, choices };
    return [{ time: origin + 2, end: origin + 4, text: args.ai ? "AI 字幕" : `字幕 ${args.language}` }, { time: origin + 10, end: origin + 12, text: "第二句" }, { time: origin + 14, end: origin + 15, text: "第三句" }];
  }) as CommandInvoke;
  const storage = { getItem: (key: string) => stored[key] ?? null }, shown: (string | undefined)[] = [];
  const find = (via = invoke, valid = () => true) => findMiniLyrics({ invoke: via, storage, readStore: () => store, bvid, cid, valid, emit: lyrics => { shown.push(lyrics?.lines[0].text); } });
  return { calls, shown, store, invoke, find, offset(value: number) { origin = value; }, commands: () => calls.map(call => call.command) };
}

test("歌词和字幕同时找，已确认的歌词优先；倍率和偏移一起带上", async () => {
  for (const status of ["auto", "bound"]) {
    const h = setup({ music: outcome(status), choices: [human] });
    assert.deepEqual(await h.find(), { lines: [line(1, "歌词一")], timeScale: 1.02, offsetMs: 300, ai: false });
    assert.deepEqual(h.commands().slice(0, 2), ["list_subtitles", "resolve_lyrics"]);
    assert.equal(h.calls[1].args.force, false);
    assert.equal(h.shown.at(-1), "歌词一");
  }
});

test("小窗正式歌词和自动字幕按整首转简体，校准仍收原文，手选繁体不转换", async () => {
  const choice = { language: "zh-TW", label: "繁體", ai: false };
  const music = { ...outcome("auto"), offset_ms: 0, lyrics: { hasLyric: true, lines: [line(1, "乾坤裡")] } };
  for (const mode of ["music", "auto", "manual"]) {
    const stored = { ["bilibili-music.lyrics-source:" + bvid + ":" + cid]: mode === "manual" ? "human:zh-TW" : "" };
    const h = setup({ music: mode === "music" ? music : outcome("none"), choices: [choice], stored });
    let alignment: Record<string, unknown> | undefined;
    const result = await h.find((async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "get_subtitle_lines") return [{ time: 0, end: 2, text: "看著後臺" }];
      if (cmd === "align_lyrics") {
        alignment = args;
        return null;
      }
      return (h.invoke as unknown as (cmd: string, args: unknown) => Promise<unknown>)(cmd, args);
    }) as CommandInvoke);
    if (mode === "music") assert.match(JSON.stringify(alignment), /乾坤裡.*看著後臺/);
    assert.equal(result?.lines[0].text, mode === "music" ? "乾坤里" : mode === "auto" ? "看着后台" : "看著後臺");
  }
});

test("拿不准时先用人工字幕，没有才用带标记的 AI 字幕", async () => {
  for (const music of [outcome("candidates", "pending"), outcome("auto", "pending"), outcome("plain"), outcome("none")]) {
    const h = setup({ music, choices: [ai, english, human] }), found = await h.find();
    assert.equal(found?.ai, false);
    // 两句之间空得久，补一个空行回到歌名；。
    assert.deepEqual(found?.lines, [line(2, "字幕 zh-CN"), line(4, ""), line(10, "第二句"), line(14, "第三句"), line(15, "")]);
    assert.deepEqual(h.commands(), ["list_subtitles", "resolve_lyrics", "get_subtitle_lines"]);
  }
  const h = setup({ choices: [ai] }), found = await h.find();
  assert.equal(found?.ai, true); assert.equal(found?.lines[0].text, "AI 字幕");
  assert.equal(h.commands().filter(command => command === "list_subtitles").length, 1);
  assert.equal(await setup().find(), null);
});

test("小窗自动选源遇到空字幕或下载失败继续尝试人工再用 AI，手选失败只显示正式歌词", async () => {
  for (const mode of ["human", "ai", "manual"]) {
    const stored: Record<string, string> = mode === "manual" ? { [`bilibili-music.lyrics-source:${bvid}:${cid}`]: "human:zh-CN" } : {};
    const h = setup({ choices: [ai, english, human], stored, music: outcome(mode === "manual" ? "auto" : "none") });
    const result = await h.find((async (command: string, args: Record<string, unknown>) => {
      const response = await (h.invoke as unknown as (command: string, args: unknown) => Promise<unknown>)(command, args);
      if (command !== "get_subtitle_lines") return response;
      if (args.language === human.language) {
        if (mode === "ai") throw Error("下载失败");
        return mode === "manual" ? [] : [{ time: 0, end: 1, text: "  " }];
      }
      if (mode === "ai" && !args.ai) return [];
      return response;
    }) as CommandInvoke);
    const fetched = h.calls.filter(call => call.command === "get_subtitle_lines").map(call => call.args.language);
    if (mode === "manual") {
      assert.equal(result?.lines[0].text, "歌词一");
      assert.deepEqual(h.shown, ["歌词一"]);
      assert.deepEqual(h.commands(), ["list_subtitles", "get_subtitle_lines", "resolve_lyrics"]);
    } else {
      assert.deepEqual(fetched, mode === "ai" ? [human.language, english.language, ai.language] : [human.language, english.language]);
      assert.equal(result?.ai, mode === "ai");
    }
  }
});

test("和沉浸页一样用字幕核对候选，对得上就换成正式歌词", async () => {
  const candidate = { song_id: "7", name: "歌", singer: "人", duration: 60 };
  const music = { ...outcome("candidates", "pending"), lyrics: null, candidates: [{ candidate, score: .7 }] };
  const h = setup({ music, choices: [human], verify: "7" });
  const partial = setup({ music: { ...music, status: "error", matchInfo: outcome("error", "unknown").matchInfo }, choices: [human], verify: "7" });
  assert.equal((await partial.find())?.lines[0].text, "歌词一");
  assert.equal((await h.find())?.lines[0].text, "歌词一");
  assert.deepEqual(h.commands(), ["list_subtitles", "resolve_lyrics", "get_subtitle_lines", "get_lyrics_by_id", "verify_lyrics_candidate", "resolve_lyrics"]);
  for (const state of ["pending", "unknown"] as const) {
    const uncertain = { ...music, matchInfo: outcome("candidates", state).matchInfo };
    assert.equal((await setup({ music: uncertain, choices: [human] }).find())?.lines[0].text, "字幕 zh-CN");
  }
});

test("小窗复用已取字幕校准，时间冲突改用字幕，手选歌词或手动校准时不换", async () => {
  const auto = { ...outcome("auto"), offset_ms: 0 };
  for (const mode of ["auto", "weak", "manual", "music"]) {
    const music = { ...auto, matchInfo: { ...auto.matchInfo, userCalibrated: mode === "manual" } };
    const h = setup({ music, choices: [human], stored: { [`bilibili-music.lyrics-source:${bvid}:${cid}`]: mode === "music" ? "music" : "" } });
    const via = (async (cmd: string, args: Record<string, unknown>) => cmd === "align_lyrics" ? { reason: "nonlinear", timingConflict: mode !== "weak" }
      : (h.invoke as unknown as (cmd: string, args: unknown) => Promise<unknown>)(cmd, args)) as CommandInvoke;
    assert.equal((await h.find(via))?.lines[0].text, mode === "auto" ? "字幕 zh-CN" : "歌词一");
    assert.equal(h.commands().filter(cmd => cmd === "get_subtitle_lines").length, 1);
  }
});

test("手动选过的来源排在最前", async () => {
  const key = `bilibili-music.lyrics-source:${bvid}:${cid}`;
  const h = setup({ music: outcome("auto"), choices: [human, ai], stored: { [key]: "ai:ai-zh" } });
  assert.equal((await h.find())?.ai, true);
  assert.deepEqual(h.commands(), ["list_subtitles", "get_subtitle_lines"]);
  // 从一小时开始记的字幕也要换算，这时还没匹配过歌词。
  h.store.actions.playbackDisplay.setCurrentTrack({ bvid, title: "歌", durationSeconds: 60, hasCurrent: true });
  h.offset(3600);
  assert.equal((await h.find())?.lines[0].time, 2);
  // 选过的字幕已经没有了，退回歌词。
  const gone = setup({ music: outcome("auto"), choices: [], stored: { [key]: "human:ja" } });
  assert.equal((await gone.find())?.lines[0].text, "歌词一");
});

test("纯音乐和合集也按人工、AI 顺序用字幕，迟到的 skip 不会清空字幕", async () => {
  const music = { ...outcome("skip"), lyrics: null };
  assert.equal((await setup({ music, choices: [ai, human] }).find())?.ai, false);
  assert.equal((await setup({ music, choices: [ai] }).find())?.ai, true);
  assert.equal(await setup({ music }).find(), null);

  let release!: () => void;
  const slow = new Promise(resolve => { release = () => resolve(music); });
  const h = setup({ music: slow, choices: [ai] }), finding = h.find();
  await new Promise(setImmediate);
  assert.deepEqual(h.shown, ["AI 字幕"]);
  release();
  assert.equal((await finding)?.ai, true);
  assert.ok(h.shown.every(text => text === "AI 字幕"));
});

test("歌词慢时先送字幕，歌词到了再换；后台补查到更好的再换一次，切歌后不再送", async () => {
  const run = async (stored = {}, valid = () => true) => {
    const h = setup({ choices: [human], stored });
    let release = (_value: unknown) => {};
    const slow = new Promise(resolve => { release = resolve; });
    const via = (async (command: string, args: Record<string, unknown>) => {
      if (command !== "resolve_lyrics") return (h.invoke as unknown as (command: string, args: unknown) => Promise<unknown>)(command, args);
      if ((args.options as { more?: boolean }).more) return { ...outcome("auto"), song_id: "q2", lyrics: { hasLyric: true, lines: [line(1, "更好的")] } };
      return slow;
    }) as CommandInvoke;
    const finding = h.find(via, valid);
    await new Promise(setImmediate);
    return { h, finding, release };
  };
  const first = await run();
  assert.deepEqual(first.h.shown, ["字幕 zh-CN"]);
  first.release({ ...outcome("auto"), more: true });
  assert.equal((await first.finding)?.lines[0].text, "更好的");
  assert.deepEqual(first.h.shown, ["字幕 zh-CN", "歌词一", "更好的"]);

  let current = true;
  const switched = await run({}, () => current);
  current = false; switched.release(outcome("auto")); await switched.finding;
  assert.deepEqual(switched.h.shown, ["字幕 zh-CN"]);

  // 指定要正式歌词的，字幕不抢先。
  const wanted = await run({ [`bilibili-music.lyrics-source:${bvid}:${cid}`]: "music" });
  assert.deepEqual(wanted.h.shown, []);
  wanted.release(outcome("auto")); await wanted.finding;
  assert.deepEqual(wanted.h.shown, ["歌词一"]);
});

test("只替确定的下一首提前找歌词和字幕，不重复、不多要", async () => {
  const song = (n: number) => ({ bvid: `BV00000000${n}0`, title: `歌${n}`, uploader: "人", thumbnailUrl: "", durationSeconds: 100 });
  const h = setup({ choices: [human, english, ai] }), { store } = h, queue = store.actions.playbackQueue;
  queue.replaceQueue([song(1), song(2), song(3)]); queue.selectIndex(0, false, null);
  const state = store.getState(), playing = (extra: Partial<typeof state.playbackQueue>) => ({ ...state, playbackQueue: { ...state.playbackQueue, ...extra } });
  const pages = (count: number) => ({ videos: count, pages: Array.from({ length: count }, (_, index) => ({ cid: 90 + index, page: index + 1, part: "", duration: 100 })), cached_at: 0 });
  let cached: Record<string, unknown> = { [song(2).bvid]: pages(1) };
  let meta = pages(1);
  const via = (async (command: string, args: Record<string, unknown>) => {
    const result = await (h.invoke as unknown as (command: string, args: unknown) => Promise<unknown>)(command, args);
    if (command === "get_video_meta") return { title: "歌2", duration: 100, desc: "", bgm_name: null, collection: null, videos: meta.videos, pages: meta.pages };
    return command === "get_cached_video_pages" ? cached : result;
  }) as CommandInvoke;
  const run = async (snapshot = state, saved = "") => {
    h.calls.length = 0;
    if (saved) await prepareNextLyrics(via, snapshot, () => true, { getItem: key => key === `bilibili-music.lyrics-source:${song(2).bvid}:90` ? saved : null });
    else await prepareNextLyrics(via, snapshot);
    return h.commands().sort();
  };
  const automatic = ["get_cached_video_pages", "get_subtitle_lines", "list_subtitles", "resolve_lyrics"];
  assert.deepEqual(await run(), automatic);
  const { args } = h.calls.find(call => call.command === "resolve_lyrics")!;
  assert.deepEqual([args.bvid, args.cid, (args.options as { title: string }).title], [song(2).bvid, 90, "歌2"]);
  assert.deepEqual(await run(state, "music"), ["get_cached_video_pages", "resolve_lyrics"]);
  for (const [saved, choice] of [["human:en", english], ["ai:ai-zh", ai]] as const) {
    assert.deepEqual(await run(state, saved), ["get_cached_video_pages", "get_subtitle_lines", "list_subtitles"]);
    const { language, ai: generated } = h.calls.find(call => call.command === "get_subtitle_lines")!.args;
    assert.deepEqual([language, generated], [choice.language, choice.ai]);
  }
  cached = { [song(2).bvid]: pages(2) }; assert.deepEqual(await run(), ["get_cached_video_pages"]);
  cached = {};
  for (const count of [0, 2, 1]) {
    meta = pages(count);
    assert.deepEqual(await run(), count === 1 ? [...automatic, "get_video_meta"].sort() : ["get_cached_video_pages", "get_video_meta"]);
    assert.deepEqual(h.calls.find(call => call.command === "get_video_meta")!.args, { bvid: song(2).bvid });
    if (count === 1) assert.equal(h.calls.find(call => call.command === "resolve_lyrics")!.args.cid, 90);
  }
  assert.deepEqual(await run({ ...state, account: { ...state.account, health: "restricted" } }), []);
  assert.deepEqual(await run(playing({ currentIndex: 2 })), []);
  assert.equal(certainNext(playing({ currentIndex: 2, loopMode: "list" }))?.bvid, song(1).bvid);
  const shuffled = playing({ shuffle: true, randomRemaining: [1, 2] });
  cached = { [song(3).bvid]: pages(1) };
  assert.deepEqual(await run(shuffled), automatic);
  assert.deepEqual(h.calls[0].args, { bvids: [song(3).bvid] });
  assert.ok(h.calls.slice(1).every(call => call.args.bvid === song(3).bvid));
  assert.deepEqual(shuffled.playbackQueue.randomRemaining, [1, 2]);
  assert.deepEqual(await run(playing({ shuffle: true, randomRemaining: [], loopMode: "list" })), []);
  const { collection } = await import("./helpers/collections.ts");
  const [first, second] = state.playbackQueue.queue;
  const group = { ...second, collection: { data: collection(2), memberIndex: 0, remaining: [1], playedCount: 0, unitCharged: false, chargedUnits: [] } };
  for (const entries of [[first, first], [first, group], [group, first]]) assert.deepEqual(await run(playing({ queue: entries })), []);
  const currentPages = pages(2).pages.map(page => ({ ...page, durationSeconds: page.duration }));
  assert.deepEqual(await run({ ...state, playbackSession: { ...state.playbackSession, currentPages } }), []);
  assert.equal(certainNext(playing({ shuffle: true })), undefined);
  assert.equal(certainNext(playing({ loopMode: "single" })), undefined);
  assert.equal(certainNext(state)?.bvid, song(2).bvid);
});

function queueNextSong(h: ReturnType<typeof setup>) {
  const song = { bvid, title: "合成曲", uploader: "", thumbnailUrl: "", durationSeconds: 80 };
  const queue = h.store.actions.playbackQueue;
  queue.replaceQueue([{ ...song, bvid: "BV0000000001" }, song]);
  queue.selectIndex(0, false, null);
  h.store.actions.pages.remember(bvid, { videos: 1, pages: [{ cid, page: 1, part: "", duration: 80 }] });
  return queue;
}

test("切到已准备的歌曲时小窗复用字幕和正式歌词请求", async () => {
  const h = setup({ choices: [human], music: outcome("none") });
  const queue = queueNextSong(h);
  await prepareNextLyrics(h.invoke, h.store.getState());
  queue.selectIndex(1, false, null);
  const result = await h.find();
  assert.equal(result?.lines[0].text, "字幕 zh-CN");
  assert.deepEqual(h.commands().sort(), ["get_subtitle_lines", "list_subtitles", "resolve_lyrics"]);
});

test("预取遇到临时错误，切歌到小窗时立即重取正式歌词或失败的人工字幕", async () => {
  for (const failOnce of ["resolve_lyrics", "get_subtitle_lines"]) {
    const music = failOnce === "resolve_lyrics";
    const h = setup({ failOnce, music: outcome(music ? "auto" : "none"), choices: music ? [] : [human, ai] });
    const queue = queueNextSong(h);
    await prepareNextLyrics(h.invoke, h.store.getState());
    const before = h.calls.length;
    queue.selectIndex(1, false, null);
    const result = await h.find();
    assert.equal(result?.lines[0].text, music ? "歌词一" : "字幕 zh-CN");
    const retried = h.calls.slice(before).filter(call => call.command === failOnce);
    assert.equal(retried.length, 1);
    if (!music) assert.equal(retried[0].args.language, human.language);
    assert.ok(h.shown.every(text => !text?.includes("失败")));
  }
});

test("预取歌词或字幕受限后，切歌到小窗时不再次请求受限来源", async () => {
  for (const restricted of ["resolve_lyrics", "get_subtitle_lines"]) {
    const music = restricted === "resolve_lyrics";
    const h = setup({ fail: music ? "" : restricted, music: music ? { ...outcome("blocked"), lyrics: null } : outcome("none"), choices: music ? [] : [human, ai] });
    h.store.actions.account.applyView({ ...h.store.getState().account, generation: 42 });
    const queue = queueNextSong(h);
    const preparing = prepareNextLyrics(h.invoke, h.store.getState());
    if (music) await preparing;
    else await assert.rejects(preparing, /字幕请求受限/);
    queue.selectIndex(1, false, null);
    assert.equal(await h.find(), null);
    assert.equal(h.commands().filter(command => command === restricted).length, 1);
    assert.ok(h.shown.every(text => text === undefined));
  }
});

test("小窗歌词去掉首尾音符，只有符号的当空行", () => {
  for (const [text, expected] of [["♪ 发如雪 ♪", "发如雪"], ["♫～ La la ～♫", "La la"], ["🎵 你好 🎶", "你好"], ["♪♪♪", ""], ["……", ""], ["(Oh) 你好 #1", "(Oh) 你好 #1"], ["", ""]]) assert.equal(lyricText(text), expected);
});

test("字幕受限后立即停止，换账号之前不再自动请求", async () => {
  const h = setup({ choices: [human, ai], fail: "list_subtitles" });
  assert.equal(await h.find(), null);
  assert.deepEqual(h.commands(), ["list_subtitles", "resolve_lyrics"]);
  const next = setup({ choices: [human] });
  assert.equal(await next.find(), null);
  assert.deepEqual(next.commands(), ["resolve_lyrics"]);
  const limited = setup({ choices: [human, ai], fail: "get_subtitle_lines" });
  limited.store.actions.account.applyView({ ...limited.store.getState().account, generation: 1 });
  assert.equal(await limited.find(), null);
  assert.deepEqual(limited.commands(), ["list_subtitles", "resolve_lyrics", "get_subtitle_lines"]);
});

test("小窗当前歌曲临时失败 3 秒后重试，受限、切歌、关歌词或关闭小窗都不重试", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const advance = async (ms: number) => { t.mock.timers.tick(ms); await new Promise(setImmediate); };
  for (const mode of ["music", "subtitle", "blocked", "switch", "disable", "stop"]) {
    const command = mode === "subtitle" ? "get_subtitle_lines" : "resolve_lyrics";
    const h = setup({
      failOnce: mode === "blocked" ? "" : command,
      choices: mode === "subtitle" ? [human] : [],
      music: mode === "blocked" ? { ...outcome("blocked"), lyrics: null } : outcome(mode === "subtitle" ? "none" : "auto"),
    });
    const target = Object.assign(new EventTarget(), { localStorage: { getItem: () => null } });
    const sent: (string | undefined)[] = [];
    const session = startMiniLyrics({ invoke: h.invoke, window: target as unknown as Window, readStore: () => h.store,
      send: lyrics => sent.push(lyrics?.lines[0].text) });
    const change = (id: string) => target.dispatchEvent(Object.assign(new Event("bili-track-changed"), { detail: { bvid: id, cid } }));
    const requests = () => h.calls.filter(call => call.command === command).map(call => call.args.bvid);
    const next = "BV0000000003";
    change(bvid);
    await new Promise(setImmediate);
    await advance(2999);
    assert.deepEqual(requests(), [bvid], mode);
    assert.deepEqual(sent, [], mode);
    if (mode === "switch") change(next);
    if (mode === "disable") session.setEnabled(false);
    if (mode === "stop") session.stop();
    await advance(1);
    const retry = mode === "music" || mode === "subtitle";
    const expected = retry ? [bvid, bvid] : mode === "switch" ? [bvid, next] : [bvid];
    assert.deepEqual(requests(), expected, mode);
    const text = mode === "subtitle" ? "字幕 zh-CN" : retry || mode === "switch" ? "歌词一" : undefined;
    assert.equal(sent.at(-1), text, mode);
    assert.ok(sent.every(row => row === text), mode);
    await advance(3000);
    assert.deepEqual(requests(), expected, mode);
    if (mode !== "stop") session.stop();
  }
});

test("只在开关打开时匹配；切歌先清空，迟到的结果不送出", async () => {
  const h = setup(), target = Object.assign(new EventTarget(), { localStorage: { getItem: () => null as string | null } });
  const sent: unknown[] = [], waiting: { bvid: string; resolve(value: unknown): void }[] = [];
  const session = startMiniLyrics({ invoke: h.invoke, window: target as unknown as Window, readStore: () => h.store, send: payload => { sent.push(payload); },
    find: (({ bvid, emit }: { bvid: string; emit(value: unknown): void }) => { waiting.push({ bvid, resolve: emit }); return Promise.resolve(); }) as unknown as typeof findMiniLyrics });
  const change = (bvid: string) => target.dispatchEvent(Object.assign(new Event("bili-track-changed"), { detail: { bvid, cid: bvid ? 1 : 0 } }));
  assert.deepEqual([sent, waiting.length], [[], 0]);
  change("BV1"); change("BV1"); change("BV2");
  assert.deepEqual(waiting.map(item => item.bvid), ["BV1", "BV2"]);
  waiting[0].resolve("旧"); waiting[1].resolve("新"); await new Promise(setImmediate);
  assert.deepEqual(sent, ["新"]);
  session.setEnabled(false); change("BV3");
  assert.deepEqual(sent, ["新", null]);
  assert.equal(waiting.length, 2); assert.equal(sent.at(-1), null);
  session.setEnabled(true);
  assert.equal(waiting[2].bvid, "BV3");
  session.stop(); waiting[2].resolve("停了以后"); change("BV4"); await new Promise(setImmediate);
  assert.equal(waiting.length, 3); assert.equal(sent.at(-1), null);
});

test("localStorage 属性拒绝访问时仍可启动小窗歌词", () => {
  const h = setup(), target = new EventTarget();
  Object.defineProperty(target, "localStorage", { get() { throw new DOMException("访问受限", "SecurityError"); } });
  const session = startMiniLyrics({ invoke: h.invoke, window: target as unknown as Window, readStore: () => h.store, send() {} });
  session.stop();
});
