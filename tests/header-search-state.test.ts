import assert from "node:assert/strict";
import { test } from "node:test";
import { createHeaderSearchActions, initialHeaderSearch, visibleHeaderTracks } from "../ui/features/search/header-search-state.ts";
import { createSearchCooldown } from "../ui/features/search/search-state.ts";
import type { HeaderSearchSnapshot } from "../ui/features/search/header-search-state.ts";

function setup() {
  let state: HeaderSearchSnapshot = initialHeaderSearch();
  let now = 0;
  let timerId = 0;
  const timers = new Map<number, { at: number; task: () => void }>();
  const requests: { keyword: string; resolve: (tracks: CommandContract.SearchVideo[]) => void; reject: (error: string) => void }[] = [];
  const actions = createHeaderSearchActions(() => state, next => { state = next; }, {
    now: () => now,
    setTimeout(task, delay) {
      timers.set(++timerId, { at: now + delay, task });
      return timerId;
    },
    clearTimeout: id => { timers.delete(id); },
    search: keyword => new Promise((resolve, reject) => { requests.push({ keyword, resolve, reject }); }),
    cooldown: createSearchCooldown(() => now, () => 0),
  });
  function advance(ms: number): void {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      now = timer.at;
      timers.delete(id);
      timer.task();
    }
    now = end;
  }
  return { actions, requests, advance, read: () => state };
}

function track(index: number, title: string): CommandContract.SearchVideo {
  return { bvid: "BV" + String(1000000000 + index), title, uploader: "测试 UP 主", thumbnailUrl: "", durationSeconds: 180, playCount: null, pubdate: null };
}

test("即时搜索防抖，并忽略比当前查询晚返回的结果", async () => {
  const { actions, requests, advance, read } = setup();
  actions.query("中间稿");
  advance(100);
  actions.query("第一次请求");
  advance(449);
  assert.equal(requests.length, 0);
  advance(1);
  actions.query("第二次请求");
  advance(450);
  assert.deepEqual(requests.map(request => request.keyword), ["第一次请求", "第二次请求"]);
  requests[1].resolve([track(1, "第二次结果")]);
  await Promise.resolve();
  requests[0].resolve([track(2, "旧结果")]);
  await Promise.resolve();
  assert.equal(read().results[0].title, "第二次结果");
  actions.close();
  actions.open();
  advance(450);
  assert.equal(requests.length, 2);
});

test("重开即时搜索只读取未过期的缓存，真实空结果与未查询的草稿可区分", async () => {
  const { actions, requests, advance, read } = setup();
  actions.query("旧词");
  advance(450);
  requests[0].resolve([track(1, "旧曲目")]);
  await Promise.resolve();
  actions.close();
  advance(299_999);
  actions.open();
  assert.equal(read().results[0].title, "旧曲目");
  actions.close();
  advance(1);
  actions.open();
  advance(500);
  assert.deepEqual(read().results, []);
  assert.equal(read().hasPreview, false);
  assert.equal(requests.length, 1);
  actions.query("旧词", "select");
  advance(450);
  requests[1].resolve([]);
  await Promise.resolve();
  actions.close();
  actions.open();
  assert.equal(read().hasPreview, true);
  assert.equal(read().results.length, 0);
  assert.equal(requests.length, 2);
});

test("重开按共享时钟更新受限提示，冷却结束和普通错误关闭后不再显示过期错误", async () => {
  const { actions, requests, advance, read } = setup();
  actions.query("凤凰传奇");
  advance(450);
  requests[0].reject("SEARCH_TEMPORARILY_RESTRICTED:30");
  await Promise.resolve();
  actions.close();
  advance(20_000);
  actions.open();
  assert.match(read().error, /10 秒/);
  actions.close();
  advance(10_000);
  actions.open();
  assert.equal(read().error, "");
  advance(500);
  assert.equal(requests.length, 1);
  actions.query("凤凰传奇", "select");
  advance(450);
  requests[1].reject("网络失败");
  await Promise.resolve();
  assert.match(read().error, /即时搜索失败/);
  actions.close();
  actions.open();
  assert.equal(read().error, "");
  assert.equal(read().hasPreview, false);
});

test("关闭浮层使未完成的查询失效，BV 输入直接走播放入口", async () => {
  const { actions, requests, advance, read } = setup();
  actions.query("普通搜索");
  advance(450);
  actions.close();
  requests[0].resolve([track(1, "迟到的结果")]);
  await Promise.resolve();
  assert.equal(read().open, false);
  assert.deepEqual(read().results, []);
  actions.query("BV1000000001");
  advance(450);
  assert.equal(requests.length, 1);
  assert.equal(read().loading, false);
});

test("风控冷却期间不发新请求，方向键在当前分类的结果内循环", async () => {
  const { actions, requests, advance, read } = setup();
  actions.query("音乐");
  advance(450);
  requests[0].reject("SEARCH_TEMPORARILY_RESTRICTED:3");
  await Promise.resolve();
  actions.query("现场音乐");
  advance(450);
  assert.equal(requests.length, 1);
  assert.match(read().error, /限制了搜索/);
  advance(3000);
  actions.query("歌手");
  advance(450);
  requests[1].resolve([track(1, "晚风"), track(2, "晚风 Live"), track(3, "山谷")]);
  await Promise.resolve();
  actions.selectTab("songs");
  actions.move(-1);
  assert.equal(visibleHeaderTracks(read())[read().selected].title, "山谷");
  actions.move(1);
  assert.equal(visibleHeaderTracks(read())[read().selected].title, "晚风");
});

test("状态胶囊在鼠标或焦点停留时保持，恢复剩余计时后收起", () => {
  const { actions, advance, read } = setup();
  actions.showPill({ kind: "resume", text: "已恢复上次播放", duration: 6000, action: "resume" });
  advance(2000);
  actions.pausePill("pointer", true);
  actions.pausePill("focus", true);
  advance(9000);
  actions.pausePill("pointer", false);
  assert.equal(read().pill?.action, "resume");
  actions.pausePill("focus", false);
  advance(3999);
  assert.equal(read().pill?.kind, "resume");
  advance(1);
  assert.equal(read().pill, null);
  assert.equal(read().pillText, "已恢复上次播放");
});

test("即时搜索按关键词缓存 5 分钟，风控期间立即拦截并回传共享冷却", async () => {
  let state: HeaderSearchSnapshot = initialHeaderSearch();
  let now = 0;
  let timerId = 0;
  const timers = new Map<number, { at: number; task: () => void }>();
  const requests: { keyword: string; resolve: (tracks: CommandContract.SearchVideo[]) => void; reject: (error: string) => void }[] = [];
  const cooldown = createSearchCooldown(() => now, () => 0);
  const actions = createHeaderSearchActions(() => state, next => { state = next; }, {
    now: () => now,
    setTimeout(task, delay) { timers.set(++timerId, { at: now + delay, task }); return timerId; },
    clearTimeout: id => { timers.delete(id); },
    search: keyword => new Promise((resolve, reject) => { requests.push({ keyword, resolve, reject }); }),
    cooldown,
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      now = timer.at;
      timers.delete(id);
      timer.task();
    }
    now = end;
  };

  actions.query("周杰伦");
  advance(450);
  requests[0].resolve([track(1, "晴天")]);
  await Promise.resolve();
  actions.query("林俊杰");
  advance(450);
  requests[1].resolve([track(2, "江南")]);
  await Promise.resolve();
  actions.query("周杰伦");
  advance(450);
  assert.equal(requests.length, 2, "5 分钟内切回历史关键词直接复用缓存");
  assert.equal(state.results[0].title, "晴天");

  advance(300_000);
  actions.query("周杰伦 ");
  actions.query("周杰伦");
  advance(450);
  assert.equal(requests.length, 3, "超过 5 分钟 TTL 后重新请求");
  requests[2].reject("SEARCH_TEMPORARILY_RESTRICTED:12");
  await Promise.resolve();
  assert.equal(cooldown.remaining(), 12);

  actions.query("陈奕迅");
  assert.equal(state.loading, false, "风控期间不进入假加载也不安排防抖定时器");
  assert.equal(timers.size, 0);
  assert.match(state.error, /12 秒/);
  advance(450);
  assert.equal(requests.length, 3);

  advance(12_000);
  cooldown.restrict(5);
  actions.query("陶喆");
  assert.equal(state.loading, false);
  assert.match(state.error, /5 秒/);
  assert.equal(requests.length, 3);

  advance(5_000);
  actions.query("陶喆 ");
  actions.query("陶喆");
  advance(450);
  assert.equal(requests.length, 4);
  requests[3].resolve([track(3, "爱很简单")]);
  await Promise.resolve();
  assert.equal(cooldown.remaining(), 0);
  assert.equal(state.results[0].title, "爱很简单");
});

test("并发旧请求晚归成功不得清除其他请求刚触发的有效冷却期", async () => {
  const { actions, requests, advance, read } = setup();
  actions.query("早发请求");
  advance(450);
  actions.query("受限请求");
  advance(450);
  assert.equal(requests.length, 2);

  requests[1].reject("SEARCH_TEMPORARILY_RESTRICTED:30");
  await Promise.resolve();
  assert.match(read().error, /30 秒/);

  // 早发请求晚于受限响应返回成功，不能错误解除有效冷却期。
  requests[0].resolve([track(1, "旧结果")]);
  await Promise.resolve();

  actions.query("后续查询");
  advance(450);
  assert.equal(requests.length, 2, "冷却期内仍应拦截后续请求");
  assert.match(read().error, /30 秒/);
});

test("平台未给出等待时间的受限不进入倒计时，后续输入交由后端判断", async () => {
  const { actions, requests, advance, read } = setup();
  actions.query("受限词");
  advance(450);
  requests[0].reject("SEARCH_TEMPORARILY_RESTRICTED");
  await Promise.resolve();
  assert.equal(read().error, "B 站暂时限制了搜索，可稍后手动重试");
  actions.query("已缓存的词");
  advance(450);
  requests[1].resolve([track(1, "缓存结果")]);
  await Promise.resolve();
  assert.equal(read().error, "");
  assert.equal(read().results.length, 1);
});
