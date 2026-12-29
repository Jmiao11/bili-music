import {feedReply} from "../helpers/home-feed.ts";
import { instrumentComponentRender } from "./render-counter.ts";
import { nextDomEventTurn } from "./event-turn.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { vueFeatureFlags } from "../../scripts/vue/features.ts";

// Track output: search.rs:32-44, ranking.rs:18-29; timestamp: library.rs:329.
const track = (i: number) => ({ bvid: "BV" + String(i).padStart(10, "0"), title: "曲目" + i, uploader: "作者", thumbnailUrl: "", durationSeconds: 60, addedAt: "1760000000000", playCount: 1, pubdate: 1 });
function deferred() {
  let resolve: (value: unknown) => void = () => {}, reject: (reason: unknown) => void = () => {};
  const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

type Reply = (command: string, args: Record<string, unknown>) => Promise<unknown>;
type Store = ReturnType<typeof import("../../ui/store/app-state.ts").createApplicationStore>;
type Snapshot = ReturnType<Store["getState"]>;
type Selection = { startPage?: CommandContract.VideoPage; pages?: CommandContract.VideoPage[] };
type RootRenderProbe = { depth: number; maxDepth: number; calls: number; before?: () => void; during?: () => void; after?: () => void };
type Modules = {
  presentation?: typeof import("../../ui/app/presentation-refresh.ts");
  stages?: typeof import("../../ui/app/shell-stages.ts");
  initializeDiscoveryHeader(): void;
  rootLists?: typeof import("../../ui/features/tracks/root-lists.ts");
  home: { getApplicationStore(): Store; getHomeSnapshot(): Snapshot["home"]; refreshAiKeyState(): Promise<void>; loadHomeRanking(options?: { forceRefresh?: boolean }): Promise<void>; loadRecommendationHome(): Promise<void>; loadRecommendations(options?: { forceRefresh?: boolean }): Promise<void> };
  search: { getSearchSnapshot(): Snapshot["search"]; readLastSearchKeyword(): string; runSearch(options?: { userKeyword?: string; recordHistory?: boolean }): Promise<void>; loadMoreSearchResults(): Promise<void>; fillSearchMetadata(index: number, version: number, metadata: Pick<CommandContract.AudioResponse, "title" | "uploader" | "thumbnailUrl" | "durationSeconds">): void; renderSearchResults(): void };
  core: { clearPlaybackQueue(): void; savePlaybackState(): void; savePlaybackStateOnUnload(): void; resumePendingPlayback(): Promise<void>; removeQueueEntry(index: number): void; removeQueueEntries(indexes: readonly number[]): void; queueVideoNext(video: CommandContract.TrackSnapshotInput): void; playNext(options?: {automatic: boolean}): boolean; advancePageWithinCurrentBv(options: {automatic: boolean}): boolean; playSearchResult(index:number):void; playPrevious():void; playQueueIndex(index:number):void; updateQueueUi(): void; playListItem(source: string, videos: readonly CommandContract.TrackSnapshotInput[], index: number): void; getQueueSnapshot(): Snapshot["playbackQueue"]; getSessionSnapshot(): Snapshot["playbackSession"]; restorePlaybackState(): Promise<void> }; notice: { showPlaybackNotice(message: string, options?: { persistent?: boolean; kind?: "error" | "info" }): void; clearPlaybackNotice(): void };
  pages: { bindTrackActivation(item: HTMLElement, button: HTMLButtonElement, video: CommandContract.TrackSnapshotInput, play: (selection?: Selection) => void): void };
  nodes: import("./application-nodes.ts").ApplicationNodes & { status: HTMLParagraphElement }; store: Store; appearance: { setNormalizationGain(gain: unknown): void };
};

async function fixture(options: { /** 按安卓系统启动，和宽度无关。 */ desktop?: boolean | "macos"; android?: boolean; /** 窗口宽度，不传就是桌面。 */ innerWidth?: number; coverCounters?: boolean; queueLifecycle?: boolean; queueCounters?: boolean; updateReply?: Promise<unknown>; trackColumns?: string; nativeWrites?: boolean; homeSpy?: boolean; saved?: string; searchState?: CommandContract.SavedSearchState; draft?: string; legacySortTabs?: boolean; playback?: boolean; lyrics?: boolean; settingsPrivacy?: boolean; displayCounters?: boolean; shortcutReply?: Promise<unknown>; normalizationFailure?: boolean; rootRenderProbe?: RootRenderProbe; initialSync?: CommandContract.SyncConfigView; epoch?: number } = {}) {
  const project = path.resolve(import.meta.dirname, "../.."), source = path.join(project, "ui");
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "ui"], { cwd: project, encoding: "utf8" }).split("\0").filter(Boolean);
  const renderCounts: Record<string, number> = { TrackList: 0, TrackRow: 0, PlaylistList: 0 };
  if (options.coverCounters) for (const name of ["PlaylistCard","StackedCover"]) renderCounts[name] = 0;
  if(options.displayCounters) for(const name of ["PlaybackBar","PlaybackNotice","ImmersivePlayer","LyricsDisplay","SettingsPanel"]) renderCounts[name]=0;
  if(options.queueLifecycle) renderCounts.mount = renderCounts.unmount = 0;
  if(options.queueCounters) for(const name of ["QueueDrawer","QueueDrawerRow"]) renderCounts[name]=0;
  const ipcListeners = new Map<string,(event:{payload?:unknown})=>void>(), emissions: {label:string;name:string;payload:unknown}[]=[];
  const cardRenders: string[] = [];
  const rowRenders: { list: string | null; bvid: string }[] = [];
  const regions: { operation: string; host: Element }[] = [], warnings: unknown[][] = [];
  const savedWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-tracks-dom-"));
  for (const file of tracked) {
    const target = path.join(root, file.slice(3)); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(project, file), target);
  }
  if (options.queueLifecycle) {
    const row = path.join(root, "features/playback/components/QueueDrawerRow.vue");
    const source = fs.readFileSync(row, "utf8");
    fs.writeFileSync(row, source.replace('<script setup lang="ts">', '<script setup lang="ts">\nimport { onMounted, onUnmounted } from "vue"; onMounted(() => globalThis.__rootRenderCounts.mount++); onUnmounted(() => globalThis.__rootRenderCounts.unmount++);'));
  }
  if(options.legacySortTabs) {
    const file=path.join(root,"features/search/components/SearchTabs.vue");
    const source=fs.readFileSync(file,"utf8");
    const start=source.indexOf('<div id="search-sort-modes"'),end=source.indexOf('</div>',start);
    if(start<0||end<0) throw Error("Missing real sort component fixture");
    const opening=source.indexOf('>',start)+1;
    const buttons=["all","title","description"].map(mode=>'<button class="music-tab" type="button" role="tab" data-sort-mode="'+mode+'" :aria-selected="sort === \''+mode+'\'" :class="{ \'is-active\':sort === \''+mode+'\' }" @click="callbacks.sort(\''+mode+'\')">'+mode+'</button>').join('');
    fs.writeFileSync(file,source.slice(0,opening)+buttons+source.slice(end));
  }
  for (const name of [".local-data", "cookies.txt", "tools"]) if (fs.existsSync(path.join(root, name))) throw Error("Runtime data in library fixture: " + name);
  const dom = new JSDOM(fs.readFileSync(path.join(source, "index.html"), "utf8"), { url: "http://127.0.0.1/" });
  const window = dom.window as typeof dom.window & { CompositionEvent: typeof CompositionEvent; InputEvent: typeof InputEvent; CustomEvent: typeof CustomEvent; MutationObserver: typeof MutationObserver };
  const widthChanges: (() => void)[] = [];
  if (options.desktop === "macos") Object.defineProperty(window.navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });
  if (options.android) Object.defineProperty(window.navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Linux; Android 14; wv) Chrome/113.0" });
  if (options.innerWidth) Object.defineProperty(window, "innerWidth", { configurable: true, value: options.innerWidth });
  if (options.playback) Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener: (_: string, change: () => void) => { widthChanges.push(change); }, removeEventListener() {} }) });
  if (options.trackColumns !== undefined) window.localStorage.setItem("bilibili-music.track-columns", options.trackColumns);
  if (options.saved) window.localStorage.setItem("bilibili-music.last-search", options.saved);
  const prepareRootInputs = () => {
  (window.document.querySelector("#search-keyword") as HTMLInputElement).value = options.draft ?? "";

  };
  const doc = window.document, frames = new Map<number, FrameRequestCallback>(), timers = new Map<number, { callback: () => void; delay: number; at: number }>();
  const platform: { operation: string; target?: EventTarget; detail?: unknown }[] = [], calls: { command: string; args: Record<string, unknown> }[] = [];
  const listeners: { target: EventTarget; type: string; callback: EventListenerOrEventListenerObject | null; options?: boolean | AddEventListenerOptions }[] = [];
  const descriptors = new Map<string, PropertyDescriptor | undefined>([["__VUE__", Object.getOwnPropertyDescriptor(globalThis, "__VUE__")]]);
  const mutations: MutationObserver[] = [];
  class NativeMutationObserver extends window.MutationObserver { constructor(callback: MutationCallback) { super(callback); mutations.push(this); } }
  let serial = 0, now = 0;
  const epoch = options.epoch ?? Date.now();
  Object.defineProperty(window,"Date",{value:class extends Date { static override now() { return epoch+now; } }});
  const played: unknown[][] = [];
  let queueUpdates = 0;
  const install = (name: string, value: unknown) => { descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
  if (options.rootRenderProbe) install("__rootRenderProbe", options.rootRenderProbe);
  // Only startup IPC responses; business commands require an explicit test reply.
  // library.rs:42; playlists.rs:12; disabled_pages.rs:106; ai.rs:75; shortcut_config.rs:31;
  // audio_cache.rs:60,67; commands/runtime.rs:7,13. No API keys or runtime files are read.
  const startup: Reply = async command => {
    if (command === "check_for_update") return options.updateReply ?? null;
    if (command === "get_sync_status" && options.initialSync) return options.initialSync;
    if (command === "get_search_state") return options.searchState ?? { version: 1, history: [], lastResult: null };
    if (["list_favorites", "list_playlists", "list_unavailable_tracks"].includes(command)) return [];
    if (["list_disabled_pages", "get_cached_video_pages"].includes(command)) return {};
    if (command === "get_ai_config") return new Promise(() => {});
    if (command === "get_shortcuts") return options.shortcutReply ?? { version: 1, bindings: { previous: null, playPause: null, next: null, volumeUp: null, volumeDown: null } };
    if (command === "get_audio_cache_settings") return { enabled: false, maxBytes: 1073741824 };
    if (command === "get_audio_cache_usage") return { bytes: 0, items: 0 };
    if (command === "get_yt_dlp_availability") return { available: true };
    if (command === "get_stream_source") return "auto";
    if (command === "get_account_status") return { status: "guest", profile: null, health: "idle", notice: null, activePlaybackSource: "guest", cookiesFileState: "missing", generation: 0, checkedAt: null };
    if (command === "set_taskbar_playback_state" || command === "set_system_bars") return null;
    throw Error("Unconfigured fixture IPC: " + command);
  };
  let reply = startup;
  const harness = { played, updated() { queueUpdates++; } };
  const nativeListen = window.EventTarget.prototype.addEventListener;
  window.EventTarget.prototype.addEventListener = function(type, callback, options) { listeners.push({ target: this, type, callback, options }); nativeListen.call(this, type, callback, options); };
  const nativeRemove = window.EventTarget.prototype.removeEventListener;
  if(options.queueCounters) window.EventTarget.prototype.removeEventListener = function(type, callback, capture) { platform.push({ operation: "removeEventListener", target: this, detail: {type, callback, capture} }); nativeRemove.call(this,type,callback,capture); };
  const nativeFocus = window.HTMLElement.prototype.focus;
  window.HTMLElement.prototype.focus = function(options?: FocusOptions) { platform.push({ operation: "focus", target: this, detail: options }); nativeFocus.call(this, options); };
  window.HTMLElement.prototype.scrollIntoView = function(options?: boolean | ScrollIntoViewOptions) { platform.push({ operation: "scrollIntoView", target: this, detail: options }); };
  for (const method of ["play", "pause", "load"] as const) Object.defineProperty(window.HTMLMediaElement.prototype, method, { configurable: true, value() { platform.push({ operation: method, target: this }); return method === "play" ? Promise.resolve() : undefined; } });
  window.requestAnimationFrame = callback => { const id = ++serial; frames.set(id, callback); platform.push({ operation: "requestAnimationFrame", detail: id }); return id; };
  window.cancelAnimationFrame = id => { frames.delete(id); platform.push({ operation: "cancelAnimationFrame", detail: id }); };
  window.setTimeout = ((callback: () => void, delay = 0) => { const id = ++serial; timers.set(id, { callback, delay, at: now + delay }); platform.push({ operation: "setTimeout", detail: { id, delay } }); return id; }) as typeof window.setTimeout;
  window.clearTimeout = id => { if (id !== undefined) timers.delete(id); };
  const observed = new Set<Element>();
  let intersection: (entries: { target: Element; isIntersecting: boolean }[]) => void = () => {};
  class Observer {
    constructor(callback: typeof intersection) { intersection = callback; platform.push({ operation: "observer" }); }
    observe(target: Element) { observed.add(target); platform.push({ operation: "observe", target }); }
    unobserve(target: Element) { observed.delete(target); platform.push({ operation: "unobserve", target }); }
    disconnect() { observed.clear(); platform.push({ operation: "disconnect" }); }
  }
  Object.defineProperty(window, "IntersectionObserver", { value: Observer, configurable: true });
  Object.defineProperty(window, "__TAURI__", { value: { core: { invoke(command: string, args: Record<string, unknown> = {}) { calls.push({ command, args }); const value=reply(command,args); return ["get_music_ranking","get_saved_recommendations","get_recommendations"].includes(command)?value.then(result=>feedReply(command,args,result,epoch+now)):value; } }, event: { async listen(name: string, callback: (event:{payload?:unknown})=>void) {
    if (options.settingsPrivacy || options.android) ipcListeners.set(name,callback);
    platform.push({ operation: "tauri.listen", detail: name });
    return () => {
      if (ipcListeners.get(name) === callback) ipcListeners.delete(name);
      platform.push({ operation: "tauri.unlisten", detail: name });
    };
  }, ...(options.settingsPrivacy ? {async emitTo(label:string,name:string,payload:unknown){emissions.push({label,name,payload});}} : {}) } } });
  for (const [name, value] of Object.entries({ __playlistCardRenders: cardRenders, __rootRowRenders: rowRenders, __rootRenderCounts: renderCounts, __rootFixtureBeforeMain: prepareRootInputs, __tracksHarness: harness, __tracksVueRecords: regions, window, document: doc, localStorage: window.localStorage, sessionStorage: window.sessionStorage, navigator: window.navigator, DocumentFragment: window.document.createDocumentFragment().constructor, HTMLElement: window.HTMLElement, Element: window.Element, SVGElement: window.SVGElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, IntersectionObserver: Observer, ResizeObserver: Observer, MutationObserver: NativeMutationObserver, getComputedStyle: window.getComputedStyle.bind(window), requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame, performance: { now: () => now } })) install(name, value);
  if (options.playback) install("HTMLMediaElement", window.HTMLMediaElement);
  if (options.android) install("KeyboardEvent", window.KeyboardEvent);
  const microtasks = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  const fire = async (target: EventTarget, type: string, fields: MouseEventInit & KeyboardEventInit & InputEventInit & CompositionEventInit = {}) => {
    if (["click", "dblclick"].includes(type)) await nextDomEventTurn();
    const options = { bubbles: true, cancelable: true, ...fields };
    const event = type.startsWith("composition") ? new window.CompositionEvent(type, options) : type === "input" ? new window.InputEvent(type, options) : type.startsWith("key") ? new window.KeyboardEvent(type, options) : ["click", "dblclick"].includes(type) ? new window.MouseEvent(type, options) : new window.Event(type, options);
    target.dispatchEvent(event); await microtasks(); return event;
  };
  const raf = (time = 0) => { const pending = [...frames]; frames.clear(); for (const [, callback] of pending) callback(time); };
  const dispose = () => {
    console.warn = savedWarn;
    for (const listener of listeners) listener.target.removeEventListener(listener.type, listener.callback, listener.options);
    for (const observer of mutations) observer.disconnect();
    listeners.length = 0; frames.clear(); timers.clear(); observed.clear(); window.close();
    for (const [name, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); }
    if (path.dirname(root) !== os.tmpdir() || !path.basename(root).startsWith("bili-tracks-dom-")) throw Error("Unsafe library fixture cleanup");
    fs.rmSync(root, { recursive: true, force: true });
  };
  try {
    fs.writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
    fs.copyFileSync(path.join(project,"tests/dom/application-nodes.ts"),path.join(root,"application-nodes.fixture.ts"));
    fs.writeFileSync(path.join(root, "fixture-entry.ts"), 'import "./app/root-mount.ts";' + (options.homeSpy ? 'import { initializeRootLists } from "./features/tracks/track-list-ui.ts"; initializeRootLists();' : 'import "./app/main.ts";') + 'export { initializeDiscoveryHeader } from "./app/header-discovery.ts"; export * as home from "./features/home/home.ts"; export * as search from "./features/search/search.ts"; export * as core from "./features/playback/playback-core.ts"; export * as pages from "./features/pages/video-pages.ts"; import { readApplicationNodes } from "./application-nodes.fixture.ts"; export const nodes = { ...readApplicationNodes(document), status: document.querySelector("#status") }; import { getApplicationStore } from "./features/home/home.ts"; export const store = getApplicationStore();' + 'export * as appearance from "./features/settings/appearance.ts"; export * as notice from "./features/playback/playback-notice.ts";' + (options.playback ? 'import { startAppearance } from "./features/settings/appearance.ts"; startAppearance(); import { initializeVideo } from "./features/video/video-controller.ts"; initializeVideo(); import { initializeDanmaku } from "./features/danmaku/danmaku-controller.ts"; initializeDanmaku(); import { initializeStage } from "./features/immersive/stage-controller.ts"; initializeStage();' : '') + (options.nativeWrites ? 'import {initializeDynamicBackground} from "./features/settings/dynamic-background.ts";initializeDynamicBackground();' : '') + (options.lyrics ? 'import { initializeLyrics } from "./features/immersive/lyrics.ts"; initializeLyrics();' : '') + (options.desktop ? 'import { initializeDesktopShell } from "./app/desktop-shell.ts"; initializeDesktopShell();' : '') + (options.android ? 'import { initializeAndroid } from "./app/android.ts"; initializeAndroid();' : '') + (options.settingsPrivacy ? 'import {startMiniPlayerHost} from "./mini/mini-player-host.ts"; startMiniPlayerHost(); import {initializeMainWindowReady} from "./app/main-window-ready.ts"; initializeMainWindowReady();' : ''));
    if (options.rootRenderProbe) fs.appendFileSync(path.join(root, "fixture-entry.ts"), 'export * as presentation from "./app/presentation-refresh.ts"; export * as stages from "./app/shell-stages.ts"; export * as rootLists from "./features/tracks/root-lists.ts";');
    await build({ configFile: false, root, logLevel: "silent", plugins: [vue(), { name: "region-call-recorder", transform(code, id) {
      const file = id.replaceAll("\\", "/");
      if (options.rootRenderProbe && file.endsWith("/app/root-mount.ts")) {
        const imported = 'import { h, render } from "vue";';
        if (!code.includes(imported) || !code.includes("render(h(App, {")) throw Error("Root render probe no longer matches the real entry");
        return code.replace(imported, 'import { h, render as vueRender } from "vue"; function render(...args) { const probe=globalThis.__rootRenderProbe; probe.depth++; probe.calls++; probe.maxDepth=Math.max(probe.maxDepth,probe.depth); try { probe.before?.(); vueRender(...args); probe.after?.(); } finally { probe.depth--; } }')
          .replace("render(h(App, {", "render(h(App, { onVnodeUpdated: () => globalThis.__rootRenderProbe.during?.(),");
      }
      if(options.normalizationFailure && file.endsWith("/features/settings/appearance.ts")) return code.replace(/function applyLoudnessNormalization[^{]+\{/, match => match + ' if(enabled === true) throw Error("normalization test failure");');
      if (options.coverCounters) {
        const cover = /\/components\/(PlaylistCard|StackedCover)\.vue/.exec(file);
        if (cover) return instrumentComponentRender(code, cover[1]);
      }
      const component = /\/components\/(TrackList|TrackRow|PlaylistList|PlaybackBar|PlaybackNotice|ImmersivePlayer|LyricsDisplay|SettingsPanel|QueueDrawer|QueueDrawerRow)\.vue/.exec(file)?.[1];
      if (component && (options.displayCounters && !component.startsWith("QueueDrawer") || options.queueCounters && component.startsWith("QueueDrawer") || ["TrackList","TrackRow","PlaylistList"].includes(component))) return instrumentComponentRender(code, component);
      if (file.includes("/features/tracks/components/ListHost.vue") && /h\((?:TrackList|PlaylistList),/.test(code)) {
        const hooks = "function rootListHooks(id) { const host = () => document.getElementById(String(id)); return { onVnodeMounted: () => globalThis.__tracksVueRecords.push({operation: 'create', host: host()}), onVnodeUpdated: () => globalThis.__tracksVueRecords.push({operation: 'update', host: host()}), onVnodeBeforeUnmount: () => globalThis.__tracksVueRecords.push({operation: 'unmount', host: host()}) }; }\n";
        return hooks + code.replace(/h\(TrackList,\s*\{/g, "h(TrackList, { ...rootListHooks(attrs.id),").replace(/h\(PlaylistList,\s*\{/g, "h(PlaylistList, { ...rootListHooks(attrs.id),");
      }
      if (file.endsWith("/app/root-mount.ts")) return code.replace("mountApplication();", "mountApplication(); globalThis.__rootFixtureBeforeMain();");
      if (options.homeSpy && file.endsWith("/features/playback/playback-core.ts")) {
        return code.replace(/function playListItem\([^]*?\) \{/, match => match + " globalThis.__tracksHarness.played.push([...arguments]); return;")
          .replace("function updateQueueUi() {", "function updateQueueUi() { globalThis.__tracksHarness.updated();");
      }
      if (options.homeSpy && file.endsWith("/features/pages/video-pages.ts")) {
        // Preserve the old home fixture's playback spy and absent observer collaborator.
        return code.replace(/function queueCachedVideoPagesLookup[^]*?\)(?:: void)? \{/, match => match + " return;")
          .replace(/function (?:bindTrackActivation|createTrackActivationSession)[^]*?\) \{/, match => match + " item.activate = (_index, selection) => onPlay(selection);");
      }
    } }], define: vueFeatureFlags, resolve: { alias: { viewerjs: path.join(project, "node_modules/viewerjs/dist/viewer.esm.js"), "reka-ui": path.join(project, "node_modules/reka-ui/dist/index.js"), vue: path.join(project, "node_modules/vue/dist/vue.runtime.esm-bundler.js") } }, build: { outDir: path.join(root, "compiled"), minify: false, lib: { entry: path.join(root, "fixture-entry.ts"), formats: ["es"], fileName: "fixture" } } });
    const modules = await import(pathToFileURL(path.join(root, "compiled/fixture.js")).href) as Modules;
    await microtasks(); const searchStateReads = calls.filter(call => call.command === "get_search_state").length;
    calls.length = 0; platform.length = 0;
    return { ...modules, searchStateReads, clock:()=>epoch+now, renderCounts, rowRenders, cardRenders, ipcListeners, emissions, window, doc, calls, listeners, platform, regions, warnings, fire, raf, microtasks, dispose, timers, observed, played, queueUpdates: () => queueUpdates, reply(next: Reply) { reply = next; },
      /** 转屏：换宽度并通知版式。 */
      resize(innerWidth: number) { Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth }); for (const change of widthChanges) change(); },
      visible(target: Element) { intersection([{ target, isIntersecting: true }]); },
      async advance(milliseconds: number) {
        const end = now + milliseconds;
        for (;;) {
          const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          now = due[1].at; timers.delete(due[0]); due[1].callback(); await microtasks();
        }
        now = end; await microtasks();
      },
    };
  } catch (error) { dispose(); throw error; }
}

// ranking.rs:15-27; search.rs:32-44; commands/media.rs:13-20; favorites.rs:10-14.
const videoMeta = { videos: 2, pages: [{ page: 1, cid: 11, part: "一", duration: 60 }, { page: 2, cid: 22, part: "二", duration: 90 }] };
type Harness = Awaited<ReturnType<typeof fixture>>;
type Source = "ranking" | "recommendation" | "search";
function responses(items = [track(1)]) {
  return async (command: string) => {
    if (["get_music_ranking", "get_saved_recommendations", "get_recommendations", "search_videos"].includes(command)) return items;
    if (["list_disabled_pages", "get_cached_video_pages"].includes(command)) return {};
    if (command === "get_video_meta") return videoMeta;
    if (command === "get_video_pages") return videoMeta.pages.map(page => ({ ...page, durationSeconds: page.duration }));
    if (command === "prepare_audio") return { audioUrl: "http://127.0.0.1/audio/fixture", title: items[0]?.title, uploader: "作者", thumbnailUrl: "", durationSeconds: 60 };
    if (command === "get_account_status") return { status: "guest", profile: null, health: "idle", notice: null, activePlaybackSource: "guest", cookiesFileState: "missing", generation: 0, checkedAt: null };
    if (command === "toggle_favorite") return { favorited: true, items };
    return null;
  };
}
async function seed(h: Harness, source: Source, items = [track(1)]) {
  h.reply(command => command === "get_ai_config" ? Promise.resolve({ hasKey: source === "recommendation" }) : responses(items)(command));
  if (source === "search") { h.nodes.searchKeyword.value = "测试"; await h.search.runSearch(); }
  else await h.home.refreshAiKeyState();
  if (source !== "search") h.store.actions.openHomeSection(source === "ranking" ? "ranking" : "ai");
  return source === "search" ? h.nodes.searchResults : h.doc.querySelector<HTMLUListElement>("#home-ranking-list")!;
}

export { fixture, deferred, track, responses, seed, videoMeta };
export type { RootRenderProbe };
