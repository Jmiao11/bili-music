import { coverCandidates } from "../library/cover-art.ts";
import { averageOklab, linearToSrgb, oklabToLinearRgb, rgbToOklab, toneColor } from "../settings/dynamic-background.ts";

type FieldScheme = "light" | "dark";
/** 延伸底图和它上面该用的字色。 */
type CoverStrip = Readonly<{ url: string; ink: "light" | "dark" }>;
type CoverColors = Readonly<{ vars: Readonly<Record<string, string>>; field(scheme: FieldScheme): string; strip(tone: StripTone): CoverStrip }>;

/** 封面缩成 36×23 的网格再算颜色；色场从网格放大到 420×268，由 CSS 铺满窗口。 */
const GRID_WIDTH = 36, GRID_HEIGHT = 23, FIELD_WIDTH = 420, FIELD_HEIGHT = 268;
/** 明度下限、上限，彩度倍率、上限。明度范围固定，文字对比度因此和封面无关。 */
const FIELD_RANGE = { light: [.905, .95, .33, .0155], dark: [.29, .43, .85, .078] } as const;
/** 浅色只留一点点暖。 */
const FIELD_WARMTH = { light: [.0004, .003], dark: [0, 0] } as const;
const CACHE_LIMIT = 12;
const cache = new Map<string, Promise<CoverColors | null>>();

type Size = Readonly<{ width: number; height: number }>;

/** 长乘宽的盒式模糊，纵向半径按画面比例收小。 */
function blur(channel: Float32Array, { width, height }: Size, radius: number): Float32Array {
  const pass = new Float32Array(channel.length), output = new Float32Array(channel.length), vertical = Math.max(1, Math.round(radius * .7));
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

function toLab(grid: Uint8ClampedArray): Float32Array[] {
  const count = grid.length / 4, lab = [new Float32Array(count), new Float32Array(count), new Float32Array(count)];
  for (let i = 0; i < count; i++) rgbToOklab(grid[i * 4], grid[i * 4 + 1], grid[i * 4 + 2]).forEach((value, channel) => { lab[channel][i] = value; });
  return lab;
}

/** 把 OKLab 小网格平滑放大成像素，带一点抖动，避免大面积渐变出现色带。 */
function paint(lab: readonly Float32Array[], from: Size, to: Size, output: Uint8ClampedArray): void {
  const smooth = (value: number) => value * value * (3 - 2 * value);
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

/** 色场像素：网格在 OKLab 里模糊，明度压进固定范围，色相保留，再平滑放大。 */
function renderCoverField(grid: Uint8ClampedArray, scheme: FieldScheme, output: Uint8ClampedArray): void {
  const count = GRID_WIDTH * GRID_HEIGHT, size = { width: GRID_WIDTH, height: GRID_HEIGHT };
  const lab = toLab(grid).map(channel => blur(blur(blur(channel, size, 4), size, 4), size, 4));
  const [low, high, gain, cap] = FIELD_RANGE[scheme], warmth = FIELD_WARMTH[scheme];
  const darkest = Math.min(...lab[0]), span = Math.max(.12, Math.max(...lab[0]) - darkest);
  for (let i = 0; i < count; i++) {
    const chroma = Math.hypot(lab[1][i], lab[2][i]) || 1e-6, ratio = Math.min(cap, chroma * gain) / chroma;
    lab[0][i] = low + (high - low) * (lab[0][i] - darkest) / span;
    lab[1][i] = lab[1][i] * ratio + warmth[0];
    lab[2][i] = lab[2][i] * ratio + warmth[1];
  }
  paint(lab, size, { width: FIELD_WIDTH, height: FIELD_HEIGHT }, output);
}

/** 封面放在卡片左侧，底图从封面右边缘镜像延伸出去再慢慢化开。网格左起 STRIP_ART 列是封面本身。 */
const STRIP_GRID: Size = { width: 64, height: 18 }, STRIP: Size = { width: 640, height: 184 }, STRIP_ART = 29.4;
/** 主题压暗、提亮变淡，或者跟封面走。 */
type StripTone = FieldScheme | "cover";

/** 返回这张底图上该用深色字还是浅色字；文字所在的右半边明度固定，对比度因此有保证。 */
function renderCoverStrip(grid: Uint8ClampedArray, tone: StripTone, output: Uint8ClampedArray): "light" | "dark" {
  const { width, height } = STRIP_GRID, lab = toLab(grid);
  // 越往右化得越开。
  const soft = lab.map(channel => {
    let value = channel;
    return [1, 3, 6].map(radius => value = blur(blur(value, STRIP_GRID, radius), STRIP_GRID, radius));
  });
  const edge = soft.map(levels => {
    let sum = 0, count = 0;
    for (let y = 0; y < height; y++) for (let x = Math.round(STRIP_ART * .7); x < STRIP_ART; x++) { sum += levels[1][y * width + x]; count++; }
    return sum / count;
  });
  const light = tone === "cover" ? edge[0] > .66 : tone === "light";
  const level = tone === "light" ? .925 : tone === "dark" ? Math.min(.32, Math.max(.24, edge[0] * .7))
    : light ? Math.max(.86, edge[0]) : Math.min(.4, Math.max(.24, edge[0]));
  const cap = { light: .022, dark: .07, cover: light ? .055 : .095 }[tone];
  const [from, over] = tone === "cover" ? [.3, .3] : [.1, .34];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, ramp = Math.max(0, Math.min(1, (x / width - from) / over)), far = ramp * ramp * (3 - 2 * ramp);
    const at = Math.min(1, Math.floor(far * 2)), mix = far * 2 - at;
    const [l, a0, b0] = soft.map(levels => levels[at][i] * (1 - mix) + levels[at + 1][i] * mix);
    const weight = far * .72, base = l * (tone === "dark" ? .8 : 1);
    let a = a0 * (1 - weight) + edge[1] * weight, b = b0 * (1 - weight) + edge[2] * weight;
    const chroma = Math.hypot(a, b) || 1e-6, hue = Math.atan2(b, a);
    // 黄色压暗会发绿，往橙色转一点。
    const turned = !light && hue > .95 && hue < 2.2 ? hue - (hue - .95) * far * .85 : hue;
    const kept = chroma * (1 - far + far * Math.min(1, cap / chroma));
    a = Math.cos(turned) * kept;
    b = Math.sin(turned) * kept;
    lab[0][i] = base * (1 - far) + (level + Math.max(-.05, Math.min(.05, (base - edge[0]) * .3))) * far;
    lab[1][i] = a;
    lab[2][i] = b;
  }
  paint(lab, STRIP_GRID, STRIP, output);
  return light ? "dark" : "light";
}

function toImageUrl({ width, height }: Size, draw: (pixels: Uint8ClampedArray) => void): string {
  const output = document.createElement("canvas");
  output.width = width;
  output.height = height;
  const target = output.getContext("2d");
  if (!target) return "";
  const image = target.createImageData(width, height);
  draw(image.data);
  target.putImageData(image, 0, 0);
  return output.toDataURL("image/png");
}

async function decodeCover(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.referrerPolicy = "no-referrer";
  image.src = url;
  await image.decode();
  return image;
}

function whenIdle(): Promise<void> {
  return new Promise(resolve => {
    if (window.requestIdleCallback) window.requestIdleCallback(() => resolve(), { timeout: 400 });
    else setTimeout(resolve, 16);
  });
}

async function sampleCover(url: string): Promise<CoverColors | null> {
  const primary = coverCandidates([{ key: url, url }], 320, true)[0]?.url ?? url;
  const image = await decodeCover(primary).catch(error => primary === url ? Promise.reject(error) : decodeCover(url));
  await whenIdle();
  const canvas = document.createElement("canvas");
  canvas.width = GRID_WIDTH;
  canvas.height = GRID_HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, GRID_WIDTH, GRID_HEIGHT);
  const grid = context.getImageData(0, 0, GRID_WIDTH, GRID_HEIGHT).data, average = averageOklab(grid);
  const fields: Partial<Record<FieldScheme, string>> = {}, strips: Partial<Record<StripTone, CoverStrip>> = {};
  return {
    vars: {
      "--cover-tone-light": toneColor(average, "light"), "--cover-tone-dark": toneColor(average, "dark"),
      "--cover-glow-light": toneColor(average, "glowLight"), "--cover-glow-dark": toneColor(average, "glowDark"),
    },
    field(scheme) {
      return fields[scheme] ??= toImageUrl({ width: FIELD_WIDTH, height: FIELD_HEIGHT }, pixels => renderCoverField(grid, scheme, pixels));
    },
    strip(tone) {
      const ready = strips[tone];
      if (ready) return ready;
      const { width, height } = STRIP_GRID;
      canvas.width = width;
      canvas.height = height;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, STRIP_ART, height);
      context.translate(STRIP_ART * 2, 0);
      context.scale(-1, 1);
      context.drawImage(image, 0, 0, STRIP_ART, height);
      context.setTransform(1, 0, 0, 1, 0, 0);
      const last = Math.floor(STRIP_ART * 2) - 1;
      context.drawImage(canvas, last - 2, 0, 1, height, last, 0, width - last, height);
      const pixels = context.getImageData(0, 0, width, height).data;
      let ink: CoverStrip["ink"] = "light";
      const url = toImageUrl(STRIP, output => { ink = renderCoverStrip(pixels, tone, output); });
      return strips[tone] = { url, ink };
    },
  };
}

/** 每张封面只取一次色。读不到像素时返回 null，界面用令牌里的默认颜色，下次再试。 */
function readCoverColors(url: string): Promise<CoverColors | null> {
  const hit = cache.get(url);
  if (hit) return hit;
  const colors = sampleCover(url).catch(() => null);
  cache.set(url, colors);
  void colors.then(value => { if (!value) cache.delete(url); });
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value ?? "");
  return colors;
}

/** 沉浸页的色场；算好就缓存在这首歌上，读不到颜色时返回空字符串。 */
async function readCoverField(url: string, scheme: FieldScheme): Promise<string> {
  const colors = await readCoverColors(url);
  if (!colors) return "";
  await whenIdle();
  return colors.field(scheme);
}

/** 延伸底图；读不到颜色时返回 null，由样式里的中性底色代替。 */
async function readCoverStrip(url: string, tone: StripTone): Promise<CoverStrip | null> {
  const colors = url ? await readCoverColors(url) : null;
  if (!colors) return null;
  await whenIdle();
  return colors.strip(tone);
}

let shown = "";
/** 播放栏的晕光和浮层底色跟着封面走；连续切歌只认最后一首。 */
async function showCoverColors(url: string): Promise<void> {
  if (url === shown) return;
  shown = url;
  const colors = url ? await readCoverColors(url) : null;
  if (url !== shown) return;
  for (const name of ["--cover-tone-light", "--cover-tone-dark", "--cover-glow-light", "--cover-glow-dark"]) {
    document.documentElement.style.setProperty(name, colors?.vars[name] ?? "");
  }
}

export { FIELD_HEIGHT, FIELD_WIDTH, GRID_HEIGHT, GRID_WIDTH, STRIP, STRIP_GRID, readCoverColors, readCoverField, readCoverStrip, renderCoverField, renderCoverStrip, showCoverColors };
export type { CoverStrip, FieldScheme, StripTone };
