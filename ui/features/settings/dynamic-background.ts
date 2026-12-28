import { isTouch } from "../../platform/viewport.ts";
import { installImageForegroundPort } from "./settings-state.ts";
import type { SettingsSnapshot } from "./settings-state.ts";
import { refreshPresentation } from "../../app/presentation-refresh.ts";
import { coverCandidates } from "../library/cover-art.ts";
type ImageAppearance = Pick<SettingsSnapshot, "theme" | "backgroundDim" | "background">;
const DYNAMIC_DEFAULT_PALETTE = ["rgb(24, 24, 24)"];
/** 动态主题的底图。 */
const MAIN_FIELD = { width: 160, height: 96 };
const SAMPLE_LONG_EDGE = 64;
const LOW_CHROMA_RATIO = .05;
const CENTER_FALLOFF = 1.4;
/** opacity 是跨窗载荷里的旧字段，色场自己控制明度，固定为 0。 */
type DynamicArtwork = Readonly<{ dataUrl: string; opacity: number }>;
type DynamicScene = Readonly<{ palette: readonly string[]; artwork: DynamicArtwork | null }>;
const DYNAMIC_FALLBACK: DynamicScene = { palette: DYNAMIC_DEFAULT_PALETTE, artwork: null };
type DynamicBackgroundPresentation = Readonly<{
  paused: boolean;
  front: number;
  palettes: readonly (readonly string[] | null)[];
  artworks?: readonly (DynamicArtwork | null)[];
}>;
let backgroundPresentation: DynamicBackgroundPresentation = { paused: false, front: 0, palettes: [null, null] };
function readDynamicBackgroundPresentation(): DynamicBackgroundPresentation { return backgroundPresentation; }
let backgroundListeners: Set<() => void> | null = null;
function subscribeDynamicBackground(listener: () => void): () => void { (backgroundListeners ??= new Set()).add(listener); return () => { backgroundListeners?.delete(listener); }; }
function updateBackdrop(fields: Partial<DynamicBackgroundPresentation>): void { backgroundPresentation = { ...backgroundPresentation, ...fields }; refreshPresentation(); for (const listener of backgroundListeners ?? []) listener(); }

// H 为角度，S / L 为 0–1；只在一次取色任务中转换，不参与逐帧动画。
function rgbToHsl(rgb: number[]) {
  const [r, g, b] = rgb.map((value) => value / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta === 0) return [0, 0, lightness];
  const hue = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [(hue * 60 + 360) % 360, delta / (1 - Math.abs(2 * lightness - 1)), lightness];
}

function hslToRgb([hue, saturation, lightness]: number[]) {
  const sector = ((hue % 360) + 360) % 360 / 60;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = chroma * (1 - Math.abs(sector % 2 - 1));
  const offset = lightness - chroma / 2;
  const rgb = sector < 1 ? [chroma, x, 0] : sector < 2 ? [x, chroma, 0]
    : sector < 3 ? [0, chroma, x] : sector < 4 ? [0, x, chroma]
      : sector < 5 ? [x, 0, chroma] : [chroma, 0, x];
  return rgb.map((value) => Math.round((value + offset) * 255));
}

function hueDistance(a: number, b: number) {
  const distance = Math.abs(a - b) % 360;
  return Math.min(distance, 360 - distance);
}

function srgbToLinear(value: number): number {
  const n = value / 255;
  return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
}

let linearChannelTable: Float64Array | undefined;
function linearChannelSamples(): Float64Array {
  return linearChannelTable ??= Float64Array.from({ length: 256 }, (_, value) => srgbToLinear(value));
}

function linearToSrgb(value: number): number {
  const v = Math.max(0, Math.min(1, value));
  return v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055;
}

type Oklab = readonly [number, number, number];

function rgbToOklab(r: number, g: number, b: number): Oklab {
  const linear = linearChannelSamples();
  return linearRgbToOklab(linear[r], linear[g], linear[b]);
}

function linearRgbToOklab(lr: number, lg: number, lb: number): Oklab {
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

function oklabToLinearRgb(lightness: number, a: number, b: number): [number, number, number] {
  const l_ = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = lightness - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

/** 界面用的代表色：明度固定，只取封面的色相，彩度封顶。三项依次为明度、彩度倍率、彩度上限。deep 两项给动态主题，和背景一样鲜。 */
const TONE_RANGE = { light: [.955, .55, .02], dark: [.285, .62, .038], deep: [.34, .85, .08], glowLight: [.885, .8, .046], glowDark: [.46, .95, .095], glowDeep: [.46, 1.1, .11] } as const;
function averageOklab(pixels: Uint8ClampedArray): readonly [number, number] {
  let a = 0, b = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const lab = rgbToOklab(pixels[i], pixels[i + 1], pixels[i + 2]);
    a += lab[1]; b += lab[2];
  }
  const count = pixels.length / 4 || 1;
  return [a / count, b / count];
}
function toneColor([a, b]: readonly [number, number], mode: keyof typeof TONE_RANGE): string {
  const [lightness, gain, cap] = TONE_RANGE[mode], chroma = Math.hypot(a, b);
  return oklchToRgb(lightness, Math.min(cap, chroma * gain), Math.atan2(b, a) * 180 / Math.PI);
}

function inGamut(rgb: readonly number[]): boolean {
  return rgb.every(value => value >= -1e-5 && value <= 1 + 1e-5);
}

function oklchToRgb(lightness: number, chroma: number, hue: number): string {
  const radians = hue * Math.PI / 180;
  let linear = oklabToLinearRgb(lightness, chroma * Math.cos(radians), chroma * Math.sin(radians));
  if (!inGamut(linear)) {
    let low = 0, high = chroma;
    for (let i = 0; i < 16; i++) {
      const mid = (low + high) / 2;
      const candidate = oklabToLinearRgb(lightness, mid * Math.cos(radians), mid * Math.sin(radians));
      if (inGamut(candidate)) low = mid; else high = mid;
    }
    linear = oklabToLinearRgb(lightness, low * Math.cos(radians), low * Math.sin(radians));
  }
  return `rgb(${linear.map(value => Math.round(linearToSrgb(value) * 255)).join(", ")})`;
}

function sampleDimensions(width: number, height: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: SAMPLE_LONG_EDGE, height: SAMPLE_LONG_EDGE };
  const scale = SAMPLE_LONG_EDGE / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function sizeCoverCanvas(canvas: HTMLCanvasElement, width: number, height: number): void {
  canvas.width = width;
  canvas.height = height;
}

type OklabCell = { weight: number; lightness: number; a: number; b: number };
type PaletteCandidate = { lightness: number; a: number; b: number; chroma: number; hue: number; score: number; key: number };

function extractDominantColor(pixels: Uint8ClampedArray | Uint8Array, width?: number, height?: number): PaletteCandidate | null {
  const pixelCount = Math.floor(pixels.length / 4);
  if (pixelCount === 0) return null;
  const explicit = width !== undefined && height !== undefined && width > 0 && height > 0;
  const sampleWidth = explicit ? Math.floor(width ?? 0) : Math.max(1, Math.round(Math.sqrt(pixelCount)));
  const sampleHeight = explicit ? Math.floor(height ?? 0) : sampleWidth;
  const cells = new Map<number, OklabCell>();
  let totalWeight = 0, validWeight = 0;
  for (let y = 0; y < sampleHeight; y++) {
    const ny = ((y + .5) / sampleHeight) * 2 - 1;
    for (let x = 0; x < sampleWidth; x++) {
      const index = (y * sampleWidth + x) * 4;
      if (index + 3 >= pixels.length) break;
      if (pixels[index + 3] < 128) continue;
      const nx = ((x + .5) / sampleWidth) * 2 - 1;
      const weight = Math.exp(-CENTER_FALLOFF * (nx * nx + ny * ny));
      totalWeight += weight;
      const [lightness, a, b] = rgbToOklab(pixels[index], pixels[index + 1], pixels[index + 2]);
      const chroma = Math.sqrt(a * a + b * b);
      if (lightness < .22 || chroma < .045) continue;
      validWeight += weight;
      const lightnessIndex = Math.min(5, Math.max(0, Math.floor(lightness * 6)));
      const aIndex = Math.min(9, Math.max(0, Math.floor((a + .4) / .08)));
      const bIndex = Math.min(9, Math.max(0, Math.floor((b + .4) / .08)));
      const key = (lightnessIndex * 10 + aIndex) * 10 + bIndex;
      const cell = cells.get(key) ?? { weight: 0, lightness: 0, a: 0, b: 0 };
      cell.weight += weight;
      cell.lightness += lightness * weight;
      cell.a += a * weight;
      cell.b += b * weight;
      cells.set(key, cell);
    }
  }
  if (!totalWeight || validWeight / totalWeight < LOW_CHROMA_RATIO) return null;
  const candidates: PaletteCandidate[] = [...cells.entries()].map(([key, cell]) => {
    const lightness = cell.lightness / cell.weight, a = cell.a / cell.weight, b = cell.b / cell.weight;
    const chroma = Math.sqrt(a * a + b * b);
    return {
      lightness, a, b, chroma,
      hue: (Math.atan2(b, a) * 180 / Math.PI + 360) % 360,
      score: (cell.weight / validWeight) * chroma ** 1.15,
      key,
    };
  }).sort((left, right) => right.score - left.score || left.lightness - right.lightness || left.a - right.a || left.b - right.b || left.key - right.key);
  return candidates[0];
}

/** 跨窗载荷仍只传一个代表色和整张底图。 */
function dominantPalette(primary: PaletteCandidate | null): string[] {
  if (!primary) return DYNAMIC_DEFAULT_PALETTE;
  const chroma = Math.min(.135, Math.max(.055, primary.chroma * .72));
  return [oklchToRgb(.34, chroma, primary.hue)];
}

function extractDynamicPalette(pixels: Uint8ClampedArray | Uint8Array, width?: number, height?: number): string[] {
  return dominantPalette(extractDominantColor(pixels, width, height));
}

type FieldScheme = "light" | "dark" | "main" | "dynamic";
/** 封面缩成 36×23 的网格再算颜色，放大由 paintField 完成。 */
const GRID_WIDTH = 36, GRID_HEIGHT = 23;
/** 沉浸页的明度下限、上限，彩度倍率、上限。 */
const FIELD_RANGE = { light: [.905, .95, .33, .0155], dark: [.29, .43, .85, .078] } as const;
/** 浅色只留一点点暖。 */
const FIELD_WARMTH = { light: [.0004, .003], dark: [0, 0] } as const;

type FieldSize = Readonly<{ width: number; height: number }>;

/** 长乘宽的盒式模糊，纵向半径按画面比例收小。 */
function blurField(channel: Float32Array, { width, height }: FieldSize, radius: number, vertical = Math.max(1, Math.round(radius * .7))) {
  const pass = new Float32Array(channel.length), output = new Float32Array(channel.length);
  const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += channel[y * width + clamp(x + k, width - 1)];
    pass[y * width + x] = sum / (2 * radius + 1);
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -vertical; k <= vertical; k++) sum += pass[clamp(y + k, height - 1) * width + x];
    output[y * width + x] = sum / (2 * vertical + 1);
  }
  return output;
}

function fieldLab(grid: Uint8ClampedArray): Float32Array[] {
  const count = grid.length / 4, lab = [new Float32Array(count), new Float32Array(count), new Float32Array(count)];
  for (let i = 0; i < count; i++) rgbToOklab(grid[i * 4], grid[i * 4 + 1], grid[i * 4 + 2]).forEach((value, channel) => { lab[channel][i] = value; });
  return lab;
}

/** 把 OKLab 小网格平滑放大成像素，带一点抖动，避免大面积渐变出现色带。已经化得很开的底图用线性插值，免得每格都有一小段平台。 */
function paintField(lab: readonly Float32Array[], from: FieldSize, to: FieldSize, output: Uint8ClampedArray, smooth = easeUnit): void {
  let noise = 91;
  for (let y = 0; y < to.height; y++) {
    const gridY = y / (to.height - 1) * (from.height - 1), top = Math.min(from.height - 2, Math.floor(gridY)), ty = smooth(gridY - top);
    for (let x = 0; x < to.width; x++) {
      const gridX = x / (to.width - 1) * (from.width - 1), left = Math.min(from.width - 2, Math.floor(gridX)), tx = smooth(gridX - left);
      const at = top * from.width + left;
      const sample = (channel: Float32Array) => (channel[at] * (1 - tx) + channel[at + 1] * tx) * (1 - ty)
        + (channel[at + from.width] * (1 - tx) + channel[at + from.width + 1] * tx) * ty;
      noise = noise * 16807 % 2147483647;
      const dither = noise / 2147483647 - .5;
      const index = (y * to.width + x) * 4;
      oklabToLinearRgb(sample(lab[0]), sample(lab[1]), sample(lab[2])).forEach((value, channel) => { output[index + channel] = linearToSrgb(value) * 255 + dither; });
      output[index + 3] = 255;
    }
  }
}

const DEGREES = 57.29577951308232;
function hueGap(a: number, b: number): number { return ((a - b + 540) % 360) - 180; }
function clampTo(value: number, min = 0, max = 1): number { return Math.max(min, Math.min(max, value)); }
function easeUnit(value: number): number { return value * value * (3 - 2 * value); }
type HueStops = readonly (readonly number[])[];
/** 按色相在各档之间平滑取值。 */
function alongHue(stops: HueStops, hue: number): number[] {
  let i = 1;
  while (i < stops.length - 1 && hue > stops[i][0]) i++;
  const from = stops[i - 1], to = stops[i], k = easeUnit(clampTo((hue - from[0]) / (to[0] - from[0])));
  return from.slice(1).map((value, index) => value + (to[index + 1] - value) * k);
}
/** 橙、黄压暗后发土，换成玫瑰和莓红；草木的黄绿换成翠绿。依次为原色相、目标色相、彩度倍率，104 度处直接分开。 */
const DEEP_HUE: HueStops = [[0, 0, 1], [30, 4, 1], [60, 6, 1], [90, -4, 1], [104, -10, .85], [104, 150, .75], [130, 162, .95], [160, 175, .95], [200, 214, 1], [260, 262, 1], [300, 300, 1], [360, 360, 1]];
/** 同是黄绿色相，亮的是阳光和字幕，按黄算；暗的是草木，按绿算。 */
function deepHue(level: number, a: number, b: number): number[] {
  const hue = (Math.atan2(b, a) * DEGREES + 360) % 360;
  return alongHue(DEEP_HUE, level > .84 && hue > 90 && hue < 116 ? 90 : hue);
}
/** 封面只有一种颜色时，另一侧偏向相邻色。 */
const SIDE_HUE: HueStops = [[0, -40], [40, -52], [150, 40], [210, 48], [262, 40], [300, 40], [345, -40], [360, -40]];
type CoverLights = Readonly<{ hue: number; side: number; chroma: number; left: boolean }>;
const INK: CoverLights = { hue: 268, side: 44, chroma: .058, left: true };

/** 找出封面的主色、副色和主色在哪一侧。互补色不当副色，避免混成灰褐。 */
function coverLights([levels, a, b]: readonly Float32Array[], width: number): CoverLights {
  const count = levels.length, bins = new Float64Array(36), hues = new Float32Array(count), weights = new Float32Array(count);
  let vivid = 0, total = 0;
  for (let i = 0; i < count; i++) {
    const chroma = Math.hypot(a[i], b[i]);
    const [angle, keep] = deepHue(levels[i], a[i], b[i]);
    hues[i] = (angle + 360) % 360;
    if (chroma < .035 || levels[i] < .16) continue;
    weights[i] = (chroma * keep) ** 1.3 * Math.min(1, levels[i] / .4);
    vivid++; total += chroma;
    for (let k = -2; k <= 2; k++) bins[(Math.floor(hues[i] / 10) + k + 36) % 36] += weights[i] * [1, .7, .3][Math.abs(k)];
  }
  // 黑白封面零星的肤色和字幕压暗后只剩灰褐，不取色，换成沉静的靛蓝到藕紫。
  if (vivid < count * .05) return INK;
  const peak = Math.max(...bins), main = bins.indexOf(peak) * 10 + 5;
  let second = main, best = 0;
  bins.forEach((value, i) => { if (value > best && Math.abs(hueGap(i * 10 + 5, main)) >= 30) { best = value; second = i * 10 + 5; } });
  const apart = Math.abs(hueGap(second, main));
  const use = apart < 24 ? 0 : clampTo((best / peak - .15) / .35) * clampTo((170 - apart) / 25);
  const side = alongHue(SIDE_HUE, main)[0] * (1 - use) + clampTo(hueGap(second, main), -110, 110) * use;
  const centre = (target: number) => {
    let x = 0, sum = 1e-9;
    for (let i = 0; i < count; i++) { const near = Math.exp(-((hueGap(hues[i], target) / 30) ** 2)) * weights[i]; x += near * (i % width) / (width - 1); sum += near; }
    return x / sum;
  };
  return {
    hue: main, side, left: use ? centre(main) <= centre(second) : centre(main) <= .55,
    chroma: .086 + .034 * clampTo((total / vivid - .05) / .1),
  };
}

/**
 * 封面做高斯模糊打底：留住它自己的色块和明暗，再压到文字看得清的亮度。
 * 模糊只在取色时算一次，存成小图，运行时没有滤镜。
 */
function paintDynamicField(grid: Uint8ClampedArray, size: FieldSize, output: Uint8ClampedArray, to: FieldSize): void {
  const { width, height } = size, count = width * height, lab = fieldLab(grid), lights = coverLights(lab, width), { hue, side, chroma, left } = lights;
  // 逐点换色在模糊之前做，相邻的颜色才能自然混开。
  for (let i = 0; i < count; i++) {
    const [angle, keep] = deepHue(lab[0][i], lab[1][i], lab[2][i]), strength = lights === INK ? 0 : Math.hypot(lab[1][i], lab[2][i]) * keep;
    lab[1][i] = Math.cos(angle / DEGREES) * strength;
    lab[2][i] = Math.sin(angle / DEGREES) * strength;
  }
  // 三次盒式模糊接近高斯。
  const blur = (channel: Float32Array) => blurField(channel, size, 3, 2);
  const [levels, coverA, coverB] = lab.map(channel => blur(blur(blur(channel))));
  const sorted = Float32Array.from(levels).sort(), dark = sorted[Math.floor(count * .04)], span = Math.max(.1, sorted[Math.floor(count * .96)] - dark);
  const mean = (channel: Float32Array) => channel.reduce((sum, value) => sum + value, 0) / count, midA = mean(coverA), midB = mean(coverB);
  const peak = Math.max(.03, ...coverA.map((value, i) => Math.hypot(value, coverB[i])));
  // 纯色封面自己没有层次，越平就越多地借用斜着透下来的光和邻近色。
  const plain = 1 - clampTo((span - .1 + 5 * mean(coverA.map((value, i) => Math.hypot(value - midA, coverB[i] - midB)))) / .2);
  for (let i = 0; i < count; i++) {
    const x = i % width / (width - 1), y = Math.floor(i / width) / (height - 1), drift = left ? x : 1 - x;
    const tint = (hue + side * (drift * .7 + y * .3) * (.35 + .65 * plain)) / DEGREES;
    let a = coverA[i] / peak, b = coverB[i] / peak;
    // 红绿相接会混出橄榄和棕色，这一段换成主色；没什么颜色的地方也补一点主色，不露灰。
    const muddy = Math.max(0, 1 - (hueGap(Math.atan2(b, a) * DEGREES, 68) / 48) ** 2), borrow = .45 * (1 - Math.hypot(a, b)) + plain;
    a += (Math.cos(tint) * .6 - a) * muddy + Math.cos(tint) * borrow;
    b += (Math.sin(tint) * .6 - b) * muddy + Math.sin(tint) * borrow;
    const beam = Math.exp(-(((drift - .15 - y * .25) / .5) ** 2 + (y / .75) ** 2)) + .75 * Math.exp(-(((drift - .95) / .4) ** 2 + ((y - .45) / .42) ** 2));
    const rise = clampTo((levels[i] - dark) / Math.max(.18, span) * .7 * (1 - plain) + beam * (.22 + .72 * plain) + .08);
    const reach = Math.hypot(a, b) || 1, strength = chroma * 1.2 * Math.min(1, reach) ** .4 * (.74 + .26 * rise);
    const level = .285 + .18 * rise, cell = [level, a / reach * strength, b / reach * strength] as const;
    // 同样的明度下绿和青更亮。按同一亮度的灰来定，文字对比度就和封面颜色无关。
    const [red, green, blue] = oklabToLinearRgb(...cell).map(value => clampTo(value)), even = Math.cbrt(level ** 3 / (.2126 * red + .7152 * green + .0722 * blue));
    cell.forEach((value, channel) => { lab[channel][i] = value * even; });
  }
  paintField(lab, size, to, output, value => value);
}

/** 动态主题里播放栏和浮层的代表色，和背景同一个主色。 */
function coverTone(grid: Uint8ClampedArray, width: number): readonly [number, number] {
  const { hue, side, chroma } = coverLights(fieldLab(grid), width), strength = chroma * .8;
  // 播放栏在画面下方，跟那里的光一样偏向副色一点。
  const angle = (hue + side * .4) / DEGREES;
  return [Math.cos(angle) * strength, Math.sin(angle) * strength];
}

function renderCoverField(grid: Uint8ClampedArray, scheme: FieldScheme, output: Uint8ClampedArray, to: FieldSize): void {
  const count = GRID_WIDTH * GRID_HEIGHT, size = { width: GRID_WIDTH, height: GRID_HEIGHT };
  if (scheme === "main" || scheme === "dynamic") return paintDynamicField(grid, size, output, to);
  const lab = fieldLab(grid).map(channel => blurField(blurField(blurField(channel, size, 4), size, 4), size, 4));
  const [low, high, gain, cap] = FIELD_RANGE[scheme], warmth = FIELD_WARMTH[scheme];
  const darkest = Math.min(...lab[0]), span = Math.max(.12, Math.max(...lab[0]) - darkest);
  for (let i = 0; i < count; i++) {
    const chroma = Math.hypot(lab[1][i], lab[2][i]) || 1e-6, ratio = Math.min(cap, chroma * gain) / chroma;
    lab[0][i] = low + (high - low) * (lab[0][i] - darkest) / span;
    lab[1][i] = lab[1][i] * ratio + warmth[0];
    lab[2][i] = lab[2][i] * ratio + warmth[1];
  }
  paintField(lab, size, to, output);
}

type DynamicThemeCommit = () => boolean;
let prepareDynamicThemePort: (() => Promise<DynamicThemeCommit | null>) | undefined;
let cancelDynamicThemePreparationPort: (() => void) | undefined;
function prepareDynamicTheme(): Promise<DynamicThemeCommit | null> { return prepareDynamicThemePort?.() ?? Promise.resolve(null); }
function cancelDynamicThemePreparation(): void { cancelDynamicThemePreparationPort?.(); }

function initializeDynamicBackground() {
  const root = document.documentElement;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let source = "";
  let cachedSource: string | null = null;
  let cachedScene = DYNAMIC_FALLBACK;
  let active = false;
  let version = 0;
  let loadingImage: HTMLImageElement | null = null;
  let loadTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTask: number | ReturnType<typeof setTimeout> | null = null;
  let front = 0;
  let pendingTheme: ((commit: DynamicThemeCommit | null) => void) | undefined;
  let preparedSource: string | undefined;

  function layerFields(frontIndex: number, scene: DynamicScene) {
    const palettes = [...backgroundPresentation.palettes];
    const artworks = [...(backgroundPresentation.artworks ?? [null, null])];
    palettes[frontIndex] = scene.palette;
    artworks[frontIndex] = scene.artwork;
    return { front: frontIndex, palettes, artworks };
  }

  function present(scene: DynamicScene) {
    if (!pendingTheme) {
      if (readDynamicArtwork() === scene.artwork && readDynamicPalette().every((color, index) => color === scene.palette[index]) && backgroundPresentation.palettes[front]) return;
      front = reducedMotion.matches || !backgroundPresentation.palettes[front] ? front : 1 - front;
      updateBackdrop(layerFields(front, scene));
      return;
    }
    const resolve = pendingTheme;
    const loadedSource = source;
    pendingTheme = undefined;
    resolve(() => {
      if (source !== loadedSource) return false;
      preparedSource = loadedSource;
      backgroundPresentation = { ...backgroundPresentation, ...layerFields(front, scene), paused: document.hidden };
      return true;
    });
  }

  function cancelSampling() {
    version++;
    if (loadTimer !== null) clearTimeout(loadTimer);
    loadTimer = null;
    if (idleTask !== null) {
      if (window.cancelIdleCallback) window.cancelIdleCallback(idleTask as number);
      else clearTimeout(idleTask);
      idleTask = null;
    }
    if (loadingImage) {
      loadingImage.onload = loadingImage.onerror = null;
      loadingImage.src = "";
      loadingImage = null;
    }
  }

  function refresh() {
    cancelSampling();
    if (!active && !pendingTheme) return;
    if (!source) {
      // 首次启用动态主题才初始化；空封面不覆盖已提取的颜色。
      if (pendingTheme || !backgroundPresentation.palettes[front]) present({ palette: readDynamicPalette(), artwork: readDynamicArtwork() });
      return;
    }
    if (source === cachedSource) {
      present(cachedScene);
      return;
    }
    const requested = source;
    const ticket = version;
    const primarySource = coverCandidates([{ key: requested, url: requested }], 320)[0]?.url ?? requested;
    const fallbackSource = primarySource === requested ? null : requested;
    let loadingFallback = false;
    function settle() {
      if (loadTimer !== null) clearTimeout(loadTimer);
      loadTimer = null;
      if (idleTask !== null) {
        if (window.cancelIdleCallback) window.cancelIdleCallback(idleTask as number);
        else clearTimeout(idleTask);
        idleTask = null;
      }
      if (loadingImage) loadingImage.onload = loadingImage.onerror = null;
      loadingImage = null;
    }
    function finishSuccess(scene: DynamicScene) {
      if (ticket !== version || (!active && !pendingTheme)) return;
      version++;
      settle();
      cachedSource = requested;
      cachedScene = scene;
      present(scene);
    }
    // A failed source is displayed as the default palette but deliberately not cached,
    // so returning to the same track retries it instead of reusing a default result.
    function finishFailure() {
      if (ticket !== version || (!active && !pendingTheme)) return;
      version++;
      settle();
      present(DYNAMIC_FALLBACK);
    }
    function failAttempt() {
      if (ticket !== version || (!active && !pendingTheme)) return;
      if (!loadingFallback && fallbackSource) {
        loadingFallback = true;
        if (loadingImage) {
          loadingImage.onload = loadingImage.onerror = null;
          loadingImage.src = "";
        }
        loadingImage = null;
        attempt(fallbackSource);
        return;
      }
      finishFailure();
    }
    function attempt(url: string) {
      // 独立图片不改播放器封面；CORS 不允许读像素时使用默认配色，不做代理兜底。
      const image = new Image();
      loadingImage = image;
      image.crossOrigin = "anonymous";
      image.referrerPolicy = "no-referrer";
      image.decoding = "async";
      image.onerror = failAttempt;
      image.onload = async () => {
        try {
          await image.decode();
        } catch {
          failAttempt();
          return;
        }
        if (ticket !== version || (!active && !pendingTheme)) return;
        const sample = async () => {
          idleTask = null;
          if (ticket !== version || (!active && !pendingTheme)) return;
          try {
            const canvas = document.createElement("canvas");
            const sample = sampleDimensions(image.naturalWidth, image.naturalHeight);
            const sampleWidth = Math.max(2, sample.width), sampleHeight = Math.max(2, sample.height);
            sizeCoverCanvas(canvas, sampleWidth, sampleHeight);
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) {
              failAttempt();
              return;
            }
            context.imageSmoothingQuality = "high";
            context.drawImage(image, 0, 0, sampleWidth, sampleHeight);
            const grid = context.getImageData(0, 0, sampleWidth, sampleHeight).data;
            const palette = extractDynamicPalette(grid, sampleWidth, sampleHeight);
            sizeCoverCanvas(canvas, MAIN_FIELD.width, MAIN_FIELD.height);
            const output = context.createImageData(MAIN_FIELD.width, MAIN_FIELD.height);
            paintDynamicField(grid, { width: sampleWidth, height: sampleHeight }, output.data, MAIN_FIELD);
            context.putImageData(output, 0, 0);
            const dataUrl = canvas.toDataURL();
            const generatedArtwork = new Image();
            generatedArtwork.src = dataUrl;
            await generatedArtwork.decode();
            finishSuccess({ palette, artwork: { dataUrl, opacity: 0 } });
          } catch {
            failAttempt();
          }
        };
        idleTask = window.requestIdleCallback
          ? window.requestIdleCallback(sample, { timeout: 1000 })
          : setTimeout(sample, 16);
      };
      image.src = url;
    }
    loadTimer = setTimeout(() => {
      settle();
      finishFailure();
    }, 8000);
    attempt(primarySource);
  }

  function updateAvailability() {
    const next = root.dataset.theme === "dynamic" && !document.hidden;
    updateBackdrop({ paused: !next });
    if (next === active) return;
    active = next;
    if (next && source === preparedSource) {
      preparedSource = undefined;
      return;
    }
    refresh();
  }

  cancelDynamicThemePreparationPort = () => {
    if (!pendingTheme) return;
    pendingTheme(null);
    pendingTheme = undefined;
    cancelSampling();
  };
  prepareDynamicThemePort = () => new Promise(resolve => {
    cancelDynamicThemePreparation();
    pendingTheme = resolve;
    refresh();
  });

  window.addEventListener("bilibili-music-trackchange", (event) => {
    const detail = (event as CustomEvent<{ hasCurrent?: boolean; thumbnailUrl?: string }>).detail;
    const next = detail?.hasCurrent ? detail.thumbnailUrl || "" : "";
    if (next === source) return;
    source = next;
    refresh();
  });
  new MutationObserver(updateAvailability).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  document.addEventListener("visibilitychange", updateAvailability);
  reducedMotion.addEventListener("change", () => {
    updateAvailability();
  });
  updateAvailability();
}

function readDynamicPalette(): readonly string[] { return backgroundPresentation.palettes[backgroundPresentation.front] ?? DYNAMIC_DEFAULT_PALETTE; }
function readDynamicArtwork(): DynamicArtwork | null { return backgroundPresentation.artworks?.[backgroundPresentation.front] ?? null; }
export { blurField, fieldLab, GRID_HEIGHT, GRID_WIDTH, MAIN_FIELD, paintField, renderCoverField, readDynamicArtwork, prepareDynamicTheme, cancelDynamicThemePreparation, readDynamicBackgroundPresentation, readDynamicPalette, subscribeDynamicBackground, initializeDynamicBackground, extractDynamicPalette, extractDominantColor, sampleDimensions, rgbToOklab, oklabToLinearRgb, oklchToRgb, rgbToHsl, hslToRgb, hueDistance };
export type { DynamicBackgroundPresentation, FieldScheme, FieldSize };

type ImageScheme = "light" | "dark";
type ImageRegion = "sidebar" | "content" | "bar" | "titlebar" | "queue";
type RegionSample = Readonly<{ mean: number; variance: number }>;
type ImageForegroundPresentation = Readonly<{ scheme: ImageScheme; averageLuminance: number; regions: Partial<Record<ImageRegion, ImageScheme>> }>;
let lastImageScheme: ImageScheme | null = null;
function readImageScheme(): ImageScheme { return lastImageScheme ?? "dark"; }
function relativeLuminance(r: number, g: number, b: number): number {
  const linear = (value: number) => { const n = value / 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; };
  return .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
}
function imageMaskOpacity(value: number): number {
  return value <= 40 ? value / 40 * .55 : .55 + (value - 40) * .4 / 55;
}
function imageScheme(previous: ImageScheme | null, mean: number): ImageScheme {
  return mean >= .50 ? "light" : mean <= .42 ? "dark" : previous ?? (mean >= .46 ? "light" : "dark");
}
function effectiveImageMask(value: number, scheme: ImageScheme): number {
  const alpha = imageMaskOpacity(value);
  // White patches plus the .09 active overlay need more than .55 with light ink.
  return scheme === "dark" && alpha >= .55 ? Math.max(.65, alpha) : alpha;
}
function regionForeground(previous: ImageScheme, mean: number, alpha: number, scheme: ImageScheme = "dark"): ImageScheme {
  const mask = scheme === "light" ? relativeLuminance(250,250,250) : relativeLuminance(12,12,12);
  const effective = mean * (1-alpha) + mask * alpha;
  return effective > .45 ? "light" : effective < .38 ? "dark" : previous;
}
function sampleRegion(pixels: Uint8ClampedArray, width: number, height: number, rect: readonly number[]): RegionSample {
  const [left, top, right, bottom] = rect;
  let sum = 0, squares = 0, count = 0;
  for (let y = Math.max(0, Math.floor(top * height)); y < Math.min(height, Math.ceil(bottom * height)); y++) {
    for (let x = Math.max(0, Math.floor(left * width)); x < Math.min(width, Math.ceil(right * width)); x++) {
      const index = (y * width + x) * 4, value = relativeLuminance(pixels[index], pixels[index + 1], pixels[index + 2]);
      sum += value; squares += value * value; count++;
    }
  }
  const mean = count ? sum / count : 0;
  return { mean, variance: count ? Math.max(0, squares / count - mean * mean) : 0 };
}
function createImageForeground() {
  const selectors = { sidebar: "#sidebar", content: ".main-panel", bar: "#result", titlebar: ".window-titlebar" };
  let source = "", version = 0, active = false, dim = 90;
  let image: HTMLImageElement | null = null, raster: ImageData | null = null;
  let aspect = 0, geometry = "", averageLuminance = 0;
  let queueGeometry = "", queueMean = 0;
  let samples: Partial<Record<ImageRegion, RegionSample>> = {};
  let regions: Partial<Record<ImageRegion, ImageScheme>> = {};
  let presentation: ImageForegroundPresentation | null = null;
  let preparedTheme = false;
  let paintedBlur = "";
  /** 原比例小图由两处共用，转屏仍交给 cover 居中裁剪，零模糊保留原图。 */
  function projectWallpaper(): void {
    if (!isTouch()) return;
    const style = document.documentElement.style;
    const blur = image ? style.getPropertyValue("--glass-blur") : "";
    if (blur === paintedBlur) return;
    paintedBlur = blur;
    let wallpaper = "";
    if (image && parseFloat(blur) > 0) {
      const canvas = document.createElement("canvas");
      const scale = 256 / Math.max(image.naturalWidth, image.naturalHeight);
      sizeCoverCanvas(canvas, Math.max(1, Math.round(image.naturalWidth * scale)), Math.max(1, Math.round(image.naturalHeight * scale)));
      const context = canvas.getContext("2d");
      if (context) {
        const radius = parseFloat(blur) * Math.min(canvas.width / window.innerWidth, canvas.height / window.innerHeight);
        context.filter = `blur(${radius}px)`;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        wallpaper = `url("${canvas.toDataURL()}")`;
      }
    }
    document.documentElement.style.setProperty("--touch-wallpaper", wallpaper);
  }
  function projectScheme(): void {
    const root = document.documentElement;
    if (!root) return;
    const scheme = readImageScheme();
    const mode = dim < 40 ? "adaptive" : "uniform";
    if (root.dataset.imageScheme !== scheme) root.dataset.imageScheme = scheme;
    if (root.dataset.imageMode !== mode) root.dataset.imageMode = mode;
  }
  function sampleImage(decoded: HTMLImageElement): ImageData | null {
    const width = Math.max(1, window.innerWidth), height = Math.max(1, window.innerHeight);
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = Math.max(1, Math.round(96 * height / width));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.fillStyle = "#0f1418";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.max(canvas.width / decoded.naturalWidth, canvas.height / decoded.naturalHeight) * 1.08;
    const w = decoded.naturalWidth * scale, h = decoded.naturalHeight * scale;
    context.drawImage(decoded, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    raster = context.getImageData(0, 0, canvas.width, canvas.height);
    const average = averageOklab(raster.data);
    document.documentElement.style.setProperty("--wall-tone-light", toneColor(average, "light"));
    document.documentElement.style.setProperty("--wall-tone-dark", toneColor(average, "dark"));
    aspect = height / width; geometry = ""; queueGeometry = "";
    return raster;
  }
  function createDecodeImage(next: string): HTMLImageElement {
    const decoded = new window.Image();
    decoded.src = next;
    return decoded;
  }

  async function prepare(next: string): Promise<(nextDim: number) => void> {
    let decoded: HTMLImageElement | null = null;
    if (next) {
      try { decoded = createDecodeImage(next); await decoded.decode(); }
      catch { decoded = null; /* An unreadable local image uses the dark fallback. */ }
    }
    return nextDim => {
      version++;
      active = preparedTheme = true;
      dim = nextDim;
      source = next;
      image = decoded;
      paintedBlur = "";
      raster = null;
      samples = {}; regions = {}; presentation = null;
      const sampled = decoded && sampleImage(decoded);
      averageLuminance = sampled ? sampleRegion(sampled.data,sampled.width,sampled.height,[0,0,1,1]).mean : 0;
      lastImageScheme = sampled ? imageScheme(lastImageScheme,averageLuminance) : "dark";
      readImageForegroundPresentation();
    };
  }

  async function updateImageForeground(state: ImageAppearance): Promise<void> {
    const changed = active !== (state.theme === "image") || dim !== state.backgroundDim;
    active = state.theme === "image"; dim = state.backgroundDim;
    if (!active) preparedTheme = false;
    projectScheme();
    const next = active ? state.background?.dataUrl ?? "" : "";
    if (next === source) { projectWallpaper(); if (changed) refreshPresentation(); return; }
    source = next;
    const ticket = ++version;
    image = null; raster = null; preparedTheme = false; samples = {}; regions = {}; presentation = null;
    projectWallpaper();
    refreshPresentation();
    if (!next) return;
    try {
      const decoded = createDecodeImage(next);
      await decoded.decode();
      if (ticket !== version) return;
      image = decoded;
      projectWallpaper();
      const sampled = sampleImage(decoded);
      if (!sampled) return;
      averageLuminance = sampleRegion(sampled.data,sampled.width,sampled.height,[0,0,1,1]).mean;
      lastImageScheme = imageScheme(lastImageScheme,averageLuminance);
      projectScheme(); refreshPresentation();
      for (const listener of backgroundListeners ?? []) listener();
    } catch { /* Keep the last scheme when the image cannot be read. */ }
  }
  function readImageForegroundPresentation(queueOpen = false): ImageForegroundPresentation | null {
    if (!active || (!raster && !preparedTheme)) return null;
    const scheme = readImageScheme(), low = imageMaskOpacity(dim) < .55;
    let next: Partial<Record<ImageRegion, ImageScheme>> = {};
    if (low && raster) {
      const width = Math.max(1, window.innerWidth), height = Math.max(1, window.innerHeight);
      if (image && aspect !== height / width) sampleImage(image);
      const rects = Object.entries(selectors).map(([name,selector]) => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        return {name:name as ImageRegion, rect:rect ? [rect.left/width,rect.top/height,rect.right/width,rect.bottom/height] : [0,0,1,1]};
      });
      const key = JSON.stringify(rects);
      if (geometry !== key) {
        for (const {name,rect} of rects) samples[name] = sampleRegion(raster.data,raster.width,raster.height,rect);
        geometry = key;
      }
      for (const {name} of rects) next[name] = regionForeground(regions[name] ?? scheme,samples[name]?.mean ?? averageLuminance,imageMaskOpacity(dim),scheme);
      if (queueOpen) {
        // Sample the final viewport region while the drawer is still sliding in.
        const drawer = document.querySelector("#queue-drawer")?.getBoundingClientRect();
        if (drawer?.width) {
          const rect = [1 - drawer.width / width, drawer.top / height, 1, drawer.bottom / height];
          const key = JSON.stringify(rect);
          if (key !== queueGeometry) {
            queueMean = sampleRegion(raster.data, raster.width, raster.height, rect).mean;
            queueGeometry = key;
          }
          next.queue = regionForeground(regions.queue ?? scheme, queueMean, imageMaskOpacity(dim), scheme);
        }
      }
    }
    if (preparedTheme && (!low || !raster)) next = { sidebar: scheme, content: scheme, bar: scheme, titlebar: scheme };
    if (!presentation || presentation.scheme !== scheme || presentation.averageLuminance !== averageLuminance || JSON.stringify(presentation.regions) !== JSON.stringify(next)) {
      regions = next; presentation = {scheme,averageLuminance,regions};
    }
    return presentation;
  }
  installImageForegroundPort(state => { void updateImageForeground(state); });
  return { read: readImageForegroundPresentation, prepare };
}
let imageForeground: ReturnType<typeof createImageForeground> | undefined;
function readImageForegroundPresentation(queueOpen = false): ImageForegroundPresentation | null {
  return (imageForeground ??= createImageForeground()).read(queueOpen);
}
function prepareImageTheme(source: string) {
  return (imageForeground ??= createImageForeground()).prepare(source);
}
export { prepareImageTheme };
export { relativeLuminance, imageMaskOpacity, effectiveImageMask, imageScheme, readImageScheme, regionForeground, sampleRegion, readImageForegroundPresentation };
export type { ImageScheme, ImageForegroundPresentation };

export { averageOklab, coverTone, linearToSrgb, toneColor };
