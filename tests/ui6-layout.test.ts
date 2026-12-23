import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { readFileSync } from "./helpers/module-syntax.ts";
import { TRACK_COLUMN_DEFAULTS, TRACK_COLUMN_LIMITS, TRACK_COLUMNS_KEY, parseTrackColumnWidths, resizeTrackColumn } from "../ui/features/tracks/track-column-state.ts";
import { effectiveImageMask } from "../ui/features/settings/dynamic-background.ts";

test("long lists skip offscreen row painting without containing focus rings or insertion lines", () => {
  const css=readFileSync(fileURLToPath(new URL("../ui/styles.css",import.meta.url)),"utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules=[...css.matchAll(/([^{}]+)\{([^{}]*\bcontent-visibility\s*:[^{}]*)\}/g)];
  assert.deepEqual(rules.map(([,selector])=>selector.trim()), [
    "#app :is(#home-ranking-list, #home-new-songs, #home-for-you, #search-results, #favorites-list, #playlist-tracks, #playlist-search-tracks, #recent-list, #collection-results) > .track-row:not(:focus-within, .is-drop-before, .is-drop-after)",
    ".queue-drawer-list > li:not(.queue-group)",
  ]);
  assert.match(css, /@supports \(overflow-clip-margin: 4px\)\s*\{\s*#app :is\(#home-ranking-list,/);
  assert.match(rules[0][2], /\bcontent-visibility:\s*auto;/);
  assert.match(rules[0][2], /\bcontain-intrinsic-size:\s*auto var\(--track-height\);/);
  assert.match(rules[0][2], /\boverflow-clip-margin:\s*4px;/);
});

test("image mode drops outlines and raises only the dark uniform mask for readability", () => {
  const css=readFileSync(fileURLToPath(new URL("../ui/styles.css",import.meta.url)),"utf8");
  assert.equal(css.includes("data-image-halo"),false);
  assert.equal(css.includes("compact-outline"),false);
  assert.equal(css.includes("imageForegroundHalos"),false);
  assert.equal(effectiveImageMask(0,"light"),0);
  assert.equal(effectiveImageMask(20,"dark"),.275);
  assert.equal(effectiveImageMask(40,"light"),.55);
  assert.equal(effectiveImageMask(40,"dark"),.65);
  assert.ok(Math.abs(effectiveImageMask(95,"dark")-.95)<1e-12);
});
test("divider drag changes only the adjacent fixed width and stops at both limits", () => {
  const properties=new Map<string,string>(),listeners=new Map<string,(event: unknown)=>void>();
  class Node {
    dataset: Record<string,string>={}; parentElement: Node | null=null;
    width=0; left=0; contains() {return true;}
    getAttribute(){return '80';}
    getBoundingClientRect(){return {width:this.width,left:this.left};}
    closest(){return this;}
  }
  const cells: Record<string,Node>={};
  for(const [name,width] of Object.entries({title:400,uploader:160,pages:72,play:80,duration:72,spacer:32})) {const cell=new Node();cell.width=width;cells[".column-"+name]=cell;}
  class Header extends Node {
    querySelector(name:string){return cells[name];}
    setPointerCapture(){} hasPointerCapture(){return true;} releasePointerCapture(){}
  }
  const header=new Header(),handle=new Node();handle.dataset.trackColumn="uploader";handle.parentElement=cells[".column-uploader"];
  const context=vm.createContext({Element:Node,HTMLElement:Node,shallowReactive:(x:unknown)=>x,TRACK_COLUMN_DEFAULTS,TRACK_COLUMN_LIMITS,TRACK_COLUMNS_KEY,parseTrackColumnWidths,resizeTrackColumn,
    document:{documentElement:{style:{setProperty:(k:string,v:string)=>properties.set(k,v)}}},localStorage:{getItem:()=>null,setItem(){}},
    window:{addEventListener:(k:string,f:(event:unknown)=>void)=>listeners.set(k,f),removeEventListener:(k:string)=>listeners.delete(k)},console});
  vm.runInContext(readFileSync(fileURLToPath(new URL("../ui/app/track-columns.ts",import.meta.url)),"utf8"),context);
  context.event={target:handle,currentTarget:header,button:0,isPrimary:true,pointerId:1,clientX:500,clientY:0,timeStamp:1000};
  vm.runInContext("initializeTrackColumns();trackColumnCallbacks.pointerdown(event)",context);
  assert.equal(properties.get("--track-title-width"),undefined);
  const move=listeners.get("pointermove");assert.ok(move);
  move({pointerId:1,clientX:480,clientY:0});
  assert.equal(properties.get("--track-uploader-width"),"180px");
  assert.equal(properties.get("--track-title-width"),undefined);
  move({pointerId:1,clientX:200,clientY:0});assert.equal(properties.get("--track-uploader-width"),"320px");
  for(const [name,value] of [["pages",72],["plays",80],["duration",72]])assert.equal(properties.get(`--track-${name}-width`),`${value}px`);
  move({pointerId:1,clientX:900,clientY:0});assert.equal(properties.get("--track-uploader-width"),"80px");
  listeners.get("pointerup")?.({pointerId:1});assert.equal(listeners.size,0);
});

test("floating geometry port owns and releases only its surface observer and scroll", () => {
  let observed: unknown, disconnected=0, renders=0, callback: (()=>void)|undefined, moved: (()=>void)|undefined, popper: unknown, wrapper: object|null=null;
  const listeners=new Map<string,()=>void>();
  const context=vm.createContext({
    ResizeObserver:class {constructor(cb:()=>void){callback=cb;}observe(node:unknown){observed=node;}disconnect(){disconnected++;}},
    MutationObserver:class {constructor(cb:()=>void){moved=cb;}observe(node:unknown){popper=node;}disconnect(){disconnected++;}},
    refreshPresentation(){renders++;}
  });
  vm.runInContext(readFileSync(fileURLToPath(new URL("../ui/features/settings/dynamic-background.ts",import.meta.url)),"utf8"),context);
  const surface={matches:()=>true,closest:()=>wrapper,addEventListener:(name:string,fn:()=>void)=>listeners.set(name,fn),removeEventListener:(name:string)=>listeners.delete(name)};
  context.node={parentElement:surface};
  const dispose=vm.runInContext("observeFloatingSurface(node)",context) as ()=>void;
  assert.equal(observed,surface); callback?.();listeners.get("scroll")?.();assert.equal(renders,2);
  dispose();assert.equal(disconnected,1);assert.equal(listeners.size,0);assert.equal(popper,undefined);

  wrapper={}; // Reka 菜单移动时只改外层元素，也要重新取样
  const disposeMenu=vm.runInContext("observeFloatingSurface(node)",context) as ()=>void;
  assert.equal(popper,wrapper); moved?.();assert.equal(renders,3);
  disposeMenu();assert.equal(disconnected,3);assert.equal(listeners.size,0);
});

test("抽屉透明贴边，主区同步裁剪，其他浮层保留独立表面",()=>{
  const css=readFileSync(fileURLToPath(new URL("../ui/styles.css",import.meta.url)),"utf8");
  const drawer=css.match(/#queue-drawer \{([^}]*)\}/g)?.find(rule=>rule.includes("position: fixed")) ?? "";
  assert.match(drawer,/top: var\(--titlebar-height\); bottom: var\(--player-height\); right: 0/);
  assert.match(drawer,/background: transparent; border: 0; border-radius: 0; border-left: 1px solid var\(--line\); box-shadow: none/);
  assert.match(drawer,/width: var\(--queue-drawer-width\)/);
  assert.match(drawer,/transition: transform var\(--queue-drawer-motion\)/);
  assert.match(css,/\.main-panel\.queue-drawer-sliding \{ clip-path: inset\(0\); transition: clip-path var\(--queue-drawer-motion\)/);
  assert.match(css,/\.main-panel\.queue-drawer-open \{ clip-path: inset\(0 var\(--queue-drawer-width\) 0 0\)/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\) \{ :is\(#queue-drawer, \.main-panel\.queue-drawer-sliding\) \{ transition: none/);
  assert.match(css,/:is\(\.settings-panel,\.ai-help-bubble\):has\(> \.floating-backdrop\) \{[^}]*isolation: isolate;[^}]*background: var\(--floating-surface\)/);
  assert.match(css,/\.settings-panel:has\(> \.floating-backdrop\) :is\(\.settings-header,\.modal-actions,\.library-modal-actions\) \{ background: transparent/);
  assert.match(css,/\.floating-backdrop > :is\(\.floating-image, \.dynamic-background\) \{[^}]*--floating-left[^}]*--floating-top[^}]*width: 100vw; height: 100vh/);
});

test("抽屉让位只由主区容器门槛和让位阶段控制",()=>{
  const css=readFileSync(fileURLToPath(new URL("../ui/styles.css",import.meta.url)),"utf8");
  assert.match(css,/\.main-panel \{ container: queue-main \/ inline-size; \}/);
  assert.match(css,/@container queue-main \(min-width: 904px\) \{\s*\.main-panel\.queue-drawer-reserved > \.view \{ width: calc\(100% - var\(--queue-drawer-width\)\); \}\s*\}/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\) \{\s*\.main-panel > \.view \{ transition-property: none; \}\s*\}/);
});

test("抽屉低档用同一份像素判定区域前景，互不改变原四区，高档不输出",async()=>{
  let project: (state: unknown)=>void=()=>{};
  let reads=0;
  const context=vm.createContext({
    window:{innerWidth:1200,innerHeight:800,Image:class {naturalWidth=1200;naturalHeight=800;async decode() {} }},
    document:{
      querySelector(selector:string) {
        return { getBoundingClientRect: () => selector==="#queue-drawer"
          ? {left:1200,top:34,right:1560,bottom:730,width:360}
          : {left:0,top:0,right:800,bottom:800} };
      },
      createElement() {return {width:0,height:0,getContext() {return {
        fillRect(){},drawImage(){},getImageData(_x:number,_y:number,width:number,height:number){
          reads++;const data=new Uint8ClampedArray(width*height*4);
          for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
            const i=(y*width+x)*4; data.fill(x<width*.7 ? 255 : 0,i,i+3); data[i+3]=255;
          }
          return {data,width,height};
        }
      };}};}
    },
    installImageForegroundPort(port: typeof project) {project=port;},refreshPresentation(){}
  });
  vm.runInContext(readFileSync(fileURLToPath(new URL("../ui/features/settings/dynamic-background.ts",import.meta.url)),"utf8"),context);
  const read=(open=false)=>JSON.parse(vm.runInContext("JSON.stringify(readImageForegroundPresentation("+open+").regions)",context));
  vm.runInContext("readImageForegroundPresentation()",context);
  const state={theme:"image",backgroundDim:0,background:{dataUrl:"synthetic"}};
  project(state);
  for(let i=0;i<4;i++) await Promise.resolve();
  const original=read();assert.deepEqual(original,{sidebar:"light",content:"light",bar:"light",titlebar:"light"});
  assert.deepEqual(read(true),{...original,queue:"dark"});assert.deepEqual(read(),original);
  project({...state,backgroundDim:60});
  assert.deepEqual(read(true),{});assert.equal(reads,1);
});

function hexRgb(value: string): [number, number, number] {
  const parsed = Number.parseInt(value.slice(1), 16);
  return [parsed >> 16 & 255, parsed >> 8 & 255, parsed & 255];
}
function channel(value: number): number {
  const n = value / 255;
  return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
}
function luminance(rgb: readonly number[]): number {
  return .2126 * channel(rgb[0]) + .7152 * channel(rgb[1]) + .0722 * channel(rgb[2]);
}
function contrast(first: readonly number[], second: readonly number[]): number {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
type Rgba = { rgb: [number, number, number]; a: number };
function mixSrgb(first: Rgba, second: Rgba, firstWeight: number): Rgba {
  const secondWeight = 1 - firstWeight, alpha = firstWeight * first.a + secondWeight * second.a;
  return { rgb: first.rgb.map((value, index) => (firstWeight * first.a * value + secondWeight * second.a * second.rgb[index]) / alpha) as [number, number, number], a: alpha };
}
function composite(first: Rgba, background: readonly number[]): number[] {
  return first.rgb.map((value, index) => value * first.a + background[index] * (1 - first.a));
}

test("image light scheme keeps floating surfaces light with high text contrast", () => {
  const css = readFileSync(fileURLToPath(new URL("../ui/styles.css", import.meta.url)), "utf8");
  assert.match(css, /:root\[data-theme="image"\]\[data-image-scheme="light"\][^}]+--immersive-base: #fafafa;/);
  assert.match(css, /:root\[data-theme="image"\]\[data-image-scheme="light"\][^}]+--floating-surface: rgba\(250,250,250,\.90\); --surface: var\(--floating-surface\)/);
  assert.ok(contrast([0, 0, 0], [250, 250, 250]) > 15);
  const overBlack = [250, 250, 250].map(value => Math.round(value * .9));
  assert.ok(contrast([0, 0, 0], overBlack) > 15);
  assert.match(css, /:root:is\(\[data-theme="image"\], \[data-theme="dynamic"\]\) \{\s*--floating-surface: rgba\(24, 24, 24, \.90\);/);
  assert.match(css, /:root\[data-theme="image"\]\[data-image-scheme="dark"\][^}]+--floating-surface: rgba\(24,24,24,\.90\); --surface: var\(--floating-surface\)/);
  assert.match(css, /#sync-exit-notice[\s\S]*?background: var\(--surface\)/);
  assert.match(css, /\.queue-clear-confirm \{[\s\S]*?background: var\(--surface\)/);
});

test("settings selects follow the actual image light scheme", () => {
  const css = readFileSync(new URL("../ui/styles/ds-components.css", import.meta.url), "utf8");
  assert.match(css, /:root\[data-theme="image"\]\[data-image-scheme="light"\] \.ds-select,[\s\S]*?\.ds-input[\s\S]*?\{[\s\S]*?color-scheme: light;/);
  assert.match(css, /:root\[data-theme="light"\] \.ds-select,[\s\S]*?color-scheme: light;/);
});

test("bare playlist fallback input, scrollbars, and immersive slider use theme tokens", () => {
  const css = readFileSync(fileURLToPath(new URL("../ui/styles.css", import.meta.url)), "utf8");
  const controls = readFileSync(new URL("../ui/styles/ds-components.css", import.meta.url), "utf8");
  const source = readFileSync(new URL("../ui/features/library/components/PlaylistSource.vue", import.meta.url), "utf8");
  assert.match(source, /id="playlist-source-fallback" class="ds-input ds-body is-readonly"[^>]*readonly/);
  assert.match(controls, /\.ds-input\.is-readonly \{ background: transparent; color: var\(--ds-text-2\); box-shadow: inset 0 0 0 1px var\(--ds-line\); \}/);
  assert.match(controls, /\.ds-input[^,]+:focus-within,[\s\S]*?box-shadow: inset 0 0 0 1px var\(--ds-ink\)/);
  for (const selector of [".tracklist", ".library-search-view", ".settings-content", ".search-history ul", "#queue-drawer-list", ".sidebar-playlists", ".lyrics-match"]) assert.ok(css.includes(selector), selector);
  assert.match(css, /scrollbar-color: var\(--line2\) transparent/);
  assert.match(css, /#immersive-progress-slider::-webkit-slider-thumb \{[\s\S]*?background: var\(--ds-thumb\);[\s\S]*?box-shadow: var\(--ds-shadow-thumb\);/);
});

test("list rows reclaim the action column for the title and reveal actions at its right edge", () => {
  const css=readFileSync(fileURLToPath(new URL("../ui/styles.css",import.meta.url)),"utf8");
  const tokens=readFileSync(fileURLToPath(new URL("../ui/styles/tokens.css",import.meta.url)),"utf8");
  const columns=readFileSync(fileURLToPath(new URL("../ui/features/tracks/components/TrackColumns.vue",import.meta.url)),"utf8");
  assert.match(tokens,/--track-columns: 24px 32px minmax\(240px, 1fr\) 160px 72px 80px 72px;/);
  assert.doesNotMatch(tokens,/--track-columns(?:-compact|-library)?: [^;]* 68px;/);
  assert.doesNotMatch(css,/0px 104px/);
  assert.doesNotMatch(css,/--list-actions-width/);
  assert.match(css,/--track-columns: 28px var\(--track-cover-size\) minmax\(200px, 1fr\) var\(--fit-duration\);/);
  assert.match(css,/--track-columns: 28px var\(--track-cover-size\) minmax\(200px, 1fr\) var\(--fit-plays\) var\(--fit-duration\);/);
  assert.match(css,/--track-columns: 28px var\(--track-cover-size\) minmax\(200px, 1fr\) var\(--fit-plays\) var\(--fit-pubdate\) var\(--fit-duration\);/);
  assert.match(css,/--fit-chrome: calc\(28px \+ var\(--track-cover-size\) \+ 3 \* var\(--track-column-gap\)\);/);
  assert.match(css,/--fit-pages: var\(--track-pages-width, 64px\);/);
  assert.match(css,/--track-columns: 28px var\(--track-cover-size\) minmax\(200px, 1fr\) var\(--fit-pages\) var\(--fit-duration\);/);
  assert.match(css,/--track-columns: 28px var\(--track-cover-size\) minmax\(200px, 1fr\) var\(--fit-pages\) var\(--fit-plays\) var\(--fit-pubdate\) var\(--fit-duration\);/);
  assert.doesNotMatch(columns,/column-spacer|column-uploader/);
  assert.match(columns,/class="column-pages" aria-hidden="true">分 P</);
  const action=[...css.matchAll(/& \.track-actions \{([^}]*)\}/g)].map(match=>match[1]).find(body=>body.includes("grid-column: 3"));
  assert.ok(action,"track actions must use the title track");
  assert.match(action!,/justify-self: end;/);
  assert.match(action!,/opacity: 0;/);
  assert.match(action!,/pointer-events: none;/);
  assert.match(action!,/visibility: hidden;/);
  const visible=css.match(/& \.track-row:is\(:hover, :focus-within\) \.track-actions \{[^}]*\}/)?.[0]??"";
  assert.match(visible,/opacity: 1;/);assert.match(visible,/pointer-events: auto;/);assert.match(visible,/visibility: visible;/);
  const mask=css.match(/& \.track-row:is\(:hover, :focus-within\) :is\(\.track-title-line, \.track-up-line\) \{[^}]*\}/)?.[0]??"";
  assert.match(mask,/-webkit-mask-image: linear-gradient\(to right, #000 calc\(100% - var\(--track-actions-width\) - 12px\), transparent calc\(100% - var\(--track-actions-width\)\)\)/);
  assert.match(mask,/mask-image: linear-gradient\(/);
  assert.doesNotMatch(mask,/aria-current/);
  assert.match(css,/\.tracklist \{[^}]*padding: 6px 8px 24px;/s);
  assert.match(css,/#view-home \.ranking-list \{[^}]*padding: 8px 2px 24px;/s);
  assert.match(css,/:root #app \.library-search-view \{[^}]*padding-bottom: 24px;/s);
  assert.match(css,/:root #app \.library-filter-bar \{[^}]*padding: 0 var\(--space-3\);/s);
});
test("dynamic inputs and floating surfaces stay translucent and readable", () => {
  const tokens = readFileSync(fileURLToPath(new URL("../ui/styles/tokens.css", import.meta.url)), "utf8");
  const css = readFileSync(fileURLToPath(new URL("../ui/styles.css", import.meta.url)), "utf8");
  const dynamic = tokens.match(/:root\[data-theme="dynamic"\] \{([^}]*)\}/)![1];
  assert.match(dynamic, /--input:\s*rgba\(255, 255, 255, \.08\)/);
  assert.doesNotMatch(dynamic, /#141d22/);
  assert.match(dynamic, /--search-bg:\s*var\(--input\)/);
  assert.match(css, /:root:is\(\[data-theme="image"\], \[data-theme="dynamic"\]\) \{\s*--floating-surface: rgba\(24, 24, 24, \.90\);/);
  assert.equal(css.includes("#16181c"), false);
  assert.match(css, /:root\[data-theme="dynamic"\] :is\(input, textarea\)::placeholder \{\s*color: var\(--text2\);\s*opacity: 1;/);
  assert.match(css, /--dynamic-glass: color-mix\(/);
  const background = hexRgb(dynamic.match(/--root: (#[0-9a-f]{6})/)![1]);
  const input: Rgba = { rgb: [255, 255, 255], a: .08 };
  const text = hexRgb(dynamic.match(/--text: (#[0-9a-f]{6})/)![1]);
  const text2 = hexRgb(dynamic.match(/--text2: (#[0-9a-f]{6})/)![1]);
  const surface = composite(input, background);
  assert.ok(contrast(text, surface) >= 7);
  assert.ok(contrast(text2, surface) >= 4.5);
  const shell = readFileSync(fileURLToPath(new URL("../ui/app/components/AppShell.vue", import.meta.url)), "utf8");
  assert.match(shell, /class="app-shell" :style="background\.palettes\[background\.front\]/);
  assert.match(css, /--dynamic-glass: color-mix\(in srgb, var\(--cover-color, var\(--root\)\) 10%, var\(--floating-surface\)\)/);
  const glassBase: Rgba = { rgb: [24, 24, 24], a: .90 };
  const brightestCover: Rgba = { rgb: [255, 255, 255], a: 1 };
  assert.ok(contrast(text, composite(mixSrgb(brightestCover, glassBase, .10), background)) >= 7);
});

test("悬浮播放栏优先保证歌曲信息宽度，主滚动区末项可完整滚动到渐隐与播放栏上方", () => {
  const css = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
  const bar = css.match(/:root #app \.player-bar \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(bar, /grid-template-columns: minmax\(170px, 1fr\) minmax\(200px, 1fr\) minmax\(max-content, 1fr\);/);
  assert.match(bar, /& #title \{ color: var\(--text\); font-size: var\(--fs-md\); font-weight: var\(--ds-weight-500\); line-height: 1\.28; \}/);
  assert.match(css, /:root #app #view-home \.home-ranking-panel \.ranking-list::after \{[\s\S]*?height: calc\(var\(--player-height\) \+ var\(--ds-space-2\)\);/);
  assert.match(css, /:root #app :is\(#view-home\[data-home-mode="popular"\], \.library-search-view, #home-ranking-list, #search-results, #collection-results\) \{\s*scroll-padding-bottom: calc\(var\(--player-height\) \+ var\(--ds-space-4\)\);\s*\}/);
});

test("mobile folders reuse the six-slot navigation, responsive grid and following track layout", () => {
  const css = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
  const mobile = css.slice(css.indexOf("@media (max-width: 760px)"));
  assert.match(mobile, /#sidebar\s*\{[^}]*grid-template-columns:\s*repeat\(6, minmax\(0, 1fr\)\)/);
  assert.match(mobile, /#sidebar #sidebar-bili-favorites\s*\{\s*display: none/);
  assert.match(css, /\.folder-grid\s*\{[^}]*minmax\(min\(100%, 16rem\), 1fr\)/);
  assert.match(mobile, /#home-following[^{}]*\.track-row\s*\{\s*--track-height: var\(--track-height-mobile\)/);
  assert.match(mobile, /\.track-up-line \.source-removed\s*\{\s*display: inline-flex/);
  assert.match(mobile, /@media \(pointer: coarse\)\s*\{[^{}]*#bili-favorites[^{}]*\{[^}]*min-height: var\(--ds-touch\)/);
});
