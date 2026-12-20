import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import { TRACK_COLUMN_DEFAULTS } from "../ui/features/tracks/track-column-state.ts";
import type { TrackColumnWidths } from "../ui/features/tracks/track-column-state.ts";
const css = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
const fitBlock = css.slice(css.indexOf("/* UI-12 fit:"), css.indexOf("/* Thresholds include", css.indexOf("/* UI-12 fit:")));
// Evaluate the actual CSS arithmetic, not a second implementation of the fitting policy.
function arithmetic(expression: string, width = 0): number {
  return vm.runInNewContext(expression.replaceAll("calc(", "(").replaceAll("px", "").replaceAll("100cqi", String(width)).replaceAll("100%", String(width)), {
    min: Math.min, max: Math.max, clamp: (lo: number, n: number, hi: number) => Math.max(lo, Math.min(n, hi)),
  }) as number;
}
type FitMode = "library" | "libraryPages" | "plays" | "playsPages" | "search" | "searchPages";
function fit(preferences: Readonly<TrackColumnWidths>, width: number, mode: FitMode = "plays") {
  const pagesStart = fitBlock.indexOf("\n:root #app .track-surface.has-pages-column >");
  const playsStart = fitBlock.indexOf("\n:root #app .track-surface.has-plays-column >");
  const playsPagesStart = fitBlock.indexOf("\n:root #app .track-surface.has-pages-column.has-plays-column >");
  const pubdateStart = fitBlock.indexOf("\n:root #app .track-surface.has-plays-column.has-pubdate-column >");
  const searchPagesStart = fitBlock.indexOf("\n:root #app .track-surface.has-pages-column.has-plays-column.has-pubdate-column >");
  const recentStart = fitBlock.indexOf("\n:root #app .track-surface:has");
  const blocks = new Map([
    ["pages", fitBlock.slice(pagesStart, playsStart)],
    ["plays", fitBlock.slice(playsStart, playsPagesStart)],
    ["pagesPlays", fitBlock.slice(playsPagesStart, pubdateStart)],
    ["pubdate", fitBlock.slice(pubdateStart, searchPagesStart)],
    ["searchPages", fitBlock.slice(searchPagesStart, recentStart)],
  ]);
  const vars: Record<string, string> = { "--track-cover-size": "32px" };
  for (const m of fitBlock.slice(0, pagesStart).matchAll(/(--[\w-]+): ([^;]+);/g)) vars[m[1]] = m[2];
  const applied = mode === "libraryPages" ? ["pages"] : mode === "plays" ? ["plays"] : mode === "playsPages" ? ["pages", "plays", "pagesPlays"] : mode === "search" ? ["plays", "pubdate"] : mode === "searchPages" ? ["pages", "plays", "pagesPlays", "pubdate", "searchPages"] : [];
  for (const name of applied) {
    for (const m of blocks.get(name)!.matchAll(/(--[\w-]+): ([^;]+);/g)) vars[m[1]] = m[2];
  }
  for (const key of ["uploader", "pages", "plays", "duration"] as const) vars[`--track-${key}-width`] = preferences[key] + "px";
  const resolve = (text: string): string => text.replace(/var\((--[\w-]+)(?:, ([^()]+))?\)/g, (_, key: string, fallback: string) => resolve(vars[key] ?? fallback));
  const fixedKeys = mode.startsWith("search") ? ["plays", "pubdate", "duration"] : mode.startsWith("plays") ? ["plays", "duration"] : ["duration"];
  if (mode.endsWith("Pages")) fixedKeys.unshift("pages");
  const fixed = Object.fromEntries(fixedKeys.map(key => [key, arithmetic(resolve(vars["--fit-" + key]), width)]));
  const title = width - arithmetic(resolve(vars["--fit-chrome"])) - Object.values(fixed).reduce((sum, value) => sum + value, 0);
  return { title, ...fixed };
}
test("shared CSS keeps a 200px elastic title and caps each fixed column independently", () => {
  const saved = Object.freeze({ title: 600, uploader: 320, pages: 120, plays: 120, duration: 100 });
  const titleOnly = fit(saved, 1200, "search");
  assert.equal(titleOnly.plays, 120);
  assert.equal(titleOnly.pubdate, 92);
  assert.equal(titleOnly.duration, 100);
  assert.equal(titleOnly.title, 1200 - 120 - 120 - 92 - 100);
  const narrow = fit(saved, 580, "search");
  assert.ok(Math.abs(narrow.title - 200) < 1e-6);
  const ratios = [[narrow.plays, 64, 56], [narrow.duration, 56, 44]].map(([value, min, capacity]) => (value - min) / capacity);
  assert.ok(ratios.every(r => r >= 0 && r <= 1 && Math.abs(r - ratios[0]) < 1e-6));
  const library = fit(TRACK_COLUMN_DEFAULTS, 900, "library");
  assert.equal(library.duration, 72);
  assert.equal("plays" in library, false);
  assert.equal("pubdate" in library, false);
  assert.equal("pages" in library, false);
  assert.equal(library.title, 900 - 96 - 72);
  const libraryPages = fit(TRACK_COLUMN_DEFAULTS, 900, "libraryPages");
  assert.equal(libraryPages.pages, 72);
  assert.equal(libraryPages.duration, 72);
  assert.equal(libraryPages.title, 900 - 108 - 72 - 72);
  const searchPages = fit(saved, 1400, "searchPages");
  assert.equal(searchPages.pages, 120);
  assert.equal(searchPages.plays, 120);
  assert.equal(searchPages.pubdate, 92);
  assert.equal(searchPages.duration, 100);
  assert.equal(searchPages.title, 1400 - 132 - 120 - 120 - 92 - 100);
});
test("main and mini image masks share continuous zero-to-ninety-five mapping", () => {
  const main = css.match(/\.window-background-overlay \{ display: block; background: rgba\(12, 12, 12, (.*)\); \}/)![1];
  const mini = readFileSync(new URL("../ui/mini.css", import.meta.url), "utf8").match(/background: rgba\(12,12,12,(min.*)\); pointer-events: none/)![1];
  for (const [value, expected] of [[0, 0], [20, .275], [40, .55], [70, .55 + 30 * .4 / 55], [95, .95]]) {
    for (const expression of [main, mini]) assert.ok(Math.abs(arithmetic(expression.replaceAll("var(--background-dim)", String(value / 100))) - expected) < 1e-9);
  }
  assert.ok(Math.abs(arithmetic(main.replaceAll("var(--background-dim)", "0.399999")) - arithmetic(main.replaceAll("var(--background-dim)", "0.400001"))) < .00001);
});
