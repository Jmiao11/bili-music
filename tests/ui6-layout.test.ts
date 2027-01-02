import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { readFileSync } from "./helpers/module-syntax.ts";
import { TRACK_COLUMN_DEFAULTS, TRACK_COLUMN_LIMITS, TRACK_COLUMNS_KEY, parseTrackColumnWidths, resizeTrackColumn } from "../ui/features/tracks/track-column-state.ts";
import { effectiveImageMask } from "../ui/features/settings/dynamic-background.ts";
import { spotlightActions } from "../ui/features/home/discover-content.ts";
import { touchMedia, touchSelector } from "../ui/platform/touch-styles.ts";

test("long lists skip offscreen row painting without containing focus rings or insertion lines", () => {
  const strip=(file:string)=>readFileSync(fileURLToPath(new URL(file,import.meta.url)),"utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rulesIn=(css:string)=>[...css.matchAll(/([^{}]+)\{([^{}]*\bcontent-visibility\s*:[^{}]*)\}/g)];
  const tracks=strip("../ui/styles/tracks.css"), [row]=rulesIn(tracks);
  assert.deepEqual(rulesIn(tracks).map(([,selector])=>selector.trim()), ["#app .tracklist > .track-row:not(:focus-within, :hover, .is-dragging, .is-drop-before, .is-drop-after, [data-group])"]);
  assert.deepEqual(rulesIn(strip("../ui/styles/queue.css")).map(([,selector])=>selector.trim()), [".queue-drawer-list > li:not(.queue-group)"]);
  assert.match(tracks, /@supports \(overflow-clip-margin: 4px\)\s*\{\s*#app \.tracklist > \.track-row/);
  assert.match(row[2], /\bcontent-visibility:\s*auto;/);
  assert.match(row[2], /\bcontain-intrinsic-size:\s*auto var\(--ds-row-mobile\);/);
  assert.match(row[2], /\boverflow-clip-margin:\s*4px;/);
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
  for(const [name,value] of [["pages",64],["plays",72],["duration",56]])assert.equal(properties.get(`--track-${name}-width`),`${value}px`);
  move({pointerId:1,clientX:900,clientY:0});assert.equal(properties.get("--track-uploader-width"),"80px");
  listeners.get("pointerup")?.({pointerId:1});assert.equal(listeners.size,0);
});

test("抽屉停靠在右侧，主区同步裁剪，浮层用不透明底色和同一套阴影",()=>{
  const css=readFileSync(fileURLToPath(new URL("../ui/styles/queue.css",import.meta.url)),"utf8");
  const drawer=css.match(/#queue-drawer \{([^}]*)\}/g)?.[0] ?? "";
  assert.match(drawer,/top: var\(--titlebar-height\); right: var\(--queue-drawer-gap\); bottom: calc\(var\(--player-height\) \+ var\(--ds-space-1\)\);/);
  assert.match(drawer,/border-radius: var\(--ds-radius-xl\); background: var\(--ds-quiet\);/);
  assert.doesNotMatch(drawer,/box-shadow|border:/);
  assert.match(drawer,/width: var\(--queue-drawer-width\)/);
  assert.match(drawer,/transition: transform var\(--queue-drawer-motion\)/);
  assert.match(css,/\.main-panel\.queue-drawer-sliding \{ clip-path: inset\(0\); transition: clip-path var\(--queue-drawer-motion\)/);
  assert.match(css,/\.main-panel\.queue-drawer-open \{ clip-path: inset\(0 calc\(var\(--queue-drawer-width\) \+ var\(--queue-drawer-gap\)\) 0 0\)/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\) \{\s*#queue-drawer, \.main-panel\.queue-drawer-sliding, \.queue-expand \{ transition: none/);
  for (const selector of ["#sync-exit-notice", "\\.queue-clear-confirm"]) {
    assert.match(css+readFileSync(fileURLToPath(new URL("../ui/styles.css",import.meta.url)),"utf8"),new RegExp(selector+" \\{[^}]*background: var\\(--ds-floating-base\\);[^}]*box-shadow: var\\(--ds-shadow-(?:float|pop)\\)"),selector);
  }
});

test("抽屉让位只由窗口宽度和让位阶段控制",()=>{
  const css=readFileSync(fileURLToPath(new URL("../ui/styles/queue.css",import.meta.url)),"utf8");
  assert.match(css,/\.main-panel \{ container: queue-main \/ inline-size; \}/);
  assert.match(css,/@media \(min-width: 981px\) \{\s*\.main-panel\.queue-drawer-reserved > \.view \{ width: calc\(100% - var\(--queue-drawer-width\) - var\(--queue-drawer-gap\)\); \}\s*\}/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\) \{[^@]*\.main-panel > \.view \{ transition-property: none; \}\s*\}/);
});

test("抽屉低档用同一份像素判定区域前景，互不改变原四区，高档不输出",async()=>{
  let project: (state: unknown)=>void=()=>{};
  let reads=0;
  const context=vm.createContext({
    isTouch:()=>false,
    window:{innerWidth:1200,innerHeight:800,Image:class {naturalWidth=1200;naturalHeight=800;async decode() {} }},
    document:{
      documentElement:{dataset:{},style:{setProperty(){}}},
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

test("settings selects follow the actual image light scheme", () => {
  const css = readFileSync(new URL("../ui/styles/ds-components.css", import.meta.url), "utf8");
  assert.match(css, /:root\[data-theme="image"\]\[data-image-scheme="light"\] \.ds-select,[\s\S]*?\.ds-input[\s\S]*?\{[\s\S]*?color-scheme: light;/);
  assert.match(css, /:root\[data-theme="light"\] \.ds-select,[\s\S]*?color-scheme: light;/);
});

test("bare playlist fallback input, scrollbars, and immersive slider use design tokens", () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
  const controls = read("../ui/styles/ds-components.css");
  assert.match(read("../ui/features/library/components/PlaylistSource.vue"), /id="playlist-source-fallback" class="ds-input ds-body is-readonly"[^>]*readonly/);
  assert.match(controls, /\.ds-input\.is-readonly \{ background: transparent; color: var\(--ds-text-2\); box-shadow: inset 0 0 0 1px var\(--ds-line\); \}/);
  assert.match(controls, /\.ds-input[^,]+:focus-within,[\s\S]*?box-shadow: inset 0 0 0 1px var\(--ds-ink\)/);
  // Chromium 里设了标准属性会盖掉 ::-webkit-scrollbar，两套只能二选一
  assert.match(controls, /@supports selector\(::-webkit-scrollbar\) \{[\s\S]*?::-webkit-scrollbar-thumb \{[^}]*var\(--ds-scroll\)/);
  assert.match(controls, /@supports not selector\(::-webkit-scrollbar\) \{\s*\* \{ scrollbar-width: thin; scrollbar-color: var\(--ds-scroll\) transparent; \}/);
  assert.doesNotMatch(read("../ui/styles.css"), /scrollbar-color/);
  assert.match(read("../ui/features/immersive/components/ImmersivePlayer.vue"), /id="immersive-progress-slider"[^>]*class="ds-range ds-range--line"/);
});

test("list rows overlay hover actions on the title and never on another column", () => {
  const css=readFileSync(fileURLToPath(new URL("../ui/styles/tracks.css",import.meta.url)),"utf8");
  const columns=readFileSync(fileURLToPath(new URL("../ui/features/tracks/components/TrackColumns.vue",import.meta.url)),"utf8");
  assert.match(css,/28px calc\(var\(--ds-cover-w\) \+ var\(--ds-space-3\)\) minmax\(0, 1fr\) 36px/);
  assert.match(columns,/name: "分 P", key: "pages", class: "column-pages"/);
  const action=css.match(/\n    \.track-row \.track-action \{([^}]*)\}/)?.[1]??"";
  assert.match(action,/grid-column: 3;/);
  assert.match(action,/justify-self: end;/);
  assert.match(action,/opacity: 0;/);
  assert.match(css,/\.track-row:is\(:hover, :focus-within\) \.track-action \{ opacity: 1; \}/);
  assert.match(css,/\.track-row:is\(:hover, :focus-within\) \.track-title-cell \{ padding-inline-end: calc\(2 \* var\(--ds-control-sm\) \+ var\(--ds-space-1\)\); \}/);
});
test("今日精选按文字区收起加入和喜欢，播放与更多始终完整可见", () => {
  for (const [width, play, icon, gap, margin, expected] of [
    [91, 44, 44, 0, 0, 2], [107, 44, 44, 0, 0, 2], [122, 44, 44, 0, 0, 2],
    [132, 44, 44, 0, 0, 3], [176, 80, 44, 2, 4, 3],
    [124, 80, 34, 2, 4, 2], [198, 80, 34, 2, 4, 4], [198, 90, 34, 2, 4, 3],
  ]) {
    const count = spotlightActions(width, play, icon, gap, margin);
    assert.equal(count, expected);
    let right = play + margin;
    for (const shown of [count >= 3, count === 4, true]) if (shown) {
      right += gap + icon;
      assert.ok(right <= width);
    }
  }
});

test("今日精选的歌手和时长随字号保留一行，换行的标签仍隐藏", () => {
  const home = readFileSync(new URL("../ui/styles/home.css", import.meta.url), "utf8");
  const facts = home.match(/\.home-spotlight-facts \{([^}]+)\}/)?.[1] ?? "";
  assert.match(facts, /height: 1lh;/);
  assert.match(facts, /flex-wrap: wrap;/);
  assert.match(facts, /overflow: hidden;/);
});

test("队列分段标题保留虚拟列表的半行高度，避免二次放大行高", () => {
  const queue = readFileSync(new URL("../ui/styles/queue.css", import.meta.url), "utf8");
  const section = queue.match(/\.queue-section \{([^}]+)\}/)?.[1] ?? "";
  assert.match(section, /height: var\(--queue-half\);/);
  assert.match(section, /line-height: calc\(var\(--queue-half\) \/ var\(--text-scale, 1\)\);/);
});

test("底部菜单和下拉列表只在允许动效且未退场时过渡回原位", () => {
  const css = readFileSync(new URL("../ui/styles/mobile.css", import.meta.url), "utf8");
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{[^@]*\[data-reka-popper-content-wrapper\]:not\(\.is-leaving\) > :is\(\.ds-menu:not\(\.is-anchored\), \.ds-listbox\) \{[^}]*transition: transform var\(--ds-spring-smooth-t\) var\(--ds-spring-smooth\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^@]*:is\(\.ds-menu:not\(\.is-anchored\), \.ds-listbox\) \{ transition: none !important;/);
});

test("手机即时搜索的长历史词不能撑宽结果列", () => {
  const mobile = readFileSync(new URL("../ui/styles/mobile.css", import.meta.url), "utf8");
  assert.match(mobile, /#app #header-search-panel \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
});

test("触屏搜索页的热门榜按自己的宽度换列，平板竖屏和分屏不固定三列", () => {
  const touch = readFileSync(new URL("../ui/styles/touch.css", import.meta.url), "utf8");
  assert.match(touch, /#app \.view :is\([^)]*\.search-idle\) \{ container: page \/ inline-size; \}/);
});

test("即时搜索的历史按钮和横屏平板歌单行能随文字长高", () => {
  const search = readFileSync(new URL("../ui/styles/search.css", import.meta.url), "utf8");
  const tablet = readFileSync(new URL("../ui/styles/tablet.css", import.meta.url), "utf8");
  assert.match(search, /\.header-preview-chips button \{[^}]*min-height: 24px;/);
  assert.match(search, /@media \(pointer: coarse\) \{[^}]*\.header-preview-chips button[^}]*min-height: var\(--ds-touch\);/);
  assert.match(tablet, /#sidebar \.sidebar-playlist \{[^}]*height: auto;[^}]*min-height: calc\(var\(--ds-touch\) \+ var\(--ds-space-1\)\);/);
});

test("桌面设置按队列让位后的可用宽度收起主题和表单列", () => {
  const css = readFileSync(new URL("../ui/styles/settings.css", import.meta.url), "utf8");
  assert.match(css, /\.settings-view \{[^}]*container: page \/ inline-size;/);
  const narrow = css.split("@container page (width <= 640px)")[1]?.split("@media")[0] ?? "";
  assert.match(narrow, /\.theme-cards \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(narrow, /\.ds-settings-fields \{ grid-template-columns: minmax\(0, 1fr\);/);
});

test("横屏平板的进度条和设置行各占一行完整点击区", () => {
  const css = readFileSync(new URL("../ui/styles/tablet.css", import.meta.url), "utf8");
  assert.match(css, /#immersive-progress-slider \{ height: var\(--ds-touch\); margin-block: 0;/);
  assert.match(css, /\.immersive-timeline \.immersive-time-row \{ margin-top: 0;/);
});

test("平板大画面在顶栏以下、底部安全区以上排完，剩余空间留给画面", () => {
  const css = readFileSync(new URL("../ui/styles/tablet.css", import.meta.url), "utf8");
  assert.match(css, /\[data-base="large"\] \{[^@]*\.immersive-stage \{ inset: calc\(var\(--safe-top\) \+ 60px\) auto calc\(var\(--safe-bottom\)[^}]*grid-template-rows: minmax\(0, 1fr\) auto auto;/);
});

test("手机校准面板打开时歌词栏盖过紧凑封面", () => {
  const css = readFileSync(new URL("../ui/styles/touch.css", import.meta.url), "utf8");
  assert.match(css, /\.lyrics-pane:has\(\.lyrics-calibration-tray\.is-open\) \{ z-index: var\(--ds-z-menu\);/);
  assert.match(css, /\.lyrics-pane:has\(\.lyrics-calibration-tray\.is-open\) \{[^}]*container-type: size;/);
  assert.match(css, /\.lyrics-calibration-tray\.is-open \{ max-height: min\(45dvh, calc\(100cqh \+ var\(--compact-art\) - 100%\)\);/, "工具栏换行时扣掉实际高度");
});

test("减少动态效果时播放页内容不留过渡，换画面大小的当帧就能量到新位置", () => {
  const css = readFileSync(new URL("../ui/styles/immersive.css", import.meta.url), "utf8");
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*:root #app #immersive-player \{[^{}]*& :is\(\.immersive-content, \.immersive-content \*\) \{ transition: none; \}/);
});

test("大画面的白字收起键在亮背景上也使用强遮罩", () => {
  const css = readFileSync(new URL("../ui/styles/immersive.css", import.meta.url), "utf8");
  assert.match(css, /\.immersive-close \{ background: var\(--ds-scrim-strong\); color: var\(--ds-on-cover-light\);/);
});

test("悬浮播放栏优先保证歌曲信息宽度，主滚动区末项可完整滚动到渐隐与播放栏上方", () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
  const shell = read("../ui/styles/shell.css"), css = read("../ui/styles.css");
  assert.match(shell, /\n\.player-bar \{[^}]*grid-template-columns: minmax\(170px, 1fr\) minmax\(200px, 1fr\) minmax\(max-content, 1fr\);/);
  assert.match(read("../ui/styles/home.css"), /#view-home:not\(\.library-search-view\) \{[^}]*scroll-padding-bottom: calc\(var\(--player-height\) \+ var\(--ds-space-4\)\);/);
  const tracks = read("../ui/styles/tracks.css");
  assert.match(tracks, /--list-end: calc\(var\(--player-height\) \+ var\(--ds-space-4\)\);/);
  assert.match(tracks, /\n\.library-search-view \{[^}]*padding: 0 var\(--page-inset\) var\(--list-end\);\s*scroll-padding-bottom: var\(--list-end\);/);
  assert.match(tracks, /\.track-surface:not\(\.library-search-surface, \.home-feed-tracks\) > \.tracklist \{ overflow-y: auto; padding-bottom: var\(--list-end\); scroll-padding-bottom: var\(--list-end\); \}/);
  const page = read("../ui/styles/settings.css");
  assert.match(page, /padding: 0 var\(--page-inset\) calc\(var\(--player-height\) \+ var\(--ds-space-8\)\)/);
});

test("触屏系统只有一个外壳分界，悬停换成按下；电脑的样式表不变", () => {
  const all = "(min-width: 761px) and (max-width: 980px)";
  assert.equal(touchMedia("(max-width: 760px)"), "(max-width: 899px)");
  assert.equal(touchMedia("(min-width: 981px)"), "(min-width: 900px)");
  assert.equal(touchMedia(all), "(min-width: 900px) and (max-width: 899px)", "没有中间那档");
  assert.equal(touchMedia("(min-width: 761px)", 599), "(min-width: 600px)", "列表和首页在平板竖屏就用多列");
  assert.equal(touchMedia("(max-width: 760px) and (max-height: 560px)", 599), "(max-width: 599px) and (max-height: 560px)");
  assert.equal(touchMedia("(max-width: 1080px)"), "(max-width: 1080px)");
  assert.equal(touchSelector(".a:hover > .b:not(:hover, .on)"), ".a:active > .b:not(:active, .on)");
  // 换算靠字面匹配：样式里写了别的分界就会漏掉。
  const html = readFileSync(new URL("../ui/index.html", import.meta.url), "utf8");
  assert.match(html, /tablet\.css" media="not all" data-touch-media="\(min-width: 600px\)"/);
  for (const [, href] of html.matchAll(/href="\.\/([^"]+\.css)"/g)) {
    if (/tablet|touch/.test(href)) continue;
    const css = readFileSync(new URL(`../ui/${href}`, import.meta.url), "utf8");
    for (const [query, width] of css.matchAll(/\((?:min|max)-width: (\d+)px\)/g)) assert.ok(["359", "760", "761", "980", "981", "1080"].includes(width), `${href} 的 ${query}`);
  }
});

test("横屏启动时尚未加载的样式表也按各自的触屏分界换算", () => {
  class CSSMediaRule { media = { mediaText: "(max-width: 760px) and (max-width: 980px)" }; }
  class CSSStyleRule { selectorText = ".row:hover"; }
  const late = Object.assign(new EventTarget(), { dataset: { touchMedia: "all", touchNarrow: "599" }, media: "not all" });
  const sheet = () => ({ media: { mediaText: "not all" }, cssRules: [new CSSMediaRule()] });
  const ready = Object.assign(new EventTarget(), { dataset: { touchMedia: "all" }, sheet: sheet() });
  // 华为 WebView 会在写 link.media 后静默换表，没有第二次 load。
  Object.defineProperty(ready, "media", { set() { assert.fail("已加载的表不能重新加载"); } });
  const source = readFileSync(new URL("../ui/platform/touch-styles.ts", import.meta.url), "utf8");
  vm.runInNewContext(source + "\nadaptTouchStyles();", {
    document: { querySelectorAll: () => [late, ready] }, CSSMediaRule, CSSStyleRule, TOUCH_NARROW_WIDTH: 899,
  });
  assert.equal(ready.sheet.cssRules[0].media.mediaText, "(max-width: 899px) and (max-width: 899px)");
  assert.equal(ready.sheet.media.mediaText, "all");
  ready.sheet = sheet();
  ready.dispatchEvent(new Event("load"));
  assert.equal(ready.sheet.cssRules[0].media.mediaText, "(max-width: 899px) and (max-width: 899px)");
  assert.equal(late.media, "all");
  const media = new CSSMediaRule(), style = new CSSStyleRule();
  Object.assign(late, { sheet: { ...sheet(), cssRules: [media, style] } });
  late.dispatchEvent(new Event("load"));
  assert.equal(media.media.mediaText, "(max-width: 599px) and (max-width: 899px)");
  assert.equal(style.selectorText, ".row:active");
  const reloaded = new CSSMediaRule();
  Object.assign(late, { sheet: { ...sheet(), cssRules: [reloaded] } });
  late.dispatchEvent(new Event("load"));
  assert.equal(reloaded.media.mediaText, "(max-width: 599px) and (max-width: 899px)");
});

test("phone layout uses four tabs, one stylesheet and tokens for touch sizes", () => {
  const touch = readFileSync(new URL("../ui/styles/touch.css", import.meta.url), "utf8");
  assert.match(touch, /&\.is-folded \{(?:[^{}]|\{[^{}]*\})*?& \.immersive-keys \{[^}]*position: relative;/, "折叠时播放按钮应在歌名区的透明留白之上");
  const mobile = readFileSync(new URL("../ui/styles/mobile.css", import.meta.url), "utf8");
  assert.match(mobile, /\.mobile-tabs \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
  assert.match(mobile, /--safe-top: env\(safe-area-inset-top, 0px\);\s*--safe-bottom: env\(safe-area-inset-bottom, 0px\);/);
  assert.match(readFileSync(new URL("../ui/index.html", import.meta.url), "utf8"), /mobile\.css" media="\(max-width: 760px\)"/);
  assert.match(readFileSync(new URL("../ui/styles/library.css", import.meta.url), "utf8"), /\.folder-cards \{ grid-template-columns: repeat\(auto-fill, minmax\(312px, 1fr\)\);/);
  const tracks = readFileSync(new URL("../ui/styles/tracks.css", import.meta.url), "utf8");
  assert.match(tracks, /\n\.track-row \{[^}]*height: var\(--ds-row-mobile\);/);
  assert.match(readFileSync(new URL("../ui/styles/ds-components.css", import.meta.url), "utf8"), /@media \(max-width: 760px\) and \(pointer: coarse\) \{\s*:is\(\.ds-btn, \.ds-ib,[^{]*\{\s*min-width: var\(--ds-touch\);\s*min-height: var\(--ds-touch\);/);
  assert.match(readFileSync(new URL("../ui/styles/ds-components.css", import.meta.url), "utf8"), /@media \(min-width: 761px\) and \(pointer: coarse\) \{[^@]*::after \{[^}]*inset: min\(0px, calc\(50% - var\(--ds-touch\) \/ 2\)\);/, "平板只扩大点按范围，不撑大控件");
});

test("开关的轨道和圆钮让出点击，平板直接扩大原生控件的触控区", () => {
  const css = readFileSync(new URL("../ui/styles/ds-components.css", import.meta.url), "utf8");
  assert.match(css, /\.ds-switch > span \{[^}]*pointer-events: none;/);
  const tablet = css.match(/@media \(min-width: 761px\) and \(pointer: coarse\) \{([^@]+)/)?.[1] ?? "";
  assert.doesNotMatch(tablet, /\.ds-switch[^{}]*::after/);
  assert.match(tablet, /\.ds-switch \{ --switch-hit: var\(--ds-touch\);/);
  assert.match(css, /:root\[data-touch\] \.ds-switch \{ --switch-hit: var\(--ds-touch\);/);
  assert.match(css, /\.ds-switch input \{[^}]*min-width: var\(--switch-hit, 0px\);[^}]*min-height: var\(--switch-hit, 0px\);/);
});
