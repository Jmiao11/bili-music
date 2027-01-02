import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import { TRACK_COLUMN_DEFAULTS } from "../ui/features/tracks/track-column-state.ts";
import type { TrackColumnWidths } from "../ui/features/tracks/track-column-state.ts";
const css = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
const tracks = readFileSync(new URL("../ui/styles/tracks.css", import.meta.url), "utf8");
// Evaluate the actual CSS arithmetic, not a second implementation of the fitting policy.
function arithmetic(expression: string, width = 0): number {
  return vm.runInNewContext(expression.replaceAll("calc(", "(").replaceAll("px", "").replace(/([\d.]+)cqi/g, (_, share: string) => String(Number(share) * width / 100)), {
    min: Math.min, max: Math.max, clamp: (lo: number, n: number, hi: number) => Math.max(lo, Math.min(n, hi)),
  }) as number;
}
const columns = ["uploader", "pages", "added", "plays", "pubdate", "duration"] as const;
type Column = typeof columns[number];
/** 固定部分：序号 28、封面 51+12、喜欢 36、更多 36、左右内边距 4+6。 */
const CHROME = 28 + 63 + 36 + 36 + 10;
function fit(preferences: Readonly<TrackColumnWidths>, width: number, shown: readonly Column[]) {
  const vars: Record<string, string> = { "--ds-space-3": "12px" };
  for (const key of ["uploader", "pages", "added", "plays", "duration"] as const) vars[`--track-${key}-width`] = preferences[key] + "px";
  const resolve = (text: string) => text.replace(/var\((--[\w-]+)(?:, [^()]+)?\)/g, (_, key: string) => vars[key]);
  const fixed = Object.fromEntries(columns.filter(key => key === "duration" || shown.includes(key)).map(key => {
    const owner = key === "duration" ? "\n\\.track-surface" : `\n\\.has-${key}-column`;
    const formula = tracks.match(new RegExp(owner + ` \\{[^}]*--c-${key}: ([^;]+);`))![1];
    return [key, arithmetic(resolve(formula), width)];
  }));
  return { ...fixed, title: width - CHROME - Object.values(fixed).reduce((sum, value) => sum + value, 0) } as Partial<Record<Column, number>> & { title: number };
}
const collapsed = (width: number) => [...tracks.matchAll(/@container track-list-surface \(width <= (\d+)px\) \{([\s\S]*?)\n  \}/g)]
  .filter(match => width <= Number(match[1])).map(match => match[2]).join("\n");

test("shared CSS gives the spare width to the title and caps each fixed column independently", () => {
  assert.deepEqual(fit(TRACK_COLUMN_DEFAULTS, 1100, ["uploader", "added"]), { uploader: 144, added: 100, duration: 68, title: 1100 - CHROME - 312 });
  assert.deepEqual(fit(TRACK_COLUMN_DEFAULTS, 1100, ["uploader", "pages", "plays", "pubdate"]), { uploader: 144, pages: 76, plays: 84, pubdate: 92, duration: 68, title: 1100 - CHROME - 464 });
  const saved = Object.freeze({ title: 600, uploader: 320, pages: 120, added: 160, plays: 120, duration: 100 });
  const wide = fit(saved, 2200, columns);
  assert.deepEqual([wide.uploader, wide.pages, wide.added, wide.plays, wide.duration], [332, 132, 172, 132, 112]);
  const narrow = fit(saved, 700, ["uploader", "pages", "plays"]);
  assert.deepEqual([narrow.uploader, narrow.pages, narrow.plays, narrow.duration], [700 * .16 + 12, 700 * .09 + 12, 700 * .12 + 12, 700 * .08 + 12]);
});

test("narrow lists drop dates first, then the uploader, so the title keeps a readable width", () => {
  assert.equal(collapsed(781), "");
  assert.match(collapsed(780), /\.track-added[^{]*\.track-pubdate[^{]*\{ display: none; \}/);
  assert.doesNotMatch(collapsed(700), /\.track-uploader/);
  assert.match(collapsed(640), /\.track-uploader/);
  assert.ok(fit(TRACK_COLUMN_DEFAULTS, 781, ["uploader", "pages", "added"]).title >= 200);
  assert.ok(fit(TRACK_COLUMN_DEFAULTS, 641, ["uploader", "pages"]).title >= 160);
  assert.ok(fit(TRACK_COLUMN_DEFAULTS, 480, ["pages"]).title >= 160);
});
test("打开队列后，搜索表头和行在歌名被挤掉前一起改成两行布局", () => {
  const limit = Number(tracks.match(/@container track-list-surface \(width > (\d+)px\) \{\s*\.track-columns, \.track-row \{/)?.[1]);
  assert.ok(limit >= 344 && limit < 536, "最小窗口宽侧栏用两行，600px 竖屏平板仍用多列");
  const firstWide = fit(TRACK_COLUMN_DEFAULTS, limit + 1, ["pages", "plays"]);
  assert.ok(firstWide.title >= 112, "还需留出滚动条、标题内边距和悬停按钮");
});

test("the image mask keeps a continuous zero-to-ninety-five mapping", () => {
  const main = css.match(/\.window-background-overlay \{ display: block; background: rgba\(12, 12, 12, (.*)\); \}/)![1];
  for (const [value, expected] of [[0, 0], [20, .275], [40, .55], [70, .55 + 30 * .4 / 55], [95, .95]]) {
    assert.ok(Math.abs(arithmetic(main.replaceAll("var(--background-dim)", String(value / 100))) - expected) < 1e-9);
  }
  assert.ok(Math.abs(arithmetic(main.replaceAll("var(--background-dim)", "0.399999")) - arithmetic(main.replaceAll("var(--background-dim)", "0.400001"))) < .00001);
});
