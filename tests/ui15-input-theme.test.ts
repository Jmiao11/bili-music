import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const css = read("../ui/styles.css");
const tokens = read("../ui/styles/tokens.css");

function rules(source: string) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  return Array.from(text.matchAll(/([^{}]+)\{([^{}]+)\}/g), ([, selector, body]) => ({
    selector: selector.trim(),
    declarations: Object.fromEntries(Array.from(body.matchAll(/([\w-]+)\s*:\s*([^;]+)(?:;|$)/g),
      ([, name, value]) => [name, value.trim()])),
  }));
}

test("search and settings text fields draw their background and full focus border only on the frame", () => {
  const styles = rules(css + "\n" + read("../ui/styles/ds-components.css"));
  const bare = styles.find(({ declarations }) =>
    declarations["border-color"] === "var(--input-border)" && declarations["background-color"] === "var(--input)");
  assert.ok(bare);
  assert.match(bare.selector, /^:root\[data-theme="image"\].*textarea, select\)$/);
  const exclusions = /:not\(:where\(([^)]+)\)\)/.exec(bare.selector)?.[1].split(/\s*,\s*/) ?? [];

  const shell = read("../ui/app/components/AppShell.vue");
  const trackTable = read("../ui/features/tracks/components/TrackTable.vue");
  assert.match(trackTable, /<LibraryFilterBar\b/);
  for (const name of ["playlists", "recent", "favorites", "collection"]) {
    const start = shell.indexOf('id="view-' + name + '"');
    const page = shell.slice(start, shell.indexOf("\n        </section>", start));
    assert.match(page, /<LibraryFilterBar\b|filter-placeholder="/, name);
    if (name === "playlists") assert.equal((page.match(/<LibraryFilterBar\b|filter-placeholder="/g) ?? []).length, 2, "directory and detail");
  }
  const library = read("../ui/features/library/components/LibraryFilterBar.vue");
  const search = read("../ui/features/search/components/SearchForm.vue");
  const textField = read("../ui/shared/DsTextField.vue");
  const settingsFields = read("../ui/features/settings/components/SettingsAiSection.vue") + "\n" + read("../ui/features/settings/components/SettingsSyncSection.vue");
  assert.match(library, /class="ds-input ds-input--pill[^"]*"[\s\S]*?<input class="library-filter-input"/);
  assert.match(search, /class="search-field ds-input[^"]*"[\s\S]*?<input id="search-keyword"/);
  assert.match(textField, /class="ds-input ds-body"[^>]*>[\s\S]*?<input\b/);
  const inputs = Array.from(settingsFields.matchAll(/<DsTextField\b[^>]+?\btype="(?:text|url|password)"[^>]*>/g), ([input]) => input);
  assert.equal(inputs.length, 7);

  for (const selector of [".ds-input", ".ds-input input"]) assert.ok(exclusions.includes(selector), selector);
  const outer = styles.find(({ selector }) => selector === "#app .ds-input, .ds-select");
  assert.equal(outer?.declarations.background, "var(--ds-hover)");
  assert.equal(outer?.declarations["box-shadow"], "inset 0 0 0 1px var(--ds-field-line)");
  assert.ok(outer && !Object.keys(outer.declarations).some(name => /^border-(?:top|right|bottom|left)/.test(name)));
  const inner = styles.find(({ selector }) => selector.startsWith("#app .ds-input > input,"));
  assert.equal(inner?.declarations.background, "transparent");
  assert.equal(inner?.declarations.border, "0");
  assert.equal(inner?.declarations["box-shadow"], "none");
  assert.ok(inner && !Object.keys(inner.declarations).some(name => /^background-(?:color|image)$|^border-(?:bottom|top|left|right|width|color|style)/.test(name)));
  const focus = styles.find(({ selector }) => selector.includes(".ds-input:not(.search-field > input):focus-within"));
  assert.match(focus?.declarations["box-shadow"] ?? "", /^inset 0 0 0 1px var\(--ds-ink\), 0 0 0 3px color-mix\(/);
  assert.ok(!styles.some(({ selector, declarations }) =>
    /data-theme|data-image-(?:region-)?scheme/.test(selector) && selector.endsWith(".ds-input input") &&
    Object.keys(declarations).some(name => /^(?:background|border)(?:-|$)/.test(name))));
});

test("compound comment and search fields keep keyboard focus on their frames", () => {
  const styles = rules(css);
  const ring = styles.find(rule => rule.selector.includes("textarea, summary") && rule.selector.endsWith(":focus-visible"))!;
  for (const input of [".ds-input > input", ".comment-form > textarea", ".lyrics-search-field > input", ".header-search-field > input"]) {
    assert.ok(ring.selector.split(":not(:where(")[1].includes(input), input);
  }
  assert.equal(styles.find(rule => rule.selector === ".comment-form:focus-within")?.declarations["border-color"], "var(--imm-accent)");
  assert.equal(styles.find(rule => rule.selector.endsWith(".comment-form textarea"))?.declarations.outline, "0");
});

test("image and dynamic surface tokens use neutral channels with explicit accent and cover exceptions", () => {
  const themed = rules(tokens + "\n" + css).filter(({ selector }) =>
    /\[data-theme="(?:image|dynamic)"\]/.test(selector));
  const permitted = /^(?:--cover-(?:pink|blue|coral|teal|purple|green)|--accent(?:-.+)?|--danger|--text(?:[123]|-[123])?|--play-(?:bg|fg)|--on-(?:accent|danger)|--track-row-active-text|--segment-selected-text|--primary-bg)$/;
  const names = new Set<string>();
  for (const { selector, declarations } of themed) for (const [name, value] of Object.entries(declarations)) {
    if (!name.startsWith("--") || permitted.test(name)) continue;
    names.add(name);
    const rgb = [...value.matchAll(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/g)]
      .map(match => match.slice(1).map(Number));
    for (const [hex] of value.matchAll(/#[\da-f]{3,8}\b/gi)) {
      const digits = hex.slice(1);
      rgb.push(digits.length <= 4 ? [...digits.slice(0, 3)].map(x => parseInt(x + x, 16)) :
        [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16)));
    }
    if (name === "--image-mask-color") rgb.push(value.split(",").map(Number));
    for (const channels of rgb) assert.ok(Math.max(...channels) - Math.min(...channels) <= 2,
      selector + " " + name + ": " + value);
    if (name === "--option-bg") assert.match(value, /^#[0-9a-f]{6}$/i);
    if (value.includes("var(--cover-color")) assert.match(value, /var\(--cover-color, var\(--root\)\) (?:10|[0-9])%/);
  }
  for (const token of ["root", "line", "line2", "input", "search-bg", "surface", "floating-surface", "segments-bg",
    "track-badge-bg", "track-badge-hover", "track-row-hover", "track-row-active", "option-bg"]) {
    assert.ok(names.has("--" + token), token);
  }
  assert.doesNotMatch(tokens + css, /#(?:303640|2b3840|1b252b|1d232c)|rgba?\(\s*(?:20,\s*26,\s*35|23,\s*28,\s*45|22,\s*24,\s*28)\b/i);
});

const stickyRules = css.slice(css.indexOf(":root #app .library-search-view {"), css.indexOf(".library-filter-empty {"));

test("sticky library covering layers use an opaque clipped background without backdrop blur", () => {
  assert.doesNotMatch(stickyRules, /backdrop-filter\s*:|--library-sticky-opacity/);
  assert.match(stickyRules, /\.library-sticky-backdrop \{[^}]*inset: 0;[^}]*clip-path: inset\(0\);[^}]*background: var\(--root\);/);
  assert.match(css, /\.library-sticky-image \{[^}]*background: var\(--app-background\) center \/ cover no-repeat, #0a0a0b;/);
});

test("sticky library headers span both content gutters without changing control alignment", () => {
  assert.match(stickyRules, /--sticky-side-inset: 20px;[^}]*padding-inline: var\(--sticky-side-inset\);/);
  assert.match(stickyRules, /width: auto;[^}]*margin-inline: calc\(-1 \* var\(--sticky-side-inset\)\);[^}]*padding-inline: calc\(var\(--space-3\) \+ var\(--sticky-side-inset\)\);/);
});

test("sticky backdrop renders unconditionally while only its separator depends on scroll-state", () => {
  assert.doesNotMatch(stickyRules, /\.library-sticky-backdrop \{[^}]*visibility\s*:\s*hidden/);
  assert.match(stickyRules, /\.library-sticky-backdrop::after \{[^}]*inset: auto 0 0;[^}]*height: 1px;[^}]*visibility: hidden;/);
  const scrollStateBlocks = [...stickyRules.matchAll(/@container\s+[^{]*scroll-state\([^)]*\)\s*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/g)].map(match => match[1]);
  assert.ok(scrollStateBlocks.length > 0, "expected a scroll-state container query for the sticky separator");
  for (const block of scrollStateBlocks) {
    assert.doesNotMatch(block, /\.library-sticky-backdrop\s*\{/, "backdrop style must not be gated by scroll-state");
    assert.match(block, /\.library-sticky-backdrop::after\s*\{[^}]*visibility\s*:\s*visible;/);
  }
});

test("every backdrop-filter declaration in styles.css and mini.css has an identical -webkit-backdrop-filter pair", () => {
  const miniCss = read("../ui/mini.css");
  const normalizeValue = (value: string) => value.trim().replace(/\s+/g, " ");
  let pairedRules = 0;
  for (const [file, source] of [["ui/styles.css", css], ["ui/mini.css", miniCss]] as const) {
    const clean = source.replace(/\/\*[\s\S]*?\*\//g, "");
    const stack: { header: string; own: string }[] = [{ header: "", own: "" }];
    let pending = "";
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (ch === "{") {
        stack.push({ header: pending.trim(), own: "" });
        pending = "";
      } else if (ch === "}") {
        const block = stack.pop();
        if (!block) continue;
        block.own += pending;
        pending = "";
        const standard: string[] = [];
        const prefixed: string[] = [];
        for (const decl of block.own.split(";")) {
          const match = decl.trim().match(/^(-webkit-backdrop-filter|backdrop-filter)\s*:\s*(.+)$/i);
          if (!match) continue;
          const prop = match[1].toLowerCase();
          const val = normalizeValue(match[2]);
          if (prop === "backdrop-filter") standard.push(val);
          else prefixed.push(val);
        }
        if (standard.length || prefixed.length) {
          pairedRules++;
          assert.deepEqual(
            standard,
            prefixed,
            `${file} rule "${block.header}" must pair backdrop-filter and -webkit-backdrop-filter with identical values`,
          );
        }
      } else if (ch === ";") {
        stack[stack.length - 1].own += pending + ";";
        pending = "";
      } else {
        pending += ch;
      }
    }
  }
  assert.ok(pairedRules > 0, "expected paired backdrop-filter rules to be verified");
});
