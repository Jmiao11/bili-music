import { accentChannels } from "../ui/features/settings/settings-state.ts";
import { FIELD_WIDTH, FIELD_HEIGHT, renderDynamicArtwork, rgbToOklab, extractDominantColor, extractDynamicPalette as extractDynamicPaletteNative } from "../ui/features/settings/dynamic-background.ts";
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

function fieldLightness(pixels: Uint8ClampedArray): number[] {
  return Array.from({ length: pixels.length / 4 }, (_, i) => rgbToOklab(pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2])[0]);
}

test("ambient cover preserves spatial color distribution with smooth Gaussian falloff", () => {
  const split = image(64, 40, x => x < 32 ? [230, 56, 84] : [32, 168, 224]);
  const { pixels } = renderDynamicArtwork(split, 64, 40);
  const left = oklch([...pixels.slice((27 * FIELD_WIDTH + 14) * 4, (27 * FIELD_WIDTH + 14) * 4 + 3)]);
  const right = oklch([...pixels.slice((27 * FIELD_WIDTH + FIELD_WIDTH - 15) * 4, (27 * FIELD_WIDTH + FIELD_WIDTH - 15) * 4 + 3)]);
  assert.ok(colors.hueDistance(left.hue, right.hue) >= 60, `expected distinct left/right hues: ${left.hue} vs ${right.hue}`);
  assert.ok(left.chroma >= 0.045 && right.chroma >= 0.045, JSON.stringify({ left, right }));
  assert.deepEqual(pixels, renderDynamicArtwork(split, 64, 40).pixels);
});

test("ambient cover keeps chromatic richness without oversaturating neon covers", () => {
  const neon = image(64, 40, x => x < 32 ? [255, 20, 175] : [0, 240, 255]);
  const { pixels } = renderDynamicArtwork(neon, 64, 40);
  let maximum = 0, total = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [, a, b] = rgbToOklab(pixels[i], pixels[i + 1], pixels[i + 2]);
    const c = Math.hypot(a, b);
    total += c;
    maximum = Math.max(maximum, c);
  }
  const mean = total / (pixels.length / 4);
  assert.ok(mean >= 0.04 && maximum <= 0.16, JSON.stringify({ mean, maximum }));
});

test("clearly chromatic covers maintain vivid ambient chroma and WCAG >= 7:1 text contrast", () => {
  for (const color of [[0, 0, 255], [230, 40, 40], [170, 110, 90]]) {
    const cover = image(64, 40, () => color);
    const dominant = extractDominantColor(cover, 64, 40);
    assert.ok(dominant && dominant.chroma >= .08);
    const { pixels } = renderDynamicArtwork(cover, 64, 40);
    let total = 0, minimum = Infinity;
    for (let i = 0; i < pixels.length; i += 4) {
      const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
      const [, a, b] = rgbToOklab(rgb[0], rgb[1], rgb[2]);
      total += Math.hypot(a, b);
      minimum = Math.min(minimum, contrast([247, 249, 252], rgb));
    }
    const mean = total / (pixels.length / 4);
    assert.ok(mean >= .04, JSON.stringify({ color, mean }));
    assert.ok(minimum >= 7, JSON.stringify({ color, minimum }));
  }
});

test("ambient cover creates tonal depth between highlight and shadow regions while staying dark at edges", () => {
  const cover = image(64, 56, (x, y) => Math.hypot(x - 24, y - 18) < 15 ? [249, 200, 50] : [18, 22, 34]);
  const { pixels } = renderDynamicArtwork(cover, 64, 56);
  const lightness = fieldLightness(pixels);
  const sorted = [...lightness].sort((a, b) => a - b);
  const depth = sorted[Math.floor(sorted.length * 0.95)] - sorted[Math.floor(sorted.length * 0.05)];
  assert.ok(depth >= 0.08, String(depth));
  const bottomRight = lightness[lightness.length - 1];
  const upperGlow = lightness[16 * FIELD_WIDTH + 34];
  assert.ok(upperGlow > bottomRight, `${upperGlow} <= ${bottomRight}`);
});

test("monochrome and grayscale covers render sleek cool graphite depth instead of muddy tint", () => {
  const mono = image(64, 40, (x, y) => {
    const v = Math.round(24 + 210 * Math.exp(-5 * (((x / 63) - 0.4) ** 2 + ((y / 39) - 0.35) ** 2)));
    return [v, v, v];
  });
  const { pixels } = renderDynamicArtwork(mono, 64, 40);
  let maxChroma = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [, a, b] = rgbToOklab(pixels[i], pixels[i + 1], pixels[i + 2]);
    maxChroma = Math.max(maxChroma, Math.hypot(a, b));
  }
  const lightness = fieldLightness(pixels);
  const topMean = lightness.slice(0, FIELD_WIDTH * 12).reduce((s, v) => s + v, 0) / (FIELD_WIDTH * 12);
  const bottomMean = lightness.slice(-FIELD_WIDTH * 12).reduce((s, v) => s + v, 0) / (FIELD_WIDTH * 12);
  assert.ok(maxChroma <= 0.015, String(maxChroma));
  assert.ok(topMean > bottomMean, `${topMean} <= ${bottomMean}`);
});

test("bright, dark, pure-white and mixed covers adapt scrim opacity and preserve >= 7:1 text contrast", () => {
  const text = [247, 249, 252];
  const bright = renderDynamicArtwork(image(64, 40, () => [255, 252, 248]), 64, 40);
  const dark = renderDynamicArtwork(image(64, 40, () => [0, 0, 0]), 64, 40);
  const seam = renderDynamicArtwork(image(64, 40, x => x < 32 ? [250, 80, 0] : [0, 130, 220]), 64, 40);
  assert.ok(bright.opacity > dark.opacity, `${bright.opacity} <= ${dark.opacity}`);
  for (const { pixels } of [bright, dark, seam]) {
    let minimum = Infinity;
    for (let i = 0; i < pixels.length; i += 4) {
      const ratio = contrast(text, [...pixels.slice(i, i + 3)]);
      minimum = Math.min(minimum, ratio);
      assert.equal(pixels[i + 3], 255);
    }
    assert.ok(minimum >= 7, String(minimum));
  }
  const truncated = renderDynamicArtwork(new Uint8ClampedArray([255, 0, 0, 255]), 2, 2);
  assert.equal(Number.isFinite(truncated.opacity), true);
  assert.equal(truncated.pixels[3], 255);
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

test("64x40 and 64x64 palette extraction stays below 2ms after warmup", () => {
  for (const [width, height] of [[64, 40], [64, 64]] as const) {
    const pixels = image(width, height, (x, y) => [35, 110 + (x % 60), 220 - (y % 30)]);
    for (let i = 0; i < 10; i++) extractDynamicPaletteNative(pixels, width, height);
    const started = performance.now();
    for (let i = 0; i < 20; i++) extractDynamicPaletteNative(pixels, width, height);
    const average = (performance.now() - started) / 20;
    assert.ok(average < 2, `${width}x${height}: ${average.toFixed(3)}ms`);
  }
});

function paletteLuminance(rgb: number[]): number {
  return rgb.reduce((sum, value, index) => { const n = value / 255; return sum + (n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][index]; }, 0);
}


test("dominant color extraction is deterministic including tied quantized populations", () => {
  const samples: Area[] = [[[216,30,75],200],[[22,150,210],200],[[190,170,30],200]];
  const first = palette(...samples);
  for(let i=0;i<5;i++) assert.deepEqual(palette(...samples), first);
  assert.equal(first.length, 1);
  assert.deepEqual(plain(colors.extractDynamicPalette(new Uint8ClampedArray())), ["rgb(24, 24, 24)"]);
});


test("dynamic text tokens and all six accents meet contrast on palette and gray fallback extremes", () => {
  const css=readFileSync(path.join(import.meta.dirname,"../ui/styles/tokens.css"),"utf8");
  const rule=css.match(/:root\[data-theme="dynamic"\] \{([^}]+)\}/)![1];
  const text=["text","text2","text3","danger"].map(name=>{const hex=rule.match(new RegExp("--"+name+": #([0-9a-f]{6})"))![1];return [0,2,4].map(i=>parseInt(hex.slice(i,i+2),16));});
  const weight=Number(rule.match(/--accent-text: color-mix\(in srgb, var\(--accent\) (\d+)%/)![1])/100;
  const covers:number[][]=[];
  for(let r=0;r<=255;r+=51)for(let g=0;g<=255;g+=51)for(let b=0;b<=255;b+=51){
    const { pixels } = renderDynamicArtwork(artwork([[r,g,b],1]), 1, 1);
    covers.push([...pixels.slice(0, 3)]);
  }
  for(const accent of ["pink","blue","purple","green","orange","cyan"]){
    const rgb=accentChannels(accent,"dynamic");
    const foreground=[...text,rgb.map(v=>v*weight+255*(1-weight))];
    for(const background of [...covers,[24,24,24]]){
      const surface=background.map(v=>v*.955+255*.045);
      for(const color of foreground)assert.ok((paletteLuminance(color)+.05)/(paletteLuminance(surface)+.05)>=4.5,JSON.stringify({accent,color,surface}));
    }
  }
});

test("dynamic translucent inputs and glass surfaces keep text and placeholder contrast", () => {
  const tokens = readFileSync(path.join(import.meta.dirname, "../ui/styles/tokens.css"), "utf8");
  const css = readFileSync(path.join(import.meta.dirname, "../ui/styles.css"), "utf8");
  const dynamic = tokens.match(/:root\[data-theme="dynamic"\] \{([^}]+)\}/)![1];
  const alpha = Number(/--input:\s*rgba\(255, 255, 255, (\.\d+)\)/.exec(dynamic)![1]);
  const glassAlpha = Number(/--floating-surface: rgba\(24, 24, 24, (\.\d+)\)/.exec(css)![1]);
  const tint = Number(/--dynamic-glass: color-mix\(in srgb, var\(--cover-color, var\(--root\)\) (\d+)%,/.exec(css)![1]) / 100;
  const text = dynamic.match(/--text: #([a-f0-9]{6})/)![1].match(/../g)!.map(value => parseInt(value, 16));
  const text2 = [225, 230, 236];
  const { pixels: sampled } = renderDynamicArtwork(artwork([[39, 84, 37], 1]), 1, 1);
  const middle = ((FIELD_HEIGHT >> 1) * FIELD_WIDTH + (FIELD_WIDTH >> 1)) * 4;
  const background = [...sampled.slice(middle, middle + 3)];
  const input = background.map(value => 255 * alpha + value * (1 - alpha));
  const glass = background.map(value => 255 * tint + 24 * glassAlpha * (1 - tint) + value * (1 - glassAlpha) * (1 - tint));
  assert.ok(contrast(text, input) >= 7);
  assert.ok(contrast(text2, input) >= 4.5);
  assert.ok(contrast(text, glass) >= 7);
});
