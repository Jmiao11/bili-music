import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, fixture, responses, track } from "./tracks-fixture.ts";
import { playbackFixture } from "./playback-ui-fixture.ts";
import { controlsSettingsFixture, openSelect, selectKey, selectValue, settingsReply } from "./controls-settings-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import { selectMiniPlayerSnapshot } from "../../ui/mini/mini-player-projection.ts";

type PlaybackFixture = Awaited<ReturnType<typeof playbackFixture>>;

function openImmersive(h: PlaybackFixture): void {
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
}

function closeImmersive(h: PlaybackFixture): void {
  h.store.actions.playbackDisplay.setImmersiveOpen(false);
}

function changeTrack(h: PlaybackFixture, bvid: string, cid: number): void {
  h.window.dispatchEvent(new h.window.CustomEvent("bili-track-changed", { detail: { bvid, cid } }));
}

function setCurrentTrack(h: PlaybackFixture, title: string, durationSeconds = 200): void {
  h.store.actions.playbackDisplay.setCurrentTrack({ bvid: track(1).bvid, title, uploader: "作者", thumbnailUrl: "", durationSeconds, hasCurrent: true });
}

function resolveCalls(h: PlaybackFixture) {
  return h.calls.filter(call => call.command === "resolve_lyrics");
}

async function playFor(h: PlaybackFixture, ms: number) {
  h.media.paused = false;
  await h.advance(ms);
  h.media.currentTime += ms / 1000;
  h.dispatch(h.audio, "timeupdate"); await h.microtasks();
}

function resolveOptions(h: PlaybackFixture): CommandContract.LyricsOptions | undefined {
  return (resolveCalls(h).at(-1)?.args as { options?: CommandContract.LyricsOptions } | undefined)?.options;
}

test("歌词来源菜单优先处理 Esc 并将焦点返回沉浸页", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  openImmersive(h);
  h.store.actions.lyricsDisplay.setPlainLines(["合成歌词"]);
  h.store.actions.lyricsDisplay.subtitles({ musicLabel: "QQ 音乐 · 纯文本", selected: "music" });
  const trigger = h.node<HTMLButtonElement>("lyrics-source");
  assert.ok(trigger.classList.contains("ds-menu-trigger"));
  await openSelect(h, trigger);
  await selectKey(h, h.doc.activeElement!, "Escape");
  assert.equal(h.store.getState().playbackDisplay.presentation.immersiveOpen, true);
  assert.equal(h.doc.activeElement, trigger);
  await selectKey(h, trigger, "Escape");
  assert.equal(h.store.getState().playbackDisplay.presentation.immersiveOpen, false);
});

test("未播放时等打开播放页再匹配，沿用本地来源和分 P 信息", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "resolve_lyrics" ? { status: "none", lyrics: null, offset_ms: 0 } : responses()(command));
  setCurrentTrack(h, "周杰伦《晴天》", 200);
  h.store.actions.playbackSession.setCurrentPages([
    { page: 1, cid: 11, part: "P1 晴天", durationSeconds: 240 },
    { page: 2, cid: 22, part: "P2 终点", durationSeconds: 180 },
  ]);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(resolveCalls(h).length, 0);
  openImmersive(h); await h.microtasks();
  assert.equal(resolveCalls(h).length, 1);
  assert.equal(h.calls.filter(call => call.command === "list_subtitles").length, 1);
  assert.deepEqual(resolveCalls(h)[0].args.options, {
    vkeys: true, lrclib: true, netease: true, autoAi: false, useAi: false,
    title: "周杰伦《晴天》", part: "P1 晴天", duration: 240,
  });
  closeImmersive(h); await h.microtasks();
  openImmersive(h); await h.microtasks();
  assert.equal(resolveCalls(h).length, 1);
});

test("MV display cleanup keeps the original caption for lyrics resolution", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const title = "希林娜依·高《没有人会来》官方MV";
  h.reply(async command => command === "resolve_lyrics" ? {
    status: "auto", song_name: "没有人会来 (MV)", singer: "希林娜依高", offset_ms: 0,
    lyrics: { hasLyric: true, lines: [{ time: 0, text: "合成歌词" }] },
  } : responses()(command));
  setCurrentTrack(h, title, 293);
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(resolveOptions(h)?.title, title);
  assert.equal(h.node("immersive-title").textContent, "没有人会来");
  assert.equal(h.node("immersive-uploader").textContent, "希林娜依·高");
  assert.equal(h.node("lyrics-match-hint").textContent, "已匹配：没有人会来 - 希林娜依高");
});

test("closing stops lyrics requests and stale results are ignored", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  h.reply(async command => command === "resolve_lyrics" ? gate.promise : responses()(command));
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(resolveCalls(h).length, 1);
  closeImmersive(h);
  gate.resolve({ status: "candidates", candidates: [{ song_id: "old", name: "旧候选", singer: "作者" }], lyrics: null });
  await h.microtasks();
  assert.equal(h.store.getState().lyricsDisplay.candidates.length, 0);
  assert.equal(h.node("lyrics-candidates").children.length, 0);
  h.reply(async command => command === "resolve_lyrics" ? { status: "auto", songName: "新曲", offset_ms: 0, lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "新歌词" }] } } : responses()(command));
  openImmersive(h); await h.microtasks();
  assert.equal(resolveCalls(h).length, 2);
  assert.equal(h.node("lyrics-lines").textContent, "新歌词");
});

test("track and page changes keep only the current lyrics response", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const first = deferred(), second = deferred();
  let count = 0;
  h.reply(async command => {
    if (command === "resolve_lyrics") return (++count === 1 ? first : second).promise;
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  assert.equal(resolveCalls(h).length, 2);
  second.resolve({ status: "auto", offset_ms: 0, lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "第二分P" }] } });
  await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "第二分P");
  first.resolve({ status: "auto", offset_ms: 0, lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "旧分P" }] } });
  await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "第二分P");
});

test("manual candidate binding keeps the latest selection and renders nested candidates", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => {
    if (command === "resolve_lyrics") return { status: "candidates", candidates: [
        { candidate: { song_id: "a", name: "候选A", singer: "甲", duration: 180 }, score: 0.4 },
        { candidate: { song_id: "b", name: "候选B", singer: "乙", duration: 180 }, score: 0.3 },
      ], used_keyword: "测试", lyrics: null };
    if (command === "get_lyrics_by_id") return { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "绑定完成" }] };
    if (command === "set_lyrics_binding") return null;
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(h.node("lyrics-placeholder").textContent, "还不能确定是哪一首");
  const buttons = [...h.doc.querySelectorAll<HTMLButtonElement>(".lyrics-candidate:not(.lyrics-candidate-none)")];
  assert.deepEqual(buttons.map(button => ({
    title: button.querySelector(".lyrics-candidate-title")?.textContent?.trim(),
    singer: button.querySelector(".lyrics-candidate-singer")?.textContent?.trim(),
    duration: button.querySelector(".lyrics-candidate-duration")?.textContent?.trim(),
    sources: [...button.querySelectorAll(".lyrics-source-chip")].map(node => node.textContent?.trim()),
  })), [
    { title: "候选A", singer: "甲", duration: "· 3:00", sources: ["QQ 音乐"] },
    { title: "候选B", singer: "乙", duration: "· 3:00", sources: ["QQ 音乐"] },
  ]);
  h.dispatch(buttons[0], "click");
  h.dispatch(buttons[1], "click");
  await h.microtasks();
  const bindings = h.calls.filter(call => call.command === "set_lyrics_binding");
  assert.equal(bindings.length, 1);
  assert.deepEqual(bindings[0].args, { bvid: track(1).bvid, cid: 11, songId: "b", songName: "候选B", singer: "乙" });
  assert.equal(resolveOptions(h)?.useAi, false);
  assert.equal(h.node("lyrics-lines").textContent, "绑定完成");
});

test("song credits override video labels in discovery, favorites and the queue without altering the track", async t => {
  // 首页精选按本地日期轮换。
  const h = await playbackFixture({ epoch: new Date(2026, 11, 27, 12).getTime() }); t.after(h.dispose);
  const song = { ...track(1), title: "『4K中字』SOLITAIRE - Alan Walker", uploader: "字幕组", musicMetadata: { title: "SOLITAIRE", artist: "Alan Walker" } };
  const other = { ...track(2), title: "未命名视频", uploader: "未知 UP 主", musicMetadata: { title: "晴天", artist: "周杰伦" } };
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command === "get_music_ranking") return {
      section: { date: args.today, fetchedAt: h.clock(), items: [] }, newSongs: [song, other],
      sequence: 1, error: null, restricted: false, requestAt: null,
    };
    if (command === "toggle_favorite") return { favorited: true, items: [{ kind: "video", entryId: "song", video: song }] };
    return responses()(command);
  });
  await h.home.refreshAiKeyState();
  const text = (selector: string) => h.doc.querySelector(selector)?.textContent;
  assert.equal(text(".home-spotlight-title"), "SOLITAIRE");
  assert.equal(text(".home-spotlight-artist"), "Alan Walker");
  h.dispatch(h.node("home-tab-newSongs"), "click"); await h.microtasks();
  assert.equal(h.doc.querySelectorAll(".home-spotlight-title")[1].textContent, "晴天");
  assert.equal(h.doc.querySelectorAll(".home-spotlight-artist")[1].textContent, "周杰伦");
  h.store.actions.openHomeSection("newSongs");
  assert.equal(text("#home-new-songs .track-title"), "SOLITAIRE");
  assert.equal(text("#home-new-songs .track-up"), "Alan Walker");
  await h.store.actions.library.toggleFavorite(song);
  h.store.actions.settings.navigate("favorites");
  assert.equal(text("#favorites-list .track-title"), "SOLITAIRE");
  assert.equal(text("#favorites-list .track-up"), "Alan Walker");
  const queue = h.store.actions.playbackQueue;
  queue.replaceQueue([song, track(3)]);
  queue.selectIndex(0, false, null);
  await nextDomEventTurn();
  h.dispatch(h.node("queue-position"), "click"); h.raf();
  assert.equal(text(".queue-title"), "SOLITAIRE");
  assert.equal(text(".queue-text .queue-meta"), "Alan Walker");
  assert.equal(text('[data-queue-index="1"] .queue-title'), track(3).title);
  assert.equal(queue.activeTrack()?.title, song.title);
  assert.equal(queue.activeTrack()?.uploader, song.uploader);
});

test("new song metadata survives playback, queue persistence and favorites without rewriting the video fields", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const musicMetadata = { title: "SOLITAIRE", artist: "Alan Walker" };
  const song = { ...track(1), title: "未命名视频", uploader: "未知 UP 主", musicMetadata };
  const video = { ...track(1), title: "『4K中字』SOLITAIRE - Alan Walker", uploader: "字幕组" };
  h.reply(async (command, args) => {
    if (command === "get_music_ranking") return {
      section: { date: args.today, fetchedAt: h.clock(), items: [] }, newSongs: [song],
      sequence: 1, error: null, restricted: false, requestAt: null,
    };
    if (command === "get_video_pages") return [{ page: 1, cid: 11, part: video.title, durationSeconds: 60 }];
    if (command === "prepare_audio") return { ...video, audioUrl: "http://127.0.0.1/audio/fixture" };
    if (command === "resolve_lyrics") return { status: "none" };
    if (command === "toggle_favorite") return { favorited: true, items: [{ kind: "video", entryId: "song", video: args.track }] };
    return responses()(command);
  });
  await h.home.loadHomeRanking();
  const releases = h.store.getState().home.newSongs;
  assert.equal(releases[0].title, "未命名视频");
  assert.equal(releases[0].uploader, "未知 UP 主");
  assert.deepEqual(releases[0].musicMetadata, musicMetadata);
  const queue = h.store.actions.playbackQueue;
  queue.replaceQueue([track(2)]);
  queue.selectIndex(0, false, null);
  h.core.queueVideoNext(releases[0]);
  const saved = queue.persistedQueue();
  assert.deepEqual(saved[1].musicMetadata, musicMetadata);
  assert.equal(saved[1].title, song.title);
  queue.replaceQueue(saved);
  openImmersive(h);
  h.core.playQueueIndex(1);
  await h.microtasks();
  await playFor(h, 100); await playFor(h, 1000);
  assert.equal(resolveOptions(h)?.title, video.title);
  assert.deepEqual(resolveOptions(h)?.musicMetadata, musicMetadata);
  assert.equal(resolveOptions(h)?.recommendation, undefined);
  const current = h.store.getState().playbackDisplay.currentTrack.actionTrack!;
  assert.equal(current.title, video.title);
  assert.equal(current.uploader, video.uploader);
  await h.store.actions.library.toggleFavorite(current);
  assert.deepEqual(h.calls.find(call => call.command === "toggle_favorite")?.args.track, current);
  const favorite = h.store.getState().library.favorites[0];
  assert.equal(favorite.kind, "video");
  assert.deepEqual(favorite.video.musicMetadata, musicMetadata);
  h.store.actions.playbackSession.setCurrentPages([{ page: 2, cid: 22, part: "其他曲目", durationSeconds: 186 }]);
  changeTrack(h, song.bvid, 22); await h.microtasks();
  await playFor(h, 100); await playFor(h, 1000);
  assert.equal(resolveOptions(h)?.musicMetadata, undefined);
  assert.equal(resolveOptions(h)?.part, "其他曲目");
});

test("lyrics keep the home recommendation separate from the original title and scoped to a single video", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const original = "『4K中字』SOLITAIRE - Alan Walker";
  const suggestion = { ...track(1), title: "SOLITAIRE", uploader: "字幕组" };
  h.reply(async command => {
    if (command === "get_ai_config") return { hasKey: true };
    if (command === "get_saved_recommendations") return [suggestion];
    if (command === "resolve_lyrics") return { status: "none" };
    return responses()(command);
  });
  await h.home.refreshAiKeyState();
  openImmersive(h);
  setCurrentTrack(h, original);
  changeTrack(h, suggestion.bvid, 11); await h.microtasks();
  assert.equal(resolveOptions(h)?.title, original);
  assert.deepEqual(resolveOptions(h)?.recommendation, { title: "SOLITAIRE", artist: "" });
  h.store.actions.playbackDisplay.setCurrentTrack({ ...track(2), hasCurrent: true });
  changeTrack(h, track(2).bvid, 22); await h.microtasks();
  assert.equal(resolveOptions(h)?.recommendation, undefined);
  setCurrentTrack(h, original);
  changeTrack(h, suggestion.bvid, 11); await h.microtasks();
  assert.equal(resolveOptions(h)?.recommendation?.title, "SOLITAIRE");
  h.store.actions.playbackSession.setCurrentPages([{ page: 2, cid: 33, part: "其他曲目", durationSeconds: 186 }]);
  changeTrack(h, suggestion.bvid, 33); await h.microtasks();
  assert.equal(resolveOptions(h)?.recommendation, undefined);
  assert.equal(resolveOptions(h)?.part, "其他曲目");
  assert.equal(h.calls.filter(call => call.command === "get_saved_recommendations").length, 1);
});

test("lyrics use the original video title and the same CID's cached part and duration", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const video = { ...track(1), title: "现场合集" };
  h.reply(async command => command === "resolve_lyrics" ? { status: "none" } : responses()(command));
  h.store.actions.playbackDisplay.setCurrentTrack({ ...video, title: "晴天", hasCurrent: true }, video);
  h.store.actions.pages.remember(video.bvid, { videos: 2, pages: [
    { page: 1, cid: 11, part: "晴天", duration: 184 },
    { page: 2, cid: 22, part: "夜曲", duration: 210 },
  ] });
  openImmersive(h);
  changeTrack(h, video.bvid, 11); await h.microtasks();
  assert.equal(resolveOptions(h)?.title, "现场合集");
  assert.equal(resolveOptions(h)?.part, "晴天");
  assert.equal(resolveOptions(h)?.duration, 184);
});

test("lyrics distinguish source failures, restrictions and plain text and reject only shown candidates", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let status = "plain";
  h.reply(async command => command === "resolve_lyrics" ? {
    status, lyrics: { hasLyric: true, plainText: "不展示", lines: [] },
    candidates: status === "error" ? [{ song_id: "a", name: "甲" }, { song_id: "b", name: "乙" }] : [],
  } : null);
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(h.node("lyrics-placeholder").textContent, "歌词暂无时间轴");
  assert.equal(h.node("lyrics-lines").textContent, "");
  status = "blocked";
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  await h.advance(6_000);
  assert.equal(resolveCalls(h).length, 2);
  assert.equal(h.node("lyrics-placeholder").textContent, "歌词请求受限，请稍后再试");
  assert.equal(h.doc.querySelector(".lyrics-retry"), null);
  status = "error";
  changeTrack(h, track(1).bvid, 33); await h.microtasks();
  assert.equal(h.node("lyrics-placeholder").textContent, "歌词服务暂时不可用");
  closeImmersive(h);
  openImmersive(h); await h.microtasks();
  assert.equal(resolveCalls(h).length, 4);
  await nextDomEventTurn();
  h.dispatch(h.node("lyrics-candidates").lastElementChild!, "click"); await h.microtasks();
  assert.deepEqual(h.calls.find(call => call.command === "reject_lyrics_candidates")?.args, {
    bvid: track(1).bvid, cid: 33, songIds: ["a", "b"],
  });
  h.dispatch(h.node("lyrics-match-rematch"), "click"); await h.microtasks();
  assert.equal(resolveCalls(h).at(-1)?.args.force, true);
});

test("loading plain, failed or stale candidate lyrics never replaces the manual binding", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return { status: "bound", lyrics: { hasLyric: true, lines: [{ time: 0, text: "已绑定" }] } };
    if (command === "search_lyrics_songs") return ["plain", "err", "late"].map(song_id => ({ song_id, name: song_id }));
    if (command === "get_lyrics_by_id") {
      if (args.songId === "plain") return { hasLyric: true, lines: [], plainText: "纯文本" };
      if (args.songId === "err") throw Error("synthetic detail error");
      return gate.promise;
    }
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  h.dispatch(h.node("lyrics-match-manual"), "click");
  h.node<HTMLInputElement>("lyrics-manual-input").value = "版本";
  h.dispatch(h.node("lyrics-manual-search"), "click");
  await h.microtasks(); await nextDomEventTurn();
  const buttons = h.doc.querySelectorAll<HTMLButtonElement>(".lyrics-manual-result");
  h.dispatch(buttons[0], "click"); await h.microtasks();
  assert.match(h.node("lyrics-match-hint").textContent!, /暂无时间轴/);
  h.dispatch(buttons[1], "click"); await h.microtasks();
  assert.match(h.node("lyrics-match-hint").textContent!, /加载歌词失败/);
  assert.equal(h.node("lyrics-lines").textContent, "已绑定");
  h.dispatch(buttons[2], "click"); await h.microtasks();
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  gate.resolve({ hasLyric: true, lines: [{ time: 0, text: "旧选择" }] }); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "已绑定");
  assert.equal(h.calls.some(call => call.command === "set_lyrics_binding"), false);
});

test("manual lyrics search sends local options and ignores stale results", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  h.reply(async command => {
    if (command === "resolve_lyrics") return { status: "none", lyrics: null, offset_ms: 0 };
    if (command === "search_lyrics_songs") return gate.promise;
    return responses()(command);
  });
  h.store.actions.settings.setLyricsPreference("lrclib", false);
  setCurrentTrack(h, "本地歌名", 200);
  h.store.actions.playbackSession.setCurrentPages([{ page: 2, cid: 22, part: "P2 副歌", durationSeconds: 200 }]);
  openImmersive(h);
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  h.dispatch(h.node("lyrics-match-manual"), "click");
  h.node<HTMLInputElement>("lyrics-manual-input").value = "晴天";
  h.dispatch(h.node("lyrics-manual-search"), "click");
  await h.microtasks();
  const search = h.calls.find(call => call.command === "search_lyrics_songs");
  assert.deepEqual(search?.args, {
    keyword: "晴天",
    options: { vkeys: true, lrclib: false, netease: true, autoAi: false, useAi: false, title: "本地歌名", part: "P2 副歌", duration: 200 },
  });
  h.dispatch(h.node("lyrics-match-manual"), "click");
  gate.resolve([{ song_id: "x", name: "旧结果", singer: "作者", duration: 100 }]);
  await h.microtasks();
  assert.equal(h.store.getState().lyricsDisplay.results.length, 0);
  assert.equal(h.store.getState().lyricsDisplay.manualBusy, false);
  assert.equal(h.node("lyrics-manual-results").hidden, true);
});

test("rematch keeps manual binding and offset and flushes pending calibration", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return args.force
      ? { status: "auto", songName: "重匹配", offset_ms: 500, lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "重匹配歌词" }] } }
      : { status: "auto", songName: "初匹配", offset_ms: 0, lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "初匹配歌词" }] } };
    if (command === "clear_lyrics_binding") return null;
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  h.dispatch(h.node("lyrics-offset-plus"), "click");
  assert.equal(h.node("lyrics-offset-value").textContent, "+0.5s");
  h.dispatch(h.node("lyrics-match-rematch"), "click");
  await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "clear_lyrics_binding").length, 0);
  const writes = h.calls.filter(call => call.command === "set_lyrics_offset");
  assert.deepEqual(writes.at(-1)?.args, { bvid: track(1).bvid, cid: 11, offsetMs: 500 });
  const rematchCall = resolveCalls(h).at(-1)!;
  assert.equal(rematchCall.args.force, true);
  assert.equal(h.node("lyrics-offset-value").textContent, "+0.5s");
  assert.equal(h.node("lyrics-lines").textContent, "重匹配歌词");
});

test("calibration changes during resolve retry the current lyrics request", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let attempts = 0;
  h.reply(async command => {
    if (command === "resolve_lyrics") {
      attempts++;
      if (attempts === 1) throw Error("歌词绑定或校准已变化");
      return { status: "auto", offset_ms: 500, lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "重试歌词" }] } };
    }
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(attempts, 2);
  assert.equal(h.node("lyrics-lines").textContent, "重试歌词");
  assert.equal(h.node("lyrics-offset-value").textContent, "+0.5s");
  assert.equal(resolveOptions(h)?.useAi, false);
});

test("offset changes during an in-flight resolve are not overwritten by its stored offset", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  h.reply(async command => command === "resolve_lyrics" ? gate.promise : responses()(command));
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  h.dispatch(h.node("lyrics-offset-plus"), "click");
  gate.resolve({ status: "auto", offset_ms: -1000, lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "歌词" }] } });
  await h.microtasks();
  assert.equal(h.node("lyrics-offset-value").textContent, "+0.5s");
  assert.equal(h.store.getState().lyricsDisplay.offset, "+0.5s");
});

test("AI retry appears only when configured for misses and errors and sends useAi", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let aiConfigured = false;
  let resolveMode: "error" | "miss" | "ai" = "miss";
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { apiFormat: "openai-chat-completions", baseUrl: "", model: "", hasKey: aiConfigured, keyHint: null };
    if (command === "resolve_lyrics") {
      if (resolveMode === "error") throw Error("synthetic match failure");
      if (resolveMode === "ai" || (args as { options?: CommandContract.LyricsOptions }).options?.useAi) return { status: "auto", offset_ms: 0, lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "AI 歌词" }] } };
      return { status: "none", lyrics: null, offset_ms: 0 };
    }
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(h.doc.getElementById("lyrics-match-ai-retry"), null);
  aiConfigured = true;
  await h.home.refreshAiKeyState(); await h.microtasks();
  const retry = h.node<HTMLButtonElement>("lyrics-match-ai-retry");
  assert.ok(retry);
  assert.equal(retry.textContent?.trim(), "用 AI 再试");
  h.store.actions.settings.setLyricsPreference("autoAi", true);
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  assert.equal(resolveOptions(h)?.autoAi, true);
  resolveMode = "ai";
  h.dispatch(h.node("lyrics-match-ai-retry"), "click");
  await h.microtasks();
  assert.equal(resolveOptions(h)?.useAi, true);
  assert.equal(h.node("lyrics-lines").textContent, "AI 歌词");
  assert.ok(h.doc.getElementById("lyrics-match-ai-retry"));
  resolveMode = "error";
  changeTrack(h, track(1).bvid, 33); await h.microtasks();
  assert.equal(h.node("lyrics-placeholder").textContent, "歌词加载失败");
  assert.ok(h.doc.getElementById("lyrics-match-ai-retry"));
  resolveMode = "ai";
  h.dispatch(h.node("lyrics-match-ai-retry"), "click");
  await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "AI 歌词");
});

test("opening immersive while the next track is loading never resolves the previous track with the new title", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "resolve_lyrics" ? { status: "none", lyrics: null, offset_ms: 0 } : responses()(command));
  setCurrentTrack(h, "旧歌");
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  // 点了下一首但取流未完成：当前曲目已是新歌，歌词仍停在旧视频。
  h.store.actions.playbackDisplay.setCurrentTrack({ bvid: track(2).bvid, title: "新歌", uploader: "作者", thumbnailUrl: "", durationSeconds: 200, hasCurrent: true });
  openImmersive(h); await h.microtasks();
  h.store.actions.settings.setLyricsPreference("vkeys", false); await h.microtasks();
  const rematch = [...h.doc.querySelectorAll("button")].find(b => b.textContent?.trim() === "重新匹配");
  assert.ok(rematch);
  h.dispatch(rematch, "click"); await h.microtasks();
  assert.equal(resolveCalls(h).length, 0);
  changeTrack(h, track(2).bvid, 22); await h.microtasks();
  assert.equal(resolveCalls(h).length, 1);
  assert.equal(resolveCalls(h)[0].args.bvid, track(2).bvid);
  assert.equal(resolveOptions(h)?.title, "新歌");
});

test("AI retry survives reopening, window hiding and automatic subtitles", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let choices: { language: string; label: string; ai: boolean }[] = [];
  h.reply(async command => {
    if (command === "get_ai_config") return { apiFormat: "openai-chat-completions", baseUrl: "", model: "", hasKey: true, keyHint: null };
    if (command === "resolve_lyrics") return musicResult;
    if (command === "list_subtitles") return { choices };
    if (command === "get_subtitle_lines") return [{ time: 4, end: 5, text: "字幕" }];
    if (command === "align_lyrics") return null;
    return responses()(command);
  });
  const hidden = () => h.store.getState().lyricsDisplay.aiRetryHidden;
  await h.home.refreshAiKeyState();
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(hidden(), false);
  closeImmersive(h); await h.microtasks(); openImmersive(h); await h.microtasks();
  assert.equal(hidden(), false);
  for (const value of ["hidden", "visible"]) {
    Object.defineProperty(h.doc, "visibilityState", { configurable: true, value });
    await h.fire(h.doc, "visibilitychange");
  }
  assert.equal(hidden(), false);
  h.reply(async command => {
    if (command === "resolve_lyrics") return { status: "none", lyrics: null, offset_ms: 0 };
    if (command === "list_subtitles") return { choices: [human] };
    if (command === "get_subtitle_lines") return [{ time: 4, end: 5, text: "字幕" }];
    return responses()(command);
  });
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  assert.equal(h.store.getState().lyricsDisplay.lines[0].text, "字幕");
  assert.equal(hidden(), false);
});

test("settings lyrics source switches persist preferences and hide AI when unconfigured", async t => {
  const h = await controlsSettingsFixture(); t.after(h.dispose);
  h.reply(async (command, args) => command === "get_ai_config"
    ? { apiFormat: "openai-chat-completions", baseUrl: "", model: "", hasKey: false, keyHint: null }
    : settingsReply(command, args));
  await h.home.refreshAiKeyState();
  await h.open();
  await h.fire(h.node("settings-tab-playback"), "click");
  await nextDomEventTurn();
  const vkeys = h.node<HTMLInputElement>("lyrics-vkeys-toggle");
  const lrclib = h.node<HTMLInputElement>("lyrics-lrclib-toggle");
  assert.equal(vkeys.checked, true);
  assert.equal(lrclib.checked, true);
  assert.deepEqual(h.store.getState().settings.lyrics, { vkeys: true, lrclib: true, netease: true, autoAi: false, autoAlign: true });
  assert.equal(h.doc.getElementById("lyrics-auto-ai-toggle"), null);
  vkeys.checked = false;
  await h.fire(vkeys, "change");
  lrclib.checked = false;
  await h.fire(lrclib, "change");
  const netease = h.node<HTMLInputElement>("lyrics-netease-toggle");
  assert.equal(netease.checked, true);
  netease.checked = false;
  await h.fire(netease, "change");
  assert.equal(h.window.localStorage.getItem("bilibili-music.lyrics-netease"), "false");
  assert.deepEqual(h.store.getState().settings.lyrics, { vkeys: false, lrclib: false, netease: false, autoAi: false, autoAlign: true });
  assert.equal(h.window.localStorage.getItem("bilibili-music.lyrics-vkeys"), "false");
  assert.equal(h.window.localStorage.getItem("bilibili-music.lyrics-lrclib"), "false");
  h.window.localStorage.setItem("bilibili-music.lyrics-vkeys", "true");
  h.window.localStorage.setItem("bilibili-music.lyrics-lrclib", "false");
  h.window.localStorage.setItem("bilibili-music.lyrics-auto-ai", "true");
  h.store.actions.settings.restoreLyricsPreferences();
  assert.deepEqual(h.store.getState().settings.lyrics, { vkeys: true, lrclib: false, netease: false, autoAi: true, autoAlign: true });
  assert.equal(vkeys.checked, true);
  assert.equal(lrclib.checked, false);
  h.reply(async (command, args) => command === "get_ai_config"
    ? { apiFormat: "openai-chat-completions", baseUrl: "https://example.test/v1", model: "test-model", hasKey: true, keyHint: "••••1234" }
    : settingsReply(command, args));
  await h.home.refreshAiKeyState();
  await h.microtasks();
  const autoAi = h.node<HTMLInputElement>("lyrics-auto-ai-toggle");
  assert.equal(autoAi.checked, true);
  autoAi.checked = false;
  await h.fire(autoAi, "change");
  assert.equal(h.store.getState().settings.lyrics.autoAi, false);
  assert.equal(h.window.localStorage.getItem("bilibili-music.lyrics-auto-ai"), "false");
});

const human = { language: "zh-Hans", label: "中文", ai: false };
const ai = { language: "ai-zh", label: "中文", ai: true };
const aligned = { reason: null, scale: 1.02, biasMs: 45000, matchedLines: 12, spanMs: 120000, coverage: 0.8,
  spreadMs: 50, beforeMs: 46000, afterMs: 25 };
const musicResult = {
  status: "bound", song_id: "12", offset_ms: 0, matchInfo: { timeScale: 1.1, timelineSource: "version", source: "vkeys" },
  lyrics: { hasLyric: true, lines: [{ time: 10, text: "Ａ保留正文", translation: "保留翻译", words: [{ time: 10, text: "Ａ" }] }] },
};

function calibrationButton(h: PlaybackFixture, text: string) {
  const button = [...h.doc.querySelectorAll<HTMLButtonElement>(".lyrics-controls button")].find(b => b.textContent?.trim() === text);
  assert.ok(button, text);
  return button;
}

test("subtitles only load while visible, preserve the original text, compose only the residual scale and copy safe details", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  let copied = "";
  Object.defineProperty(h.window.navigator, "clipboard", { value: { writeText: async (text: string) => { copied = text; } } });
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return musicResult;
    if (command === "list_subtitles") return { choices: [ai, { ...human, label: "https://example.invalid/private" }] };
    if (command === "get_subtitle_lines") return [{ time: 45, end: 47, text: "合成字幕正文" }];
    if (command === "align_lyrics") return args.captions ? gate.promise : null;
    return responses()(command);
  });
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(h.calls.some(c => c.command === "list_subtitles"), false);
  Object.defineProperty(h.doc, "visibilityState", { configurable: true, value: "hidden" });
  openImmersive(h); await h.microtasks();
  assert.equal(h.calls.some(c => c.command === "list_subtitles"), false);
  Object.defineProperty(h.doc, "visibilityState", { configurable: true, value: "visible" });
  await h.fire(h.doc, "visibilitychange");
  const model = () => h.store.getState().lyricsDisplay;
  assert.equal(model().lines[0].text, "Ａ保留正文");
  assert.equal(model().timeScale, 1.1);
  const target = h.calls.filter(c => c.command === "align_lyrics").at(-1)?.args.target as CommandContract.AlignmentTarget;
  assert.equal(target.versionScale, 1.1);
  assert.equal(target.lyrics[0].text, "A保留正文");
  assert.equal(target.ai, false);
  gate.resolve(aligned); await h.microtasks();
  assert.equal(model().timeScale, 1.1 * 1.02);
  assert.equal(model().offsetMs, 45000);
  assert.equal(model().matchInfo?.timelineSource, "subtitle");
  assert.equal(model().userCalibrated, false);
  assert.deepEqual(model().lines, musicResult.lyrics.lines);
  await h.fire(h.doc.querySelector(".lyrics-line")!, "click");
  assert.ok(Math.abs(h.media.currentTime - 56.22) < 0.0001);
  await h.fire(calibrationButton(h, "+45.0s"), "click");
  await h.fire(calibrationButton(h, "复制详情"), "click");
  assert.match(copied, /zh-Hans/);
  assert.match(copied, /1.12200/);
  assert.doesNotMatch(copied, /正文|翻译|https|private|cookie|sessdata/i);
  await h.fire(calibrationButton(h, "重新校准"), "click");
  assert.equal(model().timeScale, 1.1 * 1.02);
  h.store.actions.settings.setLyricsPreference("autoAlign", false);
  await h.microtasks();
  assert.equal(model().timeScale, 1.1);
  assert.equal(model().offsetMs, 0);
  assert.equal(h.window.localStorage.getItem("bilibili-music.lyrics-auto-align"), "false");
});

test("manual zero wins an in-flight alignment, survives replay, and only restoring automation unlocks it", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  let manual = false;
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return manual ? { ...musicResult, matchInfo: { ...musicResult.matchInfo, userCalibrated: true, timelineSource: "manual" } } : musicResult;
    if (command === "list_subtitles") return { choices: [human] };
    if (command === "align_lyrics") return gate.promise;
    if (command === "set_lyrics_offset") manual = args.offsetMs === 0;
    if (command === "restore_lyrics_timing") manual = false;
    return responses()(command);
  });
  const model = () => h.store.getState().lyricsDisplay;
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  await h.fire(calibrationButton(h, "校准"), "click");
  await h.fire(calibrationButton(h, "手动设为 0"), "click");
  gate.resolve(aligned); await h.microtasks();
  assert.equal(model().offsetMs, 0);
  assert.equal(model().matchInfo?.timelineSource, "manual");
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(manual, true);
  assert.equal(model().userCalibrated, true);
  assert.equal(h.calls.filter(c => c.command === "align_lyrics").length, 1);
  await h.fire(calibrationButton(h, "校准"), "click");
  await h.fire(calibrationButton(h, "恢复原始时间轴"), "click");
  assert.equal(model().matchInfo?.originalTiming, true);
  assert.equal(model().offsetMs, 0);
  assert.equal(model().timeScale, 1.1);
  await h.fire(calibrationButton(h, "恢复自动校准"), "click");
  assert.equal(model().matchInfo?.timelineSource, "subtitle");
  assert.equal(model().offsetMs, 45000);
});

test("没有歌词时自动先用人工字幕，没有才用带标记的 AI 字幕", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return { status: "none", lyrics: null, offset_ms: 1000 };
    if (command === "list_subtitles") return { choices: args.cid === 11 ? [ai, human] : [ai] };
    if (command === "get_subtitle_lines") return [{ time: 4, end: 5, text: args.ai ? "生成" : "人工" }, { time: 12, end: 14, text: "第二句" }];
    return responses()(command);
  });
  const model = () => h.store.getState().lyricsDisplay;
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(model().subtitles.active?.ai, false);
  assert.equal(model().wordSyncReliable, false);
  assert.equal(model().hasWords, false);
  assert.equal(model().timeScale, 1);
  assert.equal(model().offsetMs, 0);
  await h.fire(h.doc.querySelectorAll(".lyrics-line")[1], "click");
  assert.equal(h.media.currentTime, 12);
  assert.equal(model().activeIndex, 1);
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  assert.equal(model().lines[0].text, "生成");
  assert.equal(h.node("lyrics-source").textContent?.trim(), "B 站 AI 字幕 · 中文自动");
  assert.equal(h.window.localStorage.getItem("bilibili-music.subtitle-language"), null, "自动选的不记成偏好");
});

test("纯音乐和合集也按人工、AI 顺序用字幕，迟到的 skip 不会清空字幕，无字幕才显示暂无歌词", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred(), skip = { status: "skip", lyrics: null, offset_ms: 0 };
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return args.cid === 33 ? gate.promise : skip;
    if (command === "list_subtitles") return { choices: args.cid === 11 ? [ai, human] : args.cid === 44 ? [] : [ai] };
    if (command === "get_subtitle_lines") return [{ time: 4, end: 5, text: args.ai ? "生成" : "人工" }];
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(2).bvid, 11); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "人工");
  changeTrack(h, track(2).bvid, 22); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "生成");
  assert.equal(h.node("lyrics-source").textContent?.trim(), "B 站 AI 字幕 · 中文自动");
  changeTrack(h, track(2).bvid, 33); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "生成");
  gate.resolve(skip); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "生成");
  assert.equal(h.store.getState().lyricsDisplay.subtitles.active?.ai, true);
  changeTrack(h, track(2).bvid, 44); await h.microtasks();
  assert.equal(h.store.getState().lyricsDisplay.lines.length, 0);
  assert.equal(h.node("lyrics-placeholder").textContent, "暂无歌词");
  assert.ok(h.doc.querySelector(".immersive-lyrics .lyrics-find"));
});

test("自动字幕失败后按优先级换下一条，翻译和歌词晚到都不重试，手选失败保留原文", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred(), en = { language: "en", label: "英文", ai: false };
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return gate.promise;
    if (command === "list_subtitles") return { choices: [ai, human, en] };
    if (command === "get_subtitle_lines") {
      if (args.language !== "en") throw Error("字幕下载失败");
      return [{ time: 1, end: 4, text: "English" }];
    }
    return responses()(command);
  });
  const fetched = () => h.calls.filter(c => c.command === "get_subtitle_lines").map(c => c.args.language);
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "English");
  gate.resolve({ status: "none", lyrics: null }); await h.microtasks();
  assert.deepEqual(fetched(), [human.language, en.language]);
  await selectValue(h, h.node("lyrics-source"), "human:zh-Hans");
  assert.deepEqual(fetched(), [human.language, en.language, human.language]);
  assert.equal(h.node("lyrics-lines").textContent, "English");
  assert.equal(h.store.getState().lyricsDisplay.subtitles.message, "字幕加载失败");
});

test("空数组和全空白字幕自动跳过，手动选择空字幕只提示并保留已显示的字幕", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const other = { ...human, language: "zh-TW", label: "繁體中文" };
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return { status: "skip", lyrics: null };
    if (command === "list_subtitles") return { choices: [ai, other, human] };
    if (command === "get_subtitle_lines") {
      if (args.language === human.language) return [];
      return [{ time: 1, end: 4, text: args.ai ? "生成" : "   " }];
    }
    return responses()(command);
  });
  const fetched = () => h.calls.filter(c => c.command === "get_subtitle_lines").map(c => c.args.language);
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.deepEqual(fetched(), [human.language, other.language, ai.language]);
  assert.equal(h.node("lyrics-lines").textContent, "生成");
  await selectValue(h, h.node("lyrics-source"), "human:zh-TW");
  assert.deepEqual(fetched(), [human.language, other.language, ai.language, other.language]);
  assert.equal(h.node("lyrics-lines").textContent, "生成");
  assert.equal(h.store.getState().lyricsDisplay.subtitles.message, "字幕加载失败");
});

test("人工字幕失败才试 AI 字幕，全部失败保留封面，受限立即停止", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return { status: "none", lyrics: null };
    if (command === "list_subtitles") return { choices: [human, ai] };
    if (command === "get_subtitle_lines") {
      if (args.cid === 11 && args.ai) return [{ time: 1, end: 4, text: "生成" }];
      throw Error(args.cid === 33 ? "请求受限，请稍后再试" : "字幕下载失败");
    }
    return responses()(command);
  });
  openImmersive(h);
  for (const cid of [11, 22, 33]) {
    changeTrack(h, track(1).bvid, cid); await h.microtasks();
    const model = h.store.getState().lyricsDisplay;
    assert.equal(model.lines[0]?.text, cid === 11 ? "生成" : undefined);
    assert.equal(model.subtitles.checked, true);
    assert.equal(model.subtitles.message, cid === 11 ? "" : cid === 22 ? "字幕加载失败" : "字幕请求受限");
    assert.deepEqual(h.calls.filter(c => c.command === "get_subtitle_lines" && c.args.cid === cid).map(c => c.args.ai), cid === 33 ? [false] : [false, true]);
  }
});

test("stale alignments cannot cross a part, a playback ABA, account replacement, rebinding or dismissal", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gates: ReturnType<typeof deferred>[] = [];
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return musicResult;
    if (command === "list_subtitles") return { choices: [ai] };
    if (command === "align_lyrics") {
      const gate = deferred(); gates.push(gate); return gate.promise;
    }
    if (command === "search_lyrics_songs") return [{ song_id: "23", name: "合成新版本" }];
    if (command === "get_lyrics_by_id") return { hasLyric: true, lines: [{ time: 0, text: "新版本" }] };
    return responses()(command);
  });
  const model = () => h.store.getState().lyricsDisplay;
  openImmersive(h);
  for (const [bv, cid] of [[1, 11], [1, 22], [2, 33], [1, 11]]) {
    changeTrack(h, track(bv).bvid, cid); await h.microtasks();
  }
  h.store.actions.account.applyView({ generation: 2, status: "guest", profile: null, health: "idle", notice: null,
    activePlaybackSource: "guest", cookiesFileState: "missing", checkedAt: null });
  await h.microtasks();
  assert.equal(gates.length, 5);
  await h.fire(h.node("lyrics-match-manual"), "click");
  h.node<HTMLInputElement>("lyrics-manual-input").value = "合成";
  await h.fire(h.node("lyrics-manual-search"), "click");
  await h.fire(h.doc.querySelector(".lyrics-manual-result")!, "click");
  assert.equal(model().lines[0].text, "新版本");
  assert.equal(gates.length, 6);
  for (const gate of gates.slice(0, 5)) gate.resolve(aligned);
  await h.microtasks();
  assert.equal(model().offsetMs, 0);
  assert.equal(model().timeScale, 1);
  closeImmersive(h);
  gates[5].resolve(aligned); await h.microtasks();
  assert.equal(model().offsetMs, 0);
});

test("歌词菜单显示实际来源，手动选择按视频和分 P 保留，恢复自动只清当前分 P", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return { ...musicResult, matchInfo: {
      identity: { state: "confirmed" }, source: args.cid === 22 ? "lrclib" : "vkeys", sync: "line",
    } };
    if (command === "list_subtitles") return { choices: [human, ai] };
    if (command === "get_subtitle_lines") return [{ time: 0, end: 1, text: args.ai ? "生成" : "人工" }];
    if (command === "align_lyrics") return aligned;
    return responses()(command);
  });
  openImmersive(h);
  const load = async (video: number, cid: number) => {
    changeTrack(h, track(video).bvid, cid);
    await h.microtasks();
  };
  const trigger = () => h.node<HTMLButtonElement>("lyrics-source");
  const options = async () => {
    const list = await openSelect(h, trigger());
    const labels = [...list.querySelectorAll("[role=option]")].map(node => node.textContent?.trim());
    await selectKey(h, h.doc.activeElement!, "Escape");
    return labels;
  };
  await load(1, 11);
  const available = ["QQ 音乐 · 逐行", "B 站字幕 · 中文", "B 站 AI 字幕 · 中文"];
  assert.equal(trigger().textContent?.trim(), available[0] + "自动");
  assert.deepEqual(await options(), available);
  await selectValue(h, trigger(), "music");
  assert.equal(trigger().textContent?.trim(), available[0]);
  assert.deepEqual(await options(), [...available, "恢复自动选择"]);
  await selectValue(h, trigger(), "human:zh-Hans");
  assert.equal(trigger().textContent?.trim(), available[1]);
  await load(1, 22);
  assert.equal(trigger().textContent?.trim(), "LRCLIB · 逐行自动");
  await selectValue(h, trigger(), "ai:ai-zh");
  await load(2, 11);
  assert.equal(trigger().textContent?.trim(), available[0] + "自动");
  await load(1, 11);
  assert.equal(trigger().textContent?.trim(), available[1]);
  assert.equal(h.node("lyrics-lines").textContent, "人工");
  await selectValue(h, trigger(), "auto");
  assert.deepEqual(await options(), available);
  assert.equal(trigger().textContent?.trim(), available[0] + "自动");
  await load(1, 22);
  assert.equal(trigger().textContent?.trim(), available[2]);
  assert.equal(h.node("lyrics-lines").textContent, "生成");
});

test("用字幕核对没把握的候选：对得上换成正式歌词，对不上继续用字幕，受限立即停", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const candidate = (id: string) => ({ song_id: id, name: "候选" + id, singer: "甲", duration: 180 });
  let adopted = "", limited = false;
  const cues = ["第一句", "第二句", "第三句"].map((text, index) => ({ time: index * 5, end: index * 5 + 3, text }));
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return adopted ? { ...musicResult, status: "bound", song_id: adopted }
      : { status: "candidates", offset_ms: 0, lyrics: null, candidates: ["1", "2"].map(id => ({ candidate: candidate(id) })), matchInfo: { identity: { state: "pending", bestCandidate: candidate("1") } } };
    if (command === "list_subtitles") return { choices: [ai, human] };
    if (command === "get_subtitle_lines") return cues;
    if (command === "get_lyrics_by_id") { if (limited) throw Error("歌词请求受限"); return { hasLyric: true, lines: cues.map(({ time, text }) => ({ time, text: text + args.songId })) }; }
    if (command === "verify_lyrics_candidate") {
      const { candidate: { song_id }, captions } = args as CommandMap["verify_lyrics_candidate"]["args"];
      assert.deepEqual(captions.map(line => line.text), ["第一句", "第二句", "第三句"]);
      if (song_id !== "2" || args.cid !== 11) return false;
      adopted = song_id; return true;
    }
    if (command === "align_lyrics") return null;
    return responses()(command);
  });
  const count = (command: string) => h.calls.filter(call => call.command === command).length;
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks(); await h.microtasks();
  assert.equal(count("verify_lyrics_candidate"), 2);
  assert.equal(h.node("lyrics-source").textContent?.trim(), "QQ 音乐 · 逐字自动");
  assert.equal(h.doc.querySelector(".lyrics-pending-card"), null);

  adopted = "";
  changeTrack(h, track(1).bvid, 22); await h.microtasks(); await h.microtasks();
  assert.equal(count("verify_lyrics_candidate"), 4);
  assert.equal(h.node("lyrics-lines").textContent, "第一句第二句第三句");
  assert.equal(h.node("lyrics-source").textContent?.trim(), "B 站字幕 · 中文自动");

  limited = true;
  const fetched = count("get_lyrics_by_id");
  changeTrack(h, track(1).bvid, 33); await h.microtasks(); await h.microtasks();
  assert.equal(count("get_lyrics_by_id"), fetched + 1);
  assert.equal(h.node("lyrics-lines").textContent, "第一句第二句第三句");

  // 用户手动选了字幕，就不再核对。
  limited = false;
  h.window.localStorage.setItem(`bilibili-music.lyrics-source:${track(1).bvid}:44`, "human:zh-Hans");
  changeTrack(h, track(1).bvid, 44); await h.microtasks(); await h.microtasks();
  assert.equal(count("verify_lyrics_candidate"), 4);
});

test("低把握时先显示字幕，不弹候选；核对失败保留字幕，成功才换正式歌词", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const candidate = { song_id: "1", name: "候选", singer: "甲", duration: 180 };
  let adopted = false;
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return adopted ? official("1", "正式", { status: "bound" })
      : { status: "candidates", offset_ms: 0, lyrics: null, candidates: [{ candidate }], matchInfo: { identity: { state: "unknown" } } };
    if (command === "list_subtitles") return { choices: [human] };
    if (command === "get_subtitle_lines") return captionRows;
    if (command === "get_lyrics_by_id") return { hasLyric: true, lines: captionRows };
    if (command === "verify_lyrics_candidate") return adopted = args.cid === 22;
    if (command === "align_lyrics") return null;
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks(); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "字幕一字幕二字幕三");
  assert.equal(h.node("lyrics-source").textContent?.trim(), "B 站字幕 · 中文自动");
  assert.equal(h.store.getState().lyricsDisplay.matchPanelOpen, false);
  changeTrack(h, track(1).bvid, 22); await h.microtasks(); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "正式0正式1正式2");
  assert.equal(h.calls.filter(c => c.command === "get_subtitle_lines").length, 2);
});

test("确认时间错位才退到字幕，保留正式歌词和手选来源，证据不足时不换", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let result = { ...aligned, reason: "insufficient", timingConflict: false };
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return official("1", "正式");
    if (command === "list_subtitles") return { choices: [ai] };
    if (command === "get_subtitle_lines") return captionRows;
    if (command === "align_lyrics") return args.captions ? result : null;
    return responses()(command);
  });
  openImmersive(h);
  const load = async (cid: number) => { changeTrack(h, track(1).bvid, cid); await h.microtasks(); await h.microtasks(); };
  const text = () => h.node("lyrics-lines").textContent;
  await load(11);
  assert.equal(text(), "正式0正式1正式2");
  result = { ...result, reason: "drift" };
  await load(12);
  assert.equal(text(), "正式0正式1正式2");
  result = { ...result, reason: "nonlinear", coverage: .2 };
  await load(13);
  assert.equal(text(), "正式0正式1正式2");
  result = { ...aligned, reason: "inconsistent", timingConflict: true };
  await load(22);
  assert.equal(text(), "字幕一字幕二字幕三");
  assert.equal(h.store.getState().lyricsDisplay.subtitles.manual, false);
  await selectValue(h, h.node("lyrics-source"), "music");
  assert.equal(text(), "正式0正式1正式2");
  result = { ...result, reason: "nonlinear" };
  await load(33);
  assert.equal(text(), "字幕一字幕二字幕三");
  await load(22);
  assert.equal(text(), "正式0正式1正式2");
  await selectValue(h, h.node("lyrics-source"), "auto");
  assert.equal(text(), "字幕一字幕二字幕三");
});

test("只有繁体字幕时自动显示简体，手选和记住的繁体保留原文，恢复自动不重复请求", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const choice = { language: "zh-Hant", label: "繁體中文", ai: false };
  h.reply(async command => {
    if (command === "resolve_lyrics") return { status: "none", lyrics: null, offset_ms: 0 };
    if (command === "list_subtitles") return { choices: [choice] };
    if (command === "get_subtitle_lines") return [{ time: 0, end: 2, text: "看著後臺" }];
    return responses()(command);
  });
  openImmersive(h);
  const load = async (cid: number) => { changeTrack(h, track(1).bvid, cid); await h.microtasks(); };
  const text = () => h.node("lyrics-lines").textContent;
  await load(11);
  assert.equal(text(), "看着后台");
  await selectValue(h, h.node("lyrics-source"), "human:zh-Hant");
  assert.equal(text(), "看著後臺");
  await load(22);
  assert.equal(text(), "看着后台");
  await load(11);
  assert.equal(text(), "看著後臺");
  await selectValue(h, h.node("lyrics-source"), "auto");
  assert.equal(text(), "看着后台");
  assert.equal(h.calls.filter(call => call.command === "get_subtitle_lines").length, 3);
});

test("以前全局的字幕语言不再起作用，手动选择只记在当前分 P；迟到的字幕不能覆盖新选择", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const storage = h.window.localStorage;
  const key = `bilibili-music.lyrics-source:${track(1).bvid}:11`;
  storage.setItem("bilibili-music.subtitle-language", "human:zh-Hans");
  storage.setItem("bilibili-music.subtitle-language-track", `${track(1).bvid}:11:12`);
  const gate = deferred();
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return musicResult;
    if (command === "list_subtitles") return { choices: [human, ai] };
    if (command === "align_lyrics") return aligned;
    if (command === "get_subtitle_lines") return args.ai ? gate.promise : [{ time: 0, end: 1, text: "人工" }];
    return responses()(command);
  });
  openImmersive(h);
  changeTrack(h, track(1).bvid, 11); await h.microtasks();
  const button = h.node<HTMLButtonElement>("lyrics-source");
  assert.equal(button.textContent?.trim(), "QQ 音乐 · 逐字自动");
  assert.equal(storage.getItem(key), null);
  await selectValue(h, button, "human:zh-Hans");
  assert.equal(storage.getItem(key), "human:zh-Hans");
  await selectValue(h, button, "ai:ai-zh");
  await selectValue(h, button, "music");
  gate.resolve([{ time: 0, end: 1, text: "旧请求" }]); await h.microtasks();
  assert.equal(button.textContent?.trim(), "QQ 音乐 · 逐字");
  assert.equal(storage.getItem(key), "music");
  assert.equal(h.store.getState().lyricsDisplay.lines[0].text, "Ａ保留正文");
  assert.equal(storage.getItem("bilibili-music.subtitle-language"), "human:zh-Hans", "选过的语言不再写到全局");
});

test("外语歌显示原文，下面是按时间对上的中文；中文晚到不重建句子，每种语言只取一次", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const chinese = deferred(), ja = { language: "ja", label: "日本語", ai: false }, en = { language: "en", label: "English", ai: true };
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return { status: "none", lyrics: null, offset_ms: 0 };
    if (command === "list_subtitles") return { choices: [human, ja, en] };
    if (command === "get_subtitle_lines") return args.language === "ja" ? [{ time: 0, end: 4, text: "夜に駆ける" }, { time: 5, end: 9, text: "二人だけの空" }] : chinese.promise;
    return responses()(command);
  });
  setCurrentTrack(h, "夜に駆ける");
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  const nodes = () => [...h.doc.querySelectorAll(".lyrics-line")], first = nodes();
  assert.deepEqual(first.map(node => node.textContent), ["夜に駆ける", "二人だけの空"]);
  chinese.resolve([{ time: 0, end: 4, text: "奔向夜空" }, { time: 7, end: 12, text: "跨了两句的译文" }]); await h.microtasks();
  assert.deepEqual(nodes().map(node => [...node.children].map(child => child.textContent)), [["夜に駆ける", "奔向夜空"], ["二人だけの空"]]);
  assert.equal(nodes()[0], first[0]);
  const language = calibrationButton(h, "双语");
  await selectValue(h, language, "zh");
  assert.deepEqual(nodes().map(node => node.textContent), ["奔向夜空", "二人だけの空"]);
  await selectValue(h, language, "original");
  assert.deepEqual(nodes().map(node => node.textContent), ["夜に駆ける", "二人だけの空"]);
  await selectValue(h, language, "both");
  assert.equal(nodes()[0].children.length, 2);
  assert.deepEqual(h.calls.filter(call => call.command === "get_subtitle_lines").map(call => call.args.language), ["ja", "zh-Hans"]);
});

test("正式歌词没有翻译时用对得准的中文字幕补上，不进校准；对不准就不补", async t => {
  for (const shift of [0, 2]) {
    const h = await playbackFixture(); t.after(h.dispose);
    const rows = [0, 5, 10, 15, 20, 25].map(time => ({ time, text: "line " + time }));
    h.reply(async command => {
      if (command === "resolve_lyrics") return { status: "auto", song_id: "1", offset_ms: 0, matchInfo: { timeScale: 1, source: "vkeys", recording: "sameRecording", identity: { state: "confirmed" } }, lyrics: { hasLyric: true, lines: rows } };
      if (command === "list_subtitles") return { choices: [human] };
      if (command === "get_subtitle_lines") return rows.map(({ time }) => ({ time: time + shift, end: time + shift + 3, text: "第" + time + "句" }));
      if (command === "align_lyrics") return null;
      return responses()(command);
    });
    openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks(); await h.microtasks();
    assert.equal(h.doc.querySelectorAll(".lyrics-line-translation").length, shift ? 0 : 6);
    assert.equal(h.node("lyrics-source").textContent?.trim(), "QQ 音乐 · 逐行自动");
    const target = h.calls.filter(call => call.command === "align_lyrics").at(-1)?.args.target as CommandContract.AlignmentTarget;
    assert.equal(target.lyrics.some(line => line.translation), false);
  }
});

const untimed = () => official("9", "全文", { status: "untimed", song_name: "唱首歌", singer: "歌手甲",
  candidates: [{ candidate: { song_id: "9", name: "唱首歌", singer: "歌手甲", duration: 215 }, score: 1 }] });

test("时长未核对且没有字幕时显示全文，可以找歌词，也可以直接跟随播放再点句对齐", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "resolve_lyrics" ? untimed() : command === "list_subtitles" ? { choices: [] } : responses()(command));
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(h.doc.querySelectorAll(".lyrics-line").length, 0);
  assert.deepEqual([...h.doc.querySelectorAll(".lyrics-plain-line")].map(line => line.textContent), ["全文0", "全文1", "全文2"]);
  assert.match(h.doc.querySelector(".lyrics-plain-badge")!.textContent!, /时间未核对/);
  const [follow, find] = h.doc.querySelectorAll(".lyrics-plain-header button");
  assert.deepEqual([follow, find].map(button => button.textContent?.trim()), ["跟随播放", "找歌词"]);
  await h.fire(find, "click");
  assert.equal(h.store.getState().lyricsDisplay.matchPanelOpen, true);
  h.reply(async command => command === "get_lyrics_by_id" ? { hasLyric: true, lines: captionRows } : command === "list_subtitles" ? { choices: [] } : responses()(command));
  await h.fire(follow, "click"); await h.microtasks();
  const { status, tapCalibrateMode, matchPanelOpen } = h.store.getState().lyricsDisplay;
  assert.deepEqual({ status, tapCalibrateMode, matchPanelOpen }, { status: "bound", tapCalibrateMode: true, matchPanelOpen: false });
  assert.equal(h.calls.find(call => call.command === "set_lyrics_binding")?.args?.songId, "9");
  assert.equal(h.doc.querySelectorAll(".lyrics-line").length, 3);
});

test("上一首在读全文，下一首点跟随播放并校准后按实际进度换句", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return args.cid === 11 ? official("1", "旧") : untimed();
    if (command === "list_subtitles") return { choices: [] };
    if (command === "get_lyrics_by_id") return { hasLyric: true, lines: captionRows };
    return responses()(command);
  });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  await h.fire(h.node("lyrics-mode-toggle"), "click");
  assert.equal(h.store.getState().lyricsDisplay.full, true);
  changeTrack(h, "", 0); changeTrack(h, track(2).bvid, 22); await h.microtasks();
  h.media.currentTime = 12;
  await h.fire(h.doc.querySelector(".lyrics-plain-follow")!, "click");
  await h.fire(h.doc.querySelectorAll(".lyrics-line")[1], "click");
  h.media.currentTime = 23; await h.fire(h.audio, "timeupdate");
  const { full, activeIndex, offsetMs } = h.store.getState().lyricsDisplay;
  assert.deepEqual({ full, activeIndex, offsetMs }, { full: false, activeIndex: 2, offsetMs: 2000 });
});

test("全文直接点跟随播放，保存失败时可见原因且全文仍在", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => {
    if (command === "resolve_lyrics") return untimed();
    if (command === "list_subtitles") return { choices: [] };
    if (command === "get_lyrics_by_id") return { hasLyric: true, lines: captionRows };
    if (command === "set_lyrics_binding") throw Error("保存失败");
    return responses()(command);
  });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  await h.fire(h.doc.querySelector(".lyrics-plain-follow")!, "click");
  assert.equal(h.store.getState().lyricsDisplay.plainLines.length, 3);
  assert.match(h.node("lyrics-match-hint").textContent!, /加载歌词失败，未更改绑定/);
  assert.equal(h.store.getState().lyricsDisplay.matchPanelOpen, true);
  assert.equal(h.node("lyrics-match-hint").closest(".is-compact, [hidden]"), null);
});

test("时长未核对时等字幕先显示，核对成功后采用正式歌词并校准", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const captions = deferred(), verified = deferred();
  let adopted = false;
  h.reply(async command => {
    if (command === "resolve_lyrics") return adopted ? official("9", "正式", { status: "bound" }) : untimed();
    if (command === "list_subtitles") return { choices: [human] };
    if (command === "get_subtitle_lines") return captions.promise;
    if (command === "get_lyrics_by_id") return { hasLyric: true, lines: captionRows };
    if (command === "verify_lyrics_candidate") { await verified.promise; return adopted = true; }
    if (command === "align_lyrics") return aligned;
    return responses()(command);
  });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(h.doc.querySelectorAll(".lyrics-line").length, 0);
  assert.equal(h.doc.querySelectorAll(".lyrics-plain-line").length, 0);
  captions.resolve(captionRows); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "字幕一字幕二字幕三");
  assert.equal(h.doc.querySelector(".lyrics-plain-view"), null);
  verified.resolve(true); await h.microtasks(); await h.microtasks();
  assert.equal(h.node("lyrics-lines").textContent, "正式0正式1正式2");
  assert.equal(h.store.getState().lyricsDisplay.offsetMs, aligned.biasMs);
});

test("拿不准又没有字幕时只显示封面，找歌词可手动选择；没有时间轴就保留其他结果", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const candidate = { song_id: "7", name: "唱首歌", singer: "歌手甲", duration: 215 };
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return { status: "candidates", offset_ms: 0, lyrics: null, candidates: [{ candidate, score: .7 }], matchInfo: { identity: { state: "pending", bestCandidate: candidate } } };
    if (command === "list_subtitles") return { choices: [] };
    if (command === "get_lyrics_by_id") return args.songId === "7" && h.calls.some(call => call.args?.cid === 22) ? { hasLyric: true, lines: [], plainText: "只有文字" } : { hasLyric: true, lines: [{ time: 0, text: "选中的歌词" }] };
    if (command === "set_lyrics_binding") return null;
    return responses()(command);
  });
  const select = async () => {
    assert.equal(h.doc.querySelector(".lyrics-best"), null);
    assert.equal(h.store.getState().lyricsDisplay.matchPanelOpen, false);
    await h.fire(h.doc.querySelector(".immersive-centered-footer .lyrics-find, .immersive-lyrics .lyrics-find")!, "click");
    await h.fire(h.doc.querySelector("#lyrics-candidates .lyrics-candidate")!, "click");
  };
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.ok(h.doc.querySelector(".immersive-content.is-centered"));
  assert.equal(h.doc.querySelector(".lyrics-line, .lyrics-plain-view"), null);
  assert.equal(h.doc.querySelector(".immersive-centered-footer .lyrics-placeholder")?.textContent, "找到可能的歌词，请确认");
  const menu = await openSelect(h, h.doc.querySelector<HTMLButtonElement>(".immersive-centered-footer .ds-menu-trigger")!);
  assert.equal(menu.querySelector("[role=option]")?.textContent?.trim(), "没有可用字幕");
  await selectKey(h, h.doc.activeElement!, "Escape");
  await select();
  assert.equal(h.node("lyrics-lines").textContent, "选中的歌词");
  assert.deepEqual(h.calls.find(call => call.command === "set_lyrics_binding")?.args, { bvid: track(1).bvid, cid: 11, songId: "7", songName: "唱首歌", singer: "歌手甲" });
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  await select();
  assert.equal(h.store.getState().lyricsDisplay.matchPanelOpen, true);
  assert.match(h.node("lyrics-match-hint").textContent!, /暂无时间轴/);
});

test("左栏等歌词和字幕都有结论才居中，等待期间不来回切", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const lyrics = [deferred(), deferred()], subtitles = [deferred(), deferred()];
  h.reply(async (command, args) => {
    const at = args.cid === 11 ? 0 : 1;
    if (command === "resolve_lyrics") return lyrics[at].promise;
    if (command === "list_subtitles") return subtitles[at].promise;
    return responses()(command);
  });
  const seen: boolean[] = [];
  const centered = () => h.doc.querySelector(".immersive-content")!.classList.contains("is-centered");
  h.store.subscribe(() => { if (seen.at(-1) !== centered()) seen.push(centered()); });
  setCurrentTrack(h, "没有歌词的歌");
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  assert.equal(centered(), false);
  lyrics[0].resolve({ status: "none", lyrics: null, offset_ms: 0 }); await h.microtasks();
  assert.equal(centered(), false);
  subtitles[0].resolve({ choices: [ai] }); await h.microtasks();
  assert.equal(centered(), true);
  // 下一首还在加载时保持居中，有了歌词再让位。
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  assert.equal(centered(), true);
  lyrics[1].resolve({ status: "auto", offset_ms: 0, lyrics: { hasLyric: true, lines: [{ time: 0, text: "有歌词" }] } }); await h.microtasks();
  assert.equal(centered(), false);
  assert.deepEqual(seen, [false, true, false]);
});

test("安卓首曲还没拿到 CID 就暂停，歌词区退出匹配中", async t => {
  const h = await fixture({ playback: true, lyrics: true, android: true, innerWidth: 390 }); t.after(h.dispose);
  const song = track(1);
  const state = { queueRevision: 1, journalSeq: 0, phase: "loading", playWhenReady: true, positionMs: 0, durationMs: 0,
    at: Date.now(), speed: 1, bvid: song.bvid, cid: null, notice: null, frozenAt: null, audioId: null, availableAudioIds: [] };
  const queue = { ...h.store.getState().playbackQueue, queue: [song], currentIndex: 0 };
  h.reply(async command => command === "playback_snapshot" ? { state, queue, pages: [], pagesBvid: "" }
    : command === "merge_playback_journal" ? { merged: 0 } : responses()(command));
  await h.core.restorePlaybackState();
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
  const hint = () => h.doc.getElementById("lyrics-placeholder")!.textContent;
  assert.equal(hint(), "正在匹配歌词…");
  h.ipcListeners.get("playback-remote")!({ payload: { ...state, phase: "paused", playWhenReady: false, at: state.at + 1 } });
  await h.advance(30_000);
  assert.equal(h.store.getState().search.playbackBusy, false);
  assert.equal(hint(), "暂无歌词");
  assert.equal(h.calls.some(c => c.command === "resolve_lyrics" || c.command === "list_subtitles"), false);
});

test("电脑首次分 P 查询失败且没有缓存，取流成功后不再显示正在匹配歌词", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  h.reply(async command => {
    if (command === "get_video_pages") throw Error("分 P 查询失败");
    if (command === "prepare_audio") await gate.promise;
    return responses()(command);
  });
  openImmersive(h);
  h.core.playListItem("direct", [track(1)], 0); await h.microtasks();
  assert.equal(h.node("lyrics-placeholder").textContent, "正在匹配歌词…");
  gate.resolve(null); await h.microtasks();
  await playFor(h, 25_000);
  assert.equal(h.store.getState().search.playbackBusy, false);
  assert.equal(h.store.getState().playbackSession.currentPages.length, 0);
  assert.equal(h.node("lyrics-placeholder").textContent, "暂无歌词");
  assert.equal(h.calls.some(c => c.command === "resolve_lyrics" || c.command === "list_subtitles"), false);
});

test("点切歌的同时撤下上一首的歌词和由它认出的歌手，取流成功后再找新的", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let gate = deferred();
  h.reply(async (command, args) => {
    const first = args.bvId === track(7).bvid || args.bvid === track(7).bvid;
    if (command === "get_video_pages") return [{ page: 1, cid: first ? 70 : 80, part: "", durationSeconds: 60 }];
    if (command === "prepare_audio") return first ? { audioUrl: "http://127.0.0.1/audio/7", title: "曲目7", uploader: "UP7", thumbnailUrl: "", durationSeconds: 60 } : gate.promise;
    if (command === "resolve_lyrics") return official("7", "上一首", { song_name: "曲目7", singer: "歌手甲", matchInfo: { timeScale: 1, source: "vkeys", identity: { state: "confirmed" }, recording: "sameRecording" } });
    if (command === "list_subtitles") return { choices: [] };
    return responses()(command);
  });
  openImmersive(h);
  h.core.playListItem("direct", [track(7), track(8)], 0); await h.microtasks();
  // 声音走起来以后才开始找歌词。
  h.media.paused = false;
  for (const time of [1, 2]) { h.media.currentTime = time; await h.fire(h.audio, "timeupdate"); await h.advance(800); }
  assert.equal(h.node("lyrics-lines").textContent, "上一首0上一首1上一首2");
  assert.equal(h.node("immersive-uploader").textContent, "歌手甲");
  const mixed: string[] = [];
  const placeholders = new Set<string>();
  h.store.subscribe(() => {
    const title = h.node("immersive-title").textContent!, words = h.node("lyrics-lines").textContent!, singer = h.node("immersive-uploader").textContent!;
    if (!words) placeholders.add(h.node("lyrics-placeholder").textContent!);
    if (title === "曲目8" && (words || singer === "歌手甲")) mixed.push(`${singer} ${words}`);
  });
  h.core.playNext(); await h.microtasks();
  assert.equal(h.node("immersive-title").textContent, "曲目8");
  assert.equal(h.node("title").textContent, "曲目8");
  assert.equal(h.node("lyrics-lines").textContent, "");
  assert.equal(h.node("lyrics-placeholder").textContent, "正在匹配歌词…");
  assert.ok(!h.doc.querySelector(".immersive-content.is-centered"));
  assert.deepEqual(mixed, []);
  assert.deepEqual([...placeholders], ["正在匹配歌词…"]);
  gate.reject("Bilibili view request failed: connection closed"); await h.microtasks();
  assert.ok(h.store.getState().playbackSession.pendingResume);
  assert.equal(h.node("lyrics-placeholder").textContent, "暂无歌词");
  gate = deferred();
  const retry = h.core.resumePendingPlayback(); await h.microtasks();
  assert.equal(h.store.getState().search.playbackBusy, true);
  assert.equal(h.node("lyrics-placeholder").textContent, "正在匹配歌词…");
  gate.reject("Bilibili playurl returned HTTP 412 or restricted response"); await retry;
  assert.equal(h.node("lyrics-placeholder").textContent, "暂无歌词");
  assert.equal(resolveCalls(h).length, 1);
});

test("播放页、播放栏、迷你窗和系统媒体显示同一个歌手：同一录音用歌词认出的，翻唱和无法判断的仍是 UP 主", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const session = { metadata: null as { artist: string } | null, playbackState: "none", setPositionState() {}, setActionHandler() {} };
  Object.defineProperty(h.window.navigator, "mediaSession", { configurable: true, value: session });
  Object.defineProperty(globalThis, "MediaMetadata", { configurable: true, value: class { constructor(init: object) { Object.assign(this, init); } } });
  t.after(() => { Reflect.deleteProperty(globalThis, "MediaMetadata"); });
  const ids = [7, 8, 9], relations = ["sameRecording", "originalSong", "unknown"];
  h.reply(async (command, args) => {
    const index = ids.findIndex(id => track(id).bvid === (args.bvId ?? args.bvid));
    if (command === "get_video_pages") return [{ page: 1, cid: 70 + index, part: "", durationSeconds: 60 }];
    if (command === "prepare_audio") return { audioUrl: `http://127.0.0.1/audio/${index}`, title: `曲目${ids[index]}`, uploader: `UP${ids[index]}`, thumbnailUrl: "", durationSeconds: 60 };
    if (command === "resolve_lyrics") return official(String(index), "词", { song_name: "曲目", singer: "原唱",
      matchInfo: { timeScale: 1, source: "vkeys", identity: { state: "confirmed" }, recording: relations[index] } });
    return responses()(command);
  });
  const shown = () => [h.node("immersive-uploader").textContent, h.node("uploader").textContent, selectMiniPlayerSnapshot(h.store.getState()).uploader, session.metadata?.artist];
  openImmersive(h);
  h.core.playListItem("direct", ids.map(track), 0); await h.microtasks();
  for (const [index, id] of ids.entries()) {
    assert.deepEqual(shown(), Array(4).fill(`UP${id}`), "歌词还没回来");
    for (const time of [1, 2]) { h.media.paused = false; h.media.currentTime = time; await h.fire(h.audio, "timeupdate"); await h.advance(800); }
    assert.equal(h.store.getState().lyricsDisplay.resolvedTrack?.singer, "原唱");
    assert.deepEqual(shown(), Array(4).fill(index === 0 ? "原唱" : `UP${id}`), relations[index]);
    h.core.playNext();
    if (index < ids.length - 1) assert.ok(!shown().includes("原唱"), "切歌当场撤下");
    h.media.currentTime = 0; await h.microtasks();
  }
});

const captionRows = [{ time: 0, end: 9, text: "字幕一" }, { time: 10, end: 19, text: "字幕二" }, { time: 20, end: 29, text: "字幕三" }];
const official = (songId: string, text: string, extra = {}) => ({ status: "auto", song_id: songId, offset_ms: 0, matchInfo: { timeScale: 1, source: "vkeys", identity: { state: "confirmed" } },
  lyrics: { hasLyric: true, lines: [0, 10, 20].map((time, index) => ({ time, text: text + index })) }, ...extra });

async function captionFixture(more: () => unknown = () => official("1", "正式")) {
  const h = await playbackFixture(), lyrics: ReturnType<typeof deferred>[] = [];
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") {
      if ((args as CommandMap["resolve_lyrics"]["args"]).options.more) return more();
      lyrics.push(deferred()); return lyrics.at(-1)!.promise;
    }
    if (command === "list_subtitles") return { choices: [human] };
    if (command === "get_subtitle_lines") return captionRows;
    if (command === "align_lyrics") return null;
    return responses()(command);
  });
  const at = async (time: number) => { h.media.currentTime = time; h.audio.dispatchEvent(new h.window.Event("timeupdate")); await h.microtasks(); };
  h.media.paused = false;
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks(); await at(3);
  const text = () => h.node("lyrics-lines").textContent;
  return { h, lyrics, at, text, count: (command: string) => h.calls.filter(call => call.command === command).length };
}

const retryableFailure = { status: "error", retryable: true, lyrics: null, offset_ms: 0 };

test("歌词网络故障、超时或服务端故障时，等三秒按原条件再查一次", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  openImmersive(h);
  for (const [cid, message] of [[11, ""], [22, "歌词服务请求超时"], [33, "歌词服务 HTTP 503 Service Unavailable"]] as const) {
    let attempts = 0;
    h.reply(async command => {
      if (command === "list_subtitles") return { choices: [] };
      if (command !== "resolve_lyrics") return responses()(command);
      if (++attempts > 1) return official("1", "恢复");
      if (message) throw Error(message);
      return retryableFailure;
    });
    changeTrack(h, track(1).bvid, cid); await h.microtasks(); await h.advance(2_999);
    assert.equal(attempts, 1);
    await h.advance(1);
    assert.equal(attempts, 2);
    assert.deepEqual(resolveCalls(h).at(-1)?.args, resolveCalls(h).at(-2)?.args);
    assert.equal(h.node("lyrics-lines").textContent, "恢复0恢复1恢复2");
  }
});

test("两次加载失败后停止，点击重试正常查找，不强制重匹配；确实没找到才提示暂无歌词", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async (command, args) => {
    if (command === "list_subtitles") return { choices: [] };
    if (command !== "resolve_lyrics") return responses()(command);
    if (args.cid === 22) return { status: "none", lyrics: null };
    return resolveCalls(h).length <= 2 ? retryableFailure : official("1", "恢复");
  });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks(); await h.advance(10_000);
  assert.equal(resolveCalls(h).length, 2);
  const hint = () => h.doc.querySelector(".immersive-centered-footer .lyrics-placeholder")?.textContent;
  assert.equal(hint(), "歌词加载失败");
  const retry = h.doc.querySelector(".immersive-centered-footer .lyrics-retry")!;
  assert.equal(retry.textContent?.trim(), "重试");
  await h.fire(retry, "click");
  assert.equal(resolveCalls(h).length, 3);
  assert.deepEqual(resolveCalls(h)[2].args, resolveCalls(h)[0].args);
  assert.equal(h.node("lyrics-lines").textContent, "恢复0恢复1恢复2");
  changeTrack(h, track(1).bvid, 22); await h.microtasks(); await h.advance(6_000);
  assert.equal(resolveCalls(h).length, 4);
  assert.equal(h.node("lyrics-placeholder").textContent, "暂无歌词");
  assert.equal(h.doc.querySelector(".lyrics-retry"), null);
});

test("自动重试不清掉先到的字幕，也不重复下载字幕", async t => {
  const f = await captionFixture(); t.after(f.h.dispose);
  f.lyrics[0].resolve(retryableFailure); await f.h.microtasks();
  assert.equal(f.text(), "字幕一字幕二字幕三");
  await f.h.advance(3_000);
  assert.equal(f.lyrics.length, 2);
  assert.equal(f.text(), "字幕一字幕二字幕三");
  f.lyrics[1].resolve(official("2", "恢复")); await f.h.microtasks(); await f.at(10.5);
  assert.equal(f.text(), "恢复0恢复1恢复2");
  assert.deepEqual([f.count("list_subtitles"), f.count("get_subtitle_lines")], [1, 1]);
});

test("字幕列表和正文分别重试一次，人工字幕恢复后不用 AI，均失败时给出重试入口", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  openImmersive(h);
  for (const cid of [11, 22, 33]) {
    let lists = 0, files = 0;
    h.reply(async (command, args) => {
      if (command === "resolve_lyrics") return { status: "skip" };
      if (command === "list_subtitles") {
        if (++lists === 1 || cid === 22) throw Error("字幕网络请求失败");
        return { choices: cid === 11 ? [human, ai] : [human] };
      }
      if (command === "get_subtitle_lines") {
        if (++files === 1 || cid === 33) throw Error("HTTP 502");
        assert.equal(args.ai, false);
        return captionRows;
      }
      return responses()(command);
    });
    changeTrack(h, track(1).bvid, cid); await h.microtasks();
    assert.equal(h.doc.querySelector(".lyrics-retry"), null);
    await h.advance(3_000);
    assert.deepEqual([lists, files], [2, cid === 22 ? 0 : 1]);
    await h.advance(6_000);
    assert.deepEqual([lists, files], [2, cid === 22 ? 0 : 2]);
    assert.equal(h.node("lyrics-lines").textContent, cid === 11 ? "字幕一字幕二字幕三" : "");
    if (cid !== 11) assert.equal(h.node("lyrics-placeholder").textContent, "歌词加载失败");
    assert.equal(Boolean(h.doc.querySelector(".lyrics-retry")), cid !== 11);
  }
});

test("记住的手选字幕仍在重试时，正式歌词先返回空结果也不显示暂无歌词", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const lyrics = deferred();
  let files = 0;
  h.window.localStorage.setItem("bilibili-music.lyrics-source:" + track(1).bvid + ":11", "human:zh-Hans");
  h.reply(async command => {
    if (command === "resolve_lyrics") return lyrics.promise;
    if (command === "list_subtitles") return { choices: [human, ai] };
    if (command === "get_subtitle_lines") {
      if (++files === 1) throw Error("字幕网络请求失败");
      return captionRows;
    }
    return responses()(command);
  });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  lyrics.resolve({ status: "none" }); await h.microtasks();
  assert.equal(h.store.getState().lyricsDisplay.subtitles.checked, false);
  assert.equal(h.node("lyrics-placeholder").textContent, "正在找歌词…");
  await h.advance(3_000);
  assert.equal(h.store.getState().lyricsDisplay.subtitles.manual, true);
  assert.equal(h.node("lyrics-lines").textContent, "字幕一字幕二字幕三");
  assert.equal(files, 2);
});

test("补查接管临时错误，不再重试补查或主动 AI", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: true };
    if (command === "list_subtitles") return { choices: [] };
    if (command === "resolve_lyrics") {
      const { more, useAi } = (args as CommandMap["resolve_lyrics"]["args"]).options;
      if (useAi) throw Error("HTTP 503");
      return { ...retryableFailure, more: !more };
    }
    return responses()(command);
  });
  await h.home.refreshAiKeyState();
  h.store.actions.settings.setLyricsPreference("autoAi", true);
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks(); await h.advance(6_000);
  assert.equal(resolveCalls(h).length, 2);
  assert.equal(resolveOptions(h)?.more, true);
  await h.fire(h.node("lyrics-match-ai-retry"), "click"); await h.advance(6_000);
  assert.equal(resolveOptions(h)?.useAi, true);
  assert.equal(resolveCalls(h).length, 3);
});

test("手选来源取消等待中的重试，保留所选字幕", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return retryableFailure;
    if (command === "list_subtitles") return { choices: [human, ai] };
    if (command === "get_subtitle_lines") return args.ai ? [{ time: 0, end: 1, text: "手选" }] : captionRows;
    return responses()(command);
  });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  await selectValue(h, h.node("lyrics-source"), "ai:" + ai.language);
  await h.advance(5_000);
  assert.equal(resolveCalls(h).length, 1);
  assert.equal(h.node("lyrics-lines").textContent, "手选");
  assert.equal(h.store.getState().lyricsDisplay.subtitles.manual, true);
});

test("当前歌词请求过期后等播放继续再查，不停在加载中", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => {
    if (command === "list_subtitles") return { choices: [] };
    if (command !== "resolve_lyrics") return responses()(command);
    if (resolveCalls(h).length === 1) throw Error("歌词请求已过期");
    return official("1", "恢复");
  });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks(); await h.advance(4_000);
  assert.equal(h.store.getState().lyricsDisplay.status, "idle");
  assert.equal(resolveCalls(h).length, 1);
  await playFor(h, 100); await playFor(h, 1_000);
  assert.equal(resolveCalls(h).length, 2);
  assert.equal(h.node("lyrics-lines").textContent, "恢复0恢复1恢复2");

  const late = deferred();
  h.reply(async command => {
    if (command === "resolve_lyrics") throw Error("歌词请求已过期");
    if (command === "list_subtitles") return late.promise;
    if (command === "get_subtitle_lines") return captionRows;
    return responses()(command);
  });
  changeTrack(h, track(1).bvid, 22); await h.microtasks();
  late.resolve({ choices: [human] }); await h.microtasks();
  await playFor(h, 100); await playFor(h, 1_000);
  assert.equal(resolveCalls(h).length, 3);
  assert.equal(h.node("lyrics-lines").textContent, "字幕一字幕二字幕三");
});

test("切歌、换账号或修改歌词来源会取消旧的延时重试", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  let fail = false;
  h.reply(async command => command === "resolve_lyrics" ? fail ? retryableFailure : official("1", "新歌")
    : command === "list_subtitles" ? { choices: [] } : responses()(command));
  openImmersive(h);
  for (const [cid, cancel] of [
    [11, () => changeTrack(h, track(2).bvid, 22)],
    [33, () => h.store.actions.account.applyView({ generation: 2, status: "guest", profile: null, health: "idle", notice: null,
      activePlaybackSource: "guest", cookiesFileState: "missing", checkedAt: null })],
    [44, () => h.store.actions.settings.setLyricsPreference("vkeys", false)],
  ] as const) {
    fail = true;
    changeTrack(h, track(1).bvid, cid); await h.microtasks();
    assert.equal(resolveCalls(h).at(-1)?.args.cid, cid);
    fail = false;
    cancel(); await h.microtasks();
    const count = resolveCalls(h).length;
    await h.advance(5_000);
    assert.equal(resolveCalls(h).length, count);
  }
});

test("字幕先显示，有把握的歌词等换句再换；补查到更好的也等换句", async t => {
  let further = 0;
  const f = await captionFixture(() => { further++; return official("2", "更好"); }); t.after(f.h.dispose);
  assert.equal(f.text(), "字幕一字幕二字幕三");
  f.lyrics[0].resolve(official("1", "正式", { more: true })); await f.h.microtasks(); await f.at(5);
  assert.equal(f.text(), "字幕一字幕二字幕三");
  await f.at(10.5);
  assert.equal(f.text(), "正式0正式1正式2");
  assert.equal(f.h.store.getState().lyricsDisplay.activeIndex, 1);
  assert.equal(f.h.node("lyrics-source").textContent?.trim(), "QQ 音乐 · 逐行自动");
  assert.deepEqual([further, f.count("list_subtitles"), f.count("get_subtitle_lines")], [1, 1, 1]);
  await f.at(20.5);
  assert.equal(f.text(), "更好0更好1更好2");
});

test("歌词没把握、出错或受限都不清掉已显示的字幕；手动选的字幕不被歌词替换", async t => {
  for (const status of ["none", "plain", "error", "blocked"]) {
    const f = await captionFixture(); t.after(f.h.dispose);
    f.lyrics[0].resolve({ status, song_id: "", offset_ms: 0, lyrics: status === "plain" ? { plainText: "纯文本", lines: [] } : null }); await f.h.microtasks();
    assert.equal(f.text(), "字幕一字幕二字幕三", status);
    if (status === "blocked") assert.equal(f.count("align_lyrics") + f.count("get_lyrics_by_id"), 0);
  }
  const f = await captionFixture(); t.after(f.h.dispose);
  await selectValue(f.h, f.h.node("lyrics-source"), "human:zh-Hans");
  f.lyrics[0].resolve(official("1", "正式")); await f.h.microtasks(); await f.at(10.5);
  assert.equal(f.text(), "字幕一字幕二字幕三");
});

test("等换句时手选另一条字幕，下载失败也保留原来的字幕、来源和偏移", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const lyrics = deferred(), download = deferred();
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics") return lyrics.promise;
    if (command === "list_subtitles") return { choices: [human, ai] };
    if (command === "get_subtitle_lines") return args.ai ? download.promise : captionRows;
    return responses()(command);
  });
  h.media.paused = false;
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  h.media.currentTime = 2; await h.fire(h.audio, "timeupdate");
  lyrics.resolve(official("1", "正式", { offset_ms: 5000 })); await h.microtasks();
  await selectValue(h, h.node("lyrics-source"), "ai:ai-zh");
  h.media.currentTime = 11; await h.fire(h.audio, "timeupdate");
  const during = h.node("lyrics-lines").textContent;
  download.resolve([]); await h.microtasks();
  assert.equal(during, "字幕一字幕二字幕三");
  assert.equal(h.node("lyrics-lines").textContent, during);
  assert.equal(h.node("lyrics-source").textContent?.trim(), "B 站字幕 · 中文自动");
  assert.equal(h.store.getState().lyricsDisplay.offsetMs, 0);
  assert.equal(h.store.getState().lyricsDisplay.subtitles.message, "字幕加载失败");
  await selectValue(h, h.node("lyrics-source"), "music");
  assert.equal(h.node("lyrics-lines").textContent, "正式0正式1正式2");
  assert.equal(h.store.getState().lyricsDisplay.offsetMs, 5000);
});

test("等换句时切分 P，旧歌既不显示也不补查抢占新歌", async t => {
  const f = await captionFixture(); t.after(f.h.dispose);
  f.lyrics[0].resolve(official("1", "旧歌", { more: true })); await f.h.microtasks();
  changeTrack(f.h, track(1).bvid, 22); await f.h.microtasks(); await f.at(10.5);
  assert.deepEqual(resolveCalls(f.h).map(call => call.args.cid), [11, 22]);
  assert.equal(f.text(), "字幕一字幕二字幕三");
  f.lyrics[1].resolve(official("2", "新歌")); await f.h.microtasks(); await f.at(20.5);
  assert.equal(f.text(), "新歌0新歌1新歌2");
});

test("播放稳定才静默找词和字幕，打开沿用在途结果，只有打开后才允许自动 AI", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: true };
    if (command === "resolve_lyrics") return args.cid === 33 ? gate.promise : { status: "none" };
    if (command === "list_subtitles") return { choices: [human] };
    if (command === "get_subtitle_lines") return captionRows;
    if (command === "align_lyrics") return null;
    return responses()(command);
  });
  await h.home.refreshAiKeyState();
  h.store.actions.settings.setLyricsPreference("autoAi", true);
  const progress = (ms: number) => playFor(h, ms);
  Object.defineProperty(h.doc, "visibilityState", { configurable: true, value: "hidden" });
  changeTrack(h, track(1).bvid, 11); await progress(20); await progress(2000);
  Object.defineProperty(h.doc, "visibilityState", { configurable: true, value: "visible" });
  for (const cid of [11, 22, 33]) { changeTrack(h, track(1).bvid, cid); await progress(150); }
  assert.equal(resolveCalls(h).length, 0);
  await progress(1100);
  assert.deepEqual(resolveCalls(h).map(c => c.args.cid), [33]);
  assert.equal(resolveOptions(h)?.useAi, false);
  assert.equal(resolveOptions(h)?.autoAi, false);
  assert.equal(h.store.getState().lyricsDisplay.lines[0]?.text, "字幕一");
  openImmersive(h); await h.microtasks();
  gate.resolve(official("1", "正式")); await h.microtasks(); await progress(10000);
  assert.equal(resolveCalls(h).length, 1);
  assert.equal(h.calls.filter(c => c.command === "list_subtitles").length, 1);
  assert.equal(h.store.getState().lyricsDisplay.lines[0]?.text, "正式0");
  closeImmersive(h);
  changeTrack(h, track(1).bvid, 44); await progress(100); await progress(1100); await progress(1200);
  assert.equal(resolveCalls(h).length, 2);
  assert.equal(resolveOptions(h)?.autoAi, false);
  openImmersive(h); await h.microtasks();
  assert.equal(resolveCalls(h).length, 3);
  assert.equal(resolveOptions(h)?.more, true);
  assert.equal(resolveOptions(h)?.autoAi, true);
  h.store.actions.playbackDisplay.setSessionState("playing");
  for (const cid of [55, 66, 77]) { changeTrack(h, track(1).bvid, cid); await progress(150); }
  assert.equal(resolveCalls(h).length, 3);
  await progress(1100);
  assert.deepEqual(resolveCalls(h).slice(3).map(call => call.args.cid), [77]);
});

test("Windows 最小化期间字幕列表返回，恢复主窗继续字幕且不重查正式歌词", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  Object.defineProperty(h.doc, "hidden", { configurable: true, value: false });
  const list = deferred();
  h.reply(async command => {
    if (command === "resolve_lyrics") return { status: "none", lyrics: null };
    if (command === "list_subtitles") return list.promise;
    if (command === "get_subtitle_lines") return captionRows;
    return responses()(command);
  });
  openImmersive(h); changeTrack(h, track(1).bvid, 11); await h.microtasks();
  const hidden = async (value: boolean) => { h.doc.documentElement.dataset.windowHidden = String(value); await h.microtasks(); };
  await hidden(true);
  list.resolve({ choices: [human] }); await h.microtasks();
  assert.equal(h.calls.some(c => c.command === "get_subtitle_lines"), false);
  await hidden(false);
  assert.equal(h.node("lyrics-lines").textContent, "字幕一字幕二字幕三");
  assert.equal(h.store.getState().lyricsDisplay.subtitles.checked, true);
  assert.equal(resolveCalls(h).length, 1);
  assert.equal(h.calls.filter(c => c.command === "get_subtitle_lines").length, 1);
});

test("静默取字幕时退到后台不下载正文，再打开只继续字幕，保留正式歌词的查询结果", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const gate = deferred();
  h.reply(async command => {
    if (command === "resolve_lyrics") return { status: "none" };
    if (command === "list_subtitles") return gate.promise;
    if (command === "get_subtitle_lines") return captionRows;
    return responses()(command);
  });
  changeTrack(h, track(1).bvid, 11);
  await playFor(h, 100); await playFor(h, 1100);
  Object.defineProperty(h.doc, "visibilityState", { configurable: true, value: "hidden" });
  gate.resolve({ choices: [human] }); await h.microtasks();
  assert.equal(h.calls.some(call => call.command === "get_subtitle_lines"), false);
  Object.defineProperty(h.doc, "visibilityState", { configurable: true, value: "visible" });
  openImmersive(h); await h.microtasks();
  assert.equal(resolveCalls(h).length, 1);
  assert.equal(h.store.getState().lyricsDisplay.lines[0]?.text, "字幕一");
});

test("播放十秒后仍在等待重试时不准备下一首", async t => {
  const f = await captionFixture(); t.after(f.h.dispose);
  const { h } = f, queue = h.store.actions.playbackQueue;
  queue.replaceQueue([track(1), track(2)]); queue.selectIndex(0, false, null);
  const before = f.count("get_cached_video_pages");
  await playFor(h, 100); await playFor(h, 9_500);
  f.lyrics[0].resolve(retryableFailure); await h.microtasks(); await playFor(h, 1_000);
  assert.equal(f.count("get_cached_video_pages"), before);
  await playFor(h, 2_000);
  assert.equal(f.lyrics.length, 2);
  f.lyrics[1].resolve({ status: "none" }); await h.microtasks(); await playFor(h, 500);
  assert.equal(f.count("get_cached_video_pages"), before + 1);
});

test("当前歌词和补查都结束后才准备下一首", async t => {
  const more = deferred(), f = await captionFixture(() => more.promise); t.after(f.h.dispose);
  const { h } = f, queue = h.store.actions.playbackQueue;
  queue.replaceQueue([track(1), track(2)]); queue.selectIndex(0, false, null);
  const asked = () => h.calls.filter(call => call.command === "get_cached_video_pages" && JSON.stringify(call.args.bvids) === JSON.stringify([track(2).bvid])).length;
  const before = asked();
  await playFor(h, 100); await playFor(h, 11_000);
  assert.equal(asked(), before);
  f.lyrics[0].resolve(official("1", "正式", { more: true })); await h.microtasks();
  await playFor(h, 6_000);
  assert.equal(resolveOptions(h)?.more, true);
  assert.equal(asked(), before);
  more.resolve(official("1", "正式")); await h.microtasks();
  await playFor(h, 500); await playFor(h, 500);
  assert.equal(asked(), before + 1);
});

const singlePage = (n: number) => ({ videos: 1, title: track(n).title, pages: [{ page: 1, cid: n * 11, part: "", duration: 60 }] });
async function prefetchFixture() {
  const h = await playbackFixture(), queue = h.store.actions.playbackQueue;
  const reply = async (command: string, args: Record<string, unknown>) => {
    if (command === "get_video_meta") return singlePage(Number(String(args.bvid).slice(2)));
    if (command === "resolve_lyrics") return official(String(args.cid), args.cid === 22 ? "下一首" : "当前");
    if (command === "list_subtitles") return { choices: [human] };
    if (command === "get_subtitle_lines") return captionRows;
    return responses()(command);
  };
  h.reply(reply);
  queue.replaceQueue([track(1), track(2), track(3)]);
  openImmersive(h);
  const play = async (n: number) => {
    queue.selectIndex(n - 1, false, null);
    h.store.actions.playbackDisplay.setCurrentTrack({ ...track(n), hasCurrent: true });
    h.media.paused = true;
    h.media.currentTime = 0;
    changeTrack(h, track(n).bvid, n * 11);
    await h.microtasks(); await playFor(h, 100);
  };
  const counts = (n: number) => ["get_video_meta", "resolve_lyrics", "list_subtitles", "get_subtitle_lines"]
    .map(command => h.calls.filter(c => c.command === command && c.args.bvid === track(n).bvid).length);
  return { h, queue, reply, play, counts };
}

test("顺序播放稳定约十秒后准备下一首，提前切过去复用歌词、字幕列表和正文", async t => {
  const { h, play, counts } = await prefetchFixture(); t.after(h.dispose);
  await play(1); await playFor(h, 9_000);
  assert.deepEqual(counts(2), [0, 0, 0, 0]);
  await playFor(h, 1_500); await playFor(h, 500);
  assert.deepEqual(counts(2), [1, 1, 1, 1]);
  assert.deepEqual(counts(3), [0, 0, 0, 0]);
  await play(2);
  assert.equal(h.store.getState().lyricsDisplay.lines[0]?.text, "下一首0");
  await selectValue(h, h.node("lyrics-source"), "human:zh-Hans");
  assert.equal(h.store.getState().lyricsDisplay.lines[0]?.text, "字幕一");
  assert.deepEqual(counts(2), [1, 1, 1, 1]);
});

test("预取歌词和人工字幕失败，切到这首时重新请求，不沿用失败或退回的 AI 字幕", async t => {
  const { h, play, reply } = await prefetchFixture(); t.after(h.dispose);
  const lyrics = deferred();
  let music = 0, humanLines = 0;
  h.reply(async (command, args) => {
    if (args.cid === 22) {
      if (command === "resolve_lyrics") return ++music === 1 ? retryableFailure : lyrics.promise;
      if (command === "list_subtitles") return { choices: [human, ai] };
      if (command === "get_subtitle_lines") {
        if (args.ai) return [{ time: 0, end: 9, text: "AI 字幕" }];
        if (++humanLines === 1) throw Error("字幕下载失败");
      }
    }
    return reply(command, args);
  });
  await play(1); await playFor(h, 10_500); await playFor(h, 4_000);
  assert.deepEqual([music, humanLines], [1, 1]);
  await play(2);
  assert.deepEqual([music, humanLines], [2, 2]);
  assert.equal(h.node("lyrics-lines").textContent, "字幕一字幕二字幕三");
  lyrics.resolve(official("2", "恢复")); await h.microtasks(); await playFor(h, 10_500);
  assert.equal(h.node("lyrics-lines").textContent, "恢复0恢复1恢复2");
});

test("拖动进度、暂停和缓冲的时间不算稳定播放", async t => {
  const { h, play, counts } = await prefetchFixture(); t.after(h.dispose);
  await play(1); await playFor(h, 1_500);
  h.media.currentTime = 45; await playFor(h, 0);
  assert.deepEqual(counts(2), [0, 0, 0, 0]);
  let seeking = true;
  Object.defineProperty(h.audio, "seeking", { get: () => seeking });
  h.dispatch(h.audio, "seeking"); h.media.currentTime = 65;
  await h.advance(11_000); h.dispatch(h.audio, "timeupdate");
  seeking = false; h.dispatch(h.audio, "seeked"); await playFor(h, 500);
  assert.deepEqual(counts(2), [0, 0, 0, 0]);
  h.media.paused = true; h.dispatch(h.audio, "pause"); h.dispatch(h.audio, "timeupdate");
  await h.advance(11_000); await playFor(h, 500);
  assert.deepEqual(counts(2), [0, 0, 0, 0]);
  await h.advance(11_000); h.dispatch(h.audio, "timeupdate"); await playFor(h, 500);
  assert.deepEqual(counts(2), [0, 0, 0, 0]);
  await playFor(h, 10_500);
  assert.deepEqual(counts(2), [1, 1, 1, 1]);
});

test("快速切歌重新计时，插入新的下一首后丢弃旧目标迟到的分 P 信息", async t => {
  const { h, queue, play, counts, reply } = await prefetchFixture(); t.after(h.dispose);
  const stale = deferred();
  h.reply((command, args) => command === "get_video_meta" && args.bvid === track(3).bvid ? stale.promise : reply(command, args));
  await play(1); await playFor(h, 7_000);
  await play(2); await playFor(h, 4_000);
  assert.equal(counts(2)[0], 0);
  assert.deepEqual(counts(3), [0, 0, 0, 0]);
  await playFor(h, 6_500);
  assert.deepEqual(counts(3), [1, 0, 0, 0]);
  queue.insertNextVideo(track(4));
  stale.resolve(singlePage(3)); await h.microtasks();
  await playFor(h, 500); await playFor(h, 500);
  assert.deepEqual(counts(3), [1, 0, 0, 0]);
  assert.deepEqual(counts(4), [1, 1, 1, 1]);
});

test("切换随机只准备已经排好的下一首，不消耗顺序，迟到的旧歌词不影响新目标", async t => {
  const { h, queue, play, counts, reply } = await prefetchFixture(); t.after(h.dispose);
  const stale = deferred();
  h.reply((command, args) => command === "resolve_lyrics" && args.cid === 22 ? stale.promise : reply(command, args));
  await play(1); await playFor(h, 10_500);
  assert.deepEqual(counts(2), [1, 1, 1, 1]);
  queue.changeShuffle(true, () => .9);
  await playFor(h, 500);
  stale.resolve({ status: "blocked" }); await h.microtasks(); await playFor(h, 500);
  assert.deepEqual(h.store.getState().playbackQueue.randomRemaining, [1, 2]);
  assert.deepEqual(counts(3), [1, 1, 1, 1]);
  assert.equal(h.store.getState().lyricsDisplay.status, "auto");
  await play(3);
  assert.deepEqual(counts(3), [1, 1, 1, 1]);
});

test("下一首预取受限不阻塞当前歌曲重匹配时的字幕", async t => {
  const { h, play, reply, counts } = await prefetchFixture(); t.after(h.dispose);
  const rematch = deferred();
  h.reply(async (command, args) => {
    if (command === "resolve_lyrics" && args.cid === 22) return { status: "blocked", lyrics: null };
    if (command === "resolve_lyrics" && args.force) return rematch.promise;
    return reply(command, args);
  });
  await play(1); await playFor(h, 10_500);
  assert.equal(counts(2)[1], 1);
  await h.fire(h.node("lyrics-match-rematch"), "click");
  assert.equal(h.node("lyrics-lines").textContent, "字幕一字幕二字幕三");
  rematch.resolve(official("1", "当前")); await h.microtasks();
});

for (const blocked of ["resolve_lyrics", "list_subtitles", "get_subtitle_lines"]) {
  test(`预取 ${blocked} 受限，十分钟后切歌仍不再请求`, async t => {
    const { h, play, reply, counts } = await prefetchFixture(); t.after(h.dispose);
    h.reply(async (command, args) => {
      if (args.cid === 22) {
        if (command === "resolve_lyrics") return { status: command === blocked ? "blocked" : "none", lyrics: null };
        if (command === blocked) throw Error("字幕请求受限");
      }
      return reply(command, args);
    });
    h.media.duration = 640;
    await play(1); await playFor(h, 10_500);
    const before = counts(2);
    assert.equal(h.calls.filter(c => c.command === blocked && c.args.cid === 22).length, 1);
    await playFor(h, 601_000);
    changeTrack(h, "", 0); await play(2); await playFor(h, 11_000);
    assert.deepEqual(counts(2), before);
    assert.deepEqual(counts(3), [0, 0, 0, 0]);
    assert.match(h.node("lyrics-placeholder").textContent!, /受限/);
  });
}

test("当前字幕未读完不预取，长歌进入尾段后仅复核一次下一首的字幕", async t => {
  const { h, play, counts, reply } = await prefetchFixture(); t.after(h.dispose);
  const captions = deferred();
  h.reply((command, args) => command === "get_subtitle_lines" && args.cid === 11 ? captions.promise : reply(command, args));
  h.media.duration = 640;
  await play(1); await playFor(h, 10_500);
  assert.equal(counts(1)[3], 1);
  assert.deepEqual(counts(2), [0, 0, 0, 0]);
  captions.resolve(captionRows); await h.microtasks(); await playFor(h, 500);
  assert.deepEqual(counts(2), [1, 1, 1, 1]);
  await playFor(h, 601_000); await playFor(h, 2_000); await playFor(h, 8_000);
  assert.deepEqual(counts(2), [1, 1, 2, 2]);
});

test("补查受限后保留正在显示的歌词，也不再预取下一首", async t => {
  const f = await captionFixture(() => ({ status: "blocked" })); t.after(f.h.dispose);
  const { h } = f, queue = h.store.actions.playbackQueue;
  queue.replaceQueue([track(1), track(2)]); queue.selectIndex(0, false, null);
  f.lyrics[0].resolve(official("1", "正式", { more: true })); await h.microtasks(); await f.at(11);
  const count = f.count("get_cached_video_pages");
  await playFor(h, 100); await playFor(h, 11_000);
  await f.at(79);
  assert.equal(f.text(), "正式0正式1正式2");
  assert.equal(h.store.getState().lyricsDisplay.status, "blocked");
  assert.equal(f.count("get_cached_video_pages"), count);
});

test("暂停时移出当前歌曲，换上的下一首还没取流，歌词区写暂无歌词", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  openImmersive(h);
  h.core.playListItem("direct", [track(1), track(2)], 0); await h.microtasks();
  h.media.paused = true; h.dispatch(h.audio, "pause"); await h.microtasks();
  h.core.removeQueueEntry(0); await h.microtasks();
  assert.equal(h.store.getState().playbackDisplay.currentTrack.bvid, track(2).bvid);
  assert.equal(h.store.getState().search.playbackBusy, false);
  assert.equal(h.node("lyrics-placeholder").textContent, "暂无歌词");
});
