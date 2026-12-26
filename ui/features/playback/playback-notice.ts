import { playbackBarNode, resumePlayPauseButton } from "../../platform/main-window-refs.ts";
import { isTouch } from "../../platform/viewport.ts";
import type { NoticeAction } from "./playback-messages-state.ts";
import { getPlaybackMessages, getPlaybackMessagesActions } from "./playback-messages.ts";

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
  // 触屏小岛始终居中，noticeX 保持为空，收起侧栏也无需逐帧量播放键。
  if (isTouch()) return;
  positionPlaybackNotice();
  new ResizeObserver(positionPlaybackNotice).observe(playbackBarNode);
}

function showPlaybackNotice(message: string, { persistent = false, kind = "error", action }: { persistent?: boolean; kind?: "error" | "info"; action?: NoticeAction } = {}): void {
  const { notice, noticeX } = getPlaybackMessages();
  if (noticeX !== null) positionPlaybackNotice();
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

export { clearPlaybackNotice, initPlaybackNotice, offerUndo, runUndo, showPlaybackNotice };
