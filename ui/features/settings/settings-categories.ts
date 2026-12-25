import type { SettingsCategory } from "./settings-state.ts";

/** 设置的七类。手机没有全局快捷键，「我的」里不列那一类。 */
const settingsCategories: readonly Readonly<{
  id: SettingsCategory;
  label: string;
  subtitle: string;
  icon: "palette" | "volume" | "sparkles" | "keyboard" | "cloud" | "shield" | "info";
}>[] = [
  { id: "appearance", label: "外观", subtitle: "主题风格、强调色与背景图", icon: "palette" },
  { id: "playback", label: "播放与音频", subtitle: "音质、响度、进度与音频缓存", icon: "volume" },
  { id: "ai", label: "AI 推荐", subtitle: "大模型接口与 API Key 配置", icon: "sparkles" },
  { id: "shortcuts", label: "快捷键", subtitle: "后台全局播放与音量控制", icon: "keyboard" },
  { id: "sync", label: "云同步", subtitle: "WebDAV 资料库与自动同步", icon: "cloud" },
  { id: "data", label: "数据与隐私", subtitle: "数据备份与本地记录清理", icon: "shield" },
  { id: "about", label: "关于", subtitle: "版本信息、检查更新与开源许可", icon: "info" },
];

const settingsThemes = [
  { id: "light", label: "浅色", caption: "清爽明亮" },
  { id: "dynamic", label: "动态", caption: "跟着封面变色" },
  { id: "dark", label: "深色", caption: "静谧深灰" },
  { id: "image", label: "背景图", caption: "用自己的壁纸" },
] as const;

export { settingsCategories, settingsThemes };
