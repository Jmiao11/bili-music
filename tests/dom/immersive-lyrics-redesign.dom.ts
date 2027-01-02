import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, responses, track } from "./tracks-fixture.ts";
import { playbackFixture } from "./playback-ui-fixture.ts";
import { selectValue } from "./controls-settings-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";

type PlaybackFixture = Awaited<ReturnType<typeof playbackFixture>>;

function openImmersive(h: PlaybackFixture): void {
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
}

function changeTrack(h: PlaybackFixture, bvid: string, cid: number): void {
  h.window.dispatchEvent(new h.window.CustomEvent("bili-track-changed", { detail: { bvid, cid } }));
}

test("word-by-word lyrics, translations, toggles and track identity with original video disclosure", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const rawTrack = {
    ...track(1),
    title: "【4K官方MV】晴天 - 周杰伦",
    uploader: "华语音乐搬运君",
    musicMetadata: { title: "晴天", artist: "周杰伦" },
  };
  h.store.actions.playbackDisplay.setCurrentTrack({ ...rawTrack, hasCurrent: true }, rawTrack);
  h.reply(async command => command === "resolve_lyrics" ? {
    status: "auto",
    song_id: "1001",
    song_name: "晴天",
    singer: "周杰伦",
    offset_ms: 0,
    matchInfo: {
      identity: { state: "confirmed" },
      recording: "sameRecording",
      sync: "word",
      timeScale: 1,
      userCalibrated: false,
      versionTags: ["mv"],
      source: "vkeys",
      evidence: ["platformMetadata"],
    },
    lyrics: {
      hasLyric: true,
      lrc: "",
      trans: "",
      lines: [
        {
          time: 10,
          text: "故事的小黄花",
          translation: "The little yellow flower in the story",
          words: [
            { time: 10, text: "故事" },
            { time: 11, text: "的小黄花" },
          ],
        },
        { time: 20, text: "从出生那年就飘着", translation: "Floating since the year I was born" },
      ],
    },
  } : responses()(command));

  h.media.currentTime = 10.5;
  openImmersive(h);
  changeTrack(h, rawTrack.bvid, 11);
  await h.microtasks();

  // 可靠 musicMetadata 优先展示，并保留查看原视频标题和 UP 主的能力
  assert.equal(h.node("immersive-title").textContent?.trim(), "晴天");
  assert.equal(h.node("immersive-uploader").textContent?.trim(), "周杰伦");
  const originBtn = h.doc.querySelector<HTMLButtonElement>(".immersive-origin-trigger");
  assert.ok(originBtn, "expected original video disclosure button");
  assert.equal(h.doc.querySelector(".immersive-origin-card"), null);
  await h.fire(originBtn, "click");
  const originCard = h.doc.querySelector(".immersive-origin-card");
  assert.ok(originCard);
  assert.match(originCard.textContent ?? "", /【4K官方MV】晴天 - 周杰伦/);
  assert.match(originCard.textContent ?? "", /华语音乐搬运君/);

  // 逐字高亮与翻译显示
  const activeWords = h.doc.querySelectorAll(".lyrics-line.is-active .lyric-word");
  assert.equal(activeWords.length, 2);
  assert.equal(h.doc.querySelectorAll(".lyrics-line-translation").length, 2);

  // 关闭逐字高亮并持久化
  const wordToggle = [...h.doc.querySelectorAll<HTMLButtonElement>(".lyrics-toolbar-pills button")].find(b => b.textContent?.trim() === "逐字");
  assert.ok(wordToggle);
  await h.fire(wordToggle, "click");
  assert.equal(h.doc.querySelectorAll(".lyrics-line.is-active .lyric-word").length, 0);
  assert.equal(h.window.localStorage.getItem("bilibili-music.lyrics-word-sync"), "false");

  // 关闭译文并持久化
  const transToggle = [...h.doc.querySelectorAll<HTMLButtonElement>(".lyrics-toolbar-pills button")].find(b => b.textContent?.trim() === "双语");
  assert.ok(transToggle);
  await selectValue(h, transToggle, "original");
  assert.equal(h.doc.querySelectorAll(".lyrics-line-translation").length, 0);
  assert.equal(h.window.localStorage.getItem("bilibili-music.lyrics-translation"), "false");
});

test("originalSong deviation prompt, tap-to-calibrate, click-to-seek with timeScale and offset reset", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => {
    if (command === "resolve_lyrics") {
      return {
        status: "auto",
        song_id: "2001",
        song_name: "七里香",
        singer: "周杰伦",
        offset_ms: 0,
        matchInfo: {
          identity: { state: "confirmed" },
          recording: "originalSong",
          sync: "line",
          timeScale: 1.1,
          userCalibrated: false,
          versionTags: ["speedChanged"],
          source: "vkeys",
          evidence: ["title"],
        },
        lyrics: {
          hasLyric: true,
          lrc: "",
          trans: "",
          lines: [
            { time: 10, text: "窗外的麻雀" },
            { time: 20, text: "在电线杆上多嘴" },
          ],
        },
      };
    }
    if (command === "set_lyrics_offset") return null;
    return responses()(command);
  });

  h.media.duration = 200;
  h.media.currentTime = 12;
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11);
  await h.microtasks();

  // 未校准的复用原曲展示低调偏差提示
  const banner = h.doc.querySelector(".lyrics-status-banner");
  assert.ok(banner);
  assert.match(banner.textContent ?? "", /复用原曲歌词/);

  // 点击第二句按 rawTime * timeScale + offset/1000 = 20 * 1.1 + 0 = 22s 跳转
  const lines = h.doc.querySelectorAll<HTMLElement>(".lyrics-line");
  await h.fire(lines[1], "click");
  assert.ok(Math.abs(h.audio.currentTime - 22) < 0.01);

  // 开启点句校准：当前播放 25s，点第二句 (20 * 1.1 = 22s) => 新偏移 +3000ms
  h.media.currentTime = 25;
  const tapBtn = banner.querySelector<HTMLButtonElement>(".lyrics-banner-action");
  assert.ok(tapBtn);
  await h.fire(tapBtn, "click");
  assert.equal(h.store.getState().lyricsDisplay.tapCalibrateMode, true);
  await h.fire(lines[1], "click");

  const stateAfter = h.store.getState().lyricsDisplay;
  assert.equal(stateAfter.offsetMs, 3000);
  assert.equal(stateAfter.offset, "+3.0s");
  assert.equal(stateAfter.userCalibrated, true);
  // 校准不改变真实录音关系，但隐藏偏差提示
  assert.equal(stateAfter.matchInfo?.recording, "originalSong");
  assert.equal(h.doc.querySelector(".lyrics-status-banner")?.textContent?.includes("复用原曲"), false);
  const saved = h.calls.filter(c => c.command === "set_lyrics_offset").at(-1);
  assert.deepEqual(saved?.args, { bvid: track(1).bvid, cid: 11, offsetMs: 3000 });

  // 展开校准条并恢复默认偏移 0.0s
  const calToggle = [...h.doc.querySelectorAll<HTMLButtonElement>(".lyrics-toolbar-pills button")].find(b => b.textContent?.includes("+3.0s"));
  assert.ok(calToggle);
  await h.fire(calToggle, "click");
  const resetBtn = h.doc.querySelector<HTMLButtonElement>('[aria-label="恢复默认时间轴偏移"]');
  assert.ok(resetBtn);
  await h.fire(resetBtn, "click");
  assert.equal(h.store.getState().lyricsDisplay.offsetMs, 0);
  assert.equal(h.store.getState().lyricsDisplay.userCalibrated, false);
  assert.ok(h.doc.querySelector(".lyrics-status-banner")?.textContent?.includes("复用原曲"));
});

test("pending best candidate, duplicate recording merge, preview-then-confirm and plain lyrics reading", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let detailCalls = 0;
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") {
      return {
        status: "candidates",
        used_keyword: "晴天",
        offset_ms: 0,
        lyrics: null,
        matchInfo: {
          identity: {
            state: "pending",
            bestCandidate: { song_id: "3001", name: "晴天 (Live)", singer: "周杰伦", duration: 269 },
          },
          recording: "unknown",
          sync: "unknown",
          timeScale: 1,
          userCalibrated: false,
          versionTags: [],
          source: "vkeys",
          evidence: ["title"],
        },
        candidates: [
          { candidate: { song_id: "3001", name: "晴天 (Live)", singer: "周杰伦", duration: 269 }, score: 0.9 },
          { candidate: { song_id: "lrclib-99", name: "晴天 (Live)", singer: "周杰伦", duration: 270 }, score: 0.85 },
          { candidate: { song_id: "3002", name: "晴天", singer: "周杰伦", duration: 269 }, score: 0.8 },
        ],
      };
    }
    if (command === "get_lyrics_by_id") {
      detailCalls++;
      return {
        hasLyric: true,
        lrc: "",
        trans: "",
        lines: [{ time: 1, text: `預覽確認歌詞-${args.songId}` }],
      };
    }
    if (command === "set_lyrics_binding") return null;
    return responses()(command);
  });

  openImmersive(h);
  changeTrack(h, track(1).bvid, 11);
  await h.microtasks();

  // 同录音跨来源候选合并：3 条合并为 2 条，首条汇聚 vkeys + LRCLIB 与 Live 版本标签
  const merged = h.store.getState().lyricsDisplay.mergedCandidates;
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0].sourceLabels, ["QQ 音乐", "LRCLIB"]);
  assert.deepEqual(merged[0].versionTags, ["Live"]);

  // 没把握又没字幕：只有一行入口，进「匹配」后预览 -> 确认绑定（仅 1 次 get_lyrics_by_id）
  assert.equal(detailCalls, 0, "没有字幕就不去取候选歌词");
  const empty = [...h.doc.querySelectorAll(".lyrics-empty")].find(node => node.querySelector(".lyrics-find"))!;
  assert.doesNotMatch(empty.textContent!, /晴天|周杰伦/);
  assert.equal(empty.querySelector(".lyrics-find")?.textContent, "找歌词");
  await h.fire(empty.querySelector(".lyrics-find")!, "click");
  assert.equal(h.store.getState().lyricsDisplay.matchPanelOpen, true);
  const row = h.doc.querySelector("#lyrics-candidates .lyrics-candidate-row")!;
  assert.match(row.textContent ?? "", /晴天.*Live/);
  assert.ok(h.doc.querySelector("#lyrics-candidates .lyrics-candidate-none"));
  await h.fire(row.querySelector('[aria-label="预览歌词"]')!, "click");
  assert.equal(detailCalls, 1);
  assert.match(h.doc.querySelector(".lyrics-preview-pane")?.textContent ?? "", /预览确认歌词-3001/);

  const confirmBtn = [...h.doc.querySelectorAll<HTMLButtonElement>(".lyrics-preview-footer button")].find(b => b.textContent?.includes("确认使用此歌词"));
  assert.ok(confirmBtn);
  await h.fire(confirmBtn, "click");
  assert.equal(detailCalls, 1, "confirming preview must reuse loaded lyrics without refetching");
  assert.equal(h.node("lyrics-lines").textContent?.trim(), "预览确认歌词-3001");
  assert.equal(h.store.getState().lyricsDisplay.matchPanelOpen, false);

  // 无时间轴纯文本歌词可阅读但不进入 #lyrics-lines
  h.reply(async command => command === "resolve_lyrics" ? {
    status: "plain",
    offset_ms: 0,
    lyrics: { hasLyric: true, lrc: "", trans: "", lines: [], plainText: "第一段純文本\n第二段純文本" },
  } : responses()(command));
  changeTrack(h, track(2).bvid, 22);
  await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "");
  assert.equal(h.node("lyrics-placeholder").textContent, "歌词暂无时间轴");
  const plainLines = [...h.doc.querySelectorAll(".lyrics-plain-line")].map(n => n.textContent);
  assert.deepEqual(plainLines, ["第一段纯文本", "第二段纯文本"]);
});

test("manual scroll pauses auto-follow, resume button restores it, and two tracks in a row without lyrics enter centered mode", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "resolve_lyrics" ? {
    status: "auto",
    offset_ms: 0,
    lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "甲" }, { time: 10, text: "乙" }, { time: 20, text: "丙" }] },
  } : responses()(command));

  openImmersive(h);
  changeTrack(h, track(1).bvid, 11);
  await h.microtasks();

  const linesEl = h.node("lyrics-lines");
  const scrollsBefore = h.scrolls.length;
  await nextDomEventTurn();
  linesEl.dispatchEvent(new h.window.Event("wheel", { bubbles: true }));
  await h.microtasks();
  assert.equal(h.store.getState().lyricsDisplay.userScrolling, true);

  // 手动滚动期间切行不强制自动滚动
  h.media.currentTime = 12;
  h.dispatch(h.audio, "timeupdate");
  assert.equal(h.scrolls.length, scrollsBefore);

  // 点击“回到当前句”立即恢复并居中
  const resumeBtn = h.doc.querySelector<HTMLButtonElement>(".lyrics-resume-follow");
  assert.ok(resumeBtn);
  await h.fire(resumeBtn, "click");
  assert.equal(h.store.getState().lyricsDisplay.userScrolling, false);
  assert.ok(h.scrolls.length > scrollsBefore);

  // 偶尔一首没有歌词时保持两栏，连着两首都没有才居中。
  h.reply(async command => command === "resolve_lyrics" ? { status: "skip", offset_ms: 0, lyrics: null } : responses()(command));
  for (const id of [2, 3]) {
    h.store.actions.playbackDisplay.setCurrentTrack({ ...track(id), hasCurrent: true }, track(id));
    changeTrack(h, track(id).bvid, id * 11);
    await h.microtasks();
    assert.equal(h.doc.querySelector(".immersive-content")?.classList.contains("is-centered"), id === 3);
  }
});

test("回到当前句：按实际进度重新定位，第一句之前回到开头；惯性和版式变化不算用户在滚动", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "resolve_lyrics" ? {
    status: "auto", offset_ms: 0,
    lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 10, text: "甲" }, { time: 20, text: "乙" }, { time: 30, text: "丙" }] },
  } : responses()(command));
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  const list = h.node("lyrics-lines"), model = () => h.store.getState().lyricsDisplay;
  const wheel = (deltaY: number) => { list.dispatchEvent(new h.window.WheelEvent("wheel", { deltaY })); };
  const resume = async () => { await h.fire(h.doc.querySelector(".lyrics-resume-follow")!, "click"); };

  // 换档、改窗口大小会触发 scroll，不能因此停止跟随。
  h.dispatch(list, "scroll");
  assert.equal(model().userScrolling, false);

  wheel(100); list.scrollTop = 300; await h.microtasks();
  assert.equal(model().activeIndex, -1);
  await resume();
  assert.equal(model().userScrolling, false);
  assert.equal(h.scrolls.at(-1)?.top, 0);

  // 触控板松手后越来越弱的滚轮事件：挡住，不再暂停跟随；重新用力才算。
  assert.equal(list.classList.contains("is-momentum-held"), true);
  for (const size of [80, 60, 60, 30]) { wheel(size); assert.equal(model().userScrolling, false, String(size)); }
  wheel(120); await h.microtasks();
  assert.equal(model().userScrolling, true);
  assert.equal(list.classList.contains("is-momentum-held"), false);

  // 还没有报时，也按声音现在的位置找当前句。
  h.media.currentTime = 25;
  await resume();
  assert.equal(model().activeIndex, 1);
  assert.equal(h.scrolls.at(-1)?.top, 80 - 200 * .42 + 20);

  wheel(100); h.media.currentTime = 31; h.dispatch(h.audio, "seeked");
  assert.deepEqual([model().userScrolling, model().activeIndex], [false, 2], "拖进度后马上跟过去");
});

test("逐字进度每帧只更新正在唱的那一句，不重新渲染整个列表", async t => {
  const h = await playbackFixture({ displayCounters: true }); t.after(h.dispose);
  h.reply(async command => command === "resolve_lyrics" ? {
    status: "auto", song_id: "1", offset_ms: 0, matchInfo: { identity: { state: "confirmed" }, recording: "sameRecording", sync: "word", timeScale: 1, source: "vkeys" },
    lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "逐字", words: [{ time: 0, text: "逐" }, { time: 4, text: "字" }] }, { time: 10, text: "下一句" }] },
  } : responses()(command));
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  const progress = () => h.doc.querySelector<HTMLElement>(".lyric-word")!.style.getPropertyValue("--word-p");
  const at = async (time: number) => { h.media.currentTime = time; h.dispatch(h.audio, "pause"); await h.microtasks(); return progress(); };
  assert.equal(await at(1), "0.2500");
  h.renderCounts.LyricsDisplay = 0;
  assert.equal(await at(2), "0.5000");
  assert.equal(await at(3), "0.7500");
  assert.equal(h.renderCounts.LyricsDisplay, 0);
});

test("immediate local track recognition, clean search prefill and match panel previous candidates or empty guide", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  const noisyTrack = {
    ...track(1),
    title: "【4K60FPS】| 晴天 - 周杰伦",
    uploader: "华语音乐搬运君",
  };
  h.store.actions.playbackDisplay.setCurrentTrack({ ...noisyTrack, hasCurrent: true }, noisyTrack);
  h.reply(async command => command === "resolve_lyrics" ? gate.promise : responses()(command));

  openImmersive(h);
  changeTrack(h, noisyTrack.bvid, 11);
  await h.microtasks();

  // 歌词尚未匹配完成时，沉浸页已立即展示清理后的标题；“A - B”分不清歌手时不拆
  assert.equal(h.node("immersive-title").textContent?.trim(), "晴天 - 周杰伦");
  assert.equal(h.node("immersive-uploader").textContent?.trim(), "华语音乐搬运君");

  // 匹配完成返回已绑定歌词与上次候选
  gate.resolve({
    status: "auto",
    song_id: "1001",
    song_name: "晴天",
    singer: "周杰伦",
    offset_ms: 0,
    candidates: [
      { candidate: { song_id: "1001", name: "晴天", singer: "周杰伦", duration: 269 }, score: 1 },
      { candidate: { song_id: "1002", name: "晴天 (Live)", singer: "周杰伦", duration: 280 }, score: 0.85 },
    ],
    lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "故事的小黄花" }] },
  });
  await h.microtasks();

  // 点击底部“匹配”打开匹配面板：搜索框预填干净的“歌名 歌手”（无开头“|”或视频噪词），且直接列出上次候选
  const matchBtn = [...h.doc.querySelectorAll<HTMLButtonElement>(".lyrics-toolbar-pills button")].find(b => b.textContent?.includes("匹配"));
  assert.ok(matchBtn);
  await h.fire(matchBtn, "click");
  assert.equal(h.node<HTMLInputElement>("lyrics-manual-input").value, "晴天 周杰伦");
  assert.equal(h.node("lyrics-candidates").hidden, false);
  assert.equal(h.doc.querySelectorAll("#lyrics-candidates .lyrics-candidate-row").length, 2);
  assert.equal(h.doc.querySelector(".lyrics-match-empty"), null);

  // 切换到无候选曲目并打开匹配面板：搜索前展示简短说明而非空白
  const bareTrack = { ...track(2), title: "【Hi-Res】| 稻香", uploader: "分享君" };
  h.store.actions.playbackDisplay.setCurrentTrack({ ...bareTrack, hasCurrent: true }, bareTrack);
  h.reply(async command => command === "resolve_lyrics" ? { status: "none", offset_ms: 0, lyrics: null, candidates: [] } : responses()(command));
  changeTrack(h, bareTrack.bvid, 22);
  await h.microtasks();

  assert.equal(h.node("immersive-title").textContent?.trim(), "稻香");
  const centeredMatchBtn = h.doc.querySelector<HTMLButtonElement>(".immersive-lyrics .lyrics-find");
  assert.ok(centeredMatchBtn);
  await h.fire(centeredMatchBtn, "click");
  assert.equal(h.node<HTMLInputElement>("lyrics-manual-input").value, "稻香");
  assert.equal(h.node("lyrics-candidates").hidden, true);
  const emptyGuide = h.doc.querySelector(".lyrics-match-empty");
  assert.ok(emptyGuide);
  assert.match(emptyGuide.textContent ?? "", /搜索/);
});

test("word lyrics stop requesting frames while the main window is hidden", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  // 展开动画直接到位，下面只数歌词自己的动画帧。
  Object.defineProperty(h.window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
  h.reply(async command => command === "resolve_lyrics" ? {
    status: "auto", song_id: "1", song_name: "歌", singer: "人", offset_ms: 0,
    matchInfo: { identity: { state: "confirmed" }, recording: "sameRecording", sync: "word", timeScale: 1, userCalibrated: false, versionTags: [], source: "vkeys", evidence: [] },
    lyrics: { hasLyric: true, lrc: "", trans: "", lines: [
      { time: 10, text: "逐字", words: [{ time: 10, text: "逐" }, { time: 11, text: "字" }] },
      { time: 20, text: "下一句" },
    ] },
  } : responses()(command));
  Object.assign(h.media, { currentTime: 10.5, paused: false });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  const requested = () => h.platform.filter(call => call.operation === "requestAnimationFrame").length;
  h.dispatch(h.audio, "timeupdate");
  h.raf(); const running = requested(); h.raf();
  assert.ok(requested() > running, "visible lyrics keep requesting frames");

  h.doc.documentElement.dataset.windowHidden = "true";
  h.raf(); const stopped = requested();
  h.media.currentTime = 10.9; h.dispatch(h.audio, "timeupdate"); h.raf(); h.raf();
  assert.equal(requested(), stopped);

  h.doc.documentElement.dataset.windowHidden = "false";
  h.dispatch(h.audio, "timeupdate");
  assert.ok(requested() > stopped, "the next sample resumes lyric frames");
});

test("互动按钮和原视频卡片显示已有的数量，拿不到的不写 0", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "interaction_video"
    ? { aid: "1", uid: "2", name: "作者", avatar: null, limit: 2, plays: 1286000, likes: 12000, coins: 0, favorites: null, replies: 328, published: 1780000000 }
    : responses()(command));
  h.store.actions.playbackDisplay.setCurrentTrack({ ...track(1), hasCurrent: true }, track(1));
  openImmersive(h); await h.microtasks();
  const buttons = [...h.doc.querySelectorAll(".bili-actions button")];
  assert.deepEqual(buttons.map(button => button.textContent?.trim()), ["1.2万", "0", "收藏", "328"]);
  assert.deepEqual(buttons.map(button => button.getAttribute("aria-label")), ["点赞，1.2万", "投币，0", "收藏到 B 站", "评论，328"]);
  await h.fire(h.doc.querySelector(".immersive-origin-trigger")!, "click");
  assert.match(h.doc.querySelector(".immersive-origin-card")!.textContent ?? "", /128\.6万 次播放 · 2026-05-/);
  assert.equal(h.calls.filter(call => call.command === "interaction_video").length, 1);
});
