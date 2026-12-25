import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationStore } from "../ui/store/app-state.ts";

// lyrics.ts 等模块在加载时读取浏览器环境；这里只用到其中的纯函数。
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { __TAURI__: { core: { invoke: async () => null } } }), document: { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {}, documentElement: { dataset: {}, style: { setProperty() {} } } } });
const { findMiniLyrics, startMiniLyrics } = await import("../ui/mini/mini-lyrics.ts");
import { lyricText } from "../ui/mini/view-model.ts";

const bvid = "BV1234567890", cid = 11;
const line = (time: number, text: string) => ({ time, text });
const outcome = (status: string, state: "confirmed" | "pending" | "unknown" = "confirmed") => ({
  status, song_id: "q1", song_name: "歌", singer: "人", offset_ms: 300, used_keyword: "", candidates: [],
  lyrics: status === "none" ? null : { lrc: "", trans: "", hasLyric: true, lines: [line(1, "歌词一")] },
  matchInfo: { identity: state === "pending" ? { state, bestCandidate: {} } : { state }, recording: "sameRecording", sync: "line", timeScale: 1.02, versionTags: [], evidence: [], source: "vkeys" },
});
const human = { language: "zh-CN", label: "中文", ai: false }, english = { language: "en", label: "English", ai: false }, ai = { language: "ai-zh", label: "中文（自动生成）", ai: true };

function setup({ music = outcome("none") as unknown, choices = [] as unknown[], stored = {} as Record<string, string>, fail = "" } = {}) {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  let origin = 0;
  const store = createApplicationStore({ invoke: async () => { throw Error("unexpected"); }, setTimeout: () => 0, clearTimeout() {}, report() {} });
  const invoke = (async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === fail) throw Error("字幕请求受限");
    if (command === "resolve_lyrics") return music;
    if (command === "list_subtitles") return { needLogin: false, choices };
    return [{ time: origin + 2, end: origin + 4, text: args.ai ? "AI 字幕" : `字幕 ${args.language}` }, { time: origin + 10, end: origin + 12, text: "第二句" }];
  }) as CommandInvoke;
  const storage = { getItem: (key: string) => stored[key] ?? null };
  const find = () => findMiniLyrics({ invoke, storage, readStore: () => store, bvid, cid, valid: () => true });
  return { calls, store, invoke, find, offset(value: number) { origin = value; }, commands: () => calls.map(call => call.command) };
}

test("已确认的歌词直接用，不再请求字幕；倍率和偏移一起带上", async () => {
  for (const status of ["auto", "bound"]) {
    const h = setup({ music: outcome(status), choices: [human] });
    assert.deepEqual(await h.find(), { lines: [line(1, "歌词一")], timeScale: 1.02, offsetMs: 300, ai: false });
    assert.deepEqual(h.commands(), ["resolve_lyrics"]);
    assert.equal(h.calls[0].args.force, false);
  }
});

test("拿不准时先用人工字幕，没有才用带标记的 AI 字幕", async () => {
  for (const music of [outcome("candidates", "pending"), outcome("auto", "pending"), outcome("plain"), outcome("none")]) {
    const h = setup({ music, choices: [ai, english, human] }), found = await h.find();
    assert.equal(found?.ai, false);
    // 两句之间空得久，补一个空行回到歌名；最后一句结束后也一样。
    assert.deepEqual(found?.lines, [line(2, "字幕 zh-CN"), line(4, ""), line(10, "第二句"), line(12, "")]);
    assert.deepEqual(h.commands(), ["resolve_lyrics", "list_subtitles", "get_subtitle_lines"]);
  }
  const h = setup({ choices: [ai] }), found = await h.find();
  assert.equal(found?.ai, true); assert.equal(found?.lines[0].text, "AI 字幕");
  assert.equal(h.commands().filter(command => command === "list_subtitles").length, 1);
  assert.equal(await setup().find(), null);
});

test("手动选过的来源排在最前；纯音乐不用 AI 字幕", async () => {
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
  const music = { ...outcome("skip"), lyrics: null };
  assert.equal(await setup({ music, choices: [ai] }).find(), null);
  assert.equal((await setup({ music, choices: [human] }).find())?.ai, false);
});

test("小窗歌词去掉首尾音符，只有符号的当空行", () => {
  for (const [text, expected] of [["♪ 发如雪 ♪", "发如雪"], ["♫～ La la ～♫", "La la"], ["🎵 你好 🎶", "你好"], ["♪♪♪", ""], ["……", ""], ["(Oh) 你好 #1", "(Oh) 你好 #1"], ["", ""]]) assert.equal(lyricText(text), expected);
});

test("字幕受限后立即停止，换账号之前不再自动请求", async () => {
  const h = setup({ choices: [human, ai], fail: "list_subtitles" });
  assert.equal(await h.find(), null);
  assert.deepEqual(h.commands(), ["resolve_lyrics", "list_subtitles"]);
  const next = setup({ choices: [human] });
  assert.equal(await next.find(), null);
  assert.deepEqual(next.commands(), ["resolve_lyrics"]);
});

test("只在开关打开时匹配；切歌先清空，迟到的结果不送出", async () => {
  const h = setup(), target = Object.assign(new EventTarget(), { localStorage: { getItem: () => null as string | null } });
  const sent: unknown[] = [], waiting: { bvid: string; resolve(value: unknown): void }[] = [];
  const session = startMiniLyrics({ invoke: h.invoke, window: target as unknown as Window, readStore: () => h.store, send: payload => { sent.push(payload); },
    find: (({ bvid }: { bvid: string }) => new Promise(resolve => waiting.push({ bvid, resolve }))) as unknown as typeof findMiniLyrics });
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
