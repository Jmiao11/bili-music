import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeLineIndexAt, buildLineWordRanges, chineseUnits, computeWordProgress, detectLyricSource, extractCandidateDisplay,
  formatCandidateDuration, formatLyricsSearchKeyword, isWordSyncReliable, lyricSourceLabel, mergeLyricsCandidates,
  resolveEffectiveMatchInfo, groupTimedWords, lyricPhrases, lyricRows, splitPlainLyrics,
} from "../ui/features/immersive/lyric-timeline.ts";
import { characters, phrases, displayLyrics, displayPlain, automaticSubtitle, chineseSubtitle, choiceId, pairTranslations, textLanguage, translateLyrics } from "../ui/features/immersive/subtitles.ts";
import { parseLocalTrackIdentity } from "../ui/shared/track-utils.ts";
import { publishLyricFrame, readLyricFrame, resetLyricFrame, subscribeLyricFrame } from "../ui/features/immersive/lyric-frame.ts";

test("candidate titles keep meaningful text and separate independent version markers", () => {
  assert.deepEqual(extractCandidateDisplay("晴天【官方MV】 (Live) [吉他版]"), { cleanName: "晴天", versionTags: ["Live", "吉他版"] });
  assert.deepEqual(extractCandidateDisplay("Alive (Cover)"), { cleanName: "Alive", versionTags: ["翻唱"] });
  assert.equal(extractCandidateDisplay("Live").cleanName, "Live");
  assert.equal(extractCandidateDisplay("现场的风").cleanName, "现场的风");
  assert.equal(formatCandidateDuration(225.5), "3:45");
  assert.equal(formatCandidateDuration(-1), "");
  assert.equal(detectLyricSource(""), "unknown");
  assert.equal(detectLyricSource("123"), "vkeys");
  assert.equal(detectLyricSource("123", "lrclib"), "lrclib");
  assert.equal(detectLyricSource("netease-123"), "netease");
  assert.equal(lyricSourceLabel(detectLyricSource("a", "import")), "导入");
  assert.equal(lyricSourceLabel("unknown"), "");
});

test("merging keeps priority, all IDs and sources without bridging dissimilar durations or versions", () => {
  const item = { songId: "1", name: "晴天 (Live) (Remix)", singer: "Jay", duration: 225 };
  const other = { songId: "lrclib-2", name: "晴天【REMIX】【现场】", singer: " JAY ", duration: 228 };
  const merged = mergeLyricsCandidates([item, other, item, { ...item, songId: "3", duration: 222 },
    { ...item, songId: "4", name: "晴天" }, { ...item, songId: "5", singer: "其他" }]);
  assert.equal(merged.length, 4);
  assert.equal(merged[0].rawName, item.name);
  assert.equal(merged[0].name, "晴天");
  assert.deepEqual(merged[0].songIds, ["1", "lrclib-2"]);
  assert.deepEqual(merged[0].sources, ["vkeys", "lrclib"]);
  assert.equal(merged[0].metadata, "Jay · 3:45 · QQ 音乐 · LRCLIB");
  const unknown = { ...item, duration: 0 };
  assert.deepEqual(mergeLyricsCandidates([unknown, unknown, { ...unknown, songId: "2" }, other]).map(c => c.songIds),
    [["1", "lrclib-2"], ["2"]]);
});

const lines = [
  { time: 1, text: "前" },
  { time: 1, text: "你好", words: [{ time: 1, text: "你" }, { time: 2, text: "好" }] },
  { time: 15, text: "尾" },
];

test("legacy lyrics infer sync, source and calibration without asserting confirmed identity", () => {
  const info = resolveEffectiveMatchInfo({ song_id: "lrclib-1", lyrics: { hasLyric: true, lines, lrc: "", trans: "" } }, 250);
  assert.equal(info.identity.state, "unknown");
  assert.equal(info.sync, "word");
  assert.equal(info.source, "lrclib");
  assert.equal(info.userCalibrated, true);
  assert.equal(resolveEffectiveMatchInfo(undefined).timeScale, 1);
  assert.equal(resolveEffectiveMatchInfo({ status: "plain" }).sync, "plain");
  const normalized = resolveEffectiveMatchInfo({ matchInfo: { ...info, source: "new-source", timeScale: NaN } });
  assert.deepEqual(normalized, { ...info, source: "new-source", timeScale: 1 });
});

test("original-song word sync requires calibration for drifting versions", () => {
  const info = resolveEffectiveMatchInfo(null);
  info.recording = "originalSong";
  assert.equal(isWordSyncReliable([], info, true), false);
  assert.equal(isWordSyncReliable(lines, null, false), true);
  assert.equal(isWordSyncReliable(lines, { ...info, timeScale: 1.01 }, false), true);
  assert.equal(isWordSyncReliable(lines, { ...info, timeScale: 1.05 }, false), false);
  for (const tag of ["cover", "aiCover", "speedChanged", "live"] as const) {
    const drift = { ...info, versionTags: [tag] };
    assert.equal(isWordSyncReliable(lines, drift, false), false);
    assert.equal(isWordSyncReliable(lines, drift, true), true);
    assert.equal(isWordSyncReliable(lines, { ...drift, recording: "sameRecording" }, false), true);
  }
});

test("scaled line and word boundaries prefer the final equal timestamp and cap trailing syllables", () => {
  assert.equal(activeLineIndexAt([], 100), -1);
  assert.equal(activeLineIndexAt(lines, 1.49, 2, -500), -1);
  assert.equal(activeLineIndexAt(lines, 1.5, 2, -500), 1);
  assert.equal(activeLineIndexAt(lines, 29.5, 2, -500), 2);
  assert.deepEqual(buildLineWordRanges(lines, -1), []);
  const ranges = buildLineWordRanges(lines, 1, 2, -500);
  assert.deepEqual(ranges, [{ text: "你", start: 1.5, end: 3.5 }, { text: "好", start: 3.5, end: 3.88 }]);
  assert.deepEqual(computeWordProgress(ranges, 1.5), [0, 0]);
  assert.deepEqual(computeWordProgress(ranges, 2.5), [0.5, 0]);
  assert.deepEqual(computeWordProgress(ranges, 3.5), [1, 0]);
  assert.deepEqual(computeWordProgress(ranges, 3.88), [1, 1]);
  const line = { time: 0, text: "a chorus", words: [{ time: 0, text: "a" }, { time: 0, text: "chorus" }] };
  assert.deepEqual(buildLineWordRanges([line], 0).map(word => word.end), [0.06, 1.8]);
  assert.equal(buildLineWordRanges([line, { time: 0.2, text: "next" }], 0)[1].end, 0.2);
  assert.deepEqual(splitPlainLyrics(" \r\n 第一段 \n\n第二段\n"), ["第一段", "", "第二段"]);
  assert.deepEqual(splitPlainLyrics(null), []);
});

test("frame notifications are synchronous, independent and cancellable", () => {
  const observed: number[] = [];
  const unsubscribe = subscribeLyricFrame(() => observed.push(readLyricFrame().activeIndex));
  publishLyricFrame({ activeIndex: 2, audioTime: 12, wordProgress: [0.5], playing: true });
  resetLyricFrame();
  unsubscribe();
  resetLyricFrame();
  assert.deepEqual(observed, [2, -1]);
  assert.deepEqual(readLyricFrame().wordProgress, []);
});

test("local track identity recognizes metadata, book quotes, separators and strips leading pipes", () => {
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "【4K官方MV】晴天 - 周杰伦", uploader: "搬运君", musicMetadata: { title: "晴天 (MV)", artist: "周杰伦" } }),
    { title: "晴天", artist: "周杰伦", source: "metadata" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "【4K60FPS】| 晴天 - 周杰伦", uploader: "搬运君" }),
    { title: "晴天 - 周杰伦", artist: "", source: "parsed" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "希林娜依·高《没有人会来》官方MV", uploader: "作者" }),
    { title: "没有人会来", artist: "希林娜依·高", source: "parsed" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "【无损音质|纯音乐】《Verdurous Mountains（青山绿野）》-渡辺雅二" }),
    { title: "Verdurous Mountains（青山绿野）", artist: "渡辺雅二", source: "parsed" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "[Hi-Res + 5.1声道] 予以明日的花束 - 鸣潮先约电台 / YuShu… | DTS/Dolby Atmos杜比环绕全景声试音音频可视化" }),
    { title: "[Hi-Res + 5.1声道] 予以明日的花束 - 鸣潮先约电台 / YuShu… | DTS/Dolby Atmos杜比环绕全景声试音音频可视化", artist: "", source: "raw" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "016. 你和我 - 小歪-黄奕晨、樊音悦动", isMultiPage: true }),
    { title: "你和我", artist: "小歪-黄奕晨、樊音悦动", source: "parsed" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "[MV] ABM - 鬼帰・羌羌水越来 (feat. 音街鳗)" }),
    { title: "鬼帰・羌羌水越来 (feat. 音街鳗)", artist: "ABM", source: "parsed" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "太好听了！《晴天》", uploader: "分享君" }),
    { title: "晴天", artist: "", source: "parsed" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "曲目1" }),
    { title: "曲目1", artist: "", source: "raw" },
  );
  assert.deepEqual(
    parseLocalTrackIdentity({ title: "分P 1-1", isMultiPage: true }),
    { title: "分P 1-1", artist: "", source: "raw" },
  );
  assert.equal(formatLyricsSearchKeyword("| 晴天", "周杰伦"), "晴天 周杰伦");
  assert.equal(formatLyricsSearchKeyword("晴天 周杰伦", "周杰伦"), "晴天 周杰伦");
  assert.equal(formatLyricsSearchKeyword("【4K】| 稻香", ""), "稻香");
  assert.equal(formatLyricsSearchKeyword("晴天 - 周杰伦", ""), "晴天 周杰伦");
  const parsedPipe = parseLocalTrackIdentity({ title: "【4K】| 稻香" });
  assert.equal(formatLyricsSearchKeyword(parsedPipe.title, parsedPipe.artist), "稻香");
});

test("外语歌先用原文字幕；拿不准原文是什么语言时只用中文", () => {
  const row = (id: string) => ({ language: id.split(":")[1], label: "", ai: id.startsWith("ai:") });
  const pick = (ids: string[], title: string, lyrics: string[] = []) => {
    const choice = automaticSubtitle(ids.map(row), { title, lyrics });
    return choice && choiceId(choice);
  };
  assert.equal(pick(["human:zh-CN", "human:ja"], "紅蓮華"), "human:ja");
  assert.equal(pick(["human:zh-CN", "human:en"], "Hello"), "human:en");
  assert.equal(pick(["human:zh-CN", "human:en"], "晴天"), "human:zh-CN");
  assert.equal(pick(["human:zh-CN", "human:en"], "晴天", ["故事的小黄花"]), "human:zh-CN");
  // 平台给中文歌配的几种 AI 译文不算证据，找到的歌词才算。
  assert.equal(pick(["ai:ai-zh", "ai:ai-en", "ai:ai-ja"], "Mojito"), "ai:ai-zh");
  assert.equal(pick(["ai:ai-zh", "ai:ai-en", "ai:ai-ja"], "Lemon", ["夢ならばどれほどよかったでしょう"]), "ai:ai-ja");
  assert.equal(pick(["human:en"], "晴天"), "human:en");
  for (const prefix of ["human:", "ai:ai-"]) {
    const ids = ["zh-Hant", "zh_TW", "zh-HK", "zh", "zh-CN", "zh-Hans"].map(code => prefix + code);
    assert.equal(pick(ids, "晴天"), prefix + "zh-CN");
    assert.equal(pick(ids.slice(0, 4), "晴天"), prefix + "zh");
    assert.equal(pick(ids.slice(0, 3), "晴天"), prefix + "zh-Hant");
    assert.equal(chineseSubtitle([...ids, prefix + "ja"].map(row))?.language, ids[4].split(":")[1]);
  }
  assert.equal(pick(["human:zh-TW", "ai:ai-zh-Hans"], "晴天"), "human:zh-TW");
  assert.equal(pick(["human:zh-TW", "human:zh-Hans", "human:ja"], "夜のうた"), "human:ja");
  assert.equal(pick([], "晴天"), undefined);
  assert.equal(chineseSubtitle([row("ai:ai-zh")]), undefined, "只有 AI 中文时可能是硬听出来的");
  assert.equal(chineseSubtitle([row("ai:ai-ja"), row("ai:ai-zh")])?.language, "ai-zh");
  assert.equal(pick(["ai:ai-zh"], "合成合集"), "ai:ai-zh");
  assert.equal(textLanguage(["猫の歌", "月亮代表我的心"]), "zh");
});

test("中文按时间配给原文：可以两句配一句，跨句、错开、只盖住一小半的不配", () => {
  const rows = [[0, 4], [5, 9], [10, 16], [17, 20], [21, 29]].map(([time, end], index) => ({ time, end, text: "line" + index }));
  const cue = (time: number, end: number, text: string) => ({ time, end, text });
  assert.deepEqual(pairTranslations(rows, [cue(.2, 4, "一"), cue(5, 13, "跨了两句"), cue(10, 13, "上半句"), cue(13.1, 16, "下半句"), cue(18.5, 20, "晚了一秒半"), cue(21, 23, "只有开头")]),
    ["一", "", "上半句 下半句", "", ""]);
  assert.deepEqual(pairTranslations([], [cue(0, 1, "空")]), []);
  const lines = [0, 5, 10, 15, 20, 25].map(time => ({ time, text: "la " + time }));
  const cues = lines.map(({ time }) => cue(time * 1.1 + 2, time * 1.1 + 5, "中" + time));
  assert.equal(translateLyrics(lines, cues, time => time), null);
  assert.equal(translateLyrics(lines, cues, time => time * 1.1 + 2)?.[3].translation, "中15");
  assert.equal(translateLyrics(lines, cues.slice(0, 4), time => time * 1.1 + 2), null);
});

test("繁简词组跨逐字时间边界，原文和时间不变", () => {
  const words = ["看", "著乾", "坤裡", "🌟的", "著", "作", "與後", "臺"].map((text, time) => ({ text, time }));
  const raw = [{ text: "看著乾坤裡🌟的著作與後臺", time: 0, words }];
  const [shown] = displayLyrics(raw);
  assert.equal(shown.text, "看着乾坤里🌟的著作与后台");
  assert.deepEqual(shown.words, ["看", "着乾", "坤里", "🌟的", "著", "作", "与后", "台"].map((text, time) => ({ text, time })));
  assert.equal(raw[0].words[1].text, "著乾");
  assert.deepEqual(displayPlain(["乾隆穿著乾淨的衣服", "著名的原著"]), ["乾隆穿着干净的衣服", "著名的原著"]);
  assert.equal([...characters].length % 2, 0);
  for (const pair of phrases.split("|")) {
    const [from, to] = pair.split(" ");
    assert.equal([...from].length, [...to].length, pair);
  }
});

test("中文歌夹着假名照样转简体，夹在里面的日文、韩文句子不动", () => {
  const song = ["你是我の夢", "看著雲裡的後臺", "夢を見て", "愛を歌う", "사랑해 愛", "Baby 我愛你", "後來", "陽光", "風聲", "歲月", "無聲"];
  const shown = ["你是我の梦", "看着云里的后台", "夢を見て", "愛を歌う", "사랑해 愛", "Baby 我爱你", "后来", "阳光", "风声", "岁月", "无声"];
  assert.deepEqual(displayPlain(song), shown);
  const lines = song.map((text, time) => ({ text, time, words: [{ text, time }] }));
  assert.deepEqual(displayLyrics(lines).map(line => [line.text, line.words?.[0].text]), shown.map(text => [text, text]));
  // 日文歌里只写汉字的句子，和日文、中文交替排的歌词，都不转。
  for (const text of [["夢を見て", "永遠", "君の声が聞こえる", "愛してる", "無限"], ["夢を見て", "做著夢", "愛を歌う", "歌唱愛"], ["사랑해", "愛", "하늘"], ["I love you", "Je t'aime"]]) assert.deepEqual(displayPlain(text), text);
});

test("日文和韩文整首保留汉字，中文翻译仍转简体", () => {
  for (const text of ["夢の続き", "하늘"]) {
    const lines = [{ time: 0, text }, { time: 1, text: "後臺", translation: "看著雲裡的夢" }];
    assert.deepEqual(displayLyrics(lines)[1], { time: 1, text: "後臺", translation: "看着云里的梦" });
    assert.deepEqual(displayPlain([text, "後臺"]), [text, "後臺"]);
  }
  const japanese = { language: "ja", label: "日本語", ai: false };
  assert.equal(displayLyrics([{ time: 1, text: "夢" }], japanese)[0].text, "夢");
});

test("lines wrap between phrases, then between words, and never before a particle or closing mark", () => {
  assert.deepEqual(lyricPhrases("我们沿着 没有名字的路"), [["我们沿着 "], ["没有名字的路"]]);
  assert.deepEqual(lyricPhrases("under the quiet lights"), [["under the quiet lights"]]);
  const long = "慢慢走过那条安静的海边小路（晚安）", [units] = lyricPhrases(long);
  assert.equal(units.join(""), long);
  assert.ok(units.length > 3);
  assert.ok(units.every(unit => !/^[的了）]/u.test(unit) && !/（$/u.test(unit)), units.join("|"));
  assert.ok(lyricPhrases("静かな海辺の道をゆっくり歩いていく")[0].every(unit => !/^[をの]/u.test(unit)));
});

test("timed words fall into the same phrases and units as the plain line", () => {
  const words = ["慢", "慢", "走", "过", "那条", "安静", "的", "海边", "小", "路 ", "说", "晚安"], text = words.join("");
  const plain = lyricPhrases(text).map(units => units.join("")), grouped = groupTimedWords(words);
  assert.deepEqual(grouped.flat(2), words.map((_, index) => index), "every word is placed once, in order");
  assert.deepEqual(grouped.map(units => units.flat().map(at => words[at]).join("")), plain);
  // 一个单词拆成几段唱时，不会从单词中间换行。
  assert.deepEqual(groupTimedWords(["beau", "ti", "ful ", "night"]), [[[0, 1, 2]], [[3]]]);
});

test("only the title, credits and long pauses change how a line is laid out", () => {
  const at = (time: number, text: string) => ({ time, text });
  const rows = lyricRows([
    at(0, "海盐与汽水 - 小岛广播站"), at(3, "词：林见川"), at(6, "Produced by Mina"), at(20, "灯一盏一盏慢下来"), at(24, "她说：晚一点也没关系"),
    at(28, "反正夏天还很长"), at(60, "把窗户再开大一点"), at(66, "录音：小岛"),
  ]);
  assert.deepEqual(rows.map(row => row.credit), [true, true, true, false, false, false, false, true]);
  assert.deepEqual(rows.map(row => row.stanza), [false, false, false, true, false, false, true, true]);
  assert.deepEqual(lyricRows([]), []);
});

test("without a Chinese dictionary lines still avoid breaking inside common words", () => {
  for (const [line, expected] of [
    ["小船在安静的海面上慢慢漂远", ["小船", "在安静的", "海面上慢慢漂远"]],
    ["现在我们还是没有离开这座岛", ["现在", "我们", "还是", "没有离开", "这座岛"]],
    ["灯塔（晚安）亮着，我还不想睡", ["灯塔", "（晚安）", "亮着，", "我", "还", "不", "想睡"]],
  ] as const) assert.deepEqual(chineseUnits(line), expected);
  // 换成单字切分的环境时走这条路，文字不增不减。
  const segmenter = Intl.Segmenter.prototype.segment;
  Intl.Segmenter.prototype.segment = function (text) { return [...text].map(segment => ({ segment })) as unknown as Intl.Segments; };
  try { assert.deepEqual(lyricPhrases("小船在安静的海面上慢慢漂远"), [["小船", "在安静的", "海面上慢慢漂远"]]); }
  finally { Intl.Segmenter.prototype.segment = segmenter; }
});
