import { sourceSlice } from "./helpers/source-slice.ts";
import assert from "node:assert/strict";
import { readFileSync } from "./helpers/module-syntax.ts";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { isVideoFault } from "../ui/shared/track-utils.ts";
import { environmentFailure } from "../ui/features/playback/playback-policy.ts";

const source = readFileSync(path.join(import.meta.dirname, "../ui/features/playback/playback-core.ts"), "utf8");
const trackUtilsSource = readFileSync(path.join(import.meta.dirname, "../ui/shared/track-utils.ts"), "utf8");
const functionSource = sourceSlice(trackUtilsSource, "ui/shared/track-utils.ts", "function playbackFailureMessage(", "function isBvId(");
assert.ok(functionSource.includes("function playbackFailureMessage"));

const context = vm.createContext({});
vm.runInContext(
  `${functionSource}\nglobalThis.playbackFailureMessage = playbackFailureMessage;\nglobalThis.unavailableTrackReason = unavailableTrackReason;`,
  context,
);
const classify = context.playbackFailureMessage;
const unavailableReason = context.unavailableTrackReason;
const contract: { keyword: string; sampleError: string; playbackMessage: string; unavailable: boolean; matchTarget: string }[] = JSON.parse(readFileSync(path.join(import.meta.dirname, "playback-error-contract.json"), "utf8"));

test("shared error contract covers every frontend keyword and classification", () => {
  const frontendKeywords = [...functionSource.matchAll(/message\.includes\("([^"]+)"\)/g)]
    .map((match) => match[1]);
  frontendKeywords.push("audio resolution was cancelled");
  assert.ok(source.includes('String(error).includes("audio resolution was cancelled")'));
  assert.deepEqual(
    [...new Set(frontendKeywords)].sort(),
    contract.map((entry) => entry.keyword).sort(),
  );
  for (const entry of contract) {
    const actual = classify(entry.sampleError);
    assert.equal(actual, entry.playbackMessage, entry.keyword);
    assert.equal(Boolean(unavailableReason(entry.sampleError)), entry.unavailable, entry.keyword);
    assert.ok((entry.matchTarget === "playbackMessage" ? actual : entry.sampleError).includes(entry.keyword));
  }
});

test("all-disabled pages use the chosen message without marking the video unavailable", () => {
  const error = new Error("all pages disabled by user");
  assert.equal(classify(error), "该视频的分P都已设为不想听");
  assert.equal(unavailableReason(error), "");
});

test("deleted, private, and permission business codes share the unavailable message", () => {
  const errors = [
    new Error("Bilibili view failed with code 62002: 稿件不可见"),
    "Bilibili view failed with code -404: 啥都木有",
    "Bilibili playurl failed with code -403: 访问权限不足",
  ];
  for (const error of errors) {
    assert.equal(classify(error), "该视频已被删除或设为私密");
    assert.equal(classify(error, true), "该分P已被删除或设为私密");
  }
});

test("missing or unsupported audio responses report no playable audio", () => {
  const errors = [
    "Bilibili playurl response has no data.dash.audio",
    "Bilibili playurl response data.dash.audio is empty",
    "no browser-playable AAC audio stream found in data.dash.audio; ids: 30216, 30232",
    "Bilibili playurl response has no data.dash.audio; durl fallback unavailable: Bilibili playurl response has no data.durl",
    "all durl URLs failed probe: durl stream is not MP4 (unsupported container)",
  ];
  for (const error of errors) {
    assert.equal(classify(error), "该视频没有可播放的音频");
    assert.equal(classify(error, true), "该分P没有可播放的音频");
  }
});

test("probe, request, and HTTP 412 failures report a temporary source outage", () => {
  const errors = [
    "all audio URLs for id 30232 failed probe: audio URL probe request failed: error sending request for url (https://...)",
    "audio URL probe returned HTTP 502 Bad Gateway",
    "Bilibili view returned HTTP 412",
    "Bilibili view request failed: connection closed",
  ];
  for (const error of errors) {
    assert.equal(classify(error), "音频源暂时连不上");
    assert.equal(classify(error, true), "音频源暂时连不上");
  }
});

test("unmatched errors keep the generic video or page subject", () => {
  const errors = [
    "Bilibili view response has no cid",
    "yt-dlp returned invalid audio metadata: stream result line is missing",
  ];
  for (const error of errors) {
    assert.equal(classify(error), "该视频无法播放");
    assert.equal(classify(error, true), "该分P无法播放");
  }
});

test("Error, string, null, undefined, and hostile objects never break classification", () => {
  const inputs = [
    new Error("Bilibili view returned HTTP 412"),
    "Bilibili playurl response has no data.dash.audio",
    null,
    undefined,
    { toString() { throw new Error("broken toString"); } },
  ];
  for (const input of inputs) {
    assert.doesNotThrow(() => classify(input));
  }
  assert.equal(classify(null), "该视频无法播放");
  assert.equal(classify(undefined, true), "该分P无法播放");
});

test("only permanent playback failures produce an unavailable-track reason", () => {
  assert.equal(
    unavailableReason("Bilibili view failed with code 62002: 稿件不可见"),
    "该视频已被删除或设为私密",
  );
  assert.equal(
    unavailableReason("Bilibili playurl response has no data.dash.audio"),
    "该视频没有可播放的音频",
  );
  assert.equal(unavailableReason("Bilibili view returned HTTP 412"), "");
  assert.equal(unavailableReason("audio CDN host is not allowed: example.com"), "");
});

test("API outages keep the queue while ordinary CDN responses stay track-specific", () => {
  for (const status of [429, 503]) {
    assert.equal(environmentFailure(`audio URL probe returned HTTP ${status}`), "");
    assert.ok(environmentFailure(`Bilibili view returned HTTP ${status}`));
  }
  assert.match(environmentFailure("Bilibili rejected the WBI key request with HTTP 429"), /限制/);
  assert.match(environmentFailure("invalid WBI key response: empty"), /连不上/);
});

test("environment failures are separated from failures of the song itself", () => {
  for (const error of ["Bilibili view returned HTTP 412", "audio URL probe returned HTTP 412 Precondition Failed", "Bilibili view failed with code -412: 请求被拦截",
    "Bilibili asked the guest for v_voucher verification", "Bilibili rejected the cookie (HTTP 412). Export a fresh cookies.txt while logged in.",
    "yt-dlp request failed: timed out", "failed to fetch WBI keys: connection closed", "failed to read audio probe bytes: connection reset"]) assert.ok(environmentFailure(error), error);
  for (const error of ["Bilibili view failed with code -404: 啥都木有", "Bilibili playurl failed with code -403: 访问权限不足", "Bilibili playurl response has no data.dash.audio",
    "all audio URLs for id 30232 failed probe: audio URL probe returned HTTP 403 Forbidden", "yt-dlp was not found. Set YT_DLP_PATH or place yt-dlp beside the executable.",
    "Bilibili rejected the cookie (login required). Export a fresh cookies.txt while logged in.", "all pages disabled by user"]) assert.equal(environmentFailure(error), "", error);
});

test("只有视频自身的问题才不再推荐；断网、超时、受限和音源探测失败都不算", () => {
  for (const error of ["Bilibili view failed with code 62002: 稿件不可见", "Bilibili playurl failed with code 87007: 充电专属", "Bilibili playurl failed with code -10403: 地区限制",
    "Bilibili playurl response has no data.dash.audio"]) assert.equal(isVideoFault(error), true, error);
  for (const error of ["Bilibili view returned HTTP 412", "Bilibili view failed with code -412: 请求被拦截", "Bilibili view failed with code -352: 风控", "Bilibili asked the guest for v_voucher verification",
    "yt-dlp request failed: timed out", "failed to fetch WBI keys: connection closed", "all audio URLs for id 30232 failed probe: audio URL probe returned HTTP 502 Bad Gateway",
    "durl fallback unavailable: probe request failed", "audio CDN host is not allowed: example.com", "audio decode failed", "audio stream request failed",
    "yt-dlp was not found. Set YT_DLP_PATH", "all pages disabled by user", "说不清的错误"]) assert.equal(isVideoFault(error), false, error);
});
