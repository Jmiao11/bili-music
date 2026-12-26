/**
 * 全部图标都在这里，业务代码只用下面按用途起的名字（`<Icon name="favorite" :active="liked" />`）。
 * 换图形只改这里：`{ off, on }` 是平时和选中两种图形；只写一个图形时，选中和平时一样。
 * 放自己画的图形：`{ attrs: { ...SOLID, viewBox: "0 0 32 32" }, paths: ["…", "…"] }`。
 * 品牌标志在 BrandMark.vue，不属于图标。
 *
 * 图形来自 Lucide（ISC），其中一部分源自 Feather（MIT），少数在原图上改过；许可全文在 app-info.ts。
 * 二维码、窗口按钮和文件夹背板在这两个库里没有对应的图形，按本项目自绘处理。
 */
interface Glyph { readonly attrs: Readonly<Record<string, string | number>>; readonly paths: readonly string[] }
type IconShape = Glyph | { readonly off: Glyph; readonly on: Glyph };

const LINE = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.75, "stroke-linecap": "round", "stroke-linejoin": "round" };
const SOLID = { viewBox: "0 0 24 24", fill: "currentColor" };
/** 线条。 */
const line = (...paths: string[]): Glyph => ({ attrs: LINE, paths });
/** 只填充，不描边。 */
const solid = (...paths: string[]): Glyph => ({ attrs: SOLID, paths });
/** 填充并描边，比只填充的胖一圈。 */
const filled = (...paths: string[]): Glyph => ({ attrs: { ...LINE, fill: "currentColor" }, paths });
/** 小尺寸里加粗的线条。 */
const bold = (width: number, ...paths: string[]): Glyph => ({ attrs: { ...LINE, "stroke-width": width }, paths });
const windowControl = (...paths: string[]): Glyph => ({ attrs: { ...SOLID, viewBox: "0 0 16 16" }, paths });

// 用在不止一处的图形。
const HEART = "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5";
const PLAY = "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z";
const PAUSE = "M6 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM15 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z";
const THUMB = "M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z";
const COINS = "M16 8A7 7 0 1 1 2 8a7 7 0 1 1 14 0ZM18.09 10.37A6 6 0 1 1 10.34 18M9 5v6m-2-6h2m7 9 2 2-2 2";
const STAR = "m12 2 3.09 6.26L22 9.27l-5 4.87L18.18 21 12 17.77 5.82 21 7 14.14 2 9.27l6.91-1.01L12 2Z";
const BUBBLE = "M21 11.5a9.5 9.5 0 0 1-9.5 9.5 9.4 9.4 0 0 1-4.2-1L2 22l2-5.3a9.5 9.5 0 1 1 17-5.2Z";
const SHUFFLE = "m18 14 4 4-4 4M18 2l4 4-4 4M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22M2 6h1.972a4 4 0 0 1 3.6 2.2M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45";
const REPEAT_ONE = "m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3M11 10h1v4";
const CLOCK = "M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z";
const LIST = "M21 15V6M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM12 12H3M16 6H3M12 18H3";
const SEARCH = "m21 21-4.34-4.34M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z";
const PERSON = "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z";
const CLOUD = "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z";
const SPEAKER = "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298zM16 9a5 5 0 0 1 0 6M19.364 18.364a9 9 0 0 0 0-12.728";
const SPARKLES = "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0zM20 3v4M22 5h-4M4 17v2M5 18H3";
const INFO = "M12 16v-4M12 8h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z";
const CROSS = "M18 6 6 18M6 6l12 12";
const PLUS = "M5 12h14M12 5v14";
const MINUS = "M5 12h14";
const TARGET = "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z";
const EXTERNAL = "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6";
const CAMERA = "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z";
const LEFT = "m15 18-6-6 6-6";
const RIGHT = "m9 18 6-6-6-6";
const DOWN = "m6 9 6 6 6-6";

const icons = {
  // 导航
  navHome: line("M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"),
  navSearch: line(SEARCH),
  navFavorites: line(HEART),
  navRecent: line(CLOCK),
  navPlaylists: line(LIST),
  navBiliFavorites: line(STAR),
  navLibrary: line(LIST),
  navMe: line(PERSON),
  settings: line("M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"),
  toggleSidebar: line("M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM9 3v18"),
  back: line(LEFT),
  enter: line(RIGHT),
  previousItem: line(LEFT),
  nextItem: line(RIGHT),
  expand: line(DOWN),
  collapse: line(DOWN),
  previewBack: line("m12 19-7-7 7-7M19 12H5"),
  // 设置分类
  settingsAppearance: line("M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8ZM13.5 6.5h.01M17.5 10.5h.01M6.5 12.5h.01M8.5 7.5h.01"),
  settingsPlayback: line(SPEAKER),
  settingsAi: line(SPARKLES),
  settingsShortcuts: line("M10 8h.01M12 12h.01M14 8h.01M16 12h.01M18 8h.01M6 8h.01M7 16h10M8 12h.01M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"),
  settingsSync: line(CLOUD),
  settingsData: line("M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"),
  settingsAbout: line(INFO),
  // 播放。选中是播放中
  play: { off: solid(PLAY), on: solid(PAUSE) },
  miniPlay: { off: filled(PLAY), on: filled(PAUSE) },
  menuPlay: line(PLAY),
  resume: filled(PLAY),
  previous: filled("M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432zM3 20V4"),
  next: filled("M21 4v16M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z"),
  skipVideo: line("M12 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 12 18zM2 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 2 18z"),
  shuffle: line(SHUFFLE),
  /** 选中是单曲循环。 */
  loop: { off: line("m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3"), on: line(REPEAT_ONE) },
  shuffleMark: bold(2.6, SHUFFLE),
  loopOneMark: bold(2.6, REPEAT_ONE),
  queue: line("M16 5H3M16 12H3M11 19H3M21 5v12M18.5 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"),
  queueNext: line("M16 5H3M11 12H3M11 19H3M15 12v7l6-3.5z"),
  volume: line(SPEAKER),
  quality: line(SPEAKER),
  // 视频、弹幕和画面大小。选中是缩回去
  video: { off: line(CAMERA), on: filled(CAMERA) },
  danmaku: line("M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2zM7 7h4M14 7h3M7 11h10M7 15h2M12 15h3"),
  stageFull: { off: line("M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"), on: line("M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3") },
  stageLarge: { off: line("M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM14 9.5h3.5V13M10 14.5H6.5V11"), on: line("M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM17.500 9.500H14.500V12.500M6.500 14.500h3V11.500") },
  // 歌词
  lyrics: line("M17 6H3M21 12H8M21 18H8M3 12v6"),
  currentLine: line(TARGET),
  calibrate: line(TARGET),
  lyricsTiming: line("M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"),
  translation: line("m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6"),
  reset: line("M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"),
  preview: line("M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"),
  // 喜欢和互动。播放栏和播放页的心形不描边，列表里的描边
  favorite: { off: line(HEART), on: filled(HEART) },
  playerFavorite: { off: line(HEART), on: solid(HEART) },
  like: { off: line(THUMB), on: solid(THUMB) },
  coin: { off: line(COINS), on: solid(COINS) },
  save: { off: line(STAR), on: solid(STAR) },
  comment: { off: line(BUBBLE), on: solid(BUBBLE) },
  emoji: line("M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-14 2s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"),
  // 操作
  search: line(SEARCH),
  add: line(PLUS),
  remove: line(MINUS),
  removeFromQueue: line(CROSS),
  delete: line("M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"),
  rename: line("M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4"),
  close: line(CROSS),
  clear: line(CROSS),
  clearSelection: line(CROSS),
  refresh: line("M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5"),
  more: line("M11.2 12a.8.8 0 1 0 1.6 0 .8.8 0 1 0-1.6 0M18.2 12a.8.8 0 1 0 1.6 0 .8.8 0 1 0-1.6 0M4.2 12a.8.8 0 1 0 1.6 0 .8.8 0 1 0-1.6 0"),
  drag: line("M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"),
  share: line("m15 17 5-5-5-5M4 18v-2a4 4 0 0 1 4-4h12"),
  openExternal: line(EXTERNAL),
  import: line("M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"),
  unlink: line("m18.84 12.25 1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71M5.17 11.75l-1.71 1.71a5 5 0 0 0 7.07 7.07l1.71-1.71M8 2v3M2 8h3M16 19v3M19 16h3"),
  zoomIn: line(PLUS),
  zoomOut: line(MINUS),
  // 内容和状态
  music: line("M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"),
  tracks: line(LIST),
  playlists: line(LIST),
  history: line(CLOCK),
  watchLater: line(CLOCK),
  folder: line("M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"),
  privateFolder: line("M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM7 11V7a5 5 0 0 1 10 0v4"),
  linked: line("M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"),
  cached: line("M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"),
  sync: line(CLOUD),
  ai: line(SPARKLES),
  account: line(PERSON),
  vip: line("M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294zM5 21h14"),
  logOut: line("M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"),
  qrCode: line("M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM14 14h2v2h-2zM18 14h3v3h-3zM14 19h3v2h-3zM19 19h2v2h-2z"),
  info: line(INFO),
  loading: line("M21 12a9 9 0 1 1-6.219-8.56"),
  success: line("M21.801 10A10 10 0 1 1 17 3.335M9 11l3 3L22 4"),
  warning: line("M12 8v4M12 16h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z"),
  checked: line("M20 6 9 17l-5-5"),
  // 表单控件
  selectArrow: bold(2, DOWN),
  selectCheck: bold(2, "m5 12 4 4L19 6"),
  checkMark: { attrs: { ...LINE, "stroke-width": 3, "stroke-linecap": "butt", "stroke-linejoin": "miter" }, paths: ["m6 12.5 4 4 8-9"] },
  swatchCheck: bold(2.6, "m6.5 12.5 3.5 3.5 7.5-8"),
  // 窗口
  miniPlayer: line("M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4M14 13h6a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2Z"),
  restoreWindow: line("M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"),
  windowZoom: line(EXTERNAL),
  windowMinimize: windowControl("M3 8h10v1.4H3Z"),
  windowMaximize: windowControl("M4 4h8v8H4Zm1.4 1.4v5.2h5.2V5.4Z"),
  windowRestore: windowControl("M5.5 3.5h7v7H11v-5H5.5Zm-2 3h7v6h-7Zm1.4 1.4v3.2h4.2V7.9Z"),
  windowClose: windowControl("m4.2 3.2 3.8 3.8 3.8-3.8 1 1L9 8l3.8 3.8-1 1L8 9 4.2 12.8l-1-1L7 8 3.2 4.2Z"),
} satisfies Record<string, IconShape>;

type IconName = keyof typeof icons;
/** 桌面和手机各是多少见 tokens.json 的 icon-*；不写就是默认的 --ds-icon。 */
type IconSize = "xs" | "sm" | "lg" | "xl" | "2xl" | "3xl" | "4xl";

/** 歌单封面后面的文件夹背板。它是跟着封面缩放的遮罩，不是图标，所以给样式用 url。 */
const folderMask = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 320 228'%3E%3Cpath d='M20 0H94c12 0 17 4 23 10s11 9 23 9H300a20 20 0 0 1 20 20V208a20 20 0 0 1-20 20H20a20 20 0 0 1-20-20V20A20 20 0 0 1 20 0Z'/%3E%3C/svg%3E")`;

function iconGlyph(name: IconName, active = false): Glyph {
  const shape: IconShape = icons[name];
  return "on" in shape ? active ? shape.on : shape.off : shape;
}

export { folderMask, iconGlyph, icons };
export type { IconName, IconSize };
