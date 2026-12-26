// 同步思路参考 https://github.com/licpp/BiliMusic-Desktop 的 SyncedVideo.tsx、
// videoSync.ts 和 videoRecovery.ts。MIT License, Copyright (c) 2026 BiliMusic Contributors.

export type VideoSyncPorts = {
  audio(): { currentTime: number; paused: boolean; ended: boolean; playbackRate: number };
  onVisible(visible: boolean): void;
  onFailed(code: number): void;
  onHealthy(): void;
};

function buffered(ranges: TimeRanges, target: number): boolean {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= target && target < ranges.end(i)) return true;
  }
  return false;
}

function startVideoSync(video: HTMLVideoElement, url: string, ports: VideoSyncPorts) {
  let disposed = false, failed = false, visible = false, healthy = false, suspended = false;
  let frame: number | undefined;
  let lastCheck = performance.now(), advancedAt = lastCheck, alignedAt = lastCheck, stableSince = lastCheck;
  let lastAudio = ports.audio().currentTime, lastVideo = 0, lastSeek = -Infinity;
  let pendingJump = false, playRequested = false;

  function show(next: boolean): void {
    if (visible === next || disposed) return;
    visible = next;
    ports.onVisible(next);
  }

  function fail(): void {
    if (disposed || failed || !video.error) return;
    failed = true;
    const code = video.error.code;
    show(false);
    if (!disposed) ports.onFailed(code);
  }

  function position(time: number): number {
    return Number.isFinite(video.duration) ? Math.min(time, Math.max(0, video.duration - .01)) : time;
  }

  function waitForFrame(): void {
    if (visible || frame !== undefined || typeof video.requestVideoFrameCallback !== "function") return;
    frame = video.requestVideoFrameCallback((_, { mediaTime }) => {
      frame = undefined;
      if (disposed || failed || suspended) return;
      const target = position(ports.audio().currentTime);
      if (!video.seeking && video.readyState >= 2 && Math.abs(mediaTime - target) <= .08) show(true);
      else waitForFrame();
    });
  }

  function check(force = false): void {
    if (disposed || failed || suspended) return;
    if (video.error) return fail();
    const now = performance.now(), audio = ports.audio();
    const { currentTime, playbackRate } = audio;
    const change = currentTime - lastAudio;
    if (change !== 0 || audio.paused) advancedAt = now;
    // 拖动期间保留对齐意图，等上一次 seeked 后只读最新的声音位置。
    pendingJump ||= force || change < -.08 || change > (now - lastCheck) * playbackRate / 1000 + .2;
    lastAudio = currentTime;
    lastCheck = now;
    const target = position(currentTime);
    const playing = !audio.paused && !audio.ended && currentTime < (video.duration || Infinity)
      && now - advancedAt < 400;
    const drift = target - video.currentTime, distance = Math.abs(drift);
    const aligned = !video.seeking && video.readyState >= 2 && distance <= .08;
    if (aligned) alignedAt = now;
    else if (force || now - alignedAt >= 1500) show(false);
    if (disposed) return;

    if (!playing) {
      playRequested = false;
      if (!video.paused) video.pause();
    } else if (video.paused && !playRequested) {
      playRequested = true;
      void video.play().catch((error: unknown) => {
        // 暂停和卸载会中断尚未完成的 play，媒体失败以原生错误码为准。
        if (disposed || (error instanceof Error && error.name === "AbortError")) return;
        fail();
      });
    }

    if (!playing || !aligned || video.paused || video.currentTime < lastVideo) stableSince = now;
    const advanced = video.currentTime > lastVideo;
    lastVideo = video.currentTime;
    waitForFrame();
    if (video.readyState < 1 || video.seeking) return;

    const seek = distance > .45 || ((pendingJump || !playing) && distance > .04);
    if (seek && (pendingJump || now - lastSeek >= 2000 || buffered(video.buffered, target))) {
      lastSeek = now;
      pendingJump = false;
      video.playbackRate = playbackRate;
      video.currentTime = target;
      return;
    }
    pendingJump = false;
    const correction = !playing || distance < .035 ? 0 : Math.max(-.15, Math.min(.15, drift * .8));
    const rate = playbackRate * (1 + correction);
    if (video.playbackRate !== rate) video.playbackRate = rate;
    if (aligned && typeof video.requestVideoFrameCallback !== "function") show(true);
    if (!disposed && !healthy && visible && advanced && now - stableSince >= 20_000) {
      healthy = true;
      ports.onHealthy();
    }
  }

  const tick = () => check();
  const events = ["loadedmetadata", "loadeddata", "canplay", "playing", "seeked", "waiting", "ended"];
  for (const type of events) video.addEventListener(type, tick);
  video.addEventListener("error", fail);
  video.muted = true;
  video.src = url;
  video.load();
  let timer = window.setInterval(tick, 250);
  check();

  function suspend(next: boolean): void {
    if (disposed || next === suspended) return;
    suspended = next;
    if (suspended) {
      window.clearInterval(timer);
      if (frame !== undefined) video.cancelVideoFrameCallback(frame);
      frame = undefined;
      playRequested = false;
      video.pause();
    } else {
      // 暂停时没有新帧回调。仍对齐就沿用上一帧，声音走远了才隐藏并重新同步。
      stableSince = performance.now();
      timer = window.setInterval(tick, 250);
      check(true);
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    window.clearInterval(timer);
    for (const type of events) video.removeEventListener(type, tick);
    video.removeEventListener("error", fail);
    if (frame !== undefined) video.cancelVideoFrameCallback(frame);
    video.pause();
    video.removeAttribute("src");
    video.load();
  }

  return { check, suspend, dispose };
}

export { startVideoSync };
