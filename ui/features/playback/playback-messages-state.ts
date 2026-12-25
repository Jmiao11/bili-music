import type { DeepReadonly } from "../../store/state-store.ts";

/** 提示上带的按钮：从头播放，或撤销刚才的移除。 */
type NoticeAction = "restart" | "undo";
type PlaybackMessagesState = {
  status: string; statusVersion: number; noticeX: number | null;
  notice: { text: string; kind: "error" | "info" | null; visible: boolean; version: number; action?: NoticeAction };
};
type PlaybackMessagesSnapshot = DeepReadonly<PlaybackMessagesState>;
function initialPlaybackMessagesState(): PlaybackMessagesState {
  return { status: "", statusVersion: 0, noticeX: null, notice: { text: "", kind: null, visible: false, version: 0 } };
}
function messagesWithStatus(state: PlaybackMessagesSnapshot, text: string): PlaybackMessagesSnapshot {
  return { ...state, status: text, statusVersion: state.statusVersion + 1 };
}
function createPlaybackMessagesActions(read: () => PlaybackMessagesSnapshot, commit: (next: PlaybackMessagesSnapshot) => void) {
  function setStatus(text: string): void { commit(messagesWithStatus(read(), text)); }
  function showNotice(text: string, kind: "error" | "info", action?: NoticeAction): boolean {
    const state = read();
    if (kind === "info" && state.notice.visible && state.notice.kind === "error") return false;
    commit({ ...state, notice: { text, kind, visible: true, version: state.notice.version + 1, ...(action && { action }) } });
    return true;
  }
  function clearNotice(): void {
    const state = read();
    commit({ ...state, notice: { kind: state.notice.kind, text: "", visible: false, version: state.notice.version + 1 } });
  }
  function positionNotice(noticeX: number): void { if (read().noticeX !== noticeX) commit({ ...read(), noticeX }); }
  return { setStatus, showNotice, clearNotice, positionNotice };
}
export { createPlaybackMessagesActions, initialPlaybackMessagesState, messagesWithStatus };
export type { NoticeAction, PlaybackMessagesSnapshot };
