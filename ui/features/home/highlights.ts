import { APP_VERSION } from "../../shared/app-info.ts";
import { isAndroid, isMacOS } from "../../platform/viewport.ts";

type Platform = "windows" | "macos" | "android";
type Scene = "level" | "video" | "mobile" | "windows" | "layout" | "sync" | "download" | "mac" | "queue" | "saved" | "lyrics" | "ai" | "quality" | "words";
type Highlight = { scene: Scene; title: string; detail: string; platforms?: Platform[] };
type Release = { plan?: (platform: Platform) => { title: string; lines: string[] }[]; items: Highlight[] };

const plan = (platform: Platform) => [
  { title: "现在的不足", lines: [
    "歌词不是每首都能匹配，少数会配错，可以手动更换。",
    "搜索还不能把繁体和简体当成同一个词。",
    "更新从 GitHub 下载，部分网络会比较慢。",
    ...(platform === "macos" ? ["安装包没有 Apple 公证，首次打开需要手动放行。"] : []),
    ...(platform === "android" ? ["来电时，应用里的播放按钮没有反应。", "改了系统的显示大小，要重新打开应用才生效。"] : []),
  ] },
  { title: "先改这些", lines: [
    "搜索支持繁简体互通。",
    ...(platform === "android" ? ["在设置里直接查看和开启后台播放。"] : []),
    "优先处理大家反馈的问题。",
  ] },
  { title: "之后想做", lines: [
    platform === "android" ? "声音：均衡器。" : "声音：均衡器、选择输出设备。",
    "听歌统计、合集内搜索。",
    "iPhone 版和 Linux 版。",
  ] },
];

const releases: Record<string, Release> = {
  "2.0.0": {
    items: [
      { scene: "video", title: "边听歌，边看原视频和弹幕", detail: "在播放页打开视频，弹幕可单独开关。" },
      { scene: "mobile", title: "手机和平板也能听了", detail: "安卓版支持锁屏播放，还能从通知栏切歌。", platforms: ["windows", "macos"] },
      { scene: "windows", title: "Windows 安装版与系统托盘", detail: "安装版支持应用内更新，托盘里也能切歌。", platforms: ["windows"] },
      { scene: "sync", title: "跨设备同步", detail: "用 WebDAV 同步收藏、歌单和听歌记录。" },
      { scene: "layout", title: "新界面", detail: "首页、歌单和队列都换了新布局。" },
    ],
  },
  "2.1.0": {
    items: [
      { scene: "mac", title: "关掉窗口，音乐继续", detail: "点菜单栏或程序坞里的图标，就能回到播放器。", platforms: ["macos"] },
      { scene: "download", title: "应用内更新", detail: "下次更新可以边听边下载，确认后再安装。", platforms: ["macos", "android"] },
      { scene: "level", title: "响度更平稳", detail: "减少不同歌曲之间的音量差异，可在播放设置中关闭或调得更轻。" },
      { scene: "queue", title: "长队列更流畅", detail: "队列里有上千首歌，滚动和切歌也更顺畅。", platforms: ["windows", "macos"] },
      { scene: "saved", title: "安装更新前多一步提醒", detail: "如果队列没保存好，安装版会在更新前提醒你。", platforms: ["windows"] },
    ],
  },
  "2.1.1": {
    items: [
      { scene: "lyrics", title: "歌词默认显示简体", detail: "繁体字幕和歌词会自动转成简体，外语原文不变。" },
      { scene: "ai", title: "AI 推荐更容易设置", detail: "选好服务商，接口地址会自动填好。" },
    ],
  },
  "2.2.0": {
    plan,
    items: [
      { scene: "quality", title: "支持杜比音轨", detail: "大会员可以在音质里选，需要视频和设备支持。" },
      { scene: "mobile", title: "默认优先高音质", detail: "大会员用流量时也会播放无损，可以在设置里改。", platforms: ["android"] },
      { scene: "words", title: "歌词更准、更好读", detail: "新增网易云来源，不少歌可以逐字高亮。" },
      { scene: "windows", title: "切歌更稳", detail: "封面、歌名和歌词一起换，画面不再跳动。" },
    ],
  },
};

function compare(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}

function introPlatform(): Platform {
  return isAndroid() ? "android" : isMacOS() ? "macos" : "windows";
}

function hasHighlights(from: string | null): boolean {
  return highlights(introPlatform(), from).length > 0;
}

function highlights(platform: Platform, from: string | null, version = APP_VERSION) {
  const versions = Object.keys(releases).filter(v => (!from || compare(v, from) > 0) && compare(v, version) <= 0);
  // 最新一版排在最前，跨版升级也不会被挤掉；剩下的位置按编写顺序补旧版的。
  return [...versions.slice(-1), ...versions.slice(0, -1)].flatMap(v => releases[v].items)
    .filter(item => !item.platforms || item.platforms.includes(platform)).slice(0, 5);
}

const tips = (platform: Platform) => [
  { icon: "search", detail: "搜歌名，或粘贴 BV 号直接播放。" },
  { icon: "lyrics", detail: "看滚动歌词，或看视频和弹幕。" },
  { icon: "navPlaylists", detail: "把喜欢的歌和合集收进歌单。" },
  { icon: "settingsSync", detail: "用 WebDAV 在手机和电脑间同步收藏、歌单和听歌记录。" },
  platform === "android"
    ? { icon: "volume", detail: "锁屏也能听，还能从通知栏切歌。" } as const
    : { icon: "miniPlayer", detail: "用迷你窗和全局快捷键控制播放。" } as const,
] as const;

export { compare, hasHighlights, highlights, introPlatform, releases, tips };
export type { Platform };
