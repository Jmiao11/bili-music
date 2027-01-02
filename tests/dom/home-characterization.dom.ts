import assert from "node:assert/strict";
import { test } from "node:test";
import { openSelect, selectKey, selectValue } from "./controls-settings-fixture.ts";
import { fixture as realFixture, deferred, responses, videoMeta } from "./tracks-fixture.ts";
const track = { bvid: "BV1234567890", title: "曲目甲", uploader: "作者", thumbnailUrl: "", durationSeconds: 60, playCount: 0, pubdate: 0, addedAt: "" };

type HomeRow = HTMLElement & { activate?: (index: number, selection?: unknown) => void };
async function loadHomeFixture() {
  const h = await realFixture({ homeSpy: true });
  const nodes = { ...h.nodes, homeRankingList: h.nodes.homeRankingList as HTMLUListElement & { children: HTMLCollectionOf<HomeRow> } };
  const states = { searchState: h.store.getState().search as unknown as { userKeyword: string; requestVersion: number; results: unknown[] }, playerState: { queue: [...h.store.getState().playbackQueue.queue] } };
  return { ...h, nodes, states, module: h.home, setResponse: h.reply, flush: h.microtasks };
}

/** 从首页打开一个栏目：榜单和新歌在「探索」里，其余有自己的标题入口。 */
async function openFeed(h: { doc: Document; fire: Awaited<ReturnType<typeof realFixture>>["fire"] }, source: string) {
  if (source === "ranking" || source === "newSongs") {
    await h.fire(h.doc.querySelector(`#home-tab-${source}`)!, "click");
    await h.fire(h.doc.querySelector(".home-explore-foot button:last-child")!, "click", { detail: 0 });
  } else await h.fire(h.doc.querySelector(source === "ai" ? ".home-ai-open" : `[data-feed="${source}"] .home-section-open`)!, "click", { detail: 0 });
}

const songTitle = (h: { doc: Document }, scope = "#home-explore-panel") => h.doc.querySelector(scope + " .home-song strong")?.textContent;
function footButton(h: { doc: Document }, label: string): HTMLButtonElement {
  const button = [...h.doc.querySelectorAll<HTMLButtonElement>(".home-explore-foot button")].find(node => node.textContent === label);
  assert.ok(button, label); return button;
}

test("home ranking caches nonempty results and force refresh preserves its request and busy UI", async () => {
  const h = await loadHomeFixture();
  try {
    h.setResponse(async command => command === "get_ai_config" ? { hasKey: false } : [track]);
    await h.module.refreshAiKeyState();
    h.store.actions.openHomeSection("ranking");
    const list = h.doc.querySelector("#home-ranking-list")!;
    const status = h.doc.querySelector("#home-ranking-status")!;
    assert.equal(list.children.length, 1);
    const requests = h.calls.length;
    await h.module.loadHomeRanking();
    assert.equal(h.calls.length, requests);
    const next = deferred(); h.setResponse(() => next.promise);
    await h.advance(60000);
    const pending = h.module.loadHomeRanking({ forceRefresh: true });
    assert.deepEqual(h.calls.slice(-3).map(call=>[call.command,call.args.source,call.args.mode]), [["get_music_ranking","ranking","refresh"],["get_music_ranking","newSongs","refresh"],["get_music_ranking","forYou","refresh"]]);
    assert.equal(h.nodes.refreshRankingButton.disabled, true);
    assert.equal(status.textContent, "正在刷新音乐热门…");
    assert.equal(list.children.length, 1);
    assert.ok(list.querySelector("button.track"));
    next.resolve([]); await pending;
    assert.equal(h.nodes.refreshRankingButton.disabled, true);
    assert.equal(h.nodes.refreshRankingButton.title,"刚刚更新，请稍后再试");
    assert.equal(list.children.length, 0);
    assert.equal(status.textContent, "已加载 0 首音乐区热门视频。");
    await h.advance(59000); assert.equal(h.nodes.refreshRankingButton.disabled,true);
    await h.advance(1000); assert.equal(h.nodes.refreshRankingButton.disabled,false);
    h.setResponse(async () => [track]); await h.module.loadHomeRanking();
    assert.equal(h.calls.length, requests + 5, "empty ranking is not a cache hit");
  } finally { h.dispose(); }
});

test("home ranking failure leaves retry copy and no search fallback", async () => {
  const h = await loadHomeFixture();
  try {
    h.setResponse(async () => { throw new Error("ranking failed"); });
    await h.module.loadHomeRanking();
    assert.equal(h.nodes.homeRankingError.textContent, "拉取失败，点击重试");
    assert.equal(h.doc.querySelector<HTMLButtonElement>("button.home-error")?.disabled,false);
    assert.equal(h.nodes.homeRankingStatus.textContent, "音乐热门拉取失败。");
    assert.equal(h.nodes.homeRankingList.children.length, 0);
    assert.equal(h.nodes.refreshRankingButton.disabled, true);
    assert.equal(h.nodes.refreshRankingButton.title,"刚刚更新，请稍后再试");
    assert.deepEqual(h.calls.map(call => call.command), ["get_music_ranking", "get_music_ranking"]);
  } finally { h.dispose(); }
});

test("home without API key keeps rows and timestamps after a failed manual update", async () => {
  const h = await loadHomeFixture();
  try {
    h.setResponse(async command => command === "get_ai_config" ? { hasKey: false } : [track]);
    await h.module.refreshAiKeyState();
    assert.deepEqual(h.calls.map(call => call.command), ["get_ai_config", "get_music_ranking", "get_music_ranking", "get_music_ranking"]);
    assert.equal(h.nodes.homeTitle.textContent, "发现音乐");
    assert.equal(h.nodes.homePanel?.getAttribute("data-home-mode"), "popular");
    assert.equal(h.nodes.homeHintRow.hidden, true);
    assert.equal(h.doc.querySelector(".home-setup-line")?.textContent, "填好 API Key 后，这里还会有按你一句话生成的 AI 推荐去设置");
    assert.equal(h.doc.querySelector(".home-discovery")?.lastElementChild?.classList.contains("home-setup-line"), true);
    const stamp=h.store.getState().home.feed.ranking.timestamp;
    await h.advance(60000);
    h.setResponse(async () => { throw new Error("ranking failed"); });
    await h.module.loadHomeRanking({ forceRefresh: true });
    h.store.actions.openHomeSection("ranking");
    const retry=h.doc.querySelector<HTMLButtonElement>("#home-feed-refresh")!;
    assert.equal(h.doc.querySelector(".library-hero-status")?.textContent,"更新失败，点击重试");
    assert.equal(retry.getAttribute("aria-label"),"重试");
    assert.equal(retry.disabled,false);
    assert.equal(h.store.getState().home.feed.ranking.timestamp,stamp);
    assert.equal(h.doc.querySelector("#home-ranking-list .track-title")?.textContent,track.title);
    assert.equal(h.doc.querySelector("#home-ranking-status")?.textContent, "");
  } finally { h.dispose(); }
});

test("home reads saved recommendations once and does not generate them automatically", async () => {
  const h = await loadHomeFixture();
  try {
    const saved = deferred();
    h.setResponse(async command => command === "get_ai_config" ? { hasKey: true } : saved.promise);
    const pending = h.module.refreshAiKeyState(); await h.flush();
    h.store.actions.openHomeSection("ai");
    assert.equal(h.doc.querySelector("#home-ranking-status")?.textContent, "正在读取上次推荐…");
    assert.equal(h.doc.querySelector<HTMLButtonElement>("#home-hint-apply")!.disabled, true);
    assert.equal(h.doc.querySelector("#home-ranking-list")!.children.length, 8);
    saved.resolve([track]); await pending;
    assert.equal(h.doc.querySelector("#home-ranking-status")?.textContent, "已加载 1 首上次推荐。");
    assert.equal(h.doc.querySelector<HTMLButtonElement>("#home-hint-apply")!.disabled, false);
    assert.equal(h.doc.querySelector("#home-feed-title")?.textContent, "AI 推荐");
    assert.equal(h.doc.querySelector(".home-discovery"), null);
    assert.ok(h.doc.querySelector('.home-feed-detail[data-feed="ai"]'));
    await h.module.loadRecommendationHome();
    assert.deepEqual(h.calls.map(call => call.command), ["get_ai_config", "get_music_ranking", "get_music_ranking", "get_music_ranking", "get_saved_recommendations"]);
  } finally { h.dispose(); }
});

test("home saved recommendation errors become an empty completed read", async () => {
  const h = await loadHomeFixture();
  try {
    h.setResponse(async () => { throw new Error("saved failed"); });
    await h.module.loadRecommendationHome();
    assert.equal(h.nodes.homeRankingStatus.textContent, "");
    assert.equal(h.nodes.homeRankingError.textContent, "");
    assert.equal(h.nodes.homeSetupHint.hidden, true);
    await h.module.loadRecommendationHome();
    assert.equal(h.calls.length, 1);
  } finally { h.dispose(); }
});

test("home generation trims the hint caches success and times out after 95000ms", async () => {
  const h = await loadHomeFixture();
  try {
    h.nodes.homeHintInput.value = "  安静一点  ";
    h.setResponse(async () => [track]);
    await h.module.loadRecommendations();
    assert.deepEqual(h.calls[0], { command: "get_recommendations", args: { userHint: "安静一点" } });
    assert.equal(h.nodes.homeRankingStatus.textContent, "已生成 1 首推荐。");
    assert.equal(h.timers.size, 0);
    await h.module.loadRecommendations(); assert.equal(h.calls.length, 1);
    h.setResponse(() => new Promise(() => {}));
    const pending = h.module.loadRecommendations({ forceRefresh: true });
    assert.equal(h.nodes.homeHintApply.textContent, "生成中…");
    assert.equal(h.nodes.homeRankingList.children.length, 8);
    const timeout = [...h.timers.values()].find(timer => timer.delay === 95000);
    assert.ok(timeout); timeout.callback(); await pending;
    assert.equal(h.nodes.homeSetupTitle.textContent, "推荐生成失败");
    assert.equal(h.nodes.homeSetupSub.textContent, "推荐耗时较长，请稍后重试。");
    assert.equal(h.nodes.homeSetupSettings.hidden, true);
    assert.equal(h.nodes.homeRankingList.children.length, 1, "a failed regeneration restores the last successful list");
    assert.equal(h.nodes.homeHintApply.textContent, "生成推荐");
    assert.equal(h.nodes.homeHintApply.disabled, false);
    assert.equal(h.nodes.refreshRankingButton.disabled, false);
    assert.equal(h.timers.size, 0);
  } finally { h.dispose(); }
});

test("home Key changes keep late ranking results from replacing recommendation rows", async () => {
  const h = await loadHomeFixture();
  try {
    const ranking = deferred();
    let hasKey = false;
    h.setResponse(async command => command === "get_ai_config" ? { hasKey } : command === "get_music_ranking" ? ranking.promise : [track]);
    const pendingRanking = h.module.refreshAiKeyState(); await h.flush();
    assert.equal(h.nodes.homeTitle.textContent, "发现音乐");
    hasKey = true;
    await h.module.refreshAiKeyState();
    assert.equal(h.nodes.homeTitle.textContent, "发现音乐");
    h.store.actions.openHomeSection("ai");
    const list = h.doc.querySelector("#home-ranking-list")!;
    assert.equal(list.children.length, 1);
    const row = list.children[0];
    ranking.resolve([]); await pendingRanking;
    assert.equal(list.children[0], row);
    assert.equal(h.doc.querySelector("#home-ranking-status")?.textContent, "已加载 0 首音乐区热门视频。", "shared status retains the existing completion order");
  } finally { h.dispose(); }
});

test("home only offers settings for configuration errors and restores controls after a retry", async () => {
  const h = await loadHomeFixture();
  try {
    h.setResponse(async () => { throw new Error("HTTP 401：推荐模型请求失败，请稍后重试。"); });
    await h.module.loadRecommendations({ forceRefresh: true });
    assert.equal(h.nodes.homeSetupHint.hidden, false);
    assert.equal(h.nodes.homeSetupSettings.hidden, false);
    assert.match(h.nodes.homeSetupSub.textContent, /API Key/);
    h.setResponse(async () => { throw new Error("推荐关键词生成超时，请稍后重试。"); });
    await h.module.loadRecommendations({ forceRefresh: true });
    assert.equal(h.nodes.homeSetupSettings.hidden, true);
    assert.doesNotMatch(h.nodes.homeSetupSub.textContent, /API Key/);
    h.setResponse(async () => [track]);
    await h.module.loadRecommendations({ forceRefresh: true });
    assert.equal(h.nodes.homeSetupHint.hidden, true);
    assert.equal(h.nodes.homeRankingList.children.length, 1);
    assert.equal(h.nodes.homeHintApply.disabled, false);
  } finally { h.dispose(); }
});

test("home and search states stay isolated while ranking and recommendation clicks use existing playback entry", async () => {
  const h = await loadHomeFixture();
  try {
    h.states.searchState.userKeyword = "搜索原值";
    h.states.searchState.requestVersion = 9;
    h.states.searchState.results = [track];
    const before = JSON.stringify(h.states.searchState);
    let hasKey = false;
    h.setResponse(async command => command === "get_ai_config" ? { hasKey } : [track]);
    await h.module.refreshAiKeyState();
    h.store.actions.openHomeSection("ranking");
    const row = h.doc.querySelector<HomeRow>("#home-ranking-list .track-row")!;
    row.activate?.(0, { startPage: { cid: 1 } });
    assert.equal(h.played[0][0], "ranking");
    assert.equal(h.played[0][2], 0);
    assert.deepEqual(h.played[0][3], { startPage: { cid: 1 } });
    assert.equal(JSON.stringify(h.states.searchState), before);
    assert.equal(h.states.playerState.queue.length, 0, "rendering does not start playback");
    hasKey = true;
    await h.module.refreshAiKeyState();
    h.store.actions.openHomeSection("ai");
    const recommendation = h.doc.querySelector("#home-ranking-list") as typeof h.nodes.homeRankingList;
    recommendation.children[0].activate?.(0);
    assert.equal(h.played[1][0], "recommendation");
    h.states.searchState.requestVersion++;
    const calls = h.calls.length;
    await h.module.loadRecommendationHome();
    assert.equal(h.calls.length, calls);
    assert.equal(recommendation.children.length, 1);
    assert.ok(h.queueUpdates() > 0);
  } finally { h.dispose(); }
});

test("homepage update stays absent until available, opens on click and restores after failure", async () => {
  const update = deferred();
  const h = await realFixture({ updateReply: update.promise });
  try {
    const button = () => h.doc.querySelector<HTMLButtonElement>("#home-update-button");
    const status = () => h.doc.querySelector<HTMLElement>("#home-update-status")!;
    assert.equal(button(), null);
    update.resolve({ version: "0.9.0" }); await h.microtasks();
    assert.match(button()!.textContent!, /发现新版本 v0\.9\.0/);
    assert.equal(status().getAttribute("aria-live"), "polite");
    assert.match(status().textContent!, /GitHub/);
    const opening = deferred();
    h.reply(() => opening.promise);
    await h.fire(button()!, "click");
    assert.equal(button()!.disabled, true);
    assert.match(button()!.textContent!, /正在打开/);
    assert.equal(status().textContent, "");
    assert.deepEqual(h.calls.map(call => call.command), ["open_update_download"]);
    opening.reject(Error("browser unavailable")); await h.microtasks();
    assert.equal(button()!.disabled, false);
    assert.match(button()!.textContent!, /打开失败，点击重试/);
    assert.match(status().textContent!, /无法打开 GitHub/);
    h.reply(async () => null);
    await h.fire(button()!, "click");
    assert.match(button()!.textContent!, /发现新版本 v0\.9\.0/);
    assert.doesNotMatch(status().textContent!, /无法打开/);
  } finally { h.dispose(); }
});

test("homepage no-update response has no button and leaves polite status empty", async () => {
  const h = await realFixture({ updateReply: Promise.resolve(null) });
  try {
    assert.equal(h.doc.querySelector("#home-update-button"), null);
    assert.equal(h.doc.querySelector("#home-update-status")!.textContent, "");
  } finally { h.dispose(); }
});

test("discovery sections render timestamps and start isolated real queues", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const thumbnail = "https://i0.hdslb.com/bfs/archive/synthetic.jpg";
  const ranking=Array.from({length:12},(_,i)=>({...track,bvid:"BV"+String(i).padStart(10,"0"),thumbnailUrl:i===0 ? thumbnail : ""}));
  const newSongs=Array.from({length:8},(_,i)=>({...track,bvid:"BV"+String(i+20).padStart(10,"0"),durationSeconds:0,playCount:null}));
  const now=h.clock();
  const old=new Date(now); old.setDate(old.getDate()-3);
  const oldDay=`${old.getFullYear()}-${String(old.getMonth()+1).padStart(2,"0")}-${String(old.getDate()).padStart(2,"0")}`;
  h.reply(async (cmd,args)=>{
    if(cmd==="get_ai_config") return {hasKey:false};
    if(cmd==="get_music_ranking") return {section:args.source==="ranking" ? {items:ranking,date:args.today,fetchedAt:now} : {items:newSongs,date:oldDay,fetchedAt:old.getTime()},newSongs,sequence:1,requestAt:now,error:null,restricted:false};
    if(cmd==="prepare_audio") return {audioUrl:"http://127.0.0.1/audio/fixture",title:"合成歌曲",durationSeconds:60};
    return null;
  });
  await h.home.refreshAiKeyState();
  const currentLabel = () => h.doc.querySelector(".home-feed-detail .library-hero-meta")?.textContent;
  const date = new Date(now);
  assert.equal(h.doc.querySelector(".home-stage .ds-page-head, .ds-page-head")?.textContent?.includes(`${date.getMonth()+1} 月 ${date.getDate()} 日 · `), true);
  assert.deepEqual([...h.doc.querySelectorAll(".home-explore [role=tab]")].slice(0,2).map(tab => tab.textContent),["音乐热门","新歌速递"]);
  assert.equal(h.doc.querySelector("#home-ranking-list, #home-new-songs"),null);
  assert.match(h.doc.querySelector(".home-explore-foot span")?.textContent ?? "",/^\d\d:\d\d 更新$/);
  const oldLabel = `8 首 · ${old.getMonth()+1} 月 ${old.getDate()} 日 ${old.toTimeString().slice(0,5)} 更新`;
  for(const [id,source,items,otherId,otherSource] of [["#home-ranking-list","ranking",ranking,"#home-new-songs","newSongs"],["#home-new-songs","newSongs",newSongs,"#home-ranking-list","ranking"]] as const) {
    const before = h.store.getState().playbackQueue;
    await openFeed(h, source);
    assert.equal(h.store.getState().playbackQueue,before);
    assert.equal(h.doc.activeElement,h.doc.querySelector(".home-feed-back"));
    const list=h.doc.querySelector<HTMLUListElement>(id)!;
    assert.equal(list.children.length, items.length);
    if (source === "ranking") assert.equal(list.querySelector("img")?.getAttribute("src")?.startsWith(thumbnail),true);
    if (source === "newSongs") {
      assert.equal(currentLabel(), oldLabel);
      assert.equal(list.querySelector(".track-duration")?.textContent,"");
      assert.equal(list.querySelector(".track-play")?.textContent,"—");
      h.store.actions.pages.remember(items[0].bvid,videoMeta);
      assert.equal(list.querySelector(".page-count-badge")?.textContent,"2P");
    }
    await h.fire(list.children[2].querySelector("button.track")!,"click",{detail:0});
    assert.equal(h.store.getState().playbackQueue.queueSource,source);
    assert.deepEqual(h.store.getState().playbackQueue.queue.map(row=>row.bvid),items.map(row=>row.bvid));
    assert.equal(list.children[2].querySelector("button.track")?.getAttribute("aria-current"),"true");
    await h.fire(h.doc.querySelector(source === "ranking" ? ".home-feed-back" : '#sidebar [data-view="home"]')!, "click", { detail: 0 });
    assert.equal(h.doc.querySelector(".home-feed-detail"),null);
    await openFeed(h, otherSource);
    const other=h.doc.querySelector<HTMLUListElement>(otherId)!;
    assert.equal(other.querySelectorAll('[aria-current="true"]').length,0);
    await h.fire(h.doc.querySelector(".home-feed-back")!, "click", { detail: 0 });
  }
  assert.equal(h.calls.some(call => call.command === "search_videos"), false, "没打开频道时不请求频道");
});
test("首页受限时展示等待原因，推荐和热门到期后可单独重试", async t => {
  const h = await realFixture(); t.after(h.dispose);
  h.reply(async (command, args) => command === "get_ai_config" ? { hasKey: false } : command === "get_music_ranking"
    ? { section: { items: [], date: "", fetchedAt: 0 }, newSongs: [], sequence: 1, requestAt: h.clock(), error: "受限", restricted: true }
    : null);
  await h.home.refreshAiKeyState();
  await h.fire(h.doc.querySelector("#home-tab-ranking")!, "click");
  const retry = (selector: string) => [...h.doc.querySelectorAll<HTMLButtonElement>(selector + " button")].find(button => button.textContent === "重试")!;
  for (const selector of ["#home-explore-panel", "#home-for-you"]) {
    assert.match(h.doc.querySelector(selector)!.textContent!, /稍后再试/);
    assert.doesNotMatch(h.doc.querySelector(selector)!.textContent!, /点击重试/);
    assert.equal(retry(selector).disabled, true);
  }
  await h.advance(60000);
  assert.equal(retry("#home-explore-panel").disabled, false);
  const start = h.calls.length;
  await h.fire(retry("#home-for-you"), "click");
  assert.deepEqual(h.calls.slice(start).filter(c => c.command === "get_music_ranking").map(c => c.args.source), ["forYou"]);
});

test("empty, stale automatic and manual failures use independent retry controls", async t => {
  const h=await realFixture(); t.after(h.dispose);
  const stamp=new Date(h.clock()); stamp.setDate(stamp.getDate()-1);
  const old=stamp.getTime(), label="昨天 "+stamp.toTimeString().slice(0,5);
  const date=[stamp.getFullYear(),String(stamp.getMonth()+1).padStart(2,"0"),String(stamp.getDate()).padStart(2,"0")].join("-");
  let sequence=0, risk=false;
  const wait=deferred();let hold=false;
  h.reply(async(cmd,args)=>{
    if(cmd==="get_ai_config") return {hasKey:false};
    if(cmd!=="get_music_ranking") return null;
    if(hold && args.source==="newSongs") await wait.promise;
    return {section:{date,fetchedAt:args.source==="ranking"?old:0,items:args.source==="ranking"?[track]:[]},newSongs:[],sequence:++sequence,requestAt:h.clock(),error:"更新失败",restricted:risk && args.source==="newSongs"};
  });
  await h.home.refreshAiKeyState();
  const tab = (source: string) => h.fire(h.doc.querySelector(`#home-tab-${source}`)!, "click");
  const foot = () => h.doc.querySelector(".home-explore-foot span")?.textContent;
  assert.equal(foot(),label+" 更新");
  await tab("newSongs");
  assert.equal(foot(),"更新失败");
  assert.equal(h.doc.querySelector("#home-explore-panel .home-empty")?.textContent,"拉取失败，点击重试");
  const retry=()=>h.doc.querySelector<HTMLButtonElement>("#home-feed-refresh")!;
  const status=()=>h.doc.querySelector(".home-feed-detail .library-hero-status")?.textContent;
  await openFeed(h,"ranking");
  assert.equal(status(),undefined);
  await h.fire(h.doc.querySelector(".home-feed-back")!, "click");
  await openFeed(h,"newSongs");
  assert.equal(status(),"拉取失败，点击重试");assert.equal(retry().getAttribute("aria-label"),"重试");assert.equal(retry().disabled,false);
  hold=true;const pending=h.store.actions.retryHomeSection("newSongs");
  const n=h.calls.length;await h.store.actions.retryHomeSection("newSongs");assert.equal(h.calls.length,n);
  wait.resolve(null);await pending;
  await h.advance(60000);risk=true;
  await h.home.loadHomeRanking({forceRefresh:true});
  assert.equal(retry().disabled,true);await h.advance(59000);assert.equal(retry().disabled,true);
  await h.advance(1000);assert.equal(retry().disabled,false);
  await h.fire(h.doc.querySelector(".home-feed-back")!, "click");
  await tab("ranking");
  assert.equal(foot(),"更新失败 · "+label+" 更新");
  await openFeed(h,"ranking");
  assert.equal(retry().disabled,false);
  assert.equal(status(),"更新失败，点击重试");
  assert.match(h.doc.querySelector(".library-hero-meta")!.textContent!,new RegExp(label+" 更新"));
  assert.equal(h.doc.querySelectorAll(".home-feed-detail button.track").length,1);
  const requestStart=h.calls.length;
  await h.fire(retry(), "click");
  assert.deepEqual(h.calls.slice(requestStart).filter(call=>call.command==="get_music_ranking").map(call=>[call.args.source,call.args.mode]),[["ranking","retry"]]);
  assert.equal(retry().disabled,false,"再次失败仍可马上重试");
});

test("discovery card play starts the first track without opening the list", async t => {
  const h = await realFixture(); t.after(h.dispose);
  const base = responses([track, { ...track, bvid: "BV1234567891" }]);
  h.reply(async cmd => cmd === "get_ai_config" ? { hasKey: false } : cmd === "get_play_history" ? [] : base(cmd));
  await h.home.refreshAiKeyState();
  const play = [...h.doc.querySelectorAll<HTMLButtonElement>(".home-explore-foot button")].find(button => button.textContent === "播放全部")!;
  await h.fire(play.querySelector("svg")!, "click", { detail: 1 });
  assert.equal(h.doc.querySelector(".home-feed-detail"),null,"点击播放键不进入列表页");
  assert.equal(h.store.getState().playbackQueue.queueSource,"ranking");
  assert.equal(h.store.getState().playbackQueue.currentIndex,0);
  assert.deepEqual(h.store.getState().playbackQueue.queue.map(row=>row.bvid),["BV1234567890","BV1234567891"]);
  await openFeed(h,"ranking");
  const rows = h.doc.querySelectorAll("#home-ranking-list .track");
  await h.fire(rows[1],"click",{detail:0});
  assert.equal(h.store.getState().playbackQueue.currentIndex,1);
  await h.fire(h.doc.querySelector(".library-hero-actions .ds-btn--solid")!,"click");
  assert.equal(h.store.getState().playbackQueue.currentIndex,0);
  assert.equal(rows[0].getAttribute("aria-current"),"true");
});

test("legacy listening records show For You first and use an independent twenty-track queue", async t => {
  const h = await realFixture(); t.after(h.dispose);
  const items = Array.from({length:20}, (_, i) => ({ ...track, bvid: "BV" + String(i + 100).padStart(10,"0"), title: `合成推荐 ${i}` }));
  const history = [101, 102].map(i => ({ ...track, bvid: "BV" + String(i + 200).padStart(10,"0"), title: `合成种子 ${i}`, lastPlayedAt: String(h.clock() - i), count: 1, lastPage: 1 }));
  const seeds = history.map(({bvid,title}) => ({bvid,title}));
  const newSongs = [items[1]];
  let key = false, sequence = 0;
  h.reply(async (command,args) => {
    if (command === "get_ai_config") return {hasKey:key};
    if (command === "get_play_history") return history;
    if (command === "get_music_ranking") {
      const forYou = args.source === "forYou";
      return { section: {date:args.today,fetchedAt:h.clock(),items:forYou ? items : newSongs, ...(forYou ? {seeds} : {})}, newSongs, sequence:++sequence, requestAt:h.clock(), error:null, restricted:false, available:forYou };
    }
    if (command === "get_cached_video_pages") return {};
    return responses(newSongs)(command);
  });
  await h.home.refreshAiKeyState();
  const sections = () => [...h.doc.querySelectorAll(".home-section h2")].map(node => node.textContent);
  assert.deepEqual(sections(), ["今日精选", "最近播放", "为你推荐", "关注的 UP 主新作", "探索"]);
  const open = (name: string) => openFeed(h, name);
  const back = async () => { await h.fire(h.doc.querySelector(".home-feed-back")!, "click"); };
  await open("forYou");
  const title = h.doc.querySelector(".library-hero-source")!;
  assert.equal(title.textContent, "根据你最近听的《合成种子 101》《合成种子 102》");
  assert.match(h.doc.querySelector(".library-hero-meta")?.textContent ?? "", /^20 首 · 20 分钟 · \d\d:\d\d 更新$/);
  const rows = h.doc.querySelectorAll("#home-for-you button.track");
  assert.equal(rows.length,20);
  await h.fire(rows[1],"click",{detail:0});
  assert.equal(h.store.getState().playbackQueue.queueSource,"forYou");
  assert.deepEqual(h.store.getState().playbackQueue.queue.map(row=>row.bvid),items.map(row=>row.bvid));
  assert.equal(rows[1].getAttribute("aria-current"),"true");
  for (const source of ["ranking","newSongs"]) {
    await back(); await open(source);
    assert.equal(h.doc.querySelector(".home-feed-detail button.track[aria-current=true]"),null);
  }
  await back(); await open("forYou");
  assert.equal(h.doc.querySelectorAll("#home-for-you button.track")[1].getAttribute("aria-current"),"true");
  const at = h.calls.length;
  await h.home.loadHomeRanking();
  assert.equal(h.calls.length, at, "当天收听记录变化无需自动拉取");
  key = true;
  await h.home.refreshAiKeyState();
  await back();
  assert.deepEqual(sections(), ["今日精选", "最近播放", "为你推荐", "关注的 UP 主新作", "探索"]);
  assert.ok(h.doc.querySelector('.home-ai[data-feed="ai"]'));
  assert.equal(h.nodes.homeTitle.textContent,"发现音乐");
  assert.deepEqual(h.calls.slice(at).map(call=>call.command),["get_ai_config","get_saved_recommendations","get_play_history","list_cached_bvids"]);
});

test("For You failure hints preserve stale tracks and share the request-based cooldown", async t => {
  const h = await realFixture(); t.after(h.dispose);
  const yesterday = new Date(h.clock()); yesterday.setDate(yesterday.getDate() - 1);
  const old = yesterday.getTime();
  const oldDate = [yesterday.getFullYear(),String(yesterday.getMonth()+1).padStart(2,"0"),String(yesterday.getDate()).padStart(2,"0")].join("-");
  const seeds = [{ bvid:"BV0000000001", title:"合成种子" }];
  let sequence = 0, available = false, stale = false, error = "更新失败", risk = false;
  let delay: ReturnType<typeof deferred> | null = null;
  h.reply(async (command,args) => {
    if(command === "get_ai_config") return {hasKey:false};
    if(command !== "get_music_ranking") return null;
    const issued = h.clock();
    if(args.source !== "forYou") return {section:{date:args.today,fetchedAt:issued,items:[track]},newSongs:[track],sequence:++sequence,requestAt:issued,error:null,restricted:false};
    if(delay) await delay.promise;
    return {
      section:{date:stale ? oldDate : "",fetchedAt:stale ? old : 0,items:stale ? [track] : [],seeds:stale ? seeds : []},
      newSongs:[track],sequence:++sequence,requestAt:available ? issued : null,error:available ? error || null : null,restricted:risk,available,
    };
  });
  await h.home.refreshAiKeyState();
  assert.equal(h.doc.querySelector('[data-feed="forYou"] .home-section-open'), null);
  available = true;
  await h.home.loadHomeRanking();
  await openFeed(h,"forYou");
  const refresh = () => h.doc.querySelector<HTMLButtonElement>("#home-feed-refresh")!;
  const status = () => h.doc.querySelector(".home-feed-detail .library-hero-status")?.textContent;
  assert.equal(status(),"拉取失败，点击重试");
  assert.equal(refresh().disabled,false);
  stale = true;
  error = "";
  await h.fire(refresh(),"click");
  const label = () => h.doc.querySelector(".library-hero-meta")?.textContent;
  const timestamp = label();
  assert.match(timestamp ?? "", /昨天 \d\d:\d\d 更新/);
  const failedLabel = timestamp?.replace(/昨天/, "更新失败 · 昨天");
  error = "更新失败";
  await h.home.loadHomeRanking();
  assert.equal(status(),undefined);
  assert.equal(label(),timestamp);
  assert.equal(h.doc.querySelector("#home-for-you .track-title")?.textContent,track.title);
  await h.advance(60000);
  const at = h.calls.length;
  delay = deferred();
  await h.fire(refresh(),"click");
  assert.equal(refresh().disabled,true);
  assert.deepEqual(h.calls.slice(at).filter(call=>call.command==="get_music_ranking").map(call=>[call.args.source,call.args.mode]),[["forYou","retry"]]);
  await h.advance(20000);
  const request = delay; delay = null; request.resolve(null);
  await h.microtasks();
  assert.equal(status(),"更新失败，点击重试");
  assert.equal(refresh().disabled,false,"失败后不用等冷却就能重试");
  assert.equal(label(),failedLabel);
  assert.equal(h.doc.querySelector("#home-for-you .track-title")?.textContent,track.title);
  await h.advance(40000);
  risk = true;
  await h.fire(refresh(),"click");
  assert.equal(refresh().disabled,true);
  await h.advance(59000); assert.equal(refresh().disabled,true);
  await h.advance(1000); assert.equal(refresh().disabled,false);
});

test("discovery recent preview hides when empty and plays through the full history queue", async t => {
  const h = await realFixture({ playback:true }); t.after(h.dispose);
  const history=Array.from({length:12},(_,i)=>({...track,bvid:"BV"+String(i+40).padStart(10,"0"),title:`历史 ${i}`,lastPlayedAt:String(h.clock()-i*10000),count:1,lastCid:22,lastPage:2,lastPartName:"二"}));
  let items: typeof history = [];
  const base = responses();
  h.reply(async cmd => cmd === "get_ai_config" ? { hasKey:false } : cmd === "get_play_history" ? items : cmd === "list_cached_bvids" ? [] : base(cmd));
  await h.home.refreshAiKeyState();
  assert.equal(h.doc.querySelector("#home-recent"),null);
  items=history;
  await openFeed(h,"ranking");
  await h.fire(h.doc.querySelector(".home-feed-back")!,"click");
  const recent = h.doc.querySelector("#home-recent")!;
  assert.equal(recent.querySelector("h2")?.textContent,"最近播放");
  assert.equal(recent.querySelectorAll(".home-card").length,10);
  const preview=recent.querySelectorAll(".home-card")[1];
  assert.equal(preview.querySelector("strong")?.textContent,"历史 1");
  assert.match(preview.querySelector("small")?.textContent ?? "",/^作者 · 今天 \d\d:\d\d$|^作者 · 昨天 \d\d:\d\d$/);
  await h.fire(preview.querySelector(".ds-hit")!,"click");
  assert.equal(h.store.getState().playbackQueue.queueSource,"recent");
  assert.equal(h.store.getState().playbackQueue.currentIndex,1);
  assert.deepEqual(h.store.getState().playbackQueue.queue.map(row=>row.bvid),history.map(row=>row.bvid));
  assert.equal(h.calls.filter(call=>call.command==="prepare_audio").at(-1)?.args.cacheCid,22);
  await h.fire(recent.querySelector(".home-section-open")!,"click");
  assert.equal(h.doc.querySelector<HTMLElement>("#view-recent")?.hidden,false);
  assert.equal(h.doc.querySelectorAll("#recent-list .track").length,12);
});

test("unified home refresh calls the three feeds once and never generates AI recommendations", async t => {
  const h = await realFixture(); t.after(h.dispose);
  const count = (cmd: string) => h.calls.filter(call => call.command === cmd).length;
  const card = () => h.doc.querySelector('[data-feed="ai"]');
  assert.equal(h.store.getState().home.aiHasKey, null);
  assert.equal(card(), null);
  h.reply(async cmd => cmd === "get_ai_config" ? {hasKey:true} : cmd === "get_saved_recommendations" ? [] : responses()(cmd));
  await h.home.refreshAiKeyState();
  assert.match(card()!.textContent!, /去生成/);
  assert.equal(card()!.querySelectorAll("button").length, 1, "还没生成时没有播放");
  assert.equal(h.doc.querySelector('[data-feed="forYou"] .home-section-open'), null);
  await h.advance(60_000);
  const start = h.calls.length;
  await h.fire(h.nodes.refreshRankingButton, "click");
  assert.equal(count("get_recommendations"), 0);
  assert.deepEqual(h.calls.slice(start).filter(c => c.command === "get_music_ranking").map(c => c.args.source), ["ranking","newSongs","forYou"]);
});

test("AI section restores the saved description, isolates playback and discards obsolete generations", async t => {
  const h = await realFixture({playback:true}); t.after(h.dispose);
  let hasKey = true;
  let attempt = deferred();
  const old = {version:1,items:[track],generated_at:Math.floor(h.clock()/1000),description:"上次的描述"};
  h.reply(async cmd => cmd === "get_ai_config" ? {hasKey} : cmd === "get_saved_recommendations" ? old :
    cmd === "get_recommendations" ? attempt.promise : responses()(cmd));
  await h.home.refreshAiKeyState();
  const q = (selector: string) => h.doc.querySelector<HTMLElement>(selector)!;
  const open = (source:string) => openFeed(h, source);
  const requests = () => h.calls.filter(c=>c.command === "get_recommendations").length;
  assert.match(q(".home-ai-meta").textContent!, /1 首 · \d\d:\d\d生成/);
  await open("ai");
  assert.equal(q(".home-feed-detail .library-hero-status").textContent,"描述：上次的描述");
  assert.equal(requests(),0);
  await h.fire(q("#home-ranking-list .track"),"click",{detail:0});
  assert.equal(h.store.getState().playbackQueue.queueSource,"recommendation");
  assert.equal(q("#home-ranking-list .track").getAttribute("aria-current"),"true");
  await h.fire(q(".home-feed-back"),"click"); await open("ranking");
  assert.equal(h.doc.querySelector(".track[aria-current=true]"),null);
  await h.fire(q(".home-feed-back"),"click"); await open("ai");
  const generate = () => q("#home-hint-apply") as HTMLButtonElement;
  await h.fire(generate(),"click");
  assert.equal(generate().disabled,true);
  await h.fire(generate(),"click");
  assert.equal(requests(),1);
  attempt.reject(Error("合成网络错误")); await h.microtasks();
  assert.match(q(".library-hero #home-setup-sub").textContent!,/合成网络错误/);
  assert.equal(q("#view-home").classList.contains("needs-setup"),false);
  assert.equal(q(".home-feed-detail .library-hero-status").textContent,"描述：上次的描述");
  assert.equal(q("#home-ranking-list .track-title").textContent,track.title);
  for (const nextHasKey of [true,false]) {
    attempt = deferred();
    await h.fire(generate(),"click");
    hasKey = nextHasKey;
    h.window.dispatchEvent(new h.window.Event("ai-config-updated")); await h.microtasks();
    attempt.resolve({...old, description:"失效请求",items:[]}); await h.microtasks();
    assert.equal(h.store.getState().home.description,old.description);
    assert.equal(h.store.getState().home.recommendations.length,1);
  }
  assert.equal(h.doc.querySelector(".home-feed-detail, .home-ai"),null);
  assert.ok(q(".home-setup-line"));
  hasKey=true;
  h.window.dispatchEvent(new h.window.Event("ai-config-updated")); await h.microtasks();
  await open("ai");
  assert.equal(q(".home-feed-detail .library-hero-status").textContent,"描述：上次的描述");
  assert.equal(requests(),3);
});

test("every feed detail uses the shared header with a stacked cover and one title", async t => {
  const h = await realFixture(); t.after(h.dispose);
  const item = { ...track, thumbnailUrl: "https://i0.hdslb.com/ui13.jpg" };
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: true };
    if (command === "get_saved_recommendations") return [];
    if (command === "get_music_ranking") {
      return { section: { date: args.today, fetchedAt: h.clock(), items: [item] }, newSongs: [item], sequence: 0, error: null, restricted: false, requestAt: null, available: args.source === "forYou" };
    }
    return responses()(command);
  });
  await h.home.refreshAiKeyState();
  for (const [source, title] of [["ai", "AI 推荐"], ["forYou", "为你推荐"], ["ranking", "音乐热门"], ["newSongs", "新歌速递"]] as const) {
    await openFeed(h, source);
    const header = h.doc.querySelector(".library-hero")!;
    assert.ok(header.querySelector(".stacked-cover"), source);
    assert.equal(header.querySelector("h1")?.textContent, title);
    assert.equal(header.textContent!.split(title).length - 1, 1, "标题只出现一次");
    await h.fire(h.doc.querySelector(".home-feed-back")!, "click");
  }
});

test("the playing track moves its source cover to the front of the stack", async t => {
  const h = await realFixture({ playback: true }); t.after(h.dispose);
  const items = [0, 1, 2].map(index => ({ ...track, bvid: `BV${String(index + 300).padStart(10, "0")}`, title: `封面曲目 ${index}`, thumbnailUrl: `https://i0.hdslb.com/bfs/archive/cover-${index}.jpg` }));
  const base = responses();
  let sequence = 0;
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command === "get_music_ranking") {
      const section = args.source === "ranking"
        ? { date: args.today, fetchedAt: h.clock(), items }
        : { date: args.today, fetchedAt: h.clock(), items: [] };
      return { section, newSongs: [], sequence: ++sequence, error: null, restricted: false, requestAt: null, available: args.source === "forYou" };
    }
    return base(command);
  });
  await h.home.refreshAiKeyState();
  h.core.playListItem("ranking", items, 2); await h.microtasks();
  await openFeed(h, "ranking");
  const sources = [...h.doc.querySelectorAll(".library-hero .stacked-tile")].map(image => image.getAttribute("src"));
  assert.deepEqual(sources, [
    items[2].thumbnailUrl + "@320w_200h_1c.webp",
    items[0].thumbnailUrl + "@320w_200h_1c.webp",
    items[1].thumbnailUrl + "@320w_200h_1c.webp",
  ]);
});

test("home subtitle is hidden when no guest feed has a timestamp", async t => {
  const h = await realFixture(); t.after(h.dispose);
  let sequence = 0;
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command === "get_music_ranking") return { section: { date: args.today, fetchedAt: 0, items: [] }, newSongs: [], sequence: ++sequence, error: null, restricted: false, requestAt: null };
    return responses()(command);
  });
  await h.home.refreshAiKeyState();
  assert.equal(h.doc.querySelector(".home-subtitle"), null);
});

test("older AI results use the date-only generated label on card and detail head", async t => {
  const h = await realFixture(); t.after(h.dispose);
  const generated = new Date(h.clock());
  generated.setDate(generated.getDate() - 3);
  h.reply(async command => {
    if (command === "get_ai_config") return { hasKey: true };
    if (command === "get_saved_recommendations") return { version: 1, items: [track], generated_at: Math.floor(generated.getTime() / 1000), description: "" };
    if (command === "get_music_ranking") return { section: { date: "2026-01-01", fetchedAt: 0, items: [] }, newSongs: [], sequence: 1, error: null, restricted: false, requestAt: null };
    return responses()(command);
  });
  await h.home.refreshAiKeyState();
  const label = `${generated.getMonth() + 1} 月 ${generated.getDate()} 日`;
  assert.equal(h.doc.querySelector(".home-ai-meta")?.textContent, `AI 推荐 · 1 首 · ${label}生成`);
  await openFeed(h, "ai");
  assert.equal(h.doc.querySelector(".library-hero-meta")?.textContent?.startsWith("1 首 · 1 分钟 · " + label), true);
});

function channelTracks(base: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    ...track, bvid: "BV" + String(base + i).padStart(10, "0"), title: "频道作品 " + (base + i),
    uploader: "作者 " + i, pubdate: base + i, playCount: 10000 - i,
  }));
}

test("更多频道通过页面菜单切换频道并返回焦点", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  h.reply(command => command === "get_ai_config" ? Promise.resolve({ hasKey: false }) : responses()(command));
  await h.home.refreshAiKeyState();
  const trigger = h.doc.querySelector<HTMLButtonElement>('.channel-more[role="combobox"]');
  assert.ok(trigger);
  assert.equal(h.doc.querySelector("select"), null);
  assert.equal(trigger.textContent?.trim(), "更多频道");
  const list = await openSelect(h, trigger);
  assert.equal(list.closest("[data-reka-popper-content-wrapper]")?.parentElement, h.doc.body);
  assert.equal(list.classList.contains("ds-popover"), true);
  for (const theme of ["dynamic", "light", "image", "dark"]) {
    h.store.actions.settings.setTheme(theme, false);
    await h.microtasks();
    assert.equal(list.querySelector(".floating-image, .dynamic-background"), null, theme + " 的菜单用不透明底色，不带背景副本");
  }
  await selectKey(h, h.doc.activeElement!, "End");
  await selectKey(h, h.doc.activeElement!, "Enter");
  assert.equal(h.store.getState().home.channel, "classical");
  assert.equal(trigger.textContent?.trim(), "古风");
  assert.equal(h.doc.activeElement, trigger);
});

test("音乐频道按分区加载且缓存独立，过期刷新失败保留旧数据，浏览不改搜索和队列", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const pending = deferred();
  const base = responses();
  let fail = false;
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "search_videos") return base(command);
    if (args.tids === 28) return pending.promise;
    if (fail) throw Error("offline");
    return channelTracks(50, 9);
  });
  await h.home.refreshAiKeyState();
  const before = h.store.getState();
  const select = (id: string) => h.fire(h.doc.querySelector('[data-channel="' + id + '"]')!, "click");
  const requests = () => h.calls.filter(call => call.command === "search_videos");
  await select("original");
  assert.equal(requests()[0].args.tids, 28);
  await select("live");
  assert.equal(h.doc.querySelectorAll("#home-explore-panel .home-song").length, 6);
  pending.resolve(channelTracks(10, 7));
  await h.microtasks();
  assert.equal(h.store.getState().home.channel, "live");
  assert.equal(songTitle(h), "频道作品 50");
  const count = requests().length;
  await select("original");
  assert.equal(songTitle(h), "频道作品 10");
  await select("live");
  assert.equal(requests().length, count);
  await h.advance(600001);
  fail = true;
  await select("live");
  assert.equal(requests().length, count + 1);
  assert.match(h.doc.querySelector(".home-explore-foot")!.textContent!, /失败/);
  assert.equal(songTitle(h), "频道作品 50");
  assert.equal(h.store.getState().settings.session.currentView, "home");
  assert.equal(h.store.getState().search, before.search);
  assert.equal(h.store.getState().playbackQueue, before.playbackQueue);
  assert.equal(h.calls.some(call => call.command === "record_search_history"), false);
});

test("音乐频道换批、详情排序和分页不丢失原有队列，点击后使用所选顺序", async t => {
  const h = await realFixture({ playback: true });
  t.after(h.dispose);
  const base = responses();
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "search_videos") return base(command);
    if (args.page === 3) return channelTracks(139, 3);
    return channelTracks(args.page === 1 ? 100 : 120, 20);
  });
  await h.home.refreshAiKeyState();
  const click = (selector: string) => h.fire(h.doc.querySelector(selector)!, "click");
  await click('[data-channel="cover"]');
  await h.fire(footButton(h, "换一批"), "click");
  assert.equal(songTitle(h), "频道作品 106");
  await h.fire(footButton(h, "查看全部"), "click");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, 1, "首次进入频道只请求一页");
  const more = () => h.doc.querySelector<HTMLButtonElement>(".channel-detail .home-more button")!;
  const rows = () => h.doc.querySelectorAll(".channel-detail .track-row");
  await h.fire(more(), "click");
  await selectValue(h, h.doc.querySelector<HTMLButtonElement>('.channel-detail [role="combobox"]')!, "pubdate");
  assert.equal(rows()[0].querySelector(".track-title")?.textContent, "频道作品 139");
  await h.fire(rows()[0].querySelector("button.track")!, "click", { detail: 0 });
  const played = h.store.getState().playbackQueue.queue;
  assert.equal(played.length, 40);
  assert.equal(played[0].title, "频道作品 139");
  await h.fire(more(), "click");
  assert.equal(h.store.getState().home.channels.cover.tracks.length, 42);
  assert.equal(h.store.getState().playbackQueue.queue, played);
  await click(".channel-detail .home-feed-back");
  assert.equal(songTitle(h), "频道作品 106");
  assert.equal(h.doc.activeElement, footButton(h, "查看全部"));
});

test("首页预览按 BV 去重和限制同 UP 主，榜单保留排名，详情保留全部作品", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const songs = channelTracks(1, 30);
  for (const song of songs.slice(1, 6)) song.uploader = "同一作者";
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command === "search_videos") return songs.slice(0, 19);
    if (command !== "get_music_ranking") return [];
    const items = args.source === "forYou" ? songs.slice(0, 12) : songs;
    return { section: { date: args.today, fetchedAt: h.clock(), items }, newSongs: songs.slice(0, 8),
      sequence: 1, requestAt: null, restricted: false, error: null, available: true };
  });
  await h.home.refreshAiKeyState();
  await h.store.actions.discovery.select("acg");
  // 热门榜和精选可以同时展示同一首；其他区域不重复。
  const shown = () => [...h.doc.querySelectorAll(".home-spotlight-title, .home-card strong, .home-song strong")].map(node => node.textContent);
  const featured = h.doc.querySelector(".home-spotlight-title")?.textContent;
  const duplicate = songs.slice(0, 6).some(song => song.title === featured);
  assert.equal(new Set(shown()).size, shown().length - Number(duplicate));
  assert.ok(h.doc.querySelector("#home-for-you")!.textContent!.split("同一作者").length - 1 <= 2);
  await h.fire(h.doc.querySelector("#home-tab-newSongs")!, "click");
  assert.equal(new Set(shown()).size, shown().length);
  assert.ok(h.doc.querySelector("#home-explore-panel")!.textContent!.split("同一作者").length - 1 <= 2);
  await h.fire(h.doc.querySelector("#home-tab-ranking")!, "click");
  assert.equal(songTitle(h), songs[0].title);
  await h.fire(h.doc.querySelector("#home-tab-acg")!, "click");
  assert.equal(new Set(shown()).size, shown().length);
  assert.equal(h.store.getState().home.channels.acg.tracks.length, 19);
});

test("频道跨页换批失败重试后跳到新批次，翻页前保留当前预览", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const base = responses();
  let fail = true;
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "search_videos") return base(command);
    if (args.page === 3 && fail) throw Error("offline");
    return channelTracks(100 + (Number(args.page) - 1) * 20, 20);
  });
  await h.home.refreshAiKeyState();
  await h.fire(h.doc.querySelector('[data-channel="cover"]')!, "click");
  const next = () => h.fire(footButton(h, "换一批"), "click");
  assert.equal(songTitle(h), "频道作品 100");
  for (let i = 0; i < 5; i++) await next();
  const before = songTitle(h);
  for (let i = 0; i < 6 && !h.store.getState().home.channels.cover.error; i++) await next();
  assert.match(h.store.getState().home.channels.cover.error, /失败/);
  const kept = songTitle(h);
  assert.notEqual(before, undefined);
  fail = false;
  await h.fire(footButton(h, "重试"), "click");
  assert.equal(h.store.getState().home.channels.cover.error, "");
  assert.notEqual(songTitle(h), kept);
  assert.equal(songTitle(h), "频道作品 140");
});

test("今日精选跳过跨栏目重复的 BV，完整轮换并保持原始播放索引", async t => {
  const h = await realFixture({ playback: true });
  t.after(h.dispose);
  const [a, b, c, d] = channelTracks(10, 4);
  const base = responses();
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "get_music_ranking") return base(command);
    return { section: { date: args.today, fetchedAt: h.clock(), items: args.source === "forYou" ? [a,b] : args.source === "ranking" ? [d] : [a,c] },
      newSongs: [a,c], sequence: 1, requestAt: null, restricted: false, error: null, available: true };
  });
  await h.home.refreshAiKeyState();
  const title = () => h.doc.querySelector(".home-spotlight-title")?.textContent;
  const rankingFirst = title() === d.title;
  // 两首一组，「换一组」接着往后走，走到头从头来。
  const titles = () => [...h.doc.querySelectorAll(".home-spotlight-title")].map(node => node.textContent);
  const groups = rankingFirst ? [[d, a], [c, b]] : [[c, b], [d, a]];
  assert.deepEqual(titles(), groups[0].map(item => item.title));
  for (const expected of [groups[1], groups[0]]) {
    await h.fire(h.doc.querySelector(".home-spotlight-next")!, "click");
    assert.deepEqual(titles(), expected.map(item => item.title));
  }
  if (rankingFirst) await h.fire(h.doc.querySelector(".home-spotlight-next")!, "click");
  assert.equal(title(), c.title);
  const play = () => h.doc.querySelector<HTMLButtonElement>(".home-spotlight-play")!;
  assert.equal(play().textContent, "播放");
  await h.fire(play(), "click");
  const { queue, currentIndex } = h.store.getState().playbackQueue;
  assert.equal(currentIndex, 1);
  assert.equal(queue[currentIndex].bvid, c.bvid);
  // 正在播放的那张有状态，再点是暂停，不会从头放。
  assert.equal(h.doc.querySelectorAll(".home-spotlight.is-current").length, 1);
  const count = h.calls.filter(call => call.command === "prepare_audio").length;
  h.store.actions.playbackDisplay.setSessionState("playing");
  assert.equal(play().textContent, "暂停");
  assert.match(h.doc.querySelector(".home-spotlight-source")!.textContent!, /正在播放/);
  await h.fire(play(), "click");
  assert.equal(h.calls.filter(call => call.command === "prepare_audio").length, count);
  // 播放失败的本次不再推荐。
  h.store.actions.discovery.unplayable(c.bvid);
  assert.ok(!titles().includes(c.title));
});

test("频道风控冷却与顶栏即时搜索共享，中途受限保留已得曲目并在冷却后恢复", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const base = responses();
  let restrict = true;
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "search_videos") return base(command);
    if (restrict && args.keyword === "游戏原声") throw "SEARCH_TEMPORARILY_RESTRICTED:30";
    return args.keyword === "动漫主题曲" ? channelTracks(200, 8) : channelTracks(240, 20);
  });
  await h.home.refreshAiKeyState();
  await h.store.actions.discovery.select("acg");
  const searchCalls = () => h.calls.filter(call => call.command === "search_videos");
  assert.equal(searchCalls().length, 2, "第二关键词触发风控后立即停止第三关键词请求");
  assert.equal(h.store.getState().home.channels.acg.tracks.length, 8, "首屏部分已返回曲目被保留");
  assert.match(h.store.getState().home.channels.acg.error, /30 秒/);

  h.store.actions.header.query("即时搜索词");
  await h.advance(451);
  assert.equal(searchCalls().length, 2, "顶栏即时搜索共享频道触发的风控冷却");
  assert.match(h.store.getState().header.error, /限制了搜索/);

  await h.store.actions.discovery.select("cover");
  assert.equal(searchCalls().length, 2, "切换其他频道同样遵守共享冷却");
  assert.match(h.store.getState().home.channels.cover.error, /限制了搜索/);

  restrict = false;
  await h.advance(30_000);
  await h.store.actions.discovery.load("refresh");
  assert.equal(h.store.getState().home.channels.cover.error, "");
  assert.equal(h.store.getState().home.channels.cover.tracks.length, 20);
  h.store.actions.header.query("恢复搜索");
  await h.advance(451);
  assert.equal(h.store.getState().header.error, "");
  assert.equal(h.store.getState().header.results.length, 20);
});

test("多关键词频道每次只取一个关键词，翻页轮换，首个请求标记为用户主动", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const base = responses();
  let next = 0;
  h.reply(async (command) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "search_videos") return base(command);
    return channelTracks(300 + 20 * next++, 20);
  });
  await h.home.refreshAiKeyState();
  await h.store.actions.discovery.select("acg");
  for (let i = 0; i < 3; i++) await h.store.actions.discovery.load("more");
  const requests = h.calls.filter(call => call.command === "search_videos").map(call => [call.args.keyword, call.args.page, call.args.source, call.args.manual]);
  assert.deepEqual(requests, [
    ["动漫主题曲", 1, "channel", undefined], ["游戏原声", 1, "channel", true],
    ["ACG 音乐", 1, "channel", true], ["动漫主题曲", 2, "channel", true],
  ]);
  assert.equal(h.store.getState().home.channels.acg.tracks.length, 80);
});

test("快速切走多关键词频道时，停止后台频道继续发起后续关键词请求", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const firstTerm = deferred();
  const base = responses();
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "search_videos") return base(command);
    if (args.keyword === "动漫主题曲") return firstTerm.promise;
    return channelTracks(300, 8);
  });
  await h.home.refreshAiKeyState();
  const acgLoad = h.store.actions.discovery.select("acg");
  await h.store.actions.discovery.select("original");
  firstTerm.resolve(channelTracks(260, 20));
  await acgLoad;
  const acgCalls = h.calls.filter(call => call.command === "search_videos" && call.args.tids === 3);
  assert.equal(acgCalls.length, 1, "已切离 ACG 频道，不再发起第 2、3 关键词请求");
  assert.equal(h.store.getState().home.channel, "original");
  assert.equal(h.store.getState().home.channels.acg.tracks.length, 20);
  assert.equal(h.store.getState().home.channels.acg.busy, false);
});

test("并发旧请求晚归成功不解除活跃冷却，分页重试与 AI 推荐均遵守共享冷却", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const earlyChannel = deferred();
  const base = responses();
  let restricted = true;
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: true };
    if (command === "get_recommendations") return { generated_at: Math.floor(h.clock() / 1000), description: "ok", items: channelTracks(500, 3) };
    if (command !== "search_videos") return base(command);
    if (args.keyword === "首批搜索") return channelTracks(400, 20);
    if (args.tids === 28) return earlyChannel.promise;
    if (restricted && args.tids === 31) throw "SEARCH_TEMPORARILY_RESTRICTED:40";
    return channelTracks(450, 10);
  });
  await h.home.refreshAiKeyState();
  // 先准备一页可翻页的普通搜索结果。
  await h.store.actions.search.runSearch({ userKeyword: "首批搜索" });
  const beforeCalls = () => h.calls.filter(call => call.command === "search_videos").length;

  // 并发：先发 original，随后 cover 触发 40s 冷却，最后早发的 original 晚归成功。
  const early = h.store.actions.discovery.select("original");
  await h.store.actions.discovery.select("cover");
  earlyChannel.resolve(channelTracks(420, 7));
  await early;
  const countAfterRace = beforeCalls();

  // 早发成功不得解除 40s 冷却：新频道、顶栏搜索、AI 推荐、普通搜索分页与重试均应被前端共享冷却拦截。
  await h.store.actions.discovery.select("folk");
  assert.equal(beforeCalls(), countAfterRace);
  assert.match(h.store.getState().home.channels.folk.error, /40 秒/);

  h.store.actions.header.query("冷却中查询");
  await h.advance(450);
  assert.equal(beforeCalls(), countAfterRace);
  assert.match(h.store.getState().header.error, /40 秒/);

  const recCallsBefore = h.calls.filter(call => call.command === "get_recommendations").length;
  await h.store.actions.loadRecommendations({ forceRefresh: true });
  assert.equal(h.calls.filter(call => call.command === "get_recommendations").length, recCallsBefore, "冷却期内不发起 AI 推荐");
  assert.match(h.store.getState().home.recommendationError, /40 秒/);

  await h.store.actions.search.loadMoreSearchResults(() => "首批搜索");
  await h.store.actions.search.loadMoreSearchResults(() => "首批搜索", undefined, undefined, { retry: true });
  assert.equal(beforeCalls(), countAfterRace, "冷却期内普通搜索分页与重试均不发请求");
  assert.equal(h.store.getState().search.loadMoreFailed, true);
  assert.equal(h.store.getState().search.cooldownRemaining, 40);
  assert.equal(h.store.actions.search.showRestrictionNotice(), true);

  // 40s 后冷却期结束，各入口恢复正常请求。
  restricted = false;
  await h.advance(40_000);
  await h.store.actions.search.loadMoreSearchResults(() => "首批搜索", undefined, undefined, { retry: true });
  assert.equal(h.store.getState().search.page, 2);
  await h.store.actions.loadRecommendations({ forceRefresh: true });
  assert.equal(h.store.getState().home.recommendations.length, 3);
  assert.equal(h.store.getState().home.recommendationError, "");
});

test("旧搜索倒计时归零时按共享截止时间更新，不清除其他入口新触发的有效冷却期", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const base = responses();
  let mode: "short" | "long" = "short";
  h.reply(async (command) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "search_videos") return base(command);
    throw mode === "short" ? "SEARCH_TEMPORARILY_RESTRICTED:2" : "SEARCH_TEMPORARILY_RESTRICTED:60";
  });
  await h.home.refreshAiKeyState();
  await h.store.actions.search.runSearch({ userKeyword: "短冷却" });
  assert.equal(h.store.getState().search.cooldownRemaining, 2);

  h.store.actions.search.tickCooldown();
  assert.equal(h.store.getState().search.cooldownRemaining, 1);

  // 另一入口在旧倒计时即将归零前触发更长冷却（60s）。
  mode = "long";
  await h.advance(2000);
  await h.store.actions.discovery.select("cover");
  assert.match(h.store.getState().home.channels.cover.error, /60 秒/);

  // 旧倒计时原本将从 1 归零；此时应改为同步共享截止时间（60s），不得清除有效冷却。
  h.store.actions.search.tickCooldown();
  assert.equal(h.store.getState().search.cooldownRemaining, 60);
  assert.equal(h.store.getState().search.view.status, "B 站暂时限制了搜索，请约 60 秒后再试");

  const callsBefore = h.calls.filter(call => call.command === "search_videos").length;
  await h.store.actions.discovery.select("folk");
  assert.equal(h.calls.filter(call => call.command === "search_videos").length, callsBefore);
  assert.match(h.store.getState().home.channels.folk.error, /60 秒/);
});

test("今日精选使用统一压缩图、避免背景双发竞争，并具备原图降级、限次重试与占位兜底", async t => {
  const h = await realFixture();
  t.after(h.dispose);
  const metaReferrer = h.doc.querySelector('meta[name="referrer"]')?.getAttribute("content");
  assert.equal(metaReferrer, "no-referrer", "文档级 no-referrer 保护 CSS 背景图免受 Referer 403");

  const coverBase = "https://i0.hdslb.com/bfs/archive/spotlight-unique.jpg";
  const heroTrack = { ...track, bvid: "BV1000000901", title: "精选封面测试", thumbnailUrl: coverBase };
  const brokenBase = "https://i0.hdslb.com/bfs/archive/spotlight-broken.jpg";
  const brokenTrack = { ...track, bvid: "BV1000000902", title: "破图兜底测试", thumbnailUrl: brokenBase };
  const base = responses();
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command === "get_music_ranking") {
      return {
        section: { date: args.today, fetchedAt: h.clock(), items: args.source === "ranking" ? [heroTrack, brokenTrack] : [] },
        newSongs: [],
        sequence: 1,
        requestAt: null,
        restricted: false,
        error: null,
        available: false,
      };
    }
    if (command === "search_videos") return [{ ...heroTrack, bvid: "BV1000000903", title: "频道瓦片" }];
    return base(command);
  });

  await h.home.refreshAiKeyState();
  const cards = [...h.doc.querySelectorAll<HTMLElement>(".home-spotlight")];
  const spotlight = cards.find(card => card.querySelector(".home-spotlight-title")?.textContent === heroTrack.title)!;
  const coverImg = spotlight.querySelector<HTMLImageElement>(".home-spotlight-cover img")!;
  assert.equal(coverImg.getAttribute("src"), `${coverBase}@640w_400h_1c.webp`, "今日精选用 16:10 的大图");
  // 第二张卡片，测试 大图失败 -> 降级原图 -> 原图失败后有限重试 1 次 -> 仍失败展示音符占位而非破损图。
  const nextSpotlight = cards.find(card => card !== spotlight)!;
  const secondImg = nextSpotlight.querySelector<HTMLImageElement>(".cover-strip-art:not(.cover-strip-leave-active) > .home-spotlight-cover img")!;
  assert.equal(secondImg.getAttribute("src"), `${brokenBase}@640w_400h_1c.webp`);

  await h.fire(secondImg, "error");
  const fallbackImg = nextSpotlight.querySelector<HTMLImageElement>(".cover-strip-art:not(.cover-strip-leave-active) > .home-spotlight-cover img")!;
  assert.equal(fallbackImg.getAttribute("src"), brokenBase, "webp 缩略图失败自动回退到原图");

  await h.fire(fallbackImg, "error");
  assert.equal(nextSpotlight.querySelector(".cover-strip-art:not(.cover-strip-leave-active) > .home-spotlight-cover img"), null, "重试等待期间不展示破损 img");
  await new Promise(resolve => setTimeout(resolve, 420));
  const retryImg = nextSpotlight.querySelector<HTMLImageElement>(".cover-strip-art:not(.cover-strip-leave-active) > .home-spotlight-cover img")!;
  assert.equal(retryImg.getAttribute("src"), brokenBase, "等待退避后执行唯一一次有限重试");

  await h.fire(retryImg, "error");
  assert.equal(nextSpotlight.querySelector(".cover-strip-art:not(.cover-strip-leave-active) > .home-spotlight-cover img"), null, "彻底失败后移除破损 img");
  assert.ok(nextSpotlight.querySelector(".cover-strip-art:not(.cover-strip-leave-active) > .home-spotlight-cover svg.ui-icon"), "彻底失败后展示统一音符占位");

  // 频道歌曲用 16:10 的小图。
  await h.fire(h.doc.querySelector("#home-tab-cover")!, "click");
  const tileImg = h.doc.querySelector<HTMLImageElement>("#home-explore-panel .home-cover img")!;
  assert.equal(tileImg.getAttribute("src"), `${coverBase}@384w_240h_1c.webp`);
  assert.equal(tileImg.getAttribute("loading"), "lazy");
});

test("搜索风控冷却一致性：后端先解锁即校准清零，休眠过期自动放行，切入搜索页同步共享冷却", async t => {
  const h = await realFixture({ playback: true });
  t.after(h.dispose);
  const base = responses();
  let mode: "restrict30" | "restrict10" | "ok" = "restrict30";
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: false };
    if (command !== "search_videos") return base(command);
    if (mode === "restrict30") throw "SEARCH_TEMPORARILY_RESTRICTED:30";
    if (mode === "restrict10") throw "SEARCH_TEMPORARILY_RESTRICTED:10";
    return channelTracks(Number(args.page ?? 1) * 100, 20);
  });
  await h.home.refreshAiKeyState();

  // 非搜索页（频道）触发 30s 冷却，随后后端返回更短的 10s 时不得覆盖较长共享冷却。
  await h.store.actions.discovery.select("cover");
  mode = "restrict10";
  await h.store.actions.search.runSearch({ userKeyword: "同步测试" });
  assert.equal(h.store.getState().search.cooldownRemaining, 30, "较短后端剩余秒数不得将搜索页倒计时缩窄到低于共享冷却");

  // 模拟前端镜像还剩 1s（29s 后），但权威后端已解锁并成功返回：应立即清零冷却镜像，不残留 1s。
  await h.advance(29_000);
  mode = "ok";
  await h.store.actions.search.runSearch({ userKeyword: "已解锁" });
  assert.equal(h.store.getState().search.cooldownRemaining, 0, "同 epoch 后端放行成功立即校准清零前端镜像");

  // 模拟窗口休眠导致 interval 未 tick：触发 30s 冷却后直接推进真实时钟 35s，showRestrictionNotice 应清零并放行。
  mode = "restrict30";
  await h.store.actions.search.runSearch({ userKeyword: "休眠测试" });
  assert.equal(h.store.getState().search.cooldownRemaining, 30);
  await h.advance(35_000);
  assert.equal(h.store.actions.search.showRestrictionNotice(), false, "真实时钟已过期时 showRestrictionNotice 自动解锁");
  assert.equal(h.store.getState().search.cooldownRemaining, 0);

  // 非搜索页再次触发冷却后切入搜索页，自动同步共享冷却秒数。
  await h.store.actions.discovery.select("folk");
  await h.fire(h.doc.querySelector('#sidebar [data-view="search"]')!, "click");
  assert.equal(h.store.getState().search.cooldownRemaining, 30, "切入搜索页自动同步其他入口触发的共享冷却");
});

test("改版首页提供独立 AI 入口、精选快捷操作、推荐行操作及统一外壳图标", async t => {
  const h = await realFixture({ playback: true });
  t.after(h.dispose);
  const songs = channelTracks(600, 14);
  const base = responses();
  h.reply(async (command, args) => {
    if (command === "get_ai_config") return { hasKey: true };
    if (command === "get_saved_recommendations") return { version: 1, items: songs.slice(0, 3), generated_at: Math.floor(h.clock() / 1000), description: "深夜放松歌单" };
    if (command === "get_music_ranking") {
      return {
        section: { date: args.today, fetchedAt: h.clock(), items: songs },
        newSongs: songs.slice(4, 10),
        sequence: 1,
        requestAt: h.clock(),
        restricted: false,
        error: null,
        available: args.source === "forYou",
      };
    }
    if (command === "search_videos") return channelTracks(700, 6);
    if (command === "list_playlists") return [{ id: "pl-test", name: "测试歌单", items: [], createdAt: "1" }];
    if (command === "list_favorites" || command === "list_unavailable_tracks") return [];
    if (command === "toggle_favorite") return { favorited: true, items: [{ kind: "video", entryId: "liked", video: args.track }] };
    return base(command);
  });
  await h.store.actions.library.loadLibrary();
  await h.home.refreshAiKeyState();
  await h.store.actions.discovery.select("cover");

  // AI 推荐位于独立横幅区块，不再混入“为你推荐”标题栏内。
  const banner = h.doc.querySelector('.home-ai[data-feed="ai"]')!;
  assert.equal(h.doc.querySelectorAll('[data-feed="ai"]').length, 1);
  assert.equal(banner.querySelector(".home-ai-title")?.textContent, "深夜放松歌单");
  assert.match(h.doc.querySelector(".home-spotlight-source")?.textContent ?? "", /^(音乐热门|新歌速递)$/);
  const spotlightAdd = h.doc.querySelector<HTMLButtonElement>('.home-spotlight .home-spotlight-actions [aria-label="加入歌单"]')!;
  assert.ok(spotlightAdd);
  const featured = h.doc.querySelector(".home-spotlight-title")?.textContent;
  await h.fire(h.doc.querySelector('.home-spotlight-actions [aria-label="更多操作"]')!, "click");
  await h.fire([...h.doc.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes("下一首播放"))!, "click");
  assert.equal(h.store.getState().playbackQueue.queue.some(item => item.title === featured), true, "今日精选支持直接加入下一首播放");

  // 推荐行和频道行都能直接喜欢、加入歌单、下一首播放；探索栏能用方向键切换。
  const pickFavorite = h.doc.querySelector<HTMLButtonElement>('#home-for-you .home-song [aria-label="喜欢"]')!;
  assert.ok(pickFavorite);
  for (const label of ["下一首播放", "加入歌单", "更多操作"]) assert.ok(h.doc.querySelector(`#home-for-you .home-song [aria-label="${label}"]`), label);
  const panel = () => h.doc.querySelector<HTMLElement>("#home-explore-panel")!;
  const rankingTab = h.doc.querySelector<HTMLButtonElement>("#home-tab-ranking")!;
  await h.fire(rankingTab, "click");
  assert.equal(panel().dataset.feed, "ranking");
  await h.fire(rankingTab, "keydown", { key: "ArrowRight" });
  assert.equal(panel().dataset.feed, "newSongs");
  assert.equal(h.doc.activeElement?.id, "home-tab-newSongs");
  await h.fire(h.doc.querySelector('[data-channel="cover"]')!, "click");
  assert.equal(panel().dataset.feed, "channel");
  assert.equal(panel().getAttribute("aria-labelledby"), "home-tab-cover");
  assert.ok(panel().querySelector('.home-song [aria-label="喜欢"]'));
  const favCallsBefore = h.calls.filter(call => call.command === "toggle_favorite").length;
  const liked = songTitle(h, "#home-for-you");
  await h.fire(pickFavorite, "click");
  assert.equal(h.calls.filter(call => call.command === "toggle_favorite").length, favCallsBefore + 1);
  assert.equal(songTitle(h, "#home-for-you"), liked, "点击喜欢后推荐行不跳动");
  assert.ok(h.doc.querySelector('#home-for-you .home-song [aria-label="取消喜欢"]'));

  // 侧栏导航项统一复用 Icon.vue（svg.ui-icon）。
  const navIcons = h.doc.querySelectorAll("#sidebar .nav-item svg.ui-icon");
  assert.equal(navIcons.length, 7);
});
