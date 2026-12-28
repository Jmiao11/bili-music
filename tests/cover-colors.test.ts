import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { STRIP, STRIP_GRID, renderCoverStrip } from "../ui/features/playback/cover-colors.ts";
import {
  averageOklab, coverTone, effectiveImageMask, GRID_HEIGHT, GRID_WIDTH, linearToSrgb, MAIN_FIELD, oklabToLinearRgb, relativeLuminance, renderCoverField, rgbToOklab, toneColor,
} from "../ui/features/settings/dynamic-background.ts";
import { ACCENT_COLORS, initialSettingsState } from "../ui/features/settings/settings-state.ts";

type Rgb = readonly number[];
type Theme = "dark" | "light" | "dynamic" | "image";
const { color } = JSON.parse(readFileSync(new URL("../docs/design/system/tokens.json", import.meta.url), "utf8")) as {
  color: { tokens: { name: string; value: string | Record<Theme, string> }[]; imageLightOverrides: Record<string, string> };
};
const raw = (name: string, theme: Theme) => {
  const value = color.tokens.find(token => token.name === name)!.value;
  return typeof value === "string" ? value : value[theme];
};
/** 把令牌颜色叠到给定底色上，返回实际看到的颜色。 */
function over(value: string, background: Rgb): Rgb {
  if (value.startsWith("#")) return value.slice(1).match(/../g)!.map(pair => parseInt(pair, 16));
  const [r, g, b, a] = value.match(/[\d.]+/g)!.map(Number);
  return [r, g, b].map((channel, index) => channel * a + background[index] * (1 - a));
}
function contrast(first: Rgb, second: Rgb): number {
  const [a, b] = [first, second].map(([r, g, b]) => relativeLuminance(r, g, b));
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
const channels = (value: string): Rgb => value.match(/\d+/g)!.map(Number);
function mixOklab(first: Rgb, second: Rgb, weight: number): Rgb {
  const a = rgbToOklab(first[0], first[1], first[2]), b = rgbToOklab(second[0], second[1], second[2]);
  const [l, m, n] = a.map((value, index) => value * weight + b[index] * (1 - weight));
  return oklabToLinearRgb(l, m, n).map(value => Math.min(1, Math.max(0, linearToSrgb(value))) * 255);
}
const covers: Rgb[] = [];
for (let r = 0; r <= 255; r += 85) for (let g = 0; g <= 255; g += 85) for (let b = 0; b <= 255; b += 85) covers.push([r, g, b]);
const solid = (cover: Rgb, count: number) => new Uint8ClampedArray(Array.from({ length: count }, () => [...cover, 255]).flat());
const tone = (cover: Rgb, scheme: "light" | "dark") => channels(toneColor(averageOklab(solid(cover, 1)), scheme));
/** 动态主题的播放栏和浮层。 */
const deepTone = (cover: Rgb) => channels(toneColor(coverTone(solid(cover, GRID_WIDTH * GRID_HEIGHT), GRID_WIDTH), "deep"));
/** 正文三档和强调色在底图、卡片、悬停、选中和在播行上都够清楚。 */
function assertDynamicReadable(field: Rgb, label: string): void {
  assertReadable("dynamic", field, label);
  const layer = (name: string, under = field) => over(raw(name, "dynamic"), under);
  const playing = Object.values(ACCENT_COLORS).map(({ accent }) => over(accent, field).map((value, index) => value * .09 + field[index] * .91));
  for (const surface of [layer("paper"), layer("paper-2"), layer("hover"), layer("sel"), layer("sel", layer("paper")), ...playing, ...playing.map(row => layer("hover", row))]) {
    assertReadable("dynamic", surface, `${label} ${surface}`, ["text", "text-2", "text-3"]);
  }
}

/** 强调色文字：深色由 accent 提亮，动态由 accent 压暗，浅色用预设值。 */
const accents = (theme: Theme): Rgb[] => Object.values(ACCENT_COLORS).map(({ accent, ink }) => {
  if (theme === "light") return over(ink, [0, 0, 0]);
  const [, share, end] = raw("ink", theme).match(/(\d+)%, #(fff|000)/)!;
  return mixOklab(over(accent, [0, 0, 0]), end === "fff" ? [255, 255, 255] : [0, 0, 0], Number(share) / 100);
});
function assertReadable(theme: Theme, surface: Rgb, label: string, names = ["text", "text-2", "text-3", "danger"]) {
  for (const ink of accents(theme)) if (names.includes("text")) assert.ok(contrast(ink, surface) >= 4.5, `${label} ink ${ink}: ${contrast(ink, surface).toFixed(2)}`);
  for (const name of names) {
    const ratio = contrast(over(raw(name, theme), surface), surface);
    assert.ok(ratio >= 4.5, `${label} ${name}: ${ratio.toFixed(2)}`);
  }
}

test("body text keeps 4.5:1 on every surface layer in dark and light", () => {
  for (const theme of ["dark", "light"] as const) {
    const air = over(raw("air", theme), [0, 0, 0]);
    for (const surface of ["air", "paper", "quiet"]) assertReadable(theme, over(raw(surface, theme), air), `${theme} ${surface}`);
    const [, share, base] = raw("floating-base", theme).match(/(\d+)%, (#[0-9a-f]{6})/)!;
    for (const cover of covers) {
      assertReadable(theme, mixOklab(tone(cover, theme), over(base, [0, 0, 0]), Number(share) / 100), `${theme} floating ${cover}`);
    }
  }
});

test("body text keeps 4.5:1 over any cover in the dynamic theme and over any image at the default mask", () => {
  for (const cover of covers) {
    const pixels = new Uint8ClampedArray(MAIN_FIELD.width * MAIN_FIELD.height * 4);
    renderCoverField(solid(cover, GRID_WIDTH * GRID_HEIGHT), "main", pixels, MAIN_FIELD);
    for (let index = 0; index < pixels.length; index += 4 * 97) assertDynamicReadable([...pixels.slice(index, index + 3)], `dynamic ${cover}`);
    const [, share, base] = raw("floating-base", "dynamic").match(/(\d+)%, (#[0-9a-f]{6})/)!;
    assertReadable("dynamic", mixOklab(deepTone(cover), over(base, [0, 0, 0]), Number(share) / 100), `dynamic floating ${cover}`);
  }
  const { backgroundDim } = initialSettingsState();
  for (const [scheme, theme, mask, worst] of [["dark", "image", 12, 255], ["light", "light", 250, 0]] as const) {
    const alpha = effectiveImageMask(backgroundDim, scheme), background = [0, 1, 2].map(() => mask * alpha + worst * (1 - alpha));
    const paper = scheme === "light" ? color.imageLightOverrides.paper : raw("paper", theme);
    for (const surface of [background, over(paper, background)]) assertReadable(theme, surface, `image ${scheme}`);
  }
});

test("the immersive field keeps its lightness range and text contrast whatever the cover looks like", () => {
  const split = (first: Rgb, second: Rgb) => new Uint8ClampedArray(Array.from({ length: GRID_WIDTH * GRID_HEIGHT },
    (_, index) => [...(index % GRID_WIDTH < GRID_WIDTH / 2 ? first : second), 255]).flat());
  for (const grid of [split([0, 0, 0], [255, 255, 255]), split([255, 0, 0], [0, 0, 255]), split([255, 240, 0], [0, 255, 200]), solid([255, 255, 255], GRID_WIDTH * GRID_HEIGHT)]) {
    for (const [scheme, low, high] of [["light", .905, .95], ["dark", .29, .43], ["main", .885, .985], ["dynamic", .885, .985]] as const) {
      const pixels = new Uint8ClampedArray(MAIN_FIELD.width * MAIN_FIELD.height * 4);
      renderCoverField(grid, scheme, pixels, MAIN_FIELD);
      for (let index = 0; index < pixels.length; index += 4 * 97) {
        const surface = [...pixels.slice(index, index + 3)];
        const lightness = rgbToOklab(surface[0], surface[1], surface[2])[0];
        assert.ok(lightness > low - .015 && lightness < high + .015, `${scheme} ${lightness}`);
        if (scheme === "main") assertDynamicReadable(surface, "field main");
        else assertReadable(scheme, surface, `field ${scheme}`, ["immersive-text-2", "immersive-text-3"]);
      }
    }
  }
});

test("封面延伸底图右侧的文字对比度和封面无关，深浅由封面或固定深底决定", () => {
  const { width, height } = STRIP_GRID;
  const halves = (first: Rgb, second: Rgb) => new Uint8ClampedArray(Array.from({ length: width * height },
    (_, index) => [...(index % 9 < 5 ? first : second), 255]).flat());
  const grids = [...covers.filter((_, index) => index % 5 === 0).map(cover => solid(cover, width * height)), halves([0, 0, 0], [255, 255, 255]), halves([255, 240, 0], [0, 60, 255])];
  const pixels = new Uint8ClampedArray(STRIP.width * STRIP.height * 4);
  for (const grid of grids) for (const strip of ["dark", "cover"] as const) {
    const ink = renderCoverStrip(grid, strip, pixels);
    if (strip === "dark") assert.equal(ink, "light");
    const text: Rgb = ink === "light" ? [255, 255, 255] : over(raw("text", "light"), [0, 0, 0]);
    for (let y = 0; y < STRIP.height; y += 23) for (let x = Math.ceil(STRIP.width * .45); x < STRIP.width; x += 41) {
      const at = (y * STRIP.width + x) * 4, ratio = contrast(text, [...pixels.slice(at, at + 3)]);
      assert.ok(ratio >= 4.5, `${strip} ${ink} ${x}: ${ratio.toFixed(2)}`);
    }
  }
  assert.equal(renderCoverStrip(solid([250, 250, 250], width * height), "cover", pixels), "dark");
  assert.equal(renderCoverStrip(solid([20, 30, 60], width * height), "cover", pixels), "light");
});
