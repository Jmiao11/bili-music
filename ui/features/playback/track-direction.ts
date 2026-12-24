import type { PlaybackQueueSnapshot } from "./playback-queue-state.ts";

type Direction = 1 | -1;
let previous: PlaybackQueueSnapshot | undefined;
let direction: Direction = 1;
let backwards = false;

/** 用户点了「上一首」：随机播放时下标看不出方向，以这次操作为准。 */
function markBackwards(): void { backwards = true; }

/** 当前曲目从哪边进场：往后为 1，往回为 -1。同一份队列重复读取结果不变。 */
function trackDirection(queue: PlaybackQueueSnapshot): Direction {
  if (queue === previous) return direction;
  const from = previous?.currentIndex ?? -1, to = queue.currentIndex;
  if (from !== to) {
    const wrapped = queue.queue.length > 2 && Math.abs(to - from) === queue.queue.length - 1;
    direction = backwards || !queue.shuffle && from >= 0 && (wrapped ? to > from : to < from) ? -1 : 1;
  } else if (previous && previous.currentPageIndex !== queue.currentPageIndex) {
    direction = queue.currentPageIndex < previous.currentPageIndex ? -1 : 1;
  }
  backwards = false;
  previous = queue;
  return direction;
}

export { markBackwards, trackDirection };
export type { Direction };
