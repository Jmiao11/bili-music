import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, fixture, responses, seed, track } from "./tracks-fixture.ts";
import { fixture as libraryFixture } from "./library-lists-fixture.ts";
import { collection, collectionEntry, collectionPage, videoEntry } from "../helpers/collections.ts";
import { libraryQueueEntries } from "../../ui/features/playback/playback-queue-state.ts";

const selector = 'button[aria-label="下一首播放"]';
test("混合多选按列表顺序追加单曲与合集", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [videoEntry(track(9)), collectionEntry(collection(2)), videoEntry(track(8))];
  h.reply(async command => command === "list_favorites" ? items : command === "list_disabled_pages" ? {} : []);
  await h.store.actions.library.loadLibrary();
  h.store.actions.settings.navigate("favorites");
  h.store.actions.playbackQueue.replaceQueue([track(7)]);
  h.store.actions.playbackQueue.selectIndex(0, false, null);
  for (const row of [...h.nodes.favoritesList.children].reverse()) await h.fire(row, "click", { detail: 1, ctrlKey: true });
  const add = [...h.doc.querySelectorAll(".track-batch-controls button")].find(button => button.textContent === "加入队列")!;
  await h.fire(add, "click");
  const queue = h.store.getState().playbackQueue.queue;
  assert.deepEqual(queue.map(item => item.title), ["曲目7", "曲目9", "测试合集", "曲目8"]);
  assert.equal(queue[2].collection?.data.collectionId, 31);
});

test("普通行加入下一首、空队列起播、插入位置和抽屉同步", async t => {
  const h = await fixture({playback: true, queueCounters: true});
  t.after(h.dispose);
  const items = Array.from({length: 20}, (_, i) => track(i + 1));
  const home = await seed(h, "ranking", items);
  assert.equal(home.querySelectorAll(selector).length, 20);
  const list = await seed(h, "search", items);
  const button = (i: number) => list.children[i].querySelector<HTMLButtonElement>(selector)!;
  const click = (i: number) => h.fire(button(i), "click", { detail: 1 });
  const state = h.store.getState;
  const base = responses(items);
  h.reply(async cmd => cmd === "get_video_pages" ? [] : base(cmd));
  await click(0); await h.microtasks();
  assert.deepEqual(state().playbackQueue.queue.map(t => t.bvid), [items[0].bvid]);
  assert.equal(state().playbackMessages.notice.visible, false);
  h.store.actions.playbackQueue.replaceQueue([items[3]]);
  await click(2); await h.microtasks();
  assert.deepEqual(state().playbackQueue.queue.map(t => t.bvid), [items[2].bvid,items[3].bvid]);
  assert.equal(state().playbackQueue.currentIndex, 0);
  assert.equal(state().playbackMessages.notice.visible, false);
  h.core.playSearchResult(0); await h.microtasks();
  assert.equal(list.querySelectorAll('[aria-current="true"]').length, 1);
  const audio = h.doc.querySelector("audio")!, src = audio.src;
  h.store.actions.playbackSession.setPendingResume({positionSeconds: 7, page: 1, cid: 11});
  const pending = state().playbackSession.pendingResume;
  await h.fire(h.doc.querySelector("#queue-position")!, "click"); h.raf();
  const requests = h.calls.filter(c => c.command === "prepare_audio").length;
  await click(4); await click(5); await h.fire(button(5), "dblclick", { detail: 2 });
  assert.deepEqual(state().playbackQueue.queue.slice(0,3).map(t => t.bvid), [items[0],items[5],items[4]].map(t => t.bvid));
  assert.equal(h.calls.filter(c => c.command === "prepare_audio").length, requests);
  assert.equal(state().playbackSession.pendingResume, pending);
  assert.equal(audio.src, src);
  assert.equal(state().playbackMessages.notice.text, "已加入下一首播放");
  assert.equal(list.querySelectorAll('[aria-current="true"]').length, 0);
  assert.equal(h.doc.querySelectorAll("[data-queue-index]").length, 22);
  h.reply(responses([track(21)])); await h.search.loadMoreSearchResults();
  assert.equal(list.children.length, 21); assert.equal(state().playbackQueue.queue.length, 22);
  h.renderCounts.QueueDrawer = h.renderCounts.QueueDrawerRow = 0;
  for (let i=0; i<100; i++) h.store.actions.playbackDisplay.observeProgress({currentTime:i,duration:120,paused:false,ended:false,playbackRate:1});
  assert.equal(h.renderCounts.QueueDrawer, 0); assert.equal(h.renderCounts.QueueDrawerRow, 0);
  h.notice.showPlaybackNotice("播放错误", {persistent:true});
  await click(5);
  assert.equal(state().playbackMessages.notice.text, "播放错误");
  assert.equal(state().playbackQueue.queue.length, 22);
});

test("资料库、最近播放与合集详情按父项类型提供入口", async t => {
  const h = await libraryFixture({playback:true}); t.after(h.dispose);
  const data = collection(2), entries = [videoEntry(track(1)), collectionEntry(data)];
  h.reply(async cmd => cmd === "list_unavailable_tracks" ? [{bvid:track(1).bvid,reason:"失效"}] : cmd === "list_favorites" ? entries : cmd === "list_playlists" ? [{id:"a",name:"歌单",createdAt:"1",items:entries}]
    : cmd === "get_play_history" ? [{...track(1),lastPlayedAt:"1",count:1}]
    : cmd === "get_collection_page" ? collectionPage(data) : []);
  await h.library.loadLibrary();
  for (const list of [h.nodes.favoritesList,h.nodes.playlistTracks]) {
    assert.equal(list.children[0].querySelector<HTMLButtonElement>(selector)?.disabled, true);
    assert.ok(list.children[1].querySelector(selector));
  }
  h.core.playListItem("direct",[track(5),track(6)],0); await h.microtasks();
  await h.fire(h.nodes.favoritesList.children[1].querySelector(selector)!,"click",{detail:1});
  await h.fire(h.nodes.favoritesList.children[1].querySelector(selector)!,"click",{detail:1});
  const queued=h.store.getState().playbackQueue.queue;
  assert.equal(queued.length,3); assert.equal(queued[1].collection?.data.collectionId,data.collectionId);
  h.store.actions.settings.navigate("recent"); await h.microtasks();
  assert.ok(h.doc.querySelector("#recent-list " + selector));
  h.store.actions.collection.open({kind:"collection",bvid:data.anchorBvid,id:data.collectionId},data.title,2,"home",0,data);
  await h.microtasks(); assert.equal(h.doc.querySelectorAll("#collection-results " + selector).length, 2);
});

test("随机父项栈、上一首与自动单曲循环沿用现有推进", async t => {
  const h = await fixture({playback:true}); t.after(h.dispose);
  h.reply(async cmd => cmd === "get_video_pages" ? [] : responses()(cmd));
  h.core.playListItem("ranking",[track(1),track(2)],0); await h.microtasks();
  const q = h.store.actions.playbackQueue;
  q.changeShuffle(true, () => 0);
  h.core.queueVideoNext(track(3));
  q.cycleLoop([{id:"sequence"},{id:"single"}]);
  h.core.playNext({automatic:true}); await h.microtasks();
  assert.equal(h.core.getQueueSnapshot().currentIndex,0);
  h.core.playNext(); await h.microtasks(); assert.equal(h.core.getQueueSnapshot().currentIndex,1);
  const remaining=h.core.getQueueSnapshot().randomRemaining;
  h.core.playPrevious(); await h.microtasks();
  assert.equal(h.core.getQueueSnapshot().currentIndex,0);
  assert.deepEqual(h.core.getQueueSnapshot().randomRemaining,remaining);
});

for (const wait of ["get_collection_page","get_video_pages","prepare_audio"]) test("在途插入保持原回填目标 " + wait, async t => {
  const h = await fixture({playback:true}); t.after(h.dispose);
  const data=collection(2), gate=deferred(), group=wait==="get_collection_page";
  const base=responses();
  const metadata={audioUrl:"http://127.0.0.1/audio/fixture",title:"新标题",uploader:"作者",thumbnailUrl:"",durationSeconds:60};
  h.reply(async cmd => cmd===wait ? gate.promise : cmd==="get_video_pages" ? [] : cmd==="prepare_audio" ? metadata : base(cmd));
  h.core.playListItem("favorites",group ? libraryQueueEntries([collectionEntry(data)]) : [track(1)],0);
  await h.microtasks();
  assert.ok(h.calls.some(c=>c.command===wait));
  h.core.queueVideoNext(track(8));
  if (group) assert.equal(h.store.getState().playbackMessages.notice.text,"已加入，将在当前合集播完后播放");
  gate.resolve(group ? collectionPage(data) : wait==="get_video_pages" ? [] : metadata);
  await h.microtasks();
  const q=h.core.getQueueSnapshot();
  assert.equal(q.currentIndex,0); assert.equal(q.queue[1].title,track(8).title);
  assert.equal(q.queue[0].bvid,track(1).bvid);
  const owner = group ? q.queue[0].collection?.data.snapshot.items[0] : q.queue[0];
  assert.equal(owner?.title,metadata.title);
  if (group) {
    h.core.playNext(); await h.microtasks();
    assert.equal(h.core.getQueueSnapshot().queue[0].collection?.memberIndex,1);
  }
});

test("多分P提示持续两秒，继续播放当前视频下一P", async t => {
  const h=await fixture({playback:true}); t.after(h.dispose);
  h.reply(responses()); h.core.playListItem("ranking",[track(1)],0); await h.microtasks();
  h.core.queueVideoNext(track(2));
  assert.equal(h.store.getState().playbackMessages.notice.text,"已加入，将在当前视频播完后播放");
  await h.advance(1999); assert.equal(h.store.getState().playbackMessages.notice.visible,true);
  await h.advance(1); assert.equal(h.store.getState().playbackMessages.notice.visible,false);
  assert.equal(h.core.advancePageWithinCurrentBv({automatic:true}),true);
  assert.equal(h.core.getQueueSnapshot().currentPageIndex,1);
  assert.equal(h.core.getQueueSnapshot().currentIndex,0);
});

for (const wait of ["get_collection_page","get_video_pages","get_cached_video_pages","prepare_audio"]) test("移出前项时在途元数据只回填当前出现 " + wait, async t => {
  const h=await fixture({playback:true});t.after(h.dispose);
  const data=collection(2), gate=deferred(), group=wait==="get_collection_page", a=track(1), sibling={...a,title:"同 BV 后继"};
  const metadata={audioUrl:"http://127.0.0.1/audio/q4c",title:"当前出现的元数据",uploader:"作者",thumbnailUrl:"",durationSeconds:60};
  h.reply(async cmd=>{if(cmd===wait)return gate.promise;if(cmd==="get_video_pages"){if(wait==="get_cached_video_pages")throw Error("offline");return [];}return cmd==="prepare_audio"?metadata:responses()(cmd);});
  h.core.playListItem("favorites",[a,group?libraryQueueEntries([collectionEntry(data)])[0]:a,sibling],1);await h.microtasks();
  assert.ok(h.calls.some(c=>c.command===wait));h.core.removeQueueEntry(0);
  gate.resolve(group?collectionPage(data):wait==="prepare_audio"?metadata:wait==="get_cached_video_pages"?{[a.bvid]:{pages:[{cid:11,page:1,part:"片段",duration:60}]}}:[]);await h.microtasks();
  const state=h.core.getQueueSnapshot();assert.equal(state.currentIndex,0);assert.equal(state.queue[1].title,sibling.title);
  assert.equal((group?state.queue[0].collection?.data.snapshot.items[0]:state.queue[0])?.title,metadata.title);
});

test("千项抽屉的出现身份与同列表重选",async t=>{
  const h=await fixture({playback:true,queueCounters:true,queueLifecycle:true});t.after(h.dispose);
  const items=Array.from({length:1000},(_,i)=>track(i+1)),q=h.store.actions.playbackQueue;
  const counts=()=>[h.renderCounts.mount,h.renderCounts.unmount];
  const installed=h.listeners.length;q.replaceQueue(items);assert.equal(h.listeners.length,installed);assert.equal(h.renderCounts.QueueDrawerRow,0);
  await h.fire(h.doc.querySelector("#queue-position")!,"click");h.raf();assert.equal(h.doc.querySelector(".queue-remove"),null);assert.deepEqual(counts(),[21,0]);
  q.selectIndex(0,false,null);assert.ok(h.doc.querySelector('.is-current .queue-remove'));
  h.core.queueVideoNext(track(1002));assert.deepEqual(counts(),[22,1]);h.core.removeQueueEntry(1);assert.deepEqual(counts(),[23,2]);
  h.renderCounts.QueueDrawerRow=0;
  const withoutCurrent: number[]=[];
  const off=h.store.subscribe(state=>{
    if(state.playbackQueue.currentIndex<0)withoutCurrent.push(h.doc.querySelectorAll(".queue-remove").length);
  });
  h.reply(async cmd=>cmd==="get_video_pages"?[]:responses()(cmd));h.core.playListItem("direct",items,1);
  off();assert.ok(withoutCurrent.length>0);assert.ok(withoutCurrent.every(n=>n===0));
  assert.equal(h.renderCounts.QueueDrawerRow,2);assert.equal(h.doc.querySelectorAll(".queue-remove").length,21);
  await h.microtasks();assert.deepEqual(counts(),[23,2]);
  q.replaceQueue([track(1100)]);assert.deepEqual(counts(),[24,23]);
});

test("合集手动收起跨回填与成员推进保持，编辑邻项保留展开",async t=>{
  const h=await fixture({playback:true,queueCounters:true,queueLifecycle:true});t.after(h.dispose);const q=h.store.actions.playbackQueue;
  q.replaceQueue([...libraryQueueEntries([collectionEntry(collection(3))]),track(7)]);q.selectIndex(0,false,null,false);
  await h.fire(h.doc.querySelector("#queue-position")!,"click");h.raf();const expand=h.doc.querySelector<HTMLButtonElement>(".queue-expand")!;
  await h.fire(expand,"click");q.fillTrackMetadata(0,{...track(1),title:"新成员标题"});q.advanceCollection([],new Map(),()=>0,{order:"sequence",limit:10},null,false);
  assert.equal(q.activeTrack()?.bvid,track(2).bvid);assert.equal(expand.getAttribute("aria-expanded"),"false");assert.deepEqual([h.renderCounts.mount,h.renderCounts.unmount],[2,0]);
  await h.fire(expand,"click");q.selectIndex(1,false,null);h.core.queueVideoNext(track(8));h.core.removeQueueEntry(2);
  assert.equal(h.doc.querySelector(".queue-expand"),expand);assert.equal(expand.getAttribute("aria-expanded"),"true");
});

test("移出焦点后继、前驱和关闭回退；外部焦点、播放与恢复不动",async t=>{
  const h=await fixture({playback:true,queueCounters:true});t.after(h.dispose);const q=h.store.actions.playbackQueue;
  const group=libraryQueueEntries([collectionEntry(collection(2))])[0];h.reply(responses());
  h.core.playListItem("favorites",[track(4),group,track(3),track(7),track(8)],2);await h.microtasks();await h.fire(h.doc.querySelector("#queue-position")!,"click");h.raf();
  const row=(i:number)=>h.doc.querySelector(`[data-queue-index="${i}"]`)!.parentElement!,remove=(i:number)=>row(i).querySelector<HTMLButtonElement>(".queue-remove")!;
  const audio=h.doc.querySelector("audio")!.src;h.store.actions.playbackSession.setPendingResume({cid:11,page:1,positionSeconds:7});const pending=h.core.getSessionSnapshot().pendingResume, page=h.core.getQueueSnapshot().currentPageIndex;
  const scrolls=()=>h.platform.filter(e=>e.operation==="scrollIntoView").length,baseline=scrolls();
  remove(0).focus();await h.fire(remove(0),"click");assert.equal(h.doc.activeElement,remove(0));
  const saved=h.calls.filter(c=>c.command==="save_playback_state").length;await h.fire(remove(0),"click");assert.equal(h.doc.activeElement,row(0).querySelector(".queue-track"));
  const saves=h.calls.filter(c=>c.command==="save_playback_state");assert.equal(saves.length,saved+1);assert.equal((saves.at(-1)!.args.state as {version:number}).version,1);
  assert.equal(scrolls(),baseline);assert.equal(h.doc.querySelector("audio")!.src,audio);assert.equal(h.core.getQueueSnapshot().currentPageIndex,page);assert.equal(h.core.getSessionSnapshot().pendingResume,pending);
  remove(2).focus();await h.fire(remove(2),"click");assert.equal(h.doc.activeElement,remove(1));
  const close=h.doc.querySelector<HTMLButtonElement>('#queue-drawer header button[aria-label="关闭"]')!;close.focus();await h.fire(remove(1),"click");assert.equal(h.doc.activeElement,close);
  q.insertNextVideo(track(9));remove(1).focus();const off=h.store.subscribe(s=>{if(s.playbackQueue.queue.length===1)q.replaceQueue([]);});await h.fire(remove(1),"click");off();assert.equal(h.doc.activeElement,close);
});

test("清空确认先处理 Esc，确认后留在空抽屉并清除播放显示和存档", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [track(1), track(2)];
  const fresh = deferred();
  h.reply(async command => command === "get_playback_state" ? fresh.promise : responses(items)(command));
  const restore = h.core.restorePlaybackState();
  h.core.playListItem("direct", items, 0); await h.microtasks();
  const entry = h.doc.querySelector<HTMLButtonElement>("#queue-position")!;
  await h.fire(entry, "click"); h.raf();
  const drawer = h.doc.querySelector<HTMLElement>("#queue-drawer")!;
  const clear = drawer.querySelector<HTMLButtonElement>(".queue-clear")!;
  const close = drawer.querySelector<HTMLButtonElement>('header button[aria-label="关闭"]')!;
  await h.fire(clear, "click");
  assert.equal(h.doc.activeElement?.textContent, "取消");
  await h.fire(h.doc.activeElement!, "keydown", { key: "Escape" });
  assert.equal(h.doc.activeElement, clear);
  assert.equal(h.store.getState().playbackQueue.queue.length, 2);
  await h.fire(clear, "click");
  const confirm = drawer.querySelector<HTMLButtonElement>(".queue-clear-confirm .ds-btn--danger")!;
  await h.fire(confirm, "click");
  assert.equal(drawer.getAttribute("aria-hidden"), "false");
  assert.equal(h.doc.activeElement, close);
  assert.equal(entry.disabled, true);
  const state = h.store.getState();
  assert.deepEqual(state.playbackQueue.queue, []);
  assert.equal(state.playbackQueue.currentIndex, -1);
  assert.equal(state.playbackDisplay.renderedTrack.title, "尚未播放");
  assert.equal(state.playbackDisplay.renderedTrack.actionTrack, null);
  assert.equal(state.playbackDisplay.audioQuality.audioId, null);
  assert.equal(state.playbackSession.pendingResume, null);
  assert.equal(h.doc.querySelector("audio")?.getAttribute("src"), null);
  assert.ok(h.calls.some(call => call.command === "clear_playback_state"));
  fresh.resolve({ version: 1, queue: items, currentIndex: 0, positionSeconds: 19, page: 1, cid: 11, savedAt: 0 });
  await restore;
  assert.deepEqual(h.store.getState().playbackQueue.queue, []);
  await h.fire(close, "click");
  assert.equal(h.doc.activeElement?.id, "play-pause-button");
});

test("清空使取消仍在途的旧BV提交失效", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [track(1)], cancellation = deferred();
  let cancels = 0;
  h.reply(async command => {
    if (command === "cancel_prepare_audio" && ++cancels === 1) return cancellation.promise;
    return responses(items)(command);
  });
  h.core.playListItem("direct", items, 0); await h.microtasks();
  h.nodes.searchKeyword.value = track(9).bvid;
  await h.fire(h.doc.querySelector("#search-form")!, "submit");
  assert.equal(cancels, 1);
  h.core.clearPlaybackQueue();
  cancellation.resolve(null); await h.microtasks();
  assert.deepEqual(h.store.getState().playbackQueue.queue, []);
  assert.deepEqual(h.calls.filter(call => call.command === "prepare_audio").map(call => call.args.bvId), [items[0].bvid]);
});

test("移出正在加载的当前父项后，迟到音源不能替换已激活的后继", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const items = [track(1), track(2)], old = deferred();
  const first = "http://127.0.0.1/audio/removed", second = "http://127.0.0.1/audio/successor";
  const info = (audioUrl: string, title: string) => ({ audioUrl, title, uploader: "作者", thumbnailUrl: "", durationSeconds: 60 });
  h.reply(async (command, args) => {
    if (command === "get_video_pages") return [];
    if (command === "prepare_audio") return args.bvId === items[0].bvid ? old.promise : info(second, "后继");
    return responses(items)(command);
  });
  h.core.playListItem("direct", items, 0); await h.microtasks();
  await h.fire(h.doc.querySelector("#queue-position")!, "click"); h.raf();
  const remove = h.doc.querySelector<HTMLButtonElement>(".is-current .queue-remove")!;
  await h.fire(remove, "click");
  const audio = h.doc.querySelector("audio")!;
  assert.equal(audio.src, second);
  assert.equal(h.doc.querySelector("#title")?.textContent, "后继");
  old.resolve(info(first, "已移出")); await h.microtasks();
  assert.equal(audio.src, second);
  assert.equal(h.doc.querySelector("#title")?.textContent, "后继");
  assert.deepEqual(h.store.getState().playbackQueue.history, []);
});

for (const disk of [false, true]) test(disk ? "旧存档无 CID 或页号时沿用默认恢复分P" : "暂停移出后的新待恢复从随机普通分P起播", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const nativeRandom = Math.random;
  Math.random = () => 0.99; t.after(() => { Math.random = nativeRandom; });
  const items = [track(1), track(2)];
  const audio = h.doc.querySelector("audio")!;
  Object.defineProperties(audio, { readyState: { value: 1 }, duration: { value: 60 } });
  h.window.localStorage.setItem("bilibili-music.shuffle-collection-order", "random");
  h.reply(async (command, args) => {
    if (command === "get_playback_state") return { version: 1, queue: items, currentIndex: 1, positionSeconds: 7, cid: null, page: null, savedAt: 0 };
    if (command === "get_video_pages") return [1, 2].map(page => ({ cid: page * 11, page, part: "P" + page, durationSeconds: 60 }));
    if (command === "prepare_audio") return { ...(await responses(items)(command) as object), audioUrl: "http://127.0.0.1/audio/page-" + args.cid };
    return responses(items)(command);
  });
  if (disk) {
    await h.core.restorePlaybackState();
    h.store.actions.playbackQueue.changeShuffle(true, () => 0);
  } else {
    h.core.playListItem("direct", items, 0); await h.microtasks();
    h.store.actions.playbackQueue.changeShuffle(true, () => 0);
    const count = h.calls.filter(call => call.command === "prepare_audio").length;
    h.core.removeQueueEntry(0);
    assert.equal(audio.src, "");
    assert.equal(h.calls.filter(call => call.command === "prepare_audio").length, count);
    assert.equal(h.doc.querySelector("#title")?.textContent, items[1].title);
    assert.equal(h.store.getState().playbackSession.pendingResume?.positionSeconds, 0);
  }
  await h.core.resumePendingPlayback();
  assert.equal(h.calls.filter(call => call.command === "prepare_audio").at(-1)?.args.cid, disk ? 11 : 22);
  if (disk) assert.equal(audio.currentTime, 0);
});

test("同一请求冻结合集后回填成员；多分P只更新当前分P显示，不覆盖父标题",async t=>{
  const h=await fixture({playback:true});t.after(h.dispose);const data=collection(2),meta={audioUrl:"http://127.0.0.1/audio/q4c",title:"解析标题",uploader:"解析作者",thumbnailUrl:"",durationSeconds:60};
  const pages=[{cid:11,page:1,part:"第一部分",durationSeconds:21},{cid:22,page:2,part:"第二部分",durationSeconds:39}];
  const base=responses();let multi=false;
  h.reply(async cmd=>cmd==="get_collection_page"?collectionPage(data):cmd==="get_video_pages"?(multi?pages:[]):cmd==="prepare_audio"?meta:base(cmd));
  h.core.playListItem("favorites",libraryQueueEntries([collectionEntry(data)]),0);await h.microtasks();
  const group=h.core.getQueueSnapshot().queue[0].collection!;
  assert.equal(group.data.snapshot.items[group.memberIndex].title,meta.title);
  assert.equal(group.data.snapshot.items[1].title,data.snapshot.items[1].title);
  multi=true;h.core.playListItem("direct",[track(7)],0);await h.microtasks();
  const state=h.core.getQueueSnapshot();
  assert.equal(state.queue[0].title,track(7).title);assert.equal(state.currentDisplayTrack?.title,pages[0].part);
  assert.equal(state.currentDisplayTrack?.uploader,meta.uploader);assert.equal(state.currentDisplayTrack?.durationSeconds,pages[0].durationSeconds);
});

test("暂停移出后继为空合集时保留队列并取消选中", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const data = collection(1);
  data.snapshot.items = [];
  data.videoCount = 0;
  const q = h.store.actions.playbackQueue;
  q.replaceQueue([track(2), ...libraryQueueEntries([collectionEntry(data)])]);
  q.selectIndex(0, false, null);
  const changes: unknown[] = [];
  h.window.addEventListener("bilibili-music-trackchange", e => changes.push(e));
  h.core.removeQueueEntry(0);
  assert.equal(h.core.getQueueSnapshot().currentIndex, -1);
  assert.deepEqual(h.core.getQueueSnapshot().queue.map(entry => entry.entryId), ["reference-31"]);
  assert.equal(h.core.getSessionSnapshot().pendingResume, null);
  assert.equal(h.doc.querySelector("audio")!.src, "");
  assert.equal(changes.length, 1);
  assert.ok(h.calls.some(call => call.command === "save_playback_state"));
});

test("加载提前返回后清除恢复标记，播放按钮仍可恢复", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const q = h.store.actions.playbackQueue;
  q.replaceQueue([track(1)]);
  h.store.actions.playbackSession.setPendingResume({ positionSeconds: 7, page: null, cid: null });
  await h.core.resumePendingPlayback();
  assert.equal(h.core.getSessionSnapshot().resumeInProgress, false);
  assert.equal(h.core.getSessionSnapshot().pendingResume?.positionSeconds, 7);
  q.selectIndex(0, false, null);
  h.reply(responses());
  Object.defineProperty(h.doc.querySelector("audio")!, "readyState", { value: 1 });
  await h.fire(h.doc.querySelector("#play-pause-button")!, "click");
  assert.ok(h.calls.some(call => call.command === "prepare_audio"));
});

test("R01 启动读不到队列后自动保存和关窗不会删原件，主动清空后恢复写入", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  h.reply(async command => {
    if (command === "get_playback_state") throw "文件暂时被占用";
    return responses()(command);
  });
  await h.core.restorePlaybackState();
  const clears = () => h.calls.filter(call => call.command === "clear_playback_state").length;
  h.core.savePlaybackState();
  await h.fire(h.window, "beforeunload");
  assert.equal(clears(), 0);
  h.core.clearPlaybackQueue();
  await h.microtasks();
  assert.equal(clears(), 1);
  h.core.playListItem("ranking", [track(1)], 0);
  await h.microtasks();
  assert.ok(h.calls.some(call => call.command === "save_playback_state"));
});

test("关窗保存立即发出，后续清除等待全部在途保存", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const first = deferred(), close = deferred();
  let saves = 0;
  h.reply(async cmd => cmd === "save_playback_state" ? (++saves === 1 ? first : close).promise : null);
  h.store.actions.playbackQueue.replaceQueue([track(1)]);
  h.core.savePlaybackState();
  h.core.savePlaybackState();
  h.doc.querySelector("audio")!.currentTime = 17;
  await h.fire(h.window, "beforeunload");
  assert.equal(saves, 2);
  const latest = h.calls.filter(call => call.command === "save_playback_state").at(-1)!;
  assert.equal((latest.args.state as CommandContract.PlaybackState).positionSeconds, 0);
  h.core.clearPlaybackQueue();
  close.resolve(null); await h.microtasks();
  assert.equal(h.calls.filter(c => c.command === "clear_playback_state").length, 0);
  first.resolve(null); await h.microtasks();
  assert.equal(saves, 2);
  assert.equal(h.calls.filter(c => c.command === "clear_playback_state").length, 1);
});

test("清除排队或在途时关窗保存仍按顺序发出", async t => {
  const h = await fixture({ playback: true }); t.after(h.dispose);
  const first = deferred(), clear = deferred();
  let saves = 0, clears = 0;
  h.reply(async cmd => {
    if (cmd === "clear_playback_state") { clears++; return clear.promise; }
    if (cmd === "save_playback_state" && ++saves === 1) return first.promise;
    return null;
  });
  const q = h.store.actions.playbackQueue;
  q.replaceQueue([track(1)]);
  h.core.savePlaybackState();
  h.core.clearPlaybackQueue();
  q.replaceQueue([track(2)]);
  await h.fire(h.window, "beforeunload");
  assert.deepEqual([saves, clears], [1, 0]);
  first.resolve(null); await h.microtasks();
  await h.fire(h.window, "beforeunload");
  assert.deepEqual([saves, clears], [1, 1]);
  clear.resolve(null); await h.microtasks();
  assert.deepEqual([saves, clears], [3, 1]);
});

const undoButton = (h: Awaited<ReturnType<typeof fixture>>) => h.doc.querySelector<HTMLButtonElement>("#playback-notice button")!;
async function playing(t: { after(fn: () => void): void }) {
  const h=await fixture({playback:true});t.after(h.dispose);
  h.reply(async cmd=>cmd==="get_video_pages"?[]:responses()(cmd));
  h.core.playListItem("ranking",[1,2,3,4].map(track),1);await h.microtasks();
  const audio=h.doc.querySelector("audio")!;
  Object.defineProperties(audio,{duration:{configurable:true,value:200},readyState:{configurable:true,value:4}});
  audio.currentTime=42;
  return {h,audio,prepared:()=>h.calls.filter(c=>c.command==="prepare_audio").map(c=>c.args.bvId)};
}
for (const paused of [false,true]) test(`清空队列后撤销，恢复歌曲、进度和随机顺序（${paused?"暂停":"播放"}中）`, async t => {
  const {h,audio,prepared}=await playing(t);
  h.store.actions.playbackQueue.changeShuffle(true,()=>0);
  Object.defineProperty(audio,"paused",{configurable:true,get:()=>paused});
  const before=h.core.getQueueSnapshot(), count=prepared().length;
  h.core.clearPlaybackQueue();await h.microtasks();
  assert.equal(h.core.getQueueSnapshot().queue.length,0);
  await h.fire(undoButton(h),"click");await h.microtasks();
  const after=h.core.getQueueSnapshot();
  assert.deepEqual(after.queue.map(x=>x.bvid),before.queue.map(x=>x.bvid));
  assert.equal(after.currentIndex,1);assert.equal(after.queueSource,"ranking");
  assert.deepEqual(after.randomRemaining,before.randomRemaining);
  if(paused){
    assert.equal(prepared().length,count);
    assert.equal(h.store.getState().playbackSession.pendingResume?.positionSeconds,42);
  }else{
    assert.equal(prepared().length,count+1);assert.equal(prepared().at(-1),track(2).bvid);
    assert.equal(audio.currentTime,42);
  }
});

test("批量移出末尾正在播放的歌和前面的歌，保留未选项且可撤销", async t => {
  const {h, audio, prepared} = await playing(t);
  Object.defineProperty(audio, "paused", { configurable: true, value: false });
  h.core.playQueueIndex(3); await h.microtasks();
  const count = prepared().length;
  h.core.removeQueueEntries([0, 3, 2]); await h.microtasks();
  assert.deepEqual(h.core.getQueueSnapshot().queue.map(item => item.bvid), [track(2).bvid]);
  assert.equal(h.core.getQueueSnapshot().currentIndex, -1);
  assert.equal(prepared().length, count);
  await h.fire(undoButton(h), "click");
  assert.equal(h.core.getQueueSnapshot().currentIndex, 3);
  assert.deepEqual(h.core.getQueueSnapshot().queue.map(item => item.bvid), [1, 2, 3, 4].map(i => track(i).bvid));
});

test("清空后又放了别的歌，撤销只把原队列放回，不打断现在的播放", async t => {
  const {h,prepared}=await playing(t);
  h.core.clearPlaybackQueue();
  h.core.playListItem("direct",[track(9)],0);await h.microtasks();
  const count=prepared().length;
  await h.fire(undoButton(h),"click");await h.microtasks();
  const state=h.core.getQueueSnapshot();
  assert.deepEqual(state.queue.map(x=>x.bvid),[1,2,3,4,9].map(n=>track(n).bvid));
  assert.equal(state.queue[state.currentIndex].bvid,track(9).bvid);
  assert.equal(prepared().length,count);
});

test("移出别的歌后撤销不影响播放，移出当前这首后撤销回到原来的歌", async t => {
  const {h,audio,prepared}=await playing(t);
  Object.defineProperty(audio,"paused",{configurable:true,get:()=>false});
  const count=prepared().length, order=()=>h.core.getQueueSnapshot().queue.map(x=>x.bvid), original=order();
  h.core.removeQueueEntries([0,3]);
  assert.equal(h.store.getState().playbackMessages.notice.text,"已移出队列 2 首");
  await h.fire(undoButton(h),"click");
  assert.deepEqual(order(),original);assert.equal(h.core.getQueueSnapshot().currentIndex,1);
  assert.equal(h.core.getQueueSnapshot().queueSource,"ranking");
  assert.equal(prepared().length,count);assert.equal(audio.currentTime,42);
  h.core.removeQueueEntry(1);await h.microtasks();
  assert.equal(prepared().at(-1),track(3).bvid);
  await h.fire(undoButton(h),"click");await h.microtasks();
  assert.deepEqual(order(),original);assert.equal(h.core.getQueueSnapshot().currentIndex,1);
  assert.equal(prepared().at(-1),track(2).bvid);assert.equal(audio.currentTime,42);
});

test("移出当前这首后又换了歌，队列没变，撤销也只放回条目", async t => {
  const {h,audio,prepared}=await playing(t);
  Object.defineProperty(audio,"paused",{configurable:true,get:()=>false});
  const original=h.core.getQueueSnapshot().queue.map(x=>x.bvid);
  h.core.removeQueueEntry(1);await h.microtasks();
  h.core.playQueueIndex(2);await h.microtasks();
  assert.equal(prepared().at(-1),track(4).bvid);
  const count=prepared().length;
  await h.fire(undoButton(h),"click");await h.microtasks();
  const state=h.core.getQueueSnapshot();
  assert.deepEqual(state.queue.map(x=>x.bvid),original);
  assert.equal(state.queue[state.currentIndex].bvid,track(4).bvid);
  assert.equal(prepared().length,count);
});
