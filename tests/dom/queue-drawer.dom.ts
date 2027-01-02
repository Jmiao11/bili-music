import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, responses, track, deferred } from "./tracks-fixture.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import { openSelect, selectKey, settingsReply } from "./controls-settings-fixture.ts";
import { libraryQueueEntries } from "../../ui/features/playback/playback-queue-state.ts";
import { collection, collectionEntry } from "../helpers/collections.ts";

async function setup() {
  const h = await fixture({ playback: true, queueCounters: true, rootRenderProbe: {depth:0,maxDepth:0,calls:0} });
  const node = <T extends HTMLElement = HTMLElement>(id:string) => h.doc.getElementById(id) as T;
  const click = async (element:Element) => { await nextDomEventTurn(); element.dispatchEvent(new h.window.MouseEvent("click",{bubbles:true})); };
  const open = async () => { await click(node("queue-position")); h.raf(); await nextDomEventTurn(); };
  return {...h,node,click,open};
}

test("队列打开时 Esc 先收起即时搜索、设置下拉和设置页", async t => {
  const h = await setup(); t.after(h.dispose);
  h.reply(settingsReply); h.initializeDiscoveryHeader();
  h.store.actions.playbackQueue.replaceQueue([track(1)]);
  h.store.actions.playbackQueue.selectIndex(0, false, null);
  await h.open();
  const input = h.node("header-search-input");
  input.focus(); await nextDomEventTurn();
  assert.ok(h.store.getState().header.open);
  await h.fire(input, "keydown", { key: "Escape" });
  assert.equal(h.store.getState().header.open, false);
  await h.click(h.node("open-settings-button")); h.raf(); await h.microtasks();
  await h.click(h.node("settings-tab-playback"));
  const trigger = h.node<HTMLButtonElement>("audio-quality-select");
  await selectKey(h, await openSelect(h, trigger), "Escape");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(h.store.getState().settings.session.panelOpen, true);
  await h.fire(trigger, "keydown", { key: "Escape" });
  assert.equal(h.store.getState().settings.session.panelOpen, false);
  assert.equal(h.node("queue-position").getAttribute("aria-expanded"), "true");
});

test("queue drawer phases focus three close paths modal Esc and listener pairing", async t => {
  const h=await setup();t.after(h.dispose);
  const button=h.node<HTMLButtonElement>("queue-position"),drawer=h.node("queue-drawer");
  assert.equal(button.disabled,true);assert.equal(drawer.hidden,true);
  h.store.actions.playbackQueue.replaceQueue([track(1),track(2)]);h.store.actions.playbackQueue.selectIndex(0,false,null);
  assert.equal(button.disabled,false);
  const adds=h.listeners.length,removes=h.platform.length;
  await h.click(button);assert.equal(drawer.hidden,false);assert.equal(drawer.classList.contains("is-open"),false);assert.equal(drawer.getAttribute("aria-hidden"),"true");
  h.raf();assert.equal(button.getAttribute("aria-expanded"),"true");assert.equal(h.doc.activeElement,h.node("queue-drawer").querySelector('header button[aria-label="关闭"]'));
  assert.ok(h.platform.some(e=>e.operation==='scrollIntoView' && (e.detail as ScrollIntoViewOptions).block==='center'));
  for(const method of ['entry','close','escape']) {
    if(method!=='entry') await h.open();
    if(method==='entry') await h.click(button);
    else if(method==='close') await h.click(drawer.querySelector('header button[aria-label="关闭"]')!);
    else {
      h.stages!.setModalStage('library',{hidden:false,open:true});
      h.doc.dispatchEvent(new h.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(button.getAttribute('aria-expanded'),'true');
      h.stages!.setModalStage('library',{hidden:true,open:false});
      h.doc.dispatchEvent(new h.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    }
    assert.equal(drawer.getAttribute('aria-hidden'),'true');assert.equal(button.getAttribute('aria-expanded'),'false');assert.equal(h.doc.activeElement,button);
    const end=new h.window.Event('transitionend',{bubbles:true});Object.defineProperty(end,'propertyName',{value:'transform'});drawer.dispatchEvent(end);assert.equal(drawer.hidden,true);
  }
  const added=h.listeners.slice(adds).filter(e=>e.target===h.doc&&e.type==='keydown'&&e.options===true);
  const removed=h.platform.slice(removes).filter(e=>e.operation==='removeEventListener'&&e.target===h.doc&&(e.detail as {type:string}).type==='keydown');
  assert.equal(added.length,3);assert.equal(removed.length,3);
  assert.deepEqual(removed.map(e=>(e.detail as {callback:unknown}).callback),added.map(e=>e.callback));
});

test("queue drawer reserves layout at the start of opening and restores it at the start of closing", async t => {
  const h = await setup(); t.after(h.dispose);
  const button = h.node<HTMLButtonElement>("queue-position"), drawer = h.node("queue-drawer");
  const main = h.doc.querySelector(".main-panel")!;
  const key = "bilibili-music.track-columns";
  const preferences = JSON.stringify({ title: 420, uploader: 180, pages: 72, plays: 80, duration: 72 });
  h.window.localStorage.setItem(key, preferences);
  h.store.actions.playbackQueue.replaceQueue([track(1), track(2)]);
  const reserved = () => main.classList.contains("queue-drawer-reserved");
  assert.equal(reserved(), false);
  await h.click(button);
  assert.equal(reserved(), true);
  assert.equal(drawer.hidden, false);
  assert.equal(main.classList.contains("queue-drawer-open"), false);
  h.raf();
  assert.equal(reserved(), true);
  assert.equal(main.classList.contains("queue-drawer-open"), true);
  assert.equal(h.window.localStorage.getItem(key), preferences);
  await h.click(button);
  assert.equal(reserved(), false);
  assert.equal(main.classList.contains("queue-drawer-sliding"), true);
  assert.equal(drawer.hidden, false);
  assert.equal(h.window.localStorage.getItem(key), preferences);
  const end = new h.window.Event("transitionend", { bubbles: true });
  Object.defineProperty(end, "propertyName", { value: "transform" });
  drawer.dispatchEvent(end);
  assert.equal(reserved(), false);
  assert.equal(drawer.hidden, true);
});

test("queue drawer real jumps retain random history and reject late playback results", async t => {
  const h=await setup();t.after(h.dispose);
  const base=responses([track(1),track(2),track(3)]);
  h.reply(base);h.core.playListItem('search',[track(1),track(2),track(3)],0);await h.microtasks();
  h.store.actions.playbackQueue.changeShuffle(true,()=>0);
  const before=[...h.store.getState().playbackQueue.randomRemaining];await h.open();
  const row=(index:number)=>h.doc.querySelector(`[data-queue-index='${index}']`)!;
  await h.click(row(2));await h.microtasks();
  assert.equal((h.platform.filter(e=>e.operation==='scrollIntoView').at(-1)?.detail as ScrollIntoViewOptions).block,'nearest');
  assert.equal(h.store.getState().playbackQueue.currentIndex,2);assert.equal(h.store.getState().playbackQueue.history.at(-1)?.index,0);
  assert.deepEqual(h.store.getState().playbackQueue.randomRemaining,before.filter(i=>i!==2));
  h.core.playPrevious();await h.microtasks();assert.equal(h.store.getState().playbackQueue.currentIndex,0);assert.deepEqual(h.store.getState().playbackQueue.randomRemaining,before.filter(i=>i!==2));
  const calls=h.calls.length;await h.click(row(0));assert.equal(h.calls.length,calls);
  const old=deferred(),latest=deferred();
  h.reply(async(command,args)=>command==='prepare_audio' ? args.bvId===track(2).bvid?old.promise:latest.promise : base(command));
  await h.click(row(1));await h.microtasks();await h.click(row(2));await h.microtasks();
  latest.resolve({audioUrl:'http://127.0.0.1/new',title:'新',uploader:'作者',thumbnailUrl:'',durationSeconds:60});await h.microtasks();
  const source=h.doc.querySelector<HTMLAudioElement>('audio')!.src;
  old.resolve({audioUrl:'http://127.0.0.1/old',title:'旧',uploader:'作者',thumbnailUrl:'',durationSeconds:60});await h.microtasks();
  assert.equal(h.store.getState().playbackQueue.currentIndex,2);assert.equal(h.doc.querySelector<HTMLAudioElement>('audio')!.src,source);assert.ok(source.endsWith('/new'));
});

test("queue drawer collections use parent entry freezing and local read-only expansion", async t => {
  const h=await setup();t.after(h.dispose);const data=collection(3);
  const base=responses();h.reply(async(command,args)=>command==='get_collection_page'?{items:data.snapshot.items,total:3,hasMore:false,snapshot:data}:base(command));
  const entries=libraryQueueEntries([collectionEntry(data),{kind:'video',entryId:'v',video:track(8)}]);
  h.core.playListItem('favorites',entries,1);await h.microtasks();await h.open();
  const expand=h.doc.querySelector<HTMLButtonElement>('.queue-expand')!;assert.equal(expand.getAttribute('aria-expanded'),'false');
  const state=h.store.getState().playbackQueue;await h.click(expand);await h.microtasks();assert.equal(expand.getAttribute('aria-expanded'),'true');assert.equal(h.store.getState().playbackQueue,state);
  assert.equal(h.doc.querySelectorAll('.queue-members button, .queue-members [tabindex]').length,0);
  await h.click(h.doc.querySelector('[data-queue-index="0"]')!);await h.microtasks();
  assert.equal(h.store.getState().playbackQueue.currentIndex,0);assert.equal(h.store.getState().playbackQueue.collectionNeedsRefresh,false);assert.equal(h.doc.querySelectorAll('.queue-members .is-current').length,1);
  assert.equal(h.doc.querySelector('[data-queue-index="0"]')!.getAttribute('aria-current'),'true');
});

test("queue drawer skips 100 progress renders and updates exactly two current rows", async t => {
  const h=await setup();t.after(h.dispose);
  h.store.actions.playbackQueue.replaceQueue(Array.from({length:1000},(_,i)=>track(i+1)));
  assert.equal(h.renderCounts.QueueDrawerRow,0);assert.equal(h.doc.querySelectorAll('[data-queue-index]').length,0);
  h.store.actions.playbackQueue.selectIndex(0,false,null);await h.open();
  const mounted = () => Array.from(h.doc.querySelectorAll<HTMLElement>('[data-queue-index]'), row => Number(row.dataset.queueIndex));
  const first = [...Array.from({ length: 20 }, (_, i) => i), 999];
  assert.deepEqual(mounted(), first);
  assert.equal(h.doc.querySelector('[aria-setsize]')?.getAttribute("aria-setsize"), "1000");
  const counts=h.renderCounts;counts.QueueDrawer=0;counts.QueueDrawerRow=0;
  const scrolls=h.platform.filter(e=>e.operation==='scrollIntoView').length;
  for(let i=0;i<100;i++)h.store.actions.playbackDisplay.observeProgress({currentTime:i/10,duration:100,paused:false,ended:false,playbackRate:1});
  assert.equal(counts.QueueDrawer,0);assert.equal(counts.QueueDrawerRow,0);assert.equal(h.platform.filter(e=>e.operation==='scrollIntoView').length,scrolls);
  h.store.actions.playbackQueue.selectIndex(9,true,null);assert.equal(counts.QueueDrawerRow,2);
  assert.equal((h.platform.filter(e=>e.operation==='scrollIntoView').at(-1)?.detail as ScrollIntoViewOptions).block,'nearest');
  await h.click(h.node('queue-drawer').querySelector('header button[aria-label="关闭"]')!);
  assert.deepEqual(mounted(), first);
  const end=new h.window.Event('transitionend',{bubbles:true});Object.defineProperty(end,'propertyName',{value:'transform'});h.node('queue-drawer').dispatchEvent(end);
  assert.equal(h.doc.querySelectorAll('[data-queue-index]').length,0);
});

test("抽屉已打开时跨过 200 行，保留滚动位置、合集焦点和同行 Tab 顺序", async t => {
  const h = await setup(); t.after(h.dispose);
  const q = h.store.actions.playbackQueue;
  const items = Array.from({ length: 200 }, (_, i) => track(i + 1));
  const [group] = libraryQueueEntries([collectionEntry(collection(25))]);
  q.replaceQueue([...items.slice(0, 180), group, ...items.slice(181)]);
  q.selectIndex(0, false, null);
  await h.open();
  const list = h.doc.querySelector<HTMLElement>(".queue-drawer-list")!;
  const expand = list.querySelector<HTMLButtonElement>(".queue-expand")!;
  const row = expand.closest(".queue-parent")!;
  list.scrollTop = 7583;
  expand.focus();
  await h.click(expand);
  await h.microtasks();
  assert.ok(list.classList.contains("is-virtual"));
  assert.ok(h.doc.activeElement === expand);
  assert.equal(list.scrollTop, 7583);
  assert.ok(list.querySelector('[data-queue-index="174"]'));
  await nextDomEventTurn();
  const tab = await h.fire(expand, "keydown", { key: "Tab" });
  assert.equal(tab.defaultPrevented, false);
  // JSDOM 不执行 Tab 的默认动作，核对浏览器接手时的下一个可聚焦按钮。
  const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>("button:enabled")).filter(button => button.tabIndex >= 0);
  assert.equal(buttons[buttons.indexOf(expand) + 1], row.querySelector(".queue-remove"));
  await h.click(expand);
  await h.microtasks();
  assert.ok(!list.classList.contains("is-virtual"));
  assert.equal(list.scrollTop, 7583);
  assert.ok(h.doc.activeElement === expand);
  list.scrollTop = 0;
  q.insertNextVideo(track(201));
  assert.ok(h.doc.activeElement === expand);
  assert.equal(row.querySelector(".queue-track")?.getAttribute("data-queue-index"), "181");
  q.removeNonCurrentEntry(1);
  assert.ok(h.doc.activeElement === expand);
  assert.equal(list.scrollTop, 0);
});

test("桌面长队列滚动保留焦点和拖动源，跨窗口多选、排序和移出使用原索引", async t => {
  const h = await setup(); t.after(h.dispose);
  h.reply(responses());
  const q = h.store.actions.playbackQueue;
  q.replaceQueue(Array.from({ length: 1000 }, (_, i) => track(i + 1)));
  q.selectIndex(500, false, null);
  await h.open();
  const list = h.doc.querySelector<HTMLElement>(".queue-drawer-list")!;
  const row = (i: number) => list.querySelector<HTMLElement>('[data-queue-index="' + i + '"]')!.parentElement!;
  const scroll = async (i: number) => {
    await nextDomEventTurn();
    list.scrollTop = i * 44;
    await h.fire(list, "scroll");
    assert.ok(list.querySelectorAll(".queue-parent").length < 35);
  };
  assert.equal(row(500).querySelector("[aria-current]")?.getAttribute("aria-current"), "true");
  await h.fire(row(503).querySelector(".queue-track")!, "click", { ctrlKey: true });
  await scroll(900);
  await h.fire(row(901).querySelector(".queue-track")!, "click", { shiftKey: true });
  assert.ok(row(900).classList.contains("is-selected"));
  await scroll(500);
  assert.ok(row(503).classList.contains("is-selected"));
  await h.fire(h.doc, "keydown", { key: "Escape" });
  const focused = row(504).querySelector<HTMLButtonElement>(".queue-remove")!;
  await nextDomEventTurn();
  focused.focus();
  const source = row(510);
  const transfer = { setData() {} };
  const drag = async (node: Element, type: string) => {
    await nextDomEventTurn();
    const event = new h.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    node.dispatchEvent(event);
    await h.microtasks();
  };
  await drag(source, "dragstart");
  await scroll(900);
  assert.equal(row(510), source);
  assert.equal(h.doc.activeElement, focused);
  assert.ok(row(503) && row(505));
  await drag(row(902), "dragover");
  await drag(row(902), "drop");
  await drag(source, "dragend");
  assert.equal(h.core.getQueueSnapshot().queue[902].bvid, track(511).bvid);
  assert.equal(h.core.getQueueSnapshot().currentIndex, 500);
  const successor = row(505);
  await h.advance(401);
  await h.click(focused);
  assert.equal(row(504), successor);
  assert.equal(h.doc.activeElement, successor.querySelector(".queue-remove"));
});

test("桌面长合集按成员实际高度滚动，折叠后恢复父项位置", async t => {
  const h = await setup(); t.after(h.dispose);
  const q = h.store.actions.playbackQueue;
  const [group] = libraryQueueEntries([collectionEntry(collection(300))]);
  q.replaceQueue([group, ...Array.from({ length: 300 }, (_, i) => track(i + 1))]);
  q.selectIndex(0, false, null);
  await h.open();
  const list = h.doc.querySelector<HTMLElement>(".queue-drawer-list")!;
  list.scrollTop = 44 + 150 * 36;
  await h.fire(list, "scroll");
  const members = list.querySelector<HTMLElement>(".queue-members")!;
  assert.ok(members.children.length > 0 && members.children.length < 40);
  assert.equal(parseFloat(members.style.paddingTop) + members.children.length * 36 + parseFloat(members.style.paddingBottom), 300 * 36);
  await h.click(list.querySelector(".queue-expand")!);
  assert.equal(list.querySelector(".queue-members"), null);
  list.scrollTop = 150 * 44;
  await nextDomEventTurn();
  await h.fire(list, "scroll");
  assert.ok(list.querySelector('[data-queue-index="150"]'));
});

test("触屏长队列定位原索引，展开长合集和滚到底也只挂载窗口附近的歌曲", async t => {
  const h = await fixture({ playback: true, android: true, innerWidth: 390, queueLifecycle: true });
  t.after(h.dispose);
  const queue = h.store.actions.playbackQueue;
  const items = Array.from({ length: 400 }, (_, i) => track(i + 1));
  const [group] = libraryQueueEntries([collectionEntry(collection(300))]);
  queue.replaceQueue([...items.slice(0, 200), group, ...items.slice(201)]);
  queue.selectIndex(200, false, null);
  await nextDomEventTurn();
  await h.fire(h.doc.querySelector("#queue-position")!, "click");
  h.raf(); await h.microtasks();
  const list = h.doc.querySelector<HTMLElement>(".queue-drawer-list")!;
  assert.ok(h.renderCounts.mount > 0 && h.renderCounts.mount < 40);
  assert.equal(list.querySelector("[aria-current]")?.getAttribute("data-queue-index"), "200");
  assert.ok(list.querySelector(".queue-members .is-current"));
  assert.ok(list.querySelectorAll(".queue-members li").length < 50);
  await nextDomEventTurn();
  await h.fire(list.querySelector(".queue-expand")!, "click");
  await h.microtasks();
  assert.equal(list.querySelector(".queue-members"), null);
  list.scrollTop = 24_000;
  await nextDomEventTurn();
  await h.fire(list, "scroll");
  await h.microtasks();
  assert.ok(list.querySelector('[data-queue-index="399"]'));
  assert.ok(list.querySelectorAll(".queue-parent").length < 40);
  queue.selectIndex(37, false, null);
  assert.equal(list.querySelector("[aria-current]")?.getAttribute("data-queue-index"), "37");
});

test("queue drawer yields Escape to immersive including its closing transition", async t => {
  const h=await setup();t.after(h.dispose);
  h.reply(responses());h.core.playListItem('search',[track(1)],0);await h.microtasks();await h.open();
  await h.click(h.node('open-immersive-button'));h.raf();h.node('close-immersive-button').focus();
  const escape=()=>h.fire(h.doc.activeElement!,'keydown',{key:'Escape'});
  await escape();
  assert.equal(h.store.getState().playbackDisplay.presentation.immersiveOpen,false);
  assert.equal(h.store.getState().playbackDisplay.presentation.immersiveHidden,false);
  assert.equal(h.node('queue-position').getAttribute('aria-expanded'),'true');
  assert.equal(h.doc.activeElement,h.node('open-immersive-button'));
  const closing=await escape();assert.equal(closing.defaultPrevented,false);
  assert.equal(h.node('queue-position').getAttribute('aria-expanded'),'true');
  assert.equal(h.doc.activeElement,h.node('open-immersive-button'));
  h.node('immersive-player').dispatchEvent(new h.window.Event('transitionend',{bubbles:true}));
  assert.equal(h.store.getState().playbackDisplay.presentation.immersiveHidden,true);
  await escape();assert.equal(h.node('queue-position').getAttribute('aria-expanded'),'false');assert.equal(h.doc.activeElement,h.node('queue-position'));
});

test("queue drawer yields Escape to the quality menu and preserves its return focus", async t => {
  const h=await setup();t.after(h.dispose);
  h.reply(responses());h.core.playListItem('search',[track(1)],0);await h.microtasks();await h.open();
  await h.click(h.node('player-audio-quality'));assert.ok(h.store.getState().playbackDisplay.audioQualityMenu);
  await h.fire(h.doc.activeElement!,'keydown',{key:'Escape'});
  assert.equal(h.store.getState().playbackDisplay.audioQualityMenu,false);
  assert.equal(h.node('queue-position').getAttribute('aria-expanded'),'true');assert.equal(h.doc.activeElement,h.node('player-audio-quality'));
  await h.fire(h.doc.activeElement!,'keydown',{key:'Escape'});
  assert.equal(h.node('queue-position').getAttribute('aria-expanded'),'false');assert.equal(h.doc.activeElement,h.node('queue-position'));
  await nextDomEventTurn();
});

for(const present of [true,false])test(`queue drawer history member ${present?'matches frozen BV without an extra row':'is appended only when absent'}`,async t=>{
  const h=await setup();t.after(h.dispose);
  const entries=libraryQueueEntries([collectionEntry(collection(3))]);
  const entry=entries[0],historyTrack={...track(present?2:9),title:'历史成员'};
  assert.ok(entry.collection);
  h.store.actions.playbackQueue.replaceQueue([{...entry,collection:{...entry.collection,memberIndex:0,historyTrack}}]);
  h.store.actions.playbackQueue.selectIndex(0,false,null,false);await h.open();
  const members=h.doc.querySelectorAll('.queue-members > li');
  assert.equal(members.length,present?3:4);assert.equal(h.doc.querySelectorAll('.queue-members .is-current').length,1);
  assert.equal(members[present?1:3].classList.contains('is-current'),true);
  assert.equal(members[present?1:3].textContent,present?'曲目2':'历史成员');
});

test("queue drawer receives matching search pages and recent jumps retain known CID hints", async t => {
  const h=await setup();t.after(h.dispose);const base=responses();
  h.reply(async(command,args)=>command==='search_videos' ? Number(args.page)===1?Array.from({length:20},(_,i)=>track(i+1)):[track(21)] : base(command));
  await h.search.runSearch({userKeyword:'分页'});h.core.playSearchResult(0);await h.microtasks();await h.open();
  h.node<HTMLInputElement>('search-keyword').value='分页';
  await h.search.loadMoreSearchResults();assert.equal(h.doc.querySelectorAll('[data-queue-index]').length,21);
  const recent=[{...track(1),lastPlayedAt:'2',count:1,lastCid:11,lastPage:1,lastPartName:'P1'},{...track(2),lastPlayedAt:'1',count:1,lastCid:22,lastPage:2,lastPartName:'P2'}];
  h.reply(async(command)=>command==='get_play_history'?recent:command==='list_cached_bvids'?[]:command==='get_video_pages'?[{cid:11,page:1,part:'P1',durationSeconds:60},{cid:22,page:2,part:'P2',durationSeconds:60}]:base(command));
  await h.store.actions.recent.load(1);h.core.playListItem('recent',h.store.getState().recent.items,0);await h.microtasks();
  await h.click(h.doc.querySelector('[data-queue-index="1"]')!);await h.microtasks();
  assert.equal(h.calls.filter(c=>c.command==='prepare_audio').at(-1)?.args.cid,22);
  assert.equal(h.store.getState().playbackQueue.queueSource,'recent');
});

test("queue drawer reduced motion closes immediately without mounting an image surface", async t => {
  const h=await setup();t.after(h.dispose);
  Object.defineProperty(h.window,'matchMedia',{configurable:true,value:()=>({matches:true,addEventListener(){},removeEventListener(){}})});
  h.store.actions.playbackQueue.replaceQueue([track(1)]);h.store.actions.playbackQueue.selectIndex(0,false,null);
  h.store.actions.settings.setTheme('image');await h.open();
  assert.equal(h.node('queue-drawer').querySelector('.floating-backdrop'),null);
  assert.equal((h.platform.filter(e=>e.operation==='scrollIntoView').at(-1)?.detail as ScrollIntoViewOptions).behavior,'auto');
  const start=h.platform.length;await h.click(h.node('queue-drawer').querySelector('header button[aria-label="关闭"]')!);
  assert.equal(h.node('queue-drawer').hidden,true);assert.equal(h.node('queue-drawer').querySelector('.floating-backdrop'),null);
  assert.ok(!h.platform.slice(start).some(e=>e.operation==='disconnect'));
});

test("抽屉打开裁剪主区，关闭动画结束解除裁剪，未安装 resize 或浮层观察",async t=>{
  const h=await setup();t.after(h.dispose);
  h.store.actions.playbackQueue.replaceQueue([track(1)]);h.store.actions.settings.setTheme("dynamic");
  const drawer=h.node("queue-drawer"), main=h.doc.querySelector(".main-panel")!;
  const adds=()=>h.listeners.filter(e=>e.target===h.window&&e.type==="resize");
  const deletes=()=>h.platform.filter(e=>e.target===h.window&&e.operation==="removeEventListener"&&(e.detail as {type:string}).type==="resize");
  const start=adds().length,removed=deletes().length,observed=h.observed.size;
  for(let i=0;i<2;i++){
    await h.open();assert.equal(adds().length,start);assert.equal(h.observed.size,observed);
    assert.ok(main.classList.contains("queue-drawer-open"));
    const end=new h.window.Event("transitionend",{bubbles:true});Object.defineProperty(end,"propertyName",{value:"transform"});drawer.dispatchEvent(end);
    assert.ok(drawer.classList.contains("is-open"));assert.ok(main.classList.contains("queue-drawer-sliding"));
    h.window.dispatchEvent(new h.window.Event("resize"));assert.ok(main.classList.contains("queue-drawer-open"));
    await h.click(drawer.querySelector('header button[aria-label="关闭"]')!);
    assert.equal(deletes().length,removed);
    assert.equal(main.classList.contains("queue-drawer-open"),false);
    assert.ok(main.classList.contains("queue-drawer-sliding"));assert.equal(drawer.hidden,false);
    drawer.dispatchEvent(end);
    assert.equal(main.classList.contains("queue-drawer-sliding"),false);assert.equal(drawer.hidden,true);
  }
});

test("减少动效时抽屉打开同步采用最终位置，不等待观察器或过渡事件",async t=>{
  const h=await setup();t.after(h.dispose);
  Object.defineProperty(h.window,"matchMedia",{configurable:true,value:()=>({matches:true,addEventListener(){},removeEventListener(){}})});
  const drawer=h.node("queue-drawer");
  const main=h.doc.querySelector(".main-panel")!;
  h.store.actions.playbackQueue.replaceQueue([track(1)]);h.store.actions.settings.setTheme("image");
  await h.click(h.node("queue-position"));h.raf();
  assert.ok(main.classList.contains("queue-drawer-open"));
  assert.equal(drawer.querySelector(".floating-backdrop"),null);
  await h.click(drawer.querySelector('header button[aria-label="关闭"]')!);
  assert.equal(main.classList.contains("queue-drawer-sliding"),false);
  assert.equal(main.classList.contains("queue-drawer-open"),false);
});

test("拖动当前项后播放不中断且仍高亮原条目", async t => {
  const h = await setup(); t.after(h.dispose);
  const group = collection(3);
  const items = [track(1), ...libraryQueueEntries([collectionEntry(group)]), track(2), track(3)];
  h.reply(responses());
  h.core.playListItem("favorites", items, 0);
  await h.microtasks(); await h.open();
  const rows = () => Array.from(h.doc.querySelectorAll<HTMLElement>(".queue-parent"));
  const [playing, album, other] = rows();
  const expand = album.querySelector("button.queue-expand")!;
  await h.click(expand);
  const member = h.doc.querySelector<HTMLElement>(".queue-members > li")!;
  const transfer = { setData() {} };
  async function dragEvent(element: Element, type: string) {
    await nextDomEventTurn();
    const event = new h.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    element.dispatchEvent(event); await h.microtasks();
    return event;
  }
  async function move(source: Element, target: Element) {
    await dragEvent(source, "dragstart"); await dragEvent(target, "dragover");
    await dragEvent(target, "drop"); await dragEvent(source, "dragend");
  }
  const q = h.store.actions.playbackQueue;
  q.changeShuffle(true, () => 0);
  assert.ok(rows().every(row => !row.draggable && row.title === "随机播放时不可调整顺序"));
  await move(playing, other); assert.equal(rows()[0], playing);
  q.changeShuffle(false, () => 0);
  assert.ok(rows().every(row => row.draggable));
  assert.equal(member.draggable, false);
  await move(member, playing); await move(playing, member);
  assert.equal(rows()[0], playing);
  const audio = h.doc.querySelector("audio")!;
  audio.currentTime = 17;
  const source = audio.src, page = h.store.getState().playbackQueue.currentPageIndex;
  assert.ok(source.endsWith("/audio/fixture"));
  const count = (command: string) => h.calls.filter(call => call.command === command).length;
  const saves = count("save_playback_state"), prepares = count("prepare_audio");
  await move(playing, other);
  assert.equal(rows()[2], playing);
  assert.equal(playing.querySelector(".queue-track")?.getAttribute("aria-current"), "true");
  assert.equal(audio.src, source); assert.equal(audio.currentTime, 17);
  assert.equal(h.store.getState().playbackQueue.currentPageIndex, page);
  assert.equal(count("prepare_audio"), prepares);
  assert.equal(count("save_playback_state"), saves + 1);
  await move(album, other);
  assert.equal(rows()[1], album);
  assert.equal(expand.getAttribute("aria-expanded"), "true");
  assert.equal(h.doc.querySelector(".queue-members > li"), member);
  assert.equal(count("save_playback_state"), saves + 2);
  h.core.playNext(); await h.microtasks();
  assert.equal(h.store.getState().playbackQueue.queue[h.store.getState().playbackQueue.currentIndex].bvid, track(3).bvid);
});
