import { invoke } from "../../platform/runtime-api.ts";
import { attachRemoteAudio, sourceOf } from "../../platform/remote-audio.ts";
import { audio } from "../../platform/main-window-refs.ts";
import { isAndroid } from "../../platform/viewport.ts";
import { readApplicationStore } from "../../store/application-store.ts";
import { formatPlaybackTime } from "./playback-display-state.ts";
import { sameQueue } from "./playback-queue-state.ts";
import { clearPlaybackNotice, offerUndo, showPlaybackNotice } from "./playback-notice.ts";

function remoteError(message: string, persistent = false) {
  readApplicationStore().actions.collection.setPrompt("", null);
  showPlaybackNotice(message, { persistent });
}

type Command = CommandContract.RemotePlaybackCommand;
type Queue = CommandContract.RemoteQueue;
type RemoteRequest = Command | ((queue: Queue) => Command);
const queueCommands = new Set<Command["kind"]>(["playList", "insertNext", "append", "appendSearch", "move", "remove", "clear", "restore"]);
const waitingRows = new Map<number[], Queue>();
let refresh: (before: Queue) => Promise<Queue | null> = async () => null;

function sameEntry(a: CommandContract.RemoteQueueEntry | undefined, b: CommandContract.RemoteQueueEntry) {
  return a && a.entryId === b.entryId && a.bvid === b.bvid && a.collection?.data.collectionId === b.collection?.data.collectionId;
}

// 同一首歌可能入队多次，先按操作移动位置，发送前再核对身份。
function remapRows(command: Command, before: Queue, after: Queue) {
  if (!waitingRows.size) return;
  let order = before.queue.map((_, i) => i);
  if (command.kind === "remove") {
    const removed = new Set(command.indexes);
    order = order.filter(i => !removed.has(i));
  } else if (command.kind === "move") {
    order.splice(command.to, 0, ...order.splice(command.from, 1));
  } else if (command.kind === "restore") {
    for (const i of command.indexes) order.splice(i, 0, -1);
  } else if (command.kind === "insertNext") {
    // 服务可能已经自动切歌，界面的当前行还没跟上。
    const inserted = before.queue.findIndex((entry, i) => !sameEntry(after.queue[i], entry));
    if (inserted >= 0) order.splice(inserted, 0, -1);
  } else if (command.kind === "clear" || command.kind === "playList") order.length = 0;
  const positions = new Map<number, number>();
  order.forEach((old, index) => { if (old >= 0) positions.set(old, index); });
  for (const [rows, source] of waitingRows) {
    // 推送可能先于回执，已经按新快照点的行不用再换算。
    if (!sameQueue(source, before)) continue;
    rows.forEach((old, i) => { rows[i] = positions.get(old) ?? -1; });
    waitingRows.set(rows, after);
  }
}

async function settleQueue(command: Command, before: Queue, undoMessage?: string) {
  const after = await refresh(before);
  if (!after) { waitingRows.clear(); return; }
  if (sameQueue(before, after)) return;
  remapRows(command, before, after);
  if (undoMessage) {
    const removed = command.kind === "remove" ? command.indexes : before.queue.map((_, i) => i);
    if (removed.length) offerUndo(undoMessage, () => { remote({ kind: "restore", before, indexes: removed }); });
  }
}

let remoteOrder: Promise<unknown> = Promise.resolve();
let queueSettled = Promise.resolve();
function send(request: RemoteRequest, undoMessage?: string) {
  const store = readApplicationStore(), original = store.getState().playbackQueue;
  const seekSource = typeof request !== "function" && request.kind === "seek" ? audio.currentSrc : undefined;
  const indexes = typeof request === "function" ? [] : request.kind === "move" ? [request.from, request.to]
    : request.kind === "remove" ? request.indexes : request.kind === "playIndex" ? [request.index] : [];
  const rows = [...indexes];
  if (rows.length || typeof request === "function") waitingRows.set(rows, original);
  const result = remoteOrder.then(async () => {
    if (typeof request === "function" || request.kind === "playIndex" || queueCommands.has(request.kind)) await queueSettled;
    if (seekSource !== undefined && seekSource !== audio.currentSrc) return;
    const valid = waitingRows.delete(rows);
    const before = store.getState().playbackQueue;
    let command = typeof request === "function" ? request(before) : request;
    if (!valid && (rows.length || command.kind === "playIndex")) return;
    if (indexes.some((index, i) => !sameEntry(before.queue[rows[i]], original.queue[index]))) return;
    if (command.kind === "remove") command = { kind: "remove", indexes: rows.sort((a, b) => a - b) };
    if (command.kind === "move") command = { kind: "move", from: rows[0], to: rows[1] };
    if (command.kind === "playIndex" && rows.length) command = { kind: "playIndex", index: rows[0] };
    let succeeded = false;
    try {
      await invoke("playback_remote", { command });
      succeeded = true;
    } finally {
      // 服务同步执行指令，回执丢失也可能已经改了队列。
      if (queueCommands.has(command.kind)) {
        queueSettled = settleQueue(command, before, succeeded ? undoMessage : undefined).catch(error => {
          waitingRows.clear();
          console.warn("playback queue refresh failed:", error);
        });
      }
    }
  });
  remoteOrder = result.catch(error => { remoteError(`播放服务没有响应：${error}`); });
  return result;
}

/** 安卓把播放指令交给播放服务并返回 true，下一首由它决定，界面等它推回状态；电脑上返回 false，照常往下走。 */
function remote(command: RemoteRequest, undoMessage?: string): boolean {
  if (!isAndroid()) return false;
  void send(command, undoMessage);
  return true;
}

type RemoteHost = Readonly<{
  /** 队列、分 P 或选中的歌变了。 */
  show(snapshot: CommandContract.RemotePlaybackSnapshot): void;
  phase(phase: CommandContract.RemotePlaybackPhase): void;
  /** 播放服务的记录并进资料库以后。 */
  merged(): void;
}>;

/** 说明过一次以后，一周内再被冻结也不重复提示。 */
const FROZEN_KEY = "bili-music-frozen-seen", FROZEN_QUIET_MS = 7 * 86_400_000;
function noteFrozen(at: number | null): void {
  if (at === null) return;
  let seen = 0;
  try { seen = Number(localStorage.getItem(FROZEN_KEY)); } catch { /* 读不到就当没提示过 */ }
  if (at > seen && Date.now() - seen > FROZEN_QUIET_MS) readApplicationStore().actions.playbackMessages.setFrozen(true);
}
/** 关掉说明才算看过；界面在后台被回收时，下次打开还会出现。 */
function closeFrozen(): void {
  try { localStorage.setItem(FROZEN_KEY, String(Date.now())); } catch { /* 存不下时下次会再提示 */ }
  readApplicationStore().actions.playbackMessages.setFrozen(false);
}

/** 停在这几种状态时，提示一直留着，离开时才收起。 */
const stuck: ReadonlySet<CommandContract.RemotePlaybackPhase> = new Set(["offline", "restricted", "failed"]);

let heardSource = "";
/** 播放服务里现在这一首真正出过声。 */
const remoteHeard = (bvid: string, cid: number): boolean => heardSource === sourceOf({ bvid, cid }) && heardSource === audio.currentSrc;

/** 队列和播放状态以播放服务为准，这里只搬到 store 和 #audio 上。 */
async function connectRemotePlayback(host: RemoteHost): Promise<void> {
  const store = readApplicationStore(), applyAudio = attachRemoteAudio(audio, remote);
  const journalErrors = new Set<string>();
  let waitingNotice = false;
  let revision = -1, noticeId = 0, journal = -1, sentPreferences = "", phase: CommandContract.RemotePlaybackPhase = "idle";
  let pulling: Promise<boolean> | undefined, outdated = false, lastPushAt = 0;

  function pull() {
    return pulling ??= readSnapshots();
  }
  async function readSnapshots(): Promise<boolean> {
    try {
      do {
        outdated = false;
        const snapshot = await invoke("playback_snapshot");
        if (!snapshot) return false;
        const changed = snapshot.state.queueRevision !== revision;
        if (changed) {
          revision = snapshot.state.queueRevision;
          host.show(snapshot);
        }
        if (changed || snapshot.state.at >= lastPushAt) receive(snapshot.state);
      } while (outdated);
      return true;
    } catch (error) {
      console.warn("playback snapshot failed:", error);
      return false;
    } finally { pulling = undefined; }
  }
  refresh = async before => {
    if (pulling) await pulling;
    if (sameQueue(before, store.getState().playbackQueue) && !await pull()) return null;
    return store.getState().playbackQueue;
  };
  function receive(state: CommandContract.RemotePlaybackState): void {
    if (state.cacheUpdated) window.dispatchEvent(new Event("bilibili-music-audio-cache-updated"));
    // 换歌时先换队列和歌名，再动进度。
    if (state.queueRevision !== revision) {
      if (pulling) outdated = true;
      else void pull();
      return;
    }
    const { settings, playbackDisplay: { audioQuality } } = store.getState();
    const { audioId, availableAudioIds, audioBitrates } = state;
    if (audioId !== audioQuality.audioId || settings.audioQuality !== audioQuality.preference ||
      availableAudioIds.length !== audioQuality.availableAudioIds.length || availableAudioIds.some((id, i) => id !== audioQuality.availableAudioIds[i] || audioBitrates?.[id] !== audioQuality.audioBitrates?.[id])) {
      store.actions.playbackDisplay.setAudioQuality({ preference: settings.audioQuality, audioId, availableAudioIds, audioBitrates, isFallback: false });
    }
    if (state.phase === "playing") heardSource = sourceOf(state);
    const waiting = state.phase === "offline" && state.playWhenReady;
    if (waiting) store.actions.playbackDisplay.setWaitingForNetwork(true);
    applyAudio(state);
    // 首次接到音源时 emptied 会清零，等媒体事件处理完再恢复服务记下的位置。
    if (!state.durationMs && state.bvid) {
      const { durationSeconds } = store.getState().playbackDisplay.currentTrack;
      store.actions.playbackDisplay.restoreProgress(audio.currentTime, Math.max(durationSeconds, audio.currentTime), formatPlaybackTime(durationSeconds));
    }
    if (!waiting) store.actions.playbackDisplay.setWaitingForNetwork(false);
    // 重取到地址后仍可能断流，保留服务给出的同一条等待提示。
    const keepNotice = waitingNotice && (waiting || state.phase === "buffering") && state.notice?.id === noticeId;
    if (state.phase !== phase) {
      if ((stuck.has(phase) || waitingNotice) && !keepNotice) clearPlaybackNotice();
      host.phase(phase = state.phase);
    }
    waitingNotice = waiting || keepNotice;
    if (state.notice && state.notice.id !== noticeId) {
      noticeId = state.notice.id;
      if (state.notice.kind === "error") remoteError(state.notice.text, stuck.has(state.phase));
      else showPlaybackNotice(state.notice.text, { kind: "info", persistent: stuck.has(state.phase) });
    }
    noteFrozen(state.frozenAt);
    if (state.journalSeq !== journal) {
      journal = state.journalSeq;
      mergeJournal(journal, true);
    }
  }
  function mergeJournal(sequence: number, retry: boolean): void {
    void invoke("merge_playback_journal").then(({ merged }) => { if (merged) host.merged(); }, error => {
      console.warn("merge playback journal failed:", error);
      const message = error instanceof Error ? error.message : String(error);
      if (!journalErrors.has(message)) {
        journalErrors.add(message);
        remoteError(message);
      }
      if (retry && sequence === journal) mergeJournal(sequence, false);
    });
  }
  let preferenceInputs: readonly unknown[] = [];
  let pending: { text: string; command: CommandContract.RemotePlaybackCommand } | undefined;
  let retryPreferences = false;
  function configure(current: NonNullable<typeof pending>, retry: boolean) {
    pending = current;
    retryPreferences = false;
    void send(current.command).then(() => {
      sentPreferences = current.text;
      if (pending === current) pending = undefined;
    }, () => {
      if (pending === current) retryPreferences = retry;
    });
  }
  function sendPreferences(): void {
    const { settings, library, account, playbackSettings: { loudnessMode: loudness } } = store.getState();
    const inputs = [library.disabledPages, settings.collection, settings.audioQuality, loudness, account.status === "expired"];
    if (inputs.every((value, i) => value === preferenceInputs[i])) return;
    preferenceInputs = inputs;
    const disabledPages = Object.fromEntries([...library.disabledPages].map(([bvid, cids]) => [bvid, [...cids]]));
    const command = { kind: "configure" as const, disabledPages, order: settings.collection.order, limit: settings.collection.limit, quality: settings.audioQuality, loudness, accountExpired: account.status === "expired" };
    const text = JSON.stringify(command);
    if (text !== (pending?.text ?? sentPreferences)) configure({ text, command }, true);
  }

  function startPreferences() {
    if (preferenceInputs.length) return;
    store.subscribe(sendPreferences);
    sendPreferences();
  }
  await window.__TAURI__.event.listen("playback-remote", ({ payload }) => {
    startPreferences();
    if (retryPreferences && pending) configure(pending, false);
    // 系统校时后推送时间可以倒退，只用它拦截同版本的旧快照。
    if (payload.queueRevision === revision) lastPushAt = payload.at;
    receive(payload);
  });
  try { await invoke("playback_watch"); }
  catch (error) { console.warn("playback watch failed:", error); return; }
  await pull();
  startPreferences();
}

export { closeFrozen, connectRemotePlayback, remote, remoteHeard };
