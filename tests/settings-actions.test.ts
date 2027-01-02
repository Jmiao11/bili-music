import assert from "node:assert/strict";
import { test } from "node:test";
import { createApplicationStore } from "../ui/store/app-state.ts";
import type { HomeAdapter } from "../ui/store/app-state.ts";
function fixture() {
  const storage = new Map<string, string>(), writes: [string, string | null][] = [], calls: { command: string; args: unknown }[] = [], reports: unknown[] = [];
  let reply: (command: string, args: unknown) => Promise<unknown> = async () => [];
  let expired: (() => void) | null = null, cancellations = 0;
  const adapter: HomeAdapter = { invoke: ((command: string, args: unknown) => { calls.push({ command, args }); return reply(command, args); }) as HomeAdapter["invoke"], setTimeout: () => 0, clearTimeout() {}, report: (...args) => reports.push(args), settings: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => { writes.push([key, value]); storage.set(key, value); }, removeItem: key => { writes.push([key, null]); storage.delete(key); }, cancelCacheNotice() { cancellations++; expired = null; }, scheduleCacheNotice(callback) { expired = callback; },
  } };
  const store = createApplicationStore(adapter, { freeze: true, onSubscriberError: error => reports.push(error) });
  return { store, actions: store.actions.settings, read: () => store.getState().settings, storage, writes, calls, reports, reply(next: typeof reply) { reply = next; }, expire() { expired?.(); }, cancellations: () => cancellations };
}
function gate() { let resolve!: (value: unknown) => void; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
const key = (name: string) => "bilibili-music." + name;

test("settings actions import without DOM retain immutable snapshots and isolate other domains", () => {
  assert.equal("document" in globalThis, false); assert.equal("window" in globalThis, false);
  const h = fixture(), before = h.store.getState(); h.actions.setTheme("invalid", false); h.actions.setAccent("blue", "dark"); h.actions.setSlider("blur", 120);
  assert.equal(h.read().theme, "dark"); assert.equal(h.read().glassBlur, 80); assert.equal(before.settings.theme, null); assert.equal(before.settings.accentColor, "pink");
  for (const domain of ["home", "search", "library", "pages"] as const) assert.equal(h.store.getState()[domain], before[domain]);
  assert.throws(() => (h.read().ai as { model: string }).model = "mutation", TypeError);
  assert.deepEqual(h.writes, [[key("accent-color"), "blue"], [key("glass-blur"), "80"]]);
});

test("settings actions preserve theme stages storage order and background copying", async () => {
  const h = fixture(), phases: string[] = []; h.store.subscribe(state => phases.push(String(state.settings.theme) + ":" + state.settings.glassBlur));
  h.storage.set(key("glass-blur"), "12"); h.storage.set(key("panel-alpha"), "50"); h.storage.set(key("background-dim"), "70"); h.actions.setTheme("image");
  assert.deepEqual(phases, ["image:40", "image:12", "image:12"]); assert.deepEqual(h.writes, [[key("theme"), "image"]]);
  const image = { path: "test.png", displayName: "背景", width: 2, height: 3, dataUrl: "data:image/png;base64,AA" }; h.reply(async () => image); await h.actions.chooseBackground(); const snapshot = h.read(); image.width = 9;
  assert.equal(snapshot.background?.width, 2); assert.deepEqual(h.writes.slice(-2), [[key("background-path"), "test.png"], [key("theme"), "image"]]); h.actions.resetBackground(); assert.equal(snapshot.background?.width, 2); assert.equal(h.read().background, null); assert.equal(h.writes.at(-1)?.[1], null);
});

test("settings cache actions preserve failure rollback cancellation and transient clear notice", async () => {
  const h = fixture(); h.reply(async command => command === "get_audio_cache_settings" ? { enabled: true, maxBytes: 1024 } : { bytes: 0, items: 0 }); await h.actions.restoreCache(); const previous = h.read();
  h.reply(async () => { throw Error("失败"); }); await h.actions.saveCache(false, 2048); assert.equal(h.read().audioCacheSettings, previous.audioCacheSettings); assert.match(h.read().view.cache.status!.text, /保存失败/); assert.equal(h.read().view.cache.disabled, false);
  h.reply(async () => ({ bytes: 1048576, items: 1 })); await h.actions.clearCache(); assert.equal(h.read().view.cache.status!.text, "缓存已清空"); h.expire(); assert.equal(h.read().view.cache.status!.text, ""); assert.equal(h.cancellations(), 3);
});

test("settings actions keep stream fallback command order and repeat explicit value restoration", async () => {
  const h = fixture(); h.reply(async (command, args) => command === "get_yt_dlp_availability" ? { available: false } : command === "get_stream_source" ? "auto" : (args as { source: string }).source); await h.actions.restoreSource();
  assert.deepEqual(h.calls.map(c => c.command), ["get_yt_dlp_availability", "get_stream_source", "set_stream_source"]); const previous = h.read(); await h.actions.changeSource("auto"); assert.equal(h.calls.length, 3); assert.equal(h.read().view.stream.value, "guest"); assert.equal(h.read().view.stream.valueVersion, previous.view.stream.valueVersion + 1);
});

test("the chosen stream source survives a restart, a missing yt-dlp and older data", async () => {
  let runtime = "guest", available = true;
  const h = fixture(), saved = key("stream-source");
  h.reply(async (command, args) => command === "get_yt_dlp_availability" ? { available } : command === "set_stream_source" ? runtime = (args as { source: string }).source : runtime);
  await h.actions.restoreSource(); assert.equal(runtime, "guest"); assert.equal(h.storage.has(saved), false);
  await h.actions.changeSource("auto"); assert.equal(h.storage.get(saved), "auto");
  runtime = "guest"; await h.actions.restoreSource(); assert.equal(runtime, "auto"); assert.equal(h.read().view.stream.value, "auto");
  available = false; await h.actions.restoreSource(); assert.equal(runtime, "guest"); assert.equal(h.read().view.stream.value, "guest"); assert.equal(h.storage.get(saved), "auto");
  available = true; await h.actions.restoreSource(); assert.equal(runtime, "auto");
  await h.actions.changeSource("guest"); assert.equal(h.storage.get(saved), "guest");
  h.reply(async command => { if (command === "set_stream_source") throw Error("失败"); return command === "get_yt_dlp_availability" ? { available } : runtime; });
  await h.actions.changeSource("auto"); assert.equal(h.storage.get(saved), "guest"); assert.equal(h.read().view.stream.value, "guest");
});

test("settings actions normalize collection preferences and preserve raw persistence values", () => {
  const h = fixture(); h.actions.restoreCollection("bad", "03"); assert.deepEqual(h.read().collection, { order: "random", limit: 0 }); h.actions.saveCollection("order", "sequential"); h.actions.saveCollection("limit", "3");
  assert.deepEqual(h.read().collection, { order: "sequential", limit: 3 }); assert.deepEqual(h.writes, [[key("shuffle-collection-order"), "sequential"], [key("shuffle-collection-limit"), "3"]]);
});

test("settings shortcut actions isolate conflicts retain bindings and recording snapshots", async () => {
  const h = fixture(); h.actions.beginRecording("next"); const recording = h.read(); h.actions.cancelRecording(); assert.equal(recording.recordingShortcutAction, "next"); assert.equal(h.read().recordingShortcutAction, null);
  h.reply(async () => { throw Error("冲突"); }); await h.actions.saveShortcut("next", "Ctrl+N"); assert.equal(h.read().shortcutBindings.next, null); assert.match(h.read().view.notice!.text, /冲突/);
  h.reply(async () => ({})); await h.actions.saveShortcut("next", "Ctrl+N"); assert.equal(h.read().shortcutBindings.next, "Ctrl+N");
});

test("快捷键连录按最新保存结果检查冲突，不覆盖前一项", async () => {
  const h = fixture(), pending = gate();
  h.reply(async () => pending.promise);
  const first = h.actions.saveShortcut("previous", "Ctrl+P");
  const second = h.actions.saveShortcut("next", "Ctrl+N");
  const conflict = h.actions.saveShortcut("playPause", "Ctrl+P");
  await Promise.resolve();
  assert.equal(h.calls.length, 1);
  pending.resolve(null);
  await Promise.all([first, second, conflict]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.read().shortcutBindings.previous, "Ctrl+P");
  assert.equal(h.read().shortcutBindings.next, "Ctrl+N");
  assert.equal(h.read().shortcutBindings.playPause, null);
  assert.match(h.read().view.notice!.text, /上一曲/);
});

test("settings AI save and connection tests serialize every snapshot without temporary secrets", async () => {
  const h = fixture(), secret = "state6-synthetic-api-key-private", second = "state6-replaced-api-key-private", serialized: string[] = [];
  const capture = () => { const json = JSON.stringify(h.store.getState()); serialized.push(json); assert.equal(json.includes(secret), false); assert.equal(json.includes(second), false); }; capture(); h.store.subscribe(capture);
  const input = { apiFormat: "openai-chat-completions", baseUrl: "loopback", model: "模型", apiKey: secret };
  // ai.rs:182-191,878-886: set_ai_config returns a view with a four-bullet suffix hint.
  // Deliberately taint connection messages/exceptions below to prove argument-secret redaction.
  h.reply(async command => command === "test_ai_connection" ? { ok: true, message: secret } : { hasKey: true, keyHint: "••••" + [...second].slice(-4).join("") }); let eventBusy: boolean | null = null;
  await h.actions.saveAi(input, () => ({ ...input }), () => { eventBusy = h.read().view.ai.saveDisabled; }); assert.equal(eventBusy, true); assert.equal(h.read().view.ai.clearKeyVersion, 1); assert.equal(h.read().ai.hasKey, true); assert.equal(h.read().view.ai.saveDisabled, false);
  assert.equal((h.calls.at(-1)!.args as { apiKey: string }).apiKey, secret);
  h.reply(async () => ({ ok: false, message: secret })); await h.actions.saveAi(input); await h.actions.testAi(input); assert.match(h.read().view.ai.text!, /已隐藏/); assert.equal(h.read().view.ai.clearKeyVersion, 1);
  h.reply(async () => { throw Error(secret); }); await h.actions.saveAi(input); await h.actions.testAi(input); assert.equal(h.read().ai.request, "idle"); assert.deepEqual(h.reports, []);
  h.reply(async () => ({ ok: true, message: "正常" })); await h.actions.testAi(input); assert.equal(h.read().view.ai.text, "AI 连接正常。"); assert.equal(serialized.length, 19); assert.deepEqual(h.reports, []);
});

for (const field of ["apiFormat", "baseUrl", "model", "apiKey"] as const) test("AI 验证期间修改 " + field + " 后不保存也不清空草稿", async () => {
  const h = fixture(), pending = gate(), secret = "state6-initial-private-key", later = "state6-later-private-key";
  const snapshots: string[] = []; h.store.subscribe(state => snapshots.push(JSON.stringify(state)));
  h.reply(async command => command === "test_ai_connection" ? pending.promise : { hasKey: true });
  const input = { apiFormat: "openai-chat-completions", baseUrl: "https://first.test", model: "old", apiKey: secret };
  const next = { apiFormat: "anthropic-messages", baseUrl: "https://second.test", model: "new", apiKey: later };
  const saving = h.actions.saveAi(input, () => ({ ...input, [field]: next[field] }));
  assert.equal(h.read().ai.request, "saving"); pending.resolve({ ok: true }); await saving;
  assert.deepEqual(h.calls.map(c => c.command), ["test_ai_connection"]);
  assert.equal(h.read().view.ai.clearKeyVersion, 0);
  assert.equal(h.read().view.ai.text, "验证期间内容有改动，没有保存，请重新保存");
  assert.equal(h.read().view.ai.saveDisabled, false);
  for (const json of snapshots) { assert.equal(json.includes(secret), false); assert.equal(json.includes(later), false); }
});

test("AI 保存验证期间更换域名，旧 Key 不能随最新表单保存", async () => {
  const h = fixture(), pending = gate();
  const saved = { apiFormat: "openai-chat-completions", baseUrl: "https://old.test/v1", model: "test", hasKey: true, keyHint: "••••1234" };
  h.reply(async command => command === "get_ai_config" ? saved : pending.promise);
  await h.actions.restoreAi();
  const input = { apiFormat: saved.apiFormat, baseUrl: saved.baseUrl, model: saved.model, apiKey: "" };
  const saving = h.actions.saveAi(input, () => ({ ...input, baseUrl: "https://old.test@new.test", apiKey: "  " }));
  pending.resolve({ ok: true });
  await saving;
  assert.deepEqual(h.calls.map(call => call.command), ["get_ai_config", "test_ai_connection"]);
  assert.match(h.read().view.ai.text!, /验证期间内容有改动，没有保存，请重新保存/);
  assert.match(h.read().view.ai.text!, /重新填写 API Key/);
  assert.equal(h.read().view.ai.saveDisabled, false);
});

test("settings page session actions retain navigation and panel versions without platform access", () => {
  const h = fixture(), initial = h.read(); h.actions.navigate("favorites"); h.actions.navigate("home"); h.actions.panel(true); h.actions.panel(false);
  assert.equal(initial.session.currentView, "home"); assert.equal(h.read().session.currentView, "home"); assert.equal(h.read().session.navigationVersion, 2); assert.equal(h.read().session.panelVersion, 2); assert.equal(h.read().session.panelOpen, false);
});


test("background dim accepts zero and restores legacy forty without rewriting it", () => {
  const h=fixture();
  for(const value of [0,20,40,70,95]){h.actions.setSlider("dim",value);assert.equal(h.read().backgroundDim,value);assert.equal(h.storage.get(key("background-dim")),String(value));}
  h.storage.set(key("background-dim"),"40");h.actions.setTheme("image",false);
  assert.equal(h.read().backgroundDim,40);assert.equal(h.storage.get(key("background-dim")),"40");
});

test("启动时迟到的图片不能撤销恢复默认", async () => {
  const h = fixture(), pending = gate();
  h.storage.set(key("background-path"), "old.png");
  h.reply(() => pending.promise);
  const restoring = h.actions.restoreBackground();
  h.actions.resetBackground();
  pending.resolve({ path: "old.png", displayName: "旧背景", width: 2, height: 3, dataUrl: "data:image/png;base64,AA" });
  await restoring;
  assert.equal(h.read().background, null);
});

test("恢复默认会丢弃还在选择器中的结果和提示", async () => {
  const h = fixture(), pending = gate();
  h.reply(() => pending.promise);
  const choosing = h.actions.chooseBackground();
  h.actions.resetBackground();
  pending.resolve({ path: "late.png", displayName: "迟到", width: 2, height: 3, dataUrl: "data:image/png;base64,AA" });
  await choosing;
  assert.equal(h.read().background, null);
  assert.equal(h.read().view.notice?.text, "");
  assert.equal(h.read().view.chooseDisabled, false);
  assert.equal(h.storage.has(key("background-path")), false);
});

test("清空缓存后不再显示之前查询到的用量", async () => {
  const h = fixture(), pending = gate();
  h.reply(() => pending.promise);
  const loading = h.actions.refreshCacheUsage();
  h.reply(async command => command === "clear_audio_cache" ? 1 : { bytes: 0, items: 0 });
  await h.actions.clearCache();
  const empty = h.read().view.cache.usageText;
  assert.match(empty!, /0 首/);
  pending.resolve({ bytes: 1048576, items: 1 });
  await loading;
  assert.equal(h.read().view.cache.usageText, empty);
});

test("存储配额耗尽仍可切换主题并说明未保存", () => {
  const h = fixture();
  h.storage.set = () => { throw new DOMException("空间已满", "QuotaExceededError"); };
  h.actions.setTheme("light");
  assert.equal(h.read().theme, "light");
  assert.match(h.read().view.notice?.text ?? "", /保存|空间/);
});
