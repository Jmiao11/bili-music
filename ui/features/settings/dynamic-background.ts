import { installImageForegroundPort } from "./settings-state.ts";
import type { SettingsSnapshot } from "./settings-state.ts";
import { refreshPresentation } from "../../app/presentation-refresh.ts";
import { coverCandidates } from "../library/cover-art.ts";
type ImageAppearance = Pick<SettingsSnapshot, "theme" | "backgroundDim" | "background">;
const DYNAMIC_DEFAULT_PALETTE = ["rgb(24, 24, 24)"];
const FIELD_WIDTH = 96;
const FIELD_HEIGHT = 54;
const SAMPLE_LONG_EDGE = 64;
const LOW_CHROMA_RATIO = .05;
const CENTER_FALLOFF = 1.4;
type DynamicArtwork = Readonly<{ dataUrl: string; opacity: number }>;
type DynamicScene = Readonly<{ palette: readonly string[]; artwork: DynamicArtwork | null }>;
const DYNAMIC_FALLBACK: DynamicScene = { palette: DYNAMIC_DEFAULT_PALETTE, artwork: null };
type DynamicBackgroundPresentation = Readonly<{
  paused: boolean;
  front: number;
  palettes: readonly (readonly string[] | null)[];
  artworks?: readonly (DynamicArtwork | null)[];
  surfaces?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}>;
let backgroundPresentation: DynamicBackgroundPresentation = { paused: false, front: 0, palettes: [null, null] };
function readDynamicBackgroundPresentation(): DynamicBackgroundPresentation { return projectFloatingSurfaceBackground(backgroundPresentation); }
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

function oklabGamutLinear(lightness: number, a: number, b: number): [number, number, number] {
  let linear = oklabToLinearRgb(lightness, a, b);
  if (inGamut(linear)) return linear;
  let low = 0, high = 1;
  for (let i = 0; i < 14; i++) {
    const mid = (low + high) / 2;
    const candidate = oklabToLinearRgb(lightness, a * mid, b * mid);
    if (inGamut(candidate)) low = mid; else high = mid;
  }
  return oklabToLinearRgb(lightness, a * low, b * low);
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
      if (lightness < .22 || lightness > .90 || chroma < .045) continue;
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
  if (totalWeight === 0) return null;
  if (validWeight / totalWeight < LOW_CHROMA_RATIO) return null;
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

function dominantPalette(primary: PaletteCandidate | null): string[] {
  if (!primary) return DYNAMIC_DEFAULT_PALETTE;
  const chroma = Math.min(.135, Math.max(.055, primary.chroma * .72));
  return [oklchToRgb(.34, chroma, primary.hue)];
}

function extractDynamicPalette(pixels: Uint8ClampedArray | Uint8Array, width?: number, height?: number): string[] {
  return dominantPalette(extractDominantColor(pixels, width, height));
}

function dynamicLuminance(r: number, g: number, b: number): number {
  return .2126 * r + .7152 * g + .0722 * b;
}

const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function gaussianKernel1D(sigma: number): Float64Array {
  const radius = Math.max(1, Math.ceil(2.6 * sigma));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const value = Math.exp(-0.5 * (i / sigma) ** 2);
    kernel[i + radius] = value;
    sum += value;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  return kernel;
}

function writeDitheredPixel(out: Uint8ClampedArray, index: number, x: number, y: number, lr: number, lg: number, lb: number, peakLuma: number): void {
  const luma = dynamicLuminance(lr, lg, lb);
  const scale = luma > peakLuma && luma > 1e-6 ? peakLuma / luma : 1;
  const dither = (BAYER_4X4[((y & 3) << 2) | (x & 3)] / 16 - 0.5) * 0.55;
  out[index] = Math.max(0, Math.min(255, Math.round(linearToSrgb(lr * scale) * 255 + dither)));
  out[index + 1] = Math.max(0, Math.min(255, Math.round(linearToSrgb(lg * scale) * 255 + dither)));
  out[index + 2] = Math.max(0, Math.min(255, Math.round(linearToSrgb(lb * scale) * 255 + dither)));
  out[index + 3] = 255;
}

/**
 * 封面氛围背景渲染器（正式动态主题）：
 * Cover-fit 裁边 + 线性 RGB 两遍可分离高斯柔焦 + OKLab 明暗/色度映射 + 线性亮度封顶（保障 WCAG >= 7:1）。
 */
function renderDynamicArtwork(
  source: Uint8ClampedArray, width: number, height: number,
  pixels = new Uint8ClampedArray(FIELD_WIDTH * FIELD_HEIGHT * 4),
  dominant = extractDominantColor(source, width, height),
): { pixels: Uint8ClampedArray; opacity: number } {
  const outWidth = FIELD_WIDTH;
  const outHeight = FIELD_HEIGHT;
  if (!source.length || width <= 0 || height <= 0 || source.length < width * height * 4) {
    for (let i = 0; i < outWidth * outHeight; i++) {
      pixels[i * 4] = 24;
      pixels[i * 4 + 1] = 24;
      pixels[i * 4 + 2] = 26;
      pixels[i * 4 + 3] = 255;
    }
    return { pixels, opacity: 0.6 };
  }
  const linear = linearChannelSamples();
  const neutral = srgbToLinear(20);
  // Cover-fit + 1.18x 缩放裁掉视频黑边，保留封面真实空间色彩布局。
  const coverScale = Math.max(outWidth / width, outHeight / height) * 1.18;
  const srcSpanX = outWidth / coverScale;
  const srcSpanY = outHeight / coverScale;
  const srcOffsetX = (width - srcSpanX) * 0.5;
  const srcOffsetY = (height - srcSpanY) * 0.5;

  const bufA = new Float64Array(outWidth * outHeight * 3);
  for (let y = 0; y < outHeight; y++) {
    const sy = Math.max(0, Math.min(height - 1, srcOffsetY + ((y + 0.5) / outHeight) * srcSpanY - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(height - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < outWidth; x++) {
      const sx = Math.max(0, Math.min(width - 1, srcOffsetX + ((x + 0.5) / outWidth) * srcSpanX - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(width - 1, x0 + 1), fx = sx - x0;
      const idx = (y * outWidth + x) * 3;
      const i00 = (y0 * width + x0) * 4, i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4, i11 = (y1 * width + x1) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      for (let c = 0; c < 3; c++) {
        const s00 = linear[source[i00 + c]] * (source[i00 + 3] / 255) + neutral * (1 - source[i00 + 3] / 255);
        const s10 = linear[source[i10 + c]] * (source[i10 + 3] / 255) + neutral * (1 - source[i10 + 3] / 255);
        const s01 = linear[source[i01 + c]] * (source[i01 + 3] / 255) + neutral * (1 - source[i01 + 3] / 255);
        const s11 = linear[source[i11 + c]] * (source[i11 + 3] / 255) + neutral * (1 - source[i11 + 3] / 255);
        bufA[idx + c] = s00 * w00 + s10 * w10 + s01 * w01 + s11 * w11;
      }
    }
  }

  // 线性 RGB 两遍可分离高斯模糊（sigma ~ 9% 画幅高度），丝滑过渡且不发灰发暗。
  const kernel = gaussianKernel1D(outHeight * 0.088);
  const radius = (kernel.length - 1) >> 1;
  const bufB = new Float64Array(bufA.length);
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = Math.max(0, Math.min(outWidth - 1, x + k));
        const at = (y * outWidth + sx) * 3;
        const w = kernel[k + radius];
        r += bufA[at] * w; g += bufA[at + 1] * w; b += bufA[at + 2] * w;
      }
      const dst = (y * outWidth + x) * 3;
      bufB[dst] = r; bufB[dst + 1] = g; bufB[dst + 2] = b;
    }
  }
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = -radius; k <= radius; k++) {
        const sy = Math.max(0, Math.min(outHeight - 1, y + k));
        const at = (sy * outWidth + x) * 3;
        const w = kernel[k + radius];
        r += bufB[at] * w; g += bufB[at + 1] * w; b += bufB[at + 2] * w;
      }
      const dst = (y * outWidth + x) * 3;
      bufA[dst] = r; bufA[dst + 1] = g; bufA[dst + 2] = b;
    }
  }

  const count = outWidth * outHeight;
  const labL = new Float64Array(count);
  const labA = new Float64Array(count);
  const labB = new Float64Array(count);
  const sortedL = new Float64Array(count);
  let chromaticCount = 0;
  let sourceLumaSum = 0;
  for (let i = 0; i < count; i++) {
    const lr = bufA[i * 3], lg = bufA[i * 3 + 1], lb = bufA[i * 3 + 2];
    sourceLumaSum += dynamicLuminance(lr, lg, lb);
    const [l, a, b] = linearRgbToOklab(lr, lg, lb);
    labL[i] = l; labA[i] = a; labB[i] = b; sortedL[i] = l;
    if (Math.hypot(a, b) >= 0.036) chromaticCount++;
  }
  sortedL.sort();
  const p05 = sortedL[Math.floor(count * 0.05)];
  const p95 = sortedL[Math.min(count - 1, Math.floor(count * 0.95))];
  const lSpan = p95 - p05;
  const achromatic = chromaticCount / count < 0.06 && !dominant;
  const meanSourceLuma = sourceLumaSum / count;
  const opacity = Math.max(0.14, Math.min(0.68, 0.16 + meanSourceLuma * 0.52));
  // 线性亮度封顶保障正文 #f7f9fc 全域（含 Bayer 抖动）严格满足 WCAG >= 7:1 对比度。
  const peakLuma = 0.084;

  for (let y = 0; y < outHeight; y++) {
    const ny = (y + 0.5) / outHeight;
    const dy = (ny - 0.38) * 1.1;
    for (let x = 0; x < outWidth; x++) {
      const nx = (x + 0.5) / outWidth;
      const dx = (nx - 0.52) * 1.02;
      const radial = Math.min(1.4, Math.hypot(dx, dy));
      const i = y * outWidth + x;
      let t = lSpan >= 0.055 ? (labL[i] - p05) / lSpan : 0.56 - radial * 0.34;
      t = Math.max(0, Math.min(1, t));
      const shaped = t * t * (3 - 2 * t);
      // 柔和的径向与底部落差，保持纵深同时避免滚动时上下明暗割裂。
      const vignette = 0.048 * radial * radial + 0.026 * ny;
      let outL: number, outA: number, outB: number;
      if (achromatic) {
        outL = Math.max(0.12, 0.155 + shaped * 0.195 - vignette * 0.65);
        outA = -0.002;
        outB = -0.0085 * (0.4 + 0.6 * shaped);
      } else {
        const rawC = Math.hypot(labA[i], labB[i]);
        const hue = (Math.atan2(labB[i], labA[i]) * 180 / Math.PI + 360) % 360;
        const isMuddyWarm = hue >= 42 && hue <= 92 && rawC < 0.095;
        outL = Math.max(0.12, (isMuddyWarm ? 0.138 : 0.152) + shaped * 0.258 - vignette);
        if (rawC > 0.008) {
          let targetC = rawC < 0.08
            ? rawC * (isMuddyWarm ? 1.06 : 1.24)
            : 0.099 + (rawC - 0.08) * 0.42;
          targetC = Math.min(0.152, targetC) * (0.58 + 0.42 * Math.min(1, outL / 0.30));
          const ratio = targetC / rawC;
          outA = labA[i] * ratio;
          outB = labB[i] * ratio;
        } else {
          outA = 0;
          outB = 0;
        }
      }
      const [lr, lg, lb] = oklabGamutLinear(outL, outA, outB);
      writeDitheredPixel(pixels, i * 4, x, y, lr, lg, lb, peakLuma);
    }
  }
  return { pixels, opacity };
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
            const { width: sampleWidth, height: sampleHeight } = sampleDimensions(image.naturalWidth, image.naturalHeight);
            const canvas = document.createElement("canvas");
            sizeCoverCanvas(canvas, sampleWidth, sampleHeight);
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) {
              failAttempt();
              return;
            }
            context.drawImage(image, 0, 0, sampleWidth, sampleHeight);
            const raster = context.getImageData(0, 0, sampleWidth, sampleHeight);
            const dominant = extractDominantColor(raster.data, sampleWidth, sampleHeight);
            const palette = dominantPalette(dominant);
            const output = context.createImageData(FIELD_WIDTH, FIELD_HEIGHT);
            const { opacity } = renderDynamicArtwork(raster.data, sampleWidth, sampleHeight, output.data, dominant);
            sizeCoverCanvas(canvas, FIELD_WIDTH, FIELD_HEIGHT);
            context.putImageData(output, 0, 0);
            const dataUrl = canvas.toDataURL();
            const generatedArtwork = new Image();
            generatedArtwork.src = dataUrl;
            await generatedArtwork.decode();
            finishSuccess({ palette, artwork: { dataUrl, opacity } });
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
export { readDynamicArtwork, renderDynamicArtwork, FIELD_WIDTH, FIELD_HEIGHT, prepareDynamicTheme, cancelDynamicThemePreparation, readDynamicBackgroundPresentation, readDynamicPalette, subscribeDynamicBackground, initializeDynamicBackground, extractDynamicPalette, extractDominantColor, sampleDimensions, rgbToOklab, oklabToLinearRgb, oklchToRgb, rgbToHsl, hslToRgb, hueDistance };
export type { DynamicBackgroundPresentation };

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
    if (next === source) { if (changed) refreshPresentation(); return; }
    source = next;
    const ticket = ++version;
    image = null; raster = null; preparedTheme = false; samples = {}; regions = {}; presentation = null;
    refreshPresentation();
    if (!next) return;
    try {
      const decoded = createDecodeImage(next);
      await decoded.decode();
      if (ticket !== version) return;
      image = decoded; const sampled = sampleImage(decoded);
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

let floatingGeometryKey = "";
let floatingPresentation: DynamicBackgroundPresentation | undefined;
function projectFloatingSurfaceBackground(base: DynamicBackgroundPresentation): DynamicBackgroundPresentation {
  if (typeof document === "undefined" || !["image","dynamic"].includes(document.documentElement?.dataset.theme ?? "")) return base;
  const surfaces: Record<string,Record<string,string>> = {};
  for (const [name,selector] of Object.entries({
    settings:"#settings-modal > .settings-panel", library:"#library-modal > .settings-panel", pages:"#pages-modal > .settings-panel",
    account:"#account-dialog > .settings-panel", interaction:"#interaction-dialog > .settings-panel",
    help:"#ai-help-bubble", notice:"#playback-notice", preview:"#header-search-panel", history:".search-history",
    "player-quality-menu":"#player-quality-menu", "track-context-menu":"#track-context-menu", select:".ds-listbox",
    batch:".track-batch-bar:not(.track-batch-bar--compact)", queueBatch:".track-batch-bar--compact",
  })) {
    const surface = document.querySelector?.<HTMLElement>(selector);
    const rect = surface?.getBoundingClientRect?.();
    if (!surface || !rect || rect.width <= 0 || rect.height <= 0) continue;
    surfaces[name] = { "--floating-visibility": "visible", "--floating-left": `${-rect.left - surface.clientLeft}px`, "--floating-top": `${-rect.top - surface.clientTop}px` };
    if (surface.scrollTop) surfaces[name]["--floating-scroll"] = `${surface.scrollTop}px`;
  }
  const key = JSON.stringify(surfaces);
  if (!Object.keys(surfaces).length) return base;
  if (key !== floatingGeometryKey || floatingPresentation?.palettes !== base.palettes || floatingPresentation?.artworks !== base.artworks || floatingPresentation?.front !== base.front || floatingPresentation?.paused !== base.paused) {
    floatingGeometryKey = key; floatingPresentation = {...base,surfaces};
  }
  return floatingPresentation ?? base;
}

function observeFloatingSurface(element: HTMLElement): () => void {
  const surface = element.parentElement;
  if (!surface) return () => {};
  const observer = new ResizeObserver(refreshPresentation);
  observer.observe(surface);
  // Reka 只改外层定位元素的 style；翻转、跟随时尺寸不变，ResizeObserver 不会触发。
  const popper = surface.closest("[data-reka-popper-content-wrapper]");
  const moved = popper ? new MutationObserver(refreshPresentation) : null;
  if (popper) moved?.observe(popper, { attributes: true, attributeFilter: ["style"] });
  const scroll = surface.matches(".settings-panel, .header-search-panel, .ds-menu") ? surface : null;
  scroll?.addEventListener("scroll", refreshPresentation, {passive:true,capture:true});
  return () => { observer.disconnect(); moved?.disconnect(); scroll?.removeEventListener("scroll", refreshPresentation, true); };
}
export { observeFloatingSurface };
