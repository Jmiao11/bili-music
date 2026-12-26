/* 安卓的声音在播放服务里，页面上的 #audio 从不加载。这里把它的读写换成播放服务的状态，照常派发媒体事件，
   进度条、歌词和 media-adapter 还是对着同一个元素，不用分两套。自动切歌和出错由播放服务处理，所以不派发 ended 和 error。 */
type RemoteAudioState = Pick<CommandContract.RemotePlaybackState, "phase" | "playWhenReady" | "positionMs" | "durationMs" | "at" | "speed" | "bvid" | "cid">;
type RemoteAudioCommand = { kind: "play" } | { kind: "pause" } | { kind: "seek"; positionMs: number };

const IDLE: RemoteAudioState = { phase: "idle", playWhenReady: false, positionMs: 0, durationMs: 0, at: 0, speed: 1, bvid: "", cid: null };
const STOPPED = new Set(["idle", "paused", "interrupted", "offline", "restricted", "failed"]);
const TICK_MS = 250;

const sourceOf = ({ bvid, cid }: Pick<RemoteAudioState, "bvid" | "cid">) => bvid ? `remote:${bvid}:${cid ?? ""}` : "";

function attachRemoteAudio(audio: HTMLAudioElement, send: (command: RemoteAudioCommand) => void): (next: RemoteAudioState) => void {
  let state = IDLE, soughtAt = 0, ticking: number | undefined;
  const stopped = ({ phase, playWhenReady }: RemoteAudioState) => !playWhenReady || STOPPED.has(phase);
  const seconds = () => {
    const elapsed = state.phase === "playing" ? Math.max(0, Date.now() - state.at) * state.speed : 0;
    return Math.min(state.positionMs + elapsed, state.durationMs || Infinity) / 1000;
  };
  const fire = (type: string) => { audio.dispatchEvent(new Event(type)); };
  const command = (play: boolean) => {
    send({ kind: play ? "play" : "pause" });
    return Promise.resolve();
  };
  const read = (get: () => unknown) => ({ configurable: true, get });
  Object.defineProperties(audio, {
    src: read(() => sourceOf(state)), currentSrc: read(() => sourceOf(state)),
    paused: read(() => stopped(state)), ended: read(() => false), error: read(() => null), seeking: read(() => false),
    duration: read(() => state.durationMs > 0 ? state.durationMs / 1000 : NaN),
    readyState: read(() => state.durationMs > 0 ? HTMLMediaElement.HAVE_ENOUGH_DATA : HTMLMediaElement.HAVE_NOTHING),
    playbackRate: read(() => state.speed),
    currentTime: { configurable: true, get: seconds, set(value: number) {
      const positionMs = Math.max(0, Math.round(value * 1000));
      soughtAt = Date.now();
      state = { ...state, positionMs, at: soughtAt };
      send({ kind: "seek", positionMs });
      fire("seeked");
      fire("timeupdate");
    } },
    play: { configurable: true, value: () => command(true) },
    pause: { configurable: true, value: () => { void command(false); } },
    load: { configurable: true, value: () => {} },
  });

  /** 播放中自己推算进度，不用播放服务每秒推好几次；看不见时不跳。 */
  let paused = false;
  function tick(): void {
    const running = !paused && state.phase === "playing" && document.visibilityState === "visible";
    if (running === (ticking !== undefined)) return;
    if (running) ticking = window.setInterval(() => fire("timeupdate"), TICK_MS);
    else { window.clearInterval(ticking); ticking = undefined; }
  }
  window.addEventListener("bili-pause", () => { paused = true; tick(); });
  window.addEventListener("bili-resume", () => { paused = false; tick(); fire("timeupdate"); });
  document.addEventListener("visibilitychange", () => { tick(); fire("timeupdate"); });

  return next => {
    const before = state, expected = seconds();
    // 拖动之前取的样还在路上，不能把进度拉回去。
    state = next.at < soughtAt && sourceOf(next) === sourceOf(before) ? { ...next, positionMs: before.positionMs, at: before.at } : next;
    if (sourceOf(state) !== sourceOf(before)) { fire("emptied"); fire("loadstart"); }
    if (state.durationMs !== before.durationMs && state.durationMs > 0) { fire("durationchange"); fire("loadedmetadata"); }
    if (stopped(state) !== stopped(before)) fire(stopped(state) ? "pause" : "play");
    if (state.phase === "playing" && before.phase !== "playing") fire("playing");
    else if (sourceOf(state) === sourceOf(before) && Math.abs(seconds() - expected) > 1.5) fire("seeked");
    // 正常播放时定时器已经在报时。服务心跳只校准时钟，状态变化和跳转仍立即显示。
    if (state.phase !== "playing" || before.phase !== state.phase || sourceOf(state) !== sourceOf(before) ||
      state.durationMs !== before.durationMs || Math.abs(seconds() - expected) * 1000 >= TICK_MS) fire("timeupdate");
    tick();
  };
}

export { attachRemoteAudio, sourceOf };
export type { RemoteAudioCommand };
