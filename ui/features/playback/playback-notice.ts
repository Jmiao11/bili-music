import { playbackBarNode, resumePlayPauseButton } from "../../platform/main-window-refs.ts";
import type { NoticeAction } from "./playback-messages-state.ts";
import { getPlaybackMessages, getPlaybackMessagesActions } from "./playback-messages.ts";
import { isAndroid } from "../../platform/viewport.ts";

const SKIP_NOTICE_DURATION_MS: number = 3200;
const UNDO_NOTICE_DURATION_MS = 8000;

let playbackNoticeTimer: ReturnType<typeof window.setTimeout> | null = null;
let undoAction: (() => Promise<unknown> | void) | null = null;
/** 被撤销提示盖住的持续错误，撤销提示收起后再显示。 */
let coveredError = "";

/** 播放流程清除自己的提示。撤销提示不归它管，切歌时留着。 */
function clearPlaybackNotice(): void {
  coveredError = "";
  if (getPlaybackMessages().notice.action !== "undo") hidePlaybackNotice();
}

function hidePlaybackNotice(): void {
  if (playbackNoticeTimer !== null) {
    clearTimeout(playbackNoticeTimer);
    playbackNoticeTimer = null;
  }
  getPlaybackMessagesActions().clearNotice();
  window.dispatchEvent(new Event("bilibili-music-notice-change"));
}

function positionPlaybackNotice(): void {
  const pauseButton = resumePlayPauseButton.getBoundingClientRect();
  getPlaybackMessagesActions().positionNotice(pauseButton.left + pauseButton.width / 2);
}

function initPlaybackNotice(): void {
positionPlaybackNotice();
new ResizeObserver(positionPlaybackNotice).observe(playbackBarNode);
}

function showPlaybackNotice(message: string, { persistent = false, kind = "error", action }: { persistent?: boolean; kind?: "error" | "info"; action?: NoticeAction } = {}): void {
  positionPlaybackNotice();
  const notice = getPlaybackMessages().notice;
  if (kind === "info" && notice.visible && (notice.kind === "error" || action === "restart" && notice.action === "undo")) return;
  if (playbackNoticeTimer !== null) {
    clearTimeout(playbackNoticeTimer);
    playbackNoticeTimer = null;
  }
  getPlaybackMessagesActions().showNotice(message, kind, action);
  window.dispatchEvent(new Event("bilibili-music-notice-change"));
  if (!persistent) {
    playbackNoticeTimer = window.setTimeout(hidePlaybackNotice,
      action === "restart" ? 5000 : kind === "info" ? 2000 : SKIP_NOTICE_DURATION_MS);
  }
}

/** 安卓还没做完的功能，做完一项删一项。Rust 的 mobile.rs 也会拒绝对应的命令。 */
const unfinished = {
  login: "安卓版还不能登录，正在开发",
  sync: "安卓版还不能云同步，正在开发",
  file: "安卓版还不能导入导出文件，正在开发",
  quality: "安卓版目前只有普通音质，高音质正在开发",
  video: "安卓版还不能看视频画面，正在开发",
  cache: "安卓版还不能缓存音频，正在开发",
  loudness: "安卓版还没有响度均衡，正在开发",
  image: "安卓版还不能选择背景图，正在开发",
  update: "安卓版还没有正式发布，暂时不能检查更新",
} as const;
/** 点到没做完的功能时说明一句并返回 true；电脑上什么都不做，照常往下走。 */
function notReady(feature: keyof typeof unfinished): boolean {
  if (!isAndroid()) return false;
  clearPlaybackNotice();
  showPlaybackNotice(unfinished[feature], { kind: "info" });
  return true;
}

/** 移除之后给一次撤销的机会：资料库、播放记录、搜索历史和队列都用这一个。 */
function offerUndo(message: string, undo: () => Promise<unknown> | void): void {
  const { notice } = getPlaybackMessages();
  if (!notice.visible || notice.action !== "undo") coveredError = notice.visible && notice.kind === "error" && playbackNoticeTimer === null ? notice.text : "";
  hidePlaybackNotice();
  undoAction = undo;
  showPlaybackNotice(message, { persistent: true, kind: "info", action: "undo" });
  playbackNoticeTimer = window.setTimeout(endUndo, UNDO_NOTICE_DURATION_MS);
}

function endUndo(): void {
  undoAction = null;
  hidePlaybackNotice();
  if (coveredError) showPlaybackNotice(coveredError, { persistent: true });
  coveredError = "";
}

async function runUndo(): Promise<void> {
  const undo = undoAction;
  if (!undo) return;
  endUndo();
  try { await undo(); }
  catch (error) { showPlaybackNotice(`撤销失败：${error}`); }
}

export { clearPlaybackNotice, initPlaybackNotice, notReady, offerUndo, runUndo, showPlaybackNotice };
