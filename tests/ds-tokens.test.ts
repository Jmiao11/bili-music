import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

type Theme = "dark" | "light" | "dynamic" | "image";
type Color = { name: string; value: string | Record<Theme, string> };
const { color, color: { imageLightOverrides } } = JSON.parse(readFileSync(new URL("../docs/design/system/tokens.json", import.meta.url), "utf8")) as {
  color: { tokens: Color[]; imageLightOverrides: Record<string, string> };
};
const cssFile = new URL("../ui/styles/ds-tokens.css", import.meta.url);
const css = readFileSync(cssFile, "utf8");

test("design CSS is byte-identical to generator output", () => {
  const script = fileURLToPath(new URL("../scripts/design/generate-ds-tokens.ts", import.meta.url));
  execFileSync(process.execPath, [script, "--check"], { stdio: "pipe" });
});

test("uses pink by default and defines the base control tokens", () => {
  const root = css.match(/^:root \{([^}]+)\}/m)?.[1] ?? "";
  for (const [name, value] of Object.entries({
    "accent": "#f28bae", "row": "44px", "cover-w": "51px", "cover-h": "32px", "icon": "16px", "player": "62px", "touch": "44px", "listbox-max": "296px",
    "weight-500": "500", "weight-600": "600",
  })) {
    assert.ok(root.includes("--ds-" + name + ": " + value + ";"), name);
  }
});

test("each design color is declared in all five theme scopes", () => {
  const scopes = [
    [":root"],
    [':root[data-theme="light"]'],
    [':root[data-theme="dynamic"]'],
    [
      ':root[data-theme="image"]',
      ':root[data-theme="image"][data-image-scheme="dark"]',
      ':root[data-theme="image"] [data-image-region-scheme="dark"]',
      ':root[data-theme="image"] .mini-shell[data-image-scheme="dark"]',
    ],
    [
      ':root[data-theme="image"][data-image-scheme="light"]',
      ':root[data-theme="image"] [data-image-region-scheme="light"]',
      ':root[data-theme="image"] .mini-shell[data-image-scheme="light"]',
    ],
  ];
  const blocks = new Map([...css.matchAll(/^(:root[^\{]*)\{([^}]+)\}/gm)]
    .map(([, selectors, body]) => [selectors.trim(), body]));
  assert.equal(blocks.size, scopes.length);
  for (const [index, selectors] of scopes.entries()) {
    const body = blocks.get(selectors.join(",\n"));
    assert.ok(body, selectors.join(", "));
    for (const { name, value } of color.tokens) {
      const theme = (["dark", "light", "dynamic", "image", "light"] as const)[index];
      const override = index === 4
        ? imageLightOverrides[name]
        : undefined;
      const expected = override ?? (typeof value === "string" ? value : value[theme]);
      assert.deepEqual(body.match(new RegExp("^  --ds-" + name + ": .+;$", "gm")),
        ["  --ds-" + name + ": " + expected + ";"]);
    }
  }
});

function luminance(hex: string) {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const [r, g, b] = hex.slice(1).match(/../g)!.map(pair => {
    const channel = parseInt(pair, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test("design text has at least 4.5:1 contrast on air and paper in dark and light", () => {
  for (const theme of ["dark", "light"] as const) {
    const colorLuminance = (name: string) => {
      const value = color.tokens.find(token => token.name === name)!.value;
      return luminance(typeof value === "string" ? value : value[theme]);
    };
    for (const text of ["text", "text-2", "text-3"]) {
      for (const surface of ["air", "paper"]) {
        const pair = [colorLuminance(text), colorLuminance(surface)];
        const ratio = (Math.max(...pair) + 0.05) / (Math.min(...pair) + 0.05);
        assert.ok(ratio >= 4.5, theme + " " + text + " / " + surface + ": " + ratio.toFixed(3) + ":1");
      }
    }
  }
});
