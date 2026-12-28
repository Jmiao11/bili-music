import { GRID_HEIGHT, GRID_WIDTH, MAIN_FIELD, renderCoverField, rgbToOklab, extractDynamicPalette as extractDynamicPaletteNative } from "../ui/features/settings/dynamic-background.ts";
import { sourceSlice } from "./helpers/source-slice.ts";
import assert from "node:assert/strict";
import { readFileSync } from "./helpers/module-syntax.ts";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(path.join(import.meta.dirname, "../ui/features/settings/dynamic-background.ts"), "utf8");
const colors = vm.createContext({});
vm.runInContext(sourceSlice(source, "ui/features/settings/dynamic-background.ts", null, "function initializeDynamicBackground"), colors);
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
type Area = [number[], number];
const artwork = (...areas: Area[]) => new Uint8ClampedArray(areas.flatMap(([rgb, count]) =>
  Array.from({ length: count }, () => [...rgb, 255]).flat()));
const decode = (result: unknown): number[][] => plain(result).map((color: string) => {
  const channels = color.match(/\d+/g);
  if (channels === null) throw new Error("Palette color has no channels");
  return channels.map(Number);
});
const palette = (...areas: Area[]): number[][] => decode(colors.extractDynamicPalette(artwork(...areas)));
const extract = (pixels: Uint8ClampedArray, width?: number, height?: number): number[][] =>
  decode(colors.extractDynamicPalette(pixels, width, height));
const close = (actual: number, expected: number, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected}`);
function oklch(rgb: number[]) {
  const [lightness, a, b] = colors.rgbToOklab(rgb[0], rgb[1], rgb[2]) as [number, number, number];
  return { lightness, chroma: Math.sqrt(a * a + b * b), hue: ((Math.atan2(b, a) * 180 / Math.PI) + 360) % 360 };
}
function image(width: number, height: number, pixel: (x: number, y: number) => number[]): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b, a = 255] = pixel(x, y);
    const index = (y * width + x) * 4;
    pixels[index] = r; pixels[index + 1] = g; pixels[index + 2] = b; pixels[index + 3] = a;
  }
  return pixels;
}
const luminance = (rgb: readonly number[]) => rgb.reduce((sum, value, index) => {
  const n = value / 255;
  return sum + (n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][index];
}, 0);
const contrast = (a: readonly number[], b: readonly number[]) =>
  (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);

test("RGB to HSL converts primaries, secondary colors and achromatic endpoints", () => {
  for (const [rgb, hsl] of [
    [[255, 0, 0], [0, 1, 0.5]], [[0, 255, 0], [120, 1, 0.5]], [[0, 0, 255], [240, 1, 0.5]],
    [[255, 255, 0], [60, 1, 0.5]], [[0, 255, 255], [180, 1, 0.5]], [[255, 0, 255], [300, 1, 0.5]],
    [[0, 0, 0], [0, 0, 0]], [[255, 255, 255], [0, 0, 1]], [[128, 128, 128], [0, 0, 128 / 255]],
  ]) colors.rgbToHsl(rgb).forEach((value: number, index: number) => close(value, hsl[index]));
});

test("HSL to RGB converts known colors and wraps hue at both ends", () => {
  for (const [hsl, rgb] of [
    [[0, 1, 0.5], [255, 0, 0]], [[120, 1, 0.5], [0, 255, 0]], [[240, 1, 0.5], [0, 0, 255]],
    [[420, 1, 0.5], [255, 255, 0]], [[-60, 1, 0.5], [255, 0, 255]],
    [[180, 0, 0.5], [128, 128, 128]], [[60, 1, 0], [0, 0, 0]], [[60, 1, 1], [255, 255, 255]],
  ]) assert.deepEqual(plain(colors.hslToRgb(hsl)), rgb);
});

test("RGB HSL round trip preserves a color cube to within one channel step", () => {
  for (let r = 0; r <= 255; r += 17) {
    for (let g = 0; g <= 255; g += 17) {
      for (let b = 0; b <= 255; b += 17) {
        const rgb = [r, g, b];
        colors.hslToRgb(colors.rgbToHsl(rgb)).forEach((value: number, index: number) => close(value, rgb[index], 1));
      }
    }
  }
});

test("hue distance follows the short arc across the red seam", () => {
  assert.equal(colors.hueDistance(359, 1), 2);
  assert.equal(colors.hueDistance(10, 350), 20);
  assert.equal(colors.hueDistance(0, 180), 180);
  assert.equal(colors.hueDistance(0, 360), 0);
});

test("OKLab keeps the dominant hue when secondary hues compete", () => {
  const result = palette([[210, 25, 25], 400], [[110, 12, 12], 300], [[180, 48, 20], 200],
    [[20, 180, 20], 60], [[20, 20, 180], 40]);
  assert.equal(result.length, 1);
  close(colors.hueDistance(oklch(result[0]).hue, oklch([210, 25, 25]).hue), 0, 3);
});

test("single-hue artwork keeps one accent at the mapped lightness", () => {
  const result = palette([[230, 40, 40], 4096]);
  assert.equal(result.length, 1);
  const [primary] = result.map(oklch);
  close(colors.hueDistance(primary.hue, oklch([230, 40, 40]).hue), 0, 3);
  close(primary.lightness, .34, .01);
  assert.ok(primary.chroma >= .055 && primary.chroma <= .135);
});

test("gray, black-white and empty samples use neutral dark gray", () => {
  const gray = palette([[110, 110, 110], 900], [[112, 111, 110], 100]);
  assert.deepEqual(gray, [[24, 24, 24]]);
  assert.deepEqual(palette([[0, 0, 0], 512], [[255, 255, 255], 512]), gray);
  assert.deepEqual(palette(), gray);
});

test("muted chromatic artwork preserves OKLCH hue inside the mapping envelope", () => {
  const original = oklch([170, 110, 90]);
  const [primary] = palette([[170, 110, 90], 4096]).map(oklch);
  close(colors.hueDistance(primary.hue, original.hue), 0, 3);
  assert.ok(primary.chroma >= .055 && primary.chroma <= .135);
  close(primary.lightness, .34, .01);
});

/** 动态主题主界面和播放页的最终像素。 */
function dynamicField(pixel: (x: number, y: number) => number[], scheme: "main" | "dynamic" = "main") {
  const pixels = new Uint8ClampedArray(MAIN_FIELD.width * MAIN_FIELD.height * 4);
  renderCoverField(image(GRID_WIDTH, GRID_HEIGHT, pixel), scheme, pixels, MAIN_FIELD);
  return Array.from({ length: pixels.length / 4 }, (_, i) => {
    const rgb = [...pixels.slice(i * 4, i * 4 + 3)], [lightness, a, b] = rgbToOklab(rgb[0], rgb[1], rgb[2]);
    return { rgb, lightness, a, b, chroma: Math.hypot(a, b), hue: (Math.atan2(b, a) * 180 / Math.PI + 360) % 360 };
  });
}

const SCHEMES = ["main", "dynamic"] as const;
const half = (left: number[], right: number[]) => (x: number) => x < GRID_WIDTH / 2 ? left : right;

test("封面左右各有主色时，两边的光保留各自的颜色，任何封面都没有硬边", () => {
  const { width } = MAIN_FIELD, row = 10 * width, red = [230, 56, 84], blue = [32, 110, 224];
  for (const [left, right] of [[red, blue], [blue, red]]) {
    const field = dynamicField(half(left, right)), near = field[row + 14].hue, far = field[row + width - 15].hue;
    assert.ok(colors.hueDistance(near, oklch(left).hue) < 32 && colors.hueDistance(far, oklch(right).hue) < 32, `${near} / ${far}`);
    assert.ok(colors.hueDistance(near, far) >= 55);
  }
  for (const scheme of SCHEMES) for (const pixel of [half([255, 20, 175], [0, 240, 255]), half([255, 255, 255], [0, 0, 0]), half([227, 36, 89], [245, 245, 245]), half([40, 190, 200], [250, 150, 60])]) {
    const points = dynamicField(pixel, scheme);
    points.forEach(({ lightness, a, b, chroma }, i) => {
      assert.ok(chroma < .16, `${scheme}: ${chroma}`);
      for (const j of [i % width ? i - 1 : i, i >= width ? i - width : i]) {
        assert.ok(Math.hypot(lightness - points[j].lightness, a - points[j].a, b - points[j].b) < .016, `${scheme}: ${i} → ${j}`);
      }
    });
  }
});

test("纯色和黑白封面也有光感：光心和暗处拉开，暗处不发黑", () => {
  for (const pixel of [half([0, 0, 0], [255, 255, 255]), () => [80, 160, 205], () => [250, 200, 40]]) {
    const levels = dynamicField(pixel).map(({ rgb }) => luminance(rgb));
    assert.ok(Math.max(...levels) / Math.min(...levels) > 2.2, String(pixel));
    assert.ok(Math.min(...levels) > .022);
  }
});

test("黑白封面用靛蓝到藕紫，零星的肤色和字幕不会把它染成灰褐", () => {
  const portrait = (x: number, y: number) => x > 16 && x < 19 && y > 6 && y < 17 ? [205, 160, 135] : x < 12 ? [225, 224, 222] : [60, 59, 60];
  for (const pixel of [half([0, 0, 0], [255, 255, 255]), () => [128, 128, 128], portrait]) for (const scheme of SCHEMES) {
    for (const { hue, chroma } of dynamicField(pixel, scheme)) assert.ok(hue > 250 && hue < 325 && chroma > .02 && chroma < .08, `${hue} ${chroma}`);
  }
});

test("橙、黄、棕封面换成酒红，黄绿换成墨绿，不出现土黄、橄榄和灰褐", () => {
  for (const scheme of SCHEMES) {
    for (const rgb of [[250, 120, 30], [250, 200, 40], [255, 255, 0], [120, 90, 60], [200, 160, 110]]) for (const { hue, chroma } of dynamicField(() => rgb, scheme)) {
      assert.ok(hue > 280 || hue < 30, `${rgb}: ${hue}`);
      assert.ok(chroma > .03, `${rgb}: ${chroma}`);
    }
    for (const rgb of [[152, 218, 64], [70, 140, 60]]) assert.ok(dynamicField(() => rgb, scheme).every(({ hue }) => hue > 150 && hue < 260), String(rgb));
  }
});

test("任何封面的光心都亮得起来，又不超过文字看得清的上限", () => {
  for (const scheme of SCHEMES) for (const color of [[255, 252, 248], [0, 0, 0], [0, 0, 255], [230, 40, 40], [0, 255, 200], [90, 220, 60], [250, 200, 40]]) {
    const peak = Math.max(...dynamicField(x => x % 9 < 5 ? color : [255 - color[0], color[1], color[2]], scheme).map(({ rgb }) => luminance(rgb)));
    assert.ok(peak > .06 && peak < .106, `${scheme} ${color}: ${peak}`);
  }
});

test("OKLab conversion and aspect-preserving sample dimensions are deterministic", () => {
  const white = colors.rgbToOklab(255, 255, 255) as number[];
  const black = colors.rgbToOklab(0, 0, 0) as number[];
  const red = oklch([255, 0, 0]);
  close(white[0], 1, 1e-3); close(white[1], 0, 1e-3); close(white[2], 0, 1e-3);
  close(black[0], 0, 1e-3); close(black[1], 0, 1e-3); close(black[2], 0, 1e-3);
  assert.ok(red.chroma > .2 && red.hue > 20 && red.hue < 40);
  assert.deepEqual(plain(colors.sampleDimensions(640, 400)), { width: 64, height: 40 });
  assert.deepEqual(plain(colors.sampleDimensions(400, 640)), { width: 40, height: 64 });
  assert.deepEqual(plain(colors.sampleDimensions(0, 0)), { width: 64, height: 64 });
});

test("representative artwork keeps the core hue or falls back to neutral gray", () => {
  const yellow = [245, 220, 40];
  const yellowHue = oklch(yellow).hue;
  const cases: { name: string; pixels: Uint8ClampedArray; accept: (color: ReturnType<typeof oklch>) => boolean }[] = [
    { name: "blue sky with yellow subtitles", pixels: image(64, 40, (x, y) => y < 6 || y >= 34 ? yellow : [35, 110, 220]), accept: color => color.hue > 180 && color.hue < 300 },
    { name: "pink artwork with yellow subtitles", pixels: image(64, 40, (x, y) => y < 6 || y >= 34 ? yellow : [235, 110, 165]), accept: color => color.hue > 300 || color.hue < 25 },
    { name: "dark scene with centered gold light", pixels: image(64, 40, (x, y) => Math.hypot(x - 32, y - 20) < 12 ? [240, 190, 60] : [18, 18, 22]), accept: color => color.hue > 60 && color.hue < 110 },
  ];
  for (const example of cases) {
    const primary = oklch(extract(example.pixels, 64, 40)[0]);
    assert.ok(example.accept(primary), `${example.name}: ${primary.hue}`);
  }
  assert.ok(colors.hueDistance(oklch(extract(cases[0].pixels, 64, 40)[0]).hue, yellowHue) > 35);
  assert.ok(colors.hueDistance(oklch(extract(cases[1].pixels, 64, 40)[0]).hue, yellowHue) > 35);
  const ink = extract(image(64, 40, (x, y) => {
    if (y >= 36) return yellow;
    const value = 40 + ((x + y) % 20);
    return [value, value + 3, value + 8];
  }), 64, 40);
  assert.deepEqual(ink, [[24, 24, 24]]);
  const bars = extract(image(64, 40, (_x, y) => y < 8 || y >= 32 ? [0, 0, 0] : [35, 110, 220]), 64, 40);
  const barsPrimary = oklch(bars[0]);
  assert.ok(barsPrimary.hue > 180 && barsPrimary.hue < 300);
  assert.ok(barsPrimary.chroma > .06);
});

test("64x40 and 64x64 palette extraction averages below 8ms after warmup", () => {
  for (const [width, height] of [[64, 40], [64, 64]] as const) {
    const pixels = image(width, height, (x, y) => [35, 110 + (x % 60), 220 - (y % 30)]);
    for (let i = 0; i < 10; i++) extractDynamicPaletteNative(pixels, width, height);
    const started = performance.now();
    for (let i = 0; i < 20; i++) extractDynamicPaletteNative(pixels, width, height);
    const average = (performance.now() - started) / 20;
    assert.ok(average < 8, `${width}x${height}: ${average.toFixed(3)}ms`);
  }
});

test("dominant color extraction is deterministic including tied quantized populations", () => {
  const samples: Area[] = [[[216,30,75],200],[[22,150,210],200],[[190,170,30],200]];
  const first = palette(...samples);
  for(let i=0;i<5;i++) assert.deepEqual(palette(...samples), first);
  assert.equal(first.length, 1);
  assert.deepEqual(plain(colors.extractDynamicPalette(new Uint8ClampedArray())), ["rgb(24, 24, 24)"]);
});
