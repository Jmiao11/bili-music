import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { deferred, responses } from "./tracks-fixture.ts";
import { collection, collectionEntry, collectionPage } from "../helpers/collections.ts";
import { libraryQueueEntries } from "../../ui/features/playback/playback-queue-state.ts";
import { selectMiniPlayerSnapshot } from "../../ui/mini/mini-player-projection.ts";
import { playbackFixture, playbackStructure, track } from "./playback-ui-fixture.ts";

const baseline = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../fixtures/playback-ui-baseline.json"), "utf8"));

test("playback real DOM preserves the complete initial controls structure and external audio identity", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  for (const id of ["result", "playback-notice", "immersive-player"]) assert.deepEqual(playbackStructure(h.node(id)), baseline[id]);
  const audio = h.audio, listeners = h.listeners.filter(listener => listener.target === audio).map(listener => listener.type);
  for (let i = 0; i < 40; i++) h.store.actions.playbackMessages.setStatus("状态" + i);
  assert.equal(h.doc.querySelectorAll("audio").length, 1); assert.equal(h.node("audio"), audio);
  assert.equal(h.node("app").contains(audio), false);
  assert.deepEqual(h.listeners.filter(listener => listener.target === audio).map(listener => listener.type), listeners);
});

test("playback real DOM progress and drag preview are synchronous and remain shared with the hidden immersive page", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.media.currentTime = 25; h.dispatch(h.audio, "timeupdate");
  const bar = h.node<HTMLInputElement>("progress-slider"), immersive = h.node<HTMLInputElement>("immersive-progress-slider");
  assert.equal(bar.value, "25"); assert.equal(immersive.value, "25"); assert.equal(bar.max, "100"); assert.equal(bar.style.getPropertyValue("--progress"), "25%");
  assert.equal(h.node("current-time").textContent, "0:25"); assert.equal(h.node("immersive-current-time").textContent, "0:25");
  h.dispatch(bar, "pointerdown"); bar.value = "60"; h.dispatch(bar, "input");
  assert.equal(immersive.value, "60"); assert.equal(h.audio.currentTime, 25);
  h.media.currentTime = 30; h.dispatch(h.audio, "timeupdate"); assert.equal(bar.value, "60");
  h.dispatch(bar, "change"); assert.equal(h.audio.currentTime, 60);
  h.media.duration = 3601; h.media.currentTime = 3601; h.dispatch(h.audio, "durationchange");
  assert.equal(h.node("duration").textContent, "1:00:01"); assert.equal(h.node("immersive-duration").textContent, "1:00:01");
});

test("playback real DOM playing state follows audio observations without recreating controls", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const button = h.node("play-pause-button");
  h.media.paused = false; h.dispatch(h.audio, "play"); assert.equal(button.dataset.playing, "true"); assert.equal(button.getAttribute("aria-label"), "暂停");
  assert.equal(h.node("immersive-play-pause-button").getAttribute("aria-label"), "暂停");
  h.media.paused = true; h.dispatch(h.audio, "pause"); assert.equal(button.dataset.playing, "false"); assert.equal(button.getAttribute("aria-label"), "播放");
  assert.equal(h.node("play-pause-button"), button);
});

test("playback real DOM notice priority positioning and timer retain synchronous publication", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.node("play-pause-button").getBoundingClientRect = () => ({ left: 180, width: 40 } as DOMRect);
  const texts: string[] = []; h.window.addEventListener("bilibili-music-notice-change", () => texts.push(h.node("playback-notice").textContent ?? ""));
  h.store.actions.playbackMessages.setStatus("状态输出"); assert.equal(h.node("status").textContent, "状态输出");
  h.notice.showPlaybackNotice("失败提示");
  assert.equal(h.node("playback-notice").style.getPropertyValue("--playback-notice-x"), "200px"); assert.equal(h.node("playback-notice").dataset.kind, "error");
  assert.equal(h.node("playback-notice").classList.contains("is-visible"), true); assert.deepEqual(texts, ["失败提示"]);
  h.notice.showPlaybackNotice("低优先级", { kind: "info" }); assert.deepEqual(texts, ["失败提示"]);
  await h.advance(3199); assert.equal(h.node("playback-notice").textContent, "失败提示");
  await h.advance(1); assert.equal(h.node("playback-notice").textContent, ""); assert.equal(h.node("playback-notice").classList.contains("is-visible"), false);
  assert.deepEqual(texts, ["失败提示", ""]);
});

test("playback real DOM volume and normalization keep user range independent of the 250ms media ramp", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const volume = h.node<HTMLInputElement>("volume-slider");
  volume.value = "0.6"; h.dispatch(volume, "input"); assert.equal(h.audio.volume, 0.6); assert.equal(volume.style.getPropertyValue("--progress"), "60%");
  let clock = 0; t.mock.method(performance, "now", () => clock);
  h.appearance.setNormalizationGain(0.5);
  clock = 125; await h.advance(40); assert.ok(Math.abs(h.audio.volume - 0.45) < 0.000001);
  clock = 250; await h.advance(40); assert.ok(Math.abs(h.audio.volume - 0.3) < 0.000001); assert.equal(volume.value, "0.6"); assert.equal(h.node<HTMLButtonElement>("loudness-mode-select").value, "standard");
});

test("player bar, mini window, media session and immersive page show the same song title", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const show = (song: ReturnType<typeof track> & { musicMetadata?: { title: string; artist: string } }) => {
    h.store.actions.playbackQueue.replaceQueue([song], "search", null); h.store.actions.playbackQueue.selectIndex(0, false, null);
    h.window.dispatchEvent(new h.window.CustomEvent("bilibili-music-trackchange", { detail: { ...track(1), title: song.title, uploader: song.uploader, hasCurrent: true } }));
    h.store.actions.playbackDisplay.setRenderedTrack({ title: song.title, uploader: song.uploader, thumbnailUrl: "", videoTitle: song.title, actionTrack: song });
    const state = h.store.getState();
    return [h.node("title").textContent, selectMiniPlayerSnapshot(state).title, state.playbackDisplay.track?.title, h.node("immersive-title").textContent];
  };
  const raw = "【4K官方MV】周杰伦最新单曲首播";
  assert.deepEqual(show({ ...track(1), title: raw, musicMetadata: { title: "晴天", artist: "周杰伦" } }), Array(4).fill("晴天"));
  assert.deepEqual(show({ ...track(1), title: "周杰伦《晴天》官方MV" }), Array(4).fill("晴天"));
  assert.deepEqual(show({ ...track(1), title: "【4K】周杰伦 - 晴天" }), Array(4).fill("周杰伦 - 晴天"));
});

test("连续切歌保留已加载的封面，旧图的加载和动画结束不能撤掉新图的底", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const display = h.store.actions.playbackDisplay;
  const change = (index: number) => {
    const song = { ...track(index), thumbnailUrl: `cover-${index}.png` };
    display.setCurrentTrack({ ...song, hasCurrent: true }, song);
    return h.node("immersive-cover");
  };
  const covers = () => [...h.doc.querySelectorAll(".immersive-cover")].map(node => node.getAttribute("src"));
  display.showImmersive(true);
  const first = change(1); await h.fire(first, "load");
  const skipped = change(2), third = change(3);
  assert.deepEqual(covers(), ["cover-1.png", "cover-3.png"]);
  await h.fire(skipped, "load");
  assert.ok(third.classList.contains("is-waiting"));
  await h.fire(third, "load");
  assert.ok(third.classList.contains("is-entering"));
  const fourth = change(4);
  await h.fire(third, "animationend");
  assert.deepEqual(covers(), ["cover-3.png", "cover-4.png"]);
  assert.ok(fourth.classList.contains("is-waiting"));
  await h.fire(fourth, "load"); await h.fire(fourth, "animationend");
  assert.deepEqual(covers(), ["cover-4.png"]);
  await h.fire(change(5), "error");
  assert.ok(h.doc.querySelector(".immersive-cover-fallback"));
});

test("playback real DOM immersive phases preserve hidden projection transition and return focus", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const immersive = h.node("immersive-player");
  h.window.dispatchEvent(new h.window.CustomEvent("bilibili-music-trackchange", { detail: { ...track(1), hasCurrent: true, thumbnailUrl: "cover.png" } }));
  assert.equal(immersive.hidden, true); assert.equal(h.node("immersive-title").textContent, "曲目1"); assert.equal(h.node("immersive-cover").getAttribute("src"), "cover.png");
  h.dispatch(h.node("open-immersive-button"), "click"); assert.equal(immersive.hidden, false); assert.equal(immersive.classList.contains("is-open"), false); assert.equal(immersive.getAttribute("aria-hidden"), "true");
  h.raf(); assert.equal(immersive.classList.contains("is-open"), true); assert.equal(immersive.getAttribute("aria-hidden"), "false");
  h.node("close-immersive-button").focus(); h.dispatch(h.node("close-immersive-button"), "click");
  assert.equal(h.doc.activeElement, h.node("open-immersive-button")); assert.equal(immersive.hidden, false); assert.equal(immersive.classList.contains("is-open"), false); assert.equal(immersive.getAttribute("aria-hidden"), "true");
  h.dispatch(immersive, "transitionend"); assert.equal(immersive.hidden, true);
});

test("lyrics real DOM preserves placeholder highlight geometry and the hidden-to-open first-highlight phase", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "resolve_lyrics" ? { status: "auto", lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "第一行" }, { time: 10, text: "第二行" }, { time: 20, text: "第三行" }] }, songName: "测试曲", offsetMs: 0 } : null);
  h.media.currentTime = 12;
  h.window.dispatchEvent(new h.window.CustomEvent("bili-track-changed", { detail: { bvid: "BV0000000001", cid: 11 } })); await h.microtasks();
  assert.equal(h.calls.filter(call => call.command === "resolve_lyrics").length, 0);
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
  await h.microtasks();
  const lines = h.node("lyrics-lines"); assert.equal(lines.children.length, 3); assert.equal(lines.children[1].classList.contains("is-active"), true);
  assert.deepEqual(h.scrolls.at(-1), { top: 16, behavior: "smooth" });
  const count = h.scrolls.length; h.node("immersive-player").hidden = false; h.dispatch(h.audio, "timeupdate"); assert.equal(h.scrolls.length, count);
  h.media.currentTime = 22; h.dispatch(h.audio, "timeupdate"); assert.equal(lines.children[2].classList.contains("is-active"), true); assert.deepEqual(h.scrolls.at(-1), { top: 96, behavior: "smooth" });
  h.dispatch(h.node("lyrics-mode-toggle"), "click"); assert.equal(lines.classList.contains("mode-full"), true); assert.equal(lines.querySelectorAll(".is-active").length, 0);
});

test("playback real DOM queue modes page group metadata and favorites keep their native controls", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  assert.equal(h.node<HTMLButtonElement>("favorite-current-button").disabled, true);
  assert.equal(h.node("player-pages-button").hidden, true);
  h.reply(async (command, args) => command === "resolve_lyrics" ? { status: "none", lyrics: null } : responses([track(1), track(2)])(command));
  h.core.playListItem("ranking", [track(1), track(2)], 0); await h.microtasks();
  assert.equal(h.node("queue-position").textContent, "1/2"); assert.equal(h.node("player-pages-button").textContent, "P1/2");
  assert.equal(h.node("player-pages-button").hidden, false); assert.equal(h.node("player-pages-button").parentElement?.hidden, false);
  assert.equal(h.node<HTMLButtonElement>("favorite-current-button").disabled, false); assert.equal(h.node("favorite-current-button").dataset.favoriteBvid, track(1).bvid);
  assert.equal(h.node("title").textContent, "一"); assert.equal(h.node("uploader").textContent, "作者");
  h.dispatch(h.node("loop-mode-button"), "click"); assert.equal(h.node("loop-mode-button").dataset.loopMode, "list"); assert.equal(h.node("loop-mode-button").title, "列表循环");
  const shuffle = h.node<HTMLInputElement>("shuffle-toggle"); shuffle.checked = true; h.dispatch(shuffle, "change"); assert.equal(h.core.getQueueSnapshot().shuffle, true);
});

test("lyrics real DOM manual draft remains uncontrolled and candidate UI keeps exact messages", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const input = h.node<HTMLInputElement>("lyrics-manual-input"); input.value = "未提交草稿";
  for (let i = 0; i < 20; i++) h.store.actions.playbackDisplay.observeProgress({ currentTime: i, duration: 100, paused: true, ended: false, playbackRate: 1 });
  assert.equal(input.value, "未提交草稿"); assert.equal(h.node("lyrics-placeholder").textContent, "暂无歌词");
  h.reply(async command => command === "resolve_lyrics" ? { status: "candidates", candidates: [{ song_id: "1", name: "候选", singer: "作者" }], usedKeyword: "测试" } : []);
  h.store.actions.playbackDisplay.showImmersive(); h.store.actions.playbackDisplay.setImmersiveOpen(true);
  h.window.dispatchEvent(new h.window.CustomEvent("bili-track-changed", { detail: { bvid: "BV0000000001", cid: 11 } })); await h.microtasks();
  assert.equal(h.node("lyrics-placeholder").textContent, "还不能确定是哪一首"); assert.equal(h.node("lyrics-match-hint").textContent, "“测试”有多个可能结果");
  assert.equal(h.node("lyrics-candidates").querySelector(".lyrics-candidate-title")?.textContent?.trim(), "候选");
  assert.equal(h.node("lyrics-candidates").querySelector(".lyrics-candidate-singer")?.textContent?.trim(), "作者");
  assert.equal(h.node("lyrics-candidates").querySelector(".lyrics-source-chip")?.textContent?.trim(), "QQ 音乐");
  assert.equal(h.node("lyrics-candidates").lastElementChild?.textContent?.trim(), "都不是");
  assert.equal(h.node("lyrics-match").hidden, false);
  h.dispatch(h.node("lyrics-candidates").lastElementChild!, "click"); assert.equal(h.node("lyrics-candidates").hidden, true);
});


test("playback real DOM restored selection keeps pending resume status and the later media projection", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "get_playback_state" ? { version: 1, queue: [track(1), track(2)], currentIndex: 1, positionSeconds: 12.5, page: 1, cid: 11, savedAt: 1700000000 } : null);
  await h.core.restorePlaybackState();
  assert.equal(h.node("title").textContent, "曲目2"); assert.equal(h.node("queue-position").textContent, "2/2");
  assert.equal(h.core.getSessionSnapshot().pendingResume?.positionSeconds, 0);
  assert.equal(h.node("status").textContent, "已恢复上次播放，点击播放继续。");
  assert.equal(h.node<HTMLInputElement>("progress-slider").value, "0"); assert.equal(h.node("duration").textContent, "1:40");
});

test("playback bar renders exactly one icon for each observed playback state", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const button = h.node("play-pause-button");
  assert.equal(button.querySelectorAll("svg").length, 1);
  const shape = () => button.querySelector("svg")!.innerHTML, play = shape();
  assert.equal(button.getAttribute("aria-label"), "播放");
  h.media.paused = false; h.dispatch(h.audio, "play");
  assert.equal(h.node("play-pause-button"), button);
  assert.equal(button.querySelectorAll("svg").length, 1);
  assert.notEqual(shape(), play);
  assert.equal(button.getAttribute("aria-label"), "暂停");
  h.media.paused = true; h.dispatch(h.audio, "pause");
  assert.equal(button.querySelectorAll("svg").length, 1);
  assert.equal(shape(), play);
  assert.equal(button.getAttribute("aria-label"), "播放");
});

test("opened immersive root keeps an opaque base independently of page surfaces and cover colors", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
  const player = h.node("immersive-player");
  assert.equal(player.hidden, false); assert.equal(player.classList.contains("is-open"), true);
  const css = fs.readFileSync(path.join(import.meta.dirname, "../../ui/styles/immersive.css"), "utf8");
  assert.ok(player.querySelector(".immersive-backdrop")); assert.match(css, /& \.immersive-backdrop \{[^}]*inset: 0;[^}]*background: var\(--ds-immersive-base\);/);
  const tokens = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../../docs/design/system/tokens.json"), "utf8")) as { color: { tokens: { name: string; value: Record<string, string> }[] } };
  for (const value of Object.values(tokens.color.tokens.find(token => token.name === "immersive-base")!.value)) assert.match(value, /^#[0-9a-f]{6}$/);
});

import { nextDomEventTurn } from "./event-turn.ts";

test("unchanged lyric visibility still cancels and resets the existing idle timer", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.reply(async command => command === "resolve_lyrics" ? { status: "auto", songName: "计时曲目", lyrics: { hasLyric: true, lrc: "", trans: "", lines: [{ time: 0, text: "歌词" }] } } : null);
  await nextDomEventTurn();
  h.store.actions.playbackDisplay.showImmersive(); h.store.actions.playbackDisplay.setImmersiveOpen(true);
  h.window.dispatchEvent(new h.window.CustomEvent("bili-track-changed", { detail: { bvid: "BV0000000001", cid: 11 } })); await h.microtasks();
  assert.equal([...h.timers.values()].filter(timer => timer.delay === 3000).length, 1);
  let notifications = 0; h.store.subscribe(() => { notifications++; });
  const match = h.node("lyrics-match");
  await nextDomEventTurn(); await h.fire(match, "mouseenter");
  assert.equal([...h.timers.values()].filter(timer => timer.delay === 3000).length, 0);
  assert.equal(notifications, 0);
  await nextDomEventTurn(); await h.fire(match, "mouseleave");
  const first = [...h.timers].find(([, timer]) => timer.delay === 1500)![0];
  await nextDomEventTurn(); await h.fire(match, "mouseleave");
  assert.equal(h.timers.has(first), false);
  assert.equal([...h.timers.values()].filter(timer => timer.delay === 1500).length, 1);
  assert.equal(notifications, 0);
  await h.advance(1499); assert.equal(match.classList.contains("is-idle"), false);
  await h.advance(1); assert.equal(match.classList.contains("is-idle"), true); assert.equal(notifications, 1);
  await nextDomEventTurn(); await h.fire(match, "mouseenter");
  assert.equal(match.classList.contains("is-idle"), false); assert.equal(notifications, 2);
  await nextDomEventTurn(); await h.fire(match, "mouseenter"); assert.equal(notifications, 2);
});

test("both progress sliders commit on pointer release without requiring a native change event", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  for (const id of ["progress-slider", "immersive-progress-slider"]) for (const endEvent of ["pointerup", "pointercancel", "lostpointercapture"]) {
    h.media.currentTime = 15; h.dispatch(h.audio, "timeupdate");
    const slider = h.node<HTMLInputElement>(id);
    await h.fire(slider, "pointerdown");
    slider.value = "75"; await h.fire(slider, "input");
    assert.equal(h.audio.currentTime, 15);
    await h.fire(slider, endEvent);
    assert.equal(h.audio.currentTime, 75);
    assert.equal(h.store.getState().playbackDisplay.isSeeking, false);
    h.media.currentTime = 76;
    await h.fire(slider, "change");
    assert.equal(h.audio.currentTime, 76, "late change must not seek a second time");
    h.dispatch(h.audio, "timeupdate");
    assert.equal(slider.value, "76");
  }
});

test("换歌后旧拖动不预览也不提交，松手后键盘和新拖动仍能定位", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.store.actions.playbackDisplay.showImmersive(true);
  h.store.actions.stage.go("full", "normal");
  await h.microtasks(); await nextDomEventTurn();
  for (const selector of ["#progress-slider", "#immersive-progress-slider", ".stage-progress input"]) {
    const slider = h.doc.querySelector<HTMLInputElement>(selector)!;
    const input = async (value: string) => { slider.value = value; await h.fire(slider, "input"); };
    for (const end of ["pointerup", "pointercancel", "lostpointercapture", "change"]) {
      h.media.currentTime = 99; h.dispatch(h.audio, "timeupdate");
      await h.fire(slider, "pointerdown"); await input("72");
      h.store.actions.playbackRequest.beginRequest();
      h.media.currentTime = 0; h.dispatch(h.audio, "emptied");
      h.media.currentTime = 1; h.dispatch(h.audio, "loadedmetadata");
      if (end !== "lostpointercapture") {
        await input("73"); await input("74");
        assert.equal(h.store.getState().playbackDisplay.progress.position, 1, selector);
        assert.equal(slider.value, "1");
        h.media.currentTime = 1.5; h.dispatch(h.audio, "timeupdate");
        assert.equal(slider.value, "1.5", "按住不放时新歌进度仍在走");
      }
      h.media.currentTime = 2;
      await h.fire(slider, end);
      assert.equal(h.audio.currentTime, 2);
      assert.equal(slider.value, "2", "原地松手也恢复当前进度");
      assert.equal(h.store.getState().playbackDisplay.isSeeking, false);
      await input("3"); await h.fire(slider, "change");
      assert.equal(h.audio.currentTime, 3, "键盘定位没有 pointerdown");
    }
    await h.fire(slider, "pointerdown"); await input("12");
    h.dispatch(h.audio, "emptied");
    await h.fire(slider, "pointerup");
    assert.equal(h.audio.currentTime, 3, "同一请求已清掉的拖动不再提交");
    await h.fire(slider, "pointerdown"); await input("18"); await h.fire(slider, "pointerup");
    assert.equal(h.audio.currentTime, 18);
  }
});

test("触屏拖进度被系统打断时撤回预览，不跳播放位置", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  h.store.actions.playbackDisplay.showImmersive();
  h.store.actions.playbackDisplay.setImmersiveOpen(true);
  h.store.actions.stage.go("full", "normal");
  await h.microtasks(); await nextDomEventTurn();
  for (const selector of ["#progress-slider", "#immersive-progress-slider", ".stage-progress input"]) {
    h.media.currentTime = 15; h.dispatch(h.audio, "timeupdate");
    const slider = h.doc.querySelector<HTMLInputElement>(selector)!;
    await h.fire(slider, "pointerdown");
    slider.value = "75"; await h.fire(slider, "input");
    assert.equal(h.store.getState().playbackDisplay.progress.position, 75);
    slider.dispatchEvent(Object.assign(new h.window.Event("pointercancel"), { pointerType: "touch" }));
    await h.fire(slider, "lostpointercapture");
    assert.equal(h.audio.currentTime, 15);
    assert.equal(slider.value, "15");
    assert.equal(h.store.getState().playbackDisplay.isSeeking, false);
  }
});

function visibleTrackText(h: Awaited<ReturnType<typeof playbackFixture>>) {
  return [h.node("title").textContent, h.node("uploader").textContent, h.store.getState().playbackDisplay.renderedTrack.videoTitle];
}

const audioResult = (id: number) => ({
  audioUrl: "http://127.0.0.1/audio/" + id, title: "解析标题" + id,
  uploader: "UP" + id, thumbnailUrl: "", durationSeconds: 60,
});
const splitPages = (id: number) => [1, 2].map(page => ({
  cid: id * 100 + page, page, part: `分P ${id}-${page}`, durationSeconds: 60,
}));
const videoId = (args: Record<string, unknown>) => Number(String(args.bvId).slice(2));

test("播放栏标题与所属视频在普通曲目、合集及合集成员切换时同步，不等取流成功", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const data = collection(2), gates = [deferred(), deferred(), deferred()];
  const queue = [track(7), track(8), ...libraryQueueEntries([collectionEntry(data)])];
  h.reply(async (cmd, args) => {
    if (cmd === "get_collection_page") return collectionPage(data);
    const id = videoId(args);
    if (cmd === "get_video_pages") return splitPages(id);
    if (cmd === "prepare_audio") return id === 7 ? audioResult(id) : gates[id === 8 ? 0 : id].promise;
    return responses()(cmd);
  });
  h.core.playListItem("favorites", queue, 0); await h.microtasks();
  assert.deepEqual(visibleTrackText(h), ["分P 7-1", "UP7", "曲目7"]);
  for (const [i, id] of [8, 1, 2].entries()) {
    if (i < 2) h.core.playQueueIndex(i + 1);
    else h.core.playNext();
    await h.microtasks();
    assert.equal(h.calls.filter(c => c.command === "prepare_audio").at(-1)?.args.bvId, track(id).bvid);
    const now = [`分P ${id}-1`, `UP${id}`, `曲目${id}`];
    assert.deepEqual([visibleTrackText(h)[0], visibleTrackText(h)[2]], [now[0], now[2]]);
    gates[i].resolve(audioResult(id)); await h.microtasks();
    assert.deepEqual(visibleTrackText(h), now);
  }
});

test("自动跳过解析失败项时播放栏跟着当前这首，不停在上一首", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const failed = deferred(), next = deferred();
  h.reply(async (cmd, args) => {
    const id = videoId(args);
    if (cmd === "get_video_pages") return id === 8 ? [] : splitPages(id);
    if (cmd === "prepare_audio") return id === 7 ? audioResult(id) : id === 8 ? failed.promise : next.promise;
    return responses()(cmd);
  });
  h.core.playListItem("direct", [track(7), track(8), track(9)], 0); await h.microtasks();
  h.core.playNext(); await h.microtasks(); assert.equal(visibleTrackText(h)[2], "曲目8");
  failed.reject(Error("synthetic audio failure")); await h.microtasks();
  assert.equal(h.core.getQueueSnapshot().currentIndex, 2);
  assert.equal(h.calls.filter(c => c.command === "prepare_audio").at(-1)?.args.bvId, track(9).bvid);
  assert.equal(visibleTrackText(h)[2], "曲目9");
  next.resolve(audioResult(9)); await h.microtasks();
  assert.deepEqual(visibleTrackText(h), ["分P 9-1", "UP9", "曲目9"]);
});

test("恢复冻结合集时所属视频来自保存的成员位置，续播后仍与分P标题对应", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const data = collection(2), entry = libraryQueueEntries([collectionEntry(data)])[0], gate = deferred();
  const historyTrack = { ...track(3), title: "历史成员标题", uploader: "历史作者" };
  const mediaType = Object.getOwnPropertyDescriptor(globalThis, "HTMLMediaElement");
  Object.defineProperty(globalThis, "HTMLMediaElement", { configurable: true, value: h.window.HTMLMediaElement });
  t.after(() => {
    if (mediaType) Object.defineProperty(globalThis, "HTMLMediaElement", mediaType);
    else Reflect.deleteProperty(globalThis, "HTMLMediaElement");
  });
  Object.defineProperty(h.audio, "readyState", { configurable: true, value: h.window.HTMLMediaElement.HAVE_METADATA });
  h.reply(async (cmd, args) => {
    if (cmd === "get_playback_state") return {
      version: 2, queue: [{ ...entry, collection: { ...entry.collection, historyTrack } }],
      currentIndex: 0, positionSeconds: 12, page: 2, cid: 302, savedAt: 1,
      traversal: { randomRemaining: [], history: [], randomPageRound: null, shuffle: false, loopMode: "sequence" },
    };
    if (cmd === "get_video_pages") return splitPages(videoId(args));
    if (cmd === "prepare_audio") return gate.promise;
    return responses()(cmd);
  });
  await h.core.restorePlaybackState();
  assert.deepEqual(visibleTrackText(h), ["历史成员标题", "历史作者", "曲目1"]);
  await h.fire(h.node("play-pause-button"), "click"); await h.microtasks();
  assert.equal(h.calls.filter(c => c.command === "prepare_audio").at(-1)?.args.cid, 302);
  assert.deepEqual(visibleTrackText(h), ["分P 3-2", "历史作者", "曲目1"]);
  gate.resolve(audioResult(3)); await h.microtasks();
  assert.deepEqual(visibleTrackText(h), ["分P 3-2", "UP3", "曲目1"]);
  assert.equal(h.calls.filter(c => c.command === "prepare_audio").length, 1);
  assert.equal(h.audio.currentTime, 0);
});

async function actionFixture() {
  const h = await playbackFixture();
  const gates = new Map<number, ReturnType<typeof deferred>>();
  const favorites = new Map<string, CommandContract.TrackSnapshot>([[track(7).bvid, track(7)]]);
  const group = collection(2);
  h.reply(async (cmd, args) => {
    const id = videoId(args);
    if (cmd === "get_collection_page") return collectionPage(group);
    if (cmd === "get_video_pages") return id === 9 ? [] : splitPages(id);
    if (cmd === "prepare_audio") return gates.get(id)?.promise ?? audioResult(id);
    if (cmd === "list_favorites") return [...favorites.values()];
    if (cmd === "list_playlists" || cmd === "list_unavailable_tracks") return [];
    if (cmd === "toggle_favorite") {
      const selected = args.track as CommandContract.TrackSnapshotInput;
      const favorited = !favorites.delete(selected.bvid);
      if (favorited) favorites.set(selected.bvid, { ...selected, addedAt: "1" });
      return { favorited, items: [...favorites.values()] };
    }
    return responses()(cmd);
  });
  await h.store.actions.library.loadLibrary();
  const capture = (id: number) => {
    const gate = deferred();
    gates.set(id, gate);
    return gate;
  };
  const last = (cmd: string) => h.calls.filter(call => call.command === cmd).at(-1)?.args;
  const press = (buttonId: string) => h.fire(h.node(buttonId), "click");
  async function verifyFavorite(buttonId: string, id: number, before: boolean) {
    const button = h.node<HTMLButtonElement>(buttonId);
    assert.equal(button.classList.contains("is-favorited"), before);
    assert.equal(button.dataset.favoriteBvid, track(id).bvid);
    assert.equal(button.disabled, false);
    await press(buttonId); await h.microtasks();
    const selected = last("toggle_favorite")?.track as CommandContract.TrackSnapshotInput;
    assert.equal(selected.bvid, track(id).bvid);
    assert.equal(selected.title, track(id).title);
    assert.equal(button.classList.contains("is-favorited"), !before);
  }
  async function verifyPlaylist(buttonId: string, id: number) {
    await press(buttonId);
    assert.equal(h.store.getState().library.session.kind, "choose");
    assert.equal(h.store.getState().library.session.data.track?.bvid, track(id).bvid);
    assert.equal(h.store.getState().library.session.data.track?.title, track(id).title);
    assert.ok(h.node("library-modal").textContent?.includes(track(id).title));
    await press("close-library-modal-button");
  }
  async function verifyOpen(id: number) {
    await press("open-bilibili-bar-button");
    await press("bar-open-video");
    assert.deepEqual(last("open_bilibili_video"), { bvId: track(id).bvid });
  }
  return { ...h, group, capture, last, press, verifyFavorite, verifyPlaylist, verifyOpen };
}

test("普通切歌等待解析时，播放栏和沉浸页显示同一首，操作也针对这一首", async t => {
  const h = await actionFixture(); t.after(h.dispose);
  const bar = ["favorite-current-button", "add-playlist-current-button", "open-bilibili-bar-button"];
  for (const id of [...bar, "immersive-favorite-button", "immersive-add-playlist-button"]) {
    assert.equal(h.node<HTMLButtonElement>(id).disabled, true);
  }
  const first = h.capture(7), second = h.capture(8);
  h.core.playListItem("direct", [track(7), track(8)], 0); await h.microtasks();
  assert.equal(h.last("prepare_audio")?.bvId, track(7).bvid);
  assert.equal(h.node("title").textContent, "分P 7-1");
  for (const id of bar) assert.equal(h.node<HTMLButtonElement>(id).disabled, false);
  first.resolve(audioResult(7)); await h.microtasks();

  h.core.playNext(); await h.microtasks();
  assert.equal(h.last("prepare_audio")?.bvId, track(8).bvid);
  assert.equal(h.node("title").textContent, "分P 8-1");
  assert.equal(h.node("immersive-title").textContent, "分P 8-1");
  await h.verifyPlaylist(bar[1], 8);
  await h.verifyOpen(8);
  await h.verifyFavorite("immersive-favorite-button", 8, false);
  await h.verifyPlaylist("immersive-add-playlist-button", 8);

  second.resolve(audioResult(8)); await h.microtasks();
  assert.equal(h.node("title").textContent, "分P 8-1");
  await h.verifyFavorite(bar[0], 8, true);
  await h.verifyPlaylist(bar[1], 8);
  await h.verifyOpen(8);
});

test("普通切入合集和合集成员切换时，播放栏和沉浸页都换成新成员，操作也针对它", async t => {
  const h = await actionFixture(); t.after(h.dispose);
  const first = h.capture(1), second = h.capture(2);
  h.core.playListItem("favorites", [track(7), ...libraryQueueEntries([collectionEntry(h.group)])], 0);
  await h.microtasks();

  h.core.playNext(); await h.microtasks();
  assert.equal(h.last("prepare_audio")?.bvId, track(1).bvid);
  assert.equal(h.node("title").textContent, "分P 1-1");
  assert.equal(h.node("immersive-title").textContent, "分P 1-1");
  await h.verifyOpen(1);
  await h.verifyFavorite("immersive-favorite-button", 1, false);
  first.resolve(audioResult(1)); await h.microtasks();
  assert.equal(h.node("title").textContent, "分P 1-1");
  await h.verifyPlaylist("add-playlist-current-button", 1);

  h.core.playNext(); await h.microtasks();
  assert.equal(h.last("prepare_audio")?.bvId, track(2).bvid);
  assert.equal(h.node("title").textContent, "分P 2-1");
  assert.equal(h.node("immersive-title").textContent, "分P 2-1");
  await h.verifyFavorite("favorite-current-button", 2, false);
  await h.verifyPlaylist("immersive-add-playlist-button", 2);
  second.resolve(audioResult(2)); await h.microtasks();
  assert.equal(h.node("title").textContent, "分P 2-1");
  assert.equal(h.node("immersive-title").textContent, "分P 2-1");
  await h.verifyFavorite("immersive-favorite-button", 2, true);
  await h.verifyOpen(2);
});

test("自动跳过解析失败项时播放栏操作针对正在解析的这一首", async t => {
  const h = await actionFixture(); t.after(h.dispose);
  const failed = h.capture(9), next = h.capture(8);
  h.core.playListItem("direct", [track(7), track(9), track(8)], 0); await h.microtasks();
  h.core.playNext(); await h.microtasks();
  assert.equal(h.last("prepare_audio")?.bvId, track(9).bvid);
  failed.reject(Error("synthetic resolution failure")); await h.microtasks();
  assert.equal(h.last("prepare_audio")?.bvId, track(8).bvid);
  assert.equal(h.node("title").textContent, "分P 8-1");
  await h.verifyPlaylist("add-playlist-current-button", 8);
  await h.verifyOpen(8);
  next.resolve(audioResult(8)); await h.microtasks();
  assert.equal(h.node("title").textContent, "分P 8-1");
  await h.verifyOpen(8);
});

test("播放栏分组保持唯一入口，并随当前条目投影位置", async t => {
  const h = await playbackFixture(); t.after(h.dispose);
  const groups = {
    ".player-library-tools": ["player-audio-quality", "favorite-current-button", "add-playlist-current-button", "open-bilibili-bar-button"],
    ".player-navigation-tools": ["open-immersive-button", "queue-position"],
    ".player-sound-tools": ["volume-slider"],
    ".player-subtitle": ["uploader", "player-pages-button", "skip-video-button"],
  };
  for (const [selector, ids] of Object.entries(groups)) {
    const parent = h.doc.querySelector(selector)!;
    for (const id of ids) {
      assert.equal(h.doc.querySelectorAll("#" + id).length, 1);
      assert.ok(parent.contains(h.node(id)));
    }
  }
  assert.equal(h.doc.querySelector(".player-immersive-slot"), null);
  const q = h.store.actions.playbackQueue;
  const pages = [{ page: 1, cid: 11, part: "P1", durationSeconds: 60 }, { page: 2, cid: 22, part: "P2", durationSeconds: 60 }];
  const group = h.doc.querySelector<HTMLElement>(".player-pages-group")!;
  assert.ok(group.hidden);
  assert.ok(h.node<HTMLButtonElement>("queue-position").disabled);
  for (const album of [false, true]) {
    q.replaceQueue(album ? libraryQueueEntries([collectionEntry(collection(3))]) : [track(1)]);
    assert.ok(group.hidden);
    assert.equal(h.node<HTMLButtonElement>("queue-position").disabled, false);
    q.selectIndex(0, false, null);
    for (const count of [1, 2]) {
      h.store.actions.playbackSession.setCurrentPages(pages.slice(0, count));
      assert.equal(group.hidden, !album && count === 1);
      assert.equal(h.node("player-pages-button").hidden, count === 1);
      assert.equal(group.querySelector(".player-collection-position")?.textContent, album ? "合集 1/3" : undefined);
      assert.equal(h.node("skip-video-button").closest("[hidden]") !== null, group.hidden);
    }
  }
});
