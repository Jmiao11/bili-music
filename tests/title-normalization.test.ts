import assert from "node:assert/strict";
import { test } from "node:test";
import { displaySongTitle, normalizeDisplayTitle } from "../ui/shared/track-utils.ts";
import { libraryFilterTerms, libraryTitleParts, matchesLibraryTerms } from "../ui/features/library/library-entry.ts";
import { parseDisplayTitle } from "../ui/features/home/discover-content.ts";
import { computeVirtualRange } from "../ui/features/tracks/virtual-window.ts";

test("normalizeDisplayTitle converts only Unicode Mathematical Alphanumeric Symbols U+1D400-U+1D7FF", () => {
  // Bold, Italic, Script, Fraktur, Sans-Serif, Monospace, Bold Digits
  assert.equal(normalizeDisplayTitle("𝐀𝐁𝐂 𝑎𝑏𝑐 𝓢𝓬𝓻𝓲𝓹𝓽 𝔉𝔯𝔞𝔨𝔱𝔲𝔯 𝚂𝚊𝚗𝚜 𝟏𝟐𝟑"), "ABC abc Script Fraktur Sans 123");
  assert.equal(normalizeDisplayTitle("𝐋𝐨-𝐅𝐢 𝐁𝐞𝐚𝐭𝐬 𝟐𝟎𝟐𝟔"), "Lo-Fi Beats 2026");

  // Other Unicode characters MUST remain untouched
  const untouched = [
    "ＡＢＣ１２３", // fullwidth ASCII
    "①②③ ²³ ½", // circled, superscripts, vulgar fractions
    "ﬁﬂ ﬀ", // Latin ligatures
    "夜曲・星屑カフェ", // CJK + katakana + middle dot
    "Café naïve résumé 🎵✨", // accented Latin + emoji
    "ℝ ℂ ℕ ℤ", // Letterlike Symbols (U+2100–U+214F, outside U+1D400–U+1D7FF)
  ];
  for (const sample of untouched) {
    assert.equal(normalizeDisplayTitle(sample), sample, `must not alter: ${sample}`);
  }
});

test("in-library search matches mathematical alphanumeric titles without mutating raw titles", () => {
  const rawTitle = "𝐋𝐨𝐯𝐞 𝐒𝐨𝐧𝐠 夜曲";
  const terms = libraryFilterTerms("love song");
  assert.equal(matchesLibraryTerms(terms, rawTitle, "作者"), true);
  const parts = libraryTitleParts(rawTitle, terms);
  assert.equal(parts.map(part => part.text).join(""), "Love Song 夜曲");
  assert.equal(parts.some(part => part.match && part.text.toLowerCase() === "love"), true);
  assert.equal(rawTitle, "𝐋𝐨𝐯𝐞 𝐒𝐨𝐧𝐠 夜曲");
});

test("home discover parseDisplayTitle normalizes mathematical alphanumeric titles", () => {
  const parsed = parseDisplayTitle("【Official MV】𝐌𝐢𝐝𝐧𝐢𝐠𝐡𝐭 𝐃𝐫𝐞𝐚𝐦", "UP主");
  assert.equal(parsed.title, "Midnight Dream");
});

test("computeVirtualRange returns null below threshold or without viewport height and windows 1500 rows", () => {
  const makeHost = (scrollTop: number, clientHeight: number) => ({
    scrollTop,
    clientHeight,
    querySelector: () => null,
    getBoundingClientRect: () => ({ top: 0, height: 0 }),
  }) as unknown as HTMLElement;

  const small = makeHost(0, 500);
  assert.equal(computeVirtualRange(small, small, 80), null);
  const zeroHeight = makeHost(0, 0);
  assert.equal(computeVirtualRange(zeroHeight, zeroHeight, 1500), null);

  const topHost = makeHost(0, 600);
  const winTop = computeVirtualRange(topHost, topHost, 1500)!;
  assert.ok(winTop);
  assert.equal(winTop.start, 0);
  assert.ok(winTop.end > 20 && winTop.end < 50, `expected small window at top, got end=${winTop.end}`);

  const midHost = makeHost(48 * 500, 600);
  const winMid = computeVirtualRange(midHost, midHost, 1500)!;
  assert.ok(winMid);
  assert.equal(winMid.rowHeight, 48);
  assert.equal(winMid.start, 488);
  assert.ok(winMid.end > 510 && winMid.end < 550);
});

test("MV labels stay out of displayed song names and remain available to matching", () => {
  const raw = "希林娜依·高《没有人会来》官方MV";
  assert.equal(displaySongTitle(raw), "希林娜依·高《没有人会来》");
  assert.equal(normalizeDisplayTitle(raw), raw);
  assert.equal(displaySongTitle("没有人会来 (Official MV)"), "没有人会来");
  assert.equal(displaySongTitle("【MV】没有人会来"), "没有人会来");
  assert.equal(displaySongTitle("AMV / MVision"), "AMV / MVision");
  assert.equal(displaySongTitle("MV"), "MV");
  assert.deepEqual(parseDisplayTitle(raw).tags, ["MV"]);
});
