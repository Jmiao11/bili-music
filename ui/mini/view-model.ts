import type { DeepReadonly } from "../store/state-store.ts";
type MiniProgressView = Readonly<{ seq: number; sample: number; start: number; duration: number }>;
/** 当前这句歌词；ai 表示来自 B 站 AI 字幕。 */
type MiniLyricView = Readonly<{ index: number; text: string; ai: boolean; /** 这句唱多久。 */ seconds: number }>;
/** 小窗歌词开关，两个窗口共用这一项；没存过就是打开。 */
const MINI_LYRICS_KEY = "bilibili-music.mini-lyrics";
type MiniView = Readonly<{progress?:MiniProgressView;lyric:MiniLyricView|null;/** 刚换歌，先显示歌名和歌手。 */introducing:boolean;lyricsOn:boolean;snapshot:DeepReadonly<Partial<MiniPlayerStatePayload>>;hasSnapshot:boolean;expanded:boolean;/** 平时收起按钮，指针移入再出现。 */autoHide:boolean;/** 原生报告的指针在窗口里，只有 macOS 有。 */hovering:boolean;distance:string|null;duration:string|null;scrolling:boolean}>;
type MiniCallbacks = Readonly<{command(action:TauriAppEventMap["mini-player-command"]["action"]):void;restore():void;lyrics():void;more():void;noticeKey(event:KeyboardEvent):void;drag(event:PointerEvent):void}>;
/** 去掉歌词首尾的音符等装饰；只剩符号的句子当空行。 */
function lyricText(text: string): string {
  // 依次是音符、高音谱号、音乐类表情。
  const bare = text.replace(/^[\s♩-♯\u{1D11E}\u{1F3A4}\u{1F3B5}\u{1F3B6}\u{1F3BC}〜～~*＊•·]+|[\s♩-♯\u{1D11E}\u{1F3A4}\u{1F3B5}\u{1F3B6}\u{1F3BC}〜～~*＊•·]+$/gu, "");
  const hasText = /[\p{L}\p{N}]/u;
  return hasText.test(bare) ? bare : "";
}
/** 拖动调大小的范围（宽、高），和 src-tauri/src/mini_player.rs 一致。 */
const MINI_SIZE_LIMITS = { min: [280, 76], max: [720, 150] } as const;
export {MINI_LYRICS_KEY, MINI_SIZE_LIMITS, lyricText};
export type {MiniView,MiniCallbacks};
