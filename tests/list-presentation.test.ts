import assert from "node:assert/strict";
import { test } from "node:test";
import { librarySummary } from "../ui/features/library/library-entry.ts";
import { initialPlaybackQueueState } from "../ui/features/playback/playback-queue-state.ts";
import { markBackwards, trackDirection } from "../ui/features/playback/track-direction.ts";
import { formatRelativeDate } from "../ui/shared/timestamp.ts";
import { collection, collectionEntry, videoEntry } from "./helpers/collections.ts";

const videos = (count: number, seconds: number) => collection(count).snapshot.items.map(item => videoEntry({ ...item, durationSeconds: seconds }));

test("list summary counts videos and collections and rounds the total duration", () => {
  assert.equal(librarySummary([]), "0 首");
  assert.equal(librarySummary(videos(2, 60)), "2 首 · 2 分钟");
  assert.equal(librarySummary(videos(2, 0)), "2 首");
  assert.equal(librarySummary(videos(3, 1200)), "3 首 · 1 小时");
  assert.equal(librarySummary([...videos(1, 3600), collectionEntry(collection(5))]), "1 首、1 个合集 · 1 小时 5 分");
  assert.equal(librarySummary([collectionEntry(collection(5))]), "1 个合集 · 5 分钟");
});

test("list dates read as today, yesterday, a short date this year and a full date before that", () => {
  const at = (...parts: [number, number, number, number]) => String(new Date(...parts).getTime());
  const now = new Date(2026, 6, 15, 0, 30).getTime();
  assert.equal(formatRelativeDate(at(2026, 6, 15, 0), now), "今天");
  assert.equal(formatRelativeDate(at(2026, 6, 14, 23), now), "昨天");
  assert.equal(formatRelativeDate(at(2026, 0, 3, 12), now), "1 月 3 日");
  assert.equal(formatRelativeDate(at(2025, 11, 31, 12), now), new Date(2025, 11, 31).toLocaleDateString("zh-CN"));
  assert.equal(formatRelativeDate("坏数据", now), "—");
});

test("the cover turns backwards only when the user steps back or wraps past the first track", () => {
  const queue = Array.from({ length: 4 }, () => ({})) as never[];
  const at = (currentIndex: number, extra = {}) => ({ ...initialPlaybackQueueState(), queue, currentIndex, ...extra });
  assert.equal(trackDirection(at(0)), 1);
  assert.equal(trackDirection(at(1)), 1);
  const back = at(0);
  assert.equal(trackDirection(back), -1);
  assert.equal(trackDirection(back), -1, "重复读取同一份队列不改变方向");
  assert.equal(trackDirection(at(3)), -1, "从第一首往回绕到最后一首");
  assert.equal(trackDirection(at(0)), 1, "从最后一首往后绕到第一首");
  assert.equal(trackDirection(at(2, { shuffle: true })), 1);
  assert.equal(trackDirection(at(1, { shuffle: true })), 1, "随机播放时下标变小不算往回");
  markBackwards();
  assert.equal(trackDirection(at(3, { shuffle: true })), -1, "点了上一首");
  assert.equal(trackDirection(at(3, { currentPageIndex: 2 })), 1);
  assert.equal(trackDirection(at(3, { currentPageIndex: 1 })), -1, "分 P 往回");
});
