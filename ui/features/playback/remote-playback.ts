import { invoke } from "../../platform/runtime-api.ts";
import { attachRemoteAudio, sourceOf } from "../../platform/remote-audio.ts";
import { audio } from "../../platform/main-window-refs.ts";
import { isAndroid } from "../../platform/viewport.ts";
import { readApplicationStore } from "../../store/application-store.ts";
import { clearPlaybackNotice, showPlaybackNotice } from "./playback-notice.ts";

let remoteOrder: Promise<unknown> = Promise.resolve();
function send(command: CommandContract.RemotePlaybackCommand) {
  // 一条一条送，点得再快顺序也不乱。
  const result = remoteOrder.then(() => invoke("playback_remote", { command }));
  remoteOrder = result.catch(error => { showPlaybackNotice(`播放服务没有响应：${error}`); });
  return result;
}

/** 安卓把播放指令交给播放服务并返回 true，下一首由它决定，界面等它推回状态；电脑上返回 false，照常往下走。 */
function remote(command: CommandContract.RemotePlaybackCommand): boolean {
  if (!isAndroid()) return false;
  void send(command);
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
  let revision = -1, pulling = false, outdated = false, noticeId = 0, journal = -1, sentPreferences = "", phase: CommandContract.RemotePlaybackPhase = "idle";

  async function pull(): Promise<void> {
    if (pulling) { outdated = true; return; }
    pulling = true;
    try {
      const snapshot = await invoke("playback_snapshot");
      if (!snapshot) return;
      revision = snapshot.state.queueRevision;
      host.show(snapshot);
      receive(snapshot.state);
    } catch (error) { console.warn("playback snapshot failed:", error); }
    finally { pulling = false; }
    // 取的时候又变过，手上这份可能已经旧了。
    if (outdated) { outdated = false; await pull(); }
  }
  function receive(state: CommandContract.RemotePlaybackState): void {
    if (state.cacheUpdated) window.dispatchEvent(new Event("bilibili-music-audio-cache-updated"));
    // 换歌时先换队列和歌名，再动进度。
    if (state.queueRevision !== revision) { void pull(); return; }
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
      showPlaybackNotice(state.notice.text, { kind: state.notice.kind, persistent: stuck.has(state.phase) });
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
        showPlaybackNotice(message);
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
    receive(payload);
  });
  try { await invoke("playback_watch"); }
  catch (error) { console.warn("playback watch failed:", error); return; }
  await pull();
  startPreferences();
}

export { closeFrozen, connectRemotePlayback, remote, remoteHeard };
