import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDisplayTrack, displaySongTitle, isGenericPart, normalizeDisplayTitle, parseLocalTrackIdentity, playingIdentity, songTitle } from "../ui/shared/track-utils.ts";
import { libraryFilterTerms, libraryTitleParts, matchesLibraryTerms } from "../ui/features/library/library-entry.ts";
import { parseDisplayTitle } from "../ui/features/home/discover-content.ts";
import { computeVirtualRange } from "../ui/features/tracks/virtual-window.ts";

test("normalizeDisplayTitle converts only Unicode Mathematical Alphanumeric Symbols U+1D400-U+1D7FF", () => {
  // Bold, Italic, Script, Fraktur, Sans-Serif, Monospace, Bold Digits
  assert.equal(normalizeDisplayTitle("𝐀𝐁𝐂 𝑎𝑏𝑐 𝓢𝓬𝓻𝓲𝓹𝓽 𝔉𝔯𝔞𝔨𝔱𝔲𝔯 𝚂𝚊𝚗𝚜 𝟏𝟐𝟑"), "ABC abc Script Fraktur Sans 123");
  assert.equal(normalizeDisplayTitle("𝐋𝐨-𝐅𝐢 𝐁𝐞𝐚𝐭𝐬 𝟐𝟎𝟐𝟔"), "Lo-Fi Beats 2026");

  // Other Unicode characters MUST remain untouched
  const untouched = [
    "ＡＢＣ１２３", // fullwidth ASCII
    "①②③ ²³ ½", // circled, superscripts, vulgar fractions
    "ﬁﬂ ﬀ", // Latin ligatures
    "夜曲・星屑カフェ", // CJK + katakana + middle dot
    "Café naïve résumé 🎵✨", // accented Latin + emoji
    "ℝ ℂ ℕ ℤ", // Letterlike Symbols (U+2100–U+214F, outside U+1D400–U+1D7FF)
  ];
  for (const sample of untouched) {
    assert.equal(normalizeDisplayTitle(sample), sample, `must not alter: ${sample}`);
  }
});

test("in-library search matches mathematical alphanumeric titles without mutating raw titles", () => {
  const rawTitle = "𝐋𝐨𝐯𝐞 𝐒𝐨𝐧𝐠 夜曲";
  const terms = libraryFilterTerms("love song");
  assert.equal(matchesLibraryTerms(terms, rawTitle, "作者"), true);
  const parts = libraryTitleParts(rawTitle, terms);
  assert.equal(parts.map(part => part.text).join(""), "Love Song 夜曲");
  assert.equal(parts.some(part => part.match && part.text.toLowerCase() === "love"), true);
  assert.equal(rawTitle, "𝐋𝐨𝐯𝐞 𝐒𝐨𝐧𝐠 夜曲");
});

test("home discover parseDisplayTitle normalizes mathematical alphanumeric titles", () => {
  const parsed = parseDisplayTitle("【Official MV】𝐌𝐢𝐝𝐧𝐢𝐠𝐡𝐭 𝐃𝐫𝐞𝐚𝐦", "UP主");
  assert.equal(parsed.title, "Midnight Dream");
});

test("computeVirtualRange returns null below threshold or without viewport height and windows 1500 rows", () => {
  const makeHost = (scrollTop: number, clientHeight: number) => ({
    scrollTop,
    clientHeight,
    querySelector: () => null,
    getBoundingClientRect: () => ({ top: 0, height: 0 }),
  }) as unknown as HTMLElement;

  const small = makeHost(0, 500);
  assert.equal(computeVirtualRange(small, small, 80), null);
  const zeroHeight = makeHost(0, 0);
  assert.equal(computeVirtualRange(zeroHeight, zeroHeight, 1500), null);

  const topHost = makeHost(0, 600);
  const winTop = computeVirtualRange(topHost, topHost, 1500)!;
  assert.ok(winTop);
  assert.equal(winTop.start, 0);
  assert.ok(winTop.end > 20 && winTop.end < 50, `expected small window at top, got end=${winTop.end}`);

  const midHost = makeHost(44 * 500, 600);
  const winMid = computeVirtualRange(midHost, midHost, 1500)!;
  assert.ok(winMid);
  assert.equal(winMid.rowHeight, 44);
  assert.equal(winMid.start, 488);
  assert.ok(winMid.end > 510 && winMid.end < 550);
});

test("MV labels stay out of displayed song names and remain available to matching", () => {
  const raw = "希林娜依·高《没有人会来》官方MV";
  assert.equal(displaySongTitle(raw), "希林娜依·高《没有人会来》");
  assert.equal(normalizeDisplayTitle(raw), raw);
  assert.equal(displaySongTitle("没有人会来 (Official MV)"), "没有人会来");
  assert.equal(displaySongTitle("【MV】没有人会来"), "没有人会来");
  assert.equal(displaySongTitle("AMV / MVision"), "AMV / MVision");
  assert.equal(displaySongTitle("MV"), "MV");
  assert.deepEqual(parseDisplayTitle(raw).tags, ["MV"]);
});

test("playing titles split only with evidence and otherwise equal the full list title", () => {
  // [视频标题, UP 主, 列表标题, 播放中歌名, 歌手]
  const split: [string, string, string, string, string][] = [
    ["希林娜依·高《没有人会来》官方MV", "", "希林娜依·高《没有人会来》", "没有人会来", "希林娜依·高"],
    ["周杰伦《晴天》", "", "周杰伦《晴天》", "晴天", "周杰伦"],
    ["晴天 - 周杰伦", "周杰伦", "晴天 - 周杰伦", "晴天", "周杰伦"],
    ["周杰伦 - 晴天", "周杰伦", "周杰伦 - 晴天", "晴天", "周杰伦"],
    ["YOASOBI - アイドル", "Ayase / YOASOBI", "YOASOBI - アイドル", "アイドル", "YOASOBI"],
    ["【Hi-Res】周杰伦《稻香》", "", "周杰伦《稻香》", "稻香", "周杰伦"],
    ["[MV] ABM - 鬼帰・羌羌水越来 (feat. 音街鳗)", "", "ABM - 鬼帰・羌羌水越来 (feat. 音街鳗)", "鬼帰・羌羌水越来 (feat. 音街鳗)", "ABM"],
    ["016. 你和我 - 小歪-黄奕晨、樊音悦动", "", "016. 你和我 - 小歪-黄奕晨、樊音悦动", "你和我", "小歪-黄奕晨、樊音悦动"],
    ["《哪吒2》片尾曲《就这样被你征服》", "", "《哪吒2》片尾曲《就这样被你征服》", "就这样被你征服", ""],
    ["大鱼海棠 印象曲《大鱼》周深 完整版 高音质", "", "大鱼海棠 印象曲《大鱼》周深 完整版 高音质", "大鱼", ""],
    ["《孤勇者》- 陈奕迅 《英雄联盟：双城之战》中文主题曲", "", "《孤勇者》- 陈奕迅 《英雄联盟：双城之战》中文主题曲", "孤勇者", "陈奕迅"],
    ["陈奕迅《孤勇者》《英雄联盟：双城之战》主题曲", "", "陈奕迅《孤勇者》《英雄联盟：双城之战》主题曲", "孤勇者", "陈奕迅"],
  ];
  for (const [title, uploader, list, song, artist] of split) {
    assert.equal(displaySongTitle(title), list, title);
    assert.deepEqual(parseLocalTrackIdentity({ title, uploader }), { title: song, artist, source: "parsed" }, title);
  }
  // 歌手与歌名无法区分、只有作品名、或带版本说明时不拆。
  const whole: [string, string, string][] = [
    ["周杰伦 - 晴天", "某音乐搬运", "周杰伦 - 晴天"],
    ["晴天 - 周杰伦", "某音乐搬运", "晴天 - 周杰伦"],
    ["【动态歌词】周杰伦 - 晴天", "歌词站", "周杰伦 - 晴天"],
    ["01. 周杰伦 - 晴天.mp3", "", "01. 周杰伦 - 晴天.mp3"],
    ["初音ミク - 千本桜", "某搬运", "初音ミク - 千本桜"],
    ["T-ara - Roly-Poly", "", "T-ara - Roly-Poly"],
    ["Jay-Z - 99 Problems", "", "Jay-Z - 99 Problems"],
    ["小缘 feat. Hanser - 破晓", "", "小缘 feat. Hanser - 破晓"],
    ["一人之下 | 周深", "", "一人之下 | 周深"],
    ["【无损】《流浪地球》主题曲 带着地球去流浪 - 刘欢", "", "《流浪地球》主题曲 带着地球去流浪 - 刘欢"],
    ["【完整版】孙燕姿 - 遇见《向左走向右走》电影主题曲", "", "孙燕姿 - 遇见《向左走向右走》电影主题曲"],
    ["我和我的祖国（《我和我的祖国》电影推广曲）- 王菲", "", "我和我的祖国（《我和我的祖国》电影推广曲）- 王菲"],
    ["《红豆》《遇见》双曲连播", "", "《红豆》《遇见》双曲连播"],
    ["【周深】《大鱼》现场版 | 歌手2020", "", "【周深】《大鱼》现场版 | 歌手2020"],
    ["《起风了》翻唱 cover 买辣椒也用券", "", "《起风了》翻唱 cover 买辣椒也用券"],
    ["【4K60FPS】| 晴天 - 周杰伦", "", "晴天 - 周杰伦"],
    ["【4K官方MV】晴天 - 周杰伦", "", "晴天 - 周杰伦"],
    ["【4K】| 稻香", "", "稻香"],
    ["晴天（cover：周杰伦）", "", "晴天（cover：周杰伦）"],
    ["【1小时循环】晴天 - 周杰伦", "", "【1小时循环】晴天 - 周杰伦"],
    ["1989", "", "1989"],
    ["22 - Taylor Swift", "", "22 - Taylor Swift"],
    ["YOASOBI「アイドル」Official Music Video", "", "YOASOBI「アイドル」"],
  ];
  for (const [title, uploader, list] of whole) {
    assert.equal(displaySongTitle(title), list, title);
    const identity = parseLocalTrackIdentity({ title, uploader });
    assert.equal(identity.title, list, title);
    assert.equal(identity.artist, "", title);
  }
});

test("歌手已经显示时，歌名里不再重复写歌手和序号；没把握就保留原标题", () => {
  const song = (title: string, artist: string) => songTitle({ title: "视频标题", uploader: "某音乐搬运", musicMetadata: { title, artist } as CommandContract.TrackSnapshot["musicMetadata"] });
  assert.equal(song("031.周杰伦-不能说的秘密", "周杰伦"), "不能说的秘密");
  assert.equal(song("不能说的秘密 - 周杰伦", "周杰伦"), "不能说的秘密");
  assert.equal(song("【4K】周杰伦、杨瑞代-等你下课", "杨瑞代/周杰伦"), "【4K】等你下课");
  for (const [title, artist] of [["031.周杰伦-不能说的秘密", "群星"], ["周杰伦-夜曲-现场", "周杰伦"], ["周杰伦 - 周杰伦", "周杰伦"], ["周杰伦 - ♪", "周杰伦"], ["不能说的秘密", "周杰伦"], ["A - B", "A"]]) {
    assert.equal(song(title, artist), title, title);
  }
  assert.equal(songTitle({ title: "周杰伦-晴天", uploader: "周杰伦" }), "晴天");

  const part = { title: "031.周杰伦-不能说的秘密", uploader: "某音乐搬运" };
  assert.deepEqual(playingIdentity(part, true), { title: part.title, artist: part.uploader });
  assert.deepEqual(playingIdentity(part, true, { singer: "周杰伦", confirmed: false, recording: "sameRecording" }), { title: part.title, artist: part.uploader });
  assert.deepEqual(playingIdentity(part, true, { singer: "周杰伦", confirmed: true, recording: "sameRecording" }), { title: "不能说的秘密", artist: "周杰伦" });
  assert.deepEqual(playingIdentity(part, true, { singer: "周杰伦", confirmed: true, recording: "originalSong" }), { title: part.title, artist: part.uploader });
});

test("歌词认出的歌手只在同一录音时才用，标题和平台信息里写明的歌手始终优先", () => {
  const matched = (recording: CommandContract.LyricMatchInfo["recording"], confirmed = true) => ({ singer: "原唱", confirmed, recording });
  const plain = { title: "晴天", uploader: "小明" };
  assert.deepEqual(playingIdentity(plain, false, matched("sameRecording")), { title: "晴天", artist: "原唱" });
  for (const other of [matched("originalSong"), matched("unknown"), matched("sameRecording", false), null, undefined]) {
    assert.deepEqual(playingIdentity(plain, false, other), { title: "晴天", artist: "小明" });
  }
  const metadata = (title: string, artist: string) => ({ ...plain, actionTrack: { title: plain.title, musicMetadata: { title, artist } } });
  assert.equal(playingIdentity(metadata("晴天", "平台歌手"), false, matched("sameRecording")).artist, "平台歌手");
  assert.equal(playingIdentity(metadata("", "平台歌手"), false, matched("sameRecording")).artist, "平台歌手");
  assert.equal(playingIdentity({ title: "《晴天》-标题歌手", uploader: "小明" }, false, matched("sameRecording")).artist, "标题歌手");
});

test("分 P 不沿用整条视频的署名，标题明确写出歌手的除外", () => {
  const actionTrack = { title: "选集", musicMetadata: { title: "视频歌曲", artist: "三号月台" } };
  const part = { title: "晚风", uploader: "电台", actionTrack };
  assert.deepEqual(playingIdentity(part, true), { title: "晚风", artist: "电台" });
  assert.deepEqual(playingIdentity({ ...part, title: "三号月台-晚风" }, true), { title: "晚风", artist: "三号月台" });
  assert.deepEqual(playingIdentity(part, false), { title: "视频歌曲", artist: "三号月台" });
});

test("标题里引用的歌词不当成歌手，拿不准时用 UP 主", () => {
  const shown = (title: string) => playingIdentity({ title, uploader: "搬运工" }, false);
  for (const title of ["《发如雪》-周杰伦 -‘你发如雪 纷飞了眼泪 我等待苍老了谁’", "《发如雪》- 周杰伦 ‘你发如雪’", "《发如雪》-周杰伦-“你发如雪 纷飞了眼泪”"]) {
    assert.deepEqual(shown(title), { title: "发如雪", artist: "周杰伦" }, title);
  }
  for (const title of ["《发如雪》-‘你发如雪 纷飞了眼泪’", "《发如雪》- 你发如雪 纷飞了眼泪", "你发如雪 纷飞了眼泪《发如雪》", "‘你发如雪’《发如雪》"]) {
    assert.deepEqual(shown(title), { title: "发如雪", artist: "搬运工" }, title);
  }
  assert.equal(shown("《千里之外》-周杰伦 费玉清").artist, "周杰伦 费玉清");
});

test("分 P 名只写了画面或字幕时，显示视频的歌名，不把它当成歌名", () => {
  for (const part of ["参考字幕内嵌版", "无字幕原版", "中文字幕", "MV", "正片", "4K 60FPS 完整版"]) assert.ok(isGenericPart(part), part);
  for (const part of ["夜曲", "中文版", "日语版", "伴奏", "现场版", "P2", "", "无题", "原版 夜曲"]) assert.ok(!isGenericPart(part), part);
  const video = { bvid: "BV1xx411c7mD", title: "印象曲官方MV", uploader: "官方", thumbnailUrl: "", durationSeconds: 250, musicMetadata: { title: "歌名", artist: "" } };
  const shown = (part: string) => {
    const track = buildDisplayTrack(video, video, { page: 1, cid: 1, part, durationSeconds: 250 })!;
    return playingIdentity({ ...track, actionTrack: video }, true).title;
  };
  assert.equal(shown("参考字幕内嵌版"), "歌名");
  assert.equal(shown("第二首"), "第二首");
});
