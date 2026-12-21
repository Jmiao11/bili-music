export type LyricFrameSnapshot = Readonly<{
  audioTime: number;
  activeIndex: number;
  wordProgress: readonly number[];
  playing: boolean;
}>;

const idle: LyricFrameSnapshot = { audioTime: 0, activeIndex: -1, wordProgress: [], playing: false };
let currentLyricFrame = idle;
const lyricFrameListeners = new Set<() => void>();

function readLyricFrame(): LyricFrameSnapshot { return currentLyricFrame; }

function publishLyricFrame(next: LyricFrameSnapshot): void {
  currentLyricFrame = next;
  for (const listener of lyricFrameListeners) listener();
}

function resetLyricFrame(): void { publishLyricFrame(idle); }

function subscribeLyricFrame(listener: () => void): () => void {
  lyricFrameListeners.add(listener);
  return () => { lyricFrameListeners.delete(listener); };
}

export { readLyricFrame, publishLyricFrame, resetLyricFrame, subscribeLyricFrame };
