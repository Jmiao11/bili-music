import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { displayThumbnailUrl, normalizeTrack } from "../ui/shared/track-utils.ts";
import {
  coverBucketUrl,
  coverCandidates as requests,
  coverFallbackChain,
  coverSlots as selectSlots,
  coverTier,
  coverWindow,
  isCoverFailed,
  isCoverLoaded,
  markCoverFailed,
  markCoverLoaded,
  resetCoverImageCache,
  waitCoverRetry,
} from "../ui/features/library/cover-art.ts";

test("cover slots keep request parameters, source order and the ten-track boundary", () => {
  const src = "i0.hdslb.com/bfs/archive/a.jpg";
  const entry = (url: string) => ({ key: url, url });
  const coverCandidates = (urls: string[]) => requests(coverWindow(urls, 0, entry), 320).map(track => track.url);
  const coverSlots = (urls: string[], failed: Set<string>) => selectSlots(urls.map(entry), failed).map(track => track.url);
  const signed = "https://" + src + "@320w_320h_1c.webp?token=a@b&time=1";
  const urls = [" ", "//" + src + "@120w.webp?token=a@b&time=1", "http://" + src + "?other=2",
    "b", "c", "d", "e", "f", "g", "h", "outside"];
  const stored = normalizeTrack({ thumbnailUrl: urls[1] });
  assert.deepEqual(coverCandidates([stored.thumbnailUrl]), [signed]);
  const pool = coverCandidates(urls);
  assert.deepEqual(pool, [signed, "b", "c", "d", "e", "f", "g", "h"]);
  assert.deepEqual(coverSlots(pool, new Set()), [signed, "b", "c"]);
  assert.deepEqual(coverSlots(pool, new Set([signed, "c"])), ["b", "d", "e"]);
  assert.deepEqual(coverSlots(pool, new Set(pool)), []);
});

test("文件夹封面：第一张不歪，后两张对称露边，减少动态效果时不打开", () => {
  const css = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
  const layer = (n: number) => new RegExp(`\\.stacked-tile\\[data-layer="${n}"\\] \\{([^}]*)\\}`).exec(css)![1];
  assert.doesNotMatch(layer(0), /rotate|scale/);
  assert.match(layer(1), /rotate\(calc\(2\.4deg/);
  assert.match(layer(2), /rotate\(calc\(-2\.4deg/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*#app \.stacked-cover \{ --open: 0; \}/);
});

test("cover window starts at the highlight, wraps once and examines at most ten tracks", () => {
  const result = (urls: string[], p: number, failed: string[] = []) => {
    const visited: string[] = [];
    const window = coverWindow(urls, p, url => { visited.push(url); return { key: url, url }; });
    assert.equal(visited.length, Math.min(urls.length, 10));
    return selectSlots(requests(window, 480), new Set(failed)).map(track => track.url);
  };
  assert.deepEqual(result(["a", "b", "c"], 0), ["a", "b", "c"]);
  assert.deepEqual(result(["a", "b", "c"], 1), ["b", "c", "a"]);
  assert.deepEqual(result(["a", "b", "c"], 2), ["c", "a", "b"]);
  assert.deepEqual(result(["a", "", "b", "b", "c"], 1, ["b"]), ["c", "a"]);
  assert.deepEqual(result(["a", "b", "a"], 2), ["a", "b"]);
  assert.deepEqual(result(["a", ...Array<string>(10).fill("")], 1), []);
  assert.deepEqual(result([], 0), []);
});

test("cover tiers round up device pixels and respect the short side of known artwork", () => {
  for (const [pixels, size] of [[319,320],[320,320],[321,480],[479,480],[480,480],[481,720],[719,720],[720,720],[721,720]]) {
    assert.equal(coverTier(pixels / 2, 2), size);
  }
  const url = "https://i0.hdslb.com/album.jpg?sign=a@b";
  for (const [width, height] of [[1280,240],[240,1280]]) {
    assert.equal(requests([{ key:"id", url, width, height }], 480)[0].url,
      "https://i0.hdslb.com/album.jpg@240w_240h_1c.webp?sign=a@b");
  }
});

test("displayThumbnailUrl upgrades Bilibili HTTP cover URLs while keeping loopback URLs intact", () => {
  assert.equal(
    displayThumbnailUrl("  http://i0.hdslb.com/bfs/archive/pic.jpg@200w.webp?sign=a@b  "),
    "https://i0.hdslb.com/bfs/archive/pic.jpg?sign=a@b",
  );
  assert.equal(
    displayThumbnailUrl("http://archive.biliimg.com/bfs/archive/pic.jpg"),
    "https://archive.biliimg.com/bfs/archive/pic.jpg",
  );
  assert.equal(
    displayThumbnailUrl("http://127.0.0.1:8080/cover.jpg"),
    "http://127.0.0.1:8080/cover.jpg",
  );
  assert.equal(displayThumbnailUrl("   "), "");
});

test("cover buckets and fallback chains align square spotlight with StackedCover and fall back to original", () => {
  const url = "http://i1.hdslb.com/bfs/archive/demo.jpg?token=x";
  assert.equal(coverBucketUrl(url, "thumb"), "https://i1.hdslb.com/bfs/archive/demo.jpg@64w_64h_1c.webp?token=x");
  assert.equal(coverBucketUrl(url, "square"), "https://i1.hdslb.com/bfs/archive/demo.jpg@320w_320h_1c.webp?token=x");
  assert.equal(coverBucketUrl(url, "wide"), "https://i1.hdslb.com/bfs/archive/demo.jpg@384w_240h_1c.webp?token=x");
  assert.deepEqual(coverFallbackChain(url, "square"), [
    "https://i1.hdslb.com/bfs/archive/demo.jpg@320w_320h_1c.webp?token=x",
    "https://i1.hdslb.com/bfs/archive/demo.jpg?token=x",
  ]);
  assert.deepEqual(coverFallbackChain("https://example.com/pic.png", "square"), ["https://example.com/pic.png"]);
  assert.deepEqual(coverFallbackChain("  ", "square"), []);
});

test("shared cover cache tracks loaded/failed TTL and deduplicates concurrent retries", async () => {
  resetCoverImageCache();
  const url = "https://i0.hdslb.com/bfs/archive/cache-test.jpg@320w_320h_1c.webp";
  assert.equal(isCoverLoaded(url), false);
  markCoverLoaded(url);
  assert.equal(isCoverLoaded(url), true);
  assert.equal(isCoverFailed(url, 1000), false);

  markCoverFailed(url, 1000);
  assert.equal(isCoverLoaded(url), false);
  assert.equal(isCoverFailed(url, 1000 + 299_999), true);
  assert.equal(isCoverFailed(url, 1000 + 300_000), false, "expired failure is cleared automatically");

  const first = waitCoverRetry(url, 15);
  const second = waitCoverRetry(url, 15);
  assert.equal(first, second, "concurrent retries for the same cover URL are coalesced");
  await first;
  resetCoverImageCache();
});

test("今日精选的按钮叠在整卡点击区上面，空白处仍能点整张卡", () => {
  const css = readFileSync(new URL("../ui/styles/home.css", import.meta.url), "utf8");
  const copy = /\.home-spotlight-copy \{([^}]*)\}/.exec(css)![1];
  assert.match(copy, /z-index: var\(--ds-z-content\)/);
  assert.match(copy, /pointer-events: none/);
  assert.match(css, /\.home-spotlight-actions \{[^}]*pointer-events: auto/);
});
