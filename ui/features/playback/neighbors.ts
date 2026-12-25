import type { PlaybackQueueSnapshot } from "./playback-queue-state.ts";

type Neighbor = PlaybackQueueSnapshot["queue"][number];
/** 手机左右滑时露出的相邻歌曲。只读队列已有的状态，不改选歌规则；合集、多 P 和说不准的时候返回空。 */
function neighborTrack(state: PlaybackQueueSnapshot, multiPage: boolean, direction: 1 | -1): Neighbor | null {
  const { queue, currentIndex, shuffle, loopMode, randomRemaining, history } = state, playing = queue[currentIndex];
  if (!playing || playing.collection || multiPage) return null;
  const wraps = loopMode === "list";
  let index: number | undefined;
  if (direction > 0) index = shuffle ? randomRemaining.at(-1) : currentIndex + 1 < queue.length ? currentIndex + 1 : wraps ? 0 : undefined;
  else {
    const last = history.at(-1);
    if (last !== undefined) index = last.pageLevel ? undefined : last.index;
    else if (!shuffle) index = currentIndex > 0 ? currentIndex - 1 : wraps ? queue.length - 1 : undefined;
  }
  const next = index === undefined ? undefined : queue[index];
  return next && index !== currentIndex && !next.collection ? next : null;
}

export { neighborTrack };
export type { Neighbor };
