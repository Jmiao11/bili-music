type MediaTarget = {
  src: string;
  currentSrc?: string;
  currentTime: number;
  volume: number;
  duration?: number;
  paused?: boolean;
  ended?: boolean;
  playbackRate?: number;
  load(): void;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
};

function setMediaTime(media: { currentTime: number }, time: number): void {
  media.currentTime = time;
}

function createMediaAdapter(media: MediaTarget) {
  return {
    getSource: () => media.src,
    getCurrentSource: () => media.currentSrc ?? "",
    setSource: (source: string) => { media.src = source; },
    load: () => media.load(),
    play: () => media.play(),
    pause: () => media.pause(),
    getCurrentTime: () => media.currentTime,
    setCurrentTime: (time: number) => setMediaTime(media, time),
    getVolume: () => media.volume,
    setVolume: (volume: number) => { media.volume = volume; },
    getObservation: () => ({ currentTime: media.currentTime, duration: media.duration ?? NaN, paused: media.paused ?? true, ended: media.ended ?? false, playbackRate: media.playbackRate ?? 1 }),
    subscribe(type: string, listener: (event: Event) => void) {
      media.addEventListener(type, listener);
      return () => media.removeEventListener(type, listener);
    },
  };
}

function createMediaSessionAdapter(session: MediaSession, metadata: (init: MediaMetadataInit) => MediaMetadata) {
  return {
    setTrack(track: { title: string; uploader: string; thumbnailUrl: string } | null) {
      session.metadata = track ? metadata({ title: track.title, artist: track.uploader,
        artwork: track.thumbnailUrl ? [{ src: track.thumbnailUrl, sizes: "512x512", type: "image/jpeg" }] : [] }) : null;
    },
    setPlaybackState: (state: MediaSessionPlaybackState) => { session.playbackState = state; },
    setPosition: (position: MediaPositionState | null) => { if (typeof session.setPositionState === "function") session.setPositionState(position ?? undefined); },
    setActionHandler: (action: MediaSessionAction, handler: MediaSessionActionHandler) => session.setActionHandler(action, handler),
  };
}

export { createMediaAdapter, createMediaSessionAdapter };

type SeekResult = "success" | "cancelled" | "metadata-timeout" | "outside-seekable" | "seek-timeout" | "seek-rejected";
type SeekMedia = Pick<HTMLMediaElement, "addEventListener" | "removeEventListener" | "readyState" | "seekable" | "seeking" | "currentTime">;

async function seekToRememberedProgress(
  media: SeekMedia,
  position: number,
  ownsAudio: () => boolean,
  subscribe: (check: () => void) => () => void,
  budgetMs = 2000,
): Promise<SeekResult> {
  const deadline = performance.now() + budgetMs;
  const events = ["loadedmetadata", "durationchange", "progress", "canplay", "seeked"];
  const waitUntil = (condition: () => boolean): Promise<boolean> => {
    if (!ownsAudio() || condition() || performance.now() >= deadline) return Promise.resolve(ownsAudio() && condition());
    return new Promise(resolve => {
      const finish = (result: boolean) => {
        events.forEach(type => media.removeEventListener(type, check));
        media.removeEventListener("error", failed);
        clearTimeout(timer);
        unsubscribe();
        resolve(result);
      };
      const check = () => {
        if (!ownsAudio()) finish(false);
        else if (condition()) finish(true);
      };
      const failed = () => finish(false);
      const timer = setTimeout(failed, Math.max(0, deadline - performance.now()));
      const unsubscribe = subscribe(check);
      events.forEach(type => media.addEventListener(type, check));
      media.addEventListener("error", failed);
    });
  };
  if (!await waitUntil(() => media.readyState >= 1)) return ownsAudio() ? "metadata-timeout" : "cancelled";
  if (!await waitUntil(() => {
    for (let i = 0; i < media.seekable.length; i++) {
      if (media.seekable.start(i) <= position && position <= media.seekable.end(i)) return true;
    }
    return false;
  })) return ownsAudio() ? "outside-seekable" : "cancelled";
  if (!ownsAudio()) return "cancelled";
  try {
    setMediaTime(media, position);
  } catch {
    return "seek-rejected";
  }
  const landed = await waitUntil(() => !media.seeking && Math.abs(media.currentTime - position) < 1);
  if (!ownsAudio()) return "cancelled";
  return landed ? "success" : "seek-timeout";
}

export { seekToRememberedProgress };
