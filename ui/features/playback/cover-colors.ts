import { coverCandidates } from "../library/cover-art.ts";
import { averageOklab, linearToSrgb, oklabToLinearRgb, rgbToOklab, toneColor } from "../settings/dynamic-background.ts";

type FieldScheme = "light" | "dark";
type CoverColors = Readonly<{ vars: Readonly<Record<string, string>>; field(scheme: FieldScheme): string }>;

/** 封面缩成 36×23 的网格再算颜色；色场从网格放大到 420×268，由 CSS 铺满窗口。 */
const GRID_WIDTH = 36, GRID_HEIGHT = 23, FIELD_WIDTH = 420, FIELD_HEIGHT = 268;
/** 明度下限、上限，彩度倍率、上限。明度范围固定，文字对比度因此和封面无关。 */
const FIELD_RANGE = { light: [.905, .95, .33, .0155], dark: [.29, .43, .85, .078] } as const;
/** 浅色只留一点点暖。 */
const FIELD_WARMTH = { light: [.0004, .003], dark: [0, 0] } as const;
const CACHE_LIMIT = 12;
const cache = new Map<string, Promise<CoverColors | null>>();

function blurChannel(channel: Float32Array, radius: number): void {
  const pass = new Float32Array(channel.length), vertical = Math.round(radius * .7);
  const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
  for (let y = 0; y < GRID_HEIGHT; y++) for (let x = 0; x < GRID_WIDTH; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += channel[y * GRID_WIDTH + clamp(x + k, GRID_WIDTH - 1)];
    pass[y * GRID_WIDTH + x] = sum / (2 * radius + 1);
  }
  for (let y = 0; y < GRID_HEIGHT; y++) for (let x = 0; x < GRID_WIDTH; x++) {
    let sum = 0;
    for (let k = -vertical; k <= vertical; k++) sum += pass[clamp(y + k, GRID_HEIGHT - 1) * GRID_WIDTH + x];
    channel[y * GRID_WIDTH + x] = sum / (2 * vertical + 1);
  }
}

/** 色场像素：网格在 OKLab 里模糊，明度压进固定范围，色相保留，再平滑放大。 */
function renderCoverField(grid: Uint8ClampedArray, scheme: FieldScheme, output: Uint8ClampedArray): void {
  const count = GRID_WIDTH * GRID_HEIGHT;
  const lab = [new Float32Array(count), new Float32Array(count), new Float32Array(count)];
  for (let i = 0; i < count; i++) rgbToOklab(grid[i * 4], grid[i * 4 + 1], grid[i * 4 + 2]).forEach((value, channel) => { lab[channel][i] = value; });
  for (const channel of lab) for (let pass = 0; pass < 3; pass++) blurChannel(channel, 4);
  const [low, high, gain, cap] = FIELD_RANGE[scheme], warmth = FIELD_WARMTH[scheme];
  const darkest = Math.min(...lab[0]), span = Math.max(.12, Math.max(...lab[0]) - darkest);
  for (let i = 0; i < count; i++) {
    const chroma = Math.hypot(lab[1][i], lab[2][i]) || 1e-6, ratio = Math.min(cap, chroma * gain) / chroma;
    lab[0][i] = low + (high - low) * (lab[0][i] - darkest) / span;
    lab[1][i] = lab[1][i] * ratio + warmth[0];
    lab[2][i] = lab[2][i] * ratio + warmth[1];
  }
  const smooth = (value: number) => value * value * (3 - 2 * value);
  let noise = 91;
  for (let y = 0; y < FIELD_HEIGHT; y++) {
    const gridY = y / (FIELD_HEIGHT - 1) * (GRID_HEIGHT - 1), top = Math.min(GRID_HEIGHT - 2, Math.floor(gridY)), ty = smooth(gridY - top);
    for (let x = 0; x < FIELD_WIDTH; x++) {
      const gridX = x / (FIELD_WIDTH - 1) * (GRID_WIDTH - 1), left = Math.min(GRID_WIDTH - 2, Math.floor(gridX)), tx = smooth(gridX - left);
      const at = top * GRID_WIDTH + left;
      const sample = (channel: Float32Array) => (channel[at] * (1 - tx) + channel[at + 1] * tx) * (1 - ty)
        + (channel[at + GRID_WIDTH] * (1 - tx) + channel[at + GRID_WIDTH + 1] * tx) * ty;
      noise = noise * 16807 % 2147483647;
      const dither = noise / 2147483647 - .5; // 抖动，避免大面积渐变出现色带
      const index = (y * FIELD_WIDTH + x) * 4;
      oklabToLinearRgb(sample(lab[0]), sample(lab[1]), sample(lab[2])).forEach((value, channel) => { output[index + channel] = linearToSrgb(value) * 255 + dither; });
      output[index + 3] = 255;
    }
  }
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
  const primary = coverCandidates([{ key: url, url }], 320)[0]?.url ?? url;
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
  const fields: Partial<Record<FieldScheme, string>> = {};
  return {
    vars: {
      "--cover-tone-light": toneColor(average, "light"), "--cover-tone-dark": toneColor(average, "dark"),
      "--cover-glow-light": toneColor(average, "glowLight"), "--cover-glow-dark": toneColor(average, "glowDark"),
    },
    field(scheme) {
      const ready = fields[scheme];
      if (ready !== undefined) return ready;
      const output = document.createElement("canvas");
      output.width = FIELD_WIDTH;
      output.height = FIELD_HEIGHT;
      const target = output.getContext("2d");
      if (!target) return "";
      const image = target.createImageData(FIELD_WIDTH, FIELD_HEIGHT);
      renderCoverField(grid, scheme, image.data);
      target.putImageData(image, 0, 0);
      return fields[scheme] = output.toDataURL("image/png");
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

export { FIELD_HEIGHT, FIELD_WIDTH, GRID_HEIGHT, GRID_WIDTH, readCoverColors, readCoverField, renderCoverField, showCoverColors };
export type { FieldScheme };
